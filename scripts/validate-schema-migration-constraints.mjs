// Synthetic self-test for audit-schema-migration-constraints.mjs. No real data.
import {
  auditSchemaMigrationConstraints,
  replayMigrationConstraints,
  schemaConstraints,
} from './audit-schema-migration-constraints.mjs';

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
    '  id: integer("id").primaryKey({ autoIncrement: true }),',
    '  amount: real("amount"),',
    '});',
    "export const l = sqliteTable('ledger', {",
    "  localDate: text('local_date').notNull(),",
    "  category: text('category', { enum: ['one', 'two'] }).notNull(),",
    "  value: integer('value').notNull(),",
    '}, (table) => [',
    '  primaryKey({ columns: [table.localDate, table.category] }),',
    ']);',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE `beta` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `amount` real);',
        'ALTER TABLE alpha RENAME COLUMN old_note TO note;',
        'ALTER TABLE alpha ADD COLUMN score REAL;',
        'ALTER TABLE alpha ADD COLUMN temp_flag integer NOT NULL DEFAULT 0;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
        'CREATE TABLE ledger (local_date text NOT NULL, category text NOT NULL,',
        '  value integer NOT NULL,',
        '  CONSTRAINT `ledger_pk` PRIMARY KEY(`local_date`, `category`));',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- ALTER TABLE alpha ADD COLUMN commented_out text NOT NULL;',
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
  return auditSchemaMigrationConstraints([app], legacy).failures;
};

check('good synthetic case passes all checks',
  auditSchemaMigrationConstraints([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationConstraints([goodApp()], {}).checks.length === 11);
check('empty app list fails',
  auditSchemaMigrationConstraints([], {}).failures.includes('apps_discovered'));
check('schema keys and nullability are extracted, composite mapped by property',
  JSON.stringify(schemaConstraints(goodApp().schemaText).tables)
    === JSON.stringify([
      {
        table: 'alpha',
        columns: [
          { name: 'id', notNull: false }, { name: 'key', notNull: true },
          { name: 'note', notNull: false }, { name: 'score', notNull: false },
        ],
        primaryKey: ['id'],
      },
      {
        table: 'beta',
        columns: [{ name: 'id', notNull: false }, { name: 'amount', notNull: false }],
        primaryKey: ['id'],
      },
      {
        table: 'ledger',
        columns: [
          { name: 'local_date', notNull: true }, { name: 'category', notNull: true },
          { name: 'value', notNull: true },
        ],
        primaryKey: ['local_date', 'category'],
      },
    ]));
check('constraints, comments, and quoted commas never become columns',
  JSON.stringify(replayMigrationConstraints(goodApp().sqlFiles).tables.get('alpha'))
    === JSON.stringify({
      columns: [
        { name: 'id', notNull: false }, { name: 'key', notNull: true },
        { name: 'note', notNull: false }, { name: 'score', notNull: false },
      ],
      primaryKey: ['id'],
    }));
check('schema dropping notNull fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("key: text('key').notNull()", "key: text('key')"); })
    .includes('synthetic-app:explicit_not_null_matches'));
check('migration adding NOT NULL to a nullable column fails',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('old_note text', 'old_note text NOT NULL');
  }).includes('synthetic-app:explicit_not_null_matches'));
check('ADD COLUMN NOT NULL drift fails',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('ADD COLUMN score REAL', 'ADD COLUMN score REAL NOT NULL');
  }).includes('synthetic-app:explicit_not_null_matches'));
check('schema primary key moved to another column fails',
  mutated((a) => {
    a.schemaText = a.schemaText
      .replace("id: integer('id').primaryKey()", "id: integer('id')")
      .replace("key: text('key').notNull()", "key: text('key').primaryKey()");
  }).includes('synthetic-app:primary_keys_match'));
check('migration primary key removed fails',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('PRIMARY KEY (id), ', '');
  }).includes('synthetic-app:primary_keys_match'));
check('composite primary key order matters',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text
      .replace('PRIMARY KEY(`local_date`, `category`)', 'PRIMARY KEY(`category`, `local_date`)');
  }).includes('synthetic-app:primary_keys_match'));
check('composite primary key columns still compare NOT NULL',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('category text NOT NULL', 'category text');
  }).includes('synthetic-app:explicit_not_null_matches'));
check('sole primary key NOT NULL token may be present or absent',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('AUTOINCREMENT NOT NULL', 'AUTOINCREMENT');
    a.schemaText = a.schemaText.replace(
      "id: integer('id').primaryKey()",
      "id: integer('id').primaryKey().notNull()",
    );
  }).length === 0);
check('second primary key definition fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text
      .replace('`amount` real', '`amount` real PRIMARY KEY');
  }).includes('synthetic-app:constraint_shapes_supported'));
check('ADD COLUMN primary key fails closed',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_pk.sql',
      text: 'ALTER TABLE beta ADD COLUMN extra integer PRIMARY KEY;',
    });
  }).includes('synthetic-app:constraint_shapes_supported'));
check('unmapped composite key property fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace('table.category', 'table.missing');
  }).includes('synthetic-app:constraint_shapes_supported'));
check('unparsed schema column entry fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace("  note: text('note'),", "  note: text('note'),\n  ...extraColumns,");
  }).includes('synthetic-app:constraint_shapes_supported'));
check('schema column without a migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("note: text('note'),", "note: text('note'), extra: text('extra'),"); })
    .includes('synthetic-app:column_sets_match'));
check('migration column the schema never declares fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'ALTER TABLE beta ADD COLUMN surprise text;' });
  }).includes('synthetic-app:column_sets_match'));
check('rename column preserves key and nullability',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE alpha RENAME COLUMN id TO alpha_id;',
    });
    a.schemaText = a.schemaText.replace("id: integer('id')", "id: integer('alpha_id')");
  }).length === 0);
check('rename rebuild keeps the final constraints',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer PRIMARY KEY, key text NOT NULL, note text, score real);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('rebuild that drops NOT NULL fails',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id integer PRIMARY KEY, key text, note text, score real);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).includes('synthetic-app:explicit_not_null_matches'));
check('AS SELECT star does not carry constraints over',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta;',
        'ALTER TABLE beta_backup RENAME TO beta;',
      ].join('\n'),
    });
  }).includes('synthetic-app:primary_keys_match'));
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta_backup;',
      ].join('\n'),
    });
  }).length === 0);
check('table without a primary key on both sides passes',
  mutated((a) => {
    a.schemaText += "\nexport const d = sqliteTable('delta', { note: text('note') });";
    a.sqlFiles.push({ name: '0003_delta.sql', text: 'CREATE TABLE delta (note text);' });
  }).length === 0);
check('unparsed CREATE TABLE shape fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_as.sql', text: 'CREATE TABLE gamma AS SELECT id FROM alpha;' });
  }).includes('synthetic-app:every_create_table_parsed'));
check('unparsed schema declaration fails closed',
  mutated((a) => { a.schemaText += '\nexport const c = sqliteTable(dynamicName, {});'; })
    .includes('synthetic-app:every_schema_declaration_parsed'));
check('pinned legacy table passes without a constraint comparison',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id integer, anything text);' });
  }, { 'synthetic-app': ['entries'] }).length === 0);
check('unpinned migration-only table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE TABLE extra (id integer);' });
  }).includes('synthetic-app:migration_only_is_known_legacy'));
check('CREATE IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_noop.sql',
      text: 'CREATE TABLE IF NOT EXISTS beta (stale text NOT NULL);',
    });
  }).length === 0);
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; })
    .includes('synthetic-app:schema_columns_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; })
    .includes('synthetic-app:migrations_present'));

console.log(`validate-schema-migration-constraints: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
