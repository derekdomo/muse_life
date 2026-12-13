#!/usr/bin/env node
// AUDIT-12 traceable regression runner.
//
// Discovers each app's top-level validate-*.mjs and validate-*.ts
// scripts, runs every one with the runner its header declares
// (// Run: bun|node ..., default node), and
// writes a JSON evidence manifest tied to the exact git HEAD it ran
// against. Results are classified honestly:
//   pass                exit 0 and no known printed failure
//   fail                non-zero exit from the validator itself, or
//                       exit 0 while printing a known failure format
//                       (see printedFailure below)
//   environment-blocked the script could not even load here (missing
//                       package, e.g. the artifact-only @hatch/space-sdk)
//   timeout             exceeded --timeout
// The printed-failure tightening applies only to an otherwise-passing
// exit 0, so a missing package or a timeout keeps its own status even
// when the partial output also mentions a failure.
// Environment-blocked is never counted as a pass, and a failure is never
// hidden: failure lines and an output hash are kept so a later run can
// tell "same failure" from "different failure" without storing full logs.
// Validators use synthetic fixtures only; this runner stores no app data,
// only script names, statuses, timings, hashes and short failure lines
// with local absolute paths redacted.
//
// Usage:
//   node scripts/run-regression.mjs --apps house-hunting,weekly-finance \
//     --out regression-evidence/2026-12-11-four-apps.json [--timeout 30000] \
//     [--allow-failures] [--allow-environment-blocked] [--root <dir>]
// Without an allow flag the process exits 1 when anything is not a pass.
// --allow-environment-blocked is the hosted-CI gate: validators that cannot
// load there (missing artifact package or missing bun) stay honestly
// blocked, never passes, while any fail, timeout or empty discovery still
// exits 1. --allow-failures is only for evidence generation.
// --blocked-baseline <json> pins the exact environment-blocked set
// (app/script plus reason) expected in hosted CI: a validator newly
// becoming blocked, a baselined one changing status or reason, or a
// baselined one disappearing is drift and fails the gate, so blocked
// can never silently grow. Updating the baseline is a deliberate,
// reviewed edit in the same commit as the change that moved it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function declaredRunner(source) {
  // A bun: import can only load under bun, whatever the header says.
  if (/from\s+['"]bun:|import\s+['"]bun:/.test(source)) return 'bun';
  // The header is the contiguous shebang/comment block at the top of
  // the file, however long it is: real validators declare their
  // runner on line 31-40 of a long header, and some write
  // "Run with: bun" rather than "Run: bun". A fixed 30-line window
  // with only the "Run:" spelling misread those as node, which then
  // failed outright on a .tsx import. Anything after the first code
  // or blank line is not a header declaration.
  const header = [];
  for (const line of source.split('\n')) {
    if (!header.length && line.startsWith('#!')) { header.push(line); continue; }
    if (/^\s*\/\//.test(line)) { header.push(line); continue; }
    break;
  }
  const head = header.join('\n');
  const m = head.match(/\bRun(?: with)?:\s*(bun|node)\b/)
    || head.match(/^\s*\/\/\s*(bun|node)\s+(?:\S+\/)?validate-/m);
  return m ? m[1] : 'node';
}

// App validators are top-level validate-*.mjs or validate-*.ts files.
// The TypeScript form is real in this repository: the house and finance
// handler matrices drive production actions through bun:sqlite, and an
// .mjs-only pattern silently omitted them from both the regression run
// and the coverage reconciliation. Declaration files are types, not
// runnable validators. Coverage imports this same discovery so the two
// gates cannot drift apart again.
export function isValidatorScript(fileName) {
  return /^validate-.+\.(?:mjs|ts)$/.test(fileName) && !fileName.endsWith('.d.ts');
}

export function discoverValidators(dir) {
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isValidatorScript(entry.name))
      .map((entry) => entry.name)
      .sort()
    : [];
}

export function redact(text, root) {
  return text.split(root).join('<repo>').replace(/\/home\/[^/\s:'"]+/g, '<home>');
}

export function classify({ status, signal, error, output, runner }) {
  if (error && error.code === 'ETIMEDOUT') return { status: 'timeout' };
  // Hosted CI has no bun: a validator whose declared runner is absent
  // never ran, so it is environment-blocked, not a validator failure.
  if (error && error.code === 'ENOENT') {
    return { status: 'environment-blocked', reason: `missing-runner:${runner || 'unknown'}` };
  }
  if (status === 0) return { status: 'pass' };
  const missing = output.match(/Cannot find (?:package|module) '([^']+)'/);
  if (missing) return { status: 'environment-blocked', reason: `missing-package:${missing[1]}` };
  // Two finance validators bundle TS through `npx --yes esbuild`.
  // Hosted CI runs npm offline so that never fetches an unpinned tool;
  // their own bundle-unavailable exit is blocked, not a formula failure.
  if (/esbuild 打包失败（需要 npx esbuild 可用）/.test(output)) {
    return { status: 'environment-blocked', reason: 'missing-tool:esbuild' };
  }
  // The health game-settlement suite catches its own missing harness
  // dependencies and reports them as one FAIL line instead of letting
  // Node print ERR_MODULE_NOT_FOUND. In the maintainer tree a sibling
  // artifact install supplies drizzle-orm/@libsql/client, so a local
  // "CI simulation" there passed; a clean clone (and hosted CI) has no
  // sibling. That is environment-blocked, never a pass -- but only when
  // every failure line is that missing-dependency line, so a real
  // assertion failure in the same run stays a failure.
  if (output.includes('drizzle-orm / @libsql/client are not resolvable from this location')) {
    const fails = output.split('\n')
      .filter(l => /^\s*(?:FAIL\b|not ok\b|[✕✗](?:\s|:|$))/.test(l));
    if (fails.length
      && fails.every(l => l.includes('are not resolvable from this location'))) {
      return { status: 'environment-blocked', reason: 'missing-packages:drizzle-orm+@libsql/client' };
    }
  }
  if (/ERR_MODULE_NOT_FOUND|Cannot find module/.test(output)) {
    return { status: 'environment-blocked', reason: 'missing-module' };
  }
  if (signal) return { status: 'fail', reason: `signal:${signal}` };
  return { status: 'fail' };
}

// Known printed-failure formats in this repository's validators and
// gates. Returns { kind, line } for the first offending line, or null.
// Zero counts ("0 failed", "0 failures"), full "x/x passed" summaries
// and passing check lines that merely name a failure state (for
// example "ok - ... ✕ 同步失败") are clean. Shared with
// run-root-gates.mjs so both runners judge printed output the same way.
export function printedFailure(output) {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  // A mutation suite prints its inner checks as FAIL lines on purpose
  // (workout-log/validate-plate-warmup.mjs): those are the expected
  // flips, but only when the same output proves the mutation flipped.
  // Without that PASS line the inner FAIL lines stay failures.
  const flippedMutations = new Set();
  for (const line of lines) {
    const m = line.match(/^PASS: mutation (.+) flips results\b/);
    if (m) flippedMutations.add(m[1]);
  }
  for (const line of lines) {
    const inner = line.match(/^FAIL: mutation ([^:]+): /);
    if (inner && flippedMutations.has(inner[1])) continue;
    // ✕/✗ are non-word characters, so a trailing \b would never match
    // them; the symbol alternative carries its own boundary.
    if (/^(?:(?:FAIL|not ok)\b|[✕✗](?:\s|:|$))/.test(line)) {
      return { kind: 'fail-line', line };
    }
    if (/\bVALIDATION FAILED\b/.test(line)
      || /\b[1-9]\d*\s+CHECK\(S\) FAILED\b/.test(line)
      || /\bFAILURES:/.test(line)
      || /\bDID NOT FLIP\b/.test(line)) {
      return { kind: 'failed-summary', line };
    }
    if (/\b[1-9]\d*\s+(?:failed|failures)\b/.test(line)) {
      return { kind: 'nonzero-failure-count', line };
    }
    const ratios = [
      ...line.matchAll(/\b(\d+)\s*\/\s*(\d+)\s+(?:handler\s+)?(?:checks\s+)?passed\b/g),
      ...line.matchAll(/\b(\d+)\s*\/\s*(\d+)\s+mutants\s+flipped\b/g),
    ];
    if (ratios.some((m) => Number(m[1]) < Number(m[2]))) {
      return { kind: 'partial-pass-summary', line };
    }
  }
  return null;
}

export function failureLines(output, root, limit = 20) {
  return output.split('\n')
    .filter(l => /^\s*(FAIL|✕|✗|not ok|AssertionError|Error:)/.test(l))
    .slice(0, limit)
    .map(l => redact(l.trim(), root).slice(0, 240));
}

function gitInfo(root) {
  const run = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  const head = run('rev-parse', 'HEAD');
  if (head.status !== 0) return { head: null, dirtyFiles: null };
  const st = run('status', '--porcelain');
  return {
    head: head.stdout.trim(),
    dirtyFiles: st.status === 0 ? st.stdout.split('\n').filter(Boolean).length : null,
  };
}

function toolVersion(cmd) {
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().split('\n')[0] : null;
}

export function runRegression({ root, apps, timeoutMs = 30000 }) {
  const results = [];
  for (const app of apps) {
    const dir = join(root, app);
    const scripts = discoverValidators(dir);
    for (const script of scripts) {
      const rel = `${app}/${script}`;
      const runner = declaredRunner(readFileSync(join(dir, script), 'utf8'));
      const started = Date.now();
      const r = spawnSync(runner, [rel], {
        cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024,
        // Keep bun's install cache out of the working tree being measured.
        env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(tmpdir(), 'muse-life-bun-cache') },
      });
      const output = `${r.stdout || ''}${r.stderr || ''}`;
      let verdict = classify({ status: r.status, signal: r.signal, error: r.error, output, runner });
      let printed = null;
      if (verdict.status === 'pass') {
        printed = printedFailure(output);
        if (printed) {
          verdict = { status: 'fail', reason: `printed-failure-despite-exit-0:${printed.kind}` };
        }
      }
      const lines = output.split('\n').map(l => l.trim()).filter(Boolean);
      results.push({
        app, script, runner,
        status: verdict.status,
        ...(verdict.reason ? { reason: verdict.reason } : {}),
        exitCode: r.status,
        durationMs: Date.now() - started,
        outputSha256: createHash('sha256').update(output).digest('hex'),
        summaryLine: lines.length ? redact(lines[lines.length - 1], root).slice(0, 240) : null,
        ...(verdict.status === 'fail'
          ? {
            failureLines: [...new Set([
              ...failureLines(output, root),
              ...(printed ? [redact(printed.line, root).slice(0, 240)] : []),
            ])],
          }
          : {}),
      });
    }
  }
  const totals = { total: results.length, pass: 0, fail: 0, 'environment-blocked': 0, timeout: 0 };
  const byApp = {};
  for (const r of results) {
    totals[r.status] += 1;
    byApp[r.app] ??= { total: 0, pass: 0, fail: 0, 'environment-blocked': 0, timeout: 0 };
    byApp[r.app].total += 1;
    byApp[r.app][r.status] += 1;
  }
  return {
    requirement: 'AUDIT-12',
    generatedAt: new Date().toISOString(),
    git: gitInfo(root),
    tools: { node: process.version, bun: toolVersion('bun') },
    timeoutMs, apps, totals, byApp, results,
    note: 'Repo-local validator run with synthetic fixtures only. A validator that exits 0 but prints a known failure format is recorded as a fail; a failure printed in an unknown wording would still be recorded as a pass. Not PM acceptance, not owner runtime evidence; environment-blocked scripts still need an artifact-environment run.',
  };
}

export function gateShouldFail(totals, { allowFailures = false, allowEnvironmentBlocked = false } = {}) {
  if (allowFailures) return false;
  // An empty discovery proves nothing and must never pass a gate.
  if (!totals.total) return true;
  if (allowEnvironmentBlocked) return totals.fail > 0 || totals.timeout > 0;
  return totals.pass !== totals.total;
}

// Hosted logs need sign-in, but annotations are visible without it:
// the 2026-12-12 first app-gate run showed only "exit code 1", which
// named no validator. Surface each fail/timeout as one annotation
// using only the already-redacted failure lines; pass and
// environment-blocked results are not annotated.
export function githubAnnotations(results) {
  const escape = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return results
    .filter(r => r.status === 'fail' || r.status === 'timeout')
    .map(r => {
      const detail = (r.failureLines && r.failureLines.length
        ? r.failureLines.join(' | ')
        : r.summaryLine || '').slice(0, 600);
      return `::error::${escape(`${r.status} ${r.app}/${r.script}`
        + `${r.reason ? ` (${r.reason})` : ''} exit=${r.exitCode}`
        + `${detail ? `: ${detail}` : ''}`)}`;
    });
}

export function blockedBaselineDrift(results, baseline) {
  const wanted = new Map();
  const drift = [];
  for (const b of (baseline && baseline.blocked) || []) {
    const key = `${b.app}/${b.script}`;
    if (wanted.has(key)) drift.push(`duplicate-baseline-entry ${key}`);
    wanted.set(key, b.reason || null);
  }
  const seen = new Set();
  for (const r of results) {
    const key = `${r.app}/${r.script}`;
    seen.add(key);
    if (r.status === 'environment-blocked') {
      if (!wanted.has(key)) {
        drift.push(`unexpected-blocked ${key} (${r.reason || 'no-reason'})`);
      } else if (wanted.get(key) !== (r.reason || null)) {
        drift.push(`blocked-reason-changed ${key}: baseline ${wanted.get(key)}, now ${r.reason || 'no-reason'}`);
      }
    } else if (wanted.has(key)) {
      drift.push(`baselined-blocked-now-${r.status} ${key}`);
    }
  }
  for (const key of wanted.keys()) {
    if (!seen.has(key)) drift.push(`baselined-blocked-missing ${key}`);
  }
  return drift.sort();
}

function main() {
  const args = process.argv.slice(2);
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(opt('--root') || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const apps = (opt('--apps') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!apps.length) { console.error('--apps is required'); process.exit(2); }
  const manifest = runRegression({ root, apps, timeoutMs: Number(opt('--timeout') || 30000) });
  const baselinePath = opt('--blocked-baseline');
  let drift = [];
  if (baselinePath) {
    const baseline = JSON.parse(readFileSync(resolve(root, baselinePath), 'utf8'));
    drift = blockedBaselineDrift(manifest.results, baseline);
    manifest.blockedBaseline = { path: baselinePath, entries: (baseline.blocked || []).length, drift };
  }
  const out = opt('--out');
  if (out) {
    const path = resolve(root, out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
  }
  console.log(JSON.stringify({ git: manifest.git, totals: manifest.totals, byApp: manifest.byApp }, null, 2));
  for (const r of manifest.results.filter(r => r.status !== 'pass')) {
    console.log(`${r.status} ${r.app}/${r.script}${r.reason ? ` (${r.reason})` : ''}`);
  }
  for (const line of drift) console.log(`blocked-drift ${line}`);
  if (process.env.GITHUB_ACTIONS === 'true') {
    for (const line of githubAnnotations(manifest.results)) console.log(line);
    for (const line of drift) {
      console.log(`::error::blocked-drift ${line.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
    }
  }
  if (gateShouldFail(manifest.totals, {
    allowFailures: args.includes('--allow-failures'),
    allowEnvironmentBlocked: args.includes('--allow-environment-blocked'),
  }) || (drift.length && !args.includes('--allow-failures'))) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
