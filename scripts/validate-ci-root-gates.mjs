#!/usr/bin/env node
// AUDIT-12 check that the CI handoff workflow still runs the
// repository-root gates, and runs them as a gate rather than as
// decoration: on pull requests and pushes to main, read-only, with
// full history (the privacy gates classify commit identity from
// author/committer history), after checkout and Node setup, without
// --allow-failures or continue-on-error. This is a text check of one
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
  if (!lines.some((line) => line.startsWith('run: node scripts/validate-handoff.mjs '))) {
    failures.push('handoff validation step missing');
  }
  if (!hasLine('run: node scripts/run-root-gates.mjs')) {
    failures.push('root gates step missing or not the exact ungated command');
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
  check('an empty workflow invents no passes', () => {
    assert.ok(workflowFailures('').length >= 6);
  });

  console.log(`validate-ci-root-gates: ${passed} passed, 0 failed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
