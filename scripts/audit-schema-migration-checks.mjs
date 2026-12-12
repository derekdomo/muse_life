// AUDIT-12 schema / migration CHECK-constraint audit.
//
// Read-only. For each app, checks the Drizzle declarations in
// server/src/schema.ts against the net CHECK constraints produced by
// statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies, the one CREATE TABLE ... AS
// SELECT * FROM <table> backup shape (SQLite copies column names
// only, never CHECK constraints), DROP TABLE (its CHECKs die with
// it, which is how the temporary ok = 1 guard table and every
// rebuilt workouts table leave the net set), ALTER TABLE ... RENAME
// TO (CHECKs follow), and column ADD / DROP / RENAME (a column
// rename rewrites the CHECK on it). This closes the CHECK gap the
// plain-index gate (audit-schema-migration-plain-indexes.mjs)
// explicitly left open; the pinned scaffold `entries` legacy tables
// are shared with the table-set gate and their columns are not
// compared, since no schema declares them, although a net CHECK on
// one would still be part of the net set and fail the pinned-set
// check.
//
// Only the CHECK shapes the repository actually uses are supported:
// a column-level CHECK (<column> IN ('a', ...)) over string literals
// and the temporary-guard CHECK (<column> = <integer>), in a CREATE
// TABLE column entry or an ALTER TABLE ... ADD COLUMN. Table-level
// CHECKs, CONSTRAINT-named CHECKs, a second CHECK on one column, a
// CHECK naming another column, and every other expression fail
// closed, and every CHECK token outside comments and strings must
// be accounted for in one of those positions, so a CHECK hiding in
// an index, trigger, or unparsed statement fails instead of being
// silently skipped. The net CHECKs are pinned exactly below (app,
// table, column, ordered allowed values), so a new, dropped, or
// re-valued CHECK fails instead of drifting silently.
//
// Schema side: no schema declares a Drizzle check() constraint, and
// any bare check(...) call or named drizzle-orm import of check
// fails closed rather than being pretended reconciled. What schema
// does declare is text(..., { enum: [...] }) type-level enums
// (inline, multiline, Chinese literals, or a top-level const string
// array such as STAGES); every enum: token must be accounted for in
// a column entry. Each net CHECK must name a real schema table and
// column whose schema enum equals the CHECK allowed values exactly,
// in order. Most schema enums have no CHECK at all -- they are
// type-level contracts only -- so this gate counts them honestly
// (total, with CHECK, without CHECK) and never claims the two sets
// are equal.
//
// Fail-closed parsing: comments and string literals never count as
// code or DDL on either side, and every sqliteTable( declaration,
// every column builder, and every CREATE TABLE, DROP TABLE, and
// ALTER TABLE must be accounted for in a supported shape. Replay
// anomalies (dropping a CHECK-constrained column, renaming what
// does not exist, and the like) fail the gate. CREATE TABLE IF NOT
// EXISTS on an existing name is a no-op for the net set, matching
// SQLite, although its shapes are still checked and its CHECKs
// still appear in the historical list; a DROP TABLE IF EXISTS no-op
// is recorded as one. Any other AS SELECT shape is unparsed and
// fails.
//
// This is a repository-shape gate: it does not execute migrations or
// SQL, inspect any database or stored data, replay triggers or
// views, or prove that a live artifact copy matches the repository.
// Evidence contains table, column, and constraint identifiers, enum
// literals, and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

// Net migrated CHECK constraints, pinned exactly from a real run of
// this gate. Recorded as-is: adding, removing, or changing one, or
// declaring one in schema with Drizzle check(), is its own decision
// and must update this list (and teach this gate the declaration
// shape) in the same change.
export const KNOWN_NET_CHECKS = {
  'health-dashboard': [
    { table: 'refresh_state', column: 'source', kind: 'in', values: ['health', 'strength'] },
    { table: 'refresh_state', column: 'status', kind: 'in', values: ['idle', 'running', 'success', 'error'] },
  ],
  'workout-log': [
    { table: 'body_measurements', column: 'weight_unit', kind: 'in', values: ['lb', 'kg'] },
    { table: 'readiness_tip_sync_state', column: 'status', kind: 'in', values: ['idle', 'running', 'success', 'error'] },
    { table: 'workouts', column: 'routine', kind: 'in', values: ['push', 'pull', 'legs', 'shoulder', 'home_posture', 'home_snowboard'] },
    { table: 'workouts', column: 'unit', kind: 'in', values: ['lb', 'kg'] },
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
// counted as code, while table, column, enum, and import-source
// strings stay recoverable through the placeholder map. An
// interpolated template literal fails closed rather than being
// half-lexed.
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

// Bare calls to `name`, the Drizzle check-declaration shape. A member
// call (row.check()), a longer identifier (checkin, myCheck), a
// function definition, and a name that is never called are ordinary
// code and never count; comments and strings are already gone by
// the time this runs.
function bareCalls(text, name) {
  return [...text.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, 'g'))]
    .filter((m) => !/\bfunction\s*\*?\s*$/.test(text.slice(0, m.index)))
    .length;
}

// check named imports from drizzle-orm, aliased or not, so an aliased
// declaration cannot slip past the bare-call check.
function drizzleCheckImports(text, strings) {
  const imports = [];
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"(__MUSE_STRING_\d+__)"/g)) {
    if (!(strings.get(m[2]) ?? '').includes('drizzle-orm')) continue;
    for (const part of m[1].split(',')) {
      const original = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (original === 'check') imports.push(original);
    }
  }
  return imports;
}

// Ordered string literals of an array body, or null for any other
// shape (identifiers, numbers, spreads, empty or repeated values).
function parseStringArray(body, strings) {
  const values = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^"(__MUSE_STRING_\d+__)"$/);
    if (!m) return null;
    values.push(strings.get(m[1]) ?? '');
  }
  return values.length > 0 && new Set(values).size === values.length ? values : null;
}

// Top-level const string arrays, `const NAME = ['a', ...] as const;`
// or without export / as const, so { enum: STAGES } resolves. A const
// whose array is not plain string literals is simply not resolvable
// and an enum naming it fails closed.
function constStringArrays(text, strings) {
  const arrays = new Map();
  for (const m of text.matchAll(new RegExp(
    `(?:export\\s+)?const\\s+(${JS_IDENT})\\s*=\\s*\\[`, 'g',
  ))) {
    const body = balancedBody(text, m.index + m[0].length - 1, '[', ']');
    if (body === null) continue;
    const values = parseStringArray(body, strings);
    if (values) arrays.set(m[1], values);
  }
  return arrays;
}

// The { enum: ... } of one column entry: an inline string array
// (multiline included) or a top-level const string array. Returns
// undefined when the entry has no enum, null when it has one this
// gate cannot parse.
function columnEnum(entry, strings, arrays) {
  const m = entry.match(/\benum\s*:\s*/);
  if (!m) return undefined;
  const rest = entry.slice(m.index + m[0].length);
  if (rest.startsWith('[')) {
    const body = balancedBody(rest, 0, '[', ']');
    return body === null ? null : parseStringArray(body, strings);
  }
  const ref = rest.match(new RegExp(`^(${JS_IDENT})\\b`));
  return ref && arrays.has(ref[1]) ? [...arrays.get(ref[1])] : null;
}

// [{ variable, table, columns: [{ property, name, enumValues }] }] in
// declaration order (enumValues null when the column declares no
// enum), the schema check-declaration counts (bare calls plus named
// drizzle-orm imports), enum token counts, and declaration and
// unsupported-shape counts.
export function schemaChecks(schemaText) {
  const lexed = lexTypeScript(schemaText ?? '');
  const { text, strings } = lexed;
  const unsupported = [...lexed.unsupported];
  const arrays = constStringArrays(text, strings);
  const declared = [...text.matchAll(/\bsqliteTable\s*\(/g)].length;
  const enumTokensSeen = [...text.matchAll(/\benum\s*:/g)].length;
  let enumTokensAccounted = 0;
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
      enumTokensAccounted += [...trimmed.matchAll(/\benum\s*:/g)].length;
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
      const enumValues = columnEnum(trimmed, strings, arrays);
      if (enumValues === null) unsupported.push(`${table}.${name}:unparsed-enum`);
      columns.push({ property, name, enumValues: enumValues ?? null });
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*"__MUSE_STRING_\d+__"/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    tables.push({ variable, table, columns });
  }
  if (new Set(tables.map((t) => t.variable)).size !== tables.length) {
    unsupported.push('schema:duplicate-table-variable');
  }
  if (enumTokensAccounted !== enumTokensSeen) {
    unsupported.push(`schema:enum-tokens:${enumTokensAccounted}/${enumTokensSeen}-accounted`);
  }
  return {
    declared,
    tables,
    checkCalls: bareCalls(text, 'check'),
    checkImports: drizzleCheckImports(text, strings),
    enumTokensSeen,
    enumTokensAccounted,
    unsupported,
  };
}

// Blank SQL comments, replace every string literal with a placeholder
// (CHECK allowed values stay recoverable), and unquote plain quoted
// identifiers, so a token inside a comment or a string can never be
// counted as DDL. A quoted identifier that is not a plain identifier
// fails closed.
function lexSql(text, fileName, unsupported) {
  const strings = new Map();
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
      let value = '';
      let closed = false;
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") { value += "'"; i += 2; }
        else if (text[i] === "'") { closed = true; i += 1; break; }
        else { value += text[i]; i += 1; }
      }
      if (!closed) unsupported.push(`${fileName}:unclosed-string`);
      const key = `__MUSE_STRING_${strings.size}__`;
      strings.set(key, value);
      out += `"${key}"`;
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
  return { text: out, strings };
}

const checkTokens = (text) => [...text.matchAll(/\bCHECK\b/gi)].length;

// The one supported column-level CHECK of an entry, or null. Every
// CHECK token in the entry is accounted for here; a CONSTRAINT name,
// a second CHECK, a CHECK naming another column, repeated or
// non-string IN values, and every other expression fail closed.
function columnCheck(entry, table, column, strings, unsupported, counter) {
  const tokens = checkTokens(entry);
  counter.accounted += tokens;
  if (tokens === 0) return null;
  if (tokens > 1) {
    unsupported.push(`${table}.${column}:multiple-checks`);
    return null;
  }
  if (/\bCONSTRAINT\b/i.test(entry)) {
    unsupported.push(`${table}.${column}:named-check`);
    return null;
  }
  const inMatch = entry.match(new RegExp(
    `\\bCHECK\\s*\\(\\s*(${IDENT})\\s+IN\\s*\\(([^()]*)\\)\\s*\\)`, 'i',
  ));
  if (inMatch) {
    const values = parseStringArray(inMatch[2], strings);
    if (inMatch[1] !== column || !values) {
      unsupported.push(`${table}.${column}:unparsed-check`);
      return null;
    }
    return { column, kind: 'in', values };
  }
  const equals = entry.match(new RegExp(
    `\\bCHECK\\s*\\(\\s*(${IDENT})\\s*=\\s*(-?\\d+)\\s*\\)`, 'i',
  ));
  if (equals && equals[1] === column) {
    return { column, kind: 'equals', value: Number(equals[2]) };
  }
  unsupported.push(`${table}.${column}:unparsed-check`);
  return null;
}

function createTableBody(body, table, strings, unsupported, counter) {
  const columns = [];
  const checks = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^(${IDENT})`));
    if (!m) {
      counter.accounted += checkTokens(trimmed);
      unsupported.push(`${table}:unparsed-table-entry`);
      continue;
    }
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) {
      const tokens = checkTokens(trimmed);
      counter.accounted += tokens;
      if (tokens > 0) unsupported.push(`${table}:table-level-check`);
      continue;
    }
    if (columns.includes(m[1])) unsupported.push(`${table}.${m[1]}:duplicate-column`);
    columns.push(m[1]);
    const check = columnCheck(trimmed, table, m[1], strings, unsupported, counter);
    if (check) checks.push(check);
  }
  return { columns, checks };
}

// Net { tables } after replaying DDL in file order, plus event,
// CREATE and CHECK-token parse, unsupported, historical and removed
// CHECK, and no-op counts. tables: Map name -> { columns, checks },
// a check being { column, kind: 'in', values } or
// { column, kind: 'equals', value }.
export function replayMigrationChecks(sqlFiles) {
  const tables = new Map();
  const unsupported = [];
  const historicalChecks = [];
  const removedChecks = [];
  const createTableNoOps = [];
  const dropTableNoOps = [];
  const eventsByType = {
    createTable: 0,
    createTableAsSelectStar: 0,
    dropTable: 0,
    renameTable: 0,
    addColumn: 0,
    dropColumn: 0,
    renameColumn: 0,
  };
  let events = 0;
  let createTableSeen = 0;
  let createTableParsed = 0;
  let checkTokensSeen = 0;
  let checkTokensAccounted = 0;
  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const lexed = lexSql(text, fileName, unsupported);
    const sql = lexed.text;
    const counter = { accounted: 0 };
    const fileCheckTokens = checkTokens(sql);
    checkTokensSeen += fileCheckTokens;
    createTableSeen += [...sql.matchAll(/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+|VIRTUAL\s+)?TABLE\b/gi)].length;
    const alterSeen = [...sql.matchAll(/\bALTER\s+TABLE\b/gi)].length;
    const dropTableSeen = [...sql.matchAll(/\bDROP\s+TABLE\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createTableParsed += 1;
      const parsed = createTableBody(body, m[2], lexed.strings, unsupported, counter);
      for (const check of parsed.checks) {
        historicalChecks.push({ file: fileName, table: m[2], ...check });
      }
      found.push({
        at: m.index, op: 'createTable', table: m[2], ifNotExists: Boolean(m[1]), ...parsed,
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
        const check = columnCheck(
          `${m[2]}${m[3]}`, m[1], m[2], lexed.strings, unsupported, counter,
        );
        if (check) historicalChecks.push({ file: fileName, table: m[1], ...check });
        found.push({ at: m.index, op: 'addColumn', table: m[1], column: m[2], check });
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
    checkTokensAccounted += counter.accounted;
    if (counter.accounted !== fileCheckTokens) {
      unsupported.push(`${fileName}:check-tokens:${counter.accounted}/${fileCheckTokens}-accounted`);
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
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      eventsByType[event.op] += 1;
      if (event.op === 'createTable' || event.op === 'createTableAsSelectStar') {
        if (tables.has(event.table)) {
          if (event.ifNotExists) createTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:create-existing-table`);
        } else if (event.op === 'createTable') {
          tables.set(event.table, {
            columns: [...event.columns],
            checks: event.checks.map((c) => ({ ...c })),
          });
        } else if (!tables.has(event.source)) {
          unsupported.push(`${event.table}:as-select-missing-source:${event.source}`);
        } else {
          tables.set(event.table, {
            columns: [...tables.get(event.source).columns], checks: [],
          });
        }
      } else if (event.op === 'dropTable') {
        if (!tables.has(event.table)) {
          if (event.ifExists) dropTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:drop-missing-table`);
        } else {
          for (const check of tables.get(event.table).checks) {
            removedChecks.push({ table: event.table, ...check, removedBy: 'drop-table' });
          }
          tables.delete(event.table);
        }
      } else if (event.op === 'renameTable') {
        if (!tables.has(event.table)) unsupported.push(`${event.table}:rename-missing-table`);
        else if (tables.has(event.to)) unsupported.push(`${event.table}:rename-to-existing-table:${event.to}`);
        else {
          tables.set(event.to, tables.get(event.table));
          tables.delete(event.table);
        }
      } else if (event.op === 'addColumn') {
        const table = tables.get(event.table);
        if (!table) unsupported.push(`${event.table}:add-column-missing-table`);
        else if (table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:add-existing-column`);
        } else {
          table.columns.push(event.column);
          if (event.check) table.checks.push({ ...event.check });
        }
      } else if (event.op === 'dropColumn') {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:drop-missing-column`);
        } else {
          if (table.checks.some((c) => c.column === event.column)) {
            unsupported.push(`${event.table}.${event.column}:drop-check-constrained-column`);
          }
          table.columns = table.columns.filter((c) => c !== event.column);
          table.checks = table.checks.filter((c) => c.column !== event.column);
        }
      } else {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:rename-missing-column`);
        } else if (table.columns.includes(event.to)) {
          unsupported.push(`${event.table}.${event.column}:rename-to-existing-column:${event.to}`);
        } else {
          table.columns = table.columns.map((c) => (c === event.column ? event.to : c));
          for (const check of table.checks) {
            if (check.column === event.column) check.column = event.to;
          }
        }
      }
    }
  }
  return {
    tables, events, eventsByType,
    createTableSeen, createTableParsed,
    checkTokensSeen, checkTokensAccounted,
    unsupported, historicalChecks, removedChecks,
    createTableNoOps, dropTableNoOps,
  };
}

const canonical = (check) => (check.kind === 'in'
  ? { table: check.table, column: check.column, kind: 'in', values: [...check.values] }
  : { table: check.table, column: check.column, kind: 'equals', value: check.value });
const sortChecks = (list) => list.map(canonical).sort((a, b) => (
  JSON.stringify(a).localeCompare(JSON.stringify(b))
));

// Every net CHECK constraint, canonical and sorted.
export function netChecks(migrated) {
  return sortChecks([...migrated.tables.entries()]
    .flatMap(([table, net]) => net.checks.map((check) => ({ table, ...check }))));
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const describe = (check) => (check.kind === 'in'
  ? `${check.table}.${check.column} IN (${check.values.join(', ')})`
  : `${check.table}.${check.column} = ${check.value}`);

export function auditSchemaMigrationChecks(
  apps,
  knownLegacy = KNOWN_LEGACY_TABLES,
  knownNetChecks = KNOWN_NET_CHECKS,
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
    const schema = schemaChecks(schemaText ?? '');
    const migrated = replayMigrationChecks(sqlFiles ?? []);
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

    const net = netChecks(migrated);
    const pinned = sortChecks(knownNetChecks[app] ?? []);
    const invalidCheckReferences = net.filter((check) => {
      const table = migrated.tables.get(check.table);
      return !table || !table.columns.includes(check.column);
    });
    const schemaColumn = (table, column) => schema.tables
      .find((t) => t.table === table)?.columns.find((c) => c.name === column);
    const enumMismatches = [];
    for (const check of net) {
      const column = schemaColumn(check.table, check.column);
      if (!column) enumMismatches.push(`${describe(check)}:no-schema-column`);
      else if (check.kind !== 'in') enumMismatches.push(`${describe(check)}:not-an-in-check`);
      else if (!column.enumValues) enumMismatches.push(`${describe(check)}:schema-column-has-no-enum`);
      else if (!sameList(column.enumValues, check.values)) {
        enumMismatches.push(`${describe(check)}:schema-enum-(${column.enumValues.join(', ')})`);
      }
    }
    const schemaEnums = schema.tables.flatMap(({ table, columns }) => columns
      .filter((c) => c.enumValues)
      .map((c) => ({ table, column: c.name, values: c.enumValues })));
    const checked = new Set(net.map((c) => `${c.table}.${c.column}`));
    const schemaEnumsWithCheck = schemaEnums.filter((e) => checked.has(`${e.table}.${e.column}`));
    const schemaEnumsWithoutCheck = schemaEnums.filter((e) => !checked.has(`${e.table}.${e.column}`));
    const schemaCheckDeclarations = schema.checkCalls + schema.checkImports.length;

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:schema_declares_no_check_constraints`, schemaCheckDeclarations === 0,
      schemaCheckDeclarations === 0
        ? 'schema declares no CHECK constraint: 0 bare check(...) calls, 0 drizzle-orm check imports'
        : `schema CHECK declarations this gate cannot reconcile: ${schema.checkCalls} bare check(...) call(s), `
          + `drizzle-orm check imports [${schema.checkImports.join(', ')}]`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_table_parsed`,
      migrated.createTableSeen > 0 && migrated.createTableSeen === migrated.createTableParsed,
      `${migrated.createTableParsed}/${migrated.createTableSeen} CREATE TABLE statement(s) parsed`);
    record(`${app}:every_check_token_accounted`,
      migrated.checkTokensSeen === migrated.checkTokensAccounted,
      `${migrated.checkTokensAccounted}/${migrated.checkTokensSeen} CHECK token(s) outside comments and strings accounted for`);
    record(`${app}:check_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, enum, table DDL, and CHECK shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:net_check_references_exist`, invalidCheckReferences.length === 0,
      invalidCheckReferences.length === 0
        ? `every one of ${net.length} net CHECK(s) references a real migrated table and column`
        : `CHECKs with missing references: [${invalidCheckReferences.map(describe).join('; ')}]`);
    record(`${app}:net_checks_match_schema_enums`, enumMismatches.length === 0,
      enumMismatches.length === 0
        ? `every net CHECK column exists in schema with an exactly equal ordered enum; `
          + `${schemaEnums.length} schema enum(s), ${schemaEnumsWithCheck.length} with a CHECK, `
          + `${schemaEnumsWithoutCheck.length} type-level only, without one`
        : `CHECK / schema enum drift: [${enumMismatches.join('; ')}]`);
    record(`${app}:net_checks_are_pinned`,
      JSON.stringify(net) === JSON.stringify(pinned),
      JSON.stringify(net) === JSON.stringify(pinned)
        ? `net CHECKs are exactly the pinned set [${pinned.map(describe).join('; ')}]`
        : `net CHECKs [${net.map(describe).join('; ')}] != pinned [${pinned.map(describe).join('; ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      schemaCheckCallCount: schema.checkCalls,
      schemaCheckImports: schema.checkImports,
      schemaEnumCount: schemaEnums.length,
      schemaEnumWithCheckCount: schemaEnumsWithCheck.length,
      schemaEnumWithoutCheckCount: schemaEnumsWithoutCheck.length,
      schemaEnumsWithCheck,
      schemaEnumsWithoutCheck,
      historicalCheckCount: migrated.historicalChecks.length,
      historicalChecks: migrated.historicalChecks,
      netCheckCount: net.length,
      netChecks: net,
      removedChecks: migrated.removedChecks,
      invalidCheckReferences,
      enumMismatches,
      createTableNoOps: migrated.createTableNoOps,
      dropTableNoOps: migrated.dropTableNoOps,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      ddlEventsByType: migrated.eventsByType,
      createTableCount: migrated.createTableSeen,
      checkTokenCount: migrated.checkTokensSeen,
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
  const result = auditSchemaMigrationChecks(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema enums and check declarations vs net migrated CHECK constraints (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    schemaCheckCallCount: sum('schemaCheckCallCount'),
    schemaEnumCount: sum('schemaEnumCount'),
    schemaEnumWithCheckCount: sum('schemaEnumWithCheckCount'),
    schemaEnumWithoutCheckCount: sum('schemaEnumWithoutCheckCount'),
    historicalCheckCount: sum('historicalCheckCount'),
    netCheckCount: sum('netCheckCount'),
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
    checkTokenCount: sum('checkTokenCount'),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only a column-level CHECK (<column> IN (...)) over string literals and the temporary-guard CHECK (<column> = <integer>) are supported, in a CREATE TABLE column entry or an ALTER TABLE ... ADD COLUMN; table-level CHECKs, CONSTRAINT-named CHECKs, a second CHECK on one column, a CHECK naming another column, and every other expression fail closed rather than being compared, and every CHECK token outside comments and strings must be accounted for. Triggers and views are not replayed, indexes belong to the index gates, and identifiers are compared as written.',
      'Most schema enums have no CHECK and are type-level contracts only; this gate counts them and proves each net CHECK equals its schema enum in order, never that the two sets are equal or that stored values obey either. No schema declares a Drizzle check() constraint, and any bare check(...) call or named drizzle-orm import of check fails closed instead of being reconciled. Adding, removing, or changing a CHECK is its own decision.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared; a net CHECK on one would still enter the net set and fail the pinned-set check.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-checks: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.schemaEnumCount} schema enums (${evidence.schemaEnumWithCheckCount} with a CHECK, `
    + `${evidence.schemaEnumWithoutCheckCount} without), `
    + `${evidence.historicalCheckCount} historical CHECKs, ${evidence.netCheckCount} net CHECKs, `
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
