// W4.1 — plan template versioning: pure functions, NO imports, every
// export exercised directly by validate-plan-versioning.mjs.
//
// Model: plan_exercises / plan_schedule hold ONLY the current
// template version's rows, each stamped with `planVersion` (the
// version that wrote it). Every successful updatePlan runs ONE
// planVersionTransition: the pre-edit live rows are cloned into the
// history tables verbatim (archive*), the submitted rows are cloned
// and stamped with the new version (live*), and a plan_versions row
// records the version number + edit time. History rows are never
// written again after archival — planVersionTransition is the only
// producer, and it archives the CURRENT rows, never the next ones.
//
// A workout built from a template binds, per set, a snapshot of the
// exercise as the template read at build time (bindSetSnapshot):
// exerciseName / targetReps / restSeconds are copied onto the
// workout_sets row itself, so later template versions can never
// rewrite what a history page, receipt or mini-receipt renders for
// that session. The workout row records the template version it was
// built from.

export type PlanUnit = "lb" | "kg";

export type PlanExerciseVersionRow = {
  routine: string;
  sortOrder: number;
  exerciseKey: string;
  exerciseName: string;
  sets: number;
  targetReps: string;
  unit: PlanUnit;
  restSeconds: number | null;
  planVersion: number;
};

export type PlanScheduleVersionRow = {
  dayIndex: number;
  routineCode: string;
  note: string;
  planVersion: number;
};

export type PlanExerciseHistoryRow = PlanExerciseVersionRow & { archivedAtMs: number };
export type PlanScheduleHistoryRow = PlanScheduleVersionRow & { archivedAtMs: number };

// One set's build-time snapshot, copied onto the workout_sets row.
export type PlanSetSnapshot = {
  exerciseKey: string;
  exerciseName: string;
  targetReps: string;
  restSeconds: number | null;
  planVersion: number;
};

export type PlanVersionTransition = {
  version: number;
  archiveExercises: PlanExerciseHistoryRow[];
  archiveSchedule: PlanScheduleHistoryRow[];
  liveExercises: PlanExerciseVersionRow[];
  liveSchedule: PlanScheduleVersionRow[];
};

// Per-exercise default rest bounds (seconds). The plan editor stores
// an integer inside this range or null (null = no per-exercise
// default; the rest timer falls back to its own default).
export const REST_SECONDS_MIN = 15;
export const REST_SECONDS_MAX = 600;

export function isPlanUnit(value: unknown): value is PlanUnit {
  return value === "lb" || value === "kg";
}

// A stored/submitted rest value is usable only as an integer inside
// the bounds; anything else is rejected (never clamped).
export function validateRestSeconds(value: number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < REST_SECONDS_MIN || value > REST_SECONDS_MAX) {
    return `默认休息时间需要在 ${REST_SECONDS_MIN}–${REST_SECONDS_MAX} 秒之间（整数）`;
  }
  return null;
}

// Resolve the rest a set snapshot carries: the exercise's own value
// when valid, otherwise null (the timer's own default applies).
export function resolveSnapshotRestSeconds(value: number | null | undefined): number | null {
  return validateRestSeconds(value) === null ? value ?? null : null;
}

// The version a set of live rows belongs to: the highest stamp among
// them, or 1 for an empty / pre-versioning table (the seed template
// is version 1 by definition — migration 0012 backfills exactly
// that).
export function currentVersionOf(rows: readonly { planVersion: number }[]): number {
  let version = 1;
  for (const row of rows) {
    if (Number.isInteger(row.planVersion) && row.planVersion > version) version = row.planVersion;
  }
  return version;
}

export function nextPlanVersion(current: number): number {
  return (Number.isInteger(current) && current >= 1 ? current : 1) + 1;
}

// Clone exercise rows for a NEW template version: fresh objects
// stamped with the new version; the inputs are never mutated, so a
// caller can archive the originals and insert the clones in one
// atomic batch without the two sets aliasing.
export function cloneExercisesForVersion(
  rows: readonly PlanExerciseVersionRow[],
  version: number,
): PlanExerciseVersionRow[] {
  return rows.map((row) => ({ ...row, planVersion: version }));
}

export function cloneScheduleForVersion(
  rows: readonly PlanScheduleVersionRow[],
  version: number,
): PlanScheduleVersionRow[] {
  return rows.map((row) => ({ ...row, planVersion: version }));
}

// Clone live rows INTO history: same content, same version stamp
// (the version they belonged to), plus the archival instant. After
// this, the rows are read-only history — no transition ever produces
// a write against them again.
export function archiveExercisesForVersion(
  rows: readonly PlanExerciseVersionRow[],
  archivedAtMs: number,
): PlanExerciseHistoryRow[] {
  return rows.map((row) => ({ ...row, archivedAtMs }));
}

export function archiveScheduleForVersion(
  rows: readonly PlanScheduleVersionRow[],
  archivedAtMs: number,
): PlanScheduleHistoryRow[] {
  return rows.map((row) => ({ ...row, archivedAtMs }));
}

// The whole edit, as data: archive the CURRENT rows verbatim, stamp
// the NEXT rows with the new version. updatePlan persists exactly
// this transition inside its single atomic batch.
export function planVersionTransition(input: {
  currentExercises: readonly PlanExerciseVersionRow[];
  currentSchedule: readonly PlanScheduleVersionRow[];
  nextExercises: readonly PlanExerciseVersionRow[];
  nextSchedule: readonly PlanScheduleVersionRow[];
  archivedAtMs: number;
}): PlanVersionTransition {
  const current = Math.max(
    currentVersionOf(input.currentExercises),
    currentVersionOf(input.currentSchedule),
  );
  const version = nextPlanVersion(current);
  return {
    version,
    archiveExercises: archiveExercisesForVersion(input.currentExercises, input.archivedAtMs),
    archiveSchedule: archiveScheduleForVersion(input.currentSchedule, input.archivedAtMs),
    liveExercises: cloneExercisesForVersion(input.nextExercises, version),
    liveSchedule: cloneScheduleForVersion(input.nextSchedule, version),
  };
}

// Bind one template exercise to a session-set snapshot. The snapshot
// copies the exercise's name / target / rest AS THE TEMPLATE READ AT
// BUILD TIME — later template versions produce different snapshots
// for later sessions and can never reach back into this one.
export function bindSetSnapshot(
  exercise: PlanExerciseVersionRow,
  planVersion: number,
): PlanSetSnapshot {
  return {
    exerciseKey: exercise.exerciseKey,
    exerciseName: exercise.exerciseName,
    targetReps: exercise.targetReps,
    restSeconds: resolveSnapshotRestSeconds(exercise.restSeconds),
    planVersion,
  };
}

// What a history surface renders for one stored set: ALWAYS the
// session's own snapshot fields. This function deliberately takes no
// template input — there is no code path by which a newer template
// version's name or target can be rendered for an older session.
export function historySetDisplay(snapshot: {
  exerciseName: string;
  targetReps: string;
}): { exerciseName: string; targetReps: string } {
  return { exerciseName: snapshot.exerciseName, targetReps: snapshot.targetReps };
}

// Invariant probe over two reads of the history tables (used by the
// validation suite): every row of `before` must still be present in
// `after` with every field identical — archival is append-only, so a
// later edit may ADD history rows but never change or drop one.
export function historyRowsIntact(
  before: readonly (PlanExerciseHistoryRow | PlanScheduleHistoryRow)[],
  after: readonly (PlanExerciseHistoryRow | PlanScheduleHistoryRow)[],
): boolean {
  const keyOf = (row: PlanExerciseHistoryRow | PlanScheduleHistoryRow) =>
    "exerciseKey" in row
      ? `ex|${row.planVersion}|${row.routine}|${row.exerciseKey}|${row.archivedAtMs}`
      : `sc|${row.planVersion}|${row.dayIndex}|${row.archivedAtMs}`;
  const afterByKey = new Map<string, string>();
  for (const row of after) afterByKey.set(keyOf(row), JSON.stringify(row));
  for (const row of before) {
    if (afterByKey.get(keyOf(row)) !== JSON.stringify(row)) return false;
  }
  return true;
}

// Shape one plan_versions registry row plus its row counts into the
// version-list entry getPlan exposes (version number + edit time).
export function planVersionListEntry(input: {
  version: number;
  createdAtMs: number;
  exerciseCount: number;
  scheduleCount: number;
  currentVersion: number;
}): {
  version: number;
  created_at: string;
  exercise_count: number;
  schedule_count: number;
  is_current: boolean;
} {
  return {
    version: input.version,
    created_at: new Date(input.createdAtMs).toISOString(),
    exercise_count: input.exerciseCount,
    schedule_count: input.scheduleCount,
    is_current: input.version === input.currentVersion,
  };
}
