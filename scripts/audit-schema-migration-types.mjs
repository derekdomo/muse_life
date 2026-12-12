// AUDIT-12 schema / migration column-type audit.
//
// Read-only. For each app, compares the base column type declared
// per table in server/src/schema.ts (the Drizzle integer / text /
// real / blob / numeric builder) with the net declared type produced
// by statically replaying only DDL identifiers and type tokens from
// the tracked drizzle SQL files in filename order: CREATE TABLE
// bodies, DROP TABLE, ALTER TABLE ... RENAME TO, and column ADD /
// DROP / RENAME. This closes the type gap the column-set gate
// (audit-schema-migration-columns.mjs) explicitly left open; the
// pinned scaffold `entries` legacy tables are shared with that gate
// and their columns are not compared, since no schema declares them.
//
// Fail-closed parsing: every sqliteTable( declaration and every
// CREATE TABLE must be parsed, and every CREATE TABLE column and
// ADD COLUMN definition must carry one of the five base types, so a
// new declaration or type shape fails the gate instead of being
// silently skipped or coerced. The one CREATE TABLE ... AS SELECT *
// FROM <table> backup shape in the repository copies the source
// table's columns and types at that point; any other AS SELECT
// shape is unparsed and fails. CREATE TABLE IF NOT EXISTS on an
// existing table is a no-op, matching SQLite. Drizzle modes (for
// example a JSON or boolean mode) do not change the SQLite base
// type and are not compared here.
//
// This is a repository-shape gate: it does not execute migrations,
// inspect any database or stored data, compare defaults,
// nullability, primary or foreign keys, indexes, column order, or
// SQLite type affinity beyond the declared base type, or prove that
// a live artifact copy matches the repository. Evidence contains
// table and column identifiers, base types, and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KNOWN_LEGACY_TABLES, stripSqlComments } from './audit-schema-migration-tables.mjs';
import { balancedBody } from './audit-schema-migration-columns.mjs';

const IDENT = '[`"\\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\\]]?';
const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK']);
const BASE_TYPES = new Set(['integer', 'text', 'real', 'blob', 'numeric']);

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

// [{ table, columns: [{ name, type }] }] in declaration order, plus
// how many sqliteTable( declarations were seen at all.
export function schemaColumnTypes(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const tables = [];
  for (const m of text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)) {
    const body = balancedBody(text, m.index + m[0].length - 1, '{', '}');
    if (body === null) continue;
    const columns = [...body.matchAll(/\b(integer|text|real|blob|numeric)\(\s*['"]([A-Za-z0-9_]+)['"]/g)]
      .map((c) => ({ name: c[2], type: c[1] }));
    tables.push({ table: m[1], columns });
  }
  return { declared, tables };
}

function createTableColumnTypes(body, table, untyped) {
  const columns = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^${IDENT}(?:\\s+([A-Za-z]+))?`));
    if (!m || TABLE_CONSTRAINTS.has(m[1].toUpperCase())) continue;
    const type = m[2]?.toLowerCase() ?? null;
    if (!BASE_TYPES.has(type)) untyped.push(`${table}.${m[1]}`);
    columns.push({ name: m[1], type });
  }
  return columns;
}

// Net { table: [{ name, type }] } after replaying DDL identifiers
// and type tokens in file order, plus event, CREATE TABLE parse,
// and untyped-definition counts.
export function replayMigrationColumnTypes(sqlFiles) {
  const tables = new Map();
  const untyped = [];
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
        columns: createTableColumnTypes(body, m[2], untyped),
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
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}(?:\\s+([A-Za-z]+))?`, 'gi'))) {
      if (!TABLE_CONSTRAINTS.has(m[2].toUpperCase())) {
        const type = m[3]?.toLowerCase() ?? null;
        if (!BASE_TYPES.has(type)) untyped.push(`${m[1]}.${m[2]}`);
        found.push({
          at: m.index, op: 'addColumn', table: m[1], column: { name: m[2], type },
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
      if (event.op === 'create') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, event.columns.map((c) => ({ ...c })));
        }
      } else if (event.op === 'createAsSelectStar') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, (tables.get(event.source) ?? []).map((c) => ({ ...c })));
        }
      }
      else if (event.op === 'drop') tables.delete(event.table);
      else if (event.op === 'rename') {
        tables.set(event.to, tables.get(event.table) ?? []);
        tables.delete(event.table);
      } else if (event.op === 'addColumn') {
        tables.set(event.table, [...(tables.get(event.table) ?? []), event.column]);
      } else if (event.op === 'dropColumn') {
        tables.set(event.table,
          (tables.get(event.table) ?? []).filter((c) => c.name !== event.column));
      } else {
        tables.set(event.table,
          (tables.get(event.table) ?? []).map(
            (c) => (c.name === event.column ? { ...c, name: event.to } : c),
          ));
      }
    }
  }
  return { tables, events, createSeen, createParsed, untyped };
}

export function auditSchemaMigrationTypes(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaColumnTypes(schemaText ?? '');
    const migrated = replayMigrationColumnTypes(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const typeCounts = {};
    for (const { columns } of schema.tables) {
      for (const { type } of columns) typeCounts[type] = (typeCounts[type] ?? 0) + 1;
    }
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const mismatches = [];
    for (const { table, columns } of schema.tables) {
      const net = migrated.tables.get(table);
      if (!net) continue;
      const netByName = new Map(net.map((c) => [c.name, c.type]));
      const schemaByName = new Map(columns.map((c) => [c.name, c.type]));
      for (const { name, type } of columns) {
        if (!netByName.has(name)) {
          mismatches.push({ table, column: name, schemaType: type, migrationType: null });
        } else if (netByName.get(name) !== type) {
          mismatches.push({
            table, column: name, schemaType: type, migrationType: netByName.get(name),
          });
        }
      }
      for (const { name, type } of net) {
        if (!schemaByName.has(name)) {
          mismatches.push({ table, column: name, schemaType: null, migrationType: type });
        }
      }
    }

    record(`${app}:schema_columns_present`,
      schema.tables.length > 0 && schemaColumnCount > 0,
      `${schema.tables.length} table(s), ${schemaColumnCount} typed column(s) declared in schema`);
    record(`${app}:every_schema_declaration_parsed`,
      schema.declared === schema.tables.length && schemaNameSet.size === schemaNames.length,
      `${schema.tables.length}/${schema.declared} sqliteTable declaration(s) parsed, no table declared twice`);
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && migrated.events > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${migrated.events} DDL event(s)`);
    record(`${app}:every_create_table_parsed`,
      migrated.createSeen > 0 && migrated.createSeen === migrated.createParsed,
      `${migrated.createParsed}/${migrated.createSeen} CREATE TABLE statement(s) parsed`);
    record(`${app}:every_column_definition_typed`, migrated.untyped.length === 0,
      migrated.untyped.length === 0
        ? 'every CREATE TABLE column and ADD COLUMN definition carries a base type'
        : `untyped or unknown-type definitions: [${migrated.untyped.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_types_match`, mismatches.length === 0,
      mismatches.length === 0
        ? 'every schema column base type equals its net migrated base type'
        : `type drift: ${mismatches.map((m) => `${m.table}.${m.column} schema ${m.schemaType ?? 'absent'} migration ${m.migrationType ?? 'absent'}`).join('; ')}`);
    record(`${app}:migration_only_is_known_legacy`,
      migrationOnly.length === legacy.length
        && migrationOnly.every((t, i) => t === legacy[i]),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      typeCounts,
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
  const result = auditSchemaMigrationTypes(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema column base types vs net migrated column base types (repository-shape gate)',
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
      'Declared base types only: defaults, nullability, primary or foreign keys, indexes, column order, Drizzle modes, and SQLite affinity beyond the base type are not compared.',
      'The pinned legacy entries tables have no schema declaration, so their columns are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-types: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
