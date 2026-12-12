// AUDIT-12 schema / migration top-level DML audit.
//
// Read-only. For each app, statically replays the tracked drizzle
// SQL files in filename order and, inside a file, in statement
// order: table and column DDL moves the table/column state, and
// every top-level INSERT / UPDATE / DELETE / REPLACE statement is
// checked against the state at its own point in the replay, not
// against the net set. That closes the data-statement gap the
// table, column, and trigger/view gates explicitly left open: a
// seed or backfill written against a table not yet created, already
// dropped, or since renamed, or against a column that did not
// exist yet, fails here even when the net schema is clean. The
// pinned scaffold `entries` legacy tables are shared with the
// table-set gate; their columns are not compared with schema, since
// no schema declares them, but DML against them is still checked
// against the replayed state.
//
// Statement accounting is fail-closed. Comments and string literals
// are masked before anything is counted, so DML inside a comment or
// a string never counts, and a CREATE TRIGGER ... BEGIN ... END;
// statement is one statement whose body is never top-level DML
// (the trigger/view gate pins those definitions exactly). Every
// other top-level statement must parse in a supported shape or the
// gate fails: CREATE TABLE bodies, the one CREATE TABLE ... AS
// SELECT * FROM <table> backup shape, DROP TABLE, ALTER TABLE table
// RENAME and column ADD / DROP / RENAME, CREATE / DROP INDEX,
// CREATE / DROP TRIGGER, and the DML shapes below. Views, PRAGMA,
// transactions, TEMP tables, CTEs (WITH ...), EXPLAIN, and every
// other statement fail rather than being skipped, as does an
// unterminated statement.
//
// Supported DML, exactly:
//   INSERT [OR ABORT|FAIL|IGNORE|REPLACE|ROLLBACK] INTO <table>
//     (<column>, ...) SELECT ... | VALUES (<expression>, ...), ...
//   REPLACE INTO <table> (<column>, ...) SELECT ... | VALUES ...
//   UPDATE [OR ABORT|FAIL|IGNORE|REPLACE|ROLLBACK] <table>
//     SET <column> = <expression>, ... [WHERE <expression>]
//   DELETE FROM <table> [WHERE <expression>]
// An explicit INSERT / REPLACE column list is required (the
// repository has no column-less shape, so one fails closed instead
// of being pretended column-checked), VALUES rows must match its
// arity, and no ON CONFLICT, RETURNING, UPDATE ... FROM, target
// alias, qualified SET column, ORDER BY / LIMIT on UPDATE or
// DELETE, DEFAULT VALUES, parenthesized SELECT, or
// schema-qualified name is accepted.
//
// Checked at the statement point: the target table exists; INSERT /
// REPLACE columns and UPDATE SET left-hand columns exist on it and
// are not repeated; and every source table named after FROM / JOIN
// in the SELECT, VALUES, SET, or WHERE text exists, including
// subqueries, aliases, and comma joins. The only table-valued
// functions accepted are SQLite's json_each / json_tree, recorded
// as functions and never as tables; a subquery table reference
// (FROM (SELECT ...)), an unknown table function, INDEXED BY, and
// a schema-qualified source fail closed. Expressions themselves
// are not resolved: bare or qualified column names inside a SELECT
// list or a WHERE, scalar function names, and the arity of an
// INSERT ... SELECT list are not checked.
//
// This is a repository-shape gate: it does not execute migrations
// or SQL, inspect any database or stored data, or prove that a
// live artifact copy matches the repository. Evidence contains
// app, migration file, table, and column identifiers, statement
// types, and counts only; no SQL literal ever leaves the lexer.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';
import { schemaTriggersViews } from './audit-schema-migration-triggers-views.mjs';

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK']);
const TABLE_FUNCTIONS = new Set(['json_each', 'json_tree']);
// Words that can follow a table reference without being its alias.
const AFTER_TABLE_REF = new Set([
  'WHERE', 'GROUP', 'ORDER', 'LIMIT', 'HAVING', 'WINDOW', 'JOIN',
  'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'FULL', 'NATURAL',
  'ON', 'USING', 'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING',
  'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'INDEXED', 'NOT',
  'VALUES', 'SELECT', 'AS',
]);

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

// Blank SQL comments, replace every string literal with a
// placeholder whose value is never kept, and unquote plain quoted
// identifiers, so a token inside a comment or a string can never be
// counted as a statement and no literal can reach the evidence. A
// quoted identifier that is not a plain identifier fails closed.
// Same lexer as the trigger/view gate, minus the string map this
// gate has no use for.
function lexSql(text, fileName, unsupported) {
  let strings = 0;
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
        if (text[i] === "'" && text[i + 1] === "'") { i += 2; }
        else if (text[i] === "'") { closed = true; i += 1; break; }
        else { i += 1; }
      }
      if (!closed) unsupported.push(`${fileName}:unclosed-string`);
      out += `"__MUSE_STRING_${strings}__"`;
      strings += 1;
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

// Word tokens with their parenthesis depth. Comments and strings
// are already masked, so only real parentheses count.
function wordTokens(text) {
  const tokens = [];
  let depth = 0;
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*|\(|\)/g)) {
    if (m[0] === '(') depth += 1;
    else if (m[0] === ')') depth -= 1;
    else tokens.push({ word: m[0], upper: m[0].toUpperCase(), at: m.index, depth });
  }
  return tokens;
}

const topLevelWords = (text) => wordTokens(text).filter((t) => t.depth === 0);
const hasTopLevelWord = (text, word) => topLevelWords(text).some((t) => t.upper === word);
const hasTopLevelPhrase = (text, first, second) => {
  const words = topLevelWords(text);
  return words.some((t, i) => t.upper === first && words[i + 1]?.upper === second);
};

// True when a CREATE TRIGGER statement has reached the END that
// closes its BEGIN (CASE ... END inside the body nests) and nothing
// follows that END, so the semicolon after it ends the statement
// and the semicolons inside the body never do.
function triggerComplete(text) {
  const tokens = wordTokens(text).filter((t) => t.depth === 0);
  const beginAt = tokens.findIndex((t) => t.upper === 'BEGIN');
  if (beginAt === -1) return false;
  let caseDepth = 0;
  for (const token of tokens.slice(beginAt + 1)) {
    if (token.upper === 'CASE') caseDepth += 1;
    else if (token.upper === 'END') {
      if (caseDepth > 0) caseDepth -= 1;
      else return text.slice(token.at + token.word.length).trim() === '';
    }
  }
  return false;
}

// Top-level statements of one lexed file, semicolons stripped. A
// trailing fragment without a semicolon, or parentheses that never
// balance, fails closed instead of being half-read.
function splitStatements(sql, fileName, unsupported) {
  const statements = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < sql.length; i += 1) {
    const c = sql[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ';' && depth === 0) {
      const text = sql.slice(start, i);
      if (/^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(text)
        && !triggerComplete(text)) continue;
      if (text.trim()) statements.push(text.trim());
      start = i + 1;
    }
  }
  if (depth !== 0) unsupported.push(`${fileName}:unbalanced-parentheses`);
  if (sql.slice(start).trim()) unsupported.push(`${fileName}:unterminated-statement`);
  return statements;
}

const skipSpace = (text, at) => {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
};
const wordAt = (text, at) => text.slice(at).match(new RegExp(`^(${IDENT})`))?.[1] ?? null;

// Source tables and table-valued functions named after FROM / JOIN
// in lexed expression text, in order and with repeats kept,
// including subqueries, aliases, and comma joins. Anything this
// gate cannot resolve exactly -- a subquery table reference, a
// schema-qualified name, an unknown table function, INDEXED BY --
// is recorded unsupported rather than guessed.
function sourceReferences(text, where, unsupported) {
  const tables = [];
  const tableFunctions = [];

  // One table reference (plus any comma-join references after it),
  // returning the index just past what was consumed.
  const tableRef = (from) => {
    let at = skipSpace(text, from);
    if (text[at] === '(') {
      unsupported.push(`${where}:subquery-table-reference`);
      return at + 1;
    }
    const name = wordAt(text, at);
    if (!name) {
      unsupported.push(`${where}:unparsed-table-reference`);
      return at + 1;
    }
    at += name.length;
    at = skipSpace(text, at);
    if (text[at] === '.') {
      unsupported.push(`${where}:schema-qualified-source:${name}`);
      const rest = wordAt(text, skipSpace(text, at + 1));
      return at + 1 + (rest ? rest.length : 0);
    }
    if (text[at] === '(') {
      const body = balancedBody(text, at, '(', ')');
      if (body === null) {
        unsupported.push(`${where}:unclosed-table-function:${name}`);
        return text.length;
      }
      if (!TABLE_FUNCTIONS.has(name.toLowerCase())) {
        unsupported.push(`${where}:unknown-table-function:${name}`);
      } else {
        tableFunctions.push(name.toLowerCase());
      }
      const inner = sourceReferences(body, where, unsupported);
      tables.push(...inner.tables);
      tableFunctions.push(...inner.tableFunctions);
      at += body.length + 2;
    } else {
      tables.push(name);
    }
    at = skipSpace(text, at);
    const next = wordAt(text, at);
    if (next?.toUpperCase() === 'AS') {
      at = skipSpace(text, at + next.length);
      const alias = wordAt(text, at);
      if (!alias) {
        unsupported.push(`${where}:unparsed-table-alias:${name}`);
        return at;
      }
      at += alias.length;
    } else if (next && !AFTER_TABLE_REF.has(next.toUpperCase())) {
      at += next.length;
    }
    at = skipSpace(text, at);
    if (text[at] === '(') {
      unsupported.push(`${where}:table-alias-column-list:${name}`);
      return at;
    }
    const after = wordAt(text, at)?.toUpperCase();
    if (after === 'INDEXED' || after === 'NOT') {
      unsupported.push(`${where}:indexed-by:${name}`);
      return at;
    }
    if (text[at] === ',') return tableRef(at + 1);
    return at;
  };

  const scanner = /\b(?:FROM|JOIN)\b/gi;
  let m = scanner.exec(text);
  while (m) {
    scanner.lastIndex = Math.max(tableRef(m.index + m[0].length), m.index + m[0].length);
    m = scanner.exec(text);
  }
  return { tables, tableFunctions };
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

const CONFLICT = '(?:ABORT|FAIL|IGNORE|REPLACE|ROLLBACK)';

// One supported INSERT / REPLACE, or null (fail closed).
function parseInsert(text, where, unsupported) {
  const m = text.match(new RegExp(
    `^(INSERT|REPLACE)(?:\\s+OR\\s+(${CONFLICT}))?\\s+INTO\\s+(${IDENT})\\s*\\(\\s*(${IDENT}(?:\\s*,\\s*${IDENT})*)\\s*\\)\\s+([\\s\\S]+)$`, 'i',
  ));
  if (!m || (m[1].toUpperCase() === 'REPLACE' && m[2])) return null;
  const rest = m[5].trim();
  if (hasTopLevelPhrase(rest, 'ON', 'CONFLICT') || hasTopLevelWord(rest, 'RETURNING')) {
    return null;
  }
  const columns = m[4].split(',').map((c) => c.trim());
  let shape = null;
  let valuesRowCount = null;
  let valuesArityOk = true;
  if (/^SELECT\b/i.test(rest)) {
    shape = 'select';
  } else if (/^VALUES\b/i.test(rest)) {
    shape = 'values';
    let at = skipSpace(rest, 'VALUES'.length);
    valuesRowCount = 0;
    for (;;) {
      if (rest[at] !== '(') return null;
      const body = balancedBody(rest, at, '(', ')');
      if (body === null || !body.trim()) return null;
      valuesRowCount += 1;
      if (splitTopLevel(body).length !== columns.length) valuesArityOk = false;
      at = skipSpace(rest, at + body.length + 2);
      if (at >= rest.length) break;
      if (rest[at] !== ',') return null;
      at = skipSpace(rest, at + 1);
    }
  } else {
    return null;
  }
  const sources = sourceReferences(rest, where, unsupported);
  return {
    type: m[1].toUpperCase(),
    conflict: m[2]?.toUpperCase() ?? null,
    table: m[3],
    columns,
    shape,
    valuesRowCount,
    valuesArityOk,
    sourceTables: sources.tables,
    tableFunctions: sources.tableFunctions,
  };
}

// One supported UPDATE, or null (fail closed).
function parseUpdate(text, where, unsupported) {
  const m = text.match(new RegExp(
    `^UPDATE(?:\\s+OR\\s+(${CONFLICT}))?\\s+(${IDENT})\\s+SET\\s+([\\s\\S]+)$`, 'i',
  ));
  if (!m) return null;
  const rest = m[3].trim();
  // A top-level FROM is UPDATE ... FROM, and RETURNING / ORDER /
  // LIMIT at top level are shapes this gate does not read; the same
  // words inside a subquery sit at depth and stay legal.
  if (['FROM', 'RETURNING', 'ORDER', 'LIMIT'].some((w) => hasTopLevelWord(rest, w))) {
    return null;
  }
  const whereToken = topLevelWords(rest).find((t) => t.upper === 'WHERE');
  const setText = (whereToken ? rest.slice(0, whereToken.at) : rest).trim();
  if (whereToken && !rest.slice(whereToken.at + 'WHERE'.length).trim()) return null;
  const columns = [];
  for (const part of splitTopLevel(setText)) {
    const assignment = part.trim().match(new RegExp(`^(${IDENT})\\s*=\\s*(\\S[\\s\\S]*)$`));
    if (!assignment || assignment[2].startsWith('=')) return null;
    columns.push(assignment[1]);
  }
  if (columns.length === 0) return null;
  const sources = sourceReferences(rest, where, unsupported);
  return {
    type: 'UPDATE',
    conflict: m[1]?.toUpperCase() ?? null,
    table: m[2],
    columns,
    shape: whereToken ? 'set-where' : 'set',
    valuesRowCount: null,
    valuesArityOk: true,
    sourceTables: sources.tables,
    tableFunctions: sources.tableFunctions,
  };
}

// One supported DELETE, or null (fail closed). The target's own
// FROM is not a source; only the WHERE text is scanned for sources.
function parseDelete(text, where, unsupported) {
  const m = text.match(new RegExp(
    `^DELETE\\s+FROM\\s+(${IDENT})(?:\\s+WHERE\\s+([\\s\\S]+))?$`, 'i',
  ));
  if (!m) return null;
  const rest = (m[2] ?? '').trim();
  if (['RETURNING', 'ORDER', 'LIMIT'].some((w) => hasTopLevelWord(rest, w))) return null;
  const sources = sourceReferences(rest, where, unsupported);
  return {
    type: 'DELETE',
    conflict: null,
    table: m[1],
    columns: [],
    shape: rest ? 'where' : 'all-rows',
    valuesRowCount: null,
    valuesArityOk: true,
    sourceTables: sources.tables,
    tableFunctions: sources.tableFunctions,
  };
}

// Replay every statement in file and statement order. Returns the
// net tables (Map name -> { columns }), every parsed top-level DML
// statement with its point-in-time verdicts, statement and DDL
// counts, and every unsupported shape or replay anomaly.
export function replayMigrationDml(sqlFiles) {
  const tables = new Map();
  const unsupported = [];
  const dml = [];
  const invalidTargets = [];
  const invalidColumns = [];
  const invalidSources = [];
  const createTableNoOps = [];
  const dropTableNoOps = [];
  const ddlByType = {
    createTable: 0,
    createTableAsSelectStar: 0,
    dropTable: 0,
    renameTable: 0,
    addColumn: 0,
    dropColumn: 0,
    renameColumn: 0,
    createIndex: 0,
    dropIndex: 0,
    createTrigger: 0,
    dropTrigger: 0,
  };
  let statements = 0;
  let accounted = 0;
  let dmlSeen = 0;

  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = lexSql(text, fileName, unsupported);
    splitStatements(sql, fileName, unsupported).forEach((statement, index) => {
      statements += 1;
      const where = `${fileName}#${index + 1}`;
      const head = statement.match(/^([A-Za-z_][A-Za-z0-9_]*)/)?.[1]?.toUpperCase() ?? '';
      let m = null;

      if (['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(head)) {
        dmlSeen += 1;
        const parsed = head === 'UPDATE'
          ? parseUpdate(statement, where, unsupported)
          : head === 'DELETE'
            ? parseDelete(statement, where, unsupported)
            : parseInsert(statement, where, unsupported);
        if (!parsed) {
          unsupported.push(`${where}:unsupported-${head.toLowerCase()}-shape`);
          return;
        }
        accounted += 1;
        const label = `${where}:${parsed.type.toLowerCase()}:${parsed.table}`;
        const target = tables.get(parsed.table);
        if (!target) {
          invalidTargets.push(`${label}:missing-target-table`);
        } else {
          for (const column of parsed.columns) {
            if (!target.columns.includes(column)) {
              invalidColumns.push(`${label}:missing-column:${column}`);
            }
          }
        }
        if (new Set(parsed.columns).size !== parsed.columns.length) {
          invalidColumns.push(`${label}:repeated-column`);
        }
        if (!parsed.valuesArityOk) invalidColumns.push(`${label}:values-arity`);
        for (const source of parsed.sourceTables) {
          if (!tables.has(source)) invalidSources.push(`${label}:missing-source-table:${source}`);
        }
        dml.push({
          file: fileName,
          statement: index + 1,
          type: parsed.type,
          conflict: parsed.conflict,
          table: parsed.table,
          columns: parsed.columns,
          shape: parsed.shape,
          valuesRowCount: parsed.valuesRowCount,
          sourceTables: parsed.sourceTables,
          tableFunctions: parsed.tableFunctions,
        });
      } else if ((m = statement.match(new RegExp(
        `^CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s*\\(`, 'i',
      )))) {
        const body = balancedBody(statement, m[0].length - 1, '(', ')');
        const trailing = body === null
          ? null
          : statement.slice(m[0].length + body.length + 1).trim();
        if (body === null || !/^(?:(?:WITHOUT\s+ROWID|STRICT)(?:\s*,\s*(?:WITHOUT\s+ROWID|STRICT))?)?$/i.test(trailing)) {
          unsupported.push(`${where}:unsupported-create-table-shape`);
          return;
        }
        accounted += 1;
        ddlByType.createTable += 1;
        if (tables.has(m[2])) {
          if (m[1]) createTableNoOps.push(m[2]);
          else unsupported.push(`${m[2]}:create-existing-table`);
        } else {
          tables.set(m[2], { columns: createTableColumns(body, m[2], unsupported) });
        }
      } else if ((m = statement.match(new RegExp(
        `^CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+AS\\s+SELECT\\s+\\*\\s+FROM\\s+(${IDENT})$`, 'i',
      )))) {
        accounted += 1;
        ddlByType.createTableAsSelectStar += 1;
        if (tables.has(m[2])) {
          if (m[1]) createTableNoOps.push(m[2]);
          else unsupported.push(`${m[2]}:create-existing-table`);
        } else if (!tables.has(m[3])) {
          unsupported.push(`${m[2]}:as-select-missing-source:${m[3]}`);
        } else {
          tables.set(m[2], { columns: [...tables.get(m[3]).columns] });
        }
      } else if ((m = statement.match(new RegExp(
        `^DROP\\s+TABLE\\s+(IF\\s+EXISTS\\s+)?(${IDENT})$`, 'i',
      )))) {
        accounted += 1;
        ddlByType.dropTable += 1;
        if (!tables.has(m[2])) {
          if (m[1]) dropTableNoOps.push(m[2]);
          else unsupported.push(`${m[2]}:drop-missing-table`);
        } else {
          tables.delete(m[2]);
        }
      } else if ((m = statement.match(new RegExp(
        `^ALTER\\s+TABLE\\s+(${IDENT})\\s+RENAME\\s+TO\\s+(${IDENT})$`, 'i',
      )))) {
        accounted += 1;
        ddlByType.renameTable += 1;
        if (!tables.has(m[1])) unsupported.push(`${m[1]}:rename-missing-table`);
        else if (tables.has(m[2])) unsupported.push(`${m[1]}:rename-to-existing-name:${m[2]}`);
        else {
          tables.set(m[2], tables.get(m[1]));
          tables.delete(m[1]);
        }
      } else if ((m = statement.match(new RegExp(
        `^ALTER\\s+TABLE\\s+(${IDENT})\\s+ADD\\s+(?:COLUMN\\s+)?(${IDENT})\\b[\\s\\S]*$`, 'i',
      ))) && !TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        accounted += 1;
        ddlByType.addColumn += 1;
        const table = tables.get(m[1]);
        if (!table) unsupported.push(`${m[1]}:add-column-missing-table`);
        else if (table.columns.includes(m[2])) unsupported.push(`${m[1]}.${m[2]}:add-existing-column`);
        else table.columns.push(m[2]);
      } else if ((m = statement.match(new RegExp(
        `^ALTER\\s+TABLE\\s+(${IDENT})\\s+DROP\\s+(?:COLUMN\\s+)?(${IDENT})$`, 'i',
      )))) {
        accounted += 1;
        ddlByType.dropColumn += 1;
        const table = tables.get(m[1]);
        if (!table || !table.columns.includes(m[2])) {
          unsupported.push(`${m[1]}.${m[2]}:drop-missing-column`);
        } else {
          table.columns = table.columns.filter((c) => c !== m[2]);
        }
      } else if ((m = statement.match(new RegExp(
        `^ALTER\\s+TABLE\\s+(${IDENT})\\s+RENAME\\s+(?:COLUMN\\s+)?(${IDENT})\\s+TO\\s+(${IDENT})$`, 'i',
      )))) {
        accounted += 1;
        ddlByType.renameColumn += 1;
        const table = tables.get(m[1]);
        if (!table || !table.columns.includes(m[2])) {
          unsupported.push(`${m[1]}.${m[2]}:rename-missing-column`);
        } else if (table.columns.includes(m[3])) {
          unsupported.push(`${m[1]}.${m[2]}:rename-to-existing-column:${m[3]}`);
        } else {
          table.columns = table.columns.map((c) => (c === m[2] ? m[3] : c));
        }
      } else if ((m = statement.match(new RegExp(
        `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+ON\\s+(${IDENT})\\s*\\(`, 'i',
      )))) {
        const body = balancedBody(statement, m[0].length - 1, '(', ')');
        const trailing = body === null
          ? null
          : statement.slice(m[0].length + body.length + 1).trim();
        if (body === null || !body.trim() || !(trailing === '' || /^WHERE\s+\S/i.test(trailing))) {
          unsupported.push(`${where}:unsupported-create-index-shape`);
          return;
        }
        accounted += 1;
        ddlByType.createIndex += 1;
        if (!tables.has(m[2])) unsupported.push(`${m[1]}:create-index-missing-table:${m[2]}`);
      } else if (new RegExp(`^DROP\\s+INDEX\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}$`, 'i').test(statement)) {
        accounted += 1;
        ddlByType.dropIndex += 1;
      } else if ((m = statement.match(new RegExp(
        `^CREATE\\s+TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT})\\s+(?:BEFORE|AFTER)\\s+(?:INSERT|UPDATE|DELETE)\\s+ON\\s+(${IDENT})\\s+FOR\\s+EACH\\s+ROW\\b[\\s\\S]*\\bEND$`, 'i',
      )))) {
        // One statement, body opaque here: the trigger/view gate
        // pins the definition and its references exactly.
        accounted += 1;
        ddlByType.createTrigger += 1;
        if (!tables.has(m[2])) unsupported.push(`${m[1]}:trigger-target-missing:${m[2]}`);
      } else if (new RegExp(`^DROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}$`, 'i').test(statement)) {
        accounted += 1;
        ddlByType.dropTrigger += 1;
      } else {
        unsupported.push(`${where}:unsupported-statement:${head || 'unparsed'}`);
      }
    });
  }
  return {
    tables, dml, dmlSeen, statements, accounted, ddlByType,
    unsupported, invalidTargets, invalidColumns, invalidSources,
    createTableNoOps, dropTableNoOps,
  };
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const countBy = (list, key) => Object.fromEntries(
  ['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].map((type) => [
    type, list.filter((d) => d[key] === type).length,
  ]),
);

export function auditSchemaMigrationDml(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const migrated = replayMigrationDml(sqlFiles ?? []);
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
    const dmlByType = countBy(migrated.dml, 'type');
    const columnReferenceCount = migrated.dml.reduce((n, d) => n + d.columns.length, 0);
    const sourceTableReferenceCount = migrated.dml.reduce((n, d) => n + d.sourceTables.length, 0);
    const tableFunctionReferenceCount = migrated.dml
      .reduce((n, d) => n + d.tableFunctions.length, 0);
    const ddlEventCount = Object.values(migrated.ddlByType).reduce((n, c) => n + c, 0);

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.statements > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.statements} top-level statement(s)`);
    record(`${app}:every_statement_accounted`,
      migrated.statements > 0 && migrated.accounted === migrated.statements,
      `${migrated.accounted}/${migrated.statements} top-level statement(s) outside comments and strings accounted for in a supported shape`);
    record(`${app}:every_top_level_dml_parsed`, migrated.dml.length === migrated.dmlSeen,
      `${migrated.dml.length}/${migrated.dmlSeen} top-level INSERT / UPDATE / DELETE / REPLACE statement(s) parsed `
      + `(${dmlByType.INSERT} INSERT, ${dmlByType.UPDATE} UPDATE, ${dmlByType.DELETE} DELETE, ${dmlByType.REPLACE} REPLACE); `
      + 'comment, string, and trigger-body DML never counts');
    record(`${app}:dml_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, table DDL, index, trigger, and DML shape is supported, and replay found no anomaly'
        : `unsupported shapes or replay anomalies: [${unsupported.join(', ')}]`);
    record(`${app}:dml_targets_exist_at_statement`, migrated.invalidTargets.length === 0,
      migrated.invalidTargets.length === 0
        ? `every one of ${migrated.dml.length} DML target table(s) existed at its own statement point`
        : `missing target tables: [${migrated.invalidTargets.join('; ')}]`);
    record(`${app}:dml_columns_exist_at_statement`, migrated.invalidColumns.length === 0,
      migrated.invalidColumns.length === 0
        ? `every one of ${columnReferenceCount} explicit INSERT / REPLACE and UPDATE SET column(s) existed at its statement point, none repeated, every VALUES row matching its column list`
        : `column problems: [${migrated.invalidColumns.join('; ')}]`);
    record(`${app}:dml_sources_exist_at_statement`, migrated.invalidSources.length === 0,
      migrated.invalidSources.length === 0
        ? `every one of ${sourceTableReferenceCount} FROM / JOIN source table reference(s) existed at its statement point `
          + `(${tableFunctionReferenceCount} json_each / json_tree table-function reference(s) recorded as functions, not tables)`
        : `missing source tables: [${migrated.invalidSources.join('; ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      migrationFileCount: (sqlFiles ?? []).length,
      statementCount: migrated.statements,
      accountedStatementCount: migrated.accounted,
      ddlEventCount,
      ddlEventsByType: migrated.ddlByType,
      dmlCount: migrated.dml.length,
      dmlByType,
      dmlTargetCheckCount: migrated.dml.length,
      dmlColumnReferenceCount: columnReferenceCount,
      dmlSourceTableReferenceCount: sourceTableReferenceCount,
      dmlTableFunctionReferenceCount: tableFunctionReferenceCount,
      dmlStatements: migrated.dml,
      invalidTargets: migrated.invalidTargets,
      invalidColumns: migrated.invalidColumns,
      invalidSources: migrated.invalidSources,
      createTableNoOps: migrated.createTableNoOps,
      dropTableNoOps: migrated.dropTableNoOps,
      migratedTableCount: migrated.tables.size,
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
  const result = auditSchemaMigrationDml(apps);
  const sum = (key) => result.summaries.reduce((n, a) => n + a[key], 0);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'top-level migration DML vs replayed table/column state at each statement point (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: sum('schemaTableCount'),
    schemaColumnCount: sum('schemaColumnCount'),
    migratedTableCount: sum('migratedTableCount'),
    migrationFileCount: sum('migrationFileCount'),
    statementCount: sum('statementCount'),
    accountedStatementCount: sum('accountedStatementCount'),
    ddlEventCount: sum('ddlEventCount'),
    ddlEventsByType: Object.fromEntries(
      Object.keys(result.summaries[0]?.ddlEventsByType ?? {}).map((key) => [
        key,
        result.summaries.reduce((n, a) => n + a.ddlEventsByType[key], 0),
      ]),
    ),
    dmlCount: sum('dmlCount'),
    dmlByType: Object.fromEntries(
      ['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].map((type) => [
        type, result.summaries.reduce((n, a) => n + a.dmlByType[type], 0),
      ]),
    ),
    dmlTargetCheckCount: sum('dmlTargetCheckCount'),
    dmlColumnReferenceCount: sum('dmlColumnReferenceCount'),
    dmlSourceTableReferenceCount: sum('dmlSourceTableReferenceCount'),
    dmlTableFunctionReferenceCount: sum('dmlTableFunctionReferenceCount'),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected. Evidence carries identifiers, statement types, and counts only; string literals are masked in the lexer and never kept.',
      'Only INSERT [OR <conflict>] INTO <table> (<column>, ...) SELECT ... | VALUES ..., REPLACE in the same explicit-column shape, UPDATE [OR <conflict>] <table> SET <column> = <expression>, ... [WHERE ...], and DELETE FROM <table> [WHERE ...] are supported. A column-less INSERT (none exists in the repository), DEFAULT VALUES, ON CONFLICT, RETURNING, UPDATE ... FROM, a target alias, a qualified SET column, ORDER BY / LIMIT on UPDATE or DELETE, a parenthesized SELECT, a CTE, and a schema-qualified name fail closed rather than being half-checked, and every other top-level statement must also parse in a supported DDL shape: views, PRAGMA, transactions, TEMP tables, and EXPLAIN fail until this gate is taught, in the same change. Identifiers are compared as written.',
      'Checked at each statement point are the target table, the explicit INSERT / REPLACE columns and UPDATE SET left-hand columns (existence, no repeats, VALUES arity), and the source tables named after FROM / JOIN, including subqueries, aliases, and comma joins. Expressions are not resolved: bare or qualified column names in a SELECT list, SET expression, or WHERE, scalar function names, the arity of an INSERT ... SELECT list, types, and constraints are not checked, so a statement can pass here and still fail in SQLite.',
      'The only table-valued functions accepted are json_each / json_tree, recorded as functions with their argument columns unresolved; a subquery table reference (FROM (SELECT ...)), an unknown table function, and INDEXED BY fail closed. DML inside comments, string literals, and trigger bodies is never top-level DML; trigger definitions and their references are pinned by the trigger/view gate, not re-checked here beyond the target table existing.',
      'Index statements are accounted and a CREATE INDEX table must exist at that point, but index columns and lifecycle stay with the index gates. The pinned legacy entries tables have no schema declaration, so their columns are not compared with schema; DML against them is still checked against the replayed state.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-dml: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.migrationFileCount} migration files, ${evidence.statementCount} statements, `
    + `${evidence.dmlCount} top-level DML (${evidence.dmlByType.INSERT} INSERT, `
    + `${evidence.dmlByType.UPDATE} UPDATE, ${evidence.dmlByType.DELETE} DELETE, `
    + `${evidence.dmlByType.REPLACE} REPLACE), ${evidence.dmlColumnReferenceCount} column references, `
    + `${evidence.dmlSourceTableReferenceCount} source table references, `
    + `${evidence.dmlTableFunctionReferenceCount} table-function references, `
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
