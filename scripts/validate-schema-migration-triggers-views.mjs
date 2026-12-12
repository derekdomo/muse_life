// Synthetic self-test for audit-schema-migration-triggers-views.mjs. No real data.
import {
  auditSchemaMigrationTriggersViews,
  netTriggers,
  netViews,
  replayMigrationTriggersViews,
  schemaTriggersViews,
} from './audit-schema-migration-triggers-views.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// alpha_guard (a BEFORE INSERT WHEN ... EXISTS guard referencing
// gamma) and alpha_codes survive to the net set, and a label column
// is added to alpha after both exist. beta_temp and beta_old are
// created and dropped, and scratch_guard dies with its table, so all
// three are historical but never net. The schema declares no view or
// trigger: the sqliteView / sqliteTrigger words in it are comments,
// strings, an ordinary variable, a member call, and a non-drizzle
// import.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    'import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";',
    "import { sqliteView as localView } from './util';",
    "// sqliteView('ghost_view') sqliteTrigger('ghost_trigger') sqliteTable('ghost' never count",
    'const note = "sqliteView(\'fake_view\') sqliteTrigger(\'fake_trigger\')";',
    'const template = `CREATE TRIGGER fake BEFORE INSERT ON alpha FOR EACH ROW BEGIN SELECT 1; END;`;',
    'const sqliteView = 0;',
    'const viaMember = row.sqliteView();',
    "export const alpha = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey({ autoIncrement: true }),",
    "  code: text('code'),",
    "  label: text('label'),",
    '});',
    'export const beta = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  alphaId: integer("alpha_id").notNull(),',
    '  status: text("status"),',
    '});',
    "export const gamma = sqliteTable('gamma', {",
    "  id: integer('id').primaryKey(),",
    "  code: text('code'),",
    "  state: text('state'),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'ALTER TABLE alpha ADD COLUMN label TEXT;',
        'ALTER TABLE beta ADD COLUMN temp_flag INTEGER;',
        'ALTER TABLE beta DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        '-- CREATE TRIGGER commented BEFORE INSERT ON alpha FOR EACH ROW BEGIN SELECT 1; END;',
        '/* CREATE VIEW commented_view AS SELECT id FROM alpha; DROP TABLE beta; */',
        'CREATE TABLE alpha (id INTEGER,',
        "  code TEXT DEFAULT 'CREATE TRIGGER fake BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END; CREATE VIEW fake_view AS SELECT 1;',",
        '  PRIMARY KEY (id));',
        'CREATE TABLE `beta` (`id` INTEGER, `alpha_id` INTEGER NOT NULL, `status` text,',
        '  CONSTRAINT `beta_pk` PRIMARY KEY(`id`));',
        'CREATE TABLE gamma (id INTEGER, code TEXT, state TEXT);',
        'CREATE TRIGGER alpha_guard',
        'BEFORE INSERT ON alpha',
        'FOR EACH ROW',
        'WHEN NEW.code IS NOT NULL AND EXISTS (',
        "  SELECT 1 FROM gamma WHERE code = NEW.code AND state = 'deleted'",
        ')',
        'BEGIN',
        "  SELECT RAISE(ABORT, 'code deleted');",
        'END;',
        'CREATE VIEW alpha_codes (id, code) AS SELECT id, code FROM alpha;',
        'CREATE TRIGGER beta_temp AFTER UPDATE ON beta FOR EACH ROW',
        "BEGIN UPDATE gamma SET state = 'seen' WHERE code = NEW.status; END;",
        'DROP TRIGGER beta_temp;',
        'CREATE VIEW beta_old AS SELECT id FROM beta;',
        'DROP VIEW beta_old;',
        'CREATE TABLE scratch (id INTEGER);',
        'CREATE TRIGGER scratch_guard BEFORE DELETE ON scratch FOR EACH ROW',
        "WHEN OLD.id IS NULL BEGIN SELECT RAISE(ABORT, 'no'); END;",
        'DROP TABLE scratch;',
      ].join('\n'),
    },
  ],
});
const PINNED_TRIGGERS = [{
  name: 'alpha_guard',
  timing: 'BEFORE',
  event: 'INSERT',
  table: 'alpha',
  when: "NEW.code IS NOT NULL AND EXISTS (SELECT 1 FROM gamma WHERE code = NEW.code AND state = 'deleted')",
  body: "SELECT RAISE(ABORT, 'code deleted');",
}];
const PINNED_VIEWS = [{
  name: 'alpha_codes',
  columns: ['id', 'code'],
  definition: 'SELECT id, code FROM alpha',
}];
const audit = (app, { legacy = {}, triggers = PINNED_TRIGGERS, views = PINNED_VIEWS } = {}) => (
  auditSchemaMigrationTriggersViews(
    [app], legacy, { 'synthetic-app': triggers }, { 'synthetic-app': views },
  )
);
const mutated = (fn, options) => {
  const app = goodApp();
  fn(app);
  return audit(app, options).failures;
};
const addSql = (app, text) => app.sqlFiles.push({ name: '0003_more.sql', text });
const NO_DECLARATIONS = 'synthetic-app:schema_declares_no_views_or_triggers';
const CREATE = 'synthetic-app:every_create_table_parsed';
const TOKENS = 'synthetic-app:every_trigger_view_token_accounted';
const SHAPES = 'synthetic-app:trigger_view_shapes_supported';
const REFERENCES = 'synthetic-app:net_trigger_view_references_exist';
const PIN_TRIGGERS = 'synthetic-app:net_triggers_are_pinned';
const PIN_VIEWS = 'synthetic-app:net_views_are_pinned';

check('good synthetic case passes all checks', audit(goodApp()).failures.length === 0);
check('good synthetic case check count', audit(goodApp()).checks.length === 14);
check('empty app list fails',
  auditSchemaMigrationTriggersViews([], {}, {}, {}).failures.includes('apps_discovered'));
check('schema declares no view or trigger, comments strings and ordinary names never count',
  (() => {
    const schema = schemaTriggersViews(goodApp().schemaText);
    return schema.sqliteViewCalls === 0 && schema.sqliteTriggerCalls === 0
      && schema.viewTriggerImports.length === 0 && schema.tables.length === 3
      && schema.unsupported.length === 0;
  })());
check('net trigger and view exact, dropped ones not net, in filename order',
  JSON.stringify(netTriggers(replayMigrationTriggersViews(goodApp().sqlFiles)))
    === JSON.stringify(PINNED_TRIGGERS)
    && JSON.stringify(netViews(replayMigrationTriggersViews(goodApp().sqlFiles)))
      === JSON.stringify(PINNED_VIEWS));
check('historical and removed sets exact, comments and strings excluded',
  (() => {
    const migrated = replayMigrationTriggersViews(goodApp().sqlFiles);
    return migrated.triggerTokensSeen === 4 && migrated.triggerTokensAccounted === 4
      && migrated.viewTokensSeen === 3 && migrated.viewTokensAccounted === 3
      && JSON.stringify(migrated.historicalTriggers) === JSON.stringify([
        { file: '0001_initial.sql', ...PINNED_TRIGGERS[0] },
        {
          file: '0001_initial.sql', name: 'beta_temp', timing: 'AFTER', event: 'UPDATE',
          table: 'beta', when: null,
          body: "UPDATE gamma SET state = 'seen' WHERE code = NEW.status;",
        },
        {
          file: '0001_initial.sql', name: 'scratch_guard', timing: 'BEFORE', event: 'DELETE',
          table: 'scratch', when: 'OLD.id IS NULL', body: "SELECT RAISE(ABORT, 'no');",
        },
      ])
      && JSON.stringify(migrated.historicalViews.map((v) => v.name))
        === JSON.stringify(['alpha_codes', 'beta_old'])
      && JSON.stringify(migrated.removedTriggers.map((t) => [t.name, t.removedBy]))
        === JSON.stringify([['beta_temp', 'drop-trigger'], ['scratch_guard', 'drop-table']])
      && JSON.stringify(migrated.removedViews.map((v) => [v.name, v.removedBy]))
        === JSON.stringify([['beta_old', 'drop-view']]);
  })());
check('net references recorded exactly',
  (() => {
    const summary = audit(goodApp()).summaries[0];
    return JSON.stringify(summary.netTriggerReferences) === JSON.stringify([{
      name: 'alpha_guard', table: 'alpha', referencedTables: ['gamma'],
      newColumns: ['code'], oldColumns: [],
    }]) && JSON.stringify(summary.netViewReferences) === JSON.stringify([{
      name: 'alpha_codes', referencedTables: ['alpha'],
    }]);
  })());
check('DDL events counted by type',
  JSON.stringify(replayMigrationTriggersViews(goodApp().sqlFiles).eventsByType)
    === JSON.stringify({
      createTable: 4,
      createTableAsSelectStar: 0,
      dropTable: 1,
      renameTable: 0,
      addColumn: 2,
      dropColumn: 1,
      renameColumn: 0,
      createTrigger: 3,
      dropTrigger: 1,
      createView: 2,
      dropView: 1,
    }));
check('clean app with no triggers or views and empty pins passes',
  auditSchemaMigrationTriggersViews([{
    app: 'solo-app',
    schemaText: "export const s = sqliteTable('solo', { id: integer('id').primaryKey() });",
    sqlFiles: [{ name: '0001.sql', text: 'CREATE TABLE solo (id INTEGER PRIMARY KEY);' }],
  }], {}, {}, {}).failures.length === 0);
check('trigger and view text inside a SQL string literal is not DDL',
  mutated((a) => {
    addSql(a, "INSERT INTO alpha (label) VALUES ('CREATE TRIGGER fake BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END; CREATE VIEW fake_view AS SELECT 1; DROP TABLE beta;');");
  }).length === 0);
check('ADD COLUMN on a table a trigger and view involve still passes',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  label: text('label'),", "  label: text('label'),\n  note: text('note'),",
    );
    addSql(a, 'ALTER TABLE alpha ADD COLUMN note TEXT;\nALTER TABLE gamma ADD COLUMN note TEXT;');
    a.schemaText = a.schemaText.replace(
      "  state: text('state'),", "  state: text('state'),\n  note: text('note'),",
    );
  }).length === 0);
check('a view created and dropped, a JOIN view, and a view on a view pass',
  mutated((a) => {
    addSql(a, [
      'CREATE VIEW beta_ids AS SELECT id FROM beta;',
      'DROP VIEW beta_ids;',
      'CREATE VIEW joined AS SELECT alpha.id FROM alpha JOIN beta ON beta.alpha_id = alpha.id;',
      'DROP VIEW joined;',
      'CREATE VIEW codes_copy AS SELECT id FROM alpha_codes;',
      'DROP VIEW codes_copy;',
    ].join('\n'));
  }).length === 0);
check('CASE ... END inside a trigger body nests',
  mutated((a) => {
    addSql(a, [
      'CREATE TRIGGER alpha_case AFTER UPDATE ON alpha FOR EACH ROW BEGIN',
      "  UPDATE beta SET status = CASE WHEN NEW.code IS NULL THEN 'blank' ELSE 'set' END",
      '  WHERE alpha_id = NEW.id;',
      'END;',
      'DROP TRIGGER alpha_case;',
    ].join('\n'));
  }).length === 0);
check('DROP TABLE removes its trigger and records it',
  (() => {
    const app = goodApp();
    addSql(app, [
      'CREATE TABLE scratch_two (id INTEGER);',
      'CREATE TRIGGER scratch_two_guard BEFORE INSERT ON scratch_two FOR EACH ROW BEGIN SELECT 1; END;',
      'DROP TABLE scratch_two;',
    ].join('\n'));
    const migrated = replayMigrationTriggersViews(app.sqlFiles);
    return audit(app).failures.length === 0
      && migrated.removedTriggers.some((t) => t.name === 'scratch_two_guard'
        && t.removedBy === 'drop-table');
  })());
check('DROP TRIGGER / VIEW IF EXISTS of missing names are recorded no-ops',
  (() => {
    const app = goodApp();
    addSql(app, 'DROP TRIGGER IF EXISTS never_made;\nDROP VIEW IF EXISTS never_view;');
    const migrated = replayMigrationTriggersViews(app.sqlFiles);
    return audit(app).failures.length === 0
      && JSON.stringify(migrated.dropTriggerNoOps) === JSON.stringify(['never_made'])
      && JSON.stringify(migrated.dropViewNoOps) === JSON.stringify(['never_view']);
  })());
check('CREATE IF NOT EXISTS on an existing trigger or view is a recorded no-op',
  (() => {
    const app = goodApp();
    addSql(app, [
      'CREATE TRIGGER IF NOT EXISTS alpha_guard BEFORE INSERT ON alpha FOR EACH ROW BEGIN SELECT 1; END;',
      'CREATE VIEW IF NOT EXISTS alpha_codes AS SELECT id FROM alpha;',
    ].join('\n'));
    const migrated = replayMigrationTriggersViews(app.sqlFiles);
    return audit(app).failures.length === 0
      && JSON.stringify(migrated.createTriggerNoOps) === JSON.stringify(['alpha_guard'])
      && JSON.stringify(migrated.createViewNoOps) === JSON.stringify(['alpha_codes']);
  })());
check('CREATE VIEW IF NOT EXISTS of a new view passes when pinned',
  mutated((a) => { addSql(a, 'CREATE VIEW IF NOT EXISTS beta_ids AS SELECT id FROM beta;'); }, {
    views: [...PINNED_VIEWS, { name: 'beta_ids', columns: null, definition: 'SELECT id FROM beta' }],
  }).length === 0);
check('a WHEN-less DELETE trigger passes when pinned, OLD. columns checked',
  mutated((a) => {
    addSql(a, 'CREATE TRIGGER beta_gone AFTER DELETE ON beta FOR EACH ROW BEGIN DELETE FROM gamma WHERE code = OLD.status; END;');
  }, {
    triggers: [...PINNED_TRIGGERS, {
      name: 'beta_gone', timing: 'AFTER', event: 'DELETE', table: 'beta', when: null,
      body: 'DELETE FROM gamma WHERE code = OLD.status;',
    }],
  }).length === 0);
check('dropping the trigger and view first makes the column drop legal',
  mutated((a) => {
    a.schemaText = a.schemaText.replace("  state: text('state'),\n", '');
    addSql(a, [
      'DROP TRIGGER alpha_guard;',
      'DROP VIEW alpha_codes;',
      'ALTER TABLE gamma DROP COLUMN state;',
    ].join('\n'));
  }, { triggers: [], views: [] }).length === 0);
check('renaming a column of an uninvolved table passes',
  mutated((a) => {
    a.schemaText = a.schemaText.replace('status: text("status")', 'status: text("phase")');
    addSql(a, 'ALTER TABLE beta RENAME COLUMN status TO phase;');
  }).length === 0);
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    addSql(a, 'CREATE TABLE beta_backup AS SELECT * FROM beta;\nDROP TABLE beta_backup;');
  }).length === 0);
check('unpinned new trigger fails the pinned set',
  mutated((a) => {
    addSql(a, 'CREATE TRIGGER beta_guard BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END;');
  }).includes(PIN_TRIGGERS));
check('unpinned new view fails the pinned set',
  mutated((a) => { addSql(a, 'CREATE VIEW beta_ids AS SELECT id FROM beta;'); })
    .includes(PIN_VIEWS));
check('pinned trigger dropped fails the pinned set',
  mutated((a) => { addSql(a, 'DROP TRIGGER alpha_guard;'); }).includes(PIN_TRIGGERS));
check('pinned view dropped fails the pinned set',
  mutated((a) => { addSql(a, 'DROP VIEW alpha_codes;'); }).includes(PIN_VIEWS));
for (const [name, from, to] of [
  ['changed WHEN literal', "state = 'deleted'", "state = 'archived'"],
  ['changed body literal', "'code deleted'", "'nope'"],
  ['changed timing', '\nBEFORE INSERT ON alpha\n', '\nAFTER INSERT ON alpha\n'],
  ['changed event', '\nBEFORE INSERT ON alpha\n', '\nBEFORE UPDATE ON alpha\n'],
  ['changed target table', '\nBEFORE INSERT ON alpha\n', '\nBEFORE INSERT ON beta\n'],
]) {
  check(`${name} fails the pinned trigger`,
    mutated((a) => { a.sqlFiles[1].text = a.sqlFiles[1].text.replace(from, to); })
      .includes(PIN_TRIGGERS));
}
check('changed view definition and declared columns fail the pinned view',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'AS SELECT id, code FROM alpha;', 'AS SELECT id FROM alpha;',
    );
  }).includes(PIN_VIEWS)
    && mutated((a) => {
      a.sqlFiles[1].text = a.sqlFiles[1].text.replace('alpha_codes (id, code)', 'alpha_codes (id)');
    }).includes(PIN_VIEWS));
check('missing referenced table in a WHEN fails the references',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('SELECT 1 FROM gamma', 'SELECT 1 FROM ghost');
  }).includes(REFERENCES));
check('missing NEW. column fails the references',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace('NEW.code IS NOT NULL', 'NEW.nope IS NOT NULL');
  }).includes(REFERENCES));
check('missing referenced table in a view fails the references',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      'AS SELECT id, code FROM alpha;', 'AS SELECT id, code FROM ghost;',
    );
  }).includes(REFERENCES));
for (const [name, sql] of [
  ['duplicate trigger', 'CREATE TRIGGER alpha_guard BEFORE INSERT ON alpha FOR EACH ROW BEGIN SELECT 1; END;'],
  ['duplicate view', 'CREATE VIEW alpha_codes AS SELECT id FROM alpha;'],
  ['view named as a trigger', 'CREATE VIEW alpha_guard AS SELECT id FROM beta;'],
  ['trigger named as a view', 'CREATE TRIGGER alpha_codes BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END;'],
  ['trigger named as a table', 'CREATE TRIGGER beta BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END;'],
  ['view named as a table', 'CREATE VIEW beta AS SELECT id FROM alpha;'],
  ['table named as a view', 'CREATE TABLE alpha_codes (id INTEGER);'],
  ['trigger on a missing table', 'CREATE TRIGGER ghost_guard BEFORE INSERT ON ghost FOR EACH ROW BEGIN SELECT 1; END;'],
  ['OLD. in an INSERT trigger', 'CREATE TRIGGER bad_row BEFORE INSERT ON beta FOR EACH ROW WHEN OLD.id IS NULL BEGIN SELECT 1; END;'],
  ['NEW. in a DELETE trigger', 'CREATE TRIGGER bad_row BEFORE DELETE ON beta FOR EACH ROW WHEN NEW.id IS NULL BEGIN SELECT 1; END;'],
  ['drop of a missing trigger', 'DROP TRIGGER never_made;'],
  ['drop of a missing view', 'DROP VIEW never_view;'],
]) {
  check(`${name} fails closed`, mutated((a) => { addSql(a, sql); }).includes(SHAPES));
}
for (const [name, sql] of [
  ['TEMP trigger', 'CREATE TEMP TRIGGER temp_guard BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END;'],
  ['TEMPORARY view', 'CREATE TEMPORARY VIEW temp_view AS SELECT id FROM beta;'],
  ['INSTEAD OF trigger', 'CREATE TRIGGER instead_guard INSTEAD OF INSERT ON alpha_codes FOR EACH ROW BEGIN SELECT 1; END;'],
  ['UPDATE OF trigger', 'CREATE TRIGGER of_guard BEFORE UPDATE OF code ON alpha FOR EACH ROW BEGIN SELECT 1; END;'],
  ['missing FOR EACH ROW', 'CREATE TRIGGER bare_guard BEFORE INSERT ON beta BEGIN SELECT 1; END;'],
  ['FOR EACH STATEMENT', 'CREATE TRIGGER stmt_guard BEFORE INSERT ON beta FOR EACH STATEMENT BEGIN SELECT 1; END;'],
  ['schema-qualified trigger', 'CREATE TRIGGER main.qualified_guard BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1; END;'],
  ['WITH view', 'CREATE VIEW with_view AS WITH t AS (SELECT id FROM beta) SELECT id FROM t;'],
  ['unterminated trigger', 'CREATE TRIGGER open_guard BEFORE INSERT ON beta FOR EACH ROW BEGIN SELECT 1;'],
]) {
  check(`${name} is unaccounted and fails closed`,
    (() => {
      const failures = mutated((a) => { addSql(a, sql); });
      return failures.includes(TOKENS) && failures.includes(SHAPES);
    })());
}
check('schema sqliteView and sqliteTrigger calls fail closed',
  mutated((a) => { a.schemaText += "\nexport const v = sqliteView('beta_ids').as(beta);\n"; })
    .includes(NO_DECLARATIONS)
    && mutated((a) => { a.schemaText += "\nexport const t = sqliteTrigger('beta_guard');\n"; })
      .includes(NO_DECLARATIONS));
check('drizzle-orm sqliteView / sqliteTrigger imports fail closed, aliased or not',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      'import { integer, sqliteTable, text }',
      'import { integer, sqliteTable, sqliteView, text }',
    );
  }).includes(NO_DECLARATIONS)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace(
        'import { integer, sqliteTable, text }',
        'import { integer, sqliteTable, text, sqliteTrigger as drizzleTrigger }',
      );
    }).includes(NO_DECLARATIONS));
for (const [name, sql] of [
  ['dropping a referenced column', 'ALTER TABLE gamma DROP COLUMN state;'],
  ['renaming a referenced column', 'ALTER TABLE gamma RENAME COLUMN state TO phase;'],
  ['dropping any column of the target table', 'ALTER TABLE alpha DROP COLUMN label;'],
  ['renaming a referenced table', 'ALTER TABLE gamma RENAME TO gamma_two;'],
  ['renaming the target table', 'ALTER TABLE alpha RENAME TO alpha_two;'],
  ['dropping a referenced table', 'DROP TABLE gamma;'],
  ['dropping a table a view involves', 'DROP TABLE alpha;'],
]) {
  check(`${name} fails closed`, mutated((a) => { addSql(a, sql); }).includes(SHAPES));
}
check('unparsed CREATE TABLE shapes fail',
  mutated((a) => { addSql(a, 'CREATE TEMP TABLE temp_x (id INTEGER);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE TABLE beta_copy AS SELECT id FROM beta;'); }).includes(CREATE));
check('renaming what does not exist and adding an existing column fail',
  mutated((a) => { addSql(a, 'ALTER TABLE ghost RENAME TO ghost_two;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta ADD COLUMN status TEXT;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME TO alpha_codes;'); }).includes(SHAPES));
check('unparsed schema column entries and interpolated templates fail closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  label: text('label'),", "  label: text('label'),\n  ...extraColumns,",
    );
  }).includes(SHAPES)
    && mutated((a) => { a.schemaText += '\nconst label = `${alpha.id}`;\n'; }).includes(SHAPES));
check('pinned legacy table passes, unpinned fails',
  mutated((a) => { addSql(a, 'CREATE TABLE entries (id INTEGER);'); },
    { legacy: { 'synthetic-app': ['entries'] } }).length === 0
    && mutated((a) => { addSql(a, 'CREATE TABLE entries (id INTEGER);'); })
      .includes('synthetic-app:migration_only_is_known_legacy'));
check('a net trigger on a pinned legacy table still fails the pinned set',
  mutated((a) => {
    addSql(a, [
      'CREATE TABLE entries (id INTEGER);',
      'CREATE TRIGGER entries_guard BEFORE INSERT ON entries FOR EACH ROW BEGIN SELECT 1; END;',
    ].join('\n'));
  }, { legacy: { 'synthetic-app': ['entries'] } }).includes(PIN_TRIGGERS));
check('schema column without a migration fails',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "label: text('label'),", "label: text('label'), extra: text('extra'),",
    );
  }).includes('synthetic-app:column_sets_match'));
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; }).includes('synthetic-app:schema_columns_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; }).includes('synthetic-app:migrations_present'));

console.log(`validate-schema-migration-triggers-views: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
