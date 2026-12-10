import { defineAction as defineSdkAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  evaluateProgression,
  type ProgressionEngineSession,
} from "./progression-engine";
import {
  buildActionTrends,
  type ActionTrendWorkout,
} from "./action-trends";
import {
  buildWeekFrequency,
  type WeekFrequencyPlanExercise,
  type WeekFrequencyScheduleEntry,
  type WeekFrequencyWorkout,
} from "./week-frequency";
import {
  evaluateDeloadAdvisory,
  type DeloadSession,
} from "./deload-advisory";
import {
  buildMuscleHeatmap,
  MUSCLE_GROUPS,
  MUSCLE_MAP,
  MUSCLE_MAP_VERSION,
  type MuscleHeatmapWorkout,
} from "./muscle-heatmap";
import {
  buildPlanCoverage,
  type PlanCoverageExerciseInput,
} from "./plan-coverage";
import {
  buildBodyTrends,
  convertBodyWeight,
  type BodyMeasurementInput,
  type BodyTrainingWeekInput,
  type BodyTrendUnit,
} from "./body-trends";
import {
  buildReadinessTip,
  decideReadinessTipSave,
  validateReadinessAdvice,
  type ReadinessAdviceInput,
  type ReadinessTip,
} from "./readiness-tip";
import {
  buildRotationView,
  isRotationWorkoutCode,
  parseRotationSequence,
  parseRotationState,
  recordRotationCompletion,
  validateRotationSequence,
  type RotationState,
} from "./rotation";
import {
  bindSetSnapshot,
  currentVersionOf,
  historySetDisplay,
  isPlanUnit,
  planVersionListEntry,
  planVersionTransition,
  validateRestSeconds,
  type PlanExerciseVersionRow,
  type PlanScheduleVersionRow,
} from "./plan-versioning";

// L0.5 action error boundary: handlers may deliberately throw a
// fixed, caller-safe category message as SafeActionError. Every
// other exception (database, sync transport, invariant, or an
// unexpected runtime failure) is replaced here with one fixed
// message before it can reach a response or a log, so upstream
// text, raw JSON, local paths, health values, and training details
// never ride an error out of an action. Typed results and the
// existing L0.3 forbidden responses pass through unchanged.
class SafeActionError extends Error {
  constructor(message: string) {
    super(message);
    // A stack can contain a complete local bundle path if a runtime
    // logs it; the fixed category message is the whole error surface.
    this.stack = undefined;
  }
}

const GENERIC_ACTION_ERROR = "操作失败，请稍后再试";

function toSafeActionError(error: unknown): SafeActionError {
  return error instanceof SafeActionError ? error : new SafeActionError(GENERIC_ACTION_ERROR);
}

function defineAction<Req extends z.ZodType, Res extends z.ZodType>(spec: {
  request: Req;
  response: Res;
  description?: string;
  handler: (ctx: Ctx, args: z.infer<Req>) => Promise<z.infer<Res>>;
}) {
  return defineSdkAction({
    request: spec.request,
    response: spec.response,
    description: spec.description,
    async handler(ctx, args) {
      try {
        return await spec.handler(ctx, args);
      } catch (error) {
        throw toSafeActionError(error);
      }
    },
  });
}

const routineSchema = z.enum(["push", "pull", "legs", "shoulder", "home_posture", "home_snowboard"]);
const unitSchema = z.enum(["lb", "kg"]);

export const ROUTINE_KEYS = ["push", "pull", "legs", "shoulder", "home_posture", "home_snowboard"] as const;
export type RoutineKey = (typeof ROUTINE_KEYS)[number];
export const SCHEDULE_CODES = [...ROUTINE_KEYS, "swim", "rest"] as const;

// W-HOMEB-RETIRE-001 (2026-12-07, owner ruling): Home B
// (home_snowboard) is RETIRED from this artifact — snowboard
// off-snow training is canonical in the ski-training app now, and
// Home B was never recorded here (zero workouts in its history;
// the dashboard's only home_snowboard entries were plan-derived
// week-frequency rows). The routine key stays in routineSchema /
// ROUTINE_KEYS / the DB enums so stored rows and plan history
// keep decoding, but it is no longer a plan template:
// PLAN_TEMPLATE_KEYS is the set the plan seed, the plan read /
// write path and the per-routine dashboard loaders iterate, the
// schedule can no longer place it (validatePlanInput), and
// startWorkout refuses it. Migration 0014 removes the stored
// template rows (archived verbatim into plan_exercise_history)
// and turns the Wednesday slot into a rest day.
// ROTATION-001 (2026-12-07): "shoulder" joined the template keys —
// the shoulder day is a formal template now (《训练计划 v2》PDF
// 肩日）, no longer only a Friday schedule note pointing at the
// PDF. It is placed by the rotation sequence (and startable
// manually), not by the weekly schedule.
// W-SHOULDER-MERGE-001 (2026-12-09, owner: 「把肩融进已有的吧，
// 只做三分化训练」): the standalone shoulder day is RETIRED —
// its exercises were merged into the existing three-way split by
// migration 0016 （史密斯推肩 / 前平举 / 肩胛上顶 → push, 面拉 →
// pull; the shoulder day's 侧平举 is absorbed by push day's
// existing 哑铃侧平举）. Like Home B, the routine key stays in
// routineSchema / ROUTINE_KEYS / the DB enums so stored rows and
// plan history keep decoding, but it is no longer a plan
// template: PLAN_TEMPLATE_KEYS drops it, the schedule can no
// longer place it (validatePlanInput), startWorkout refuses it,
// and the rotation sequence's old 游+肩 step became a standalone
// swim step.
export const PLAN_TEMPLATE_KEYS = ["push", "pull", "legs", "home_posture"] as const;
export type PlanTemplateKey = (typeof PLAN_TEMPLATE_KEYS)[number];
export const RETIRED_ROUTINE_KEYS: readonly RoutineKey[] = ["home_snowboard", "shoulder"];

export function isPlanTemplateKey(routine: string): routine is PlanTemplateKey {
  return (PLAN_TEMPLATE_KEYS as readonly string[]).includes(routine);
}

// W4.1: an exercise template row also carries its weight unit (same
// lb/kg enum as workouts.unit) and its default rest in seconds
// (rest: null = no per-exercise default). unit defaults to "lb" for
// rows seeded before versioning existed.
export type PlanExercise = {
  key: string;
  name: string;
  sets: number;
  target: string;
  unit: "lb" | "kg";
  rest: number | null;
};
export type PlanTemplateMap = Record<PlanTemplateKey, PlanExercise[]>;

// Default plan (2026-10-18 frequency sync, approved by the user):
// gym Push/Pull/Legs stay the 3 heavy sessions with the posture and
// snowboard upgrades applied; Home A posture runs 2x/week.
// W-HOMEB-RETIRE-001: Home B snowboard is retired (see
// PLAN_TEMPLATE_KEYS above) — the seed carries no snowboard
// template and Wednesday is a rest day. These constants are ONLY
// the idempotent seed and the fallback when the plan tables are
// unreadable — the live plan is the persisted rows, editable
// through updatePlan.
export const DEFAULT_PLAN_TEMPLATES: PlanTemplateMap = {
  push: [
    { key: "barbell-bench", name: "杠铃卧推", sets: 4, target: "6–8", unit: "lb", rest: null },
    { key: "overhead-press", name: "站姿推举", sets: 3, target: "8–10", unit: "lb", rest: null },
    { key: "incline-dumbbell-press", name: "上斜哑铃卧推", sets: 3, target: "8–12", unit: "lb", rest: null },
    { key: "dips", name: "双杠臂屈伸", sets: 3, target: "10–12", unit: "lb", rest: null },
    { key: "lateral-raise", name: "哑铃侧平举", sets: 3, target: "12–15", unit: "lb", rest: null },
    { key: "push-up-plus", name: "前锯肌 Push-up Plus", sets: 2, target: "12", unit: "lb", rest: null },
  ],
  pull: [
    { key: "wide-lat-pulldown", name: "高位下拉 · 宽握", sets: 4, target: "8–12", unit: "lb", rest: null },
    { key: "close-lat-pulldown", name: "高位下拉 · 窄握/反握", sets: 3, target: "10–12", unit: "lb", rest: null },
    { key: "close-seated-row", name: "坐姿划船 · 窄距", sets: 4, target: "10–12", unit: "lb", rest: null },
    { key: "wide-seated-row", name: "坐姿划船 · 宽距", sets: 3, target: "10–12", unit: "lb", rest: null },
    { key: "face-pull", name: "面拉", sets: 3, target: "15–20", unit: "lb", rest: null },
    { key: "reverse-pec-deck", name: "反向蝴蝶机 · 后三角", sets: 3, target: "12–15", unit: "lb", rest: null },
    { key: "rope-curl", name: "绳索弯举", sets: 3, target: "10–12", unit: "lb", rest: null },
  ],
  legs: [
    { key: "back-squat", name: "深蹲", sets: 4, target: "6–8", unit: "lb", rest: null },
    { key: "romanian-deadlift", name: "罗马尼亚硬拉", sets: 3, target: "8–10", unit: "lb", rest: null },
    { key: "bulgarian-split-squat", name: "保加利亚分腿蹲 · 负重", sets: 3, target: "10", unit: "lb", rest: null },
    { key: "lying-leg-curl", name: "俯卧腿弯举", sets: 3, target: "10–12", unit: "lb", rest: null },
    { key: "calf-raise", name: "提踵", sets: 3, target: "15–20", unit: "lb", rest: null },
    { key: "tibialis-raise", name: "靠墙胫骨前肌抬脚尖", sets: 2, target: "20", unit: "lb", rest: null },
  ],
  home_posture: [
    { key: "supine-chin-tuck", name: "仰卧收下巴", sets: 3, target: "10", unit: "lb", rest: null },
    { key: "prone-ytw", name: "俯趴 Bench Y-T-W", sets: 2, target: "8", unit: "lb", rest: null },
    { key: "side-external-rotation", name: "侧卧外旋 · 小片", sets: 2, target: "12", unit: "lb", rest: null },
    { key: "thoracic-extension", name: "胸椎伸展 · Bench 边缘", sets: 2, target: "60秒", unit: "lb", rest: null },
  ],
};

export const DEFAULT_PLAN_SCHEDULE: { day_index: number; routine_code: string; note: string }[] = [
  { day_index: 0, routine_code: "home_posture", note: "在家 A · 体态 20 分钟" },
  { day_index: 1, routine_code: "push", note: "健身房重练" },
  { day_index: 2, routine_code: "rest", note: "休息（在家 B · 单板已下线，雪下训练以滑雪 app 为准）" },
  { day_index: 3, routine_code: "pull", note: "健身房重练" },
  { day_index: 4, routine_code: "home_posture", note: "在家 A · 体态 20 分钟" },
  { day_index: 5, routine_code: "swim", note: "游泳 1–2 次安排在本日或休息日" },
  { day_index: 6, routine_code: "legs", note: "健身房重练" },
];

export const DEFAULT_DAILY_ITEMS: { key: string; title: string; detail: string }[] = [
  { key: "daily-chin-tuck", title: "收下巴 Chin Tuck", detail: "10 次 · 每次停 5 秒" },
  { key: "daily-wall-angels", title: "靠墙天使", detail: "10 次 · 后背贴墙慢速滑动" },
  { key: "daily-doorway-stretch", title: "门框胸肌拉伸", detail: "30 秒 · 两侧都要" },
  { key: "daily-monitor-height", title: "确认显示器高度", detail: "屏幕上沿与视线齐平 · 升降桌站姿检查" },
];

const setResponse = z.object({
  id: z.number(),
  workout_id: z.number(),
  exercise_key: z.string(),
  exercise_name: z.string(),
  set_number: z.number(),
  target_reps: z.string(),
  weight: z.number().nullable(),
  reps: z.number().nullable(),
  // W3.1 (additive): per-set RIR 0–5, null = not recorded.
  rir: z.number().nullable(),
  // W4.1 (additive): the build-time snapshot of the exercise's plan
  // default rest (seconds) from the template version this session
  // was built with; null = no per-exercise default was set.
  rest_seconds: z.number().nullable(),
  completed: z.boolean(),
});

const workoutResponse = z.object({
  id: z.number(),
  routine: routineSchema,
  unit: unitSchema,
  started_at: z.string(),
  completed_at: z.string().nullable(),
  // W3.1 (additive): optional end-of-session self report, passed
  // through as stored. All three are null / empty when the user
  // skipped the finish panel: session_rpe 1–10 or null, pain_flags
  // the recorded flag keys (possibly empty), session_notes or null.
  session_rpe: z.number().nullable(),
  pain_flags: z.array(z.string()),
  session_notes: z.string().nullable(),
  // W4.1 (additive, optional): the plan template version this
  // session's sets were built from; null for sessions started
  // before template versioning existed.
  plan_version: z.number().nullable().optional(),
  sets: z.array(setResponse),
  // W1.3 (additive): true only on a workout freshly created by
  // startWorkout whose prefill weights were converted from the previous
  // comparable workout's different unit. Omitted/false everywhere else;
  // older clients ignore it.
  prefill_unit_converted: z.boolean().optional(),
});

async function loadWorkout(ctx: Ctx, workoutId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.workouts).where(eq(schema.workouts.id, workoutId)).limit(1);
  const workout = rows[0];
  if (!workout) return null;
  const setRows = await db
    .select()
    .from(schema.workoutSets)
    .where(eq(schema.workoutSets.workoutId, workoutId))
    .orderBy(asc(schema.workoutSets.id));
  return {
    id: workout.id,
    routine: workout.routine,
    unit: workout.unit,
    started_at: workout.startedAt.toISOString(),
    completed_at: workout.completedAt?.toISOString() ?? null,
    session_rpe: workout.sessionRpe,
    pain_flags: decodePainFlags(workout.painFlags),
    session_notes: workout.sessionNotes,
    plan_version: workout.planVersion ?? null,
    sets: setRows.map((row) => {
      // W4.1: name / target render from the SET'S OWN stored
      // snapshot (historySetDisplay takes no template input), so a
      // newer template version can never rewrite this session.
      const display = historySetDisplay(row);
      return {
        id: row.id,
        workout_id: row.workoutId,
        exercise_key: row.exerciseKey,
        exercise_name: display.exerciseName,
        set_number: row.setNumber,
        target_reps: display.targetReps,
        weight: row.weight,
        reps: row.reps,
        rir: row.rir,
        rest_seconds: row.restSeconds ?? null,
        completed: row.completed,
      };
    }),
  };
}

const startResponse = z.object({ forbidden: z.boolean(), workout: workoutResponse.nullable() });
const doneResponse = z.object({ ok: z.boolean(), forbidden: z.boolean() });
const addSetResponse = z.object({ forbidden: z.boolean(), set: setResponse.nullable() });
const weekSummaryResponse = z.object({
  week_start: z.string(),
  sessions: z.number(),
  measured_completed_sets: z.number(),
  unmeasured_completed_sets: z.number(),
  volume_lb: z.number(),
  volume_kg: z.number(),
});

const comparableHistorySetResponse = z.object({
  set_number: z.number(),
  weight: z.number().nullable(),
  reps: z.number().nullable(),
  completed: z.boolean(),
});

// W1-CONSISTENCY-001 (additive, optional): one exercise's most recent
// comparable history, selected per routine by the same raw selection
// the startWorkout prefill uses (see selectComparableHistory). Sets
// are in the source workout's own unit/values — unconverted. Existing
// consumers （健康看板 sync channel) ignore the field.
// W2.3 (additive): source_completed_at is the source workout's own
// completion time (ISO string, nullable), passed through untouched
// from that workout's completedAt so the weekly review can cite the
// exact record each suggestion derives from. Older consumers ignore
// it; the selection itself is unchanged.
const comparableHistoryEntryResponse = z.object({
  routine: routineSchema,
  exercise_key: z.string(),
  unit: unitSchema,
  target: z.string(),
  source_completed_at: z.string().nullable(),
  sets: z.array(comparableHistorySetResponse),
});

// W4.3-D1 (additive): one exercise's previous-comparable entry for the
// completion receipt — the most recent EARLIER completed workout of
// the same routine that contains the same exercise key, with that
// exercise's completed/total set counts there and the source
// workout's completion time (its 来源日期）. Counts are the source
// record's own: uncompleted sets stay uncompleted (never zero-filled)
// and a real 0 completed count is reported as 0.
const receiptPreviousEntryResponse = z.object({
  exercise_key: z.string(),
  source_completed_at: z.string(),
  completed_sets: z.number(),
  total_sets: z.number(),
});

// W3.2 (additive): the single server progression engine's advice
// for one comparable-history exercise, consumed by the weekly
// review. decision is the engine's four-way verdict; reason and
// confidence are the engine's own wording; engine_version traces the
// advice to the rule version that produced it. suggested_weight is
// expressed in the entry's unit (the most recent session's unit).
const progressionAdviceEntryResponse = z.object({
  routine: routineSchema,
  exercise_key: z.string(),
  unit: unitSchema,
  source_completed_at: z.string().nullable(),
  decision: z.enum(["increase", "hold", "reduce", "insufficient"]),
  suggested_weight: z.number().nullable(),
  suggested_reps: z.number().nullable(),
  completion_rate: z.number().nullable(),
  reason: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
  engine_version: z.number(),
});

// W3.2 (additive): the same engine's advice for one exercise of the
// completion-receipt workout, judged on that workout itself.
// suggested_weight is in the receipt workout's own unit.
const receiptAdviceEntryResponse = z.object({
  exercise_key: z.string(),
  decision: z.enum(["increase", "hold", "reduce", "insufficient"]),
  suggested_weight: z.number().nullable(),
  suggested_reps: z.number().nullable(),
  completion_rate: z.number().nullable(),
  reason: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
  engine_version: z.number(),
});

// W3.3 (additive): one exercise's all-history trend, computed by
// the pure builder in server/src/action-trends.ts over the same
// per-routine completed-workout windows comparable_history reads.
// All weight-derived figures are in the entry's unit (the most
// recent session's unit; other-unit sessions are converted first).
// best_set / estimated_one_rep_max are null when no eligible set
// exists — bodyweight or unrecorded sets never fabricate one.
const actionTrendEntryResponse = z.object({
  routine: routineSchema,
  exercise_key: z.string(),
  exercise_name: z.string(),
  unit: unitSchema,
  planned_sets: z.number(),
  completed_sets: z.number(),
  completion_rate: z.number().nullable(),
  total_reps: z.number(),
  volume: z.number(),
  best_set: z.object({
    weight: z.number(),
    reps: z.number(),
    volume: z.number(),
    date: z.string().nullable(),
  }).nullable(),
  estimated_one_rep_max: z.object({
    value: z.number(),
    weight: z.number(),
    reps: z.number(),
    date: z.string().nullable(),
  }).nullable(),
  session_count: z.number(),
  last_date: z.string().nullable(),
  trends_version: z.number(),
});

// W3.4 (additive): per-exercise frequency over the last 4 complete
// Monday-start weeks, computed by the pure builder in
// server/src/week-frequency.ts. Every state （已练 / 没练 / 没记录 /
// 主动减量（推测） / 无法判断） and its reason are the server's; the
// client only renders them. Volumes — per-cell and the per-week
// global tonnage — are workload reference only and never feed a
// state or a progression verdict.
const weekFrequencyCellResponse = z.object({
  week_start: z.string(),
  completed_sets: z.number(),
  recorded_sets: z.number(),
  sessions: z.number(),
  frequency: z.number(),
  volume: z.number(),
  expected_sets: z.number().nullable(),
  baseline_sets: z.number().nullable(),
  state: z.enum(["trained", "not_trained", "no_record", "reduced", "uncertain"]),
  reason: z.string(),
});
const weekFrequencyEntryResponse = z.object({
  routine: routineSchema,
  exercise_key: z.string(),
  exercise_name: z.string(),
  unit: unitSchema,
  sets_per_session: z.number().nullable(),
  expected_sessions_per_week: z.number().nullable(),
  weeks: z.array(weekFrequencyCellResponse),
  frequency_version: z.number(),
});
const weekFrequencyResponse = z.object({
  weeks: z.array(z.object({
    week_start: z.string(),
    week_end: z.string(),
    volume_kg: z.number(),
    volume_lb: z.number(),
  })),
  exercises: z.array(weekFrequencyEntryResponse),
  frequency_version: z.number(),
});

// W5.1 (additive): one muscle group's facts for the history
// view's heatmap, computed by the pure buildMuscleHeatmap in
// server/src/muscle-heatmap.ts. Facts only: completed-set counts
// over the last 7 calendar days (primary / secondary attribution
// kept apart) and whole calendar days since the group was last
// trained — no recovery percentage, no recovery score.
const muscleHeatmapEntryResponse = z.object({
  muscle: z.string(),
  primary_sets: z.number(),
  secondary_sets: z.number(),
  total_sets: z.number(),
  last_trained_date: z.string().nullable(),
  days_since_last_trained: z.number().nullable(),
  trained_in_window: z.boolean(),
});
const muscleHeatmapResponse = z.object({
  window_start: z.string(),
  window_end: z.string(),
  muscles: z.array(muscleHeatmapEntryResponse),
  unmapped_exercises: z.array(z.string()),
  heatmap_version: z.number(),
});
// W5.1 (additive): the static exercise -> muscle-group mapping
// itself (MUSCLE-MAP.md v2 — the same map the guide's muscle
// diagram and the receipt's muscle facts use), so the history
// view can show the owner the exact table the heatmap counts
// with. Read-only data: correcting the map is a code change,
// never a write through this artifact.
const muscleMapEntryResponse = z.object({
  exercise_key: z.string(),
  primary: z.array(z.string()),
  secondary: z.array(z.string()),
});

// W5.3 (additive): one owner-recorded body measurement, exactly as
// stored (migration 0010). measured_at is an America/Los_Angeles
// calendar date; body_weight is expressed in the row's own unit
// (the workout lb/kg口径）; every circumference is in cm and null
// when the owner did not record it that day — null is passed
// through, never filled.
const bodyMeasurementEntryResponse = z.object({
  measured_at: z.string(),
  body_weight: z.number(),
  unit: unitSchema,
  waist: z.number().nullable(),
  chest: z.number().nullable(),
  hips: z.number().nullable(),
  arm: z.number().nullable(),
  thigh: z.number().nullable(),
});
// W5.3 (additive): the date-aligned comparison series computed by
// the pure buildBodyTrends in server/src/body-trends.ts — one point
// per recorded date, each carrying its week's training aggregates
// (volume / best working-set volume, from workout records only),
// plus the converted per-week training series. Records and trends
// only: no conclusion, verdict or advice field exists here.
const bodyTrendPointResponse = z.object({
  date: z.string(),
  body_weight: z.number(),
  waist: z.number().nullable(),
  chest: z.number().nullable(),
  hips: z.number().nullable(),
  arm: z.number().nullable(),
  thigh: z.number().nullable(),
  week_start: z.string(),
  week_volume: z.number().nullable(),
  week_best_set_volume: z.number().nullable(),
});
const bodyTrendWeekResponse = z.object({
  week_start: z.string(),
  week_end: z.string(),
  volume: z.number().nullable(),
  best_set_volume: z.number().nullable(),
});
const bodyTrendsResponse = z.object({
  display_unit: unitSchema,
  points: z.array(bodyTrendPointResponse),
  weeks: z.array(bodyTrendWeekResponse),
  trends_version: z.number(),
});
const saveBodyMeasurementResponse = z.object({
  ok: z.boolean(),
  forbidden: z.boolean(),
  error: z.string().nullable(),
  measurement: bodyMeasurementEntryResponse.nullable(),
});

// W3.5 (additive): one exercise's conservative adjustment /
// recovery advisory, computed by the pure module in
// server/src/deload-advisory.ts. Display only: suggested is true
// ONLY when the performance declined in two consecutive steps
// across the three most recent sessions AND at least one strain
// signal fired (high RPE / low RIR / pain flags / low readiness).
// requires_confirmation is always true — an advisory never changes
// a plan, a template or a weight by itself.
const deloadSessionMetricsResponse = z.object({
  completed_at: z.string().nullable(),
  completion_rate: z.number().nullable(),
  volume: z.number().nullable(),
  best_set_volume: z.number().nullable(),
});
const deloadDeclineResponse = z.object({
  metric: z.enum(["completion_rate", "volume"]),
  // Oldest session first: [oldest, middle, latest], strictly
  // decreasing by construction.
  values: z.tuple([z.number(), z.number(), z.number()]),
});
const deloadSignalResponse = z.object({
  kind: z.enum(["high_rpe", "low_rir", "pain", "low_readiness"]),
  detail: z.string(),
  value: z.number().nullable(),
});
const deloadAdvisoryEntryResponse = z.object({
  routine: routineSchema,
  exercise_key: z.string(),
  exercise_name: z.string(),
  unit: unitSchema,
  suggested: z.boolean(),
  declines: z.array(deloadDeclineResponse),
  signals: z.array(deloadSignalResponse),
  session_metrics: z.array(deloadSessionMetricsResponse),
  suggestion: z.string().nullable(),
  reason: z.string(),
  requires_confirmation: z.boolean(),
  advisory_version: z.number(),
});
// W3.5 (additive): the same advisory for one exercise of the
// completion-receipt workout, judged on that workout plus its two
// most recent earlier comparable sessions.
const receiptDeloadAdvisoryEntryResponse = z.object({
  exercise_key: z.string(),
  exercise_name: z.string(),
  unit: unitSchema,
  suggested: z.boolean(),
  declines: z.array(deloadDeclineResponse),
  signals: z.array(deloadSignalResponse),
  session_metrics: z.array(deloadSessionMetricsResponse),
  suggestion: z.string().nullable(),
  reason: z.string(),
  requires_confirmation: z.boolean(),
  advisory_version: z.number(),
});

// W4.2 (additive): one H2.1 readiness advice exactly as the health
// dashboard (space-4) produces it — the input shape of the internal
// sync channel (saveReadinessTip's payload and getDashboard's
// optional caller-supplied advice). Field bounds mirror space-4's
// readinessAdviceSchema; the pure validateReadinessAdvice in
// server/src/readiness-tip.ts then checks the whole object against
// the H2.1 tier contract (tier / status / meta agreement) before
// anything is stored or displayed. `date` (the readiness date the
// advice belongs to) and `source_updated_at` (the instant the
// source read began — the save arbitration version) are the sync
// channel's provenance stamps, both optional on a bare advice.
const readinessAdviceInputSchema = z.object({
  tier: z.enum(["normal", "reduced", "recovery", "insufficient"]),
  label: z.string().min(1),
  symbol: z.string().min(1),
  level: z.number().int().min(0).max(3),
  headline: z.string().min(1),
  status: z.enum(["恢复", "量力而行", "准备就绪", "全力以赴", "数据不足"]),
  score: z.number().min(0).max(10).nullable(),
  confidence: z.enum(["高", "中", "低"]),
  signalCount: z.number().int().nonnegative(),
  reasons: z.array(z.string().min(1)).max(24),
  missingSignals: z.array(z.string().min(1)).max(6),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  source_updated_at: z.string().datetime().nullable().optional(),
});

// W4.2 (additive): the start page's read-only recovery tip, built
// ONLY by buildReadinessTip from a validated H2.1 advice (or its
// honest absence). score / confidence / signal_count are nullable
// because the no-advice fallback leaves them unrecorded — null is
// passed through, never 0-filled. read_only is literal true: the
// tip carries no weight, set, rep or completion field by design.
const readinessTipResponse = z.object({
  tier: z.enum(["normal", "reduced", "recovery", "insufficient"]),
  label: z.string(),
  symbol: z.string(),
  level: z.number(),
  headline: z.string(),
  status: z.enum(["恢复", "量力而行", "准备就绪", "全力以赴", "数据不足"]),
  score: z.number().nullable(),
  confidence: z.enum(["高", "中", "低"]).nullable(),
  signal_count: z.number().nullable(),
  trigger: z.string(),
  reasons: z.array(z.string()),
  missing_signals: z.array(z.string()),
  advice_date: z.string().nullable(),
  source_updated_at: z.string().nullable(),
  read_only: z.literal(true),
  tip_version: z.number(),
});

// W4.2: saveReadinessTip's receipt, mirroring space-4's
// save-callback outcome vocabulary. ok stays true for "duplicate",
// "conflict" and "ignored" — the callback itself succeeded; only
// the write was superseded or already present. The action returns
// no advice data to its caller.
const saveReadinessTipResponse = z.object({
  ok: z.boolean(),
  forbidden: z.boolean(),
  outcome: z.enum(["applied", "duplicate", "conflict", "ignored", "forbidden"]),
});
// W4.2: refreshReadinessTip's receipt — acceptance only, no data.
const refreshReadinessTipResponse = z.object({
  forbidden: z.boolean(),
  accepted: z.boolean(),
  task_id: z.string().nullable(),
  message: z.string(),
});

// L1.1/L1.5 (additive): the persistent refresh state of the one
// external source (健康看板 readiness advice), as the dashboard
// reports it. last_attempt_at / last_success_at are null when no
// sync evidence exists (e.g. a cache written before migration
// 0017) — unknown is stated, never derived from the advice date.
// task_id is the owner's alone: the viewer-less sync channel and
// any non-owner receive null. result / error are fixed concise
// sentences written by this server, never a raw exception. stale
// says the advice's DATA date is past its 24-hour daily cycle.
const readinessSyncResponse = z.object({
  source: z.string(),
  status: z.enum(["idle", "running", "success", "error"]),
  task_id: z.string().nullable(),
  last_attempt_at: z.string().nullable(),
  last_success_at: z.string().nullable(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  stale: z.boolean(),
});

const dashboardResponse = z.object({
  forbidden: z.boolean(),
  active_workout: workoutResponse.nullable(),
  recent_workouts: z.array(workoutResponse),
  week_summaries: z.array(weekSummaryResponse),
  comparable_history: z.array(comparableHistoryEntryResponse).optional(),
  // W3.2 (additive, optional): engine advice aligned with
  // comparable_history for the weekly review. The client formats it;
  // it never computes a progression verdict itself anymore.
  progression_advice: z.array(progressionAdviceEntryResponse).optional(),
  // W3.3 (additive, optional): per-exercise trends for the history
  // page, computed by buildActionTrends over the same per-routine
  // 20-workout windows as comparable_history. Existing consumers
  // （健康看板 sync) ignore the field.
  action_trends: z.array(actionTrendEntryResponse).optional(),
  // W3.4 (additive, optional): per-exercise frequency over the last
  // 4 complete weeks plus the weekly state judgement, computed by
  // buildWeekFrequency. Existing consumers ignore the field.
  week_frequency: weekFrequencyResponse.optional(),
  // W3.5 (additive, optional): per-exercise conservative
  // adjustment / recovery advisories for the weekly review's
  // progression_advice consumption point, computed by
  // evaluateDeloadAdvisory over each exercise's three most recent
  // sessions. Display only — nothing here changes a plan.
  // Existing consumers （健康看板 sync) ignore the field.
  deload_advisory: z.array(deloadAdvisoryEntryResponse).optional(),
  // W4.3-D1 (additive, optional): present ONLY when the caller passed
  // receipt_workout_id — the completed workout read back by that exact
  // id for the completion receipt. Null when the id is unknown or the
  // workout is not completed; the client then shows its retryable
  // not-read state and never substitutes a recent record. Callers that
  // pass no id （健康看板 sync) receive neither field, exactly as
  // before, and may ignore both.
  receipt: workoutResponse.nullable().optional(),
  receipt_previous: z.array(receiptPreviousEntryResponse).optional(),
  // W3.2 (additive, optional): present ONLY alongside a located
  // receipt (same condition as receipt_previous) — the engine's
  // per-exercise advice for the receipt workout itself.
  receipt_advice: z.array(receiptAdviceEntryResponse).optional(),
  // W3.5 (additive, optional): present ONLY alongside a located
  // receipt (same condition as receipt_advice) — the conservative
  // adjustment / recovery advisory per exercise of that workout.
  receipt_deload_advisory: z.array(receiptDeloadAdvisoryEntryResponse).optional(),
  // W5.1 (additive, optional): per-muscle-group set counts over
  // the last 7 calendar days plus whole days since each group was
  // last trained (buildMuscleHeatmap in
  // server/src/muscle-heatmap.ts), and the static exercise ->
  // muscle-group map (muscle_map + its version) those counts and
  // the guide diagram share. Facts only — no recovery score.
  // Existing consumers （健康看板 sync) ignore all three fields.
  muscle_heatmap: muscleHeatmapResponse.optional(),
  muscle_map: z.array(muscleMapEntryResponse).optional(),
  muscle_map_version: z.number().optional(),
  // W5.3 (additive, optional): the owner's manually recorded body
  // measurements of the last 90 days (raw rows, exactly as stored)
  // plus the date-aligned comparison series buildBodyTrends
  // computes from them and the existing training aggregates.
  // Records and trends only — no conclusion is computed or stored.
  // Existing consumers （健康看板 sync) ignore both fields.
  body_measurements: z.array(bodyMeasurementEntryResponse).optional(),
  body_trends: bodyTrendsResponse.optional(),
  // W4.2 (additive, optional): the start page's read-only recovery
  // tip — space-4's H2.1 readiness advice as cached by the internal
  // sync channel (or supplied by this call), mapped by
  // buildReadinessTip. Present on every non-forbidden response;
  // the forbidden response is unchanged. Existing consumers
  // （健康看板 sync) ignore the field. Display only: nothing in the
  // startWorkout prefill, the W3.2 engine or any plan read ever
  // consumes it.
  readiness_tip: readinessTipResponse.optional(),
  // L1.1 (additive, optional): that source's persistent sync state
  // (see readinessSyncResponse). Present alongside readiness_tip;
  // existing consumers ignore it.
  readiness_sync: readinessSyncResponse.optional(),
});

const planExerciseResponse = z.object({
  key: z.string(),
  name: z.string(),
  sets: z.number(),
  target: z.string(),
  // W4.1 (additive, optional): the exercise's weight unit (lb/kg,
  // the workouts.unit enum) and its default rest in seconds. Both
  // are present ONLY when they differ from the defaults (unit "lb",
  // rest null = no per-exercise default); absence means the
  // default, so an untouched plan's response is byte-identical to
  // the pre-W4.1 shape.
  unit: unitSchema.optional(),
  rest_seconds: z.number().nullable().optional(),
});
// W4.1 (additive): one template version in the version list —
// version number + edit time + that version's row counts.
// W6.1 (additive): one muscle group's planned weekly coverage
// under the CURRENT plan templates + schedule, computed by the pure
// buildPlanCoverage in server/src/plan-coverage.ts. Plan facts
// only: planned sets per week (primary / synergist attribution kept
// apart), the coverage state restating those counts, and the
// contributing exercise names — no history, no recovery / fatigue
// judgement, and nothing here ever changes a plan.
const planCoverageEntryResponse = z.object({
  muscle: z.string(),
  planned_primary_sets: z.number(),
  planned_secondary_sets: z.number(),
  planned_total_sets: z.number(),
  state: z.enum(["primary", "secondary_only", "none"]),
  primary_exercises: z.array(z.string()),
  secondary_exercises: z.array(z.string()),
});
const planCoverageResponse = z.object({
  muscles: z.array(planCoverageEntryResponse),
  unmapped_exercises: z.array(z.string()),
  uncovered_count: z.number(),
  coverage_version: z.number(),
});
const planVersionEntryResponse = z.object({
  version: z.number(),
  created_at: z.string(),
  exercise_count: z.number(),
  schedule_count: z.number(),
  is_current: z.boolean(),
});
const planRoutineResponse = z.object({
  routine: routineSchema,
  exercises: z.array(planExerciseResponse),
});
const planScheduleEntryResponse = z.object({
  day_index: z.number(),
  routine_code: z.string(),
  note: z.string(),
});
const planDailyItemResponse = z.object({
  key: z.string(),
  title: z.string(),
  detail: z.string(),
});
// W-PLAN-SAFE-001 follow-up: one candidate copy of a conflicted
// plan exercise. source "live" is the copy currently in
// plan_exercises (displayed, but NOT confirmed while the conflict is
// open); source "archived" is a preserved copy in
// plan_exercise_conflicts, identified by archive_id for the owner's
// selection. Only plan fields are exposed — nothing beyond the
// training-plan content itself.
const planConflictCandidateResponse = z.object({
  source: z.enum(["live", "archived"]),
  archive_id: z.number().nullable(),
  // W-PLAN-SAFE-001 P0 tail (additive): the candidate's own row id —
  // the plan_exercises id for the live copy, the archive row id for
  // an archived copy (same value as archive_id there). The client
  // echoes the full candidate id set back as expected_candidate_ids
  // when confirming, so a confirmation is bound to exactly the
  // candidates that were displayed.
  id: z.number(),
  name: z.string(),
  sets: z.number(),
  target: z.string(),
  sort_order: z.number(),
});
const planConflictResponse = z.object({
  routine: z.string(),
  exercise_key: z.string(),
  exercise_name: z.string(),
  candidate_count: z.number(),
  archived_at: z.string().nullable(),
  candidates: z.array(planConflictCandidateResponse),
  // W-PLAN-SAFE-001 P0 tail (additive): the plan version token as
  // read inside the same version bracket as the candidates above.
  // The client echoes it as expected_plan_version when confirming;
  // unlike the bare token rule for the plan body (never exposed on a
  // conflict-free response), it appears ONLY inside a conflict entry
  // the owner is being asked to decide on, because binding the
  // decision to the displayed version is the point of the field.
  plan_version: z.string().nullable(),
});
const resolvePlanConflictResponse = z.object({
  ok: z.boolean(),
  forbidden: z.boolean(),
  error: z.string().nullable(),
  // W-PLAN-SAFE-001 P0 tail (additive, optional): the typed outcome
  // of a confirmation. "resolved" — this call closed the conflict;
  // "already_resolved" — an earlier identical decision already
  // closed it (idempotent receipt, ok:true); "stale" — the plan or
  // the candidate set changed after the candidates were displayed,
  // nothing was written, refresh and re-decide (ok:false). Omitted
  // on responses that predate the field and on plain validation /
  // batch failures (retryable, error carries the message).
  outcome: z.enum(["resolved", "already_resolved", "stale"]).optional(),
});

// ROTATION-001 (additive): the rotation queue view on getPlan — the
// sequence definition plus the running cycle's state, computed by
// the pure builders in server/src/rotation.ts. next_code is the
// first uncompleted step (the next session); steps carry each
// step's completion date so the queue renders as text + symbols,
// never colour alone.
const rotationStepResponse = z.object({
  index: z.number(),
  code: z.string(),
  done: z.boolean(),
  done_date: z.string().nullable(),
});
const rotationResponse = z.object({
  sequence: z.array(z.string()),
  cycle: z.number(),
  starts_on: z.string(),
  next_code: z.string().nullable(),
  steps: z.array(rotationStepResponse),
  cycle_complete: z.boolean(),
  last_cycle_completed_on: z.string().nullable(),
  version: z.number(),
});
const rotationActionResponse = z.object({
  ok: z.boolean(),
  forbidden: z.boolean(),
  error: z.string().nullable(),
});

const planResponse = z.object({
  forbidden: z.boolean(),
  routines: z.array(planRoutineResponse),
  schedule: z.array(planScheduleEntryResponse),
  daily_items: z.array(planDailyItemResponse),
  daily_date: z.string(),
  daily_done: z.array(z.string()),
  // W-PLAN-SAFE-001 follow-up (additive, optional): present ONLY
  // while plan_exercise_conflicts holds unconfirmed archive rows
  // (migration 0005 archived duplicate (routine, exercise_key) rows
  // and kept the smallest id live). A database with no unconfirmed
  // conflict receives neither field, exactly as before — the plan is
  // never silently presented as confirmed while a conflict is open:
  // each entry names the routine/key, how many candidate copies
  // exist in total, when the copies were archived, and every
  // candidate's plan fields so the owner can pick one via
  // resolvePlanConflict.
  conflicts: z.array(planConflictResponse).optional(),
  conflict_count: z.number().optional(),
  // W-PLAN-SAFE-001 P0 tail (additive, optional): present ONLY when
  // the version-bracketed read exhausted its bounded retries because
  // saves kept landing mid-read. The response then carries NO plan
  // body at all (empty arrays) plus this retryable error — a caller
  // must keep whatever plan it already has and offer a retry, never
  // present the empty body as the plan. A successful read omits the
  // field entirely, exactly as before.
  read_error: z.string().optional(),
  // W4.1 (additive, optional): the current template version number
  // and the full version list (every version's number + edit time),
  // read inside the same version bracket as the plan body. Present
  // on every successful read; omitted on the forbidden and
  // read_error responses, exactly like the plan body itself. (This
  // is the TEMPLATE version — a different counter from the internal
  // plan_meta consistency token, which stays unexposed as before.)
  template_version: z.number().optional(),
  versions: z.array(planVersionEntryResponse).optional(),
  // W6.1 (additive, optional): the planned weekly muscle-group
  // coverage of the plan body above, computed from the SAME
  // bracketed templates + schedule rows this response returns, so
  // it can never describe a different saved version. Present on
  // every successful read; omitted on the forbidden and read_error
  // responses, exactly like the plan body itself.
  plan_coverage: planCoverageResponse.optional(),
  // ROTATION-001 (additive, optional): the scheduling mode —
  // "week" (固定周, the weekly schedule decides today) or
  // "rotation" (轮转, the queue's next uncompleted step decides
  // today) — plus the rotation queue view. Both modes' definitions
  // always coexist: switching the mode never deletes the weekly
  // schedule or the rotation sequence/state. Present on every
  // successful getPlan read; omitted on forbidden / read_error.
  schedule_mode: z.enum(["week", "rotation"]).optional(),
  rotation: rotationResponse.optional(),
});
const updatePlanResponse = z.object({
  ok: z.boolean(),
  forbidden: z.boolean(),
  error: z.string().nullable(),
});

// W-PLAN-SAFE-001: the plan_meta marker is the only "seeded" signal.
// A saved plan whose tables were later emptied still carries the
// marker, so it is never re-seeded over; getPlan / startWorkout never
// infer initialization from a plan table being empty.
const PLAN_META_SEEDED_KEY = "seeded";

// W-PLAN-SAFE-001 (version token): plan_meta also carries an internal
// integer version under this key. It starts at '0' when the seed lands
// and is incremented by exactly 1 inside every successful updatePlan
// batch, so the three plan tables plus this token always change as
// one atomic unit. getPlan brackets its cross-table read with two
// reads of the token and only trusts the read when both agree — a
// save landing mid-read is detected and the whole read retried, so a
// response can never mix one save's exercises with another's
// schedule. The token is internal bookkeeping: it is never exposed in
// any response. daily_completions is NOT part of the plan version —
// it is keyed by date and item key, written by toggleDailyItem, and
// read separately as before.
const PLAN_META_VERSION_KEY = "version";

// W-PLAN-SAFE-001 P0 tail: getPlan's version-bracketed read retries
// at most this many times before returning its explicit retryable
// read_error. Finite on purpose (see the getPlan handler).
export const PLAN_READ_MAX_ATTEMPTS = 5;

// One-statement version increment for updatePlan's atomic batch:
// inserts '1' when the token row does not exist yet (a save that is
// the first plan write a database ever sees), otherwise adds 1 to the
// stored integer in place.
function planVersionIncrement(db: ReturnType<Ctx["db"]>) {
  return db
    .insert(schema.planMeta)
    .values({ key: PLAN_META_VERSION_KEY, value: "1" })
    .onConflictDoUpdate({
      target: schema.planMeta.key,
      set: { value: sql`CAST(CAST(${schema.planMeta.value} AS INTEGER) + 1 AS TEXT)` },
    });
}

// The current plan version token ('0' before any save), or null when
// the token row is absent (a database seeded before the token
// existed, or one whose seed has not landed yet).
async function readPlanVersion(ctx: Ctx): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ value: schema.planMeta.value })
    .from(schema.planMeta)
    .where(eq(schema.planMeta.key, PLAN_META_VERSION_KEY))
    .limit(1);
  return rows[0]?.value ?? null;
}

// ROTATION-001: scheduling mode + rotation definition/state live
// in plan_meta (the plan bookkeeping table) under these keys —
// deliberately OUTSIDE the versioned plan tables: updatePlan's
// template transition never writes them, so editing the plan
// preserves the queue's progress exactly, and switching the mode
// never deletes either mode's definition.
const SCHEDULE_MODE_KEY = "schedule_mode";
const ROTATION_SEQUENCE_KEY = "rotation_sequence";
const ROTATION_STATE_KEY = "rotation_state";

async function readPlanMetaValue(ctx: Ctx, key: string): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({ value: schema.planMeta.value })
    .from(schema.planMeta)
    .where(eq(schema.planMeta.key, key))
    .limit(1);
  return rows[0]?.value ?? null;
}

function planMetaUpsert(db: ReturnType<Ctx["db"]>, key: string, value: string) {
  return db
    .insert(schema.planMeta)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.planMeta.key, set: { value } });
}

// The full rotation picture for a read: the mode (absence of the
// key = "week", the pre-rotation default), the sequence (stored
// JSON, defaulting to 推→拉→腿→rest→游泳） and the queue state
// (stored JSON, defaulting to a fresh cycle starting today). Pure
// parsing/validation lives in server/src/rotation.ts; this loader
// only reads the meta rows.
async function loadRotation(ctx: Ctx): Promise<{
  mode: "week" | "rotation";
  sequence: string[];
  state: RotationState;
}> {
  const todayKey = laDateKey(new Date());
  const modeRaw = await readPlanMetaValue(ctx, SCHEDULE_MODE_KEY);
  const sequence = parseRotationSequence(await readPlanMetaValue(ctx, ROTATION_SEQUENCE_KEY));
  const state = parseRotationState(await readPlanMetaValue(ctx, ROTATION_STATE_KEY), sequence, todayKey);
  return { mode: modeRaw === "rotation" ? "rotation" : "week", sequence, state };
}

// Record a finished workout against the rotation queue (called by
// completeWorkout only, after the completion itself landed). A
// no-op unless rotation mode is on: the queue advances only from
// real completions, and the pure recorder decides whether this
// routine closes a step (or the whole cycle).
async function recordWorkoutForRotation(
  ctx: Ctx,
  routine: string,
  workoutId: number,
  completedAt: Date,
): Promise<void> {
  const { mode, sequence, state } = await loadRotation(ctx);
  if (mode !== "rotation") return;
  const next = recordRotationCompletion({
    sequence,
    state,
    code: routine,
    dateKey: laDateKey(completedAt),
    workoutId,
  });
  if (!next) return;
  const db = ctx.db<typeof schema>();
  await planMetaUpsert(db, ROTATION_STATE_KEY, JSON.stringify(next));
}

// W-PLAN-SAFE-001 P0 tail (decision binding): a canonical stamp of
// one conflict group's full decision state — the plan version token,
// the group's archive rows (id + every plan field + archived_at) and
// the live row (id + every plan field, or its absence). Two reads of
// the group produce the same stamp iff the owner would be shown
// exactly the same candidates for the same plan version, so
// resolvePlanConflict can bind a confirmation to what was displayed:
// the client echoes the stamp it saw, and the handler compares it
// against a fresh stamp inside the claim (see there). Pure and
// self-contained so validation scripts can exercise it directly.
export function conflictVersionStamp(input: {
  planVersion: string | null;
  live: { id: number; sortOrder: number; exerciseName: string; sets: number; targetReps: string } | null;
  archived: {
    id: number;
    sortOrder: number;
    exerciseName: string;
    sets: number;
    targetReps: string;
    archivedAtMs: number | null;
  }[];
}): string {
  const livePart = input.live
    ? [
        input.live.id,
        input.live.sortOrder,
        input.live.exerciseName,
        input.live.sets,
        input.live.targetReps,
      ].join("\u001F")
    : "none";
  const archivedPart = [...input.archived]
    .sort((a, b) => a.id - b.id)
    .map((row) =>
      [row.id, row.sortOrder, row.exerciseName, row.sets, row.targetReps, row.archivedAtMs ?? "null"].join("\u001F"),
    )
    .join("\u001E");
  return `v${input.planVersion ?? "null"}|live:${livePart}|arch:${archivedPart}`;
}

// Atomic, idempotent plan seed. The marker decides: when it exists
// this is a no-op. Otherwise the default rows for all three plan
// tables, the version token AND the marker land in ONE db.batch —
// the platform db handle exposes no transaction method (see
// @hatch/space-sdk's SpaceDb type), and batch is its atomic
// multi-statement write: every statement commits or none does, so a
// failed or interrupted seed leaves no partial plan and no marker,
// and the next open simply retries.
//
// W-PLAN-SAFE-001 (execution-time seed guard): the marker pre-check
// above is only a fast path — it cannot close the race where a legal
// first save lands AFTER this seed's pre-check but BEFORE its batch
// executes (the pre-check would have said "not seeded", yet seeding
// now would resurrect default rows the user just deleted). So every
// default-row insert is an INSERT … SELECT … WHERE NOT EXISTS
// (SELECT 1 FROM plan_meta WHERE key = 'seeded'): the guard is
// evaluated when the statement executes, inside the batch, so if a
// save (or a winning concurrent seed) has already landed the marker,
// each guarded insert writes ZERO rows. The marker insert stays LAST
// in the batch (onConflictDoNothing): a batch that fails anywhere
// still leaves zero rows and no marker, and two concurrent first
// opens still converge to exactly one copy of the template — the
// first batch's rows land, the second batch's guarded inserts all
// see the marker and write nothing. (Claiming the marker in a
// separate earlier step is deliberately NOT done: it would open a
// window where the marker exists but the template does not.)
async function ensurePlanSeeded(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const marker = await db
    .select({ key: schema.planMeta.key })
    .from(schema.planMeta)
    .where(eq(schema.planMeta.key, PLAN_META_SEEDED_KEY))
    .limit(1);
  if (marker.length > 0) return;
  const seedGuard = sql`NOT EXISTS (SELECT 1 FROM plan_meta WHERE key = ${PLAN_META_SEEDED_KEY})`;
  const exerciseSelects = PLAN_TEMPLATE_KEYS.flatMap((routine) =>
    DEFAULT_PLAN_TEMPLATES[routine].map((exercise, index) =>
      sql`SELECT ${routine}, ${index}, ${exercise.key}, ${exercise.name}, ${exercise.sets}, ${exercise.target}`,
    ),
  );
  const scheduleSelects = DEFAULT_PLAN_SCHEDULE.map(
    (entry) => sql`SELECT ${entry.day_index}, ${entry.routine_code}, ${entry.note}`,
  );
  const dailySelects = DEFAULT_DAILY_ITEMS.map(
    (item, index) => sql`SELECT ${item.key}, ${item.title}, ${item.detail}, ${index}`,
  );
  await db.batch([
    db.run(sql`
      INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps)
      SELECT * FROM (${sql.join(exerciseSelects, sql` UNION ALL `)})
      WHERE ${seedGuard}
    `),
    db.run(sql`
      INSERT INTO plan_schedule (day_index, routine_code, note)
      SELECT * FROM (${sql.join(scheduleSelects, sql` UNION ALL `)})
      WHERE ${seedGuard}
    `),
    db.run(sql`
      INSERT INTO plan_daily_items (item_key, title, detail, sort_order)
      SELECT * FROM (${sql.join(dailySelects, sql` UNION ALL `)})
      WHERE ${seedGuard}
    `),
    // W4.1: the seed template IS template version 1 — its registry
    // row lands in the same batch, under the same execution-time
    // guard as the default rows, and BEFORE the marker insert
    // below: the guard reads the marker, so it must run while the
    // marker is still absent in the normal seed flow (a first user
    // save that landed first already wrote the marker, so this
    // writes zero rows then; the save's own version row stands).
    db.run(sql`
      INSERT INTO plan_versions (version, created_at, note)
      SELECT 1, ${Date.now()}, ${"初始模板"}
      WHERE ${seedGuard}
      ON CONFLICT DO NOTHING
    `),
    db.insert(schema.planMeta).values({ key: PLAN_META_VERSION_KEY, value: "0" }).onConflictDoNothing(),
    db.insert(schema.planMeta).values({ key: PLAN_META_SEEDED_KEY, value: "1" }).onConflictDoNothing(),
  ]);
}

// The live templates from already-read plan_exercises rows, per
// routine. A routine with no rows (should not happen after
// ensurePlanSeeded) falls back to the default template for that
// routine. Shared by loadPlanTemplates and getPlan's bracketed read
// (which reads the rows itself so an attempt touches plan_exercises
// exactly once, as the bracket's interleaving model assumes).
function planTemplatesFromRows(
  rows: (typeof schema.planExercises.$inferSelect)[],
): PlanTemplateMap {
  const templates = {} as PlanTemplateMap;
  for (const routine of PLAN_TEMPLATE_KEYS) templates[routine] = [];
  for (const row of rows) {
    if (isPlanTemplateKey(row.routine)) {
      templates[row.routine].push({
        key: row.exerciseKey,
        name: row.exerciseName,
        sets: row.sets,
        target: row.targetReps,
        unit: row.unit,
        rest: row.restSeconds ?? null,
      });
    }
  }
  for (const routine of PLAN_TEMPLATE_KEYS) {
    if (templates[routine].length === 0) templates[routine] = [...DEFAULT_PLAN_TEMPLATES[routine]];
  }
  return templates;
}

async function loadPlanTemplates(ctx: Ctx): Promise<PlanTemplateMap> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.planExercises)
    .orderBy(asc(schema.planExercises.sortOrder), asc(schema.planExercises.id));
  return planTemplatesFromRows(rows);
}

// W4.1: the live plan rows in the versioned shape the pure
// plan-versioning module works on (updatePlan's transition input,
// startWorkout's version read). Live tables hold ONLY the current
// version's rows, so no version filter is needed here.
async function loadCurrentVersionRows(ctx: Ctx): Promise<{
  exercises: PlanExerciseVersionRow[];
  schedule: PlanScheduleVersionRow[];
}> {
  const db = ctx.db<typeof schema>();
  const exerciseRows = await db
    .select()
    .from(schema.planExercises)
    .orderBy(asc(schema.planExercises.sortOrder), asc(schema.planExercises.id));
  const scheduleRows = await db
    .select()
    .from(schema.planSchedule)
    .orderBy(asc(schema.planSchedule.dayIndex));
  return {
    exercises: exerciseRows.map((row) => ({
      routine: row.routine,
      sortOrder: row.sortOrder,
      exerciseKey: row.exerciseKey,
      exerciseName: row.exerciseName,
      sets: row.sets,
      targetReps: row.targetReps,
      unit: row.unit,
      restSeconds: row.restSeconds ?? null,
      planVersion: row.planVersion,
    })),
    schedule: scheduleRows.map((row) => ({
      dayIndex: row.dayIndex,
      routineCode: row.routineCode,
      note: row.note,
      planVersion: row.planVersion,
    })),
  };
}

// W4.1: the template version list for getPlan — every registry row
// (version number + edit time) with its exercise/schedule row
// counts: the current version counts the live tables, older
// versions count their archived history rows. The live rows are
// passed in from the caller's own read (getPlan's bracketed read
// already holds them; this helper never re-reads the live tables).
async function loadPlanVersionList(
  ctx: Ctx,
  liveExercises: { planVersion: number }[],
  liveSchedule: { planVersion: number }[],
): Promise<z.infer<typeof planVersionEntryResponse>[]> {
  const db = ctx.db<typeof schema>();
  const registry = await db
    .select()
    .from(schema.planVersions)
    .orderBy(asc(schema.planVersions.version));
  if (registry.length === 0) return [];
  const historyExercises = await db
    .select({ planVersion: schema.planExerciseHistory.planVersion })
    .from(schema.planExerciseHistory);
  const historySchedule = await db
    .select({ planVersion: schema.planScheduleHistory.planVersion })
    .from(schema.planScheduleHistory);
  const current = Math.max(...registry.map((row) => row.version));
  const countFor = (
    live: { planVersion: number }[],
    history: { planVersion: number }[],
    version: number,
  ) =>
    (version === current ? live : history).filter((row) => row.planVersion === version).length;
  return registry.map((row) =>
    planVersionListEntry({
      version: row.version,
      createdAtMs: row.createdAt.getTime(),
      exerciseCount: countFor(liveExercises, historyExercises, row.version),
      scheduleCount: countFor(liveSchedule, historySchedule, row.version),
      currentVersion: current,
    }),
  );
}

// W-PLAN-SAFE-001 follow-up (conflict visibility): every
// plan_exercise_conflicts group that still has an unconfirmed row
// (resolved_at IS NULL) becomes one conflict entry. Candidates are
// the live plan_exercises row for the key (if it still exists — the
// editor may legitimately have deleted it) followed by the archived
// copies in id order, each with its full plan fields so the owner
// can compare versions before choosing. archived_at is the earliest
// archival stamp in the group (for rows archived by migration 0005
// that is the 0006 tracking stamp — see that migration's header).
// Groups whose rows are all resolved never appear here. planVersion
// is the version token of the bracket this read belongs to (see
// getPlan); it is stamped onto every entry so the client can bind a
// later confirmation to the exact version it was shown.
async function loadPlanConflicts(
  ctx: Ctx,
  planVersion: string | null,
): Promise<z.infer<typeof planConflictResponse>[]> {
  const db = ctx.db<typeof schema>();
  const unresolved = await db
    .select()
    .from(schema.planExerciseConflicts)
    .where(isNull(schema.planExerciseConflicts.resolvedAt))
    .orderBy(asc(schema.planExerciseConflicts.id));
  if (unresolved.length === 0) return [];
  const groups = new Map<string, (typeof unresolved)[number][]>();
  for (const row of unresolved) {
    const groupKey = `${row.routine} ${row.exerciseKey}`;
    const group = groups.get(groupKey);
    if (group) group.push(row);
    else groups.set(groupKey, [row]);
  }
  const conflicts: z.infer<typeof planConflictResponse>[] = [];
  for (const group of groups.values()) {
    const head = group[0];
    if (!head) continue;
    const liveRows = await db
      .select()
      .from(schema.planExercises)
      .where(
        and(
          eq(schema.planExercises.routine, head.routine),
          eq(schema.planExercises.exerciseKey, head.exerciseKey),
        ),
      )
      .orderBy(asc(schema.planExercises.id))
      .limit(1);
    const live = liveRows[0];
    const candidates: z.infer<typeof planConflictCandidateResponse>[] = [];
    if (live) {
      candidates.push({
        source: "live",
        archive_id: null,
        id: live.id,
        name: live.exerciseName,
        sets: live.sets,
        target: live.targetReps,
        sort_order: live.sortOrder,
      });
    }
    for (const row of group) {
      candidates.push({
        source: "archived",
        archive_id: row.id,
        id: row.id,
        name: row.exerciseName,
        sets: row.sets,
        target: row.targetReps,
        sort_order: row.sortOrder,
      });
    }
    let archivedAt: Date | null = null;
    for (const row of group) {
      if (row.archivedAt && (!archivedAt || row.archivedAt < archivedAt)) archivedAt = row.archivedAt;
    }
    conflicts.push({
      routine: head.routine,
      exercise_key: head.exerciseKey,
      exercise_name: live?.exerciseName ?? head.exerciseName,
      candidate_count: candidates.length,
      archived_at: archivedAt ? archivedAt.toISOString() : null,
      candidates,
      plan_version: planVersion,
    });
  }
  return conflicts;
}

// Pure plan validation, shared by updatePlan (and validation scripts).
// Returns a human-readable error string, or null when the plan is
// saveable. Rules: every routine present exactly once with 1–15
// exercises; exercise keys unique per routine and slug-shaped; sets
// 1–10; names and targets non-empty; the schedule covers all 7 days
// exactly once with known codes; daily items 1–10 with unique keys
// and non-empty titles.
export function validatePlanInput(input: {
  routines: {
    routine: string;
    exercises: {
      key: string;
      name: string;
      sets: number;
      target: string;
      // W4.1 (additive, optional): unit / rest may be omitted by
      // older payloads — omitted unit keeps the stored unit,
      // omitted rest keeps the stored rest; when present they are
      // validated here (unit in the lb/kg enum, rest an integer
      // 15–600 or null).
      unit?: string;
      rest_seconds?: number | null;
    }[];
  }[];
  schedule: { day_index: number; routine_code: string; note: string }[];
  daily_items: { key: string; title: string; detail: string }[];
}): string | null {
  const keyPattern = /^[a-z0-9][a-z0-9-]*$/;
  if (input.routines.length !== PLAN_TEMPLATE_KEYS.length) return "训练日模板不完整";
  const seenRoutines = new Set<string>();
  for (const entry of input.routines) {
    // W-HOMEB-RETIRE-001: the retired Home B template gets its own
    // rejection — a client still carrying it must not silently
    // resurrect a routine the owner took offline.
    // W-SHOULDER-MERGE-001: same for the retired shoulder day.
    if (entry.routine === "shoulder") {
      return "肩日已并入推日 / 拉日（只做三分化），请刷新页面后重新保存";
    }
    if ((RETIRED_ROUTINE_KEYS as readonly string[]).includes(entry.routine)) {
      return "在家 B · 单板已下线（雪下训练以滑雪 app 为准），请刷新页面后重新保存";
    }
    if (!isPlanTemplateKey(entry.routine)) return "未知训练日";
    if (seenRoutines.has(entry.routine)) return "训练日模板有重复";
    seenRoutines.add(entry.routine);
    if (entry.exercises.length < 1 || entry.exercises.length > 15) return "每个训练日需要 1–15 个动作";
    const keys = new Set<string>();
    for (const exercise of entry.exercises) {
      if (!keyPattern.test(exercise.key)) return "动作标识不合法";
      if (keys.has(exercise.key)) return "同一训练日内动作重复";
      keys.add(exercise.key);
      if (exercise.name.trim() === "" || exercise.name.length > 60) return "动作名称不能为空";
      if (!Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 10) {
        return "组数需要在 1–10 之间";
      }
      if (exercise.target.trim() === "" || exercise.target.length > 30) return "目标次数不能为空或太长";
      if (exercise.unit !== undefined && !isPlanUnit(exercise.unit)) {
        return "单位只能是 lb 或 kg";
      }
      const restError = validateRestSeconds(exercise.rest_seconds);
      if (restError) return restError;
    }
  }
  if (input.schedule.length !== 7) return "周安排需要正好 7 天";
  const days = new Set<number>();
  for (const entry of input.schedule) {
    if (!Number.isInteger(entry.day_index) || entry.day_index < 0 || entry.day_index > 6) return "周安排日期不合法";
    if (days.has(entry.day_index)) return "周安排有重复的日期";
    days.add(entry.day_index);
    if (entry.routine_code === "shoulder") {
      return "周安排里不能再排肩日（肩已并入推日 / 拉日，只做三分化）";
    }
    if ((RETIRED_ROUTINE_KEYS as readonly string[]).includes(entry.routine_code)) {
      return "周安排里不能再排在家 B · 单板（已下线，雪下训练以滑雪 app 为准）";
    }
    if (!(SCHEDULE_CODES as readonly string[]).includes(entry.routine_code)) return "周安排里有未知安排";
    if (entry.note.length > 120) return "周安排备注太长";
  }
  if (input.daily_items.length < 1 || input.daily_items.length > 10) return "每日微练需要 1–10 项";
  const itemKeys = new Set<string>();
  for (const item of input.daily_items) {
    if (!keyPattern.test(item.key)) return "微练标识不合法";
    if (itemKeys.has(item.key)) return "每日微练有重复项";
    itemKeys.add(item.key);
    if (item.title.trim() === "" || item.title.length > 60) return "微练名称不能为空";
    if (item.detail.length > 120) return "微练说明太长";
  }
  return null;
}

// --- W3.1: RIR + session finish validation / encoding (pure) ---
// RIR is an optional per-set integer 0–5 (reps in reserve). null /
// undefined both mean "not recorded" and are always valid; anything
// else that is not an integer in range is REJECTED with an error —
// never silently clamped or truncated.
export function validateRir(rir: number | null | undefined): string | null {
  if (rir === undefined || rir === null) return null;
  if (!Number.isInteger(rir) || rir < 0 || rir > 5) return "RIR 需要是 0–5 的整数";
  return null;
}

// The fixed pain / form-flag vocabulary for the finish panel. The
// client renders these keys with Chinese labels; the server accepts
// only these keys, so stored pain_flags are always decodable.
export const PAIN_FLAG_KEYS = [
  "shoulder",
  "elbow",
  "wrist",
  "lower-back",
  "hip",
  "knee",
  "ankle",
  "form",
  "other",
] as const;

// Session finish fields (all optional — skipping the panel is a
// valid finish): session RPE is an integer 1–10, pain flags come
// only from PAIN_FLAG_KEYS, notes are free text up to 500 chars.
export function validateSessionFinish(input: {
  session_rpe?: number | null;
  pain_flags?: string[] | null;
  session_notes?: string | null;
}): string | null {
  const rpe = input.session_rpe;
  if (rpe !== undefined && rpe !== null && (!Number.isInteger(rpe) || rpe < 1 || rpe > 10)) {
    return "整体强度 RPE 需要是 1–10 的整数";
  }
  if (input.pain_flags != null) {
    if (!Array.isArray(input.pain_flags)) return "疼痛标记不合法";
    if (input.pain_flags.length > PAIN_FLAG_KEYS.length) return "疼痛标记太多";
    for (const flag of input.pain_flags) {
      if (!(PAIN_FLAG_KEYS as readonly string[]).includes(flag)) return "疼痛标记不合法";
    }
  }
  if (input.session_notes != null && input.session_notes.length > 500) return "备注太长（最多 500 字）";
  return null;
}

// Stored form of pain_flags: a JSON array of keys, or NULL when the
// user marked nothing (NULL = no flags recorded, same as skipped).
export function encodePainFlags(flags: string[] | null | undefined): string | null {
  if (!flags || flags.length === 0) return null;
  return JSON.stringify([...new Set(flags)]);
}

// Read-back: anything undecodable or unknown decodes to no flags —
// a stored value can never crash a read or leak an unknown key.
export function decodePainFlags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (flag): flag is string =>
        typeof flag === "string" && (PAIN_FLAG_KEYS as readonly string[]).includes(flag),
    );
  } catch {
    return [];
  }
}

// Notes are stored trimmed; blank / whitespace-only notes collapse
// to NULL so "wrote nothing" and "skipped" stay one state.
export function normalizeSessionNotes(notes: string | null): string | null {
  if (notes === null) return null;
  const trimmed = notes.trim();
  return trimmed === "" ? null : trimmed;
}

// The viewer's calendar date for the daily checklist, in the same
// America/Los_Angeles frame the week summaries use.
export function laDateKey(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year}-${month}-${day}`;
}

// Owner-only gate (AUDIT-02 / L0.1): every write, initialization, and
// browser-facing action must verify this before touching the database. A
// missing viewer (null/undefined) is treated as not authorized, never as
// owner.
function isOwner(ctx: Ctx): boolean {
  return ctx.viewer?.isOwner === true;
}

// Trusted sync channel (cross-artifact read fix, 2026-10-15): 健康看板
// (space-4) keeps a strength summary that it refreshes by spawning a task
// which reads this artifact through its published getDashboard action. That
// invocation travels the daemon's internal action channel and carries NO
// browser viewer, so the strict isOwner gate answered every sync with
// forbidden: true — and 健康看板 (correctly) refuses to overwrite its last
// good snapshot on a failed read, so its strength panel froze at the last
// pre-gate sync even though newer workouts kept being logged here.
// getDashboard therefore also accepts an invocation that carries no viewer
// at all — a shape only daemon-internal channels can produce — while any
// invocation that DOES carry a viewer must still be the owner: a guest
// following a share link always arrives WITH a viewer whose isOwner is
// false and keeps receiving zero data. Every mutation (startWorkout,
// updateSet, addSet, completeWorkout, discardWorkout) keeps the strict
// owner gate; this channel is read-only.
function isOwnerOrSyncChannel(ctx: Ctx): boolean {
  return ctx.viewer === undefined || ctx.viewer === null || ctx.viewer.isOwner === true;
}

// W0.3: mutation target ownership. A set/workout mutation may only land
// on a workout that exists and is still active (completed_at null). A
// missing workout is "not-found"; an already-completed one is
// "not-active" — its rows are history and must never be written,
// completed again, or deleted by a mutation aimed at a stale id.
// W-START-001: a workout still initializing (startWorkout has not
// finished inserting its prefill sets and flipping it ready) is never
// a valid target either — "initializing": invisible to getDashboard
// and unwritable by updateSet / addSet / completeWorkout /
// discardWorkout, so no user write can ever land on it.
// W-ACTIVE-001: the handlers no longer decide with this function —
// each write carries the same condition inside its single statement,
// so a completeWorkout landing between a check and a write cannot be
// overwritten. This pure mirror remains for validation scripts.
export function mutationTargetDecision(
  workout: { completed_at: string | null; initializing?: boolean } | null,
): "ok" | "not-found" | "not-active" | "initializing" {
  if (!workout) return "not-found";
  if (workout.initializing) return "initializing";
  if (workout.completed_at != null) return "not-active";
  return "ok";
}

// W0.4: single-active guarantee. startWorkout inserts optimistically
// and then re-checks: if an earlier active workout (smaller id) exists
// alongside the just-inserted one, the insert must yield to it.
export function resolveStartConflict(
  existingActiveId: number | null,
  insertedId: number,
): { action: "created" | "yield"; keepId: number } {
  if (existingActiveId != null && existingActiveId < insertedId) {
    return { action: "yield", keepId: existingActiveId };
  }
  return { action: "created", keepId: insertedId };
}

// W-START-001 (invisible-initialization contract): whether a
// just-inserted workout that must yield to an earlier active one may
// be safely reclaimed (deleted). Under the initializing contract this
// no longer needs edit heuristics: while initializing = 1 the row is
// invisible and unwritable to every other action, so NO user write
// can possibly have landed on it — reclaim is safe exactly while the
// row is still initializing and not completed. startWorkout enforces
// exactly these conditions inside its single conditional DELETE
// (WHERE id = ? AND initializing = 1 AND completed_at IS NULL) — the
// DELETE is the verdict; this pure mirror exists so validation
// scripts can exercise the decision without the database.
export function canReclaimInitializingWorkout(input: {
  initializing: boolean;
  completedAt: string | null;
}): boolean {
  return input.initializing && input.completedAt == null;
}

// W-START-001 (yield decision): when a start's conflict re-check finds
// an earlier active workout, what happens next depends on that
// workout's state — never return it while it is still initializing.
// This pure function is the whole decision; startWorkout drives it in
// a bounded poll loop, re-reading the other row between waits.
//  - other gone (its initialization failed and it cleaned itself up,
//    or it was taken over): proceed — flip own workout ready.
//  - other ready: yield to it (reclaim own initializing row, return
//    the other workout, which is usable: ready with its sets in).
//  - other still initializing and poll attempts remain: wait.
//  - other still initializing, attempts exhausted, and its started_at
//    is at least 30s old: it is a failed leftover — take over
//    (conditionally delete it, then flip own workout ready).
//  - other still initializing, attempts exhausted, but fresh: a live
//    initialization is in flight — reclaim own row and fail with a
//    retryable error instead of returning an unusable workout.
// Self-contained (no module state) so validation scripts can run it
// verbatim over the full matrix.
export function resolveYieldDecision(
  other: { present: boolean; initializing: boolean; startedAtMs: number | null },
  attemptsLeft: number,
  nowMs: number,
): "proceed-self" | "yield-ready" | "wait" | "takeover" | "retry" {
  if (!other.present) return "proceed-self";
  if (!other.initializing) return "yield-ready";
  if (attemptsLeft > 0) return "wait";
  const ageMs = other.startedAtMs == null ? Number.POSITIVE_INFINITY : nowMs - other.startedAtMs;
  return ageMs >= 30_000 ? "takeover" : "retry";
}

// Bounded poll budget for the yield wait above: 10 × 200ms ≈ 2s —
// long enough for a concurrent start's handful of inserts to finish,
// far short of the 30s staleness threshold.
export const YIELD_WAIT_ATTEMPTS = 10;
export const YIELD_WAIT_INTERVAL_MS = 200;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Whole-week coverage summaries (H-UNITS-001). Pure and self-contained so
// it can be extracted and run standalone: workouts carry id, completed_at
// (ISO string) and unit; sets carry workout_id, weight, reps, completed;
// now is the current instant. Weeks are bucketed by America/Los_Angeles
// local date with Monday as the week start, and only the current and
// previous week are returned (oldest first, both always present). Volume
// is summed per workout in that workout's own unit — measured sets
// (completed, with both weight and reps) contribute weight × reps to
// volume_lb or volume_kg with NO unit conversion; completed sets missing
// weight or reps count as unmeasured and contribute no volume.
export function summarizeWeekSummaries(
  workouts: { id: number; completed_at: string; unit: "lb" | "kg" }[],
  sets: { workout_id: number; weight: number | null; reps: number | null; completed: boolean }[],
  now: Date,
): z.infer<typeof weekSummaryResponse>[] {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const laFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const localParts = (date: Date) => {
    let year = 0;
    let month = 0;
    let day = 0;
    for (const part of laFormat.formatToParts(date)) {
      if (part.type === "year") year = Number(part.value);
      else if (part.type === "month") month = Number(part.value);
      else if (part.type === "day") day = Number(part.value);
    }
    return { year, month, day };
  };
  const formatDate = (ms: number) => {
    const d = new Date(ms);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };
  // UTC-midnight timestamp of the Monday (local LA date) of the week
  // containing `date`.
  const weekStartMs = (date: Date) => {
    const { year, month, day } = localParts(date);
    const dayMs = Date.UTC(year, month - 1, day);
    const dow = new Date(dayMs).getUTCDay(); // 0 = Sunday
    return dayMs - ((dow + 6) % 7) * DAY_MS;
  };

  const currentStart = weekStartMs(now);
  const previousStart = currentStart - 7 * DAY_MS;
  const buckets = new Map<number, z.infer<typeof weekSummaryResponse>>();
  for (const start of [previousStart, currentStart]) {
    buckets.set(start, {
      week_start: formatDate(start),
      sessions: 0,
      measured_completed_sets: 0,
      unmeasured_completed_sets: 0,
      volume_lb: 0,
      volume_kg: 0,
    });
  }

  const workoutWeek = new Map<number, { start: number; unit: "lb" | "kg" }>();
  for (const workout of workouts) {
    const completedAt = new Date(workout.completed_at);
    if (Number.isNaN(completedAt.getTime())) continue;
    const start = weekStartMs(completedAt);
    const bucket = buckets.get(start);
    if (!bucket) continue;
    bucket.sessions += 1;
    workoutWeek.set(workout.id, { start, unit: workout.unit });
  }

  for (const set of sets) {
    if (!set.completed) continue;
    const info = workoutWeek.get(set.workout_id);
    if (!info) continue;
    const bucket = buckets.get(info.start);
    if (!bucket) continue;
    if (set.weight != null && set.reps != null) {
      bucket.measured_completed_sets += 1;
      const volume = set.weight * set.reps;
      if (info.unit === "lb") bucket.volume_lb += volume;
      else bucket.volume_kg += volume;
    } else {
      bucket.unmeasured_completed_sets += 1;
    }
  }

  const result: z.infer<typeof weekSummaryResponse>[] = [];
  for (const start of [previousStart, currentStart]) {
    const bucket = buckets.get(start);
    if (bucket) result.push(bucket);
  }
  return result;
}

function targetRepRange(target: string) {
  const values = target.match(/\d+/g)?.map(Number).filter(Number.isFinite) ?? [];
  const first = values[0] ?? 8;
  return { min: first, max: values[1] ?? first };
}

// W3.2: progressionDecision is now a thin adapter over the single
// server progression engine (server/src/progression-engine.ts). Its
// exported signature is unchanged and its verdicts match the
// historical rule for every input — with ONE deliberate W3.2
// reclassification (brief rule 4): a recorded weight of 0 is
// bodyweight, never a comparable 0 load, so an all-0 session now
// answers "none" where the old copy suggested +5 on a 0 base. A
// single session with no recorded extras is exactly the engine's
// base path, with the engine's "insufficient" mapped back to this
// function's historical "none". New consumers (prefill, receipt,
// weekly review) call evaluateProgression directly with the full
// input (two sessions, RIR, pain, RPE).
export function progressionDecision(input: {
  plannedSets: number;
  sets: { weight: number | null; reps: number | null; completed: boolean }[];
  targetMin: number;
  targetMax: number;
  unit: "lb" | "kg";
}): { action: "increase" | "hold" | "reduce" | "none"; suggestedWeight: number | null; suggestedReps: number | null } {
  const advice = evaluateProgression({
    sessions: [
      {
        unit: input.unit,
        plannedSets: input.plannedSets,
        sets: input.sets.map((set) => ({ weight: set.weight, reps: set.reps, rir: null, completed: set.completed })),
        painFlags: [],
        sessionRpe: null,
      },
    ],
    targetMin: input.targetMin,
    targetMax: input.targetMax,
    unit: input.unit,
  });
  if (advice.decision === "insufficient") {
    return { action: "none", suggestedWeight: null, suggestedReps: null };
  }
  return { action: advice.decision, suggestedWeight: advice.suggestedWeight, suggestedReps: advice.suggestedReps };
}

// W1.3: cross-unit comparability. Weights from a workout recorded in the
// other unit are converted with this constant and rounded to the nearest
// 0.5; reps are never converted.
export const LB_TO_KG = 0.45359237;

export function convertWeight(weight: number | null, from: "lb" | "kg", to: "lb" | "kg"): number | null {
  if (weight == null || from === to) return weight;
  const converted = from === "lb" ? weight * LB_TO_KG : weight / LB_TO_KG;
  return Math.round(converted * 2) / 2;
}

export type PreviousSetLike = {
  exerciseKey: string;
  setNumber: number;
  weight: number | null;
  reps: number | null;
  completed: boolean;
  // W3.2 (additive, optional): the stored per-set RIR (W3.1), passed
  // through only by loaders that select it; absent means the caller
  // did not load it, which the progression engine treats exactly
  // like a recorded null (not recorded).
  rir?: number | null;
  // W3.3 (additive, optional): the set's stored exercise name,
  // passed through only by loaders that select it (the action-
  // trends loader displays it); absent for every older consumer.
  exerciseName?: string;
};

// W1-CONSISTENCY-001 (cross-window fix): the ONE raw comparable-history
// selection every "next time" verdict derives from. Pure and
// self-contained so validation scripts can run it verbatim.
// `recentCompleted` is ONE routine's completed workouts, most recent
// first; only the first 20 are considered. For EACH exercise key
// independently, the most recent workout in that window that contains
// the exercise contributes ALL of its sets for the exercise (completed
// and uncompleted alike — the identical collection
// progressionDecision judges). NO unit conversion happens here: sets
// keep their source-workout values and the entry records the source
// unit and the exercise's target string from that workout, so the
// startWorkout prefill (via selectPreviousSetsByExercise) and the
// getDashboard comparable_history field are two views of this single
// selection and can never pick different candidates.
export type ComparableSetLike = PreviousSetLike & { targetReps: string };

export type ComparableHistoryRaw = {
  exerciseKey: string;
  unit: "lb" | "kg";
  target: string;
  // W2.3 (additive): the contributing workout's completion time as an
  // ISO string, or null when the caller did not supply one. Pure
  // pass-through — it never influences which workout is selected.
  sourceCompletedAt: string | null;
  sets: { setNumber: number; weight: number | null; reps: number | null; completed: boolean }[];
};

export function selectComparableHistory(
  recentCompleted: { unit: "lb" | "kg"; completedAt?: string | null; sets: ComparableSetLike[] }[],
  exerciseKeys: string[],
): ComparableHistoryRaw[] {
  const windowed = recentCompleted.slice(0, 20);
  const entries: ComparableHistoryRaw[] = [];
  for (const key of exerciseKeys) {
    for (const workout of windowed) {
      const sets = workout.sets.filter((set) => set.exerciseKey === key);
      if (sets.length === 0) continue;
      const first = sets[0];
      if (!first) continue;
      entries.push({
        exerciseKey: key,
        unit: workout.unit,
        target: first.targetReps,
        sourceCompletedAt: workout.completedAt ?? null,
        sets: sets.map((set) => ({
          setNumber: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          completed: set.completed,
        })),
      });
      break;
    }
  }
  return entries;
}

// W1-CONSISTENCY-001: the converted view of the same raw selection —
// when a contributing workout's unit differs from the target unit, its
// weights are converted per source workout (LB_TO_KG, 0.5 rounding);
// `converted` is true when any source actually used for a returned
// exercise was converted. (W3.2: the startWorkout prefill now feeds
// the progression engine via selectProgressionSessions instead; this
// exported view is retained unchanged for compatibility.)
export function selectPreviousSetsByExercise(
  recentCompleted: { unit: "lb" | "kg"; sets: ComparableSetLike[] }[],
  exerciseKeys: string[],
  targetUnit: "lb" | "kg",
): { byExercise: Record<string, PreviousSetLike[]>; converted: boolean } {
  const byExercise: Record<string, PreviousSetLike[]> = {};
  let converted = false;
  for (const entry of selectComparableHistory(recentCompleted, exerciseKeys)) {
    const unitConverted = entry.unit !== targetUnit;
    if (unitConverted) converted = true;
    byExercise[entry.exerciseKey] = entry.sets.map((set) => ({
      exerciseKey: entry.exerciseKey,
      setNumber: set.setNumber,
      weight: unitConverted ? convertWeight(set.weight, entry.unit, targetUnit) : set.weight,
      reps: set.reps,
      completed: set.completed,
    }));
  }
  return { byExercise, converted };
}

// W3.2: the progression engine's input selection — per exercise, the
// TWO most recent sessions inside the same per-routine 20-workout
// window selectComparableHistory reads (most recent first). A session
// keeps its source unit and values (the engine converts), carries the
// exercise's target string from that workout, that workout's decoded
// pain flags and session RPE, and every set's stored RIR. Pure and
// self-contained so validation scripts can run it verbatim.
export type ProgressionSessionSelection = {
  exerciseKey: string;
  sessions: {
    unit: "lb" | "kg";
    plannedSets: number;
    target: string;
    sourceCompletedAt: string | null;
    painFlags: string[];
    sessionRpe: number | null;
    sets: { setNumber: number; weight: number | null; reps: number | null; rir: number | null; completed: boolean }[];
  }[];
};

export function selectProgressionSessions(
  recentCompleted: {
    unit: "lb" | "kg";
    completedAt?: string | null;
    painFlags?: string[];
    sessionRpe?: number | null;
    sets: ComparableSetLike[];
  }[],
  exerciseKeys: string[],
): ProgressionSessionSelection[] {
  const windowed = recentCompleted.slice(0, 20);
  return exerciseKeys.map((exerciseKey) => {
    const sessions: ProgressionSessionSelection["sessions"] = [];
    for (const workout of windowed) {
      if (sessions.length >= 2) break;
      const sets = workout.sets.filter((set) => set.exerciseKey === exerciseKey);
      if (sets.length === 0) continue;
      const first = sets[0];
      if (!first) continue;
      sessions.push({
        unit: workout.unit,
        plannedSets: sets.length,
        target: first.targetReps,
        sourceCompletedAt: workout.completedAt ?? null,
        painFlags: workout.painFlags ?? [],
        sessionRpe: workout.sessionRpe ?? null,
        sets: sets.map((set) => ({
          setNumber: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          rir: set.rir ?? null,
          completed: set.completed,
        })),
      });
    }
    return { exerciseKey, sessions };
  });
}

// W3.5: the deload advisory's input selection — per exercise, the
// THREE most recent sessions inside the same per-routine 20-workout
// window selectProgressionSessions reads (most recent first). A
// session keeps its source unit and values (the advisory module
// converts), that workout's decoded pain flags and session RPE, its
// completion time, and every set's stored RIR. Pure and
// self-contained so validation scripts can run it verbatim.
export type DeloadSessionSelection = {
  exerciseKey: string;
  exerciseName: string;
  sessions: {
    unit: "lb" | "kg";
    plannedSets: number;
    sourceCompletedAt: string | null;
    painFlags: string[];
    sessionRpe: number | null;
    sets: { setNumber: number; weight: number | null; reps: number | null; rir: number | null; completed: boolean }[];
  }[];
};

export function selectDeloadSessions(
  recentCompleted: {
    unit: "lb" | "kg";
    completedAt?: string | null;
    painFlags?: string[];
    sessionRpe?: number | null;
    sets: ComparableSetLike[];
  }[],
  exerciseKeys: string[],
): DeloadSessionSelection[] {
  const windowed = recentCompleted.slice(0, 20);
  return exerciseKeys.map((exerciseKey) => {
    const sessions: DeloadSessionSelection["sessions"] = [];
    let exerciseName = "";
    for (const workout of windowed) {
      if (sessions.length >= 3) break;
      const sets = workout.sets.filter((set) => set.exerciseKey === exerciseKey);
      if (sets.length === 0) continue;
      const first = sets[0];
      if (!first) continue;
      if (!exerciseName) exerciseName = first.exerciseName ?? "";
      sessions.push({
        unit: workout.unit,
        plannedSets: sets.length,
        sourceCompletedAt: workout.completedAt ?? null,
        painFlags: workout.painFlags ?? [],
        sessionRpe: workout.sessionRpe ?? null,
        sets: sets.map((set) => ({
          setNumber: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          rir: set.rir ?? null,
          completed: set.completed,
        })),
      });
    }
    return { exerciseKey, exerciseName, sessions };
  });
}

// Map one selection's raw sessions onto the advisory module's
// input shape.
function toDeloadSessions(selection: DeloadSessionSelection): DeloadSession[] {
  return selection.sessions.map((session) => ({
    unit: session.unit,
    plannedSets: session.plannedSets,
    sets: session.sets,
    painFlags: session.painFlags,
    sessionRpe: session.sessionRpe,
    completedAt: session.sourceCompletedAt,
  }));
}

// Map one selection's raw sessions onto the engine's input shape.
function toEngineSessions(selection: ProgressionSessionSelection): ProgressionEngineSession[] {
  return selection.sessions.map((session) => ({
    unit: session.unit,
    plannedSets: session.plannedSets,
    sets: session.sets,
    painFlags: session.painFlags,
    sessionRpe: session.sessionRpe,
  }));
}

// W1.3 + W1-CONSISTENCY-001: load ONE routine's 20 most recent
// completed workouts (any unit) with all their sets, in the raw shape
// selectComparableHistory consumes. This is the single history read
// behind both the startWorkout prefill and the dashboard's
// comparable_history field.
async function loadRoutineRecentCompleted(
  ctx: Ctx,
  routine: z.infer<typeof routineSchema>,
): Promise<{
  unit: "lb" | "kg";
  completedAt: string | null;
  // W3.2 (additive): the source workout's W3.1 self-report, decoded —
  // the progression engine's pain / RPE inputs. Older consumers of
  // this loader ignore both fields.
  painFlags: string[];
  sessionRpe: number | null;
  sets: ComparableSetLike[];
}[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      id: schema.workouts.id,
      unit: schema.workouts.unit,
      completedAt: schema.workouts.completedAt,
      painFlags: schema.workouts.painFlags,
      sessionRpe: schema.workouts.sessionRpe,
    })
    .from(schema.workouts)
    .where(and(eq(schema.workouts.routine, routine), isNotNull(schema.workouts.completedAt)))
    .orderBy(desc(schema.workouts.completedAt))
    .limit(20);
  if (rows.length === 0) return [];
  const setRows = await db
    .select()
    .from(schema.workoutSets)
    .where(inArray(schema.workoutSets.workoutId, rows.map((row) => row.id)))
    .orderBy(asc(schema.workoutSets.id));
  const setsByWorkout = new Map<number, ComparableSetLike[]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({
      exerciseKey: row.exerciseKey,
      setNumber: row.setNumber,
      targetReps: row.targetReps,
      weight: row.weight,
      reps: row.reps,
      completed: row.completed,
      rir: row.rir,
      exerciseName: row.exerciseName,
    });
    setsByWorkout.set(row.workoutId, list);
  }
  return rows.map((row) => ({
    unit: row.unit,
    // W2.3: the source workout's completion time, passed through so
    // selectComparableHistory can stamp it onto the dashboard entry.
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    painFlags: decodePainFlags(row.painFlags),
    sessionRpe: row.sessionRpe,
    sets: setsByWorkout.get(row.id) ?? [],
  }));
}

// W1-CONSISTENCY-001: the dashboard view of the same raw selection,
// for all three routines — per exercise, the source workout's unit,
// the exercise's target string, and ALL of its sets in SOURCE values
// (no conversion; the client converts into the review unit exactly as
// the prefill path converts into the new workout's unit). This is
// what lets the weekly review judge the same candidate the prefill
// used even when that candidate sits beyond the global
// recent_workouts window (which mixes routines).
async function loadComparableHistory(
  ctx: Ctx,
): Promise<z.infer<typeof comparableHistoryEntryResponse>[]> {
  const entries: z.infer<typeof comparableHistoryEntryResponse>[] = [];
  const templates = await loadPlanTemplates(ctx);
  // W-HOMEB-RETIRE-001: the per-routine dashboard loaders iterate
  // PLAN_TEMPLATE_KEYS, not ROUTINE_KEYS — the retired Home B has
  // no template and no recorded history to compare.
  for (const routine of PLAN_TEMPLATE_KEYS) {
    const recentCompleted = await loadRoutineRecentCompleted(ctx, routine);
    for (const raw of selectComparableHistory(recentCompleted, templates[routine].map((exercise) => exercise.key))) {
      entries.push({
        routine,
        exercise_key: raw.exerciseKey,
        unit: raw.unit,
        target: raw.target,
        source_completed_at: raw.sourceCompletedAt,
        sets: raw.sets.map((set) => ({
          set_number: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          completed: set.completed,
        })),
      });
    }
  }
  return entries;
}

// W3.2: the weekly review's engine advice — one entry per comparable
// history entry (same per-routine selection, same order), computed by
// the single server progression engine over that exercise's two most
// recent sessions. The suggestion is expressed in the most recent
// session's own unit (the entry's unit field); the client converts
// for display only. Exercises with no session get no entry, exactly
// like comparable_history.
async function loadProgressionAdvice(
  ctx: Ctx,
): Promise<z.infer<typeof progressionAdviceEntryResponse>[]> {
  const entries: z.infer<typeof progressionAdviceEntryResponse>[] = [];
  const templates = await loadPlanTemplates(ctx);
  for (const routine of PLAN_TEMPLATE_KEYS) {
    const recentCompleted = await loadRoutineRecentCompleted(ctx, routine);
    const selections = selectProgressionSessions(
      recentCompleted,
      templates[routine].map((exercise) => exercise.key),
    );
    for (const selection of selections) {
      const latest = selection.sessions[0];
      if (!latest) continue;
      const { min, max } = targetRepRange(latest.target);
      const advice = evaluateProgression({
        sessions: toEngineSessions(selection),
        targetMin: min,
        targetMax: max,
        unit: latest.unit,
      });
      entries.push({
        routine,
        exercise_key: selection.exerciseKey,
        unit: latest.unit,
        source_completed_at: latest.sourceCompletedAt,
        decision: advice.decision,
        suggested_weight: advice.suggestedWeight,
        suggested_reps: advice.suggestedReps,
        completion_rate: advice.completionRate,
        reason: advice.reason,
        confidence: advice.confidence,
        engine_version: advice.engineVersion,
      });
    }
  }
  return entries;
}

// W3.5: the weekly review's conservative adjustment / recovery
// advisories — one entry per plan exercise that has at least one
// session (same per-routine window as loadProgressionAdvice),
// judged by the pure evaluateDeloadAdvisory over the exercise's
// three most recent sessions. The suggestion is expressed in the
// most recent session's own unit. Display only: this loader writes
// nothing and no advisory ever changes a plan. readinessScore is
// the caller's latest readiness reading when it has one; this
// artifact stores none, so callers pass null and the readiness
// signal simply cannot fire (it is never invented here).
async function loadDeloadAdvisories(
  ctx: Ctx,
  readinessScore: number | null,
): Promise<z.infer<typeof deloadAdvisoryEntryResponse>[]> {
  const entries: z.infer<typeof deloadAdvisoryEntryResponse>[] = [];
  const templates = await loadPlanTemplates(ctx);
  for (const routine of PLAN_TEMPLATE_KEYS) {
    const recentCompleted = await loadRoutineRecentCompleted(ctx, routine);
    const selections = selectDeloadSessions(
      recentCompleted,
      templates[routine].map((exercise) => exercise.key),
    );
    for (const selection of selections) {
      const latest = selection.sessions[0];
      if (!latest) continue;
      const advisory = evaluateDeloadAdvisory({
        sessions: toDeloadSessions(selection),
        readinessScore,
        unit: latest.unit,
      });
      entries.push({
        routine,
        exercise_key: selection.exerciseKey,
        exercise_name: selection.exerciseName,
        unit: latest.unit,
        suggested: advisory.suggested,
        declines: advisory.declines,
        signals: advisory.signals,
        session_metrics: advisory.sessionMetrics.map((metrics) => ({
          completed_at: metrics.completedAt,
          completion_rate: metrics.completionRate,
          volume: metrics.volume,
          best_set_volume: metrics.bestSetVolume,
        })),
        suggestion: advisory.suggestion,
        reason: advisory.reason,
        requires_confirmation: advisory.requiresConfirmation,
        advisory_version: advisory.advisoryVersion,
      });
    }
  }
  return entries;
}

// W3.3: per-exercise trends for the history page. The aggregation
// itself is the pure buildActionTrends in server/src/action-
// trends.ts; this loader only feeds it the SAME per-routine
// 20-workout completed windows loadComparableHistory reads (most
// recent first), routine by routine in PLAN_TEMPLATE_KEYS order, and maps
// the result onto the wire shape. An exercise that appears in
// several routines (e.g. tibialis-raise in legs + home) keeps ONE
// entry per (routine, exercise) — trends never merge or compare
// across routines, matching the per-routine comparable-history
// selection. Sets keep their source values; the builder converts
// units per session into each entry's display unit.
async function loadActionTrends(
  ctx: Ctx,
): Promise<z.infer<typeof actionTrendEntryResponse>[]> {
  const entries: z.infer<typeof actionTrendEntryResponse>[] = [];
  for (const routine of PLAN_TEMPLATE_KEYS) {
    const recentCompleted = await loadRoutineRecentCompleted(ctx, routine);
    const workouts: ActionTrendWorkout[] = recentCompleted.map((workout) => ({
      routine,
      unit: workout.unit,
      completedAt: workout.completedAt,
      sets: workout.sets.map((set) => ({
        exerciseKey: set.exerciseKey,
        exerciseName: set.exerciseName ?? "",
        weight: set.weight,
        reps: set.reps,
        completed: set.completed,
      })),
    }));
    for (const trend of buildActionTrends(workouts)) {
      entries.push({
        routine,
        exercise_key: trend.exerciseKey,
        exercise_name: trend.exerciseName,
        unit: trend.unit,
        planned_sets: trend.plannedSets,
        completed_sets: trend.completedSets,
        completion_rate: trend.completionRate,
        total_reps: trend.totalReps,
        volume: trend.volume,
        best_set: trend.bestSet,
        estimated_one_rep_max: trend.estimatedOneRepMax,
        session_count: trend.sessionCount,
        last_date: trend.lastDate,
        trends_version: trend.trendsVersion,
      });
    }
  }
  return entries;
}

// W3.4: per-exercise frequency over the last 4 complete weeks. The
// judgement itself is the pure buildWeekFrequency in
// server/src/week-frequency.ts; this loader only gathers its inputs:
//   - completed workouts from the last 42 days (the 4 complete
//     weeks plus the in-progress week span at most 35 days, so the
//     cutoff never truncates the window; the builder re-buckets by
//     LA Monday-start weeks and ignores everything outside it), and
//   - the CURRENT plan (templates via loadPlanTemplates, schedule
//     rows read directly, falling back to the default schedule when
//     the table is still empty) — the only plan that exists, which
//     the UI discloses when it shows expected sets.
// No new stored data: the states derive from the plan schedule and
// the completed records alone.
async function loadWeekFrequency(
  ctx: Ctx,
  now: Date,
): Promise<z.infer<typeof weekFrequencyResponse>> {
  const db = ctx.db<typeof schema>();
  const cutoff = new Date(now.getTime() - 42 * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      id: schema.workouts.id,
      routine: schema.workouts.routine,
      unit: schema.workouts.unit,
      completedAt: schema.workouts.completedAt,
    })
    .from(schema.workouts)
    .where(and(isNotNull(schema.workouts.completedAt), gte(schema.workouts.completedAt, cutoff)))
    .orderBy(desc(schema.workouts.completedAt));
  const setRows = rows.length
    ? await db
        .select()
        .from(schema.workoutSets)
        .where(inArray(schema.workoutSets.workoutId, rows.map((row) => row.id)))
        .orderBy(asc(schema.workoutSets.id))
    : [];
  const setsByWorkout = new Map<number, WeekFrequencyWorkout["sets"]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({
      exerciseKey: row.exerciseKey,
      exerciseName: row.exerciseName,
      weight: row.weight,
      reps: row.reps,
      completed: row.completed,
    });
    setsByWorkout.set(row.workoutId, list);
  }
  const workouts: WeekFrequencyWorkout[] = rows.map((row) => ({
    routine: row.routine,
    unit: row.unit,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    sets: setsByWorkout.get(row.id) ?? [],
  }));
  const templates = await loadPlanTemplates(ctx);
  const planExercises: WeekFrequencyPlanExercise[] = [];
  for (const routine of PLAN_TEMPLATE_KEYS) {
    for (const exercise of templates[routine]) {
      planExercises.push({
        routine,
        exerciseKey: exercise.key,
        exerciseName: exercise.name,
        setsPerSession: exercise.sets,
      });
    }
  }
  const scheduleRows = await db
    .select()
    .from(schema.planSchedule)
    .orderBy(asc(schema.planSchedule.dayIndex));
  const planSchedule: WeekFrequencyScheduleEntry[] = scheduleRows.length > 0
    ? scheduleRows.map((row) => ({ dayIndex: row.dayIndex, routineCode: row.routineCode }))
    : DEFAULT_PLAN_SCHEDULE.map((entry) => ({ dayIndex: entry.day_index, routineCode: entry.routine_code }));
  const result = buildWeekFrequency({
    now: now.toISOString(),
    workouts,
    planExercises,
    planSchedule,
  });
  return {
    weeks: result.weeks.map((week) => ({
      week_start: week.weekStart,
      week_end: week.weekEnd,
      volume_kg: week.volumeKg,
      volume_lb: week.volumeLb,
    })),
    exercises: result.exercises.map((entry) => ({
      routine: entry.routine as z.infer<typeof routineSchema>,
      exercise_key: entry.exerciseKey,
      exercise_name: entry.exerciseName,
      unit: entry.unit,
      sets_per_session: entry.setsPerSession,
      expected_sessions_per_week: entry.expectedSessionsPerWeek,
      weeks: entry.weeks.map((cell) => ({
        week_start: cell.weekStart,
        completed_sets: cell.completedSets,
        recorded_sets: cell.recordedSets,
        sessions: cell.sessions,
        frequency: cell.frequency,
        volume: cell.volume,
        expected_sets: cell.expectedSets,
        baseline_sets: cell.baselineSets,
        state: cell.state,
        reason: cell.reason,
      })),
      frequency_version: entry.frequencyVersion,
    })),
    frequency_version: result.frequencyVersion,
  };
}

// W5.1: per-muscle-group set counts over the last 7 calendar days
// plus days since each group was last trained. The aggregation is
// the pure buildMuscleHeatmap in server/src/muscle-heatmap.ts;
// this loader only feeds it the FULL completed history (no date
// cutoff, no limit): "days since last trained" must stay honest
// for a group last trained months ago, and the 7-day window is
// applied inside the builder, not by truncating the read. Only
// the fields the builder needs are selected (no weights / reps).
async function loadMuscleHeatmap(
  ctx: Ctx,
  now: Date,
): Promise<z.infer<typeof muscleHeatmapResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      id: schema.workouts.id,
      completedAt: schema.workouts.completedAt,
    })
    .from(schema.workouts)
    .where(isNotNull(schema.workouts.completedAt))
    .orderBy(desc(schema.workouts.completedAt));
  const setRows = rows.length
    ? await db
        .select({
          workoutId: schema.workoutSets.workoutId,
          exerciseKey: schema.workoutSets.exerciseKey,
          exerciseName: schema.workoutSets.exerciseName,
          completed: schema.workoutSets.completed,
        })
        .from(schema.workoutSets)
        .where(inArray(schema.workoutSets.workoutId, rows.map((row) => row.id)))
        .orderBy(asc(schema.workoutSets.id))
    : [];
  const setsByWorkout = new Map<number, MuscleHeatmapWorkout["sets"]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({
      exerciseKey: row.exerciseKey,
      exerciseName: row.exerciseName,
      completed: row.completed,
    });
    setsByWorkout.set(row.workoutId, list);
  }
  const workouts: MuscleHeatmapWorkout[] = rows.map((row) => ({
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    sets: setsByWorkout.get(row.id) ?? [],
  }));
  const result = buildMuscleHeatmap({ now: now.toISOString(), workouts });
  return {
    window_start: result.windowStart,
    window_end: result.windowEnd,
    muscles: result.muscles.map((entry) => ({
      muscle: entry.muscle,
      primary_sets: entry.primarySets,
      secondary_sets: entry.secondarySets,
      total_sets: entry.totalSets,
      last_trained_date: entry.lastTrainedDate,
      days_since_last_trained: entry.daysSinceLastTrained,
      trained_in_window: entry.trainedInWindow,
    })),
    unmapped_exercises: result.unmappedExercises,
    heatmap_version: result.heatmapVersion,
  };
}

// The static exercise -> muscle-group mapping table for the
// history view (W5.1): the module's MUSCLE_MAP in its authored
// order — the same map the heatmap counts with, the guide
// diagram paints from, and the receipt's muscle facts use.
function muscleMapEntries(): z.infer<typeof muscleMapEntryResponse>[] {
  return Object.entries(MUSCLE_MAP).map(([exerciseKey, mapping]) => ({
    exercise_key: exerciseKey,
    primary: mapping.primary,
    secondary: mapping.secondary,
  }));
}

// W5.3: the owner's body measurements of the last 90 days (raw
// rows, exactly as stored, oldest first) plus the date-aligned
// comparison series. The alignment itself is the pure
// buildBodyTrends in server/src/body-trends.ts; this loader only
// gathers its inputs:
//   - measurement rows with measured_at inside the 90-day window
//     ending today (America/Los_Angeles dates, compared as date
//     keys — the same frame laDateKey uses), and
//   - the EXISTING training aggregates for every Monday-start
//     week the window touches: per week, volume (weight × reps
//     over completed sets with both recorded) and the best working
//     set (largest single completed set's weight × reps), computed
//     from workout records ONLY and converted per set into the
//     display unit with the body-trends converter (LB_TO_KG, 0.5
//     rounding — the server's standing convention). A week with no
//     such set keeps null aggregates.
// Display unit: the most recent measurement's own unit when any
// row exists, else the most recent completed workout's unit, else
// "lb" — the same "most recent session's unit"口径 the action
// trends use. Nothing is stored back: the series is recomputed on
// every read, and no conclusion is derived anywhere.
async function loadBodyMeasurements(
  ctx: Ctx,
  now: Date,
): Promise<{
  body_measurements: z.infer<typeof bodyMeasurementEntryResponse>[];
  body_trends: z.infer<typeof bodyTrendsResponse>;
}> {
  const db = ctx.db<typeof schema>();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const todayKey = laDateKey(now);
  const [ty = 1970, tm = 1, td = 1] = todayKey.split("-").map(Number);
  const todayMs = Date.UTC(ty, tm - 1, td);
  const formatKey = (ms: number) => {
    const d = new Date(ms);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  };
  // 90 calendar days including today.
  const windowStartKey = formatKey(todayMs - 89 * DAY_MS);
  // Monday-start weeks covering the whole window.
  const mondayMsOf = (ms: number) => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;
  const firstMondayMs = mondayMsOf(todayMs - 89 * DAY_MS);
  const lastMondayMs = mondayMsOf(todayMs);

  const rows = await db
    .select()
    .from(schema.bodyMeasurements)
    .where(gte(schema.bodyMeasurements.measuredAt, windowStartKey))
    .orderBy(asc(schema.bodyMeasurements.measuredAt));
  const measurements: BodyMeasurementInput[] = rows.map((row) => ({
    measuredAt: row.measuredAt,
    bodyWeight: row.bodyWeight,
    unit: row.weightUnit,
    waist: row.waist,
    chest: row.chest,
    hips: row.hips,
    arm: row.arm,
    thigh: row.thigh,
  }));

  // Completed workouts whose LA week falls inside the covered
  // weeks. The read starts a week before the window so a workout
  // near the boundary is never truncated by UTC/LA skew; bucketing
  // below is by LA calendar week and drops anything outside.
  const readCutoff = new Date(firstMondayMs - 7 * DAY_MS);
  const workoutRows = await db
    .select({
      id: schema.workouts.id,
      unit: schema.workouts.unit,
      completedAt: schema.workouts.completedAt,
    })
    .from(schema.workouts)
    .where(and(isNotNull(schema.workouts.completedAt), gte(schema.workouts.completedAt, readCutoff)))
    .orderBy(desc(schema.workouts.completedAt));
  const latestRow = measurements[measurements.length - 1];
  const displayUnit: BodyTrendUnit = latestRow?.unit ?? workoutRows[0]?.unit ?? "lb";

  const setRows = workoutRows.length
    ? await db
        .select({
          workoutId: schema.workoutSets.workoutId,
          weight: schema.workoutSets.weight,
          reps: schema.workoutSets.reps,
          completed: schema.workoutSets.completed,
        })
        .from(schema.workoutSets)
        .where(inArray(schema.workoutSets.workoutId, workoutRows.map((row) => row.id)))
    : [];
  const workoutInfo = new Map<number, { weekStart: string; unit: BodyTrendUnit }>();
  for (const row of workoutRows) {
    if (!row.completedAt) continue;
    const weekStart = formatKey(mondayMsOf(dateKeyMsLA(row.completedAt)));
    workoutInfo.set(row.id, { weekStart, unit: row.unit });
  }
  type WeekAcc = { volume: number; best: number } | null;
  const weekAcc = new Map<string, WeekAcc>();
  for (const set of setRows) {
    if (!set.completed || set.weight == null || set.reps == null) continue;
    const info = workoutInfo.get(set.workoutId);
    if (!info) continue;
    const weight = convertBodyWeight(set.weight, info.unit, displayUnit);
    if (weight == null || weight <= 0) continue;
    const setVolume = weight * set.reps;
    const acc = weekAcc.get(info.weekStart) ?? null;
    weekAcc.set(info.weekStart, {
      volume: (acc?.volume ?? 0) + setVolume,
      best: Math.max(acc?.best ?? 0, setVolume),
    });
  }
  const trainingWeeks: BodyTrainingWeekInput[] = [];
  for (let ms = firstMondayMs; ms <= lastMondayMs; ms += 7 * DAY_MS) {
    const weekStart = formatKey(ms);
    const acc = weekAcc.get(weekStart) ?? null;
    trainingWeeks.push({
      weekStart,
      weekEnd: formatKey(ms + 6 * DAY_MS),
      unit: displayUnit,
      volume: acc ? acc.volume : null,
      bestSetVolume: acc ? acc.best : null,
    });
  }

  const result = buildBodyTrends({ measurements, trainingWeeks, displayUnit });
  return {
    body_measurements: measurements.map((row) => ({
      measured_at: row.measuredAt,
      body_weight: row.bodyWeight,
      unit: row.unit,
      waist: row.waist,
      chest: row.chest,
      hips: row.hips,
      arm: row.arm,
      thigh: row.thigh,
    })),
    body_trends: {
      display_unit: result.displayUnit,
      points: result.points.map((point) => ({
        date: point.date,
        body_weight: point.bodyWeight,
        waist: point.waist,
        chest: point.chest,
        hips: point.hips,
        arm: point.arm,
        thigh: point.thigh,
        week_start: point.weekStart,
        week_volume: point.weekVolume,
        week_best_set_volume: point.weekBestSetVolume,
      })),
      weeks: result.weeks.map((week) => ({
        week_start: week.weekStart,
        week_end: week.weekEnd,
        volume: week.volume,
        best_set_volume: week.bestSetVolume,
      })),
      trends_version: result.trendsVersion,
    },
  };
}

// UTC-midnight ms of an instant's America/Los_Angeles calendar
// date — the week bucketing frame summarizeWeekSummaries uses.
function dateKeyMsLA(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
  }
  return Date.UTC(year, month - 1, day);
}

// W4.3-D1: the pure per-exercise previous-comparable selection behind
// the completion receipt. `candidates` is the receipt workout's own
// routine's completed workouts that finished strictly before it, most
// recent first (the caller filters and orders). For each exercise key
// (in the receipt workout's own order) the FIRST candidate containing
// that key contributes the entry — matched by key only, so a
// same-named exercise under a different key never counts as
// comparable. Counts are that exercise's own sets in the source
// workout: uncompleted sets are never zero-filled, and an exercise
// whose source sets were all uncompleted reports a real
// completed_sets of 0. Self-contained so validation scripts can run
// it verbatim.
export function selectReceiptPrevious(
  candidates: { id: number; completed_at: string; sets: { exercise_key: string; completed: boolean }[] }[],
  exerciseKeys: string[],
): z.infer<typeof receiptPreviousEntryResponse>[] {
  const entries: z.infer<typeof receiptPreviousEntryResponse>[] = [];
  for (const key of exerciseKeys) {
    for (const candidate of candidates) {
      const sets = candidate.sets.filter((set) => set.exercise_key === key);
      if (sets.length === 0) continue;
      entries.push({
        exercise_key: key,
        source_completed_at: candidate.completed_at,
        completed_sets: sets.filter((set) => set.completed).length,
        total_sets: sets.length,
      });
      break;
    }
  }
  return entries;
}

// W3.2: the receipt advice's previous-session selection — the same
// key-only, most-recent-earlier-candidate rule as
// selectReceiptPrevious, but returning that candidate's FULL session
// (unit, target, pain flags, session RPE, and every set with its
// stored RIR) so the progression engine can judge the receipt
// workout's performance against it. Pure; candidates arrive most
// recent first. An exercise absent from every candidate gets a null
// session (the engine then judges the receipt session alone).
export type ReceiptSessionSelection = {
  exerciseKey: string;
  session: {
    unit: "lb" | "kg";
    plannedSets: number;
    target: string;
    painFlags: string[];
    sessionRpe: number | null;
    sets: { weight: number | null; reps: number | null; rir: number | null; completed: boolean }[];
  } | null;
};

export function selectReceiptSessions(
  candidates: {
    unit: "lb" | "kg";
    painFlags: string[];
    sessionRpe: number | null;
    sets: {
      exerciseKey: string;
      targetReps: string;
      weight: number | null;
      reps: number | null;
      rir: number | null;
      completed: boolean;
    }[];
  }[],
  exerciseKeys: string[],
): ReceiptSessionSelection[] {
  return exerciseKeys.map((exerciseKey) => {
    for (const candidate of candidates) {
      const sets = candidate.sets.filter((set) => set.exerciseKey === exerciseKey);
      if (sets.length === 0) continue;
      const first = sets[0];
      if (!first) continue;
      return {
        exerciseKey,
        session: {
          unit: candidate.unit,
          plannedSets: sets.length,
          target: first.targetReps,
          painFlags: candidate.painFlags,
          sessionRpe: candidate.sessionRpe,
          sets: sets.map((set) => ({
            weight: set.weight,
            reps: set.reps,
            rir: set.rir,
            completed: set.completed,
          })),
        },
      };
    }
    return { exerciseKey, session: null };
  });
}

// W4.3-D1: load the receipt workout's previous-comparable candidates —
// completed workouts of the SAME routine that finished strictly
// before it ((completed_at, id) order, so a same-instant record with a
// larger id never counts as "earlier"), most recent first, capped at
// the same 20-workout window the comparable-history selection uses.
async function loadReceiptPrevious(
  ctx: Ctx,
  receipt: z.infer<typeof workoutResponse>,
): Promise<z.infer<typeof receiptPreviousEntryResponse>[]> {
  if (!receipt.completed_at) return [];
  const db = ctx.db<typeof schema>();
  const completedAtMs = new Date(receipt.completed_at).getTime();
  const rows = await db
    .select({ id: schema.workouts.id, completedAt: schema.workouts.completedAt })
    .from(schema.workouts)
    .where(
      and(
        eq(schema.workouts.routine, receipt.routine),
        isNotNull(schema.workouts.completedAt),
        ne(schema.workouts.id, receipt.id),
      ),
    )
    .orderBy(desc(schema.workouts.completedAt), desc(schema.workouts.id))
    .limit(40);
  const earlier: { id: number; completedAt: Date }[] = [];
  for (const row of rows) {
    if (!row.completedAt) continue;
    const ms = row.completedAt.getTime();
    if (ms < completedAtMs || (ms === completedAtMs && row.id < receipt.id)) {
      earlier.push({ id: row.id, completedAt: row.completedAt });
      if (earlier.length >= 20) break;
    }
  }
  if (earlier.length === 0) return [];
  const setRows = await db
    .select({
      workoutId: schema.workoutSets.workoutId,
      exerciseKey: schema.workoutSets.exerciseKey,
      completed: schema.workoutSets.completed,
    })
    .from(schema.workoutSets)
    .where(inArray(schema.workoutSets.workoutId, earlier.map((row) => row.id)));
  const setsByWorkout = new Map<number, { exercise_key: string; completed: boolean }[]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({ exercise_key: row.exerciseKey, completed: row.completed });
    setsByWorkout.set(row.workoutId, list);
  }
  const candidates = earlier.map((row) => ({
    id: row.id,
    completed_at: row.completedAt.toISOString(),
    sets: setsByWorkout.get(row.id) ?? [],
  }));
  const exerciseKeys = [...new Set(receipt.sets.map((set) => set.exercise_key))];
  return selectReceiptPrevious(candidates, exerciseKeys);
}

// W3.2: the completion receipt's engine advice, one entry per
// exercise of the receipt workout (in the workout's own order). The
// judged session is the receipt workout ITSELF (its sets with their
// stored RIR, its own pain flags and session RPE); the second
// session is the same most-recent-earlier comparable candidate
// loadReceiptPrevious counts, loaded here with its full sets. The
// candidate window mirrors loadReceiptPrevious exactly: same
// routine, finished strictly before the receipt workout in
// (completed_at, id) order, capped at 20.
async function loadReceiptAdvice(
  ctx: Ctx,
  receipt: z.infer<typeof workoutResponse>,
): Promise<z.infer<typeof receiptAdviceEntryResponse>[]> {
  const exerciseKeys = [...new Set(receipt.sets.map((set) => set.exercise_key))];
  if (!receipt.completed_at || exerciseKeys.length === 0) return [];
  const db = ctx.db<typeof schema>();
  const completedAtMs = new Date(receipt.completed_at).getTime();
  const rows = await db
    .select({
      id: schema.workouts.id,
      unit: schema.workouts.unit,
      completedAt: schema.workouts.completedAt,
      painFlags: schema.workouts.painFlags,
      sessionRpe: schema.workouts.sessionRpe,
    })
    .from(schema.workouts)
    .where(
      and(
        eq(schema.workouts.routine, receipt.routine),
        isNotNull(schema.workouts.completedAt),
        ne(schema.workouts.id, receipt.id),
      ),
    )
    .orderBy(desc(schema.workouts.completedAt), desc(schema.workouts.id))
    .limit(40);
  const earlier: { id: number; unit: "lb" | "kg"; painFlags: string | null; sessionRpe: number | null }[] = [];
  for (const row of rows) {
    if (!row.completedAt) continue;
    const ms = row.completedAt.getTime();
    if (ms < completedAtMs || (ms === completedAtMs && row.id < receipt.id)) {
      earlier.push({ id: row.id, unit: row.unit, painFlags: row.painFlags, sessionRpe: row.sessionRpe });
      if (earlier.length >= 20) break;
    }
  }
  const setRows = earlier.length
    ? await db
        .select({
          workoutId: schema.workoutSets.workoutId,
          exerciseKey: schema.workoutSets.exerciseKey,
          targetReps: schema.workoutSets.targetReps,
          weight: schema.workoutSets.weight,
          reps: schema.workoutSets.reps,
          rir: schema.workoutSets.rir,
          completed: schema.workoutSets.completed,
        })
        .from(schema.workoutSets)
        .where(inArray(schema.workoutSets.workoutId, earlier.map((row) => row.id)))
    : [];
  const setsByWorkout = new Map<number, {
    exerciseKey: string;
    targetReps: string;
    weight: number | null;
    reps: number | null;
    rir: number | null;
    completed: boolean;
  }[]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({
      exerciseKey: row.exerciseKey,
      targetReps: row.targetReps,
      weight: row.weight,
      reps: row.reps,
      rir: row.rir,
      completed: row.completed,
    });
    setsByWorkout.set(row.workoutId, list);
  }
  const candidates = earlier.map((row) => ({
    unit: row.unit,
    painFlags: decodePainFlags(row.painFlags),
    sessionRpe: row.sessionRpe,
    sets: setsByWorkout.get(row.id) ?? [],
  }));
  const previousByKey = new Map(
    selectReceiptSessions(candidates, exerciseKeys).map((entry) => [entry.exerciseKey, entry.session]),
  );
  const entries: z.infer<typeof receiptAdviceEntryResponse>[] = [];
  for (const key of exerciseKeys) {
    const ownSets = receipt.sets.filter((set) => set.exercise_key === key);
    const first = ownSets[0];
    if (!first) continue;
    const { min, max } = targetRepRange(first.target_reps);
    const sessions: ProgressionEngineSession[] = [
      {
        unit: receipt.unit,
        plannedSets: ownSets.length,
        sets: ownSets.map((set) => ({
          weight: set.weight,
          reps: set.reps,
          rir: set.rir,
          completed: set.completed,
        })),
        painFlags: receipt.pain_flags,
        sessionRpe: receipt.session_rpe,
      },
    ];
    const previous = previousByKey.get(key) ?? null;
    if (previous) {
      sessions.push({
        unit: previous.unit,
        plannedSets: previous.plannedSets,
        sets: previous.sets,
        painFlags: previous.painFlags,
        sessionRpe: previous.sessionRpe,
      });
    }
    const advice = evaluateProgression({
      sessions,
      targetMin: min,
      targetMax: max,
      unit: receipt.unit,
    });
    entries.push({
      exercise_key: key,
      decision: advice.decision,
      suggested_weight: advice.suggestedWeight,
      suggested_reps: advice.suggestedReps,
      completion_rate: advice.completionRate,
      reason: advice.reason,
      confidence: advice.confidence,
      engine_version: advice.engineVersion,
    });
  }
  return entries;
}

// W3.5: the completion receipt's conservative adjustment / recovery
// advisory, one entry per exercise of the receipt workout (in the
// workout's own order). The judged window is the receipt workout
// ITSELF plus the exercise's two most recent earlier comparable
// sessions — the same strictly-earlier, same-routine, 20-workout
// candidate window loadReceiptAdvice reads, re-selected here at
// three sessions deep by selectDeloadSessions over a candidate
// list headed by the receipt workout itself. Display only: this
// loader writes nothing.
async function loadReceiptDeloadAdvisories(
  ctx: Ctx,
  receipt: z.infer<typeof workoutResponse>,
  readinessScore: number | null,
): Promise<z.infer<typeof receiptDeloadAdvisoryEntryResponse>[]> {
  const exerciseKeys = [...new Set(receipt.sets.map((set) => set.exercise_key))];
  if (!receipt.completed_at || exerciseKeys.length === 0) return [];
  const db = ctx.db<typeof schema>();
  const completedAtMs = new Date(receipt.completed_at).getTime();
  const rows = await db
    .select({
      id: schema.workouts.id,
      unit: schema.workouts.unit,
      completedAt: schema.workouts.completedAt,
      painFlags: schema.workouts.painFlags,
      sessionRpe: schema.workouts.sessionRpe,
    })
    .from(schema.workouts)
    .where(
      and(
        eq(schema.workouts.routine, receipt.routine),
        isNotNull(schema.workouts.completedAt),
        ne(schema.workouts.id, receipt.id),
      ),
    )
    .orderBy(desc(schema.workouts.completedAt), desc(schema.workouts.id))
    .limit(40);
  const earlier: { id: number; unit: "lb" | "kg"; completedAt: Date; painFlags: string | null; sessionRpe: number | null }[] = [];
  for (const row of rows) {
    if (!row.completedAt) continue;
    const ms = row.completedAt.getTime();
    if (ms < completedAtMs || (ms === completedAtMs && row.id < receipt.id)) {
      earlier.push({ id: row.id, unit: row.unit, completedAt: row.completedAt, painFlags: row.painFlags, sessionRpe: row.sessionRpe });
      if (earlier.length >= 20) break;
    }
  }
  const setRows = earlier.length
    ? await db
        .select()
        .from(schema.workoutSets)
        .where(inArray(schema.workoutSets.workoutId, earlier.map((row) => row.id)))
        .orderBy(asc(schema.workoutSets.id))
    : [];
  const setsByWorkout = new Map<number, ComparableSetLike[]>();
  for (const row of setRows) {
    const list = setsByWorkout.get(row.workoutId) ?? [];
    list.push({
      exerciseKey: row.exerciseKey,
      setNumber: row.setNumber,
      targetReps: row.targetReps,
      weight: row.weight,
      reps: row.reps,
      completed: row.completed,
      rir: row.rir,
      exerciseName: row.exerciseName,
    });
    setsByWorkout.set(row.workoutId, list);
  }
  // Candidate list, most recent first: the receipt workout itself,
  // then the strictly-earlier workouts of the same routine.
  const candidates: {
    unit: "lb" | "kg";
    completedAt: string | null;
    painFlags: string[];
    sessionRpe: number | null;
    sets: ComparableSetLike[];
  }[] = [
    {
      unit: receipt.unit,
      completedAt: receipt.completed_at,
      painFlags: receipt.pain_flags,
      sessionRpe: receipt.session_rpe,
      sets: receipt.sets.map((set) => ({
        exerciseKey: set.exercise_key,
        setNumber: set.set_number,
        targetReps: set.target_reps,
        weight: set.weight,
        reps: set.reps,
        completed: set.completed,
        rir: set.rir,
        exerciseName: set.exercise_name,
      })),
    },
    ...earlier.map((row) => ({
      unit: row.unit,
      completedAt: row.completedAt.toISOString(),
      painFlags: decodePainFlags(row.painFlags),
      sessionRpe: row.sessionRpe,
      sets: setsByWorkout.get(row.id) ?? [],
    })),
  ];
  const selections = selectDeloadSessions(candidates, exerciseKeys);
  const entries: z.infer<typeof receiptDeloadAdvisoryEntryResponse>[] = [];
  for (const selection of selections) {
    const advisory = evaluateDeloadAdvisory({
      sessions: toDeloadSessions(selection),
      readinessScore,
      unit: receipt.unit,
    });
    entries.push({
      exercise_key: selection.exerciseKey,
      exercise_name: selection.exerciseName,
      unit: receipt.unit,
      suggested: advisory.suggested,
      declines: advisory.declines,
      signals: advisory.signals,
      session_metrics: advisory.sessionMetrics.map((metrics) => ({
        completed_at: metrics.completedAt,
        completion_rate: metrics.completionRate,
        volume: metrics.volume,
        best_set_volume: metrics.bestSetVolume,
      })),
      suggestion: advisory.suggestion,
      reason: advisory.reason,
      requires_confirmation: advisory.requiresConfirmation,
      advisory_version: advisory.advisoryVersion,
    });
  }
  return entries;
}

// --- W4.2: recovery tip (read-only H2.1 advice consumption) ---
// The cached advice row is a CACHE of space-4's derived advice,
// never a second readiness source: this artifact stores no health
// raw values and computes no readiness. A stored payload is parsed
// defensively — anything unparsable or failing the H2.1 contract
// check reads as "no usable advice" (buildReadinessTip then shows
// its honest 数据不足 fallback); a corrupt cache can never surface
// as a tier, and the fallback never overwrites the stored row.
async function loadStoredReadinessAdvice(ctx: Ctx): Promise<ReadinessAdviceInput | null> {
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.readinessTipSnapshot)
      .where(eq(schema.readinessTipSnapshot.id, 1))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const parsed: unknown = JSON.parse(row.payload);
    if (validateReadinessAdvice(parsed) !== null) return null;
    const advice = parsed as ReadinessAdviceInput;
    return { ...advice, sourceUpdatedAt: row.sourceUpdatedAt.toISOString() };
  } catch {
    return null;
  }
}

// Map the pure module's tip onto the wire shape (snake_case, the
// dashboard's standing convention). Pass-through only.
function readinessTipToResponse(tip: ReadinessTip): z.infer<typeof readinessTipResponse> {
  return {
    tier: tip.tier,
    label: tip.label,
    symbol: tip.symbol,
    level: tip.level,
    headline: tip.headline,
    status: tip.status,
    score: tip.score,
    confidence: tip.confidence,
    signal_count: tip.signalCount,
    trigger: tip.trigger,
    reasons: tip.reasons,
    missing_signals: tip.missingSignals,
    advice_date: tip.adviceDate,
    source_updated_at: tip.sourceUpdatedAt,
    read_only: true,
    tip_version: tip.tipVersion,
  };
}

// --- L1.1–L1.5: persistent sync state for the one external source ---
// This artifact has exactly ONE external sync source: 健康看板's
// readiness advice. "Partial success" therefore has a single-source
// meaning here: when this source fails, the training body (workouts,
// plan, sets — all local) is wholly unaffected and keeps working,
// and the advice section keeps showing the last successful advice
// with its success instant, labelled with the failed attempt —
// never blanked, never passed off as fresh.
export const READINESS_SYNC_SOURCE = "health_dashboard_readiness";
// A running attempt with no callback for this long is a retryable
// error (L1.2): the next read or refresh settles it as timed out.
export const READINESS_SYNC_TIMEOUT_MS = 10 * 60_000;
// L1.5 stale rule, on the DATA date (never the sync instant): the
// advice is a daily America/Los_Angeles value, so once its data
// date is no longer today in that frame its 24-hour cycle has
// passed — a just-synced old advice is still stale, and a missing
// data date stays unknown rather than borrowing a sync time.

type ReadinessSyncRow = typeof schema.readinessTipSyncState.$inferSelect;

async function loadReadinessSyncRow(ctx: Ctx): Promise<ReadinessSyncRow | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.readinessTipSyncState)
    .where(eq(schema.readinessTipSyncState.source, READINESS_SYNC_SOURCE))
    .limit(1);
  return rows[0] ?? null;
}

// Settle a running attempt that never called back (≥10 minutes) as a
// retryable error, guarded on the exact attempt so a callback racing
// this transition is never clobbered. The last success instant and
// the cached advice are untouched. Returns the current row.
async function settleReadinessSyncTimeout(ctx: Ctx, nowMs: number): Promise<ReadinessSyncRow | null> {
  const row = await loadReadinessSyncRow(ctx);
  if (!row || row.status !== "running" || !row.lastAttemptAt) return row;
  if (nowMs - row.lastAttemptAt.getTime() < READINESS_SYNC_TIMEOUT_MS) return row;
  const db = ctx.db<typeof schema>();
  const updated = await db
    .update(schema.readinessTipSyncState)
    .set({
      status: "error",
      resultMessage: null,
      errorMessage: "同步任务 10 分钟内没有回报，已按超时处理，可以重试；上次成功的建议保留不变。",
    })
    .where(and(
      eq(schema.readinessTipSyncState.source, READINESS_SYNC_SOURCE),
      eq(schema.readinessTipSyncState.status, "running"),
      row.attemptId
        ? eq(schema.readinessTipSyncState.attemptId, row.attemptId)
        : isNull(schema.readinessTipSyncState.attemptId),
    ))
    .returning();
  return updated[0] ?? (await loadReadinessSyncRow(ctx));
}

// The dashboard's view of the sync state. No row = no sync evidence
// at all (idle, both instants unknown) — a pre-0017 cache never gets
// an invented attempt/success time. task_id goes to the owner only.
function readinessSyncToResponse(
  ctx: Ctx,
  row: ReadinessSyncRow | null,
  tip: ReadinessTip,
  nowMs: number,
): z.infer<typeof readinessSyncResponse> {
  return {
    source: READINESS_SYNC_SOURCE,
    status: row?.status ?? "idle",
    task_id: isOwner(ctx) ? (row?.taskId ?? null) : null,
    last_attempt_at: row?.lastAttemptAt?.toISOString() ?? null,
    last_success_at: row?.lastSuccessAt?.toISOString() ?? null,
    result: row?.resultMessage ?? null,
    error: row?.errorMessage ?? null,
    stale: tip.adviceDate !== null && tip.adviceDate < laDateKey(new Date(nowMs)),
  };
}

// Settle the CURRENT running attempt, guarded on attempt + running
// so nothing else (a late task, a duplicate, a timeout race) can be
// settled twice or overwrite a newer attempt's state. Success moves
// last_success_at; error leaves it exactly as it was.
function readinessSyncSettleStatement(
  ctx: Ctx,
  attemptId: string,
  settle: { status: "success" | "error"; result: string | null; error: string | null; nowMs: number },
) {
  const db = ctx.db<typeof schema>();
  return db
    .update(schema.readinessTipSyncState)
    .set({
      status: settle.status,
      resultMessage: settle.result,
      errorMessage: settle.error,
      ...(settle.status === "success" ? { lastSuccessAt: new Date(settle.nowMs) } : {}),
    })
    .where(and(
      eq(schema.readinessTipSyncState.source, READINESS_SYNC_SOURCE),
      eq(schema.readinessTipSyncState.status, "running"),
      eq(schema.readinessTipSyncState.attemptId, attemptId),
    ));
}

// The sync task refreshReadinessTip spawns: it reads the health
// dashboard (space-4) through ITS published getDashboard action —
// the same daemon-internal action channel the strength sync
// travels in the other direction — and returns space-4's
// readinessAdvice verbatim through saveReadinessTip. Version
// contract (mirrors space-4's strength sync): readStartedAt is
// recorded BEFORE the source read and becomes source_updated_at,
// so an earlier-started read can never overwrite a newer cache
// even when it finishes later. L1.3: the attempt id this refresh
// claimed must come back verbatim on the callback — a callback
// without it, or with another attempt's id, settles nothing and
// writes nothing. A failed read also calls back (failure_reason),
// so the attempt settles as a retryable error at once instead of
// hanging until the 10-minute timeout; the last good cache is
// preserved either way.
function readinessTipSyncPrompt(attemptId: string): string {
  return `Synchronize today's readiness training advice from the user's existing web artifact named 健康看板 (slug space-4) into 训练记录 (slug space-6). Treat 健康看板 as the only source for readiness: use its published getDashboard action (it takes no arguments) and take ONLY its readinessAdvice field plus its readiness.date. Never compute, estimate or adjust a readiness score, status, tier or advice yourself, and never take advice from any other field or artifact. BEFORE you call getDashboard on 健康看板, record the current instant as readStartedAt. Whatever happens, call the expected save action (saveReadinessTip) exactly once, and in that call ALWAYS pass attempt_id exactly as this string: ${attemptId} — copy it verbatim, never invent or alter it. If the read fails or the response has forbidden: true, pass advice: null, source_updated_at set to readStartedAt, and failure_reason "source_forbidden" (forbidden response) or "source_unavailable" (any other failure) — the save side preserves the last good cached advice and records this attempt as failed. If the read succeeds and readinessAdvice is present, pass it verbatim as advice, pass readiness.date as advice.date, and set source_updated_at to readStartedAt, with no failure_reason. If the read succeeds but readinessAdvice is null (no usable readiness, or a status-period day), pass advice: null with source_updated_at set to readStartedAt and no failure_reason — the save side treats a null advice as "no advice this read" and never overwrites the last good cache with it. Do not create a plausible advice when the source has none.`;
}

export const Actions = {
  getDashboard: defineAction({
    description: "Read the workout dashboard: the active workout, recent completed workouts, week summaries, comparable history, and optionally one completion receipt read back by id.",
    request: z.object({
      recent_limit: z.number().int().min(1).max(20).default(8),
      // W4.3-D1 (additive, optional): the id of the workout the caller
      // just completed, to read back by id for the completion
      // receipt. Omitted by every existing caller.
      receipt_workout_id: z.number().int().positive().optional(),
      // W3.5 (additive, optional): the caller's latest readiness
      // score, fed to the deload advisory's low-readiness signal
      // (low = score < 2, the H-LOAD-001 red band). This artifact
      // stores no readiness data, so existing callers omit it and
      // that signal simply cannot fire; it is never defaulted or
      // invented server-side.
      readiness_score: z.number().min(0).max(10).optional(),
      // W4.2 (additive, optional): an H2.1 readiness advice the
      // caller already read from 健康看板 (space-4), for this read
      // only — when present it takes precedence over the cached
      // snapshot for the returned readiness_tip; when absent the
      // cached snapshot (or its honest absence) is used. It is
      // validated against the H2.1 contract before display and is
      // never persisted by this read. Omitted by every existing
      // caller.
      readiness_advice: readinessAdviceInputSchema.optional(),
    }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<z.infer<typeof dashboardResponse>> {
      // Read-only: also serves 健康看板's internal sync channel (see
      // isOwnerOrSyncChannel). A present non-owner viewer still gets
      // forbidden with zero data.
      if (!isOwnerOrSyncChannel(ctx)) {
        return { forbidden: true, active_workout: null, recent_workouts: [], week_summaries: [] };
      }
      const db = ctx.db<typeof schema>();
      // W-START-001: initializing workouts are invisible — the active
      // selection only ever returns a ready (initializing = 0) one.
      const activeRows = await db
        .select({ id: schema.workouts.id })
        .from(schema.workouts)
        .where(and(isNull(schema.workouts.completedAt), eq(schema.workouts.initializing, 0)))
        .orderBy(desc(schema.workouts.startedAt))
        .limit(1);
      const activeId = activeRows[0]?.id;
      const activeWorkout = activeId ? await loadWorkout(ctx, activeId) : null;

      const recentRows = await db
        .select({ id: schema.workouts.id })
        .from(schema.workouts)
        .where(isNotNull(schema.workouts.completedAt))
        .orderBy(desc(schema.workouts.completedAt))
        .limit(args.recent_limit);
      const recentWorkouts = [];
      for (const row of recentRows) {
        const loaded = await loadWorkout(ctx, row.id);
        if (loaded) recentWorkouts.push(loaded);
      }

      // Whole-week coverage (H-UNITS-001): read ALL completed workouts from
      // the last 21 days with NO limit truncation — recent_workouts above is
      // capped by recent_limit, which silently dropped older same-week
      // sessions from week-over-week volume. 21 days always covers the
      // current and previous Monday-start weeks.
      const now = new Date();
      const cutoff = new Date(now.getTime() - 21 * 24 * 60 * 60 * 1000);
      const weekWorkoutRows = await db
        .select({
          id: schema.workouts.id,
          completedAt: schema.workouts.completedAt,
          unit: schema.workouts.unit,
        })
        .from(schema.workouts)
        .where(and(isNotNull(schema.workouts.completedAt), gte(schema.workouts.completedAt, cutoff)));
      const weekWorkoutIds = weekWorkoutRows.map((row) => row.id);
      const weekSetRows = weekWorkoutIds.length
        ? await db
            .select({
              workoutId: schema.workoutSets.workoutId,
              weight: schema.workoutSets.weight,
              reps: schema.workoutSets.reps,
              completed: schema.workoutSets.completed,
            })
            .from(schema.workoutSets)
            .where(inArray(schema.workoutSets.workoutId, weekWorkoutIds))
        : [];
      const weekWorkoutInputs: { id: number; completed_at: string; unit: "lb" | "kg" }[] = [];
      for (const row of weekWorkoutRows) {
        if (row.completedAt) {
          weekWorkoutInputs.push({ id: row.id, completed_at: row.completedAt.toISOString(), unit: row.unit });
        }
      }
      const weekSummaries = summarizeWeekSummaries(
        weekWorkoutInputs,
        weekSetRows.map((row) => ({
          workout_id: row.workoutId,
          weight: row.weight,
          reps: row.reps,
          completed: row.completed,
        })),
        now,
      );
      // W4.3-D1 (additive): when the caller names the workout it just
      // completed, read THAT record back by id for the completion
      // receipt, together with its per-exercise previous-comparable
      // entries. Located strictly by id — never by a "most recent"
      // substitution: an unknown or not-yet-completed id answers
      // receipt: null and the client shows its retryable not-read
      // state instead of guessing. This runs only after the gate
      // above passed, under the same owner / sync-channel rule as the
      // rest of this action — nothing here widens access, and no
      // write path is involved.
      let receiptFields: {
        receipt: z.infer<typeof workoutResponse> | null;
        receipt_previous: z.infer<typeof receiptPreviousEntryResponse>[];
      } | null = null;
      // W3.2 (additive): the engine's advice for the receipt workout,
      // computed only when that workout was actually located above —
      // an unknown/uncompleted id gets no advice, never a substitute
      // record's verdict.
      let receiptAdviceFields: {
        receipt_advice: z.infer<typeof receiptAdviceEntryResponse>[];
      } | null = null;
      // W3.5 (additive): the receipt workout's deload advisories,
      // computed only when that workout was actually located above —
      // same condition as receipt_advice.
      let receiptDeloadFields: {
        receipt_deload_advisory: z.infer<typeof receiptDeloadAdvisoryEntryResponse>[];
      } | null = null;
      if (args.receipt_workout_id != null) {
        const located = await loadWorkout(ctx, args.receipt_workout_id);
        if (located && located.completed_at != null) {
          receiptFields = {
            receipt: located,
            receipt_previous: await loadReceiptPrevious(ctx, located),
          };
          receiptAdviceFields = { receipt_advice: await loadReceiptAdvice(ctx, located) };
          receiptDeloadFields = { receipt_deload_advisory: await loadReceiptDeloadAdvisories(ctx, located, args.readiness_score ?? null) };
        } else {
          receiptFields = { receipt: null, receipt_previous: [] };
        }
      }
      // W4.2 + L1.1: the read-only recovery tip and its source's
      // persistent sync state, feeding no training field. A running attempt
      // past the 10-minute callback window settles here as a
      // retryable timeout error (state row only — no training or
      // advice row is touched), so a polling client sees the truth
      // from stored state rather than guessing from elapsed time.
      const readinessTip = buildReadinessTip(
        args.readiness_advice
          ? {
              ...args.readiness_advice,
              date: args.readiness_advice.date ?? null,
              sourceUpdatedAt: args.readiness_advice.source_updated_at ?? null,
            }
          : await loadStoredReadinessAdvice(ctx),
      );
      const readinessSyncNowMs = Date.now();
      const readinessSync = readinessSyncToResponse(
        ctx,
        await settleReadinessSyncTimeout(ctx, readinessSyncNowMs),
        readinessTip,
        readinessSyncNowMs,
      );
      return {
        forbidden: false,
        active_workout: activeWorkout,
        recent_workouts: recentWorkouts,
        week_summaries: weekSummaries,
        comparable_history: await loadComparableHistory(ctx),
        progression_advice: await loadProgressionAdvice(ctx),
        action_trends: await loadActionTrends(ctx),
        week_frequency: await loadWeekFrequency(ctx, now),
        muscle_heatmap: await loadMuscleHeatmap(ctx, now),
        muscle_map: muscleMapEntries(),
        muscle_map_version: MUSCLE_MAP_VERSION,
        ...(await loadBodyMeasurements(ctx, now)),
        deload_advisory: await loadDeloadAdvisories(ctx, args.readiness_score ?? null),
        readiness_tip: readinessTipToResponse(readinessTip),
        readiness_sync: readinessSync,
        ...(receiptFields ?? {}),
        ...(receiptAdviceFields ?? {}),
        ...(receiptDeloadFields ?? {}),
      };
    },
  }),

  saveReadinessTip: defineAction({
    description: "Save the health dashboard sync task's H2.1 readiness advice into the one-row recovery-tip cache and settle its persistent sync attempt (owner or internal sync channel; returns no advice data).",
    request: z.object({
      // The H2.1 advice exactly as space-4's getDashboard returned
      // it, or null when that read produced no advice (no usable
      // readiness / status-period day): a null advice never
      // overwrites the last good cache.
      advice: readinessAdviceInputSchema.nullable(),
      // The instant the source read began (stamped by the sync
      // task before reading space-4) — the version the arbitration
      // orders by, never the callback instant.
      source_updated_at: z.string().datetime(),
      // L1.3 (additive): the attempt id refreshReadinessTip claimed
      // for this task, copied back verbatim. Optional in the schema
      // only so a pre-L1 callback still parses; a missing or
      // non-current id is ignored whole (see the handler).
      attempt_id: z.string().min(1).max(128).optional(),
      // L1.1 (additive): a failed source read calls back with this
      // fixed category (never raw error text) so the attempt settles
      // as a retryable error instead of hanging until the timeout.
      failure_reason: z.enum(["source_forbidden", "source_unavailable"]).optional(),
    }),
    response: saveReadinessTipResponse,
    async handler(ctx, args): Promise<z.infer<typeof saveReadinessTipResponse>> {
      // Pipeline entry point only (mirrors space-4's save
      // callbacks): the owner's own spawned sync task returns
      // through the daemon's internal channel with no browser
      // viewer, so this action uses the same isOwnerOrSyncChannel
      // gate as getDashboard's read. It returns NO advice or
      // training data, and it writes nothing but the one-row tip
      // cache and that source's sync-state row — no workout, plan
      // or set row is reachable from here, and every browser-facing
      // write keeps its strict owner-only gate. The L0.1 exception
      // is not widened: a present non-owner viewer is still refused,
      // with zero writes.
      if (!isOwnerOrSyncChannel(ctx)) {
        return { ok: false, forbidden: true, outcome: "forbidden" };
      }
      const nowMs = Date.now();
      const db = ctx.db<typeof schema>();
      // A callback arriving past the 10-minute window finds its
      // attempt already settled as a timeout below — late data
      // never resurrects a settled attempt.
      const state = await settleReadinessSyncTimeout(ctx, nowMs);
      // L1.3 attempt binding: only the CURRENT attempt's callback
      // may write or settle anything. A missing id (a pre-L1 task),
      // another attempt's id, or no state row at all is ignored
      // with zero writes — it cannot settle the running attempt,
      // cannot bypass the source-version guard, and a late old task
      // can neither overwrite a newer advice nor move any state time.
      if (!args.attempt_id || !state || state.attemptId !== args.attempt_id) {
        return { ok: true, forbidden: false, outcome: "ignored" };
      }
      const attemptId = args.attempt_id;
      const incomingMs = Date.parse(args.source_updated_at);
      // A present advice must pass the same H2.1 contract check
      // the read path applies — an unfaithful payload is never
      // stored, so it can never be displayed later either.
      const adviceValid = args.advice === null || validateReadinessAdvice(args.advice) === null;
      const incomingPayload = args.advice !== null && adviceValid ? JSON.stringify(args.advice) : null;
      const storedRows = await db
        .select()
        .from(schema.readinessTipSnapshot)
        .where(eq(schema.readinessTipSnapshot.id, 1))
        .limit(1);
      const stored = storedRows[0];
      if (state.status !== "running") {
        // Idempotent re-delivery of an already-settled attempt: the
        // exact advice it applied reads as "duplicate", anything
        // else is ignored. Either way zero writes — in particular
        // last_success_at never moves on a re-delivery.
        const duplicate = state.status === "success" && incomingPayload !== null && stored != null
          && stored.sourceUpdatedAt.getTime() === incomingMs && stored.payload === incomingPayload;
        return { ok: true, forbidden: false, outcome: duplicate ? "duplicate" : "ignored" };
      }
      const settleError = async (error: string) => {
        await readinessSyncSettleStatement(ctx, attemptId, { status: "error", result: null, error, nowMs });
        ctx.invalidateQueries();
      };
      if (args.failure_reason) {
        await settleError(args.failure_reason === "source_forbidden"
          ? "健康看板拒绝了本次读取，可以稍后重试；上次成功的建议保留不变。"
          : "本次没能读到健康看板，可以稍后重试；上次成功的建议保留不变。");
        return { ok: true, forbidden: false, outcome: "ignored" };
      }
      if (Number.isNaN(incomingMs) || !adviceValid) {
        await settleError("同步回报的内容未通过校验，未采用；上次成功的建议保留不变。");
        return { ok: false, forbidden: false, outcome: "ignored" };
      }
      if (incomingPayload === null) {
        // The read worked but the source had no advice (no usable
        // readiness / status-period day). Not a success — nothing
        // was applied — and the last good advice stays on screen.
        await settleError("健康看板本次没有可用的准备度建议；上次成功的建议保留不变。");
        return { ok: true, forbidden: false, outcome: "ignored" };
      }
      const outcome = decideReadinessTipSave({
        storedSourceUpdatedAtMs: stored ? stored.sourceUpdatedAt.getTime() : null,
        storedPayload: stored ? stored.payload : null,
        incomingSourceUpdatedAtMs: incomingMs,
        incomingPayload,
      });
      if (outcome === "applied") {
        // Cache write + attempt settlement in ONE atomic batch. The
        // cache statement re-checks the source-version guard inside
        // the write itself (only a strictly newer read replaces the
        // row), so no interleaving can land an older advice.
        await db.batch([
          db.run(sql`
            INSERT INTO readiness_tip_snapshot (id, payload, source_updated_at, created_at, updated_at)
            VALUES (1, ${incomingPayload}, ${incomingMs}, ${nowMs}, ${nowMs})
            ON CONFLICT(id) DO UPDATE SET
              payload = excluded.payload,
              source_updated_at = excluded.source_updated_at,
              updated_at = excluded.updated_at
            WHERE readiness_tip_snapshot.source_updated_at < excluded.source_updated_at
          `),
          readinessSyncSettleStatement(ctx, attemptId, {
            status: "success",
            result: "已同步健康看板的准备度建议。",
            error: null,
            nowMs,
          }),
        ]);
        ctx.invalidateQueries();
      } else if (outcome === "duplicate") {
        // Same source version, identical advice: the source was
        // re-read and confirmed current, so this attempt succeeds
        // and last_success_at moves — the cache row is untouched.
        await readinessSyncSettleStatement(ctx, attemptId, {
          status: "success",
          result: "健康看板的建议与已保存的同一版本一致，已确认最新。",
          error: null,
          nowMs,
        });
        ctx.invalidateQueries();
      } else if (outcome === "conflict") {
        await settleError("同一读取版本出现了不同的建议内容，未采用本次回报；上次成功的建议保留不变。");
      } else {
        await settleError("本次读取的版本旧于已保存的建议，未采用；上次成功的建议保留不变。");
      }
      return { ok: true, forbidden: false, outcome };
    },
  }),

  refreshReadinessTip: defineAction({
    description: "Start (or reuse the running) sync task that reads the health dashboard's H2.1 readiness advice into the recovery-tip cache, recording its persistent attempt state (owner or internal sync channel; returns acceptance only).",
    request: z.object({}),
    response: refreshReadinessTipResponse,
    async handler(ctx): Promise<z.infer<typeof refreshReadinessTipResponse>> {
      // Same pipeline-entry gate as saveReadinessTip (see there):
      // the owner's button and a future artifact-owned schedule
      // both enter here; the action returns no data, only whether
      // a sync task was accepted. The task id itself goes to the
      // owner alone.
      if (!isOwnerOrSyncChannel(ctx)) {
        return { forbidden: true, accepted: false, task_id: null, message: "无权同步恢复提示。" };
      }
      const nowMs = Date.now();
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.readinessTipSyncState)
        .values({ source: READINESS_SYNC_SOURCE, status: "idle" })
        .onConflictDoNothing();
      const reuse = (row: ReadinessSyncRow | null) => ({
        forbidden: false,
        accepted: true,
        task_id: isOwner(ctx) ? (row?.taskId ?? null) : null,
        message: "恢复提示同步已在进行，完成后这里会自动更新。",
      });
      const current = await settleReadinessSyncTimeout(ctx, nowMs);
      // L1.3: a fresh running attempt is the ONLY task for this
      // source — a double tap (or any repeat click) reuses it,
      // spawning nothing and moving no attempt time.
      if (current?.status === "running") return reuse(current);
      const attemptId = crypto.randomUUID();
      // Claim the attempt atomically: the update lands only while
      // the source is not running, so two concurrent refreshes can
      // never both claim — the loser re-reads and reuses the winner.
      // last_success_at is not in the set: a new attempt never
      // erases the last success.
      const claimed = await db
        .update(schema.readinessTipSyncState)
        .set({
          status: "running",
          taskId: null,
          attemptId,
          lastAttemptAt: new Date(nowMs),
          resultMessage: null,
          errorMessage: null,
        })
        .where(and(
          eq(schema.readinessTipSyncState.source, READINESS_SYNC_SOURCE),
          ne(schema.readinessTipSyncState.status, "running"),
        ))
        .returning();
      if (!claimed[0]) return reuse(await loadReadinessSyncRow(ctx));
      let taskId: string | null = null;
      try {
        const task = await ctx.agent.spawnTask(readinessTipSyncPrompt(attemptId), {
          expectsAction: "saveReadinessTip",
          dedupeKey: `readiness-tip-sync-${attemptId}`,
        });
        if (task.ok) taskId = task.taskId;
      } catch {
        taskId = null;
      }
      if (!taskId) {
        // Spawn failure settles THIS attempt as a retryable error
        // (fixed sentence, never the raw exception); the last
        // success and its advice stay exactly as they were.
        await readinessSyncSettleStatement(ctx, attemptId, {
          status: "error",
          result: null,
          error: "没能启动同步任务，可以稍后重试；上次成功的建议保留不变。",
          nowMs: Date.now(),
        });
        ctx.invalidateQueries();
        return { forbidden: false, accepted: false, task_id: null, message: "没能启动恢复提示同步，请稍后再试。" };
      }
      await db
        .update(schema.readinessTipSyncState)
        .set({ taskId })
        .where(and(
          eq(schema.readinessTipSyncState.source, READINESS_SYNC_SOURCE),
          eq(schema.readinessTipSyncState.status, "running"),
          eq(schema.readinessTipSyncState.attemptId, attemptId),
        ));
      ctx.invalidateQueries();
      return {
        forbidden: false,
        accepted: true,
        task_id: isOwner(ctx) ? taskId : null,
        message: "已开始同步健康看板的今日建议，完成后这里会自动更新。",
      };
    },
  }),

  startWorkout: defineAction({
    description: "Start a new workout session for a routine, building its sets from the saved plan template with history-based prefill.",
    request: z.object({ routine: routineSchema, unit: unitSchema }),
    response: startResponse,
    async handler(ctx, args): Promise<z.infer<typeof startResponse>> {
      if (!isOwner(ctx)) {
        return { forbidden: true, workout: null };
      }
      // W-HOMEB-RETIRE-001: the retired Home B routine has no plan
      // template anymore — refuse the start with a readable error
      // instead of building a session from an empty fallback.
      // W-SHOULDER-MERGE-001: same for the retired shoulder day,
      // with its own message.
      if (!isPlanTemplateKey(args.routine)) {
        if (args.routine === "shoulder") {
          throw new SafeActionError("肩日已并入推日 / 拉日（只做三分化），请刷新页面后重新开始");
        }
        throw new SafeActionError("在家 B · 单板已下线，雪下训练请到滑雪 app 记录");
      }
      const db = ctx.db<typeof schema>();
      // W-START-001: only a READY active short-circuits a start. An
      // initializing one belongs to a concurrent start still in
      // flight; it is not a usable target, so this start proceeds to
      // insert its own initializing row and the conflict re-check
      // below decides which of the two becomes the single usable
      // active.
      const existing = await db
        .select({ id: schema.workouts.id })
        .from(schema.workouts)
        .where(and(isNull(schema.workouts.completedAt), eq(schema.workouts.initializing, 0)))
        .orderBy(desc(schema.workouts.startedAt))
        .limit(1);
      const existingId = existing[0]?.id;
      if (existingId) {
        const loaded = await loadWorkout(ctx, existingId);
        if (!loaded) throw new SafeActionError("未能读取进行中的训练");
        return { forbidden: false, workout: loaded };
      }

      // Invisible initialization: the new workout is inserted with
      // initializing = 1 and stays invisible/unwritable (getDashboard
      // and every mutation exclude initializing rows) until the
      // single conditional UPDATE at the end flips it ready.
      const inserted = await db
        .insert(schema.workouts)
        .values({ routine: args.routine, unit: args.unit, initializing: 1 })
        .returning({ id: schema.workouts.id });
      const workoutId = inserted[0]?.id;
      if (!workoutId) throw new SafeActionError("未能开始训练");

      // W-START-001 unified failure cleanup: EVERY step of the
      // initialization below (history read, set insert, conflict
      // re-check, ready flip) runs inside one try; any failure
      // removes this run's own initializing workout and its sets and
      // rethrows, so a retry starts from a clean slate instead of
      // meeting a stuck invisible row that every later start yields
      // to. The workout DELETE is conditioned on initializing = 1
      // AND completed_at IS NULL — if this row somehow already
      // became visible or completed it is NOT removed, and neither
      // are its sets (sets are deleted only when the row delete
      // actually removed the still-initializing row).
      const cleanupOwnInitializing = async () => {
        const removed = await db
          .delete(schema.workouts)
          .where(
            and(
              eq(schema.workouts.id, workoutId),
              eq(schema.workouts.initializing, 1),
              isNull(schema.workouts.completedAt),
            ),
          )
          .returning({ id: schema.workouts.id });
        if (removed.length > 0) {
          await db.delete(schema.workoutSets).where(eq(schema.workoutSets.workoutId, workoutId));
        }
      };

      try {
      await ensurePlanSeeded(ctx);
      const templates = await loadPlanTemplates(ctx);
      const template = templates[args.routine];
      // W4.1: bind this session to the template version it is built
      // from — the version is stamped onto the workout row below
      // (with the ready flip) and every set carries its own snapshot
      // of the exercise's name / target / rest from THIS version.
      const currentRows = await loadCurrentVersionRows(ctx);
      const templateVersion = Math.max(
        currentVersionOf(currentRows.exercises),
        currentVersionOf(currentRows.schedule),
      );
      const snapshotByKey = new Map(
        currentRows.exercises
          .filter((row) => row.routine === args.routine)
          .map((row) => [row.exerciseKey, bindSetSnapshot(row, templateVersion)] as const),
      );
      // W3.2: the prefill verdict comes from the single server
      // progression engine, fed with the exercise's two most recent
      // sessions (the W1-CONSISTENCY-001 window) including their
      // stored RIR, pain flags and session RPE. The engine converts
      // source-unit weights into the new workout's unit itself, so
      // the judged base is the same one the weekly review cites.
      const recentCompleted = await loadRoutineRecentCompleted(ctx, args.routine);
      const selections = selectProgressionSessions(
        recentCompleted,
        template.map((exercise) => exercise.key),
      );
      const selectionByKey = new Map(selections.map((selection) => [selection.exerciseKey, selection]));
      const prefillConverted = selections.some((selection) => {
        const latest = selection.sessions[0];
        return latest != null && latest.unit !== args.unit;
      });
      const values = template.flatMap((exercise) => {
        const selection = selectionByKey.get(exercise.key);
        const latestSession = selection?.sessions[0];
        // The most recent session's sets, for per-set rep carry-over
        // (reps are never unit-converted).
        const history = latestSession?.sets ?? [];
        const { min: targetMin, max: targetMax } = targetRepRange(exercise.target);
        const advice = selection && selection.sessions.length > 0
          ? evaluateProgression({
              sessions: toEngineSessions(selection),
              targetMin,
              targetMax,
              unit: args.unit,
            })
          : null;

        return Array.from({ length: exercise.sets }, (_, index) => {
          const prior = history.find((set) => set.setNumber === index + 1) ?? history[index] ?? history[history.length - 1];
          let suggestedWeight: number | null = null;
          let suggestedReps: number | null = null;
          if (advice?.decision === "increase") {
            suggestedWeight = advice.suggestedWeight;
            suggestedReps = advice.suggestedReps;
          } else if (advice?.decision === "hold" || advice?.decision === "reduce") {
            suggestedWeight = advice.suggestedWeight;
            suggestedReps = prior ? prior.reps : null;
          }
          // W4.1: the set's name / target / rest come from the
          // build-time snapshot binding (bindSetSnapshot over the
          // template rows as read above), never re-read later.
          const snapshot = snapshotByKey.get(exercise.key);
          return {
            workoutId,
            exerciseKey: exercise.key,
            exerciseName: snapshot?.exerciseName ?? exercise.name,
            setNumber: index + 1,
            targetReps: snapshot?.targetReps ?? exercise.target,
            restSeconds: snapshot?.restSeconds ?? null,
            weight: suggestedWeight,
            reps: suggestedReps,
          };
        });
      });
      await db.insert(schema.workoutSets).values(values);
      // W4.1: stamp the template version onto the (still
      // initializing) workout row — the binding is part of the
      // build, so it lands before the ready flip and is reclaimed
      // with the row if this start fails.
      await db
        .update(schema.workouts)
        .set({ planVersion: templateVersion })
        .where(and(eq(schema.workouts.id, workoutId), eq(schema.workouts.initializing, 1)));

      // W-START-001 full arbitration, run after the prefill sets are
      // in and BEFORE this workout becomes ready. Every iteration
      // re-reads ALL other actives — ready and initializing both
      // count — and re-decides from scratch; no single observation
      // (a vanished row, a takeover DELETE's row count, a lone 30s
      // age) ever licenses flipping this workout ready directly:
      //  - a ready other exists → yield to the earliest one: reclaim
      //    this initializing row (single conditional DELETE: still
      //    initializing, still active — the mirror of
      //    canReclaimInitializingWorkout; no user write can have
      //    landed on it) and return that workout, so concurrent
      //    starts return the SAME usable workout.
      //  - the earliest other is still initializing → the bounded
      //    poll driven by resolveYieldDecision: wait while it works;
      //    past the budget, take it over only if its started_at is
      //    ≥30s old (conditional DELETE + its sets), then
      //    RE-ARBITRATE from a fresh full read — the DELETE may have
      //    matched 0 rows because the other flipped ready first
      //    (the loser of that race yields to the now-ready other on
      //    the next iteration, never flips itself ready too), or
      //    another waiter may now be the earliest candidate
      //    (several waiters on the same stale leftover converge on
      //    ONE survivor). A fresh still-initializing other past the
      //    budget fails this start with a retryable error (the catch
      //    below reclaims this run's initializing row first). A
      //    start NEVER returns a workout that is not ready with its
      //    sets in.
      //  - no other active precedes this one and none is ready →
      //    this insert is the unique candidate: flip it ready with a
      //    single conditional UPDATE whose WHERE also proves,
      //    atomically at flip time, that no other ready active
      //    exists and no earlier initializing active exists. A 0-row
      //    flip means a race was lost between the read and the flip:
      //    re-arbitrate instead of assuming.
      // After a successful flip, re-check that no other ready
      // active exists; on a conflict the earliest ready workout
      // deterministically wins and this start returns it (a
      // response-level yield — an already-visible row is never
      // deleted; only a still-initializing own row may ever be
      // reclaimed).
      let attemptsLeft = YIELD_WAIT_ATTEMPTS;
      for (;;) {
        const otherActiveRows = await db
          .select({
            id: schema.workouts.id,
            initializing: schema.workouts.initializing,
            startedAt: schema.workouts.startedAt,
          })
          .from(schema.workouts)
          .where(and(isNull(schema.workouts.completedAt), ne(schema.workouts.id, workoutId)))
          .orderBy(asc(schema.workouts.id));

        // Yield-ready: a usable active already exists. Reclaim this
        // run's still-initializing row and return that workout.
        const readyOther = otherActiveRows.find((row) => row.initializing === 0) ?? null;
        if (readyOther) {
          const reclaimed = await db
            .delete(schema.workouts)
            .where(
              and(
                eq(schema.workouts.id, workoutId),
                eq(schema.workouts.initializing, 1),
                isNull(schema.workouts.completedAt),
              ),
            )
            .returning({ id: schema.workouts.id });
          if (reclaimed.length > 0) {
            await db.delete(schema.workoutSets).where(eq(schema.workoutSets.workoutId, workoutId));
            const kept = await loadWorkout(ctx, readyOther.id);
            if (!kept) throw new SafeActionError("未能读取进行中的训练");
            ctx.invalidateQueries();
            return { forbidden: false, workout: kept };
          }
          // The conditional DELETE matched nothing: this row is no
          // longer in its initializing state (defensive — under the
          // contract no other action can flip or complete an
          // initializing row). Delete nothing further and return this
          // workout itself, so a visible or completed record is never
          // lost to the single-active yield.
          const own = await loadWorkout(ctx, workoutId);
          if (!own) throw new SafeActionError("未能读取进行中的训练");
          ctx.invalidateQueries();
          return { forbidden: false, workout: own };
        }

        const earliestOther = otherActiveRows[0] ?? null;
        const earliestOtherActiveId = earliestOther?.id ?? null;
        const conflict = resolveStartConflict(earliestOtherActiveId, workoutId);
        if (conflict.action === "yield") {
          const keepId = conflict.keepId;
          const keeper = otherActiveRows.find((row) => row.id === keepId) ?? null;
          const decision = resolveYieldDecision(
            {
              present: keeper != null,
              initializing: keeper != null && keeper.initializing === 1,
              startedAtMs: keeper ? keeper.startedAt.getTime() : null,
            },
            attemptsLeft,
            Date.now(),
          );
          if (decision === "wait") {
            attemptsLeft -= 1;
            await waitMs(YIELD_WAIT_INTERVAL_MS);
            continue;
          }
          if (decision === "takeover") {
            const removedStale = await db
              .delete(schema.workouts)
              .where(
                and(
                  eq(schema.workouts.id, keepId),
                  eq(schema.workouts.initializing, 1),
                  isNull(schema.workouts.completedAt),
                ),
              )
              .returning({ id: schema.workouts.id });
            if (removedStale.length > 0) {
              await db.delete(schema.workoutSets).where(eq(schema.workoutSets.workoutId, keepId));
            }
            // W-START-001 re-arbitration: whether the DELETE removed
            // the stale row or matched 0 rows (the other flipped
            // ready or vanished first), arbitration starts over with
            // a fresh full read and a fresh wait budget — this start
            // flips ready only as the unique surviving candidate of
            // a later iteration.
            attemptsLeft = YIELD_WAIT_ATTEMPTS;
            continue;
          }
          if (decision === "retry") {
            throw new SafeActionError("另一场训练正在初始化，请稍后重试");
          }
          // "proceed-self" / "yield-ready" decided from a snapshot
          // whose row changed state mid-decision: re-arbitrate on a
          // fresh full read rather than acting on the stale one.
          continue;
        }

        // This insert precedes every other active and none is ready:
        // it is the unique candidate. Flip ready with a single
        // conditional UPDATE — the flip lands only while this row is
        // still initializing AND no other ready active exists AND
        // no earlier initializing active exists, atomically.
        const flipped = await db
          .update(schema.workouts)
          .set({ initializing: 0 })
          .where(
            and(
              eq(schema.workouts.id, workoutId),
              eq(schema.workouts.initializing, 1),
              sql`NOT EXISTS (SELECT 1 FROM workouts WHERE workouts.completed_at IS NULL AND workouts.initializing = 0 AND workouts.id <> ${workoutId})`,
              sql`NOT EXISTS (SELECT 1 FROM workouts WHERE workouts.completed_at IS NULL AND workouts.initializing = 1 AND workouts.id < ${workoutId})`,
            ),
          )
          .returning({ id: schema.workouts.id });
        if (flipped.length === 0) {
          // Lost a race between the arbitration read and the flip:
          // never assume — re-arbitrate while budget remains, else
          // fail retryably (the catch reclaims this initializing
          // row, so the retry starts clean).
          if (attemptsLeft > 0) {
            attemptsLeft -= 1;
            await waitMs(YIELD_WAIT_INTERVAL_MS);
            continue;
          }
          throw new SafeActionError("另一场训练正在初始化，请稍后重试");
        }

        // W-START-001 post-flip re-check: no OTHER ready active may
        // exist now. (The guarded flip makes this unreachable in
        // practice; if a conflict is ever observed, the earliest
        // ready workout deterministically wins and this start
        // returns it. Already-visible rows are never deleted here —
        // only a still-initializing own row may be reclaimed, and
        // this one just flipped.)
        const readyConflicts = await db
          .select({ id: schema.workouts.id })
          .from(schema.workouts)
          .where(
            and(
              isNull(schema.workouts.completedAt),
              eq(schema.workouts.initializing, 0),
              ne(schema.workouts.id, workoutId),
            ),
          )
          .orderBy(asc(schema.workouts.id))
          .limit(1);
        const conflictRow = readyConflicts[0] ?? null;
        if (conflictRow && conflictRow.id < workoutId) {
          const kept = await loadWorkout(ctx, conflictRow.id);
          if (!kept) throw new SafeActionError("未能读取进行中的训练");
          ctx.invalidateQueries();
          return { forbidden: false, workout: kept };
        }

        const workout = await loadWorkout(ctx, workoutId);
        if (!workout) throw new SafeActionError("未能读取新训练");
        ctx.invalidateQueries();
        return {
          forbidden: false,
          workout: prefillConverted ? { ...workout, prefill_unit_converted: true } : workout,
        };
      }
      } catch (error) {
        // Unified initialization failure cleanup (see
        // cleanupOwnInitializing): best-effort — a cleanup failure
        // never masks the failure category. A deliberate safe error
        // is preserved; any upstream exception is replaced with the
        // fixed L0.5 message, and the caller can retry cleanly.
        try {
          await cleanupOwnInitializing();
        } catch {
          // The sanitized failure below is the one that matters.
        }
        throw toSafeActionError(error);
      }
    },
  }),

  updateSet: defineAction({
    description: "Save one set's weight, reps, optional RIR, and completion state in the active workout.",
    request: z.object({
      id: z.number().int().positive(),
      weight: z.number().min(0).max(5000).nullable(),
      reps: z.number().int().min(0).max(1000).nullable(),
      // W3.1 (additive, optional): per-set RIR 0–5; null clears it,
      // omitting the field leaves the stored value untouched (older
      // payloads stay valid). Range-checked by validateRir below —
      // an out-of-range or non-integer value fails the save (ok:
      // false, so the row shows its retryable error state) instead
      // of being clamped.
      rir: z.number().nullable().optional(),
      completed: z.boolean(),
    }),
    response: doneResponse,
    async handler(ctx, args): Promise<z.infer<typeof doneResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true };
      }
      if (validateRir(args.rir) !== null) {
        return { ok: false, forbidden: false };
      }
      const db = ctx.db<typeof schema>();
      // W-ACTIVE-001: the active guard lives INSIDE this single UPDATE
      // — the write lands only when the set's owning workout is still
      // active (completed_at IS NULL) at write time, so a
      // completeWorkout that lands between any earlier read and this
      // statement can no longer be overwritten. W-START-001: the
      // guard also requires initializing = 0 — an initializing
      // workout is not a writable target. RETURNING is the verdict:
      // zero rows means the set is missing or its workout is already
      // history (or still initializing), and nothing was written.
      const updatedRows = await db.all(sql`
        UPDATE workout_sets
        SET weight = ${args.weight}, reps = ${args.reps}, completed = ${args.completed ? 1 : 0}, ${args.rir === undefined ? sql`rir = rir` : sql`rir = ${args.rir}`}, updated_at = ${Date.now()}
        WHERE id = ${args.id}
          AND EXISTS (
            SELECT 1 FROM workouts
            WHERE workouts.id = workout_sets.workout_id AND workouts.completed_at IS NULL AND workouts.initializing = 0
          )
        RETURNING id
      `);
      if (updatedRows.length === 0) return { ok: false, forbidden: false };
      ctx.invalidateQueries();
      return { ok: true, forbidden: false };
    },
  }),

  addSet: defineAction({
    description: "Add one extra set for an exercise to the active workout.",
    request: z.object({ workout_id: z.number().int().positive(), exercise_key: z.string().min(1) }),
    response: addSetResponse,
    async handler(ctx, args): Promise<z.infer<typeof addSetResponse>> {
      if (!isOwner(ctx)) {
        return { forbidden: true, set: null };
      }
      const db = ctx.db<typeof schema>();
      // Reading the exercise's previous set (set_number / name /
      // target / carried weight) may happen before the write, but the
      // insert itself carries the active guard (W-ACTIVE-001).
      const rows = await db
        .select()
        .from(schema.workoutSets)
        .where(and(eq(schema.workoutSets.workoutId, args.workout_id), eq(schema.workoutSets.exerciseKey, args.exercise_key)))
        .orderBy(desc(schema.workoutSets.setNumber));
      const previous = rows[0];
      if (!previous) throw new SafeActionError("没有找到这个动作");
      const nowMs = Date.now();
      // INSERT … SELECT: the row is created only when the target
      // workout exists and is still active at insert time, so a
      // completeWorkout that landed after the read above gains no new
      // sets. W-START-001: initializing = 0 is required too — an
      // initializing workout gains no sets. RETURNING is the verdict:
      // zero rows, zero inserted.
      const insertedRows = await db.all(sql`
        INSERT INTO workout_sets (workout_id, exercise_key, exercise_name, set_number, target_reps, weight, reps, completed, created_at, updated_at, rest_seconds)
        SELECT id, ${previous.exerciseKey}, ${previous.exerciseName}, ${previous.setNumber + 1}, ${previous.targetReps}, ${previous.weight}, NULL, 0, ${nowMs}, ${nowMs}, ${previous.restSeconds ?? null}
        FROM workouts
        WHERE id = ${args.workout_id} AND completed_at IS NULL AND initializing = 0
        RETURNING id, workout_id, exercise_key, exercise_name, set_number, target_reps, weight, reps, rir, rest_seconds, completed
      `);
      const row = insertedRows[0] as
        | {
            id: number;
            workout_id: number;
            exercise_key: string;
            exercise_name: string;
            set_number: number;
            target_reps: string;
            weight: number | null;
            reps: number | null;
            rir: number | null;
            rest_seconds: number | null;
            completed: number;
          }
        | undefined;
      if (!row) return { forbidden: false, set: null };
      ctx.invalidateQueries();
      return {
        forbidden: false,
        set: {
          id: row.id,
          workout_id: row.workout_id,
          exercise_key: row.exercise_key,
          exercise_name: row.exercise_name,
          set_number: row.set_number,
          target_reps: row.target_reps,
          weight: row.weight,
          reps: row.reps,
          // W3.1: a freshly added set has no RIR recorded yet.
          rir: row.rir,
          // W4.1: carried from the previous set's own snapshot.
          rest_seconds: row.rest_seconds ?? null,
          completed: row.completed === 1,
        },
      };
    },
  }),

  completeWorkout: defineAction({
    description: "Mark the active workout as completed and close it, optionally storing the session RPE, pain/form flags, and notes from the finish panel.",
    request: z.object({
      workout_id: z.number().int().positive(),
      // W3.1 (additive, all optional): the finish panel's self
      // report. Omitting a field leaves its column untouched (NULL
      // for a fresh completion = skipped); an explicit null clears
      // it. Ranges are enforced by validateSessionFinish — invalid
      // values refuse the completion (ok: false) rather than being
      // clamped, and the client keeps the workout editable.
      session_rpe: z.number().nullable().optional(),
      pain_flags: z.array(z.string()).nullable().optional(),
      session_notes: z.string().nullable().optional(),
    }),
    response: doneResponse,
    async handler(ctx, args): Promise<z.infer<typeof doneResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true };
      }
      if (validateSessionFinish(args) !== null) {
        return { ok: false, forbidden: false };
      }
      const db = ctx.db<typeof schema>();
      // W0.3: complete only a workout that exists and is still active;
      // the affected-row count is the verdict, so an already-completed
      // or missing workout reports ok: false instead of success.
      // W-START-001: an initializing workout cannot be completed.
      const completion: {
        completedAt: Date;
        sessionRpe?: number | null;
        painFlags?: string | null;
        sessionNotes?: string | null;
      } = { completedAt: new Date() };
      if (args.session_rpe !== undefined) completion.sessionRpe = args.session_rpe;
      if (args.pain_flags !== undefined) completion.painFlags = encodePainFlags(args.pain_flags);
      if (args.session_notes !== undefined) completion.sessionNotes = normalizeSessionNotes(args.session_notes);
      const updated = await db
        .update(schema.workouts)
        .set(completion)
        .where(
          and(
            eq(schema.workouts.id, args.workout_id),
            isNull(schema.workouts.completedAt),
            eq(schema.workouts.initializing, 0),
          ),
        )
        .returning({ id: schema.workouts.id });
      if (updated.length === 0) return { ok: false, forbidden: false };
      // ROTATION-001: a completed workout is the queue's completion
      // evidence — record it against the rotation cycle (a no-op
      // in week mode, or when this routine closes no open step).
      const completedRows = await db
        .select({ routine: schema.workouts.routine })
        .from(schema.workouts)
        .where(eq(schema.workouts.id, args.workout_id))
        .limit(1);
      const completedRoutine = completedRows[0]?.routine;
      if (completedRoutine) {
        await recordWorkoutForRotation(ctx, completedRoutine, args.workout_id, completion.completedAt);
      }
      ctx.invalidateQueries();
      return { ok: true, forbidden: false };
    },
  }),

  discardWorkout: defineAction({
    description: "Delete the active workout and all of its sets without recording it in history.",
    request: z.object({ workout_id: z.number().int().positive() }),
    response: doneResponse,
    async handler(ctx, args): Promise<z.infer<typeof doneResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true };
      }
      const db = ctx.db<typeof schema>();
      // W-ACTIVE-001: delete the workout row FIRST, with the active
      // guard inside the single DELETE — RETURNING is the verdict.
      // Only a workout still active at delete time is removed, and
      // only then are its sets deleted. A completed workout (history)
      // or a missing id matches zero rows: ok: false, and no set is
      // ever touched. W-START-001: an initializing workout cannot be
      // discarded either (initializing = 0 required).
      const deletedRows = await db.all(sql`
        DELETE FROM workouts
        WHERE id = ${args.workout_id} AND completed_at IS NULL AND initializing = 0
        RETURNING id
      `);
      if (deletedRows.length === 0) return { ok: false, forbidden: false };
      await db.delete(schema.workoutSets).where(eq(schema.workoutSets.workoutId, args.workout_id));
      ctx.invalidateQueries();
      return { ok: true, forbidden: false };
    },
  }),

  getPlan: defineAction({
    description: "Read the editable training plan: routine templates, the weekly schedule, daily micro-routine items, and any unconfirmed plan conflicts.",
    request: z.object({}),
    response: planResponse,
    async handler(ctx): Promise<z.infer<typeof planResponse>> {
      const empty: z.infer<typeof planResponse> = {
        forbidden: true,
        routines: [],
        schedule: [],
        daily_items: [],
        daily_date: laDateKey(new Date()),
        daily_done: [],
      };
      // Strictly owner-only, unlike getDashboard: the L0.1 sync-channel
      // exception the user accepted covers getDashboard's read for the
      // 健康看板 sync, and the plan surface does not extend it.
      if (!isOwner(ctx)) return empty;
      await ensurePlanSeeded(ctx);
      const db = ctx.db<typeof schema>();
      // W-PLAN-SAFE-001 (version-checked read): the three plan tables
      // are read between two reads of the version token. A save is
      // one atomic batch that also increments the token, so equal
      // bracketing tokens prove no save interleaved and the rows all
      // come from the same saved version. On a mismatch the WHOLE
      // read is retried (bounded — see below).
      //
      // W-PLAN-SAFE-001 P0 tail (exhaustion must fail, never mix):
      // the retry is bounded at PLAN_READ_MAX_ATTEMPTS and exhaustion
      // is an explicit retryable failure (read_error, no plan body) —
      // NEVER a "successful" response assembled from the last raced
      // attempt, whose routines could come from one save and its
      // schedule/daily from another, a combination that was never
      // saved together. The bound stays finite on purpose: an
      // unbounded loop would hide writer starvation behind a hung
      // read instead of surfacing a retryable error.
      let templates: PlanTemplateMap | null = null;
      let scheduleRows: (typeof schema.planSchedule.$inferSelect)[] = [];
      let dailyRows: (typeof schema.planDailyItems.$inferSelect)[] = [];
      let conflicts: z.infer<typeof planConflictResponse>[] = [];
      // W4.1: the template version list rides the same bracket —
      // updatePlan writes the registry row in the same batch that
      // bumps the token, so a bracketed read can never pair one
      // version's rows with another version's registry.
      let versionList: z.infer<typeof planVersionEntryResponse>[] = [];
      let consistent = false;
      for (let attempt = 0; attempt < PLAN_READ_MAX_ATTEMPTS; attempt++) {
        const versionBefore = await readPlanVersion(ctx);
        // W4.1: the attempt's single plan_exercises read feeds both
        // the templates and the version list's live counts.
        const exerciseRows = await db
          .select()
          .from(schema.planExercises)
          .orderBy(asc(schema.planExercises.sortOrder), asc(schema.planExercises.id));
        templates = planTemplatesFromRows(exerciseRows);
        scheduleRows = await db
          .select()
          .from(schema.planSchedule)
          .orderBy(asc(schema.planSchedule.dayIndex));
        versionList = await loadPlanVersionList(ctx, exerciseRows, scheduleRows);
        dailyRows = await db
          .select()
          .from(schema.planDailyItems)
          .orderBy(asc(schema.planDailyItems.sortOrder), asc(schema.planDailyItems.id));
        // W-PLAN-SAFE-001 follow-up: the conflict state is read
        // inside the same version bracket — resolvePlanConflict
        // increments the token in its batch, so a resolution landing
        // mid-read is detected and retried like any other save, and
        // the candidates shown always belong to the same plan
        // version as the routines above. The bracket's version is
        // stamped onto the conflict entries for decision binding.
        conflicts = await loadPlanConflicts(ctx, versionBefore);
        const versionAfter = await readPlanVersion(ctx);
        if (versionBefore === versionAfter) {
          consistent = true;
          break;
        }
      }
      const dateKey = laDateKey(new Date());
      if (!consistent || !templates) {
        // Retry exhaustion: no consistent snapshot was read. Return
        // the typed retryable failure with NO plan body — the client
        // keeps the plan/draft it already shows and offers a retry.
        return {
          forbidden: false,
          routines: [],
          schedule: [],
          daily_items: [],
          daily_date: dateKey,
          daily_done: [],
          read_error: "计划读取时另一窗口正在连续保存，未能读到完整一致的版本；当前显示未改动，请重试",
        };
      }
      const doneRows = await db
        .select()
        .from(schema.dailyCompletions)
        .where(eq(schema.dailyCompletions.dateKey, dateKey));
      const currentTemplateVersion =
        versionList.find((entry) => entry.is_current)?.version ?? scheduleRows[0]?.planVersion ?? 1;
      // W6.1 (additive): planned weekly muscle-group coverage,
      // computed from the SAME bracketed templates + schedule rows
      // returned below — weekly sessions per routine are the count
      // of schedule rows carrying its code (swim / rest rows name
      // no template exercises, so they contribute nothing). The one
      // shared MUSCLE_MAP / MUSCLE_GROUPS (muscle-heatmap.ts) are
      // passed into the pure builder; the plan itself is untouched.
      const weeklySessions: Record<string, number> = {};
      for (const row of scheduleRows) {
        weeklySessions[row.routineCode] = (weeklySessions[row.routineCode] ?? 0) + 1;
      }
      const coverageExercises: PlanCoverageExerciseInput[] = [];
      for (const routine of PLAN_TEMPLATE_KEYS) {
        for (const exercise of templates[routine]) {
          coverageExercises.push({
            routine,
            exerciseKey: exercise.key,
            exerciseName: exercise.name,
            sets: exercise.sets,
          });
        }
      }
      const coverage = buildPlanCoverage({
        exercises: coverageExercises,
        weeklySessions,
        muscleMap: MUSCLE_MAP,
        muscleGroups: MUSCLE_GROUPS,
      });
      // ROTATION-001 (additive): the scheduling mode + queue view.
      // Read after the bracketed plan read; the rotation meta is
      // not part of the template version, so it cannot mix plan
      // versions — it only ever describes the queue itself.
      const rotationData = await loadRotation(ctx);
      const rotationView = buildRotationView(rotationData.sequence, rotationData.state);
      return {
        forbidden: false,
        routines: PLAN_TEMPLATE_KEYS.map((routine) => ({
          routine,
          exercises: templates[routine].map((exercise) => ({
            key: exercise.key,
            name: exercise.name,
            sets: exercise.sets,
            target: exercise.target,
            // W4.1 additive-field convention (same as the conflict
            // fields above): unit / rest_seconds appear ONLY when
            // they differ from the defaults (lb / no per-exercise
            // rest), so a plan that never touched them reads back
            // byte-identical to the pre-W4.1 shape.
            ...(exercise.unit !== "lb" ? { unit: exercise.unit } : {}),
            ...(exercise.rest !== null ? { rest_seconds: exercise.rest } : {}),
          })),
        })),
        schedule: scheduleRows.map((row) => ({
          day_index: row.dayIndex,
          routine_code: row.routineCode,
          note: row.note,
        })),
        daily_items: dailyRows.map((row) => ({ key: row.itemKey, title: row.title, detail: row.detail })),
        daily_date: dateKey,
        daily_done: doneRows.filter((row) => row.done === 1).map((row) => row.itemKey),
        template_version: currentTemplateVersion,
        versions: versionList,
        plan_coverage: {
          muscles: coverage.muscles.map((entry) => ({
            muscle: entry.muscle,
            planned_primary_sets: entry.plannedPrimarySets,
            planned_secondary_sets: entry.plannedSecondarySets,
            planned_total_sets: entry.plannedTotalSets,
            state: entry.state,
            primary_exercises: entry.primaryExercises,
            secondary_exercises: entry.secondaryExercises,
          })),
          unmapped_exercises: coverage.unmappedExercises,
          uncovered_count: coverage.uncoveredCount,
          coverage_version: coverage.coverageVersion,
        },
        // No unconfirmed conflict → both fields omitted, so the
        // response is byte-for-byte the pre-fix shape.
        ...(conflicts.length > 0 ? { conflicts, conflict_count: conflicts.length } : {}),
        schedule_mode: rotationData.mode,
        rotation: {
          sequence: rotationView.steps.map((step) => step.code),
          cycle: rotationView.cycle,
          starts_on: rotationView.startsOn,
          next_code: rotationView.nextCode,
          steps: rotationView.steps.map((step) => ({
            index: step.index,
            code: step.code,
            done: step.done,
            done_date: step.doneDate,
          })),
          cycle_complete: rotationView.cycleComplete,
          last_cycle_completed_on: rotationView.lastCycleCompletedOn,
          version: rotationView.version,
        },
      };
    },
  }),

  updatePlan: defineAction({
    description: "Save edits to the training plan: routine exercise templates, the weekly schedule, and daily micro-routine items.",
    request: z.object({
      routines: z.array(
        z.object({
          routine: z.string(),
          exercises: z.array(
            z.object({
              key: z.string(),
              name: z.string(),
              sets: z.number(),
              target: z.string(),
              // W4.1 (additive, optional): the exercise's unit and
              // default rest (seconds). Omitted = keep the stored
              // value for that exercise (older payloads stay valid);
              // rest_seconds null = clear the per-exercise default.
              unit: unitSchema.optional(),
              rest_seconds: z.number().nullable().optional(),
            }),
          ),
        }),
      ),
      schedule: z.array(
        z.object({ day_index: z.number(), routine_code: z.string(), note: z.string() }),
      ),
      daily_items: z.array(
        z.object({ key: z.string(), title: z.string(), detail: z.string() }),
      ),
    }),
    response: updatePlanResponse,
    async handler(ctx, args): Promise<z.infer<typeof updatePlanResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true, error: null };
      }
      const error = validatePlanInput(args);
      if (error) return { ok: false, forbidden: false, error };
      const db = ctx.db<typeof schema>();
      // W-PLAN-SAFE-001: the full replace of the three plan tables is
      // ONE db.batch — the platform db handle exposes no transaction
      // method (see @hatch/space-sdk's SpaceDb type), and batch is
      // its atomic multi-statement write: the deletes and inserts
      // commit together or not at all, so any failure leaves the
      // previous plan completely intact and a concurrent getPlan only
      // ever reads the whole old plan or the whole new one. Two
      // concurrent saves are two batches; they cannot interleave, so
      // the stored plan is always exactly one of the submitted plans.
      // Daily completions key off item keys, which the editor keeps
      // stable across renames, so history survives a save — and this
      // batch never touches workout or completion rows. The trailing
      // plan_meta inserts keep the seeded marker present even if a
      // save is somehow the first plan write a database ever sees,
      // and increment the internal plan version token in the SAME
      // batch — so the token and the tables can never drift apart,
      // which is what makes getPlan's bracketed version check sound.
      //
      // W4.1 (template versioning): the replace is a VERSION
      // TRANSITION (planVersionTransition in plan-versioning.ts).
      // The batch first clones the pre-edit live rows verbatim into
      // the history tables — the old version stays readable forever
      // and is never written again — then lands the submitted rows
      // stamped with the NEW version number, plus the plan_versions
      // registry row for it. All of it is the same one batch: a
      // failed save archives nothing and creates no version. An
      // exercise whose unit / rest_seconds the payload omits keeps
      // its stored value (matched by routine + key); a brand-new
      // exercise defaults to lb / no per-exercise rest.
      //
      // The pre-edit rows are read as two raw SQL snapshots (the
      // db.all idiom updateSet / addSet already use), NOT through
      // the select-builder path getPlan brackets: a save must never
      // widen the read surface a concurrent bracketed read has to
      // defend, and correctness here comes from the atomic batch
      // below, not from the read — a rival save landing between
      // this read and the batch simply means this transition
      // archives the rows it saw, while the stored plan still ends
      // up exactly one of the submitted plans (batches cannot
      // interleave).
      const rawExercises = (await db.all(sql`
        SELECT id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version
        FROM plan_exercises
        ORDER BY sort_order ASC, id ASC
      `)) as {
        id: number;
        routine: string;
        sort_order: number;
        exercise_key: string;
        exercise_name: string;
        sets: number;
        target_reps: string;
        unit: "lb" | "kg";
        rest_seconds: number | null;
        plan_version: number;
      }[];
      const rawSchedule = (await db.all(sql`
        SELECT id, day_index, routine_code, note, plan_version
        FROM plan_schedule
        ORDER BY day_index ASC
      `)) as {
        id: number;
        day_index: number;
        routine_code: string;
        note: string;
        plan_version: number;
      }[];
      const currentExercises: PlanExerciseVersionRow[] = rawExercises.map((row) => ({
        routine: row.routine,
        sortOrder: row.sort_order,
        exerciseKey: row.exercise_key,
        exerciseName: row.exercise_name,
        sets: row.sets,
        targetReps: row.target_reps,
        unit: row.unit,
        restSeconds: row.rest_seconds ?? null,
        planVersion: row.plan_version,
      }));
      const currentSchedule: PlanScheduleVersionRow[] = rawSchedule.map((row) => ({
        dayIndex: row.day_index,
        routineCode: row.routine_code,
        note: row.note,
        planVersion: row.plan_version,
      }));
      const currentByKey = new Map(
        currentExercises.map((row) => [`${row.routine}\n${row.exerciseKey}`, row]),
      );
      const now = new Date();
      const transition = planVersionTransition({
        currentExercises,
        currentSchedule,
        nextExercises: args.routines.flatMap((entry) =>
          entry.exercises.map((exercise, index) => {
            const stored = currentByKey.get(`${entry.routine}\n${exercise.key}`);
            return {
              routine: entry.routine,
              sortOrder: index,
              exerciseKey: exercise.key,
              exerciseName: exercise.name.trim(),
              sets: exercise.sets,
              targetReps: exercise.target.trim(),
              unit: exercise.unit ?? stored?.unit ?? "lb",
              restSeconds:
                exercise.rest_seconds === undefined
                  ? stored?.restSeconds ?? null
                  : exercise.rest_seconds,
              // Stamped by the transition's clone; the value here is
              // replaced, never read.
              planVersion: 0,
            } satisfies PlanExerciseVersionRow;
          }),
        ),
        nextSchedule: args.schedule.map((entry) => ({
          dayIndex: entry.day_index,
          routineCode: entry.routine_code,
          note: entry.note,
          planVersion: 0,
        })),
        archivedAtMs: now.getTime(),
      });
      const statements: BatchItem<"sqlite">[] = [];
      if (transition.archiveExercises.length > 0) {
        statements.push(
          db.insert(schema.planExerciseHistory).values(
            transition.archiveExercises.map((row, index) => ({
              // The transition preserves input order, so archive
              // row i is raw row i — its live id is the source id.
              sourceId: rawExercises[index]?.id ?? 0,
              routine: row.routine,
              sortOrder: row.sortOrder,
              exerciseKey: row.exerciseKey,
              exerciseName: row.exerciseName,
              sets: row.sets,
              targetReps: row.targetReps,
              unit: row.unit,
              restSeconds: row.restSeconds,
              planVersion: row.planVersion,
              archivedAt: new Date(row.archivedAtMs),
            })),
          ),
        );
      }
      if (transition.archiveSchedule.length > 0) {
        statements.push(
          db.insert(schema.planScheduleHistory).values(
            transition.archiveSchedule.map((row, index) => ({
              sourceId: rawSchedule[index]?.id ?? 0,
              dayIndex: row.dayIndex,
              routineCode: row.routineCode,
              note: row.note,
              planVersion: row.planVersion,
              archivedAt: new Date(row.archivedAtMs),
            })),
          ),
        );
      }
      statements.push(
        db.delete(schema.planExercises),
        db.delete(schema.planSchedule),
        db.delete(schema.planDailyItems),
        db.insert(schema.planExercises).values(
          transition.liveExercises.map((row) => ({
            routine: row.routine,
            sortOrder: row.sortOrder,
            exerciseKey: row.exerciseKey,
            exerciseName: row.exerciseName,
            sets: row.sets,
            targetReps: row.targetReps,
            unit: row.unit,
            restSeconds: row.restSeconds,
            planVersion: row.planVersion,
          })),
        ),
        db.insert(schema.planSchedule).values(
          transition.liveSchedule.map((row) => ({
            dayIndex: row.dayIndex,
            routineCode: row.routineCode,
            note: row.note,
            planVersion: row.planVersion,
          })),
        ),
        db.insert(schema.planDailyItems).values(
          args.daily_items.map((item, index) => ({
            itemKey: item.key,
            title: item.title.trim(),
            detail: item.detail,
            sortOrder: index,
          })),
        ),
        db
          .insert(schema.planVersions)
          .values({ version: transition.version, createdAt: now, note: "" })
          .onConflictDoNothing(),
        db.insert(schema.planMeta).values({ key: PLAN_META_SEEDED_KEY, value: "1" }).onConflictDoNothing(),
        planVersionIncrement(db),
      );
      try {
        await db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
      } catch {
        // The batch rolled back: the old plan is untouched. Report a
        // retryable failure instead of throwing — the editor keeps
        // its local draft and offers 保存计划 again.
        return { ok: false, forbidden: false, error: "保存失败，原计划未改动，请重试" };
      }
      ctx.invalidateQueries();
      return { ok: true, forbidden: false, error: null };
    },
  }),

  // ROTATION-001: switch the scheduling mode (and optionally
  // replace the rotation sequence). The two modes coexist: this
  // writes ONLY the plan_meta rotation keys — the weekly schedule,
  // the templates and the queue state all survive a switch in
  // either direction, so cutting back to 固定周 never deletes the
  // rotation definition or its progress. A sequence replacement
  // keeps the cycle + startsOn and every completed step that still
  // matches (the parse filter in rotation.ts applies it again on
  // every read). First activation initialises the queue: cycle 1
  // starting today.
  updateScheduleMode: defineAction({
    description: "Switch the scheduling mode between the fixed weekly schedule and the rotation queue, optionally replacing the rotation sequence; neither mode's definition or progress is deleted.",
    request: z.object({
      mode: z.enum(["week", "rotation"]),
      rotation_sequence: z.array(z.string()).optional(),
    }),
    response: rotationActionResponse,
    async handler(ctx, args): Promise<z.infer<typeof rotationActionResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true, error: null };
      }
      let sequence: string[] | null = null;
      if (args.rotation_sequence !== undefined) {
        sequence = validateRotationSequence(args.rotation_sequence);
        if (!sequence) {
          return { ok: false, forbidden: false, error: "轮转序列不合法：需要 1–10 节，包含至少一节训练课" };
        }
      }
      const db = ctx.db<typeof schema>();
      const todayKey = laDateKey(new Date());
      const currentSequence = parseRotationSequence(await readPlanMetaValue(ctx, ROTATION_SEQUENCE_KEY));
      const effectiveSequence = sequence ?? currentSequence;
      const storedStateRaw = await readPlanMetaValue(ctx, ROTATION_STATE_KEY);
      // Re-parse against the effective sequence: this both
      // initialises a first activation (fresh cycle from today)
      // and applies the sequence-edit preservation rule.
      const state = parseRotationState(storedStateRaw, effectiveSequence, todayKey);
      const statements: BatchItem<"sqlite">[] = [
        planMetaUpsert(db, SCHEDULE_MODE_KEY, args.mode),
        planMetaUpsert(db, ROTATION_STATE_KEY, JSON.stringify(state)),
      ];
      if (sequence) {
        statements.push(planMetaUpsert(db, ROTATION_SEQUENCE_KEY, JSON.stringify(sequence)));
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true, forbidden: false, error: null };
    },
  }),

  // ROTATION-001: mark the queue head's non-workout step (rest /
  // swim) done for today. Workout steps advance only through
  // completeWorkout — this action refuses them, so a tap can never
  // fabricate a training completion.
  completeRotationStep: defineAction({
    description: "Mark the rotation queue head's rest/swim step as done for today, advancing the queue to the next uncompleted step.",
    request: z.object({}),
    response: rotationActionResponse,
    async handler(ctx): Promise<z.infer<typeof rotationActionResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true, error: null };
      }
      const { mode, sequence, state } = await loadRotation(ctx);
      if (mode !== "rotation") {
        return { ok: false, forbidden: false, error: "当前是固定周模式，轮转未启用" };
      }
      const view = buildRotationView(sequence, state);
      if (view.nextCode == null) {
        return { ok: false, forbidden: false, error: "本轮已全部完成" };
      }
      if (isRotationWorkoutCode(view.nextCode)) {
        return { ok: false, forbidden: false, error: "下一节是训练课，完成训练后会自动推进" };
      }
      const next = recordRotationCompletion({
        sequence,
        state,
        code: view.nextCode,
        dateKey: laDateKey(new Date()),
        workoutId: null,
      });
      if (!next) {
        return { ok: false, forbidden: false, error: "这一节暂时不能标记完成，请刷新后重试" };
      }
      const db = ctx.db<typeof schema>();
      await planMetaUpsert(db, ROTATION_STATE_KEY, JSON.stringify(next));
      ctx.invalidateQueries();
      return { ok: true, forbidden: false, error: null };
    },
  }),

  // W-PLAN-SAFE-001 follow-up (owner confirmation / restore path):
  // the owner picks which candidate copy of an unconfirmed
  // (routine, exercise_key) conflict is authoritative.
  // selected_archive_id null confirms the currently displayed live
  // copy; an archive id restores that preserved copy into
  // plan_exercises under its ORIGINAL row id. Either way the whole
  // group is closed in ONE atomic batch together with the plan
  // version increment: the chosen copy's archive row (when the
  // choice came from the archive) is stamped resolution='selected',
  // every other archive row of the group 'superseded', and all of
  // them record resolution_selected_id (the winning row's id) and
  // resolved_at — the decision itself stays traceable. When an
  // archived copy wins, the displaced live row is first copied into
  // the archive already-resolved, so no candidate is ever lost.
  // Until this action runs, nothing marks any copy as confirmed:
  // getPlan keeps surfacing the conflict on every read.
  //
  // W-PLAN-SAFE-001 P0 tail + rework (bound, atomically claimed
  // decisions): a confirmation is bound to what the owner was
  // actually shown, and the binding is REQUIRED. The client echoes
  // the candidate set it displayed (expected_candidate_ids) and
  // the plan version those candidates belonged to
  // (expected_plan_version). Both fields must arrive with the
  // request — expected_plan_version may be null (the token row did
  // not exist when the conflict was displayed) but the field itself
  // may not be absent; it must otherwise be a non-negative integer
  // decimal string, and expected_candidate_ids a non-empty array of
  // integers. A request missing or malforming either field — an
  // older client above all — is rejected with the typed stale
  // answer BEFORE any database write: it fails safe and can never
  // claim a version it was never shown. A well-formed binding is
  // checked against a fresh read BEFORE anything is written, and a
  // mismatch is the same typed stale failure — the decision is not
  // applied to a plan or candidate set the owner never saw.
  //
  // The binding is then re-verified INSIDE the same atomic batch by
  // its FIRST statement: a conditional claim that stamps the
  // still-unresolved group rows with this decision's marker, only
  // while every unresolved row still carries a NULL
  // resolution_selected_id (i.e. no other decision claimed the
  // group first) AND the plan version token still equals the bound
  // one. The batch's SECOND statement is the version advance,
  // itself guarded on the claim marker (and, for a non-null bound
  // version, on the token still equalling it; for a null bound
  // version it inserts '1' only while the token row is still
  // absent). A save or a rival decision landing between this
  // handler's pre-read and the batch therefore makes the claim
  // stamp ZERO rows — and then every later statement in the batch
  // writes zero rows too, the version advance included: the batch
  // is a no-op, there is NO compensation write afterwards (a
  // cross-transaction −1 was the ABA hazard removed by this
  // rework), and the handler simply re-reads and answers the typed
  // stale / already_resolved verdict. On a landed claim the token
  // advances by exactly 1, atomically with the decision, and the
  // handler judges the outcome from a post-batch re-read of the
  // actual token (never from a statement RETURNING). It never
  // reports success for a version the owner did not see, never
  // overwrites the newer plan, never resets a winner's rows, and
  // never drops a candidate. A repeated submission of the SAME
  // decision (double tap, retried request) is answered from the
  // recorded decision: ok with outcome "already_resolved".
  resolvePlanConflict: defineAction({
    description: "Resolve an archived duplicate plan-exercise conflict by choosing which candidate version stays in the plan.",
    request: z.object({
      routine: z.string().min(1),
      exercise_key: z.string().min(1),
      selected_archive_id: z.number().int().nullable(),
      // Required binding (P0 tail, made mandatory by the P0
      // rework): the displayed candidate ids, in display order —
      // the live candidate's plan_exercises id (when a live
      // candidate was shown) followed by the archived candidates'
      // archive ids — and the plan version token the displayed
      // conflict belonged to (null when the token row did not exist
      // at display time). Both fields must arrive with the request;
      // the schema keeps them optional and the ids unrefined ONLY
      // so a request that omits or malforms them reaches the
      // handler, which answers the typed stale rejection with zero
      // writes instead of a transport-level schema error.
      expected_candidate_ids: z.array(z.number()).optional(),
      expected_plan_version: z.string().nullable().optional(),
    }),
    response: resolvePlanConflictResponse,
    async handler(ctx, args): Promise<z.infer<typeof resolvePlanConflictResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true, error: null };
      }
      const db = ctx.db<typeof schema>();
      const staleError = "计划或候选副本已经变化，你看到的版本已过期；没有确认任何版本，请刷新后按最新候选重新确认";
      // W-PLAN-SAFE-001 P0 rework (required binding): both binding
      // fields MUST arrive with the request. expected_plan_version
      // may be null (the token row did not exist when the conflict
      // was displayed) but the field itself may not be absent; the
      // version must be null or a non-negative integer decimal
      // string, and expected_candidate_ids a non-empty array of
      // integers. Anything else — above all an older client that
      // sends neither field — is rejected here, BEFORE any database
      // write, with the typed stale answer: zero writes, the
      // conflict stays open, the plan untouched. (The isOwner gate
      // above runs first, so forbidden callers still hear only
      // "forbidden".)
      const candidateIdsArg = args.expected_candidate_ids;
      const planVersionArg = args.expected_plan_version;
      if (
        !Array.isArray(candidateIdsArg) ||
        candidateIdsArg.length === 0 ||
        !candidateIdsArg.every((id) => Number.isInteger(id)) ||
        planVersionArg === undefined ||
        (planVersionArg !== null && !/^\d+$/.test(planVersionArg))
      ) {
        return {
          ok: false,
          forbidden: false,
          error: "确认请求缺少有效的候选绑定（候选编号与计划版本为必填，旧版请求无法确认未展示的版本），没有确认任何版本，请刷新后按最新候选重新确认",
          outcome: "stale",
        };
      }
      const groupRows = () =>
        db
          .select()
          .from(schema.planExerciseConflicts)
          .where(
            and(
              eq(schema.planExerciseConflicts.routine, args.routine),
              eq(schema.planExerciseConflicts.exerciseKey, args.exercise_key),
            ),
          )
          .orderBy(asc(schema.planExerciseConflicts.id));
      const liveRowFor = () =>
        db
          .select()
          .from(schema.planExercises)
          .where(
            and(
              eq(schema.planExercises.routine, args.routine),
              eq(schema.planExercises.exerciseKey, args.exercise_key),
            ),
          )
          .orderBy(asc(schema.planExercises.id))
          .limit(1);
      type GroupRow = typeof schema.planExerciseConflicts.$inferSelect;
      type LiveRow = typeof schema.planExercises.$inferSelect;
      const stampOf = (version: string | null, live: LiveRow | undefined, rows: GroupRow[]) =>
        conflictVersionStamp({
          planVersion: version,
          live: live
            ? {
                id: live.id,
                sortOrder: live.sortOrder,
                exerciseName: live.exerciseName,
                sets: live.sets,
                targetReps: live.targetReps,
              }
            : null,
          archived: rows.map((row) => ({
            id: row.id,
            sortOrder: row.sortOrder,
            exerciseName: row.exerciseName,
            sets: row.sets,
            targetReps: row.targetReps,
            archivedAtMs: row.archivedAt ? row.archivedAt.getTime() : null,
          })),
        });
      // Idempotent receipt / closed-group verdict, from the group's
      // recorded decision. The decision's KIND is part of its
      // identity: an archive restore marks the winning row
      // 'selected', while a live confirmation marks every row
      // 'superseded' with the live row's id recorded. A repeat is
      // the SAME decision only when it asks for the same kind and
      // the same winner — confirming "the live copy" after an
      // archive restore is a different request (the live copy is
      // now the restored row, which the original decision picked
      // from the archive) and stays an error, as before.
      const closedGroupVerdict = (
        rows: GroupRow[],
        live: LiveRow | undefined,
      ): z.infer<typeof resolvePlanConflictResponse> | null => {
        if (rows.length === 0 || rows.some((row) => row.resolvedAt === null)) return null;
        const alreadyResolved: z.infer<typeof resolvePlanConflictResponse> = {
          ok: true,
          forbidden: false,
          error: null,
          outcome: "already_resolved",
        };
        const closedError: z.infer<typeof resolvePlanConflictResponse> = {
          ok: false,
          forbidden: false,
          error: "没有找到待确认的冲突，可能已经确认过了",
        };
        const selectedRow = rows.find((row) => row.resolution === "selected");
        if (args.selected_archive_id !== null) {
          return selectedRow && selectedRow.id === args.selected_archive_id
            ? alreadyResolved
            : closedError;
        }
        if (selectedRow) return closedError;
        const winner = rows[0]?.resolutionSelectedId ?? null;
        return winner !== null && live !== undefined && winner === live.id
          ? alreadyResolved
          : closedError;
      };

      const allRows = await groupRows();
      const unresolved = allRows.filter((row) => row.resolvedAt === null);
      const liveRows0 = await liveRowFor();
      const live0 = liveRows0[0];
      if (unresolved.length === 0) {
        const verdict = closedGroupVerdict(allRows, live0);
        if (verdict) return verdict;
        return { ok: false, forbidden: false, error: "没有找到待确认的冲突，可能已经确认过了" };
      }
      if (args.selected_archive_id !== null && !unresolved.some((row) => row.id === args.selected_archive_id)) {
        return { ok: false, forbidden: false, error: "所选的归档副本不存在或已经确认过" };
      }
      if (args.selected_archive_id === null && !live0) {
        return { ok: false, forbidden: false, error: "当前显示的这一份已不在计划中，请从归档副本里选一份恢复" };
      }
      // Display binding (presence and shape already enforced
      // above): the current state must still be what the client was
      // shown — same plan version, same candidate ids in display
      // order. Otherwise this confirmation refers to a version the
      // owner never saw: typed stale, zero writes.
      let boundVersion = await readPlanVersion(ctx);
      {
        const displayedIds = [
          ...(live0 ? [live0.id] : []),
          ...unresolved.map((row) => row.id),
        ];
        const idsMatch =
          candidateIdsArg.length === displayedIds.length &&
          candidateIdsArg.every((id, index) => id === displayedIds[index]);
        if (!idsMatch || planVersionArg !== boundVersion) {
          return { ok: false, forbidden: false, error: staleError, outcome: "stale" };
        }
      }

      // Decision loop (bounded): build the decision batch from a
      // fresh read, claim the group as the batch's first statement,
      // and verify from the batch results + a post-read stamp that
      // the claim actually landed on the state the decision was
      // built from. A lost race retries against the fresh state at
      // most once (identical re-decision → proceed; anything else →
      // typed verdict); a rollback that itself fails throws, so a
      // torn state is never answered as success.
      for (let decisionAttempt = 0; decisionAttempt < 2; decisionAttempt++) {
        const rowsNow = decisionAttempt === 0 ? allRows : await groupRows();
        const unresolvedNow = rowsNow.filter((row) => row.resolvedAt === null);
        const liveRowsNow = decisionAttempt === 0 ? liveRows0 : await liveRowFor();
        const live = liveRowsNow[0];
        if (decisionAttempt > 0) {
          if (unresolvedNow.length === 0) {
            const verdict = closedGroupVerdict(rowsNow, live);
            if (verdict) return verdict;
            return { ok: false, forbidden: false, error: staleError, outcome: "stale" };
          }
          boundVersion = await readPlanVersion(ctx);
          // Re-decide against the fresh state: proceed only if the
          // request still denotes the SAME decision here — the bound
          // version and candidate ids still match what the client
          // was shown, and the requested winner still exists.
          const freshIds = [...(live ? [live.id] : []), ...unresolvedNow.map((row) => row.id)];
          const bindingStillMatches =
            planVersionArg === boundVersion &&
            candidateIdsArg.length === freshIds.length &&
            candidateIdsArg.every((id, index) => id === freshIds[index]);
          const winnerStillExists =
            args.selected_archive_id !== null
              ? unresolvedNow.some((row) => row.id === args.selected_archive_id)
              : live !== undefined;
          if (!bindingStillMatches || !winnerStillExists) {
            return { ok: false, forbidden: false, error: staleError, outcome: "stale" };
          }
        }
        // The decision's own batch increments the token exactly
        // once, so a cleanly landed decision reads back stamped at
        // bound+1 ('1' when the token row did not exist yet). A
        // rival write landing in between moves it further — the
        // post-read stamp comparison below catches both that and a
        // claim that stamped zero rows.
        const expectedPostVersion =
          boundVersion === null ? "1" : String(Number(boundVersion) + 1);
        const now = new Date();
        // The post-decision state a clean landing produces, derived
        // from the pre-decision state: confirming the live copy
        // changes no plan row; restoring an archived copy makes
        // THAT copy the live row and archives the displaced live row
        // (already resolved) alongside the group's rows. (The stamp
        // ignores resolution fields, so the group's own rows stamp
        // identically before and after being closed.)
        const chosenPre =
          args.selected_archive_id === null
            ? undefined
            : unresolvedNow.find((row) => row.id === args.selected_archive_id);
        const expectedPostLive: LiveRow | undefined =
          args.selected_archive_id === null
            ? live
            : chosenPre
              ? {
                  id: chosenPre.id,
                  routine: chosenPre.routine,
                  sortOrder: chosenPre.sortOrder,
                  exerciseKey: chosenPre.exerciseKey,
                  exerciseName: chosenPre.exerciseName,
                  sets: chosenPre.sets,
                  targetReps: chosenPre.targetReps,
                  // W4.1: mirrors the restore INSERT below (unit
                  // inherited from a same-routine sibling or 'lb',
                  // no stored rest on an archived copy, stamped
                  // with the current template version). The stamp
                  // ignores these fields; they keep the derived
                  // post-state row fully shaped.
                  unit: live?.unit ?? "lb",
                  restSeconds: null,
                  planVersion: live?.planVersion ?? 1,
                }
              : undefined;
        const expectedPostArchived: GroupRow[] =
          args.selected_archive_id === null || !live
            ? unresolvedNow
            : [
                ...unresolvedNow,
                {
                  id: live.id,
                  routine: live.routine,
                  sortOrder: live.sortOrder,
                  exerciseKey: live.exerciseKey,
                  exerciseName: live.exerciseName,
                  sets: live.sets,
                  targetReps: live.targetReps,
                  archivedNote: "",
                  archivedAt: now,
                  resolvedAt: now,
                  resolution: "superseded",
                  resolutionSelectedId: chosenPre?.id ?? null,
                },
              ];
        // Rows of the group closed by EARLIER decisions stamp
        // identically on both sides of the comparison.
        const stampExpected = stampOf(expectedPostVersion, expectedPostLive, [
          ...rowsNow.filter((row) => row.resolvedAt !== null),
          ...expectedPostArchived,
        ]);
        // The pre-decision stamp of this attempt, for telling a
        // genuine batch failure (state untouched → retryable) from
        // a race the batch itself rejected (state moved → stale).
        const stampPre = stampOf(boundVersion, live, rowsNow);
        const marker = -(decisionAttempt + 1);
        const statements: BatchItem<"sqlite">[] = [];
        // (1) The atomic claim, FIRST in the batch: stamp every
        // still-unresolved row of the group with this decision's
        // marker, conditioned — evaluated when the statement
        // executes, inside the batch — on the plan version token
        // still equalling the bound version (or still being absent,
        // when the bound version was absent). Any save or rival
        // decision that landed after the pre-read bumped the token,
        // so the claim then stamps ZERO rows and the decision below
        // is rolled back instead of applied to an unseen version.
        const versionGuard =
          boundVersion === null
            ? sql`NOT EXISTS (SELECT 1 FROM plan_meta WHERE key = ${PLAN_META_VERSION_KEY})`
            : sql`EXISTS (SELECT 1 FROM plan_meta WHERE key = ${PLAN_META_VERSION_KEY} AND value = ${boundVersion})`;
        statements.push(
          db
            .update(schema.planExerciseConflicts)
            .set({ resolutionSelectedId: marker })
            .where(
              and(
                eq(schema.planExerciseConflicts.routine, args.routine),
                eq(schema.planExerciseConflicts.exerciseKey, args.exercise_key),
                isNull(schema.planExerciseConflicts.resolvedAt),
                isNull(schema.planExerciseConflicts.resolutionSelectedId),
                versionGuard,
              ),
            )
            .returning({ id: schema.planExerciseConflicts.id }),
        );

        // Every decision statement below is guarded on this claim
        // marker still being present (for updates: on the target row
        // itself carrying the marker; for inserts/deletes: on a
        // marker row existing in the group). When the claim stamped
        // zero rows, each decision statement therefore writes ZERO
        // rows too — a lost race can never apply its decision to a
        // state it did not bind, and never has to be "undone" off
        // another decision's rows.
        const claimExists = () =>
          sql`EXISTS (SELECT 1 FROM plan_exercise_conflicts WHERE routine = ${args.routine} AND exercise_key = ${args.exercise_key} AND resolution_selected_id = ${marker})`;

        // (2) The claim-guarded version advance, in the SAME batch,
        // immediately after the claim: it fires only while this
        // decision's claim marker exists — i.e. only when the claim
        // above actually stamped the still-unresolved rows. With a
        // non-null bound version it additionally requires the token
        // to still equal that version; with a null bound version
        // (no token row at display time) it inserts '1' only while
        // the claim marker exists AND the token row is still
        // absent. A claim that stamped zero rows therefore leaves
        // the version untouched: the whole batch writes zero rows
        // and there is NOTHING to compensate afterwards. On a
        // landed claim the token advances by exactly 1, atomically
        // with the decision statements below.
        if (boundVersion === null) {
          statements.push(
            db.run(sql`
              INSERT INTO plan_meta (key, value)
              SELECT ${PLAN_META_VERSION_KEY}, '1'
              WHERE ${claimExists()}
                AND NOT EXISTS (SELECT 1 FROM plan_meta WHERE key = ${PLAN_META_VERSION_KEY})
            `),
          );
        } else {
          statements.push(
            db.run(sql`
              UPDATE plan_meta
              SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
              WHERE key = ${PLAN_META_VERSION_KEY} AND value = ${boundVersion}
                AND ${claimExists()}
            `),
          );
        }

        if (args.selected_archive_id === null) {
          if (!live) {
            return { ok: false, forbidden: false, error: "当前显示的这一份已不在计划中，请从归档副本里选一份恢复" };
          }
          statements.push(
            db
              .update(schema.planExerciseConflicts)
              .set({ resolvedAt: now, resolution: "superseded", resolutionSelectedId: live.id })
              .where(eq(schema.planExerciseConflicts.resolutionSelectedId, marker)),
          );
        } else {
          const chosen = unresolvedNow.find((row) => row.id === args.selected_archive_id);
          if (!chosen) {
            return { ok: false, forbidden: false, error: "所选的归档副本不存在或已经确认过" };
          }
          if (live) {
            statements.push(
              db.run(sql`
                INSERT INTO plan_exercise_conflicts (id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, archived_note, archived_at, resolved_at, resolution, resolution_selected_id)
                SELECT ${live.id}, ${live.routine}, ${live.sortOrder}, ${live.exerciseKey}, ${live.exerciseName}, ${live.sets}, ${live.targetReps},
                  ${"live plan row displaced by the owner's conflict resolution (an archived copy was selected); archived already resolved"},
                  ${now.getTime()}, ${now.getTime()}, ${"superseded"}, ${chosen.id}
                WHERE ${claimExists()}
              `),
              db
                .delete(schema.planExercises)
                .where(and(eq(schema.planExercises.id, live.id), claimExists())),
            );
          }
          statements.push(
            db.run(sql`
              INSERT INTO plan_exercises (id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
              SELECT ${chosen.id}, ${chosen.routine}, ${chosen.sortOrder}, ${chosen.exerciseKey}, ${chosen.exerciseName}, ${chosen.sets}, ${chosen.targetReps},
                COALESCE((SELECT unit FROM plan_exercises WHERE routine = ${chosen.routine} ORDER BY id LIMIT 1), 'lb'),
                NULL,
                (SELECT COALESCE(MAX(version), 1) FROM plan_versions)
              WHERE ${claimExists()}
            `),
            db
              .update(schema.planExerciseConflicts)
              .set({ resolvedAt: now, resolution: "selected", resolutionSelectedId: chosen.id })
              .where(
                and(
                  eq(schema.planExerciseConflicts.id, chosen.id),
                  eq(schema.planExerciseConflicts.resolutionSelectedId, marker),
                ),
              ),
          );
          const others = unresolvedNow.filter((row) => row.id !== chosen.id);
          if (others.length > 0) {
            statements.push(
              db
                .update(schema.planExerciseConflicts)
                .set({ resolvedAt: now, resolution: "superseded", resolutionSelectedId: chosen.id })
                .where(
                  and(
                    inArray(
                      schema.planExerciseConflicts.id,
                      others.map((row) => row.id),
                    ),
                    eq(schema.planExerciseConflicts.resolutionSelectedId, marker),
                  ),
                ),
            );
          }
        }
        // Every branch above pushes the claim, the claim-guarded
        // version advance and at least one decision statement, so
        // the batch is never empty — the tuple shape db.batch
        // requires is guaranteed at runtime.
        const batchItems = statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]];
        let results: unknown[];
        try {
          results = await db.batch(batchItems);
        } catch {
          // The batch rolled back atomically: nothing of this
          // decision was written. WHY it failed decides the answer:
          // if a rival decision closed the group in the meantime,
          // answer from that recorded decision (already_resolved
          // for an identical repeat, the closed-group error for a
          // different one); if the bound state otherwise moved, the
          // confirmation is stale; only a failure against an
          // untouched state is the plain retryable error.
          const rowsAfter = await groupRows();
          const liveAfter = (await liveRowFor())[0];
          if (rowsAfter.length > 0 && rowsAfter.every((row) => row.resolvedAt !== null)) {
            const verdict = closedGroupVerdict(rowsAfter, liveAfter);
            if (verdict) return verdict;
          }
          const versionAfter = await readPlanVersion(ctx);
          if (stampOf(versionAfter, liveAfter, rowsAfter) !== stampPre) {
            return { ok: false, forbidden: false, error: staleError, outcome: "stale" };
          }
          return { ok: false, forbidden: false, error: "确认失败，冲突与原计划未改动，请重试" };
        }
        const claimRows = results[0] as unknown[];
        const claimCount = Array.isArray(claimRows) ? claimRows.length : 0;
        if (claimCount === 0) {
          // The claim stamped nothing: the bound state had already
          // moved (a save or a rival decision bumped the version
          // token first). Every decision statement AND the version
          // advance were guarded on the claim marker, so this batch
          // wrote ZERO rows — no version change, no decision write,
          // and NO compensation write afterwards (a cross-transaction
          // −1 here was the ABA hazard: a concurrent getPlan could
          // bracket-read the transient +1 as its versionBefore, watch
          // a real save land, and then see the −1 restore the token
          // to versionBefore over the NEW plan). Just loop: the
          // re-read answers the typed verdict (stale /
          // already_resolved / re-decide). Nothing else is touched;
          // in particular a winning decision's rows are never reset
          // by a loser.
          continue;
        }
        // The decision landed. Judge the committed version by
        // re-reading the actual token — never from a statement
        // RETURNING — so the stamp comparison below is against the
        // state the database really holds now.
        const newVersion = await readPlanVersion(ctx);
        const postRows = await groupRows();
        const postLiveRows = await liveRowFor();
        const postLive = postLiveRows[0];
        const committedStamp = stampOf(newVersion, postLive, postRows);
        const claimLanded =
          claimCount === unresolvedNow.length && committedStamp === stampExpected;
        if (claimLanded) {
          ctx.invalidateQueries();
          return { ok: true, forbidden: false, error: null, outcome: "resolved" };
        }
        // The claim landed yet the committed state is not the state
        // this decision derives — an invariant violation that must
        // never be papered over by tearing at rows we no longer
        // understand. Fail loudly instead.
        throw new SafeActionError("计划冲突确认出现不一致状态，已停止以避免误改计划");
        // Loop: re-read and either re-decide identically or answer
        // the typed verdict (stale / already_resolved).
      }
      return { ok: false, forbidden: false, error: staleError, outcome: "stale" };
    },
  }),

  saveBodyMeasurement: defineAction({
    description: "Save the owner's manually recorded body weight and optional circumferences for one date (same-day upsert: one row per date).",
    request: z.object({
      // America/Los_Angeles calendar date (YYYY-MM-DD); omitted
      // means today in that frame. A future date is rejected.
      measured_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      // Body weight is required; its unit follows the workout
      // lb/kg口径 chosen at entry.
      body_weight: z.number().positive().max(1500),
      unit: unitSchema,
      // Circumferences in cm, all optional: omitted / null stays
      // unrecorded (stored NULL), never filled with a guess.
      waist: z.number().positive().max(300).nullable().optional(),
      chest: z.number().positive().max(300).nullable().optional(),
      hips: z.number().positive().max(300).nullable().optional(),
      arm: z.number().positive().max(200).nullable().optional(),
      thigh: z.number().positive().max(200).nullable().optional(),
    }),
    response: saveBodyMeasurementResponse,
    async handler(ctx, args): Promise<z.infer<typeof saveBodyMeasurementResponse>> {
      // Strictly owner-only, like every write in this artifact:
      // the L0.1 sync-channel exception covers getDashboard's read
      // only and is NOT widened by this action.
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true, error: null, measurement: null };
      }
      const todayKey = laDateKey(new Date());
      const measuredAt = args.measured_at ?? todayKey;
      if (measuredAt > todayKey) {
        return { ok: false, forbidden: false, error: "日期不能晚于今天", measurement: null };
      }
      const db = ctx.db<typeof schema>();
      const values = {
        bodyWeight: args.body_weight,
        weightUnit: args.unit,
        waist: args.waist ?? null,
        chest: args.chest ?? null,
        hips: args.hips ?? null,
        arm: args.arm ?? null,
        thigh: args.thigh ?? null,
      };
      // Same-day upsert: one row per date. Saving a date overwrites
      // that date's row only; every other date's row is untouched.
      const existing = await db
        .select({ id: schema.bodyMeasurements.id })
        .from(schema.bodyMeasurements)
        .where(eq(schema.bodyMeasurements.measuredAt, measuredAt))
        .limit(1);
      const existingId = existing[0]?.id;
      if (existingId) {
        await db
          .update(schema.bodyMeasurements)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(schema.bodyMeasurements.id, existingId));
      } else {
        await db.insert(schema.bodyMeasurements).values({ measuredAt, ...values });
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        forbidden: false,
        error: null,
        measurement: {
          measured_at: measuredAt,
          body_weight: values.bodyWeight,
          unit: values.weightUnit,
          waist: values.waist,
          chest: values.chest,
          hips: values.hips,
          arm: values.arm,
          thigh: values.thigh,
        },
      };
    },
  }),

  toggleDailyItem: defineAction({
    description: "Set one daily posture micro-routine item's completion state for a given date.",
    request: z.object({
      date_key: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      item_key: z.string().min(1),
      done: z.boolean(),
    }),
    response: doneResponse,
    async handler(ctx, args): Promise<z.infer<typeof doneResponse>> {
      if (!isOwner(ctx)) {
        return { ok: false, forbidden: true };
      }
      const db = ctx.db<typeof schema>();
      // Upsert the one (date, item) row. The checklist is purely
      // informational — nothing here touches workout state.
      const existing = await db
        .select({ id: schema.dailyCompletions.id })
        .from(schema.dailyCompletions)
        .where(
          and(
            eq(schema.dailyCompletions.dateKey, args.date_key),
            eq(schema.dailyCompletions.itemKey, args.item_key),
          ),
        )
        .limit(1);
      const existingId = existing[0]?.id;
      if (existingId) {
        await db
          .update(schema.dailyCompletions)
          .set({ done: args.done ? 1 : 0, updatedAt: new Date() })
          .where(eq(schema.dailyCompletions.id, existingId));
      } else {
        await db.insert(schema.dailyCompletions).values({
          dateKey: args.date_key,
          itemKey: args.item_key,
          done: args.done ? 1 : 0,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, forbidden: false };
    },
  }),
} satisfies ActionsModule;
