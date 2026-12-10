// L2.1 validation — 来源 / 公式·假设 / 缺失项 beside every conclusion
// and derived value, with 【原始记录】 vs 【派生值】/【推断值】 text
// labels (client presentation only; space-6 slice).
//
// This evaluates the REAL provenance specs + line/summary builders
// extracted verbatim from client/src/App.tsx, then checks:
//  - every spec carries a kind label, value classes, source,
//    formula/assumptions and missing-data handling, and the
//    rendered lines keep all four plus the dynamic 当前缺失;
//  - the wiring table: each audited surface (current week, this
//    week, weekly review, deload card, readiness tip, receipt,
//    exercise muscles, plate/warmup, exercise block, rest timer,
//    active progress, guided set, pain reminder, history, action
//    trends, week frequency, muscle heatmap, plan coverage, body
//    trends, daily checklist, plan conflicts, plan editor,
//    rotation x2, today schedule, routine selector) renders its
//    ProvenanceNote inside its own component, every spec is used
//    and every used id exists;
//  - formula facts in the copy still match the production code
//    they restate (progression steps / conversion constant, Epley
//    reps/30 and 1-12 window, deload thresholds, week-frequency
//    baseline thresholds, default rest, readiness stale rule,
//    recent_limit 20, and the client never passing a
//    readiness_score into the deload advisory);
//  - the note is read-only presentation (no api / mutation in the
//    provenance chunk or component) and the collapsed summary
//    keeps a 44px touch target with the kind as text;
//  - mutation controls: deleting the kind label, the 来源 line,
//    the 缺失项 line, a surface's wiring, or a spec's formula each
//    flips the corresponding check red.
//
// No server action, sync, training record or real data is touched.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const clientSrc = read('./client/src/App.tsx');
const themeSrc = read('./client/src/theme.css');
const server = {
  progression: read('./server/src/progression-engine.ts'),
  trends: read('./server/src/action-trends.ts'),
  deload: read('./server/src/deload-advisory.ts'),
  frequency: read('./server/src/week-frequency.ts'),
  actions: read('./server/src/actions.ts'),
  plate: read('./client/src/plate-warmup.ts'),
};

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}

const chunkStart = clientSrc.indexOf('export type ProvenanceSpec');
const chunkEnd = clientSrc.indexOf('function ProvenanceNote');
if (chunkStart < 0 || chunkEnd <= chunkStart) throw new Error('provenance chunk not found');
const productionCode = clientSrc.slice(chunkStart, chunkEnd).replace(/^export /gm, '');
const componentEnd = clientSrc.indexOf('\nfunction formatDate', chunkEnd);
const componentCode = clientSrc.slice(chunkEnd, componentEnd);

function load(code) {
  return new Function(
    `${stripTypeScriptTypes(code)}\nreturn { PROVENANCE_SPECS, provenanceLines, provenanceSummary };`,
  )();
}
const prod = load(productionCode);

// --- spec / line audit (reused verbatim by the mutation controls) ---
function auditSpecs(mod) {
  const problems = [];
  const ids = Object.keys(mod.PROVENANCE_SPECS);
  if (ids.length !== 25) problems.push(`spec count ${ids.length} != 25`);
  for (const id of ids) {
    const spec = mod.PROVENANCE_SPECS[id];
    for (const field of ['kind', 'values', 'source', 'formula', 'missing']) {
      if (!spec[field] || spec[field].trim().length < (field === 'kind' ? 3 : 10)) problems.push(`${id}.${field} empty`);
    }
    if (!spec.values.startsWith('【')) problems.push(`${id} values has no text label`);
    const summary = mod.provenanceSummary(spec);
    if (!summary.includes('来源、公式与缺失项') || !summary.includes(`【${spec.kind}】`)) {
      problems.push(`${id} summary lost its label`);
    }
    const lines = mod.provenanceLines(spec, '合成缺失项');
    const joined = lines.join('\n');
    for (const [label, body] of [
      ['值别：', spec.values],
      ['来源：', spec.source],
      ['公式/假设：', spec.formula],
      ['缺失项：', spec.missing],
      ['当前缺失：', '合成缺失项'],
    ]) {
      if (!joined.includes(label) || !joined.includes(body)) problems.push(`${id} lines lost ${label}`);
    }
    if (mod.provenanceLines(spec).some((line) => line.startsWith('当前缺失'))) {
      problems.push(`${id} invents a current-missing line`);
    }
  }
  return problems;
}

// --- wiring audit (reused verbatim by the mutation controls) ---
const EXPECTED_WIRING = {
  CurrentWeekProgress: ['currentWeek'],
  ThisWeekSection: ['thisWeek'],
  WeeklyReview: ['weeklyReview'],
  DeloadAdvisoryCards: ['deload'],
  ReadinessTipSection: ['readiness'],
  CompletionReceipt: ['receipt'],
  ExerciseGuideDialog: ['exerciseMuscles'],
  PlateWarmupTool: ['plateWarmup'],
  ExerciseBlock: ['exerciseBlock'],
  RestTimerPanel: ['restTimer'],
  ActiveWorkout: ['activeProgress', 'guidedSet', 'restTimer', 'painReminder'],
  History: ['history'],
  ActionTrends: ['actionTrends'],
  WeekFrequency: ['weekFrequency'],
  MuscleHeatmap: ['muscleHeatmap'],
  PlanCoverage: ['planCoverage'],
  BodyTrendsSection: ['bodyTrends'],
  DailyChecklist: ['dailyChecklist'],
  PlanConflicts: ['planConflicts'],
  PlanEditor: ['planEditor'],
  RotationTodayCard: ['rotation'],
  ScheduleModeSection: ['rotation'],
  StartScreen: ['todaySchedule', 'routineSelector'],
};
function functionSegment(src, name) {
  const m = src.match(new RegExp(`^(?:export )?function ${name}\\(`, 'm'));
  if (!m) return '';
  const rest = src.slice(m.index + m[0].length);
  const nxt = rest.match(/^(?:export )?function \w+\(/m);
  return nxt ? rest.slice(0, nxt.index) : rest;
}
function auditWiring(src, specs) {
  const problems = [];
  for (const [name, ids] of Object.entries(EXPECTED_WIRING)) {
    const segment = functionSegment(src, name);
    if (!segment) { problems.push(`${name} not found`); continue; }
    for (const id of ids) {
      if (!segment.includes(`<ProvenanceNote id="${id}"`)) problems.push(`${name} lost ${id} note`);
    }
  }
  const used = [...src.matchAll(/<ProvenanceNote id="(\w+)"/g)].map((m) => m[1]);
  if (used.length !== 27) problems.push(`note count ${used.length} != 27`);
  for (const id of used) if (!specs[id]) problems.push(`used id ${id} has no spec`);
  for (const id of Object.keys(specs)) if (!used.includes(id)) problems.push(`spec ${id} never rendered`);
  return problems;
}

check('all 25 specs keep label/source/formula/missing lines', auditSpecs(prod).length === 0, auditSpecs(prod).join('; '));
check('every audited surface renders its note (27 notes)', auditWiring(clientSrc, prod.PROVENANCE_SPECS).length === 0, auditWiring(clientSrc, prod.PROVENANCE_SPECS).join('; '));
check(
  'component renders summary + lines from the spec, read-only',
  componentCode.includes('provenanceSummary(spec)')
    && componentCode.includes('provenanceLines(spec, missingNow)')
    && componentCode.includes('<details className="provenance-note"')
    && !/api\.|useMutation|fetch\(/.test(productionCode + componentCode),
);
check(
  'dynamic current-missing is wired where the data knows it',
  ['currentWeek', 'thisWeek', 'weeklyReview', 'deload', 'readiness', 'receipt', 'history', 'actionTrends', 'weekFrequency', 'muscleHeatmap', 'planCoverage', 'bodyTrends', 'rotation']
    .every((id) => new RegExp(`<ProvenanceNote id="${id}" missingNow=`).test(clientSrc)),
);
check(
  'deload card names empty metrics instead of omitting them',
  clientSrc.includes('总容量为空') && clientSrc.includes('readiness 分数本页未传入'),
);
check(
  'raw vs derived/inferred labels are distinct text, not colour',
  Object.values(prod.PROVENANCE_SPECS).filter((s) => s.values.includes('【原始记录】')).length >= 12
    && Object.values(prod.PROVENANCE_SPECS).some((s) => s.values.includes('【推断值】'))
    && themeSrc.includes('.provenance-note > summary { min-height: 44px;'),
);

// --- copy still matches the production formulas it restates ---
const spec = (id) => prod.PROVENANCE_SPECS[id];
check('progression: +5 lb / +2.5 kg, conversion, pain hold',
  server.progression.includes('unit === "lb" ? 5 : 2.5')
  && server.progression.includes('0.45359237')
  && spec('weeklyReview').formula.includes('lb +5、kg +2.5')
  && spec('weeklyReview').formula.includes('疼痛标记时增重被压回保持'));
check('Epley: weight x (1 + reps/30), 1-12 reps, estimate not PR',
  server.trends.includes('weight * (1 + reps / 30)')
  && server.trends.includes('reps > 12')
  && spec('actionTrends').formula.includes('重量 × (1 + 次数 / 30)')
  && spec('actionTrends').formula.includes('不是实测 PR'));
check('deload thresholds RPE 9 / RIR 1 / readiness 2, client passes no score',
  server.deload.includes('HIGH_RPE_THRESHOLD = 9')
  && server.deload.includes('LOW_RIR_THRESHOLD = 1')
  && server.deload.includes('READINESS_LOW_THRESHOLD = 2')
  && !clientSrc.includes('readiness_score')
  && spec('deload').formula.includes('本页请求没有传入 readiness 分数'));
check('week frequency: 50% of baseline, baseline >= 4, >= 2 weeks',
  server.frequency.includes('DELOAD_MAX_RATIO = 0.5')
  && server.frequency.includes('DELOAD_MIN_BASELINE_SETS = 4')
  && server.frequency.includes('BASELINE_MIN_WEEKS = 2')
  && spec('weekFrequency').formula.includes('≤ 基线 50% 且基线 ≥ 4 组'));
check('readiness: formula not held here, stale = advice date before LA today',
  server.actions.includes('tip.adviceDate < laDateKey')
  && spec('readiness').formula.includes('不在本 app 代码里，本页未知、也不重算')
  && spec('readiness').formula.includes('早于洛杉矶的今天'));
check('sample windows: recent_limit 20 stated, heatmap full history',
  clientSrc.includes('recent_limit: 20')
  && spec('weeklyReview').source.includes('最近 20 条')
  && spec('muscleHeatmap').source.includes('全部已完成历史'));
check('rest default 90s and plate greedy fill restated',
  clientSrc.includes('DEFAULT_REST_SEC = 90')
  && spec('restTimer').formula.includes('用 90 秒')
  && server.plate.includes('greedyFillPerSide')
  && spec('plateWarmup').formula.includes('从大到小贪心填片'));
check('unknowns stay unknown (prefill marker, plan coverage rotation, fallback copy)',
  spec('guidedSet').missing.includes('没有「是否预填」的标记')
  && spec('planCoverage').formula.includes('轮转模式下也仍按周安排行推算')
  && spec('routineSelector').missing.includes('不另行标注'));

// --- mutation controls: each deletion must flip a check red ---
function mutated(name, code, from, to) {
  if (!code.includes(from)) throw new Error(`mutation anchor missing: ${name}`);
  return code.replace(from, to);
}
check('mutation: deleting the kind label flips the spec audit red',
  auditSpecs(load(mutated('label', productionCode, '· 【${spec.kind}】', ''))).length > 0);
check('mutation: deleting the 来源 line flips the spec audit red',
  auditSpecs(load(mutated('source', productionCode, '    `来源：${spec.source}`,\n', ''))).length > 0);
check('mutation: deleting the 缺失项 line flips the spec audit red',
  auditSpecs(load(mutated('missing', productionCode, '    `缺失项：${spec.missing}`,\n', ''))).length > 0);
check('mutation: blanking a formula flips the spec audit red',
  auditSpecs(load(mutated('formula', productionCode, spec('dailyChecklist').formula, ''))).length > 0);
check('mutation: removing the weekly-review wiring flips the wiring audit red',
  auditWiring(mutated('wiring', clientSrc, '<ProvenanceNote id="weeklyReview"', '<span data-removed="weeklyReview"'), prod.PROVENANCE_SPECS).length > 0);
check('mutation: removing the receipt wiring flips the wiring audit red',
  auditWiring(mutated('wiring2', clientSrc, '<ProvenanceNote id="receipt"', '<span data-removed="receipt"'), prod.PROVENANCE_SPECS).length > 0);

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
