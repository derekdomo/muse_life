// Synthetic self-test for audit-schema-migration-foreign-keys.mjs. No real data.
import {
  auditSchemaMigrationForeignKeys,
  netForeignKeys,
  replayMigrationForeignKeys,
  schemaForeignKeys,
} from './audit-schema-migration-foreign-keys.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// beta carries an inline cascade/restrict key, gamma a default-action
// key plus a self-reference, delta a named table constraint, and
// epsilon a key that arrives by ADD COLUMN.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    "// .references(() => ghost.id) foreignKey sqliteTable('ghost' never count",
    'const note = ".references(() => ghost.id, { onDelete: \'cascade\' }) foreignKey sqliteTable(\'ghost\'";',
    'const template = `REFERENCES ghost(id) onUpdate`;',
    "export const alpha = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey({ autoIncrement: true }),",
    "  code: text('code'),",
    "  label: text('label').default('a,b'),",
    '});',
    'export const beta = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  alphaId: integer("alpha_id").notNull().references(() => alpha.id, { onDelete: "cascade", onUpdate: "restrict" }),',
    '  token: text("token"),',
    '});',
    "export const gamma = sqliteTable('gamma', {",
    "  id: integer('id').primaryKey(),",
    "  alphaId: integer('alpha_id').references(() => alpha.id),",
    "  parentId: integer('parent_id').references(() => gamma.id, { onDelete: 'set null' }),",
    '});',
    "export const delta = sqliteTable('delta', {",
    "  id: integer('id').primaryKey(),",
    "  alphaId: integer('alpha_id').references(() => alpha.id, { onUpdate: 'cascade' }),",
    '});',
    "export const epsilon = sqliteTable('epsilon', {",
    "  id: integer('id').primaryKey(),",
    "  alphaId: integer('alpha_id').references(() => alpha.id),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'CREATE TABLE gamma (id INTEGER PRIMARY KEY, alpha_id INTEGER REFERENCES alpha(id),',
        '  parent_id INTEGER REFERENCES gamma(id) ON DELETE SET NULL);',
        'CREATE TABLE delta (id INTEGER PRIMARY KEY, alpha_id INTEGER,',
        '  CONSTRAINT delta_alpha_fk FOREIGN KEY (alpha_id) REFERENCES alpha(id) ON UPDATE CASCADE);',
        'CREATE TABLE epsilon (id INTEGER PRIMARY KEY);',
        'ALTER TABLE epsilon ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
        'ALTER TABLE alpha ADD COLUMN label TEXT;',
        'ALTER TABLE alpha ADD COLUMN temp_flag INTEGER;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id INTEGER);',
        '-- CREATE TABLE commented (id INTEGER REFERENCES ghost(id));',
        '/* DROP TABLE alpha; FOREIGN KEY (id) REFERENCES ghost(id) ON DELETE CASCADE */',
        'CREATE TABLE alpha (id INTEGER,',
        "  code TEXT DEFAULT 'REFERENCES ghost(id) ON DELETE CASCADE -- still a string',",
        '  PRIMARY KEY (id), CHECK (id IN (1, 2)));',
        'CREATE TABLE `beta` (`id` INTEGER PRIMARY KEY,',
        '  `alpha_id` INTEGER NOT NULL REFERENCES `alpha`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT,',
        '  `token` TEXT);',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const mutated = (fn, legacy = {}) => {
  const app = goodApp();
  fn(app);
  return auditSchemaMigrationForeignKeys([app], legacy).failures;
};
const SHAPES = 'synthetic-app:foreign_key_shapes_supported';
const REFERENCES = 'synthetic-app:foreign_key_references_exist';
const DUPLICATE = 'synthetic-app:no_duplicate_foreign_keys';
const MATCH = 'synthetic-app:foreign_keys_match';
const EXPECTED_SCHEMA = [
  {
    childTable: 'beta', childColumns: ['alpha_id'], parentTable: 'alpha',
    parentColumns: ['id'], onDelete: 'CASCADE', onUpdate: 'RESTRICT',
  },
  {
    childTable: 'delta', childColumns: ['alpha_id'], parentTable: 'alpha',
    parentColumns: ['id'], onDelete: 'NO ACTION', onUpdate: 'CASCADE',
  },
  {
    childTable: 'epsilon', childColumns: ['alpha_id'], parentTable: 'alpha',
    parentColumns: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION',
  },
  {
    childTable: 'gamma', childColumns: ['alpha_id'], parentTable: 'alpha',
    parentColumns: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION',
  },
  {
    childTable: 'gamma', childColumns: ['parent_id'], parentTable: 'gamma',
    parentColumns: ['id'], onDelete: 'SET NULL', onUpdate: 'NO ACTION',
  },
];

check('good synthetic case passes all checks',
  auditSchemaMigrationForeignKeys([goodApp()], {}).failures.length === 0);
check('good synthetic case check count',
  auditSchemaMigrationForeignKeys([goodApp()], {}).checks.length === 12);
check('empty app list fails',
  auditSchemaMigrationForeignKeys([], {}).failures.includes('apps_discovered'));
check('schema foreign keys extracted exactly, comments and strings never count',
  JSON.stringify(schemaForeignKeys(goodApp().schemaText).foreignKeys)
    === JSON.stringify(EXPECTED_SCHEMA));
check('net foreign keys exact, with kind and constraint name recorded',
  JSON.stringify(netForeignKeys(replayMigrationForeignKeys(goodApp().sqlFiles)))
    === JSON.stringify([
      { ...EXPECTED_SCHEMA[0], kind: 'inline', name: null },
      { ...EXPECTED_SCHEMA[1], kind: 'table', name: 'delta_alpha_fk' },
      { ...EXPECTED_SCHEMA[2], kind: 'inline', name: null },
      { ...EXPECTED_SCHEMA[3], kind: 'inline', name: null },
      { ...EXPECTED_SCHEMA[4], kind: 'inline', name: null },
    ]));
check('DDL events counted by type',
  JSON.stringify(replayMigrationForeignKeys(goodApp().sqlFiles).eventsByType)
    === JSON.stringify({
      createTable: 6,
      createTableAsSelectStar: 0,
      dropTable: 1,
      renameTable: 0,
      addColumn: 3,
      dropColumn: 1,
      renameColumn: 0,
    }));
check('foreign-key text inside a SQL string literal is not DDL',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_seed.sql',
      text: "INSERT INTO alpha (label) VALUES ('CREATE TABLE x (id INTEGER REFERENCES ghost(id)); -- FOREIGN KEY ON UPDATE');",
    });
  }).length === 0);
check('empty references options and a trailing comma keep the defaults',
  mutated((a) => {
    a.schemaText = a.schemaText
      .replace(
        "alphaId: integer('alpha_id').references(() => alpha.id),\n  parentId:",
        "alphaId: integer('alpha_id').references(() => alpha.id, {}),\n  parentId:",
      )
      .replace("{ onUpdate: 'cascade' }", "{ onUpdate: 'cascade', }");
  }).length === 0);
check('named inline constraint and reversed action order supported',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'REFERENCES `alpha`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT',
      'CONSTRAINT beta_alpha_fk REFERENCES `alpha`(`id`) ON UPDATE RESTRICT ON DELETE CASCADE',
    );
  }).length === 0);
check('clean app with no foreign keys passes',
  auditSchemaMigrationForeignKeys([{
    app: 'solo-app',
    schemaText: "export const s = sqliteTable('solo', { id: integer('id').primaryKey() });",
    sqlFiles: [{ name: '0001.sql', text: 'CREATE TABLE solo (id INTEGER PRIMARY KEY);' }],
  }], {}).failures.length === 0);
check('child created before its parent still resolves in the net set',
  auditSchemaMigrationForeignKeys([{
    app: 'order-app',
    schemaText: [
      "export const parent = sqliteTable('parent', { id: integer('id').primaryKey() });",
      "export const child = sqliteTable('child', {",
      "  id: integer('id').primaryKey(),",
      "  parentId: integer('parent_id').references(() => parent.id),",
      '});',
    ].join('\n'),
    sqlFiles: [{
      name: '0001.sql',
      text: 'CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));\n'
        + 'CREATE TABLE parent (id INTEGER PRIMARY KEY);',
    }],
  }], {}).failures.length === 0);
check('changed parent table fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('REFERENCES `alpha`(`id`)', 'REFERENCES gamma(id)');
  }).includes(MATCH));
check('changed parent column fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('REFERENCES `alpha`(`id`)', 'REFERENCES alpha(code)');
  }).includes(MATCH));
check('changed child column fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      '`alpha_id` INTEGER NOT NULL REFERENCES `alpha`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT,\n  `token` TEXT',
      '`alpha_id` INTEGER NOT NULL,\n  `token` TEXT REFERENCES `alpha`(`id`) ON DELETE CASCADE ON UPDATE RESTRICT',
    );
  }).includes(MATCH));
check('changed ON DELETE action fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'ON DELETE CASCADE ON UPDATE RESTRICT', 'ON DELETE SET NULL ON UPDATE RESTRICT',
    );
  }).includes(MATCH));
check('changed ON UPDATE action fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('ON UPDATE RESTRICT', 'ON UPDATE CASCADE');
  }).includes(MATCH));
check('explicit NO ACTION equals an omitted schema action',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id) ON DELETE NO ACTION ON UPDATE NO ACTION;',
    );
  }).length === 0);
check('missing migrated foreign key fails equality',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
      'ADD COLUMN alpha_id INTEGER;',
    );
  }).includes(MATCH));
check('extra migrated foreign key fails equality',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('`token` TEXT', '`token` TEXT REFERENCES alpha(code)');
  }).includes(MATCH));
check('extra schema references call fails equality',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      'token: text("token"),',
      'token: text("token").references(() => alpha.code),',
    );
  }).includes(MATCH));
check('composite table foreign key is replayed and reported as drift, not a shape error',
  (() => {
    const failures = mutated((a) => {
      a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
        'FOREIGN KEY (alpha_id) REFERENCES alpha(id)',
        'FOREIGN KEY (alpha_id, id) REFERENCES alpha(id, code)',
      );
    });
    return failures.includes(MATCH) && !failures.includes(SHAPES);
  })());
check('duplicate semantic foreign key across kinds fails',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'CREATE TABLE delta (id INTEGER PRIMARY KEY, alpha_id INTEGER,',
      'CREATE TABLE delta (id INTEGER PRIMARY KEY, alpha_id INTEGER REFERENCES alpha(id) ON UPDATE CASCADE,',
    );
  }).includes(DUPLICATE));
check('missing parent table fails references',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
      'ADD COLUMN alpha_id INTEGER REFERENCES ghost(id);',
    );
  }).includes(REFERENCES));
check('missing parent column fails references',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(nope);',
    );
  }).includes(REFERENCES));
check('table foreign key over a missing child column fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace('FOREIGN KEY (alpha_id)', 'FOREIGN KEY (nope)');
  }).includes(SHAPES));
check('table foreign key arity mismatch fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'FOREIGN KEY (alpha_id) REFERENCES alpha(id)',
      'FOREIGN KEY (alpha_id, id) REFERENCES alpha(id)',
    );
  }).includes(SHAPES));
check('composite inline reference fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'REFERENCES `alpha`(`id`)', 'REFERENCES alpha(id, code)',
    );
  }).includes(SHAPES));
check('implicit SQL parent column list fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'REFERENCES `alpha`(`id`) ON DELETE', 'REFERENCES alpha ON DELETE',
    );
  }).includes(SHAPES));
check('MATCH clause fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'REFERENCES `alpha`(`id`) ON DELETE', 'REFERENCES alpha(id) MATCH SIMPLE ON DELETE',
    );
  }).includes(SHAPES));
check('DEFERRABLE clause fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ON UPDATE CASCADE);', 'ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED);',
    );
  }).includes(SHAPES));
check('unknown SQL action fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'ON DELETE CASCADE ON UPDATE RESTRICT', 'ON DELETE EXPLODE ON UPDATE RESTRICT',
    );
  }).includes(SHAPES));
check('repeated SQL action fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'ON DELETE CASCADE ON UPDATE RESTRICT',
      'ON DELETE CASCADE ON DELETE RESTRICT ON UPDATE RESTRICT',
    );
  }).includes(SHAPES));
check('unaccounted foreign-key tokens in an unknown ALTER fail closed',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_weird.sql',
      text: 'ALTER TABLE beta ADD CONSTRAINT c FOREIGN KEY (alpha_id) REFERENCES alpha(id);',
    });
  }).includes(SHAPES));
check('unknown ALTER TABLE shape fails closed',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_weird.sql',
      text: 'ALTER TABLE beta ADD CONSTRAINT c CHECK (id > 0);',
    });
  }).includes(SHAPES));
check('ADD COLUMN with an implicit parent column list fails closed',
  mutated((a) => {
    a.sqlFiles[0].text = a.sqlFiles[0].text.replace(
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha(id);',
      'ADD COLUMN alpha_id INTEGER REFERENCES alpha;',
    );
  }).includes(SHAPES));
check('schema foreignKey(...) fails closed',
  mutated((a) => { a.schemaText += '\nconst extra = foreignKey({ columns: [] });\n'; })
    .includes(SHAPES));
check('standalone schema references(...) fails closed',
  mutated((a) => { a.schemaText += '\nconst extra = references(alpha.id);\n'; })
    .includes(SHAPES));
check('complex references callback fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      '.references(() => alpha.id, { onDelete: "cascade", onUpdate: "restrict" })',
      '.references(() => [alpha.id], { onDelete: "cascade", onUpdate: "restrict" })',
    );
  }).includes(SHAPES));
check('direct references target fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      '.references(() => alpha.id, { onDelete: "cascade", onUpdate: "restrict" })',
      '.references(alpha.id, { onDelete: "cascade", onUpdate: "restrict" })',
    );
  }).includes(SHAPES));
check('unknown references option fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      '{ onDelete: "cascade", onUpdate: "restrict" }',
      '{ onDelete: "cascade", onUpdate: "restrict", name: "beta_fk" }',
    );
  }).includes(SHAPES));
check('unknown schema action fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace('onDelete: "cascade"', 'onDelete: "explode"');
  }).includes(SHAPES));
check('second schema references call fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      '{ onDelete: "cascade", onUpdate: "restrict" }),',
      '{ onDelete: "cascade", onUpdate: "restrict" }).references(() => alpha.id),',
    );
  }).includes(SHAPES));
check('unknown references table and column fail closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      '.references(() => alpha.id, { onDelete: "cascade", onUpdate: "restrict" })',
      '.references(() => ghost.id, { onDelete: "cascade", onUpdate: "restrict" })',
    );
  }).includes(SHAPES)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace(
        '.references(() => alpha.id, { onDelete: "cascade", onUpdate: "restrict" })',
        '.references(() => alpha.nope, { onDelete: "cascade", onUpdate: "restrict" })',
      );
    }).includes(SHAPES));
check('onDelete outside a references call fails closed',
  mutated((a) => { a.schemaText += "\nconst config = { onDelete: 'cascade' };\n"; })
    .includes(SHAPES));
check('interpolated template literal fails closed',
  mutated((a) => { a.schemaText += '\nconst label = `${alpha.id}`;\n'; })
    .includes(SHAPES));
check('unparsed schema column entry fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  label: text('label').default('a,b'),",
      "  label: text('label').default('a,b'),\n  ...extraColumns,",
    );
  }).includes(SHAPES));
check('dropping a child foreign-key column fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'ALTER TABLE beta DROP COLUMN alpha_id;' });
  }).includes(SHAPES));
check('dropping a parent foreign-key column fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'ALTER TABLE alpha DROP COLUMN id;' });
  }).includes(SHAPES));
check('child table rename carries its foreign key',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE beta RENAME TO beta_two;' });
    a.schemaText = a.schemaText.replace('sqliteTable("beta"', 'sqliteTable("beta_two"');
  }).length === 0);
check('parent table rename rewrites every referencing foreign key',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_rename.sql', text: 'ALTER TABLE alpha RENAME TO alpha_two;' });
    a.schemaText = a.schemaText.replace("sqliteTable('alpha'", "sqliteTable('alpha_two'");
  }).length === 0);
check('child column rename rewrites the foreign key',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE beta RENAME COLUMN alpha_id TO owner_id;',
    });
    a.schemaText = a.schemaText.replace(
      'alphaId: integer("alpha_id").notNull()', 'alphaId: integer("owner_id").notNull()',
    );
  }).length === 0);
check('parent column rename rewrites every referencing foreign key',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE alpha RENAME COLUMN id TO alpha_key;',
    });
    a.schemaText = a.schemaText.replace(
      "id: integer('id').primaryKey({ autoIncrement: true })",
      "id: integer('alpha_key').primaryKey({ autoIncrement: true })",
    );
  }).length === 0);
check('self-reference follows a table and column rename',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rename.sql',
      text: 'ALTER TABLE gamma RENAME COLUMN id TO gamma_key;\nALTER TABLE gamma RENAME TO gamma_two;',
    });
    a.schemaText = a.schemaText
      .replace("sqliteTable('gamma', {\n  id: integer('id')", "sqliteTable('gamma_two', {\n  id: integer('gamma_key')");
  }).length === 0);
check('child rebuild preserving the foreign key passes',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE beta_new (id INTEGER PRIMARY KEY,',
        '  alpha_id INTEGER NOT NULL REFERENCES alpha(id) ON DELETE CASCADE ON UPDATE RESTRICT,',
        '  token TEXT);',
        'DROP TABLE beta;',
        'ALTER TABLE beta_new RENAME TO beta;',
      ].join('\n'),
    });
  }).length === 0);
check('child rebuild losing the foreign key fails equality',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE beta_new (id INTEGER PRIMARY KEY, alpha_id INTEGER NOT NULL, token TEXT);',
        'DROP TABLE beta;',
        'ALTER TABLE beta_new RENAME TO beta;',
      ].join('\n'),
    });
  }).includes(MATCH));
check('parent drop-and-rename rebuild keeps the child foreign keys',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_rebuild.sql',
      text: [
        'CREATE TABLE alpha_new (id INTEGER PRIMARY KEY, code TEXT, label TEXT);',
        'DROP TABLE alpha;',
        'ALTER TABLE alpha_new RENAME TO alpha;',
      ].join('\n'),
    });
  }).length === 0);
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_backup.sql',
      text: 'CREATE TABLE beta_backup AS SELECT * FROM beta;\nDROP TABLE beta_backup;',
    });
  }).length === 0);
check('AS SELECT star does not carry foreign keys over',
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
check('CREATE TABLE IF NOT EXISTS on an existing table is a no-op',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_again.sql',
      text: 'CREATE TABLE IF NOT EXISTS beta (id INTEGER, alpha_id INTEGER REFERENCES gamma(id), token TEXT);',
    });
  }).length === 0);
check('CREATE TABLE over an existing table fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_again.sql', text: 'CREATE TABLE beta (id INTEGER);' });
  }).includes(SHAPES));
check('DROP TABLE of an unknown name fails, IF EXISTS is a no-op',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP TABLE never_created;' });
  }).includes(SHAPES)
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP TABLE IF EXISTS never_created;' });
    }).length === 0);
check('renaming a missing table and adding an existing column fail',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_bad.sql', text: 'ALTER TABLE ghost RENAME TO ghost_two;' });
  }).includes(SHAPES)
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_bad.sql', text: 'ALTER TABLE beta ADD COLUMN token TEXT;' });
    }).includes(SHAPES));
check('pinned legacy table passes, unpinned fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id INTEGER);' });
  }, { 'synthetic-app': ['entries'] }).length === 0
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_legacy.sql', text: 'CREATE TABLE entries (id INTEGER);' });
    }).includes('synthetic-app:migration_only_is_known_legacy'));
check('a foreign key on a pinned legacy table still fails equality',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_legacy.sql',
      text: 'CREATE TABLE entries (id INTEGER, alpha_id INTEGER REFERENCES alpha(id));',
    });
  }, { 'synthetic-app': ['entries'] }).includes(MATCH));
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
check('unparsed CREATE TABLE shapes fail',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE TABLE gamma_copy AS SELECT id FROM gamma;' });
  }).includes('synthetic-app:every_create_table_parsed')
    && mutated((a) => {
      a.sqlFiles.push({
        name: '0003_weird.sql',
        text: 'CREATE TABLE joined AS SELECT * FROM beta JOIN alpha;',
      });
    }).includes('synthetic-app:every_create_table_parsed')
    && mutated((a) => {
      a.sqlFiles.push({ name: '0003_weird.sql', text: 'CREATE TEMP TABLE temp_x (id INTEGER);' });
    }).includes('synthetic-app:every_create_table_parsed'));
check('schema-qualified DROP TABLE fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'DROP TABLE main.beta;' });
  }).includes(SHAPES));
check('PRAGMA legacy_alter_table fails closed',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_weird.sql', text: 'PRAGMA legacy_alter_table = ON;' });
  }).includes(SHAPES));
check('removed foreign keys are recorded with their reason',
  (() => {
    const app = goodApp();
    app.sqlFiles.push({ name: '0003_drop.sql', text: 'DROP TABLE beta;\nDROP TABLE delta;' });
    const removed = replayMigrationForeignKeys(app.sqlFiles).removedForeignKeys;
    return removed.length === 2
      && removed[0].childTable === 'beta'
      && removed[1].childTable === 'delta'
      && removed.every((fk) => fk.removedBy === 'drop-table');
  })());

console.log(`validate-schema-migration-foreign-keys: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
