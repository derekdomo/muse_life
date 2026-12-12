// Synthetic self-test for audit-schema-migration-dml.mjs. No real data.
import {
  auditSchemaMigrationDml,
  replayMigrationDml,
} from './audit-schema-migration-dml.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// alpha and beta survive to the net set. scratch is seeded, replaced
// into, deleted from, renamed, joined and comma-joined into, has its
// column renamed, is copied by the AS SELECT * backup shape, and is
// dropped with the backup, so its DML only passes against the state
// at each statement point. DML in comments, in a string default, in
// a seeded string, and inside the trigger body (whose CASE ... END
// nests) must never count as top-level. Files are listed out of
// order on purpose: replay is by filename.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    'import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";',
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
  ].join('\n'),
  sqlFiles: [
    {
      name: '0002_rest.sql',
      text: [
        'ALTER TABLE alpha ADD COLUMN label TEXT;',
        'UPDATE alpha SET label = code WHERE label IS NULL;',
        'ALTER TABLE scratch RENAME TO scratch2;',
        'INSERT INTO scratch2 (id) SELECT a.id FROM alpha AS a JOIN beta AS b ON b.alpha_id = a.id;',
        'INSERT INTO scratch2 (id) SELECT a.id FROM alpha a, beta b WHERE b.alpha_id = a.id;',
        'ALTER TABLE scratch2 RENAME COLUMN id TO scratch_id;',
        'UPDATE scratch2 SET scratch_id = scratch_id;',
        'UPDATE alpha SET code = code WHERE EXISTS (SELECT 1 FROM json_each(alpha.code) AS entry);',
        'CREATE TABLE scratch_backup AS SELECT * FROM scratch2;',
        'INSERT INTO scratch_backup (scratch_id) SELECT scratch_id FROM scratch2;',
        'DROP TABLE scratch2;',
        'DROP TABLE scratch_backup;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        '-- INSERT INTO ghost (id) VALUES (1); DELETE FROM alpha;',
        '/* UPDATE ghost SET id = 1; REPLACE INTO ghost (id) VALUES (1); */',
        'CREATE TABLE alpha (id INTEGER,',
        "  code TEXT DEFAULT 'INSERT INTO ghost (id) VALUES (1); DELETE FROM beta;',",
        '  PRIMARY KEY (id));',
        'CREATE TABLE `beta` (`id` INTEGER, `alpha_id` INTEGER NOT NULL, `status` text);',
        'CREATE TABLE scratch (id INTEGER);',
        'CREATE TRIGGER alpha_guard BEFORE INSERT ON alpha FOR EACH ROW BEGIN',
        '  UPDATE scratch SET id = CASE WHEN NEW.id IS NULL THEN 0 ELSE NEW.id END;',
        '  INSERT INTO scratch (id) VALUES (NEW.id);',
        'END;',
        'CREATE INDEX beta_alpha_idx ON beta (alpha_id);',
        "INSERT INTO alpha (id, code) VALUES (1, 'DELETE FROM ghost;'), (2, 'x');",
        'INSERT OR IGNORE INTO beta (id, alpha_id) SELECT id, id FROM alpha;',
        'REPLACE INTO scratch (id) VALUES (1);',
        "UPDATE beta SET status = 'seen' WHERE EXISTS (SELECT 1 FROM alpha WHERE alpha.id = beta.alpha_id);",
        'DELETE FROM scratch WHERE id = 1;',
      ].join('\n'),
    },
  ],
});
const audit = (app, { legacy = {} } = {}) => auditSchemaMigrationDml([app], legacy);
const mutated = (fn, options) => {
  const app = goodApp();
  fn(app);
  return audit(app, options).failures;
};
const addSql = (app, text, name = '0003_more.sql') => app.sqlFiles.push({ name, text });
const STATEMENTS = 'synthetic-app:every_statement_accounted';
const DML = 'synthetic-app:every_top_level_dml_parsed';
const SHAPES = 'synthetic-app:dml_shapes_supported';
const TARGETS = 'synthetic-app:dml_targets_exist_at_statement';
const COLUMNS = 'synthetic-app:dml_columns_exist_at_statement';
const SOURCES = 'synthetic-app:dml_sources_exist_at_statement';

check('good synthetic case passes all checks', audit(goodApp()).failures.length === 0);
check('good synthetic case check count', audit(goodApp()).checks.length === 13);
check('empty app list fails',
  auditSchemaMigrationDml([], {}).failures.includes('apps_discovered'));
check('exact DML accounting in filename order, comment string and trigger-body DML never counts',
  (() => {
    const r = replayMigrationDml(goodApp().sqlFiles);
    const byType = (type) => r.dml.filter((d) => d.type === type).length;
    return r.statements === 22 && r.accounted === 22 && r.dmlSeen === 11
      && r.dml.length === 11 && byType('INSERT') === 5 && byType('UPDATE') === 4
      && byType('DELETE') === 1 && byType('REPLACE') === 1
      && r.dml[0].file === '0001_initial.sql' && r.dml[0].shape === 'values'
      && r.dml[0].valuesRowCount === 2 && r.dml[1].conflict === 'IGNORE'
      && r.dml.reduce((n, d) => n + d.columns.length, 0) === 12
      && r.dml.reduce((n, d) => n + d.sourceTables.length, 0) === 7
      && r.dml.reduce((n, d) => n + d.tableFunctions.length, 0) === 1
      && r.unsupported.length === 0;
  })());
check('join, comma join, and backup sources recorded in order with aliases resolved away',
  (() => {
    const r = replayMigrationDml(goodApp().sqlFiles);
    const sources = r.dml.map((d) => d.sourceTables.join('+'));
    return sources.includes('alpha+beta')
      && sources.filter((s) => s === 'alpha+beta').length === 2
      && sources.includes('scratch2')
      && r.dml.every((d) => !d.sourceTables.includes('json_each'));
  })());

check('INSERT into a missing table fails the target check',
  mutated((a) => { addSql(a, 'INSERT INTO ghost (id) VALUES (1);'); }).includes(TARGETS));
check('DML before the table is created fails, even though the net set has it',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) VALUES (1);', '0000_early.sql'); })
    .includes(TARGETS));
check('DML into an already dropped table fails',
  mutated((a) => { addSql(a, 'INSERT INTO scratch2 (scratch_id) VALUES (1);'); })
    .includes(TARGETS));
check('UPDATE, DELETE, and REPLACE of a missing table each fail',
  mutated((a) => { addSql(a, 'UPDATE ghost SET id = 1;'); }).includes(TARGETS)
    && mutated((a) => { addSql(a, 'DELETE FROM ghost WHERE id = 1;'); }).includes(TARGETS)
    && mutated((a) => { addSql(a, 'REPLACE INTO ghost (id) VALUES (1);'); }).includes(TARGETS));
check('INSERT column that does not exist fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id, nope) VALUES (1, 2);'); })
    .includes(COLUMNS));
check('INSERT column repeated fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id, id) VALUES (1, 2);'); })
    .includes(COLUMNS));
check('UPDATE SET column that does not exist fails',
  mutated((a) => { addSql(a, 'UPDATE alpha SET nope = 1;'); }).includes(COLUMNS));
check('UPDATE SET column repeated fails',
  mutated((a) => { addSql(a, 'UPDATE alpha SET code = code, code = label;'); })
    .includes(COLUMNS));
check('column referenced before its ADD COLUMN fails, after it passes in the good case',
  mutated((a) => {
    addSql(a, 'UPDATE alpha SET caption = code;\nALTER TABLE alpha ADD COLUMN caption TEXT;');
  }).includes(COLUMNS));
check('old table name after a rename fails',
  mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME TO beta2;\nUPDATE beta SET status = status;'); })
    .includes(TARGETS));
check('old column name after a column rename fails',
  mutated((a) => {
    addSql(a, 'ALTER TABLE alpha RENAME COLUMN label TO caption;\nUPDATE alpha SET label = code;');
  }).includes(COLUMNS));
check('dropped column referenced afterwards fails',
  mutated((a) => { addSql(a, 'ALTER TABLE beta DROP COLUMN status;\nUPDATE beta SET status = status;'); })
    .includes(COLUMNS));
check('VALUES row arity not matching the column list fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id, code) VALUES (1), (2, 3);'); })
    .includes(COLUMNS));
check('missing plain source table fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT id FROM ghost;'); })
    .includes(SOURCES));
check('missing JOIN source table fails',
  mutated((a) => {
    addSql(a, 'INSERT INTO alpha (id) SELECT a.id FROM alpha AS a JOIN ghost AS g ON g.id = a.id;');
  }).includes(SOURCES));
check('missing comma-join source table fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT a.id FROM alpha a, ghost g;'); })
    .includes(SOURCES));
check('missing subquery source table fails',
  mutated((a) => {
    addSql(a, 'UPDATE alpha SET code = code WHERE EXISTS (SELECT 1 FROM ghost);');
  }).includes(SOURCES)
    && mutated((a) => {
      addSql(a, 'DELETE FROM alpha WHERE id IN (SELECT id FROM ghost);');
    }).includes(SOURCES));
check('source table already dropped at the statement point fails',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT scratch_id FROM scratch2;'); })
    .includes(SOURCES));

check('added comment and string DML still never counts',
  (() => {
    const app = goodApp();
    addSql(app, [
      '-- DELETE FROM alpha; INSERT INTO ghost (id) VALUES (1);',
      "UPDATE alpha SET code = 'INSERT INTO ghost (id) VALUES (1); DELETE FROM beta;';",
    ].join('\n'));
    const r = audit(app);
    return r.failures.length === 0 && r.summaries[0].dmlCount === 12;
  })());
check('trigger-body DML is not top-level, even against a missing table',
  (() => {
    const app = goodApp();
    addSql(app, 'CREATE TRIGGER beta_guard AFTER UPDATE ON beta FOR EACH ROW '
      + 'BEGIN DELETE FROM ghost; INSERT INTO ghost (id) VALUES (1); END;');
    const r = audit(app);
    return r.failures.length === 0 && r.summaries[0].dmlCount === 11;
  })());

check('column-less INSERT fails closed instead of being pretended column-checked',
  mutated((a) => { addSql(a, 'INSERT INTO alpha VALUES (1, 2, 3);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT INTO alpha VALUES (1, 2, 3);'); }).includes(DML));
check('DEFAULT VALUES, missing INTO, and parenthesized SELECT fail closed',
  mutated((a) => { addSql(a, 'INSERT INTO alpha DEFAULT VALUES;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT alpha (id) VALUES (1);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT INTO alpha (id) (SELECT id FROM beta);'); })
      .includes(SHAPES));
check('ON CONFLICT upsert fails closed',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) VALUES (1) ON CONFLICT (id) DO NOTHING;'); })
    .includes(SHAPES));
check('RETURNING on INSERT, UPDATE, and DELETE fails closed',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) VALUES (1) RETURNING id;'); })
    .includes(SHAPES)
    && mutated((a) => { addSql(a, 'UPDATE alpha SET code = code RETURNING id;'); })
      .includes(SHAPES)
    && mutated((a) => { addSql(a, 'DELETE FROM alpha WHERE id = 1 RETURNING id;'); })
      .includes(SHAPES));
check('CTE hiding DML fails closed',
  mutated((a) => {
    addSql(a, 'WITH x AS (SELECT 1 AS id) INSERT INTO alpha (id) SELECT id FROM x;');
  }).includes(SHAPES));
check('UPDATE ... FROM fails closed',
  mutated((a) => {
    addSql(a, 'UPDATE alpha SET code = beta.status FROM beta WHERE beta.alpha_id = alpha.id;');
  }).includes(SHAPES));
check('UPDATE target alias and qualified SET column fail closed',
  mutated((a) => { addSql(a, 'UPDATE alpha AS a SET code = code;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'UPDATE alpha SET alpha.code = code;'); }).includes(SHAPES));
check('DELETE alias and ORDER BY / LIMIT fail closed',
  mutated((a) => { addSql(a, 'DELETE FROM alpha AS a WHERE a.id = 1;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'DELETE FROM alpha WHERE id = 1 ORDER BY id LIMIT 1;'); })
      .includes(SHAPES));
check('schema-qualified target and source fail closed',
  mutated((a) => { addSql(a, 'INSERT INTO main.alpha (id) VALUES (1);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT id FROM main.beta;'); })
      .includes(SHAPES));
check('subquery table reference, unknown table function, and INDEXED BY fail closed',
  mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT id FROM (SELECT id FROM beta) AS s;'); })
    .includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT value FROM generate_series(1, 3);'); })
      .includes(SHAPES)
    && mutated((a) => { addSql(a, 'INSERT INTO alpha (id) SELECT id FROM beta INDEXED BY beta_alpha_idx;'); })
      .includes(SHAPES));
check('view, PRAGMA, TEMP table, and EXPLAIN statements fail closed',
  mutated((a) => { addSql(a, 'CREATE VIEW alpha_codes AS SELECT id FROM alpha;'); })
    .includes(STATEMENTS)
    && mutated((a) => { addSql(a, 'PRAGMA foreign_keys = ON;'); }).includes(STATEMENTS)
    && mutated((a) => { addSql(a, 'CREATE TEMP TABLE t (id INTEGER);'); }).includes(STATEMENTS)
    && mutated((a) => { addSql(a, 'EXPLAIN INSERT INTO alpha (id) VALUES (1);'); })
      .includes(STATEMENTS));
check('unterminated statement and non-plain quoted identifier fail closed',
  mutated((a) => { addSql(a, 'UPDATE alpha SET code = code'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'CREATE TABLE "weird-name" (id INTEGER);'); })
      .includes(SHAPES));
check('CREATE INDEX and CREATE TRIGGER on a missing table fail',
  mutated((a) => { addSql(a, 'CREATE INDEX ghost_idx ON ghost (id);'); }).includes(SHAPES)
    && mutated((a) => {
      addSql(a, 'CREATE TRIGGER ghost_guard BEFORE INSERT ON ghost FOR EACH ROW BEGIN SELECT 1; END;');
    }).includes(SHAPES));
check('create-existing and drop-missing replay anomalies fail',
  mutated((a) => { addSql(a, 'CREATE TABLE alpha (id INTEGER);'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'DROP TABLE ghost;'); }).includes(SHAPES));

check('pinned legacy table passes, unpinned fails, and DML on the pinned one is still checked',
  mutated((a) => {
    addSql(a, 'CREATE TABLE entries (id INTEGER);\nINSERT INTO entries (id) VALUES (1);');
  }, { legacy: { 'synthetic-app': ['entries'] } }).length === 0
    && mutated((a) => { addSql(a, 'CREATE TABLE entries (id INTEGER);'); })
      .includes('synthetic-app:migration_only_is_known_legacy')
    && mutated((a) => {
      addSql(a, 'CREATE TABLE entries (id INTEGER);\nINSERT INTO entries (nope) VALUES (1);');
    }, { legacy: { 'synthetic-app': ['entries'] } }).includes(COLUMNS));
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

console.log(`validate-schema-migration-dml: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
