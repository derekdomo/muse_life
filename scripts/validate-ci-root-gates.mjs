#!/usr/bin/env node
// AUDIT-12 check that the CI handoff workflow still runs the
// repository-root gates and the nine-app regression, as gates rather than as
// decoration: on pull requests and pushes to main, read-only, with
// full history (the privacy gates classify commit identity from
// author/committer history), after checkout and Node setup, without
// --allow-failures or continue-on-error, on checkout/setup-node
// majors that declare the node24 action runtime (v5 or later; the
// v4 pair targeted the deprecated Node 20 and drew a forced-runtime
// warning on the 2026-12-12 hosted run), with setup-node's automatic
// package-manager cache off because this workflow installs nothing.
// This is a text check of one
// known workflow file, not a YAML parser and not proof that a hosted
// CI run passed; the hosted run is its own evidence.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function workflowFailures(text) {
  const failures = [];
  const lines = text.split('\n').map((line) => line.trim());
  const hasLine = (wanted) => lines.includes(wanted);
  const indexOf = (needle) => text.indexOf(needle);
  if (!/^ {2}pull_request:/m.test(text)) failures.push('pull_request trigger missing');
  if (!/^ {2}push:/m.test(text) || !hasLine('branches: [main]')) {
    failures.push('push to main trigger missing');
  }
  if (!hasLine('contents: read') || /contents:\s*write/.test(text)) {
    failures.push('permissions are not read-only contents');
  }
  if (!hasLine('fetch-depth: 0')) failures.push('checkout is not full history');
  if (indexOf('actions/checkout@') < 0) failures.push('checkout step missing');
  if (indexOf('actions/setup-node@') < 0) failures.push('node setup step missing');
  for (const action of ['actions/checkout', 'actions/setup-node']) {
    const pin = text.match(new RegExp(`${action.replace('/', '\\/')}@v(\\d+)\\b`));
    if (indexOf(`${action}@`) >= 0 && (!pin || Number(pin[1]) < 5)) {
      failures.push(`${action} is not on a node24 major (v5 or later)`);
    }
  }
  if (!hasLine('package-manager-cache: false')) {
    failures.push('setup-node automatic package-manager cache is not off');
  }
  if (!lines.some((line) => line.startsWith('run: node scripts/validate-handoff.mjs '))) {
    failures.push('handoff validation step missing');
  }
  if (!hasLine('run: node scripts/run-root-gates.mjs')) {
    failures.push('root gates step missing or not the exact ungated command');
  }
  if (!hasLine('run: node scripts/run-regression.mjs --apps house-hunting,weekly-finance,health-dashboard,workout-log,creation-compounding,family-compounding,learning-compounding,reading-compounding,time-compounding --timeout 30000 --allow-environment-blocked --blocked-baseline regression-evidence/ci-blocked-baseline.json')) {
    failures.push('app regression step missing or not the exact nine-app blocked-only command');
  }
  if (!hasLine("npm_config_offline: 'true'")) {
    failures.push('app regression does not run npm offline');
  }
  if (lines.some((line) => line.startsWith('run:') && line.includes('--allow-failures'))) {
    failures.push('a step allows failures');
  }
  if (/continue-on-error:\s*true/.test(text)) failures.push('a step continues on error');
  const gates = indexOf('node scripts/run-root-gates.mjs');
  if (gates >= 0 && (gates < indexOf('actions/checkout@') || gates < indexOf('actions/setup-node@'))) {
    failures.push('root gates run before checkout or node setup');
  }
  return failures;
}

function main() {
  let passed = 0;
  const check = (name, fn) => { fn(); passed += 1; console.log(`ok ${name}`); };
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const real = readFileSync(join(root, '.github/workflows/handoff-gate.yml'), 'utf8');

  check('the real workflow runs root gates as a gate', () => {
    assert.deepEqual(workflowFailures(real), []);
  });
  check('dropping the root gates step is caught', () => {
    const mutated = real.replace('run: node scripts/run-root-gates.mjs', 'run: echo skipped');
    assert.ok(workflowFailures(mutated).some((f) => f.includes('root gates step')));
  });
  check('allowing failures is caught twice over', () => {
    const mutated = real.replace(
      'run: node scripts/run-root-gates.mjs',
      'run: node scripts/run-root-gates.mjs --allow-failures',
    );
    const failures = workflowFailures(mutated);
    assert.ok(failures.some((f) => f.includes('root gates step')));
    assert.ok(failures.some((f) => f.includes('allows failures')));
  });
  check('continue-on-error is caught', () => {
    const mutated = real.replace(
      '- name: Run repository root gates',
      '- name: Run repository root gates\n        continue-on-error: true',
    );
    assert.ok(workflowFailures(mutated).some((f) => f.includes('continues on error')));
  });
  check('shallow checkout is caught', () => {
    assert.ok(workflowFailures(real.replace('fetch-depth: 0', 'fetch-depth: 1'))
      .some((f) => f.includes('full history')));
  });
  check('write permissions are caught', () => {
    assert.ok(workflowFailures(real.replace('contents: read', 'contents: write'))
      .some((f) => f.includes('read-only')));
  });
  check('losing the push or pull request trigger is caught', () => {
    assert.ok(workflowFailures(real.replace('branches: [main]', 'branches: [dev]'))
      .some((f) => f.includes('push to main')));
    assert.ok(workflowFailures(real.replace('  pull_request:', '  workflow_dispatch:'))
      .some((f) => f.includes('pull_request')));
  });
  check('going back to a Node 20 action major is caught', () => {
    assert.ok(workflowFailures(real.replace(/actions\/checkout@v\d+/, 'actions/checkout@v4'))
      .some((f) => f.includes('actions/checkout is not on a node24 major')));
    assert.ok(workflowFailures(real.replace(/actions\/setup-node@v\d+/, 'actions/setup-node@v4'))
      .some((f) => f.includes('actions/setup-node is not on a node24 major')));
    assert.ok(workflowFailures(real.replace(/actions\/checkout@v\d+/, 'actions/checkout@main'))
      .some((f) => f.includes('actions/checkout is not on a node24 major')));
  });
  check('turning the automatic package-manager cache back on is caught', () => {
    assert.ok(workflowFailures(real.replace('package-manager-cache: false', 'package-manager-cache: true'))
      .some((f) => f.includes('package-manager cache')));
    assert.ok(workflowFailures(real.replace(/.*package-manager-cache: false\n/, ''))
      .some((f) => f.includes('package-manager cache')));
  });
  check('dropping or narrowing the app regression step is caught', () => {
    assert.ok(workflowFailures(real.replace('node scripts/run-regression.mjs', 'echo skipped'))
      .some((f) => f.includes('app regression step')));
    assert.ok(workflowFailures(real.replace(',time-compounding', ''))
      .some((f) => f.includes('app regression step')));
    assert.ok(workflowFailures(real.replace('--allow-environment-blocked', '--allow-failures'))
      .some((f) => f.includes('allows failures')));
    assert.ok(workflowFailures(real.replace("npm_config_offline: 'true'", "npm_config_offline: 'false'"))
      .some((f) => f.includes('npm offline')));
    // Dropping the blocked baseline reopens silent blocked growth.
    assert.ok(workflowFailures(real.replace(
      ' --blocked-baseline regression-evidence/ci-blocked-baseline.json', ''))
      .some((f) => f.includes('app regression step')));
  });
  check('an empty workflow invents no passes', () => {
    assert.ok(workflowFailures('').length >= 6);
  });

  console.log(`validate-ci-root-gates: ${passed} passed, 0 failed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
