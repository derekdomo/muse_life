// Synthetic self-test for audit-schema-migration-autoincrement.mjs. No real data.
import {
  auditSchemaMigrationAutoincrement,
  replayMigrationAutoincrement,
  schemaAutoincrement,
} from './audit-schema-migration-autoincrement.mjs';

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
    "  status: text('status').notNull(),",
    "  label: text('label').default('a,b'),",
    "  score: real('score'),",
    '});',
    'export const b = sqliteTable("beta", {',
    '  id: integer("id").primaryKey({ autoIncrement: true }),',
    '  revision: integer("revision").notNull(),',
    '});',
    "export const d = sqliteTable('delta', {",
    "  id: integer('id').primaryKey({ autoIncrement: false }),",
    "  name: text('name'),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE `beta` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `revision` integer NOT NULL);',
        'CREATE TABLE delta (id INTEGER PRIMARY KEY, name text);',
        'ALTER TABLE alpha ADD COLUMN score REAL;',
        'ALTER TABLE alpha ADD COLUMN temp_flag integer;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- ALTER TABLE alpha ADD COLUMN commented_out integer PRIMARY KEY AUTOINCREMENT;',
        '/* DROP TABLE alpha; */',
        'CREATE TABLE alpha (id INTEGER, status text NOT NULL,',
        "  label text DEFAULT 'AUTOINCREMENT,a',",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)), UNIQUE (status));',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationAutoincrement([app], legacy).failures;
};
const SHAPES = 'synthetic-app:autoincrement_shapes_supported';
const LEGAL = 'synthetic-app:autoincrement_legal';
const MATCH = 'synthetic-app:autoincrement_matches';

check('good synthetic case passes all checks',
  auditSchemaMigrationAutoincrement([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationAutoincrement([goodApp()], {}).checks.length === 11);
check('empty app list fails',
  auditSchemaMigrationAutoincrement([], {}).failures.includes('apps_discovered'));
check('schema autoincrement extracted, explicit false separate from absence',
  JSON.stringify(schemaAutoincrement(goodApp().schemaText).tables.map((t) => t.columns))
    === JSON.stringify([
      [
        { name: 'id', autoIncrement: false, explicitAutoIncrementFalse: false },
        { name: 'status', autoIncrement: false, explicitAutoIncrementFalse: false },
        { name: 'label', autoIncrement: false, explicitAutoIncrementFalse: false },
        { name: 'score', autoIncrement: false, explicitAutoIncrementFalse: false },
      ],
      [
        { name: 'id', autoIncrement: true, explicitAutoIncrementFalse: false },
        { name: 'revision', autoIncrement: false, explicitAutoIncrementFalse: false },
      ],
      [
        { name: 'id', autoIncrement: false, explicitAutoIncrementFalse: true },
        { name: 'name', autoIncrement: false, explicitAutoIncrementFalse: false },
      ],
    ]));
check('constraints, comments, quoted commas, and string AUTOINCREMENT never become autoincrement',
  replayMigrationAutoincrement(goodApp().sqlFiles).tables.get('alpha').columns.length === 4
    && replayMigrationAutoincrement(goodApp().sqlFiles).tables.get('alpha').columns
      .every((c) => c.autoIncrement === false));
check('schema adding autoincrement fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("integer('id').primaryKey(),", "integer('id').primaryKey({ autoIncrement: true }),"); })
    .includes(MATCH));
check('schema dropping autoincrement fails',
  mutated((a) => { a.schemaText = a.schemaText.replace('.primaryKey({ autoIncrement: true })', '.primaryKey()'); })
    .includes(MATCH));
check('schema explicit false against SQL AUTOINCREMENT fails',
  mutated((a) => { a.schemaText = a.schemaText.replace('autoIncrement: true', 'autoIncrement: false'); })
    .includes(MATCH));
check('migration dropping AUTOINCREMENT fails',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace(' PRIMARY KEY AUTOINCREMENT NOT NULL', ' PRIMARY KEY NOT NULL'); })
    .includes(MATCH));
check('migration AUTOINCREMENT under an explicit false fails',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('id INTEGER PRIMARY KEY, name', 'id INTEGER PRIMARY KEY AUTOINCREMENT, name'); })
    .includes(MATCH));
check('non-integer SQL AUTOINCREMENT is illegal',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('`id` integer PRIMARY KEY AUTOINCREMENT', '`id` text PRIMARY KEY AUTOINCREMENT'); })
    .includes(LEGAL));
check('SQL AUTOINCREMENT without a primary key is illegal',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('integer PRIMARY KEY AUTOINCREMENT', 'integer AUTOINCREMENT'); })
    .includes(LEGAL));
check('table-constraint AUTOINCREMENT is illegal',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('PRIMARY KEY (id),', 'PRIMARY KEY (id) AUTOINCREMENT,'); })
    .includes(LEGAL));
check('ADD COLUMN AUTOINCREMENT is illegal',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('ADD COLUMN score REAL', 'ADD COLUMN score integer PRIMARY KEY AUTOINCREMENT'); })
    .includes(LEGAL));
check('non-integer schema autoincrement is illegal',
  mutated((a) => { a.schemaText = a.schemaText.replace("text('status').notNull()", "text('status').primaryKey({ autoIncrement: true })"); })
    .includes(LEGAL));
check('second schema autoincrement column is illegal',
  mutated((a) => { a.schemaText = a.schemaText.replace('integer("revision").notNull()', 'integer("revision").primaryKey({ autoIncrement: true })'); })
    .includes(LEGAL));
check('schema autoincrement beside a composite key is illegal',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      'integer("revision").notNull(),\n});',
      'integer("revision").notNull(),\n}, (t) => [primaryKey({ columns: [t.id, t.revision] })]);',
    );
  }).includes(LEGAL));
check('unparsed primary-key shape fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace('autoIncrement: true', 'autoIncrement: 1'); })
    .includes(SHAPES));
check('stray autoIncrement token fails closed',
  mutated((a) => { a.schemaText += '\nconst extra = { autoIncrement: true };\n'; })
    .includes(SHAPES));
check('second primary-key call fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace('.primaryKey({ autoIncrement: true }),', '.primaryKey({ autoIncrement: true }).primaryKey(),'); })
    .includes(SHAPES));
check('unaccounted SQL AUTOINCREMENT token fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'ALTER TABLE beta ADD CONSTRAINT c CHECK (revision > 0) AUTOINCREMENT;' });
  }).includes(SHAPES));
check('unparsed schema column entry fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace("  score: real('score'),", "  score: real('score'),\n  ...extraColumns,"); })
    .includes(SHAPES));
check('schema column without a migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("score: real('score'),", "score: real('score'), extra: text('extra'),"); })
    .includes('synthetic-app:column_sets_match'));
check('migration column the schema never declares fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'ALTER TABLE beta ADD COLUMN surprise text;' });
  }).includes('synthetic-app:column_sets_match'));
check('rename column preserves autoincrement',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE beta RENAME COLUMN id TO beta_id;' });
    a.schemaText = a.schemaText.replace('integer("id")', 'integer("beta_id")');
  }).length === 0);
check('rename rebuild keeps the final autoincrement',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE beta_new (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, revision integer NOT NULL);',
        'DROP TABLE beta;',
        'ALTER TABLE beta_new RENAME TO beta;',
      ].join('\n'),
    });
  }).length === 0);
check('rebuild that drops autoincrement fails',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE beta_new (id integer PRIMARY KEY NOT NULL, revision integer NOT NULL);',
        'DROP TABLE beta;',
        'ALTER TABLE beta_new RENAME TO beta;',
      ].join('\n'),
    });
  }).includes(MATCH));
check('AS SELECT star does not carry autoincrement over',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta;',
        'ALTER TABLE beta_backup RENAME TO beta;',
      ].join('\n'),
    });
  }).includes(MATCH));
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
check('IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_again.sql',
      text: 'CREATE TABLE IF NOT EXISTS beta (id integer PRIMARY KEY, revision integer);',
    });
  }).length === 0);
check('dropped autoincrement table leaves the net set',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_temp.sql',
      text: 'CREATE TABLE temp_ids (id integer PRIMARY KEY AUTOINCREMENT);\nDROP TABLE temp_ids;',
    });
  }).length === 0);
check('pinned legacy table passes, unpinned fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id integer);' });
  }, { 'synthetic-app': ['entries'] }).length === 0
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id integer);' });
    }).includes('synthetic-app:migration_only_is_known_legacy'));
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; }).includes('synthetic-app:schema_columns_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; }).includes('synthetic-app:migrations_present'));
check('unparsed CREATE TABLE shape fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE TABLE gamma AS SELECT id FROM beta;' });
  }).includes('synthetic-app:every_create_table_parsed'));

console.log(`validate-schema-migration-autoincrement: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
