// H1.1-H1.8 readiness credibility validation.
// Runs the REAL production functions extracted verbatim from
// server/src/actions.ts (calculateReadiness and its helpers), the pure
// status-mode module, and the pure readiness-advice module over synthetic
// fixtures only — invented 2031 dates and values, nothing here is a real
// health record, and no real sync, database, or archive is touched.
// Covers the seven acceptance fixtures (normal, only two low-weight
// signals, HRV+RHR both abnormal, sleep debt over 3 h, sleep missing,
// morning-check-in downgrade, crossing Monday) plus baseline exclusion of
// the scored day/night, 13 vs 14 valid days, the 28-calendar-day window,
// extreme-value robustness (median/MAD), the 60% gate boundary, no core
// signal, the sleep-missing cap, radar null gaps, component measurement
// dates, and every confidence factor. Four source mutations are actually
// run (current night into the sleep baseline, the 60% gate removed, radar
// missing back to 5, the sleep-missing cap removed) and asserted to flip
// outcomes. The morning-check-in handler itself needs a database, so its
// one-row-per-date upsert shape is pinned by source assertions while the
// conservative-only effect is run through the production function.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
const statusSrc = readFileSync(new URL('./server/src/status-mode.ts', import.meta.url), 'utf8');
const adviceSrc = readFileSync(new URL('./server/src/readiness-advice.ts', import.meta.url), 'utf8');
const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');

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
  const idx = source.search(new RegExp(`function ${name}\\b`));
  if (idx < 0) throw new Error(`function ${name} not found`);
  const openParen = source.indexOf('(', idx);
  const closeParen = matchDelim(source, openParen, '(', ')');
  let bodyStart = source.indexOf('{', closeParen);
  while (bodyStart >= 0) {
    let prev = bodyStart - 1;
    while (prev > closeParen && /\s/.test(source[prev])) prev--;
    if (source[prev] !== ':') break;
    bodyStart = source.indexOf('{', matchDelim(source, bodyStart, '{', '}'));
  }
  if (bodyStart < 0) throw new Error(`function ${name} body not found`);
  return source.slice(idx, matchDelim(source, bodyStart, '{', '}') + 1);
}

const FN_NAMES = [
  'clamp', 'round', 'signed', 'totalSleepHours', 'shiftDate', 'mondayWeekStart',
  'convertVolumeToUnit', 'sumWorkoutVolumeInUnit', 'fieldCoverageStatus', 'fieldMissingLabel',
  'medianOf', 'robustStats', 'readinessGateFailures', 'readinessConfidence',
  'scoreFromZ', 'tierFor', 'downgradeOneTier', 'bedtimeMinutes', 'calculateReadiness',
];
function buildFns(src) {
  const consts = src.match(/^const (LB_TO_KG|READINESS_BASELINE_WINDOW_DAYS|READINESS_BASELINE_MIN_DAYS) = .*;$/gm) ?? [];
  if (consts.length !== 3) throw new Error(`expected 3 constants, got ${consts.length}`);
  const statusCode = stripTypeScriptTypes(statusSrc.replace(/^export /gm, ''));
  const code = `${consts.join('\n')}\n${FN_NAMES.map((n) => extractFunction(src, n)).join('\n')}`;
  return new Function(`${statusCode}\n${stripTypeScriptTypes(code)}\nreturn { calculateReadiness, robustStats, readinessGateFailures, readinessConfidence, suppressReadinessForStatus };`)();
}
const F = buildFns(serverSrc);
const advice = new Function(`${stripTypeScriptTypes(adviceSrc.replace(/^export /gm, ''))}\nreturn { buildReadinessAdvice };`)();

// ------------------------------------------------------------ fixtures
const DATA = '2031-03-19'; // invented latest completed day (Wednesday)
const TODAY = '2031-03-20'; // invented readiness morning
const NOW = new Date('2031-03-20T17:00:00.000Z');
function shift(date, days) {
  const parsed = new Date(`${date}T12:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}
const coverage = (overrides = {}) => Object.fromEntries(
  ['steps', 'restingHr', 'hrv', 'sleep', 'respiratoryRate', 'workouts']
    .map((key) => [key, { status: overrides[key] ?? 'complete', reason: '合成夹具', date: DATA }]),
);
// Alternating baseline values with known medians: RHR 60, HRV ln-centre of
// 40/50, respiratory 15, exercise 30, sleep 7.5 h at 23:00.
function dailyRows(dataDate, days = 28, mutate = null) {
  const rows = Array.from({ length: days }, (_, i) => ({
    date: shift(dataDate, i - days),
    steps: 8000, activeKcal: 300,
    exerciseMinutes: i % 2 ? 40 : 20,
    restingHr: i % 2 ? 62 : 58,
    hrvMs: i % 2 ? 50 : 40,
    respiratoryRate: i % 2 ? 16 : 14,
    weightKg: null, swimMeters: null, hrMax: 120,
  }));
  if (mutate) mutate(rows);
  rows.push({ date: dataDate, steps: 8000, activeKcal: 300, exerciseMinutes: 30, restingHr: 60, hrvMs: 45, respiratoryRate: 15, weightKg: null, swimMeters: null, hrMax: 120 });
  return rows;
}
const sleepRow = (date, hours, overrides = {}) => ({
  date, start: '23:00', end: '07:00', totalHours: hours,
  coreHours: null, deepHours: null, remHours: null, awakeMinutes: 20,
  quality: 80, awakenings: 1, efficiency: 90, ...overrides,
});
function sleepRows(today, nights = 28, current = 7.5, mutate = null) {
  const rows = Array.from({ length: nights }, (_, i) => sleepRow(shift(today, i - nights), i % 2 ? 8 : 7));
  if (mutate) mutate(rows);
  if (current !== null) rows.push(sleepRow(today, current));
  return rows;
}
function snap(overrides = {}) {
  const dataDate = overrides.dataDate ?? DATA;
  const today = overrides.today ?? TODAY;
  return {
    dataDate,
    updatedAt: '2031-03-20T15:00:00.000Z',
    timezone: 'America/Los_Angeles',
    coverageIncomplete: false,
    fieldCoverage: coverage(),
    restingHr: { value: 60, baseline: 60, usualMin: 57, usualMax: 63, status: '正常' },
    hrv: { value: 45, baseline: 45, usualMin: 38, usualMax: 52, status: '正常' },
    respiratoryRate: { value: 15, status: '正常' },
    sleep: { bedtime: '23:00', wakeTime: '07:00', inBedHours: 7.5, coreHours: null, deepHours: null, remHours: null, awakeMinutes: 20, quality: 80, efficiency: 90, awakenings: 1, status: '正常' },
    morningReference: { date: today, hrvMs: 46, avgHrBpm: 66 },
    strengthTraining: { updatedAt: null, displayUnit: 'lb', workouts: [], weeklyTrend: [], note: '合成夹具' },
    historyDaily: dailyRows(dataDate),
    historySleeps: sleepRows(today),
    ...overrides.snapshot,
  };
}
const run = (snapshot, feeling = null, periods = [], now = NOW, fns = F) =>
  fns.calculateReadiness(snapshot, snapshot.morningReference?.date ?? TODAY, feeling, periods, now);
const comp = (result, key) => result.components.find((c) => c.key === key);
const dim = (result, key) => result.radar.find((d) => d.key === key);

// ------------------------------------------------------------ (1) normal
const normal = run(snap());
check('normal: definite grade with all six signals, 100% available weight, no gate failures',
  normal.score !== null && normal.objectiveScore !== null && normal.signalCount === 6
  && normal.availableWeightPercent === 100 && normal.gateFailures.length === 0,
  `score ${normal.score} status ${normal.status}`);
check('normal: near-baseline signals land mid-scale (准备就绪), confidence 高 with every factor named',
  normal.status === '准备就绪' && normal.confidence === '高'
  && normal.confidenceBasis.includes('可用权重 100.0%') && normal.confidenceBasis.includes('核心信号 2/2')
  && normal.confidenceBasis.includes('coverage') && normal.confidenceBasis.includes('数据年龄 2 小时'));
check('normal: H1.6 label names the previous completed day and its signals',
  normal.referenceLabel.includes(`基于上一完整日（${DATA}）的恢复参考`) && normal.referenceLabel.includes('HRV'));
check('normal: every component carries its measurement date/window',
  comp(normal, 'hrv').measuredWindow === `${DATA}（上一完整日）`
  && comp(normal, 'restingHr').measuredWindow === `${DATA}（上一完整日）`
  && comp(normal, 'respiratoryRate').measuredWindow === `${DATA}（上一完整日）`
  && comp(normal, 'lastSleep').measuredWindow === `${TODAY} 今晨结束的睡眠`
  && comp(normal, 'sleepBank').measuredWindow.includes('近 7 晚') && comp(normal, 'sleepBank').measuredWindow.includes(TODAY)
  && comp(normal, 'trainingLoad').measuredWindow === `${shift(DATA, -6)} 至 ${DATA}（近 7 天）`);
check('normal: baselines state the 28-day window, valid count, median and robust scale',
  comp(normal, 'restingHr').baseline.includes('28 天窗 28 个有效日') && comp(normal, 'restingHr').baseline.includes('中位数 60.0')
  && comp(normal, 'lastSleep').baseline.includes('28 天窗 28 个有效晚'));
check('normal: radar dimensions are real numbers, none defaulted',
  normal.radar.every((d) => typeof d.score === 'number'));

// ------------------------------------------------------------ (2) two low-weight signals
const lowWeight = run(snap({ snapshot: {
  hrv: { value: null, baseline: 45, usualMin: 38, usualMax: 52, status: '数据缺失' },
  restingHr: { value: null, baseline: 60, usualMin: 57, usualMax: 63, status: '数据缺失' },
  historySleeps: [],
} }));
check('two low-weight signals: 数据不足, score AND objectiveScore null, weight and core gates named',
  lowWeight.status === '数据不足' && lowWeight.score === null && lowWeight.objectiveScore === null
  && lowWeight.signalCount === 2 && lowWeight.availableWeightPercent === 20.5
  && lowWeight.gateFailures.some((g) => g.includes('60%')) && lowWeight.gateFailures.some((g) => g.includes('核心信号'))
  && lowWeight.summary.includes('缺 HRV、静息心率'));
check('two low-weight signals: advice consumer sees insufficient, never a definite tier',
  advice.buildReadinessAdvice({ status: lowWeight.status, score: lowWeight.score, confidence: lowWeight.confidence, signalCount: lowWeight.signalCount, adjustments: lowWeight.adjustments, components: lowWeight.components }).tier === 'insufficient');
check('two low-weight signals: radar sleep/recovery are null gaps, movement stays real',
  dim(lowWeight, 'sleep').score === null && dim(lowWeight, 'recovery').score === null && typeof dim(lowWeight, 'movement').score === 'number');

// ------------------------------------------------------------ (3) HRV+RHR both abnormal
const abnormal = run(snap({ snapshot: {
  hrv: { value: 30, baseline: 45, usualMin: 38, usualMax: 52, status: '偏低' },
  restingHr: { value: 68, baseline: 60, usualMin: 57, usualMax: 63, status: '偏高' },
} }));
check('HRV+RHR abnormal: both z below -0.5 and the one-tier downgrade adjustment is stated',
  comp(abnormal, 'hrv').zScore < -0.5 && comp(abnormal, 'restingHr').zScore < -0.5
  && abnormal.adjustments.includes('HRV 被压制且静息心率升高：降一档')
  && abnormal.score !== null && abnormal.objectiveScore !== null && abnormal.score <= abnormal.objectiveScore,
  `hrv z ${comp(abnormal, 'hrv').zScore?.toFixed(2)} rhr z ${comp(abnormal, 'restingHr').zScore?.toFixed(2)} score ${abnormal.score}`);

// ------------------------------------------------------------ (4) sleep debt > 3 h
const debt = run(snap({ snapshot: {
  historySleeps: sleepRows(TODAY, 28, 6, (rows) => rows.forEach((row, i) => { row.totalHours = i < 22 ? 8 : 6; })),
} }));
check('sleep debt > 3 h: real recent-7-night debt against the current-night-free need, downgrade stated',
  debt.sleepDebtHours !== null && debt.sleepDebtHours > 3
  && debt.adjustments.includes('7 天睡眠债超过 3 小时：降一档')
  && comp(debt, 'sleepBank').baseline.includes('排除当晚后'),
  `debt ${debt.sleepDebtHours}`);

// ------------------------------------------------------------ (5) sleep missing
const noSleep = run(snap({ snapshot: {
  hrv: { value: 80, baseline: 45, usualMin: 38, usualMax: 52, status: '偏高' },
  restingHr: { value: 50, baseline: 60, usualMin: 57, usualMax: 63, status: '偏低' },
  historySleeps: sleepRows(TODAY, 28, null),
  fieldCoverage: coverage({ sleep: 'missing' }),
} }));
check('sleep missing: lastSleep component missing (earlier night never scored as 昨晚), window says so',
  comp(noSleep, 'lastSleep').score === null && comp(noSleep, 'lastSleep').raw === '无记录'
  && comp(noSleep, 'lastSleep').measuredWindow === `${TODAY} 今晨无睡眠 session`
  && comp(noSleep, 'lastSleep').detail.includes('不沿用更早一晚'));
check('sleep missing: strong core signals still cannot reach 全力以赴 — capped 7.9 with the cap in adjustments, confidence not 高',
  noSleep.objectiveScore !== null && noSleep.objectiveScore >= 8 && noSleep.score === 7.9
  && noSleep.status === '准备就绪' && noSleep.confidence !== '高'
  && noSleep.adjustments.some((a) => a.includes('封顶 7.9')),
  `objective ${noSleep.objectiveScore} score ${noSleep.score} confidence ${noSleep.confidence}`);

// ------------------------------------------------------------ (6) morning check-in
const checkedDown = run(snap(), 3);
const checkedUp = run(snap(), 10);
const checkedAgain = run(snap(), 3);
check('check-in: feeling 3 conservatively downgrades to 3 with the adjustment stated',
  checkedDown.score === 3 && checkedDown.adjustments.some((a) => a.includes('主观晨检 3/10')));
check('check-in: feeling 10 never raises the score above the objective result',
  checkedUp.score === normal.score && !checkedUp.adjustments.some((a) => a.includes('主观晨检')));
check('check-in: re-applying the same feeling is idempotent (identical readiness)',
  JSON.stringify(checkedAgain) === JSON.stringify(checkedDown));
check('check-in source: one row per date via onConflictDoUpdate on the date key, client saves against readiness.date',
  serverSrc.includes('.onConflictDoUpdate({ target: schema.morningCheckin.date')
  && clientSrc.includes('saveFeeling.mutate({ date: readiness.date, feeling, tags })') && clientSrc.includes('api.saveMorningCheckin(vars)'));

// ------------------------------------------------------------ (7) crossing Monday
const MONDAY = '2031-03-17'; // a Monday
const mondaySnap = snap({ dataDate: MONDAY, today: '2031-03-18', snapshot: {
  updatedAt: '2031-03-18T15:00:00.000Z',
  strengthTraining: { updatedAt: null, displayUnit: 'lb', weeklyTrend: [], note: '合成夹具', workouts: [
    { id: 'sun', date: '2031-03-16', startedAt: '2031-03-16T18:00:00.000Z', completedAt: null, status: 'completed', routine: 'push', unit: 'lb', durationMinutes: 60, completedSets: 3, totalSets: 3, totalVolume: 1000, exercises: [] },
    { id: 'mon', date: MONDAY, startedAt: '2031-03-17T18:00:00.000Z', completedAt: null, status: 'completed', routine: 'pull', unit: 'lb', durationMinutes: 60, completedSets: 3, totalSets: 3, totalVolume: 2000, exercises: [] },
  ] },
} });
const monday = F.calculateReadiness(mondaySnap, '2031-03-18', null, [], new Date('2031-03-18T17:00:00.000Z'));
check('crossing Monday: graded normally; 本周力量 counts only the Monday session (2,000, not Sunday+Monday), 7-day window crosses the week',
  monday.score !== null && comp(monday, 'trainingLoad').detail.includes('本周力量 2,000 lb')
  && comp(monday, 'trainingLoad').measuredWindow === `2031-03-11 至 ${MONDAY}（近 7 天）`,
  comp(monday, 'trainingLoad').detail);

// ------------------------------------------------------------ baseline exclusion / windows
const extremeCurrentDay = snap();
extremeCurrentDay.historyDaily = extremeCurrentDay.historyDaily.map((row) =>
  row.date === DATA ? { ...row, hrvMs: 500, restingHr: 120, respiratoryRate: 40 } : row);
check('H1.1: the scored completed day never enters its own daily baseline (extreme dataDate row changes nothing)',
  JSON.stringify(run(extremeCurrentDay)) === JSON.stringify(normal));
const shortNight = run(snap({ snapshot: { historySleeps: sleepRows(TODAY, 28, 3) } }));
check('H1.1/H1.7: the current night never enters sleepStats/need (3 h night, need stays the 7.5 h median)',
  comp(shortNight, 'lastSleep').baseline.includes('个人需求（中位数） 7.5 小时')
  && comp(shortNight, 'sleepBank').baseline.includes('每日需求 7.5 小时'));
const older = snap();
older.historyDaily = [
  { date: shift(DATA, -35), steps: 1, activeKcal: 1, exerciseMinutes: 500, restingHr: 120, hrvMs: 500, respiratoryRate: 40, weightKg: null, swimMeters: null, hrMax: 120 },
  { date: shift(DATA, -29), steps: 1, activeKcal: 1, exerciseMinutes: 500, restingHr: 120, hrvMs: 500, respiratoryRate: 40, weightKg: null, swimMeters: null, hrMax: 120 },
  ...older.historyDaily,
];
older.historySleeps = [sleepRow(shift(TODAY, -29), 2), ...older.historySleeps];
check('H1.7: rows older than the 28-calendar-day window never enter a baseline',
  JSON.stringify(run(older)) === JSON.stringify(normal));
const thirteen = run(snap({ snapshot: { historyDaily: dailyRows(DATA, 28, (rows) => rows.forEach((row, i) => { if (i < 15) row.hrvMs = null; })) } }));
const fourteen = run(snap({ snapshot: { historyDaily: dailyRows(DATA, 28, (rows) => rows.forEach((row, i) => { if (i < 14) row.hrvMs = null; })) } }));
check('H1.7: 13 valid days = no HRV baseline; 14 valid days = baseline成立',
  comp(thirteen, 'hrv').zScore === null && comp(thirteen, 'hrv').baseline.includes('有效日 13/14')
  && comp(fourteen, 'hrv').zScore !== null && comp(fourteen, 'hrv').baseline.includes('14 个有效日'));
const thirteenNights = run(snap({ snapshot: { historySleeps: sleepRows(TODAY, 13, 7.5) } }));
check('H1.7: 13 valid nights = no sleep baseline, sleep components honestly missing',
  comp(thirteenNights, 'lastSleep').zScore === null && comp(thirteenNights, 'lastSleep').baseline.includes('有效晚 13/14'));
{
  const values = [...Array(14).fill(58), ...Array(13).fill(62), 120];
  const robust = F.robustStats(values, 1);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
  check('H1.7 robustness: one extreme day (120) leaves median 60 and MAD scale ~3.0 while SD balloons past 10 — anomaly z stays visible',
    robust.center === 60 && robust.scale < 3.5 && sd > 10 && (68 - robust.center) / robust.scale > 2.5,
    `scale ${robust.scale.toFixed(2)} sd ${sd.toFixed(1)}`);
  check('H1.7 zero MAD: a perfectly regular series uses the deterministic floor, never the current value',
    F.robustStats(Array(14).fill(60), 1).scale === 1 && F.robustStats(Array(13).fill(60), 1) === null);
}
const statusPeriod = [{ id: 1, mode: '生病', startDate: shift(DATA, -28), endDate: shift(DATA, -14) }];
const statusExcluded = run(snap(), null, statusPeriod);
check('H4.4 kept: status dates leave the baseline (15 status days -> 13 valid, HRV baseline gone)',
  comp(statusExcluded, 'hrv').zScore === null && comp(statusExcluded, 'hrv').baseline.includes('有效日 13/14'));
check('H4.4+H1.8: suppressed readiness radar is null, never 5',
  F.suppressReadinessForStatus(normal, [{ id: 2, mode: '旅行', startDate: TODAY, endDate: TODAY }]).radar.every((d) => d.score === null));

// ------------------------------------------------------------ gates
check('H1.2 gate boundary: 59.9% fails, exactly 60.0% passes (pure gate; no weight subset sums to exactly 60%)',
  F.readinessGateFailures(3, 59.9, 1).length === 1 && F.readinessGateFailures(3, 60, 1).length === 0
  && F.readinessGateFailures(1, 100, 2).length === 1 && F.readinessGateFailures(4, 80, 0).some((g) => g.includes('核心信号')));
const coreOnly = run(snap({ snapshot: {
  respiratoryRate: { value: null, status: '数据缺失' },
  historySleeps: [],
  historyDaily: dailyRows(DATA, 28, (rows) => rows.forEach((row) => { row.exerciseMinutes = null; })),
} }));
check('H1.2 integration: HRV+RHR alone = 59.0% < 60%, 数据不足 with the weight gate named',
  coreOnly.availableWeightPercent === 59 && coreOnly.status === '数据不足' && coreOnly.score === null
  && coreOnly.gateFailures.some((g) => g.includes('可用权重 59.0%')));
const corePlusResp = run(snap({ snapshot: {
  historySleeps: [],
  historyDaily: dailyRows(DATA, 28, (rows) => rows.forEach((row) => { row.exerciseMinutes = null; })),
} }));
check('H1.2 integration: HRV+RHR+respiratory = 64.1% passes the gate (sleep cap still applies)',
  corePlusResp.availableWeightPercent === 64.1 && corePlusResp.score !== null && corePlusResp.gateFailures.length === 0);

// ------------------------------------------------------------ confidence factors
const partial = run(snap({ snapshot: { fieldCoverage: coverage({ hrv: 'partial' }) } }));
check('H1.8 confidence: partial coverage behind an available component caps at 中 and is named',
  partial.confidence === '中' && partial.confidenceBasis.includes('HRV还没同步完'));
const legacy = snap(); delete legacy.fieldCoverage;
check('H1.8 confidence: legacy snapshot without per-field coverage caps at 中 （旧快照未确认）',
  run(legacy).confidence === '中' && run(legacy).confidenceBasis.includes('旧快照未确认'));
check('H1.8 confidence: data 30 h old caps at 中, 50 h old is 低',
  run(snap(), null, [], new Date('2031-03-21T21:00:00.000Z')).confidence === '中'
  && run(snap(), null, [], new Date('2031-03-22T17:00:00.000Z')).confidence === '低');
const oneCore = run(snap({ snapshot: { hrv: { value: null, baseline: 45, usualMin: 38, usualMax: 52, status: '数据缺失' } } }));
check('H1.8 confidence: a single core signal caps at 中 even with sleep present',
  oneCore.confidence === '中' && oneCore.confidenceBasis.includes('核心信号 1/2'));
check('H1.8 confidence: below-gate days are 低',
  lowWeight.confidence === '低');

// ------------------------------------------------------------ morning reference honesty
const morningExtreme = snap({ snapshot: { morningReference: { date: TODAY, hrvMs: 999, avgHrBpm: 200 } } });
check('H1.6: morningReference.avgHrBpm/hrvMs never enter readiness (extreme morning reference changes nothing)',
  JSON.stringify(run(morningExtreme)) === JSON.stringify(normal));

// ------------------------------------------------------------ source contracts
check('source: historySleeps cap 35 in schema, normalization, and sync prompt (40-day query, 35 main sleep days)',
  serverSrc.includes('historySleeps: z.array(sleepHistorySchema).max(35)')
  && serverSrc.includes('latest 40 calendar days and retain the latest 35 main sleep days')
  && serverSrc.includes('historySleeps at 35') && !serverSrc.includes('historySleeps at 14'));
check('source: no unsourced absolute claim remains （最准 deleted); method detail carries formula/window/gates/confidence basis',
  !clientSrc.includes('最准') && clientSrc.includes('28 个日历日的滚动窗') && clientSrc.includes('至少 14 个有效日/晚')
  && clientSrc.includes('可用权重至少 60%') && clientSrc.includes('readiness.confidenceBasis')
  && clientSrc.includes('component.measuredWindow') && clientSrc.includes('实际可用信号'));
check('source: client radar draws gaps with 不可用 words and never a neutral 5',
  clientSrc.includes('function ReadinessRadar') && clientSrc.includes('不可用') && clientSrc.includes('radar-axis-missing'));
check('source: fallback sleep night is labelled with its real date, never 昨晚',
  clientSrc.includes('最近一晚睡眠') && serverSrc.includes('sleepSessionDate: selectedSleep?.date ?? null'));
check('source: L0.1/owner gates and weights untouched',
  serverSrc.includes('function isOwnerOrSyncChannel') && serverSrc.includes('weight: 32.5')
  && serverSrc.includes('weight: 25,') && serverSrc.includes('if (score < 8) return "准备就绪";'));

// ------------------------------------------------------------ mutations (really run)
function mutated(label, from, to) {
  if (!serverSrc.includes(from)) throw new Error(`mutation anchor missing: ${label}`);
  return buildFns(serverSrc.replace(from, to));
}
{
  const M = mutated('current night into baseline',
    'row.date >= shiftDate(readinessDate, -READINESS_BASELINE_WINDOW_DAYS) && row.date < readinessDate',
    'row.date >= shiftDate(readinessDate, -READINESS_BASELINE_WINDOW_DAYS) && row.date <= readinessDate');
  const out = run(snap({ snapshot: { historySleeps: sleepRows(TODAY, 28, 3) } }), null, [], NOW, M);
  check('mutation: current night into the sleep baseline flips the need away from 7.5 h',
    !comp(out, 'lastSleep').baseline.includes('个人需求（中位数） 7.5 小时'), comp(out, 'lastSleep').baseline);
}
{
  const M = mutated('60% gate removed', 'if (availableWeightPercent < 60)', 'if (availableWeightPercent < 0)');
  const out = run(snap({ snapshot: {
    respiratoryRate: { value: null, status: '数据缺失' }, historySleeps: [],
    historyDaily: dailyRows(DATA, 28, (rows) => rows.forEach((row) => { row.exerciseMinutes = null; })),
  } }), null, [], NOW, M);
  check('mutation: removing the 60% gate grades the 59.0% day', out.score !== null && out.status !== '数据不足');
}
{
  const M = mutated('radar missing back to 5',
    'return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;',
    'return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : 5;');
  const out = run(snap({ snapshot: { historySleeps: [] } }), null, [], NOW, M);
  check('mutation: radar missing back to 5 fabricates the sleep dimension', dim(out, 'sleep').score === 5);
}
{
  const M = mutated('sleep cap removed', 'score = Math.min(score, 7.9);', 'score = score;');
  const out = run(snap({ snapshot: {
    hrv: { value: 80, baseline: 45, usualMin: 38, usualMax: 52, status: '偏高' },
    restingHr: { value: 50, baseline: 60, usualMin: 57, usualMax: 63, status: '偏低' },
    historySleeps: sleepRows(TODAY, 28, null),
  } }), null, [], NOW, M);
  check('mutation: removing the sleep-missing cap yields 全力以赴', out.status === '全力以赴');
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
