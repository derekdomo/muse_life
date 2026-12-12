// AUDIT-12 schema / migration autoincrement audit.
//
// Read-only. For each app, compares, per column in
// server/src/schema.ts, Drizzle .primaryKey({ autoIncrement: true })
// (or its absence; an explicit autoIncrement: false is supported and
// counts as absent) with the net SQL AUTOINCREMENT produced by
// statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies, DROP TABLE, ALTER TABLE ...
// RENAME TO, and column ADD / DROP / RENAME. This closes the
// autoincrement gap the defaults gate
// (audit-schema-migration-defaults.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with the
// table-set gate and are not compared, since no schema declares them.
//
// Legality is checked on every parsed definition, not assumed:
// in SQLite AUTOINCREMENT is only legal on an INTEGER PRIMARY KEY
// column, as an inline column constraint. The gate therefore fails
// a non-integer or non-primary-key AUTOINCREMENT, AUTOINCREMENT in
// a table constraint, AUTOINCREMENT on ADD COLUMN (an added column
// cannot be the primary key), a schema autoIncrement on a
// non-integer builder, two autoincrement columns in one schema
// table, and a schema autoincrement column beside a composite
// primary key. Only the inline PRIMARY KEY AUTOINCREMENT shape is
// supported; any other placement fails instead of being guessed at.
// The one CREATE TABLE ... AS SELECT * FROM <table> backup shape
// copies column names only, because SQLite CREATE TABLE AS SELECT
// does not carry over keys or autoincrement; any other AS SELECT
// shape is unparsed and fails. CREATE TABLE IF NOT EXISTS on an
// existing table is a no-op for the net set, matching SQLite,
// although its definition shapes are still checked.
//
// Fail-closed parsing: every sqliteTable( declaration, every column
// builder, every .primaryKey(...) call, every autoIncrement token,
// every CREATE TABLE, and every AUTOINCREMENT token outside comments
// and string literals must be accounted for in a supported shape;
// anything else fails the gate instead of being silently skipped.
//
// This is a repository-shape gate: it does not execute migrations or
// SQL, inspect any database or stored data, compare unique or
// foreign keys, indexes, or CHECK constraints, or prove that a live
// artifact copy matches the repository. Evidence contains table and
// column identifiers and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES, stripSqlComments } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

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

// [{ table, columns: [{ name, autoIncrement,
// explicitAutoIncrementFalse }] }] in declaration order, plus
// declaration, unsupported-shape, and illegal-shape counts.
export function schemaAutoincrement(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const unsupported = [];
  const illegal = [];
  const tables = [];
  let autoIncrementTokensParsed = 0;
  const matches = [...text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)];
  matches.forEach((m, index) => {
    const open = m.index + m[0].length - 1;
    const body = balancedBody(text, open, '{', '}');
    if (body === null) return;
    const table = m[1];
    const columns = [];
    for (const part of splitTopLevel(body)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const c = trimmed.match(/^[A-Za-z_$][A-Za-z0-9_$]*\s*:\s*(integer|text|real|blob|numeric)\(\s*['"]([A-Za-z0-9_]+)['"]/);
      if (!c) {
        unsupported.push(`${table}:unparsed-column-entry`);
        continue;
      }
      const [, builder, name] = c;
      let autoIncrement = false;
      let explicitAutoIncrementFalse = false;
      const primaryKeyCalls = [...trimmed.matchAll(/\.primaryKey\(/g)].length;
      if (primaryKeyCalls > 1) unsupported.push(`${table}.${name}:second-primary-key-call`);
      if (primaryKeyCalls >= 1) {
        const pk = trimmed.match(/\.primaryKey\(\s*(?:\{\s*autoIncrement:\s*(true|false)\s*\})?\s*\)/);
        if (!pk) {
          unsupported.push(`${table}.${name}:unparsed-primary-key`);
        } else if (pk[1] !== undefined) {
          autoIncrementTokensParsed += 1;
          autoIncrement = pk[1] === 'true';
          explicitAutoIncrementFalse = pk[1] === 'false';
        }
      }
      if (autoIncrement && builder !== 'integer') {
        illegal.push(`${table}.${name}:non-integer-schema-autoincrement`);
      }
      columns.push({ name, autoIncrement, explicitAutoIncrementFalse });
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*['"][A-Za-z0-9_]+['"]/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    if (columns.filter((c) => c.autoIncrement).length > 1) {
      illegal.push(`${table}:second-autoincrement-column`);
    }
    // A composite key, when present, sits in the callback between
    // this table's column object and the next declaration.
    const tail = text.slice(
      open + body.length + 2,
      index + 1 < matches.length ? matches[index + 1].index : undefined,
    );
    if (/primaryKey\(\s*\{\s*columns:/.test(tail)
      && columns.some((c) => c.autoIncrement)) {
      illegal.push(`${table}:autoincrement-with-composite-primary-key`);
    }
    tables.push({ table, columns });
  });
  const autoIncrementTokens = [...text.matchAll(/\bautoIncrement\b/g)].length;
  if (autoIncrementTokens !== autoIncrementTokensParsed) {
    unsupported.push(`autoIncrement-tokens:${autoIncrementTokensParsed}/${autoIncrementTokens}-parsed`);
  }
  return { declared, tables, unsupported, illegal };
}

function sqlColumnAutoincrement(rest, table, name, context, unsupported, illegal, stats) {
  const definition = stripSqlStrings(rest);
  const tokens = [...definition.matchAll(/\bAUTOINCREMENT\b/gi)].length;
  stats.parsed += tokens;
  if (tokens === 0) return false;
  if (tokens > 1) unsupported.push(`${table}.${name}:second-autoincrement`);
  if (context === 'addColumn') {
    illegal.push(`${table}.${name}:add-column-autoincrement`);
    return true;
  }
  if (!/\bPRIMARY\s+KEY\s+AUTOINCREMENT\b/i.test(definition)) {
    illegal.push(`${table}.${name}:autoincrement-without-inline-primary-key`);
  }
  const type = definition.trim().match(/^([A-Za-z]+)/)?.[1]?.toLowerCase();
  if (type !== 'integer') {
    illegal.push(`${table}.${name}:non-integer-autoincrement`);
  }
  return true;
}

function createTableAutoincrement(body, table, unsupported, illegal, stats) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^${IDENT}`));
    if (!m) continue;
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) {
      const tokens = [...stripSqlStrings(trimmed).matchAll(/\bAUTOINCREMENT\b/gi)].length;
      stats.parsed += tokens;
      if (tokens > 0) illegal.push(`${table}:table-constraint-autoincrement`);
      continue;
    }
    columns.push({
      name: m[1],
      autoIncrement: sqlColumnAutoincrement(
        trimmed.slice(m[0].length), table, m[1], 'create', unsupported, illegal, stats,
      ),
    });
  }
  return columns;
}

// Net { table: { columns } } after replaying DDL in file order,
// plus event, CREATE TABLE parse, and unsupported / illegal counts.
export function replayMigrationAutoincrement(sqlFiles) {
  const tables = new Map();
  const unsupported = [];
  const illegal = [];
  let events = 0;
  let createSeen = 0;
  let createParsed = 0;
  for (const { name: fileName, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = stripSqlComments(text);
    const stats = { parsed: 0 };
    const autoincrementSeen = [...stripSqlStrings(sql).matchAll(/\bAUTOINCREMENT\b/gi)].length;
    createSeen += [...sql.matchAll(/CREATE\s+TABLE\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createParsed += 1;
      found.push({
        at: m.index, op: 'create', table: m[2], ifNotExists: Boolean(m[1]),
        columns: createTableAutoincrement(body, m[2], unsupported, illegal, stats),
      });
    }
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+AS\\s+SELECT\\s+\\*\\s+FROM\\s+${IDENT}`, 'gi'))) {
      createParsed += 1;
      found.push({
        at: m.index, op: 'createAsSelectStar', table: m[2], ifNotExists: Boolean(m[1]), source: m[3],
      });
    }
    for (const m of sql.matchAll(new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'drop', table: m[1] });
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+TO\\s+${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'rename', table: m[1], to: m[2] });
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}([^;]*)`, 'gi'))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        found.push({
          at: m.index,
          op: 'addColumn',
          table: m[1],
          column: {
            name: m[2],
            autoIncrement: sqlColumnAutoincrement(
              m[3], m[1], m[2], 'addColumn', unsupported, illegal, stats,
            ),
          },
        });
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
    if (stats.parsed !== autoincrementSeen) {
      unsupported.push(`${fileName}:autoincrement-tokens:${stats.parsed}/${autoincrementSeen}-parsed`);
    }
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      const current = tables.get(event.table) ?? { columns: [] };
      if (event.op === 'create') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, { columns: event.columns.map((c) => ({ ...c })) });
        }
      } else if (event.op === 'createAsSelectStar') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, {
            columns: (tables.get(event.source)?.columns ?? [])
              .map((c) => ({ name: c.name, autoIncrement: false })),
          });
        }
      } else if (event.op === 'drop') tables.delete(event.table);
      else if (event.op === 'rename') {
        tables.set(event.to, current);
        tables.delete(event.table);
      } else if (event.op === 'addColumn') {
        tables.set(event.table, { columns: [...current.columns, event.column] });
      } else if (event.op === 'dropColumn') {
        tables.set(event.table, {
          columns: current.columns.filter((c) => c.name !== event.column),
        });
      } else {
        tables.set(event.table, {
          columns: current.columns.map(
            (c) => (c.name === event.column ? { ...c, name: event.to } : c),
          ),
        });
      }
    }
  }
  return { tables, events, createSeen, createParsed, unsupported, illegal };
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function auditSchemaMigrationAutoincrement(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaAutoincrement(schemaText ?? '');
    const migrated = replayMigrationAutoincrement(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const unsupported = [...schema.unsupported, ...migrated.unsupported];
    const illegal = [...schema.illegal, ...migrated.illegal];
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const columnMismatches = [];
    const autoincrementMismatches = [];
    const autoIncrementColumns = [];
    let explicitAutoIncrementFalseColumns = 0;
    let comparedColumns = 0;
    for (const { table, columns } of schema.tables) {
      const net = migrated.tables.get(table);
      for (const column of columns) {
        if (column.autoIncrement) autoIncrementColumns.push({ table, column: column.name });
        if (column.explicitAutoIncrementFalse) explicitAutoIncrementFalseColumns += 1;
      }
      if (!net) continue;
      const netByName = new Map(net.columns.map((c) => [c.name, c]));
      const schemaByName = new Map(columns.map((c) => [c.name, c]));
      for (const { name } of columns) {
        if (!netByName.has(name)) columnMismatches.push(`${table}.${name}:schema-only`);
      }
      for (const { name } of net.columns) {
        if (!schemaByName.has(name)) columnMismatches.push(`${table}.${name}:migration-only`);
      }
      for (const { name, autoIncrement } of columns) {
        const netColumn = netByName.get(name);
        if (!netColumn) continue;
        comparedColumns += 1;
        if (autoIncrement !== netColumn.autoIncrement) {
          autoincrementMismatches.push({
            table, column: name, schema: autoIncrement, migration: netColumn.autoIncrement,
          });
        }
      }
    }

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
    record(`${app}:autoincrement_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, primary-key call, autoIncrement token, and AUTOINCREMENT token shape is supported'
        : `unsupported shapes: [${unsupported.join(', ')}]`);
    record(`${app}:autoincrement_legal`, illegal.length === 0,
      illegal.length === 0
        ? 'every autoincrement definition is an inline INTEGER PRIMARY KEY column, never a table constraint, an added column, a second column, or beside a composite key'
        : `illegal autoincrement: [${illegal.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:autoincrement_matches`, autoincrementMismatches.length === 0,
      autoincrementMismatches.length === 0
        ? 'every schema autoIncrement, and every absence, equals the net migrated AUTOINCREMENT'
        : `autoincrement drift: ${autoincrementMismatches.map((m) => `${m.table}.${m.column} schema ${m.schema} migration ${m.migration}`).join('; ')}`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      comparedColumns,
      autoIncrementColumnCount: autoIncrementColumns.length,
      explicitAutoIncrementFalseColumns,
      columnsWithoutAutoincrement: schemaColumnCount - autoIncrementColumns.length,
      autoIncrementColumns,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      createTableCount: migrated.createSeen,
      columnMismatches,
      autoincrementMismatches,
      illegal,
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
  const result = auditSchemaMigrationAutoincrement(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema autoincrement vs net migrated AUTOINCREMENT (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    schemaColumnCount: result.summaries.reduce((n, a) => n + a.schemaColumnCount, 0),
    autoIncrementColumnCount: result.summaries.reduce((n, a) => n + a.autoIncrementColumnCount, 0),
    explicitAutoIncrementFalseColumns: result.summaries
      .reduce((n, a) => n + a.explicitAutoIncrementFalseColumns, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'Only the inline INTEGER PRIMARY KEY AUTOINCREMENT shape is supported; any other placement fails closed rather than being compared. Unique and foreign keys, indexes, and CHECK constraints are not compared.',
      'The pinned legacy entries tables have no schema declaration, so their autoincrement is not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-autoincrement: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.autoIncrementColumnCount} autoincrement columns, `
    + `${evidence.explicitAutoIncrementFalseColumns} explicit autoIncrement:false columns`,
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
