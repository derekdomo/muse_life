import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workouts = sqliteTable("workouts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // "shoulder" stays in the enum for stored-row compatibility: the
  // standalone shoulder day was retired as a plan template on
  // 2026-12-09 (merged into push/pull, migration 0016), but the key
  // must keep decoding wherever it was ever written.
  routine: text("routine", {
    enum: ["push", "pull", "legs", "shoulder", "home_posture", "home_snowboard"],
  }).notNull(),
  unit: text("unit", { enum: ["lb", "kg"] }).notNull().default("lb"),
  startedAt: integer("started_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  // W-START-001: a workout is inserted with initializing = 1 while
  // startWorkout inserts its prefill sets; it becomes a usable active
  // workout only when a single conditional UPDATE flips this to 0.
  // Every read/write target selection excludes initializing = 1 rows,
  // so an initializing workout is invisible and unwritable. Existing
  // rows default to 0 (ready).
  initializing: integer("initializing").notNull().default(0),
  // W3.1 (migration 0009, additive): optional end-of-session self
  // report, written only by completeWorkout when the user supplies
  // it. All three stay NULL when the user skips the finish panel —
  // NULL means "not recorded", never a default value. sessionRpe is
  // 1–10; painFlags is a JSON array of flag keys (e.g. ["shoulder"]);
  // sessionNotes is free text.
  sessionRpe: integer("session_rpe"),
  painFlags: text("pain_flags"),
  sessionNotes: text("session_notes"),
  // W4.1 (migration 0012, additive): the plan template version this
  // session's sets were built from (see planVersions). NULL for
  // workouts started before template versioning existed — unknown,
  // never guessed. Written once by startWorkout; never updated.
  planVersion: integer("plan_version"),
});

export const workoutSets = sqliteTable("workout_sets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workoutId: integer("workout_id")
    .notNull()
    .references(() => workouts.id, { onDelete: "cascade" }),
  exerciseKey: text("exercise_key").notNull(),
  exerciseName: text("exercise_name").notNull(),
  setNumber: integer("set_number").notNull(),
  targetReps: text("target_reps").notNull(),
  weight: real("weight"),
  reps: integer("reps"),
  // W3.1 (migration 0009, additive): optional per-set RIR
  // (reps in reserve), an integer 0–5. NULL = not recorded; a NULL
  // RIR never feeds any calculation (prefill / progression / volume).
  rir: integer("rir"),
  // W4.1 (migration 0012, additive): the build-time snapshot of the
  // exercise's plan default rest (seconds) from the template version
  // this session was built with — copied onto the set by
  // startWorkout / addSet exactly like exerciseName / targetReps, so
  // a later template edit can never change what a past session's
  // rest default was. NULL = the template set no per-exercise
  // default (or the set predates versioning); the rest timer then
  // uses its own default.
  restSeconds: integer("rest_seconds"),
  completed: integer("completed", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Editable training plan (2026-10-18 frequency sync): routine templates
// are persisted rows, not code constants. startWorkout builds a session
// from these rows; the plan editor rewrites them through updatePlan.
//
// W4.1 (migration 0012, additive): the plan is TEMPLATE-VERSIONED.
// These two tables hold ONLY the current version's rows; every row
// carries the version that wrote it (planVersion), the exercise's
// weight unit (unit, same lb/kg enum as workouts.unit) and its
// default rest (restSeconds, seconds; NULL = no per-exercise
// default). An edit never rewrites rows in place semantically: the
// pre-edit rows are cloned verbatim into the history tables below
// and the submitted rows land stamped with the new version, all in
// updatePlan's single atomic batch (planVersionTransition in
// server/src/plan-versioning.ts). planVersions is the registry the
// version list reads (version number + edit time).
export const planExercises = sqliteTable("plan_exercises", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  routine: text("routine").notNull(),
  sortOrder: integer("sort_order").notNull(),
  exerciseKey: text("exercise_key").notNull(),
  exerciseName: text("exercise_name").notNull(),
  sets: integer("sets").notNull(),
  targetReps: text("target_reps").notNull(),
  unit: text("unit", { enum: ["lb", "kg"] }).notNull().default("lb"),
  restSeconds: integer("rest_seconds"),
  planVersion: integer("plan_version").notNull().default(1),
});

// One row per weekday (day_index 0 = Monday … 6 = Sunday). routine_code
// is a workout routine key or the non-workout codes "swim" / "rest".
export const planSchedule = sqliteTable("plan_schedule", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dayIndex: integer("day_index").notNull(),
  routineCode: text("routine_code").notNull(),
  note: text("note").notNull().default(""),
  planVersion: integer("plan_version").notNull().default(1),
});

// W4.1 (migration 0012): the template version registry — one row per
// version, written by the seed (version 1) and by every successful
// updatePlan (the new version) inside the same atomic batch as the
// plan rows themselves. created_at is the edit instant. Read-only
// once written: no code path updates or deletes a registry row.
export const planVersions = sqliteTable("plan_versions", {
  version: integer("version").primaryKey(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  note: text("note").notNull().default(""),
});

// W4.1 (migration 0012): read-only history of superseded template
// versions. updatePlan clones the pre-edit live rows here verbatim
// (sourceId = the live row's id at archival, planVersion = the
// version those rows belonged to, archivedAt = the edit instant)
// before the new version's rows land. Nothing ever updates or
// deletes a history row.
export const planExerciseHistory = sqliteTable("plan_exercise_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceId: integer("source_id").notNull(),
  routine: text("routine").notNull(),
  sortOrder: integer("sort_order").notNull(),
  exerciseKey: text("exercise_key").notNull(),
  exerciseName: text("exercise_name").notNull(),
  sets: integer("sets").notNull(),
  targetReps: text("target_reps").notNull(),
  unit: text("unit", { enum: ["lb", "kg"] }).notNull().default("lb"),
  restSeconds: integer("rest_seconds"),
  planVersion: integer("plan_version").notNull(),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }).notNull(),
});

export const planScheduleHistory = sqliteTable("plan_schedule_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sourceId: integer("source_id").notNull(),
  dayIndex: integer("day_index").notNull(),
  routineCode: text("routine_code").notNull(),
  note: text("note").notNull().default(""),
  planVersion: integer("plan_version").notNull(),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }).notNull(),
});

// The daily posture micro-routine items (checklist on the home screen).
export const planDailyItems = sqliteTable("plan_daily_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemKey: text("item_key").notNull(),
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  sortOrder: integer("sort_order").notNull(),
});

// Plan bookkeeping markers (W-PLAN-SAFE-001, migration 0005). The
// 'seeded' row is the ONLY signal that the default plan seed has
// completed: it is written in the same atomic batch as the seed rows
// themselves (and backfilled by the migration for databases that
// already held a plan). Plan code never infers "not initialized" from
// the plan tables being empty, so a saved plan can never be
// overwritten by the default template.
export const planMeta = sqliteTable("plan_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// Archive of duplicate (routine, exercise_key) plan rows (migration
// 0005): when a pre-0005 database held two rows for one key, every
// copy except the smallest id was moved here verbatim before the
// unique index was created — nothing was dropped. Migration 0006
// added the tracking columns: a group is an UNCONFIRMED conflict
// while any of its rows has resolvedAt null; getPlan surfaces such
// groups explicitly and resolvePlanConflict closes them, recording
// which candidate the owner picked (resolutionSelectedId) and when
// (resolvedAt) on every row of the group. Rows archived later as the
// displaced live copy of a resolution are born already-resolved.
export const planExerciseConflicts = sqliteTable("plan_exercise_conflicts", {
  id: integer("id").primaryKey(),
  routine: text("routine").notNull(),
  sortOrder: integer("sort_order").notNull(),
  exerciseKey: text("exercise_key").notNull(),
  exerciseName: text("exercise_name").notNull(),
  sets: integer("sets").notNull(),
  targetReps: text("target_reps").notNull(),
  archivedNote: text("archived_note").notNull(),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
  resolution: text("resolution"),
  resolutionSelectedId: integer("resolution_selected_id"),
});

// Owner-recorded body weight + circumferences (W5.3, migration
// 0010, additive). One row per measured_at date — an
// America/Los_Angeles calendar date (YYYY-MM-DD) kept as text, like
// daily_completions.date_key; saveBodyMeasurement upserts on it, so
// a same-day save overwrites that day's row and never touches other
// dates. body_weight is always recorded (required at entry) in
// weight_unit (the workout_sets lb/kg unit口径）; every circumference
// (waist / chest / hips / arm / thigh, in cm) is optional and stays
// NULL when the owner did not record it — NULL means "not
// recorded", never a value to guess or fill. Manual data only: no
// external source, and nothing here feeds any score or formula.
export const bodyMeasurements = sqliteTable("body_measurements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  measuredAt: text("measured_at").notNull(),
  bodyWeight: real("body_weight").notNull(),
  weightUnit: text("weight_unit", { enum: ["lb", "kg"] }).notNull().default("lb"),
  waist: real("waist"),
  chest: real("chest"),
  hips: real("hips"),
  arm: real("arm"),
  thigh: real("thigh"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// W4.2 (migration 0011, additive): the single cached copy of the
// health dashboard's (space-4) H2.1 readiness advice, delivered by
// the internal sync channel (saveReadinessTip) and read back by
// getDashboard as the start page's read-only recovery tip. Exactly
// one row (id = 1): payload is the advice JSON exactly as space-4
// produced it — this artifact is a cache, never a second source:
// it stores no health raw values, computes no readiness, and the
// payload is validated against the H2.1 contract again on every
// read (an unfaithful payload displays as 数据不足, never as a
// corrected tier). source_updated_at is the instant the source
// read began (the sync version the save arbitration orders by).
export const readinessTipSnapshot = sqliteTable("readiness_tip_snapshot", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// L1.1 (migration 0017, additive): the persistent refresh state of
// this artifact's ONE external sync source (the health dashboard's
// readiness advice), one row per source. status / task / attempt /
// attempt+success instants / concise result+error live here so the
// client judges completion from stored state, never from a timer.
// The table starts EMPTY: a pre-0017 cached advice has no sync
// evidence, so its last attempt/success stay unknown (null) —
// nothing is backfilled from the advice date or the cache row's
// updated_at. last_success_at moves only on a callback that really
// applied (or same-version re-confirmed) an advice; failures keep
// it, and the cached advice, untouched.
export const readinessTipSyncState = sqliteTable("readiness_tip_sync_state", {
  source: text("source").primaryKey(),
  status: text("status", { enum: ["idle", "running", "success", "error"] })
    .notNull()
    .default("idle"),
  taskId: text("task_id"),
  attemptId: text("attempt_id"),
  lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
  lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
  resultMessage: text("result_message"),
  errorMessage: text("error_message"),
});

// Per-day completion of one daily micro-routine item. date_key is the
// America/Los_Angeles calendar date (YYYY-MM-DD). Purely informational:
// it never gates starting or finishing a workout.
export const dailyCompletions = sqliteTable("daily_completions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dateKey: text("date_key").notNull(),
  itemKey: text("item_key").notNull(),
  done: integer("done").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
