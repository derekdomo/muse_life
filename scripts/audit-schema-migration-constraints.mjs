// AUDIT-12 schema / migration primary-key and nullability audit.
//
// Read-only. For each app, compares, per table in
// server/src/schema.ts, the ordered primary key (an inline
// .primaryKey() or a composite primaryKey({ columns: [...] })) and
// the explicit .notNull() flags with the net constraints produced
// by statically replaying DDL from the tracked drizzle SQL files in
// filename order: CREATE TABLE bodies (column definitions and
// PRIMARY KEY table constraints), DROP TABLE, ALTER TABLE ...
// RENAME TO, and column ADD / DROP / RENAME. This closes the
// primary-key and nullability gap the column-order gate
// (audit-column-order-safety.mjs) explicitly left open; the pinned
// scaffold `entries` legacy tables are shared with the table-set
// gate and are not compared, since no schema declares them.
//
// Explicit NOT NULL is compared for every column except a sole
// primary-key column: generated and hand-written migrations in
// this repository differ on whether a sole PRIMARY KEY repeats
// NOT NULL, and the Drizzle schema does not restate it either, so
// that token carries no drift signal there. Composite primary-key
// columns are compared like any other column. The one CREATE
// TABLE ... AS SELECT * FROM <table> backup shape copies column
// names only, because SQLite CREATE TABLE AS SELECT does not carry
// over primary keys or NOT NULL constraints; any other AS SELECT
// shape is unparsed and fails. CREATE TABLE IF NOT EXISTS on an
// existing table is a no-op, matching SQLite.
//
// Fail-closed parsing: every sqliteTable( declaration, every
// column builder, every composite primaryKey, and every CREATE
// TABLE must be parsed, and unsupported constraint shapes (a
// second primary-key definition, a PRIMARY KEY on ADD COLUMN, an
// unmapped composite-key property) fail the gate instead of being
// silently skipped.
//
// This is a repository-shape gate: it does not execute migrations,
// inspect any database or stored data, compare defaults, unique
// or foreign keys, indexes, CHECK constraints, or autoincrement,
// or prove that a live artifact copy matches the repository.
// Evidence contains table and column identifiers and counts only.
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

// [{ table, columns: [{ name, notNull }], primaryKey }] in
// declaration order, plus declaration and unsupported-shape counts.
export function schemaConstraints(schemaText) {
  const text = (schemaText ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ');
  const declared = [...text.matchAll(/sqliteTable\(/g)].length;
  const unsupported = [];
  const tables = [];
  const matches = [...text.matchAll(/sqliteTable\(\s*['"]([A-Za-z0-9_]+)['"]\s*,\s*\{/g)];
  matches.forEach((m, index) => {
    const open = m.index + m[0].length - 1;
    const body = balancedBody(text, open, '{', '}');
    if (body === null) return;
    const table = m[1];
    const columns = [];
    const byProperty = new Map();
    let primaryKey = [];
    for (const part of splitTopLevel(body)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const c = trimmed.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:integer|text|real|blob|numeric)\(\s*['"]([A-Za-z0-9_]+)['"]/);
      if (!c) {
        unsupported.push(`${table}:unparsed-column-entry`);
        continue;
      }
      columns.push({ name: c[2], notNull: /\.notNull\(/.test(trimmed) });
      byProperty.set(c[1], c[2]);
      if (/\.primaryKey\(/.test(trimmed)) {
        if (primaryKey.length > 0) unsupported.push(`${table}:second-primary-key`);
        else primaryKey = [c[2]];
      }
    }
    const builders = [...body.matchAll(/\b(?:integer|text|real|blob|numeric)\(\s*['"][A-Za-z0-9_]+['"]/g)].length;
    if (builders !== columns.length) unsupported.push(`${table}:column-builder-count`);
    // A composite key, when present, sits in the callback between
    // this table's column object and the next declaration.
    const tail = text.slice(
      open + body.length + 2,
      index + 1 < matches.length ? matches[index + 1].index : undefined,
    );
    for (const pk of tail.matchAll(/primaryKey\(\s*\{\s*columns:\s*\[([^\]]*)\]/g)) {
      const mapped = [...pk[1].matchAll(/\.([A-Za-z_$][A-Za-z0-9_$]*)/g)]
        .map((p) => byProperty.get(p[1]));
      if (mapped.length === 0 || mapped.some((name) => !name)) {
        unsupported.push(`${table}:unmapped-composite-primary-key`);
      } else if (primaryKey.length > 0) {
        unsupported.push(`${table}:second-primary-key`);
      } else {
        primaryKey = mapped;
      }
    }
    if ([...tail.matchAll(/primaryKey\(/g)].length
      !== [...tail.matchAll(/primaryKey\(\s*\{\s*columns:/g)].length) {
      unsupported.push(`${table}:unparsed-primary-key-callback`);
    }
    tables.push({ table, columns, primaryKey });
  });
  return { declared, tables, unsupported };
}

function createTableConstraints(body, table, unsupported) {
  const columns = [];
  let primaryKey = [];
  const setPrimaryKey = (cols) => {
    if (primaryKey.length > 0) unsupported.push(`${table}:second-primary-key`);
    else primaryKey = cols;
  };
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(new RegExp(`^${IDENT}`));
    if (!m) continue;
    if (TABLE_CONSTRAINTS.has(m[1].toUpperCase())) {
      const pk = trimmed.match(/PRIMARY\s+KEY\s*\(([^)]*)\)/i);
      if (pk) {
        setPrimaryKey(pk[1].split(',').map((col) => col.trim()
          .match(new RegExp(`^${IDENT}`))?.[1]).filter(Boolean));
      } else if (/PRIMARY\s+KEY/i.test(trimmed)) {
        unsupported.push(`${table}:unparsed-primary-key-constraint`);
      }
      continue;
    }
    columns.push({ name: m[1], notNull: /\bNOT\s+NULL\b/i.test(trimmed) });
    if (/\bPRIMARY\s+KEY\b/i.test(trimmed)) setPrimaryKey([m[1]]);
  }
  return { columns, primaryKey };
}

// Net { table: { columns, primaryKey } } after replaying DDL in
// file order, plus event, CREATE TABLE parse, and unsupported
// shape counts.
export function replayMigrationConstraints(sqlFiles) {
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
        ...createTableConstraints(body, m[2], unsupported),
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
        if (/\bPRIMARY\s+KEY\b/i.test(m[3])) unsupported.push(`${m[1]}.${m[2]}:add-column-primary-key`);
        found.push({
          at: m.index,
          op: 'addColumn',
          table: m[1],
          column: { name: m[2], notNull: /\bNOT\s+NULL\b/i.test(m[3]) },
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
      const current = tables.get(event.table) ?? { columns: [], primaryKey: [] };
      if (event.op === 'create') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, {
            columns: event.columns.map((c) => ({ ...c })),
            primaryKey: [...event.primaryKey],
          });
        }
      } else if (event.op === 'createAsSelectStar') {
        if (!(event.ifNotExists && tables.has(event.table))) {
          tables.set(event.table, {
            columns: (tables.get(event.source)?.columns ?? [])
              .map((c) => ({ name: c.name, notNull: false })),
            primaryKey: [],
          });
        }
      } else if (event.op === 'drop') tables.delete(event.table);
      else if (event.op === 'rename') {
        tables.set(event.to, current);
        tables.delete(event.table);
      } else if (event.op === 'addColumn') {
        tables.set(event.table, { ...current, columns: [...current.columns, event.column] });
      } else if (event.op === 'dropColumn') {
        tables.set(event.table, {
          columns: current.columns.filter((c) => c.name !== event.column),
          primaryKey: current.primaryKey.filter((c) => c !== event.column),
        });
      } else {
        tables.set(event.table, {
          columns: current.columns.map(
            (c) => (c.name === event.column ? { ...c, name: event.to } : c),
          ),
          primaryKey: current.primaryKey.map((c) => (c === event.column ? event.to : c)),
        });
      }
    }
  }
  return { tables, events, createSeen, createParsed, unsupported };
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function auditSchemaMigrationConstraints(apps, knownLegacy = KNOWN_LEGACY_TABLES) {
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
    const schema = schemaConstraints(schemaText ?? '');
    const migrated = replayMigrationConstraints(sqlFiles ?? []);
    const legacy = [...(knownLegacy[app] ?? [])].sort();
    const schemaNames = schema.tables.map((t) => t.table);
    const schemaNameSet = new Set(schemaNames);
    const schemaColumnCount = schema.tables.reduce((n, t) => n + t.columns.length, 0);
    const unsupported = [...schema.unsupported, ...migrated.unsupported];
    const migrationOnly = [...migrated.tables.keys()].filter((t) => !schemaNameSet.has(t)).sort();
    const missingTables = schemaNames.filter((t) => !migrated.tables.has(t)).sort();
    const columnMismatches = [];
    const primaryKeyMismatches = [];
    const nullabilityMismatches = [];
    let comparedColumns = 0;
    let explicitNotNull = 0;
    for (const { table, columns, primaryKey } of schema.tables) {
      const net = migrated.tables.get(table);
      if (!net) continue;
      const netByName = new Map(net.columns.map((c) => [c.name, c]));
      const schemaByName = new Map(columns.map((c) => [c.name, c]));
      for (const { name } of columns) {
        if (!netByName.has(name)) columnMismatches.push(`${table}.${name}:schema-only`);
      }
      for (const { name } of net.columns) {
        if (!schemaByName.has(name)) columnMismatches.push(`${table}.${name}:migration-only`);
      }
      if (!sameList(primaryKey, net.primaryKey)) {
        primaryKeyMismatches.push({ table, schema: primaryKey, migration: net.primaryKey });
      }
      const solePrimaryKey = new Set([
        ...(primaryKey.length === 1 ? primaryKey : []),
        ...(net.primaryKey.length === 1 ? net.primaryKey : []),
      ]);
      for (const { name, notNull } of columns) {
        const netColumn = netByName.get(name);
        if (!netColumn || solePrimaryKey.has(name)) continue;
        comparedColumns += 1;
        if (notNull) explicitNotNull += 1;
        if (netColumn.notNull !== notNull) {
          nullabilityMismatches.push({
            table, column: name, schemaNotNull: notNull, migrationNotNull: netColumn.notNull,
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
    record(`${app}:constraint_shapes_supported`, unsupported.length === 0,
      unsupported.length === 0
        ? 'every column, primary key, and ADD COLUMN shape is supported'
        : `unsupported shapes: [${unsupported.join(', ')}]`);
    record(`${app}:every_schema_table_migrated`, missingTables.length === 0,
      missingTables.length === 0
        ? 'every schema table exists in the net migrated set'
        : `schema tables missing from migrations: [${missingTables.join(', ')}]`);
    record(`${app}:column_sets_match`, columnMismatches.length === 0,
      columnMismatches.length === 0
        ? 'every schema table column set equals its net migrated column set'
        : `column drift: [${columnMismatches.join(', ')}]`);
    record(`${app}:primary_keys_match`, primaryKeyMismatches.length === 0,
      primaryKeyMismatches.length === 0
        ? 'every ordered schema primary key equals its net migrated primary key'
        : `primary-key drift: ${primaryKeyMismatches.map((m) => `${m.table} schema [${m.schema.join(', ')}] migration [${m.migration.join(', ')}]`).join('; ')}`);
    record(`${app}:explicit_not_null_matches`, nullabilityMismatches.length === 0,
      nullabilityMismatches.length === 0
        ? 'every compared explicit NOT NULL flag matches (sole primary keys excluded)'
        : `nullability drift: ${nullabilityMismatches.map((m) => `${m.table}.${m.column} schema ${m.schemaNotNull} migration ${m.migrationNotNull}`).join('; ')}`);
    record(`${app}:migration_only_is_known_legacy`,
      sameList(migrationOnly, legacy),
      `migration-only tables [${migrationOnly.join(', ')}], pinned legacy [${legacy.join(', ')}]`);

    summaries.push({
      app,
      schemaTableCount: schema.tables.length,
      schemaColumnCount,
      primaryKeyTableCount: schema.tables.filter((t) => t.primaryKey.length > 0).length,
      compositePrimaryKeyTables: schema.tables
        .filter((t) => t.primaryKey.length > 1)
        .map((t) => ({ table: t.table, primaryKey: t.primaryKey })),
      tablesWithoutPrimaryKey: schema.tables
        .filter((t) => t.primaryKey.length === 0).map((t) => t.table),
      comparedNullabilityColumns: comparedColumns,
      explicitNotNullColumns: explicitNotNull,
      nullableColumns: comparedColumns - explicitNotNull,
      migratedTableCount: migrated.tables.size,
      migrationFileCount: (sqlFiles ?? []).length,
      ddlEventCount: migrated.events,
      createTableCount: migrated.createSeen,
      columnMismatches,
      primaryKeyMismatches,
      nullabilityMismatches,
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
  const result = auditSchemaMigrationConstraints(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'schema primary keys and explicit NOT NULL vs net migrated constraints (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    schemaTableCount: result.summaries.reduce((n, a) => n + a.schemaTableCount, 0),
    schemaColumnCount: result.summaries.reduce((n, a) => n + a.schemaColumnCount, 0),
    comparedNullabilityColumns: result.summaries
      .reduce((n, a) => n + a.comparedNullabilityColumns, 0),
    apps: result.summaries,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations are not executed and no database or stored data is inspected.',
      'Ordered primary keys and explicit NOT NULL only, with sole primary-key columns excluded from the NOT NULL token comparison: defaults, unique and foreign keys, indexes, CHECK constraints, and autoincrement are not compared.',
      'The pinned legacy entries tables have no schema declaration, so their constraints are not compared.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-schema-migration-constraints: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, `
    + `${evidence.schemaTableCount} schema tables, ${evidence.schemaColumnCount} schema columns, `
    + `${evidence.comparedNullabilityColumns} nullability columns compared`,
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
