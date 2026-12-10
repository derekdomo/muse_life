// W4.2 validation — read-only recovery tip （恢复提示） on the
// workout-log start page. Evaluates the REAL production module
// (server/src/readiness-tip.ts, whole file, types stripped) over
// synthetic data only, plus the real client formatting helpers
// extracted from client/src/App.tsx, plus source-wiring checks:
//  - a valid H2.1 advice from 健康看板 (space-4) passes through
//    verbatim for all four tiers (normal / reduced / recovery /
//    insufficient): tier, status word, score, confidence, signal
//    count, reasons and missing signals are the source's own
//    values, the trigger is its first reason, and the input object
//    is never mutated;
//  - no advice (null / undefined) yields the honest insufficient
//    tip: score / confidence / signalCount stay null — never
//    0-filled — and the absence itself is named as the missing
//    signal;
//  - an advice that disagrees with the H2.1 contract (tier/status
//    mismatch, meta mismatch, a score on the insufficient tier, a
//    missing score elsewhere, an out-of-range score, a 状态期
//    status, empty reasons) is rejected whole and also surfaces
//    as 数据不足 — never "corrected" into another tier;
//  - the read-only boundary is executable: every tip carries
//    readOnly true, has no weight / sets / reps / exercise field,
//    and canReadinessTipModifyPlan is false for every tier;
//  - decideReadinessTipSave orders cache writes by the source
//    read-start version (older ignored, equal+same duplicate,
//    equal+different conflict, null payload never overwrites);
//  - mutation sensitivity: three deliberate mutations (status→tier
//    map swap, null signal count 0-filled, read-only gate forced
//    true) must each flip the behavioral suite;
//  - wiring: getDashboard returns readiness_tip built by the pure
//    module from the caller-supplied or cached advice,
//    saveReadinessTip / refreshReadinessTip form the sync channel
//    under the standing isOwnerOrSyncChannel gate, startWorkout
//    and the W3.2 engine never reference the tip, and the client
//    renders the section on the start page with a ≥44px sync
//    control and no training-writing call inside it.
// Synthetic data only: no real readiness or training record
// appears in this file.
import { readFileSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const moduleSrc = readFileSync(new URL('./server/src/readiness-tip.ts', import.meta.url), 'utf8');
const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const schemaSrc = readFileSync(new URL('./server/src/schema.ts', import.meta.url), 'utf8');
const themeSrc = readFileSync(new URL('./client/src/theme.css', import.meta.url), 'utf8');
const engineSrc = readFileSync(new URL('./server/src/progression-engine.ts', import.meta.url), 'utf8');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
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
  const bodyEnd = matchDelim(source, bodyStart, '{', '}');
  return source.slice(idx, bodyEnd + 1);
}
function loadModule(source) {
  const code = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return new Function(
    `${code}\nreturn { buildReadinessTip, validateReadinessAdvice, decideReadinessTipSave, canReadinessTipModifyPlan, READINESS_TIP_VERSION, READINESS_TIP_READ_ONLY, READINESS_TIP_META, READINESS_STATUS_TO_TIP_TIER, READINESS_TIP_TIERS };`,
  )();
}
const M = loadModule(moduleSrc);

// --- synthetic H2.1 advices (the shape space-4 produces) ---
const ADVICE = {
  normal: {
    tier: 'normal', label: '正常计划', symbol: '✓', level: 3, headline: '按计划训练即可。',
    status: '准备就绪', score: 8.5, confidence: '高', signalCount: 5,
    reasons: ['准备度状态「准备就绪」对应建议档「正常计划」（第 3 档）', '准备度分数 8.5/10', '置信度高 · 可用信号 5 项', '支撑组件：睡眠 9/10 · 昨晚睡得好'],
    missingSignals: ['呼吸率：当天没戴表'],
    date: '2026-11-02', sourceUpdatedAt: '2026-11-02T14:00:00.000Z',
  },
  reduced: {
    tier: 'reduced', label: '降强度', symbol: '▼', level: 2, headline: '降低强度或缩短时长。',
    status: '量力而行', score: 5, confidence: '中', signalCount: 4,
    reasons: ['准备度状态「量力而行」对应建议档「降强度」（第 2 档）', '准备度分数 5/10', '主要拉分组件：HRV 3/10 · 低于基线'],
    missingSignals: [],
    date: '2026-11-02', sourceUpdatedAt: '2026-11-02T14:00:00.000Z',
  },
  recovery: {
    tier: 'recovery', label: '恢复日', symbol: '○', level: 1, headline: '安排恢复日或休息。',
    status: '恢复', score: 2.5, confidence: '中', signalCount: 4,
    reasons: ['准备度状态「恢复」对应建议档「恢复日」（第 1 档）', '准备度分数 2.5/10', '主要拉分组件：睡眠 1/10 · 严重不足'],
    missingSignals: [],
    date: '2026-11-02', sourceUpdatedAt: '2026-11-02T14:00:00.000Z',
  },
  insufficient: {
    tier: 'insufficient', label: '数据不足', symbol: '—', level: 0, headline: '先补齐数据再定计划。',
    status: '数据不足', score: null, confidence: '低', signalCount: 1,
    reasons: ['准备度状态「数据不足」对应建议档「数据不足」（第 0 档）', '准备度分数暂无（数据不足，未产生分数）', '可用信号 1 项，未达到产生准备度分数所需的至少两项具备历史读数的信号', '缺失信号：HRV：还没同步完', '缺失信号：静息心率：当天没戴表'],
    missingSignals: ['HRV：还没同步完', '静息心率：当天没戴表'],
    date: '2026-11-02', sourceUpdatedAt: '2026-11-02T14:00:00.000Z',
  },
};
const clone = (value) => JSON.parse(JSON.stringify(value));

// --- behavioral suite (also run against mutants) ---
function suite(mod) {
  let failed = 0;
  const t = (name, ok) => { if (!ok) { failed++; console.log(`  suite-fail: ${name}`); } };

  // every tier passes through verbatim
  for (const key of ['normal', 'reduced', 'recovery', 'insufficient']) {
    const input = clone(ADVICE[key]);
    const before = JSON.stringify(input);
    const tip = mod.buildReadinessTip(input);
    t(`${key}: tier/label/symbol/level/headline pass through`,
      tip.tier === input.tier && tip.label === input.label && tip.symbol === input.symbol
      && tip.level === input.level && tip.headline === input.headline);
    t(`${key}: status/score/confidence/signalCount pass through`,
      tip.status === input.status && tip.score === input.score
      && tip.confidence === input.confidence && tip.signalCount === input.signalCount);
    t(`${key}: trigger is the first reason verbatim, reasons + missing preserved`,
      tip.trigger === input.reasons[0]
      && JSON.stringify(tip.reasons) === JSON.stringify(input.reasons)
      && JSON.stringify(tip.missingSignals) === JSON.stringify(input.missingSignals));
    t(`${key}: provenance carried, input never mutated`,
      tip.adviceDate === input.date && tip.sourceUpdatedAt === input.sourceUpdatedAt
      && JSON.stringify(input) === before);
    t(`${key}: read-only shape — flag set, modify gate false, no training fields`,
      tip.readOnly === true && mod.canReadinessTipModifyPlan(tip) === false
      && !('weight' in tip) && !('sets' in tip) && !('reps' in tip) && !('exerciseKey' in tip)
      && !('suggestedWeight' in tip) && tip.tipVersion === mod.READINESS_TIP_VERSION);
    t(`${key}: the source advice itself validates clean`,
      mod.validateReadinessAdvice(clone(ADVICE[key])) === null);
  }

  // honest absence: nothing synced yet
  for (const empty of [null, undefined]) {
    const tip = mod.buildReadinessTip(empty);
    t(`absence (${empty}): insufficient tier with status 数据不足`,
      tip.tier === 'insufficient' && tip.status === '数据不足' && tip.label === '数据不足'
      && tip.symbol === '—' && tip.level === 0);
    t(`absence (${empty}): score/confidence/signalCount stay null, never 0-filled`,
      tip.score === null && tip.confidence === null && tip.signalCount === null);
    t(`absence (${empty}): the absence is named as the missing signal + trigger explains it`,
      tip.missingSignals.some((entry) => entry.includes('尚未同步'))
      && tip.trigger.includes('尚无可用的准备度建议'));
    t(`absence (${empty}): still read-only`, tip.readOnly === true && mod.canReadinessTipModifyPlan(tip) === false);
  }

  // contract violations are rejected whole → honest insufficient
  const violations = {
    'tier/status mismatch': { ...clone(ADVICE.reduced), status: '准备就绪' },
    'label mismatch': { ...clone(ADVICE.normal), label: '恢复日' },
    'level mismatch': { ...clone(ADVICE.normal), level: 1 },
    'symbol mismatch': { ...clone(ADVICE.recovery), symbol: '✓' },
    'insufficient carrying a score': { ...clone(ADVICE.insufficient), score: 3 },
    'scored tier missing its score': { ...clone(ADVICE.normal), score: null },
    'score out of range': { ...clone(ADVICE.normal), score: 11 },
    'status-period status': { ...clone(ADVICE.insufficient), status: '状态期' },
    'empty reasons': { ...clone(ADVICE.normal), reasons: [] },
    'unknown tier': { ...clone(ADVICE.normal), tier: 'extreme' },
    'bad confidence': { ...clone(ADVICE.normal), confidence: '很高' },
    'fractional signal count': { ...clone(ADVICE.normal), signalCount: 2.5 },
  };
  for (const [name, bad] of Object.entries(violations)) {
    const tip = mod.buildReadinessTip(bad);
    t(`violation (${name}): validator rejects it`, mod.validateReadinessAdvice(bad) !== null);
    t(`violation (${name}): tip falls back to insufficient with null score`,
      tip.tier === 'insufficient' && tip.score === null && tip.signalCount === null
      && tip.trigger.includes('无法采用'));
  }

  // save arbitration: versions order by source read-start
  const save = (storedMs, storedPayload, incomingMs, incomingPayload) => mod.decideReadinessTipSave({
    storedSourceUpdatedAtMs: storedMs, storedPayload,
    incomingSourceUpdatedAtMs: incomingMs, incomingPayload,
  });
  t('save: first advice applies', save(null, null, 1000, '{"a":1}') === 'applied');
  t('save: a no-advice read never overwrites (even an empty cache stays a no-write)',
    save(1000, '{"a":1}', 2000, null) === 'ignored' && save(null, null, 2000, null) === 'ignored');
  t('save: an older read-start is ignored', save(2000, '{"a":1}', 1000, '{"a":2}') === 'ignored');
  t('save: equal version + same payload is a duplicate', save(1000, '{"a":1}', 1000, '{"a":1}') === 'duplicate');
  t('save: equal version + different payload is a conflict (first writer stands)',
    save(1000, '{"a":1}', 1000, '{"a":2}') === 'conflict');
  t('save: a newer read-start applies', save(1000, '{"a":1}', 2000, '{"a":2}') === 'applied');
  return failed;
}

// --- the real module passes the whole suite ---
{
  const failed = suite(M);
  check('behavioral suite: the real module passes every assertion', failed === 0, `${failed} failed`);
  check('tip version is a positive integer + read-only constant is true',
    Number.isInteger(M.READINESS_TIP_VERSION) && M.READINESS_TIP_VERSION >= 1 && M.READINESS_TIP_READ_ONLY === true);
  check('tier meta is the H2.1 contract (symbol + label + level for all four tiers)',
    M.READINESS_TIP_META.normal.symbol === '✓' && M.READINESS_TIP_META.normal.level === 3
    && M.READINESS_TIP_META.reduced.symbol === '▼' && M.READINESS_TIP_META.reduced.level === 2
    && M.READINESS_TIP_META.recovery.symbol === '○' && M.READINESS_TIP_META.recovery.level === 1
    && M.READINESS_TIP_META.insufficient.symbol === '—' && M.READINESS_TIP_META.insufficient.level === 0
    && M.READINESS_TIP_META.insufficient.label === '数据不足');
  check('status map is the H2.1 map, with 状态期 deliberately absent',
    M.READINESS_STATUS_TO_TIP_TIER['准备就绪'] === 'normal' && M.READINESS_STATUS_TO_TIP_TIER['全力以赴'] === 'normal'
    && M.READINESS_STATUS_TO_TIP_TIER['量力而行'] === 'reduced' && M.READINESS_STATUS_TO_TIP_TIER['恢复'] === 'recovery'
    && M.READINESS_STATUS_TO_TIP_TIER['数据不足'] === 'insufficient' && !('状态期' in M.READINESS_STATUS_TO_TIP_TIER));
}

// --- mutation sensitivity: deliberate mutants must flip the suite ---
{
  const mutants = [
    ['status→tier map swap （量力而行→recovery)', moduleSrc.replace('"量力而行": "reduced"', '"量力而行": "recovery"')],
    ['no-advice signal count 0-filled', moduleSrc.replace('signalCount: null,', 'signalCount: 0,')],
    ['read-only gate forced open', moduleSrc.replace('return false;\n}\n', 'return true;\n}\n')],
  ];
  for (const [name, mutantSrc] of mutants) {
    check(`mutant source actually differs (${name})`, mutantSrc !== moduleSrc);
    let flipped = false;
    try {
      flipped = suite(loadModule(mutantSrc)) > 0;
    } catch {
      flipped = true; // a mutant that breaks evaluation also flips the suite
    }
    check(`mutant flips the suite (${name})`, flipped);
  }
}

// --- real client formatting helpers ---
{
  const helpers = new Function(
    `${stripTypeScriptTypes(extractFunction(clientSrc, 'readinessTipScoreText'))}\n${stripTypeScriptTypes(extractFunction(clientSrc, 'readinessTipMetaLine'))}\nreturn { readinessTipScoreText, readinessTipMetaLine };`,
  )();
  check('client: a null score renders as missing, never 0/10',
    helpers.readinessTipScoreText({ score: null }).includes('暂无')
    && !helpers.readinessTipScoreText({ score: null }).includes('0/10'));
  check('client: a real score renders with its number',
    helpers.readinessTipScoreText({ score: 8.5 }) === '准备度分数 8.5/10');
  check('client: meta line carries symbol + label + level + status together',
    helpers.readinessTipMetaLine({ symbol: '▼', label: '降强度', level: 2, status: '量力而行' })
      === '▼ 降强度 · 第 2 档 · 准备度状态「量力而行」');
}

// --- wiring ---
{
  check('server: actions.ts imports the pure tip module',
    serverSrc.includes('from "./readiness-tip"') && serverSrc.includes('buildReadinessTip'));
  check('server: dashboard response carries the additive optional readiness_tip',
    serverSrc.includes('readiness_tip: readinessTipResponse.optional()'));
  check('server: readiness_tip response is read-only by construction (literal true, nullable measures)',
    serverSrc.includes('read_only: z.literal(true)')
    && serverSrc.includes('score: z.number().nullable()')
    && serverSrc.includes('signal_count: z.number().nullable()'));
  const dashBegin = serverSrc.indexOf('getDashboard: defineAction');
  const dashEnd = serverSrc.indexOf('saveReadinessTip: defineAction');
  const dashSlice = serverSrc.slice(dashBegin, dashEnd);
  check('server: getDashboard builds the tip from caller-supplied or cached advice',
    dashSlice.includes('buildReadinessTip(') && dashSlice.includes('loadStoredReadinessAdvice(ctx)')
    && dashSlice.includes('args.readiness_advice'));
  check('server: getDashboard request accepts the additive optional readiness_advice',
    dashSlice.includes('readiness_advice: readinessAdviceInputSchema.optional()'));
  const saveBegin = dashEnd;
  const saveEnd = serverSrc.indexOf('refreshReadinessTip: defineAction');
  const saveSlice = serverSrc.slice(saveBegin, saveEnd);
  check('server: saveReadinessTip is gated by the standing sync-channel gate (L0.1 unchanged)',
    saveSlice.includes('isOwnerOrSyncChannel(ctx)') && !saveSlice.includes('if (!isOwner(ctx))'));
  check('server: save validates against the H2.1 contract + arbitrates by read-start version',
    saveSlice.includes('validateReadinessAdvice(args.advice)') && saveSlice.includes('decideReadinessTipSave({'));
  check('server: save writes only the tip cache (no workout / plan / set table touched)',
    saveSlice.includes('schema.readinessTipSnapshot')
    && !saveSlice.includes('schema.workouts') && !saveSlice.includes('schema.planExercises')
    && !saveSlice.includes('schema.workoutSets'));
  const refreshEnd = serverSrc.indexOf('startWorkout: defineAction');
  const refreshSlice = serverSrc.slice(saveEnd, refreshEnd);
  check('server: refresh spawns the sync task bound to saveReadinessTip',
    refreshSlice.includes('ctx.agent.spawnTask(readinessTipSyncPrompt(attemptId)')
    && refreshSlice.includes('expectsAction: "saveReadinessTip"'));
  check('server: the sync prompt names space-4 as the only source + the read-start version rule',
    serverSrc.includes('slug space-4') && serverSrc.includes('record the current instant as readStartedAt'));
  const startSlice = serverSrc.slice(refreshEnd, serverSrc.indexOf('updateSet: defineAction'));
  check('red line: startWorkout never references the tip (prefill untouched)',
    !startSlice.includes('readiness_tip') && !startSlice.includes('buildReadinessTip')
    && !startSlice.includes('readinessTip'));
  check('red line: the W3.2 progression engine never references the tip',
    !engineSrc.includes('readiness') && !engineSrc.includes('ReadinessTip'));
  check('schema: the additive one-row cache table exists',
    schemaSrc.includes('readinessTipSnapshot') && schemaSrc.includes('"readiness_tip_snapshot"'));
  check('migration: 0011 creates the cache table additively',
    existsSync(new URL('./drizzle/0011_add_readiness_tip_snapshot.sql', import.meta.url))
    && readFileSync(new URL('./drizzle/0011_add_readiness_tip_snapshot.sql', import.meta.url), 'utf8')
      .includes('CREATE TABLE IF NOT EXISTS readiness_tip_snapshot'));
  check('client: StartScreen renders the section + App passes the server tip',
    clientSrc.includes('<ReadinessTipSection tip={readinessTip} sync={readinessSync} />')
    && clientSrc.includes('readinessTip={dashboard.data.readiness_tip}'));
  const tipBegin = clientSrc.indexOf('function ReadinessTipSection');
  const tipEnd = clientSrc.indexOf('function CompletionReceipt');
  const tipSlice = clientSrc.slice(tipBegin, tipEnd);
  check('client: the tip section shows symbol + label + level, trigger and missing signals',
    tipSlice.includes('tip.symbol') && tipSlice.includes('tip.label') && tipSlice.includes('第 {tip.level} 档')
    && tipSlice.includes('依据：{tip.trigger}') && tipSlice.includes('tip.missing_signals'));
  check('client: the tip section states the read-only boundary in public wording',
    tipSlice.includes('不会自动修改重量、组数、完成状态或训练计划'));
  check('client: the tip section makes no training-writing or starting call',
    !tipSlice.includes('api.startWorkout') && !tipSlice.includes('api.updatePlan')
    && !tipSlice.includes('api.updateSet') && !tipSlice.includes('api.completeWorkout'));
  check('client: the only tip control re-syncs the advice itself',
    tipSlice.includes('api.refreshReadinessTip({})') && tipSlice.includes('aria-label="同步恢复提示"'));
  check('client: the section is labelled for assistive tech',
    tipSlice.includes('aria-label="恢复提示"'));
  check('theme: the sync control meets the 44px minimum touch target',
    /\.readiness-tip-refresh\s*\{[^}]*min-height:\s*44px/.test(themeSrc)
    && /\.readiness-tip-reasons > summary\s*\{[^}]*min-height:\s*44px/.test(themeSrc));
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
