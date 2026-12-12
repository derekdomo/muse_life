// AUDIT-12 schema / migration foreign-key audit.
//
// Read-only. For each app, compares the Drizzle column
// .references(() => table.column, ...) declarations in
// server/src/schema.ts with the net foreign keys produced by
// statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies (inline REFERENCES and table
// FOREIGN KEY constraints, each optionally CONSTRAINT-named),
// DROP TABLE, ALTER TABLE ... RENAME TO, and column ADD (including
// an inline REFERENCES on the new column) / DROP / RENAME. This
// closes the foreign-key gap the unique-constraint gate
// (audit-schema-migration-unique.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with the
// table-set gate and their columns are not compared, since no schema
// declares them, although a foreign key on one would still be part
// of the net set and fail the equality check.
//
// Equality is semantic and exact: child table and ordered child
// columns, parent table and ordered parent columns, and the
// normalized ON DELETE / ON UPDATE actions, with an omitted action
// meaning SQLite's NO ACTION on both sides. The SQL constraint kind
// and name are recorded in the evidence but not compared, because a
// Drizzle .references() declares neither. Table and column renames
// rewrite the foreign keys that reference them, matching modern
// SQLite with legacy_alter_table off (a PRAGMA legacy_alter_table
// fails closed); dropping a parent table leaves the child foreign
// key naming it, so a drop-and-rename parent rebuild keeps the key,
// while dropping a child table removes its keys. The one CREATE
// TABLE ... AS SELECT * FROM <table> backup shape copies column
// names only, because SQLite CREATE TABLE AS SELECT does not carry
// over foreign keys; any other AS SELECT shape is unparsed and
// fails. CREATE TABLE IF NOT EXISTS on an existing table is a no-op
// for the net set, matching SQLite, although its shapes are still
// checked.
//
// Fail-closed parsing: comments and string literals never count on
// either side, and every sqliteTable( declaration, every column
// builder, every .references / foreignKey / onDelete / onUpdate
// token, every CREATE TABLE, DROP TABLE, and ALTER TABLE, and every
// REFERENCES / FOREIGN KEY / ON DELETE / ON UPDATE token must be
// accounted for in a supported shape. In schema only a single
// .references(() => table.column) per column, with optional literal
// onDelete / onUpdate options, is supported; foreignKey(...), a
// direct or complex callback, unknown options or actions, and an
// unresolvable target fail rather than being guessed at. In SQL an
// implicit parent column list (REFERENCES parent), MATCH,
// DEFERRABLE / INITIALLY, an unknown or repeated action, a composite
// inline reference, and replay anomalies (renaming what does not
// exist, dropping a foreign-key-referenced column, a table foreign
// key over a missing child column, and the like) fail the gate. A
// composite table FOREIGN KEY is replayed faithfully, so it shows up
// as drift against a schema that cannot declare it in a supported
// shape. Net foreign keys must also reference real tables and
// columns, with no semantic duplicates.
//
// This is a repository-shape gate: it does not execute migrations or
// SQL, inspect any database or stored data, prove foreign-key
// enforcement was on while a migration ran, compare plain indexes
// or CHECK constraints, or prove that a live artifact copy matches
// the repository. Evidence contains table, column, and constraint
// identifiers and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
const JS_IDENT = '[A-Za-z_$][A-Za-z0-9_$]*';
const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK']);
const ACTIONS = new Set(['NO ACTION', 'RESTRICT', 'SET NULL', 'SET DEFAULT', 'CASCADE']);
const SQL_ACTION = '(?:NO\\s+ACTION|RESTRICT|SET\\s+NULL|SET\\s+DEFAULT|CASCADE)';
const SQL_ACTIONS = `(?:\\s+ON\\s+(?:DELETE|UPDATE)\\s+${SQL_ACTION})*`;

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

const normalizeAction = (value) => {
  const normalized = value.trim().replace(/\s+/g, ' ').toUpperCase();
  return ACTIONS.has(normalized) ? normalized : null;
};
const defaultActions = () => ({ onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });

// Blank TypeScript comments and replace every string literal with a
// placeholder, so a token inside a comment or a string can never be
// counted as code, while table, column, and action strings stay
// recoverable through the placeholder map. An interpolated template
// literal fails closed rather than being half-lexed.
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

function parseSchemaOptions(text, strings, label, unsupported) {
  const actions = defaultActions();
  if (text === undefined || !text.trim()) return actions;
  const seen = new Set();
  const parts = splitTopLevel(text);
  parts.forEach((part, index) => {
    const trimmed = part.trim();
    if (!trimmed) {
      if (index !== parts.length - 1) unsupported.push(`${label}:unparsed-references-option`);
      return;
    }
    const m = trimmed.match(/^(onDelete|onUpdate)\s*:\s*"(__MUSE_STRING_\d+__)"$/);
    if (!m) {
      unsupported.push(`${label}:unparsed-references-option`);
      return;
    }
    if (seen.has(m[1])) unsupported.push(`${label}:duplicate-${m[1]}`);
    seen.add(m[1]);
    const action = normalizeAction(strings.get(m[2]) ?? '');
    if (!action) unsupported.push(`${label}:unknown-${m[1]}-action`);
    else actions[m[1]] = action;
  });
  return actions;
}

const semantic = (fk) => ({
  childTable: fk.childTable,
  childColumns: [...fk.childColumns],
  parentTable: fk.parentTable,
  parentColumns: [...fk.parentColumns],
  onDelete: fk.onDelete,
  onUpdate: fk.onUpdate,
});
const sortForeignKeys = (list) => [...list].sort((a, b) => (
  JSON.stringify(semantic(a)).localeCompare(JSON.stringify(semantic(b)))
));

// [{ variable, table, columns: [{ property, name }] }] in declaration
// order, the resolved schema foreign keys, and declaration and
// unsupported-shape counts.
export function schemaForeignKeys(schemaText) {
  const lexed = lexTypeScript(schemaText ?? '');
  const { text, strings } = lexed;
  const unsupported = [...lexed.unsupported];
  const declared = [...text.matchAll(/\bsqliteTable\s*\(/g)].length;
  const tables = [];
  const pending = [];
  let referencesAccounted = 0;
  let optionTokensAccounted = 0;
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
      const calls = [...trimmed.matchAll(/\.references\b/g)].length;
      referencesAccounted += calls;
      if (calls > 1) unsupported.push(`${table}.${name}:second-references-call`);
      if (calls === 1) {
        const r = trimmed.match(new RegExp(
          `\\.references\\(\\s*\\(\\)\\s*=>\\s*(${JS_IDENT})\\.(${JS_IDENT})\\s*(?:,\\s*\\{([^{}]*)\\}\\s*)?\\)`,
        ));
        if (!r) {
          unsupported.push(`${table}.${name}:unparsed-references-call`);
        } else {
          optionTokensAccounted += [...(r[3] ?? '').matchAll(/\b(?:onDelete|onUpdate)\b/g)].length;
          pending.push({
            childTable: table,
            childColumns: [name],
            targetVariable: r[1],
            targetProperty: r[2],
            ...parseSchemaOptions(r[3], strings, `${table}.${name}`, unsupported),
          });
        }
      }
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*"__MUSE_STRING_\d+__"/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    tables.push({ variable, table, columns });
  }
  if (new Set(tables.map((t) => t.variable)).size !== tables.length) {
    unsupported.push('schema:duplicate-table-variable');
  }
  const referencesSeen = [...text.matchAll(/\.references\b/g)].length;
  if (referencesAccounted !== referencesSeen) {
    unsupported.push(`references-calls:${referencesAccounted}/${referencesSeen}-parsed`);
  }
  const standalone = [...text.matchAll(/\breferences\s*\(/g)].length
    - [...text.matchAll(/\.references\s*\(/g)].length;
  if (standalone > 0) unsupported.push(`standalone-references-calls:${standalone}`);
  const foreignKeyTokens = [...text.matchAll(/\bforeignKeys?\b/g)].length;
  if (foreignKeyTokens > 0) unsupported.push(`foreignKey-tokens:${foreignKeyTokens}`);
  const optionTokensSeen = [...text.matchAll(/\b(?:onDelete|onUpdate)\b/g)].length;
  if (optionTokensAccounted !== optionTokensSeen) {
    unsupported.push(`references-option-tokens:${optionTokensAccounted}/${optionTokensSeen}-parsed`);
  }
  const byVariable = new Map(tables.map((t) => [t.variable, t]));
  const foreignKeys = [];
  for (const fk of pending) {
    const target = byVariable.get(fk.targetVariable);
    const column = target?.columns.find((c) => c.property === fk.targetProperty);
    if (!target) {
      unsupported.push(`${fk.childTable}.${fk.childColumns[0]}:unknown-references-table:${fk.targetVariable}`);
    } else if (!column) {
      unsupported.push(`${fk.childTable}.${fk.childColumns[0]}:unknown-references-column:${fk.targetVariable}.${fk.targetProperty}`);
    } else {
      foreignKeys.push(semantic({
        ...fk, parentTable: target.table, parentColumns: [column.name],
      }));
    }
  }
  return { declared, tables, foreignKeys: sortForeignKeys(foreignKeys), unsupported };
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

const tokenCounts = (text) => ({
  references: [...text.matchAll(/\bREFERENCES\b/gi)].length,
  foreignKey: [...text.matchAll(/\bFOREIGN\s+KEY\b/gi)].length,
  onDelete: [...text.matchAll(/\bON\s+DELETE\b/gi)].length,
  onUpdate: [...text.matchAll(/\bON\s+UPDATE\b/gi)].length,
});
const accountTokens = (stats, text) => {
  const counts = tokenCounts(text);
  for (const key of Object.keys(counts)) stats[key] += counts[key];
  return counts;
};

// Plain identifier column list without repeats, or null for any
// other shape.
function parseColumnList(text) {
  const columns = [];
  for (const part of splitTopLevel(text)) {
    const m = part.trim().match(new RegExp(`^(${IDENT})$`));
    if (!m) return null;
    columns.push(m[1]);
  }
  return columns.length > 0 && new Set(columns).size === columns.length ? columns : null;
}

function parseSqlActions(text, label, unsupported) {
  const actions = defaultActions();
  const seen = new Set();
  for (const m of text.matchAll(new RegExp(`\\bON\\s+(DELETE|UPDATE)\\s+(${SQL_ACTION})\\b`, 'gi'))) {
    const key = m[1].toUpperCase() === 'DELETE' ? 'onDelete' : 'onUpdate';
    if (seen.has(key)) unsupported.push(`${label}:duplicate-${key}`);
    seen.add(key);
    actions[key] = normalizeAction(m[2]);
  }
  return actions;
}

function parseInlineForeignKey(definition, table, column, unsupported) {
  const label = `${table}.${column}`;
  const counts = tokenCounts(definition);
  if (counts.references === 0) {
    if (counts.foreignKey > 0 || counts.onDelete > 0 || counts.onUpdate > 0) {
      unsupported.push(`${label}:foreign-key-token-without-references`);
    }
    return null;
  }
  if (counts.references > 1) {
    unsupported.push(`${label}:second-references`);
    return null;
  }
  if (counts.foreignKey > 0 || /\b(?:MATCH|DEFERRABLE|INITIALLY)\b/i.test(definition)) {
    unsupported.push(`${label}:unsupported-foreign-key-clause`);
    return null;
  }
  const m = definition.match(new RegExp(
    `(?:\\bCONSTRAINT\\s+(${IDENT})\\s+)?\\bREFERENCES\\s+(${IDENT})\\s*\\(\\s*([^()]*)\\)(${SQL_ACTIONS})`, 'i',
  ));
  const parentColumns = m ? parseColumnList(m[3]) : null;
  const actionCounts = m ? tokenCounts(m[4]) : { onDelete: -1, onUpdate: -1 };
  if (!m || !parentColumns || parentColumns.length !== 1
    || actionCounts.onDelete !== counts.onDelete
    || actionCounts.onUpdate !== counts.onUpdate) {
    unsupported.push(`${label}:unparsed-inline-foreign-key`);
    return null;
  }
  return {
    childColumns: [column],
    parentTable: m[2],
    parentColumns,
    ...parseSqlActions(m[4], label, unsupported),
    kind: 'inline',
    name: m[1] ?? null,
  };
}

function parseTableForeignKey(entry, table, unsupported) {
  if (/\b(?:MATCH|DEFERRABLE|INITIALLY)\b/i.test(entry)) {
    unsupported.push(`${table}:unsupported-foreign-key-clause`);
    return null;
  }
  const m = entry.match(new RegExp(
    `^(?:CONSTRAINT\\s+(${IDENT})\\s+)?FOREIGN\\s+KEY\\s*\\(\\s*([^()]*)\\)\\s+REFERENCES\\s+(${IDENT})\\s*\\(\\s*([^()]*)\\)(${SQL_ACTIONS})\\s*$`, 'i',
  ));
  const childColumns = m ? parseColumnList(m[2]) : null;
  const parentColumns = m ? parseColumnList(m[4]) : null;
  if (!m || !childColumns || !parentColumns || childColumns.length !== parentColumns.length) {
    unsupported.push(`${table}:unparsed-table-foreign-key`);
    return null;
  }
  return {
    childColumns,
    parentTable: m[3],
    parentColumns,
    ...parseSqlActions(m[5], table, unsupported),
    kind: 'table',
    name: m[1] ?? null,
  };
}

function createTableForeignKeys(body, table, unsupported, stats) {
  const columns = [];
  const foreignKeys = [];
  const tableForeignKeys = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const counts = accountTokens(stats, trimmed);
    const m = trimmed.match(new RegExp(`^(${IDENT})`));
    if (!m) {
      unsupported.push(`${table}:unparsed-table-entry`);
      continue;
    }
    const first = m[1].toUpperCase();
    if (TABLE_CONSTRAINTS.has(first)) {
      if (first === 'FOREIGN' || (first === 'CONSTRAINT' && counts.foreignKey > 0)) {
        const fk = parseTableForeignKey(trimmed, table, unsupported);
        if (fk) tableForeignKeys.push(fk);
      } else if (Object.values(counts).some((n) => n > 0)) {
        unsupported.push(`${table}:foreign-key-token-in-table-constraint`);
      }
      continue;
    }
    if (columns.includes(m[1])) unsupported.push(`${table}.${m[1]}:duplicate-column`);
    columns.push(m[1]);
    const fk = parseInlineForeignKey(trimmed.slice(m[0].length), table, m[1], unsupported);
    if (fk) foreignKeys.push(fk);
  }
  for (const fk of tableForeignKeys) {
    for (const column of fk.childColumns) {
      if (!columns.includes(column)) {
        unsupported.push(`${table}:foreign-key-missing-child-column:${column}`);
      }
    }
    foreignKeys.push(fk);
  }
  return { columns, foreignKeys };
}

const cloneForeignKey = (fk) => ({
  ...fk, childColumns: [...fk.childColumns], parentColumns: [...fk.parentColumns],
});

// Net tables after replaying DDL in file order, plus event, CREATE
// TABLE parse, unsupported, and removed-foreign-key counts.
// tables: Map name -> { columns, foreignKeys } (keys without their
// child table, which is the map key).
export function replayMigrationForeignKeys(sqlFiles) {
  const tables = new Map();
  const unsupported = [];
  const removedForeignKeys = [];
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
  let createSeen = 0;
  let createParsed = 0;
  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = lexSql(text, fileName, unsupported);
    const stats = { references: 0, foreignKey: 0, onDelete: 0, onUpdate: 0 };
    const seen = tokenCounts(sql);
    if (/\bPRAGMA\s+legacy_alter_table\b/i.test(sql)) {
      unsupported.push(`${fileName}:pragma-legacy-alter-table`);
    }
    createSeen += [...sql.matchAll(/\bCREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\b/gi)].length;
    const alterSeen = [...sql.matchAll(/\bALTER\s+TABLE\b/gi)].length;
    const dropTableSeen = [...sql.matchAll(/\bDROP\s+TABLE\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createParsed += 1;
      found.push({
        at: m.index, op: 'createTable', table: m[2], ifNotExists: Boolean(m[1]),
        ...createTableForeignKeys(body, m[2], unsupported, stats),
      });
    }
    for (const m of sql.matchAll(new RegExp(
      `CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+AS\\s+SELECT\\s+\\*\\s+FROM\\s+(${IDENT})(?=\\s*(?:;|$))`, 'gi',
    ))) {
      createParsed += 1;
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
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase()) && m[2].toUpperCase() !== 'REFERENCES') {
        accountTokens(stats, m[3]);
        found.push({
          at: m.index,
          op: 'addColumn',
          table: m[1],
          column: m[2],
          foreignKey: parseInlineForeignKey(m[3], m[1], m[2], unsupported),
        });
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
    if (Object.keys(seen).some((key) => stats[key] !== seen[key])) {
      unsupported.push(
        `${fileName}:foreign-key-tokens:`
        + Object.keys(seen).map((key) => `${key} ${stats[key]}/${seen[key]}`).join(', '),
      );
    }
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      eventsByType[event.op] += 1;
      if (event.op === 'createTable' || event.op === 'createTableAsSelectStar') {
        if (tables.has(event.table)) {
          if (!event.ifNotExists) unsupported.push(`${event.table}:create-existing-table`);
        } else if (event.op === 'createTable') {
          tables.set(event.table, {
            columns: [...event.columns],
            foreignKeys: event.foreignKeys.map(cloneForeignKey),
          });
        } else if (!tables.has(event.source)) {
          unsupported.push(`${event.table}:as-select-missing-source:${event.source}`);
        } else {
          tables.set(event.table, {
            columns: [...tables.get(event.source).columns], foreignKeys: [],
          });
        }
      } else if (event.op === 'dropTable') {
        const table = tables.get(event.table);
        if (!table) {
          if (event.ifExists) dropTableNoOps.push(event.table);
          else unsupported.push(`${event.table}:drop-missing-table`);
        } else {
          for (const fk of table.foreignKeys) {
            removedForeignKeys.push({
              childTable: event.table, ...cloneForeignKey(fk), removedBy: 'drop-table',
            });
          }
          tables.delete(event.table);
        }
      } else if (event.op === 'renameTable') {
        if (!tables.has(event.table)) unsupported.push(`${event.table}:rename-missing-table`);
        else if (tables.has(event.to)) unsupported.push(`${event.table}:rename-to-existing-table:${event.to}`);
        else {
          tables.set(event.to, tables.get(event.table));
          tables.delete(event.table);
          for (const table of tables.values()) {
            for (const fk of table.foreignKeys) {
              if (fk.parentTable === event.table) fk.parentTable = event.to;
            }
          }
        }
      } else if (event.op === 'addColumn') {
        const table = tables.get(event.table);
        if (!table) unsupported.push(`${event.table}:add-column-missing-table`);
        else if (table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:add-existing-column`);
        } else {
          table.columns.push(event.column);
          if (event.foreignKey) table.foreignKeys.push(cloneForeignKey(event.foreignKey));
        }
      } else if (event.op === 'dropColumn') {
        const table = tables.get(event.table);
        if (!table || !table.columns.includes(event.column)) {
          unsupported.push(`${event.table}.${event.column}:drop-missing-column`);
        } else {
          const referenced = table.foreignKeys.some((fk) => fk.childColumns.includes(event.column))
            || [...tables.values()].some((t) => t.foreignKeys.some(
              (fk) => fk.parentTable === event.table && fk.parentColumns.includes(event.column),
            ));
          if (referenced) {
            unsupported.push(`${event.table}.${event.column}:drop-foreign-key-referenced-column`);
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
          for (const fk of table.foreignKeys) fk.childColumns = fk.childColumns.map(swap);
          for (const t of tables.values()) {
            for (const fk of t.foreignKeys) {
              if (fk.parentTable === event.table) fk.parentColumns = fk.parentColumns.map(swap);
            }
          }
        }
      }
    }
  }
  return {
    tables, events, eventsByType, createSeen, createParsed,
    unsupported, removedForeignKeys, dropTableNoOps,
  };
}

// Every net foreign key, canonical and sorted, with its SQL kind and
// constraint name recorded alongside the semantic fields.
export function netForeignKeys(migrated) {
  const net = [];
  for (const [childTable, table] of migrated.tables) {
    for (const fk of table.foreignKeys) {
      net.push({ ...semantic({ childTable, ...fk }), kind: fk.kind, name: fk.name ?? null });
    }
  }
  return sortForeignKeys(net);
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const describe = (fk) => (
  `${fk.childTable}(${fk.childColumns.join(', ')}) -> ${fk.parentTable}(${fk.parentColumns.join(', ')}) `
  + `ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}`
);

function multisetDifference(left, right) {
  const counts = new Map();
  for (const fk of right) {
    const key = JSON.stringify(fk);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return left.filter((fk) => {
    const key = JSON.stringify(fk);
    const count = counts.get(key) ?? 0;
    if (count === 0) return true;
    counts.set(key, count - 1);
    return false;
  });
}

export function auditSchemaMigrationForeignKeys(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaForeignKeys(schemaText ?? '');
    const migrated = replayMigrationForeignKeys(sqlFiles ?? []);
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

    const net = netForeignKeys(migrated);
    const netSemantic = net.map(semantic);
    const schemaOnlyForeignKeys = multisetDifference(schema.foreignKeys, netSemantic);
    const migrationOnlyForeignKeys = multisetDifference(netSemantic, schema.foreignKeys);
    const invalidForeignKeyReferences = net.flatMap((fk) => {
      const child = migrated.tables.get(fk.childTable);
      const parent = migrated.tables.get(fk.parentTable);
      const missingChildColumns = fk.childColumns.filter((c) => !child?.columns.includes(c));
      const missingParentColumns = parent
        ? fk.parentColumns.filter((c) => !parent.columns.includes(c))
        : [...fk.parentColumns];
      return missingChildColumns.length > 0 || !parent || missingParentColumns.length > 0
        ? [{
          ...fk,
          missingChildColumns,
          missingParentTable: !parent,
          missingParentColumns,
        }]
        : [];
    });
    const bySemantic = new Map();
    for (const fk of net) {
      const key = JSON.stringify(semantic(fk));
      bySemantic.set(key, [...(bySemantic.get(key) ?? []), fk]);
    }
    const duplicateForeignKeys = [...bySemantic.values()]
      .filter((group) => group.length > 1)
      .map((group) => ({
        ...semantic(group[0]),
        constraints: group.map((fk) => ({ kind: fk.kind, name: fk.name })),
      }));

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_table_parsed`,
      migrated.createSeen > 0 && migrated.createSeen === migrated.createParsed,
      `${migrated.createParsed}/${migrated.createSeen} CREATE TABLE statement(s) parsed`);
    record(`${app}:foreign_key_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, references call, foreign-key token, and table DDL shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:foreign_key_references_exist`, invalidForeignKeyReferences.length === 0,
      invalidForeignKeyReferences.length === 0
        ? `every one of ${net.length} net foreign key(s) references real child and parent tables and columns`
        : `foreign keys with missing references: ${invalidForeignKeyReferences.map((fk) => `${describe(fk)} missing child columns [${fk.missingChildColumns.join(', ')}]${fk.missingParentTable ? ' parent table' : ''} parent columns [${fk.missingParentColumns.join(', ')}]`).join('; ')}`);
    record(`${app}:no_duplicate_foreign_keys`, duplicateForeignKeys.length === 0,
      duplicateForeignKeys.length === 0
        ? 'no semantic foreign key is declared twice in the net migrated set'
        : `duplicate foreign keys: ${duplicateForeignKeys.map((fk) => `${describe(fk)} x${fk.constraints.length}`).join('; ')}`);
    record(`${app}:foreign_keys_match`,
      schemaOnlyForeignKeys.length === 0 && migrationOnlyForeignKeys.length === 0,
      schemaOnlyForeignKeys.length === 0 && migrationOnlyForeignKeys.length === 0
        ? `all ${schema.foreignKeys.length} schema foreign key(s) equal the net migrated set, child and parent columns and normalized actions included`
        : `foreign-key drift: schema-only [${schemaOnlyForeignKeys.map(describe).join('; ')}] migration-only [${migrationOnlyForeignKeys.map(describe).join('; ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      schemaForeignKeyCount: schema.foreignKeys.length,
      schemaForeignKeys: schema.foreignKeys,
      netForeignKeyCount: net.length,
      netForeignKeysByKind: {
        inline: net.filter((fk) => fk.kind === 'inline').length,
        table: net.filter((fk) => fk.kind === 'table').length,
      },
      netForeignKeys: net,
      schemaOnlyForeignKeys,
      migrationOnlyForeignKeys,
      duplicateForeignKeys,
      invalidForeignKeyReferences,
      removedForeignKeys: migrated.removedForeignKeys,
      dropTableNoOps: migrated.dropTableNoOps,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      ddlEventsByType: migrated.eventsByType,
      createTableCount: migrated.createSeen,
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
  const result = auditSchemaMigrationForeignKeys(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema .references() vs net migrated foreign keys (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    schemaForeignKeyCount: sum('schemaForeignKeyCount'),
    netForeignKeyCount: sum('netForeignKeyCount'),
    netForeignKeysByKind: {
      inline: result.summaries.reduce((n, a) => n + a.netForeignKeysByKind.inline, 0),
      table: result.summaries.reduce((n, a) => n + a.netForeignKeysByKind.table, 0),
    },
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
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only a single schema .references(() => table.column) per column with literal onDelete / onUpdate options is supported; foreignKey(...), direct or complex callbacks, unknown options or actions, implicit SQL parent column lists, MATCH, and DEFERRABLE / INITIALLY fail closed rather than being compared. A composite table FOREIGN KEY is replayed and reported as drift. Plain index columns and CHECK constraints are not compared.',
      'Equality covers child and parent tables and ordered columns plus normalized ON DELETE / ON UPDATE actions (omitted means NO ACTION); the SQL constraint kind and name are recorded but not compared, because Drizzle .references() declares neither. Rename replay assumes modern SQLite with legacy_alter_table off, and this gate does not prove foreign-key enforcement was on while any migration ran.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared; a foreign key on one would still enter the net set and fail equality.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-foreign-keys: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.schemaForeignKeyCount} schema foreign keys, `
    + `${evidence.netForeignKeyCount} net foreign keys `
    + `(${evidence.netForeignKeysByKind.inline} inline, ${evidence.netForeignKeysByKind.table} table), `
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
