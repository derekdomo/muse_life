// Synthetic self-test for audit-schema-migration-plain-indexes.mjs. No real data.
import {
  auditSchemaMigrationPlainIndexes,
  netPlainIndexes,
  replayMigrationPlainIndexes,
  schemaPlainIndexes,
} from './audit-schema-migration-plain-indexes.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// beta carries a single-column and a composite plain index plus a
// unique index tracked by name only, gamma a composite plain index,
// and alpha an index that arrives in the second migration. The schema
// declares no index: the index words in it are comments, strings, an
// ordinary variable and property names, a member call, and a
// non-drizzle import.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    'import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";',
    "import { index as utilIndex } from './util';",
    "// index('ghost_idx') uniqueIndex('ghost_idx') sqliteTable('ghost' never count",
    'const note = "index(\'fake_idx\') uniqueIndex(\'fake_idx\') sqliteTable(\'ghost\'";',
    'const template = `CREATE INDEX fake_idx ON ghost (id)`;',
    'const index = 0;',
    'const settings = { index: 1, uniqueIndex: 2 };',
    'const found = items.indexOf(index);',
    'const viaMember = row.index();',
    "export const alpha = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey({ autoIncrement: true }),",
    "  code: text('code'),",
    "  label: text('label').default('a,b'),",
    '});',
    'export const beta = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  alphaId: integer("alpha_id").notNull(),',
    '  token: text("token"),',
    '  createdAt: integer("created_at"),',
    '});',
    "export const gamma = sqliteTable('gamma', {",
    "  id: integer('id').primaryKey(),",
    "  alphaId: integer('alpha_id'),",
    "  index: integer('idx'),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE gamma (id INTEGER PRIMARY KEY, alpha_id INTEGER, idx INTEGER);',
        'CREATE INDEX gamma_alpha_idx ON gamma (alpha_id, idx);',
        'ALTER TABLE alpha ADD COLUMN label TEXT;',
        'ALTER TABLE alpha ADD COLUMN temp_flag INTEGER;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
        'CREATE INDEX alpha_code_idx ON alpha (code);',
        'DROP INDEX IF EXISTS never_created_idx;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id INTEGER);',
        '-- CREATE INDEX commented_idx ON alpha (code);',
        '/* DROP INDEX beta_alpha_idx; CREATE TABLE commented (id INTEGER); */',
        'CREATE TABLE alpha (id INTEGER,',
        "  code TEXT DEFAULT 'CREATE INDEX fake_idx ON alpha (code); -- still a string',",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)));',
        'CREATE TABLE `beta` (`id` INTEGER PRIMARY KEY, `alpha_id` INTEGER NOT NULL,',
        '  `token` TEXT, `created_at` INTEGER);',
        'CREATE INDEX `beta_alpha_idx` ON `beta` (`alpha_id`);',
        'CREATE INDEX beta_token_created_idx ON beta (token, created_at);',
        'CREATE UNIQUE INDEX beta_token_unique ON beta (token);',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const PINNED = [
  { name: 'alpha_code_idx', table: 'alpha', columns: ['code'] },
  { name: 'beta_alpha_idx', table: 'beta', columns: ['alpha_id'] },
  { name: 'beta_token_created_idx', table: 'beta', columns: ['token', 'created_at'] },
  { name: 'gamma_alpha_idx', table: 'gamma', columns: ['alpha_id', 'idx'] },
];
const audit = (app, { legacy = {}, pinned = PINNED } = {}) => (
  auditSchemaMigrationPlainIndexes([app], legacy, { 'synthetic-app': pinned })
);
const mutated = (fn, options) => {
  const app = goodApp();
  fn(app);
  return audit(app, options).failures;
};
const addSql = (app, text) => app.sqlFiles.push({ name: '0003_more.sql', text });
const NO_INDEXES = 'synthetic-app:schema_declares_no_indexes';
const CREATE = 'synthetic-app:every_create_parsed';
const SHAPES = 'synthetic-app:plain_index_shapes_supported';
const REFERENCES = 'synthetic-app:plain_index_references_exist';
const DUPLICATE = 'synthetic-app:no_duplicate_plain_indexes';
const PIN = 'synthetic-app:net_plain_indexes_are_pinned';

check('good synthetic case passes all checks', audit(goodApp()).failures.length === 0);
check('good synthetic case check count', audit(goodApp()).checks.length === 13);
check('empty app list fails',
  auditSchemaMigrationPlainIndexes([], {}, {}).failures.includes('apps_discovered'));
check('schema declares no index, comments strings and ordinary names never count',
  (() => {
    const schema = schemaPlainIndexes(goodApp().schemaText);
    return schema.plainIndexCalls === 0 && schema.uniqueIndexCalls === 0
      && schema.indexImports.length === 0 && schema.tables.length === 3
      && schema.unsupported.length === 0;
  })());
check('net plain indexes exact, single and composite, in filename order',
  JSON.stringify(netPlainIndexes(replayMigrationPlainIndexes(goodApp().sqlFiles)))
    === JSON.stringify(PINNED));
check('DDL events counted by type',
  JSON.stringify(replayMigrationPlainIndexes(goodApp().sqlFiles).eventsByType)
    === JSON.stringify({
      createTable: 4,
      createTableAsSelectStar: 0,
      dropTable: 1,
      renameTable: 0,
      addColumn: 2,
      dropColumn: 1,
      renameColumn: 0,
      createPlainIndex: 4,
      createUniqueIndex: 1,
      dropIndex: 1,
    }));
check('unique index tracked by name and table only',
  (() => {
    const index = replayMigrationPlainIndexes(goodApp().sqlFiles).indexes.get('beta_token_unique');
    return index.unique === true && index.table === 'beta' && index.columns === null;
  })());
check('clean app with an empty index list passes',
  auditSchemaMigrationPlainIndexes([{
    app: 'solo-app',
    schemaText: "export const s = sqliteTable('solo', { id: integer('id').primaryKey() });",
    sqlFiles: [{ name: '0001.sql', text: 'CREATE TABLE solo (id INTEGER PRIMARY KEY);' }],
  }], {}, {}).failures.length === 0);
check('index text inside a SQL string literal is not DDL',
  mutated((a) => {
    addSql(a, "INSERT INTO alpha (label) VALUES ('CREATE INDEX x_idx ON alpha (code); DROP INDEX beta_alpha_idx; -- ALTER TABLE alpha ADD COLUMN nope TEXT');");
  }).length === 0);
check('a function definition named uniqueIndex is ordinary code',
  mutated((a) => { a.schemaText += '\nfunction uniqueIndex() { return settings.uniqueIndex; }\n'; })
    .length === 0);
check('unpinned new plain index fails the pinned set',
  mutated((a) => { addSql(a, 'CREATE INDEX alpha_label_idx ON alpha (label);'); }).includes(PIN));
check('dropped pinned index fails the pinned set',
  mutated((a) => { addSql(a, 'DROP INDEX alpha_code_idx;'); }).includes(PIN));
check('changed index column fails the pinned set',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'CREATE INDEX alpha_code_idx ON alpha (code);',
      'CREATE INDEX alpha_code_idx ON alpha (label);',
    );
  }).includes(PIN));
check('changed index column order fails the pinned set',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'ON beta (token, created_at)', 'ON beta (created_at, token)',
    );
  }).includes(PIN));
check('renamed index fails the pinned set',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('alpha_code_idx', 'alpha_code_index');
  }).includes(PIN));
check('index moved to another table fails the pinned set',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'CREATE INDEX alpha_code_idx ON alpha (code);',
      'CREATE INDEX alpha_code_idx ON gamma (idx);',
    );
  }).includes(PIN));
check('schema index(...) call fails closed',
  mutated((a) => { a.schemaText += "\nconst extra = index('beta_extra_idx').on(beta.token);\n"; })
    .includes(NO_INDEXES));
check('schema uniqueIndex(...) call fails closed',
  mutated((a) => { a.schemaText += "\nconst extra = uniqueIndex('beta_extra_idx').on(beta.token);\n"; })
    .includes(NO_INDEXES));
check('schema index in a sqliteTable third argument fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  index: integer('idx'),\n});",
      "  index: integer('idx'),\n}, (table) => [index('gamma_idx').on(table.alphaId)]);",
    );
  }).includes(NO_INDEXES));
check('drizzle-orm index import fails closed, aliased or not',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      'import { integer, sqliteTable, text }', 'import { index, integer, sqliteTable, text }',
    );
  }).includes(NO_INDEXES)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace(
        'import { integer, sqliteTable, text }',
        'import { integer, sqliteTable, text, uniqueIndex as drizzleUniqueIndex }',
      );
    }).includes(NO_INDEXES));
for (const [name, sql] of [
  ['partial', 'CREATE INDEX alpha_label_idx ON alpha (label) WHERE label IS NOT NULL;'],
  ['expression', 'CREATE INDEX alpha_label_idx ON alpha (lower(label));'],
  ['DESC', 'CREATE INDEX alpha_label_idx ON alpha (label DESC);'],
  ['ASC', 'CREATE INDEX alpha_label_idx ON alpha (label ASC);'],
  ['COLLATE', 'CREATE INDEX alpha_label_idx ON alpha (label COLLATE NOCASE);'],
  ['NULLS', 'CREATE INDEX alpha_label_idx ON alpha (label NULLS FIRST);'],
  ['repeated column', 'CREATE INDEX alpha_label_idx ON alpha (code, code);'],
  ['empty column list', 'CREATE INDEX alpha_label_idx ON alpha ();'],
]) {
  check(`${name} plain index fails closed`,
    mutated((a) => { addSql(a, sql); }).includes(SHAPES));
}
check('unique index columns are not re-judged here',
  mutated((a) => {
    addSql(a, 'CREATE UNIQUE INDEX alpha_label_unique ON alpha (lower(label) DESC) WHERE label IS NOT NULL;');
  }).length === 0);
check('plain index on a missing table fails shapes and references',
  (() => {
    const failures = mutated((a) => { addSql(a, 'CREATE INDEX ghost_idx ON ghost (id);'); });
    return failures.includes(SHAPES) && failures.includes(REFERENCES);
  })());
check('plain index on a missing column fails shapes and references',
  (() => {
    const failures = mutated((a) => { addSql(a, 'CREATE INDEX alpha_nope_idx ON alpha (nope);'); });
    return failures.includes(SHAPES) && failures.includes(REFERENCES);
  })());
check('unique index on a missing table fails closed',
  mutated((a) => { addSql(a, 'CREATE UNIQUE INDEX ghost_unique ON ghost (id);'); }).includes(SHAPES));
check('duplicate plain index name fails',
  mutated((a) => { addSql(a, 'CREATE INDEX alpha_code_idx ON alpha (label);'); }).includes(SHAPES));
check('plain index name colliding with a unique index fails',
  mutated((a) => { addSql(a, 'CREATE INDEX beta_token_unique ON beta (alpha_id);'); }).includes(SHAPES));
check('unique index name colliding with a plain index fails',
  mutated((a) => { addSql(a, 'CREATE UNIQUE INDEX alpha_code_idx ON alpha (label);'); }).includes(SHAPES));
check('two plain indexes over the same ordered columns fail',
  mutated((a) => { addSql(a, 'CREATE INDEX alpha_code_again_idx ON alpha (code);'); })
    .includes(DUPLICATE));
check('same columns on another table and reversed order are not duplicates',
  mutated((a) => {
    addSql(a, 'CREATE INDEX gamma_alpha_only_idx ON gamma (alpha_id);\n'
      + 'CREATE INDEX beta_created_token_idx ON beta (created_at, token);');
  }, {
    pinned: [...PINNED,
      { name: 'gamma_alpha_only_idx', table: 'gamma', columns: ['alpha_id'] },
      { name: 'beta_created_token_idx', table: 'beta', columns: ['created_at', 'token'] }],
  }).length === 0);
check('a unique index over a plain index columns is not a plain duplicate',
  mutated((a) => { addSql(a, 'CREATE UNIQUE INDEX alpha_code_unique ON alpha (code);'); }).length === 0);
check('DROP INDEX with the pinned set updated passes',
  mutated((a) => { addSql(a, 'DROP INDEX alpha_code_idx;'); },
    { pinned: PINNED.filter((i) => i.name !== 'alpha_code_idx') }).length === 0);
check('DROP TABLE removes its plain and unique indexes',
  (() => {
    const app = goodApp();
    addSql(app, 'DROP TABLE beta;');
    const migrated = replayMigrationPlainIndexes(app.sqlFiles);
    return netPlainIndexes(migrated).every((i) => i.table !== 'beta')
      && !migrated.indexes.has('beta_token_unique')
      && migrated.removedPlainIndexes.length === 2
      && migrated.removedUniqueIndexes.length === 1
      && migrated.removedPlainIndexes.every((i) => i.removedBy === 'drop-table');
  })());
check('DROP TABLE with schema and pinned set updated passes',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(/export const gamma[\s\S]*?\}\);\n?/, '');
    addSql(a, 'DROP TABLE gamma;');
  }, { pinned: PINNED.filter((i) => i.table !== 'gamma') }).length === 0);
check('table rebuild recreating its indexes passes',
  mutated((a) => {
    addSql(a, [
      'CREATE TABLE beta_new (id INTEGER PRIMARY KEY, alpha_id INTEGER NOT NULL, token TEXT, created_at INTEGER);',
      'DROP TABLE beta;',
      'ALTER TABLE beta_new RENAME TO beta;',
      'CREATE INDEX beta_alpha_idx ON beta (alpha_id);',
      'CREATE INDEX beta_token_created_idx ON beta (token, created_at);',
      'CREATE UNIQUE INDEX beta_token_unique ON beta (token);',
    ].join('\n'));
  }).length === 0);
check('table rename carries its plain and unique indexes',
  mutated((a) => {
    addSql(a, 'ALTER TABLE beta RENAME TO beta_two;');
    a.schemaText = a.schemaText.replace('sqliteTable("beta"', 'sqliteTable("beta_two"');
  }, {
    pinned: PINNED.map((i) => (i.table === 'beta' ? { ...i, table: 'beta_two' } : i)),
  }).length === 0);
check('column rename rewrites the plain indexes referencing it',
  mutated((a) => {
    addSql(a, 'ALTER TABLE beta RENAME COLUMN token TO token_key;');
    a.schemaText = a.schemaText.replace('token: text("token")', 'token: text("token_key")');
  }, {
    pinned: PINNED.map((i) => (i.name === 'beta_token_created_idx'
      ? { ...i, columns: ['token_key', 'created_at'] } : i)),
  }).length === 0);
check('dropping a plain-index-referenced column fails',
  mutated((a) => { addSql(a, 'ALTER TABLE alpha DROP COLUMN code;'); }).includes(SHAPES));
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    addSql(a, 'CREATE TABLE beta_backup AS SELECT * FROM beta;\nDROP TABLE beta_backup;');
  }).length === 0);
check('AS SELECT star does not carry indexes over',
  mutated((a) => {
    addSql(a, [
      'CREATE TABLE beta_backup AS SELECT * FROM beta;',
      'DROP TABLE beta;',
      'ALTER TABLE beta_backup RENAME TO beta;',
    ].join('\n'));
  }).includes(PIN));
check('AS SELECT star from a missing source fails',
  mutated((a) => { addSql(a, 'CREATE TABLE ghost_copy AS SELECT * FROM ghost;'); }).includes(SHAPES));
check('CREATE INDEX IF NOT EXISTS on an existing name is a no-op',
  mutated((a) => {
    addSql(a, 'CREATE INDEX IF NOT EXISTS beta_alpha_idx ON beta (token);\n'
      + 'CREATE UNIQUE INDEX IF NOT EXISTS beta_token_created_idx ON beta (token);');
  }).length === 0);
check('CREATE INDEX IF NOT EXISTS shapes are still checked',
  mutated((a) => { addSql(a, 'CREATE INDEX IF NOT EXISTS beta_alpha_idx ON beta (token DESC);'); })
    .includes(SHAPES));
check('CREATE TABLE IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => { addSql(a, 'CREATE TABLE IF NOT EXISTS beta (id INTEGER, other TEXT);'); })
    .length === 0);
check('CREATE TABLE over an existing table fails',
  mutated((a) => { addSql(a, 'CREATE TABLE beta (id INTEGER);'); }).includes(SHAPES));
check('DROP INDEX and TABLE of unknown names fail, IF EXISTS are no-ops',
  mutated((a) => { addSql(a, 'DROP INDEX never_created_idx;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'DROP TABLE never_created;'); }).includes(SHAPES)
    && mutated((a) => {
      addSql(a, 'DROP INDEX IF EXISTS never_created_idx;\nDROP TABLE IF EXISTS never_created;');
    }).length === 0);
check('no-ops are recorded as no-ops',
  (() => {
    const app = goodApp();
    addSql(app, [
      'CREATE TABLE IF NOT EXISTS beta (id INTEGER);',
      'CREATE INDEX IF NOT EXISTS beta_alpha_idx ON beta (token);',
      'DROP TABLE IF EXISTS never_created;',
    ].join('\n'));
    const migrated = replayMigrationPlainIndexes(app.sqlFiles);
    return JSON.stringify(migrated.createTableNoOps) === JSON.stringify(['beta'])
      && JSON.stringify(migrated.createIndexNoOps)
        === JSON.stringify([{ name: 'beta_alpha_idx', table: 'beta', unique: false }])
      && JSON.stringify(migrated.dropTableNoOps) === JSON.stringify(['never_created'])
      && JSON.stringify(migrated.dropIndexNoOps) === JSON.stringify(['never_created_idx']);
  })());
check('removed plain indexes are recorded with their reason',
  (() => {
    const app = goodApp();
    addSql(app, 'DROP INDEX alpha_code_idx;\nDROP TABLE gamma;');
    return JSON.stringify(replayMigrationPlainIndexes(app.sqlFiles).removedPlainIndexes)
      === JSON.stringify([
        { name: 'alpha_code_idx', table: 'alpha', columns: ['code'], removedBy: 'drop-index' },
        { name: 'gamma_alpha_idx', table: 'gamma', columns: ['alpha_id', 'idx'], removedBy: 'drop-table' },
      ]);
  })());
check('dropping a unique index frees its name',
  (() => {
    const app = goodApp();
    addSql(app, 'DROP INDEX beta_token_unique;\nCREATE INDEX beta_token_unique ON beta (created_at);');
    const migrated = replayMigrationPlainIndexes(app.sqlFiles);
    return migrated.unsupported.length === 0
      && migrated.indexes.get('beta_token_unique').unique === false;
  })());
check('renaming what does not exist and adding an existing column fail',
  mutated((a) => { addSql(a, 'ALTER TABLE ghost RENAME TO ghost_two;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME COLUMN nope TO nope_two;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME TO gamma;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME COLUMN token TO alpha_id;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta ADD COLUMN token TEXT;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta DROP COLUMN nope;'); }).includes(SHAPES));
check('unparsed CREATE shapes fail',
  mutated((a) => { addSql(a, 'CREATE TABLE gamma_copy AS SELECT id FROM gamma;'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE TEMP TABLE temp_x (id INTEGER);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE VIRTUAL TABLE search_x USING fts5 (body);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE INDEX main.alpha_label_idx ON alpha (label);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE INDEX alpha_label_idx alpha (label);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE UNIQUE INDEX main.alpha_label_unique ON alpha (label);'); }).includes(CREATE));
check('unknown ALTER and schema-qualified DROP shapes fail closed',
  mutated((a) => { addSql(a, 'ALTER TABLE beta ADD CONSTRAINT c CHECK (id > 0);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'DROP INDEX main.beta_alpha_idx;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'DROP TABLE main.beta;'); }).includes(SHAPES));
check('unparsed schema and SQL column entries fail closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  label: text('label').default('a,b'),",
      "  label: text('label').default('a,b'),\n  ...extraColumns,",
    );
  }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'CREATE TABLE weird (id INTEGER, 123);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'CREATE TABLE weird (id INTEGER, id TEXT);'); }).includes(SHAPES));
check('interpolated template literal fails closed',
  mutated((a) => { a.schemaText += '\nconst label = `${alpha.id}`;\n'; }).includes(SHAPES));
check('pinned legacy table passes, unpinned fails',
  mutated((a) => { addSql(a, 'CREATE TABLE entries (id INTEGER);'); },
    { legacy: { 'synthetic-app': ['entries'] } }).length === 0
    && mutated((a) => { addSql(a, 'CREATE TABLE entries (id INTEGER);'); })
      .includes('synthetic-app:migration_only_is_known_legacy'));
check('a plain index on a pinned legacy table still fails the pinned set',
  mutated((a) => {
    addSql(a, 'CREATE TABLE entries (id INTEGER);\nCREATE INDEX entries_id_idx ON entries (id);');
  }, { legacy: { 'synthetic-app': ['entries'] } }).includes(PIN));
check('schema column without a migration fails',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "label: text('label').default('a,b'),",
      "label: text('label').default('a,b'), extra: text('extra'),",
    );
  }).includes('synthetic-app:column_sets_match'));
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; }).includes('synthetic-app:schema_columns_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; }).includes('synthetic-app:migrations_present'));

console.log(`validate-schema-migration-plain-indexes: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
