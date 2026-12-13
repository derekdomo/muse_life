#!/usr/bin/env node
// AUDIT-12 self-test for scripts/run-regression.mjs.
// Synthetic fixtures only, created in a temp directory and removed after.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  blockedBaselineDrift,
  classify,
  declaredRunner,
  discoverValidators,
  failureLines,
  gateShouldFail,
  githubAnnotations,
  isValidatorScript,
  printedFailure,
  redact,
  runRegression,
} from './run-regression.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok ${name}`); };

check('declared runner reads header, defaults to node', () => {
  assert.equal(declaredRunner('// Run: bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('// Run: node validate-x.mjs\n'), 'node');
  assert.equal(declaredRunner('// L0 synthetic validation. Run: bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('//   bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('import { Database } from "bun:sqlite";\n'), 'bun');
  assert.equal(declaredRunner('console.log(1)\n'), 'node');
  // "Run with:" is the same declaration, on one line or split across two.
  assert.equal(declaredRunner('// Run with: bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('// clickable retry. Run with:  bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('// validation. Run with:\n//   bun validate-x.mjs\n'), 'bun');
  assert.equal(declaredRunner('// Run with: node validate-x.mjs\n'), 'node');
  // A long contiguous header still counts: real validators declare the
  // runner on line 31-40, past the old fixed 30-line window.
  assert.equal(
    declaredRunner('// header\n'.repeat(40) + '// Run with: bun validate-x.mjs\nimport "node:fs";\n'),
    'bun',
  );
  assert.equal(declaredRunner('#!/usr/bin/env node\n// Run: bun validate-x.mjs\n'), 'bun');
  // A Run line deep in the file is not a header declaration.
  assert.equal(declaredRunner('\n'.repeat(40) + '// Run: bun x.mjs\n'), 'node');
  assert.equal(declaredRunner('// header\nimport "node:fs";\n// Run with: bun x.mjs\n'), 'node');
  assert.equal(declaredRunner('// header\n\n// Run with: bun x.mjs\n'), 'node');
});

check('validator names include mjs and ts, not declarations or backups', () => {
  assert.equal(isValidatorScript('validate-house.mjs'), true);
  assert.equal(isValidatorScript('validate-house-ingest.ts'), true);
  assert.equal(isValidatorScript('validate-house.d.ts'), false);
  assert.equal(isValidatorScript('validate-house.ts.bak'), false);
  assert.equal(isValidatorScript('validate-house.tsx'), false);
  assert.equal(isValidatorScript('xvalidate-house.ts'), false);
  assert.equal(isValidatorScript('validate-.ts'), false);
  assert.equal(isValidatorScript('audit-house.ts'), false);
});

check('classification never counts blocked or timeout as pass', () => {
  assert.equal(classify({ status: 0, output: '' }).status, 'pass');
  assert.equal(classify({ status: 1, output: 'FAIL: x' }).status, 'fail');
  const blocked = classify({ status: 1, output: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@hatch/space-sdk'" });
  assert.equal(blocked.status, 'environment-blocked');
  assert.equal(blocked.reason, 'missing-package:@hatch/space-sdk');
  assert.equal(classify({ status: null, error: { code: 'ETIMEDOUT' }, output: '' }).status, 'timeout');
  const noRunner = classify({ status: null, error: { code: 'ENOENT' }, output: '', runner: 'bun' });
  assert.equal(noRunner.status, 'environment-blocked');
  assert.equal(noRunner.reason, 'missing-runner:bun');
  const noEsbuild = classify({ status: 2, output: 'esbuild 打包失败（需要 npx esbuild 可用）： offline' });
  assert.equal(noEsbuild.status, 'environment-blocked');
  assert.equal(noEsbuild.reason, 'missing-tool:esbuild');
  // A real assertion failure mentioning esbuild is still a failure.
  assert.equal(classify({ status: 1, output: 'FAIL: esbuild output wrong' }).status, 'fail');
  // Clean-clone game-settlement: its only failure line is the missing
  // harness dependencies, so it is blocked; any other failure line in
  // the same output keeps it a failure.
  const unresolvable = 'FAIL: handler harness (drizzle-orm / @libsql/client are not resolvable from this location)\n87 passed, 1 failed\n';
  const noDeps = classify({ status: 1, output: unresolvable });
  assert.equal(noDeps.status, 'environment-blocked');
  assert.equal(noDeps.reason, 'missing-packages:drizzle-orm+@libsql/client');
  assert.equal(classify({ status: 1, output: `FAIL: xp math wrong\n${unresolvable}` }).status, 'fail');
  assert.equal(classify({ status: 1, output: `✕ xp math wrong\n${unresolvable}` }).status, 'fail');
});

check('github annotations name only fails and timeouts, escaped', () => {
  const lines = githubAnnotations([
    { status: 'pass', app: 'a', script: 'validate-ok.mjs', exitCode: 0 },
    { status: 'environment-blocked', app: 'a', script: 'validate-b.mjs', exitCode: 1, reason: 'missing-runner:bun' },
    { status: 'fail', app: 'a', script: 'validate-f.mjs', exitCode: 1, failureLines: ['FAIL: 100% wrong\nsecond line'] },
    { status: 'timeout', app: 'a', script: 'validate-s.mjs', exitCode: null, summaryLine: 'last line' },
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '::error::fail a/validate-f.mjs exit=1: FAIL: 100%25 wrong%0Asecond line');
  assert.equal(lines[1], '::error::timeout a/validate-s.mjs exit=null: last line');
});

check('CI gate allows only blocked, never fail, timeout or empty', () => {
  const t = (o) => ({ total: 3, pass: 3, fail: 0, 'environment-blocked': 0, timeout: 0, ...o });
  assert.equal(gateShouldFail(t({})), false);
  assert.equal(gateShouldFail(t({ pass: 2, 'environment-blocked': 1 })), true);
  assert.equal(gateShouldFail(t({ pass: 2, 'environment-blocked': 1 }),
    { allowEnvironmentBlocked: true }), false);
  assert.equal(gateShouldFail(t({ pass: 2, fail: 1 }),
    { allowEnvironmentBlocked: true }), true);
  assert.equal(gateShouldFail(t({ pass: 2, timeout: 1 }),
    { allowEnvironmentBlocked: true }), true);
  assert.equal(gateShouldFail({ total: 0, pass: 0, fail: 0, 'environment-blocked': 0, timeout: 0 },
    { allowEnvironmentBlocked: true }), true);
  assert.equal(gateShouldFail(t({ pass: 0, fail: 3 }), { allowFailures: true }), false);
});

check('blocked baseline drift catches growth, shrink, reason change and loss', () => {
  const baseline = { blocked: [
    { app: 'a', script: 'validate-b.mjs', reason: 'missing-runner:bun' },
    { app: 'a', script: 'validate-c.mjs', reason: 'missing-package:zod' },
  ] };
  const exact = [
    { app: 'a', script: 'validate-ok.mjs', status: 'pass' },
    { app: 'a', script: 'validate-b.mjs', status: 'environment-blocked', reason: 'missing-runner:bun' },
    { app: 'a', script: 'validate-c.mjs', status: 'environment-blocked', reason: 'missing-package:zod' },
  ];
  assert.deepEqual(blockedBaselineDrift(exact, baseline), []);
  // A new validator silently becoming blocked is the core hole.
  assert.deepEqual(blockedBaselineDrift(
    [...exact, { app: 'a', script: 'validate-new.mjs', status: 'environment-blocked', reason: 'missing-package:x' }],
    baseline), ['unexpected-blocked a/validate-new.mjs (missing-package:x)']);
  // Baselined now passing, failing, changing reason, or vanishing all drift.
  assert.ok(blockedBaselineDrift(exact.map(x => x.script === 'validate-b.mjs' ? { ...x, status: 'pass' } : x), baseline)
    .includes('baselined-blocked-now-pass a/validate-b.mjs'));
  assert.ok(blockedBaselineDrift(exact.map(x => x.script === 'validate-b.mjs' ? { ...x, status: 'fail' } : x), baseline)
    .includes('baselined-blocked-now-fail a/validate-b.mjs'));
  assert.ok(blockedBaselineDrift(exact.map(x => x.script === 'validate-c.mjs' ? { ...x, reason: 'missing-package:other' } : x), baseline)
    .some(d => d.startsWith('blocked-reason-changed a/validate-c.mjs')));
  assert.ok(blockedBaselineDrift(exact.filter(x => x.script !== 'validate-c.mjs'), baseline)
    .includes('baselined-blocked-missing a/validate-c.mjs'));
  assert.ok(blockedBaselineDrift(exact, { blocked: [...baseline.blocked, baseline.blocked[0]] })
    .includes('duplicate-baseline-entry a/validate-b.mjs'));
  assert.deepEqual(blockedBaselineDrift([], { blocked: [] }), []);
});

check('paths are redacted from kept lines', () => {
  assert.equal(redact('/repo/a /home/someone/b', '/repo'), '<repo>/a <home>/b');
  assert.deepEqual(failureLines('ok\nFAIL: /repo/x broke\nnoise', '/repo'), ['FAIL: <repo>/x broke']);
});

check('printed failure formats are detected by kind', () => {
  assert.equal(printedFailure('PASS one\nFAIL: synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('FAIL (2):\n- synthetic\n').kind, 'fail-line');
  // ✕/✗ are non-word characters; a trailing \b never matched them.
  assert.equal(printedFailure('✕ synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('✗ synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('not ok synthetic\n').kind, 'fail-line');
  assert.equal(printedFailure('L2.2 VALIDATION FAILED (1 real, 0 mutant)\n').kind, 'failed-summary');
  assert.equal(printedFailure('3 CHECK(S) FAILED\n').kind, 'failed-summary');
  assert.equal(printedFailure('real source: FAILURES:\n  - synthetic\n').kind, 'failed-summary');
  assert.equal(printedFailure('FAILURES:\n').kind, 'failed-summary');
  assert.equal(printedFailure('M1 synthetic: DID NOT FLIP\n').kind, 'failed-summary');
  assert.equal(printedFailure('x: 41 passed, 1 failed\n').kind, 'nonzero-failure-count');
  assert.equal(printedFailure('x: 1 failures\n').kind, 'nonzero-failure-count');
  assert.equal(printedFailure('x: 1/2 passed\n').kind, 'partial-pass-summary');
  assert.equal(printedFailure('x: 1/2 checks passed\n').kind, 'partial-pass-summary');
  assert.equal(
    printedFailure('x: 9/10 handler checks passed, 3/3 mutants flipped\n').kind,
    'partial-pass-summary',
  );
  assert.equal(
    printedFailure('x: 10/10 handler checks passed, 2/3 mutants flipped\n').kind,
    'partial-pass-summary',
  );
  // Mutation inner FAIL lines are expected only with their PASS flips
  // line in the same output; alone, or for another mutation, they fail.
  assert.equal(printedFailure('FAIL: mutation M1 x: lb library\n').kind, 'fail-line');
  assert.equal(printedFailure(
    'FAIL: mutation M1 x: lb library\nPASS: mutation M2 y flips results (1 assertion(s) flipped)\n',
  ).kind, 'fail-line');
  assert.equal(printedFailure('FAIL: mutation M1 x: anchor present\n').kind, 'fail-line');
  assert.equal(printedFailure(
    'FAIL: mutation M1 x flips results (0 assertion(s) flipped)\n',
  ).kind, 'fail-line');
});

check('clean summaries and failure-state check names are not failures', () => {
  assert.equal(printedFailure('ok a\nx: 6 passed, 0 failed\n'), null);
  assert.equal(printedFailure('x: 55/55 checks passed, 0 failures\n'), null);
  assert.equal(printedFailure('x: 10/10 handler checks passed, 3/3 mutants flipped\n'), null);
  assert.equal(printedFailure('L2.2 VALIDATION PASSED (8 mutants flipped)\n'), null);
  assert.equal(printedFailure('ALL CHECKS PASSED\n'), null);
  assert.equal(printedFailure('real source: all checks pass\n'), null);
  assert.equal(printedFailure('ok - states still worded: ✓ 同步成功 / ✕ 同步失败，可重试\n'), null);
  assert.equal(printedFailure('PASS errors ✕, anomalies ⚠\n'), null);
  assert.equal(printedFailure('ok CLI fails when an audit has no validator\n'), null);
  assert.equal(printedFailure(
    'FAIL: mutation M1 x: lb library\n'
    + 'PASS: mutation M1 x flips results (7 assertion(s) flipped)\n'
    + '27 passed, 0 failed\n',
  ), null);
  assert.equal(printedFailure(''), null);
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
  mkdirSync(join(root, 'discovery'));
  for (const file of [
    'validate-b.ts',
    'validate-a.mjs',
    'validate-c.d.ts',
    'validate-d.ts.bak',
    'helper.ts',
  ]) writeFileSync(join(root, 'discovery', file), '');
  mkdirSync(join(root, 'discovery/validate-directory.ts'));
  check('discovery is sorted and shared by regression and coverage', () => {
    assert.deepEqual(discoverValidators(join(root, 'discovery')),
      ['validate-a.mjs', 'validate-b.ts']);
    assert.deepEqual(discoverValidators(join(root, 'missing')), []);
  });

  const m = runRegression({ root, apps: ['demo'], timeoutMs: 10000 });
  check('end-to-end: discovers validators and classifies each', () => {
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
  mkdirSync(join(root, 'liar'));
  writeFileSync(join(root, 'liar/validate-clean.mjs'),
    "console.log('ok - ✕ 同步失败 state is worded');\nconsole.log('validate-clean: 2 passed, 0 failed');\n");
  writeFileSync(join(root, 'liar/validate-count.mjs'),
    "console.log('validate-count: 1 passed, 2 failed');\n");
  writeFileSync(join(root, 'liar/validate-line.mjs'),
    "console.log('✕ synthetic hidden');\n");
  writeFileSync(join(root, 'liar/validate-summary.mjs'),
    "console.log('L2.2 VALIDATION FAILED (1 real, 0 mutant)');\n");
  writeFileSync(join(root, 'liar/validate-ratio.mjs'),
    "console.log('x: 10/10 handler checks passed, 2/3 mutants flipped');\n");
  writeFileSync(join(root, 'liar/validate-blocked.mjs'),
    "console.log('x: 1 passed, 1 failed');\nawait import('audit12-definitely-missing-package');\n");
  const liar = runRegression({ root, apps: ['liar'], timeoutMs: 10000 });
  check('end-to-end: exit zero printed failures are fails, blocked stays blocked', () => {
    assert.deepEqual(liar.totals,
      { total: 6, pass: 1, fail: 4, 'environment-blocked': 1, timeout: 0 });
    const by = Object.fromEntries(liar.results.map(r => [r.script, r]));
    assert.equal(by['validate-clean.mjs'].status, 'pass');
    for (const [script, kind] of [
      ['validate-count.mjs', 'nonzero-failure-count'],
      ['validate-line.mjs', 'fail-line'],
      ['validate-summary.mjs', 'failed-summary'],
      ['validate-ratio.mjs', 'partial-pass-summary'],
    ]) {
      assert.equal(by[script].status, 'fail', script);
      assert.equal(by[script].exitCode, 0, script);
      assert.equal(by[script].reason, `printed-failure-despite-exit-0:${kind}`, script);
      assert.ok(by[script].failureLines.length >= 1, script);
    }
    assert.equal(by['validate-blocked.mjs'].status, 'environment-blocked');
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`validate-regression-runner: ${passed} passed, 0 failed`);
