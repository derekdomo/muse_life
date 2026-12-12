// Synthetic self-test for audit-schema-migration-defaults.mjs. No real data.
import {
  auditSchemaMigrationDefaults,
  replayMigrationDefaults,
  schemaDefaults,
} from './audit-schema-migration-defaults.mjs';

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
    "  status: text('status').notNull().default('idle'),",
    "  count: integer('count').notNull().default(0),",
    "  done: integer('done', { mode: 'boolean' }).notNull().default(false),",
    '  note: text(\'note\').notNull().default(""),',
    "  label: text('label').default('a,b'),",
    "  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date()),",
    "  score: real('score'),",
    '});',
    'export const b = sqliteTable("beta", {',
    '  id: integer("id").primaryKey({ autoIncrement: true }),',
    '  revision: integer("revision").notNull().default(1),',
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE `beta` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `revision` integer DEFAULT 1 NOT NULL);',
        'ALTER TABLE alpha RENAME COLUMN old_count TO count;',
        'ALTER TABLE alpha ADD COLUMN score REAL;',
        'ALTER TABLE alpha ADD COLUMN temp_flag integer NOT NULL DEFAULT 9;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- ALTER TABLE alpha ADD COLUMN commented_out text DEFAULT \'x\';',
        '/* DROP TABLE alpha; */',
        "CREATE TABLE alpha (id INTEGER, status text NOT NULL DEFAULT 'idle',",
        '  old_count integer NOT NULL DEFAULT 0, done integer NOT NULL DEFAULT 0,',
        "  note text NOT NULL DEFAULT '', label text DEFAULT 'a,b', created_at integer NOT NULL,",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)), UNIQUE (status));',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationDefaults([app], legacy).failures;
};
const SHAPES = 'synthetic-app:default_shapes_supported';
const MATCH = 'synthetic-app:sql_defaults_match';

check('good synthetic case passes all checks',
  auditSchemaMigrationDefaults([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationDefaults([goodApp()], {}).checks.length === 10);
check('empty app list fails',
  auditSchemaMigrationDefaults([], {}).failures.includes('apps_discovered'));
check('schema defaults extracted, boolean mapped, app default separate',
  JSON.stringify(schemaDefaults(goodApp().schemaText).tables[0].columns)
    === JSON.stringify([
      { name: 'id', sqlDefault: null, appDefault: false },
      { name: 'status', sqlDefault: { kind: 'string', value: 'idle' }, appDefault: false },
      { name: 'count', sqlDefault: { kind: 'number', value: 0 }, appDefault: false },
      { name: 'done', sqlDefault: { kind: 'number', value: 0 }, appDefault: false },
      { name: 'note', sqlDefault: { kind: 'string', value: '' }, appDefault: false },
      { name: 'label', sqlDefault: { kind: 'string', value: 'a,b' }, appDefault: false },
      { name: 'created_at', sqlDefault: null, appDefault: true },
      { name: 'score', sqlDefault: null, appDefault: false },
    ]));
check('constraints, comments, and quoted commas never become columns',
  replayMigrationDefaults(goodApp().sqlFiles).tables.get('alpha').columns.length === 8
    && JSON.stringify(replayMigrationDefaults(goodApp().sqlFiles).tables.get('alpha').columns[5])
      === JSON.stringify({ name: 'label', sqlDefault: { kind: 'string', value: 'a,b' } }));
check('schema default changed fails',
  mutated((a) => { a.schemaText = a.schemaText.replace(".default('idle')", ".default('busy')"); })
    .includes(MATCH));
check('migration default changed fails',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace("DEFAULT 'idle'", "DEFAULT 'busy'"); })
    .includes(MATCH));
check('schema dropping a default fails',
  mutated((a) => { a.schemaText = a.schemaText.replace(".notNull().default(0),\n  done", ".notNull(),\n  done"); })
    .includes(MATCH));
check('migration default on a column with none fails',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('ADD COLUMN score REAL', 'ADD COLUMN score REAL DEFAULT 2'); })
    .includes(MATCH));
check('SQL default under an app default fails',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('created_at integer NOT NULL', 'created_at integer NOT NULL DEFAULT 0'); })
    .includes(MATCH));
check('boolean true against SQL 0 fails',
  mutated((a) => { a.schemaText = a.schemaText.replace('.default(false)', '.default(true)'); })
    .includes(MATCH));
check('string default is not a number default',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('old_count integer NOT NULL DEFAULT 0', "old_count integer NOT NULL DEFAULT '0'"); })
    .includes(MATCH));
check('expression SQL default fails closed',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('old_count integer NOT NULL DEFAULT 0', 'old_count integer NOT NULL DEFAULT (1 + 1)'); })
    .includes(SHAPES));
check('CURRENT_TIMESTAMP SQL default fails closed',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('created_at integer NOT NULL', 'created_at integer NOT NULL DEFAULT CURRENT_TIMESTAMP'); })
    .includes(SHAPES));
check('sql template schema default fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace(".default('idle')", ".default(sql`'idle'`)"); })
    .includes(SHAPES));
check('unknown app default fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace('() => new Date()', '() => Date.now()'); })
    .includes(SHAPES));
check('second schema default fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace(".default('idle')", ".default('idle').default('busy')"); })
    .includes(SHAPES));
check('boolean default without boolean mode fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace(", { mode: 'boolean' }", ''); })
    .includes(SHAPES));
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
check('rename column preserves its default',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE alpha RENAME COLUMN status TO state;' });
    a.schemaText = a.schemaText.replace("text('status')", "text('state')");
  }).length === 0);
check('rename rebuild keeps the final defaults',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        "CREATE TABLE alpha_new (id integer PRIMARY KEY, status text NOT NULL DEFAULT 'idle', count integer NOT NULL DEFAULT 0, done integer NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '', label text DEFAULT 'a,b', created_at integer NOT NULL, score real);",
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('rebuild that drops a default fails',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        "CREATE TABLE alpha_new (id integer PRIMARY KEY, status text NOT NULL, count integer NOT NULL DEFAULT 0, done integer NOT NULL DEFAULT 0, note text NOT NULL DEFAULT '', label text DEFAULT 'a,b', created_at integer NOT NULL, score real);",
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).includes(MATCH));
check('AS SELECT star does not carry defaults over',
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
      text: 'CREATE TABLE IF NOT EXISTS beta (id integer, revision integer DEFAULT 7);',
    });
  }).length === 0);
check('parenthesized literal default compares equal',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('DEFAULT 1 NOT NULL', 'DEFAULT (1) NOT NULL'); })
    .length === 0);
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

console.log(`validate-schema-migration-defaults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
