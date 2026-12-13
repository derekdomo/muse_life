#!/usr/bin/env node
// Synthetic self-test for scripts/audit-regression-coverage.mjs pure
// helpers. No repository app data, sync, refresh, or mutation is used.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPS,
  FORMULA_REQUIREMENTS,
  discoverValidators,
  hasDirectNamedHandlerCall,
  mentionsAction,
  parseActions,
  setDifference,
} from './audit-regression-coverage.mjs';

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) passed += 1;
  else {
    failed += 1;
    console.log(`FAIL: ${name}`);
  }
}

const source = [
  'export const Actions = {',
  '  getDashboard: defineAction({}),',
  '  saveThing: defineAction({}),',
  '    nestedHelper: defineAction({}),',
  '  notAnAction: helper({}),',
  '};',
].join('\n');

check('parseActions keeps only top-level defineAction entries',
  JSON.stringify(parseActions(source)) === JSON.stringify(['getDashboard', 'saveThing']));
check('parseActions returns empty for no actions', parseActions('const x = 1;').length === 0);
check('mentionsAction finds a whole word', mentionsAction('call saveThing now', 'saveThing'));
check('mentionsAction rejects a longer identifier', !mentionsAction('saveThingLater', 'saveThing'));
check('direct handler accepts Actions namespace',
  hasDirectNamedHandlerCall('await Actions.saveThing.handler(ctx, {})', 'saveThing'));
check('direct handler accepts A alias',
  hasDirectNamedHandlerCall('await A.saveThing.handler(ctx, {})', 'saveThing'));
check('dynamic handler is not a direct named call',
  !hasDirectNamedHandlerCall('await Actions[name].handler(ctx, args)', 'saveThing'));
check('mention alone is not a direct handler call',
  !hasDirectNamedHandlerCall('// saveThing is covered elsewhere', 'saveThing'));
check('setDifference is sorted and deduplicated',
  JSON.stringify(setDifference(['b', 'a', 'b', 'c'], ['c'])) === JSON.stringify(['a', 'b']));
check('four apps configured', Object.keys(APPS).length === 4);
check('every app has identity markers',
  Object.values(APPS).every((app) => app.identityValidator && app.identityMarkers.length >= 3));
check('seven formula families configured', FORMULA_REQUIREMENTS.length === 7);
check('formula ids are unique',
  new Set(FORMULA_REQUIREMENTS.map((r) => r.id)).size === FORMULA_REQUIREMENTS.length);
check('every formula family has passing-marker evidence to check',
  FORMULA_REQUIREMENTS.every((r) => r.evidence.length > 0
    && r.evidence.every((e) => e.app && e.script && e.markers.length > 0)));

const discoveryRoot = mkdtempSync(join(tmpdir(), 'audit12-coverage-'));
try {
  mkdirSync(join(discoveryRoot, 'app'));
  for (const file of ['validate-b.ts', 'validate-a.mjs', 'validate-c.d.ts']) {
    writeFileSync(join(discoveryRoot, 'app', file), '');
  }
  check('coverage discovery includes TypeScript validators',
    JSON.stringify(discoverValidators(join(discoveryRoot, 'app')))
      === JSON.stringify(['validate-a.mjs', 'validate-b.ts']));
} finally {
  rmSync(discoveryRoot, { recursive: true, force: true });
}

console.log(`validate-regression-coverage: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
