// Synthetic self-test for audit-l04-health-init.mjs. No real data.
import { auditHealthInit, extractActionBlock } from './audit-l04-health-init.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

const goodActions = [
  '  initializeSnapshot: defineAction({',
  '    async handler(ctx) {',
  '      if (!isOwner(ctx)) return { ok: false, forbidden: true };',
  '      return { ok: true, forbidden: false };',
  '    },',
  '  }),',
  '  other: defineAction({ async handler(ctx) { return ctx.db; } }),',
].join('\n');
const good = {
  actionsText: goodActions,
  productionFiles: [{ file: 'health-dashboard/server/src/a.ts', text: "import { x } from './b';" }],
  migrations: [
    { file: '0001.sql', text: 'CREATE TABLE t (id integer);' },
    { file: '0002.sql', text: 'INSERT INTO u (id) SELECT id FROM t;' },
  ],
};

check('block extracted without neighbouring action',
  extractActionBlock(goodActions, 'initializeSnapshot') !== null
  && !extractActionBlock(goodActions, 'initializeSnapshot').includes('other:'));
check('missing block returns null', extractActionBlock(goodActions, 'nope') === null);
check('good synthetic case passes all checks', auditHealthInit(good).failures.length === 0);
check('copy insert classified', auditHealthInit(good).insertStatements[0].shape === 'copy_select');

const writes = { ...good, actionsText: goodActions.replace(
  'return { ok: true, forbidden: false };',
  'await ctx.db.insert(t).values({}); return { ok: true, forbidden: false };') };
check('database write in init fails', auditHealthInit(writes).failures.includes('initialize_zero_write'));

const ungated = { ...good, actionsText: goodActions.replace('if (!isOwner(ctx))', 'if (false)') };
check('missing owner gate fails', auditHealthInit(ungated).failures.includes('initialize_owner_gated'));

const fixture = { ...good, productionFiles: [
  { file: 'health-dashboard/server/src/a.ts', text: "import { f } from './fixture-data';" }] };
check('fixture import fails', auditHealthInit(fixture).failures.includes('production_no_fixture_imports'));

const validatorImport = { ...good, productionFiles: [
  { file: 'health-dashboard/client/src/a.tsx', text: "import x from '../../validate-x.mjs';" }] };
check('validator import fails',
  auditHealthInit(validatorImport).failures.includes('production_no_fixture_imports'));

const literal = { ...good, migrations: [
  { file: '0003.sql', text: 'INSERT INTO t (id) VALUES (1);' }] };
check('literal migration row fails', auditHealthInit(literal).failures.includes('migrations_no_literal_rows'));

const missing = { ...good, actionsText: 'export const actions = {};' };
check('missing init action fails', auditHealthInit(missing).failures.includes('initialize_snapshot_present'));

console.log(`validate-l04-health-init: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
