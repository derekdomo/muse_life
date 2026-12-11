// L0.4 health first-launch honest empty-state audit.
//
// Read-only source-shape gate over the repository copy of the health
// client. It pins the contract that a first launch with no health
// snapshot shows an honest empty state with a sync action, and that
// loading, read failure, forbidden, and corrupt-snapshot states are
// never presented as that empty state. It is not owner runtime
// evidence, does not render the page, and reads no stored data.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function auditFirstLaunch(appText) {
  const checks = [];
  const failures = [];
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };
  const appStart = appText.indexOf('export function App()');
  const app = appStart >= 0 ? appText.slice(appStart) : '';

  const forbiddenFirst = appText.indexOf('if (input.forbidden) return "forbidden";');
  const loadingGate = appText.indexOf('if (input.isPending || !input.hasData) return "loading";');
  record('loading_never_empty',
    forbiddenFirst >= 0 && loadingGate > forbiddenFirst
      && appText.includes('读到之前不显示空态，也不下任何结论'),
    'pending or no read yet adjudicates to loading, after forbidden');

  record('empty_requires_successful_read',
    appText.includes('return surfaceStateLine("empty", `读取成功，${detail}`);'),
    'the empty line itself states the read succeeded');

  const order = [
    'surface === "loading"',
    'surface === "error-no-data"',
    'surface === "forbidden"',
    'dashboard.data.snapshot ?',
    'dashboard.data.strength ?',
    '还没有健康数据',
  ].map((s) => app.indexOf(s));
  record('branch_order',
    app.length > 0 && order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])),
    'loading, error, forbidden, snapshot, and strength-only all precede the empty branch');

  record('first_launch_empty_copy',
    app.includes('确实尚未同步过 Apple 健康。点击下方按钮，从 HealthKit 同步最近的完整日数据后，这里会显示步数、心率、HRV 与睡眠。'),
    'empty branch names the never-synced state and what sync will show');

  record('sync_action_wired',
    app.includes('aria-label="同步 Apple 健康数据"')
      && app.includes('onClick={() => firstSync.mutate()}')
      && app.includes('disabled={firstSyncing}')
      && app.includes('mutationFn: () => api.refreshHealth({})'),
    'the empty branch button starts the health refresh and disables while syncing');

  record('corrupt_not_empty',
    app.includes('健康快照损坏')
      && app.includes('保存的健康快照已损坏，暂时读不出来；这不是没有健康数据。')
      && app.includes('训练快照也已损坏，暂时读不出来；这不是没有训练，重新同步训练记录后恢复。'),
    'corrupt health and strength snapshots are errors, not absence');

  record('forbidden_not_empty',
    appText.includes('这不是没有数据，也不是读取失败。')
      && app.includes('<h1>⊘ 无权限</h1>'),
    'forbidden keeps its own heading and wording');

  record('error_not_empty',
    app.includes('<h1>⚠ 读取失败</h1>')
      && appText.includes('已存数据没有被改动。可以只读重试读取，不会触发同步。'),
    'a failed first read is an error with a read-only retry');

  return { checks, failures };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const file = 'health-dashboard/client/src/App.tsx';
  const result = auditFirstLaunch(readFileSync(file, 'utf8'));
  const evidence = {
    item: 'L0.4',
    scope: 'health first-launch honest empty state (source-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    file,
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Source-shape gate over the repository copy; not a rendered page or owner runtime evidence.',
      'Does not inspect stored data, trigger a sync, or verify the live artifact copy.',
      'Exact-copy assertions will need updating with any deliberate wording change.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-l04-first-launch: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
