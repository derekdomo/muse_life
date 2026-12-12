// AUDIT-12 schema / migration trigger and view audit.
//
// Read-only. For each app, checks the Drizzle declarations in
// server/src/schema.ts against the net triggers and views produced
// by statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies, the one CREATE TABLE ... AS
// SELECT * FROM <table> backup shape (SQLite copies column names
// only, never triggers), DROP TABLE (triggers on it die with it),
// ALTER TABLE ... RENAME TO, column ADD / DROP / RENAME, and
// CREATE / DROP TRIGGER and CREATE / DROP VIEW. This closes the
// trigger/view gap the CHECK gate
// (audit-schema-migration-checks.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with the
// table-set gate and their columns are not compared, since no
// schema declares them, although a net trigger or view on one
// would still be part of the net set and fail the pinned-set check.
//
// Supported shapes, exactly: a trigger is CREATE TRIGGER
// [IF NOT EXISTS] <name> BEFORE|AFTER INSERT|UPDATE|DELETE ON
// <table> FOR EACH ROW [WHEN <expression>] BEGIN <statements> END;
// (CASE ... END inside the body nests), and a view is CREATE VIEW
// [IF NOT EXISTS] <name> [(<column>, ...)] AS SELECT ...; plus
// DROP TRIGGER / DROP VIEW [IF EXISTS] <name>. TEMP / TEMPORARY
// triggers and views, INSTEAD OF triggers, UPDATE OF <column>,
// a missing FOR EACH ROW, schema-qualified names, WITH ... views,
// and every other shape fail closed, and every TRIGGER and VIEW
// token outside comments and strings must be accounted for in one
// of those statements, so a trigger or view hiding in an unparsed
// statement fails instead of being silently skipped. IF NOT EXISTS
// on an existing trigger or view and DROP ... IF EXISTS of a
// missing one are no-ops, matching SQLite, and recorded as such;
// the shapes are still checked and still appear in the historical
// list. This gate is stricter than SQLite in one place on purpose:
// tables, views, and triggers share one name space here, so any
// cross-kind name collision fails closed rather than relying on
// which names SQLite happens to keep apart.
//
// Lifecycle honesty: DROP TABLE removes the triggers on that table,
// and ADD COLUMN on a table an existing trigger or view involves is
// allowed (the one real trigger survives exactly that: a source
// column added to its table three migrations later). Every other
// change that could leave a static definition stale fails closed:
// renaming, dropping a column from, or renaming a column of a
// table an existing trigger or view involves (its target or a
// table it references, whether or not that column is named), and
// dropping a table a trigger references or a view involves.
// Duplicate names, dropping what does not exist without IF EXISTS,
// a trigger whose target table does not exist, and OLD. in an
// INSERT trigger or NEW. in a DELETE trigger also fail.
//
// The net triggers and views are pinned exactly below (trigger:
// name, timing, event, table, normalized WHEN, normalized body;
// view: name, declared columns, normalized SELECT), so a new,
// dropped, or re-defined trigger or view fails instead of drifting
// silently. Normalization collapses whitespace, uppercases SQL
// keywords, and restores string literals; identifiers stay as
// written. Each net trigger's target table, NEW. / OLD. columns,
// and the tables its WHEN and body reference immediately after
// FROM / JOIN / INTO / UPDATE must exist in the net migrated set
// (a referenced net view also counts), and so must each net view's
// referenced tables. Bare column names and comma joins are not
// independently resolved; the exact pinned definition plus the
// schema / migrated column-set equality are the backstop there.
//
// Schema side: no schema declares a view or a trigger, and any bare
// sqliteView(...) or sqliteTrigger(...) call or named drizzle-orm
// import of either fails closed rather than being pretended
// reconciled.
//
// Fail-closed parsing: comments and string literals never count as
// code or DDL on either side, and every sqliteTable( declaration,
// every column builder, and every CREATE TABLE, DROP TABLE, and
// ALTER TABLE must be accounted for in a supported shape. CREATE
// TABLE IF NOT EXISTS on an existing name is a no-op for the net
// set, matching SQLite; a DROP TABLE IF EXISTS no-op is recorded
// as one. Any other AS SELECT table shape is unparsed and fails.
//
// This is a repository-shape gate: it does not execute migrations
// or SQL, inspect any database or stored data, or prove that a
// live artifact copy matches the repository. Evidence contains
// table, column, trigger, and view identifiers, code literals from
// the definitions themselves, and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

// Net migrated triggers, pinned exactly from a real run of this
// gate. The one trigger in the repository guards the family
// request-key ledger: a deleted request key can never be inserted
// again. Recorded as-is: adding, removing, or changing a trigger,
// or declaring one in schema, is its own decision and must update
// this list (and teach this gate the declaration shape) in the same
// change.
export const KNOWN_NET_TRIGGERS = {
  'family-compounding': [
    {
      name: 'family_activities_block_deleted_request_key',
      timing: 'BEFORE',
      event: 'INSERT',
      table: 'family_activities',
      when: 'NEW.request_key IS NOT NULL AND EXISTS (SELECT 1 FROM family_request_keys WHERE request_key = NEW.request_key AND state = \'deleted\')',
      body: 'SELECT RAISE(ABORT, \'request key deleted\');',
    },
  ],
};

// Net migrated views: none, in any app. Adding one is its own
// decision and must pin it here in the same change.
export const KNOWN_NET_VIEWS = {};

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

// Bare calls to `name`, the Drizzle view/trigger declaration shape.
// A member call (row.sqliteView()), a longer identifier, a function
// definition, and a name that is never called are ordinary code and
// never count; comments and strings are already gone by the time
// this runs.
function bareCalls(text, name) {
  return [...text.matchAll(new RegExp(`(?<![\\w$.])${name}\\s*\\(`, 'g'))]
    .filter((m) => !/\bfunction\s*\*?\s*$/.test(text.slice(0, m.index)))
    .length;
}

// sqliteView / sqliteTrigger named imports from drizzle-orm, aliased
// or not, so an aliased declaration cannot slip past the bare-call
// check.
function drizzleViewTriggerImports(text, strings) {
  const imports = [];
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"(__MUSE_STRING_\d+__)"/g)) {
    if (!(strings.get(m[2]) ?? '').includes('drizzle-orm')) continue;
    for (const part of m[1].split(',')) {
      const original = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (original === 'sqliteView' || original === 'sqliteTrigger') imports.push(original);
    }
  }
  return imports;
}

// [{ variable, table, columns: [{ property, name }] }] in
// declaration order, the schema view/trigger declaration counts
// (bare sqliteView / sqliteTrigger calls plus named drizzle-orm
// imports), and declaration and unsupported-shape counts.
export function schemaTriggersViews(schemaText) {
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
    sqliteViewCalls: bareCalls(text, 'sqliteView'),
    sqliteTriggerCalls: bareCalls(text, 'sqliteTrigger'),
    viewTriggerImports: drizzleViewTriggerImports(text, strings),
    unsupported,
  };
}

// Blank SQL comments, replace every string literal with a placeholder
// (definition literals stay recoverable for the normalized pinned
// form), and unquote plain quoted identifiers, so a token inside a
// comment or a string can never be counted as DDL. A quoted
// identifier that is not a plain identifier fails closed.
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

const SQL_KEYWORDS = 'SELECT|FROM|WHERE|AND|OR|NOT|NULL|IS|EXISTS|IN|INSERT|INTO|VALUES|UPDATE|SET|DELETE|REPLACE|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|FULL|ON|AS|CASE|WHEN|THEN|ELSE|END|BEGIN|RAISE|ABORT|IGNORE|FAIL|ROLLBACK|NEW|OLD|GROUP|BY|ORDER|LIMIT|OFFSET|HAVING|DISTINCT|UNION|ALL|BETWEEN|LIKE|GLOB|CAST|COLLATE|ASC|DESC|RETURNING|CONFLICT|DO|NOTHING|EXCLUDED|WITH|RECURSIVE|TRUE|FALSE';

// The pinned form of a definition fragment: keywords uppercased,
// whitespace collapsed, no space before , ) ; . or after ( ., and
// string literals restored (single quotes re-doubled). Identifiers
// and literals stay exactly as written.
function normalizeSql(text, strings) {
  return text
    .replace(new RegExp(`\\b(?:${SQL_KEYWORDS})\\b`, 'gi'), (m) => m.toUpperCase())
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+([,);.])/g, '$1')
    .replace(/([(.])\s+/g, '$1')
    .replace(/"(__MUSE_STRING_\d+__)"/g,
      (m, key) => `'${(strings.get(key) ?? '').replaceAll("'", "''")}'`);
}

// Tables named immediately after FROM / JOIN / INTO / UPDATE in a
// lexed definition fragment. A subquery parenthesis, a comma join's
// later tables, and bare columns are not resolved here; see the
// header for the backstop.
function referencedTables(text) {
  const names = new Set();
  for (const m of text.matchAll(new RegExp(`\\b(?:FROM|JOIN|INTO)\\s+(${IDENT})`, 'gi'))) {
    names.add(m[1]);
  }
  for (const m of text.matchAll(new RegExp(
    `\\bUPDATE\\s+(?:OR\\s+(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)\\s+)?(${IDENT})`, 'gi',
  ))) {
    names.add(m[1]);
  }
  return [...names].sort();
}

const rowColumns = (text, row) => [...new Set(
  [...text.matchAll(new RegExp(`\\b${row}\\s*\\.\\s*(${IDENT})`, 'gi'))].map((m) => m[1]),
)].sort();

// Index of a keyword at parenthesis depth 0 at or after `start`, or
// -1. Comments and strings are already masked, so only real
// parentheses count.
function topLevelKeyword(text, start, keyword) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    else if (depth === 0
      && new RegExp(`^${keyword}\\b`, 'i').test(text.slice(i))
      && !/[\w$]/.test(text[i - 1] ?? '')) return i;
  }
  return -1;
}

// One supported CREATE TRIGGER, from its head match through
// [WHEN ...] BEGIN ... END; , or null (fail closed). CASE ... END
// inside the body nests; a body or WHEN this gate cannot bound is
// never half-parsed.
function parseTrigger(sql, m, strings, unsupported) {
  const name = m[2];
  const rest = sql.slice(m.index + m[0].length);
  let whenText = null;
  let bodyStart = -1;
  const when = rest.match(/^\s+WHEN\s+/i);
  if (when) {
    const beginAt = topLevelKeyword(rest, when[0].length, 'BEGIN');
    if (beginAt === -1) {
      unsupported.push(`${name}:trigger-when-without-begin`);
      return null;
    }
    whenText = rest.slice(when[0].length, beginAt).trim();
    bodyStart = beginAt + 'BEGIN'.length;
  } else {
    const begin = rest.match(/^\s+BEGIN\b/i);
    if (!begin) {
      unsupported.push(`${name}:trigger-without-begin`);
      return null;
    }
    bodyStart = begin[0].length;
  }
  let caseDepth = 0;
  let endAt = -1;
  for (const t of rest.slice(bodyStart).matchAll(/\b(CASE|END)\b/gi)) {
    if (t[1].toUpperCase() === 'CASE') caseDepth += 1;
    else if (caseDepth > 0) caseDepth -= 1;
    else { endAt = bodyStart + t.index; break; }
  }
  if (endAt === -1 || !/^\s*;/.test(rest.slice(endAt + 'END'.length))) {
    unsupported.push(`${name}:trigger-without-end`);
    return null;
  }
  const bodyText = rest.slice(bodyStart, endAt).trim();
  if (!bodyText || (when && !whenText)) {
    unsupported.push(`${name}:empty-trigger-definition`);
    return null;
  }
  const lexed = `${whenText ?? ''} ${bodyText}`;
  return {
    name,
    timing: m[3].toUpperCase(),
    event: m[4].toUpperCase(),
    table: m[5],
    when: whenText === null ? null : normalizeSql(whenText, strings),
    body: normalizeSql(bodyText, strings),
    referencedTables: referencedTables(lexed),
    newColumns: rowColumns(lexed, 'NEW'),
    oldColumns: rowColumns(lexed, 'OLD'),
  };
}

// One supported CREATE VIEW, from its head match through the
// top-level semicolon ending its SELECT, or null (fail closed).
function parseView(sql, m, strings, unsupported) {
  const name = m[2];
  const selectAt = m.index + m[0].length - 'SELECT'.length;
  let depth = 0;
  let semiAt = -1;
  for (let i = selectAt; i < sql.length; i += 1) {
    if (sql[i] === '(') depth += 1;
    else if (sql[i] === ')') depth -= 1;
    else if (sql[i] === ';' && depth === 0) { semiAt = i; break; }
  }
  if (semiAt === -1) {
    unsupported.push(`${name}:view-without-terminator`);
    return null;
  }
  const definitionText = sql.slice(selectAt, semiAt).trim();
  return {
    name,
    columns: m[3] ? m[3].split(',').map((c) => c.trim()) : null,
    definition: normalizeSql(definitionText, strings),
    referencedTables: referencedTables(definitionText),
  };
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

const triggerTokens = (text) => [...text.matchAll(/\bTRIGGER\b/gi)].length;
const viewTokens = (text) => [...text.matchAll(/\bVIEW\b/gi)].length;

// Net { tables, triggers, views } after replaying DDL in file
// order, plus event, CREATE and TRIGGER/VIEW-token parse,
// unsupported, historical and removed trigger/view, and no-op
// counts. tables: Map name -> { columns }; a trigger carries its
// pinned fields plus referencedTables / newColumns / oldColumns, a
// view its pinned fields plus referencedTables.
export function replayMigrationTriggersViews(sqlFiles) {
  const tables = new Map();
  const triggers = new Map();
  const views = new Map();
  const unsupported = [];
  const historicalTriggers = [];
  const historicalViews = [];
  const removedTriggers = [];
  const removedViews = [];
  const createTableNoOps = [];
  const dropTableNoOps = [];
  const createTriggerNoOps = [];
  const dropTriggerNoOps = [];
  const createViewNoOps = [];
  const dropViewNoOps = [];
  const eventsByType = {
    createTable: 0,
    createTableAsSelectStar: 0,
    dropTable: 0,
    renameTable: 0,
    addColumn: 0,
    dropColumn: 0,
    renameColumn: 0,
    createTrigger: 0,
    dropTrigger: 0,
    createView: 0,
    dropView: 0,
  };
  let events = 0;
  let createTableSeen = 0;
  let createTableParsed = 0;
  let triggerTokensSeen = 0;
  let triggerTokensAccounted = 0;
  let viewTokensSeen = 0;
  let viewTokensAccounted = 0;

  // Existing triggers/views a change to `table` could leave stale.
  // A trigger whose target is the table is excluded only when the
  // table itself is dropped, because the trigger dies with it.
  const involving = (table, { exceptTargetTriggers = false } = {}) => [
    ...[...triggers.values()]
      .filter((t) => (t.table === table && !exceptTargetTriggers)
        || t.referencedTables.includes(table))
      .map((t) => `trigger:${t.name}`),
    ...[...views.values()]
      .filter((v) => v.referencedTables.includes(table))
      .map((v) => `view:${v.name}`),
  ].sort();
  const staleGuard = (table, action, options) => {
    const names = involving(table, options);
    if (names.length > 0) {
      unsupported.push(`${table}:${action}-with-existing-${names.join('+')}`);
    }
  };

  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const lexed = lexSql(text, fileName, unsupported);
    const sql = lexed.text;
    const fileTriggerTokens = triggerTokens(sql);
    const fileViewTokens = viewTokens(sql);
    triggerTokensSeen += fileTriggerTokens;
    viewTokensSeen += fileViewTokens;
    createTableSeen += [...sql.matchAll(/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+|VIRTUAL\s+)?TABLE\b/gi)].length;
    const alterSeen = [...sql.matchAll(/\bALTER\s+TABLE\b/gi)].length;
    const dropTableSeen = [...sql.matchAll(/\bDROP\s+TABLE\b/gi)].length;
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
    let fileTriggerAccounted = 0;
    let fileViewAccounted = 0;
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+TRIGGER\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+(BEFORE|AFTER)\\s+(INSERT|UPDATE|DELETE)\\s+ON\\s+(${IDENT})\\s+FOR\\s+EACH\\s+ROW\\b`, 'gi',
    ))) {
      const trigger = parseTrigger(sql, m, lexed.strings, unsupported);
      if (!trigger) continue;
      fileTriggerAccounted += 1;
      found.push({
        at: m.index, op: 'createTrigger', file: fileName,
        ifNotExists: Boolean(m[1]), trigger,
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `DROP\\s+TRIGGER\\s+(IF\\s+EXISTS\\s+)?(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      fileTriggerAccounted += 1;
      found.push({ at: m.index, op: 'dropTrigger', name: m[2], ifExists: Boolean(m[1]) });
    }
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+VIEW\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s*(?:\\(\\s*(${IDENT}(?:\\s*,\\s*${IDENT})*)\\s*\\)\\s*)?AS\\s+(SELECT\\b)`, 'gi',
    ))) {
      const view = parseView(sql, m, lexed.strings, unsupported);
      if (!view) continue;
      fileViewAccounted += 1;
      found.push({
        at: m.index, op: 'createView', file: fileName,
        ifNotExists: Boolean(m[1]), view,
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `DROP\\s+VIEW\\s+(IF\\s+EXISTS\\s+)?(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      fileViewAccounted += 1;
      found.push({ at: m.index, op: 'dropView', name: m[2], ifExists: Boolean(m[1]) });
    }
    triggerTokensAccounted += fileTriggerAccounted;
    viewTokensAccounted += fileViewAccounted;
    if (fileTriggerAccounted !== fileTriggerTokens) {
      unsupported.push(`${fileName}:trigger-tokens:${fileTriggerAccounted}/${fileTriggerTokens}-accounted`);
    }
    if (fileViewAccounted !== fileViewTokens) {
      unsupported.push(`${fileName}:view-tokens:${fileViewAccounted}/${fileViewTokens}-accounted`);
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
        } else if (views.has(event.table) || triggers.has(event.table)) {
          unsupported.push(`${event.table}:create-table-name-collision`);
        } else if (event.op === 'createTable') {
          tables.set(event.table, { columns: [...event.columns] });
        } else if (!tables.has(event.source)) {
          unsupported.push(`${event.table}:as-select-missing-source:${event.source}`);
        } else {
          tables.set(event.table, { columns: [...tables.get(event.source).columns] });
        }
      } else if (event.op === 'dropTable') {
        if (!tables.has(event.table)) {
          if (event.ifExists) dropTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:drop-missing-table`);
        } else {
          staleGuard(event.table, 'drop-table', { exceptTargetTriggers: true });
          for (const trigger of [...triggers.values()]) {
            if (trigger.table === event.table) {
              removedTriggers.push({ ...canonicalTrigger(trigger), removedBy: 'drop-table' });
              triggers.delete(trigger.name);
            }
          }
          tables.delete(event.table);
        }
      } else if (event.op === 'renameTable') {
        if (!tables.has(event.table)) unsupported.push(`${event.table}:rename-missing-table`);
        else if (tables.has(event.to) || views.has(event.to) || triggers.has(event.to)) {
          unsupported.push(`${event.table}:rename-to-existing-name:${event.to}`);
        } else {
          staleGuard(event.table, 'rename-table');
          tables.set(event.to, tables.get(event.table));
          tables.delete(event.table);
        }
      } else if (event.op === 'addColumn') {
        // Allowed on a table a trigger or view involves: a new
        // column cannot stale a static definition.
        const table = tables.get(event.table);
        if (!table) unsupported.push(`${event.table}:add-column-missing-table`);
        else if (table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:add-existing-column`);
        } else {
          table.columns.push(event.column);
        }
      } else if (event.op === 'dropColumn') {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:drop-missing-column`);
        } else {
          staleGuard(event.table, 'drop-column');
          table.columns = table.columns.filter((c) => c !== event.column);
        }
      } else if (event.op === 'renameColumn') {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:rename-missing-column`);
        } else if (table.columns.includes(event.to)) {
          unsupported.push(`${event.table}.${event.column}:rename-to-existing-column:${event.to}`);
        } else {
          staleGuard(event.table, 'rename-column');
          table.columns = table.columns.map((c) => (c === event.column ? event.to : c));
        }
      } else if (event.op === 'createTrigger') {
        const { trigger } = event;
        historicalTriggers.push({ file: event.file, ...canonicalTrigger(trigger) });
        if (triggers.has(trigger.name)) {
          if (event.ifNotExists) createTriggerNoOps.push(trigger.name);
          else unsupported.push(`${trigger.name}:create-existing-trigger`);
        } else if (tables.has(trigger.name) || views.has(trigger.name)) {
          unsupported.push(`${trigger.name}:create-trigger-name-collision`);
        } else if (!tables.has(trigger.table)) {
          unsupported.push(`${trigger.name}:trigger-target-missing:${trigger.table}`);
        } else {
          if (trigger.event === 'INSERT' && trigger.oldColumns.length > 0) {
            unsupported.push(`${trigger.name}:old-row-in-insert-trigger`);
          }
          if (trigger.event === 'DELETE' && trigger.newColumns.length > 0) {
            unsupported.push(`${trigger.name}:new-row-in-delete-trigger`);
          }
          triggers.set(trigger.name, trigger);
        }
      } else if (event.op === 'dropTrigger') {
        if (!triggers.has(event.name)) {
          if (event.ifExists) dropTriggerNoOps.push(event.name);
          else unsupported.push(`${event.name}:drop-missing-trigger`);
        } else {
          removedTriggers.push({
            ...canonicalTrigger(triggers.get(event.name)), removedBy: 'drop-trigger',
          });
          triggers.delete(event.name);
        }
      } else if (event.op === 'createView') {
        const { view } = event;
        historicalViews.push({ file: event.file, ...canonicalView(view) });
        if (views.has(view.name)) {
          if (event.ifNotExists) createViewNoOps.push(view.name);
          else unsupported.push(`${view.name}:create-existing-view`);
        } else if (tables.has(view.name) || triggers.has(view.name)) {
          unsupported.push(`${view.name}:create-view-name-collision`);
        } else {
          views.set(view.name, view);
        }
      } else {
        if (!views.has(event.name)) {
          if (event.ifExists) dropViewNoOps.push(event.name);
          else unsupported.push(`${event.name}:drop-missing-view`);
        } else {
          removedViews.push({ ...canonicalView(views.get(event.name)), removedBy: 'drop-view' });
          views.delete(event.name);
        }
      }
    }
  }
  return {
    tables, triggers, views, events, eventsByType,
    createTableSeen, createTableParsed,
    triggerTokensSeen, triggerTokensAccounted,
    viewTokensSeen, viewTokensAccounted,
    unsupported, historicalTriggers, historicalViews,
    removedTriggers, removedViews,
    createTableNoOps, dropTableNoOps,
    createTriggerNoOps, dropTriggerNoOps,
    createViewNoOps, dropViewNoOps,
  };
}

const canonicalTrigger = (t) => ({
  name: t.name,
  timing: t.timing,
  event: t.event,
  table: t.table,
  when: t.when ?? null,
  body: t.body,
});
const canonicalView = (v) => ({
  name: v.name,
  columns: v.columns ? [...v.columns] : null,
  definition: v.definition,
});
const sortByName = (list) => [...list].sort((a, b) => a.name.localeCompare(b.name));

// Every net trigger / view, canonical (the pinned fields) and sorted.
export function netTriggers(migrated) {
  return sortByName([...migrated.triggers.values()].map(canonicalTrigger));
}
export function netViews(migrated) {
  return sortByName([...migrated.views.values()].map(canonicalView));
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const describeTrigger = (t) => `${t.name} ${t.timing} ${t.event} ON ${t.table}`
  + `${t.when ? ` WHEN ${t.when}` : ''} BEGIN ${t.body} END`;
const describeView = (v) => `${v.name}${v.columns ? ` (${v.columns.join(', ')})` : ''} AS ${v.definition}`;

export function auditSchemaMigrationTriggersViews(
  apps,
  knownLegacy = KNOWN_LEGACY_TABLES,
  knownNetTriggers = KNOWN_NET_TRIGGERS,
  knownNetViews = KNOWN_NET_VIEWS,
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
    const schema = schemaTriggersViews(schemaText ?? '');
    const migrated = replayMigrationTriggersViews(sqlFiles ?? []);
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

    const netTriggerList = netTriggers(migrated);
    const netViewList = netViews(migrated);
    const pinnedTriggers = sortByName((knownNetTriggers[app] ?? []).map(canonicalTrigger));
    const pinnedViews = sortByName((knownNetViews[app] ?? []).map(canonicalView));
    const relationExists = (name) => migrated.tables.has(name) || migrated.views.has(name);
    const invalidReferences = [];
    for (const trigger of migrated.triggers.values()) {
      const target = migrated.tables.get(trigger.table);
      if (!target) {
        invalidReferences.push(`trigger:${trigger.name}:missing-target:${trigger.table}`);
      } else {
        for (const column of trigger.newColumns) {
          if (!target.columns.includes(column)) {
            invalidReferences.push(`trigger:${trigger.name}:missing-new-column:${trigger.table}.${column}`);
          }
        }
        for (const column of trigger.oldColumns) {
          if (!target.columns.includes(column)) {
            invalidReferences.push(`trigger:${trigger.name}:missing-old-column:${trigger.table}.${column}`);
          }
        }
      }
      for (const name of trigger.referencedTables) {
        if (!relationExists(name)) {
          invalidReferences.push(`trigger:${trigger.name}:missing-referenced-table:${name}`);
        }
      }
    }
    for (const view of migrated.views.values()) {
      for (const name of view.referencedTables) {
        if (name === view.name) invalidReferences.push(`view:${view.name}:self-reference`);
        else if (!relationExists(name)) {
          invalidReferences.push(`view:${view.name}:missing-referenced-table:${name}`);
        }
      }
    }
    const schemaDeclarations = schema.sqliteViewCalls + schema.sqliteTriggerCalls
      + schema.viewTriggerImports.length;

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:schema_declares_no_views_or_triggers`, schemaDeclarations === 0,
      schemaDeclarations === 0
        ? 'schema declares no view or trigger: 0 bare sqliteView(...) calls, 0 bare sqliteTrigger(...) calls, 0 drizzle-orm sqliteView/sqliteTrigger imports'
        : `schema view/trigger declarations this gate cannot reconcile: ${schema.sqliteViewCalls} bare sqliteView(...) call(s), `
          + `${schema.sqliteTriggerCalls} bare sqliteTrigger(...) call(s), `
          + `drizzle-orm imports [${schema.viewTriggerImports.join(', ')}]`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_table_parsed`,
      migrated.createTableSeen > 0 && migrated.createTableSeen === migrated.createTableParsed,
      `${migrated.createTableParsed}/${migrated.createTableSeen} CREATE TABLE statement(s) parsed`);
    record(`${app}:every_trigger_view_token_accounted`,
      migrated.triggerTokensSeen === migrated.triggerTokensAccounted
        && migrated.viewTokensSeen === migrated.viewTokensAccounted,
      `${migrated.triggerTokensAccounted}/${migrated.triggerTokensSeen} TRIGGER token(s) and `
      + `${migrated.viewTokensAccounted}/${migrated.viewTokensSeen} VIEW token(s) outside comments and strings accounted for`);
    record(`${app}:trigger_view_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, table DDL, trigger, and view shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:net_trigger_view_references_exist`, invalidReferences.length === 0,
      invalidReferences.length === 0
        ? `every one of ${netTriggerList.length} net trigger(s) and ${netViewList.length} net view(s) references real migrated tables and NEW./OLD. columns`
        : `missing references: [${invalidReferences.join('; ')}]`);
    record(`${app}:net_triggers_are_pinned`,
      JSON.stringify(netTriggerList) === JSON.stringify(pinnedTriggers),
      JSON.stringify(netTriggerList) === JSON.stringify(pinnedTriggers)
        ? `net triggers are exactly the pinned set [${pinnedTriggers.map(describeTrigger).join('; ')}]`
        : `net triggers [${netTriggerList.map(describeTrigger).join('; ')}] != pinned [${pinnedTriggers.map(describeTrigger).join('; ')}]`);
    record(`${app}:net_views_are_pinned`,
      JSON.stringify(netViewList) === JSON.stringify(pinnedViews),
      JSON.stringify(netViewList) === JSON.stringify(pinnedViews)
        ? `net views are exactly the pinned set [${pinnedViews.map(describeView).join('; ')}]`
        : `net views [${netViewList.map(describeView).join('; ')}] != pinned [${pinnedViews.map(describeView).join('; ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      schemaSqliteViewCallCount: schema.sqliteViewCalls,
      schemaSqliteTriggerCallCount: schema.sqliteTriggerCalls,
      schemaViewTriggerImports: schema.viewTriggerImports,
      historicalTriggerCount: migrated.historicalTriggers.length,
      historicalTriggers: migrated.historicalTriggers,
      historicalViewCount: migrated.historicalViews.length,
      historicalViews: migrated.historicalViews,
      netTriggerCount: netTriggerList.length,
      netTriggers: netTriggerList,
      netTriggerReferences: sortByName([...migrated.triggers.values()]).map((t) => ({
        name: t.name,
        table: t.table,
        referencedTables: t.referencedTables,
        newColumns: t.newColumns,
        oldColumns: t.oldColumns,
      })),
      netViewCount: netViewList.length,
      netViews: netViewList,
      netViewReferences: sortByName([...migrated.views.values()]).map((v) => ({
        name: v.name,
        referencedTables: v.referencedTables,
      })),
      removedTriggers: migrated.removedTriggers,
      removedViews: migrated.removedViews,
      invalidReferences,
      createTableNoOps: migrated.createTableNoOps,
      dropTableNoOps: migrated.dropTableNoOps,
      createTriggerNoOps: migrated.createTriggerNoOps,
      dropTriggerNoOps: migrated.dropTriggerNoOps,
      createViewNoOps: migrated.createViewNoOps,
      dropViewNoOps: migrated.dropViewNoOps,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      ddlEventsByType: migrated.eventsByType,
      createTableCount: migrated.createTableSeen,
      triggerTokenCount: migrated.triggerTokensSeen,
      viewTokenCount: migrated.viewTokensSeen,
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
  const result = auditSchemaMigrationTriggersViews(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema view/trigger declarations vs net migrated triggers and views (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    schemaSqliteViewCallCount: sum('schemaSqliteViewCallCount'),
    schemaSqliteTriggerCallCount: sum('schemaSqliteTriggerCallCount'),
    schemaViewTriggerImportCount: result.summaries
      .reduce((n, a) => n + a.schemaViewTriggerImports.length, 0),
    historicalTriggerCount: sum('historicalTriggerCount'),
    historicalViewCount: sum('historicalViewCount'),
    netTriggerCount: sum('netTriggerCount'),
    netViewCount: sum('netViewCount'),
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
    triggerTokenCount: sum('triggerTokenCount'),
    viewTokenCount: sum('viewTokenCount'),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only CREATE TRIGGER [IF NOT EXISTS] <name> BEFORE|AFTER INSERT|UPDATE|DELETE ON <table> FOR EACH ROW [WHEN <expression>] BEGIN <statements> END; and CREATE VIEW [IF NOT EXISTS] <name> [(<column>, ...)] AS SELECT ...; plus DROP TRIGGER / DROP VIEW [IF EXISTS] are supported; TEMP / TEMPORARY triggers and views, INSTEAD OF triggers, UPDATE OF <column>, a missing FOR EACH ROW, schema-qualified names, WITH ... views, and every other shape fail closed rather than being compared, and every TRIGGER and VIEW token outside comments and strings must be accounted for. Tables, views, and triggers share one name space in this gate, stricter than SQLite on purpose, so any cross-kind collision fails. Identifiers are compared as written.',
      'Lifecycle is conservative: DROP TABLE removes the triggers on that table and ADD COLUMN on an involved table is allowed, but renaming an involved table, dropping or renaming any column of one (named in the definition or not), or dropping a table a trigger references or a view involves fails closed instead of rewriting the static definition the way SQLite would. A rebuild that drops and recreates a table under a surviving view therefore needs this gate taught, in the same change.',
      'References checked are the trigger target table, its NEW. / OLD. columns, and the tables named immediately after FROM / JOIN / INTO / UPDATE in a WHEN, body, or view SELECT (a referenced net view counts). Bare column names, comma joins, and subquery aliases are not independently resolved; the exact pinned normalized definition plus the schema / migrated column-set equality are the backstop, and neither proves stored data obeys a trigger.',
      'No schema declares a view or a trigger, and any bare sqliteView(...) or sqliteTrigger(...) call or named drizzle-orm import of either fails closed instead of being reconciled. Adding, removing, or changing a trigger or view is its own decision. The pinned legacy entries tables have no schema declaration, so their columns are not compared; a net trigger or view on one would still enter the net set and fail the pinned-set check.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-triggers-views: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.schemaSqliteViewCallCount + evidence.schemaSqliteTriggerCallCount + evidence.schemaViewTriggerImportCount} schema view/trigger declarations, `
    + `${evidence.historicalTriggerCount} historical triggers, ${evidence.netTriggerCount} net triggers, `
    + `${evidence.historicalViewCount} historical views, ${evidence.netViewCount} net views, `
    + `${evidence.triggerTokenCount} TRIGGER tokens, ${evidence.viewTokenCount} VIEW tokens, `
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
