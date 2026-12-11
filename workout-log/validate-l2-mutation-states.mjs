// L2.3 validation — every client-initiated mutation in space-6 shows
// visible saving / saved / error text (Chinese, symbol + words, never
// colour alone), keeps the user's input on failure, and offers a
// clickable retry. Run with:  bun validate-l2-mutation-states.mjs
// Static/synthetic only: reads client source, runs NO action, triggers
// NO sync and touches NO stored record. Mutation flips at the end
// prove the checks go red when a state/retry/preservation wire breaks.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./client/src/theme.css', import.meta.url), 'utf8');

function evaluate(s) {
  const has = (...parts) => parts.every((p) => s.includes(p));
  // Inventory: every api.* call in the client, minus the two reads.
  const calls = [...new Set([...s.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))]
    .filter((n) => n !== 'getDashboard' && n !== 'getPlan').sort();
  const expected = ['addSet', 'completeRotationStep', 'completeWorkout', 'discardWorkout',
    'refreshReadinessTip', 'resolvePlanConflict', 'saveBodyMeasurement', 'startWorkout',
    'toggleDailyItem', 'updatePlan', 'updateScheduleMode', 'updateSet'].sort();
  const failureFn = s.slice(s.indexOf('export function applySetSaveFailure'),
    s.indexOf('export function adoptServerDraft'));
  return {
    'inventory: exactly the 12 known client mutations (new one must be audited here)':
      JSON.stringify(calls) === JSON.stringify(expected),
    'refreshReadinessTip (L1, verified not rebuilt): ⟳ running / ✓ success / ✕ error + retry button':
      has('⟳ 同步状态：正在同步', '✓ 同步状态：成功', '✕ 同步状态：失败，可以重试',
        '重试同步恢复提示', '✕ 恢复提示同步没能启动；已显示的建议未改动'),
    'updateSet row: ⟳/✓/✕ text, error names the set + kept input, retry button':
      has('setSaveStatusLabel(status)', '这一组输入已保留', '重试保存这一组',
        'status === "saving" ? "⟳"', 'status === "error" ? "✕"'),
    'updateSet failure keeps draft (no draft rewrite) and refetch never adopts over unsaved':
      failureFn.length > 0 && !/\bdraft:/.test(failureFn)
      && s.includes('if (machine.status !== "saved") return machine;')
      && s.includes('if (!result || result.ok !== true)'),
    'updateSet guided: ⟳ saving, ✓ 上一组已保存, ✕ kept input + 重试保存':
      has('⟳ 正在保存这一组…', '✓ 上一组已保存', '✕ 这一组保存失败：未保存，输入已保留', '重试保存'),
    'addSet: ⟳ pending, ✓ saved, ✕ error + retry label, refusal throws (finish join sees rejection)':
      has('⟳ 正在添加并保存一组…', '✓ 已保存：新的一组已添加。', '✕ 加一组失败；已填的组次输入未改动',
        '重试加一组', 'if (result.forbidden || !result.set) throw'),
    'completeWorkout: ⟳ ending, ✓ receipt, ✕ kept edits + retry button':
      has('⟳ 正在结束并保存训练…', '✓ 已保存 · 训练完成回执',
        '✕ 结束训练保存失败：结束失败，修改已保留', '重试结束训练'),
    'discardWorkout: ⟳ pending, ✓ screen notice, ✕ kept workout + retry, ok!==true fails':
      has('⟳ 正在删除并保存…', '✓ 已保存：这次训练已删除', '✕ 删除这次训练失败；训练和已填输入仍保留',
        '重试确认删除', 'if (!result.ok) throw new Error("discard-refused")'),
    'saveBodyMeasurement: ⟳/✓/✕, form kept, same button retry, saved note survives same-date refetch':
      has('⟳ 正在保存围度与体重…', '✓ 已保存 ${result.measurement', '✕ 围度与体重保存失败',
        '表单输入已保留，请再点「保存记录」重试', 'if (noteDateRef.current !== date)'),
    'toggleDailyItem: ⟳/✓/✕, no optimistic flip, failed args kept + retry button':
      has('⟳ 正在保存每日微练打卡…', '✓ 已保存每日微练打卡。', '✕ 每日微练打卡保存失败；原来的打卡状态未改动',
        'setFailedToggle(args)', 'toggle.mutate(failedToggle)', '重试保存打卡'),
    'resolvePlanConflict: ⟳/✓ (even when panel empties)/✕ candidates kept + re-pick retry':
      has('⟳ 正在保存计划冲突确认…', '✓ 已保存计划冲突确认，没有待确认的冲突了。',
        '✕ 计划冲突确认保存失败', '候选副本都还保留'),
    'updatePlan: ⟳/✓/✕ draft kept + same button retry, note owned above the keyed editor':
      has('⟳ 正在保存训练计划…', '✓ 已保存为新的模板版本', '✕ 训练计划保存失败',
        '编辑草稿已保留，请再点「保存计划（生成新版本）」重试', 'savedNote={planSavedNote}'),
    'completeRotationStep: ⟳/✓ at card foot/✕ queue unmoved + same button retry':
      has('⟳ 正在标记并保存这一节…', '✓ 已保存：上一节已标记完成，队列已推进。',
        '✕ 标记这一节完成保存失败', '队列未推进，请再点「标记完成，推进到下一节」重试'),
    'updateScheduleMode: ⟳/✓/✕ mode unmoved, failed mode kept + retry, no remount key':
      has('⟳ 正在保存排课模式…', '✓ 已保存排课模式：当前为', '✕ 排课模式切换保存失败',
        'switchMode.mutate(failedMode)', '重试切换排课模式')
      && !s.includes('key={`mode-'),
    'startWorkout: ⟳ on every tab, ✓ screen notice, ✕ choice kept + retry, refusal fails':
      has('⟳ 正在开始并保存训练…', '✓ 已保存：训练已开始', '✕ 开始训练保存失败；你选的训练日和单位已保留',
        'start.mutate(failedStart)', '重试开始训练', 'if (result.forbidden || !result.workout) throw'),
    'error copy leaks nothing raw (no error.message / JSON / paths in client notes)':
      !/error\.message|JSON\.stringify\(error|String\(error\)/.test(s),
  };
}

let passed = 0, failures = 0;
function check(name, ok) {
  if (ok) passed++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
}
const base = evaluate(src);
for (const [name, ok] of Object.entries(base)) check(name, ok);
check('css: mutation status classes exist (text carries meaning, colour only supports)',
  css.includes('.mutation-saving') && css.includes('.mutation-saved'));

// Mutation flips: break one wire at a time; its check must go red.
const flips = [
  ['drop addSet saved note', '✓ 已保存：新的一组已添加。', 'addSet'],
  ['addSet refusal treated as success', 'if (result.forbidden || !result.set) throw', 'addSet'],
  ['discard ok!==true ignored', 'if (!result.ok) throw new Error("discard-refused")', 'discardWorkout'],
  ['body saved note cleared on refetch', 'if (noteDateRef.current !== date)', 'saveBodyMeasurement'],
  ['toggle retry args dropped', 'toggle.mutate(failedToggle)', 'toggleDailyItem'],
  ['plan note back inside keyed editor', 'savedNote={planSavedNote}', 'updatePlan'],
  ['rotation saved note dropped', '✓ 已保存：上一节已标记完成，队列已推进。', 'completeRotationStep'],
  ['mode retry dropped', 'switchMode.mutate(failedMode)', 'updateScheduleMode'],
  ['start retry dropped', 'start.mutate(failedStart)', 'startWorkout'],
  ['set refetch adopts over unsaved', 'if (machine.status !== "saved") return machine;', 'updateSet failure'],
  ['conflict empty-panel note dropped', '✓ 已保存计划冲突确认，没有待确认的冲突了。', 'resolvePlanConflict'],
  ['finish retry dropped', '重试结束训练', 'completeWorkout'],
];
for (const [label, needle, keyPrefix] of flips) {
  const mutated = src.split(needle).join('MUTATED');
  const result = evaluate(mutated);
  const key = Object.keys(result).find((k) => k.startsWith(keyPrefix));
  check(`mutation flip red: ${label}`, src.includes(needle) && key !== undefined && result[key] === false);
}
console.log(`\n${passed} passed, ${failures} failed (${flips.length} mutation flips)`);
process.exit(failures ? 1 : 0);
