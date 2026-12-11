// ROTATION-001 validation — rotation queue scheduling borrowed
// from openGym's rotation.js + queue.js. Evaluates the REAL
// production module (server/src/rotation.ts, whole file, types
// stripped) over synthetic data only:
//  - the next session is the first uncompleted step, unbound to
//    any weekday; a missed day changes nothing (no function of
//    "today" advances the queue — only a recorded completion does);
//  - a workout completion closes the FIRST uncompleted step with
//    the same code (out-of-order work counts for its own step);
//  - a non-workout step (rest / swim) can only be recorded at the
//    head of the queue, and a workout step can never be recorded
//    with workoutId null by the rest path's rule set — the recorder
//    itself accepts any code, so the head rule is what the
//    completeRotationStep action relies on;
//  - closing a cycle rolls over: cycle + 1, startsOn = the day
//    after the closing date, no completions carried over, and the
//    closing date kept as lastCycleCompletedOn;
//  - work dated before the cycle's startsOn never counts in it;
//  - sequence edits preserve the cycle, startsOn and every
//    completed step whose index + code still match;
//  - malformed stored state falls back to a fresh cycle and never
//    invents progress;
//  - wiring: actions.ts stores mode/sequence/state in plan_meta,
//    getPlan returns schedule_mode + rotation, completeWorkout
//    records completions, updatePlan never writes the rotation
//    keys, the shoulder day is retired as a template (merged into
//    push/pull by migration 0016, W-SHOULDER-MERGE-001), and
//    the client reads the queue on the today tab and offers the
//    mode switch on the plan tab;
//  - migration 0018 (2026-12-10, owner-approved one-off repair):
//    0016 rewrote the stored sequence without repositioning the
//    queue's completed entries, so legs/rest/pull sat at indexes
//    0/1/4 and the parser silently dropped all three. 0018
//    repositions them by code (pull→1, legs→2, rest→3) under the
//    three-way sequence only, preserving every other field, and
//    touches nothing but the rotation_state progress row.
// Synthetic data only: no real training record appears in this file.
import { readFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';

const require = createRequire(import.meta.url);
const { createClient } = require('@libsql/client');

const moduleSrc = readFileSync(new URL('./server/src/rotation.ts', import.meta.url), 'utf8');
const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const schemaSrc = readFileSync(new URL('./server/src/schema.ts', import.meta.url), 'utf8');
const migrationSrc = readFileSync(
  new URL('./drizzle/0015_add_shoulder_routine_and_rotation_scheduling.sql', import.meta.url),
  'utf8',
);
const migration16Src = readFileSync(
  new URL('./drizzle/0016_merge_shoulder_into_push_pull_three_way_split.sql', import.meta.url),
  'utf8',
);
const migration18Src = readFileSync(
  new URL('./drizzle/0018_reposition_rotation_progress_by_code.sql', import.meta.url),
  'utf8',
);

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}
function loadModule(source) {
  const code = stripTypeScriptTypes(source).replace(/^export /gm, '');
  return new Function(
    `${code}\nreturn { ROTATION_VERSION, DEFAULT_ROTATION_SEQUENCE, validateRotationSequence, parseRotationSequence, parseRotationState, defaultRotationState, nextDateKey, buildRotationView, recordRotationCompletion, isRotationWorkoutCode };`,
  )();
}
const R = loadModule(moduleSrc);

const SEQ = ['push', 'pull', 'legs', 'rest', 'swim'];
const fresh = () => R.defaultRotationState('2026-12-07');

// --- sequence definition ---
check('default sequence is 推→拉→腿→rest→游泳 (三分化 + swim, shoulder merged away 2026-12-09)', JSON.stringify(R.DEFAULT_ROTATION_SEQUENCE) === JSON.stringify(SEQ));
check('validate accepts the default sequence', JSON.stringify(R.validateRotationSequence(SEQ)) === JSON.stringify(SEQ));
check('validate rejects the retired shoulder step code', R.validateRotationSequence(['push', 'pull', 'legs', 'rest', 'shoulder']) === null);
check('validate rejects unknown codes', R.validateRotationSequence(['push', 'nope']) === null);
check('validate rejects a cycle with no workout step', R.validateRotationSequence(['rest', 'swim']) === null);
check('validate rejects an empty sequence', R.validateRotationSequence([]) === null);
check('parse falls back to the default on garbage', JSON.stringify(R.parseRotationSequence('{oops')) === JSON.stringify(SEQ));

// --- queue basics: next = first uncompleted, missed day is a no-op ---
{
  const view = R.buildRotationView(SEQ, fresh());
  check('fresh cycle: next is push, cycle 1', view.nextCode === 'push' && view.nextIndex === 0 && view.cycle === 1);
  check('fresh cycle: nothing done, not complete', view.steps.every((s) => !s.done) && view.cycleComplete === false);
  // A missed day: the state is a pure function of recorded
  // completions — rebuilding the view on a later date (a new
  // default state is only for absent storage) cannot advance it.
  const later = R.parseRotationState(JSON.stringify(fresh()), SEQ, '2026-12-20');
  check('missed days never advance the queue', R.buildRotationView(SEQ, later).nextCode === 'push');
}

// --- recording completions ---
{
  let state = fresh();
  state = R.recordRotationCompletion({ sequence: SEQ, state, code: 'push', dateKey: '2026-12-07', workoutId: 101 });
  check('completing push advances the head to pull', R.buildRotationView(SEQ, state).nextCode === 'pull');
  const dup = R.recordRotationCompletion({ sequence: SEQ, state, code: 'push', dateKey: '2026-12-08', workoutId: 102 });
  check('a second push in the same cycle records nothing (step already done)', dup === null);
  const ooo = R.recordRotationCompletion({ sequence: SEQ, state, code: 'legs', dateKey: '2026-12-08', workoutId: 103 });
  check('out-of-order legs counts for its own step', ooo !== null && R.buildRotationView(SEQ, ooo).steps[2].done === true);
  check('head stays pull after out-of-order legs', R.buildRotationView(SEQ, ooo).nextCode === 'pull');
  const restEarly = R.recordRotationCompletion({ sequence: SEQ, state: ooo, code: 'rest', dateKey: '2026-12-09', workoutId: null });
  check('rest cannot be marked before it reaches the head', restEarly === null);
  let s2 = R.recordRotationCompletion({ sequence: SEQ, state: ooo, code: 'pull', dateKey: '2026-12-09', workoutId: 104 });
  const restOk = R.recordRotationCompletion({ sequence: SEQ, state: s2, code: 'rest', dateKey: '2026-12-10', workoutId: null });
  check('rest at the head can be marked', restOk !== null && R.buildRotationView(SEQ, restOk).nextCode === 'swim');
  const closed = R.recordRotationCompletion({ sequence: SEQ, state: restOk, code: 'swim', dateKey: '2026-12-11', workoutId: null });
  check('closing step rolls the cycle over', closed.cycle === 2 && closed.completed.length === 0);
  check('next cycle starts the day after the closing completion', closed.startsOn === '2026-12-12');
  check('closing date is kept as lastCycleCompletedOn', closed.lastCycleCompletedOn === '2026-12-11');
  const early = R.recordRotationCompletion({ sequence: SEQ, state: closed, code: 'push', dateKey: '2026-12-11', workoutId: 106 });
  check('work before the new cycle startsOn never counts in it', early === null);
  const onTime = R.recordRotationCompletion({ sequence: SEQ, state: closed, code: 'push', dateKey: '2026-12-12', workoutId: 107 });
  check('work on startsOn counts', onTime !== null && onTime.cycle === 2);
}

// --- date math ---
check('nextDateKey crosses a month boundary', R.nextDateKey('2026-12-31') === '2027-01-01');
check('nextDateKey handles February in a non-leap year', R.nextDateKey('2026-02-28') === '2026-03-01');

// --- sequence edit preservation ---
{
  let state = fresh();
  state = R.recordRotationCompletion({ sequence: SEQ, state, code: 'push', dateKey: '2026-12-07', workoutId: 201 });
  const edited = ['push', 'legs', 'pull', 'rest', 'swim']; // pull/legs swapped
  const reparsed = R.parseRotationState(JSON.stringify(state), edited, '2026-12-08');
  check('sequence edit keeps cycle + startsOn', reparsed.cycle === 1 && reparsed.startsOn === '2026-12-07');
  check('sequence edit keeps completions that still match (push at 0)', reparsed.completed.length === 1 && reparsed.completed[0].code === 'push');
  const broken = R.parseRotationState('not json', SEQ, '2026-12-08');
  check('corrupt stored state falls back to a fresh cycle, inventing nothing', broken.cycle === 1 && broken.completed.length === 0 && broken.startsOn === '2026-12-08');
}

// --- wiring ---
check('actions store rotation in plan_meta keys', serverSrc.includes('SCHEDULE_MODE_KEY = "schedule_mode"') && serverSrc.includes('ROTATION_SEQUENCE_KEY = "rotation_sequence"') && serverSrc.includes('ROTATION_STATE_KEY = "rotation_state"'));
check('getPlan returns schedule_mode + rotation', serverSrc.includes('schedule_mode: rotationData.mode') && serverSrc.includes('next_code: rotationView.nextCode'));
check('completeWorkout records rotation completions', serverSrc.includes('recordWorkoutForRotation(ctx, completedRoutine'));
check('updateScheduleMode + completeRotationStep actions exist', serverSrc.includes('updateScheduleMode: defineAction') && serverSrc.includes('completeRotationStep: defineAction'));
check('updatePlan batch never writes rotation keys', !serverSrc.slice(serverSrc.indexOf('updatePlan: defineAction'), serverSrc.indexOf('updateScheduleMode: defineAction')).includes('ROTATION_STATE_KEY'));
check('shoulder is no longer a plan template key (三分化 + home only)', serverSrc.includes('PLAN_TEMPLATE_KEYS = ["push", "pull", "legs", "home_posture"]'));
check('shoulder is a retired routine key', serverSrc.includes('RETIRED_ROUTINE_KEYS: readonly RoutineKey[] = ["home_snowboard", "shoulder"]'));
check('migration 0016 moves the shoulder exercises into push/pull and archives the shoulder template', migration16Src.includes("routine = 'shoulder'") && migration16Src.includes('smith-shoulder-press') && migration16Src.includes('face-pull') && migration16Src.includes('front-raise') && migration16Src.includes('push-up-plus') && migration16Src.includes('plan_exercise_history'));
check('migration 0016 rewrites the stored rotation sequence to the swim step', migration16Src.includes('rotation_sequence') && migration16Src.includes('["push","pull","legs","rest","swim"]'));
check('schema workouts enum includes shoulder', schemaSrc.includes('"shoulder"'));
check('migration rebuilds the workouts check + seeds the shoulder template', migrationSrc.includes("'shoulder'") && migrationSrc.includes('smith-shoulder-press') && migrationSrc.includes('workouts_new'));
check('client today tab reads the queue in rotation mode', clientSrc.includes('planData?.schedule_mode === "rotation"') && clientSrc.includes('RotationTodayCard'));
check('client plan tab offers the mode switch', clientSrc.includes('ScheduleModeSection') && clientSrc.includes('updateScheduleMode'));
check('client rest step advances via completeRotationStep', clientSrc.includes('completeRotationStep'));
check('client keeps the shoulder exercise guides + history meta (the exercises live on in push/pull)', clientSrc.includes('"smith-shoulder-press": {') && clientSrc.includes('title: "肩日 · 游+肩"'));
check('client picker no longer offers the shoulder day', clientSrc.includes('const ALL_ROUTINES: Routine[] = ["push", "pull", "legs", "home_posture"]'));

// --- mutation sensitivity: break the rollover and the head rule ---
{
  const mutant1 = loadModule(moduleSrc.replace('startsOn: nextDateKey(dateKey)', 'startsOn: dateKey'));
  let state = mutant1.defaultRotationState('2026-12-07');
  for (const [code, day] of [['push', '2026-12-07'], ['pull', '2026-12-08'], ['legs', '2026-12-09'], ['rest', '2026-12-10'], ['swim', '2026-12-11']]) {
    state = mutant1.recordRotationCompletion({ sequence: SEQ, state, code, dateKey: day, workoutId: 1 }) ?? state;
  }
  check('mutation: same-day rollover start is caught', state.startsOn !== '2026-12-12');
  const mutant2 = loadModule(moduleSrc.replace('if (index !== head) return null;', 'if (index !== head) { /* mutated */ }'));
  let m2 = mutant2.defaultRotationState('2026-12-07');
  const restFirst = mutant2.recordRotationCompletion({ sequence: SEQ, state: m2, code: 'rest', dateKey: '2026-12-07', workoutId: null });
  check('mutation: dropping the rest head rule is caught', restFirst !== null);
}

// --- migration 0018: reposition the queue progress by code ---
{
  check('migration 0018 writes only the rotation_state progress row',
    /^\s*UPDATE plan_meta\b/.test(migration18Src)
    && migration18Src.includes("key = 'rotation_state'")
    && !/\b(workouts|workout_sets|plan_exercises|plan_schedule|plan_versions)\b/.test(migration18Src)
    && !/\b(INSERT|DELETE|DROP|ALTER|CREATE)\b/i.test(migration18Src));

  async function seededDb(sequence, state) {
    const client = createClient({ url: ':memory:' });
    await client.execute('CREATE TABLE plan_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    await client.execute('CREATE TABLE workouts (id INTEGER PRIMARY KEY, routine TEXT NOT NULL)');
    await client.execute('CREATE TABLE plan_exercises (id INTEGER PRIMARY KEY, routine TEXT NOT NULL, exercise_key TEXT NOT NULL)');
    if (sequence !== null) {
      await client.execute({ sql: 'INSERT INTO plan_meta VALUES (?, ?)', args: ['rotation_sequence', sequence] });
    }
    if (state !== null) {
      await client.execute({ sql: 'INSERT INTO plan_meta VALUES (?, ?)', args: ['rotation_state', state] });
    }
    await client.execute("INSERT INTO workouts VALUES (301, 'legs'), (302, 'pull')");
    await client.execute("INSERT INTO plan_exercises VALUES (1, 'push', 'synthetic-press')");
    return client;
  }
  const metaValue = async (client, key) =>
    (await client.execute({ sql: 'SELECT value FROM plan_meta WHERE key = ?', args: [key] })).rows[0]?.value ?? null;
  const apply18 = async (client) => {
    for (const chunk of migration18Src.split('--> statement-breakpoint')) {
      if (chunk.trim()) await client.execute(chunk.trim());
    }
  };

  // The diagnosed shape, synthetic ids/dates: 0016 changed the
  // sequence but left legs at 0, rest at 1 and pull at 4.
  const misplaced = JSON.stringify({
    cycle: 1,
    startsOn: '2027-01-04',
    completed: [
      { index: 0, code: 'legs', dateKey: '2027-01-05', workoutId: 301 },
      { index: 1, code: 'rest', dateKey: '2027-01-06', workoutId: null },
      { index: 4, code: 'pull', dateKey: '2027-01-07', workoutId: 302 },
    ],
    lastCycleCompletedOn: null,
  });
  check('before 0018 the parser drops all three misplaced entries',
    R.parseRotationState(misplaced, SEQ, '2027-01-08').completed.length === 0);
  {
    const client = await seededDb('["push","pull","legs","rest","swim"]', misplaced);
    await apply18(client);
    const repaired = JSON.parse(await metaValue(client, 'rotation_state'));
    const byCode = Object.fromEntries(repaired.completed.map((e) => [e.code, e]));
    check('0018 repositions by code: pull→1, legs→2, rest→3',
      byCode.pull.index === 1 && byCode.legs.index === 2 && byCode.rest.index === 3);
    check('0018 preserves dates, workoutIds, cycle and startsOn',
      byCode.legs.dateKey === '2027-01-05' && byCode.legs.workoutId === 301
      && byCode.rest.dateKey === '2027-01-06' && byCode.rest.workoutId === null
      && byCode.pull.dateKey === '2027-01-07' && byCode.pull.workoutId === 302
      && repaired.cycle === 1 && repaired.startsOn === '2027-01-04'
      && repaired.lastCycleCompletedOn === null && repaired.completed.length === 3);
    const state = R.parseRotationState(JSON.stringify(repaired), SEQ, '2027-01-08');
    check('after 0018 the queue keeps the three completions, next is still push',
      state.completed.length === 3 && R.buildRotationView(SEQ, state).nextCode === 'push');
    const afterPush = R.recordRotationCompletion({
      sequence: SEQ, state, code: 'push', dateKey: '2027-01-08', workoutId: 303,
    });
    check('after 0018 completing push goes straight to swim',
      afterPush !== null && R.buildRotationView(SEQ, afterPush).nextCode === 'swim');
    const workouts = (await client.execute('SELECT * FROM workouts ORDER BY id')).rows;
    const templates = (await client.execute('SELECT * FROM plan_exercises ORDER BY id')).rows;
    check('0018 leaves workout records, templates and the sequence untouched',
      JSON.stringify(workouts.map((r) => [r.id, r.routine])) === JSON.stringify([[301, 'legs'], [302, 'pull']])
      && templates.length === 1 && templates[0].exercise_key === 'synthetic-press'
      && (await metaValue(client, 'rotation_sequence')) === '["push","pull","legs","rest","swim"]');
  }
  {
    // Already-correct progress is not rewritten at all.
    const correct = JSON.stringify({
      cycle: 2, startsOn: '2027-01-11',
      completed: [{ index: 1, code: 'pull', dateKey: '2027-01-12', workoutId: 302 }],
      lastCycleCompletedOn: '2027-01-10',
    });
    const client = await seededDb('["push","pull","legs","rest","swim"]', correct);
    await apply18(client);
    check('0018 is a no-op on already-correct progress', (await metaValue(client, 'rotation_state')) === correct);
  }
  {
    // A different stored sequence owns its own indexes: no repair.
    const client = await seededDb('["legs","rest","push","swim","pull"]', misplaced);
    await apply18(client);
    check('0018 does not touch progress under a different sequence',
      (await metaValue(client, 'rotation_state')) === misplaced);
  }
  {
    const client = await seededDb(null, null);
    await apply18(client);
    check('0018 invents no progress on a fresh database', (await metaValue(client, 'rotation_state')) === null);
  }
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
