// L0.3 / L0.5 privacy validation for 训练记录 (space-6), REPOSITORY
// copy. Run with:
//   bun validate-l0-privacy.mjs
//
// Repository surface vs online: this copy has 13 actions
// (getDashboard, startWorkout, updateSet, addSet, completeWorkout,
// discardWorkout, getPlan, updatePlan, resolvePlanConflict,
// saveBodyMeasurement, toggleDailyItem, saveReadinessTip,
// refreshReadinessTip). The online artifact has 15; the two
// online-only actions (updateScheduleMode, completeRotationStep,
// from the 2026-12-07 rotation scheduling) are NOT reconstructed
// here and are not covered by this file — the online validator
// covers them. Gate difference kept as-is: in this repository copy
// refreshReadinessTip is strictly owner-only (isOwner), so only
// getDashboard and saveReadinessTip carry the no-viewer sync
// semantics; this validator pins refreshReadinessTip as strict
// (non-owner / no viewer / null viewer all refused, zero spawn)
// and does not widen any authorization.
//
// This imports and executes the REAL production handlers from
// server/src/actions.ts. It uses only synthetic requests, effect
// counters / throwing substitutes, and a fresh in-memory libsql
// database migrated with the real drizzle/*.sql sequence. It never
// opens app.db, starts a real sync, fetches the network, or creates
// a real identity session.
//
// Coverage:
//  - the exact 13-action surface and, in source order, an existing
//    owner/sync gate before the first ctx effect in every handler;
//  - every schema-valid direct handler call by an unauthorized
//    identity: a signed-in non-owner for all 13 actions, plus no
//    viewer and null viewer for the 11 strict actions. The two
//    existing no-viewer sync entries (getDashboard,
//    saveReadinessTip) keep their semantics, while a present
//    non-owner is still refused. Forbidden results must match the
//    existing typed empty shapes, echo no sentinel private field,
//    and access zero DB / spawn / fetch / invalidate / blob / tool /
//    inference surface;
//  - authorized empty, missing, invalid, or synthetic-success states
//    for all 13 actions over the in-memory database, distinguishable
//    from forbidden (addSet's missing exercise remains its existing
//    fixed safe error rather than a silent success);
//  - L0.5 sentinel tests: caller-supplied path / raw JSON / training
//    and health-like values never appear in plan or session
//    validation copy, schema issues, sync failure copy, or an
//    upstream exception from any action (refreshReadinessTip has no
//    local catch around spawnTask in this copy, so a spawn exception
//    must surface as the fixed generic SafeActionError; its
//    task.ok === false path keeps the existing fixed typed copy);
//  - production source scans for logging and dynamic error-copy
//    patterns, including the client's automatic failure notice;
//  - four mutation checks: weakening the strict gate, weakening the
//    sync gate (exercised on saveReadinessTip, an actually
//    sync-gated handler), bypassing exception sanitization, and
//    restoring a caller-echoing validation message must each flip a
//    check.
//
// Transport note: the SDK validates request schemas before a handler
// can run. The matrix therefore uses schema-valid direct calls (the
// calls that can reach a handler); malformed sentinel requests are
// separately checked to produce sentinel-free schema issues and, by
// construction, run no handler or database code.
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { createClient } = require('@libsql/client');
const { drizzle } = require('drizzle-orm/libsql');

const {
  Actions,
  DEFAULT_DAILY_ITEMS,
  DEFAULT_PLAN_SCHEDULE,
  DEFAULT_PLAN_TEMPLATES,
  validatePlanInput,
  validateSessionFinish,
} = await import('./server/src/actions.ts');
const schema = await import('./server/src/schema.ts');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}

const ACTION_NAMES = [
  'getDashboard',
  'startWorkout',
  'updateSet',
  'addSet',
  'completeWorkout',
  'discardWorkout',
  'getPlan',
  'updatePlan',
  'resolvePlanConflict',
  'saveBodyMeasurement',
  'toggleDailyItem',
  'saveReadinessTip',
  'refreshReadinessTip',
];
// Repository gates as they exist: only these two accept a no-viewer
// sync invocation. refreshReadinessTip is strict isOwner here.
const SYNC_ACTIONS = new Set(['getDashboard', 'saveReadinessTip']);
const GENERIC_ERROR = '操作失败，请稍后再试';
const SENTINEL_PATH = '/home/synthetic/private/training/database.sqlite';
const SENTINEL_JSON = '{"health":987654.321,"training":"SENTINEL_PRIVATE_TRAINING"}';
const SENTINEL_TRAINING = 'SENTINEL_PRIVATE_TRAINING';
const SENTINEL_NUMBER = '987654.321';
const SENTINELS = [SENTINEL_PATH, SENTINEL_JSON, SENTINEL_TRAINING, SENTINEL_NUMBER, '987654'];
const SENTINEL_ALL = `${SENTINEL_PATH} ${SENTINEL_JSON} ${SENTINEL_TRAINING} ${SENTINEL_NUMBER}`;

const ownerViewer = {
  source: 'local', authenticated: true, spaceSlug: 'space-6',
  userId: 'synthetic-owner', ownerUserId: 'synthetic-owner', isOwner: true,
};
const nonOwnerViewer = {
  source: 'local', authenticated: true, spaceSlug: 'space-6',
  userId: 'synthetic-non-owner', ownerUserId: 'synthetic-owner', isOwner: false,
};

function containsSentinel(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return SENTINELS.some((sentinel) => text.includes(sentinel));
}
function keysAre(value, expected) {
  return JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort());
}
async function capture(fn) {
  try {
    return { result: await fn(), error: null };
  } catch (error) {
    return { result: null, error };
  }
}

const sentinelAdvice = {
  tier: 'normal',
  label: SENTINEL_TRAINING,
  symbol: '✓',
  level: 3,
  headline: SENTINEL_PATH,
  status: '准备就绪',
  score: 9.87654,
  confidence: '高',
  signalCount: 5,
  reasons: [SENTINEL_JSON],
  missingSignals: [SENTINEL_TRAINING],
  readStartedAt: '2026-12-10T12:00:00.000Z',
};
// A schema- and validation-valid synthetic tip (tier meta pinned to
// readiness-tip.ts) so saveReadinessTip can reach its DB write.
const validTipPayload = {
  tier: 'normal',
  label: '正常计划',
  symbol: '✓',
  level: 3,
  headline: '按计划训练即可。',
  status: '准备就绪',
  score: 5,
  confidence: '高',
  signalCount: 5,
  reasons: [],
  missingSignals: [],
  readStartedAt: '2026-12-10T12:00:00.000Z',
};

const unauthorizedArgs = {
  getDashboard: {
    recent_limit: 1,
    receipt_workout_id: 987654,
    readiness_score: 9.87654,
  },
  saveReadinessTip: {
    payload: sentinelAdvice,
    read_started_at: '2026-12-10T12:00:00.000Z',
  },
  refreshReadinessTip: {},
  startWorkout: { routine: 'push', unit: 'lb' },
  updateSet: { id: 987654, weight: 987.654, reps: 987, rir: 5, completed: true },
  addSet: { workout_id: 987654, exercise_key: SENTINEL_TRAINING },
  completeWorkout: {
    workout_id: 987654,
    session_rpe: 10,
    pain_flags: [SENTINEL_TRAINING],
    session_notes: `${SENTINEL_PATH} ${SENTINEL_JSON}`,
  },
  discardWorkout: { workout_id: 987654 },
  getPlan: {},
  updatePlan: {
    routines: [{
      routine: SENTINEL_TRAINING,
      exercises: [{
        key: SENTINEL_PATH,
        name: SENTINEL_TRAINING,
        sets: 9,
        target: SENTINEL_JSON,
      }],
    }],
    schedule: [{ day_index: 0, routine_code: SENTINEL_TRAINING, note: SENTINEL_PATH }],
    daily_items: [{ key: SENTINEL_PATH, title: SENTINEL_TRAINING, detail: SENTINEL_JSON }],
  },
  resolvePlanConflict: {
    routine: SENTINEL_TRAINING,
    exercise_key: SENTINEL_PATH,
    selected_archive_id: 987654,
    expected_candidate_ids: [987654],
    expected_plan_version: SENTINEL_JSON,
  },
  saveBodyMeasurement: {
    measured_at: '2026-12-10',
    body_weight: 987.654,
    unit: 'lb',
    waist: 123.456,
    chest: 123.456,
    hips: 123.456,
    arm: 123.456,
    thigh: 123.456,
  },
  toggleDailyItem: { date_key: '2026-12-10', item_key: SENTINEL_TRAINING, done: true },
};

const forbiddenShape = {
  getDashboard: (r) => keysAre(r, ['forbidden', 'active_workout', 'recent_workouts', 'week_summaries'])
    && r.active_workout === null && r.recent_workouts.length === 0 && r.week_summaries.length === 0,
  saveReadinessTip: (r) => keysAre(r, ['ok', 'forbidden', 'outcome'])
    && r.ok === false && r.outcome === 'forbidden',
  refreshReadinessTip: (r) => keysAre(r, ['forbidden', 'accepted', 'taskId', 'message'])
    && r.accepted === false && r.taskId === null && r.message === '训练建议仅所有者可同步',
  startWorkout: (r) => keysAre(r, ['forbidden', 'workout']) && r.workout === null,
  updateSet: (r) => keysAre(r, ['ok', 'forbidden']) && r.ok === false,
  addSet: (r) => keysAre(r, ['forbidden', 'set']) && r.set === null,
  completeWorkout: (r) => keysAre(r, ['ok', 'forbidden']) && r.ok === false,
  discardWorkout: (r) => keysAre(r, ['ok', 'forbidden']) && r.ok === false,
  getPlan: (r) => keysAre(r, ['forbidden', 'routines', 'schedule', 'daily_items', 'daily_date', 'daily_done'])
    && r.routines.length === 0 && r.schedule.length === 0 && r.daily_items.length === 0
    && r.daily_done.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.daily_date),
  updatePlan: (r) => keysAre(r, ['ok', 'forbidden', 'error']) && r.ok === false && r.error === null,
  resolvePlanConflict: (r) => keysAre(r, ['ok', 'forbidden', 'error']) && r.ok === false && r.error === null,
  saveBodyMeasurement: (r) => keysAre(r, ['ok', 'forbidden', 'error', 'measurement'])
    && r.ok === false && r.error === null && r.measurement === null,
  toggleDailyItem: (r) => keysAre(r, ['ok', 'forbidden']) && r.ok === false,
};

function effectFreeCtx(viewer) {
  const counters = { db: 0, agent: 0, spawn: 0, invalidate: 0, blobs: 0, tool: 0, inference: 0 };
  const ctx = { viewer };
  Object.defineProperties(ctx, {
    db: {
      get() {
        counters.db++;
        return () => { throw new Error(SENTINEL_ALL); };
      },
    },
    agent: {
      get() {
        counters.agent++;
        return {
          spawnTask: async () => {
            counters.spawn++;
            return { ok: true, taskId: 'synthetic-mutant-task', agentId: 'synthetic', messageId: 'synthetic' };
          },
        };
      },
    },
    invalidateQueries: {
      get() {
        counters.invalidate++;
        return () => {};
      },
    },
    blobs: { get() { counters.blobs++; return {}; } },
    tool: { get() { counters.tool++; return {}; } },
    inference: { get() { counters.inference++; return {}; } },
  });
  return { ctx, counters };
}
function zeroEffects(counters) {
  return Object.values(counters).every((count) => count === 0);
}

// --- exact surface + source gate order ---
const actionsSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
check('exact action surface is the 13 repository actions, in order',
  JSON.stringify(Object.keys(Actions)) === JSON.stringify(ACTION_NAMES),
  Object.keys(Actions).join(','));
{
  const starts = ACTION_NAMES.map((name) => actionsSrc.indexOf(`  ${name}: defineAction({`));
  for (const [index, name] of ACTION_NAMES.entries()) {
    const segment = actionsSrc.slice(starts[index], starts[index + 1] ?? actionsSrc.length);
    const handler = segment.slice(segment.indexOf('handler('));
    const gate = handler.search(/if \(!isOwner(?:OrSyncChannel)?\(ctx\)\)/);
    const firstCtxEffect = handler.search(/ctx\.(?:db|agent|invalidateQueries|blobs|tool|inference)\b/);
    const expectedGate = SYNC_ACTIONS.has(name) ? 'if (!isOwnerOrSyncChannel(ctx))' : 'if (!isOwner(ctx))';
    check(`${name}: existing ${SYNC_ACTIONS.has(name) ? 'sync' : 'strict'} gate precedes every ctx effect in source`,
      gate >= 0 && handler.slice(gate).startsWith(expectedGate)
        && (firstCtxEffect === -1 || gate < firstCtxEffect));
  }
}

// --- L0.3 real-handler unauthorized matrix ---
let fetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
  fetchCalls++;
  throw new Error(SENTINEL_ALL);
};
try {
  for (const name of ACTION_NAMES) {
    const identities = SYNC_ACTIONS.has(name)
      ? [['signed-in non-owner', nonOwnerViewer]]
      : [
          ['signed-in non-owner', nonOwnerViewer],
          ['no viewer', undefined],
          ['null viewer', null],
        ];
    for (const [identityName, viewer] of identities) {
      const action = Actions[name];
      const parsedArgs = action.request.parse(structuredClone(unauthorizedArgs[name]));
      const { ctx, counters } = effectFreeCtx(viewer);
      const beforeFetch = fetchCalls;
      const { result, error } = await capture(() => action.handler(ctx, parsedArgs));
      let responseValid = false;
      if (result) {
        try {
          action.response.parse(result);
          responseValid = true;
        } catch {
          responseValid = false;
        }
      }
      check(`${name} × ${identityName}: typed forbidden, empty payload, zero effects`,
        error === null
          && result?.forbidden === true
          && responseValid
          && forbiddenShape[name](result)
          && !containsSentinel(result)
          && zeroEffects(counters)
          && fetchCalls === beforeFetch);
    }
  }
} finally {
  globalThis.fetch = originalFetch;
}
check('unauthorized matrix made zero fetch calls overall', fetchCalls === 0);

// --- L0.5 caller-echo validation sentinels ---
function validPlan() {
  return structuredClone({
    routines: Object.entries(DEFAULT_PLAN_TEMPLATES).map(([routine, exercises]) => ({
      routine,
      exercises: exercises.map((exercise) => ({
        key: exercise.key,
        name: exercise.name,
        sets: exercise.sets,
        target: exercise.target,
        unit: 'lb',
        rest_seconds: null,
      })),
    })),
    schedule: DEFAULT_PLAN_SCHEDULE,
    daily_items: DEFAULT_DAILY_ITEMS,
  });
}
check('synthetic valid plan fixture passes production validation', validatePlanInput(validPlan()) === null);
const validationCases = [
  ['unknown routine', (plan) => { plan.routines[0].routine = SENTINEL_TRAINING; }, '未知训练日'],
  ['invalid exercise key', (plan) => { plan.routines[0].exercises[0].key = SENTINEL_PATH; }, '动作标识不合法'],
  ['duplicate exercise', (plan) => {
    plan.routines[0].exercises[1].key = plan.routines[0].exercises[0].key;
    plan.routines[0].exercises[1].name = SENTINEL_TRAINING;
  }, '同一训练日内动作重复'],
  ['invalid sets', (plan) => {
    plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
    plan.routines[0].exercises[0].sets = 987;
  }, '组数需要在 1–10 之间'],
  ['invalid target', (plan) => {
    plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
    plan.routines[0].exercises[0].target = '';
  }, '目标次数不能为空或太长'],
  ['invalid unit', (plan) => {
    plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
    plan.routines[0].exercises[0].unit = SENTINEL_PATH;
  }, '单位不合法'],
  ['invalid rest', (plan) => {
    plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
    plan.routines[0].exercises[0].rest_seconds = 987654;
  }, '默认休息需要是 15–600 秒的整数'],
  ['invalid daily key', (plan) => { plan.daily_items[0].key = SENTINEL_PATH; }, '微练标识不合法'],
];
for (const [name, mutate, expected] of validationCases) {
  const plan = validPlan();
  mutate(plan);
  const error = validatePlanInput(plan);
  check(`plan validation (${name}) is a fixed sentinel-free category`,
    error === expected && !containsSentinel(error));
}
{
  const error = validateSessionFinish({ pain_flags: [SENTINEL_TRAINING], session_notes: SENTINEL_ALL });
  check('session validation does not echo a caller pain flag or notes',
    error === '疼痛标记不合法' && !containsSentinel(error));

  const plan = validPlan();
  plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
  plan.routines[0].exercises[0].sets = 987;
  const { ctx, counters } = effectFreeCtx(ownerViewer);
  const result = await Actions.updatePlan.handler(ctx, Actions.updatePlan.request.parse(plan));
  check('updatePlan validation response is fixed, sentinel-free, and pre-DB',
    result.ok === false && result.forbidden === false
      && result.error === '组数需要在 1–10 之间'
      && !containsSentinel(result) && zeroEffects(counters));

  const schemaResults = [
    Actions.startWorkout.request.safeParse({ routine: SENTINEL_TRAINING, unit: 'lb' }),
    Actions.saveBodyMeasurement.request.safeParse({
      measured_at: SENTINEL_PATH, body_weight: 987654.321, unit: 'lb',
    }),
    Actions.saveReadinessTip.request.safeParse({ payload: null, read_started_at: SENTINEL_JSON }),
    Actions.toggleDailyItem.request.safeParse({
      date_key: SENTINEL_PATH, item_key: SENTINEL_TRAINING, done: true,
    }),
  ];
  check('malformed request schema issues contain no caller sentinel',
    schemaResults.every((result) => !result.success && !containsSentinel(result.error.issues)));
}

// --- L0.5 upstream exception sentinels, every action ---
function throwingCtx(viewer = ownerViewer) {
  return {
    viewer,
    db: () => { throw new Error(SENTINEL_ALL); },
    agent: { spawnTask: async () => { throw new Error(SENTINEL_ALL); } },
    invalidateQueries: () => {},
  };
}
const upstreamArgs = {
  getDashboard: { recent_limit: 1 },
  saveReadinessTip: { payload: validTipPayload, read_started_at: '2026-12-10T12:00:00.000Z' },
  refreshReadinessTip: {},
  startWorkout: { routine: 'push', unit: 'lb' },
  updateSet: { id: 1, weight: 1, reps: 1, rir: 1, completed: true },
  addSet: { workout_id: 1, exercise_key: 'synthetic' },
  completeWorkout: { workout_id: 1 },
  discardWorkout: { workout_id: 1 },
  getPlan: {},
  updatePlan: validPlan(),
  resolvePlanConflict: { routine: 'push', exercise_key: 'synthetic', selected_archive_id: null },
  saveBodyMeasurement: { measured_at: '2026-12-09', body_weight: 1, unit: 'lb' },
  toggleDailyItem: { date_key: '2026-12-10', item_key: 'synthetic', done: true },
};
for (const name of ACTION_NAMES) {
  const action = Actions[name];
  const viewer = SYNC_ACTIONS.has(name) ? undefined : ownerViewer;
  const { result, error } = await capture(() => action.handler(
    throwingCtx(viewer),
    action.request.parse(structuredClone(upstreamArgs[name])),
  ));
  // refreshReadinessTip included: it is strict owner-only here and
  // has no local catch around ctx.agent.spawnTask, so an owner-call
  // spawn exception must become the same fixed generic error, with
  // no stack and no sentinel.
  check(`${name} upstream exception becomes the fixed generic error`,
    result === null && error instanceof Error && error.message === GENERIC_ERROR
      && error.stack === undefined && !containsSentinel(error.message));
}

{
  // The one typed refresh failure this copy does have: spawnTask
  // resolving ok:false keeps its existing fixed copy (owner call).
  const result = await Actions.refreshReadinessTip.handler({
    viewer: ownerViewer,
    db: () => { throw new Error(SENTINEL_ALL); },
    agent: { spawnTask: async () => ({ ok: false }) },
    invalidateQueries: () => {},
  }, {});
  check('refreshReadinessTip task.ok=false is its existing fixed typed copy',
    result.forbidden === false && result.accepted === false
      && result.taskId === null && result.message === '建议同步任务暂时无法启动'
      && !containsSentinel(result));
}

// --- authorized states over a real in-memory database ---
{
  const client = createClient({ url: ':memory:' });
  try {
    await client.execute('PRAGMA foreign_keys = ON');
    const migrationFiles = readdirSync(new URL('./drizzle', import.meta.url))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of migrationFiles) {
      const content = readFileSync(new URL(`./drizzle/${file}`, import.meta.url), 'utf8');
      for (const chunk of content.split('--> statement-breakpoint')) {
        const statement = chunk.trim();
        if (statement) await client.execute(statement);
      }
    }
    const db = drizzle(client, { schema });
    let spawnCalls = 0;
    const makeCtx = (viewer) => ({
      viewer,
      db: () => db,
      agent: {
        spawnTask: async () => {
          spawnCalls++;
          return { ok: true, taskId: 'synthetic-task', agentId: 'synthetic', messageId: 'synthetic' };
        },
      },
      invalidateQueries: () => {},
    });
    const owner = () => makeCtx(ownerViewer);
    const sync = () => makeCtx(undefined);

    const dashboard = await Actions.getDashboard.handler(owner(), { recent_limit: 8 });
    check('authorized getDashboard empty state is forbidden:false with no workouts',
      dashboard.forbidden === false && dashboard.active_workout === null
        && dashboard.recent_workouts.length === 0);
    const syncDashboard = await Actions.getDashboard.handler(sync(), { recent_limit: 8 });
    check('approved no-viewer getDashboard sync remains available',
      syncDashboard.forbidden === false && syncDashboard.active_workout === null
        && syncDashboard.recent_workouts.length === 0);
    const savedTip = await Actions.saveReadinessTip.handler(sync(), {
      payload: validTipPayload,
      read_started_at: '2026-12-10T12:00:00.000Z',
    });
    check('existing no-viewer saveReadinessTip semantics remain available',
      savedTip.ok === true && savedTip.forbidden === false && savedTip.outcome === 'applied');
    // Strict in this copy: the authorized refresh is an OWNER call
    // with a stub spawn (no-viewer / null / non-owner refusal with
    // zero spawn is pinned in the unauthorized matrix above).
    const refreshed = await Actions.refreshReadinessTip.handler(owner(), {});
    check('authorized owner refreshReadinessTip succeeds (stub spawn)',
      refreshed.forbidden === false && refreshed.accepted === true
        && refreshed.taskId === 'synthetic-task' && spawnCalls === 1);

    const missingSet = await Actions.updateSet.handler(owner(), {
      id: 999999, weight: 1, reps: 1, rir: 1, completed: true,
    });
    check('authorized updateSet missing row is distinguishable from forbidden',
      missingSet.ok === false && missingSet.forbidden === false);
    const missingAdd = await capture(() => Actions.addSet.handler(owner(), {
      workout_id: 999999, exercise_key: SENTINEL_TRAINING,
    }));
    check('authorized addSet missing exercise keeps its fixed safe error',
      missingAdd.result === null && missingAdd.error?.message === '没有找到这个动作'
        && !containsSentinel(missingAdd.error.message));
    const missingComplete = await Actions.completeWorkout.handler(owner(), { workout_id: 999999 });
    check('authorized completeWorkout missing row is distinguishable from forbidden',
      missingComplete.ok === false && missingComplete.forbidden === false);
    const missingDiscard = await Actions.discardWorkout.handler(owner(), { workout_id: 999999 });
    check('authorized discardWorkout missing row is distinguishable from forbidden',
      missingDiscard.ok === false && missingDiscard.forbidden === false);

    const plan = await Actions.getPlan.handler(owner(), {});
    check('authorized getPlan on a fresh database is forbidden:false with the seeded templates',
      plan.forbidden === false && plan.routines.length === 5 && plan.schedule.length === 7);
    const invalidPlan = await Actions.updatePlan.handler(owner(), {
      routines: [], schedule: [], daily_items: [],
    });
    check('authorized updatePlan invalid empty plan is distinguishable from forbidden',
      invalidPlan.ok === false && invalidPlan.forbidden === false && invalidPlan.error === '训练日模板不完整');
    const stale = await Actions.resolvePlanConflict.handler(owner(), {
      routine: 'push', exercise_key: 'synthetic', selected_archive_id: null,
    });
    check('authorized resolvePlanConflict missing binding is typed stale, not forbidden',
      stale.ok === false && stale.forbidden === false && stale.outcome === 'stale');
    const futureBody = await Actions.saveBodyMeasurement.handler(owner(), {
      measured_at: '2999-01-01', body_weight: 1, unit: 'lb',
    });
    check('authorized saveBodyMeasurement future date is distinguishable from forbidden',
      futureBody.ok === false && futureBody.forbidden === false
        && futureBody.error === '日期不能晚于今天' && futureBody.measurement === null);
    const toggled = await Actions.toggleDailyItem.handler(owner(), {
      date_key: '2026-12-10', item_key: 'synthetic-daily', done: true,
    });
    check('authorized toggleDailyItem succeeds in the in-memory database',
      toggled.ok === true && toggled.forbidden === false);
    const started = await Actions.startWorkout.handler(owner(), { routine: 'home_posture', unit: 'lb' });
    check('authorized startWorkout succeeds in the in-memory database',
      started.forbidden === false && started.workout !== null && started.workout.sets.length > 0);
  } finally {
    client.close();
  }
}

// --- production source scans ---
{
  const serverDir = new URL('./server/src/', import.meta.url);
  const clientDir = new URL('./client/src/', import.meta.url);
  const serverSources = readdirSync(serverDir)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => [file, readFileSync(new URL(file, serverDir), 'utf8')]);
  const clientSources = readdirSync(clientDir)
    .filter((file) => file.endsWith('.ts') || file.endsWith('.tsx'))
    .map((file) => [file, readFileSync(new URL(file, clientDir), 'utf8')]);
  const allSources = [...serverSources, ...clientSources];
  const mainSrc = clientSources.find(([file]) => file === 'main.tsx')?.[1] ?? '';

  check('source scan: no console logging in production server or client code',
    allSources.every(([, source]) => !/\bconsole\s*\./.test(source)));
  check('source scan: no template-built thrown Error in production code',
    allSources.every(([, source]) => !/throw new (?:SafeAction)?Error\(`/.test(source)));
  check('source scan: no raw error rethrow or error-object stringification',
    allSources.every(([, source]) => !/\bthrow error\s*;/.test(source)
      && !/\bString\(error\)/.test(source)
      && !/JSON\.stringify\(error\)/.test(source)));
  check('source scan: server never reads an upstream error message',
    serverSources.every(([, source]) => !/\berror\.message\b|\berr\.message\b|\be\.message\b/.test(source)));
  check('source scan: client catch/display code never reads an exception message',
    clientSources.every(([, source]) => !/\berror\.message\b|\berr\.message\b|\be\.message\b/.test(source)));
  check('source scan: validation returns never interpolate caller routine/key/name/flag fields',
    allSources.every(([, source]) => !/return `[^`]*\$\{(?:entry\.routine|exercise\.(?:key|name)|item\.key|flag)\}/.test(source)));
  check('source scan: action boundary preserves only SafeActionError and otherwise uses the fixed generic',
    actionsSrc.includes('return error instanceof SafeActionError ? error : new SafeActionError(GENERIC_ACTION_ERROR);')
      && actionsSrc.includes('const GENERIC_ACTION_ERROR = "操作失败，请稍后再试";'));
  check('source scan: automatic client failure notice maps only fixed categories',
    mainSrc.includes('setFailureNoticeText((error) => {')
      && mainSrc.includes('return "操作失败，请稍后再试。";')
      && !mainSrc.includes('error.message'));
  check('source scan: no server fetch surface was introduced',
    serverSources.every(([, source]) => !/\bfetch\s*\(/.test(source)));
}

// --- mutation sensitivity ---
const mutantDirs = [];
process.on('exit', () => {
  for (const dir of mutantDirs) rmSync(dir, { recursive: true, force: true });
});
async function loadMutant(transform) {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const dir = mkdtempSync(join(root, '.validate-l0-mutant-'));
  mutantDirs.push(dir);
  cpSync(join(root, 'server/src'), join(dir, 'src'), { recursive: true });
  const actionsPath = join(dir, 'src/actions.ts');
  const original = readFileSync(actionsPath, 'utf8');
  const mutated = transform(original);
  if (mutated === original) throw new Error('mutation did not change source');
  writeFileSync(actionsPath, mutated);
  return import(pathToFileURL(actionsPath).href);
}
{
  const mutant = await loadMutant((source) => source.replace(
    'return ctx.viewer?.isOwner === true;',
    'return true;',
  ));
  const { ctx, counters } = effectFreeCtx(nonOwnerViewer);
  const { result, error } = await capture(() => mutant.Actions.startWorkout.handler(
    ctx, { routine: 'push', unit: 'lb' },
  ));
  check('mutation: weakening the strict owner gate is caught',
    error !== null || result?.forbidden !== true || !zeroEffects(counters));
}
{
  const mutant = await loadMutant((source) => source.replace(
    'return ctx.viewer === undefined || ctx.viewer === null || ctx.viewer.isOwner === true;',
    'return true;',
  ));
  const { ctx, counters } = effectFreeCtx(nonOwnerViewer);
  // Exercised on saveReadinessTip, an actually sync-gated handler
  // in this copy (refreshReadinessTip is strict isOwner here).
  const { result, error } = await capture(() => mutant.Actions.saveReadinessTip.handler(ctx, {
    payload: validTipPayload,
    read_started_at: '2026-12-10T12:00:00.000Z',
  }));
  check('mutation: weakening the sync-channel gate is caught',
    error !== null || result?.forbidden !== true || !zeroEffects(counters));
}
{
  const mutant = await loadMutant((source) => source.replace(
    'return error instanceof SafeActionError ? error : new SafeActionError(GENERIC_ACTION_ERROR);',
    'return error;',
  ));
  const { error } = await capture(() => mutant.Actions.getDashboard.handler(
    throwingCtx(ownerViewer), { recent_limit: 1 },
  ));
  check('mutation: bypassing exception sanitization leaks the sentinel and is caught',
    error instanceof Error && containsSentinel(error.message));
}
{
  const mutant = await loadMutant((source) => source.replace(
    'return "组数需要在 1–10 之间";',
    'return `组数需要在 1–10 之间：${exercise.name}`;',
  ));
  const plan = validPlan();
  plan.routines[0].exercises[0].name = SENTINEL_TRAINING;
  plan.routines[0].exercises[0].sets = 987;
  check('mutation: restoring caller-echoing validation copy is caught',
    containsSentinel(mutant.validatePlanInput(plan)));
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
