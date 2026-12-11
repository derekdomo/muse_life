#!/usr/bin/env node
// AUDIT-12 traceable regression runner.
//
// Discovers each app's validate-*.mjs scripts, runs every one with the
// runner its header declares (// Run: bun|node ..., default node), and
// writes a JSON evidence manifest tied to the exact git HEAD it ran
// against. Results are classified honestly:
//   pass                exit 0
//   fail                non-zero exit from the validator itself
//   environment-blocked the script could not even load here (missing
//                       package, e.g. the artifact-only @hatch/space-sdk)
//   timeout             exceeded --timeout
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
//     [--allow-failures] [--root <dir>]
// Without --allow-failures the process exits 1 when anything is not a pass,
// so it can act as a gate; with it, evidence generation still succeeds.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function declaredRunner(source) {
  // A bun: import can only load under bun, whatever the header says.
  if (/from\s+['"]bun:|import\s+['"]bun:/.test(source)) return 'bun';
  const head = source.split('\n').slice(0, 30).join('\n');
  const m = head.match(/Run:\s*(bun|node)\b/)
    || head.match(/^\s*\/\/\s*(bun|node)\s+(?:\S+\/)?validate-/m);
  return m ? m[1] : 'node';
}

export function redact(text, root) {
  return text.split(root).join('<repo>').replace(/\/home\/[^/\s:'"]+/g, '<home>');
}

export function classify({ status, signal, error, output }) {
  if (error && error.code === 'ETIMEDOUT') return { status: 'timeout' };
  if (status === 0) return { status: 'pass' };
  const missing = output.match(/Cannot find (?:package|module) '([^']+)'/);
  if (missing) return { status: 'environment-blocked', reason: `missing-package:${missing[1]}` };
  if (/ERR_MODULE_NOT_FOUND|Cannot find module/.test(output)) {
    return { status: 'environment-blocked', reason: 'missing-module' };
  }
  if (signal) return { status: 'fail', reason: `signal:${signal}` };
  return { status: 'fail' };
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
    const scripts = existsSync(dir)
      ? readdirSync(dir).filter(f => /^validate-.*\.mjs$/.test(f)).sort()
      : [];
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
      const verdict = classify({ status: r.status, signal: r.signal, error: r.error, output });
      const lines = output.split('\n').map(l => l.trim()).filter(Boolean);
      results.push({
        app, script, runner,
        status: verdict.status,
        ...(verdict.reason ? { reason: verdict.reason } : {}),
        exitCode: r.status,
        durationMs: Date.now() - started,
        outputSha256: createHash('sha256').update(output).digest('hex'),
        summaryLine: lines.length ? redact(lines[lines.length - 1], root).slice(0, 240) : null,
        ...(verdict.status === 'fail' ? { failureLines: failureLines(output, root) } : {}),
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
    note: 'Repo-local validator run with synthetic fixtures only. Not PM acceptance, not owner runtime evidence; environment-blocked scripts still need an artifact-environment run.',
  };
}

function main() {
  const args = process.argv.slice(2);
  const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const root = resolve(opt('--root') || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const apps = (opt('--apps') || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!apps.length) { console.error('--apps is required'); process.exit(2); }
  const manifest = runRegression({ root, apps, timeoutMs: Number(opt('--timeout') || 30000) });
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
  if (!args.includes('--allow-failures') && manifest.totals.pass !== manifest.totals.total) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
