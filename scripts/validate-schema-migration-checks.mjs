// Synthetic self-test for audit-schema-migration-checks.mjs. No real data.
import {
  auditSchemaMigrationChecks,
  netChecks,
  replayMigrationChecks,
  schemaChecks,
} from './audit-schema-migration-checks.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// alpha.code and beta.status carry a CHECK equal to their schema enum;
// alpha.confidence (Chinese literals) and beta.stage (a const string
// array) are type-level enums without one. The schema declares no
// check(): the check words in it are comments, strings, an ordinary
// variable and property name, a member call, and a non-drizzle
// import. Migrations also create and drop a temporary ok = 1 guard
// table, so it is historical but never net.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    'import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";',
    "import { check as utilCheck } from './util';",
    "// check('ghost_check') enum: ['ghost'] sqliteTable('ghost' never count",
    'const note = "check(\'fake_check\') enum: [\'fake\'] sqliteTable(\'ghost\'";',
    'const template = `CHECK (code IN (\'fake\'))`;',
    'export const STAGES = [',
    '  "idea",',
    '  "shipped",',
    '] as const;',
    'const check = 0;',
    'const settings = { check: 1 };',
    'const viaMember = row.check();',
    'const found = items.indexOf(check);',
    "export const alpha = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey({ autoIncrement: true }),",
    "  code: text('code', { enum: ['red', 'blue'] }).notNull(),",
    "  confidence: text('confidence', { enum: [\"高\", \"中\", \"低\"] }),",
    "  label: text('label').default('a,b'),",
    '});',
    'export const beta = sqliteTable("beta", {',
    '  id: integer("id").primaryKey(),',
    '  alphaId: integer("alpha_id").notNull(),',
    '  status: text("status", {',
    '    enum: [',
    '      "idle",',
    '      "running",',
    '      "error",',
    '    ],',
    '  }).notNull(),',
    '  stage: text("stage", { enum: STAGES }),',
    '  token: text("token"),',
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
        'ALTER TABLE alpha ADD COLUMN label TEXT;',
        'ALTER TABLE alpha ADD COLUMN temp_flag INTEGER;',
        'ALTER TABLE alpha DROP COLUMN temp_flag;',
      ].join('\n'),
    },
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE IF NOT EXISTS entries (id INTEGER);',
        "-- CHECK (code IN ('commented')); CREATE TABLE commented (id INTEGER);",
        "/* CHECK (status IN ('commented')) DROP TABLE beta; */",
        'CREATE TABLE alpha (id INTEGER,',
        "  code TEXT NOT NULL CHECK (code IN ('red', 'blue')),",
        "  confidence TEXT DEFAULT 'CHECK (code IN (''fake'')); -- still a string',",
        '  PRIMARY KEY (id));',
        'CREATE TABLE `beta` (`id` INTEGER, `alpha_id` INTEGER NOT NULL,',
        "  `status` text NOT NULL CHECK (`status` IN ('idle', 'running', 'error')),",
        '  `stage` text, `token` text,',
        '  CONSTRAINT `beta_pk` PRIMARY KEY(`id`));',
        'CREATE TABLE _guard (ok INTEGER NOT NULL CHECK (ok = 1));',
        'DROP TABLE _guard;',
        'DROP TABLE IF EXISTS entries;',
      ].join('\n'),
    },
  ],
});
const PINNED = [
  { table: 'alpha', column: 'code', kind: 'in', values: ['red', 'blue'] },
  { table: 'beta', column: 'status', kind: 'in', values: ['idle', 'running', 'error'] },
];
const audit = (app, { legacy = {}, pinned = PINNED } = {}) => (
  auditSchemaMigrationChecks([app], legacy, { 'synthetic-app': pinned })
);
const mutated = (fn, options) => {
  const app = goodApp();
  fn(app);
  return audit(app, options).failures;
};
const addSql = (app, text) => app.sqlFiles.push({ name: '0003_more.sql', text });
const rebuildAlpha = (codeEntry) => [
  `CREATE TABLE alpha_new (id INTEGER, ${codeEntry}, confidence TEXT, label TEXT, PRIMARY KEY (id));`,
  'DROP TABLE alpha;',
  'ALTER TABLE alpha_new RENAME TO alpha;',
].join('\n');
const NO_CHECKS = 'synthetic-app:schema_declares_no_check_constraints';
const CREATE = 'synthetic-app:every_create_table_parsed';
const TOKENS = 'synthetic-app:every_check_token_accounted';
const SHAPES = 'synthetic-app:check_shapes_supported';
const ENUMS = 'synthetic-app:net_checks_match_schema_enums';
const PIN = 'synthetic-app:net_checks_are_pinned';

check('good synthetic case passes all checks', audit(goodApp()).failures.length === 0);
check('good synthetic case check count', audit(goodApp()).checks.length === 14);
check('empty app list fails',
  auditSchemaMigrationChecks([], {}, {}).failures.includes('apps_discovered'));
check('schema declares no check, comments strings and ordinary names never count',
  (() => {
    const schema = schemaChecks(goodApp().schemaText);
    return schema.checkCalls === 0 && schema.checkImports.length === 0
      && schema.tables.length === 3 && schema.unsupported.length === 0
      && schema.enumTokensSeen === 4 && schema.enumTokensAccounted === 4;
  })());
check('multiline, Chinese, and const-array enums parse exactly',
  (() => {
    const schema = schemaChecks(goodApp().schemaText);
    const column = (table, name) => schema.tables
      .find((t) => t.table === table).columns.find((c) => c.name === name).enumValues;
    return JSON.stringify(column('alpha', 'confidence')) === JSON.stringify(['高', '中', '低'])
      && JSON.stringify(column('beta', 'status')) === JSON.stringify(['idle', 'running', 'error'])
      && JSON.stringify(column('beta', 'stage')) === JSON.stringify(['idea', 'shipped'])
      && column('beta', 'token') === null;
  })());
check('net CHECKs exact, guard table not net, in filename order',
  JSON.stringify(netChecks(replayMigrationChecks(goodApp().sqlFiles)))
    === JSON.stringify(PINNED));
check('historical CHECKs include the dropped ok = 1 guard, comments and strings excluded',
  (() => {
    const migrated = replayMigrationChecks(goodApp().sqlFiles);
    return migrated.checkTokensSeen === 3 && migrated.checkTokensAccounted === 3
      && JSON.stringify(migrated.historicalChecks) === JSON.stringify([
        { file: '0001_initial.sql', table: 'alpha', column: 'code', kind: 'in', values: ['red', 'blue'] },
        { file: '0001_initial.sql', table: 'beta', column: 'status', kind: 'in', values: ['idle', 'running', 'error'] },
        { file: '0001_initial.sql', table: '_guard', column: 'ok', kind: 'equals', value: 1 },
      ])
      && JSON.stringify(migrated.removedChecks) === JSON.stringify([
        { table: '_guard', column: 'ok', kind: 'equals', value: 1, removedBy: 'drop-table' },
      ]);
  })());
check('DDL events counted by type',
  JSON.stringify(replayMigrationChecks(goodApp().sqlFiles).eventsByType)
    === JSON.stringify({
      createTable: 5,
      createTableAsSelectStar: 0,
      dropTable: 2,
      renameTable: 0,
      addColumn: 2,
      dropColumn: 1,
      renameColumn: 0,
    }));
check('schema enums counted honestly, without a CHECK is not a failure',
  (() => {
    const summary = audit(goodApp()).summaries[0];
    return summary.schemaEnumCount === 4
      && summary.schemaEnumWithCheckCount === 2
      && summary.schemaEnumWithoutCheckCount === 2
      && JSON.stringify(summary.schemaEnumsWithoutCheck.map((e) => `${e.table}.${e.column}`))
        === JSON.stringify(['alpha.confidence', 'beta.stage']);
  })());
check('clean app with no CHECKs and no enums passes',
  auditSchemaMigrationChecks([{
    app: 'solo-app',
    schemaText: "export const s = sqliteTable('solo', { id: integer('id').primaryKey() });",
    sqlFiles: [{ name: '0001.sql', text: 'CREATE TABLE solo (id INTEGER PRIMARY KEY);' }],
  }], {}, {}).failures.length === 0);
check('CHECK text inside a SQL string literal is not DDL',
  mutated((a) => {
    addSql(a, "INSERT INTO alpha (label) VALUES ('CHECK (code IN (''fake'')); DROP TABLE beta; -- ALTER TABLE alpha ADD COLUMN nope TEXT');");
  }).length === 0);
check('a function definition named check is ordinary code',
  mutated((a) => { a.schemaText += '\nfunction check() { return settings.check; }\n'; })
    .length === 0);
check('unpinned new CHECK fails the pinned set',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  index: integer('idx'),",
      "  index: integer('idx'),\n  mood: text('mood', { enum: ['calm', 'busy'] }),",
    );
    addSql(a, "ALTER TABLE gamma ADD COLUMN mood TEXT CHECK (mood IN ('calm', 'busy'));");
  }).includes(PIN));
check('ADD COLUMN CHECK with schema enum and pinned set updated passes',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  index: integer('idx'),",
      "  index: integer('idx'),\n  mood: text('mood', { enum: ['calm', 'busy'] }),",
    );
    addSql(a, "ALTER TABLE gamma ADD COLUMN mood TEXT CHECK (mood IN ('calm', 'busy'));");
  }, {
    pinned: [...PINNED, { table: 'gamma', column: 'mood', kind: 'in', values: ['calm', 'busy'] }],
  }).length === 0);
check('pinned CHECK dropped by a rebuild fails the pinned set',
  mutated((a) => { addSql(a, rebuildAlpha('code TEXT NOT NULL')); }).includes(PIN));
for (const [name, values] of [
  ['changed value', "('red', 'green')"],
  ['changed order', "('blue', 'red')"],
  ['added value', "('red', 'blue', 'green')"],
  ['removed value', "('red')"],
]) {
  check(`${name} in a CHECK fails the pinned set and the enum match`,
    (() => {
      const failures = mutated((a) => {
        a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
          "CHECK (code IN ('red', 'blue'))", `CHECK (code IN ${values})`,
        );
      });
      return failures.includes(PIN) && failures.includes(ENUMS);
    })());
}
check('schema enum drift alone fails the enum match, not the pinned set',
  (() => {
    const failures = mutated((a) => {
      a.schemaText = a.schemaText.replace(
        "{ enum: ['red', 'blue'] }", "{ enum: ['blue', 'red'] }",
      );
    });
    return failures.includes(ENUMS) && !failures.includes(PIN);
  })());
check('checked column losing its schema enum fails',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "text('code', { enum: ['red', 'blue'] })", "text('code')",
    );
  }).includes(ENUMS));
check('net CHECK on a column schema does not declare fails',
  (() => {
    const failures = mutated((a) => {
      addSql(a, "ALTER TABLE gamma ADD COLUMN mood TEXT CHECK (mood IN ('calm', 'busy'));");
    });
    return failures.includes(ENUMS) && failures.includes(PIN);
  })());
check('CHECK naming a missing or another column fails closed',
  mutated((a) => {
    a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
      "CHECK (code IN ('red', 'blue'))", "CHECK (nope IN ('red', 'blue'))",
    );
  }).includes(SHAPES)
    && mutated((a) => {
      a.sqlFiles[1].text = a.sqlFiles[1].text.replace(
        "CHECK (code IN ('red', 'blue'))", "CHECK (confidence IN ('red', 'blue'))",
      );
    }).includes(SHAPES));
for (const [name, sql] of [
  ['table-level', "CREATE TABLE extra (id INTEGER, mood TEXT, CHECK (mood IN ('calm')));"],
  ['table-level named', "CREATE TABLE extra (id INTEGER, mood TEXT, CONSTRAINT mood_check CHECK (mood IN ('calm')));"],
  ['column named', "CREATE TABLE extra (mood TEXT CONSTRAINT mood_check CHECK (mood IN ('calm')));"],
  ['comparison', 'CREATE TABLE extra (id INTEGER CHECK (id > 0));'],
  ['range', 'CREATE TABLE extra (id INTEGER CHECK (id BETWEEN 1 AND 9));'],
  ['numeric IN', 'CREATE TABLE extra (id INTEGER CHECK (id IN (1, 2)));'],
  ['repeated IN value', "CREATE TABLE extra (mood TEXT CHECK (mood IN ('calm', 'calm')));"],
  ['empty IN', 'CREATE TABLE extra (mood TEXT CHECK (mood IN ()));'],
  ['second CHECK on one column', "CREATE TABLE extra (mood TEXT CHECK (mood IN ('calm')) CHECK (mood IN ('busy')));"],
  ['string equals', "CREATE TABLE extra (mood TEXT CHECK (mood = 'calm'));"],
  ['compound', "CREATE TABLE extra (mood TEXT CHECK (mood IN ('calm') OR mood IS NULL));"],
]) {
  check(`${name} CHECK fails closed`, mutated((a) => { addSql(a, sql); }).includes(SHAPES));
}
check('ALTER ADD CONSTRAINT CHECK is unaccounted and fails closed',
  (() => {
    const failures = mutated((a) => {
      addSql(a, "ALTER TABLE gamma ADD CONSTRAINT gamma_mood CHECK (idx > 0);");
    });
    return failures.includes(TOKENS) && failures.includes(SHAPES);
  })());
check('a surviving equals CHECK is net and fails the enum match',
  mutated((a) => {
    a.schemaText += "\nexport const guard = sqliteTable('_guard', { ok: integer('ok') });\n";
    addSql(a, 'CREATE TABLE _guard (ok INTEGER NOT NULL CHECK (ok = 1));');
  }, {
    pinned: [...PINNED, { table: '_guard', column: 'ok', kind: 'equals', value: 1 }],
  }).includes(ENUMS));
check('schema check(...) call fails closed',
  mutated((a) => { a.schemaText += "\nconst extra = check('beta_status', sql`x`);\n"; })
    .includes(NO_CHECKS));
check('schema check in a sqliteTable third argument fails closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "  index: integer('idx'),\n});",
      "  index: integer('idx'),\n}, (table) => [check('gamma_idx', table.index)]);",
    );
  }).includes(NO_CHECKS));
check('drizzle-orm check import fails closed, aliased or not',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      'import { integer, sqliteTable, text }', 'import { check, integer, sqliteTable, text }',
    );
  }).includes(NO_CHECKS)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace(
        'import { integer, sqliteTable, text }',
        'import { integer, sqliteTable, text, check as drizzleCheck }',
      );
    }).includes(NO_CHECKS));
check('unparsed enums fail closed',
  mutated((a) => {
    a.schemaText = a.schemaText.replace('{ enum: STAGES }', '{ enum: UNKNOWN_STAGES }');
  }).includes(SHAPES)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace("{ enum: ['red', 'blue'] }", '{ enum: [1, 2] }');
    }).includes(SHAPES)
    && mutated((a) => {
      a.schemaText = a.schemaText.replace(
        "{ enum: ['red', 'blue'] }", "{ enum: ['red', 'red'] }",
      );
    }).includes(SHAPES)
    && mutated((a) => { a.schemaText += "\nconst stray = { enum: ['x'] };\n"; }).includes(SHAPES));
check('table rebuild changing CHECK values passes when schema and pinned set follow',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(
      "{ enum: ['red', 'blue'] }", "{ enum: ['red', 'blue', 'green'] }",
    );
    addSql(a, rebuildAlpha("code TEXT NOT NULL CHECK (code IN ('red', 'blue', 'green'))"));
  }, {
    pinned: PINNED.map((c) => (c.table === 'alpha'
      ? { ...c, values: ['red', 'blue', 'green'] } : c)),
  }).length === 0);
check('table rename carries its CHECK',
  mutated((a) => {
    addSql(a, 'ALTER TABLE beta RENAME TO beta_two;');
    a.schemaText = a.schemaText.replace('sqliteTable("beta"', 'sqliteTable("beta_two"');
  }, {
    pinned: PINNED.map((c) => (c.table === 'beta' ? { ...c, table: 'beta_two' } : c)),
  }).length === 0);
check('column rename rewrites the CHECK on it',
  mutated((a) => {
    addSql(a, 'ALTER TABLE beta RENAME COLUMN status TO state;');
    a.schemaText = a.schemaText.replace('status: text("status"', 'status: text("state"');
  }, {
    pinned: PINNED.map((c) => (c.table === 'beta' ? { ...c, column: 'state' } : c)),
  }).length === 0);
check('DROP TABLE removes its CHECK and records it',
  (() => {
    const app = goodApp();
    addSql(app, 'DROP TABLE beta;');
    const migrated = replayMigrationChecks(app.sqlFiles);
    return netChecks(migrated).every((c) => c.table !== 'beta')
      && migrated.removedChecks.some((c) => c.table === 'beta' && c.column === 'status'
        && c.removedBy === 'drop-table');
  })());
check('DROP TABLE with schema and pinned set updated passes',
  mutated((a) => {
    a.schemaText = a.schemaText.replace(/export const gamma[\s\S]*?\}\);\n?/, '');
    addSql(a, 'DROP TABLE gamma;');
  }).length === 0);
check('dropping a CHECK-constrained column fails',
  mutated((a) => { addSql(a, 'ALTER TABLE alpha DROP COLUMN code;'); }).includes(SHAPES));
check('AS SELECT star backup dropped cleanly passes',
  mutated((a) => {
    addSql(a, 'CREATE TABLE beta_backup AS SELECT * FROM beta;\nDROP TABLE beta_backup;');
  }).length === 0);
check('AS SELECT star does not carry CHECKs over',
  mutated((a) => {
    addSql(a, [
      'CREATE TABLE beta_backup AS SELECT * FROM beta;',
      'DROP TABLE beta;',
      'ALTER TABLE beta_backup RENAME TO beta;',
    ].join('\n'));
  }).includes(PIN));
check('AS SELECT star from a missing source fails',
  mutated((a) => { addSql(a, 'CREATE TABLE ghost_copy AS SELECT * FROM ghost;'); }).includes(SHAPES));
check('CREATE TABLE IF NOT EXISTS on an existing table is a no-op, shapes still checked',
  mutated((a) => {
    addSql(a, "CREATE TABLE IF NOT EXISTS beta (id INTEGER, mood TEXT CHECK (mood IN ('calm')));");
  }).length === 0
    && mutated((a) => {
      addSql(a, 'CREATE TABLE IF NOT EXISTS beta (id INTEGER CHECK (id > 0));');
    }).includes(SHAPES));
check('CREATE TABLE over an existing table fails',
  mutated((a) => { addSql(a, 'CREATE TABLE beta (id INTEGER);'); }).includes(SHAPES));
check('DROP TABLE of an unknown name fails, IF EXISTS is a recorded no-op',
  mutated((a) => { addSql(a, 'DROP TABLE never_created;'); }).includes(SHAPES)
    && (() => {
      const app = goodApp();
      addSql(app, 'DROP TABLE IF EXISTS never_created;');
      return audit(app).failures.length === 0
        && JSON.stringify(replayMigrationChecks(app.sqlFiles).dropTableNoOps)
          === JSON.stringify(['never_created']);
    })());
check('renaming what does not exist and adding an existing column fail',
  mutated((a) => { addSql(a, 'ALTER TABLE ghost RENAME TO ghost_two;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME COLUMN nope TO nope_two;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME TO gamma;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta RENAME COLUMN status TO token;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta ADD COLUMN status TEXT;'); }).includes(SHAPES)
    && mutated((a) => { addSql(a, 'ALTER TABLE beta DROP COLUMN nope;'); }).includes(SHAPES));
check('unparsed CREATE shapes fail',
  mutated((a) => { addSql(a, 'CREATE TABLE gamma_copy AS SELECT id FROM gamma;'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE TEMP TABLE temp_x (id INTEGER);'); }).includes(CREATE)
    && mutated((a) => { addSql(a, 'CREATE VIRTUAL TABLE search_x USING fts5 (body);'); }).includes(CREATE));
check('schema-qualified DROP fails closed',
  mutated((a) => { addSql(a, 'DROP TABLE main.beta;'); }).includes(SHAPES));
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
check('a net CHECK on a pinned legacy table still fails the pinned set',
  mutated((a) => {
    addSql(a, "CREATE TABLE entries (id INTEGER, mood TEXT CHECK (mood IN ('calm')));");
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

console.log(`validate-schema-migration-checks: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
