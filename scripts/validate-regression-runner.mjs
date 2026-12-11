#!/usr/bin/env node
// AUDIT-12 self-test for scripts/run-regression.mjs.
// Synthetic fixtures only, created in a temp directory and removed after.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, declaredRunner, failureLines, redact, runRegression } from './run-regression.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok ${name}`); };

check('declared runner reads header, defaults to node', () => {
  assert.equal(declaredRunner('// Run: bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('// Run: node validate-x.mjs\n'), 'node');
  assert.equal(declaredRunner('// L0 synthetic validation. Run: bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('//   bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('import { Database } from "bun:sqlite";\n'), 'bun');
  assert.equal(declaredRunner('console.log(1)\n'), 'node');
  // A Run line deep in the file is not a header declaration.
  assert.equal(declaredRunner('\n'.repeat(40) + '// Run: bun x.mjs\n'), 'node');
});

check('classification never counts blocked or timeout as pass', () => {
  assert.equal(classify({ status: 0, output: '' }).status, 'pass');
  assert.equal(classify({ status: 1, output: 'FAIL: x' }).status, 'fail');
  const blocked = classify({ status: 1, output: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@hatch/space-sdk'" });
  assert.equal(blocked.status, 'environment-blocked');
  assert.equal(blocked.reason, 'missing-package:@hatch/space-sdk');
  assert.equal(classify({ status: null, error: { code: 'ETIMEDOUT' }, output: '' }).status, 'timeout');
});

check('paths are redacted from kept lines', () => {
  assert.equal(redact('/repo/a /home/someone/b', '/repo'), '<repo>/a <home>/b');
  assert.deepEqual(failureLines('ok\nFAIL: /repo/x broke\nnoise', '/repo'), ['FAIL: <repo>/x broke']);
});

const root = mkdtempSync(join(tmpdir(), 'audit12-'));
try {
  mkdirSync(join(root, 'demo'));
  mkdirSync(join(root, 'slow'));
  writeFileSync(join(root, 'demo/validate-pass.mjs'), "console.log('demo: 3 passed, 0 failed');\n");
  writeFileSync(join(root, 'demo/validate-fail.mjs'), "console.log('FAIL: synthetic counterexample'); process.exit(1);\n");
  writeFileSync(join(root, 'demo/validate-missing.mjs'), "import 'audit12-definitely-missing-package';\n");
  writeFileSync(join(root, 'demo/not-a-validator.mjs'), "process.exit(1);\n");
  writeFileSync(join(root, 'slow/validate-slow.mjs'), "setTimeout(() => {}, 5000);\n");

  const m = runRegression({ root, apps: ['demo'], timeoutMs: 10000 });
  check('end-to-end: discovers only validate-*.mjs and classifies each', () => {
    assert.deepEqual(m.totals, { total: 3, pass: 1, fail: 1, 'environment-blocked': 1, timeout: 0 });
    assert.equal(m.byApp.demo.total, 3);
    const fail = m.results.find(r => r.script === 'validate-fail.mjs');
    assert.deepEqual(fail.failureLines, ['FAIL: synthetic counterexample']);
    assert.match(fail.outputSha256, /^[0-9a-f]{64}$/);
    assert.equal(m.results.find(r => r.script === 'validate-pass.mjs').summaryLine, 'demo: 3 passed, 0 failed');
    assert.equal(m.git.head, null); // temp dir is not a repo; reported, not invented
  });

  const slow = runRegression({ root, apps: ['slow'], timeoutMs: 300 });
  check('end-to-end: a hanging validator is a timeout, not a hang', () => {
    assert.equal(slow.totals.timeout, 1);
    assert.equal(slow.totals.pass, 0);
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`validate-regression-runner: ${passed} passed, 0 failed`);
