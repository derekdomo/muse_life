// Synthetic self-test for audit-schema-migration-tables.mjs. No real data.
import {
  auditSchemaMigrationTables,
  replayMigrationTables,
  schemaTables,
} from './audit-schema-migration-tables.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    "export const a = sqliteTable('alpha', {});",
    'export const b = sqliteTable("beta", {});',
  ].join('\n'),
  sqlFiles: [
    { name: '0002_beta.sql', text: 'CREATE TABLE `beta` (id integer);' },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- CREATE TABLE commented_out (id integer);',
        '/* DROP TABLE alpha; */',
        'CREATE TABLE alpha (id integer);',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationTables([app], legacy).failures;
};

check('good synthetic case passes all checks',
  auditSchemaMigrationTables([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationTables([goodApp()], {}).checks.length === 6);
check('empty app list fails',
  auditSchemaMigrationTables([], {}).failures.includes('apps_discovered'));
check('schema table names are extracted in order',
  JSON.stringify(schemaTables(goodApp().schemaText)) === JSON.stringify(['alpha', 'beta']));
check('commented DDL is never replayed',
  JSON.stringify(replayMigrationTables(goodApp().sqlFiles).tables)
    === JSON.stringify(['alpha', 'beta']));
check('schema table without a migration fails',
  mutated((a) => { a.schemaText += "\nexport const c = sqliteTable('gamma', {});" ; })
    .includes('synthetic-app:every_schema_table_migrated'));
check('unpinned migration-only table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE TABLE extra (id integer);' });
  }).includes('synthetic-app:migration_only_is_known_legacy'));
check('pinned legacy table passes',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE TABLE entries (id integer);' });
  }, { 'synthetic-app': ['entries'] }).length === 0);
check('pinned legacy table disappearing fails',
  auditSchemaMigrationTables([goodApp()], { 'synthetic-app': ['entries'] })
    .failures.includes('synthetic-app:migration_only_is_known_legacy'));
check('rename rebuild lands on the final table name',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('dropping a schema table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP TABLE beta;' });
  }).includes('synthetic-app:every_schema_table_migrated'));
check('duplicate schema declaration fails',
  mutated((a) => { a.schemaText += "\nexport const a2 = sqliteTable('alpha', {});" ; })
    .includes('synthetic-app:schema_tables_unique'));
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; })
    .includes('synthetic-app:schema_tables_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; })
    .includes('synthetic-app:migrations_present'));
check('file order decides the net set',
  mutated((a) => {
    a.sqlFiles.push({ name: '0000_early_drop.sql', text: 'DROP TABLE beta;' });
  }).length === 0);

console.log(`validate-schema-migration-tables: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
