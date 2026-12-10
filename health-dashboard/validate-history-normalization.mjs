// H0.3 + H0.5 + H0.6 (space-4) validation: server-side snapshot
// normalization enforces the completed-day separation, the sleep
// caliber, and the history series shape on BOTH save and read.
// Runs the REAL production functions extracted verbatim from
// server/src/actions.ts (clamp / totalSleepHours / timeInBedHours /
// shiftDate / sleepStartOrderKey / selectMainSleep /
// normalizeStrengthSeries / normalizeHistorySeries /
// normalizeSleepSnapshot) over synthetic fixtures only — invented
// 2031 dates and values, nothing here is a real health record, and no
// real sync is triggered. The older-callback guard (atomic conditional
// write on sourceUpdatedAt) is not reimplemented here: its statement
// shape is pinned by source assertions and its behaviour is regressed
// by validate-refresh-state.mjs. Four source mutations are actually
// run (partial-day filter dropped, a missing sleep stage counted as 0,
// same-day dedupe keeping the first row, upstream efficiency carried
// over unparseable clock times) and asserted to flip outcomes.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');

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

const FN_NAMES = [
  'clamp', 'totalSleepHours', 'timeInBedHours', 'shiftDate',
  'sleepStartOrderKey', 'selectMainSleep', 'normalizeStrengthSeries',
  'normalizeHistorySeries', 'normalizeSleepSnapshot',
];
function buildFns(src) {
  const code = FN_NAMES.map((n) => extractFunction(src, n)).join('\n');
  return new Function(`${stripTypeScriptTypes(code)}\nreturn { totalSleepHours, normalizeStrengthSeries, normalizeHistorySeries, normalizeSleepSnapshot };`)();
}
const F = buildFns(serverSrc);

// ------------------------------------------------------------ fixtures
const DATA = '2031-03-19'; // invented latest completed day
const TODAY = '2031-03-20'; // invented readiness (partial) day
function shift(date, days) {
  const parsed = new Date(`${date}T12:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}
const daily = (date, steps = 8000) => ({
  date, steps, activeKcal: 300, exerciseMinutes: 30, restingHr: 60,
  hrvMs: 40, respiratoryRate: 14, weightKg: null, swimMeters: null, hrMax: 120,
});
const trend = (date, stepCount = 8000) => ({ date, stepCount, restingHrBpm: 60, hrvMs: 40 });
const workout = (id, date) => ({
  id, date, type: 'swimming', durationMinutes: 30, energyKcal: 200,
  distanceMeters: 1000, averageHr: 130, maxHr: 150, swimDetail: null,
});
const sleep = (date, overrides = {}) => ({
  date, start: '23:00', end: '07:00', totalHours: 7.5, coreHours: 4.5,
  deepHours: 1.5, remHours: 1.5, awakeMinutes: 30, quality: 80,
  awakenings: 1, efficiency: 93, ...overrides,
});
const strengthWorkout = (id, date) => ({
  id, date, startedAt: `${date}T18:00:00.000Z`, completedAt: `${date}T19:00:00.000Z`,
  status: 'completed', routine: 'push', unit: 'lb', durationMinutes: 60,
  completedSets: 3, totalSets: 3, totalVolume: 1000, exercises: [],
});
const strength = (overrides = {}) => ({
  updatedAt: '2031-03-20T15:00:00.000Z', displayUnit: 'lb',
  workouts: [], weeklyTrend: [], note: '合成夹具', ...overrides,
});
const snap = (overrides = {}) => ({
  dataDate: DATA, updatedAt: '2031-03-20T15:00:00.000Z', timezone: 'America/Los_Angeles',
  coverageIncomplete: false,
  sleep: {
    bedtime: '23:00', wakeTime: '07:00', inBedHours: 7.5, coreHours: 4.5,
    deepHours: 1.5, remHours: 1.5, awakeMinutes: 30, quality: 80,
    efficiency: 93, awakenings: 1, status: '正常',
  },
  morningReference: { date: TODAY, hrvMs: 42, avgHrBpm: 61 },
  strengthTraining: strength(),
  trends: [trend(DATA)],
  historyDaily: [daily(DATA)],
  historyWorkouts: [],
  historySleeps: [],
  ...overrides,
});
const dates = (rows) => rows.map((r) => r.date);

// ------------------------------------------------------------ source wiring
check('source: save and read share one normalization path (normalizeCoverageSnapshot(normalizeSleepSnapshot( x2)',
  (serverSrc.match(/normalizeCoverageSnapshot\(normalizeSleepSnapshot\(/g) ?? []).length === 2
  && serverSrc.includes('const bounded = normalizeHistorySeries(snapshot);'));
check('source: standalone strength normalized on read and on save',
  serverSrc.includes('return parsed.success ? normalizeStrengthSeries(parsed.data) : null;')
  && serverSrc.includes('const normalized = normalizeStrengthSeries(strength);'));
check('source: older callback still cannot overwrite a newer sourceUpdatedAt (atomic conditional write, both persist paths, unchanged)',
  (serverSrc.match(/setWhere: sql`excluded\.source_updated_at > /g) ?? []).length === 2);
check('source: sleep dedupe reuses selectMainSleep, no second main-sleep caliber',
  serverSrc.includes('const main = selectMainSleep(rows) ?? rows.at(-1);'));

// ------------------------------------------------------------ H0.3 completed-day separation
{
  const out = F.normalizeSleepSnapshot(snap({
    historyDaily: [daily(shift(DATA, -1)), daily(DATA), daily(TODAY, 1234), daily(shift(DATA, 5), 9999)],
    trends: [trend(DATA), trend(TODAY, 1234), trend(shift(DATA, 3), 9999)],
    historyWorkouts: [workout('w-done', DATA), workout('w-today', TODAY), workout('w-future', shift(DATA, 2))],
  }));
  check('H0.3: partial (today) and future rows dropped from historyDaily/trends/historyWorkouts, dataDate itself kept',
    JSON.stringify(dates(out.historyDaily)) === JSON.stringify([shift(DATA, -1), DATA])
    && JSON.stringify(dates(out.trends)) === JSON.stringify([DATA])
    && out.historyWorkouts.map((w) => w.id).join() === 'w-done');
  check('H0.3: morningReference untouched (the current morning stays its own column)',
    JSON.stringify(out.morningReference) === JSON.stringify({ date: TODAY, hrvMs: 42, avgHrBpm: 61 }));
  check('H0.3: no partial row kept for the daily-task step card (today has no historyDaily row)',
    !out.historyDaily.some((r) => r.date === TODAY));
}
{
  const out = F.normalizeSleepSnapshot(snap({
    historySleeps: [sleep(DATA), sleep(TODAY), sleep(shift(TODAY, 1)), sleep(shift(TODAY, 4))],
  }));
  check('H0.3: sleep ending this morning kept, future sleeps dropped',
    JSON.stringify(dates(out.historySleeps)) === JSON.stringify([DATA, TODAY]));
  const noMorning = F.normalizeSleepSnapshot(snap({
    morningReference: null,
    historySleeps: [sleep(TODAY), sleep(shift(TODAY, 1))],
  }));
  check('H0.3: without morningReference the readiness date is dataDate+1 (that morning kept, the next dropped)',
    JSON.stringify(dates(noMorning.historySleeps)) === JSON.stringify([TODAY])
    && noMorning.morningReference === null);
}
{
  const many = Array.from({ length: 10 }, (_, i) => daily(shift(DATA, i - 9), 5000 + i));
  const rebuilt = F.normalizeSleepSnapshot(snap({
    historyDaily: many,
    trends: [trend(TODAY, 111), trend(shift(TODAY, 1), 222)],
  }));
  check('H0.3: trends all partial -> rebuilt from the last 7 completed historyDaily rows (steps/restingHr/hrv mapped)',
    rebuilt.trends.length === 7
    && rebuilt.trends[0].date === shift(DATA, -6) && rebuilt.trends[6].date === DATA
    && rebuilt.trends[6].stepCount === 5009 && rebuilt.trends[6].restingHrBpm === 60 && rebuilt.trends[6].hrvMs === 40);
  const empty = F.normalizeSleepSnapshot(snap({
    historyDaily: [daily(TODAY, 1234)],
    trends: [trend(TODAY, 1234)],
  }));
  check('H0.3: no completed row at all -> one all-null trend point dated dataDate (honest absence, min(1) intact)',
    empty.historyDaily.length === 0
    && JSON.stringify(empty.trends) === JSON.stringify([{ date: DATA, stepCount: null, restingHrBpm: null, hrvMs: null }]));
}

// ------------------------------------------------------------ H0.5 sleep caliber
{
  check('H0.5: three stages present -> strictly core+deep+REM, upstream total ignored',
    F.totalSleepHours({ coreHours: 4.5, deepHours: 1.5, remHours: 1.5 }, 99) === 7.5);
  check('H0.5: stage sum of 0 stays 0, never falls back to the upstream total',
    F.totalSleepHours({ coreHours: 0, deepHours: 0, remHours: 0 }, 8) === 0);
  check('H0.5: a missing stage is not 0 — null deep / absent REM keep the upstream total, no partial sum',
    F.totalSleepHours({ coreHours: 4.5, deepHours: null, remHours: 1.5 }, 7.2) === 7.2
    && F.totalSleepHours({ coreHours: 4.5, deepHours: 1.5 }, 7.2) === 7.2
    && F.totalSleepHours({}, 7.2) === 7.2);
  const out = F.normalizeSleepSnapshot(snap({
    historySleeps: [
      // awake 120 min must not enter actual sleep; in bed 23:00-07:00 = 8h
      sleep(shift(DATA, -2), { totalHours: 8, awakeMinutes: 120, efficiency: 100 }),
      // incomplete stages: upstream total kept, efficiency still in-bed based
      sleep(shift(DATA, -1), { totalHours: 6.4, deepHours: null, efficiency: 55 }),
      // unparseable clock times: row kept, efficiency null (upstream 88 dropped)
      sleep(DATA, { start: 'unknown', end: 'unknown', efficiency: 88 }),
      // actual sleep above time in bed clamps to 100
      sleep(TODAY, { start: '23:00', end: '05:00', coreHours: 6, deepHours: 1, remHours: 1, totalHours: 8, efficiency: 50 }),
    ],
  }));
  const byDate = Object.fromEntries(out.historySleeps.map((r) => [r.date, r]));
  check('H0.5: awake never counts; efficiency = actual / in-bed start-end (7.5/8 = 93.75, upstream 100 overwritten)',
    byDate[shift(DATA, -2)].totalHours === 7.5 && byDate[shift(DATA, -2)].efficiency === 93.75);
  check('H0.5: incomplete stages keep upstream total (6.4, not the 6.0 partial sum); efficiency 6.4/8 = 80',
    byDate[shift(DATA, -1)].totalHours === 6.4 && byDate[shift(DATA, -1)].efficiency === 80);
  check('H0.5: unparseable clock times -> efficiency null, row retained, upstream efficiency not carried over',
    byDate[DATA] !== undefined && byDate[DATA].efficiency === null);
  check('H0.5: efficiency clamped to 100 when actual sleep exceeds time in bed',
    byDate[TODAY].totalHours === 8 && byDate[TODAY].efficiency === 100);
}
{
  // An earlier, longer night must not beat the session that ended on
  // the readiness morning; without that morning the latest earlier
  // session is the fallback.
  const earlier = sleep(DATA, { start: '22:00', end: '08:00', coreHours: 6, deepHours: 2, remHours: 1.5, totalHours: 9.5 });
  const thisMorning = sleep(TODAY, { start: '23:30', end: '06:30', coreHours: 4, deepHours: 1.2, remHours: 1.3, totalHours: 6.5 });
  const out = F.normalizeSleepSnapshot(snap({ historySleeps: [earlier, thisMorning] }));
  check('H0.5: main sleep prefers the readiness-morning session over an earlier longer night',
    out.sleep.bedtime === '23:30' && out.sleep.wakeTime === '06:30' && out.sleep.inBedHours === 6.5);
  const fallback = F.normalizeSleepSnapshot(snap({ historySleeps: [earlier] }));
  check('H0.5: no readiness-morning session -> latest earlier completed session, efficiency in-bed based (9.5/10 = 95)',
    fallback.sleep.bedtime === '22:00' && fallback.sleep.inBedHours === 9.5 && fallback.sleep.efficiency === 95);
  const noHistory = F.normalizeSleepSnapshot(snap({
    historySleeps: [],
    sleep: { bedtime: '99:99', wakeTime: '07:00', inBedHours: 8, coreHours: 4.5, deepHours: 1.5, remHours: 1.5, awakeMinutes: 30, quality: 80, efficiency: 91, awakenings: 1, status: '正常' },
  }));
  check('H0.5: main sleep without history still strict-sum, unparseable bedtime -> efficiency null',
    noHistory.sleep.inBedHours === 7.5 && noHistory.sleep.efficiency === null);
}

// ------------------------------------------------------------ H0.6 ordering + dedupe
{
  const out = F.normalizeSleepSnapshot(snap({
    historyDaily: [
      daily(DATA, 9000), daily(shift(DATA, -3), 6000), daily(shift(DATA, -1), 7000),
      daily(DATA, 9500), // same day again: the LAST row wins
      daily(shift(DATA, -3), 6100),
    ],
    trends: [trend(DATA, 9000), trend(shift(DATA, -2), 6000), trend(DATA, 9500)],
  }));
  check('H0.6: historyDaily ascending, same-day last row wins deterministically',
    JSON.stringify(dates(out.historyDaily)) === JSON.stringify([shift(DATA, -3), shift(DATA, -1), DATA])
    && out.historyDaily[0].steps === 6100 && out.historyDaily[2].steps === 9500);
  check('H0.6: trends ascending, same-day last row wins',
    JSON.stringify(dates(out.trends)) === JSON.stringify([shift(DATA, -2), DATA])
    && out.trends[1].stepCount === 9500);
}
{
  const nap = sleep(TODAY, { start: '13:00', end: '14:00', coreHours: 1, deepHours: 0, remHours: 0, totalHours: 1 });
  const main = sleep(TODAY, { start: '23:00', end: '07:00' });
  const tieLate = sleep(DATA, { start: '00:00', end: '08:00', coreHours: 5, deepHours: 1, remHours: 1, totalHours: 7 });
  const tieEarly = sleep(DATA, { start: '23:00', end: '07:00', coreHours: 4.5, deepHours: 1.5, remHours: 1.5, totalHours: 7.5 });
  // Nap last and tie-late first: array order must not decide.
  const out = F.normalizeSleepSnapshot(snap({ historySleeps: [tieLate, main, tieEarly, nap] }));
  check('H0.6: one sleep per wake-up date — main sleep beats the nap regardless of order',
    out.historySleeps.length === 2 && out.historySleeps[1].start === '23:00' && out.historySleeps[1].totalHours === 7.5);
  check('H0.6: equal time in bed -> earlier start wins (23:00 evening start before 00:00)',
    out.historySleeps[0].date === DATA && out.historySleeps[0].start === '23:00');
}
{
  const out = F.normalizeSleepSnapshot(snap({
    historyWorkouts: [
      workout('w-b', DATA), workout('w-a', DATA), workout('w-c', shift(DATA, -1)),
      { ...workout('w-a', DATA), durationMinutes: 45 }, // same id again: last wins
    ],
  }));
  check('H0.6: historyWorkouts ascending by (date, id), id dedupe last wins, same-day sessions both kept',
    out.historyWorkouts.map((w) => w.id).join() === 'w-c,w-a,w-b'
    && out.historyWorkouts[1].durationMinutes === 45);
  const st = F.normalizeStrengthSeries(strength({
    workouts: [
      strengthWorkout('s-b', TODAY), strengthWorkout('s-a', TODAY),
      strengthWorkout('s-c', shift(DATA, -2)),
      { ...strengthWorkout('s-a', TODAY), totalVolume: 2222 },
    ],
    weeklyTrend: [
      { weekStart: '2031-03-17', sessions: 2, volume: 2000 },
      { weekStart: '2031-03-03', sessions: 3, volume: 3000 },
      { weekStart: '2031-03-17', sessions: 4, volume: 4000 },
    ],
  }));
  check('H0.6: strength workouts ascending by (date, id), id dedupe last wins, today session kept (not partial-day data)',
    st.workouts.map((w) => w.id).join() === 's-c,s-a,s-b' && st.workouts[1].totalVolume === 2222);
  check('H0.6: weeklyTrend ascending by weekStart, same week last row wins',
    st.weeklyTrend.map((w) => w.weekStart).join() === '2031-03-03,2031-03-17'
    && st.weeklyTrend[1].sessions === 4);
  const embedded = F.normalizeSleepSnapshot(snap({
    strengthTraining: strength({ workouts: [strengthWorkout('s-b', TODAY), strengthWorkout('s-a', shift(DATA, -1))] }),
  }));
  check('H0.6: the embedded strengthTraining branch is normalized inside the health snapshot too',
    embedded.strengthTraining.workouts.map((w) => w.id).join() === 's-a,s-b');
}

// ------------------------------------------------------------ H0.6 caps keep the latest
{
  const out = F.normalizeSleepSnapshot(snap({
    historyDaily: Array.from({ length: 40 }, (_, i) => daily(shift(DATA, i - 39))),
    trends: Array.from({ length: 10 }, (_, i) => trend(shift(DATA, i - 9))),
    historySleeps: Array.from({ length: 40 }, (_, i) => sleep(shift(TODAY, i - 39))),
    historyWorkouts: Array.from({ length: 110 }, (_, i) => workout(`w-${String(i).padStart(3, '0')}`, DATA)),
    strengthTraining: strength({
      workouts: Array.from({ length: 25 }, (_, i) => strengthWorkout(`s-${String(i).padStart(2, '0')}`, shift(DATA, i - 24))),
      weeklyTrend: Array.from({ length: 10 }, (_, i) => ({ weekStart: shift('2031-03-17', (i - 9) * 7), sessions: 1, volume: 100 })),
    }),
  }));
  check('H0.6 caps: historyDaily 35 latest, trends 7 latest, historySleeps 35 latest (H1.7 revised the cap value 14 -> 35; ordering/main-sleep/dedupe unchanged)',
    out.historyDaily.length === 35 && out.historyDaily[0].date === shift(DATA, -34) && out.historyDaily[34].date === DATA
    && out.trends.length === 7 && out.trends[0].date === shift(DATA, -6)
    && out.historySleeps.length === 35 && out.historySleeps[0].date === shift(TODAY, -34) && out.historySleeps[34].date === TODAY);
  check('H0.6 caps: historyWorkouts 100 latest, strength workouts 20 latest, weeklyTrend 8 latest',
    out.historyWorkouts.length === 100 && out.historyWorkouts[0].id === 'w-010' && out.historyWorkouts[99].id === 'w-109'
    && out.strengthTraining.workouts.length === 20 && out.strengthTraining.workouts[0].id === 's-05'
    && out.strengthTraining.weeklyTrend.length === 8
    && out.strengthTraining.weeklyTrend[0].weekStart === shift('2031-03-17', -49)
    && out.strengthTraining.weeklyTrend[7].weekStart === '2031-03-17');
}

// ------------------------------------------------------------ idempotence
{
  const messy = snap({
    historyDaily: [daily(TODAY, 1234), daily(DATA, 9000), daily(shift(DATA, -2)), daily(DATA, 9500), daily(shift(DATA, -1))],
    trends: [trend(TODAY, 1234)],
    historyWorkouts: [workout('w-b', DATA), workout('w-today', TODAY), workout('w-a', shift(DATA, -1))],
    historySleeps: [
      sleep(TODAY, { start: '13:00', end: '14:00', coreHours: 1, deepHours: 0, remHours: 0, totalHours: 1 }),
      sleep(shift(TODAY, 2)),
      sleep(TODAY),
      sleep(DATA, { start: 'unknown', end: 'unknown', deepHours: null, totalHours: 6.4, efficiency: 88 }),
    ],
    strengthTraining: strength({
      workouts: [strengthWorkout('s-b', TODAY), strengthWorkout('s-a', DATA)],
      weeklyTrend: [{ weekStart: '2031-03-17', sessions: 2, volume: 2000 }, { weekStart: '2031-03-10', sessions: 3, volume: 3000 }],
    }),
  });
  const once = F.normalizeSleepSnapshot(messy);
  const twice = F.normalizeSleepSnapshot(once);
  check('idempotent: normalizing a normalized snapshot changes nothing (save then read is stable)',
    JSON.stringify(twice) === JSON.stringify(once));
  const emptyOnce = F.normalizeSleepSnapshot(snap({ historyDaily: [], trends: [trend(TODAY)], historySleeps: [] }));
  check('idempotent: the all-null trend point survives a second pass unchanged',
    JSON.stringify(F.normalizeSleepSnapshot(emptyOnce)) === JSON.stringify(emptyOnce));
}

// ------------------------------------------------------------ mutation sensitivity (executed)
{
  const partial = snap({ historyDaily: [daily(DATA), daily(TODAY, 1234)] });
  const m1 = buildFns(serverSrc.replace(
    'if (row.date <= snapshot.dataDate) dailyByDate.set(row.date, row);',
    'dailyByDate.set(row.date, row);',
  ));
  check('mutation 1: dropping the completed-day filter lets the partial row into historyDaily',
    !F.normalizeSleepSnapshot(partial).historyDaily.some((r) => r.date === TODAY)
    && m1.normalizeSleepSnapshot(partial).historyDaily.some((r) => r.date === TODAY && r.steps === 1234));

  const m2 = buildFns(serverSrc.replace(
    'if (coreHours != null && deepHours != null && remHours != null) return coreHours + deepHours + remHours;',
    'return (coreHours ?? 0) + (deepHours ?? 0) + (remHours ?? 0) || fallback;',
  ));
  check('mutation 2: counting a missing stage as 0 fabricates a partial sum (7.2 -> 6.0) and resurrects a zero night',
    F.totalSleepHours({ coreHours: 4.5, deepHours: null, remHours: 1.5 }, 7.2) === 7.2
    && m2.totalSleepHours({ coreHours: 4.5, deepHours: null, remHours: 1.5 }, 7.2) === 6
    && F.totalSleepHours({ coreHours: 0, deepHours: 0, remHours: 0 }, 8) === 0
    && m2.totalSleepHours({ coreHours: 0, deepHours: 0, remHours: 0 }, 8) === 8);

  const dup = snap({ historyDaily: [daily(DATA, 9000), daily(DATA, 9500)] });
  const m3 = buildFns(serverSrc.replace(
    'if (row.date <= snapshot.dataDate) dailyByDate.set(row.date, row);',
    'if (row.date <= snapshot.dataDate && !dailyByDate.has(row.date)) dailyByDate.set(row.date, row);',
  ));
  check('mutation 3: first-row-wins dedupe flips the same-day winner (9500 -> 9000)',
    F.normalizeSleepSnapshot(dup).historyDaily[0].steps === 9500
    && m3.normalizeSleepSnapshot(dup).historyDaily[0].steps === 9000);

  const unparseable = snap({ historySleeps: [sleep(DATA, { start: 'unknown', end: 'unknown', efficiency: 88 })] });
  const m4 = buildFns(serverSrc.replace(
    'const efficiency = inBed === null ? null : clamp((totalHours / inBed) * 100, 0, 100);',
    'const efficiency = inBed === null ? row.efficiency : clamp((totalHours / inBed) * 100, 0, 100);',
  ));
  check('mutation 4: carrying the upstream efficiency over unparseable times flips null -> 88',
    F.normalizeSleepSnapshot(unparseable).historySleeps[0].efficiency === null
    && m4.normalizeSleepSnapshot(unparseable).historySleeps[0].efficiency === 88);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
