// L2.4 validation — space-6's six data states each have their own
// design: loading / empty / forbidden / partial / error / stale
// never share one vague message. Run with:
//   node validate-l2-state-designs.mjs
// Static/synthetic only: reads client source + CSS, executes the
// REAL pure phase/meta functions extracted verbatim from
// client/src/App.tsx, runs NO action and touches NO stored record.
// Mutation flips at the end break one wire at a time (including the
// executed phase logic) and must go red.
//
// Audited surface inventory (code-actual, 2026-12-10):
//   read paths: getDashboard (App), getPlan (StartScreen),
//     receipt read-back (getDashboard + receipt_workout_id);
//   today: readiness tip + sync, rotation next step / week schedule,
//     daily checklist, plan conflicts (absent by design when none);
//   train: routine selector, this-week progress + schedule + detail;
//   active workout: guided warmup/sets, exercise blocks (previous
//     mark / prefill), current-week compact, rest timer, finish gate;
//   history: weekly review + deload cards (only when suggested),
//     recent history, action trends, 4-week frequency, body
//     trends + form, muscle heatmap + map table;
//   plan: schedule mode, plan coverage, plan editor + template
//     versions. L2.3 mutation three-states are locked by
//     validate-l2-mutation-states.mjs and untouched here.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const src = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./client/src/theme.css', import.meta.url), 'utf8');

let passed = 0;
let failures = 0;
function check(name, ok) {
  if (ok) passed++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
}
function matchDelim(s, start, open, close) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) { depth--; if (depth === 0) return i; }
  }
  throw new Error('unbalanced delimiters');
}
function extractFunction(source, name) {
  const idx = source.search(new RegExp(`function ${name}\\(`));
  if (idx < 0) throw new Error(`function ${name} not found`);
  const openParen = source.indexOf('(', idx);
  const closeParen = matchDelim(source, openParen, '(', ')');
  let bodyStart = source.indexOf('{', closeParen);
  const between = source.slice(closeParen + 1, bodyStart).trimStart();
  if (between.startsWith(':')) {
    const typeEnd = matchDelim(source, bodyStart, '{', '}');
    const nextBrace = source.indexOf('{', typeEnd);
    if (nextBrace > -1 && source.slice(typeEnd + 1, nextBrace).trim() === '') bodyStart = nextBrace;
  }
  return source.slice(idx, matchDelim(source, bodyStart, '{', '}') + 1);
}
const FNS = ['dataStateMeta', 'dashboardReadPhase', 'planReadPhase', 'receiptReadPhase',
  'formatDate', 'formatClock', 'readinessSyncTimeLines'];
function build(s) {
  const code = FNS.map((n) => extractFunction(s, n)).join('\n');
  return new Function(`${stripTypeScriptTypes(code)}\nreturn { ${FNS.join(', ')} };`)();
}

function evaluate(s) {
  const has = (...parts) => parts.every((p) => s.includes(p));
  let F = null;
  try { F = build(s); } catch { F = null; }
  const run = (fn) => { try { return F !== null && fn(F) === true; } catch { return false; } };
  const staleLines = F ? F.readinessSyncTimeLines(
    { advice_date: '2026-12-08' },
    { status: 'success', stale: true, last_success_at: '2026-12-08T16:00:00.000Z', last_attempt_at: '2026-12-08T16:00:00.000Z' }) : [];
  const freshLines = F ? F.readinessSyncTimeLines(
    { advice_date: '2026-12-10' },
    { status: 'success', stale: false, last_success_at: '2026-12-10T16:00:00.000Z', last_attempt_at: '2026-12-10T16:00:00.000Z' }) : [];
  return {
    'taxonomy: six kinds, distinct symbol + Chinese label each (executed)': run((f) => {
      const kinds = ['loading', 'empty', 'forbidden', 'partial', 'error', 'stale'];
      const metas = kinds.map((k) => f.dataStateMeta(k));
      return new Set(metas.map((m) => m.symbol)).size === 6
        && new Set(metas.map((m) => m.label)).size === 6
        && metas.map((m) => m.label).join('/') === '加载中/暂无记录/无权限/部分数据/读取失败/已过期';
    }),
    'dashboard phase matrix (executed): pending=loading, no data=error, forbidden own state, error+data stays ready':
      run((f) => f.dashboardReadPhase({ isPending: true, isError: false, hasData: false, forbidden: false }) === 'loading'
        && f.dashboardReadPhase({ isPending: false, isError: true, hasData: false, forbidden: false }) === 'error'
        && f.dashboardReadPhase({ isPending: false, isError: false, hasData: true, forbidden: true }) === 'forbidden'
        && f.dashboardReadPhase({ isPending: false, isError: true, hasData: true, forbidden: false }) === 'ready'),
    'plan phase matrix (executed): loading/forbidden/error/error_with_plan/ready all distinct':
      run((f) => f.planReadPhase({ isPending: true, forbidden: false, readFailed: false, hasPlan: false }) === 'loading'
        && f.planReadPhase({ isPending: false, forbidden: true, readFailed: false, hasPlan: false }) === 'forbidden'
        && f.planReadPhase({ isPending: false, forbidden: false, readFailed: true, hasPlan: false }) === 'error'
        && f.planReadPhase({ isPending: false, forbidden: false, readFailed: true, hasPlan: true }) === 'error_with_plan'
        && f.planReadPhase({ isPending: false, forbidden: false, readFailed: false, hasPlan: true }) === 'ready'),
    'receipt phase (executed): forbidden never poses as retryable failure':
      run((f) => f.receiptReadPhase({ isPending: false, isError: false, receiptFound: false, forbidden: true }) === 'forbidden'
        && f.receiptReadPhase({ isPending: false, isError: true, receiptFound: false }) === 'unavailable'
        && f.receiptReadPhase({ isPending: true, isError: false, receiptFound: false }) === 'reading'),
    'stale (executed): existing L1.5 rule only, names data date + last success; fresh claims nothing':
      staleLines.some((l) => l.includes('⚠') && l.includes('已过期') && l.includes('2026-12-08') && l.includes('最后成功同步'))
      && !freshLines.some((l) => l.includes('已过期')),
    'loading copy: dashboard + plan + receipt name what is loading, deny fake empty':
      has('⟳ 加载中：正在打开训练表（进行中训练、历史记录与恢复提示）', '还没读到，不代表没有记录',
        '正在读取训练计划与轮转队列', '不代表没有计划', '⟳ 加载中：✓ 已保存：训练已结束，正在读取记录'),
    'empty copy: truly-none + next step, never an error (history/trends/frequency/heatmap/body/week/review/schedule/daily)':
      has('○ 暂无记录：本周之前确实没有已完成训练，不是读取失败',
        '○ 暂无记录：还没有可汇总的已完成动作', '○ 暂无记录：最近 4 个完整周还没有可列的动作',
        '○ 暂无记录：还没有肌群数据', '○ 暂无记录：尚未记录围度与体重', '在下方表单记录第一次即可',
        '○ 暂无记录：本周暂无已保存完成记录', '上个完整周确实没有已完成训练，不是读取失败',
        '○ 暂无记录：当前计划里今天这一天确实没有安排', '当前计划里确实没有每日微练项目'),
    'forbidden copy: dashboard + plan + receipt separate, no restricted data shown':
      has('⊘ 无权限', '无权访问此训练记录，此页面仅对所有者开放；没有显示任何训练数据',
        '无权查看训练计划，没有显示任何计划内容', '无权查看这次训练的回执，没有显示任何训练数据',
        'plan.data?.forbidden ? null : freshPlan ?? lastGoodPlan'),
    'partial copy: existing part shown, missing named, blocked conclusion stated, never 0':
      has('缺本周全周分桶，无法判断全周总量', '无法判断完整一轮', '不给增减结论',
        '这个动作在最近记录样本里没有上次可比组', '个已完成组缺重量或次数，这些组不进总训练量',
        '无估算 1RM），这些结论无法判断', '基线不足无法判断是否减量', '未计入任何肌群，这些动作的组数无法归到肌群',
        '无法判断哪些肌群未安排；不按每周 0 组计算', '个围度格未记录，这些围度的趋势线在缺失处断开',
        '这次没有模板版本登记，无法列出版本历史', '暂无可比记录，无法判断与上次的差别',
        '这次读取没有带回恢复提示', '下面这些信号缺失，准备度结论因此不完整'),
    'missing-payload vs empty: undefined sections partial; unsynced tip and not-found receipt are empty, not error':
      has('trends === undefined', '这次读取没有带回动作趋势', '这次读取没有带回近 4 周频率',
        '这次读取没有带回肌群热力图', '这次读取没有带回围度与体重趋势', '这不代表没有训练记录',
        '健康看板的建议还没有同步到这里，确实没有可用信号',
        '这次读取成功，但没有找到这条训练记录，不是请求错误'),
    'error copy: what failed + whether old data stays + read-only retry (dashboard/plan/receipt)':
      has('✕ 读取失败', '也没有上次的数据可显示', '下面仍是上次成功读到的数据，未经本次核实，没有清空',
        '重试读取训练记录', '训练计划这次没读出来，也没有上次的计划可显示', '重试读取计划',
        '已保留当前显示的计划与编辑草稿', '✕ 读取失败：记录暂未读出', '重新读取只会再读一次这次记录'),
    'wiring: phases drive the screens, plan state reused on today/train/plan tabs':
      has('dashboardReadPhase({', 'planReadPhase({', 'planPhase === "error_with_plan"',
        '{!planData ? planStateNote : null}', 'forbidden: query.data?.forbidden === true')
      && (s.match(/planStateNote/g) ?? []).length >= 4,
    'inventory: every audited surface still mounted (new surface must be audited here)':
      has('<ReadinessTipSection', '<RotationTodayCard', '<DailyChecklist', '<PlanConflicts',
        '<ThisWeekSection', '<WeeklyReview', '<History', '<ActionTrends', '<WeekFrequency',
        '<BodyTrendsSection', '<MuscleHeatmap', '<ScheduleModeSection', '<PlanCoverage',
        '<PlanEditor', '<ActiveWorkout', '<CompletionReceipt', '模板版本历史'),
    'no new read path or data source: client still reads only getDashboard + getPlan':
      JSON.stringify([...new Set([...s.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))]
        .filter((n) => n.startsWith('get')).sort()) === JSON.stringify(['getDashboard', 'getPlan']),
  };
}

const base = evaluate(src);
for (const [name, ok] of Object.entries(base)) check(name, ok);
check('css: six state classes + tag exist, meaning in text not colour alone',
  ['.state-note-loading', '.state-note-empty', '.state-note-forbidden', '.state-note-partial',
    '.state-note-error', '.state-note-stale', '.state-note-tag'].every((c) => css.includes(c)));
check('css: retry controls >= 44px (plan-read-retry, loading shell, receipt, today retry)',
  /\.plan-read-retry \{ min-height: 44px/.test(css) && /\.loading-shell button \{ min-height: 44px/.test(css)
  && /\.receipt-actions button \{ min-height: 44px/.test(css) && /\.today-plan-retry \{ min-height: 44px/.test(css));

// Mutation flips: break one wire at a time; its check must go red.
// Phase flips mutate the executed logic itself, not just copy.
const flips = [
  ['dashboard error+data blanks the app again', ': input.forbidden\n        ? "forbidden"\n        : "ready"', 'dashboard phase'],
  ['plan pending poses as error', 'input.isPending && !input.hasPlan\n      ? "loading"', 'plan phase'],
  ['receipt forbidden folded into failure', ': input.forbidden\n      ? "forbidden"', 'receipt phase'],
  ['stale date dropped', '（数据日期 ${tip.advice_date ?? "未知"}，早于洛杉矶的今天', 'stale (executed)'],
  ['forbidden plan still shows last good', 'plan.data?.forbidden ? null : freshPlan ?? lastGoodPlan', 'forbidden copy'],
  ['history empty loses truly-none', '○ 暂无记录：本周之前确实没有已完成训练，不是读取失败', 'empty copy'],
  ['partial 1RM conclusion dropped', '无估算 1RM），这些结论无法判断', 'partial copy'],
  ['dashboard retry dropped', '重试读取训练记录', 'error copy'],
  ['loading fake-empty denial dropped', '还没读到，不代表没有记录', 'loading copy'],
  ['undefined trends poses as empty', 'trends === undefined', 'missing-payload'],
];
for (const [label, needle, keyPrefix] of flips) {
  const mutated = src.split(needle).join('MUTATED');
  const result = evaluate(mutated);
  const key = Object.keys(result).find((k) => k.startsWith(keyPrefix));
  check(`mutation flip red: ${label}`, src.includes(needle) && key !== undefined && result[key] === false);
}
console.log(`\n${passed} passed, ${failures} failed (${flips.length} mutation flips)`);
process.exit(failures ? 1 : 0);
