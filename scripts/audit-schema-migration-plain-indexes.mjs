// AUDIT-12 schema / migration plain-index audit.
//
// Read-only. For each app, checks the Drizzle declarations in
// server/src/schema.ts against the net plain (non-unique) indexes
// produced by statically replaying DDL from the tracked drizzle SQL
// files in filename order: CREATE TABLE bodies, the one CREATE TABLE
// ... AS SELECT * FROM <table> backup shape, DROP TABLE (its indexes
// die with it), ALTER TABLE ... RENAME TO (indexes follow), column
// ADD / DROP / RENAME (a column rename rewrites the plain indexes
// that reference it), CREATE INDEX, CREATE UNIQUE INDEX, and DROP
// INDEX. This closes the plain-index-column gap the foreign-key gate
// (audit-schema-migration-foreign-keys.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with the
// table-set gate and their columns are not compared, since no schema
// declares them, although a plain index on one would still be part
// of the net set and fail the pinned-set check.
//
// No schema declares an index at all, so there is no schema side to
// compare columns with: the net migrated plain indexes are pinned
// exactly below (app, name, table, ordered columns), so a new,
// dropped, renamed, or re-columned plain index fails instead of
// drifting silently, and any bare index(...) or uniqueIndex(...)
// call, or a named drizzle-orm import of either, fails closed rather
// than being pretended reconciled (comments and strings never count,
// and neither does an ordinary variable, property, or member-call
// name). Declaring these indexes in schema is its own decision and
// must teach this gate the declaration shape in the same change.
// Unique indexes are tracked by name and table only, so the shared
// index namespace, DROP INDEX, and table lifecycle stay honest; their
// columns and semantics belong to the unique-constraint gate and are
// not re-judged here.
//
// Only a CREATE INDEX over plain identifier columns is supported;
// partial (WHERE) or expression indexes and ASC/DESC/COLLATE/NULLS
// index columns fail closed. CREATE TABLE / INDEX IF NOT EXISTS on
// an existing name is a no-op for the net set, matching SQLite,
// although its shapes are still checked, and a DROP INDEX or DROP
// TABLE IF EXISTS no-op is recorded as one. CREATE TABLE AS SELECT *
// copies column names only, because SQLite does not carry indexes
// over; any other AS SELECT shape is unparsed and fails.
//
// Fail-closed parsing: comments and string literals never count on
// either side, and every sqliteTable( declaration, every column
// builder, and every CREATE TABLE, CREATE INDEX, CREATE UNIQUE INDEX,
// DROP TABLE, DROP INDEX, and ALTER TABLE must be accounted for in a
// supported shape. Replay anomalies (an index on a missing table or
// column, a duplicate index name across plain and unique indexes,
// dropping a column a plain index references, renaming what does not
// exist, and the like) fail the gate instead of being silently
// skipped. Net plain indexes must also reference real tables and
// columns, with no two over the same table and ordered columns.
//
// This is a repository-shape gate: it does not execute migrations or
// SQL, inspect any database or stored data, compare CHECK
// constraints, or prove that a live artifact copy matches the
// repository. Evidence contains table, column, and index identifiers
// and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

// Net migrated plain indexes, pinned exactly from a real run of this
// gate. No schema declares any of them. Recorded as-is: declaring
// them in schema, or adding, removing, or changing one, is its own
// decision and must update this list in the same change.
export const KNOWN_NET_PLAIN_INDEXES = {
  'family-compounding': [
    { name: 'activity_types_name_lookup_idx', table: 'activity_types', columns: ['name'] },
  ],
  'health-dashboard': [
    { name: 'refresh_telemetry_source_attempt_idx', table: 'refresh_telemetry_events', columns: ['source', 'attempt_id', 'occurred_at'] },
  ],
  'house-hunting': [
    { name: 'listings_report_rank_idx', table: 'listings', columns: ['report_id', 'rank'] },
  ],
  'learning-compounding': [
    { name: 'conversion_receipts_input_idx', table: 'conversion_receipts', columns: ['input_id'] },
    { name: 'learning_inputs_date_idx', table: 'learning_inputs', columns: ['date'] },
    { name: 'learning_inputs_skill_idx', table: 'learning_inputs', columns: ['skill_id'] },
  ],
  'reading-compounding': [
    { name: 'book_chapters_book_idx', table: 'book_chapters', columns: ['book_id', 'idx'] },
    { name: 'card_tags_card', table: 'card_tags', columns: ['card_id'] },
    { name: 'snippet_tags_snippet', table: 'snippet_tags', columns: ['snippet_id'] },
  ],
  'workout-log': [
    { name: 'plan_exercises_routine_idx', table: 'plan_exercises', columns: ['routine', 'sort_order'] },
    { name: 'workout_sets_workout_id_idx', table: 'workout_sets', columns: ['workout_id'] },
    { name: 'workouts_completed_at_idx', table: 'workouts', columns: ['completed_at'] },
  ],
};

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
const JS_IDENT = '[A-Za-z_$][A-Za-z0-9_$]*';
const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK']);

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
    } else if (c === '(' || c === '{' || c === '[') {
      depth += 1;
    } else if (c === ')' || c === '}' || c === ']') {
      depth -= 1;
    } else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// Blank TypeScript comments and replace every string literal with a
// placeholder, so a token inside a comment or a string can never be
// counted as code, while table, column, and import-source strings
// stay recoverable through the placeholder map. An interpolated
// template literal fails closed rather than being half-lexed.
function lexTypeScript(text) {
  const strings = new Map();
  const unsupported = [];
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1] ?? '';
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += ' ';
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        unsupported.push('schema:unclosed-comment');
        i = text.length;
      } else {
        i = end + 2;
      }
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      let value = '';
      let closed = false;
      let interpolated = false;
      i += 1;
      while (i < text.length) {
        const ch = text[i];
        if (ch === '\\') {
          value += text[i + 1] ?? '';
          i += 2;
        } else if (ch === quote) {
          closed = true;
          i += 1;
          break;
        } else if (ch === '\n' && quote !== '`') {
          break;
        } else {
          if (quote === '`' && ch === '$' && text[i + 1] === '{') interpolated = true;
          value += ch;
          i += 1;
        }
      }
      if (!closed) unsupported.push('schema:unclosed-string');
      if (interpolated) unsupported.push('schema:interpolated-template-literal');
      const key = `__MUSE_STRING_${strings.size}__`;
      strings.set(key, value);
      out += `"${key}"`;
    } else {
      out += c;
      i += 1;
    }
  }
  return { text: out, strings, unsupported };
}

// Bare calls to `name`, the Drizzle index-declaration shape. A member
// call (row.index(), d.uniqueIndex()), a longer identifier
// (indexOf, myIndex), a function definition, and a name that is never
// called are ordinary code and never count; comments and strings are
// already gone by the time this runs.
function bareCalls(text, name) {
  return [...text.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, 'g'))]
    .filter((m) => !/\bfunction\s*\*?\s*$/.test(text.slice(0, m.index)))
    .length;
}

// index / uniqueIndex named imports from drizzle-orm, aliased or not,
// so an aliased declaration cannot slip past the bare-call check.
function drizzleIndexImports(text, strings) {
  const imports = [];
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"(__MUSE_STRING_\d+__)"/g)) {
    if (!(strings.get(m[2]) ?? '').includes('drizzle-orm')) continue;
    for (const part of m[1].split(',')) {
      const original = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (original === 'index' || original === 'uniqueIndex') imports.push(original);
    }
  }
  return imports;
}

// [{ variable, table, columns: [{ property, name }] }] in declaration
// order, the schema index-declaration counts (bare calls plus named
// drizzle-orm imports), and declaration and unsupported-shape counts.
export function schemaPlainIndexes(schemaText) {
  const lexed = lexTypeScript(schemaText ?? '');
  const { text, strings } = lexed;
  const unsupported = [...lexed.unsupported];
  const declared = [...text.matchAll(/\bsqliteTable\s*\(/g)].length;
  const tables = [];
  const matches = [...text.matchAll(new RegExp(
    `(?:export\\s+)?(?:const|let|var)\\s+(${JS_IDENT})\\s*=\\s*sqliteTable\\(\\s*"(__MUSE_STRING_\\d+__)"\\s*,\\s*\\{`, 'g',
  ))];
  for (const m of matches) {
    const variable = m[1];
    const table = strings.get(m[2]) ?? '';
    if (!new RegExp(`^${IDENT}$`).test(table)) {
      unsupported.push(`${variable}:unparsed-table-name`);
      continue;
    }
    const body = balancedBody(text, m.index + m[0].length - 1, '{', '}');
    if (body === null) {
      unsupported.push(`${table}:unclosed-table-body`);
      continue;
    }
    const columns = [];
    for (const part of splitTopLevel(body)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const c = trimmed.match(new RegExp(
        `^(${JS_IDENT})\\s*:\\s*(?:integer|text|real|blob|numeric)\\(\\s*"(__MUSE_STRING_\\d+__)"`,
      ));
      if (!c) {
        unsupported.push(`${table}:unparsed-column-entry`);
        continue;
      }
      const property = c[1];
      const name = strings.get(c[2]) ?? '';
      if (!new RegExp(`^${IDENT}$`).test(name)) {
        unsupported.push(`${table}.${property}:unparsed-column-name`);
        continue;
      }
      if (columns.some((col) => col.property === property || col.name === name)) {
        unsupported.push(`${table}.${name}:duplicate-column`);
      }
      columns.push({ property, name });
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*"__MUSE_STRING_\d+__"/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    tables.push({ variable, table, columns });
  }
  if (new Set(tables.map((t) => t.variable)).size !== tables.length) {
    unsupported.push('schema:duplicate-table-variable');
  }
  return {
    declared,
    tables,
    plainIndexCalls: bareCalls(text, 'index'),
    uniqueIndexCalls: bareCalls(text, 'uniqueIndex'),
    indexImports: drizzleIndexImports(text, strings),
    unsupported,
  };
}

// Blank SQL comments and string literals and unquote plain quoted
// identifiers, so a token inside a comment or a string can never be
// counted as DDL. A quoted identifier that is not a plain identifier
// fails closed.
function lexSql(text, fileName, unsupported) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1] ?? '';
    if (c === '-' && next === '-') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += ' ';
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        unsupported.push(`${fileName}:unclosed-comment`);
        i = text.length;
      } else {
        i = end + 2;
      }
      out += ' ';
    } else if (c === "'") {
      let closed = false;
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") i += 2;
        else if (text[i] === "'") { closed = true; i += 1; break; }
        else i += 1;
      }
      if (!closed) unsupported.push(`${fileName}:unclosed-string`);
      out += "''";
    } else if (c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let value = '';
      let closed = false;
      i += 1;
      while (i < text.length) {
        if (text[i] === close && close !== ']' && text[i + 1] === close) {
          value += close;
          i += 2;
        } else if (text[i] === close) {
          closed = true;
          i += 1;
          break;
        } else {
          value += text[i];
          i += 1;
        }
      }
      if (!closed || !new RegExp(`^${IDENT}$`).test(value)) {
        unsupported.push(`${fileName}:unsupported-quoted-identifier`);
        out += ' __unsupported_identifier__ ';
      } else {
        out += value;
      }
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

// Plain identifier column list without repeats, or null for any
// other shape (expressions, ASC/DESC/COLLATE/NULLS, empty lists).
function parseColumnList(text) {
  const columns = [];
  for (const part of splitTopLevel(text)) {
    const m = part.trim().match(new RegExp(`^(${IDENT})$`));
    if (!m) return null;
    columns.push(m[1]);
  }
  return columns.length > 0 && new Set(columns).size === columns.length ? columns : null;
}

function createTableColumns(body, table, unsupported) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^(${IDENT})`));
    if (!m) {
      unsupported.push(`${table}:unparsed-table-entry`);
      continue;
    }
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) continue;
    if (columns.includes(m[1])) unsupported.push(`${table}.${m[1]}:duplicate-column`);
    columns.push(m[1]);
  }
  return columns;
}

// Net { tables, indexes } after replaying DDL in file order, plus
// event, CREATE parse, unsupported, removed-index, and no-op counts.
// tables: Map name -> { columns }; indexes: Map name -> { name,
// table, columns, unique } (unique indexes carry columns: null).
export function replayMigrationPlainIndexes(sqlFiles) {
  const tables = new Map();
  const indexes = new Map();
  const unsupported = [];
  const removedPlainIndexes = [];
  const removedUniqueIndexes = [];
  const createTableNoOps = [];
  const createIndexNoOps = [];
  const dropTableNoOps = [];
  const dropIndexNoOps = [];
  const eventsByType = {
    createTable: 0,
    createTableAsSelectStar: 0,
    dropTable: 0,
    renameTable: 0,
    addColumn: 0,
    dropColumn: 0,
    renameColumn: 0,
    createPlainIndex: 0,
    createUniqueIndex: 0,
    dropIndex: 0,
  };
  let events = 0;
  let createTableSeen = 0;
  let createTableParsed = 0;
  let createPlainIndexSeen = 0;
  let createPlainIndexParsed = 0;
  let createUniqueIndexSeen = 0;
  let createUniqueIndexParsed = 0;
  const removeIndex = (index, removedBy) => {
    if (index.unique) {
      removedUniqueIndexes.push({ name: index.name, table: index.table, removedBy });
    } else {
      removedPlainIndexes.push({
        name: index.name, table: index.table, columns: [...index.columns], removedBy,
      });
    }
    indexes.delete(index.name);
  };
  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = lexSql(text, fileName, unsupported);
    createTableSeen += [...sql.matchAll(/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+|VIRTUAL\s+)?TABLE\b/gi)].length;
    createPlainIndexSeen += [...sql.matchAll(/\bCREATE\s+INDEX\b/gi)].length;
    createUniqueIndexSeen += [...sql.matchAll(/\bCREATE\s+UNIQUE\s+INDEX\b/gi)].length;
    const alterSeen = [...sql.matchAll(/\bALTER\s+TABLE\b/gi)].length;
    const dropTableSeen = [...sql.matchAll(/\bDROP\s+TABLE\b/gi)].length;
    const dropIndexSeen = [...sql.matchAll(/\bDROP\s+INDEX\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createTableParsed += 1;
      found.push({
        at: m.index, op: 'createTable', table: m[2], ifNotExists: Boolean(m[1]),
        columns: createTableColumns(body, m[2], unsupported),
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+AS\\s+SELECT\\s+\\*\\s+FROM\\s+(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      createTableParsed += 1;
      found.push({
        at: m.index, op: 'createTableAsSelectStar', table: m[2],
        ifNotExists: Boolean(m[1]), source: m[3],
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+ON\\s+(${IDENT})\\s*\\(`, 'gi',
    ))) {
      const open = m.index + m[0].length - 1;
      const body = balancedBody(sql, open, '(', ')');
      if (body === null) continue;
      const close = open + 1 + body.length;
      const end = sql.indexOf(';', close);
      const trailing = sql.slice(close + 1, end === -1 ? undefined : end).trim();
      const columns = parseColumnList(body);
      if (!columns || trailing) {
        unsupported.push(`${m[2]}:unparsed-plain-index`);
        continue;
      }
      createPlainIndexParsed += 1;
      found.push({
        at: m.index, op: 'createPlainIndex', name: m[2], table: m[3],
        ifNotExists: Boolean(m[1]), columns, unique: false,
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+UNIQUE\\s+INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+ON\\s+(${IDENT})\\s*\\(`, 'gi',
    ))) {
      if (balancedBody(sql, m.index + m[0].length - 1, '(', ')') === null) continue;
      createUniqueIndexParsed += 1;
      found.push({
        at: m.index, op: 'createUniqueIndex', name: m[2], table: m[3],
        ifNotExists: Boolean(m[1]), columns: null, unique: true,
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `DROP\\s+INDEX\\s+(IF\\s+EXISTS\\s+)?(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      found.push({ at: m.index, op: 'dropIndex', name: m[2], ifExists: Boolean(m[1]) });
    }
    for (const m of sql.matchAll(new RegExp(
      `DROP\\s+TABLE\\s+(IF\\s+EXISTS\\s+)?(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      found.push({ at: m.index, op: 'dropTable', table: m[2], ifExists: Boolean(m[1]) });
    }
    for (const m of sql.matchAll(new RegExp(
      `ALTER\\s+TABLE\\s+(${IDENT})\\s+RENAME\\s+TO\\s+(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      found.push({ at: m.index, op: 'renameTable', table: m[1], to: m[2] });
    }
    for (const m of sql.matchAll(new RegExp(
      `ALTER\\s+TABLE\\s+(${IDENT})\\s+ADD\\s+(?:COLUMN\\s+)?(${IDENT})([^;]*)`, 'gi',
    ))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        found.push({ at: m.index, op: 'addColumn', table: m[1], column: m[2] });
      }
    }
    for (const m of sql.matchAll(new RegExp(
      `ALTER\\s+TABLE\\s+(${IDENT})\\s+DROP\\s+(?:COLUMN\\s+)?(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        found.push({ at: m.index, op: 'dropColumn', table: m[1], column: m[2] });
      }
    }
    for (const m of sql.matchAll(new RegExp(
      `ALTER\\s+TABLE\\s+(${IDENT})\\s+RENAME\\s+(?:COLUMN\\s+)?(${IDENT})\\s+TO\\s+(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      found.push({ at: m.index, op: 'renameColumn', table: m[1], column: m[2], to: m[3] });
    }
    const alterParsed = found.filter((e) => (
      ['renameTable', 'addColumn', 'dropColumn', 'renameColumn'].includes(e.op)
    )).length;
    if (alterParsed !== alterSeen) {
      unsupported.push(`${fileName}:alter-table:${alterParsed}/${alterSeen}-parsed`);
    }
    const dropTableParsed = found.filter((e) => e.op === 'dropTable').length;
    if (dropTableParsed !== dropTableSeen) {
      unsupported.push(`${fileName}:drop-table:${dropTableParsed}/${dropTableSeen}-parsed`);
    }
    const dropIndexParsed = found.filter((e) => e.op === 'dropIndex').length;
    if (dropIndexParsed !== dropIndexSeen) {
      unsupported.push(`${fileName}:drop-index:${dropIndexParsed}/${dropIndexSeen}-parsed`);
    }
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      eventsByType[event.op] += 1;
      if (event.op === 'createTable' || event.op === 'createTableAsSelectStar') {
        if (tables.has(event.table)) {
          if (event.ifNotExists) createTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:create-existing-table`);
        } else if (event.op === 'createTable') {
          tables.set(event.table, { columns: [...event.columns] });
        } else if (!tables.has(event.source)) {
          unsupported.push(`${event.table}:as-select-missing-source:${event.source}`);
        } else {
          tables.set(event.table, { columns: [...tables.get(event.source).columns] });
        }
      } else if (event.op === 'createPlainIndex' || event.op === 'createUniqueIndex') {
        if (indexes.has(event.name)) {
          if (event.ifNotExists) {
            createIndexNoOps.push({ name: event.name, table: event.table, unique: event.unique });
          } else {
            unsupported.push(`${event.name}:duplicate-index-name`);
          }
        } else {
          indexes.set(event.name, {
            name: event.name, table: event.table,
            columns: event.columns ? [...event.columns] : null, unique: event.unique,
          });
          const table = tables.get(event.table);
          if (!table) unsupported.push(`${event.name}:index-on-missing-table:${event.table}`);
          else if (!event.unique) {
            for (const column of event.columns) {
              if (!table.columns.includes(column)) {
                unsupported.push(`${event.name}:index-on-missing-column:${event.table}.${column}`);
              }
            }
          }
        }
      } else if (event.op === 'dropIndex') {
        const index = indexes.get(event.name);
        if (!index) {
          if (event.ifExists) dropIndexNoOps.push(event.name);
          else unsupported.push(`${event.name}:drop-missing-index`);
        } else {
          removeIndex(index, 'drop-index');
        }
      } else if (event.op === 'dropTable') {
        if (!tables.has(event.table)) {
          if (event.ifExists) dropTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:drop-missing-table`);
        } else {
          for (const index of [...indexes.values()].filter((i) => i.table === event.table)) {
            removeIndex(index, 'drop-table');
          }
          tables.delete(event.table);
        }
      } else if (event.op === 'renameTable') {
        if (!tables.has(event.table)) unsupported.push(`${event.table}:rename-missing-table`);
        else if (tables.has(event.to)) unsupported.push(`${event.table}:rename-to-existing-table:${event.to}`);
        else {
          tables.set(event.to, tables.get(event.table));
          tables.delete(event.table);
          for (const index of indexes.values()) {
            if (index.table === event.table) index.table = event.to;
          }
        }
      } else if (event.op === 'addColumn') {
        const table = tables.get(event.table);
        if (!table) unsupported.push(`${event.table}:add-column-missing-table`);
        else if (table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:add-existing-column`);
        } else table.columns.push(event.column);
      } else if (event.op === 'dropColumn') {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:drop-missing-column`);
        } else {
          const referenced = [...indexes.values()].some(
            (i) => !i.unique && i.table === event.table && i.columns.includes(event.column),
          );
          if (referenced) {
            unsupported.push(`${event.table}.${event.column}:drop-plain-index-referenced-column`);
          }
          table.columns = table.columns.filter((c) => c !== event.column);
        }
      } else {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:rename-missing-column`);
        } else if (table.columns.includes(event.to)) {
          unsupported.push(`${event.table}.${event.column}:rename-to-existing-column:${event.to}`);
        } else {
          const swap = (c) => (c === event.column ? event.to : c);
          table.columns = table.columns.map(swap);
          for (const index of indexes.values()) {
            if (!index.unique && index.table === event.table) index.columns = index.columns.map(swap);
          }
        }
      }
    }
  }
  return {
    tables, indexes, events, eventsByType,
    createTableSeen, createTableParsed,
    createPlainIndexSeen, createPlainIndexParsed,
    createUniqueIndexSeen, createUniqueIndexParsed,
    unsupported, removedPlainIndexes, removedUniqueIndexes,
    createTableNoOps, createIndexNoOps, dropTableNoOps, dropIndexNoOps,
  };
}

const canonical = (index) => ({
  name: index.name, table: index.table, columns: [...index.columns],
});
const sortIndexes = (list) => list.map(canonical).sort((a, b) => (
  JSON.stringify(a).localeCompare(JSON.stringify(b))
));

// Every net plain index, canonical and sorted.
export function netPlainIndexes(migrated) {
  return sortIndexes([...migrated.indexes.values()].filter((i) => !i.unique));
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const describe = (index) => `${index.name} ON ${index.table}(${index.columns.join(', ')})`;

export function auditSchemaMigrationPlainIndexes(
  apps,
  knownLegacy = KNOWN_LEGACY_TABLES,
  knownNetPlainIndexes = KNOWN_NET_PLAIN_INDEXES,
) {
  const failures = [];
  const checks = [];
  const summaries = [];
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };

  record('apps_discovered', apps.length > 0,
    apps.length > 0 ? `${apps.length} app(s) with a schema and migrations` : 'no apps discovered');

  for (const { app, schemaText, sqlFiles } of apps) {
    const schema = schemaPlainIndexes(schemaText ?? '');
    const migrated = replayMigrationPlainIndexes(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const unsupported = [...schema.unsupported, ...migrated.unsupported];
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const columnMismatches = [];
    for (const { table, columns } of schema.tables) {
      const net = migrated.tables.get(table);
      if (!net) continue;
      for (const { name } of columns) {
        if (!net.columns.includes(name)) columnMismatches.push(`${table}.${name}:schema-only`);
      }
      for (const name of net.columns) {
        if (!columns.some((c) => c.name === name)) columnMismatches.push(`${table}.${name}:migration-only`);
      }
    }

    const net = netPlainIndexes(migrated);
    const pinned = sortIndexes(knownNetPlainIndexes[app] ?? []);
    const netUniqueIndexes = [...migrated.indexes.values()]
      .filter((i) => i.unique)
      .map((i) => ({ name: i.name, table: i.table }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const invalidPlainIndexReferences = net.flatMap((index) => {
      const table = migrated.tables.get(index.table);
      if (!table) return [{ ...index, missingTable: true, missingColumns: [...index.columns] }];
      const missingColumns = index.columns.filter((c) => !table.columns.includes(c));
      return missingColumns.length > 0 ? [{ ...index, missingTable: false, missingColumns }] : [];
    });
    const byColumns = new Map();
    for (const index of net) {
      const key = JSON.stringify([index.table, index.columns]);
      byColumns.set(key, [...(byColumns.get(key) ?? []), index]);
    }
    const duplicatePlainIndexes = [...byColumns.values()]
      .filter((group) => group.length > 1)
      .map((group) => ({
        table: group[0].table,
        columns: group[0].columns,
        names: group.map((i) => i.name),
      }));
    const schemaIndexDeclarations = schema.plainIndexCalls + schema.uniqueIndexCalls
      + schema.indexImports.length;

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:schema_declares_no_indexes`, schemaIndexDeclarations === 0,
      schemaIndexDeclarations === 0
        ? 'schema declares no index: 0 bare index(...) calls, 0 bare uniqueIndex(...) calls, 0 drizzle-orm index imports'
        : `schema index declarations this gate cannot reconcile: ${schema.plainIndexCalls} bare index(...) call(s), `
          + `${schema.uniqueIndexCalls} bare uniqueIndex(...) call(s), drizzle-orm index imports [${schema.indexImports.join(', ')}]`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_parsed`,
      migrated.createTableSeen > 0
        && migrated.createTableSeen === migrated.createTableParsed
        && migrated.createPlainIndexSeen === migrated.createPlainIndexParsed
        && migrated.createUniqueIndexSeen === migrated.createUniqueIndexParsed,
      `${migrated.createTableParsed}/${migrated.createTableSeen} CREATE TABLE, `
      + `${migrated.createPlainIndexParsed}/${migrated.createPlainIndexSeen} CREATE INDEX, `
      + `${migrated.createUniqueIndexParsed}/${migrated.createUniqueIndexSeen} CREATE UNIQUE INDEX statement(s) parsed`);
    record(`${app}:plain_index_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column and table or index DDL shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:plain_index_references_exist`, invalidPlainIndexReferences.length === 0,
      invalidPlainIndexReferences.length === 0
        ? `every one of ${net.length} net plain index(es) references a real table and real columns`
        : `plain indexes with missing references: ${invalidPlainIndexReferences.map((i) => `${describe(i)} missing ${i.missingTable ? 'table' : i.missingColumns.join(', ')}`).join('; ')}`);
    record(`${app}:no_duplicate_plain_indexes`, duplicatePlainIndexes.length === 0,
      duplicatePlainIndexes.length === 0
        ? 'no table carries two plain indexes over the same ordered columns'
        : `duplicate plain indexes: ${duplicatePlainIndexes.map((d) => `${d.table}(${d.columns.join(', ')}) [${d.names.join(', ')}]`).join('; ')}`);
    record(`${app}:net_plain_indexes_are_pinned`,
      JSON.stringify(net) === JSON.stringify(pinned),
      JSON.stringify(net) === JSON.stringify(pinned)
        ? `net plain indexes are exactly the pinned set [${pinned.map(describe).join('; ')}]`
        : `net plain indexes [${net.map(describe).join('; ')}] != pinned [${pinned.map(describe).join('; ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      schemaPlainIndexCount: schema.plainIndexCalls,
      schemaUniqueIndexCount: schema.uniqueIndexCalls,
      schemaIndexImports: schema.indexImports,
      netPlainIndexCount: net.length,
      netPlainIndexes: net,
      netUniqueIndexCount: netUniqueIndexes.length,
      netUniqueIndexes,
      duplicatePlainIndexes,
      invalidPlainIndexReferences,
      removedPlainIndexes: migrated.removedPlainIndexes,
      removedUniqueIndexes: migrated.removedUniqueIndexes,
      createTableNoOps: migrated.createTableNoOps,
      createIndexNoOps: migrated.createIndexNoOps,
      dropTableNoOps: migrated.dropTableNoOps,
      dropIndexNoOps: migrated.dropIndexNoOps,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      ddlEventsByType: migrated.eventsByType,
      createTableCount: migrated.createTableSeen,
      createPlainIndexCount: migrated.createPlainIndexSeen,
      createUniqueIndexCount: migrated.createUniqueIndexSeen,
      columnMismatches,
      migrationOnly,
    });
  }

  return { checks, failures, summaries };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n').filter(Boolean);

  const byApp = new Map();
  const ensure = (app) => {
    if (!byApp.has(app)) byApp.set(app, { app, schemaText: null, sqlFiles: [] });
    return byApp.get(app);
  };
  for (const file of tracked) {
    const schema = file.match(/^([^/]+)\/server\/src\/schema\.ts$/);
    if (schema) ensure(schema[1]).schemaText = readFileSync(file, 'utf8');
    const sql = file.match(/^([^/]+)\/drizzle\/([^/]+\.sql)$/);
    if (sql) ensure(sql[1]).sqlFiles.push({ name: sql[2], text: readFileSync(file, 'utf8') });
  }
  const apps = [...byApp.values()]
    .filter((a) => a.schemaText !== null || a.sqlFiles.length > 0)
    .sort((a, b) => a.app.localeCompare(b.app));
  const result = auditSchemaMigrationPlainIndexes(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema index declarations vs net migrated plain (non-unique) indexes (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    schemaPlainIndexCount: sum('schemaPlainIndexCount'),
    schemaUniqueIndexCount: sum('schemaUniqueIndexCount'),
    netPlainIndexCount: sum('netPlainIndexCount'),
    netUniqueIndexCount: sum('netUniqueIndexCount'),
    migratedTableCount: sum('migratedTableCount'),
    migrationFileCount: sum('migrationFileCount'),
    ddlEventCount: sum('ddlEventCount'),
    ddlEventsByType: Object.fromEntries(
      Object.keys(result.summaries[0]?.ddlEventsByType ?? {}).map((key) => [
        key,
        result.summaries.reduce((n, a) => n + a.ddlEventsByType[key], 0),
      ]),
    ),
    createTableCount: sum('createTableCount'),
    createPlainIndexCount: sum('createPlainIndexCount'),
    createUniqueIndexCount: sum('createUniqueIndexCount'),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only a CREATE INDEX over plain identifier columns is supported; partial (WHERE) or expression indexes and ASC/DESC/COLLATE/NULLS index columns fail closed rather than being compared. Unique indexes are tracked by name and table only, for the shared index namespace, DROP INDEX, and table lifecycle; their columns and semantics belong to the unique-constraint gate. CHECK constraints are not compared, triggers and views are not replayed, and identifiers are compared as written.',
      'No schema declares an index, so the pinned net plain indexes are recorded as-is and this gate does not prove Drizzle knows about them; any bare index(...) or uniqueIndex(...) call or named drizzle-orm import of either fails closed instead of being reconciled. Declaring, adding, removing, or changing one is its own decision.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared; a plain index on one would still enter the net set and fail the pinned-set check.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-plain-indexes: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.schemaPlainIndexCount} schema plain indexes, `
    + `${evidence.netPlainIndexCount} net plain indexes, `
    + `${evidence.netUniqueIndexCount} net unique indexes tracked by name, `
    + `${evidence.ddlEventCount} DDL events`,
  );
  if (result.failures.length > 0) {
    for (const check of result.checks.filter((c) => !c.ok)) {
      console.log(`FAIL ${check.id}: ${check.detail}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
