// Rotation scheduling (2026-12-07, owner-approved borrowing from
// openGym's rotation.js + queue.js queue model — see DATA-PLAN.md).
// Pure and import-free, in the same style as the other server
// modules, so validation scripts can evaluate this file verbatim.
//
// Model:
//   - The ROTATION is the definition: an ordered sequence of step
//     codes. A step code is a workout routine key ("push", "pull",
//     "legs", "home_posture") or a non-workout literal
//     ("rest" / "swim"). The owner's sequence is
//     推 → 拉 → 腿 → rest → 游泳, stored as
//     ["push", "pull", "legs", "rest", "swim"] — the swim step is
//     a non-workout step completed by the owner's explicit tap,
//     exactly like rest.
//     (2026-12-09, owner: 「把肩融进已有的吧，只做三分化训练」 —
//     the standalone shoulder day was merged into push/pull by
//     migration 0016 and retired as a routine; the old 游+肩 step
//     became the standalone swim step above. "shoulder" is no
//     longer a valid step code, so a stored sequence still naming
//     it fails validation and falls back to the default sequence;
//     migration 0016 also rewrites the stored default sequence.)
//   - The QUEUE STATE is the running cycle: which cycle number it
//     is, the LA calendar date it started on (startsOn), and the
//     steps already completed in it. The next session is the FIRST
//     uncompleted step — it is never bound to a weekday.
//   - A missed day changes nothing: no step expires, is skipped or
//     is penalised; the uncompleted step stays at the head of the
//     queue and simply carries over.
//   - Completing a workout records the FIRST uncompleted step with
//     the same code (so an out-of-order session still counts for
//     its own step, and the head stays whatever is unfinished).
//     Non-workout steps (rest / swim) are recorded by an explicit
//     owner tap, and only at the head of the queue.
//   - When the last step of a cycle completes, the next cycle
//     starts on the NEXT LA calendar day after the closing
//     completion (startsOn = closing date + 1) so one day's work
//     can never be counted in two cycles. Work completed before a
//     cycle's startsOn never counts toward that cycle.
//   - Editing the plan (templates / weekly schedule) never touches
//     this state. Editing the sequence itself keeps the cycle and
//     startsOn, and keeps every completed step whose position and
//     code still match the new sequence.

export const ROTATION_VERSION = 1;

export const ROTATION_WORKOUT_CODES = [
  "push",
  "pull",
  "legs",
  "home_posture",
] as const;
export const ROTATION_NON_WORKOUT_CODES = ["rest", "swim"] as const;
export const ROTATION_STEP_CODES: readonly string[] = [
  ...ROTATION_WORKOUT_CODES,
  ...ROTATION_NON_WORKOUT_CODES,
];

export const DEFAULT_ROTATION_SEQUENCE: string[] = [
  "push",
  "pull",
  "legs",
  "rest",
  "swim",
];

export type RotationStepCompletion = {
  index: number;
  code: string;
  dateKey: string;
  workoutId: number | null;
};

export type RotationState = {
  cycle: number;
  startsOn: string;
  completed: RotationStepCompletion[];
  // LA date the previous cycle was closed on, or null when no
  // cycle has closed yet. Lets the UI say "上一轮今天完成" on the
  // closing day itself.
  lastCycleCompletedOn: string | null;
};

export type RotationStepView = {
  index: number;
  code: string;
  done: boolean;
  doneDate: string | null;
};

export type RotationView = {
  cycle: number;
  startsOn: string;
  steps: RotationStepView[];
  // Index / code of the first uncompleted step, or null when every
  // step is done (a stored state that has not rolled over yet).
  nextIndex: number | null;
  nextCode: string | null;
  cycleComplete: boolean;
  lastCycleCompletedOn: string | null;
  version: number;
};

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isRotationStepCode(code: unknown): code is string {
  return typeof code === "string" && ROTATION_STEP_CODES.includes(code);
}

export function isRotationWorkoutCode(code: string): boolean {
  return (ROTATION_WORKOUT_CODES as readonly string[]).includes(code);
}

// Validate a submitted sequence: 1–10 steps, every code known, and
// at least one workout step (a cycle of only rest/swim could never
// be trained). Returns the cleaned sequence or null.
export function validateRotationSequence(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  if (input.length < 1 || input.length > 10) return null;
  const sequence: string[] = [];
  for (const code of input) {
    if (!isRotationStepCode(code)) return null;
    sequence.push(code);
  }
  if (!sequence.some((code) => isRotationWorkoutCode(code))) return null;
  return sequence;
}

export function parseRotationSequence(raw: string | null): string[] {
  if (!raw) return [...DEFAULT_ROTATION_SEQUENCE];
  try {
    const parsed: unknown = JSON.parse(raw);
    return validateRotationSequence(parsed) ?? [...DEFAULT_ROTATION_SEQUENCE];
  } catch {
    return [...DEFAULT_ROTATION_SEQUENCE];
  }
}

export function defaultRotationState(todayKey: string): RotationState {
  return { cycle: 1, startsOn: todayKey, completed: [], lastCycleCompletedOn: null };
}

// Parse a stored state against the sequence it belongs to. Anything
// malformed falls back to a fresh cycle starting today — a corrupt
// queue must never crash a read or invent progress. Completed
// entries survive only while their index still names the same code
// in the sequence (the sequence-edit preservation rule).
export function parseRotationState(
  raw: string | null,
  sequence: string[],
  todayKey: string,
): RotationState {
  if (!raw) return defaultRotationState(todayKey);
  try {
    const parsed = JSON.parse(raw) as Partial<RotationState> | null;
    if (!parsed || typeof parsed !== "object") return defaultRotationState(todayKey);
    const cycle = Number.isInteger(parsed.cycle) && (parsed.cycle as number) >= 1
      ? (parsed.cycle as number)
      : 1;
    const startsOn = typeof parsed.startsOn === "string" && DATE_KEY_PATTERN.test(parsed.startsOn)
      ? parsed.startsOn
      : todayKey;
    const lastCycleCompletedOn =
      typeof parsed.lastCycleCompletedOn === "string" && DATE_KEY_PATTERN.test(parsed.lastCycleCompletedOn)
        ? parsed.lastCycleCompletedOn
        : null;
    const completed: RotationStepCompletion[] = [];
    if (Array.isArray(parsed.completed)) {
      for (const entry of parsed.completed) {
        if (!entry || typeof entry !== "object") continue;
        const index = (entry as RotationStepCompletion).index;
        const code = (entry as RotationStepCompletion).code;
        const dateKey = (entry as RotationStepCompletion).dateKey;
        if (!Number.isInteger(index) || index < 0 || index >= sequence.length) continue;
        if (sequence[index] !== code) continue;
        if (typeof dateKey !== "string" || !DATE_KEY_PATTERN.test(dateKey)) continue;
        if (completed.some((done) => done.index === index)) continue;
        completed.push({
          index,
          code,
          dateKey,
          workoutId:
            typeof (entry as RotationStepCompletion).workoutId === "number"
              ? (entry as RotationStepCompletion).workoutId
              : null,
        });
      }
    }
    completed.sort((a, b) => a.index - b.index);
    return { cycle, startsOn, completed, lastCycleCompletedOn };
  } catch {
    return defaultRotationState(todayKey);
  }
}

// The LA calendar day after a YYYY-MM-DD date key. Pure calendar
// arithmetic on the key itself (no timezone conversion): the key
// already IS a calendar date.
export function nextDateKey(dateKey: string): string {
  const [y = 1970, m = 1, d = 1] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + 1);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function buildRotationView(sequence: string[], state: RotationState): RotationView {
  const doneByIndex = new Map(state.completed.map((entry) => [entry.index, entry]));
  const steps: RotationStepView[] = sequence.map((code, index) => {
    const done = doneByIndex.get(index);
    return { index, code, done: done != null, doneDate: done?.dateKey ?? null };
  });
  const next = steps.find((step) => !step.done) ?? null;
  return {
    cycle: state.cycle,
    startsOn: state.startsOn,
    steps,
    nextIndex: next?.index ?? null,
    nextCode: next?.code ?? null,
    cycleComplete: next == null && steps.length > 0,
    lastCycleCompletedOn: state.lastCycleCompletedOn,
    version: ROTATION_VERSION,
  };
}

// Record one step completion. `code` is a workout routine (from
// completeWorkout) or a non-workout literal (from the owner's
// explicit tap). Returns the new state, or null when nothing was
// recorded (unknown code, the step was already done, a non-workout
// step was not at the head, or the completion predates the cycle's
// startsOn — work before the cycle opened never counts in it).
// When the completion closes the cycle, the returned state is the
// NEXT cycle: cycle + 1, startsOn = the day after the closing
// date, no completions, lastCycleCompletedOn = the closing date.
export function recordRotationCompletion(input: {
  sequence: string[];
  state: RotationState;
  code: string;
  dateKey: string;
  workoutId: number | null;
}): RotationState | null {
  const { sequence, state, code, dateKey, workoutId } = input;
  if (!isRotationStepCode(code)) return null;
  if (!DATE_KEY_PATTERN.test(dateKey)) return null;
  if (dateKey < state.startsOn) return null;
  const doneIndexes = new Set(state.completed.map((entry) => entry.index));
  let targetIndex = -1;
  for (let index = 0; index < sequence.length; index++) {
    if (sequence[index] !== code || doneIndexes.has(index)) continue;
    // A non-workout step (rest / swim) can only be marked at the
    // head of the queue — the first uncompleted step overall.
    if (!isRotationWorkoutCode(code)) {
      const head = sequence.findIndex((_, i) => !doneIndexes.has(i));
      if (index !== head) return null;
    }
    targetIndex = index;
    break;
  }
  if (targetIndex < 0) return null;
  const completed = [
    ...state.completed,
    { index: targetIndex, code, dateKey, workoutId },
  ].sort((a, b) => a.index - b.index);
  if (completed.length >= sequence.length) {
    return {
      cycle: state.cycle + 1,
      startsOn: nextDateKey(dateKey),
      completed: [],
      lastCycleCompletedOn: dateKey,
    };
  }
  return { ...state, completed };
}
