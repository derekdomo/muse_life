#!/usr/bin/env node
// AUDIT-12 self-test for scripts/run-root-gates.mjs.
// Synthetic fixtures only, created in temp directories and removed after.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planGates, printedFailure, runRootGates } from './run-root-gates.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok ${name}`); };

check('plan excludes the two input-bound scripts with reasons and pairs audits', () => {
  const plan = planGates([
    'audit-a.mjs', 'validate-a.mjs',
    'audit-regression-coverage.mjs', 'validate-regression-coverage.mjs',
    'validate-handoff.mjs', 'validate-extra.mjs', 'audit-orphan.mjs',
    'run-regression.mjs', 'run-root-gates.mjs', 'notes.txt', 'audit-a.mjs',
  ]);
  assert.deepEqual(plan.audits, ['audit-a.mjs', 'audit-orphan.mjs']);
  assert.deepEqual(plan.validators,
    ['validate-a.mjs', 'validate-extra.mjs', 'validate-regression-coverage.mjs']);
  assert.deepEqual(plan.excluded.map((e) => e.script),
    ['audit-regression-coverage.mjs', 'validate-handoff.mjs']);
  assert.ok(plan.excluded.every((e) => e.reason.length > 0));
  assert.deepEqual(plan.auditsMissingValidator, ['audit-orphan.mjs']);
  assert.deepEqual(plan.validatorsWithoutAudit, ['validate-extra.mjs']);
});

check('plan of an empty scripts directory is empty, not invented', () => {
  const plan = planGates([]);
  assert.deepEqual(plan, {
    audits: [], validators: [], excluded: [],
    auditsMissingValidator: [], validatorsWithoutAudit: [],
  });
});

function fixtureRoot(files) {
  const root = mkdtempSync(join(tmpdir(), 'audit12-root-gates-'));
  mkdirSync(join(root, 'scripts'));
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(join(root, 'scripts', name), source);
  }
  return root;
}

const root = fixtureRoot({
  'validate-a.mjs': "console.log('ok one');\nconsole.log('validate-a: 1 passed, 0 failed');\n",
  'audit-a.mjs': "console.log(`audit-a: 2/2 checks passed ${process.argv.slice(2).join(' ')}`);\nconsole.log('detail line');\n",
  'validate-bad.mjs': "console.log('validate-bad: 1 passed, 0 failed');\n",
  'audit-bad.mjs': "console.log('audit-bad: 0/1 checks passed');\nconsole.log('FAIL synthetic counterexample');\nprocess.exit(1);\n",
  'validate-regression-coverage.mjs': "console.log('validate-regression-coverage: 1/1 passed');\n",
  // Both excluded scripts would fail if run; exclusion must mean not run.
  'audit-regression-coverage.mjs': 'process.exit(1);\n',
  'validate-handoff.mjs': 'process.exit(1);\n',
});
try {
  const m = runRootGates({ root, runLabel: 'synthetic label', timeoutMs: 10000 });
  check('end-to-end: validators then audits, excluded not run, failure kept', () => {
    assert.deepEqual(m.results.map((r) => r.script), [
      'validate-a.mjs', 'validate-bad.mjs', 'validate-regression-coverage.mjs',
      'audit-a.mjs', 'audit-bad.mjs',
    ]);
    assert.deepEqual(m.totals,
      { total: 5, pass: 4, fail: 1, 'environment-blocked': 0, timeout: 0 });
    assert.equal(m.byKind.validator.pass, 3);
    assert.equal(m.byKind.audit.fail, 1);
    assert.equal(m.excluded.length, 2);
    assert.deepEqual(m.auditsMissingValidator, []);
    const bad = m.results.find((r) => r.script === 'audit-bad.mjs');
    assert.deepEqual(bad.failureLines, ['FAIL synthetic counterexample']);
    assert.match(bad.outputSha256, /^[0-9a-f]{64}$/);
    assert.equal(m.git.head, null); // temp dir is not a repo; reported, not invented
  });
  check('summary line is last for validators, first for audits, label passed', () => {
    assert.equal(m.results.find((r) => r.script === 'validate-a.mjs').summaryLine,
      'validate-a: 1 passed, 0 failed');
    assert.equal(m.results.find((r) => r.script === 'audit-a.mjs').summaryLine,
      'audit-a: 2/2 checks passed --run-label synthetic label');
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

const slow = fixtureRoot({ 'validate-slow.mjs': 'setTimeout(() => {}, 5000);\n' });
try {
  check('a hanging gate is a timeout, not a hang or a pass', () => {
    const m = runRootGates({ root: slow, timeoutMs: 300 });
    assert.equal(m.totals.timeout, 1);
    assert.equal(m.totals.pass, 0);
  });
} finally {
  rmSync(slow, { recursive: true, force: true });
}

const orphan = fixtureRoot({
  'audit-orphan.mjs': "console.log('audit-orphan: 1/1 checks passed');\n",
});
try {
  check('CLI fails when an audit has no validator, even if the audit passes', () => {
    const runner = fileURLToPath(new URL('./run-root-gates.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [runner, '--root', orphan], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /missing-validator scripts\/audit-orphan\.mjs/);
    const allowed = spawnSync(process.execPath,
      [runner, '--root', orphan, '--allow-failures'], { encoding: 'utf8' });
    assert.equal(allowed.status, 0);
  });
} finally {
  rmSync(orphan, { recursive: true, force: true });
}

check('printed failure formats are detected by kind', () => {
  assert.equal(printedFailure('ok one\nFAIL synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('not ok synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('x: 3 passed, 2 failed\n').kind, 'nonzero-failure-count');
  assert.equal(printedFailure('x: 1 failures\n').kind, 'nonzero-failure-count');
  assert.equal(printedFailure('x: 1/2 checks passed\n').kind, 'partial-pass-summary');
  assert.equal(printedFailure('x: 0/2 passed\n').kind, 'partial-pass-summary');
  // Shared with run-regression.mjs: symbol lines (a trailing \b never
  // matched ✕/✗) and app failed summaries judge the same way here.
  assert.equal(printedFailure('✕ synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('L2.2 VALIDATION FAILED (1 real, 0 mutant)\n').kind, 'failed-summary');
});

check('clean zero counts and full summaries are not failures', () => {
  assert.equal(printedFailure('ok a\nx: 6 passed, 0 failed\n'), null);
  assert.equal(printedFailure('x: 55/55 checks passed, 0 failures, 9 apps\n'), null);
  assert.equal(printedFailure('x: 14/14 passed\n'), null);
  assert.equal(printedFailure('ok CLI fails when an audit has no validator\n'), null);
  assert.equal(printedFailure('ok - ✕ 同步失败 state is worded\n'), null);
  assert.equal(printedFailure(''), null);
});

const liar = fixtureRoot({
  'validate-clean.mjs': "console.log('validate-clean: 2 passed, 0 failed');\n",
  'validate-count.mjs': "console.log('validate-count: 1 passed, 2 failed');\n",
  'audit-line.mjs': "console.log('audit-line: done');\nconsole.log('FAIL synthetic hidden');\n",
  'validate-line.mjs': "console.log('validate-line: 1 passed, 0 failed');\n",
  'audit-ratio.mjs': "console.log('audit-ratio: 1/2 checks passed');\n",
  'validate-ratio.mjs': "console.log('validate-ratio: 1 passed, 0 failed');\n",
});
try {
  check('exit zero gates printing failures are fails, clean gate still passes', () => {
    const m = runRootGates({ root: liar, timeoutMs: 10000 });
    const by = Object.fromEntries(m.results.map((r) => [r.script, r]));
    assert.equal(by['validate-clean.mjs'].status, 'pass');
    for (const [script, kind] of [
      ['validate-count.mjs', 'nonzero-failure-count'],
      ['audit-line.mjs', 'fail-line'],
      ['audit-ratio.mjs', 'partial-pass-summary'],
    ]) {
      assert.equal(by[script].status, 'fail', script);
      assert.equal(by[script].exitCode, 0, script);
      assert.equal(by[script].reason, `printed-failure-despite-exit-0:${kind}`, script);
      assert.ok(by[script].failureLines.length >= 1, script);
    }
    assert.equal(m.totals.fail, 3);
  });
} finally {
  rmSync(liar, { recursive: true, force: true });
}

console.log(`validate-root-gates-runner: ${passed} passed, 0 failed`);
