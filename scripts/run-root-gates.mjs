#!/usr/bin/env node
// AUDIT-12 root gate runner.
//
// scripts/run-regression.mjs discovers the app directories'
// validate-*.mjs scripts. The repository-root gates in scripts/ -- the
// audit-*.mjs repository checks and their validate-*.mjs self-tests and
// source checks -- were each run in the round that added them, with no
// single command that reruns them together, so a later change could
// break an earlier gate unnoticed. This runner discovers both kinds,
// runs the validators first and then the audits (audits receive
// --run-label when one is given), and writes a JSON manifest tied to
// the git HEAD and working-tree state it ran against.
//
// Two scripts are excluded explicitly, with the reason recorded in the
// manifest rather than silently skipped: audit-regression-coverage.mjs
// needs an app regression manifest as --evidence, and
// validate-handoff.mjs checks a commit range and is run by the CI
// handoff gate. An audit with no same-suffix validator is reported and
// fails the run, so a new gate cannot land without its self-test.
//
// Results use run-regression.mjs classification, with one tightening:
// a gate that exits 0 but prints a known failure format (a FAIL line,
// a non-zero failed/failures count, or fewer passed than total in an
// "x/y passed" summary) is a fail, not a pass. Environment-blocked
// and timeout are never passes, and failure lines plus an output hash
// are kept with local absolute paths redacted.
//
// Usage:
//   node scripts/run-root-gates.mjs \
//     --run-label "2026-12-12 08:55 PST (America/Los_Angeles)" \
//     --out regression-evidence/<root-gates>.json \
//     [--timeout 30000] [--allow-failures] [--root <dir>]
// Without --allow-failures the process exits 1 when any gate is not a
// pass or any audit is missing its validator.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, failureLines, redact } from './run-regression.mjs';

export const EXCLUDED_GATES = {
  'audit-regression-coverage.mjs':
    'requires --evidence <app regression manifest>; run it after scripts/run-regression.mjs',
  'validate-handoff.mjs':
    'checks a commit range (base/head arguments); the CI handoff gate runs it',
};

export function planGates(fileNames) {
  const files = [...new Set(fileNames)].filter((f) => f.endsWith('.mjs')).sort();
  const auditsAll = files.filter((f) => /^audit-.+\.mjs$/.test(f));
  const validatorsAll = files.filter((f) => /^validate-.+\.mjs$/.test(f));
  const excluded = files
    .filter((f) => f in EXCLUDED_GATES)
    .map((script) => ({ script, reason: EXCLUDED_GATES[script] }));
  const audits = auditsAll.filter((f) => !(f in EXCLUDED_GATES));
  const validators = validatorsAll.filter((f) => !(f in EXCLUDED_GATES));
  const validatorSet = new Set(validatorsAll);
  const auditsMissingValidator = auditsAll
    .filter((a) => !validatorSet.has(`validate-${a.slice('audit-'.length)}`));
  const auditSuffixes = new Set(auditsAll.map((a) => a.slice('audit-'.length)));
  const validatorsWithoutAudit = validators
    .filter((v) => !auditSuffixes.has(v.slice('validate-'.length)));
  return { audits, validators, excluded, auditsMissingValidator, validatorsWithoutAudit };
}

// Known printed-failure formats in this repository's gates. Returns
// { kind, line } for the first offending line, or null. Zero counts
// ("0 failed", "0 failures") and full "x/x passed" summaries are clean.
export function printedFailure(output) {
  for (const raw of output.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(FAIL|✕|✗|not ok)\b/.test(line)) return { kind: 'fail-line', line };
    if (/\b[1-9]\d*\s+(?:failed|failures)\b/.test(line)) {
      return { kind: 'nonzero-failure-count', line };
    }
    const ratio = line.match(/\b(\d+)\s*\/\s*(\d+)\s+(?:checks\s+)?passed\b/);
    if (ratio && Number(ratio[1]) < Number(ratio[2])) {
      return { kind: 'partial-pass-summary', line };
    }
  }
  return null;
}

function gitInfo(root) {
  const run = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  const head = run('rev-parse', 'HEAD');
  if (head.status !== 0) return { head: null, dirtyFiles: null };
  const st = run('status', '--porcelain');
  return {
    head: head.stdout.trim(),
    dirtyFiles: st.status === 0 ? st.stdout.split('\n').filter(Boolean) : null,
  };
}

export function runRootGates({ root, runLabel = null, timeoutMs = 30000 }) {
  const scriptsDir = join(root, 'scripts');
  const plan = planGates(existsSync(scriptsDir) ? readdirSync(scriptsDir) : []);
  const jobs = [
    ...plan.validators.map((script) => ({ kind: 'validator', script })),
    ...plan.audits.map((script) => ({ kind: 'audit', script })),
  ];
  const results = jobs.map(({ kind, script }) => {
    const rel = `scripts/${script}`;
    const args = kind === 'audit' && runLabel ? [rel, '--run-label', runLabel] : [rel];
    const started = Date.now();
    const r = spawnSync(process.execPath, args, {
      cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024,
    });
    const output = `${r.stdout || ''}${r.stderr || ''}`;
    let verdict = classify({ status: r.status, signal: r.signal, error: r.error, output });
    let printed = null;
    if (verdict.status === 'pass') {
      printed = printedFailure(output);
      if (printed) {
        verdict = { status: 'fail', reason: `printed-failure-despite-exit-0:${printed.kind}` };
      }
    }
    const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
    // Audits print their summary first (failures follow); validators
    // print theirs last (per-check lines precede it).
    const summary = lines.length
      ? (kind === 'audit' ? lines[0] : lines[lines.length - 1])
      : null;
    return {
      kind, script,
      status: verdict.status,
      ...(verdict.reason ? { reason: verdict.reason } : {}),
      exitCode: r.status,
      durationMs: Date.now() - started,
      outputSha256: createHash('sha256').update(output).digest('hex'),
      summaryLine: summary ? redact(summary, root).slice(0, 500) : null,
      ...(verdict.status !== 'pass'
        ? {
          failureLines: [...new Set([
            ...failureLines(output, root),
            ...(printed ? [redact(printed.line, root).slice(0, 240)] : []),
          ])],
        }
        : {}),
    };
  });
  const blank = () => ({ total: 0, pass: 0, fail: 0, 'environment-blocked': 0, timeout: 0 });
  const totals = blank();
  const byKind = { validator: blank(), audit: blank() };
  for (const r of results) {
    totals.total += 1;
    totals[r.status] += 1;
    byKind[r.kind].total += 1;
    byKind[r.kind][r.status] += 1;
  }
  return {
    item: 'AUDIT-12',
    scope: 'repository-root scripts/ gates: validate-*.mjs self-tests and source checks, then audit-*.mjs repository checks, in one run',
    runLabel,
    generatedAt: new Date().toISOString(),
    git: gitInfo(root),
    timeoutMs,
    excluded: plan.excluded,
    auditsMissingValidator: plan.auditsMissingValidator,
    validatorsWithoutAudit: plan.validatorsWithoutAudit,
    totals, byKind, results,
    limitations: [
      'Root scripts/ gates only. App validators stay with scripts/run-regression.mjs, and the two excluded scripts need their own inputs (see excluded).',
      'Each gate keeps its own scope and limitations; this manifest records exit status, summary line and output hash, not the gate full evidence. A gate that exits 0 but prints a known failure format (FAIL line, non-zero failed/failures count, partial x/y passed summary) is recorded as a fail; a failure printed in an unknown wording would still be recorded as a pass.',
      'Git head and dirty files are the state at run time; gates that read tracked files do not see untracked files.',
      'Does not prove a live artifact copy matches the repository. Not PM acceptance and not owner runtime evidence.',
    ],
  };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(opt('--root') || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const timeoutMs = Number(opt('--timeout') || 30000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    console.error('--timeout must be a positive number of milliseconds');
    process.exit(2);
  }
  const manifest = runRootGates({ root, runLabel: opt('--run-label') || null, timeoutMs });
  const out = opt('--out');
  if (out) {
    const path = resolve(root, out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const { totals, byKind } = manifest;
  console.log(
    `run-root-gates: ${totals.pass}/${totals.total} passed `
    + `(validators ${byKind.validator.pass}/${byKind.validator.total}, `
    + `audits ${byKind.audit.pass}/${byKind.audit.total}), `
    + `${manifest.auditsMissingValidator.length} audits missing a validator, `
    + `${manifest.excluded.length} excluded with reasons`,
  );
  for (const r of manifest.results.filter((x) => x.status !== 'pass')) {
    console.log(`${r.status} scripts/${r.script}${r.reason ? ` (${r.reason})` : ''}`);
  }
  for (const script of manifest.auditsMissingValidator) {
    console.log(`missing-validator scripts/${script}`);
  }
  const bad = totals.pass !== totals.total || manifest.auditsMissingValidator.length > 0;
  if (bad && !args.includes('--allow-failures')) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
