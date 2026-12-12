// AUDIT-12 schema / migration table-set audit.
//
// Read-only. For each app, compares the table names declared in
// server/src/schema.ts with the net table set produced by replaying
// only table-level DDL identifiers (CREATE TABLE, DROP TABLE, and
// ALTER TABLE ... RENAME TO) from the tracked drizzle SQL files in
// filename order. Two apps retain the scaffold `entries` table in
// migrations without declaring it in schema; that known legacy set
// is pinned exactly, so any new drift in either direction fails.
//
// This is a repository-shape gate: it does not execute migrations,
// inspect any database or stored data, compare columns or types, or
// prove that a live artifact copy matches the repository. Evidence
// contains table identifiers and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KNOWN_LEGACY_TABLES = {
  'learning-compounding': ['entries'],
  'workout-log': ['entries'],
};

const IDENT = '[`"\\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\\]]?';

export function schemaTables(schemaText) {
  return [...schemaText.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]/g)]
    .map((m) => m[1]);
}

// Remove SQL comments so commented-out DDL is never replayed.
export function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
}

export function replayMigrationTables(sqlFiles) {
  const tables = new Set();
  const events = [];
  for (const { name, text } of [...sqlFiles].sort((a, b) => a.name.localeCompare(b.name))) {
    const sql = stripSqlComments(text);
    const found = [];
    for (const m of sql.matchAll(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'create', table: m[1] });
    }
    for (const m of sql.matchAll(new RegExp(`DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'drop', table: m[1] });
    }
    for (const m of sql.matchAll(new RegExp(`ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+TO\\s+${IDENT}`, 'gi'))) {
      found.push({ at: m.index, op: 'rename', table: m[1], to: m[2] });
    }
    for (const event of found.sort((a, b) => a.at - b.at)) {
      events.push({ file: name, op: event.op, table: event.table, ...(event.to ? { to: event.to } : {}) });
      if (event.op === 'create') tables.add(event.table);
      else if (event.op === 'drop') tables.delete(event.table);
      else { tables.delete(event.table); tables.add(event.to); }
    }
  }
  return { tables: [...tables].sort(), events };
}

export function auditSchemaMigrationTables(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const declared = schemaTables(schemaText ?? '');
    const declaredSet = new Set(declared);
    const { tables: migrated, events } = replayMigrationTables(sqlFiles ?? []);
    const migratedSet = new Set(migrated);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaOnly = [...declaredSet].filter((t) => !migratedSet.has(t)).sort();
    const migrationOnly = migrated.filter((t) => !declaredSet.has(t)).sort();

    record(`${app}:schema_tables_present`, declared.length > 0,
      declared.length > 0
        ? `${declaredSet.size} table(s) declared in schema`
        : 'no sqliteTable declarations found');
    record(`${app}:schema_tables_unique`, declaredSet.size === declared.length,
      'no table name is declared twice in schema');
    record(`${app}:migrations_present`, (sqlFiles ?? []).length > 0 && events.length > 0,
      `${(sqlFiles ?? []).length} migration file(s), ${events.length} table-level DDL event(s)`);
    record(`${app}:every_schema_table_migrated`, schemaOnly.length === 0,
      schemaOnly.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${schemaOnly.join(', ')}]`);
    record(`${app}:migration_only_is_known_legacy`,
      migrationOnly.length === legacy.length
        && migrationOnly.every((t, i) => t === legacy[i]),
      migrationOnly.length === legacy.length && migrationOnly.every((t, i) => t === legacy[i])
        ? `migration-only tables are exactly the pinned legacy set [${legacy.join(', ')}]`
        : `migration-only [${migrationOnly.join(', ')}] != pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: declaredSet.size,
      migratedTableCount: migrated.length,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: events.length,
      schemaOnly,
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
  const result = auditSchemaMigrationTables(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema table set vs net migrated table set (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    migratedTableCount: result.summaries.reduce((n, a) => n + a.migratedTableCount, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations are not executed and no database or stored data is inspected.',
      'Table names only: columns, types, indexes, defaults, and SQL semantics are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
      'The pinned legacy entries tables are recorded as-is; removing them would be a data migration needing its own decision.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-tables: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.migratedTableCount} net migrated tables`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
