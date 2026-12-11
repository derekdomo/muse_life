// Synthetic self-test for scripts/audit-l04-first-launch.mjs.
// All input is constructed in this file; no stored or personal data.
import { auditFirstLaunch } from './audit-l04-first-launch.mjs';

const clean = [
  'if (input.forbidden) return "forbidden";',
  'if (input.isPending || !input.hasData) return "loading";',
  '读到之前不显示空态，也不下任何结论',
  'return surfaceStateLine("empty", `读取成功，${detail}`);',
  '这不是没有数据，也不是读取失败。',
  '已存数据没有被改动。可以只读重试读取，不会触发同步。',
  'export function App() {',
  'mutationFn: () => api.refreshHealth({})',
  'surface === "loading"',
  'surface === "error-no-data" <h1>⚠ 读取失败</h1>',
  'surface === "forbidden" <h1>⊘ 无权限</h1>',
  'dashboard.data.snapshot ?',
  'dashboard.data.strength ?',
  '健康快照损坏 还没有健康数据',
  '保存的健康快照已损坏，暂时读不出来；这不是没有健康数据。',
  '确实尚未同步过 Apple 健康。点击下方按钮，从 HealthKit 同步最近的完整日数据后，这里会显示步数、心率、HRV 与睡眠。',
  '训练快照也已损坏，暂时读不出来；这不是没有训练，重新同步训练记录后恢复。',
  'aria-label="同步 Apple 健康数据" onClick={() => firstSync.mutate()} disabled={firstSyncing}',
  '}',
].join('\n');

let passed = 0;
let failed = 0;
const check = (name, ok) => {
  if (ok) passed += 1; else { failed += 1; console.log(`FAIL: ${name}`); }
};
const fails = (text, id) => auditFirstLaunch(text).failures.includes(id);

check('clean synthetic passes all', auditFirstLaunch(clean).failures.length === 0);
check('clean synthetic has 8 checks', auditFirstLaunch(clean).checks.length === 8);
check('dropping loading gate fails', fails(clean.replace('if (input.isPending || !input.hasData) return "loading";', ''), 'loading_never_empty'));
check('empty without successful read fails', fails(clean.replace('读取成功，', ''), 'empty_requires_successful_read'));
check('empty branch before snapshot fails order', fails(clean.replace('dashboard.data.snapshot ?', '还没有健康数据 dashboard.data.snapshot ?'), 'branch_order'));
check('dropping never-synced copy fails', fails(clean.replace('确实尚未同步过 Apple 健康。', ''), 'first_launch_empty_copy'));
check('unwiring sync button fails', fails(clean.replace('onClick={() => firstSync.mutate()}', ''), 'sync_action_wired'));
check('sync button never disabled fails', fails(clean.replace('disabled={firstSyncing}', ''), 'sync_action_wired'));
check('corrupt merged into absence fails', fails(clean.replace('这不是没有健康数据。', ''), 'corrupt_not_empty'));
check('dropping forbidden heading fails', fails(clean.replace('<h1>⊘ 无权限</h1>', ''), 'forbidden_not_empty'));
check('dropping error heading fails', fails(clean.replace('<h1>⚠ 读取失败</h1>', ''), 'error_not_empty'));
check('missing App function fails', auditFirstLaunch('').failures.length > 0);

console.log(`validate-l04-first-launch: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
