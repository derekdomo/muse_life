// Synthetic self-test for audit-schema-migration-unique.mjs. No real data.
import {
  auditSchemaMigrationUnique,
  netUniqueConstraints,
  replayMigrationUnique,
  schemaUniqueConstraints,
} from './audit-schema-migration-unique.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// alpha.code is satisfied inline, beta.token by a unique index, and
// the beta composite index plus the delta table constraint are
// migration-only and pinned.
const PIN = {
  'synthetic-app': [
    { table: 'beta', columns: ['revision', 'id'], kind: 'index', name: 'beta_revision_id_idx' },
    { table: 'delta', columns: ['name', 'id'], kind: 'table', name: null },
  ],
};
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    "// uniqueIndex('commented') and .unique('commented') never count",
    "export const a = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey(),",
    "  code: text('code').notNull().unique(),",
    "  label: text('label').default('a,b'),",
    "  score: real('score'),",
    '});',
    'export const b = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  revision: integer("revision").notNull(),',
    '  token: text("token").unique(),',
    '});',
    "export const d = sqliteTable('delta', {",
    "  id: integer('id').primaryKey(),",
    "  name: text('name'),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE `beta` (`id` integer PRIMARY KEY NOT NULL, `revision` integer NOT NULL, `token` text);',
        'CREATE UNIQUE INDEX beta_token_idx ON beta (token);',
        'CREATE UNIQUE INDEX beta_revision_id_idx ON beta (revision, id);',
        'CREATE INDEX alpha_label_idx ON alpha (label);',
        'ALTER TABLE alpha ADD COLUMN score REAL;',
        'ALTER TABLE alpha ADD COLUMN temp_flag integer;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id integer);',
        '-- CREATE UNIQUE INDEX commented_idx ON alpha (label);',
        '/* DROP TABLE alpha; UNIQUE */',
        'CREATE TABLE alpha (id INTEGER, code text NOT NULL UNIQUE,',
        "  label text DEFAULT 'UNIQUE,a',",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)));',
        'CREATE TABLE delta (id INTEGER PRIMARY KEY, name text, UNIQUE (name, id));',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}, pin = PIN) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationUnique([app], legacy, pin).failures;
};
const SHAPES = 'synthetic-app:unique_shapes_supported';
const SATISFIED = 'synthetic-app:schema_unique_satisfied';
const REFERENCES = 'synthetic-app:unique_references_exist';
const DUPLICATE = 'synthetic-app:no_duplicate_unique_constraints';
const PINNED = 'synthetic-app:migration_only_unique_is_pinned';

check('good synthetic case passes all checks',
  auditSchemaMigrationUnique([goodApp()], {}, PIN).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationUnique([goodApp()], {}, PIN).checks.length === 13);
check('empty app list fails',
  auditSchemaMigrationUnique([], {}, {}).failures.includes('apps_discovered'));
check('schema .unique() extracted, comments never count',
  JSON.stringify(schemaUniqueConstraints(goodApp().schemaText).tables.map((t) => t.columns))
    === JSON.stringify([
      [
        { name: 'id', unique: false },
        { name: 'code', unique: true },
        { name: 'label', unique: false },
        { name: 'score', unique: false },
      ],
      [
        { name: 'id', unique: false },
        { name: 'revision', unique: false },
        { name: 'token', unique: true },
      ],
      [{ name: 'id', unique: false }, { name: 'name', unique: false }],
    ]));
check('inline and unique-index satisfaction told apart',
  JSON.stringify(auditSchemaMigrationUnique([goodApp()], {}, PIN).summaries[0].schemaUnique)
    === JSON.stringify([
      { table: 'alpha', column: 'code', satisfiedBy: [{ kind: 'inline', name: null }] },
      { table: 'beta', column: 'token', satisfiedBy: [{ kind: 'index', name: 'beta_token_idx' }] },
    ]));
check('composite index and table constraint parsed, comments and strings never count',
  JSON.stringify(netUniqueConstraints(replayMigrationUnique(goodApp().sqlFiles)))
    === JSON.stringify([
      { table: 'alpha', columns: ['code'], kind: 'inline', name: null },
      { table: 'beta', columns: ['revision', 'id'], kind: 'index', name: 'beta_revision_id_idx' },
      { table: 'beta', columns: ['token'], kind: 'index', name: 'beta_token_idx' },
      { table: 'delta', columns: ['name', 'id'], kind: 'table', name: null },
    ]));
check('UNIQUE inside a string literal is not DDL',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_seed.sql', text: "INSERT INTO alpha (label) VALUES ('CREATE UNIQUE INDEX x ON alpha (label)');" });
  }).length === 0);
check('single-column table constraint satisfies schema .unique()',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text
      .replace('code text NOT NULL UNIQUE', 'code text NOT NULL')
      .replace('CHECK (id IN (1, 2)))', 'CHECK (id IN (1, 2)), UNIQUE (code))');
  }).length === 0);
check('named table and inline constraints supported',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text
      .replace('code text NOT NULL UNIQUE', 'code text NOT NULL CONSTRAINT alpha_code_key UNIQUE')
      .replace('UNIQUE (name, id)', 'CONSTRAINT delta_name_id_key UNIQUE (name, id)');
  }, {}, {
    'synthetic-app': [
      PIN['synthetic-app'][0],
      { table: 'delta', columns: ['name', 'id'], kind: 'table', name: 'delta_name_id_key' },
    ],
  }).length === 0);
check('unpinned migration-only unique fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE UNIQUE INDEX alpha_label_key_idx ON alpha (label);' });
  }).includes(PINNED));
check('pinned unique dropped by DROP INDEX fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX beta_revision_id_idx;' });
  }).includes(PINNED));
check('empty pin against real migration-only uniques fails',
  auditSchemaMigrationUnique([goodApp()], {}, {}).failures.includes(PINNED));
check('clean app with no uniques and an empty pin passes',
  auditSchemaMigrationUnique([{
    app: 'solo-app',
    schemaText: "export const s = sqliteTable('solo', { id: integer('id').primaryKey() });",
    sqlFiles: [{ name: '0001.sql', text: 'CREATE TABLE solo (id integer PRIMARY KEY);' }],
  }], {}, {}).failures.length === 0);
check('schema .unique() without a migrated constraint fails',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('code text NOT NULL UNIQUE', 'code text NOT NULL'); })
    .includes(SATISFIED));
check('composite constraint merely including the column does not satisfy',
  mutated((a) => { a.sqlFiles[0].text = a.sqlFiles[0].text.replace('beta_token_idx ON beta (token)', 'beta_token_idx ON beta (token, id)'); })
    .includes(SATISFIED));
check('plain index does not satisfy schema .unique()',
  mutated((a) => { a.schemaText = a.schemaText.replace("text('label').default('a,b')", "text('label').unique()"); })
    .includes(SATISFIED));
check('primary key does not count as a unique constraint',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "export const d = sqliteTable('delta', {\n  id: integer('id').primaryKey(),",
      "export const d = sqliteTable('delta', {\n  id: integer('id').primaryKey().unique(),",
    );
  }).includes(SATISFIED));
check('DROP INDEX removes the satisfying unique index',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX beta_token_idx;' });
  }).includes(SATISFIED));
check('DROP TABLE takes its unique index and frees the name',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_temp.sql',
      text: [
        'CREATE TABLE temp_a (id integer, v text UNIQUE);',
        'CREATE UNIQUE INDEX temp_id_idx ON temp_a (id);',
        'DROP TABLE temp_a;',
        'CREATE TABLE temp_b (id integer, v text);',
        'CREATE UNIQUE INDEX temp_id_idx ON temp_b (id);',
        'DROP TABLE temp_b;',
      ].join('\n'),
    });
  }).length === 0);
check('table rename carries constraints and indexes',
  (() => {
    const app = goodApp();
    app.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE beta RENAME TO beta_two;' });
    const net = netUniqueConstraints(replayMigrationUnique(app.sqlFiles));
    return net.filter((u) => u.table === 'beta_two').length === 2
      && net.every((u) => u.table !== 'beta');
  })());
check('column rename updates the satisfying index',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE beta RENAME COLUMN token TO token_key;' });
    a.schemaText = a.schemaText.replace('text("token")', 'text("token_key")');
  }).length === 0);
check('column rename updates composite and table constraints',
  (() => {
    const app = goodApp();
    app.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE beta RENAME COLUMN revision TO revision_no;\nALTER TABLE delta RENAME COLUMN name TO title;',
    });
    const net = netUniqueConstraints(replayMigrationUnique(app.sqlFiles));
    return net.some((u) => u.name === 'beta_revision_id_idx' && u.columns.join() === 'revision_no,id')
      && net.some((u) => u.table === 'delta' && u.columns.join() === 'title,id');
  })());
check('unaccounted UNIQUE token fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'ALTER TABLE alpha ADD CONSTRAINT c UNIQUE (label);' });
  }).includes(SHAPES));
check('partial unique index fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE UNIQUE INDEX p_idx ON alpha (label) WHERE id > 0;' });
  }).includes(SHAPES));
check('expression unique index fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE UNIQUE INDEX e_idx ON alpha (lower(label));' });
  }).includes(SHAPES));
check('DESC unique index column fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE UNIQUE INDEX d_idx ON alpha (label DESC);' });
  }).includes(SHAPES));
check('ON CONFLICT inline UNIQUE fails closed',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('NOT NULL UNIQUE,', 'NOT NULL UNIQUE ON CONFLICT IGNORE,'); })
    .includes(SHAPES));
check('ADD COLUMN UNIQUE fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'ALTER TABLE delta ADD COLUMN extra text UNIQUE;' });
  }).includes(SHAPES));
check('unique index on a missing column fails references',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'CREATE UNIQUE INDEX bad_idx ON beta (nope);' });
  }).includes(REFERENCES));
check('unique index on a missing table fails references',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'CREATE UNIQUE INDEX bad_idx ON ghost (id);' });
  }).includes(REFERENCES));
check('table constraint on a missing column fails references',
  mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace('UNIQUE (name, id)', 'UNIQUE (name, nope)'); })
    .includes(REFERENCES));
check('dropping a unique-referenced column fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'ALTER TABLE beta DROP COLUMN token;' });
  }).includes(SHAPES));
check('duplicate same ordered columns across kinds fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_dup.sql', text: 'CREATE UNIQUE INDEX alpha_code_idx ON alpha (code);' });
  }).includes(DUPLICATE));
check('same columns in another order is not a duplicate, only unpinned',
  (() => {
    const failures = mutated((a) => {
      a.sqlFiles.push({ name: '0003_extra.sql', text: 'CREATE UNIQUE INDEX beta_id_revision_idx ON beta (id, revision);' });
    });
    return failures.includes(PINNED) && !failures.includes(DUPLICATE);
  })());
check('DROP INDEX of an unknown name fails, IF EXISTS is a no-op',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX never_created_idx;' });
  }).includes(SHAPES)
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX IF EXISTS never_created_idx;' });
    }).length === 0);
check('CREATE UNIQUE INDEX IF NOT EXISTS on an existing name is a no-op',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_again.sql', text: 'CREATE UNIQUE INDEX IF NOT EXISTS beta_token_idx ON alpha (label);' });
  }).length === 0);
check('duplicate index name without IF NOT EXISTS fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_again.sql', text: 'CREATE UNIQUE INDEX beta_token_idx ON alpha (label);' });
  }).includes(SHAPES));
check('CREATE TABLE IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_again.sql', text: 'CREATE TABLE IF NOT EXISTS beta (id integer, revision integer, token text UNIQUE);' });
  }).length === 0);
check('CREATE TABLE over an existing table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_again.sql', text: 'CREATE TABLE beta (id integer);' });
  }).includes(SHAPES));
check('AS SELECT star does not carry constraints or indexes over',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: [
        'CREATE TABLE beta_backup AS SELECT * FROM beta;',
        'DROP TABLE beta;',
        'ALTER TABLE beta_backup RENAME TO beta;',
      ].join('\n'),
    });
  }).includes(SATISFIED));
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: 'CREATE TABLE beta_backup AS SELECT * FROM beta;\nDROP TABLE beta_backup;',
    });
  }).length === 0);
check('schema uniqueIndex fails closed',
  mutated((a) => { a.schemaText += "\nconst extra = uniqueIndex('extra_idx');\n"; }).includes(SHAPES));
check('schema standalone unique({...}) fails closed',
  mutated((a) => { a.schemaText += '\nconst extra = unique({ columns: [] });\n'; }).includes(SHAPES));
check('schema .unique() with arguments fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace(".notNull().unique(),", ".notNull().unique('alpha_code_key'),"); })
    .includes(SHAPES));
check('second schema .unique() call fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace('.notNull().unique(),', '.notNull().unique().unique(),'); })
    .includes(SHAPES));
check('unparsed schema column entry fails closed',
  mutated((a) => { a.schemaText = a.schemaText.replace("  score: real('score'),", "  score: real('score'),\n  ...extraColumns,"); })
    .includes(SHAPES));
check('schema column without a migration fails',
  mutated((a) => { a.schemaText = a.schemaText.replace("score: real('score'),", "score: real('score'), extra: text('extra'),"); })
    .includes('synthetic-app:column_sets_match'));
check('plain index can be dropped without touching uniques',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX alpha_label_idx;' });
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
  }).includes('synthetic-app:every_create_parsed'));
check('removed uniques are recorded with their reason',
  (() => {
    const app = goodApp();
    app.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP INDEX beta_token_idx;\nDROP TABLE delta;' });
    const removed = replayMigrationUnique(app.sqlFiles).removedUniques;
    return removed.length === 2
      && removed[0].removedBy === 'drop-index'
      && removed[1].removedBy === 'drop-table';
  })());

console.log(`validate-schema-migration-unique: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
