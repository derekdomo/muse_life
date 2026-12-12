// Synthetic self-test for audit-column-order-safety.mjs. No real data.
import {
  auditColumnOrderSafety,
  scanPositionalSql,
} from './audit-column-order-safety.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

// alpha is deliberately reordered: the schema declares `score` beside
// `note`, but the migration ADDed it after `created_at`. beta keeps
// the migrated order. Both raw inserts name their columns, and the
// only SELECT * shapes are the two allowed forms.
const goodApp = () => ({
  app: 'synthetic-app',
  schemaText: [
    "export const a = sqliteTable('alpha', {",
    "  id: integer('id').primaryKey(),",
    "  note: text('note'),",
    "  score: real('score'),",
    "  createdAt: integer('created_at'),",
    '});',
    "export const b = sqliteTable('beta', {",
    "  id: integer('id').primaryKey(),",
    "  amount: real('amount'),",
    '});',
  ].join('\n'),
  sqlFiles: [
    {
      name: '0001_initial.sql',
      text: [
        'CREATE TABLE alpha (id integer, note text, created_at integer);',
        'CREATE TABLE beta (id integer, amount real);',
        '-- INSERT INTO alpha VALUES (1, 2, 3);',
        '/* SELECT * FROM alpha; */',
      ].join('\n'),
    },
    {
      name: '0002_score.sql',
      text: [
        'ALTER TABLE alpha ADD COLUMN score real;',
        'CREATE TABLE alpha_backup AS SELECT * FROM alpha;',
        'INSERT INTO beta (id, amount) SELECT id, amount FROM beta;',
        'DROP TABLE alpha_backup;',
      ].join('\n'),
    },
  ],
  sourceFiles: [{
    path: 'synthetic-app/server/src/actions.ts',
    text: [
      '// SELECT * FROM alpha would be positional; this comment is not code.',
      'const rows = await db.select().from(schema.alpha);',
      'await db.run(sql`',
      '  INSERT INTO beta (id, amount)',
      '  SELECT * FROM (${sql.join(valueSelects, sql` UNION ALL `)})',
      '  WHERE ${guard}',
      '`);',
      'await db.run(sql`INSERT OR IGNORE INTO alpha (id, note) VALUES (${id}, ${note})`);',
    ].join('\n'),
  }],
});
const mutated = (fn) => {
  const app = goodApp();
  fn(app);
  return auditColumnOrderSafety([app]).failures;
};
const addSource = (app, text) => {
  app.sourceFiles.push({ path: 'synthetic-app/server/src/extra.ts', text });
};

check('good synthetic case passes all checks',
  auditColumnOrderSafety([goodApp()]).failures.length === 0);
check('good synthetic case check count',
  auditColumnOrderSafety([goodApp()]).checks.length === 7);
check('empty app list fails',
  auditColumnOrderSafety([]).failures.includes('apps_discovered'));
check('reorder is inventoried with both orders, not failed', (() => {
  const [summary] = auditColumnOrderSafety([goodApp()]).summaries;
  return summary.sameOrderTableCount === 1
    && JSON.stringify(summary.reorderedTables) === JSON.stringify([{
      table: 'alpha',
      schemaOrder: ['id', 'note', 'score', 'created_at'],
      migrationOrder: ['id', 'note', 'created_at', 'score'],
    }]);
})());
check('schema column without a migration fails the set check',
  mutated((a) => { a.schemaText = a.schemaText.replace("note: text('note'),", "note: text('note'), extra: text('extra'),"); })
    .includes('synthetic-app:column_sets_equal'));
check('migration column the schema never declares fails the set check',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_extra.sql', text: 'ALTER TABLE beta ADD COLUMN surprise text;' });
  }).includes('synthetic-app:column_sets_equal'));
check('schema table missing from migrations fails',
  mutated((a) => {
    a.schemaText += "\nexport const g = sqliteTable('gamma', { id: integer('id') });";
  }).includes('synthetic-app:column_sets_equal'));
check('insert without a column list in source fails',
  mutated((a) => addSource(a, 'await db.run(sql`INSERT INTO alpha VALUES (${id})`);'))
    .includes('synthetic-app:every_insert_names_columns'));
check('insert without a column list in a migration fails',
  mutated((a) => {
    a.sqlFiles.push({ name: '0003_seed.sql', text: 'INSERT INTO beta VALUES (1, 2.5);' });
  }).includes('synthetic-app:every_insert_names_columns'));
check('REPLACE without a column list fails',
  mutated((a) => addSource(a, 'await db.run(sql`REPLACE INTO beta VALUES (${id}, ${v})`);'))
    .includes('synthetic-app:every_insert_names_columns'));
check('INSERT OR IGNORE without a column list fails',
  mutated((a) => addSource(a, 'await db.run(sql`INSERT OR IGNORE INTO beta VALUES (${id}, ${v})`);'))
    .includes('synthetic-app:every_insert_names_columns'));
check('named REPLACE passes',
  mutated((a) => addSource(a, 'await db.run(sql`REPLACE INTO beta (id, amount) VALUES (${id}, ${v})`);'))
    .length === 0);
check('direct SELECT * from a table fails',
  mutated((a) => addSource(a, 'const r = await db.all(sql`SELECT * FROM alpha`);'))
    .includes('synthetic-app:no_positional_select_star'));
check('qualified table.* fails',
  mutated((a) => addSource(a, 'const r = await db.all(sql`SELECT alpha.* FROM alpha`);'))
    .includes('synthetic-app:no_positional_select_star'));
check('named insert fed by SELECT * from a table still fails',
  mutated((a) => {
    a.sqlFiles.push({
      name: '0003_copy.sql',
      text: 'INSERT INTO beta (id, amount) SELECT * FROM beta;',
    });
  }).includes('synthetic-app:no_positional_select_star'));
check('joined value selects without a named insert before them fail',
  mutated((a) => addSource(a, 'const r = await db.all(sql`SELECT * FROM (${sql.join(parts, sql` UNION ALL `)})`);'))
    .includes('synthetic-app:no_positional_select_star'));
check('NATURAL JOIN fails',
  mutated((a) => addSource(a, 'const r = await db.all(sql`SELECT id FROM alpha NATURAL JOIN beta`);'))
    .includes('synthetic-app:no_natural_join'));
check('NATURAL LEFT JOIN fails',
  mutated((a) => addSource(a, 'const r = await db.all(sql`SELECT id FROM alpha NATURAL LEFT JOIN beta`);'))
    .includes('synthetic-app:no_natural_join'));
check('comments never count as positional SQL', (() => {
  const scan = scanPositionalSql({
    path: 'x.ts',
    kind: 'ts',
    text: '// INSERT INTO t VALUES (1); SELECT * FROM t; NATURAL JOIN\n/* SELECT * FROM t */\nconst ok = 1;',
  });
  return scan.inserts.length === 0 && scan.selectStars.length === 0
    && scan.naturalJoins.length === 0;
})());
check('allowed shapes are classified by name', (() => {
  const [summary] = auditColumnOrderSafety([goodApp()]).summaries;
  return JSON.stringify(summary.selectStars.map((s) => s.shape).sort())
    === JSON.stringify(['create-table-backup-copy', 'named-insert-over-joined-value-selects']);
})());
check('missing schema fails',
  mutated((a) => { a.schemaText = ''; })
    .includes('synthetic-app:schema_tables_present'));
check('missing migrations fail',
  mutated((a) => { a.sqlFiles = []; })
    .includes('synthetic-app:schema_tables_present'));

console.log(`validate-column-order-safety: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
