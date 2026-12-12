// Synthetic self-test for audit-schema-migration-types.mjs. No real data.
import {
  auditSchemaMigrationTypes,
  replayMigrationColumnTypes,
  schemaColumnTypes,
} from './audit-schema-migration-types.mjs';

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
    "  score: real('score'),",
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
        'ALTER TABLE alpha ADD COLUMN score REAL;',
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
        "CREATE TABLE alpha (id INTEGER, key text NOT NULL DEFAULT 'a,b', old_note text,",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)), UNIQUE (key));',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationTypes([app], legacy).failures;
};

check('good synthetic case passes all checks',
  auditSchemaMigrationTypes([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationTypes([goodApp()], {}).checks.length === 9);
check('empty app list fails',
  auditSchemaMigrationTypes([], {}).failures.includes('apps_discovered'));
check('schema types are extracted per table, key included',
  JSON.stringify(schemaColumnTypes(goodApp().schemaText).tables)
    === JSON.stringify([
      {
        table: 'alpha',
        columns: [
          { name: 'id', type: 'integer' }, { name: 'key', type: 'text' },
          { name: 'note', type: 'text' }, { name: 'score', type: 'real' },
        ],
      },
      {
        table: 'beta',
        columns: [{ name: 'id', type: 'integer' }, { name: 'amount', type: 'real' }],
      },
    ]));
check('constraints, comments, and quoted commas never become typed columns',
  JSON.stringify(replayMigrationColumnTypes(goodApp().sqlFiles).tables.get('alpha'))
    === JSON.stringify([
      { name: 'id', type: 'integer' }, { name: 'key', type: 'text' },
      { name: 'note', type: 'text' }, { name: 'score', type: 'real' },
    ]));
check('schema type drift from the migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("score: real('score')", "score: integer('score')"); })
    .includes('synthetic-app:column_types_match'));
check('migration type drift from the schema fails',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('`amount` real', '`amount` text');
  }).includes('synthetic-app:column_types_match'));
check('added column with the wrong type fails',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('ADD COLUMN score REAL', 'ADD COLUMN score text');
  }).includes('synthetic-app:column_types_match'));
check('schema column without a migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("note: text('note'),", "note: text('note'), extra: text('extra'),"); })
    .includes('synthetic-app:column_types_match'));
check('migration column the schema never declares fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'ALTER TABLE beta ADD COLUMN surprise text;' });
  }).includes('synthetic-app:column_types_match'));
check('untyped CREATE TABLE column fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('`amount` real', '`amount`');
  }).includes('synthetic-app:every_column_definition_typed'));
check('unknown CREATE TABLE type fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('`amount` real', '`amount` varchar');
  }).includes('synthetic-app:every_column_definition_typed'));
check('untyped ADD COLUMN fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('ADD COLUMN score REAL;', 'ADD COLUMN score;');
  }).includes('synthetic-app:every_column_definition_typed'));
check('rename column preserves its type',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE beta RENAME COLUMN amount TO total;',
    });
    a.schemaText = a.schemaText.replace('amount: real("amount")', 'total: real("total")');
  }).length === 0);
check('rename rebuild keeps the final types',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer, key text, note text, score real);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('rebuild that changes a type fails',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer, key text, note text, score integer);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).includes('synthetic-app:column_types_match'));
check('unparsed CREATE TABLE shape fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_as.sql', text: 'CREATE TABLE gamma AS SELECT id FROM alpha;' });
  }).includes('synthetic-app:every_create_table_parsed'));
check('unparsed schema declaration fails closed',
  mutated((a) => { a.schemaText += '\nexport const c = sqliteTable(dynamicName, {});'; })
    .includes('synthetic-app:every_schema_declaration_parsed'));
check('pinned legacy table passes without a type comparison',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id integer, anything text);' });
  }, { 'synthetic-app': ['entries'] }).length === 0);
check('unpinned migration-only table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE TABLE extra (id integer);' });
  }).includes('synthetic-app:migration_only_is_known_legacy'));
check('AS SELECT star backup copies types and drops cleanly',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta;',
        'ALTER TABLE beta_backup RENAME TO beta;',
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
check('file order decides the net types',
  mutated((a) => {
    a.sqlFiles.push({ name: '0000_early.sql', text: 'CREATE TABLE beta (id text, amount text);' });
  }).length === 0);

console.log(`validate-schema-migration-types: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
