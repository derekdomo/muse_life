// AUDIT-12 schema / migration column-set audit.
//
// Read-only. For each app, compares the column names declared per
// table in server/src/schema.ts with the net column set produced by
// statically replaying only DDL identifiers from the tracked drizzle
// SQL files in filename order: CREATE TABLE bodies, DROP TABLE,
// ALTER TABLE ... RENAME TO, and column ADD / DROP / RENAME. This
// closes the column gap the table-set gate
// (audit-schema-migration-tables.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with that gate
// and their columns are not compared, since no schema declares them.
//
// Fail-closed parsing: every sqliteTable( declaration and every
// CREATE TABLE must be parsed, so a new declaration shape fails the
// gate instead of being silently skipped. The one CREATE TABLE ...
// AS SELECT * FROM <table> backup shape in the repository copies
// the source table's columns at that point; any other AS SELECT
// shape is unparsed and fails. CREATE TABLE IF NOT EXISTS on an
// existing table is a no-op, matching SQLite.
//
// This is a repository-shape gate: it does not execute migrations,
// inspect any database or stored data, compare types, defaults,
// nullability, primary or foreign keys, indexes, or column order,
// or prove that a live artifact copy matches the repository.
// Evidence contains table and column identifiers and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES, stripSqlComments } from './audit-schema-migration-tables.mjs';

const IDENT = '[`"\\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\\]]?';
const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK']);

// Body of the bracket pair opening at `start`, respecting quoted
// strings, or null when the pair never closes.
export function balancedBody(text, start, open, close) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote && text[i - 1] !== '\\') quote = null;
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
    } else if (c === open) {
      depth += 1;
    } else if (c === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return null;
}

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
    } else if (c === '(') {
      depth += 1;
    } else if (c === ')') {
      depth -= 1;
    } else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

// [{ table, columns }] in declaration order, plus how many
// sqliteTable( declarations were seen at all.
export function schemaColumns(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const tables = [];
  for (const m of text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)) {
    const body = balancedBody(text, m.index + m[0].length - 1, '{', '}');
    if (body === null) continue;
    const columns = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*['"]([A-Za-z0-9_]+)['"]/g)]
      .map((c) => c[1]);
    tables.push({ table: m[1], columns });
  }
  return { declared, tables };
}

function createTableColumns(body) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const m = part.trim().match(new RegExp(`^${IDENT}`));
    if (!m || TABLE_CONSTRAINTS.has(m[1].toUpperCase())) continue;
    columns.push(m[1]);
  }
  return columns;
}

// Net { table: [columns] } after replaying DDL identifiers in file
// order, plus event and CREATE TABLE parse counts.
export function replayMigrationColumns(sqlFiles) {
  const tables = new Map();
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
        columns: createTableColumns(body),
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
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}`, 'gi'))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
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
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events += 1;
      if (event.op === 'create') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, [...event.columns]);
        }
      } else if (event.op === 'createAsSelectStar') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, [...(tables.get(event.source) ?? [])]);
        }
      }
      else if (event.op === 'drop') tables.delete(event.table);
      else if (event.op === 'rename') {
        tables.set(event.to, tables.get(event.table) ?? []);
        tables.delete(event.table);
      } else if (event.op === 'addColumn') {
        tables.set(event.table, [...(tables.get(event.table) ?? []), event.column]);
      } else if (event.op === 'dropColumn') {
        tables.set(event.table, (tables.get(event.table) ?? []).filter((c) => c !== event.column));
      } else {
        tables.set(event.table,
          (tables.get(event.table) ?? []).map((c) => (c === event.column ? event.to : c)));
      }
    }
  }
  return { tables, events, createSeen, createParsed };
}

export function auditSchemaMigrationColumns(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaColumns(schemaText ?? '');
    const migrated = replayMigrationColumns(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const duplicateSchemaColumns = schema.tables
      .filter((t) => new Set(t.columns).size !== t.columns.length)
      .map((t) => t.table);
    const duplicateMigratedColumns = schemaNames
      .filter((t) => {
        const cols = migrated.tables.get(t) ?? [];
        return new Set(cols).size !== cols.length;
      });
    const mismatches = [];
    for (const { table, columns } of schema.tables) {
      const net = migrated.tables.get(table);
      if (!net) continue;
      const netSet = new Set(net);
      const schemaSet = new Set(columns);
      const schemaOnly = columns.filter((c) => !netSet.has(c)).sort();
      const migrationOnlyColumns = net.filter((c) => !schemaSet.has(c)).sort();
      if (schemaOnly.length > 0 || migrationOnlyColumns.length > 0) {
        mismatches.push({ table, schemaOnly, migrationOnly: migrationOnlyColumns });
      }
    }

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:schema_columns_unique`, duplicateSchemaColumns.length === 0,
      duplicateSchemaColumns.length === 0
        ? 'no column name is declared twice in a table'
        : `tables declaring a column twice: [${duplicateSchemaColumns.join(', ')}]`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_table_parsed`,
      migrated.createSeen > 0 && migrated.createSeen === migrated.createParsed,
      `${migrated.createParsed}/${migrated.createSeen} CREATE TABLE statement(s) parsed`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:migrated_columns_unique`, duplicateMigratedColumns.length === 0,
      duplicateMigratedColumns.length === 0
        ? 'no net migrated table carries a column twice'
        : `net tables carrying a column twice: [${duplicateMigratedColumns.join(', ')}]`);
    record(`${app}:column_sets_match`, mismatches.length === 0,
      mismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: ${mismatches.map((m) => `${m.table} schema-only [${m.schemaOnly.join(', ')}] migration-only [${m.migrationOnly.join(', ')}]`).join('; ')}`);
    record(`${app}:migration_only_is_known_legacy`,
      migrationOnly.length === legacy.length
        && migrationOnly.every((t, i) => t === legacy[i]),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      createTableCount: migrated.createSeen,
      mismatches,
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
  const result = auditSchemaMigrationColumns(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema column sets vs net migrated column sets (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    schemaColumnCount: result.summaries.reduce((n, a) => n + a.schemaColumnCount, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations are not executed and no database or stored data is inspected.',
      'Column names only: types, defaults, nullability, primary or foreign keys, indexes, column order, and SQL semantics are not compared.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-columns: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
