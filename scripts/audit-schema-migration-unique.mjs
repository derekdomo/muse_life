// AUDIT-12 schema / migration unique-constraint audit.
//
// Read-only. For each app, compares the Drizzle .unique() columns in
// server/src/schema.ts with the net unique constraints produced by
// statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies (inline column UNIQUE and
// table UNIQUE (...) constraints, each optionally CONSTRAINT-named),
// CREATE UNIQUE INDEX, DROP INDEX, DROP TABLE (its constraints and
// indexes die with it), ALTER TABLE ... RENAME TO (constraints and
// indexes follow), and column ADD / DROP / RENAME (a column rename
// rewrites the constraints that reference it). This closes the
// unique-key gap the autoincrement gate
// (audit-schema-migration-autoincrement.mjs) explicitly left open;
// the pinned scaffold `entries` legacy tables are shared with the
// table-set gate and their columns are not compared, since no schema
// declares them.
//
// Schema and migrations are NOT expected to be equal here: several
// apps carry unique indexes only in migrations, with no schema
// declaration. That migration-only set is pinned exactly below
// (app, table, ordered columns, kind, index or constraint name), so
// a new undeclared unique constraint, or the loss of a pinned one,
// fails instead of drifting silently. Every schema .unique() column
// must have a net migrated unique constraint covering exactly that
// single column (inline, table constraint, or unique index); a
// composite constraint that merely includes the column does not
// satisfy it. Primary keys are a separate gate and are not counted
// as unique constraints here.
//
// Only the argument-free column .unique() shape is supported in
// schema: uniqueIndex(...), a standalone unique({...}), a .unique()
// with arguments, or a second .unique() call fails closed rather
// than being guessed at (comments never count). In SQL only a bare
// inline UNIQUE, a table UNIQUE (identifier, ...) constraint, and a
// CREATE UNIQUE INDEX over plain identifier columns are supported;
// partial (WHERE) or expression indexes, ASC/DESC/COLLATE index
// columns, ON CONFLICT clauses, and UNIQUE on ADD COLUMN fail
// closed. The one CREATE TABLE ... AS SELECT * FROM <table> backup
// shape copies column names only, because SQLite CREATE TABLE AS
// SELECT does not carry over constraints or indexes; any other
// AS SELECT shape is unparsed and fails. CREATE TABLE / INDEX
// IF NOT EXISTS on an existing name is a no-op for the net set,
// matching SQLite, although its shapes are still checked. Plain
// (non-unique) indexes are tracked by name and table only, so the
// index namespace, DROP INDEX, and DROP TABLE stay honest; their
// columns are not compared.
//
// Fail-closed parsing: every sqliteTable( declaration, every column
// builder, every unique call, every CREATE TABLE and CREATE INDEX,
// and every UNIQUE token outside comments and string literals must
// be accounted for in a supported shape, and replay anomalies
// (an index on a missing table or column, dropping a column a
// unique constraint references, a duplicate index name, renaming
// what does not exist, and the like) fail the gate instead of being
// silently skipped.
//
// This is a repository-shape gate: it does not execute migrations or
// SQL, inspect any database or stored data, compare foreign keys,
// plain indexes, or CHECK constraints, or prove that a live artifact
// copy matches the repository. Evidence contains table, column, and
// constraint identifiers and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES, stripSqlComments } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

// Net migrated unique constraints no schema declares, pinned exactly
// from a real run of this gate. Recorded as-is: declaring them in
// schema, or removing one, is its own decision and must update this
// list in the same change.
export const KNOWN_MIGRATION_ONLY_UNIQUE = {
  'family-compounding': [
    { table: 'activity_types', columns: ['preset_key'], kind: 'index', name: 'activity_types_preset_key_idx' },
    { table: 'family_activities', columns: ['request_key'], kind: 'index', name: 'family_activities_request_key_idx' },
  ],
  'reading-compounding': [
    { table: 'import_staged_chapters', columns: ['book_id', 'gen', 'idx'], kind: 'index', name: 'import_staged_chapters_book_gen_idx' },
  ],
  'workout-log': [
    { table: 'body_measurements', columns: ['measured_at'], kind: 'index', name: 'body_measurements_measured_at_idx' },
    { table: 'daily_completions', columns: ['date_key', 'item_key'], kind: 'index', name: 'daily_completions_date_item_idx' },
    { table: 'plan_daily_items', columns: ['item_key'], kind: 'index', name: 'plan_daily_items_key_idx' },
    { table: 'plan_exercises', columns: ['routine', 'exercise_key'], kind: 'index', name: 'plan_exercises_routine_key_idx' },
    { table: 'plan_schedule', columns: ['day_index'], kind: 'index', name: 'plan_schedule_day_idx' },
  ],
};

const IDENT = '[`"\\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\\]]?';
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

const stripSqlStrings = (text) => text.replace(/'(?:[^']|'')*'/g, "''");
const uniqueTokens = (text) => [...text.matchAll(/\bUNIQUE\b/gi)].length;

// [{ table, columns: [{ name, unique }] }] in declaration order, plus
// declaration and unsupported-shape counts.
export function schemaUniqueConstraints(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const unsupported = [];
  const tables = [];
  let uniqueCallsParsed = 0;
  const matches = [...text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)];
  for (const m of matches) {
    const open = m.index + m[0].length - 1;
    const body = balancedBody(text, open, '{', '}');
    if (body === null) continue;
    const table = m[1];
    const columns = [];
    for (const part of splitTopLevel(body)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const c = trimmed.match(/^[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*(?:integer|text|real|blob|numeric)\(\s*['"]([A-Za-z0-9_]+)['"]/);
      if (!c) {
        unsupported.push(`${table}:unparsed-column-entry`);
        continue;
      }
      const name = c[1];
      const calls = [...trimmed.matchAll(/\.unique\s*\(/g)].length;
      const bare = [...trimmed.matchAll(/\.unique\(\s*\)/g)].length;
      uniqueCallsParsed += calls;
      if (calls > 1) unsupported.push(`${table}.${name}:second-unique-call`);
      if (calls !== bare) unsupported.push(`${table}.${name}:unparsed-unique-call`);
      columns.push({ name, unique: bare >= 1 });
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*['"][A-Za-z0-9_]+['"]/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    tables.push({ table, columns });
  }
  const uniqueCalls = [...text.matchAll(/\bunique\s*\(/g)].length;
  if (uniqueCalls !== uniqueCallsParsed) {
    unsupported.push(`unique-calls:${uniqueCallsParsed}/${uniqueCalls}-parsed`);
  }
  const uniqueIndexTokens = [...text.matchAll(/\buniqueIndex\b/g)].length;
  if (uniqueIndexTokens > 0) unsupported.push(`uniqueIndex-tokens:${uniqueIndexTokens}`);
  const uniqueNonCalls = [...text.matchAll(/\.unique\b(?!\s*\()/g)].length;
  if (uniqueNonCalls > 0) unsupported.push(`unique-non-calls:${uniqueNonCalls}`);
  return { declared, tables, unsupported };
}

// Plain identifier column list, or null for any other shape
// (expressions, ASC/DESC/COLLATE, empty lists).
function parseColumnList(text) {
  const columns = [];
  for (const part of splitTopLevel(text)) {
    const m = part.trim().match(new RegExp(`^${IDENT}$`));
    if (!m) return null;
    columns.push(m[1]);
  }
  return columns.length > 0 ? columns : null;
}

function createTableUnique(body, table, unsupported, stats) {
  const columns = [];
  const uniques = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^${IDENT}`));
    if (!m) {
      stats.parsed += uniqueTokens(trimmed);
      unsupported.push(`${table}:unparsed-table-entry`);
      continue;
    }
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) {
      const tokens = uniqueTokens(trimmed);
      if (tokens === 0) continue;
      stats.parsed += tokens;
      const u = trimmed.match(new RegExp(
        `^(?:CONSTRAINT\\s+${IDENT}\\s+)?UNIQUE\\s*\\(([\\s\\S]*)\\)$`, 'i',
      ));
      const list = u ? parseColumnList(u[2]) : null;
      if (tokens !== 1 || !u || !list) {
        unsupported.push(`${table}:unparsed-table-unique`);
      } else {
        uniques.push({ kind: 'table', name: u[1] ?? null, columns: list });
      }
      continue;
    }
    const name = m[1];
    columns.push(name);
    const rest = trimmed.slice(m[0].length);
    const tokens = uniqueTokens(rest);
    if (tokens === 0) continue;
    stats.parsed += tokens;
    const u = rest.match(new RegExp(
      `(?:\\bCONSTRAINT\\s+${IDENT}\\s+)?\\bUNIQUE\\b(\\s*\\(|\\s+ON\\s+CONFLICT\\b)?`, 'i',
    ));
    if (tokens > 1) unsupported.push(`${table}.${name}:second-unique`);
    else if (!u || u[2]) unsupported.push(`${table}.${name}:unparsed-inline-unique`);
    else uniques.push({ kind: 'inline', name: u[1] ?? null, columns: [name] });
  }
  return { columns, uniques };
}

// Net { tables, indexes } after replaying DDL in file order, plus
// event, CREATE parse, unsupported, and removed-constraint counts.
// tables: Map name -> { columns, uniques } (inline/table kinds);
// indexes: Map name -> { name, table, columns, unique } (plain
// indexes carry columns: null).
export function replayMigrationUnique(sqlFiles) {
  const tables = new Map();
  const indexes = new Map();
  const unsupported = [];
  const removedUniques = [];
  const dropIndexNoOps = [];
  let events = 0;
  let createTableSeen = 0;
  let createTableParsed = 0;
  let createUniqueIndexSeen = 0;
  let createUniqueIndexParsed = 0;
  let createIndexSeen = 0;
  let createIndexParsed = 0;
  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = stripSqlStrings(stripSqlComments(text));
    const stats = { parsed: 0 };
    const uniqueSeen = uniqueTokens(sql);
    createTableSeen += [...sql.matchAll(/CREATE\s+TABLE\b/gi)].length;
    createUniqueIndexSeen += [...sql.matchAll(/CREATE\s+UNIQUE\s+INDEX\b/gi)].length;
    createIndexSeen += [...sql.matchAll(/CREATE\s+INDEX\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createTableParsed += 1;
      found.push({
        at: m.index, op: 'create', table: m[2], ifNotExists: Boolean(m[1]),
        ...createTableUnique(body, m[2], unsupported, stats),
      });
    }
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+AS\\s+SELECT\\s+\\*\\s+FROM\\s+${IDENT}`, 'gi'))) {
      createTableParsed += 1;
      found.push({
        at: m.index, op: 'createAsSelectStar', table: m[2], ifNotExists: Boolean(m[1]), source: m[3],
      });
    }
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+UNIQUE\\s+INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+ON\\s+${IDENT}\\s*\\(`, 'gi'))) {
      const open = m.index + m[0].length - 1;
      const body = balancedBody(sql, open, '(', ')');
      if (body === null) continue;
      stats.parsed += 1;
      const close = open + 1 + body.length;
      const end = sql.indexOf(';', close);
      const trailing = sql.slice(close + 1, end === -1 ? undefined : end).trim();
      const columns = parseColumnList(body);
      if (!columns || trailing) {
        unsupported.push(`${m[2]}:unparsed-unique-index`);
        continue;
      }
      createUniqueIndexParsed += 1;
      found.push({
        at: m.index, op: 'createIndex', name: m[2], table: m[3],
        ifNotExists: Boolean(m[1]), columns, unique: true,
      });
    }
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+ON\\s+${IDENT}\\s*\\(`, 'gi'))) {
      createIndexParsed += 1;
      found.push({
        at: m.index, op: 'createIndex', name: m[2], table: m[3],
        ifNotExists: Boolean(m[1]), columns: null, unique: false,
      });
    }
    for (const m of sql.matchAll(new RegExp(`DROP\\s+INDEX\\s+(IF\\s+EXISTS\\s+)?${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'dropIndex', name: m[2], ifExists: Boolean(m[1]) });
    }
    for (const m of sql.matchAll(new RegExp(`DROP\\s+TABLE\\s+(IF\\s+EXISTS\\s+)?${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'drop', table: m[2], ifExists: Boolean(m[1]) });
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+TO\\s+${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'rename', table: m[1], to: m[2] });
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}([^;]*)`, 'gi'))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        const tokens = uniqueTokens(m[3]);
        stats.parsed += tokens;
        if (tokens > 0) unsupported.push(`${m[1]}.${m[2]}:add-column-unique`);
        found.push({ at: m.index, op: 'addColumn', table: m[1], column: m[2] });
      }
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+DROP\\s+(?:COLUMN\\s+)?${IDENT}`, 'gi'))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        found.push({ at: m.index, op: 'dropColumn', table: m[1], column: m[2] });
      }
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+(?:COLUMN\\s+)?${IDENT}\\s+TO\\s+${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'renameColumn', table: m[1], column: m[2], to: m[3] });
    }
    if (stats.parsed !== uniqueSeen) {
      unsupported.push(`${fileName}:unique-tokens:${stats.parsed}/${uniqueSeen}-parsed`);
    }
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      if (event.op === 'create' || event.op === 'createAsSelectStar') {
        if (tables.has(event.table)) {
          if (!event.ifNotExists) unsupported.push(`${event.table}:create-existing-table`);
        } else if (event.op === 'create') {
          tables.set(event.table, {
            columns: [...event.columns],
            uniques: event.uniques.map((u) => ({ ...u, columns: [...u.columns] })),
          });
        } else if (!tables.has(event.source)) {
          unsupported.push(`${event.table}:as-select-missing-source:${event.source}`);
        } else {
          tables.set(event.table, { columns: [...tables.get(event.source).columns], uniques: [] });
        }
      } else if (event.op === 'createIndex') {
        if (indexes.has(event.name)) {
          if (!event.ifNotExists) unsupported.push(`${event.name}:duplicate-index-name`);
        } else {
          indexes.set(event.name, {
            name: event.name, table: event.table,
            columns: event.columns ? [...event.columns] : null, unique: event.unique,
          });
          const table = tables.get(event.table);
          if (!table) unsupported.push(`${event.name}:index-on-missing-table:${event.table}`);
          else if (event.unique) {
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
          if (index.unique) {
            removedUniques.push({
              table: index.table, columns: [...index.columns], kind: 'index',
              name: index.name, removedBy: 'drop-index',
            });
          }
          indexes.delete(event.name);
        }
      } else if (event.op === 'drop') {
        const table = tables.get(event.table);
        if (!table) {
          if (!event.ifExists) unsupported.push(`${event.table}:drop-missing-table`);
        } else {
          for (const u of table.uniques) {
            removedUniques.push({
              table: event.table, columns: [...u.columns], kind: u.kind,
              name: u.name, removedBy: 'drop-table',
            });
          }
          for (const index of [...indexes.values()].filter((i) => i.table === event.table)) {
            if (index.unique) {
              removedUniques.push({
                table: event.table, columns: [...index.columns], kind: 'index',
                name: index.name, removedBy: 'drop-table',
              });
            }
            indexes.delete(index.name);
          }
          tables.delete(event.table);
        }
      } else if (event.op === 'rename') {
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
          const referenced = table.uniques.some((u) => u.columns.includes(event.column))
            || [...indexes.values()].some(
              (i) => i.unique && i.table === event.table && i.columns.includes(event.column),
            );
          if (referenced) unsupported.push(`${event.table}.${event.column}:drop-unique-referenced-column`);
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
          for (const u of table.uniques) u.columns = u.columns.map(swap);
          for (const index of indexes.values()) {
            if (index.unique && index.table === event.table) index.columns = index.columns.map(swap);
          }
        }
      }
    }
  }
  return {
    tables, indexes, events,
    createTableSeen, createTableParsed,
    createUniqueIndexSeen, createUniqueIndexParsed,
    createIndexSeen, createIndexParsed,
    unsupported, removedUniques, dropIndexNoOps,
  };
}

const canonical = (u) => ({ table: u.table, columns: [...u.columns], kind: u.kind, name: u.name ?? null });
const sortUniques = (list) => list.map(canonical).sort((a, b) => (
  JSON.stringify(a).localeCompare(JSON.stringify(b))
));

// Every net unique constraint, canonical and sorted: inline and table
// constraints from the tables, plus the unique indexes.
export function netUniqueConstraints(migrated) {
  const net = [];
  for (const [table, { uniques }] of migrated.tables) {
    for (const u of uniques) net.push({ table, ...u });
  }
  for (const index of migrated.indexes.values()) {
    if (index.unique) {
      net.push({ table: index.table, columns: index.columns, kind: 'index', name: index.name });
    }
  }
  return sortUniques(net);
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const describe = (u) => `${u.table}(${u.columns.join(', ')}) ${u.kind}${u.name ? ` ${u.name}` : ''}`;

export function auditSchemaMigrationUnique(
  apps,
  knownLegacy = KNOWN_LEGACY_TABLES,
  knownMigrationOnlyUnique = KNOWN_MIGRATION_ONLY_UNIQUE,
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
    const schema = schemaUniqueConstraints(schemaText ?? '');
    const migrated = replayMigrationUnique(sqlFiles ?? []);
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

    const netUniques = netUniqueConstraints(migrated);
    const schemaUnique = [];
    for (const { table, columns } of schema.tables) {
      for (const column of columns.filter((c) => c.unique)) {
        schemaUnique.push({
          table,
          column: column.name,
          satisfiedBy: netUniques
            .filter((u) => u.table === table && u.columns.length === 1 && u.columns[0] === column.name)
            .map((u) => ({ kind: u.kind, name: u.name })),
        });
      }
    }
    const unsatisfied = schemaUnique.filter((s) => s.satisfiedBy.length === 0);
    const schemaKeys = new Set(schemaUnique.map((s) => `${s.table} ${s.column}`));
    const migrationOnlyUnique = netUniques.filter(
      (u) => !(u.columns.length === 1 && schemaKeys.has(`${u.table} ${u.columns[0]}`)),
    );
    const pinnedUnique = sortUniques(knownMigrationOnlyUnique[app] ?? []);
    const invalidUniqueReferences = netUniques.flatMap((u) => {
      const table = migrated.tables.get(u.table);
      if (!table) return [{ ...u, missingTable: true, missingColumns: [...u.columns] }];
      const missingColumns = u.columns.filter((c) => !table.columns.includes(c));
      return missingColumns.length > 0 ? [{ ...u, missingTable: false, missingColumns }] : [];
    });
    const byColumns = new Map();
    for (const u of netUniques) {
      const key = `${u.table} ${u.columns.join(' ')}`;
      byColumns.set(key, [...(byColumns.get(key) ?? []), u]);
    }
    const duplicateUniqueConstraints = [...byColumns.values()]
      .filter((group) => group.length > 1)
      .map((group) => ({
        table: group[0].table,
        columns: group[0].columns,
        constraints: group.map((u) => ({ kind: u.kind, name: u.name })),
      }));

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_parsed`,
      migrated.createTableSeen > 0
        && migrated.createTableSeen === migrated.createTableParsed
        && migrated.createUniqueIndexSeen === migrated.createUniqueIndexParsed
        && migrated.createIndexSeen === migrated.createIndexParsed,
      `${migrated.createTableParsed}/${migrated.createTableSeen} CREATE TABLE, `
      + `${migrated.createUniqueIndexParsed}/${migrated.createUniqueIndexSeen} CREATE UNIQUE INDEX, `
      + `${migrated.createIndexParsed}/${migrated.createIndexSeen} CREATE INDEX statement(s) parsed`);
    record(`${app}:unique_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, unique call, and UNIQUE token shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:schema_unique_satisfied`, unsatisfied.length === 0,
      unsatisfied.length === 0
        ? `every one of ${schemaUnique.length} schema .unique() column(s) has a net migrated unique constraint covering exactly that single column`
        : `schema .unique() without an exact single-column migrated constraint: [${unsatisfied.map((s) => `${s.table}.${s.column}`).join(', ')}]`);
    record(`${app}:unique_references_exist`, invalidUniqueReferences.length === 0,
      invalidUniqueReferences.length === 0
        ? `every one of ${netUniques.length} net unique constraint(s) references a real table and real columns`
        : `unique constraints with missing references: ${invalidUniqueReferences.map((u) => `${describe(u)} missing ${u.missingTable ? 'table' : u.missingColumns.join(', ')}`).join('; ')}`);
    record(`${app}:no_duplicate_unique_constraints`, duplicateUniqueConstraints.length === 0,
      duplicateUniqueConstraints.length === 0
        ? 'no table carries two unique constraints over the same ordered columns'
        : `duplicate unique constraints: ${duplicateUniqueConstraints.map((d) => `${d.table}(${d.columns.join(', ')}) x${d.constraints.length}`).join('; ')}`);
    record(`${app}:migration_only_unique_is_pinned`,
      JSON.stringify(migrationOnlyUnique) === JSON.stringify(pinnedUnique),
      JSON.stringify(migrationOnlyUnique) === JSON.stringify(pinnedUnique)
        ? `migration-only unique constraints are exactly the pinned set [${pinnedUnique.map(describe).join('; ')}]`
        : `migration-only unique [${migrationOnlyUnique.map(describe).join('; ')}] != pinned [${pinnedUnique.map(describe).join('; ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      schemaUniqueCount: schemaUnique.length,
      schemaUnique,
      netUniqueCount: netUniques.length,
      netUniqueByKind: {
        inline: netUniques.filter((u) => u.kind === 'inline').length,
        table: netUniques.filter((u) => u.kind === 'table').length,
        index: netUniques.filter((u) => u.kind === 'index').length,
      },
      netUniqueConstraints: netUniques,
      migrationOnlyUnique,
      duplicateUniqueConstraints,
      invalidUniqueReferences,
      removedUniques: migrated.removedUniques,
      dropIndexNoOps: migrated.dropIndexNoOps,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      createTableCount: migrated.createTableSeen,
      createUniqueIndexCount: migrated.createUniqueIndexSeen,
      createIndexCount: migrated.createIndexSeen,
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
  const result = auditSchemaMigrationUnique(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema .unique() vs net migrated unique constraints (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    schemaUniqueCount: sum('schemaUniqueCount'),
    netUniqueCount: sum('netUniqueCount'),
    netUniqueByKind: {
      inline: result.summaries.reduce((n, a) => n + a.netUniqueByKind.inline, 0),
      table: result.summaries.reduce((n, a) => n + a.netUniqueByKind.table, 0),
      index: result.summaries.reduce((n, a) => n + a.netUniqueByKind.index, 0),
    },
    migrationOnlyUniqueCount: result.summaries.reduce((n, a) => n + a.migrationOnlyUnique.length, 0),
    ddlEventCount: sum('ddlEventCount'),
    createTableCount: sum('createTableCount'),
    createUniqueIndexCount: sum('createUniqueIndexCount'),
    createIndexCount: sum('createIndexCount'),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only the argument-free schema .unique() and bare inline UNIQUE, table UNIQUE (identifier, ...), and plain-identifier CREATE UNIQUE INDEX shapes are supported; uniqueIndex, standalone unique({...}), partial or expression indexes, ASC/DESC/COLLATE, and ON CONFLICT fail closed rather than being compared. Primary keys are a separate gate and are not counted as unique constraints; foreign keys, plain index columns, and CHECK constraints are not compared.',
      'The pinned migration-only unique constraints are recorded as-is: no schema declares them, so this gate does not prove Drizzle knows about them. Declaring or removing one is its own decision.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-unique: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.schemaUniqueCount} schema .unique() columns, `
    + `${evidence.netUniqueCount} net unique constraints `
    + `(${evidence.netUniqueByKind.inline} inline, ${evidence.netUniqueByKind.table} table, ${evidence.netUniqueByKind.index} index), `
    + `${evidence.migrationOnlyUniqueCount} migration-only`,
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
