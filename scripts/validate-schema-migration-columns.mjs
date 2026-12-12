// Synthetic self-test for audit-schema-migration-columns.mjs. No real data.
import {
  auditSchemaMigrationColumns,
  replayMigrationColumns,
  schemaColumns,
} from './audit-schema-migration-columns.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    "export const a = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey(),",
    "  key: text('key').notNull(),",
    "  note: text('note'),",
    '});',
    'export const b = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  amount: real("amount"),',
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_beta.sql',
      text: [
        'CREATE TABLE `beta` (`id` integer PRIMARY KEY, `amount` real);',
        'ALTER TABLE alpha RENAME COLUMN old_note TO note;',
        'ALTER TABLE alpha ADD COLUMN temp_flag integer;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- ALTER TABLE alpha ADD COLUMN commented_out text;',
        '/* DROP TABLE alpha; */',
        "CREATE TABLE alpha (id integer, key text NOT NULL DEFAULT 'a,b', old_note text,",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)), UNIQUE (key));',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationColumns([app], legacy).failures;
};

check('good synthetic case passes all checks',
  auditSchemaMigrationColumns([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationColumns([goodApp()], {}).checks.length === 10);
check('empty app list fails',
  auditSchemaMigrationColumns([], {}).failures.includes('apps_discovered'));
check('schema columns are extracted per table, key included',
  JSON.stringify(schemaColumns(goodApp().schemaText).tables)
    === JSON.stringify([
      { table: 'alpha', columns: ['id', 'key', 'note'] },
      { table: 'beta', columns: ['id', 'amount'] },
    ]));
check('constraints, comments, and quoted commas never become columns',
  JSON.stringify([...replayMigrationColumns(goodApp().sqlFiles).tables.get('alpha')].sort())
    === JSON.stringify(['id', 'key', 'note']));
check('schema column without a migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("note: text('note'),", "note: text('note'), extra: text('extra'),"); })
    .includes('synthetic-app:column_sets_match'));
check('migration column the schema never declares fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'ALTER TABLE beta ADD COLUMN surprise text;' });
  }).includes('synthetic-app:column_sets_match'));
check('dropping a schema column fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'ALTER TABLE beta DROP COLUMN amount;' });
  }).includes('synthetic-app:column_sets_match'));
check('rename rebuild keeps the final column set',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer, key text, note text);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('unparsed CREATE TABLE shape fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_as.sql', text: 'CREATE TABLE gamma AS SELECT id FROM alpha;' });
  }).includes('synthetic-app:every_create_table_parsed'));
check('unparsed schema declaration fails closed',
  mutated((a) => { a.schemaText += '\nexport const c = sqliteTable(dynamicName, {});'; })
    .includes('synthetic-app:every_schema_declaration_parsed'));
check('duplicate schema column fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("note: text('note'),", "note: text('note'), noteAgain: text('note'),"); })
    .includes('synthetic-app:schema_columns_unique'));
check('column added twice in migrations fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_dup.sql', text: 'ALTER TABLE beta ADD COLUMN amount real;' });
  }).includes('synthetic-app:migrated_columns_unique'));
check('pinned legacy table passes without a column comparison',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id integer, anything text);' });
  }, { 'synthetic-app': ['entries'] }).length === 0);
check('unpinned migration-only table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE TABLE extra (id integer);' });
  }).includes('synthetic-app:migration_only_is_known_legacy'));
check('AS SELECT star backup copies columns and drops cleanly',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta_backup;',
      ].join('\n'),
    });
  }).length === 0);
check('CREATE IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_noop.sql',
      text: 'CREATE TABLE IF NOT EXISTS beta (stale text);',
    });
  }).length === 0);
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; })
    .includes('synthetic-app:schema_columns_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; })
    .includes('synthetic-app:migrations_present'));
check('file order decides the net column set',
  mutated((a) => {
    a.sqlFiles.push({ name: '0000_early.sql', text: 'CREATE TABLE beta (stale text);' });
  }).length === 0);

console.log(`validate-schema-migration-columns: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
