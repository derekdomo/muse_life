// W4.1 validation — plan template versioning + history snapshot
// integrity. Run with:
//   bun validate-plan-versioning.mjs
// (bun, because it imports the real TypeScript server modules.)
//
// Coverage:
//  A. The pure production module server/src/plan-versioning.ts
//     (asserted to have NO imports): version cloning stamps the new
//     version onto fresh objects, archival keeps the rows' own
//     version + content verbatim, the transition archives the
//     CURRENT rows and stamps the NEXT rows, snapshot binding copies
//     name/target/rest at build time, rest validation rejects
//     out-of-range values instead of clamping, and the history
//     invariant probe detects both a rewritten and a dropped
//     history row.
//  B. Mutations, really executed against the production source:
//     M1 deletes the version clone's re-stamp (clones keep the old
//     version) — the clone assertion MUST flip to FAIL;
//     M2 makes the transition archive the NEXT rows as "history"
//     (a history rewrite) — the archive assertion MUST flip to
//     FAIL. Both mutants are built by patching the real module
//     source and re-evaluating it.
//  C. Migration 0012 over a populated pre-0012 database: additive
//     columns land with their defaults, the current template is
//     backfilled as version 1 with a registry row, history tables
//     start empty, workouts gain a nullable plan_version.
//  D. Real handlers over a real migrated in-memory database:
//     seed = v1; a session started under v1 records plan_version 1
//     and snapshot name/target/rest; an edit creates v2 (rename +
//     target + unit kg + rest 150 + schedule change) and archives
//     v1 verbatim; the completed v1 session still renders its v1
//     snapshot through getDashboard (name/target NOT rewritten);
//     a new session binds v2 + rest 150; a third edit leaves the
//     v1 history rows byte-intact (historyRowsIntact); invalid
//     rest values are refused with no version created; non-owner
//     writes are forbidden with zero version/history writes.
// Synthetic data only.
import { readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClient } = require('@libsql/client');
const { drizzle } = require('drizzle-orm/libsql');

const { Actions } = await import('./server/src/actions.ts');
const schema = await import('./server/src/schema.ts');
const PV = await import('./server/src/plan-versioning.ts');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}

// ---------- A. Pure production functions ----------
const moduleSrc = readFileSync(new URL('./server/src/plan-versioning.ts', import.meta.url), 'utf8');
check('A: plan-versioning module has no imports (pure)', !/^import\s/m.test(moduleSrc));

const exRow = (patch = {}) => ({
  routine: 'push', sortOrder: 0, exerciseKey: 'synthetic-press', exerciseName: '合成推举',
  sets: 4, targetReps: '6–8', unit: 'lb', restSeconds: null, planVersion: 1, ...patch,
});
const scRow = (patch = {}) => ({
  dayIndex: 1, routineCode: 'push', note: '合成备注', planVersion: 1, ...patch,
});

function assertCloneStamps(mod) {
  const rows = [exRow({ planVersion: 3 }), exRow({ exerciseKey: 'synthetic-row', planVersion: 3 })];
  const out = mod.cloneExercisesForVersion(rows, 4);
  return out.length === 2
    && out.every((row) => row.planVersion === 4)
    && rows.every((row) => row.planVersion === 3)
    && out[0] !== rows[0]
    && out[0].exerciseName === rows[0].exerciseName;
}
function assertTransitionArchivesCurrent(mod) {
  const t = mod.planVersionTransition({
    currentExercises: [exRow({ exerciseName: '编辑前名称', planVersion: 1 })],
    currentSchedule: [scRow({ routineCode: 'push', planVersion: 1 })],
    nextExercises: [exRow({ exerciseName: '编辑后名称', planVersion: 0 })],
    nextSchedule: [scRow({ routineCode: 'legs', planVersion: 0 })],
    archivedAtMs: 4242,
  });
  return t.version === 2
    && t.archiveExercises.length === 1 && t.archiveExercises[0].exerciseName === '编辑前名称'
    && t.archiveExercises[0].planVersion === 1 && t.archiveExercises[0].archivedAtMs === 4242
    && t.archiveSchedule[0].routineCode === 'push'
    && t.liveExercises[0].exerciseName === '编辑后名称' && t.liveExercises[0].planVersion === 2
    && t.liveSchedule[0].routineCode === 'legs' && t.liveSchedule[0].planVersion === 2;
}

check('A: nextPlanVersion increments and floors at 1',
  PV.nextPlanVersion(1) === 2 && PV.nextPlanVersion(7) === 8 && PV.nextPlanVersion(0) === 2);
check('A: clone stamps the new version onto fresh objects (inputs untouched)', assertCloneStamps(PV));
check('A: schedule clone stamps the new version',
  PV.cloneScheduleForVersion([scRow({ planVersion: 2 })], 5)[0].planVersion === 5);
check('A: transition archives CURRENT rows verbatim and stamps NEXT rows',
  assertTransitionArchivesCurrent(PV));
check('A: currentVersionOf reads the highest stamp, empty = 1',
  PV.currentVersionOf([]) === 1 && PV.currentVersionOf([{ planVersion: 1 }, { planVersion: 3 }]) === 3);
check('A: rest validation accepts null / bounds, rejects out-of-range and non-integers (never clamps)',
  PV.validateRestSeconds(null) === null && PV.validateRestSeconds(undefined) === null
  && PV.validateRestSeconds(15) === null && PV.validateRestSeconds(600) === null
  && PV.validateRestSeconds(14) !== null && PV.validateRestSeconds(601) !== null
  && PV.validateRestSeconds(90.5) !== null);
check('A: snapshot binding copies name/target/rest + version at build time',
  (() => {
    const snap = PV.bindSetSnapshot(exRow({ exerciseName: '绑定名', targetReps: '5–6', restSeconds: 150 }), 2);
    return snap.exerciseName === '绑定名' && snap.targetReps === '5–6'
      && snap.restSeconds === 150 && snap.planVersion === 2 && snap.exerciseKey === 'synthetic-press';
  })());
check('A: snapshot binding nulls an invalid stored rest instead of clamping it',
  PV.bindSetSnapshot(exRow({ restSeconds: 9999 }), 1).restSeconds === null
  && PV.bindSetSnapshot(exRow({ restSeconds: null }), 1).restSeconds === null);
check('A: history display renders the snapshot fields verbatim',
  (() => {
    const d = PV.historySetDisplay({ exerciseName: '当时名称', targetReps: '6–8' });
    return d.exerciseName === '当时名称' && d.targetReps === '6–8';
  })());
check('A: historyRowsIntact accepts append-only growth, rejects rewrite and drop',
  (() => {
    const before = [exRow({}), scRow({})].map((row, i) => ({ ...row, archivedAtMs: 100 + i }));
    const grown = [...before, { ...exRow({ exerciseKey: 'later', planVersion: 2 }), archivedAtMs: 200 }];
    const rewritten = grown.map((row, i) => (i === 0 ? { ...row, exerciseName: '被改写' } : row));
    const dropped = grown.slice(1);
    return PV.historyRowsIntact(before, grown) === true
      && PV.historyRowsIntact(before, rewritten) === false
      && PV.historyRowsIntact(before, dropped) === false;
  })());
check('A: version list entry carries version number + ISO edit time + current flag',
  (() => {
    const e = PV.planVersionListEntry({ version: 2, createdAtMs: 0, exerciseCount: 31, scheduleCount: 7, currentVersion: 2 });
    return e.version === 2 && e.created_at === '1970-01-01T00:00:00.000Z'
      && e.exercise_count === 31 && e.schedule_count === 7 && e.is_current === true;
  })());

// ---------- B. Mutations (really executed) ----------
let mutantSeq = 0;
async function buildModule(src) {
  // The module has no imports, so a patched copy is importable
  // standalone; bun transpiles the TypeScript in place.
  const file = join(tmpdir(), `space6-plan-versioning-mutant-${process.pid}-${mutantSeq++}.ts`);
  writeFileSync(file, src);
  try {
    return await import(file);
  } finally {
    rmSync(file, { force: true });
  }
}
// The re-imported real module must behave like the imported one.
check('B: re-imported module matches the imported production module',
  assertCloneStamps(await buildModule(moduleSrc)) && assertTransitionArchivesCurrent(await buildModule(moduleSrc)));

{
  // M1: delete the version re-stamp from the exercise clone — the
  // clones keep the OLD version, so a "new version" would silently
  // be the old one.
  const anchor = 'export function cloneExercisesForVersion(';
  const at = moduleSrc.indexOf(anchor);
  const mutated = moduleSrc.slice(0, at)
    + moduleSrc.slice(at).replace(
      'return rows.map((row) => ({ ...row, planVersion: version }));',
      'return rows.map((row) => ({ ...row }));',
    );
  check('B M1 setup: mutation applies to the production source', mutated !== moduleSrc);
  const mutant = await buildModule(mutated);
  check('B M1: deleting the version re-stamp flips the clone assertion to FAIL',
    assertCloneStamps(mutant) === false);
}
{
  // M2: the transition archives the NEXT rows as the "history" of
  // the old version — the new template rewrites what the old
  // version was.
  const mutated = moduleSrc.replace(
    'archiveExercises: archiveExercisesForVersion(input.currentExercises, input.archivedAtMs),',
    'archiveExercises: archiveExercisesForVersion(input.nextExercises, input.archivedAtMs),',
  );
  check('B M2 setup: mutation applies to the production source', mutated !== moduleSrc);
  const mutant = await buildModule(mutated);
  check('B M2: archiving the next rows (history rewrite) flips the archive assertion to FAIL',
    assertTransitionArchivesCurrent(mutant) === false);
}

// ---------- Migration + handler harness ----------
const MIGRATION_FILES = readdirSync(new URL('./drizzle', import.meta.url))
  .filter((f) => f.endsWith('.sql'))
  .sort();
async function applyMigrations(client, files) {
  for (const file of files) {
    const content = readFileSync(new URL(`./drizzle/${file}`, import.meta.url), 'utf8');
    for (const chunk of content.split('--> statement-breakpoint')) {
      const stmt = chunk.trim();
      if (stmt) await client.execute(stmt);
    }
  }
}
const scalar = async (client, sqlText) => {
  const res = await client.execute(sqlText);
  return res.rows[0]?.[0];
};
async function freshHandlerDb() {
  const client = createClient({ url: ':memory:' });
  await client.execute('PRAGMA foreign_keys = ON');
  await applyMigrations(client, MIGRATION_FILES);
  const db = drizzle(client, { schema });
  const makeCtx = (viewer) => ({ db: () => db, viewer, invalidateQueries: () => {} });
  const owner = () => makeCtx({ source: 'local', authenticated: true, spaceSlug: 'space-6', userId: 'o', ownerUserId: 'o', isOwner: true });
  const guest = () => makeCtx({ source: 'local', authenticated: true, spaceSlug: 'space-6', userId: 'g', ownerUserId: 'o', isOwner: false });
  return { client, owner, guest };
}

// ---------- C. Migration 0012 over a populated pre-0012 database ----------
{
  const client = createClient({ url: ':memory:' });
  await client.execute('PRAGMA foreign_keys = ON');
  await applyMigrations(client, MIGRATION_FILES.slice(0, 11));
  await client.execute(`INSERT INTO plan_meta (key, value) VALUES ('seeded', '1'), ('version', '3')`);
  await client.execute(`INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps) VALUES ('push', 0, 'legacy-press', '存量推举', 4, '6–8')`);
  await client.execute(`INSERT INTO plan_schedule (day_index, routine_code, note) VALUES (1, 'push', '存量备注')`);
  await client.execute(`INSERT INTO workouts (routine, unit, started_at) VALUES ('push', 'lb', 1700000000000)`);
  await applyMigrations(client, MIGRATION_FILES.slice(11));
  check('C: 0012 gives existing rows the defaults (unit lb, rest NULL, plan_version 1)',
    (await scalar(client, `SELECT unit FROM plan_exercises WHERE exercise_key='legacy-press'`)) === 'lb'
    && (await scalar(client, `SELECT rest_seconds FROM plan_exercises WHERE exercise_key='legacy-press'`)) === null
    && (await scalar(client, `SELECT plan_version FROM plan_exercises WHERE exercise_key='legacy-press'`)) === 1
    && (await scalar(client, `SELECT plan_version FROM plan_schedule WHERE day_index=1`)) === 1);
  check('C: 0012 backfills the current template as version 1 with a registry row',
    (await scalar(client, 'SELECT COUNT(*) FROM plan_versions WHERE version=1')) === 1);
  // W-SHOULDER-MERGE-001 (2026-12-09): this block applies ALL
  // migrations after 0012, so the exercise history is no longer
  // empty at the end: 0015 seeds the 5 shoulder rows into this
  // pre-seeded synthetic database and 0016 archives exactly those
  // 5 rows verbatim before deleting them. The 0012-era invariants
  // that still hold: the schedule history stays empty (no shoulder
  // schedule row existed here) and workouts plan_version is NULL.
  check('C: 0012 history tables start empty; workouts plan_version starts NULL (unknown, not guessed) — post-0016 the only history rows are the 5 archived shoulder rows',
    (await scalar(client, 'SELECT COUNT(*) FROM plan_exercise_history')) === 5
    && (await scalar(client, `SELECT COUNT(*) FROM plan_exercise_history WHERE routine='shoulder'`)) === 5
    && (await scalar(client, 'SELECT COUNT(*) FROM plan_schedule_history')) === 0
    && (await scalar(client, 'SELECT plan_version FROM workouts LIMIT 1')) === null);
  client.close();
}

// ---------- D. Real handlers end to end ----------
{
  const { client, owner, guest } = await freshHandlerDb();
  const plan1 = await Actions.getPlan.handler(owner(), {});
  // Seed exercise count is 23 since W-SHOULDER-MERGE-001
  // (2026-12-09): the retired shoulder template's 5 exercises left
  // the seed (6 push + 7 pull + 6 legs + 4 home_posture); before
  // that it was 28 with the shoulder day, and 23's earlier namesake
  // was the Home B retirement (2026-12-07).
  check('D: seed plan is template version 1, listed with its edit time',
    plan1.forbidden === false && plan1.template_version === 1
    && Array.isArray(plan1.versions) && plan1.versions.length === 1
    && plan1.versions[0].version === 1 && plan1.versions[0].is_current === true
    && typeof plan1.versions[0].created_at === 'string' && plan1.versions[0].created_at.length > 0
    && plan1.versions[0].exercise_count === 23 && plan1.versions[0].schedule_count === 7,
    `versions=${JSON.stringify(plan1.versions)}`);
  check('D: an all-default plan omits unit/rest_seconds (pre-W4.1 response shape)',
    plan1.routines.every((r) => r.exercises.every((e) => !('unit' in e) && !('rest_seconds' in e))));

  // A session under v1.
  const started1 = await Actions.startWorkout.handler(owner(), { routine: 'push', unit: 'lb' });
  const w1 = started1.workout;
  check('D: session started under v1 records plan_version 1 and snapshot sets',
    w1 !== null && w1.plan_version === 1
    && w1.sets.every((s) => s.rest_seconds === null)
    && w1.sets.some((s) => s.exercise_key === 'barbell-bench' && s.exercise_name === '杠铃卧推' && s.target_reps === '6–8'));
  const done1 = await Actions.completeWorkout.handler(owner(), { workout_id: w1.id });
  check('D: v1 session completes', done1.ok === true);

  // The v2 edit: rename + retarget the bench press, give it kg +
  // 150s rest, and move Tuesday from push to legs.
  const args2 = JSON.parse(JSON.stringify({
    routines: plan1.routines, schedule: plan1.schedule, daily_items: plan1.daily_items,
  }));
  const bench = args2.routines.find((r) => r.routine === 'push').exercises.find((e) => e.key === 'barbell-bench');
  bench.name = '杠铃卧推·改';
  bench.target = '5–6';
  bench.unit = 'kg';
  bench.rest_seconds = 150;
  args2.schedule.find((s) => s.day_index === 1).routine_code = 'legs';
  const save2 = await Actions.updatePlan.handler(owner(), args2);
  check('D: the edit saves and creates template version 2',
    save2.ok === true
    && (await scalar(client, 'SELECT COUNT(*) FROM plan_versions')) === 2
    && (await scalar(client, 'SELECT MAX(version) FROM plan_versions')) === 2);
  check('D: v1 exercises were archived verbatim (old name/target, version stamp 1)',
    (await scalar(client, `SELECT COUNT(*) FROM plan_exercise_history WHERE plan_version=1`)) === 23
    && (await scalar(client, `SELECT exercise_name FROM plan_exercise_history WHERE exercise_key='barbell-bench'`)) === '杠铃卧推'
    && (await scalar(client, `SELECT target_reps FROM plan_exercise_history WHERE exercise_key='barbell-bench'`)) === '6–8');
  check('D: v1 schedule was archived verbatim (Tuesday was push)',
    (await scalar(client, `SELECT COUNT(*) FROM plan_schedule_history WHERE plan_version=1`)) === 7
    && (await scalar(client, `SELECT routine_code FROM plan_schedule_history WHERE day_index=1`)) === 'push');

  const plan2 = await Actions.getPlan.handler(owner(), {});
  const bench2 = plan2.routines.find((r) => r.routine === 'push').exercises.find((e) => e.key === 'barbell-bench');
  check('D: getPlan shows v2 (renamed, kg, rest 150, Tuesday = legs) and both versions listed',
    plan2.template_version === 2 && plan2.versions.length === 2
    && plan2.versions[0].is_current === false && plan2.versions[1].is_current === true
    && bench2.name === '杠铃卧推·改' && bench2.target === '5–6'
    && bench2.unit === 'kg' && bench2.rest_seconds === 150
    && plan2.schedule.find((s) => s.day_index === 1).routine_code === 'legs');

  // History is NOT rewritten: the completed v1 session still
  // renders its own snapshot through getDashboard.
  const dash = await Actions.getDashboard.handler(owner(), { recent_limit: 20 });
  const hist = dash.recent_workouts.find((w) => w.id === w1.id);
  const histBench = hist?.sets.find((s) => s.exercise_key === 'barbell-bench');
  check('D: the completed v1 session still renders its v1 snapshot (name/target/rest unchanged)',
    hist !== undefined && hist.plan_version === 1
    && histBench !== undefined && histBench.exercise_name === '杠铃卧推'
    && histBench.target_reps === '6–8' && histBench.rest_seconds === null);

  // A session under v2 binds the new snapshot, rest included.
  const started2 = await Actions.startWorkout.handler(owner(), { routine: 'push', unit: 'kg' });
  const w2 = started2.workout;
  const benchSet2 = w2?.sets.find((s) => s.exercise_key === 'barbell-bench');
  check('D: session started under v2 binds plan_version 2 + the new snapshot (rest 150)',
    w2 !== null && w2.plan_version === 2
    && benchSet2 !== undefined && benchSet2.exercise_name === '杠铃卧推·改'
    && benchSet2.target_reps === '5–6' && benchSet2.rest_seconds === 150);
  await Actions.discardWorkout.handler(owner(), { workout_id: w2.id });

  // A third edit: v1 history rows stay byte-intact.
  const historyBefore = [
    ...(await client.execute('SELECT * FROM plan_exercise_history ORDER BY id')).rows.map((r) => ({
      routine: r.routine, sortOrder: r.sort_order, exerciseKey: r.exercise_key, exerciseName: r.exercise_name,
      sets: r.sets, targetReps: r.target_reps, unit: r.unit, restSeconds: r.rest_seconds,
      planVersion: r.plan_version, archivedAtMs: r.archived_at,
    })),
    ...(await client.execute('SELECT * FROM plan_schedule_history ORDER BY id')).rows.map((r) => ({
      dayIndex: r.day_index, routineCode: r.routine_code, note: r.note,
      planVersion: r.plan_version, archivedAtMs: r.archived_at,
    })),
  ];
  const args3 = JSON.parse(JSON.stringify({
    routines: plan2.routines, schedule: plan2.schedule, daily_items: plan2.daily_items,
  }));
  args3.routines.find((r) => r.routine === 'push').exercises.find((e) => e.key === 'barbell-bench').name = '杠铃卧推·再改';
  const save3 = await Actions.updatePlan.handler(owner(), args3);
  const historyAfter = [
    ...(await client.execute('SELECT * FROM plan_exercise_history ORDER BY id')).rows.map((r) => ({
      routine: r.routine, sortOrder: r.sort_order, exerciseKey: r.exercise_key, exerciseName: r.exercise_name,
      sets: r.sets, targetReps: r.target_reps, unit: r.unit, restSeconds: r.rest_seconds,
      planVersion: r.plan_version, archivedAtMs: r.archived_at,
    })),
    ...(await client.execute('SELECT * FROM plan_schedule_history ORDER BY id')).rows.map((r) => ({
      dayIndex: r.day_index, routineCode: r.routine_code, note: r.note,
      planVersion: r.plan_version, archivedAtMs: r.archived_at,
    })),
  ];
  check('D: a third edit creates v3 and archives v2, while every v1 history row stays byte-intact',
    save3.ok === true
    && (await scalar(client, 'SELECT MAX(version) FROM plan_versions')) === 3
    && PV.historyRowsIntact(historyBefore, historyAfter) === true
    && historyAfter.length > historyBefore.length);

  // Invalid rest is refused and creates no version.
  const badArgs = JSON.parse(JSON.stringify({
    routines: plan2.routines, schedule: plan2.schedule, daily_items: plan2.daily_items,
  }));
  badArgs.routines[0].exercises[0].rest_seconds = 10;
  const badSave = await Actions.updatePlan.handler(owner(), badArgs);
  check('D: an out-of-range default rest is refused (no clamp, no new version)',
    badSave.ok === false && typeof badSave.error === 'string' && badSave.error.includes('默认休息')
    && (await scalar(client, 'SELECT MAX(version) FROM plan_versions')) === 3);

  // The gate: non-owner writes are forbidden and write nothing.
  const guestSave = await Actions.updatePlan.handler(guest(), args2);
  const guestPlan = await Actions.getPlan.handler(guest(), {});
  check('D: non-owner updatePlan is forbidden and creates no version or history',
    guestSave.ok === false && guestSave.forbidden === true && guestPlan.forbidden === true
    && (await scalar(client, 'SELECT MAX(version) FROM plan_versions')) === 3
    && (await scalar(client, 'SELECT COUNT(*) FROM plan_versions')) === 3);
  client.close();
}

// startWorkout-first seeding also registers version 1.
{
  const { client, owner } = await freshHandlerDb();
  const started = await Actions.startWorkout.handler(owner(), { routine: 'legs', unit: 'lb' });
  check('D: startWorkout-first seed registers template version 1 and binds the session to it',
    started.workout !== null && started.workout.plan_version === 1
    && (await scalar(client, 'SELECT COUNT(*) FROM plan_versions WHERE version=1')) === 1);
  client.close();
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
