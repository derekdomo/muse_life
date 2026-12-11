// H0.1 + H0.2 + AUDIT-07 (space-4) validation: per-field coverage
// replaces the single global coverageIncomplete judgement.
// Runs the REAL production functions extracted verbatim from
// server/src/actions.ts (derivedCoverageIncomplete /
// normalizeCoverageSnapshot / fieldCoverageStatus / fieldMissingLabel /
// fieldCoverageGated / buildGamePlan and its helpers) and
// client/src/App.tsx (todayConclusion / heroSourceStatus) over
// synthetic fixtures only — invented dates and values, nothing here is
// a real health record, and no real sync is triggered.
//
// The per-field STATUS itself is produced by the sync agent under
// HEALTH_SYNC_PROMPT (the server never sees the upstream queries), so
// the producer rules — own-query-only, current partial day never
// contaminates completed-day fields, workout complete-0 = complete,
// unavailable only when explicitly reported — are pinned here as
// prompt-contract assertions, while everything the server/client
// derive from those statuses is executed for real. Three source
// mutations are actually run (missing counted as incomplete, the
// single-field label reading the global flag, the settlement gate
// reverted to global) and asserted to flip outcomes.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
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
  const idx = source.search(new RegExp(`function ${name}\\(`));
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
function extractConst(source, name) {
  const idx = source.search(new RegExp(`const ${name}(?![A-Za-z0-9_])`));
  if (idx < 0) throw new Error(`const ${name} not found`);
  let depth = 0;
  for (let i = idx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ';' && depth === 0) return source.slice(idx, i + 1);
  }
  throw new Error(`const ${name} unterminated`);
}

const CONST_NAMES = [
  'GAME_RULE_VERSION', 'GAME_QUEST_TARGET_STEPS', 'GAME_QUEST_REWARD_XP',
  'GAME_STRENGTH_SESSION_XP', 'GAME_ATTR_XP_PCT_PER_POINT', 'GAME_ATTR_DOMAIN_CAP_PCT',
  'GAME_ATTRIBUTES', 'GAME_ATTRIBUTE_DOMAIN', 'GAME_EQUIPMENT', 'GAME_EQUIPMENT_BY_ID',
  'GAME_SLOT_LABELS',
];
const FN_NAMES = [
  'derivedCoverageIncomplete', 'normalizeCoverageSnapshot', 'fieldCoverageStatus',
  'fieldMissingLabel', 'fieldCoverageGated',
  'timeInBedHours', 'totalSleepHours', 'shiftDate', 'sleepStartOrderKey',
  'selectMainSleep', 'stepsXpFor', 'sleepXpFor', 'attrBonusPct', 'equippedDefs',
  'equipBonusPct', 'boostedXp', 'buildGamePlan',
];
function buildFns(src) {
  const code = [
    ...CONST_NAMES.map((n) => extractConst(src, n)),
    ...FN_NAMES.map((n) => extractFunction(src, n)),
  ].join('\n');
  return new Function(`${stripTypeScriptTypes(code)}\nreturn { derivedCoverageIncomplete, normalizeCoverageSnapshot, fieldCoverageStatus, fieldMissingLabel, fieldCoverageGated, buildGamePlan };`)();
}
const F = buildFns(serverSrc);
const clientCode = ['todayConclusion', 'heroSourceStatus'].map((n) => extractFunction(clientSrc, n)).join('\n');
const C = new Function(`${stripTypeScriptTypes(clientCode)}\nreturn { todayConclusion, heroSourceStatus };`)();

// ------------------------------------------------------------ fixtures
const DAY = '2031-03-19'; // invented completed day
const TODAY = '2031-03-20'; // invented readiness day
const KEYS = ['steps', 'restingHr', 'hrv', 'sleep', 'respiratoryRate', 'workouts'];
const entry = (status, date = DAY) => ({ status, reason: '合成夹具', date });
const coverage = (overrides = {}) => Object.fromEntries(KEYS.map((k) => [
  k, entry(overrides[k] ?? 'complete', k === 'sleep' ? TODAY : DAY),
]));
const snap = (fieldCoverage, coverageIncomplete = false) => ({
  dataDate: DAY, updatedAt: '2031-03-20T15:00:00.000Z', coverageIncomplete,
  ...(fieldCoverage ? { fieldCoverage } : {}),
  morningReference: { date: TODAY, hrvMs: null, avgHrBpm: null },
  restingHr: { value: null }, hrv: { value: null },
  historyDaily: [{ date: DAY, steps: 9000 }],
  historySleeps: [{ date: TODAY, start: '23:05', end: '06:05', totalHours: 7, coreHours: 7, deepHours: 0, remHours: 0, awakeMinutes: 0, quality: null, awakenings: 0, efficiency: null }],
});
const profile = () => ({
  gold: 0, goldInitialized: true, goldLedgerSum: null,
  attributes: { strength: 0, endurance: 0, spirit: 0, stamina: 0 },
  attrPointsEarned: 0, owned: [], equipped: { weapon: null, armor: null, accessory: null },
});
const cats = (plan, kind) => plan[kind].map((r) => r.category);

// ------------------------------------------------------------ prompt contract
check('prompt: six keys, own-query-only, no health values/UUIDs/raw JSON',
  serverSrc.includes('exactly the six keys steps, restingHr, hrv, sleep, respiratoryRate, workouts')
  && serverSrc.includes('another query\'s coverage.complete=false must never change a field\'s status')
  && serverSrc.includes('carries NO health values, UUIDs, device ids, or raw upstream JSON'));
check('prompt: daily four judged only from 30-completed-days query, target dataDate',
  serverSrc.includes('steps, restingHr, hrv, and respiratoryRate are judged ONLY from the 30-completed-days daily metrics query, with target date = dataDate'));
check('prompt: current partial day incomplete never contaminates completed-day fields',
  serverSrc.includes('the current partial day (morning reference) query being incomplete must NEVER affect these four fields or any completed-day field'));
check('prompt: workouts own query, complete 0 = complete (real zero), never missing',
  serverSrc.includes('workouts is judged ONLY from the workout sessions query')
  && serverSrc.includes('a complete workout query with 0 workouts is "complete" (a real zero), never "missing"'));
check('prompt: sleep own query, readiness-date session, fallback does not hide missing',
  serverSrc.includes('sleep is judged ONLY from the sleep sessions query, with target date = the readiness date')
  && serverSrc.includes('is "missing" even when an earlier session exists as the display fallback'));
check('prompt: four-state rule; unavailable only when explicitly reported; no invented details',
  serverSrc.includes('never use "unavailable" for mere absence')
  && serverSrc.includes('that field\'s own query reports coverage.complete=false, status is "partial"')
  && serverSrc.includes('never invent unsynced dates'));
check('prompt: producer no longer computes the global boolean; old any-query rule gone',
  serverSrc.includes('Do NOT compute coverageIncomplete from whether any query was incomplete')
  && !serverSrc.includes('set coverageIncomplete=true if any relevant query'));
check('schema: fieldCoverage optional (legacy snapshots still parse), entry = status+reason+date only',
  serverSrc.includes('fieldCoverage: fieldCoverageSchema.optional(),')
  && serverSrc.includes('status: z.enum(["complete", "partial", "missing", "unavailable"])'));
check('server: save and read both normalize coverage; readiness labels per field',
  (serverSrc.match(/normalizeCoverageSnapshot\(normalizeSleepSnapshot\(/g) ?? []).length === 2
  && serverSrc.includes('fieldMissingLabel(snapshot, "hrv")')
  && serverSrc.includes('fieldMissingLabel(snapshot, "restingHr")')
  && serverSrc.includes('fieldMissingLabel(snapshot, "respiratoryRate")'));

// ------------------------------------------------------------ six fields x four states
{
  const labelOf = { partial: '还没同步完', missing: '当天没戴表', unavailable: '来源不可用', complete: '覆盖未确认' };
  let allOk = true;
  for (const key of KEYS) {
    for (const status of ['complete', 'partial', 'missing', 'unavailable']) {
      const s = F.normalizeCoverageSnapshot(snap(coverage({ [key]: status }), true));
      allOk = allOk
        && F.fieldCoverageStatus(s, key) === status
        && F.fieldMissingLabel(s, key) === labelOf[status]
        && F.fieldCoverageGated(s, key) === (status === 'partial' || status === 'unavailable')
        && s.coverageIncomplete === (status === 'partial' || status === 'unavailable')
        // every OTHER field stays complete/ungated: no cross-contamination
        && KEYS.filter((k) => k !== key).every((k) => F.fieldCoverageStatus(s, k) === 'complete' && F.fieldCoverageGated(s, k) === false);
    }
  }
  check('six fields x four states: label, gate, derived boolean, and zero cross-field contamination', allOk);
  check('derived: all complete -> false; only missing (all six) -> false; any partial -> true; any unavailable -> true',
    F.derivedCoverageIncomplete(coverage()) === false
    && F.derivedCoverageIncomplete(coverage(Object.fromEntries(KEYS.map((k) => [k, 'missing'])))) === false
    && F.derivedCoverageIncomplete(coverage({ sleep: 'partial' })) === true
    && F.derivedCoverageIncomplete(coverage({ workouts: 'unavailable' })) === true);
  check('normalize: producer boolean overwritten both ways when fieldCoverage present',
    F.normalizeCoverageSnapshot(snap(coverage(), true)).coverageIncomplete === false
    && F.normalizeCoverageSnapshot(snap(coverage({ hrv: 'partial' }), false)).coverageIncomplete === true);
  // Workout complete-0: the status the prompt mandates for a complete
  // query with 0 sessions behaves as complete everywhere downstream.
  const zero = F.normalizeCoverageSnapshot({ ...snap(coverage({ workouts: 'complete' })), historyWorkouts: [] });
  check('workout query complete with 0 sessions: complete, ungated, snapshot not incomplete',
    F.fieldCoverageStatus(zero, 'workouts') === 'complete' && F.fieldCoverageGated(zero, 'workouts') === false && zero.coverageIncomplete === false);
}

// ------------------------------------------------------------ legacy snapshot
{
  const legacyTrue = snap(null, true);
  const legacyFalse = snap(null, false);
  check('legacy: no fieldCoverage invented, stored boolean kept verbatim',
    F.normalizeCoverageSnapshot(legacyTrue) === legacyTrue
    && F.normalizeCoverageSnapshot(legacyFalse).coverageIncomplete === false
    && !('fieldCoverage' in F.normalizeCoverageSnapshot(legacyTrue)));
  check('legacy: every field unknown -> 覆盖未确认 (never 还没同步完/当天没戴表), either boolean',
    KEYS.every((k) => F.fieldCoverageStatus(legacyTrue, k) === null
      && F.fieldMissingLabel(legacyTrue, k) === '覆盖未确认'
      && F.fieldMissingLabel(legacyFalse, k) === '覆盖未确认'));
  check('legacy settlement falls back to global boolean: true -> all preview, false -> steps+sleep settle',
    F.buildGamePlan(legacyTrue, null, TODAY, profile()).candidates.length === 0
    && cats(F.buildGamePlan(legacyFalse, null, TODAY, profile()), 'candidates').includes('steps')
    && cats(F.buildGamePlan(legacyFalse, null, TODAY, profile()), 'candidates').includes('sleep'));
}

// ------------------------------------------------------------ per-field settlement gate
{
  const stepsPartial = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'partial', sleep: 'complete' })));
  const planA = F.buildGamePlan(stepsPartial, null, TODAY, profile());
  check('steps partial + sleep complete: steps preview-only, sleep settles',
    !cats(planA, 'candidates').includes('steps') && cats(planA, 'previews').includes('steps')
    && cats(planA, 'candidates').includes('sleep'));
  const sleepPartial = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'complete', sleep: 'partial' })));
  const planB = F.buildGamePlan(sleepPartial, null, TODAY, profile());
  check('sleep partial + steps complete: sleep preview-only, steps settle (reverse)',
    cats(planB, 'candidates').includes('steps')
    && !cats(planB, 'candidates').includes('sleep') && cats(planB, 'previews').includes('sleep'));
  const unavail = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'unavailable' })));
  const missingSteps = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'missing' })));
  check('unavailable gates like partial; missing (complete window) does not gate stored rows',
    !cats(F.buildGamePlan(unavail, null, TODAY, profile()), 'candidates').includes('steps')
    && cats(F.buildGamePlan(missingSteps, null, TODAY, profile()), 'candidates').includes('steps'));
  const otherGap = F.normalizeCoverageSnapshot(snap(coverage({ hrv: 'partial', workouts: 'unavailable' })));
  check('an unrelated field gap (hrv/workouts) freezes neither steps nor sleep',
    cats(F.buildGamePlan(otherGap, null, TODAY, profile()), 'candidates').includes('steps')
    && cats(F.buildGamePlan(otherGap, null, TODAY, profile()), 'candidates').includes('sleep'));
}

// ------------------------------------------------------------ client single-field wording
{
  // Current-day/steps gap present, but HRV is missing-in-complete-query
  // and resting HR partial: each label must be its own.
  const s = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'partial', hrv: 'missing', restingHr: 'partial' })));
  const conclusion = C.todayConclusion(null, s);
  check('client conclusion: HRV 当天没戴表 despite steps/resting partial; resting 还没同步完',
    conclusion.text.includes('HRV 无记录（当天没戴表）') && conclusion.text.includes('静息心率无记录（还没同步完）'), conclusion.text);
  check('client conclusion legacy: 覆盖未确认, no guessed label',
    C.todayConclusion(null, snap(null, true)).text.includes('覆盖未确认')
    && !C.todayConclusion(null, snap(null, true)).text.includes('还没同步完'));
  const hero = C.heroSourceStatus(F.normalizeCoverageSnapshot(snap(coverage({ steps: 'partial', sleep: 'unavailable', hrv: 'missing' }))), null, null);
  check('client source chip: names gapped fields in text, missing day absent from chip',
    hero.coverageLine !== null && hero.coverageLine.includes('步数还没同步完')
    && hero.coverageLine.includes('睡眠来源不可用') && !hero.coverageLine.includes('HRV'), String(hero.coverageLine));
  check('client source chip: all complete/missing -> no chip; legacy incomplete -> unconfirmed chip',
    C.heroSourceStatus(F.normalizeCoverageSnapshot(snap(coverage({ hrv: 'missing' }))), null, null).coverageLine === null
    && C.heroSourceStatus(snap(null, true), null, null).coverageLine === '◑ 部分数据：覆盖不完整（逐字段未确认）；缺失不按 0 计'); // L2.4 partial design, same verdict
}

// ------------------------------------------------------------ mutation sensitivity (executed)
{
  const m1 = buildFns(serverSrc.replace(
    'entry.status === "partial" || entry.status === "unavailable"',
    'entry.status === "partial" || entry.status === "unavailable" || entry.status === "missing"',
  ));
  check('mutation 1: counting missing as incomplete flips derived boolean (false -> true)',
    F.derivedCoverageIncomplete(coverage({ hrv: 'missing' })) === false
    && m1.derivedCoverageIncomplete(coverage({ hrv: 'missing' })) === true);

  const m2 = buildFns(serverSrc.replace(
    'if (status === "partial") return "还没同步完";',
    'if (snapshot.coverageIncomplete) return "还没同步完";',
  ));
  const s = F.normalizeCoverageSnapshot(snap(coverage({ steps: 'partial', hrv: 'missing' })));
  check('mutation 2: label reading the global flag relabels missing HRV （当天没戴表 -> 还没同步完）',
    F.fieldMissingLabel(s, 'hrv') === '当天没戴表' && m2.fieldMissingLabel(s, 'hrv') === '还没同步完');

  const m3 = buildFns(serverSrc.replace(
    'return status === "partial" || status === "unavailable";',
    'return snapshot.coverageIncomplete;',
  ));
  check('mutation 3: global settlement gate freezes complete sleep when only steps is partial',
    cats(F.buildGamePlan(s, null, TODAY, profile()), 'candidates').includes('sleep')
    && !cats(m3.buildGamePlan(s, null, TODAY, profile()), 'candidates').includes('sleep'));
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
