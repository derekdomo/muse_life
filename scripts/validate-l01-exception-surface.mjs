// Synthetic self-test for scripts/audit-l01-exception-surface.mjs.
// All input is constructed in this file; no stored or personal data.
import { auditExceptionSurface } from './audit-l01-exception-surface.mjs';

const expected = {
  app: {
    readPrivate: 'strict',
    saveCallback: 'sync',
    rewards: 'delegate-strict',
  },
  house: {
    getReport: 'public-owner-fields',
    refreshReport: 'scheduled',
    ingestResearch: 'callback',
  },
  ledger: {
    readLedger: 'strict',
    writeLedger: 'owner-mutation',
  },
};

const app = [
  'function isOwner(ctx) { return ctx.viewer?.isOwner === true; }',
  'function isOwnerOrSyncChannel(ctx) { return ctx.viewer == null || ctx.viewer.isOwner === true; }',
  'async function handleRewards(ctx) { if (!isOwner(ctx)) return { forbidden: true }; }',
  'export const Actions = {',
  '  readPrivate: defineAction({ async handler(ctx) { if (!isOwner(ctx)) return null; } }),',
  '  saveCallback: defineAction({ async handler(ctx) { if (!isOwnerOrSyncChannel(ctx)) return null; } }),',
  '  rewards: defineAction({ handler: handleRewards }),',
  '};',
].join('\n');

const house = [
  'function isOwner(ctx) { return ctx.viewer?.isOwner === true; }',
  'function isScheduledPlatformCall(ctx) { return !ctx.viewer && ctx.invocationId.startsWith("space-action-"); }',
  'function isTaskReturnCallback(ctx) { return !ctx.viewer && ctx.invocationId.startsWith("space-task-return-"); }',
  'export const Actions = {',
  '  getReport: defineAction({ async handler(ctx) { const owner = isOwner(ctx); if (owner) {} } }),',
  '  refreshReport: defineAction({ async handler(ctx) { if (!isOwner(ctx) && !isScheduledPlatformCall(ctx)) return null; } }),',
  '  ingestResearch: defineAction({ async handler(ctx) { if (!isOwner(ctx) && !isTaskReturnCallback(ctx)) return null; } }),',
  '};',
].join('\n');

const ledger = [
  'function isOwner(ctx) { return ctx.viewer?.isOwner === true; }',
  'function canMutate(ctx) { if (!isOwner(ctx)) return false; return true; }',
  'export const Actions = {',
  '  readLedger: defineAction({ async handler(ctx) { if (!isOwner(ctx)) return null; } }),',
  '  writeLedger: defineAction({ async handler(ctx) { if (!canMutate(ctx)) return null; } }),',
  '};',
].join('\n');

let passed = 0;
let failed = 0;
const check = (name, ok) => {
  if (ok) passed += 1; else { failed += 1; console.log(`FAIL: ${name}`); }
};
const run = (a = app, h = house, l = ledger) => auditExceptionSurface({ app: a, house: h, ledger: l }, expected);
const fails = (id, a, h, l) => run(a, h, l).failures.includes(id);

check('clean synthetic passes all', run().failures.length === 0);
check('exceptions listed per app',
  JSON.stringify(run().exceptions) === JSON.stringify({
    app: ['saveCallback:sync'],
    house: ['refreshReport:scheduled', 'ingestResearch:callback'],
    ledger: [],
  }));
check('strict moved to sync fails',
  fails('app_gate_classes', app.replace('readPrivate: defineAction({ async handler(ctx) { if (!isOwner(ctx))',
    'readPrivate: defineAction({ async handler(ctx) { if (!isOwnerOrSyncChannel(ctx))')));
check('dropped strict gate fails',
  fails('app_gate_classes', app.replace('if (!isOwner(ctx)) return null; } }),\n  saveCallback', 'return null; } }),\n  saveCallback')));
check('new unpinned action fails inventory',
  fails('app_inventory', `${app.slice(0, -2)}  extra: defineAction({ async handler(ctx) { if (!isOwner(ctx)) return null; } }),\n};`));
check('removed action fails inventory',
  fails('app_inventory', app.replace(/  rewards:.*\n/, '')));
check('unguarded delegate fails',
  fails('app_gate_classes', app.replace('async function handleRewards(ctx) { if (!isOwner(ctx)) return { forbidden: true }; }',
    'async function handleRewards(ctx) { return {}; }')));
check('weakened isOwner fails',
  fails('app_isowner_definition', app.replace('ctx.viewer?.isOwner === true; }',
    'ctx.viewer?.isOwner !== false; }')));
check('sync admitting any viewer fails',
  fails('app_sync_definition', app.replace('return ctx.viewer == null || ctx.viewer.isOwner === true;',
    'return true;')));
check('house channel without prefix fails',
  fails('house_channel_definitions', app, house.replace('ctx.invocationId.startsWith("space-action-")', 'true')));
check('public report losing owner fields gate fails',
  fails('house_gate_classes', app, house.replace('if (owner) {}', '')));
check('canMutate without owner check fails',
  fails('ledger_canmutate_definition', app, house,
    ledger.replace('function canMutate(ctx) { if (!isOwner(ctx)) return false; return true; }',
      'function canMutate(ctx) { return true; }')));
check('mutation dropping canMutate fails',
  fails('ledger_gate_classes', app, house,
    ledger.replace('if (!canMutate(ctx)) return null; ', '')));
check('mutation moved to sync channel fails',
  fails('ledger_gate_classes', app, house,
    ledger.replace('if (!canMutate(ctx))', 'if (!isOwnerOrSyncChannel(ctx))')));
check('missing source fails', auditExceptionSurface({}, expected).failures.length > 0);

console.log(`validate-l01-exception-surface: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
