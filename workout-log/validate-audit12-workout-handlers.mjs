// AUDIT-12 / P2 direct handler tests for 训练记录 (space-6). Run with:
//   bun validate-audit12-workout-handlers.mjs
//
// Scope: the five follow-up actions updateSet, addSet,
// updateScheduleMode, completeRotationStep and saveBodyMeasurement,
// exercised BEYOND the existing identity matrix (validate-l0-privacy.mjs
// already owns owner / non-owner / no-viewer coverage for every action,
// so no identity case is repeated here). Each test calls the REAL
// production handler by name — Actions.<name>.handler imported from
// server/src/actions.ts — with explicitly synthetic fixtures and a
// recording in-memory ctx/db double. It never opens app.db, reads real
// training or personal data, starts a sync or refresh, fetches the
// network, or performs a real mutation.
//
// What the double is and is not:
//  - It records every surface a handler touches (ctx.db() calls,
//    selects, db.all statements decoded to text + bound params,
//    inserts, updates, batches, invalidateQueries) and keeps tiny
//    in-memory plan_meta / body_measurements stores so a handler's
//    own read-then-write logic can run across calls. A select on
//    workout_sets returns the fixture rows exactly as supplied.
//  - It is NOT SQLite. Nothing here claims to prove real SQLite
//    WHERE / EXISTS / INSERT-SELECT matching, compare-and-swap or
//    concurrency behaviour, batch/transaction atomicity, row
//    ordering, constraint enforcement, or zod transport validation
//    (the SDK validates request schemas before a handler runs, so
//    schema-only rules such as body_weight > 0 or weight <= 5000 are
//    out of scope for direct handler calls). Where a check inspects
//    guard text inside a statement, it proves only that the handler
//    BUILT that statement with those guards and params; the
//    zero-row / one-row verdicts are supplied by the fixture, and
//    the assertion is on how the handler reacts to each verdict.
//
// Coverage, per the production source contract:
//  - updateSet: success verdict + invalidation, bound params
//    (weight / reps / completed 1-0 / id), RIR present / null-clear
//    / omitted-keeps-column, RIR boundaries 0 and 5, RIR rejection
//    (6, -1, 2.5, NaN) before any DB access, conditional-write
//    zero rows, null weight/reps passthrough;
//  - addSet: success mapping from the RETURNING row, insert params
//    carried from the previous set (set_number + 1, name, target,
//    weight, rest snapshot), no previous exercise fixed error with
//    zero writes, conditional-insert zero rows, null weight/rest
//    carry and completed 1 -> true mapping;
//  - updateScheduleMode: first rotation activation (fresh cycle 1
//    from today, mode+state batch, no sequence write), switching
//    back to week preserving sequence and progress, sequence
//    replacement preserving cycle/startsOn and only the completed
//    steps whose index+code still match, invalid sequences (empty,
//    no workout step, unknown code, retired shoulder, 11 steps)
//    rejected before any DB access, 1-step and 10-step boundaries,
//    malformed stored sequence/state fallback;
//  - completeRotationStep: week-mode refusal, workout-head refusal,
//    rest then swim head completions with cycle rollover (cycle + 1,
//    startsOn = day after closing, completions cleared), refusal
//    again at the new cycle's workout head, all-steps-complete
//    stored state, and the recorder-null path (cycle startsOn in
//    the future) with zero writes;
//  - saveBodyMeasurement: new-date insert with omitted
//    circumferences stored null, same-date upsert as an update of
//    the existing row only (other dates untouched), future-date
//    rejection before any DB access, omitted date = today in the
//    America/Los_Angeles frame, explicit nulls and kg passthrough;
//  - five executed mutations in isolated copies of server/src
//    (zero-row verdict dropped, RIR bound widened, set_number
//    increment changed, workout-head refusal dropped, future-date
//    rejection dropped), each required to flip a named check red.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getTableName } from 'drizzle-orm';

const { Actions } = await import('./server/src/actions.ts');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}
// Deep equality insensitive to object key order (a parsed-then-
// restringified state legitimately reorders keys), sensitive to
// array order, values and the exact key set.
const canon = (v) => (Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' && !(v instanceof Date)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
    : v);
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// The America/Los_Angeles calendar date, computed independently of
// the production helper. Calls are bracketed before/after so a run
// straddling LA midnight accepts either day instead of flaking.
function laToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function nextDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
const oneOf = (value, options) => options.includes(value);

// Decode a drizzle SQL object into statement text (params as ?) plus
// the ordered bound params, walking nested SQL chunks, Param
// wrappers and column references. Recording only — never executed.
function decodeSql(node, out = { text: '', params: [] }) {
  if (node === null || typeof node !== 'object') {
    out.text += '?';
    out.params.push(node);
    return out;
  }
  if (Array.isArray(node.queryChunks)) {
    for (const chunk of node.queryChunks) decodeSql(chunk, out);
    return out;
  }
  if (Array.isArray(node.value)) { // StringChunk
    out.text += node.value.join('');
    return out;
  }
  if ('value' in node && 'encoder' in node) { // Param
    out.text += '?';
    out.params.push(node.value);
    return out;
  }
  if (typeof node.name === 'string' && node.table) { // column
    out.text += node.name;
    return out;
  }
  out.text += '?';
  out.params.push(node);
  return out;
}

// Recording in-memory ctx/db double. ctx exposes ONLY viewer, db and
// invalidateQueries, so a handler reaching for any other surface
// (spawn, blobs, tools, inference) fails loudly instead of passing.
function makeHarness(fixture = {}) {
  const store = {
    meta: new Map(Object.entries(fixture.meta ?? {})),
    body: (fixture.body ?? []).map((row) => ({ ...row })),
    sets: fixture.sets ?? [],
    allQueue: [...(fixture.allQueue ?? [])],
    nextBodyId: Math.max(0, ...(fixture.body ?? []).map((row) => row.id)) + 1,
  };
  const rec = { dbCalls: 0, invalidates: 0, all: [], selects: [], inserts: [], updates: [], batches: [] };

  function resolveSelect(sel) {
    rec.selects.push({ table: sel.table, params: sel.params, ordered: sel.ordered, limit: sel.limit });
    if (sel.table === 'plan_meta') {
      const value = store.meta.get(sel.params[0]);
      return value === undefined ? [] : [{ value }];
    }
    if (sel.table === 'workout_sets') return store.sets.map((row) => ({ ...row }));
    if (sel.table === 'body_measurements') {
      const row = store.body.find((r) => r.measuredAt === sel.params[0]);
      return row ? [{ id: row.id }] : [];
    }
    throw new Error(`double has no table ${sel.table}`);
  }
  function statement(kind, table, applyOnce) {
    const stmt = { kind, table, values: null, conflict: null, applied: false };
    stmt.apply = () => { if (!stmt.applied) { stmt.applied = true; applyOnce(stmt); } };
    stmt.then = (onOk, onErr) => Promise.resolve().then(() => stmt.apply()).then(onOk, onErr);
    return stmt;
  }
  const db = {
    select() {
      const sel = { table: null, params: [], ordered: false, limit: null };
      const chain = {
        from(table) { sel.table = getTableName(table); return chain; },
        where(cond) { sel.params = decodeSql(cond).params; return chain; },
        orderBy() { sel.ordered = true; return chain; },
        limit(n) { sel.limit = n; return chain; },
        then: (onOk, onErr) => Promise.resolve().then(() => resolveSelect(sel)).then(onOk, onErr),
      };
      return chain;
    },
    insert(table) {
      const name = getTableName(table);
      return {
        values(v) {
          const stmt = statement('insert', name, (s) => {
            rec.inserts.push({ table: name, values: s.values, conflict: s.conflict !== null });
            if (name === 'plan_meta') store.meta.set(s.values.key, s.values.value);
            else if (name === 'body_measurements') store.body.push({ id: store.nextBodyId++, ...s.values });
            else throw new Error(`double cannot insert into ${name}`);
          });
          stmt.values = v;
          stmt.onConflictDoUpdate = (opts) => { stmt.conflict = opts; return stmt; };
          return stmt;
        },
      };
    },
    update(table) {
      const name = getTableName(table);
      return {
        set(v) {
          return {
            where(cond) {
              const params = decodeSql(cond).params;
              return statement('update', name, () => {
                rec.updates.push({ table: name, set: v, params });
                if (name === 'body_measurements') {
                  const row = store.body.find((r) => r.id === params[0]);
                  if (row) Object.assign(row, v);
                }
              });
            },
          };
        },
      };
    },
    async batch(statements) {
      rec.batches.push(statements.map((s) => `${s.table}:${s.values?.key ?? s.kind}`));
      for (const s of statements) s.apply();
      return statements.map(() => []);
    },
    async all(query) {
      rec.all.push(decodeSql(query));
      return store.allQueue.length > 0 ? store.allQueue.shift() : [];
    },
  };
  const ctx = {
    viewer: {
      source: 'local', authenticated: true, spaceSlug: 'space-6',
      userId: 'synthetic-owner', ownerUserId: 'synthetic-owner', isOwner: true,
    },
    db: () => { rec.dbCalls++; return db; },
    invalidateQueries: () => { rec.invalidates++; },
  };
  return { ctx, rec, store };
}
const metaJson = (store, key) => JSON.parse(store.meta.get(key));

// --- updateSet ---
async function runUpdateSet(A, report) {
  {
    const { ctx, rec } = makeHarness({ allQueue: [[{ id: 11 }]] });
    const before = Date.now();
    const r = await A.updateSet.handler(ctx, { id: 11, weight: 42.5, reps: 9, rir: 2, completed: true });
    const stmt = rec.all[0];
    report('updateSet success: one RETURNING row is ok and invalidates once',
      eq(r, { ok: true, forbidden: false }) && rec.invalidates === 1 && rec.all.length === 1);
    report('updateSet success: params are weight/reps/completed=1/rir/updated_at/id in order',
      stmt.params.length === 6 && eq(stmt.params.slice(0, 4), [42.5, 9, 1, 2])
        && typeof stmt.params[4] === 'number' && stmt.params[4] >= before && stmt.params[5] === 11);
    report('updateSet success: handler built the active-workout guard into the statement text',
      stmt.text.includes('UPDATE workout_sets') && stmt.text.includes('completed_at IS NULL')
        && stmt.text.includes('initializing = 0') && stmt.text.includes('RETURNING id'));
  }
  {
    const { ctx, rec } = makeHarness({ allQueue: [[{ id: 11 }]] });
    const r = await A.updateSet.handler(ctx, { id: 11, weight: null, reps: null, completed: false });
    const stmt = rec.all[0];
    report('updateSet omitted rir keeps the stored column (rir = rir, no rir param)',
      r.ok === true && stmt.text.includes('rir = rir') && stmt.params.length === 5);
    report('updateSet null weight/reps pass through and completed=false binds 0',
      eq(stmt.params.slice(0, 3), [null, null, 0]) && stmt.params[4] === 11);
  }
  {
    const { ctx, rec } = makeHarness({ allQueue: [[{ id: 11 }]] });
    await A.updateSet.handler(ctx, { id: 11, weight: 10, reps: 5, rir: null, completed: true });
    report('updateSet rir=null binds an explicit null (clear), not rir = rir',
      !rec.all[0].text.includes('rir = rir') && rec.all[0].params.length === 6 && rec.all[0].params[3] === null);
  }
  for (const rir of [0, 5]) {
    const { ctx, rec } = makeHarness({ allQueue: [[{ id: 11 }]] });
    const r = await A.updateSet.handler(ctx, { id: 11, weight: 10, reps: 5, rir, completed: true });
    report(`updateSet rir boundary ${rir} is accepted and bound`,
      r.ok === true && rec.all[0].params[3] === rir);
  }
  for (const rir of [6, -1, 2.5, NaN]) {
    const { ctx, rec } = makeHarness({ allQueue: [[{ id: 11 }]] });
    const r = await A.updateSet.handler(ctx, { id: 11, weight: 10, reps: 5, rir, completed: true });
    report(`updateSet invalid rir ${String(rir)} is refused before any DB access`,
      eq(r, { ok: false, forbidden: false }) && rec.dbCalls === 0 && rec.all.length === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec } = makeHarness({ allQueue: [[]] });
    const r = await A.updateSet.handler(ctx, { id: 999, weight: 10, reps: 5, rir: 1, completed: true });
    report('updateSet conditional-write zero rows is ok:false with no invalidation',
      eq(r, { ok: false, forbidden: false }) && rec.all.length === 1 && rec.invalidates === 0);
  }
}

// --- addSet ---
const PREVIOUS_SETS = [
  { id: 52, workoutId: 9, exerciseKey: 'synthetic_press', exerciseName: 'Synthetic Press',
    setNumber: 3, targetReps: '8-10', weight: 42.5, reps: 9, rir: 2, restSeconds: 90, completed: true },
  { id: 51, workoutId: 9, exerciseKey: 'synthetic_press', exerciseName: 'Synthetic Press',
    setNumber: 2, targetReps: '8-10', weight: 40, reps: 10, rir: 3, restSeconds: 90, completed: true },
];
async function runAddSet(A, report) {
  {
    const inserted = { id: 53, workout_id: 9, exercise_key: 'synthetic_press',
      exercise_name: 'Synthetic Press', set_number: 4, target_reps: '8-10', weight: 42.5,
      reps: null, rir: null, rest_seconds: 90, completed: 0 };
    const { ctx, rec } = makeHarness({ sets: PREVIOUS_SETS, allQueue: [[inserted]] });
    const r = await A.addSet.handler(ctx, { workout_id: 9, exercise_key: 'synthetic_press' });
    const stmt = rec.all[0];
    report('addSet success maps the RETURNING row (completed 0 -> false) and invalidates once',
      r.forbidden === false && rec.invalidates === 1 && eq(r.set, { ...inserted, completed: false }));
    report('addSet read the exercise sets for the workout, ordered, before writing',
      rec.selects.length === 1 && rec.selects[0].table === 'workout_sets'
        && eq(rec.selects[0].params, [9, 'synthetic_press']) && rec.selects[0].ordered === true);
    report('addSet insert params carry the previous set with set_number + 1 and the rest snapshot',
      eq(stmt.params.slice(0, 5), ['synthetic_press', 'Synthetic Press', 4, '8-10', 42.5])
        && stmt.params[5] === stmt.params[6] && typeof stmt.params[5] === 'number'
        && stmt.params[7] === 90 && stmt.params[8] === 9 && stmt.params.length === 9);
    report('addSet handler built INSERT..SELECT with the active-workout guard in the text',
      stmt.text.includes('INSERT INTO workout_sets') && stmt.text.includes('FROM workouts')
        && stmt.text.includes('completed_at IS NULL') && stmt.text.includes('initializing = 0')
        && stmt.text.includes('RETURNING'));
  }
  {
    const { ctx, rec } = makeHarness({ sets: [] });
    let error = null;
    try { await A.addSet.handler(ctx, { workout_id: 9, exercise_key: 'synthetic_missing' }); }
    catch (e) { error = e; }
    report('addSet with no previous exercise throws the fixed safe error and writes nothing',
      error instanceof Error && error.message === '没有找到这个动作'
        && rec.all.length === 0 && rec.inserts.length === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec } = makeHarness({ sets: PREVIOUS_SETS, allQueue: [[]] });
    const r = await A.addSet.handler(ctx, { workout_id: 9, exercise_key: 'synthetic_press' });
    report('addSet conditional-insert zero rows is {forbidden:false,set:null}, no invalidation',
      eq(r, { forbidden: false, set: null }) && rec.all.length === 1 && rec.invalidates === 0);
  }
  {
    const previous = [{ ...PREVIOUS_SETS[0], weight: null, restSeconds: null }];
    const inserted = { id: 53, workout_id: 9, exercise_key: 'synthetic_press',
      exercise_name: 'Synthetic Press', set_number: 4, target_reps: '8-10', weight: null,
      reps: null, rir: null, rest_seconds: null, completed: 1 };
    const { ctx, rec } = makeHarness({ sets: previous, allQueue: [[inserted]] });
    const r = await A.addSet.handler(ctx, { workout_id: 9, exercise_key: 'synthetic_press' });
    report('addSet null weight and null rest snapshot carry as null params',
      rec.all[0].params[4] === null && rec.all[0].params[7] === null);
    report('addSet RETURNING completed 1 maps to true and null rest stays null',
      r.set.completed === true && r.set.rest_seconds === null && r.set.weight === null);
  }
}

// --- updateScheduleMode ---
const ROTATION_META = {
  schedule_mode: 'rotation',
  rotation_sequence: JSON.stringify(['push', 'pull', 'legs', 'rest', 'swim']),
  rotation_state: JSON.stringify({
    cycle: 4, startsOn: '2020-02-03', lastCycleCompletedOn: '2020-02-01',
    completed: [
      { index: 0, code: 'push', dateKey: '2020-02-03', workoutId: 101 },
      { index: 1, code: 'pull', dateKey: '2020-02-04', workoutId: 102 },
      { index: 2, code: 'legs', dateKey: '2020-02-05', workoutId: 103 },
    ],
  }),
};
async function runUpdateScheduleMode(A, report) {
  {
    const { ctx, rec, store } = makeHarness();
    const before = laToday();
    const r = await A.updateScheduleMode.handler(ctx, { mode: 'rotation' });
    const after = laToday();
    const state = metaJson(store, 'rotation_state');
    report('updateScheduleMode first activation: ok, one mode+state batch, no sequence write',
      eq(r, { ok: true, forbidden: false, error: null }) && rec.invalidates === 1
        && eq(rec.batches, [['plan_meta:schedule_mode', 'plan_meta:rotation_state']])
        && !store.meta.has('rotation_sequence') && store.meta.get('schedule_mode') === 'rotation');
    report('updateScheduleMode first activation initialises cycle 1 from today, no progress',
      state.cycle === 1 && oneOf(state.startsOn, [before, after])
        && eq(state.completed, []) && state.lastCycleCompletedOn === null);
  }
  {
    const { ctx, rec, store } = makeHarness({ meta: { ...ROTATION_META } });
    const r = await A.updateScheduleMode.handler(ctx, { mode: 'week' });
    report('updateScheduleMode back to week preserves the sequence string and queue progress',
      r.ok === true && store.meta.get('schedule_mode') === 'week'
        && store.meta.get('rotation_sequence') === ROTATION_META.rotation_sequence
        && eq(metaJson(store, 'rotation_state'), JSON.parse(ROTATION_META.rotation_state))
        && rec.batches[0].length === 2);
  }
  {
    const { ctx, rec, store } = makeHarness({ meta: { ...ROTATION_META } });
    const r = await A.updateScheduleMode.handler(ctx,
      { mode: 'rotation', rotation_sequence: ['push', 'rest', 'legs'] });
    const state = metaJson(store, 'rotation_state');
    report('updateScheduleMode sequence replacement writes mode+state+sequence in one batch',
      r.ok === true && eq(rec.batches,
        [['plan_meta:schedule_mode', 'plan_meta:rotation_state', 'plan_meta:rotation_sequence']])
        && eq(metaJson(store, 'rotation_sequence'), ['push', 'rest', 'legs']));
    report('updateScheduleMode replacement keeps cycle/startsOn and only index+code matches',
      state.cycle === 4 && state.startsOn === '2020-02-03' && state.lastCycleCompletedOn === '2020-02-01'
        && eq(state.completed.map((c) => [c.index, c.code, c.workoutId]),
          [[0, 'push', 101], [2, 'legs', 103]]));
  }
  const invalid = [
    ['empty', []],
    ['no workout step', ['rest', 'swim']],
    ['unknown code', ['push', 'synthetic_unknown']],
    ['retired shoulder', ['shoulder']],
    ['11 steps', Array(11).fill('push')],
  ];
  for (const [label, sequence] of invalid) {
    const { ctx, rec } = makeHarness({ meta: { ...ROTATION_META } });
    const r = await A.updateScheduleMode.handler(ctx, { mode: 'rotation', rotation_sequence: sequence });
    report(`updateScheduleMode invalid sequence (${label}) is refused before any DB access`,
      eq(r, { ok: false, forbidden: false, error: '轮转序列不合法：需要 1–10 节，包含至少一节训练课' })
        && rec.dbCalls === 0 && rec.batches.length === 0 && rec.invalidates === 0);
  }
  for (const [label, sequence] of [
    ['1 step', ['push']],
    ['10 steps', ['push', 'pull', 'legs', 'rest', 'swim', 'push', 'pull', 'legs', 'rest', 'swim']],
  ]) {
    const { ctx, store } = makeHarness();
    const r = await A.updateScheduleMode.handler(ctx, { mode: 'rotation', rotation_sequence: sequence });
    report(`updateScheduleMode boundary sequence (${label}) is accepted and stored verbatim`,
      r.ok === true && eq(metaJson(store, 'rotation_sequence'), sequence));
  }
  {
    const { ctx, store } = makeHarness({
      meta: { schedule_mode: 'rotation', rotation_sequence: 'not-json', rotation_state: 'broken' },
    });
    const before = laToday();
    const r = await A.updateScheduleMode.handler(ctx, { mode: 'rotation' });
    const state = metaJson(store, 'rotation_state');
    report('updateScheduleMode malformed stored sequence/state falls back to a fresh cycle',
      r.ok === true && state.cycle === 1 && oneOf(state.startsOn, [before, laToday()])
        && eq(state.completed, []));
  }
}

// --- completeRotationStep ---
async function runCompleteRotationStep(A, report) {
  {
    const { ctx, rec } = makeHarness();
    const r = await A.completeRotationStep.handler(ctx, {});
    report('completeRotationStep in week mode (no mode key) is refused with zero writes',
      eq(r, { ok: false, forbidden: false, error: '当前是固定周模式，轮转未启用' })
        && rec.inserts.length === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec } = makeHarness({ meta: { schedule_mode: 'rotation' } });
    const r = await A.completeRotationStep.handler(ctx, {});
    report('completeRotationStep at a workout head is refused with zero writes',
      eq(r, { ok: false, forbidden: false, error: '下一节是训练课，完成训练后会自动推进' })
        && rec.inserts.length === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec, store } = makeHarness({ meta: {
      schedule_mode: 'rotation',
      rotation_sequence: JSON.stringify(['push', 'rest', 'swim']),
      rotation_state: JSON.stringify({ cycle: 2, startsOn: '2020-03-01', lastCycleCompletedOn: '2020-02-27',
        completed: [{ index: 0, code: 'push', dateKey: '2020-03-01', workoutId: 201 }] }),
    } });
    const before = laToday();
    const rest = await A.completeRotationStep.handler(ctx, {});
    const afterRest = metaJson(store, 'rotation_state');
    report('completeRotationStep marks the rest head done today with workoutId null',
      rest.ok === true && rec.invalidates === 1 && afterRest.cycle === 2
        && afterRest.completed.length === 2
        && afterRest.completed[1].index === 1 && afterRest.completed[1].code === 'rest'
        && afterRest.completed[1].workoutId === null
        && oneOf(afterRest.completed[1].dateKey, [before, laToday()]));
    const swim = await A.completeRotationStep.handler(ctx, {});
    const afterSwim = metaJson(store, 'rotation_state');
    const today = [before, laToday()];
    report('completeRotationStep closing swim rolls the cycle: +1, starts tomorrow, progress cleared',
      swim.ok === true && afterSwim.cycle === 3 && eq(afterSwim.completed, [])
        && oneOf(afterSwim.lastCycleCompletedOn, today)
        && oneOf(afterSwim.startsOn, today.map(nextDay)));
    const writes = rec.inserts.length;
    const again = await A.completeRotationStep.handler(ctx, {});
    report('completeRotationStep is not a free advance: the new cycle workout head is refused',
      again.ok === false && again.error === '下一节是训练课，完成训练后会自动推进'
        && rec.inserts.length === writes && rec.invalidates === 2);
  }
  {
    const { ctx, rec } = makeHarness({ meta: {
      schedule_mode: 'rotation',
      rotation_sequence: JSON.stringify(['push', 'rest']),
      rotation_state: JSON.stringify({ cycle: 1, startsOn: '2020-03-01', lastCycleCompletedOn: null,
        completed: [
          { index: 0, code: 'push', dateKey: '2020-03-01', workoutId: 201 },
          { index: 1, code: 'rest', dateKey: '2020-03-02', workoutId: null },
        ] }),
    } });
    const r = await A.completeRotationStep.handler(ctx, {});
    report('completeRotationStep with every step already complete is refused with zero writes',
      eq(r, { ok: false, forbidden: false, error: '本轮已全部完成' })
        && rec.inserts.length === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec } = makeHarness({ meta: {
      schedule_mode: 'rotation',
      rotation_sequence: JSON.stringify(['push', 'rest']),
      rotation_state: JSON.stringify({ cycle: 5, startsOn: '2999-01-01', lastCycleCompletedOn: null,
        completed: [{ index: 0, code: 'push', dateKey: '2999-01-01', workoutId: 201 }] }),
    } });
    const r = await A.completeRotationStep.handler(ctx, {});
    report('completeRotationStep before the cycle startsOn hits the recorder-null refusal, zero writes',
      eq(r, { ok: false, forbidden: false, error: '这一节暂时不能标记完成，请刷新后重试' })
        && rec.inserts.length === 0 && rec.invalidates === 0);
  }
}

// --- saveBodyMeasurement ---
async function runSaveBodyMeasurement(A, report) {
  const otherDay = { id: 3, measuredAt: '2020-01-01', bodyWeight: 70, weightUnit: 'kg',
    waist: 80, chest: null, hips: null, arm: null, thigh: null };
  {
    const { ctx, rec, store } = makeHarness({ body: [otherDay] });
    const r = await A.saveBodyMeasurement.handler(ctx,
      { measured_at: '2020-01-02', body_weight: 154.5, unit: 'lb', waist: 81.5 });
    report('saveBodyMeasurement new date inserts one row, omitted circumferences null',
      r.ok === true && r.forbidden === false && r.error === null && rec.invalidates === 1
        && rec.inserts.length === 1 && rec.updates.length === 0
        && eq(rec.inserts[0].values, { measuredAt: '2020-01-02', bodyWeight: 154.5, weightUnit: 'lb',
          waist: 81.5, chest: null, hips: null, arm: null, thigh: null }));
    report('saveBodyMeasurement echoes exactly what was recorded, nulls included',
      eq(r.measurement, { measured_at: '2020-01-02', body_weight: 154.5, unit: 'lb',
        waist: 81.5, chest: null, hips: null, arm: null, thigh: null }));
    const again = await A.saveBodyMeasurement.handler(ctx,
      { measured_at: '2020-01-02', body_weight: 153, unit: 'lb', chest: 99 });
    report('saveBodyMeasurement same date upserts via update of the existing row id only',
      again.ok === true && rec.inserts.length === 1 && rec.updates.length === 1
        && rec.updates[0].table === 'body_measurements' && eq(rec.updates[0].params, [4])
        && rec.updates[0].set.bodyWeight === 153 && rec.updates[0].set.chest === 99
        && rec.updates[0].set.waist === null && rec.updates[0].set.updatedAt instanceof Date);
    report('saveBodyMeasurement same-date overwrite leaves one row that date, other dates untouched',
      store.body.length === 2
        && store.body.filter((row) => row.measuredAt === '2020-01-02').length === 1
        && store.body.find((row) => row.measuredAt === '2020-01-02').bodyWeight === 153
        && eq(store.body.find((row) => row.id === 3), otherDay));
  }
  {
    const { ctx, rec } = makeHarness();
    const r = await A.saveBodyMeasurement.handler(ctx,
      { measured_at: '2999-01-01', body_weight: 70, unit: 'kg' });
    report('saveBodyMeasurement future date is refused before any DB access',
      eq(r, { ok: false, forbidden: false, error: '日期不能晚于今天', measurement: null })
        && rec.dbCalls === 0 && rec.invalidates === 0);
  }
  {
    const { ctx, rec } = makeHarness();
    const before = laToday();
    const r = await A.saveBodyMeasurement.handler(ctx,
      { body_weight: 71.2, unit: 'kg', waist: null, arm: 33.5 });
    report('saveBodyMeasurement omitted date is today (LA frame); kg and explicit null pass through',
      r.ok === true && oneOf(r.measurement.measured_at, [before, laToday()])
        && r.measurement.unit === 'kg' && r.measurement.waist === null && r.measurement.arm === 33.5
        && rec.inserts[0].values.measuredAt === r.measurement.measured_at);
  }
  {
    const { ctx } = makeHarness();
    const r = await A.saveBodyMeasurement.handler(ctx,
      { measured_at: laToday(), body_weight: 71, unit: 'kg' });
    report('saveBodyMeasurement explicit today is allowed (only strictly-future is refused)',
      r.ok === true && r.error === null);
  }
}

await runUpdateSet(Actions, check);
await runAddSet(Actions, check);
await runUpdateScheduleMode(Actions, check);
await runCompleteRotationStep(Actions, check);
await runSaveBodyMeasurement(Actions, check);

// --- executed mutations in isolated copies of server/src ---
// Each mutant re-runs the relevant section above against the mutated
// production handlers; the named check must flip red. Only the temp
// copies created here are removed afterwards.
const mutantDirs = [];
process.on('exit', () => {
  for (const dir of mutantDirs) rmSync(dir, { recursive: true, force: true });
});
async function loadMutant(from, to) {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const dir = mkdtempSync(join(root, '.validate-audit12-mutant-'));
  mutantDirs.push(dir);
  cpSync(join(root, 'server/src'), join(dir, 'src'), { recursive: true });
  const actionsPath = join(dir, 'src/actions.ts');
  const original = readFileSync(actionsPath, 'utf8');
  if (original.split(from).length !== 2) throw new Error(`mutation anchor not unique: ${from}`);
  writeFileSync(actionsPath, original.replace(from, to));
  return (await import(pathToFileURL(actionsPath).href)).Actions;
}
async function sectionFailures(run, A) {
  const failed = [];
  await run(A, (name, ok) => { if (!ok) failed.push(name); });
  return failed;
}
const MUTATIONS = [
  ['dropping the updateSet zero-row verdict', runUpdateSet,
    'if (updatedRows.length === 0) return { ok: false, forbidden: false };',
    'if (false) return { ok: false, forbidden: false };',
    'updateSet conditional-write zero rows'],
  ['widening the RIR bound from 5 to 6', runUpdateSet,
    'rir > 5) return "RIR 需要是 0–5 的整数";',
    'rir > 6) return "RIR 需要是 0–5 的整数";',
    'updateSet invalid rir 6'],
  ['advancing addSet set_number by 2', runAddSet,
    '${previous.setNumber + 1}', '${previous.setNumber + 2}',
    'addSet insert params carry the previous set'],
  ['dropping the completeRotationStep workout-head refusal', runCompleteRotationStep,
    'if (isRotationWorkoutCode(view.nextCode)) {', 'if (false) {',
    'completeRotationStep at a workout head'],
  ['dropping the saveBodyMeasurement future-date rejection', runSaveBodyMeasurement,
    'if (measuredAt > todayKey) {', 'if (false) {',
    'saveBodyMeasurement future date'],
];
for (const [label, run, from, to, expectedRed] of MUTATIONS) {
  const failed = await sectionFailures(run, await loadMutant(from, to));
  check(`mutation: ${label} flips a check red`,
    failed.some((name) => name.includes(expectedRed)),
    failed.length > 0 ? `${failed.length} red` : 'no check went red');
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
