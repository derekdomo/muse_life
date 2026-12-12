// AUDIT-12 schema / migration SQL-default audit.
//
// Read-only. For each app, compares, per column in
// server/src/schema.ts, the literal Drizzle .default(...) (or its
// absence) with the net SQL DEFAULT produced by statically
// replaying DDL from the tracked drizzle SQL files in filename
// order: CREATE TABLE bodies, DROP TABLE, ALTER TABLE ... RENAME
// TO, and column ADD / DROP / RENAME. This closes the defaults
// gap the primary-key / nullability gate
// (audit-schema-migration-constraints.mjs) explicitly left open;
// the pinned scaffold `entries` legacy tables are shared with the
// table-set gate and are not compared, since no schema declares
// them.
//
// .$defaultFn(() => new Date()) is an application-side default,
// not a SQL default: those columns are counted separately and
// must carry no SQL DEFAULT, which the per-column comparison
// already enforces because their schema SQL default is absent.
// A boolean-mode integer .default(false/true) maps to SQL 0/1,
// matching Drizzle's boolean storage. The one CREATE TABLE ...
// AS SELECT * FROM <table> backup shape copies column names only,
// because SQLite CREATE TABLE AS SELECT does not carry over
// defaults; any other AS SELECT shape is unparsed and fails.
// CREATE TABLE IF NOT EXISTS on an existing table is a no-op,
// matching SQLite.
//
// Fail-closed parsing: every sqliteTable( declaration, every
// column builder, every .default(...) / .$defaultFn(...) and
// every CREATE TABLE and SQL DEFAULT must be parsed in a
// supported literal shape; expression defaults, CURRENT_*
// defaults, sql`` defaults, or a second default fail the gate
// instead of being silently skipped.
//
// This is a repository-shape gate: it does not execute migrations,
// inspect any database or stored data, compare unique or foreign
// keys, indexes, CHECK constraints, or autoincrement, or prove
// that a live artifact copy matches the repository. Evidence
// contains table and column identifiers, schema literal defaults,
// and counts only.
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

const sameDefault = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// [{ table, columns: [{ name, sqlDefault, appDefault }] }] in
// declaration order, plus declaration and unsupported-shape counts.
// sqlDefault is null when absent, else { kind, value }.
export function schemaDefaults(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const unsupported = [];
  const tables = [];
  for (const m of text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)) {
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
      let sqlDefault = null;
      const defaultCalls = [...trimmed.matchAll(/\.default\(/g)].length;
      if (defaultCalls > 1) unsupported.push(`${table}.${name}:second-default`);
      if (defaultCalls >= 1) {
        const d = trimmed.match(/\.default\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|(-?\d+(?:\.\d+)?)|(true|false))\s*\)/);
        if (!d) {
          unsupported.push(`${table}.${name}:unparsed-schema-default`);
        } else if (d[1] !== undefined || d[2] !== undefined) {
          sqlDefault = { kind: 'string', value: d[1] ?? d[2] };
        } else if (d[3] !== undefined) {
          sqlDefault = { kind: 'number', value: Number(d[3]) };
        } else if (/mode:\s*['"]boolean['"]/.test(trimmed)) {
          sqlDefault = { kind: 'number', value: d[4] === 'true' ? 1 : 0 };
        } else {
          unsupported.push(`${table}.${name}:boolean-default-without-boolean-mode`);
        }
      }
      let appDefault = false;
      if (/\.\$defaultFn\(/.test(trimmed)) {
        if (/\.\$defaultFn\(\s*\(\)\s*=>\s*new Date\(\)\s*\)/.test(trimmed)) appDefault = true;
        else unsupported.push(`${table}.${name}:unparsed-app-default`);
        if (defaultCalls >= 1) unsupported.push(`${table}.${name}:sql-and-app-default`);
      }
      columns.push({ name, sqlDefault, appDefault });
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*['"][A-Za-z0-9_]+['"]/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    tables.push({ table, columns });
  }
  return { declared, tables, unsupported };
}

function sqlColumnDefault(definition, table, name, unsupported) {
  const tokens = [...definition.matchAll(/\bDEFAULT\b/gi)].length;
  if (tokens === 0) return null;
  if (tokens > 1) {
    unsupported.push(`${table}.${name}:second-sql-default`);
    return null;
  }
  const literal = "'(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?|NULL|TRUE|FALSE";
  const d = definition.match(new RegExp(
    `\\bDEFAULT\\s+(?:\\(\\s*(${literal})\\s*\\)|(${literal}))(?=\\s|$)`, 'i',
  ));
  if (!d) {
    unsupported.push(`${table}.${name}:unparsed-sql-default`);
    return null;
  }
  const token = d[1] ?? d[2];
  if (token.startsWith("'")) {
    return { kind: 'string', value: token.slice(1, -1).replace(/''/g, "'") };
  }
  if (/^-?\d/.test(token)) return { kind: 'number', value: Number(token) };
  const word = token.toUpperCase();
  if (word === 'NULL') return { kind: 'null', value: null };
  return { kind: 'number', value: word === 'TRUE' ? 1 : 0 };
}

function createTableDefaults(body, table, unsupported) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^${IDENT}`));
    if (!m) continue;
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) {
      if (/\bDEFAULT\b/i.test(trimmed)) unsupported.push(`${table}:table-constraint-default`);
      continue;
    }
    columns.push({ name: m[1], sqlDefault: sqlColumnDefault(trimmed, table, m[1], unsupported) });
  }
  return columns;
}

// Net { table: { columns } } after replaying DDL in file order,
// plus event, CREATE TABLE parse, and unsupported shape counts.
export function replayMigrationDefaults(sqlFiles) {
  const tables = new Map();
  const unsupported = [];
  let events = 0;
  let createSeen = 0;
  let createParsed = 0;
  for (const { text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = stripSqlComments(text);
    createSeen += [...sql.matchAll(/CREATE\s+TABLE\b/gi)].length;
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s*\\(`, 'gi'))) {
      const body = balancedBody(sql, m.index + m[0].length - 1, '(', ')');
      if (body === null) continue;
      createParsed += 1;
      found.push({
        at: m.index, op: 'create', table: m[2], ifNotExists: Boolean(m[1]),
        columns: createTableDefaults(body, m[2], unsupported),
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
          column: { name: m[2], sqlDefault: sqlColumnDefault(m[3], m[1], m[2], unsupported) },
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
              .map((c) => ({ name: c.name, sqlDefault: null })),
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
  return { tables, events, createSeen, createParsed, unsupported };
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function auditSchemaMigrationDefaults(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaDefaults(schemaText ?? '');
    const migrated = replayMigrationDefaults(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const unsupported = [...schema.unsupported, ...migrated.unsupported];
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const columnMismatches = [];
    const defaultMismatches = [];
    const sqlDefaultColumns = [];
    let appDefaultColumns = 0;
    let comparedColumns = 0;
    for (const { table, columns } of schema.tables) {
      const net = migrated.tables.get(table);
      for (const column of columns) {
        if (column.appDefault) appDefaultColumns += 1;
        if (column.sqlDefault !== null) {
          sqlDefaultColumns.push({ table, column: column.name, sqlDefault: column.sqlDefault });
        }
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
      for (const { name, sqlDefault } of columns) {
        const netColumn = netByName.get(name);
        if (!netColumn) continue;
        comparedColumns += 1;
        if (!sameDefault(sqlDefault, netColumn.sqlDefault)) {
          defaultMismatches.push({
            table, column: name, schema: sqlDefault, migration: netColumn.sqlDefault,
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
    record(`${app}:default_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, schema default, app default, and SQL DEFAULT shape is supported'
        : `unsupported shapes: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:sql_defaults_match`, defaultMismatches.length === 0,
      defaultMismatches.length === 0
        ? 'every literal schema SQL default, and every absence, equals the net migrated DEFAULT'
        : `default drift: ${defaultMismatches.map((m) => `${m.table}.${m.column} schema ${JSON.stringify(m.schema)} migration ${JSON.stringify(m.migration)}`).join('; ')}`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      comparedColumns,
      sqlDefaultColumnCount: sqlDefaultColumns.length,
      appDefaultColumns,
      columnsWithoutAnyDefault: schemaColumnCount - sqlDefaultColumns.length - appDefaultColumns,
      sqlDefaultColumns,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      createTableCount: migrated.createSeen,
      columnMismatches,
      defaultMismatches,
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
  const result = auditSchemaMigrationDefaults(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema literal SQL defaults vs net migrated DEFAULTs (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    schemaColumnCount: result.summaries.reduce((n, a) => n + a.schemaColumnCount, 0),
    sqlDefaultColumnCount: result.summaries.reduce((n, a) => n + a.sqlDefaultColumnCount, 0),
    appDefaultColumns: result.summaries.reduce((n, a) => n + a.appDefaultColumns, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations are not executed and no database or stored data is inspected.',
      'Literal SQL defaults only: .$defaultFn(() => new Date()) is counted as an application default and required to have no SQL DEFAULT; expression and CURRENT_* defaults fail closed rather than being compared. Unique and foreign keys, indexes, CHECK constraints, and autoincrement are not compared.',
      'The pinned legacy entries tables have no schema declaration, so their defaults are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-defaults: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.sqlDefaultColumnCount} SQL-default columns, ${evidence.appDefaultColumns} app-default columns`,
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
