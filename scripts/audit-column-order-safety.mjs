// AUDIT-12 schema / migration column-order safety audit.
//
// Read-only. Column order itself is allowed to differ: a migration
// that ADDs a column appends it physically, while the Drizzle schema
// may declare that column beside its logical neighbours. That is
// harmless for named-column access and dangerous only for SQL that
// consumes columns by position. This gate therefore inventories, per
// app, which schema tables keep the net migrated order and which are
// reordered (after requiring the column sets to be equal, so order is
// the only difference being classified), and fails on the positional
// raw-SQL shapes that would make a reorder bite:
//
//   - INSERT / REPLACE (including OR IGNORE and friends) without an
//     explicit column list, in server source or migration SQL;
//   - SELECT * or table.* read straight from a table;
//   - NATURAL JOIN, whose match set depends on physical shape.
//
// Two SELECT * shapes are allowed, and only in these exact forms:
// CREATE TABLE <backup> AS SELECT * FROM <table> (a same-table copy;
// every restore insert is separately required to name its columns),
// and SELECT * FROM (${sql.join(...)}) immediately after an INSERT
// with an explicit column list, where the joined value selects are
// written in code against that named list. Drizzle query-builder
// reads return named fields and are not positional, so they are not
// flagged.
//
// This is a repository-shape gate over tracked files: it does not
// execute migrations or SQL, inspect any database or stored data,
// parse dynamically assembled SQL strings beyond the shapes above,
// compare defaults, nullability, keys, or indexes, or prove that a
// live artifact copy matches the repository. Evidence contains table
// and column identifiers, file paths, shapes, and counts only.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripSqlComments } from './audit-schema-migration-tables.mjs';
import {
  replayMigrationColumnTypes,
  schemaColumnTypes,
} from './audit-schema-migration-types.mjs';

const IDENT = '[`"\\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\\]]?';
const INSERT_RE = new RegExp(
  `\\b(INSERT|REPLACE)\\s+(?:OR\\s+[A-Za-z]+\\s+)?INTO\\s+${IDENT}\\s*(\\()?`,
  'gi',
);
const SELECT_STAR_RE = /\bSELECT\s+(?:([A-Za-z_][A-Za-z0-9_]*)\.)?\*/gi;
const NATURAL_JOIN_RE = /\bNATURAL\s+(?:(?:LEFT|RIGHT|FULL|INNER|CROSS)\s+)?JOIN\b/gi;

function stripTsComments(text) {
  return (text ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
}

// Classify the positional raw-SQL shapes in one file. `kind` is
// 'sql' for migration files and 'ts' for server source.
export function scanPositionalSql({ path, text, kind }) {
  const body = kind === 'sql' ? stripSqlComments(text ?? '') : stripTsComments(text ?? '');
  const inserts = [];
  const unnamedInserts = [];
  for (const m of body.matchAll(INSERT_RE)) {
    const entry = { path, table: m[2], namedColumns: Boolean(m[3]) };
    inserts.push(entry);
    if (!entry.namedColumns) unnamedInserts.push(entry);
  }

  const selectStars = [];
  const positionalSelectStars = [];
  for (const m of body.matchAll(SELECT_STAR_RE)) {
    const before = body.slice(Math.max(0, m.index - 400), m.index);
    const after = body.slice(m.index + m[0].length, m.index + m[0].length + 120);
    let shape = 'positional';
    if (!m[1]
      && new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+AS\\s*$`, 'i').test(before)
      && new RegExp(`^\\s+FROM\\s+${IDENT}`, 'i').test(after)) {
      shape = 'create-table-backup-copy';
    } else if (!m[1]
      && new RegExp(
        `\\b(?:INSERT|REPLACE)\\s+(?:OR\\s+[A-Za-z]+\\s+)?INTO\\s+${IDENT}\\s*\\([^()]*\\)\\s*$`,
        'i',
      ).test(before)
      && /^\s+FROM\s+\(\$\{sql\.join\(/.test(after)) {
      shape = 'named-insert-over-joined-value-selects';
    }
    const entry = { path, shape };
    selectStars.push(entry);
    if (shape === 'positional') positionalSelectStars.push(entry);
  }

  const naturalJoins = [...body.matchAll(NATURAL_JOIN_RE)].map(() => ({ path }));
  return { inserts, unnamedInserts, selectStars, positionalSelectStars, naturalJoins };
}

export function auditColumnOrderSafety(apps) {
  const failures = [];
  const checks = [];
  const summaries = [];
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };

  record('apps_discovered', apps.length > 0,
    apps.length > 0 ? `${apps.length} app(s) with a schema and migrations` : 'no apps discovered');

  for (const { app, schemaText, sqlFiles, sourceFiles } of apps) {
    const schema = schemaColumnTypes(schemaText ?? '');
    const migrated = replayMigrationColumnTypes(sqlFiles ?? []);
    const setMismatches = [];
    const sameOrder = [];
    const reordered = [];
    for (const { table, columns } of schema.tables) {
      const schemaOrder = columns.map((c) => c.name);
      const net = migrated.tables.get(table);
      if (!net) {
        setMismatches.push({ table, schemaOnly: schemaOrder, migrationOnly: [], missingTable: true });
        continue;
      }
      const migrationOrder = net.map((c) => c.name);
      const schemaOnly = schemaOrder.filter((c) => !migrationOrder.includes(c));
      const migrationOnly = migrationOrder.filter((c) => !schemaOrder.includes(c));
      if (schemaOnly.length > 0 || migrationOnly.length > 0
        || new Set(schemaOrder).size !== schemaOrder.length
        || new Set(migrationOrder).size !== migrationOrder.length) {
        setMismatches.push({ table, schemaOnly, migrationOnly, missingTable: false });
      } else if (schemaOrder.every((c, i) => c === migrationOrder[i])) {
        sameOrder.push(table);
      } else {
        reordered.push({ table, schemaOrder, migrationOrder });
      }
    }

    const scanned = [
      ...(sqlFiles ?? []).map((f) => scanPositionalSql({
        path: `${app}/drizzle/${f.name}`, text: f.text, kind: 'sql',
      })),
      ...(sourceFiles ?? []).map((f) => scanPositionalSql({ ...f, kind: 'ts' })),
    ];
    const flat = (key) => scanned.flatMap((s) => s[key]);
    const inserts = flat('inserts');
    const unnamedInserts = flat('unnamedInserts');
    const selectStars = flat('selectStars');
    const positionalSelectStars = flat('positionalSelectStars');
    const naturalJoins = flat('naturalJoins');

    record(`${app}:schema_tables_present`, schema.tables.length > 0 && (sqlFiles ?? []).length > 0,
      `${schema.tables.length} schema table(s), ${(sqlFiles ?? []).length} migration file(s)`);
    record(`${app}:column_sets_equal`, setMismatches.length === 0,
      setMismatches.length === 0
        ? 'every schema table exists in the net migrated set with the same columns'
        : `column-set drift: ${setMismatches.map((m) => (m.missingTable ? `${m.table} missing from migrations` : `${m.table} schema-only [${m.schemaOnly.join(', ')}] migration-only [${m.migrationOnly.join(', ')}]`)).join('; ')}`);
    record(`${app}:order_inventory_complete`,
      sameOrder.length + reordered.length + setMismatches.length === schema.tables.length,
      `${sameOrder.length} table(s) keep the migrated order, ${reordered.length} reordered`
      + (reordered.length > 0 ? ` [${reordered.map((r) => r.table).join(', ')}]` : ''));
    record(`${app}:every_insert_names_columns`, unnamedInserts.length === 0,
      unnamedInserts.length === 0
        ? `${inserts.length} raw INSERT/REPLACE statement(s), all with an explicit column list`
        : `inserts without a column list: ${unnamedInserts.map((i) => `${i.path} -> ${i.table}`).join('; ')}`);
    record(`${app}:no_positional_select_star`, positionalSelectStars.length === 0,
      positionalSelectStars.length === 0
        ? `${selectStars.length} SELECT * shape(s), all in the two allowed forms`
        : `positional SELECT * in: ${positionalSelectStars.map((s) => s.path).join('; ')}`);
    record(`${app}:no_natural_join`, naturalJoins.length === 0,
      naturalJoins.length === 0
        ? 'no NATURAL JOIN in server source or migrations'
        : `NATURAL JOIN in: ${naturalJoins.map((s) => s.path).join('; ')}`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      sameOrderTableCount: sameOrder.length,
      reorderedTables: reordered,
      setMismatches,
      rawInsertCount: inserts.length,
      unnamedInserts,
      selectStars,
      positionalSelectStars,
      naturalJoins,
      scannedSourceFileCount: (sourceFiles ?? []).length,
      migrationFileCount: (sqlFiles ?? []).length,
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
    if (!byApp.has(app)) {
      byApp.set(app, { app, schemaText: null, sqlFiles: [], sourceFiles: [] });
    }
    return byApp.get(app);
  };
  for (const file of tracked) {
    const schema = file.match(/^([^/]+)\/server\/src\/schema\.ts$/);
    if (schema) ensure(schema[1]).schemaText = readFileSync(file, 'utf8');
    const sql = file.match(/^([^/]+)\/drizzle\/([^/]+\.sql)$/);
    if (sql) ensure(sql[1]).sqlFiles.push({ name: sql[2], text: readFileSync(file, 'utf8') });
    const source = file.match(/^([^/]+)\/server\/src\/.+\.ts$/);
    if (source) ensure(source[1]).sourceFiles.push({ path: file, text: readFileSync(file, 'utf8') });
  }
  const apps = [...byApp.values()]
    .filter((a) => a.schemaText !== null || a.sqlFiles.length > 0)
    .sort((a, b) => a.app.localeCompare(b.app));
  const result = auditColumnOrderSafety(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema vs net migrated column order inventory plus positional raw-SQL shapes (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    sameOrderTableCount: result.summaries.reduce((n, a) => n + a.sameOrderTableCount, 0),
    reorderedTableCount: result.summaries.reduce((n, a) => n + a.reorderedTables.length, 0),
    rawInsertCount: result.summaries.reduce((n, a) => n + a.rawInsertCount, 0),
    selectStarCount: result.summaries.reduce((n, a) => n + a.selectStars.length, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations and SQL are not executed and no database or stored data is inspected.',
      'A reordered table is recorded, not failed: ADD COLUMN appends physically while the schema may declare the column beside its logical neighbours. The gate fails only on the positional raw-SQL shapes that would make that order matter.',
      'Dynamically assembled SQL beyond the scanned INSERT/REPLACE, SELECT *, and NATURAL JOIN shapes, and positional use of a named result in client code, are not parsed. Defaults, nullability, keys, and indexes are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-column-order-safety: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables (${evidence.sameOrderTableCount} same order, `
    + `${evidence.reorderedTableCount} reordered), ${evidence.rawInsertCount} raw inserts, `
    + `${evidence.selectStarCount} SELECT * shapes`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
