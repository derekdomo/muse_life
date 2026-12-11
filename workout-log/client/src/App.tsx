import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

// Schema-derived input limits (platform v29): every input below that
// feeds a request field the action schema limits spreads its FIELDS
// entry, so the page and the server can never disagree on min/max.
const FIELDS = actionFields<typeof Actions>();
import { EXERCISE_DEMOS, ExerciseDemoView, type ExerciseDemo } from "./ExerciseDemo";
import { MuscleDiagramView } from "./MuscleDiagram";
import {
  BAR_WEIGHT_PRESETS,
  DEFAULT_BAR_WEIGHT,
  PLATE_LIBRARY,
  WARMUP_PRESETS,
  calcPlateCombo,
  formatPlateWeight,
  formatPlatesPerSide,
  generateWarmupSets,
} from "./plate-warmup";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Workout = NonNullable<Dashboard["active_workout"]>;
type WorkoutSet = Workout["sets"][number];
type Routine = Workout["routine"];
type Unit = Workout["unit"];
type WeekSummary = Dashboard["week_summaries"][number];

// --- L2.4: six distinct data states (presentation only) ---
// Loading / empty / forbidden / partial / error / stale never share
// one vague message: each carries its own symbol AND Chinese text
// label (meaning never rides on colour alone — the owner is
// colour-weak), and the copy after the label names the concrete
// surface, what is missing or failed, and the next step. The phase
// helpers below are the single decision point for the two read
// paths that can be in several of these states, so a pending read
// can never flash a fake empty state and a forbidden answer can
// never pose as a load failure. Stale exists only where the code
// already has a freshness rule (the readiness advice's data date,
// L1.5); surfaces without a threshold show their existing dates and
// claim no freshness verdict.
export type DataStateKind = "loading" | "empty" | "forbidden" | "partial" | "error" | "stale";

export function dataStateMeta(kind: DataStateKind): { symbol: string; label: string } {
  if (kind === "loading") return { symbol: "⟳", label: "加载中" };
  if (kind === "empty") return { symbol: "○", label: "暂无记录" };
  if (kind === "forbidden") return { symbol: "⊘", label: "无权限" };
  if (kind === "partial") return { symbol: "◐", label: "部分数据" };
  if (kind === "error") return { symbol: "✕", label: "读取失败" };
  return { symbol: "⚠", label: "已过期" };
}

function StateNote({ kind, children }: { kind: DataStateKind; children: ReactNode }) {
  const meta = dataStateMeta(kind);
  return (
    <p className={`state-note state-note-${kind}`} role={kind === "error" || kind === "forbidden" ? "alert" : "status"}>
      <span className="state-note-tag">{meta.symbol} {meta.label}</span>
      {children}
    </p>
  );
}

// getDashboard: pending is loading (never a fake empty); a forbidden
// answer is its own state even though its payload is empty; an error
// with data already in hand stays "ready" so the screen keeps showing
// the last good data under an explicit error banner, instead of
// blanking the whole app.
export function dashboardReadPhase(input: { isPending: boolean; isError: boolean; hasData: boolean; forbidden: boolean }) {
  const phase: "loading" | "error" | "forbidden" | "ready" = input.isPending
    ? "loading"
    : !input.hasData
      ? "error"
      : input.forbidden
        ? "forbidden"
        : "ready";
  return phase;
}

// getPlan: same separation, plus the existing last-good-plan rule —
// a failed re-read with a plan in hand is error_with_plan (the plan
// stays visible, labelled unverified), never a blank or an empty.
export function planReadPhase(input: { isPending: boolean; forbidden: boolean; readFailed: boolean; hasPlan: boolean }) {
  const phase: "loading" | "forbidden" | "error" | "error_with_plan" | "ready" = input.forbidden
    ? "forbidden"
    : input.isPending && !input.hasPlan
      ? "loading"
      : input.readFailed
        ? input.hasPlan
          ? "error_with_plan"
          : "error"
        : input.hasPlan
          ? "ready"
          : "loading";
  return phase;
}

const ROUTINE_META: Record<Routine, { label: string; title: string; day: string; count: string; warmup: string }> = {
  push: {
    label: "推",
    title: "推日",
    day: "周二",
    count: "11 个动作 · 43 组",
    warmup: "单车 5 分钟 · 开书式胸椎旋转每侧 6 次 · 墙面滑墙 10 次 · 门框胸小肌动态拉伸每侧 20 秒×2 · 弹力带绕肩 15 次 · 手臂绕环前后各 15 次 · 外旋推举 2 组 · 侧平举双旋转位激活各 2 组轻重量 · 空杆卧推 2×12",
  },
  pull: {
    label: "拉",
    title: "拉日",
    day: "周四",
    count: "6 个动作 · 25 组",
    warmup: "划船机 5 分钟 · 泡沫轴胸椎伸展 8 次 · 弹力带肩外旋 12 次 · 过头上举 8 次 · 半跪髋屈肌拉伸每侧 30 秒×2 · 死悬垂 30 秒×2 · 弹力带直臂下拉 15 次 · 轻重量高位下拉 2×12",
  },
  legs: {
    label: "腿",
    title: "腿日",
    day: "周日",
    count: "6 个动作 · 18 组",
    warmup: "单车 5 分钟 · 靠墙膝触墙踝泵每侧 10 次（脚跟不离地） · 90/90 髋旋转 8 次 · 半跪髋屈肌拉伸每侧 30 秒×2 · 自重深蹲 15 次 · 前后腿摆动各 15 次 · 臀桥 15 次 · 空杆深蹲 2×10",
  },
  shoulder: {
    label: "肩",
    title: "肩日 · 游+肩",
    day: "轮转第 5 节",
    count: "5 个动作 · 20 组",
    warmup: "开书式胸椎旋转每侧 6 次 · 墙面滑墙 10 次 · 颈伸肌撑起 2 组 · 肩胛上顶 2 组 · 外旋推举 2 组 · 侧平举双旋转位激活各 2 组轻重量",
  },
  home_posture: {
    label: "在家 A",
    title: "在家 A · 体态",
    day: "周一 · 周五",
    count: "4 个动作 · 9 组",
    warmup: "颈部左右轻转各 5 次 · 肩部绕环前后各 10 次 · 猫牛式 8 次",
  },
  home_snowboard: {
    label: "在家 B",
    title: "在家 B · 单板",
    day: "周三",
    count: "8 个动作 · 20 组",
    warmup: "原地慢跑 2 分钟 · 踝关节绕环各 10 次 · 自重深蹲 12 次 · 单腿站立各 20 秒",
  },
};

// --- W-TRAIN-FLOW-001: guided flow helpers (pure) ---
// The default warmup is the routine's existing ROUTINE_META warmup
// text, structured into sequential steps — the movements, durations
// and set/rep counts are the original text split on "·", unchanged.
// Warmup steps are preparation only: they are never workout sets and
// never enter the formal set count.
// 2026-12-07 (owner-approved flexibility warmups): push / pull / legs
// each gained the owner-approved mobility set, inserted after the
// general warm-up (bike / rower) and before the specific ramp-up
// (band work, 空杆 / 轻重量): push — 开书式胸椎旋转 · 墙面滑墙 ·
// 门框胸小肌动态拉伸； pull — 泡沫轴胸椎伸展 · 弹力带肩外旋 ·
// 过头上举 · 半跪髋屈肌拉伸； legs — 靠墙膝触墙踝泵 · 90/90
// 髋旋转 · 半跪髋屈肌拉伸. Home routines are unchanged.
export function warmupStepsFor(routine: Routine): string[] {
  return ROUTINE_META[routine].warmup
    .split("·")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

// W-TRAIN-FLOW-001: implement kinds for the guided card. Only
// barbell movements ever show a plate combination; dumbbells are
// labelled as a per-dumbbell weight; machine / cable / bodyweight /
// timed movements never get barbell plate math.
export const BARBELL_EXERCISE_KEYS: ReadonlySet<string> = new Set([
  "barbell-bench",
  "overhead-press",
  "back-squat",
  "romanian-deadlift",
]);
export const DUMBBELL_EXERCISE_KEYS: ReadonlySet<string> = new Set([
  "incline-dumbbell-press",
  "lateral-raise",
  "bulgarian-split-squat",
]);
// Movements the guides perform one side at a time; the guided card
// says so in words instead of assuming a bilateral set.
export const PER_SIDE_EXERCISE_KEYS: ReadonlySet<string> = new Set([
  "bulgarian-split-squat",
  "home-bulgarian-split-squat",
  "bench-step-up",
  "single-leg-balance",
  "side-external-rotation",
  "side-plank",
]);

export function isTimedTarget(target: string): boolean {
  return target.includes("秒");
}

// The weekly review's "完整一轮" still means the three gym sessions;
// the home routines are tracked in history but never gate the review.
const GYM_ROUTINES: Routine[] = ["push", "pull", "legs"];
// W-HOMEB-RETIRE-001 (2026-12-07): Home B (home_snowboard) is
// retired from this app — snowboard off-snow training lives in the
// ski-training app now. It is gone from the routine picker, the
// schedule labels and the plan; ROUTINE_META keeps its entry only
// so a stored workout of that routine (none was ever recorded)
// would still render its label in history.
// W-SHOULDER-MERGE-001 (2026-12-09): the standalone shoulder day
// is retired the same way — its exercises moved into push/pull
// (migration 0016), so it leaves the picker, the schedule labels
// and the rotation step labels; ROUTINE_META keeps its entry only
// so a stored shoulder workout would still render in history.
const ALL_ROUTINES: Routine[] = ["push", "pull", "legs", "home_posture"];
const SCHEDULE_DAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const SCHEDULE_CODE_LABELS: Record<string, string> = {
  push: "健身房 · 推",
  pull: "健身房 · 拉",
  legs: "健身房 · 腿",
  home_posture: "在家 A · 体态",
  swim: "游泳 / 休息",
  rest: "休息",
};

type Plan = ApiResponse<typeof api, "getPlan">;
// ROTATION-001 (additive): the rotation queue view on getPlan —
// present on every successful read in either scheduling mode.
type RotationData = NonNullable<Plan["rotation"]>;
const ROTATION_STEP_LABELS: Record<string, string> = {
  push: "推日",
  pull: "拉日",
  legs: "腿日",
  home_posture: "在家 A · 体态",
  rest: "休息",
  swim: "游泳",
};
export function rotationStepLabel(code: string): string {
  return ROTATION_STEP_LABELS[code] ?? code;
}
type PlanRoutineEntry = Plan["routines"][number];
// W4.1: the editor draft always carries unit + rest_seconds
// explicitly (the getPlan response omits them at their defaults —
// lb / no per-exercise rest — so the draft normalizes absence to
// the default it stands for).
type PlanExerciseDraft = {
  key: string;
  name: string;
  sets: number;
  target: string;
  unit: Unit;
  rest_seconds: number | null;
};
type PlanDraftRoutine = { routine: Routine; exercises: PlanExerciseDraft[] };

// W2.2 scroll restore (client presentation only; no server writes):
// each top-level view saves its window.scrollY under its own view
// key — "start" for the start screen and "active-<workoutId>" for
// a workout in progress — and restores it when the user comes back
// to that same view (switching back from the other view, reopening
// after the guide dialog, or a reload). Positions live in an
// in-memory map first (always available for in-session view
// switches) and are mirrored to sessionStorage under the
// "space6-scroll:" prefix so a reload can restore them too; storage
// access is fully guarded because a sandboxed frame may deny it,
// and the in-memory copy keeps the in-session flows working even
// then. A view with no saved entry starts at the top, so beginning
// a new workout always lands at the top; finishing or discarding a
// workout clears BOTH keys (see runComplete / the discard mutation),
// so returning to the start screen after a workout also starts at
// the top instead of resurrecting the pre-workout scroll position.
// Because the key carries the workout id, one workout's position
// can never leak into another workout's view.
const SCROLL_KEY_PREFIX = "space6-scroll:";
export const START_VIEW_KEY = "start";
export const activeViewKey = (workoutId: number) => `active-${workoutId}`;
const scrollStorageKey = (viewKey: string) => `${SCROLL_KEY_PREFIX}${viewKey}`;
const memoryViewScroll = new Map<string, number>();

export function saveViewScroll(viewKey: string, scrollY: number): void {
  const value = Math.max(0, Math.round(scrollY));
  memoryViewScroll.set(viewKey, value);
  try {
    window.sessionStorage.setItem(scrollStorageKey(viewKey), String(value));
  } catch {
    // sessionStorage can be unavailable (sandboxed frame, private
    // mode, quota); the in-memory copy above still covers
    // in-session view switches, and restore is never a blocker.
  }
}

export function readViewScroll(viewKey: string): number | null {
  const remembered = memoryViewScroll.get(viewKey);
  if (remembered != null) return remembered;
  try {
    const raw = window.sessionStorage.getItem(scrollStorageKey(viewKey));
    if (raw == null) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return null;
    memoryViewScroll.set(viewKey, value);
    return value;
  } catch {
    return null;
  }
}

export function clearViewScroll(viewKey: string): void {
  memoryViewScroll.delete(viewKey);
  try {
    window.sessionStorage.removeItem(scrollStorageKey(viewKey));
  } catch {
    // Same tolerance as saveViewScroll.
  }
}

// --- Start-screen tabs (2026-12-07 UI restructure) ---
// The start screen is four tabs instead of one long scroll: 今日
// (today's plan + daily checklist), 训练 (pick another training day
// + this week's schedule/sessions), 历史 (last week's review,
// history, trends, muscle heatmap), 计划 (plan coverage + the plan
// editor). Each tab keeps its OWN scroll position under its own
// view key, so switching tabs never lands mid-page on another tab;
// finishing or discarding a workout clears every tab's position
// (plus the legacy bare "start" key) so the return starts at the
// top of 今日.
export const START_TABS = ["today", "train", "history", "plan"] as const;
export type StartTab = (typeof START_TABS)[number];
export const startTabViewKey = (tab: StartTab): string => `${START_VIEW_KEY}-${tab}`;
export const START_TAB_LABELS: Record<StartTab, string> = {
  today: "今日",
  train: "训练",
  history: "历史",
  plan: "计划",
};

export function clearStartTabScrolls(): void {
  for (const tab of START_TABS) clearViewScroll(startTabViewKey(tab));
}

// Restores a saved position, retrying briefly because the view's
// content (plan data, history) can keep growing the page after
// mount; a user scroll gesture cancels the retry so the restore
// never fights the user for the scrollbar.
function restoreScrollPosition(target: number): () => void {
  let cancelled = false;
  let timer = 0;
  const cancel = () => {
    cancelled = true;
    window.clearTimeout(timer);
    window.removeEventListener("wheel", cancel);
    window.removeEventListener("touchmove", cancel);
  };
  const attempt = (triesLeft: number) => {
    if (cancelled) return;
    window.scrollTo(0, target);
    if (Math.abs(window.scrollY - target) <= 1 || triesLeft <= 0) {
      cancel();
      return;
    }
    timer = window.setTimeout(() => attempt(triesLeft - 1), 120);
  };
  window.addEventListener("wheel", cancel, { passive: true });
  window.addEventListener("touchmove", cancel, { passive: true });
  attempt(12);
  return cancel;
}

// Mount hook for one top-level view: restores the saved position
// for viewKey (or starts at the top when there is none), then keeps
// the saved position current on scroll, on page hide, and on
// unmount (the view switching away).
export function useViewScrollRestore(viewKey: string): void {
  useEffect(() => {
    const saved = readViewScroll(viewKey);
    const cancelRestore = saved != null && saved > 0
      ? restoreScrollPosition(saved)
      : (window.scrollTo(0, 0), null);
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        saveViewScroll(viewKey, window.scrollY);
      });
    };
    const onPageHide = () => saveViewScroll(viewKey, window.scrollY);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelRestore?.();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onPageHide);
      if (raf) window.cancelAnimationFrame(raf);
      saveViewScroll(viewKey, window.scrollY);
    };
  }, [viewKey]);
}

type ExerciseGuide = {
  title: string;
  focus: string;
  setup: string;
  cues: string[];
  mistakes: string[];
  // Optional: only guides with a verified public demonstration carry
  // a video link; newer exercises ship cues without one rather than
  // linking an unchecked video.
  video?: string;
  source?: string;
  // Looping in-dialog demonstration: a start/end pair — either a
  // verified open-license real photo pair or stills from a cleanly
  // licensed real demonstration video, each checked frame by frame
  // against the guide's cues (see DATA-PLAN.md). A guide whose
  // movement has no verified pair ships text cues only rather than
  // a wrong demo.
  demo?: ExerciseDemo;
};

const EXERCISE_GUIDES: Record<string, ExerciseGuide> = {
  "barbell-bench": {
    title: "杠铃卧推",
    focus: "胸大肌 · 肱三头肌 · 三角肌前束",
    setup: "眼睛在杠铃正下方，脚掌踩稳；肩胛骨向后、向下固定，手腕叠在前臂上。",
    cues: ["下放到中下胸，前臂保持接近垂直", "脚持续压地，臀部和上背贴住凳面", "动作全程让肩膀远离耳朵"],
    mistakes: ["肘部横向张到 90°", "杠铃在胸口反弹", "手腕向后折、肩胛失去固定"],
    video: "https://www.youtube.com/watch?v=CjHIKDQ4RQo",
    source: "PureGym 教练示范",
    demo: EXERCISE_DEMOS["barbell-bench"],
  },
  "overhead-press": {
    title: "站姿推举",
    focus: "三角肌 · 肱三头肌 · 上背稳定肌群",
    setup: "双脚与肩同宽，核心和臀部收紧；杠铃置于上胸，手腕在肘部正上方。",
    cues: ["杠铃贴近脸部直线上推", "杠铃过头后让头部回到双臂之间", "肋骨收住，不用后仰借力"],
    mistakes: ["腰椎过度反弓", "杠铃绕出很大的弧线", "用腿蹬起变成借力推举"],
    video: "https://www.youtube.com/watch?v=EK511FpyDEg",
    source: "站姿杠铃推举示范",
    demo: EXERCISE_DEMOS["overhead-press"],
  },
  "incline-dumbbell-press": {
    title: "上斜哑铃卧推",
    focus: "上胸 · 三角肌前束 · 肱三头肌",
    setup: "凳背调至约 30–45°，脚踩稳；哑铃由大腿送到肩侧，肩胛向后下方固定。",
    cues: ["肘部略收，哑铃向上且微微内收", "下放到肩膀略下方并保持控制", "头、上背和臀部留在凳面"],
    mistakes: ["凳背太陡变成肩推", "底部肩膀向前卷", "两只哑铃在顶部撞击"],
    video: "https://www.youtube.com/watch?v=oZVCBM9f8Eo",
    source: "PureGym 教练示范",
    demo: EXERCISE_DEMOS["incline-dumbbell-press"],
  },
  dips: {
    title: "双杠臂屈伸",
    focus: "胸大肌 · 肱三头肌 · 三角肌前束",
    setup: "双手握住平行杠，肩膀主动下沉；躯干略前倾，核心收紧。",
    cues: ["控制下放到肩膀舒适的深度", "肘部向后走，不让肩膀耸起", "向下压杠并稳定推回顶部"],
    mistakes: ["追求过深导致肩前侧不适", "下放时肩膀耸向耳朵", "摆腿或反弹借力"],
    video: "https://www.youtube.com/watch?v=2HYAeF6o7Bc",
    source: "PureGym 教练示范",
    demo: EXERCISE_DEMOS.dips,
  },
  "lateral-raise": {
    title: "哑铃侧平举",
    focus: "三角肌中束",
    setup: "站稳并轻微屈肘，哑铃位于身体两侧略靠前；核心保持稳定。",
    cues: ["由肘部带动向侧上方抬起", "抬到肩高附近即可", "慢速下放，肩膀始终远离耳朵"],
    mistakes: ["重量过大导致摆动", "耸肩让斜方肌代偿", "手臂抬得明显高于肩膀"],
    video: "https://www.youtube.com/watch?v=z-kOn7flIZg",
    source: "PureGym 教练示范",
    demo: EXERCISE_DEMOS["lateral-raise"],
  },
  "wide-lat-pulldown": {
    title: "高位下拉 · 宽握",
    focus: "背阔肌 · 大圆肌 · 肱二头肌",
    setup: "大腿垫压稳，握距略宽于肩；胸口抬起，躯干只需轻微后倾。",
    cues: ["先让肩膀下沉，再把肘部拉向身体两侧", "横杆落向上胸，不拉到颈后", "回程完全伸展但不丢掉控制"],
    mistakes: ["大幅后仰把动作变成划船", "用手臂猛拽或借惯性", "握得过宽导致动作幅度太短"],
    video: "https://www.youtube.com/shorts/UAlGHwshYBM",
    source: "高位下拉真人示范",
    demo: EXERCISE_DEMOS["wide-lat-pulldown"],
  },
  "close-lat-pulldown": {
    title: "高位下拉 · 窄握/反握",
    focus: "背阔肌下部 · 肱二头肌",
    setup: "反握时双手约肩宽，肘部位于手腕下方；胸口抬起、肩膀下沉。",
    cues: ["肘部贴近躯干向下拉", "横杆落向上胸", "顶部让背阔肌充分伸展"],
    mistakes: ["手腕折叠或握距过窄", "身体后仰过多", "只用肱二头肌屈肘"],
    video: "https://www.youtube.com/watch?v=UkgDc61gRcM",
    source: "反握高位下拉示范",
    demo: EXERCISE_DEMOS["close-lat-pulldown"],
  },
  "close-seated-row": {
    title: "坐姿划船 · 窄距",
    focus: "背阔肌 · 菱形肌 · 肱二头肌",
    setup: "脚踩稳，脊柱保持中立；窄握把手置于身前，肩膀下沉。",
    cues: ["肘部贴近身体拉向髋部", "把手落在肚脐附近", "回程让肩胛自然前伸但不弓腰"],
    mistakes: ["身体前后大幅摇摆", "用下背甩起重量", "耸肩并只用手臂拉"],
    video: "https://www.youtube.com/watch?v=O9nVMz5osqY",
    source: "坐姿绳索划船示范",
    demo: EXERCISE_DEMOS["close-seated-row"],
  },
  "wide-seated-row": {
    title: "坐姿划船 · 宽距",
    focus: "上背 · 菱形肌 · 三角肌后束",
    setup: "宽握把手，胸口抬起、脊柱中立；手臂向前伸直但不塌腰。",
    cues: ["肘部向外拉，目标落点在下胸", "顶端夹紧肩胛骨", "用两秒左右控制回程"],
    mistakes: ["把宽距划船拉到肚脐", "肩膀耸起", "为了加重量缩短动作幅度"],
    video: "https://www.youtube.com/shorts/mJLT0tChvFM",
    source: "窄距与宽距划船对比示范",
    demo: EXERCISE_DEMOS["wide-seated-row"],
  },
  "smith-shoulder-press": {
    title: "坐姿史密斯推肩",
    focus: "三角肌前束 · 三角肌中束 · 肱三头肌",
    setup: "坐姿直立，臀部坐稳、腰收紧；手腕保持中立，肘部朝前略倾、不外翻。史密斯口径与杠铃不可换算，第一轮先试重。",
    cues: ["下放到下巴尖就停住，不要更低（更低肩压大、三头抢力）", "一口气推完，中途不松力", "顶端挤紧肩部再回程，下放不到底泄力"],
    mistakes: ["下放超过下巴尖", "肘部外翻借力", "腰部反弓、脖子先酸"],
  },
  "front-raise": {
    title: "前平举",
    focus: "三角肌前束",
    setup: "哑铃、杠铃片或杠铃均可；身体保持中立不挺胸，重心略前倾、核心收稳。",
    cues: ["向前抬到高位，末端挤紧前束", "下放留一点距离，不落到底泄力", "全程不后仰、不摆动"],
    mistakes: ["后仰借力", "下放到底引发肩部不适", "重量过大靠甩"],
  },
  "face-pull": {
    title: "面拉",
    focus: "三角肌后束 · 旋转袖 · 中下斜方肌",
    setup: "绳索调到眼睛附近，双手对握；站稳或坐稳，肋骨保持收紧。",
    cues: ["绳索拉向额头，手腕分开", "动作末端做外旋，让手位于耳朵两侧", "轻重量、短暂停顿、慢速回程"],
    mistakes: ["拉向胸口变成普通划船", "重量过大导致身体后仰", "肩膀耸起、肘部掉得太低"],
    video: "https://www.youtube.com/watch?v=4UhV4cCkugM",
    source: "坐姿绳索面拉示范",
    demo: EXERCISE_DEMOS["face-pull"],
  },
  "rope-curl": {
    title: "绳索弯举",
    focus: "肱二头肌 · 肱肌 · 肱桡肌",
    setup: "低位滑轮接绳索，身体站直；肘部固定在身体两侧，手掌相对。",
    cues: ["只让前臂移动", "顶部主动收紧，不让肩膀前移", "全程控制回程并保持张力"],
    mistakes: ["躯干前后摆动", "肘部向前漂移", "回程直接让配重砸下"],
    video: "https://www.youtube.com/watch?v=dLRVpRC4L3Y",
    source: "绳索锤式弯举示范",
    demo: EXERCISE_DEMOS["rope-curl"],
  },
  "back-squat": {
    title: "深蹲",
    focus: "股四头肌 · 臀大肌 · 核心稳定肌群",
    setup: "杠铃稳定落在上背，脚掌三点压地；吸气后做 360° 核心支撑。",
    cues: ["膝盖沿脚尖方向打开", "髋和膝一起下沉", "保持足弓和背部稳定后从中足发力站起"],
    mistakes: ["膝盖向内塌", "脚跟或大脚趾离地", "为了追求深度而失去腰背中立"],
    video: "https://www.youtube.com/watch?v=nEQQle9-0NA",
    source: "深蹲动作解析",
    demo: EXERCISE_DEMOS["back-squat"],
  },
  "romanian-deadlift": {
    title: "罗马尼亚硬拉",
    focus: "腘绳肌 · 臀大肌 · 竖脊肌",
    setup: "双脚与髋同宽，膝盖微屈；杠铃贴近大腿，核心先收紧。",
    cues: ["髋部向后推，而不是向下蹲", "杠铃始终贴近腿部", "感到腘绳肌充分拉伸后用臀部向前驱动"],
    mistakes: ["膝盖越弯越多变成深蹲", "为了下得更低而弓背", "顶部过度后仰挤压腰椎"],
    video: "https://www.youtube.com/watch?v=aa57T45iFSE",
    source: "NASM 哑铃 RDL 示范",
    demo: EXERCISE_DEMOS["romanian-deadlift"],
  },
  "bulgarian-split-squat": {
    title: "保加利亚分腿蹲",
    focus: "股四头肌 · 臀大肌 · 单腿稳定",
    setup: "后脚脚背放在矮凳上，前脚向前找到稳定距离；先用自重试出站距。",
    cues: ["绝大部分重量留在前脚", "前膝沿脚尖方向移动", "后膝向地面下降，再由前脚推起"],
    mistakes: ["前脚离凳太近导致脚跟抬起", "前膝向内塌", "后腿用力过多或左右摇晃"],
    video: "https://www.youtube.com/watch?v=DeCnHqrN22U",
    source: "Buff Dudes 真人示范",
    demo: EXERCISE_DEMOS["bulgarian-split-squat"],
  },
  "lying-leg-curl": {
    title: "俯卧腿弯举",
    focus: "腘绳肌",
    setup: "膝关节对齐机器转轴，滚垫落在脚踝上方；髋部和腹部贴紧垫面。",
    cues: ["脚跟向臀部卷起", "顶部短暂停顿收紧腘绳肌", "用两秒左右控制下放"],
    mistakes: ["髋部离开垫面", "借助下背拱起重量", "回程过快、配重片撞击"],
    video: "https://www.youtube.com/shorts/tLyA9uXn5Wo",
    source: "俯卧腿弯举示范",
    demo: EXERCISE_DEMOS["lying-leg-curl"],
  },
  "push-up-plus": {
    title: "前锯肌 Push-up Plus",
    focus: "前锯肌 · 肩胛稳定",
    setup: "高位平板支撑，手掌在肩膀正下方；手臂全程伸直，靠肩胛骨移动身体。",
    cues: ["先让肩胛自然靠拢，背部微微下沉", "再主动把地面推远，上背顶起呈圆弧", "动作只发生在肩胛，不弯手肘"],
    mistakes: ["变成普通俯卧撑弯手肘", "塌腰或撅臀", "耸肩贴近耳朵"],
    // No demo image: no cleanly licensed real video of the
    // straight-arm scapular push-up plus was found (regular push-up
    // videos bend the elbows — the exact mistake listed above).
    // Teaching video instead (verified 2026-10-19, see DATA-PLAN.md):
    // Marcus Filly's scapular push-up — high plank, arms straight,
    // scapular movement only.
    video: "https://www.youtube.com/watch?v=huGj4aBk9C4",
    source: "外部教学视频 · Marcus Filly 教练 · 肩胛俯卧撑",
  },
  "reverse-pec-deck": {
    title: "反向蝴蝶机 · 后三角",
    focus: "三角肌后束 · 菱形肌 · 中斜方肌",
    setup: "面朝靠垫坐稳，胸口贴紧垫面；把手与肩同高，手臂近乎伸直。",
    cues: ["由肘部带动向身体两侧打开", "末端夹紧肩胛并停 1 秒", "慢速回程，不让配重片落尽"],
    mistakes: ["耸肩让上斜方代偿", "身体后仰借力", "手臂弯曲变成划船"],
    // No demo image: the only licensed-stills pec-deck video found
    // was the FORWARD fly (the opposite direction). Teaching video
    // instead (verified 2026-10-19, see DATA-PLAN.md): Renaissance
    // Periodization's machine reverse flye — seated facing the pad,
    // arms opening backward, rear delts.
    video: "https://www.youtube.com/watch?v=5YK4bgzXDp0",
    source: "外部教学视频 · Renaissance Periodization · 器械反向飞鸟",
  },
  "calf-raise": {
    title: "提踵",
    focus: "腓肠肌 · 比目鱼肌",
    setup: "前脚掌踩稳台阶边缘，脚跟可低于台阶面；扶稳保持平衡。",
    cues: ["脚跟下沉到充分拉伸", "由前脚掌主动蹬起至最高点并停 1 秒", "全程慢速，膝盖保持姿势不变"],
    mistakes: ["借弹跳快速起落", "动作幅度只有一半", "脚踝内外翻"],
    demo: EXERCISE_DEMOS["calf-raise"],
  },
  "tibialis-raise": {
    title: "靠墙胫骨前肌抬脚尖",
    focus: "胫骨前肌",
    setup: "背靠墙站立，双脚向前离墙约一步，脚跟踩地。",
    cues: ["脚尖尽量抬向小腿方向", "顶部停 1 秒再慢放", "脚跟不离地、身体不前倾"],
    mistakes: ["抬得太快靠惯性", "膝盖大幅弯曲代偿", "脚尖外八"],
    // No demo image: no cleanly licensed stills source for the
    // against-the-wall tibialis raise. Teaching video instead
    // (verified 2026-10-19, see DATA-PLAN.md): wall tibialis raises,
    // back against the wall, heels down, toes lifted to the shins.
    video: "https://www.youtube.com/watch?v=VzIcGAgBiaM",
    source: "外部教学视频 · The Barefoot Sprinter · 靠墙胫骨前肌抬脚尖",
  },
  "supine-chin-tuck": {
    title: "仰卧收下巴",
    focus: "深层颈屈肌",
    setup: "仰卧平躺，头下不垫高枕；后脑轻贴地面，眼睛看向天花板。",
    cues: ["像做双下巴一样把下巴水平后收", "每次停 5 秒再完全放松", "后脑不离地、不用力压脖子"],
    mistakes: ["低头把下巴压向胸口", "憋气耸肩", "速度太快不停顿"],
    // No demo image: no cleanly licensed stills source for the
    // supine chin tuck. Teaching video instead (verified 2026-10-19,
    // see DATA-PLAN.md): FitLife physical therapy's supine chin
    // tuck — lying flat, head on the mat, no pillow.
    video: "https://www.youtube.com/watch?v=qFEBNu4vwSg",
    source: "外部教学视频 · FitLife 物理治疗 · 仰卧收下巴",
  },
  "prone-ytw": {
    title: "俯趴 Bench Y-T-W",
    focus: "下斜方肌 · 菱形肌 · 三角肌后束",
    setup: "俯趴在 bench 上，胸口贴稳、脸朝下；双手各拿最小的片（2.5–5 lb 足够）。",
    cues: ["Y：手臂向头顶斜上方举起，拇指朝上", "T：手臂向两侧平举，夹紧肩胛", "W：屈肘呈 W 形后收，肘部向后下方拉"],
    mistakes: ["重量过大靠摆动", "抬头耸肩", "手臂举起时腰部反弓"],
    // No demo image: no cleanly licensed stills source for prone
    // Y-T-W on a bench. Teaching video instead (verified 2026-10-19,
    // see DATA-PLAN.md): The Active Life's prone Y-T-W — face down,
    // working through the Y, T and W positions.
    video: "https://www.youtube.com/watch?v=QdGTI4Lshg4",
    source: "外部教学视频 · The Active Life · 俯卧 Y-T-W",
  },
  "side-external-rotation": {
    title: "侧卧外旋 · 小片",
    focus: "肩袖外旋肌群",
    setup: "侧卧，上方手肘夹一条毛巾贴住身体，手里拿最小的片。",
    cues: ["肘部固定不动，只让前臂向外打开", "打开到舒适的最大角度后慢放", "全程保持肘部夹紧毛巾"],
    mistakes: ["肘部离开身体", "身体向后翻转借力", "重量过大动作变形"],
    demo: EXERCISE_DEMOS["side-external-rotation"],
  },
  "thoracic-extension": {
    title: "胸椎伸展 · Bench 边缘",
    focus: "胸椎活动度",
    setup: "仰卧，上背靠在 bench 边缘，双手托住后脑，臀部贴地。",
    cues: ["以 bench 边缘为支点慢慢向后伸展上背", "每个位置停留数次呼吸", "上下移动几厘米换一个节段"],
    mistakes: ["用腰部后仰代替胸椎伸展", "臀部离地", "动作过猛或憋气"],
    // No demo image: no cleanly licensed stills source for thoracic
    // extension over a bench edge. Teaching video instead (verified
    // 2026-10-19, see DATA-PLAN.md): The Barbell Physio's foam-roller
    // thoracic extensions — the same extension pattern (upper back
    // over a support, hands behind head, hips on the floor), with a
    // foam roller standing in for the bench edge.
    video: "https://www.youtube.com/watch?v=81kPLsMt6wY",
    source: "外部教学视频 · The Barbell Physio · 胸椎伸展（泡沫轴版，同动作模式）",
  },
  "single-leg-balance": {
    title: "单腿平衡触点",
    focus: "踝膝稳定 · 本体感觉",
    setup: "单脚站稳，另一只脚悬空；先扶墙或椅背找平衡。",
    cues: ["悬空脚依次轻触前、侧、后三个点", "支撑腿膝盖对准脚尖方向", "躯干保持直立，目光看前方固定点"],
    mistakes: ["支撑脚脚踝左右晃动失控", "膝盖向内塌", "靠快速摆动保持平衡"],
    // No demo image: no cleanly licensed stills source for the
    // three-point single-leg balance tap. Teaching video instead
    // (verified 2026-10-19, see DATA-PLAN.md): a physical therapist
    // (Dr. Chonko PT, DPT) demonstrating the single-leg balance +
    // 3-way tap — forward, lateral and backward taps.
    video: "https://www.youtube.com/watch?v=QOUYmI6Snqs",
    source: "外部教学视频 · Body Balance 物理治疗 · 单腿平衡三向触点",
  },
  "home-bulgarian-split-squat": {
    title: "保加利亚分腿蹲 · Bench 抱片",
    focus: "股四头肌 · 臀大肌 · 单腿稳定",
    setup: "后脚脚背搭在 bench 上，双手抱一片杠铃片在胸前；这是耐力练法，次数优先。",
    cues: ["绝大部分重量留在前脚", "前膝沿脚尖方向移动", "节奏均匀，不追求大重量"],
    mistakes: ["前脚离凳太近导致脚跟抬起", "前膝向内塌", "后腿用力过多"],
    // No demo image: no cleanly licensed stills source for the home
    // version (stock results were regular squats and walking
    // lunges); the gym version's guide has a verified photo pair of
    // the same movement pattern. Teaching video instead (verified
    // 2026-10-19, see DATA-PLAN.md): ATHLEAN-X's Bulgarian split
    // squat form tutorial (Jeff Cavaliere, physical therapist) —
    // same rear-foot-elevated pattern; this home version holds one
    // plate at the chest instead of dumbbells.
    video: "https://www.youtube.com/watch?v=hiLF_pF3EJM",
    source: "外部教学视频 · ATHLEAN-X · 保加利亚分腿蹲（同动作，居家版抱片）",
  },
  "bench-step-up": {
    title: "Bench 登阶",
    focus: "股四头肌 · 臀大肌 · 单腿力量",
    setup: "面对 bench 站立，一只脚整只踩上凳面；先确认 bench 稳定不滑动。",
    cues: ["由踩上的腿主动发力站直", "下放时慢速控制 2–3 秒", "躯干保持直立，不用后脚蹬地"],
    mistakes: ["后脚猛蹬借力", "膝盖向内塌", "下放直接掉落"],
    demo: EXERCISE_DEMOS["bench-step-up"],
  },
  // W-HOMEB-001: text-only guide, prepared ahead of the dated swap.
  // W-HOMEB-002 (2026-11-16): the swap took effect when the window
  // opened — this now holds the bench-step-up slot in Home B at
  // equal volume (2 sets) until the first snowboard trip (migration
  // 0013 + the seed templates; see the day-2 schedule note).
  // No demo image and no video: no verified real demonstration exists
  // for this movement, so it ships text cues only.
  "lateral-lunge": {
    title: "侧向弓步",
    focus: "横向力量与耐力 · 单板横向重心转移",
    setup: "双脚并拢站立，胸口抬起，双手叉腰或在胸前交握。三周渐进：第 1 周只做体重侧向弓步；第 2 周在底部加 1–2 次小幅脉冲再蹬回；第 3 周以脉冲弓步为主。不做跳跃版。",
    cues: ["向侧面迈一大步，髋部向后坐下", "下蹲腿膝盖对准脚尖方向", "全脚掌压地发力蹬回起始位", "支撑腿保持伸直，躯干别向侧倒"],
    mistakes: ["膝盖向内塌", "步幅太小，练不到横向发力", "蹬回时靠伸直支撑腿把身体拉回来"],
  },
  "home-calf-raise": {
    title: "提踵 · 抱片",
    focus: "腓肠肌 · 比目鱼肌",
    setup: "双手抱片于胸前，前脚掌踩稳台阶或地面边缘，另一手扶稳。",
    cues: ["脚跟下沉到充分拉伸", "蹬起至最高点停 1 秒", "高次数慢节奏，练的是耐力"],
    mistakes: ["借弹跳快速起落", "动作幅度不足", "身体前后摇晃"],
    demo: EXERCISE_DEMOS["home-calf-raise"],
  },
  "wall-sit": {
    title: "靠墙静蹲",
    focus: "股四头肌耐力 · 单板半蹲姿势",
    setup: "背部整片贴墙下滑，膝盖约 90°，双脚向前与肩同宽。",
    cues: ["膝盖对准脚尖方向", "重量均匀落在全脚掌", "呼吸均匀，逐周把每组时间加上去（45 秒 → 90 秒）"],
    mistakes: ["膝盖超过脚尖太多且内塌", "双手撑在大腿上卸力", "下滑角度太浅没有训练效果"],
    // No demo image: no cleanly licensed stills source for the wall
    // sit on Pexels / Pixabay / Wikimedia Commons. Teaching video
    // instead (verified 2026-10-19, see DATA-PLAN.md): E3 Rehab's
    // wall sit — back flat against the wall, knees ~90°, held.
    video: "https://www.youtube.com/watch?v=RG7z0P9qrLk",
    source: "外部教学视频 · E3 Rehab · 靠墙静蹲",
  },
  "dead-bug": {
    title: "死虫",
    focus: "核心抗伸展",
    setup: "仰卧，双臂伸向天花板，髋膝各屈 90°；下背主动压紧地面。",
    cues: ["对侧手脚同时慢慢伸直，不碰地就收回", "下背全程贴地，肋骨收住", "呼气时移动，动作越慢越好"],
    mistakes: ["下背离开地面弓起来", "速度太快靠惯性", "憋气"],
    demo: EXERCISE_DEMOS["dead-bug"],
  },
  "side-plank": {
    title: "侧平板",
    focus: "腹斜肌 · 核心抗侧屈",
    setup: "侧卧，前臂撑地，肘在肩正下方；双腿伸直叠放，髋部抬离地面。",
    cues: ["身体从头到脚成一条直线", "髋部主动向前顶，不下沉", "保持均匀呼吸，先做到目标秒数"],
    mistakes: ["髋部下沉或向后倒", "头部下垂", "肩膀耸起贴近耳朵"],
    demo: EXERCISE_DEMOS["side-plank"],
  },
};

// --- L2.1: provenance beside every conclusion / derived value ---
// Presentation only: nothing below computes a training verdict,
// changes a formula, or reads/writes data. Each spec restates the
// source, formula/assumptions and missing-data handling of code
// that already exists in this artifact (client derivations in this
// file, or the named pure server module / loader window). Where
// this artifact does not hold a formula (the health dashboard's
// readiness score) or a field is absent, the spec says so instead
// of inventing one. 【原始记录】 is a value stored as entered;
// 【派生值】 is deterministic arithmetic / counting over stored
// rows; 【推断值】 is a rule-based judgement or suggestion;
// 【计划值】 comes from the stored plan/template. Meaning is in
// these text labels, never in colour alone.
export type ProvenanceSpec = {
  kind: string;
  values: string;
  source: string;
  formula: string;
  missing: string;
};

const PROGRESSION_FORMULA =
  "渐进负荷引擎 v1（server/src/progression-engine.ts）只判同动作最近一次记录，基准重量 = 该次已完成组中最大的正重量（跨单位先按 1 lb = 0.45359237 kg 换算并取最接近的 0.5）：未完成全部计划组则保持；全部完成、每组都有正重量且次数都达到目标上限则增一档（lb +5、kg +2.5，增重时建议次数回到目标下限）；全部完成但有组低于目标下限则降一档（不低于 0）；其余保持。记录了疼痛标记时增重被压回保持。置信度默认「中」：再上一次同向、或增重且已完成组 RIR 全部记录且都 ≥ 2 时可升「高」（有疼痛则不升）；再上一次反向时为「低」；增重但各组 RIR 均为 0、或整场 RPE ≥ 9 时最高「中」。RIR、RPE 与再上一次只影响置信度和理由，不改增/保持/降的基准判定。";
const PROGRESSION_MISSING =
  "没有同动作记录、上次没有可比组、没有已完成组、已完成组全无正重量（自重、未记录或记 0），或全部完成但有已完成组缺次数时，结论是「数据不足」、不给重量；未记录的 RIR/RPE 不参与，也不按 0 计算。";
const SESSION_VOLUME_FORMULA =
  "单次总训练量 = 该次已完成且重量、次数都记录了的组逐组「重量 × 次数」相加后取整显示（用该次记录自己的单位，不换算）；时长 = 完成时刻（进行中则为现在）减开始时刻，四舍五入到分钟、最小 0。";

export const PROVENANCE_SPECS: Record<string, ProvenanceSpec> = {
  currentWeek: {
    kind: "派生值",
    values: "【派生值】本周次数、完成组数、明细未展开条数；【原始记录】每条记录的训练日与完成时刻。",
    source: "全周总数来自服务器 week_summaries（最近 21 天全部已完成训练、无条数上限，按洛杉矶周一分桶）；明细来自最近 20 条已完成记录的样本。",
    formula: "本周 = 本地日历周一至今天，按完成时刻归属；完成组数 = 有重量次数的已完成组 + 其余已完成组；进行中的训练不计入完成数。",
    missing: "找不到本周的全周分桶时只报样本内数字并标「全周总数未确认」；样本装不下的条数会写明未展开，不当作没有练。",
  },
  thisWeek: {
    kind: "计划值＋派生值",
    values: "【计划值】周安排与备注；【派生值】「今天」标记、本周次数/组数、单次时长与总训练量；【原始记录】展开明细里的重量×次数。",
    source: "周安排来自已保存计划的 plan_schedule；全周总数来自服务器 week_summaries（最近 21 天全部已完成训练），会话明细来自最近 20 条已完成记录的样本。",
    formula: `「今天」按本机星期几对到周一=0…周日=6；本周按完成时刻归属本地周一至今天。${SESSION_VOLUME_FORMULA}`,
    missing: "计划没读出来时不显示周安排；全周分桶缺失时标「全周未确认」；已完成但缺重量或次数的组不进总训练量，明细里重量缺失显示「自重」、次数缺失显示「—」，页面无法区分自重与漏记重量。",
  },
  weeklyReview: {
    kind: "派生值＋推断值",
    values: "【派生值】上周次数/组数、每动作完成组数、到上限组数、最高重量、平均次数与周间差；【推断值】「先完成完整一轮/按实际表现微调」、下次重量建议与置信度；【原始记录】各组重量、次数、RIR、RPE 与疼痛标记。",
    source: "周统计只用页面读到的最近 20 条已完成记录样本（按本机日历的上个完整周与再前一周、按完成时刻分周），样本外的更早记录不进这两周数字；重量建议来自服务器 progression_advice：每个计划动作在所属训练日最近 20 次已完成训练里的最近两次同动作记录，目标次数取最近一次记录自己的目标，每条建议旁的「依据」是来源记录的完成日期与单位。",
    formula: `完整一轮 = 样本里上周推、拉、腿各至少一次且该次全部组完成。动作统计按动作+单位分开（不跨单位混合）：最高重量 = 已完成组重量的最大值，平均次数 = 已记录次数之和 / 记录了次数的已完成组数（一位小数），到上限 = 次数 ≥ 目标上限的已完成组数。${PROGRESSION_FORMULA}`,
    missing: `${PROGRESSION_MISSING}服务器没有给某动作建议条目时写「数据不足」且无依据行；前周无同单位记录、未记录重量或次数会在该行写明，不补算。样本只有最近 20 条：两周内若有超过样本的记录，本节数字可能不全，页面没有字段能确认缺了几条（未知）。`,
  },
  deload: {
    kind: "派生值＋推断值",
    values: "【派生值】三次的完成率、总容量、最佳组与走低序列；【推断值】保守调整建议本身；【原始记录】各组重量、次数、RIR、整场 RPE 与疼痛标记。",
    source: "服务器 deload_advisory / receipt_deload_advisory（server/src/deload-advisory.ts）：复盘卡用所属训练日最近 20 次里的最近三次同动作记录，回执卡用本次加同训练日严格更早的最近 20 次里的前两次。",
    formula: "完成率 = 已完成组 / 该次计划组数（两位小数）；总容量 = 已完成且重量次数齐全的组「重量 × 次数」之和（跨单位先换算到最近一次的单位、取最接近的 0.5）；最佳组 = 正重量已完成组里最大的单组重量×次数。同一指标（完成率或总容量）三次严格连续两次走低，且最近一次有高 RPE（≥ 9）、低 RIR（已完成组最小 RIR ≤ 1）或疼痛标记之一才出卡；有疼痛时建议先恢复日，否则建议降重一档或减一组或恢复日。引擎另有低 readiness（< 2）信号，但本页请求没有传入 readiness 分数，所以本页这条信号不会触发。",
    missing: "不足三次、任一次指标为空（无计划组数，或没有重量次数齐全的已完成组）时该指标不能构成走低；未记录的 RPE/RIR 不按 0 计算。下方「当前缺失」逐项列出这张卡三次指标里为空的项。",
  },
  readiness: {
    kind: "外部派生值",
    values: "【外部派生值】准备度档位、分数、置信度、可用信号数与建议句（健康看板算好后同步过来）；【派生值】本页的过期提醒；本节没有本 app 的原始健康记录。",
    source: "健康看板（space-4）的 H2.1 准备度建议，经内部同步通道缓存到本 app；本 app 只按 H2.1 契约校验后原样显示，不保存健康原始值。",
    formula: "分数与档位怎么从健康信号算出不在本 app 代码里，本页未知、也不重算。本页代码只有状态→档位的契约对照（准备就绪/全力以赴→正常计划，量力而行→降强度，恢复→恢复日，数据不足→数据不足）用于校验收到的建议，不合契约就整体按「数据不足」显示、不改写档位；过期提醒 = 建议的数据日期早于洛杉矶的今天。同步状态与时间是服务器存下的同步记录，不按等待时长推测。",
    missing: "缺失信号逐条列在上方；分数、置信度、信号数、数据日期或同步时间缺失时写「暂无/未知」，不按 0 计算、不猜时间。下方「当前缺失」汇总这一次实际缺的项。",
  },
  receipt: {
    kind: "派生值＋推断值",
    values: "【派生值】本次/上次完成组数、未完成组数、肌群组数；【推断值】每动作下次建议；【原始记录】训练日、完成时刻、RPE、疼痛标记与备注；【计划值】所用模板版本。",
    source: "全部数字来自按本次训练 id 读回的已存记录；「上次」是同训练日严格更早的最近 20 次里最近一次含该动作的记录；建议由服务器就本次记录（加那次更早记录供置信度）计算，目标次数取本次该动作的目标；肌群用静态动作→肌群映射 MUSCLE-MAP v4。",
    formula: `${PROGRESSION_FORMULA}肌群组数只数已完成组，一个动作同时计入它的每个主要/次要肌群（重复归属），不可相加为总量；自重或缺重量的已完成组仍数组数。`,
    missing: `${PROGRESSION_MISSING}没有更早可比记录写「暂无可比记录」；无映射动作单列「尚无映射」；旧记录没有模板版本时不显示版本（未知，不猜）。`,
  },
  plateWarmup: {
    kind: "派生值",
    values: "【派生值】每侧配片、可配总重与热身组重量；【原始记录】你输入的目标重量与杠重（默认目标见上方来源行：引擎建议是【推断值】，上次表现是【原始记录】的换算显示）。",
    source: "本机计算（client/src/plate-warmup.ts），只用框里的目标重量、杠重、所选比例方案和固定片库，不读训练记录、不写入任何组。",
    formula: "每侧目标 = (目标 − 杠重) / 2（按百分之一取整），从大到小贪心填片、放得下才放；可配总重 = 杠重 + 2 × 每侧片重之和。目标高于杠重时结果不超过目标，配不出就标「最接近的可配重量」；目标不高于杠重时结果是空杆。热身组 = 目标 × 方案百分比，再用同一配片法落到可配重量（比例重量低于杠重时为空杆）。",
    missing: "没有引擎建议也没有上次重量时目标框留空等手输；目标为空或不大于 0、杠重为负时不给配片。片库是固定假设，你健身房实际有的片本页未知。",
  },
  guidedSet: {
    kind: "推断值＋派生值",
    values: "【推断值】开始训练时预填的重量/次数；【派生值】配片行、动作与正式组进度、下一步预览；【计划值】目标次数；【原始记录】你改过并保存的数值。",
    source: "预填在开始训练时由服务器算好：该训练日最近 20 次已完成训练里的最近两次同动作记录，目标次数取当前模板；配片行只对杠铃动作、用框里当前重量与默认杠重（lb 45 / kg 20）本机计算。",
    formula: `${PROGRESSION_FORMULA}预填次数：增重时为目标下限，保持/降重时沿用上次对应组（没有就上次最后一组）的次数。配片：每侧 = (重量 − 默认杠重) / 2 后从大到小贪心填片。`,
    missing: `${PROGRESSION_MISSING}数据不足或无历史时不预填、留空手填。记录里没有「是否预填」的标记：你改过数值后，页面无法只看数值区分预填与你填的（未知）。`,
  },
  exerciseBlock: {
    kind: "派生值",
    values: "【派生值】完成组数、「上次」标记与预填提示；【计划值】每组目标次数；【原始记录】各组框里的已存数值（初始可能是预填，见当前组卡的口径）。",
    source: "「上次」来自最近 20 条已完成记录样本：最近一次含该动作已完成组的训练里、存储顺序的最后一个已完成组。",
    formula: "上次重量与本次单位不同时按 1 lb = 0.45359237 kg 换算、取最接近的 0.5 并标「已换算」，次数不换算；完成组数含本机还没保存成功的勾选状态。",
    missing: "样本里没有该动作已完成组、或那组没记重量时不显示「上次」；次数缺失显示「—」。样本外的更早记录本页看不到（未知）。",
  },
  activeProgress: {
    kind: "派生值",
    values: "【派生值】训练时长、正式组完成数/还剩组数、保存状态汇总、热身进度；【原始记录】开始时刻与各组勾选。",
    source: "本次训练的已存组加本机草稿状态；热身进度只存在这台设备的 sessionStorage，没有写入训练记录。",
    formula: "时长 = 现在减开始时刻、四舍五入到分钟；完成数 = 勾选完成的组数（含未保存草稿，待服务器确认的新加组不进总数）；保存汇总按固定优先级：失败 > 需补次数/未保存 > 保存中 > 结束中 > 添加中 > 全部已保存。热身项不计入正式组。",
    missing: "已完成但缺次数的组单列「需补次数」，不算保存干净；刷新后热身进度要你自己确认，页面不假装记着。",
  },
  restTimer: {
    kind: "派生值",
    values: "【派生值】剩余时间与「休息结束」；【计划值】动作的模板默认休息（有设时）；其余是本机开关状态。",
    source: "本机时钟与本次训练的计时状态，不写入训练记录；模板默认休息是开始训练时抄到组上的快照。",
    formula: "结束时刻 = 启动时刻 + 时长；剩余 = 结束时刻减现在、向上取整到秒、最小 0。没设模板默认时用 90 秒，可选 60/90/120 秒；+30 秒把结束时刻推后 30 秒（已结束则从现在起 30 秒）。",
    missing: "计时没启动或被跳过时没有剩余时间；刷新页面计时器重置，之前的休息多久本页未知。",
  },
  painReminder: {
    kind: "推断值",
    values: "【推断值】这条保守提醒；【原始记录】你勾选的疼痛/动作异常标记。",
    source: "只看你本次勾选的标记，不读健康数据、不做诊断。",
    formula: "只要勾了任意一项就显示同一条固定提醒（降强度、注意动作质量），不按部位或程度分级，也不改计划或重量。",
    missing: "没勾选就不提醒；疼痛程度、原因本页没有字段（未知）。",
  },
  history: {
    kind: "派生值",
    values: "【派生值】条数、每条完成组数、时长与总训练量；【原始记录】日期、重量×次数、RPE、疼痛标记、备注；【计划值】所用模板版本。",
    source: "最近 20 条已完成记录样本里本周之前的部分，默认展开最近 5 条。",
    formula: SESSION_VOLUME_FORMULA,
    missing: "样本外更早的记录不在这里（条数只是样本内条数）；已完成但缺重量或次数的组不进总训练量，重量缺失显示「自重」、次数缺失显示「—」，无法区分自重与漏记；旧记录无模板版本/RPE/备注时不显示该行（未记录，不猜）。",
  },
  actionTrends: {
    kind: "派生值＋推断值",
    values: "【派生值】完成率、总次数、训练量、最佳工作组、训练次数；【推断值】估算 1RM；【原始记录】最佳组与估算来源组的重量、次数、日期。",
    source: "服务器 buildActionTrends（server/src/action-trends.ts）：每个训练日最近 20 次已完成训练，按训练日+动作分开、不跨动作比较；显示单位取该动作最近一次的单位。",
    formula: "完成率 = 已完成组 / 记录的全部组（两位小数）；总次数只加记录了次数的已完成组；训练量 = 重量次数齐全的已完成组「重量 × 次数」之和（跨单位先换算、取最接近的 0.5）；最佳组 = 正重量已完成组里单组重量×次数最大者。估算 1RM（Epley）= 重量 × (1 + 次数 / 30)，只用已完成、正重量、次数为 1–12 整数的组，取最大估算并取最接近的 0.5——它是公式估算，不是实测 PR。",
    missing: "无正重量已完成组时最佳组写「暂无」；无 1–12 次正重量组时写「暂无估算」，自重/记 0/缺重量/缺次数/超过 12 次的组不参与估算。接口没有提供缺重量或缺次数的组数（未知），这类组只是不进对应数字；每训练日 20 次之外的记录不进本节。",
  },
  weekFrequency: {
    kind: "派生值＋推断值",
    values: "【派生值】每周完成组数、频率、计划组数、基线、训练量与全周吨位；【推断值】「主动减量（推测）」与各周状态判定；【计划值】当前计划的每次组数与每周次数。",
    source: "服务器 buildWeekFrequency（server/src/week-frequency.ts）：最近 4 个已结束的洛杉矶自然周（周一至周日）的已完成记录，对照当前计划模板与周安排——没有历史计划，过去周也按今天的计划对照。",
    formula: "频率 = 该周至少完成一组的次数；计划组数 = 当前模板每次组数 × 该训练日每周排的次数；基线 = 其余周里有完成记录的周的完成组数中位数（至少 2 周才有）。完成组数 ≤ 基线 50% 且基线 ≥ 4 组才判「主动减量（推测）」；有记录但低于计划且基线不可用判「无法判断」；计划有安排却 0 完成、或有记录但 0 完成判「没练」；无安排无记录判「没记录」。训练量 = 重量次数齐全的已完成组重量×次数（动作行跨单位换算取 0.5；全周吨位不取 0.5、最后取一位小数），吨位不参与状态判定。",
    missing: "不在当前计划的动作没有计划组数；基线不足时不显示基线、也不编分类；缺重量或次数的组数组数但不进训练量。漏记与真的没练本页无法区分（未知），「主动减量」已标推测。",
  },
  muscleHeatmap: {
    kind: "派生值",
    values: "【派生值】各肌群 7 天组数、状态、距上次天数、条形与底色深浅；【原始记录】已完成组与完成日期；映射表是静态假设。",
    source: "服务器 buildMuscleHeatmap（server/src/muscle-heatmap.ts）：全部已完成历史（无条数上限）加静态动作→肌群映射 MUSCLE-MAP v4；7 天窗口在计算内切。",
    formula: "窗口 = 洛杉矶最近 7 个自然日含今天；只数已完成组，一个动作同时计入每个主要/协同肌群（重复归属，不可相加）；距上次 = 今天与该肌群最近一次有已完成组（主要或协同）的自然日差，今天为 0。底色按本节最大组数的 1/3、2/3 分档、条长 = 组数/最大组数，只复述数字。不算恢复百分比或评分。",
    missing: "从未练过的肌群写「从未训练/尚无记录」；无映射动作单列且不计入任何肌群；缺重量次数不影响组数。映射是固定假设，个人动作差异本页未知。",
  },
  planCoverage: {
    kind: "计划值＋派生值",
    values: "【派生值】各肌群每周计划组数、覆盖状态与未安排个数；【计划值】模板组数、周安排与动作名；映射是静态假设。本节没有实际完成记录。",
    source: "服务器 buildPlanCoverage（server/src/plan-coverage.ts）：当前计划模板 + 周安排（固定周排期行）+ 静态动作→肌群映射 MUSCLE-MAP v4，不读训练历史。",
    formula: "每动作每周计划组数 = 模板组数 × 其训练日在周安排里出现的次数；同时计入每个主要/协同肌群（重复归属，不可相加）。主要组数 > 0 为「有主要动作」，只有协同为「仅协同带到」，都为 0 为「未安排」。轮转模式下也仍按周安排行推算，不按轮转队列。",
    missing: "训练日没排进周安排或组数不为正的动作贡献 0、也不列名；无映射动作单列；未安排肌群逐个列出。实际练没练本节未知。",
  },
  bodyTrends: {
    kind: "原始记录＋派生值",
    values: "【原始记录】围度、记录日期与表单里的体重；【派生值】图/表里换算到显示单位的体重、周训练量、周最佳工作组、坐标轴范围与「最新」取值。",
    source: "你手动记录的近 90 天（洛杉矶日期含今天）身体测量，加同窗口各自然周的已完成训练记录；显示单位取最近一次测量的单位（无测量时取最近一次训练，再无则 lb）。",
    formula: "体重跨单位按 1 lb = 0.45359237 kg 换算、取最接近的 0.5（同单位原样）；围度不换算（cm）。周训练量 = 该周已完成、正重量且次数齐全的组「重量 × 次数」之和，周最佳组 = 其中单组最大值；测量日对到它所在周一的周。折线只连有记录的点，轴范围 = 现有数值最小–最大各外扩 12%（训练面板下限不高于 0）。不给减重或健康结论。",
    missing: "没记录的日期不出现；未记录围度写「— 未记录」且断线，不插值、不沿用邻日；该周无带重量完成的组时训练对照为「—」。90 天之前的测量不在本节。",
  },
  dailyChecklist: {
    kind: "派生值",
    values: "【派生值】已完成项数；【计划值】微练项目与说明；【原始记录】你的打卡勾选。",
    source: "已保存计划的每日微练项目，加服务器存的今天（洛杉矶日期）打卡记录。",
    formula: "已完成项数 = 今天勾选完成的项目数 / 项目总数；打卡不影响开始训练，也不进任何训练统计。",
    missing: "没打卡只表示没有勾选记录，做没做本页未知。",
  },
  rotation: {
    kind: "计划值＋派生值",
    values: "【派生值】下一节、本轮完成节数、动作/组数合计；【计划值】轮转序列、模板与热身项数；【原始记录】各节完成日期。",
    source: "服务器存的轮转序列与队列状态（server/src/rotation.ts），动作/组数来自当前模板（模板没读到该训练日时用内置文案）。",
    formula: "下一节 = 本轮第一个未完成的步骤，不绑星期、漏练不跳过；完成训练记到同代码第一个未完成步骤，休息/游泳只能在队首手动标记；一轮做完后下一轮从收尾日的下一个洛杉矶自然日开始，本轮开始日之前的完成不计入。动作数 = 模板动作条数，组数 = 各动作模板组数之和。",
    missing: "序列或状态读不出/不合法时服务器回退默认序列或今天开始的新一轮，页面没有字段标明是否回退过（未知）；计划读取失败时会注明未经本次核实；本轮全完成时没有下一节。",
  },
  todaySchedule: {
    kind: "计划值＋派生值",
    values: "【派生值】今天是哪一节、动作/组数合计；【计划值】周安排、备注、模板与热身项数。",
    source: "已保存计划的周安排与当前模板；模板没读到该训练日时动作/组数用内置文案。",
    formula: "按本机星期几（周一=0…周日=6）取周安排那一行；动作数 = 模板动作条数，组数 = 各动作模板组数之和；游泳/休息日不替换成力量训练。",
    missing: "计划没读出来或今天没排期时如实写明、不随便推荐；读取失败时注明是上次读到的排期。",
  },
  routineSelector: {
    kind: "计划值＋派生值",
    values: "【派生值】各训练日的排期星期、动作/组数合计；【计划值】模板与周安排。",
    source: "已保存计划；计划没读到或该训练日没排期时，星期与组数回退内置文案。",
    formula: "星期 = 周安排里排了该训练日的所有天；动作数 = 模板动作条数，组数 = 各动作模板组数之和。",
    missing: "回退内置文案时页面不另行标注，与你改过的计划可能不一致（以计划页为准）。",
  },
  exerciseMuscles: {
    kind: "静态假设",
    values: "【静态假设】主要/次要肌群与示意图着色；动作要领是固定参考文案，不是你的记录，也不是按你数据算出的结论。",
    source: "静态动作→肌群映射 MUSCLE-MAP v4，与热力图、回执同一套；视频来源标在链接旁。",
    formula: "按动作 key 查表原样显示，示意图只把表里的肌群涂到对应区域；没有个人化计算。",
    missing: "key 不在表里写「尚无映射」，不按名字猜；肌群名对不到示意图区域时图上不涂。个人感受与动作差异本页未知。",
  },
  planConflicts: {
    kind: "派生值",
    values: "【派生值】未确认处数与每处副本数；【计划值】各副本的名称、组数与目标。",
    source: "服务器计划表与升级时归档的冲突副本。",
    formula: "同一训练日+动作有多份且还没确认的算一处；副本数 = 当前显示的一份 + 归档副本数。确认前不把任何一份当已确认。",
    missing: "归档时间缺失时不显示；哪份是对的本页未知，等你选。",
  },
  planEditor: {
    kind: "计划值＋派生值",
    values: "【计划值】模板、周安排、微练与版本时间；【派生值】「当前版本」标记、每版动作数与安排天数。",
    source: "服务器已保存计划与模板版本登记；编辑中的是本机草稿，保存前不生效。",
    formula: "当前版本 = 版本号等于当前计划行所带版本号的那一版；动作数/天数 = 该版存下的动作行数与周安排行数。",
    missing: "没有版本登记时不显示版本历史；草稿与已存计划的差异页面不逐项列出（未知，以保存后读回为准）。",
  },
};

export function provenanceLines(spec: ProvenanceSpec, missingNow?: string): string[] {
  const lines = [
    `值别：${spec.values}`,
    `来源：${spec.source}`,
    `公式/假设：${spec.formula}`,
    `缺失项：${spec.missing}`,
  ];
  if (missingNow) lines.push(`当前缺失：${missingNow}`);
  return lines;
}

export function provenanceSummary(spec: ProvenanceSpec): string {
  return `来源、公式与缺失项 · 【${spec.kind}】`;
}

function ProvenanceNote({ id, missingNow }: { id: string; missingNow?: string }) {
  const spec = PROVENANCE_SPECS[id];
  if (!spec) return null;
  return (
    <details className="provenance-note" data-provenance={id}>
      <summary>{provenanceSummary(spec)}</summary>
      <ul>
        {provenanceLines(spec, missingNow).map((line) => <li key={line}>{line}</li>)}
      </ul>
    </details>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", weekday: "short" }).format(new Date(value));
}

function formatClock(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

// W4.1: a template version's edit time for the version list.
function formatVersionTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function formatDuration(start: string, end?: string | null) {
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function completedCount(workout: Workout) {
  return workout.sets.filter((set) => set.completed).length;
}

function trainingVolume(workout: Workout) {
  return workout.sets.reduce((sum, set) => {
    if (!set.completed || set.weight == null || set.reps == null) return sum;
    return sum + set.weight * set.reps;
  }, 0);
}

function groupSets(sets: WorkoutSet[]) {
  const groups: { key: string; name: string; target: string; sets: WorkoutSet[] }[] = [];
  for (const set of sets) {
    const existing = groups.find((group) => group.key === set.exercise_key);
    if (existing) existing.sets.push(set);
    else groups.push({ key: set.exercise_key, name: set.exercise_name, target: set.target_reps, sets: [set] });
  }
  return groups;
}

function previousCompleteWeek(now = new Date()) {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = end.getDay();
  end.setDate(end.getDate() - (weekday === 0 ? 6 : weekday - 1));
  const start = new Date(end);
  start.setDate(start.getDate() - 7);
  return { start, end };
}

function workoutsInRange(workouts: Workout[], start: Date, end: Date) {
  return workouts.filter((workout) => {
    const completed = workout.completed_at ? new Date(workout.completed_at) : null;
    return completed != null && completed >= start && completed < end;
  });
}

// W2.3: the in-progress week — Monday (local calendar) through today.
// `today` is the local start-of-day for the current date and `end` is
// tomorrow's start-of-day (exclusive), so a record belongs to this
// window by the same completion-time rule workoutsInRange applies to
// the review week: a late-saved record lands in the week of its
// completed_at, never its started_at. Pure calendar arithmetic via
// setDate, so a week containing a DST transition still spans exactly
// Monday..today local calendar days.
export function currentWeekRange(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = today.getDay();
  const start = new Date(today);
  start.setDate(start.getDate() - (weekday === 0 ? 6 : weekday - 1));
  const end = new Date(today);
  end.setDate(end.getDate() + 1);
  return { start, today, end };
}

// W2.3: the in-progress week's saved-completed summary. Only workouts
// with a completed_at inside the window count — an in-progress
// (active) workout has completed_at null and is therefore never
// counted here; the UI lists it on its own line instead. Set totals
// count completed sets only.
export function currentWeekSummary(workouts: Workout[], now = new Date()) {
  const range = currentWeekRange(now);
  const sessions = workoutsInRange(workouts, range.start, range.end);
  return {
    start: range.start,
    today: range.today,
    sessions,
    completedSets: sessions.reduce((sum, workout) => sum + completedCount(workout), 0),
  };
}

// W2.3 (P1 fix): full-week totals for the in-progress week. The detail
// sessions above come from getDashboard's recent_workouts, which is a
// capped sample (recent_limit) — with more saved sessions this week
// than the cap, the sample silently undercounts the week and must
// never be reported as the week's total. The dashboard's
// week_summaries are computed server-side from ALL completed workouts
// of the last 21 days with no limit, so the bucket whose week_start
// matches this week's Monday (local date, YYYY-MM-DD) is the
// full-week truth: its sessions is the week's total session count,
// and measured + unmeasured completed sets is the week's total
// completed-set count (completed sets without a measured load count
// too). When week_summaries is missing, empty, or has no matching
// bucket (e.g. an older response), hasFullTotals is false and the
// totals fall back to the detail sample's own counts — callers must
// then label them as sample counts, never as the full week. Pure: no
// IO, and the two-argument currentWeekSummary above keeps its exact
// semantics for the detail list.
export function currentWeekSummaryWithTotals(
  workouts: Workout[],
  weekSummaries: readonly WeekSummary[] | null | undefined,
  now = new Date(),
) {
  const detail = currentWeekSummary(workouts, now);
  const detailCount = detail.sessions.length;
  const detailCompletedSets = detail.completedSets;
  const monday = detail.start;
  const mondayKey = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
  const bucket = weekSummaries?.find((entry) => entry.week_start === mondayKey) ?? null;
  if (!bucket) {
    return {
      start: detail.start,
      today: detail.today,
      sessions: detail.sessions,
      totalSessions: detailCount,
      totalCompletedSets: detailCompletedSets,
      detailCount,
      detailCompletedSets,
      hasFullTotals: false,
      missingDetailCount: 0,
    };
  }
  const totalSessions = bucket.sessions;
  const totalCompletedSets = bucket.measured_completed_sets + bucket.unmeasured_completed_sets;
  return {
    start: detail.start,
    today: detail.today,
    sessions: detail.sessions,
    totalSessions,
    totalCompletedSets,
    detailCount,
    detailCompletedSets,
    hasFullTotals: true,
    missingDetailCount: Math.max(0, totalSessions - detailCount),
  };
}

function targetRange(target: string) {
  const values = target.match(/\d+/g)?.map(Number).filter(Number.isFinite) ?? [];
  const first = values[0] ?? 0;
  return { min: first, max: values[1] ?? first };
}

// W3.2: the client no longer carries a progression rule of its own.
// The single server progression engine (server/src/progression-
// engine.ts) computes every verdict; getDashboard returns them as
// progression_advice (weekly review) and receipt_advice (completion
// receipt), and this file only formats those verdicts for display.

// W1.3: same conversion constant and rounding as the server.
export const LB_TO_KG = 0.45359237;

export function convertWeightValue(weight: number, from: Unit, to: Unit): number {
  if (from === to) return weight;
  const converted = from === "lb" ? weight * LB_TO_KG : weight / LB_TO_KG;
  return Math.round(converted * 2) / 2;
}

function compactDate(value: Date) {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(value);
}

type ExercisePerformance = {
  key: string;
  name: string;
  unit: Unit;
  target: string;
  planned: number;
  completed: number;
  atTop: number;
  belowMin: number;
  bestWeight: number | null;
  totalReps: number;
  repsLogged: number;
};

type ExerciseReview = ExercisePerformance & {
  prior: ExercisePerformance | null;
};

function exercisePerformances(workouts: Workout[]): ExercisePerformance[] {
  const performances: ExercisePerformance[] = [];
  for (const workout of workouts) {
    for (const exercise of groupSets(workout.sets)) {
      const completedSets = exercise.sets.filter((set) => set.completed);
      const repsLogged = completedSets.filter((set) => set.reps != null);
      const { min, max } = targetRange(exercise.target);
      const existing = performances.find((item) => item.key === exercise.key && item.unit === workout.unit);
      const bestWeight = completedSets.reduce<number | null>((best, set) => {
        if (set.weight == null) return best;
        return best == null ? set.weight : Math.max(best, set.weight);
      }, null);
      if (existing) {
        existing.planned += exercise.sets.length;
        existing.completed += completedSets.length;
        existing.atTop += completedSets.filter((set) => set.reps != null && set.reps >= max).length;
        existing.belowMin += completedSets.filter((set) => set.reps != null && set.reps < min).length;
        existing.totalReps += repsLogged.reduce((sum, set) => sum + (set.reps ?? 0), 0);
        existing.repsLogged += repsLogged.length;
        if (bestWeight != null) existing.bestWeight = existing.bestWeight == null ? bestWeight : Math.max(existing.bestWeight, bestWeight);
        continue;
      }
      performances.push({
        key: exercise.key,
        name: exercise.name,
        unit: workout.unit,
        target: exercise.target,
        planned: exercise.sets.length,
        completed: completedSets.length,
        atTop: completedSets.filter((set) => set.reps != null && set.reps >= max).length,
        belowMin: completedSets.filter((set) => set.reps != null && set.reps < min).length,
        bestWeight,
        totalReps: repsLogged.reduce((sum, set) => sum + (set.reps ?? 0), 0),
        repsLogged: repsLogged.length,
      });
    }
  }
  return performances;
}

function exerciseReviews(week: Workout[], priorWeek: Workout[]): ExerciseReview[] {
  const current = exercisePerformances(week);
  const prior = exercisePerformances(priorWeek);
  return current.map((performance) => ({
    ...performance,
    prior: prior.find((item) => item.key === performance.key && item.unit === performance.unit) ?? null,
  }));
}

function averageReps(performance: ExercisePerformance) {
  if (performance.repsLogged === 0) return null;
  return Math.round((performance.totalReps / performance.repsLogged) * 10) / 10;
}

function weightTrend(review: ExerciseReview) {
  const currentAverage = averageReps(review);
  const repText = currentAverage == null ? "次数未完整记录" : `平均 ${currentAverage} 次`;
  if (review.bestWeight == null) return `未记录重量 · ${repText}`;
  if (!review.prior || review.prior.bestWeight == null) return `最高 ${review.bestWeight}${review.unit} · 前一周无同单位重量记录 · ${repText}`;
  const delta = Math.round((review.bestWeight - review.prior.bestWeight) * 10) / 10;
  const weightText = delta === 0
    ? `最高 ${review.bestWeight}${review.unit} · 连续两周持平`
    : `最高 ${review.bestWeight}${review.unit} · 较前一周${delta > 0 ? "+" : ""}${delta}${review.unit}`;
  const priorAverage = averageReps(review.prior);
  if (currentAverage == null || priorAverage == null) return `${weightText} · ${repText}`;
  const repDelta = Math.round((currentAverage - priorAverage) * 10) / 10;
  return `${weightText} · 平均次数${repDelta === 0 ? "持平" : `较前一周${repDelta > 0 ? "+" : ""}${repDelta}`}`;
}

type ReceiptPreviousEntry = NonNullable<Dashboard["receipt_previous"]>[number];
// W3.2: server-computed progression advice — the single server
// engine's verdicts, carried by getDashboard. The client formats
// them; it never derives a progression verdict itself.
type ProgressionAdviceEntry = NonNullable<Dashboard["progression_advice"]>[number];
type ReceiptAdviceEntry = NonNullable<Dashboard["receipt_advice"]>[number];
// W3.3: server-computed per-exercise trends (action_trends) — the
// client renders them; it computes no trend figure itself.
type ActionTrendEntry = NonNullable<Dashboard["action_trends"]>[number];
// W3.4: server-computed per-exercise frequency over the last 4
// complete weeks (week_frequency) — states and reasons included;
// the client renders them and derives no state of its own.
type WeekFrequencyData = NonNullable<Dashboard["week_frequency"]>;
type WeekFrequencyEntry = WeekFrequencyData["exercises"][number];
type WeekFrequencyCell = WeekFrequencyEntry["weeks"][number];
// W5.1: server-computed per-muscle-group facts for the last 7
// calendar days (muscle_heatmap, buildMuscleHeatmap in
// server/src/muscle-heatmap.ts) plus the static exercise ->
// muscle-group map (muscle_map) the heatmap, the guide diagram
// and the receipt all share — the client renders both and
// computes neither.
type MuscleHeatmapData = NonNullable<Dashboard["muscle_heatmap"]>;
type MuscleHeatmapEntry = MuscleHeatmapData["muscles"][number];
type MuscleMapEntry = NonNullable<Dashboard["muscle_map"]>[number];
// W6.1: server-computed planned weekly muscle-group coverage of
// the current plan (plan_coverage on getPlan, buildPlanCoverage in
// server/src/plan-coverage.ts) — the client renders it and
// computes no coverage figure of its own.
type PlanCoverageData = NonNullable<Plan["plan_coverage"]>;
type PlanCoverageEntry = PlanCoverageData["muscles"][number];
// W5.3: the owner's manually recorded body measurements
// (body_measurements, raw rows as stored) and the server-computed
// date-aligned comparison series (body_trends, buildBodyTrends in
// server/src/body-trends.ts) — the client renders both and
// computes no trend figure of its own.
type BodyMeasurementEntry = NonNullable<Dashboard["body_measurements"]>[number];
type BodyTrendsData = NonNullable<Dashboard["body_trends"]>;
type BodyTrendPoint = BodyTrendsData["points"][number];
type BodyTrendWeek = BodyTrendsData["weeks"][number];
// W3.5: server-computed conservative adjustment / recovery
// advisories (deload_advisory for the weekly review,
// receipt_deload_advisory for the completion receipt) — one
// structural shape for the card; the client renders them and
// derives no verdict of its own.
type DeloadAdvisoryCardData = {
  routine?: string;
  exercise_key: string;
  exercise_name: string;
  unit: Unit;
  suggested: boolean;
  declines: { metric: "completion_rate" | "volume"; values: [number, number, number] }[];
  signals: { kind: string; detail: string; value: number | null }[];
  session_metrics: {
    completed_at: string | null;
    completion_rate: number | null;
    volume: number | null;
    best_set_volume: number | null;
  }[];
  suggestion: string | null;
  reason: string;
  requires_confirmation: boolean;
  advisory_version: number;
};

// W4.2: the server's read-only recovery tip (readiness_tip) — the
// health dashboard's H2.1 readiness advice, cached through the
// internal sync channel and mapped server-side by
// buildReadinessTip. The client only formats it: it derives no
// tier, score or verdict of its own, and the tip never feeds the
// start flow, a prefill or a progression suggestion.
type ReadinessTipData = NonNullable<Dashboard["readiness_tip"]>;

// A missing score is stated as missing — never rendered as 0/10.
export function readinessTipScoreText(tip: ReadinessTipData): string {
  return tip.score == null ? "分数暂无（未产生分数，不按 0 计算）" : `准备度分数 ${tip.score}/10`;
}

// Symbol + label + numeric level together, plus the readiness
// status word — meaning never rides on colour alone.
export function readinessTipMetaLine(tip: ReadinessTipData): string {
  return `${tip.symbol} ${tip.label} · 第 ${tip.level} 档 · 准备度状态「${tip.status}」`;
}

// L1.1/L1.5: the advice source's persistent sync state, exactly as
// the server stored it. The client never infers completion from
// elapsed time — running / success / error are the server's words,
// and an unknown instant stays 未知.
type ReadinessSyncData = NonNullable<Dashboard["readiness_sync"]>;

export function readinessSyncStatusLine(sync?: ReadinessSyncData): string {
  if (!sync || sync.status === "idle") return "— 同步状态：还没有同步记录";
  if (sync.status === "running") return "⟳ 同步状态：正在同步健康看板的建议…";
  if (sync.status === "success") return `✓ 同步状态：成功${sync.result ? ` · ${sync.result}` : ""}`;
  return `✕ 同步状态：失败，可以重试${sync.error ? ` · ${sync.error}` : ""}`;
}

// The three times, always apart (L1.5): the advice's own data date
// (the payload's date field), the last successful sync, and this /
// the last attempt. Missing evidence reads 未知, never a guess.
export function readinessSyncTimeLines(tip: ReadinessTipData, sync?: ReadinessSyncData): string[] {
  const instant = (value: string | null | undefined) =>
    value ? `${formatDate(value)} ${formatClock(value)}` : "未知";
  const lines = [
    `数据日期：${tip.advice_date ?? "未知"}`,
    `最后成功同步：${instant(sync?.last_success_at)}`,
    `${sync?.status === "running" ? "本次尝试时间" : "上次尝试时间"}：${instant(sync?.last_attempt_at)}`,
  ];
  if (sync?.stale) lines.push(`⚠ 这条建议的数据已超过 24 小时，已过期（数据日期 ${tip.advice_date ?? "未知"}，早于洛杉矶的今天${sync.last_success_at ? `；最后成功同步 ${instant(sync.last_success_at)}` : ""}），可能不是今天的状态，请重新同步。`);
  return lines;
}

const CONFIDENCE_LABELS: Record<ProgressionAdviceEntry["confidence"], string> = {
  high: "高",
  medium: "中",
  low: "低",
};

// W3.2: phrase ONE server-engine verdict for the weekly review. The
// decision, suggested weight, reason and confidence all come from
// progression_advice; this function only formats them, converting
// the suggested weight into the review unit for display when the
// source record was kept in the other unit.
function recommendationFromAdvice(
  review: ExerciseReview,
  advice: ProgressionAdviceEntry,
) {
  const suggested = advice.suggested_weight == null
    ? null
    : advice.unit !== review.unit
      ? convertWeightValue(advice.suggested_weight, advice.unit, review.unit)
      : advice.suggested_weight;
  if (advice.decision === "increase" && suggested != null) {
    return `${review.name}：${advice.reason}，下次增至 ${suggested}${review.unit}`;
  }
  if (advice.decision === "reduce" && suggested != null) {
    return `${review.name}：${advice.reason}，下次降至 ${suggested}${review.unit}`;
  }
  if (advice.decision === "hold" && suggested != null) {
    return `${review.name}：${advice.reason}，下次保持 ${suggested}${review.unit}`;
  }
  return `${review.name}：数据不足，暂不做重量建议（${advice.reason}）`;
}

// W2.3: the basis line under each suggestion — the date and unit of
// the record the suggestion actually derives from (the comparable
// source workout), with the existing 已换算 marker when that source's
// unit differs from the review unit and its weights were converted.
function recommendationBasis(sourceCompletedAt: string | null, sourceUnit: Unit, reviewUnit: Unit) {
  const parts: string[] = [];
  if (sourceCompletedAt) parts.push(formatDate(sourceCompletedAt));
  parts.push(`${sourceUnit} 记录`);
  if (sourceUnit !== reviewUnit) parts.push("已换算");
  return `依据：${parts.join(" · ")}`;
}

function reviewRecommendation(
  review: ExerciseReview,
  progressionAdvice?: ProgressionAdviceEntry[],
): { text: string; basis: string | null } {
  // W3.2: the verdict is the server engine's, looked up by exercise
  // key in progression_advice — the same per-routine selection the
  // startWorkout prefill judges (W1-CONSISTENCY-001), now computed
  // once on the server. The week-over-week evidence above stays
  // display-only. No advice entry means the server had no comparable
  // session for this exercise; the line says 数据不足 instead of the
  // client deriving a verdict from the recent-workouts scan.
  const advice = progressionAdvice?.find((entry) => entry.exercise_key === review.key);
  if (!advice) {
    return { text: `${review.name}：数据不足，暂不做重量建议`, basis: null };
  }
  return {
    text: recommendationFromAdvice(review, advice),
    // W2.3: the date comes from the source workout's own completion
    // time (server-passed source_completed_at), never from the
    // review week or from "today". W3.2 appends the engine's
    // confidence and version so the verdict stays traceable.
    basis: `${recommendationBasis(advice.source_completed_at, advice.unit, review.unit)} · 置信度 ${CONFIDENCE_LABELS[advice.confidence]} · 引擎 v${advice.engine_version}`,
  };
}

// --- W4.3-D1: completion receipt derivation (pure) ---
// The receipt is built ONLY from the record read back by the finished
// workout's own id (getDashboard's receipt / receipt_previous fields)
// — never from the active workout's draft sets, and never from
// whichever record happens to be most recent. Per exercise it shows
// this workout's completed/total sets next to the most recent earlier
// same-routine, same-key record (supplied by the server's
// selectReceiptPrevious); a missing entry renders as 暂无可比记录.
// Counts come straight from the stored sets: uncompleted sets are
// counted as uncompleted, never zero-filled, and a real 0 completed
// count stays 0. The next-time suggestion is the server progression
// engine's verdict for THIS workout (getDashboard's receipt_advice,
// W3.2) — the client only phrases it, and when the engine had no
// reliable input (its "insufficient" verdict, or no advice entry)
// the line honestly reads 数据不足.
export type ReceiptExerciseLine = {
  key: string;
  name: string;
  completedSets: number;
  totalSets: number;
  incompleteSets: number;
  previous: { sourceDate: string; completedSets: number; totalSets: number } | null;
  suggestion: string;
  // W3.2: the engine's own reason behind the suggestion; null only
  // when the server sent no advice entry for the exercise at all.
  suggestionReason: string | null;
};

export function receiptExerciseLines(
  workout: Workout,
  previous: ReceiptPreviousEntry[] | undefined,
  advice?: ReceiptAdviceEntry[],
) {
  const lines: ReceiptExerciseLine[] = groupSets(workout.sets).map((exercise) => {
    const completedSets = exercise.sets.filter((set) => set.completed).length;
    const totalSets = exercise.sets.length;
    const entry = previous?.find((item) => item.exercise_key === exercise.key) ?? null;
    const adviceEntry = advice?.find((item) => item.exercise_key === exercise.key) ?? null;
    let suggestion: string;
    if (adviceEntry?.decision === "increase" && adviceEntry.suggested_weight != null) {
      suggestion = `下次增至 ${adviceEntry.suggested_weight}${workout.unit}`;
    } else if (adviceEntry?.decision === "reduce" && adviceEntry.suggested_weight != null) {
      suggestion = `下次降至 ${adviceEntry.suggested_weight}${workout.unit}`;
    } else if (adviceEntry?.decision === "hold" && adviceEntry.suggested_weight != null) {
      suggestion = completedSets < totalSets
        ? `下次维持 ${adviceEntry.suggested_weight}${workout.unit}，先完成全部 ${totalSets} 组`
        : `下次维持 ${adviceEntry.suggested_weight}${workout.unit}`;
    } else {
      suggestion = "数据不足";
    }
    return {
      key: exercise.key,
      name: exercise.name,
      completedSets,
      totalSets,
      incompleteSets: totalSets - completedSets,
      previous: entry
        ? { sourceDate: entry.source_completed_at, completedSets: entry.completed_sets, totalSets: entry.total_sets }
        : null,
      suggestion,
      suggestionReason: adviceEntry?.reason ?? null,
    };
  });
  return lines;
}

// W4.3-D1: the receipt's read-back phase. The read locates the record
// strictly by the finished workout's id; while it is in flight the
// receipt shows the intermediate 正在读取记录 state (draft set counts
// are never presented as saved counts), and any failure — transport
// error, or a successful response whose receipt is null — lands in
// the retryable 记录暂未读出 state. Retrying re-runs ONLY this read:
// it never calls completeWorkout again and never reactivates the
// finished record.
export type ReceiptReadPhase = "reading" | "unavailable" | "forbidden" | "ready";

export function receiptReadPhase(input: { isPending: boolean; isError: boolean; receiptFound: boolean; forbidden?: boolean }) {
  // L2.4: a forbidden read-back is its own state — it must not pose
  // as a retryable load failure or an empty record.
  const phase: ReceiptReadPhase = input.isPending
    ? "reading"
    : input.forbidden
      ? "forbidden"
      : input.isError || !input.receiptFound
        ? "unavailable"
        : "ready";
  return phase;
}

// --- W6.2 / H4.6: exercise -> muscle-group map (MUSCLE-MAP.md v2) ---
// The single shared mapping, copied verbatim from workout-log/
// MUSCLE-MAP.md map_version 2: all 42 stable exercise_keys with their
// primary (1–2) and secondary muscle groups — v2 adds the 11 keys the
// 2026-12-07 plan v2 (plan template version 8) introduced, which were
// missing from v1 and so counted nowhere in the heatmap / coverage.
// An unknown/custom key is explicitly unmapped — never guessed from a
// similar name. Both calf keys (calf-raise / home-calf-raise) ARE
// mapped (primary 小腿）; they only lack a demo image, which is a
// separate concern.
export type MuscleMapping = { primary: string[]; secondary: string[] };

export const MUSCLE_MAP_VERSION = 4;

export const MUSCLE_MAP: Record<string, MuscleMapping> = {
  "barbell-bench": { primary: ["胸"], secondary: ["肱三头肌", "肩前束"] },
  "overhead-press": { primary: ["肩前束", "肩中束"], secondary: ["肱三头肌", "核心"] },
  "incline-dumbbell-press": { primary: ["胸"], secondary: ["肩前束", "肱三头肌"] },
  dips: { primary: ["胸", "肱三头肌"], secondary: ["肩前束"] },
  "lateral-raise": { primary: ["肩中束"], secondary: ["斜方肌"] },
  "push-up-plus": { primary: ["前锯肌"], secondary: ["胸", "核心"] },
  "seated-chest-fly": { primary: ["胸"], secondary: ["肩前束"] },
  "machine-chest-press": { primary: ["胸"], secondary: ["肱三头肌", "肩前束"] },
  "cable-fly-low": { primary: ["胸"], secondary: ["肩前束"] },
  "dumbbell-lateral-raise": { primary: ["肩中束"], secondary: ["斜方肌"] },
  "seated-cable-curl": { primary: ["肱二头肌"], secondary: [] },
  "shoulder-flexed-curl": { primary: ["肱二头肌"], secondary: [] },
  "wide-lat-pulldown": { primary: ["背阔肌"], secondary: ["肱二头肌", "肩后束"] },
  "close-lat-pulldown": { primary: ["背阔肌"], secondary: ["肱二头肌"] },
  "neutral-lat-pulldown": { primary: ["背阔肌"], secondary: ["肱二头肌"] },
  "close-seated-row": { primary: ["背阔肌", "菱形肌"], secondary: ["肱二头肌", "斜方肌"] },
  "wide-seated-row": { primary: ["菱形肌", "肩后束"], secondary: ["背阔肌", "斜方肌"] },
  "wide-elbow-row": { primary: ["菱形肌", "肩后束"], secondary: ["背阔肌", "斜方肌"] },
  "straight-arm-pulldown": { primary: ["背阔肌"], secondary: ["肱三头肌"] },
  "smith-shoulder-press": { primary: ["肩前束", "肩中束"], secondary: ["肱三头肌"] },
  "front-raise": { primary: ["肩前束"], secondary: [] },
  "face-pull": { primary: ["肩后束"], secondary: ["斜方肌", "菱形肌"] },
  "reverse-pec-deck": { primary: ["肩后束"], secondary: ["斜方肌"] },
  "rope-curl": { primary: ["肱二头肌"], secondary: [] },
  "back-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["核心", "腘绳肌"] },
  "rhino-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["核心", "腘绳肌"] },
  "leg-press": { primary: ["股四头肌", "臀大肌"], secondary: ["腘绳肌", "小腿"] },
  "romanian-deadlift": { primary: ["腘绳肌", "臀大肌"], secondary: ["斜方肌", "核心"] },
  "bulgarian-split-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿", "核心"] },
  "lying-leg-curl": { primary: ["腘绳肌"], secondary: ["小腿"] },
  "seated-leg-extension": { primary: ["股四头肌"], secondary: [] },
  "calf-raise": { primary: ["小腿"], secondary: [] },
  "tibialis-raise": { primary: ["胫骨前肌"], secondary: [] },
  "supine-chin-tuck": { primary: ["颈深屈肌"], secondary: [] },
  "prone-ytw": { primary: ["斜方肌", "肩后束"], secondary: ["菱形肌", "胸椎伸展肌群"] },
  "side-external-rotation": { primary: ["肩后束"], secondary: [] },
  "thoracic-extension": { primary: ["胸椎伸展肌群"], secondary: [] },
  "single-leg-balance": { primary: ["小腿", "臀大肌"], secondary: ["核心"] },
  "home-bulgarian-split-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿", "核心"] },
  "bench-step-up": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿"] },
  "lateral-lunge": { primary: ["股四头肌", "臀大肌"], secondary: ["核心"] },
  "home-calf-raise": { primary: ["小腿"], secondary: [] },
  "wall-sit": { primary: ["股四头肌"], secondary: ["臀大肌"] },
  "dead-bug": { primary: ["核心"], secondary: [] },
  "side-plank": { primary: ["腹斜肌", "核心"], secondary: ["臀大肌"] },
};

// H4.6 receipt facts (pure): aggregate THIS workout's completed sets
// only, per muscle group. An exercise belonging to several muscle
// groups is counted under EACH of them (duplicate attribution), so
// the per-group set counts must never be added up into a whole-body
// total. Bodyweight / timed sets (weight null) still count as sets —
// this section reports set counts and exercise names only, never a
// volume, so a missing weight is never zero-filled. Exercises with no
// completed set contribute nothing; an exercise whose key has no
// mapping is listed once under unmapped （尚无映射）, never guessed.
export type MuscleGroupFact = { muscle: string; sets: number; exercises: string[] };
export type MuscleReceiptFacts = {
  primary: MuscleGroupFact[];
  secondary: MuscleGroupFact[];
  unmapped: string[];
};

export function muscleReceiptFacts(workout: Workout): MuscleReceiptFacts {
  const primary: MuscleGroupFact[] = [];
  const secondary: MuscleGroupFact[] = [];
  const unmapped: string[] = [];
  const addFact = (facts: MuscleGroupFact[], muscle: string, sets: number, name: string) => {
    const existing = facts.find((fact) => fact.muscle === muscle);
    if (existing) {
      existing.sets += sets;
      if (!existing.exercises.includes(name)) existing.exercises.push(name);
    } else {
      facts.push({ muscle, sets, exercises: [name] });
    }
  };
  for (const exercise of groupSets(workout.sets)) {
    const completedSets = exercise.sets.filter((set) => set.completed).length;
    if (completedSets === 0) continue;
    const mapping = MUSCLE_MAP[exercise.key];
    if (!mapping) {
      if (!unmapped.includes(exercise.name)) unmapped.push(exercise.name);
      continue;
    }
    for (const muscle of mapping.primary) addFact(primary, muscle, completedSets, exercise.name);
    for (const muscle of mapping.secondary) addFact(secondary, muscle, completedSets, exercise.name);
  }
  return { primary, secondary, unmapped };
}

// W2.3: the in-progress week layer, shown above the previous
// complete week's review. It reports ONLY what is already saved:
// each saved-completed session of this week (Monday through today)
// with its completed/total set counts, plus a totals line. The
// totals come from the server's full-week week_summaries bucket
// (currentWeekSummaryWithTotals): the detail list below is only the
// recent_workouts sample, so when the sample cannot show every
// session of the week a line says how many are not expanded, and
// when no full-week bucket is available the totals are labelled as
// sample counts instead of week totals. A workout still being
// recorded is named on its own line and never folded into the
// completed counts. With zero saved sessions it says exactly that —
// no inference about whether the user trained, and no suggestion. On
// the start page each session row is a button opening that record in
// History (the same focus mechanism the receipt uses); the compact
// variant on the active-workout page renders the same facts without
// the navigation.
function CurrentWeekProgress({ workouts, weekSummaries, activeWorkout, onOpenWorkout, compact }: {
  workouts: Workout[];
  weekSummaries?: readonly WeekSummary[] | null;
  activeWorkout?: Workout | null;
  onOpenWorkout?: (workoutId: number) => void;
  compact?: boolean;
}) {
  const summary = currentWeekSummaryWithTotals(workouts, weekSummaries);
  const title = `本周进行中 · ${compactDate(summary.start)}–${compactDate(summary.today)}`;
  return (
    <section className={`current-week${compact ? " current-week-compact" : ""}`} aria-label={title}>
      <div className="current-week-head">
        <h2>{title}</h2>
        {summary.hasFullTotals ? (
          summary.totalSessions > 0 ? (
            <span>已保存完成 {summary.totalSessions} 次 · 共 {summary.totalCompletedSets} 组</span>
          ) : null
        ) : summary.detailCount > 0 ? (
          <span>◐ 部分数据：最近样本内已保存完成 {summary.detailCount} 次 · 共 {summary.detailCompletedSets} 组（全周总数未确认）</span>
        ) : null}
      </div>
      {summary.sessions.length === 0 ? (
        summary.hasFullTotals && summary.totalSessions > 0 ? null : (
          <p className="current-week-empty">
            {summary.hasFullTotals ? "○ 暂无记录：本周暂无已保存完成记录（确实还没练完，不是读取失败）" : "◐ 部分数据：最近样本内暂无已保存完成记录（全周未确认）"}
          </p>
        )
      ) : (
        <ul className="current-week-list">
          {summary.sessions.map((workout) => {
            const label = `${formatDate(workout.completed_at ?? workout.started_at)} · ${ROUTINE_META[workout.routine].title} · 已完成 ${completedCount(workout)}/${workout.sets.length} 组`;
            return (
              <li key={workout.id}>
                {onOpenWorkout ? (
                  <button
                    type="button"
                    className="current-week-row"
                    aria-label={`查看记录：${label}`}
                    onClick={() => onOpenWorkout(workout.id)}
                  >
                    <span>{label}</span>
                    <span aria-hidden="true">›</span>
                  </button>
                ) : (
                  <span className="current-week-row">{label}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {summary.hasFullTotals && summary.missingDetailCount > 0 ? (
        <p className="current-week-note">◐ 部分数据：明细展示最近 {summary.detailCount} 条，其余 {summary.missingDetailCount} 条未在明细中展开（总数仍按全周计）</p>
      ) : null}
      {activeWorkout ? (
        <p className="current-week-active">正在记录：{ROUTINE_META[activeWorkout.routine].title}（未计入完成数）</p>
      ) : null}
      <ProvenanceNote id="currentWeek" missingNow={summary.hasFullTotals ? (summary.missingDetailCount > 0 ? `明细有 ${summary.missingDetailCount} 条未展开` : "无（全周总数与明细都在）") : "本周全周分桶缺失，只有最近样本"} />
    </section>
  );
}

// LIFE-DESIGN-001-B2B (4): merged "本周" block — the former
// 「本周进行中」 progress and 「本周安排」 schedule in ONE section.
// Default state: one progress-summary line + the 7 schedule rows
// (today marked ●). The per-session rows live behind an expansion
// that is collapsed on every open (no remembered state). Boundary,
// stated in the block heading: sessions completed this week appear
// ONLY here; History below lists only earlier records, so no record
// ever appears in both places. A this-week session row is itself a
// details element with the same detail content History rows carry
// (volume + per-exercise sets), keeping every record reachable.
function ThisWeekSection({ plan, workouts, weekSummaries, focus }: {
  plan: Plan | null;
  workouts: Workout[];
  weekSummaries?: readonly WeekSummary[] | null;
  focus: { id: number; n: number } | null;
}) {
  const summary = currentWeekSummaryWithTotals(workouts, weekSummaries);
  const today = todayScheduleIndex();
  const entries = plan ? [...plan.schedule].sort((a, b) => a.day_index - b.day_index) : [];
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const sessionsPanelId = useId();
  useEffect(() => {
    if (!focus) return;
    if (!summary.sessions.some((workout) => workout.id === focus.id)) return;
    setSessionsOpen(true);
    // The session's own details element carries the shared
    // history-workout-<id> anchor; open it and scroll to it once
    // the expansion above it is open.
    requestAnimationFrame(() => {
      const el = document.getElementById(`history-workout-${focus.id}`);
      if (el instanceof HTMLDetailsElement) {
        el.open = true;
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    // summary.sessions is derived from workouts each render; the
    // effect intentionally keys only on the focus nonce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const progressText = summary.hasFullTotals
    ? summary.totalSessions > 0
      ? `已保存完成 ${summary.totalSessions} 次 · 共 ${summary.totalCompletedSets} 组`
      : "○ 暂无记录：本周暂无已保存完成记录（确实还没练，不是读取失败）；按今天的计划开始第一次即可。"
    : summary.detailCount > 0
      ? `◐ 部分数据：最近样本内已保存完成 ${summary.detailCount} 次 · 共 ${summary.detailCompletedSets} 组（全周总数未确认，缺本周全周分桶，无法判断全周总量）`
      : "◐ 部分数据：最近样本内暂无已保存完成记录（全周未确认，缺本周全周分桶，不能断定本周一次没练）";

  return (
    <section className="this-week-section" aria-labelledby="this-week-title">
      <div className="section-heading">
        <h2 id="this-week-title">本周</h2>
        <span>{compactDate(summary.start)}–{compactDate(summary.today)}</span>
      </div>
      <p className="this-week-boundary">边界：本周（周一至今天）完成的训练只列在这里展开看；更早的记录只在「历史」页签的「最近训练」里，同一条不会出现两次。</p>
      <p className="this-week-summary">{progressText}</p>
      {entries.length > 0 ? (
        <ol className="schedule-list">
          {entries.map((entry) => {
            const isToday = entry.day_index === today;
            return (
              <li key={entry.day_index} className={`schedule-row${isToday ? " is-today" : ""}`} aria-current={isToday ? "date" : undefined}>
                <span className="schedule-day">{SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}</span>
                <span className="schedule-what">
                  <strong>{SCHEDULE_CODE_LABELS[entry.routine_code] ?? entry.routine_code}</strong>
                  {entry.note ? <small>{entry.note}</small> : null}
                </span>
                {isToday ? <span className="today-badge">● 今天</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {entries.length > 0 ? (
        <p className="schedule-note">出发周（12 月初）减量：健身房腿日量减约三成。</p>
      ) : null}
      <button
        type="button"
        className="this-week-toggle"
        aria-expanded={sessionsOpen}
        aria-controls={sessionsPanelId}
        onClick={() => setSessionsOpen((open) => !open)}
      >
        <span>本周会话明细</span>
        <span className="this-week-toggle-state">{sessionsOpen ? `收起 ▲` : `展开 ▼ · ${summary.sessions.length} 条`}</span>
      </button>
      {sessionsOpen ? (
        <div id={sessionsPanelId}>
          {summary.sessions.length === 0 ? (
            <p className="current-week-empty">本周暂无已保存完成记录</p>
          ) : (
            <div className="history-list">
              {summary.sessions.map((workout) => (
                <details className="history-row" key={workout.id} id={`history-workout-${workout.id}`}>
                  <summary>
                    <span className="history-date">{formatDate(workout.completed_at ?? workout.started_at)}</span>
                    <strong>{ROUTINE_META[workout.routine].label}</strong>
                    <span>{completedCount(workout)} 组</span>
                    <span>{formatDuration(workout.started_at, workout.completed_at)}</span>
                    <i aria-hidden="true">›</i>
                  </summary>
                  <div className="history-detail">
                    <p>总训练量 <strong>{Math.round(trainingVolume(workout)).toLocaleString("zh-CN")} {workout.unit}</strong></p>
                    {groupSets(workout.sets).map((exercise) => (
                      <div key={exercise.key}>
                        <span>{exercise.name}</span>
                        <span>{exercise.sets.filter((set) => set.completed).map((set) => `${set.weight ?? "自重"}×${set.reps ?? "—"}`).join(" / ") || "未完成"}</span>
                      </div>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          )}
          {summary.hasFullTotals && summary.missingDetailCount > 0 ? (
            <p className="current-week-note">◐ 部分数据：明细展示最近 {summary.detailCount} 条，其余 {summary.missingDetailCount} 条未在明细中展开（总数仍按全周计）</p>
          ) : null}
        </div>
      ) : null}
      <ProvenanceNote id="thisWeek" missingNow={summary.hasFullTotals ? (summary.missingDetailCount > 0 ? `明细有 ${summary.missingDetailCount} 条未展开` : "无（全周总数与明细都在）") : "本周全周分桶缺失，只有最近样本"} />
    </section>
  );
}

function WeeklyReview({ workouts, progressionAdvice, deloadAdvisory }: {
  workouts: Workout[];
  progressionAdvice?: ProgressionAdviceEntry[];
  // W3.5 (additive): server-computed conservative adjustment /
  // recovery advisories, rendered as suggestion cards under the
  // review — the progression_advice consumption point.
  deloadAdvisory?: DeloadAdvisoryCardData[];
}) {
  const { start, end } = previousCompleteWeek();
  const priorStart = new Date(start);
  priorStart.setDate(priorStart.getDate() - 7);
  const week = workoutsInRange(workouts, start, end);
  const priorWeek = workoutsInRange(workouts, priorStart, start);
  const sets = week.reduce((sum, workout) => sum + completedCount(workout), 0);
  const routines = new Set(week.map((workout) => workout.routine));
  const completeRound = GYM_ROUTINES.every((routine) =>
    week.some((workout) => workout.routine === routine && workout.sets.length > 0 && workout.sets.every((set) => set.completed)),
  );
  const missing = GYM_ROUTINES.filter((routine) => !routines.has(routine));
  const reviews = exerciseReviews(week, priorWeek);
  const recommendations = reviews.map((review) => reviewRecommendation(review, progressionAdvice));
  const endInclusive = new Date(end);
  endInclusive.setDate(endInclusive.getDate() - 1);

  return (
    <section className="weekly-review" aria-labelledby="weekly-review-title">
      <div className="review-header">
        <div>
          <p>上个完整周 · {compactDate(start)}–{compactDate(endInclusive)}</p>
          <h2 id="weekly-review-title">
            {week.length === 0 ? "暂无训练可复盘" : completeRound ? "按实际表现微调" : "先完成完整一轮"}
          </h2>
        </div>
        <span>{week.length} 次 · {sets} 组</span>
      </div>

      {week.length === 0 ? (
        <StateNote kind="empty">上个完整周确实没有已完成训练，不是读取失败；完成推、拉、腿各一练后，这里才有可复盘的依据。</StateNote>
      ) : missing.length > 0 || recommendations.some((r) => r.basis == null) ? (
        <StateNote kind="partial">
          已有记录照常复盘，但{missing.length > 0 ? `上周缺少 ${missing.map((routine) => ROUTINE_META[routine].label).join("、")}，无法判断完整一轮` : ""}{missing.length > 0 && recommendations.some((r) => r.basis == null) ? "；" : ""}{recommendations.some((r) => r.basis == null) ? `${recommendations.filter((r) => r.basis == null).length} 个动作没有服务器负荷建议条目，这些动作不给增减结论` : ""}。缺失不当 0。
        </StateNote>
      ) : null}
      <DeloadAdvisoryCards advisories={deloadAdvisory} />

      <details className="review-evidence">
        <summary>查看依据{reviews.length > 0 ? <span>{reviews.length} 个动作 · 含负荷建议</span> : <span>含负荷建议</span>}</summary>
        <div>
          <p className="review-body">
            {week.length === 0
              ? "上周一到周日没有完成记录。沿用当前安排，完成推、拉、腿各一练后再判断动作调整。"
              : completeRound
                ? "上周已完成推、拉、腿各一轮。负荷建议只看最近一次可比训练：全部组完成且都达到次数上限才增重，有组低于下限则建议降重，未完成则保持，无可比记录不给建议。"
                : `上周${routines.size > 0 ? `记录了 ${Array.from(routines).map((routine) => ROUTINE_META[routine].label).join("、")}` : "没有有效训练"}${missing.length > 0 ? `，缺少 ${missing.map((routine) => ROUTINE_META[routine].label).join("、")}` : "，但至少一次训练未完成全部组数"}；已记录动作仍按最近一次可比训练判断负荷：全部组完成且都达到次数上限才增重，有组低于下限则建议降重，未完成则保持，无可比记录不给建议。`}
          </p>
          {reviews.map((review) => (
            <p key={`${review.key}-${review.unit}`}>
              <strong>{review.name}</strong>
              <span>
                该复盘周 {review.completed}/{review.planned} 组 · {review.atTop} 组到上限
                {review.prior ? `；前周 ${review.prior.atTop}/${review.prior.completed} 组到上限` : "；前周无记录"}
              </span>
              <small>{weightTrend(review)}</small>
            </p>
          ))}
          <div className="review-change">
            <span>下次训练参考</span>
            {week.length === 0 ? (
              <>
                <strong>暂不新增动作</strong>
                <p>先补齐一轮推、拉、腿；空缺数据不当作训练短板，也不据此改动作。</p>
              </>
            ) : (
              <>
                <strong>动作结构不变，按最近一次可比训练调负荷</strong>
                <ul>
                  {recommendations.map((recommendation) => (
                    <li key={recommendation.text}>
                      {recommendation.text}
                      {recommendation.basis ? <span className="review-basis">{recommendation.basis}</span> : null}
                    </li>
                  ))}
                </ul>
                <p>
                  {completeRound
                    ? "增重幅度与训练预填一致：lb +5、kg +2.5。只有连续几周仍出现明确短板，才考虑替换或新增动作。"
                    : "未练到的训练日不当作短板；先补齐完整一轮，再考虑替换或新增动作。"}
                </p>
              </>
            )}
          </div>
        </div>
      </details>
      <ProvenanceNote id="weeklyReview" missingNow={[missing.length > 0 ? `上周样本里缺少 ${missing.map((routine) => ROUTINE_META[routine].label).join("、")}` : null, recommendations.some((r) => r.basis == null) ? `${recommendations.filter((r) => r.basis == null).length} 个动作没有服务器建议条目` : null].filter(Boolean).join("；") || "无已知的（样本外是否还有记录未知）"} />
    </section>
  );
}

// --- W3.5: conservative adjustment / recovery advisory cards ---
// Rendered ONLY from the server's deload advisories
// (deload_advisory at the weekly review, receipt_deload_advisory
// on the completion receipt): an entry renders as a card only when
// advisory.suggested is true — the server has already judged both
// gates (two consecutive declines + a strain signal). The card
// states the triggering facts with numbers, offers the
// conservative suggestion, and is display-only: 确认采纳 records
// nothing but the user's own acknowledgement in this view, 忽略
// dismisses the card, and neither path changes any plan, template
// or weight. Meaning rides on the ▼ symbol + text + numbers,
// never on colour alone.
const ADVISORY_SESSION_LABELS = ["最近一次", "上一次", "再上一次"];

function DeloadAdvisoryCards({ advisories }: { advisories?: DeloadAdvisoryCardData[] }) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const visible = (advisories ?? []).filter((advisory) => advisory.suggested);
  if (visible.length === 0) return null;
  const cardKey = (advisory: DeloadAdvisoryCardData) => `${advisory.routine ?? ""}:${advisory.exercise_key}`;
  return (
    <div className="deload-cards">
      {visible.map((advisory) => {
        const key = cardKey(advisory);
        if (dismissed.has(key)) return null;
        const isConfirmed = confirmed.has(key);
        return (
          <article className="deload-card" key={key} aria-label={`保守调整建议：${advisory.exercise_name}`}>
            <h3 className="deload-card-title">
              <span aria-hidden="true">▼</span> 保守调整建议 · {advisory.exercise_name}
            </h3>
            <p className="deload-card-rule">
              口径：同一动作最近三次记录中，完成率或总容量连续两次走低，且同时出现高 RPE（≥ 9）、低 RIR（≤ 1）、疼痛标记或低 readiness（&lt; 2）之一时才建议；单次状态差不触发。建议版本 v{advisory.advisory_version}。
            </p>
            <ul className="deload-card-facts">
              {advisory.declines.map((decline) => (
                <li key={decline.metric}>
                  {decline.metric === "completion_rate"
                    ? `完成率连续走低：${decline.values.map((value) => `${Math.round(value * 100)}%`).join(" → ")}（由早到晚）`
                    : `总容量连续走低：${decline.values.map((value) => `${value}`).join(" → ")} ${advisory.unit}（由早到晚）`}
                </li>
              ))}
              {advisory.session_metrics.map((metrics, index) => (
                <li key={`${key}-session-${index}`}>
                  {ADVISORY_SESSION_LABELS[index] ?? `第 ${index + 1} 次`}
                  {metrics.completed_at ? ` · ${formatDate(metrics.completed_at)}` : ""}
                  {metrics.completion_rate != null ? ` · 完成率 ${Math.round(metrics.completion_rate * 100)}%` : ""}
                  {metrics.volume != null ? ` · 总容量 ${metrics.volume} ${advisory.unit}` : ""}
                  {metrics.best_set_volume != null ? ` · ★ 最佳组 ${metrics.best_set_volume} ${advisory.unit}` : ""}
                </li>
              ))}
              {advisory.signals.map((signal) => (
                <li key={signal.kind}>信号：{signal.detail}</li>
              ))}
            </ul>
            <p className="deload-card-reason">{advisory.reason}</p>
            {advisory.suggestion ? <p className="deload-card-suggestion">建议：{advisory.suggestion}</p> : null}
            <p className="deload-card-note">
              只展示建议，不会自动修改任何训练计划；点「确认采纳」只是记下你已确认（本页状态，不写入计划），下次训练时请按建议手动调整；点「忽略」关闭这张卡。
            </p>
            {isConfirmed ? (
              <p className="deload-card-confirmed" role="status">✓ 已确认采纳（计划未自动修改）</p>
            ) : null}
            <div className="deload-card-actions">
              {!isConfirmed ? (
                <button
                  type="button"
                  className="deload-card-confirm"
                  aria-label={`确认采纳 ${advisory.exercise_name} 的保守调整建议`}
                  onClick={() => setConfirmed((prev) => new Set(prev).add(key))}
                >
                  确认采纳
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`忽略 ${advisory.exercise_name} 的保守调整建议`}
                onClick={() => setDismissed((prev) => new Set(prev).add(key))}
              >
                忽略
              </button>
            </div>
            <ProvenanceNote id="deload" missingNow={[...advisory.session_metrics.flatMap((metrics, index) => [
                metrics.completion_rate == null ? `${ADVISORY_SESSION_LABELS[index] ?? `第 ${index + 1} 次`}完成率为空` : null,
                metrics.volume == null ? `${ADVISORY_SESSION_LABELS[index] ?? `第 ${index + 1} 次`}总容量为空` : null,
                metrics.best_set_volume == null ? `${ADVISORY_SESSION_LABELS[index] ?? `第 ${index + 1} 次`}最佳组为空` : null,
                metrics.completed_at == null ? `${ADVISORY_SESSION_LABELS[index] ?? `第 ${index + 1} 次`}完成时间为空` : null,
              ]).filter(Boolean), "readiness 分数本页未传入"].join("；")} />
          </article>
        );
      })}
    </div>
  );
}

// --- W4.2: read-only recovery tip (start page) ---
// Renders ONLY the server's readiness_tip: the tier (symbol +
// text label + numeric level, never colour alone), the one-line
// trigger basis, and — for the insufficient tier above all —
// every missing signal named, with absent numbers left absent
// (a null score reads 分数暂无, never 0). The section is display
// only: its single control starts a re-sync of the advice itself;
// nothing here calls startWorkout, updateSet or updatePlan, and
// the tip never changes a weight, a set count, a completion state
// or a progression suggestion.
function ReadinessTipSection({ tip, sync }: { tip?: ReadinessTipData; sync?: ReadinessSyncData }) {
  const queryClient = useQueryClient();
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const refresh = useMutation({
    mutationFn: () => api.refreshReadinessTip({}),
    // L1.2: re-read the server's persistent state at once; the
    // dashboard query then polls ONLY while that state says
    // running. No fixed-duration timer ever pretends the sync
    // finished.
    onSuccess: (result) => {
      setSyncNote(result.accepted ? null : `✕ ${result.message} 已显示的建议未改动，请再点「同步恢复提示」重试。`);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: () => setSyncNote("✕ 恢复提示同步没能启动；已显示的建议未改动，请再点「同步恢复提示」重试。"),
  });
  if (!tip) {
    return (
      <section className="readiness-tip" aria-label="恢复提示">
        <p className="readiness-tip-kicker">恢复提示 · 来自健康看板今日准备度建议</p>
        <StateNote kind="partial">这次读取没有带回恢复提示，无法判断今天的准备度；训练计划与记录不受影响，刷新页面可再读一次。</StateNote>
      </section>
    );
  }
  const facts: string[] = [readinessTipScoreText(tip)];
  facts.push(tip.confidence != null ? `置信度${tip.confidence}` : "置信度暂无");
  facts.push(tip.signal_count != null ? `可用信号 ${tip.signal_count} 项` : "可用信号数暂无");
  return (
    <section className="readiness-tip" aria-label="恢复提示">
      <p className="readiness-tip-kicker">恢复提示 · 来自健康看板今日准备度建议</p>
      <div className="readiness-tip-main">
        <span className="readiness-tip-symbol" aria-hidden="true">{tip.symbol}</span>
        <span className="readiness-tip-label">{tip.label}</span>
        <span className="readiness-tip-level">第 {tip.level} 档 · 状态「{tip.status}」</span>
      </div>
      <p className="readiness-tip-facts">{facts.join(" · ")}</p>
      <p className="readiness-tip-headline">{tip.headline}</p>
      <p className="readiness-tip-trigger">依据：{tip.trigger}</p>
      {tip.missing_signals.length > 0 ? (
        <>
        {tip.score == null && (tip.signal_count ?? 0) === 0 ? (
          <StateNote kind="empty">健康看板的建议还没有同步到这里，确实没有可用信号，不是读取失败；点下方「同步恢复提示」可同步一次。</StateNote>
        ) : (
          <StateNote kind="partial">已有信号照常显示，但下面这些信号缺失，准备度结论因此不完整；缺失不当 0。</StateNote>
        )}
        <ul className="readiness-tip-missing" aria-label="缺失信号">
          {tip.missing_signals.map((missing) => <li key={missing}>缺失：{missing}</li>)}
        </ul>
        </>
      ) : null}
      {tip.reasons.length > 1 ? (
        <details className="readiness-tip-reasons">
          <summary>全部依据（{tip.reasons.length} 条）</summary>
          <ul>
            {tip.reasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </details>
      ) : null}
      <p className="readiness-tip-note">
        只读提示（v{tip.tip_version}）：不会自动修改重量、组数、完成状态或训练计划，也不会改变下方的负荷建议；是否调整由你看完后自己决定。
      </p>
      <p className="readiness-tip-sync" role="status">{readinessSyncStatusLine(sync)}</p>
      <ul className="readiness-tip-times" aria-label="建议同步时间">
        {readinessSyncTimeLines(tip, sync).map((line) => <li key={line}>{line}</li>)}
      </ul>
      <button
        type="button"
        className="readiness-tip-refresh"
        aria-label="同步恢复提示"
        onClick={() => refresh.mutate()}
        disabled={refresh.isPending || sync?.status === "running"}
      >
        {refresh.isPending || sync?.status === "running" ? "⟳ 正在同步…" : sync?.status === "error" ? "重试同步恢复提示" : "同步恢复提示"}
      </button>
      {syncNote ? <p className="readiness-tip-status" role="status">{syncNote}</p> : null}
      <ProvenanceNote id="readiness" missingNow={[tip.score == null ? "分数" : null, tip.confidence == null ? "置信度" : null, tip.signal_count == null ? "可用信号数" : null, tip.advice_date == null ? "数据日期" : null, sync?.last_success_at ? null : "最后成功同步时间", sync?.last_attempt_at ? null : "尝试时间", ...tip.missing_signals].filter(Boolean).join("、") || "无"} />
    </section>
  );
}

// --- W4.3-D1: completion receipt (start page, non-blocking) ---
// Shown at the top of the start page after a workout finishes. Its
// recovery strategy after a page refresh is deliberate and narrow:
// the receipt exists only in App state, keyed by the exact workoutId
// this session's completeWorkout finished — a refresh drops the
// receipt entirely (the record itself stays in the history below),
// and nothing ever reconstructs a receipt from "the most recent
// record", which could silently be a different workout. Dismissing
// the receipt writes no business data.
function CompletionReceipt({ workoutId, onClose, onViewRecord }: {
  workoutId: number;
  onClose: () => void;
  onViewRecord: (workoutId: number) => void;
}) {
  // Read-back by id only (see receiptReadPhase): this query is the
  // sole source of every number the receipt shows.
  const query = useQuery({
    queryKey: ["workout-receipt", workoutId],
    queryFn: () => api.getDashboard({ recent_limit: 20, receipt_workout_id: workoutId }),
    retry: false,
  });
  const receipt = query.data?.receipt ?? null;
  const phase = receiptReadPhase({
    isPending: query.isPending,
    isError: query.isError,
    receiptFound: receipt != null,
    forbidden: query.data?.forbidden === true,
  });

  if (phase === "reading") {
    return (
      <section className="receipt-card" aria-label="训练完成回执">
        <p className="receipt-status" role="status">⟳ 加载中：✓ 已保存：训练已结束，正在读取记录…</p>
        <p className="receipt-note">组数以读回的已存记录为准。</p>
      </section>
    );
  }

  if (phase === "forbidden") {
    return (
      <section className="receipt-card" aria-label="训练完成回执">
        <StateNote kind="forbidden">无权查看这次训练的回执，没有显示任何训练数据；这不是读取失败，也不是记录不存在。</StateNote>
        <div className="receipt-actions">
          <button type="button" onClick={onClose}>关闭回执</button>
        </div>
      </section>
    );
  }

  if (phase === "unavailable" || !receipt) {
    return (
      <section className="receipt-card" aria-label="训练完成回执">
        {query.isError ? (
          <p className="receipt-status" role="alert">✕ 读取失败：记录暂未读出（这次回执的回读请求失败，页面其余数据仍在显示）</p>
        ) : (
          <p className="receipt-status" role="status">○ 暂无记录：记录暂未读出（这次读取成功，但没有找到这条训练记录，不是请求错误）</p>
        )}
        <p className="receipt-note">训练已结束。重新读取只会再读一次这次记录，不会再次结束训练，也不会把记录恢复为进行中。</p>
        <div className="receipt-actions">
          <button
            type="button"
            className="receipt-primary"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            {query.isFetching ? "正在重新读取…" : "重新读取"}
          </button>
          <button type="button" onClick={onClose}>关闭回执</button>
        </div>
      </section>
    );
  }

  const workout = receipt;
  const lines = receiptExerciseLines(workout, query.data?.receipt_previous, query.data?.receipt_advice);
  const muscleFacts = muscleReceiptFacts(workout);
  const doneTotal = completedCount(workout);
  const totalSets = workout.sets.length;
  const incompleteTotal = totalSets - doneTotal;
  const completedAt = workout.completed_at ?? workout.started_at;
  return (
    <section className="receipt-card" aria-labelledby="receipt-title">
      <div className="receipt-head">
        <div>
          <p className="receipt-kicker">✓ 已保存 · 训练完成回执</p>
          <h2 id="receipt-title">{ROUTINE_META[workout.routine].title}训练</h2>
          <p className="receipt-dates">
            训练日 {formatDate(workout.started_at)} · 实际完成 {formatDate(completedAt)} {formatClock(completedAt)}
            {workout.plan_version != null ? <> · 模板 v{workout.plan_version}</> : null}
          </p>
        </div>
        <button type="button" className="receipt-close" aria-label="关闭回执" onClick={onClose}>关闭</button>
      </div>
      <p className="receipt-total">
        已完成 {doneTotal} / {totalSets} 组
        {incompleteTotal > 0 ? <span className="receipt-incomplete"> · {incompleteTotal} 组未完成</span> : null}
      </p>
      {workout.session_rpe != null || workout.pain_flags.length > 0 || workout.session_notes ? (
        <div className="receipt-session">
          <h3>本次训练感受</h3>
          {workout.session_rpe != null ? <p>整体强度 RPE {workout.session_rpe} / 10</p> : null}
          {workout.pain_flags.length > 0 ? (
            <p>疼痛 / 动作异常：{workout.pain_flags.map((flag) => painFlagLabel(flag)).join("、")}</p>
          ) : null}
          {workout.session_notes ? <p>备注：{workout.session_notes}</p> : null}
        </div>
      ) : null}
      <ul className="receipt-lines">
        {lines.map((line) => (
          <li key={line.key}>
            <strong>{line.name}</strong>
            <span>
              本次 {line.completedSets}/{line.totalSets} 组
              {line.incompleteSets > 0 ? `（${line.incompleteSets} 组未完成）` : ""}
            </span>
            <span>
              {line.previous
                ? `上次 ${formatDate(line.previous.sourceDate)} · ${line.previous.completedSets}/${line.previous.totalSets} 组`
                : "暂无可比记录"}
            </span>
            <span className="receipt-suggestion">建议：{line.suggestion}</span>
            {line.suggestionReason ? <span className="receipt-suggestion-reason">{line.suggestionReason}</span> : null}
          </li>
        ))}
      </ul>
      {lines.some((line) => line.previous == null || line.suggestion === "数据不足") ? (
        <StateNote kind="partial">
          本次记录照常显示，但{lines.some((line) => line.previous == null) ? `${lines.filter((line) => line.previous == null).map((line) => line.name).join("、")}暂无可比记录，无法判断与上次的差别` : ""}{lines.some((line) => line.previous == null) && lines.some((line) => line.suggestion === "数据不足") ? "；" : ""}{lines.some((line) => line.suggestion === "数据不足") ? `${lines.filter((line) => line.suggestion === "数据不足").map((line) => line.name).join("、")}数据不足，不给下次重量建议` : ""}。缺失不当 0。
        </StateNote>
      ) : null}
      <DeloadAdvisoryCards advisories={query.data?.receipt_deload_advisory} />
      <div className="receipt-muscles">
        <h3>本次训练肌群事实</h3>
        {muscleFacts.primary.length === 0 && muscleFacts.secondary.length === 0 && muscleFacts.unmapped.length === 0 ? (
          <p className="receipt-muscles-empty">本次没有已完成组，暂无肌群事实。</p>
        ) : (
          <>
            {muscleFacts.primary.length > 0 ? (
              <ul className="receipt-muscle-list">
                {muscleFacts.primary.map((fact) => (
                  <li key={`primary-${fact.muscle}`}>
                    <span><span aria-hidden="true">●</span> 主要 · {fact.muscle}</span>
                    <span>{fact.sets} 组 · {fact.exercises.join("、")}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {muscleFacts.secondary.length > 0 ? (
              <ul className="receipt-muscle-list">
                {muscleFacts.secondary.map((fact) => (
                  <li key={`secondary-${fact.muscle}`}>
                    <span><span aria-hidden="true">○</span> 次要 · {fact.muscle}</span>
                    <span>{fact.sets} 组 · {fact.exercises.join("、")}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {muscleFacts.unmapped.length > 0 ? (
              <p className="receipt-muscles-unmapped">尚无映射：{muscleFacts.unmapped.join("、")}</p>
            ) : null}
          </>
        )}
        <p className="receipt-muscles-note">口径：只统计已完成组；同一动作可同时计入多个肌群（重复归属），各肌群组数不可相加为总容量。</p>
      </div>
      <div className="receipt-actions">
        <button type="button" className="receipt-primary" onClick={() => onViewRecord(workout.id)}>
          查看本次记录
        </button>
      </div>
      <ProvenanceNote id="receipt" missingNow={[lines.some((line) => line.previous == null) ? `暂无可比记录：${lines.filter((line) => line.previous == null).map((line) => line.name).join("、")}` : null, lines.some((line) => line.suggestion === "数据不足") ? `建议数据不足：${lines.filter((line) => line.suggestion === "数据不足").map((line) => line.name).join("、")}` : null, muscleFacts.unmapped.length > 0 ? `尚无映射：${muscleFacts.unmapped.join("、")}` : null, workout.plan_version == null ? "模板版本未知" : null, workout.session_rpe == null ? "整场 RPE 未记录" : null].filter(Boolean).join("；") || "无"} />
    </section>
  );
}

// --- L2.2: modal dialog keyboard focus (presentation only) ---
// Focus candidates are queried from the live dialog on EVERY Tab, so
// dynamically expanded content (for example 「练到哪里」) and controls
// that become hidden or disabled are reflected immediately. The pure
// target decision is exported for the rerunnable validator; the DOM
// helpers only apply that decision.
export const DIALOG_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=\"hidden\"])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable=\"false\"])",
  "[tabindex]:not([tabindex=\"-1\"])",
].join(", ");

export function isDialogFocusable(element: HTMLElement): boolean {
  if (!element.isConnected || element.tabIndex < 0) return false;
  if ((element as HTMLButtonElement).disabled) return false;
  if (element.closest("[hidden], [inert], [aria-hidden=\"true\"], fieldset[disabled]")) return false;
  if (element.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && style.visibility !== "collapse";
}

export function dialogFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR))
    .filter(isDialogFocusable);
}

export function dialogTabTarget<T>(
  focusable: readonly T[],
  active: T | null | undefined,
  backwards: boolean,
): T | null {
  if (focusable.length === 0) return null;
  const currentIndex = active == null ? -1 : focusable.indexOf(active);
  if (currentIndex < 0) {
    return (backwards ? focusable[focusable.length - 1] : focusable[0]) ?? null;
  }
  const nextIndex = backwards
    ? (currentIndex - 1 + focusable.length) % focusable.length
    : (currentIndex + 1) % focusable.length;
  return focusable[nextIndex] ?? null;
}

export function focusInitialDialogElement(container: HTMLElement): HTMLElement {
  const target = dialogFocusableElements(container)[0] ?? container;
  target.focus({ preventScroll: true });
  return target;
}

export function handleDialogKeyDown(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">,
  container: HTMLElement | null,
  activeElement: Element | null,
  onClose: () => void,
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return true;
  }
  if (event.key !== "Tab" || !container) return false;
  event.preventDefault();
  const focusable = dialogFocusableElements(container);
  const active = focusable.find((element) => element === activeElement) ?? null;
  const target = dialogTabTarget(focusable, active, event.shiftKey) ?? container;
  target.focus();
  return true;
}

export function restoreDialogTrigger(trigger: HTMLElement | null): boolean {
  if (!trigger || !trigger.isConnected || (trigger as HTMLButtonElement).disabled) return false;
  if (trigger.closest("[hidden], [inert], [aria-hidden=\"true\"], fieldset[disabled]")) return false;
  if (trigger.getClientRects().length === 0) return false;
  const style = window.getComputedStyle(trigger);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
  trigger.focus({ preventScroll: true });
  return true;
}

function ExerciseGuideDialog({ guide, exerciseKey, trigger, onClose }: { guide: ExerciseGuide; exerciseKey: string; trigger: HTMLElement | null; onClose: () => void }) {
  const muscleMapping = MUSCLE_MAP[exerciseKey];
  // 「练到哪里」 (primary/secondary muscle text + front/back diagram)
  // is secondary reference material: collapsed by default so the
  // demonstration and the cue points lead the dialog.
  const [musclesOpen, setMusclesOpen] = useState(false);
  const musclesPanelId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    // W2.2: capture the underlying view's scroll position before
    // the body scroll lock; some browsers drop or shift scrollY
    // while the body is locked, so closing restores it explicitly
    // (the view's own scroll listener then re-saves the same value
    // under its view key).
    const scrollYAtOpen = window.scrollY;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // L2.2: the close button is the first live focusable control;
    // if a future dialog state has none, the labelled container
    // itself (tabIndex -1) receives focus instead of the page
    // behind the modal. This mount-only effect deliberately does
    // not depend on the inline onClose callback: timer-driven
    // parent renders must never steal focus back or replay the
    // scroll lock/restore while the dialog is open.
    if (dialogRef.current) focusInitialDialogElement(dialogRef.current);
    const onKeyDown = (event: KeyboardEvent) => {
      handleDialogKeyDown(event, dialogRef.current, document.activeElement, () => onCloseRef.current());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.scrollTo(0, scrollYAtOpen);
      // Every close path (Escape, close button and backdrop)
      // unmounts through this cleanup. Restore the exact button
      // that opened the dialog after the scroll position is back;
      // a removed, disabled or hidden trigger is a safe no-op.
      restoreDialogTrigger(trigger);
    };
    // The trigger is captured when this dialog instance opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="guide-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section ref={dialogRef} className="guide-dialog" role="dialog" aria-modal="true" aria-labelledby="guide-title" tabIndex={-1}>
        <div className="guide-topbar">
          <div>
            <p>动作要领</p>
            <h2 id="guide-title">{guide.title}</h2>
          </div>
          <button type="button" aria-label="关闭动作要领" onClick={onClose}>×</button>
        </div>
        <p className="guide-focus">{guide.focus}</p>
        {/* Order: demonstration first (real photo/video frames),
            then the cue points; the muscle text + diagram live in
            the collapsed 「练到哪里」 section below. */}
        {guide.demo ? <ExerciseDemoView demo={guide.demo} name={guide.title} /> : null}
        {guide.video ? (
          <a className="video-link" href={guide.video} target="_blank" rel="noreferrer">
            <span aria-hidden="true">▶</span>
            <span><strong>看真人教学视频</strong><small>{guide.source} · 在 YouTube 打开</small></span>
            <i aria-hidden="true">↗</i>
          </a>
        ) : null}
        <div className="guide-section">
          <h3>起始位置</h3>
          <p>{guide.setup}</p>
        </div>
        <div className="guide-grid">
          <div>
            <h3>记住这三点</h3>
            <ol>{guide.cues.map((cue) => <li key={cue}>{cue}</li>)}</ol>
          </div>
          <div>
            <h3>常见错误</h3>
            <ul>{guide.mistakes.map((mistake) => <li key={mistake}>{mistake}</li>)}</ul>
          </div>
        </div>
        <div className="guide-section guide-muscles">
          <button
            type="button"
            className="guide-muscles-toggle"
            aria-expanded={musclesOpen}
            aria-controls={musclesPanelId}
            onClick={() => setMusclesOpen((open) => !open)}
          >
            <span>练到哪里</span>
            <span className="guide-muscles-toggle-state">{musclesOpen ? "收起 ▲" : "展开 ▼"}</span>
          </button>
          {musclesOpen ? (
            <div id={musclesPanelId} className="guide-muscles-body">
              {muscleMapping ? (
                <>
                  <p><span aria-hidden="true">●</span> 主要：{muscleMapping.primary.join("、")}</p>
                  <p><span aria-hidden="true">○</span> 次要：{muscleMapping.secondary.length > 0 ? muscleMapping.secondary.join("、") : "—"}</p>
                </>
              ) : (
                <p>尚无映射</p>
              )}
              {/* W6.2 muscle diagram: front/back outlines painted from
                  this same mapping only; renders 暂无肌群图 when the key
                  is unmapped or no muscle name resolves to a region. */}
              <MuscleDiagramView mapping={muscleMapping} />
              <ProvenanceNote id="exerciseMuscles" />
            </div>
          ) : null}
        </div>
        <p className="guide-safety">动作疼痛时立即停止；视频用于学习动作，不替代现场教练或医疗建议。</p>
      </section>
    </div>
  );
}

// --- W-UI-001 / W0.1 / W0.2: per-set autosave state machine (pure) ---
// A set's draft is autosaved on blur / Enter / short debounce instead of
// only when the completed toggle is flipped. Status is explicit text
// (dirty / saving / saved / error), never colour alone. Saves carry a
// per-set increasing sequence number: only the latest issued save may
// move the status, so a slow earlier response arriving after a newer
// save cannot flip the row back to saved/error. A server refresh only
// adopts new values while the row is clean (saved); dirty / saving /
// error drafts are never overwritten by a refetch.
// W3.1: the draft also carries the optional RIR (0–5, "" = not
// recorded). It rides the exact same autosave chain as weight/reps.
export type SetDraft = { weight: string; reps: string; rir: string; completed: boolean };
export type SetSaveStatus = "saved" | "dirty" | "saving" | "error";
export type SetSaveMachine = {
  confirmed: SetDraft;
  draft: SetDraft;
  status: SetSaveStatus;
  seq: number;
  inflightSeq: number | null;
  inflightDraft: SetDraft | null;
};

export function setDraftFromSet(set: WorkoutSet): SetDraft {
  return {
    weight: set.weight == null ? "" : String(set.weight),
    reps: set.reps == null ? "" : String(set.reps),
    rir: set.rir == null ? "" : String(set.rir),
    completed: set.completed,
  };
}

export function sameSetDraft(a: SetDraft, b: SetDraft): boolean {
  return a.weight === b.weight && a.reps === b.reps && a.rir === b.rir && a.completed === b.completed;
}

// W3.1: a RIR draft is valid only as "" (not recorded) or one digit
// 0–5. The input accepts nothing else, so an out-of-range value can
// never reach the save chain; the server re-validates regardless.
export function isValidRirDraft(value: string): boolean {
  return value === "" || /^[0-5]$/.test(value);
}

export function initSetSaveMachine(set: WorkoutSet): SetSaveMachine {
  const draft = setDraftFromSet(set);
  return { confirmed: draft, draft, status: "saved", seq: 0, inflightSeq: null, inflightDraft: null };
}

export function setSaveBlocked(machine: SetSaveMachine): boolean {
  return machine.draft.completed && machine.draft.reps.trim() === "";
}

export function editSetDraft(machine: SetSaveMachine, draft: SetDraft): SetSaveMachine {
  let status: SetSaveStatus;
  if (machine.inflightDraft) {
    // A write is in flight: only the exact in-flight payload reads as
    // saving. Anything else is dirty — including reverting to the old
    // confirmed values, which must never read as saved while the write
    // is still undecided.
    status = sameSetDraft(draft, machine.inflightDraft) ? "saving" : "dirty";
  } else if (sameSetDraft(draft, machine.confirmed)) {
    status = "saved";
  } else {
    status = "dirty";
  }
  return { ...machine, draft, status };
}

export type BeginSetSaveResult = { machine: SetSaveMachine; seq: number };

export function beginSetSave(machine: SetSaveMachine): BeginSetSaveResult | null {
  if (sameSetDraft(machine.draft, machine.confirmed)) return null;
  if (setSaveBlocked(machine)) return null;
  const seq = machine.seq + 1;
  return {
    machine: { ...machine, status: "saving", seq, inflightSeq: seq, inflightDraft: machine.draft },
    seq,
  };
}

export function applySetSaveSuccess(machine: SetSaveMachine, seq: number): SetSaveMachine {
  if (seq !== machine.seq || machine.inflightDraft == null) return machine;
  const confirmed = machine.inflightDraft;
  return {
    ...machine,
    confirmed,
    status: sameSetDraft(machine.draft, confirmed) ? "saved" : "dirty",
    inflightSeq: null,
    inflightDraft: null,
  };
}

export function applySetSaveFailure(machine: SetSaveMachine, seq: number): SetSaveMachine {
  if (seq !== machine.seq || machine.inflightDraft == null) return machine;
  const failedDraft = machine.inflightDraft;
  return {
    ...machine,
    status: sameSetDraft(machine.draft, failedDraft) ? "error" : "dirty",
    inflightSeq: null,
    inflightDraft: null,
  };
}

export function adoptServerDraft(machine: SetSaveMachine, serverDraft: SetDraft): SetSaveMachine {
  if (machine.status !== "saved") return machine;
  return { ...machine, confirmed: serverDraft, draft: serverDraft };
}

export function setSaveStatusLabel(status: SetSaveStatus): string {
  if (status === "dirty") return "未保存";
  if (status === "saving") return "保存中…";
  if (status === "error") return "保存失败";
  return "已保存";
}

export function hasUnsavedSetStatus(statuses: SetSaveStatus[]): boolean {
  return statuses.some((status) => status !== "saved");
}

// --- W3.1: session finish self-report (pure) ---
// The finish panel's pain / form-flag vocabulary. Keys must match
// the server's PAIN_FLAG_KEYS in server/src/actions.ts; labels are
// display-only.
export const PAIN_FLAG_OPTIONS: { key: string; label: string }[] = [
  { key: "shoulder", label: "肩部疼痛" },
  { key: "elbow", label: "肘部疼痛" },
  { key: "wrist", label: "腕部疼痛" },
  { key: "lower-back", label: "腰背疼痛" },
  { key: "hip", label: "髋部疼痛" },
  { key: "knee", label: "膝部疼痛" },
  { key: "ankle", label: "踝部疼痛" },
  { key: "form", label: "动作变形 / 代偿" },
  { key: "other", label: "其他不适" },
];

export function painFlagLabel(key: string): string {
  return PAIN_FLAG_OPTIONS.find((option) => option.key === key)?.label ?? key;
}

// W3.1: marking any pain / form flag surfaces exactly one
// conservative reminder — lower the intensity, watch the form. It
// states no diagnosis and changes no plan; with no flags there is
// no reminder.
export function painReminderText(painFlags: string[]): string | null {
  if (painFlags.length === 0) return null;
  return "提醒：有疼痛或动作异常时，建议降低强度、注意动作质量；如不适持续或加重，请停止训练并咨询专业人员。";
}

// --- W-UI-001-D1: top save aggregate (pure) ---
// One line of text summarises every set's save state, kept separate
// from the completion count: a finished set is not a saved set.
// Priority is fixed: failed saves first (with a 查看 jump to the
// first abnormal set), then blocked (completed but missing reps —
// the same 需补次数 wording the card heads use) and dirty drafts,
// then an in-flight save, then the two busy states that must never
// read as 全部已保存 (a pending add the server has not confirmed
// yet, and a finish in progress). Only a fully clean registry earns
// 全部已保存.
export type SetSaveSnapshot = {
  id: number;
  exerciseKey: string;
  status: SetSaveStatus;
  blocked: boolean;
};

export type SaveAggregateKind = "error" | "blocked" | "dirty" | "saving" | "adding" | "finishing" | "saved";

export type SaveAggregate = {
  kind: SaveAggregateKind;
  label: string;
  errorCount: number;
  blockedCount: number;
  firstAbnormal: { exerciseKey: string; setId: number; blocked: boolean } | null;
};

export function aggregateSaveStates(
  snapshots: SetSaveSnapshot[],
  flags: { pendingAdds: number; finishing: boolean },
): SaveAggregate {
  const errors = snapshots.filter((snapshot) => snapshot.status === "error");
  const blockedList = snapshots.filter((snapshot) => snapshot.blocked);
  const dirtyList = snapshots.filter((snapshot) => snapshot.status === "dirty");
  const firstOf = (list: SetSaveSnapshot[]) => {
    const first = list[0];
    return first ? { exerciseKey: first.exerciseKey, setId: first.id, blocked: first.blocked } : null;
  };
  const counts = { errorCount: errors.length, blockedCount: blockedList.length };
  if (errors.length > 0) {
    return { ...counts, kind: "error", label: `有 ${errors.length} 组保存失败`, firstAbnormal: firstOf(errors) };
  }
  if (blockedList.length > 0) {
    return { ...counts, kind: "blocked", label: `有 ${blockedList.length} 组需补次数`, firstAbnormal: firstOf(blockedList) };
  }
  if (dirtyList.length > 0) {
    return { ...counts, kind: "dirty", label: "有未保存的修改", firstAbnormal: firstOf(dirtyList) };
  }
  if (snapshots.some((snapshot) => snapshot.status === "saving")) {
    return { ...counts, kind: "saving", label: "正在保存", firstAbnormal: null };
  }
  if (flags.finishing) {
    return { ...counts, kind: "finishing", label: "正在结束…", firstAbnormal: null };
  }
  if (flags.pendingAdds > 0) {
    return { ...counts, kind: "adding", label: "正在添加一组", firstAbnormal: null };
  }
  return { ...counts, kind: "saved", label: "全部已保存", firstAbnormal: null };
}

// --- W-UI-001-D1: current exercise selection (pure) ---
// The current exercise is the single expanded card and the rest
// timer's anchor. A manual card-head selection always wins while
// that exercise still exists; otherwise the first exercise with an
// unfinished set; when everything is complete the most recent (last)
// exercise stays current instead of collapsing the whole stack.
export type ExerciseProgressSummary = { key: string; hasIncomplete: boolean };

export function resolveCurrentExerciseKey(
  groups: ExerciseProgressSummary[],
  selectedKey: string | null,
): string | null {
  if (groups.length === 0) return null;
  if (selectedKey != null && groups.some((group) => group.key === selectedKey)) return selectedKey;
  const firstIncomplete = groups.find((group) => group.hasIncomplete);
  if (firstIncomplete) return firstIncomplete.key;
  const last = groups[groups.length - 1];
  return last ? last.key : null;
}

// --- W-UI-001-D1: keyboard next-field order (pure) ---
// Enter moves focus 重量 → 本组次数 → 下一组重量, crossing from an
// exercise's last set into the next exercise's first input. The very
// last input resolves to the finish button (keyboard dismissed, focus
// returned there); an unknown current field resolves to null.
export type FocusFieldRef = { exerciseKey: string; setId: number; field: "weight" | "reps" };
export type FocusTarget = { kind: "field"; target: FocusFieldRef } | { kind: "finish" };

export function buildFocusOrder(groups: { key: string; sets: { id: number }[] }[]): FocusFieldRef[] {
  const order: FocusFieldRef[] = [];
  for (const group of groups) {
    for (const set of group.sets) {
      order.push({ exerciseKey: group.key, setId: set.id, field: "weight" });
      order.push({ exerciseKey: group.key, setId: set.id, field: "reps" });
    }
  }
  return order;
}

export function nextFocusTarget(order: FocusFieldRef[], current: FocusFieldRef): FocusTarget | null {
  const index = order.findIndex(
    (item) => item.exerciseKey === current.exerciseKey && item.setId === current.setId && item.field === current.field,
  );
  if (index < 0) return null;
  const next = order[index + 1];
  if (!next) return { kind: "finish" };
  return { kind: "field", target: next };
}

export type SetSaveHandle = {
  id: number;
  getStatus: () => SetSaveStatus;
  flush: () => Promise<boolean>;
  isBlocked: () => boolean;
  isCompleted: () => boolean;
  seal: () => void;
  // W-FINISH-001: seal the queue (no new writes) AND wait for the
  // in-flight drain to fully settle — its success/failure applied to
  // the machine — before resolving. Resolves true only when the row
  // ends up clean (saved, unblocked, nothing in flight).
  sealAndSettle: () => Promise<boolean>;
  // Undo a seal (e.g. a finish attempt failed): the row becomes
  // editable and saveable again with its draft untouched.
  unseal: () => void;
  // W-TRAIN-FLOW-001: the guided card is a second view onto this
  // row's ONE draft — it reads and edits the same machine the set
  // table edits, so a dirty draft survives switching between the
  // guided card and the plan table, and the finish gate keeps
  // judging the same registered handle.
  getDraft: () => SetDraft;
  applyDraft: (draft: SetDraft) => void;
  // Marks the current draft completed and flushes the save queue;
  // resolves true only when the completed values are confirmed
  // saved (and the row is not blocked on a missing rep count).
  completeAndFlush: () => Promise<boolean>;
};

// --- W-UI-001 rework: single-writer save queue per set ---
// drainSetSaves is the only loop that issues writes for a set. Each
// successful save re-reads the latest machine; if the draft moved on
// while the write was in flight, the loop saves the newest draft (the
// intermediate values are coalesced — only the latest full payload is
// sent) until the row is clean, blocked, or a save fails. The business
// result is checked, not just transport success: a resolved response
// with ok !== true (e.g. { ok: false, forbidden: true }) takes the
// same failure path as a thrown error — input kept, status error /
// dirty, retryable, never marked saved. Once sealed, the drain issues
// no new writes.
export type SetSaveEnv = {
  getMachine: () => SetSaveMachine;
  setMachine: (machine: SetSaveMachine) => void;
  send: (draft: SetDraft) => Promise<{ ok: boolean }>;
  isSealed: () => boolean;
  onSaved: () => void;
};

export async function drainSetSaves(env: SetSaveEnv): Promise<boolean> {
  for (;;) {
    if (env.isSealed()) return false;
    const begun = beginSetSave(env.getMachine());
    if (!begun) {
      const machine = env.getMachine();
      return machine.status === "saved" && !setSaveBlocked(machine) && machine.inflightDraft == null;
    }
    env.setMachine(begun.machine);
    const payload = begun.machine.inflightDraft;
    if (!payload) return false;
    let result: { ok: boolean };
    try {
      result = await env.send(payload);
    } catch {
      env.setMachine(applySetSaveFailure(env.getMachine(), begun.seq));
      return false;
    }
    if (!result || result.ok !== true) {
      env.setMachine(applySetSaveFailure(env.getMachine(), begun.seq));
      return false;
    }
    env.setMachine(applySetSaveSuccess(env.getMachine(), begun.seq));
    env.onSaved();
  }
}

// createSaveQueue funnels every save request for one set through a
// single shared drain: concurrent requestSave / flush callers join the
// same in-flight promise instead of each issuing their own write after
// waiting, so at most one write per set is ever in flight.
export type SetSaveQueue = {
  requestSave: () => Promise<boolean>;
  flush: () => Promise<boolean>;
  // W-FINISH-001: join the in-flight drain (if any) and resolve with
  // the machine's settled state. Never starts a new write: with no
  // drain running it reports purely from the current machine state.
  settle: () => Promise<boolean>;
};

export function createSaveQueue(env: SetSaveEnv): SetSaveQueue {
  let running: Promise<boolean> | null = null;
  const start = (): Promise<boolean> => {
    if (env.isSealed()) return Promise.resolve(false);
    if (running) return running;
    const run = drainSetSaves(env);
    running = run;
    const clear = () => {
      if (running === run) running = null;
    };
    void run.then(clear, clear);
    return run;
  };
  const settledClean = (): boolean => {
    const machine = env.getMachine();
    return machine.status === "saved" && !setSaveBlocked(machine) && machine.inflightDraft == null;
  };
  const settle = async (): Promise<boolean> => {
    if (running) {
      // Wait for the drain to finish applying its outcome to the
      // machine, then judge cleanliness from that settled state — the
      // drain itself may report false simply because the queue was
      // sealed mid-flight even though the write landed.
      await running;
    }
    return settledClean();
  };
  return { requestSave: start, flush: start, settle };
}

// --- W-FINISH-001: finish flush over a consistent handle set ---
// Collect the registered set handles, flush them, then re-read the
// registry: if the set changed while flushing (e.g. an add-set request
// landed mid-flush and registered a brand-new row), flush the new set
// again. Only a round whose handle set is identical before and after
// its flush is a stable batch whose results may feed the finish gate;
// an unstable batch must be treated as unsaved, never completed on.
export type FlushAllHandlesResult = {
  handles: SetSaveHandle[];
  results: boolean[];
  stable: boolean;
};

export async function flushAllHandles(
  getHandles: () => SetSaveHandle[],
  maxRounds = 3,
): Promise<FlushAllHandlesResult> {
  let lastHandles: SetSaveHandle[] = [];
  let lastResults: boolean[] = [];
  for (let round = 0; round < maxRounds; round += 1) {
    const handles = getHandles();
    const results = await Promise.all(handles.map((handle) => handle.flush().catch(() => false)));
    lastHandles = handles;
    lastResults = results;
    const afterIds = getHandles().map((handle) => handle.id);
    const stable = handles.length === afterIds.length
      && handles.every((handle, index) => handle.id === afterIds[index]);
    if (stable) return { handles, results, stable: true };
  }
  return { handles: lastHandles, results: lastResults, stable: false };
}

// --- W-FINISH-001 (stable seal boundary): the confirmed-finish twin
// of flushAllHandles. Seal-and-settle the current registry, then
// re-read it: a handle registered mid-round (e.g. an add-set landing
// while earlier queues settled) must itself be sealed and settled
// before complete is sent, so repeat until one full round ends with
// the registry identical to the round's start. Only then is the batch
// stable; exhausting the rounds reports stable: false and the caller
// must abort the finish (unseal everything) rather than complete over
// unchecked sets.
export type SealAllAndSettleStableResult = {
  handles: SetSaveHandle[];
  results: boolean[];
  stable: boolean;
};

export async function sealAllAndSettleStable(
  getHandles: () => SetSaveHandle[],
  maxRounds = 5,
): Promise<SealAllAndSettleStableResult> {
  let lastHandles: SetSaveHandle[] = [];
  let lastResults: boolean[] = [];
  for (let round = 0; round < maxRounds; round += 1) {
    const handles = getHandles();
    const results = await Promise.all(handles.map((handle) => handle.sealAndSettle().catch(() => false)));
    lastHandles = handles;
    lastResults = results;
    const afterIds = getHandles().map((handle) => handle.id);
    const stable = handles.length === afterIds.length
      && handles.every((handle, index) => handle.id === afterIds[index]);
    if (stable) return { handles, results, stable: true };
  }
  return { handles: lastHandles, results: lastResults, stable: false };
}

// --- W-FINISH-001 (in-flight addSet joins the finish boundary) ---
// "+ 加一组" clicks register their mutateAsync promise — a chain
// that only settles after the add landed AND the dashboard
// invalidation/refetch completed — into a registry shared at the
// ActiveWorkout level. Before any finish path may flush or seal, it
// joins the registry until it is empty AND stable: await the current
// batch, re-read (a settle may have surfaced a further registration),
// and when a read comes back empty, yield one macrotask and confirm
// it is STILL empty — an add issued in the same tick as the finish
// press registers during that yield and is then awaited like any
// other. A rejected add is a finish failure, never a silent success:
// { ok: false }. Exhausting the rounds with a registry that never
// empties reports { ok: false, stable: false } so the caller aborts
// the finish instead of completing over an unchecked new set.
export type SettlePendingAddsResult = { ok: boolean; stable: boolean };

export async function settlePendingAdds(
  getPending: () => Promise<unknown>[],
  maxRounds = 10,
): Promise<SettlePendingAddsResult> {
  for (let round = 0; round < maxRounds; round += 1) {
    const pending = getPending();
    if (pending.length > 0) {
      try {
        await Promise.all(pending);
      } catch {
        return { ok: false, stable: true };
      }
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (getPending().length === 0) return { ok: true, stable: true };
  }
  return getPending().length === 0
    ? { ok: true, stable: true }
    : { ok: false, stable: false };
}

// --- W-FINISH-001 (registration barrier): the finish paths must not
// judge completion from the handle registry until every set of the
// FINAL dashboard data version has a registered SetRow handle. A
// landed addSet refreshes the dashboard data first, but React still
// has to commit and the new SetRow's effect has to register its
// handle; settlePendingAdds resolving (or an invalidateQueries
// resolving) proves neither. This barrier polls the registry until
// every expected set id is present: { ok: true } only then. If the
// rounds run out first it reports exactly which ids never registered
// ({ ok: false, missing }) and the caller aborts the finish — drafts
// stay editable — instead of completing over a set nobody checked.
// A single setTimeout(0) or one registry read is NOT a substitute:
// registration may lag several commits behind the data.
export type WaitForSetRegistrationResult = { ok: boolean; missing: number[] };

export async function waitForExpectedSetRegistration(
  getRegisteredIds: () => Iterable<number>,
  expectedIds: number[],
  maxRounds = 40,
  delayMs = 50,
): Promise<WaitForSetRegistrationResult> {
  const missingNow = (): number[] => {
    const registered = new Set(getRegisteredIds());
    return expectedIds.filter((id) => !registered.has(id));
  };
  let missing = missingNow();
  for (let round = 0; round < maxRounds && missing.length > 0; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    missing = missingNow();
  }
  return missing.length === 0 ? { ok: true, missing: [] } : { ok: false, missing };
}

// --- W-UI-001 rework: finish gate ---
// Finish proceeds only when every set flushed clean, is saved, is not
// blocked (completed without reps), and is completed. Otherwise the
// reason is picked by priority: unsaved > blocked > incomplete.
export type FinishGateSnapshot = {
  flushOk: boolean;
  status: SetSaveStatus;
  blocked: boolean;
  completed: boolean;
};
export type FinishGateReason = "unsaved" | "blocked" | "incomplete";
export type FinishGateDecision = { proceed: boolean; reason: FinishGateReason | null };

export function finishGateDecision(snapshots: FinishGateSnapshot[]): FinishGateDecision {
  const allClean = snapshots.every(
    (snapshot) => snapshot.flushOk && snapshot.status === "saved" && !snapshot.blocked && snapshot.completed,
  );
  if (allClean) return { proceed: true, reason: null };
  if (snapshots.some((snapshot) => !snapshot.flushOk || snapshot.status !== "saved")) {
    return { proceed: false, reason: "unsaved" };
  }
  if (snapshots.some((snapshot) => snapshot.blocked)) {
    return { proceed: false, reason: "blocked" };
  }
  return { proceed: false, reason: "incomplete" };
}

export type RestTimerState = {
  endsAt: number | null;
  durationSec: number;
  muted: boolean;
  done: boolean;
  // W-TIMER-001: per-workout opt-out for auto-starting the rest timer on
  // a completed set. In-memory only — never persisted anywhere.
  autoEnabled: boolean;
};

export const REST_DURATIONS = [60, 90, 120];
export const DEFAULT_REST_SEC = 90;

export function initRestTimer(durationSec: number = DEFAULT_REST_SEC): RestTimerState {
  return {
    endsAt: null,
    durationSec: REST_DURATIONS.includes(durationSec) ? durationSec : DEFAULT_REST_SEC,
    muted: false,
    done: false,
    autoEnabled: true,
  };
}

// Flips only the auto-start switch: an in-progress countdown keeps its
// endsAt, and turning auto back on does not start a timer by itself —
// the next completed set does.
export function toggleRestAuto(state: RestTimerState): RestTimerState {
  return { ...state, autoEnabled: !state.autoEnabled };
}

export function shouldAutoStartRest(state: RestTimerState): boolean {
  return state.autoEnabled;
}

export function startRestTimer(state: RestTimerState, nowMs: number): RestTimerState {
  return { ...state, endsAt: nowMs + state.durationSec * 1000, done: false };
}

export function restRemainingSec(state: RestTimerState, nowMs: number): number | null {
  if (state.endsAt == null) return null;
  return Math.max(0, Math.ceil((state.endsAt - nowMs) / 1000));
}

export function restTimerDone(state: RestTimerState, nowMs: number): boolean {
  return state.endsAt != null && nowMs >= state.endsAt;
}

export function addRestTime(state: RestTimerState, seconds: number, nowMs: number): RestTimerState {
  if (state.endsAt == null) return state;
  if (nowMs >= state.endsAt) return { ...state, endsAt: nowMs + seconds * 1000, done: false };
  return { ...state, endsAt: state.endsAt + seconds * 1000 };
}

export function skipRestTimer(state: RestTimerState): RestTimerState {
  return { ...state, endsAt: null, done: false };
}

export function setRestDuration(state: RestTimerState, seconds: number): RestTimerState {
  if (!REST_DURATIONS.includes(seconds)) return state;
  return { ...state, durationSec: seconds };
}

export function toggleRestMuted(state: RestTimerState): RestTimerState {
  return { ...state, muted: !state.muted };
}

export function restTimerLabel(state: RestTimerState, nowMs: number): string {
  if (state.endsAt == null) return "";
  if (restTimerDone(state, nowMs)) return "休息结束";
  const remaining = restRemainingSec(state, nowMs) ?? 0;
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function playRestBeep() {
  try {
    const AudioCtor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    const context = new AudioCtor();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.22, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.45);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.5);
    oscillator.onended = () => {
      void context.close();
    };
  } catch {
    // Audio is a nicety only; the on-screen 休息结束 state still shows.
  }
}

function SetRow({ set, unit, locked, warmup, onSaved, onRegister, onCompleted, onEnterNext }: {
  set: WorkoutSet;
  unit: Unit;
  // W5.2: session-local warmup marker — display only for rows
  // marked as warmups in THIS session. The stored set carries no
  // warmup flag (no schema change), so the marker does not survive
  // a reload. W-WARMUP-WRITE-001 removed the writer that placed
  // these marks; this display prop is kept unchanged.
  warmup?: boolean;
  // W-FINISH-001: while a finish flow owns the workout, entry is
  // locked — inputs, the completion toggle and retry are disabled so
  // no new edit can start behind the seal.
  locked: boolean;
  onSaved: () => void;
  onRegister: (id: number, handle: SetSaveHandle | null) => void;
  onCompleted?: () => void;
  // W-UI-001-D1: after Enter's normal blur-save, the owner moves
  // focus to the next field (see buildFocusOrder / nextFocusTarget).
  onEnterNext?: (field: "weight" | "reps") => void;
}) {
  const [machine, setMachineState] = useState<SetSaveMachine>(() => initSetSaveMachine(set));
  const machineRef = useRef(machine);
  const timerRef = useRef<number | null>(null);
  const sealedRef = useRef(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const setMachine = (next: SetSaveMachine) => {
    machineRef.current = next;
    setMachineState(next);
  };

  // All saves for this set go through one queue: at most one updateSet
  // in flight, concurrent callers share the same drain promise.
  const [saveQueue] = useState<SetSaveQueue>(() => createSaveQueue({
    getMachine: () => machineRef.current,
    setMachine: (next) => {
      machineRef.current = next;
      setMachineState(next);
    },
    send: async (payload: SetDraft) => await api.updateSet({
      id: set.id,
      weight: payload.weight.trim() === "" ? null : Number(payload.weight),
      reps: payload.reps.trim() === "" ? null : Number(payload.reps),
      // W3.1: RIR rides the same payload; "" means not recorded.
      rir: payload.rir.trim() === "" ? null : Number(payload.rir),
      completed: payload.completed,
    }),
    isSealed: () => sealedRef.current,
    onSaved: () => onSavedRef.current(),
  }));

  useEffect(() => {
    setMachine(adoptServerDraft(machineRef.current, setDraftFromSet(set)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id, set.weight, set.reps, set.rir, set.completed]);

  useEffect(() => () => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    onRegister(set.id, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id]);

  function requestSave(): Promise<boolean> {
    return saveQueue.requestSave();
  }

  async function flushSave(): Promise<boolean> {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    const ok = await saveQueue.flush();
    const current = machineRef.current;
    return ok && current.status === "saved" && !setSaveBlocked(current) && current.inflightDraft == null;
  }

  useEffect(() => {
    onRegister(set.id, {
      id: set.id,
      getStatus: () => machineRef.current.status,
      flush: flushSave,
      isBlocked: () => setSaveBlocked(machineRef.current),
      isCompleted: () => machineRef.current.draft.completed,
      seal: () => {
        sealedRef.current = true;
        if (timerRef.current != null) window.clearTimeout(timerRef.current);
      },
      sealAndSettle: async () => {
        sealedRef.current = true;
        if (timerRef.current != null) window.clearTimeout(timerRef.current);
        return saveQueue.settle();
      },
      unseal: () => {
        sealedRef.current = false;
      },
      getDraft: () => machineRef.current.draft,
      applyDraft: (draft: SetDraft) => {
        editDraft(draft, false);
      },
      completeAndFlush: async () => {
        const next = { ...machineRef.current.draft, completed: true };
        if (setSaveBlocked({ ...machineRef.current, draft: next })) return false;
        editDraft(next, true);
        const ok = await flushSave();
        return ok && machineRef.current.draft.completed;
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set.id, machine]);

  function scheduleDebounce() {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => { void requestSave(); }, 800);
  }

  function editDraft(draft: SetDraft, immediate: boolean) {
    setMachine(editSetDraft(machineRef.current, draft));
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    if (immediate) void requestSave();
    else scheduleDebounce();
  }

  function numericChange(event: ChangeEvent<HTMLInputElement>, field: "weight" | "reps") {
    const draft = { ...machineRef.current.draft, [field]: event.target.value };
    editDraft(draft, false);
  }

  // W3.1: RIR accepts only "" or a single digit 0–5 — anything else
  // is not taken into the draft at all, so the row can never hold an
  // unsavable RIR. Valid edits debounce-save like weight/reps.
  function rirChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.target.value;
    if (!isValidRirDraft(value)) return;
    editDraft({ ...machineRef.current.draft, rir: value }, false);
  }

  // W3.1: Enter on the RIR field only blur-saves (the shared blur
  // path); it never joins the weight → reps focus order.
  function onEnterRir(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    }
  }

  function onBlurSave() {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    void requestSave();
  }

  function onEnterSave(event: ReactKeyboardEvent<HTMLInputElement>, field: "weight" | "reps") {
    if (event.key === "Enter") {
      event.preventDefault();
      // Blur first: the blur handler runs the normal save path.
      // Enter never toggles completion — it only moves focus on,
      // and an unfilled field may simply stay empty.
      event.currentTarget.blur();
      onEnterNext?.(field);
    }
  }

  function toggleCompleted() {
    const next = { ...machineRef.current.draft, completed: !machineRef.current.draft.completed };
    editDraft(next, true);
    // Only a fresh completion that is not blocked by 先填次数 starts the
    // rest timer; un-completing a set never does.
    if (next.completed && !setSaveBlocked({ ...machineRef.current, draft: next })) onCompleted?.();
  }

  const { draft, status } = machine;
  const blocked = setSaveBlocked(machine);

  return (
    <div className={`set-row ${draft.completed ? "is-complete" : ""}`}>
      <span className="set-index" aria-label={warmup ? `第 ${set.set_number} 组，热身组` : `第 ${set.set_number} 组`}>{set.set_number}</span>
      <label className="field-wrap">
        <span className="sr-only">第 {set.set_number} 组重量（{unit}）</span>
        <input
          {...FIELDS.updateSet.weight}
          aria-label={`${set.exercise_name} 第 ${set.set_number} 组重量，单位 ${unit}`}
          data-focus-set={set.id}
          data-focus-field="weight"
          inputMode="decimal"
          type="number"
          step="0.5"
          value={draft.weight}
          disabled={locked}
          onChange={(event) => numericChange(event, "weight")}
          onBlur={onBlurSave}
          onKeyDown={(event) => onEnterSave(event, "weight")}
          placeholder="—"
        />
        <small>{unit}</small>
      </label>
      <label className="field-wrap">
        <span className="sr-only">第 {set.set_number} 组次数</span>
        <input
          {...FIELDS.updateSet.reps}
          aria-label={`${set.exercise_name} 第 ${set.set_number} 组次数`}
          data-focus-set={set.id}
          data-focus-field="reps"
          inputMode="numeric"
          type="number"
          step="1"
          value={draft.reps}
          disabled={locked}
          onChange={(event) => numericChange(event, "reps")}
          onBlur={onBlurSave}
          onKeyDown={(event) => onEnterSave(event, "reps")}
          placeholder={set.target_reps}
        />
        <small>次</small>
      </label>
      <button
        className="set-check"
        type="button"
        aria-label={draft.completed ? `${set.exercise_name} 第 ${set.set_number} 组取消完成` : `${set.exercise_name} 第 ${set.set_number} 组完成`}
        aria-pressed={draft.completed}
        disabled={locked}
        onClick={toggleCompleted}
      >
        {draft.completed ? "✓" : ""}
      </button>
      <div className="set-subrow">
        {warmup ? <span className="warmup-set-tag">热身组</span> : null}
        <label className="rir-field">
          <span className="rir-field-label">RIR（可选 0–5）</span>
          <input
            aria-label={`${set.exercise_name} 第 ${set.set_number} 组 RIR 剩余次数，可选，0 到 5`}
            inputMode="numeric"
            type="number"
            min="0"
            max="5"
            step="1"
            value={draft.rir}
            disabled={locked}
            onChange={rirChange}
            onBlur={onBlurSave}
            onKeyDown={onEnterRir}
            placeholder="—"
          />
        </label>
        <div className="set-status" data-status={status} role="status">
          <span>{blocked ? "⚠ 先填次数" : `${status === "saving" ? "⟳" : status === "error" ? "✕" : status === "dirty" ? "●" : "✓"} ${setSaveStatusLabel(status)}${status === "error" ? "：这一组输入已保留" : ""}`}</span>
          {status === "error" ? (
            <button type="button" className="set-retry" disabled={locked} onClick={() => void requestSave()}>重试保存这一组</button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// --- W5.2: plate calculator + warmup generator panel ---
// W-WARMUP-WRITE-001 (P0): the one-tap prepend write path is REMOVED.
// The previous implementation appended N blank rows and then rewrote
// every old/new row id so old ids became warmups and old performance
// moved to new ids — with no atomicity. A mid-sequence failure left
// completed working sets overwritten as incomplete warmups with no
// way to recover from the error toast alone. That whole write path
// (handleAddWarmup → onAddWarmupSets → handleAddWarmupSets) is gone:
// this panel is now read-only. It still shows the per-side plate
// combo and the warmup-set preview, but it writes nothing and never
// moves or rewrites an existing working set's identity or values.
// A future re-introduction must use independent warmup identity with
// atomic / idempotent writes. Exactness is always labelled in text
// with a symbol (✓ exact / — closest loadable), never by colour alone.
function PlateWarmupTool({ exerciseName, unit, defaultTarget, defaultTargetSource, locked }: {
  exerciseName: string;
  unit: Unit;
  // W5.2 default target: the W3.2 progression engine's suggested
  // weight, else the last comparable performance weight — already
  // converted into this workout's unit by the caller; null = neither
  // exists, so the field starts empty for manual entry.
  defaultTarget: number | null;
  defaultTargetSource: "engine" | "previous" | null;
  locked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [targetDraft, setTargetDraft] = useState(() => (defaultTarget != null ? formatPlateWeight(defaultTarget) : ""));
  const [barDraft, setBarDraft] = useState(() => String(DEFAULT_BAR_WEIGHT[unit]));
  const [presetKey, setPresetKey] = useState<string>(WARMUP_PRESETS[0]?.key ?? "standard");

  const targetValue = targetDraft.trim() === "" ? null : Number(targetDraft);
  const targetValid = targetValue != null && Number.isFinite(targetValue) && targetValue > 0;
  const barValue = barDraft.trim() === "" ? NaN : Number(barDraft);
  const barValid = Number.isFinite(barValue) && barValue >= 0;
  const combo = targetValid && barValid ? calcPlateCombo(targetValue, barValue, unit) : null;
  const preset = WARMUP_PRESETS.find((entry) => entry.key === presetKey) ?? WARMUP_PRESETS[0];
  const warmupSets = targetValid && barValid && preset ? generateWarmupSets(targetValue, barValue, unit, preset.steps) : [];

  return (
    <div className="plate-tool">
      <button
        type="button"
        className="plate-tool-toggle"
        aria-expanded={open}
        aria-label={`${exerciseName}配重与热身工具，${open ? "已展开" : "已折叠，点击展开"}`}
        onClick={() => setOpen((value) => !value)}
        disabled={locked}
      >
        <span>配重与热身</span>
        <span aria-hidden="true">{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>
      {open ? (
        <div className="plate-tool-body">
          <div className="plate-tool-fields">
            <label className="plate-tool-field">
              <span>目标重量（{unit}）</span>
              <input
                aria-label={`${exerciseName}目标重量，单位 ${unit}`}
                inputMode="decimal"
                type="number"
                min="0"
                step="0.5"
                value={targetDraft}
                disabled={locked}
                onChange={(event) => { setTargetDraft(event.target.value); }}
                placeholder="手动输入"
              />
            </label>
            <label className="plate-tool-field">
              <span>杠重（{unit}）</span>
              <input
                aria-label={`${exerciseName}杠铃杠重，单位 ${unit}，可自定义`}
                inputMode="decimal"
                type="number"
                min="0"
                step="0.5"
                value={barDraft}
                disabled={locked}
                onChange={(event) => { setBarDraft(event.target.value); }}
              />
            </label>
          </div>
          <div className="plate-tool-bars" role="group" aria-label={`常用杠重，单位 ${unit}`}>
            {BAR_WEIGHT_PRESETS[unit].map((presetBar) => (
              <button
                key={presetBar}
                type="button"
                aria-pressed={barValid && barValue === presetBar}
                disabled={locked}
                onClick={() => setBarDraft(String(presetBar))}
              >
                杠 {formatPlateWeight(presetBar)}{unit}
              </button>
            ))}
            <span className="plate-tool-bar-note">杠重也可在上方直接改数值</span>
          </div>
          {defaultTargetSource === "engine" ? (
            <p className="plate-tool-note">目标重量默认取渐进负荷引擎的建议重量，可直接修改。</p>
          ) : defaultTargetSource === "previous" ? (
            <p className="plate-tool-note">目标重量默认取上次可比表现重量，可直接修改。</p>
          ) : null}
          <p className="plate-tool-note">杠铃片库（{unit}）：{PLATE_LIBRARY[unit].map(formatPlateWeight).join("、")}</p>

          <div className="plate-tool-result" role="status">
            {!targetValid ? (
              <p>输入目标重量后，这里会显示每侧配片。</p>
            ) : !barValid ? (
              <p>杠重需为 0 或正数。</p>
            ) : combo && combo.exact ? (
              <p>
                <span aria-hidden="true">✓ </span>可精确配出：每侧：{formatPlatesPerSide(combo.platesPerSide)} · 总重 {formatPlateWeight(combo.achievedWeight)}{unit}
              </p>
            ) : combo ? (
              <p>
                <span aria-hidden="true">— </span>最接近的可配重量 {formatPlateWeight(combo.achievedWeight)}{unit}（目标 {formatPlateWeight(combo.targetWeight)}{unit} 配不出来）· 每侧：{formatPlatesPerSide(combo.platesPerSide)}
              </p>
            ) : null}
          </div>

          <div className="plate-tool-presets" role="group" aria-label="热身比例方案">
            {WARMUP_PRESETS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                aria-pressed={preset?.key === entry.key}
                disabled={locked}
                onClick={() => { setPresetKey(entry.key); }}
              >
                {entry.label}（{entry.steps.map((step) => `${step.percent}%×${step.reps}`).join("、")}）
              </button>
            ))}
          </div>
          {warmupSets.length > 0 ? (
            <>
              <ul className="plate-tool-warmup-list" aria-label={`${exerciseName}热身组预览`}>
                {warmupSets.map((warmupSet, index) => (
                  <li key={`${warmupSet.percent}-${index}`}>
                    <span>热身 {index + 1} · {warmupSet.percent}%</span>
                    <strong>{formatPlateWeight(warmupSet.weight)}{unit} × {warmupSet.reps} 次</strong>
                    <span>每侧：{formatPlatesPerSide(warmupSet.platesPerSide)}</span>
                  </li>
                ))}
              </ul>
              <p className="plate-tool-note">热身组重量已按杠铃片库取整到可配重量（向下取整，不超过比例重量）。</p>
            </>
          ) : (
            <p className="plate-tool-note">输入目标重量后，这里会生成热身组。</p>
          )}
          <ProvenanceNote id="plateWarmup" />
          <div className="plate-tool-disabled" role="note" aria-label="一键加入热身组已禁用">
            <p><strong>一键加入热身组已禁用</strong>（数据安全）</p>
            <p>原前插写入会改写已有工作组的身份与已保存表现，非原子写入中途失败可能损坏记录，因此该写入口已撤下。配重计算与上方热身组预览仍可正常查看；需要热身组时，请按预览用「+ 加一组」逐组手动添加并填写。</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// W1.3: the "上次" mark for an exercise — the latest completed set's
// weight/reps, with the weight already converted into the active
// workout's unit when the source workout used the other unit.
export type PreviousMark = { weight: number | null; reps: number | null; converted: boolean };

// W-UI-001-D1: what a collapsed card head still shows — the
// exercise's own completion count plus its worst save state as text
// (never colour alone), using the same wording as the top aggregate.
export type ExerciseHeadInfo = {
  doneCount: number;
  statusText: string | null;
  statusKind: "error" | "blocked" | "dirty" | "saving" | null;
};

function ExerciseBlock({ workout, exercise, previous, suggestedTarget, suggestedTargetSource, timerSlot, entryLocked, expanded, headInfo, onSelect, onChanged, onSetCompleted, onOpenGuide, onRegisterSet, onRegisterPendingAdd, onEnterNextSet }: {
  workout: Workout;
  exercise: ReturnType<typeof groupSets>[number];
  previous?: PreviousMark;
  // W5.2: default target weight for the plate/warmup tool — the
  // W3.2 engine's suggestion when one exists, else the last
  // comparable performance weight (both pre-converted to this
  // workout's unit by ActiveWorkout); null when neither exists.
  suggestedTarget?: number | null;
  suggestedTargetSource?: "engine" | "previous" | null;
  // W-TIMER-001: the rest-timer UI (auto toggle + panel) injected by
  // ActiveWorkout into the current exercise's block only. Purely an
  // extra child node — SetRow mounting/registration is untouched.
  timerSlot?: ReactNode;
  // W-FINISH-001: entry lock while a finish flow owns the workout —
  // set rows render disabled and no new set can be added.
  entryLocked: boolean;
  // W-UI-001-D1: only the current exercise is expanded. Collapsing
  // hides the body with `hidden` — SetRows stay mounted and their
  // save handles stay registered, so an in-flight draft survives a
  // card switch untouched.
  expanded: boolean;
  headInfo: ExerciseHeadInfo;
  onSelect: () => void;
  onChanged: () => void;
  // W4.1: carries the completed exercise's key so ActiveWorkout can
  // apply that exercise's plan default rest to the timer.
  onSetCompleted: (exerciseKey: string) => void;
  onOpenGuide: (guide: ExerciseGuide, key: string, trigger: HTMLElement) => void;
  onRegisterSet: (id: number, handle: SetSaveHandle | null) => void;
  // W-FINISH-001: an in-flight add registers its promise (which only
  // settles after the dashboard invalidation/refetch completes) into
  // ActiveWorkout's shared pending-add registry, so a finish flow
  // joins it before flushing or sealing anything.
  onRegisterPendingAdd: (promise: Promise<unknown>) => void;
  onEnterNextSet: (setId: number, field: "weight" | "reps") => void;
}) {
  const queryClient = useQueryClient();
  // L2.3: visible three-state note for this exercise's add-set
  // write. A business refusal (forbidden / no set returned) throws
  // inside mutationFn so it takes the error path — and a finish
  // flow joining the registered promise still sees a rejection,
  // never a phantom success. The thrown text is internal only; the
  // UI shows the fixed Chinese note below.
  const [addSetNote, setAddSetNote] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const addSet = useMutation({
    mutationFn: async () => {
      const result = await api.addSet({ workout_id: workout.id, exercise_key: exercise.key });
      if (result.forbidden || !result.set) throw new Error("add-set-refused");
      return result;
    },
    onMutate: () => setAddSetNote(null),
    onError: () => setAddSetNote({ kind: "error", text: "✕ 加一组失败；已填的组次输入未改动，请点「重试加一组」再试。" }),
    onSuccess: async () => {
      setAddSetNote({ kind: "saved", text: "✓ 已保存：新的一组已添加。" });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      onChanged();
    },
  });
  const guide = EXERCISE_GUIDES[exercise.key];

  // W5.2 / W-WARMUP-WRITE-001: ids of this exercise's rows marked as
  // warmup sets during THIS session (the stored set has no warmup
  // flag — no schema change — so the marker is session-local display
  // state; the weights/reps themselves are ordinary saved set data).
  // The display logic below (`warmupSetIds.has(set.id)`) is kept
  // unchanged so any ids already marked in this session still render
  // their 「热身组」 chip. The writer that populated this set was the
  // unsafe prepend path and has been removed with it — no code now
  // adds new ids here, and no existing working set is ever moved or
  // rewritten to make room for warmups.
  const [warmupSetIds] = useState<ReadonlySet<number>>(() => new Set<number>());

  // The promise is registered synchronously in the click, before any
  // later finish press can run, and unregistered by the registry
  // owner when it settles.
  function handleAddSet() {
    let promise: Promise<unknown>;
    try {
      promise = addSet.mutateAsync();
    } catch (error) {
      promise = Promise.reject(error);
    }
    onRegisterPendingAdd(promise);
    void promise.catch(() => {});
  }

  return (
    <section className="exercise-block" aria-labelledby={`exercise-${exercise.key}`}>
      <div className="exercise-heading">
        <button
          type="button"
          className="exercise-select"
          aria-expanded={expanded}
          aria-label={`${exercise.name}，已完成 ${headInfo.doneCount}/${exercise.sets.length} 组${headInfo.statusText ? `，${headInfo.statusText}` : ""}，${expanded ? "已展开" : "已折叠，点击展开"}`}
          onClick={onSelect}
        >
          <span className="exercise-title-line">
            <span className="exercise-name" id={`exercise-${exercise.key}`}>{exercise.name}</span>
            <span className="exercise-chevron" aria-hidden="true">{expanded ? "收起 ▴" : "展开 ▾"}</span>
          </span>
          <span className="exercise-meta-line">
            <span>{headInfo.doneCount}/{exercise.sets.length} 组完成 · 每组 {exercise.target} 次</span>
            {previous && exercise.sets.some((set) => set.weight != null || set.reps != null) ? (
              <span className="prefill-note">{workout.prefill_unit_converted ? "已按上次表现预填（含单位换算）" : "已按上次表现预填"}</span>
            ) : null}
            {headInfo.statusText ? (
              <span className="exercise-head-status" data-kind={headInfo.statusKind ?? undefined}>{headInfo.statusText}</span>
            ) : null}
          </span>
        </button>
        <div className="exercise-side">
          {guide ? (
            <button
              className="guide-trigger"
              type="button"
              aria-label={`查看${exercise.name}动作要领`}
              onClick={(event) => onOpenGuide(guide, exercise.key, event.currentTarget)}
            >要领</button>
          ) : null}
          {previous && previous.weight != null ? (
            <span className="previous-mark">上次 {previous.weight}{workout.unit} × {previous.reps ?? "—"}{previous.converted ? "（已换算）" : ""}</span>
          ) : null}
        </div>
      </div>
      <div className="exercise-body" hidden={!expanded}>
        {!previous ? (
          <StateNote kind="partial">这个动作在最近记录样本里没有上次可比组，无法预填上次重量、也不给对比；重量请按今天状态手填，缺失不当 0。</StateNote>
        ) : previous.weight == null ? (
          <StateNote kind="partial">这个动作上次的已完成组没记重量，无法显示上次重量对比；缺失不当 0。</StateNote>
        ) : null}
        <div className="set-columns" aria-hidden="true">
          <span>组</span><span>重量</span><span>次数</span><span>完成</span>
        </div>
        <div className="set-list">
          {exercise.sets.map((set) => (
            <SetRow
              key={set.id}
              set={set}
              unit={workout.unit}
              warmup={warmupSetIds.has(set.id)}
              locked={entryLocked}
              onSaved={onChanged}
              onRegister={onRegisterSet}
              onCompleted={() => onSetCompleted(exercise.key)}
              onEnterNext={(field) => onEnterNextSet(set.id, field)}
            />
          ))}
        </div>
        <button className="add-set" type="button" onClick={handleAddSet} disabled={addSet.isPending || entryLocked}>
          {addSet.isPending ? "⟳ 正在添加并保存一组…" : addSetNote?.kind === "error" ? "重试加一组" : "+ 加一组"}
        </button>
        {addSetNote ? <p className={addSetNote.kind === "error" ? "error-banner" : "mutation-saved"} role={addSetNote.kind === "error" ? "alert" : "status"}>{addSetNote.text}</p> : null}
        <ProvenanceNote id="exerciseBlock" />
        <PlateWarmupTool
          exerciseName={exercise.name}
          unit={workout.unit}
          defaultTarget={suggestedTarget ?? null}
          defaultTargetSource={suggestedTargetSource ?? null}
          locked={entryLocked}
        />
        {timerSlot}
      </div>
    </section>
  );
}

function RestTimerPanel({ timer, nowMs, onChange }: {
  timer: RestTimerState;
  nowMs: number;
  onChange: (updater: (state: RestTimerState) => RestTimerState) => void;
}) {
  const done = restTimerDone(timer, nowMs);
  return (
    <section className={`rest-timer${done ? " is-done" : ""}`} aria-label="休息计时器">
      <div className="rest-timer-head">
        <span className="rest-timer-caption">{done ? "休息结束" : "组间休息"}</span>
        <strong className="rest-timer-time" role="timer">{restTimerLabel(timer, nowMs)}</strong>
      </div>
      <div className="rest-timer-controls">
        <div className="rest-timer-durations" role="group" aria-label="休息时长（下一次启动生效）">
          {REST_DURATIONS.map((seconds) => (
            <button
              key={seconds}
              type="button"
              aria-pressed={timer.durationSec === seconds}
              onClick={() => onChange((state) => setRestDuration(state, seconds))}
            >
              {seconds} 秒
            </button>
          ))}
        </div>
        <button type="button" onClick={() => onChange((state) => addRestTime(state, 30, Date.now()))}>+30秒</button>
        <button
          type="button"
          aria-pressed={timer.muted}
          onClick={() => onChange((state) => toggleRestMuted(state))}
        >
          {timer.muted ? "已静音" : "静音"}
        </button>
        <button type="button" onClick={() => onChange((state) => skipRestTimer(state))}>跳过</button>
      </div>
      <p className="rest-timer-note">本次自动休息计时：{timer.autoEnabled ? "开" : "关"} · 刷新页面后计时器会重置</p>
      <ProvenanceNote id="restTimer" />
    </section>
  );
}

// W-TIMER-001: the always-visible per-workout auto-timer switch. Local
// UI state only — no server write, no localStorage, no set is touched.
function RestAutoToggle({ timer, onChange }: {
  timer: RestTimerState;
  onChange: (updater: (state: RestTimerState) => RestTimerState) => void;
}) {
  return (
    <button
      type="button"
      className="rest-auto-toggle"
      aria-pressed={timer.autoEnabled}
      onClick={() => onChange((state) => toggleRestAuto(state))}
    >
      本次自动休息计时：{timer.autoEnabled ? "开" : "关"}
    </button>
  );
}

// --- W-TRAIN-FLOW-001: warmup progress (session-local only) ---
// Warmup steps carry NO server identity and are never written as
// workout sets (the removed W-WARMUP-WRITE-001 prepend path stays
// removed). Progress lives in sessionStorage on this device only,
// keyed by workout id. Because it is not persisted server-side, a
// reload mid-warmup never pretends the progress was recorded: the
// flow stops at an explicit recovery choice （已热身 / 继续 / 重新）
// and formal-set recovery from the server record is unaffected.
export type WarmupStepStatus = "done" | "skipped";
export type WarmupProgress = {
  index: number;
  statuses: WarmupStepStatus[];
  finished: boolean;
  selfDone: boolean;
};
const WARMUP_STORAGE_PREFIX = "space6-guided-warmup:";

export function readWarmupProgress(workoutId: number): WarmupProgress | null {
  try {
    const raw = window.sessionStorage.getItem(`${WARMUP_STORAGE_PREFIX}${workoutId}`);
    if (raw == null) return null;
    const parsed = JSON.parse(raw) as Partial<WarmupProgress>;
    if (typeof parsed.index !== "number" || !Array.isArray(parsed.statuses)) return null;
    return {
      index: Math.max(0, Math.floor(parsed.index)),
      statuses: parsed.statuses.filter(
        (status): status is WarmupStepStatus => status === "done" || status === "skipped",
      ),
      finished: parsed.finished === true,
      selfDone: parsed.selfDone === true,
    };
  } catch {
    return null;
  }
}

export function writeWarmupProgress(workoutId: number, progress: WarmupProgress): void {
  try {
    window.sessionStorage.setItem(`${WARMUP_STORAGE_PREFIX}${workoutId}`, JSON.stringify(progress));
  } catch {
    // Storage can be unavailable (sandboxed frame, private mode);
    // the in-memory state still drives this session's flow.
  }
}

export type GuidedPhase = "warmup" | "warmup-recovery" | "work" | "rest";

function ActiveWorkout({ workout, recent, weekSummaries, progressionAdvice, onCompleted, onDiscarded }: {
  workout: Workout;
  recent: Workout[];
  weekSummaries?: readonly WeekSummary[] | null;
  // W5.2: the W3.2 engine's advice, used only as the plate/warmup
  // tool's default target weight (display seed — no verdict is
  // derived from it here).
  progressionAdvice?: ProgressionAdviceEntry[];
  // W4.3-D1: fired once with this workout's id when completeWorkout
  // has genuinely succeeded, so App can show the completion receipt
  // for exactly this record on the start page.
  onCompleted: (workoutId: number) => void;
  // L2.3: fired only on a confirmed discard, so App can keep the
  // ✓ confirmation visible on the start screen this view unmounts to.
  onDiscarded: () => void;
}) {
  const queryClient = useQueryClient();
  // W2.2: restore this workout view's scroll position on return.
  useViewScrollRestore(activeViewKey(workout.id));
  const [, setClock] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [finishBlock, setFinishBlock] = useState<FinishGateReason | null>(null);
  const [finishFailed, setFinishFailed] = useState(false);
  const [finishing, setFinishing] = useState(false);
  // W3.1: the optional end-of-session self report (session RPE,
  // pain/form flags, notes). All defaults are empty = skipped; the
  // values live only in this component and are sent once, with the
  // completeWorkout call that actually finishes the workout. The
  // ref mirror lets the async finish flows read the latest values.
  const [sessionRpe, setSessionRpe] = useState<number | null>(null);
  const [painFlags, setPainFlags] = useState<string[]>([]);
  const [sessionNotes, setSessionNotes] = useState("");
  const [sessionPanelOpen, setSessionPanelOpen] = useState(false);
  const sessionRef = useRef({ rpe: null as number | null, painFlags: [] as string[], notes: "" });
  sessionRef.current = { rpe: sessionRpe, painFlags, notes: sessionNotes };
  const [unsavedPresent, setUnsavedPresent] = useState(false);
  const [selectedGuide, setSelectedGuide] = useState<{ guide: ExerciseGuide; key: string; trigger: HTMLElement } | null>(null);
  // W-UI-001-D1: the exercise the user picked by tapping a card
  // head. Null = no manual choice yet, so the first incomplete
  // exercise is current. Once set it changes only on another
  // card-head tap, a 查看 jump, or Enter-focus crossing into the
  // next exercise — never on a save callback or a timer tick.
  const [selectedExerciseKey, setSelectedExerciseKey] = useState<string | null>(null);
  // W-UI-001-D1: live per-set save state mirrored out of the handle
  // registry on every registration/status change, so the top save
  // aggregate and the card heads re-render with each row's status.
  const [handleStates, setHandleStates] = useState<ReadonlyMap<number, { status: SetSaveStatus; blocked: boolean; completed: boolean; draftWeight: string; draftReps: string; draftRir: string }>>(new Map());
  // W-TRAIN-FLOW-001: guided flow state. The phase walks
  // warmup → work ⇄ rest; a workout that already has saved
  // completed sets (server fact) resumes straight in "work" — it
  // never restarts the warmup and never re-creates sets. An
  // unfinished session-local warmup found on mount stops at
  // "warmup-recovery" and asks, instead of inventing progress.
  const [guidedPhase, setGuidedPhase] = useState<GuidedPhase>(() => {
    if (workout.sets.some((set) => set.completed)) return "work";
    const stored = readWarmupProgress(workout.id);
    if (stored?.finished) return "work";
    if (stored && (stored.index > 0 || stored.statuses.length > 0)) return "warmup-recovery";
    return "warmup";
  });
  const [warmupIndex, setWarmupIndex] = useState<number>(() => readWarmupProgress(workout.id)?.index ?? 0);
  const [warmupStatuses, setWarmupStatuses] = useState<WarmupStepStatus[]>(() => readWarmupProgress(workout.id)?.statuses ?? []);
  const [warmupOutcome, setWarmupOutcome] = useState<"steps" | "self" | null>(null);
  const [guidedSetId, setGuidedSetId] = useState<number | null>(null);
  // Sets the user explicitly skipped in the guided flow this
  // session. A skipped set stays incomplete in the record — it is
  // never auto-checked — and can still be done from 本次计划.
  const [skippedSetIds, setSkippedSetIds] = useState<ReadonlySet<number>>(new Set());
  const [guidedSaving, setGuidedSaving] = useState(false);
  const [guidedError, setGuidedError] = useState<"save" | "missing" | null>(null);
  const [pendingAddCount, setPendingAddCount] = useState(0);
  const finishButtonRef = useRef<HTMLButtonElement | null>(null);
  const preFinishFocusRef = useRef<HTMLElement | null>(null);
  // Rest timer lives only in this component's memory: no server writes, no
  // localStorage, so a page refresh resets it (workout data itself is still
  // covered by the per-set autosave).
  const [restTimer, setRestTimer] = useState<RestTimerState>(() => initRestTimer());
  const [restNow, setRestNow] = useState(() => Date.now());

  const handleSetCompleted = useCallback((exerciseKey?: string) => {
    // W-TIMER-001: with auto off, completing a set neither starts nor
    // restarts the timer (an already-running countdown is untouched);
    // with auto on this behaves exactly as before.
    // W4.1: when the completed exercise's plan template set a
    // default rest, the timer adopts it for this start — read from
    // the set's own build-time snapshot (rest_seconds), so a later
    // template edit never changes an in-progress session's rests.
    const planRest = exerciseKey
      ? workout.sets.find((set) => set.exercise_key === exerciseKey)?.rest_seconds ?? null
      : null;
    setRestTimer((state) => {
      if (!shouldAutoStartRest(state)) return state;
      const base = planRest != null ? { ...state, durationSec: planRest } : state;
      return startRestTimer(base, Date.now());
    });
  }, [workout.sets]);

  const updateRestTimer = useCallback((updater: (state: RestTimerState) => RestTimerState) => {
    setRestTimer(updater);
  }, []);

  // The interval only triggers re-renders; the remaining time is always
  // derived from endsAt and Date.now(), so backgrounding stays accurate.
  useEffect(() => {
    if (restTimer.endsAt == null) return undefined;
    setRestNow(Date.now());
    const tick = window.setInterval(() => setRestNow(Date.now()), 300);
    return () => window.clearInterval(tick);
  }, [restTimer.endsAt]);

  // Beep exactly once when the countdown reaches zero (unless muted), and
  // mark done so the 休息结束 state stays until skip or the next set.
  useEffect(() => {
    if (restTimer.endsAt == null || restTimer.done) return;
    if (!restTimerDone(restTimer, restNow)) return;
    if (!restTimer.muted) playRestBeep();
    setRestTimer((state) => (state.done ? state : { ...state, done: true }));
  }, [restTimer, restNow]);

  const setHandlesRef = useRef(new Map<number, SetSaveHandle>());

  // W-FINISH-001: shared pending-add registry. Every "+ 加一组"
  // click registers its mutateAsync promise here (the promise only
  // settles after the add landed and the dashboard refetch
  // completed, which is also what mounts the new SetRow and
  // registers its save handle); the entry is removed on settle.
  // Both finish paths join this registry via settlePendingAdds
  // before flushing or sealing anything.
  const pendingAddsRef = useRef(new Set<Promise<unknown>>());
  const registerPendingAdd = useCallback((promise: Promise<unknown>) => {
    pendingAddsRef.current.add(promise);
    // W-UI-001-D1: the pending-add count is rendered state too — the
    // top aggregate shows 正在添加一组 until the add is confirmed
    // and the new set has entered the current data version.
    setPendingAddCount(pendingAddsRef.current.size);
    const unregister = () => {
      pendingAddsRef.current.delete(promise);
      setPendingAddCount(pendingAddsRef.current.size);
    };
    void promise.then(unregister, unregister);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  // W0.2: warn on page leave while any set is dirty / saving / error.
  useEffect(() => {
    if (!unsavedPresent) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsavedPresent]);

  const refreshHandleStates = () => {
    const next = new Map<number, { status: SetSaveStatus; blocked: boolean; completed: boolean; draftWeight: string; draftReps: string; draftRir: string }>();
    for (const handle of setHandlesRef.current.values()) {
      const draft = handle.getDraft();
      next.set(handle.id, {
        status: handle.getStatus(),
        blocked: handle.isBlocked(),
        completed: handle.isCompleted(),
        draftWeight: draft.weight,
        draftReps: draft.reps,
        draftRir: draft.rir,
      });
    }
    setHandleStates(next);
    setUnsavedPresent(hasUnsavedSetStatus([...next.values()].map((entry) => entry.status)));
  };

  const registerSet = (id: number, handle: SetSaveHandle | null) => {
    if (handle) setHandlesRef.current.set(id, handle);
    else setHandlesRef.current.delete(id);
    refreshHandleStates();
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const complete = useMutation({
    // W3.1: the session self-report rides the one completion call;
    // empty values are sent as nulls, which the server stores as
    // NULL (skipped = not recorded).
    mutationFn: (session: { session_rpe: number | null; pain_flags: string[] | null; session_notes: string | null }) =>
      api.completeWorkout({ workout_id: workout.id, ...session }),
    onSuccess: refresh,
    // Failure surfacing lives in runComplete (it unseals every set
    // and reports in words); this onError only marks the failure as
    // handled so the SDK does not ALSO show it as a bottom notice.
    onError: () => {},
  });

  // W-FINISH-001: a finish attempt only counts when the complete
  // request resolves with ok === true — a business refusal
  // ({ ok: false }) is a failure just like a thrown error. On failure
  // every set is unsealed so all drafts stay editable and saveable,
  // and the failure is surfaced in words.
  async function runComplete(): Promise<boolean> {
    let result: { ok: boolean } | null = null;
    try {
      // W3.1: read the finish panel's latest values at send time.
      const session = sessionRef.current;
      result = await complete.mutateAsync({
        session_rpe: session.rpe,
        pain_flags: session.painFlags.length > 0 ? session.painFlags : null,
        session_notes: session.notes.trim() === "" ? null : session.notes,
      });
    } catch {
      result = null;
    }
    if (result && result.ok === true) {
      // W2.2: the workout is over — the start screen it returns to
      // starts at the top, so drop both views' saved positions
      // before the switch (the unmount save would otherwise keep
      // the pre-workout start position alive under its key). The
      // start screen is tabbed now: clear every tab's position too.
      clearViewScroll(START_VIEW_KEY);
      clearStartTabScrolls();
      clearViewScroll(activeViewKey(workout.id));
      onCompleted(workout.id);
      return true;
    }
    for (const handle of setHandlesRef.current.values()) handle.unseal();
    setFinishFailed(true);
    return false;
  }

  // W-FINISH-001 registration barrier, shared by both finish paths:
  // after the pending adds settle, re-fetch the LATEST dashboard,
  // take the current workout's full set-id list from THAT data as
  // the expected collection, and wait until the handle registry
  // covers every one of those ids. A dashboard refetch returning is
  // not registration: React may not have committed the new SetRow
  // (and its effect may not have registered the handle) yet, and
  // judging from the stale registry would silently skip a landed
  // add's unfinished set. Returns false when the fetch fails or any
  // expected set never registers — the caller then aborts the
  // finish (failure shown, entry unlocked, drafts kept) and never
  // calls complete.
  async function awaitFinalSetRegistration(): Promise<boolean> {
    let latest: Dashboard;
    try {
      latest = await queryClient.fetchQuery({
        queryKey: ["dashboard"],
        queryFn: () => api.getDashboard({ recent_limit: 20 }),
      });
    } catch {
      return false;
    }
    const current = latest.active_workout;
    const expectedIds = (current && current.id === workout.id ? current.sets : workout.sets).map((set) => set.id);
    const registration = await waitForExpectedSetRegistration(
      () => setHandlesRef.current.keys(),
      expectedIds,
    );
    return registration.ok;
  }

  // W-UI-001 finish gate + W-FINISH-001: flush every set over a
  // consistent handle set (flushAllHandles re-reads the registry and
  // re-flushes if the set changed mid-flush; an unstable batch counts
  // as unsaved), then let finishGateDecision consume the full result
  // of that same stable batch. Entry is locked from the moment the
  // finish flow starts (`finishing`) and stays locked until it ends.
  // Only a fully clean batch finishes directly — and then only after
  // sealing that exact batch, so no queued write can land after the
  // workout completes; anything else shows the confirmation for its
  // reason, because finishing would lose edits or skip sets.
  async function handleFinish() {
    // W-UI-001-D1: remember where focus was so cancelling the
    // finish confirmation can restore the exact pre-finish state.
    preFinishFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFinishFailed(false);
    setFinishing(true);
    try {
      // W-FINISH-001: join in-flight adds first, while the finishing
      // entry lock is held. A failed add aborts the finish outright
      // (failure shown, entry unlocked by the finally below, no
      // complete attempted); a landed add has already refreshed the
      // dashboard, so its new SetRow is registered in the handle
      // registry and the flush/gate below judges the FINAL set
      // collection.
      const adds = await settlePendingAdds(() => [...pendingAddsRef.current]);
      if (!adds.ok) {
        setFinishFailed(true);
        return;
      }
      // Registration barrier: only once the registry provably covers
      // every set of the latest dashboard version may the flush/gate
      // below judge the final collection.
      const registered = await awaitFinalSetRegistration();
      if (!registered) {
        setFinishFailed(true);
        return;
      }
      const { handles, results, stable } = await flushAllHandles(() => [...setHandlesRef.current.values()]);
      const snapshots = handles.map((handle, index) => ({
        flushOk: stable && (results[index] ?? false),
        status: handle.getStatus(),
        blocked: handle.isBlocked(),
        completed: handle.isCompleted(),
      }));
      refreshHandleStates();
      const decision = finishGateDecision(snapshots);
      if (decision.proceed) {
        // Seal the batch first: the save queues issue no new writes
        // from here on. `finishing` is NOT reset before runComplete
        // returns; on failure runComplete unseals everything and the
        // drafts stay editable, and only then does the finally below
        // unlock entry.
        for (const handle of handles) handle.seal();
        await runComplete();
        return;
      }
      setFinishBlock(decision.reason);
    } finally {
      setFinishing(false);
    }
  }

  // Confirmed finish despite pending edits: seal AND settle every
  // set's save queue first — no queued write may still be in flight
  // when the complete request is sent, so nothing can land after the
  // workout is finished. The seal runs through
  // sealAllAndSettleStable: the registry is re-read after each round
  // and any handle registered mid-round is sealed and settled too,
  // so complete is never sent over an unchecked new set. If the
  // registry never stabilises, the finish aborts — everything is
  // unsealed, the failure is surfaced, and no complete is attempted.
  // If the complete then fails (thrown or ok !== true), runComplete
  // unseals everything and the workout stays editable with all drafts
  // intact. Entry stays locked (`finishing`) until the flow ends.
  async function confirmFinishAnyway() {
    setFinishBlock(null);
    setFinishFailed(false);
    setFinishing(true);
    try {
      // W-FINISH-001: same pending-add join as handleFinish, before
      // any seal — a failed add aborts with the failure shown and no
      // complete attempted; a landed add's new SetRow is sealed and
      // settled by the rounds below like every other set.
      const adds = await settlePendingAdds(() => [...pendingAddsRef.current]);
      if (!adds.ok) {
        setFinishFailed(true);
        return;
      }
      // Same registration barrier as handleFinish, before any seal:
      // the seal rounds below must cover the landed add's set too,
      // and a set whose handle never registered aborts the finish
      // here (nothing sealed yet, drafts untouched).
      const registered = await awaitFinalSetRegistration();
      if (!registered) {
        setFinishFailed(true);
        return;
      }
      const { stable } = await sealAllAndSettleStable(() => [...setHandlesRef.current.values()]);
      if (!stable) {
        for (const handle of setHandlesRef.current.values()) handle.unseal();
        setFinishFailed(true);
        return;
      }
      await runComplete();
    } finally {
      setFinishing(false);
    }
  }
  // W3.1: the finish panel's explicit one-tap skip — clear the
  // session self-report back to empty (the ref first, so the
  // completion sent by the finish flow below reads the cleared
  // values, not the pre-render state) and run the normal finish
  // flow, which applies its usual flush/gate before completing
  // with all-null session fields.
  function skipSessionAndFinish() {
    sessionRef.current = { rpe: null, painFlags: [], notes: "" };
    setSessionRpe(null);
    setPainFlags([]);
    setSessionNotes("");
    void handleFinish();
  }

  const [discardFailed, setDiscardFailed] = useState(false);
  const discard = useMutation({
    // L2.3: ok !== true is a failure, not a silent success; the
    // workout and every typed draft stay on screen for a retry.
    mutationFn: async () => {
      const result = await api.discardWorkout({ workout_id: workout.id });
      if (!result.ok) throw new Error("discard-refused");
      return result;
    },
    onMutate: () => setDiscardFailed(false),
    onError: () => setDiscardFailed(true),
    onSuccess: () => {
      onDiscarded();
      // W2.2: discarding ends the workout like finishing does —
      // the start screen it returns to starts at the top.
      clearViewScroll(START_VIEW_KEY);
      clearStartTabScrolls();
      clearViewScroll(activeViewKey(workout.id));
      refresh();
    },
  });

  const previousByExercise = useMemo(() => {
    // W1.3: cross-unit workouts are comparable too — take the latest
    // completed set per exercise from the most recent completed workout
    // that has one, converting its weight into this workout's unit.
    const result = new Map<string, PreviousMark>();
    for (const oldWorkout of recent) {
      const unitConverted = oldWorkout.unit !== workout.unit;
      for (const set of [...oldWorkout.sets].reverse()) {
        if (set.completed && !result.has(set.exercise_key)) {
          result.set(set.exercise_key, {
            weight: set.weight == null
              ? null
              : unitConverted
                ? convertWeightValue(set.weight, oldWorkout.unit, workout.unit)
                : set.weight,
            reps: set.reps,
            converted: unitConverted && set.weight != null,
          });
        }
      }
    }
    return result;
  }, [recent, workout.unit]);

  const total = workout.sets.length;
  const meta = ROUTINE_META[workout.routine];
  const exerciseGroups = groupSets(workout.sets);
  // W-UI-001-D1: per-set snapshots merge the live save-handle state
  // (registered by each mounted SetRow) over the server data, so the
  // top completion count, the save aggregate and the card heads all
  // read one draft-aware picture. A pending add is not in
  // workout.sets yet, so it never inflates the total — it surfaces
  // separately through the aggregate's 正在添加一组 state, and only
  // counts once the server confirms it into the current data.
  const setSnapshots: (SetSaveSnapshot & { completed: boolean })[] = workout.sets.map((set) => {
    const handle = handleStates.get(set.id);
    return {
      id: set.id,
      exerciseKey: set.exercise_key,
      status: handle?.status ?? "saved",
      blocked: handle?.blocked ?? (set.completed && set.reps == null),
      completed: handle?.completed ?? set.completed,
    };
  });
  const doneCount = setSnapshots.filter((snapshot) => snapshot.completed).length;
  const saveAggregate = aggregateSaveStates(setSnapshots, { pendingAdds: pendingAddCount, finishing });
  const headInfoByKey: Record<string, ExerciseHeadInfo> = {};
  for (const group of exerciseGroups) {
    const list = setSnapshots.filter((snapshot) => snapshot.exerciseKey === group.key);
    const errorCount = list.filter((snapshot) => snapshot.status === "error").length;
    const blockedCount = list.filter((snapshot) => snapshot.blocked).length;
    const dirtyCount = list.filter((snapshot) => snapshot.status === "dirty").length;
    const savingCount = list.filter((snapshot) => snapshot.status === "saving").length;
    let statusText: string | null = null;
    let statusKind: ExerciseHeadInfo["statusKind"] = null;
    if (errorCount > 0) {
      statusText = `有 ${errorCount} 组保存失败`;
      statusKind = "error";
    } else if (blockedCount > 0) {
      statusText = blockedCount > 1 ? `${blockedCount} 组需补次数` : "需补次数";
      statusKind = "blocked";
    } else if (dirtyCount > 0) {
      statusText = "有未保存修改";
      statusKind = "dirty";
    } else if (savingCount > 0) {
      statusText = "保存中…";
      statusKind = "saving";
    }
    headInfoByKey[group.key] = {
      doneCount: list.filter((snapshot) => snapshot.completed).length,
      statusText,
      statusKind,
    };
  }
  // W-UI-001-D1 + W-TIMER-001: the current exercise anchors both the
  // single expanded card and the rest-timer UI, and follows the same
  // rule — a manual card-head selection wins over the first
  // incomplete exercise.
  const currentKey = resolveCurrentExerciseKey(
    exerciseGroups.map((group) => ({
      key: group.key,
      hasIncomplete: setSnapshots.some((snapshot) => snapshot.exerciseKey === group.key && !snapshot.completed),
    })),
    selectedExerciseKey,
  );
  // --- W-TRAIN-FLOW-001: guided flow derivation + handlers ---
  // The guided card works on the flat plan order. A set counts as
  // done only through its registered save handle (the live draft)
  // or, before registration, the server record — the same facts the
  // finish gate judges. Skipped sets are passed over for "current"
  // but stay incomplete everywhere in the record.
  const warmupSteps = warmupStepsFor(workout.routine);
  const flatGuidedSets = exerciseGroups.flatMap((group) => group.sets.map((set) => ({ group, set })));
  const isGuidedDone = (set: WorkoutSet): boolean => {
    const handle = setHandlesRef.current.get(set.id);
    return handle ? handle.isCompleted() : (handleStates.get(set.id)?.completed ?? set.completed);
  };
  const guidedCurrent = (() => {
    const preferred = flatGuidedSets.find(
      (item) => item.set.id === guidedSetId && !isGuidedDone(item.set) && !skippedSetIds.has(item.set.id),
    );
    if (preferred) return preferred;
    return flatGuidedSets.find((item) => !isGuidedDone(item.set) && !skippedSetIds.has(item.set.id)) ?? null;
  })();
  const guidedNext = (() => {
    if (!guidedCurrent) return null;
    const index = flatGuidedSets.findIndex((item) => item.set.id === guidedCurrent.set.id);
    for (let i = index + 1; i < flatGuidedSets.length; i += 1) {
      const item = flatGuidedSets[i];
      if (item && !isGuidedDone(item.set) && !skippedSetIds.has(item.set.id)) return item;
    }
    return null;
  })();

  function guidedSetPreview(item: { group: (typeof flatGuidedSets)[number]["group"]; set: WorkoutSet }): string {
    const snapshot = handleStates.get(item.set.id);
    const weight = snapshot ? snapshot.draftWeight : item.set.weight != null ? String(item.set.weight) : "";
    const reps = snapshot ? snapshot.draftReps : item.set.reps != null ? String(item.set.reps) : "";
    const timed = isTimedTarget(item.set.target_reps);
    const loadText = timed
      ? `${reps !== "" ? reps : item.set.target_reps} 秒`
      : `${weight !== "" ? `${weight}${workout.unit}` : "自重"} × ${reps !== "" ? reps : `目标 ${item.set.target_reps}`} 次`;
    return `${item.group.name} · 第 ${item.set.set_number} 组 · ${loadText}`;
  }

  function finishWarmup(selfDone: boolean, statuses: WarmupStepStatus[] = warmupStatuses, index: number = warmupIndex) {
    writeWarmupProgress(workout.id, { index, statuses, finished: true, selfDone });
    setWarmupOutcome(selfDone ? "self" : "steps");
    setGuidedPhase("work");
  }

  function advanceWarmup(status: WarmupStepStatus) {
    const nextStatuses = [...warmupStatuses];
    nextStatuses[warmupIndex] = status;
    setWarmupStatuses(nextStatuses);
    if (warmupIndex + 1 >= warmupSteps.length) {
      finishWarmup(false, nextStatuses, warmupIndex);
      return;
    }
    const nextIndex = warmupIndex + 1;
    setWarmupIndex(nextIndex);
    writeWarmupProgress(workout.id, { index: nextIndex, statuses: nextStatuses, finished: false, selfDone: false });
  }

  function restartWarmup() {
    setWarmupIndex(0);
    setWarmupStatuses([]);
    writeWarmupProgress(workout.id, { index: 0, statuses: [], finished: false, selfDone: false });
    setGuidedPhase("warmup");
  }

  // After a guided save lands, move to the next open set: rest
  // first when one exists (the countdown starts only under the
  // existing auto setting; the rest screen itself always shows).
  function advanceAfterGuidedSave(savedSetId: number) {
    const index = flatGuidedSets.findIndex((item) => item.set.id === savedSetId);
    let next: (typeof flatGuidedSets)[number] | null = null;
    for (let i = index + 1; i < flatGuidedSets.length; i += 1) {
      const item = flatGuidedSets[i];
      if (item && !isGuidedDone(item.set) && !skippedSetIds.has(item.set.id)) { next = item; break; }
    }
    if (!next) {
      next = flatGuidedSets.find((item) => !isGuidedDone(item.set) && !skippedSetIds.has(item.set.id)) ?? null;
    }
    refreshHandleStates();
    if (!next) {
      setGuidedSetId(null);
      setGuidedPhase("work");
      return;
    }
    setGuidedSetId(next.set.id);
    setSelectedExerciseKey(next.group.key);
    // W4.1: the rest after a guided set uses the just-completed
    // exercise's plan default rest (the set's build-time snapshot)
    // when one was set; the start below then runs with it.
    const completedItem = flatGuidedSets.find((item) => item.set.id === savedSetId);
    const planRest = completedItem?.set.rest_seconds ?? null;
    if (planRest != null) {
      setRestTimer((state) => ({ ...state, durationSec: planRest }));
    }
    setRestTimer((state) => (shouldAutoStartRest(state) ? startRestTimer(state, Date.now()) : state));
    setGuidedPhase("rest");
  }

  // 完成这组： submits the current set's id with the values visible
  // on the guided card (the row's own draft). Only a confirmed save
  // advances the flow and starts the rest countdown; a failure
  // stays on this set with the input kept and a retry offered.
  async function handleGuidedComplete() {
    if (!guidedCurrent || guidedSaving || finishing) return;
    const setId = guidedCurrent.set.id;
    const handle = setHandlesRef.current.get(setId);
    if (!handle) {
      setGuidedError("save");
      return;
    }
    if (handle.getDraft().reps.trim() === "") {
      setGuidedError("missing");
      return;
    }
    setGuidedError(null);
    setGuidedSaving(true);
    let ok = false;
    try {
      ok = await handle.completeAndFlush();
    } catch {
      ok = false;
    }
    setGuidedSaving(false);
    refreshHandleStates();
    if (!ok) {
      setGuidedError(handle.getDraft().completed ? "save" : "missing");
      return;
    }
    advanceAfterGuidedSave(setId);
  }

  // Retry after a failed guided save: when the draft already
  // carries the completion, a plain flush re-sends it; otherwise
  // the full complete path runs again.
  async function handleGuidedRetry() {
    if (!guidedCurrent || guidedSaving || finishing) return;
    const setId = guidedCurrent.set.id;
    const handle = setHandlesRef.current.get(setId);
    if (!handle) {
      setGuidedError("save");
      return;
    }
    if (!handle.getDraft().completed) {
      await handleGuidedComplete();
      return;
    }
    setGuidedError(null);
    setGuidedSaving(true);
    let ok = false;
    try {
      ok = await handle.flush();
    } catch {
      ok = false;
    }
    setGuidedSaving(false);
    refreshHandleStates();
    if (!ok) {
      setGuidedError("save");
      return;
    }
    advanceAfterGuidedSave(setId);
  }

  function handleGuidedSkip() {
    if (!guidedCurrent || guidedSaving) return;
    const setId = guidedCurrent.set.id;
    const nextSkipped = new Set(skippedSetIds);
    nextSkipped.add(setId);
    setSkippedSetIds(nextSkipped);
    setGuidedError(null);
    const index = flatGuidedSets.findIndex((item) => item.set.id === setId);
    let next: (typeof flatGuidedSets)[number] | null = null;
    for (let i = index + 1; i < flatGuidedSets.length; i += 1) {
      const item = flatGuidedSets[i];
      if (item && !isGuidedDone(item.set) && !nextSkipped.has(item.set.id)) { next = item; break; }
    }
    setGuidedSetId(next?.set.id ?? null);
    if (next) setSelectedExerciseKey(next.group.key);
  }

  function guidedDraftChange(field: "weight" | "reps" | "rir", value: string) {
    if (!guidedCurrent) return;
    const handle = setHandlesRef.current.get(guidedCurrent.set.id);
    if (!handle) return;
    if (field === "rir" && !isValidRirDraft(value)) return;
    handle.applyDraft({ ...handle.getDraft(), [field]: value });
    if (guidedError) setGuidedError(null);
    refreshHandleStates();
  }

  const suggestedTargetFor = (exerciseKey: string): { value: number | null; source: "engine" | "previous" | null } => {
    const advice = progressionAdvice?.find((entry) => entry.exercise_key === exerciseKey);
    if (advice && advice.suggested_weight != null) {
      return {
        value: advice.unit !== workout.unit
          ? convertWeightValue(advice.suggested_weight, advice.unit, workout.unit)
          : advice.suggested_weight,
        source: "engine",
      };
    }
    const previousWeight = previousByExercise.get(exerciseKey)?.weight ?? null;
    return { value: previousWeight, source: previousWeight != null ? "previous" : null };
  };

  function focusSetInput(setId: number, field: "weight" | "reps") {
    // Two frames: the target exercise may need one render to expand
    // before its input becomes focusable.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLInputElement>(`input[data-focus-set="${setId}"][data-focus-field="${field}"]`)
          ?.focus();
      });
    });
  }

  // W-UI-001-D1: the aggregate's 查看 — expand the first abnormal
  // exercise (it becomes the current one) and focus its first
  // abnormal set: the reps input when reps are what's missing, the
  // weight input otherwise.
  function handleViewAbnormal() {
    const target = saveAggregate.firstAbnormal;
    if (!target) return;
    setSelectedExerciseKey(target.exerciseKey);
    focusSetInput(target.setId, target.blocked ? "reps" : "weight");
  }

  // W-UI-001-D1: Enter in a set input has already saved through the
  // normal blur path inside SetRow; here focus only moves on —
  // within the set, to the next set, across into the next exercise
  // (which becomes current and expands), or, after the very last
  // input, back to the 结束训练 button with the keyboard dismissed
  // by the blur.
  function handleEnterNext(exerciseKey: string, setId: number, field: "weight" | "reps") {
    const target = nextFocusTarget(buildFocusOrder(exerciseGroups), { exerciseKey, setId, field });
    if (!target) return;
    if (target.kind === "finish") {
      finishButtonRef.current?.focus();
      return;
    }
    setSelectedExerciseKey(target.target.exerciseKey);
    focusSetInput(target.target.setId, target.target.field);
  }

  // W-UI-001-D1: cancelling the finish confirmation restores the
  // pre-finish state — the current-exercise selection was never
  // touched by the finish flow, and focus returns to the element
  // that held it when 结束训练 was pressed.
  function cancelFinish() {
    setFinishBlock(null);
    const target = preFinishFocusRef.current;
    requestAnimationFrame(() => {
      if (target && target.isConnected) target.focus();
    });
  }

  return (
    <main className="active-shell">
      <header className="active-header">
        <div>
          <p className="live-label"><span />训练中</p>
          <h1>{meta.title}</h1>
        </div>
        <div className="timer" aria-label={`训练时长 ${formatDuration(workout.started_at)}`}>
          <strong>{formatDuration(workout.started_at)}</strong>
        </div>
      </header>

      {/* W-TRAIN-FLOW-001: the in-workout first screen is the guided
          flow only — no weekly progress or analysis up here (the
          week block lives in a collapsed section below). */}

      {/* LIFE-DESIGN-001-B2B (8): progress bar + status bar merged
          into ONE row — completion count, an inline progress track,
          and the save-state text. Save-state logic, the 查看 jump
          and every in-flight state are unchanged. */}
      <div className="workout-status-bar workout-status-merged">
        <span className="completion-count">已完成 {doneCount} / {total} 组</span>
        <span className="progress-track progress-track-inline" role="img" aria-label={`已完成 ${doneCount} 组，共 ${total} 组`}>
          <span style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
        </span>
        <span className="save-aggregate" data-kind={saveAggregate.kind} role="status">
          {saveAggregate.label}
          {saveAggregate.firstAbnormal && (saveAggregate.kind === "error" || saveAggregate.kind === "blocked") ? (
            <button type="button" className="save-aggregate-view" onClick={handleViewAbnormal}>查看</button>
          ) : null}
        </span>
      </div>

      {/* W-TRAIN-FLOW-001: the guided flow — one thing at a time.
          Warmup steps are preparation only (never sets); the work
          card shows exactly the current set; rest shows the
          countdown and the next set. The full plan table stays
          mounted below in 本次计划， so every SetRow handle, dirty
          draft and finish protection is untouched by this flow. */}
      <ProvenanceNote id="activeProgress" />
      {guidedPhase === "warmup-recovery" ? (
        <section className="guided-card" aria-label="热身进度恢复">
          <p className="guided-kicker">准备热身 · 上次没做完</p>
          <h2 className="guided-exercise">热身进行到第 {Math.min(warmupIndex + 1, warmupSteps.length)} / {warmupSteps.length} 项</h2>
          <p className="guided-note">热身进度只存在这台设备上，没有写入训练记录；正式组的记录不受影响，也不会重新开始。下面选一个：</p>
          <button type="button" className="guided-primary" onClick={() => finishWarmup(true)}>
            已热身，进入正式训练
          </button>
          <div className="guided-secondary-row">
            <button type="button" onClick={() => setGuidedPhase("warmup")}>继续热身（从第 {Math.min(warmupIndex + 1, warmupSteps.length)} 项）</button>
            <button type="button" onClick={restartWarmup}>重新热身</button>
          </div>
        </section>
      ) : null}

      {guidedPhase === "warmup" ? (
        <section className="guided-card" aria-label="准备热身">
          <p className="guided-kicker">准备热身 · 第 {Math.min(warmupIndex + 1, warmupSteps.length)} / {warmupSteps.length} 项 · 正式组 {doneCount}/{total}（热身不计入）</p>
          <h2 className="guided-exercise">{warmupSteps[warmupIndex] ?? ""}</h2>
          <p className="guided-note">照着做就行：不用选比例、不用配片、不用手动加组。做完点「完成这项」进入下一项。</p>
          <button type="button" className="guided-primary" onClick={() => advanceWarmup("done")}>
            完成这项
          </button>
          <div className="guided-secondary-row">
            <button type="button" onClick={() => advanceWarmup("skipped")}>跳过这项（记为跳过）</button>
            <button type="button" onClick={() => finishWarmup(true)}>已自行热身，进入正式训练</button>
          </div>
          <ol className="guided-warmup-list">
            {warmupSteps.map((step, index) => {
              const status = index === warmupIndex ? "当前" : warmupStatuses[index] === "done" ? "✓ 已完成" : warmupStatuses[index] === "skipped" ? "— 已跳过" : "待做";
              return (
                <li key={`${step}-${index}`} data-current={index === warmupIndex || undefined}>
                  <span>{step}</span>
                  <span className="guided-warmup-status">{status}</span>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {guidedPhase === "rest" ? (
        <section className="guided-card" aria-label="休息">
          <p className="guided-kicker">✓ 上一组已保存 · 正式组 {doneCount}/{total}</p>
          <h2 className="guided-exercise">休息</h2>
          {restTimer.endsAt != null ? (
            <>
              {restTimerDone(restTimer, restNow) ? (
                <p className="guided-rest-done">✓ 可以开始了。倒计时结束不会自动开始下一组。</p>
              ) : null}
              <RestTimerPanel timer={restTimer} nowMs={restNow} onChange={updateRestTimer} />
              {!REST_DURATIONS.includes(restTimer.durationSec) ? (
                <p className="guided-note">本动作的计划默认休息是 {restTimer.durationSec} 秒（来自所用模板版本）。</p>
              ) : null}
            </>
          ) : (
            <div className="guided-rest-manual">
              <p className="guided-note">{restTimer.autoEnabled ? "计时已结束或被跳过。" : "自动休息计时已关，计时没有启动。"}准备好后直接开始下一组，也可以先开始计时。</p>
              <div className="rest-timer-durations" role="group" aria-label="休息时长（开始计时时生效）">
                {REST_DURATIONS.map((seconds) => (
                  <button
                    key={seconds}
                    type="button"
                    aria-pressed={restTimer.durationSec === seconds}
                    onClick={() => updateRestTimer((state) => setRestDuration(state, seconds))}
                  >
                    {seconds} 秒
                  </button>
                ))}
              </div>
              {!REST_DURATIONS.includes(restTimer.durationSec) ? (
                <p className="guided-note">当前默认 {restTimer.durationSec} 秒是本动作在计划里设的默认休息。</p>
              ) : null}
              <button type="button" className="guided-secondary" onClick={() => updateRestTimer((state) => startRestTimer(state, Date.now()))}>
                开始计时
              </button>
              <RestAutoToggle timer={restTimer} onChange={updateRestTimer} />
              <ProvenanceNote id="restTimer" />
            </div>
          )}
          <p className="guided-next">下一组：{guidedCurrent ? guidedSetPreview(guidedCurrent) : "结束训练"}</p>
          <button
            type="button"
            className="guided-primary"
            onClick={() => {
              updateRestTimer((state) => skipRestTimer(state));
              setGuidedPhase("work");
            }}
          >
            开始下一组
          </button>
        </section>
      ) : null}

      {guidedPhase === "work" ? (
        guidedCurrent ? (() => {
          const item = guidedCurrent;
          const set = item.set;
          const guide = EXERCISE_GUIDES[item.group.key];
          const snapshot = handleStates.get(set.id);
          const weightValue = snapshot?.draftWeight ?? (set.weight != null ? String(set.weight) : "");
          const repsValue = snapshot?.draftReps ?? (set.reps != null ? String(set.reps) : "");
          const rirValue = snapshot?.draftRir ?? (set.rir != null ? String(set.rir) : "");
          const timed = isTimedTarget(set.target_reps);
          const weightNumber = weightValue.trim() === "" ? null : Number(weightValue);
          const plateCombo = BARBELL_EXERCISE_KEYS.has(item.group.key) && weightNumber != null && Number.isFinite(weightNumber) && weightNumber > 0
            ? calcPlateCombo(weightNumber, DEFAULT_BAR_WEIGHT[workout.unit], workout.unit)
            : null;
          const isDumbbell = DUMBBELL_EXERCISE_KEYS.has(item.group.key);
          const perSide = PER_SIDE_EXERCISE_KEYS.has(item.group.key);
          const hasPrefill = set.weight != null || set.reps != null;
          const exerciseIndex = exerciseGroups.findIndex((group) => group.key === item.group.key);
          const suggested = suggestedTargetFor(item.group.key);
          const warmupLine = warmupOutcome === "self"
            ? "准备热身：已自行热身 ✓"
            : warmupOutcome === "steps"
              ? `准备热身：完成 ${warmupStatuses.filter((status) => status === "done").length} 项 · 跳过 ${warmupStatuses.filter((status) => status === "skipped").length} 项`
              : null;
          const sourceText = hasPrefill
            ? "数值已按上次表现预填（含渐进建议）：核对无误直接点「完成这组」；改了数字，就按改后的实际值存档。"
            : timed
              ? "第一次记录这个动作：填上实际保持的秒数，点「完成这组」才会存档；不会替你编一个秒数。"
              : "第一次记录这个动作：填上实际用的重量和次数，点「完成这组」才会存档；重量不知道就留空，不要填 0。";
          return (
            <section className="guided-card" aria-label="当前这一组">
              <p className="guided-kicker">
                第 {exerciseIndex + 1}/{exerciseGroups.length} 个动作 · 正式组 {doneCount}/{total}
                {warmupLine ? ` · ${warmupLine}` : ""}
              </p>
              <h2 className="guided-exercise">{item.group.name}</h2>
              <p className="guided-set-line">第 {set.set_number} 组 / 共 {item.group.sets.length} 组 · 目标 {set.target_reps}{timed ? "" : " 次"}</p>
              {guide?.cues[0] ? <p className="guided-cue">要领：{guide.cues[0]}</p> : null}
              {guide ? (
                <button type="button" className="guided-guide-button" onClick={(event) => setSelectedGuide({ guide, key: item.group.key, trigger: event.currentTarget })}>
                  看示范与要领
                </button>
              ) : null}
              <div className="guided-fields">
                {timed ? (
                  <label className="guided-field">
                    <span>保持秒数（目标 {set.target_reps}）</span>
                    <input
                      {...FIELDS.updateSet.reps}
                      aria-label={`${item.group.name} 第 ${set.set_number} 组秒数`}
                      inputMode="numeric"
                      type="number"
                      step="1"
                      value={repsValue}
                      disabled={finishing || guidedSaving}
                      onChange={(event) => guidedDraftChange("reps", event.target.value)}
                      placeholder={set.target_reps.replace(/[^0-9]/g, "") || "秒"}
                    />
                  </label>
                ) : (
                  <>
                    <label className="guided-field">
                      <span>重量（{workout.unit}）{isDumbbell ? " · 单只哑铃" : ""}</span>
                      <input
                        {...FIELDS.updateSet.weight}
                        aria-label={`${item.group.name} 第 ${set.set_number} 组重量，单位 ${workout.unit}${isDumbbell ? "，单只哑铃" : ""}`}
                        inputMode="decimal"
                        type="number"
                        step="0.5"
                        value={weightValue}
                        disabled={finishing || guidedSaving}
                        onChange={(event) => guidedDraftChange("weight", event.target.value)}
                        placeholder="自重留空"
                      />
                    </label>
                    <label className="guided-field">
                      <span>次数（目标 {set.target_reps}）</span>
                      <input
                        {...FIELDS.updateSet.reps}
                        aria-label={`${item.group.name} 第 ${set.set_number} 组次数`}
                        inputMode="numeric"
                        type="number"
                        step="1"
                        value={repsValue}
                        disabled={finishing || guidedSaving}
                        onChange={(event) => guidedDraftChange("reps", event.target.value)}
                        placeholder="实际次数"
                      />
                    </label>
                  </>
                )}
              </div>
              {perSide ? <p className="guided-note">左右两侧各做一遍，上面填单侧的{timed ? "秒数" : "次数"}。</p> : null}
              {isDumbbell && !timed ? <p className="guided-note">重量按单只哑铃计，不是两只合计。</p> : null}
              {plateCombo ? (
                <p className="guided-plate">
                  {plateCombo.exact ? "✓ " : "— 最接近可配："}总重 {formatPlateWeight(plateCombo.achievedWeight)}{workout.unit}（含杠 {formatPlateWeight(DEFAULT_BAR_WEIGHT[workout.unit])}{workout.unit}）· 每侧：{formatPlatesPerSide(plateCombo.platesPerSide)}
                </p>
              ) : null}
              <p className="guided-source">{sourceText}</p>
              <ProvenanceNote id="guidedSet" />
              {guidedError === "missing" ? (
                <p className="guided-error" role="alert">未保存：先填{timed ? "秒数" : "次数"}——目标范围不会自动当成实际{timed ? "秒数" : "次数"}存档。</p>
              ) : null}
              {guidedError === "save" ? (
                <p className="guided-error" role="alert">✕ 这一组保存失败：未保存，输入已保留，重试即可。</p>
              ) : null}
              <button
                type="button"
                className="guided-primary"
                disabled={guidedSaving || finishing}
                onClick={() => void handleGuidedComplete()}
              >
                {guidedSaving ? "⟳ 正在保存这一组…" : "完成这组"}
              </button>
              {guidedError === "save" ? (
                <button type="button" className="guided-secondary" disabled={guidedSaving || finishing} onClick={() => void handleGuidedRetry()}>
                  重试保存
                </button>
              ) : null}
              <div className="guided-secondary-row">
                <button type="button" disabled={guidedSaving || finishing} onClick={handleGuidedSkip}>
                  跳过这组（未完成）
                </button>
              </div>
              <details className="guided-tools">
                <summary>调整 / 训练工具（可选） <span>配片 · 热身比例预览 · RIR</span></summary>
                <div className="guided-tools-body">
                  <label className="guided-rir">
                    <span>RIR 剩余次数（可选 0–5）</span>
                    <input
                      aria-label={`${item.group.name} 第 ${set.set_number} 组 RIR 剩余次数，可选，0 到 5`}
                      inputMode="numeric"
                      type="number"
                      min="0"
                      max="5"
                      step="1"
                      value={rirValue}
                      disabled={finishing || guidedSaving}
                      onChange={(event) => guidedDraftChange("rir", event.target.value)}
                      placeholder="—"
                    />
                  </label>
                  <PlateWarmupTool
                    exerciseName={item.group.name}
                    unit={workout.unit}
                    defaultTarget={suggested.value}
                    defaultTargetSource={suggested.source}
                    locked={finishing}
                  />
                </div>
              </details>
              <p className="guided-next">下一步：{guidedNext ? guidedSetPreview(guidedNext) : "结束训练"}</p>
            </section>
          );
        })() : (
          <section className="guided-card" aria-label="正式组已处理完">
            {doneCount === total ? (
              <>
                <p className="guided-kicker">正式组 {doneCount}/{total}</p>
                <h2 className="guided-exercise">✓ 全部正式组已完成</h2>
                <p className="guided-note">点下方「结束训练」收尾，进入历史记录。</p>
              </>
            ) : (
              <>
                <p className="guided-kicker">正式组 {doneCount}/{total}</p>
                <h2 className="guided-exercise">其余组已跳过（未完成）</h2>
                <p className="guided-note">跳过的组没有打勾，仍可在下方「本次计划」里逐组补做，或直接结束训练。</p>
                <button type="button" className="guided-secondary" onClick={() => setSkippedSetIds(new Set())}>
                  回到第一个未完成组
                </button>
              </>
            )}
          </section>
        )
      ) : null}

      <details className="plan-overview">
        <summary>本次计划 <span>全部 {exerciseGroups.length} 个动作 · {total} 组 · 可改任意一组</span></summary>
        <div className="exercise-stack">
          {exerciseGroups.map((exercise) => (
            <ExerciseBlock
              key={exercise.key}
              workout={workout}
              exercise={exercise}
              previous={previousByExercise.get(exercise.key)}
              suggestedTarget={(() => {
                const advice = progressionAdvice?.find((entry) => entry.exercise_key === exercise.key);
                if (advice && advice.suggested_weight != null) {
                  return advice.unit !== workout.unit
                    ? convertWeightValue(advice.suggested_weight, advice.unit, workout.unit)
                    : advice.suggested_weight;
                }
                return previousByExercise.get(exercise.key)?.weight ?? null;
              })()}
              suggestedTargetSource={(() => {
                const advice = progressionAdvice?.find((entry) => entry.exercise_key === exercise.key);
                if (advice && advice.suggested_weight != null) return "engine" as const;
                return previousByExercise.get(exercise.key)?.weight != null ? "previous" as const : null;
              })()}
              entryLocked={finishing}
              expanded={exercise.key === currentKey}
              headInfo={headInfoByKey[exercise.key] ?? { doneCount: 0, statusText: null, statusKind: null }}
              onSelect={() => {
                setSelectedExerciseKey(exercise.key);
                const firstOpen = exercise.sets.find((set) => !isGuidedDone(set) && !skippedSetIds.has(set.id));
                if (firstOpen) {
                  setGuidedSetId(firstOpen.id);
                  if (guidedPhase === "rest") setGuidedPhase("work");
                }
              }}
              onChanged={refresh}
              onSetCompleted={handleSetCompleted}
              onOpenGuide={(guide, key, trigger) => setSelectedGuide({ guide, key, trigger })}
              onRegisterSet={registerSet}
              onRegisterPendingAdd={registerPendingAdd}
              onEnterNextSet={(setId, field) => handleEnterNext(exercise.key, setId, field)}
            />
          ))}
        </div>
      </details>

      <details className="plan-overview">
        <summary>本周进度 <span>展开看本周已完成记录</span></summary>
        <CurrentWeekProgress workouts={recent} weekSummaries={weekSummaries} activeWorkout={workout} compact />
      </details>

      <section className="session-panel" aria-label="训练感受（可选）">
        <button
          type="button"
          className="session-panel-toggle"
          aria-expanded={sessionPanelOpen}
          onClick={() => setSessionPanelOpen((open) => !open)}
          disabled={finishing}
        >
          <span>训练感受（可选）</span>
          <span className="session-panel-state">
            {sessionRpe != null || painFlags.length > 0 || sessionNotes.trim() !== "" ? "已填写 · " : "未填写 · "}
            {sessionPanelOpen ? "收起" : "展开"}
          </span>
        </button>
        {sessionPanelOpen ? (
          <div className="session-panel-body">
            <p className="session-panel-hint">全部可跳过：不填也能直接点「结束训练」，不会影响打卡。</p>
            <div className="session-field">
              <span className="session-field-label" id="session-rpe-label">
                整体强度 RPE（1 轻松 – 10 力竭）{sessionRpe != null ? ` · 已选 ${sessionRpe}` : " · 未选"}
              </span>
              <div className="rpe-row" role="group" aria-labelledby="session-rpe-label">
                {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className="rpe-button"
                    aria-pressed={sessionRpe === value}
                    aria-label={`整体强度 RPE ${value}`}
                    disabled={finishing}
                    onClick={() => setSessionRpe(sessionRpe === value ? null : value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>
            <div className="session-field">
              <span className="session-field-label">
                疼痛 / 动作异常（可多选）{painFlags.length > 0 ? ` · 已选 ${painFlags.length} 项` : " · 未选"}
              </span>
              <div className="pain-chip-row">
                {PAIN_FLAG_OPTIONS.map((option) => {
                  const active = painFlags.includes(option.key);
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className="pain-chip"
                      aria-pressed={active}
                      disabled={finishing}
                      onClick={() => setPainFlags(active ? painFlags.filter((flag) => flag !== option.key) : [...painFlags, option.key])}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              {painReminderText(painFlags) ? (
                <p className="pain-reminder">{painReminderText(painFlags)}</p>
              ) : null}
              {painReminderText(painFlags) ? <ProvenanceNote id="painReminder" /> : null}
            </div>
            <div className="session-field">
              <label className="session-field-label" htmlFor="session-notes-input">备注（可选，最多 500 字）</label>
              <textarea
                id="session-notes-input"
                className="session-notes"
                rows={3}
                maxLength={500}
                value={sessionNotes}
                disabled={finishing}
                onChange={(event) => setSessionNotes(event.target.value)}
                placeholder="例如：今天状态不错，最后一组动作有点晃"
              />
            </div>
            <button
              type="button"
              className="session-skip"
              disabled={finishing || complete.isPending}
              onClick={skipSessionAndFinish}
            >
              跳过，直接结束训练
            </button>
          </div>
        ) : null}
      </section>

      <section className="finish-zone">
        <div>
          <p>{doneCount === total ? "全部完成" : `还剩 ${total - doneCount} 组`}</p>
          <span>{unsavedPresent ? "有未保存的修改，结束前会先保存" : "完成后会进入历史记录"}</span>
        </div>
        <button ref={finishButtonRef} type="button" className="finish-button" onClick={() => void handleFinish()} disabled={complete.isPending || finishing}>
          {complete.isPending || finishing ? "⟳ 正在结束并保存训练…" : "结束训练"}
        </button>
      </section>

      {finishBlock ? (
        <div className="inline-confirm finish-confirm" role="group" aria-label="确认结束训练">
          <span>
            {finishBlock === "unsaved"
              ? "仍有未保存的修改，结束训练会丢失这些修改"
              : finishBlock === "blocked"
                ? "有已完成但缺次数的组，请先补次数，或确认直接结束"
                : "还有未完成的组，确认结束训练吗？"}
          </span>
          <button type="button" onClick={cancelFinish}>返回继续编辑</button>
          <button type="button" className="danger" onClick={() => void confirmFinishAnyway()} disabled={complete.isPending || finishing}>仍要结束</button>
        </div>
      ) : null}

      {finishFailed ? (
        <p className="error-banner" role="alert">
          ✕ 结束训练保存失败：结束失败，修改已保留，可以继续编辑保存后重试结束。
          <button type="button" className="plan-read-retry" onClick={() => void handleFinish()}>重试结束训练</button>
        </p>
      ) : null}

      <div className="discard-zone">
        {!confirmDiscard ? (
          <button type="button" onClick={() => setConfirmDiscard(true)}>放弃这次训练</button>
        ) : (
          <div className="inline-confirm" role="group" aria-label="确认放弃训练">
            <span>这次记录会被删除</span>
            <button type="button" onClick={() => setConfirmDiscard(false)}>返回</button>
            <button type="button" className="danger" onClick={() => discard.mutate()} disabled={discard.isPending}>{discard.isPending ? "⟳ 正在删除并保存…" : discardFailed ? "重试确认删除" : "确认删除"}</button>
          </div>
        )}
        {discardFailed ? <p className="error-banner" role="alert">✕ 删除这次训练失败；训练和已填输入仍保留，请点「重试确认删除」再试。</p> : null}
      </div>
      {selectedGuide ? <ExerciseGuideDialog guide={selectedGuide.guide} exerciseKey={selectedGuide.key} trigger={selectedGuide.trigger} onClose={() => setSelectedGuide(null)} /> : null}
    </main>
  );
}

function History({ workouts, focus }: {
  workouts: Workout[];
  // W4.3-D1: the receipt's 查看本次记录 target — expand exactly this
  // workout's row and scroll to it. A nonce makes repeat clicks on
  // the same record re-run the effect.
  focus: { id: number; n: number } | null;
}) {
  useEffect(() => {
    if (!focus) return;
    const el = document.getElementById(`history-workout-${focus.id}`);
    if (el instanceof HTMLDetailsElement) {
      el.open = true;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      document.querySelector(".history-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [focus]);

  // LIFE-DESIGN-001-B2B (6): default shows the most recent 5;
  // 「查看全部」 expands to the full list the caller passes (the
  // existing 20-record cap). The expansion is not remembered —
  // every open starts collapsed back to 5.
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? workouts : workouts.slice(0, 5);
  if (workouts.length === 0) {
    return (
      <section className="history-section">
        <div className="section-heading"><h2>最近训练</h2></div>
        <p className="history-boundary">只列本周之前的记录；本周的在「训练」页签的「本周」里。</p>
        <p className="empty-history">○ 暂无记录：本周之前确实没有已完成训练，不是读取失败。第一次训练完成后，重量和次数会留在这里；本周的训练在「训练」页签看。</p>
      </section>
    );
  }
  return (
    <section className="history-section">
      <div className="section-heading"><h2>最近训练</h2><span>{workouts.length} 次</span></div>
      <p className="history-boundary">只列本周之前的记录；本周的在「训练」页签的「本周」里。</p>
      <div className="history-list">
        {visible.map((workout) => (
          <details className="history-row" key={workout.id} id={`history-workout-${workout.id}`}>
            <summary>
              <span className="history-date">{formatDate(workout.completed_at ?? workout.started_at)}</span>
              <strong>{ROUTINE_META[workout.routine].label}</strong>
              <span>{completedCount(workout)} 组</span>
              <span>{formatDuration(workout.started_at, workout.completed_at)}</span>
              <i aria-hidden="true">›</i>
            </summary>
            <div className="history-detail">
              <p>总训练量 <strong>{Math.round(trainingVolume(workout)).toLocaleString("zh-CN")} {workout.unit}</strong></p>
              {workout.plan_version != null ? (
                <div><span>所用模板</span><span>模板 v{workout.plan_version}（按当时快照）</span></div>
              ) : null}
              {workout.session_rpe != null ? (
                <div><span>整体强度 RPE</span><span>{workout.session_rpe} / 10</span></div>
              ) : null}
              {workout.pain_flags.length > 0 ? (
                <div><span>疼痛 / 动作异常</span><span>{workout.pain_flags.map((flag) => painFlagLabel(flag)).join("、")}</span></div>
              ) : null}
              {workout.session_notes ? (
                <div><span>备注</span><span>{workout.session_notes}</span></div>
              ) : null}
              {groupSets(workout.sets).map((exercise) => (
                <div key={exercise.key}>
                  <span>{exercise.name}</span>
                  <span>{exercise.sets.filter((set) => set.completed).map((set) => `${set.weight ?? "自重"}×${set.reps ?? "—"}`).join(" / ") || "未完成"}</span>
                </div>
              ))}
            </div>
          </details>
        ))}
      </div>
      {workouts.length > 5 ? (
        <button
          type="button"
          className="history-toggle"
          aria-expanded={showAll}
          onClick={() => setShowAll((all) => !all)}
        >
          {showAll ? "收起 ▲" : `查看全部 ▼ · 共 ${workouts.length} 条`}
        </button>
      ) : null}
      {workouts.some((workout) => workout.sets.some((set) => set.completed && (set.weight == null || set.reps == null))) ? (
        <StateNote kind="partial">记录照常列出，但有 {workouts.reduce((sum, workout) => sum + workout.sets.filter((set) => set.completed && (set.weight == null || set.reps == null)).length, 0)} 个已完成组缺重量或次数，这些组不进总训练量、总量因此偏低且无法补算；缺失不当 0。</StateNote>
      ) : null}
      <ProvenanceNote id="history" missingNow={`${workouts.reduce((sum, workout) => sum + workout.sets.filter((set) => set.completed && (set.weight == null || set.reps == null)).length, 0)} 个已完成组缺重量或次数（不进总训练量）`} />
    </section>
  );
}

// --- W3.3: action-level trends （动作级趋势） ---
// One expandable row per exercise, rendered ONLY from the server's
// action_trends (buildActionTrends in server/src/action-trends.ts):
// working-set completion rate, total reps, total volume, best set,
// and the estimated 1RM. The estimate's rule is labelled in the UI
// exactly as computed — 估算 1RM（Epley 公式） — and its source set
// is shown, so the number is checkable; an exercise with no
// eligible set (bodyweight / unrecorded / >12 reps only) shows
// 暂无估算 instead of a fabricated value. Meaning never rides on
// colour alone: every figure carries a text label and a symbol
// (✓ completion, ★ best set, ▲ estimated 1RM).
function ActionTrends({ trends }: { trends?: ActionTrendEntry[] }) {
  const entries = trends ?? [];
  return (
    <section className="history-section" aria-labelledby="action-trends-title">
      <div className="section-heading">
        <h2 id="action-trends-title">动作趋势</h2>
        <span>{entries.length > 0 ? `${entries.length} 个动作` : ""}</span>
      </div>
      <p className="history-boundary">
        按动作汇总全部已保存完成记录（每个训练日最近 20 次内）：完成率 = 已完成工作组 / 计划组数；训练量 = 重量 × 次数总和；不同单位的记录先换算到该动作最近一次的单位再统计。估算 1RM（Epley 公式）只用 1–12 次、重量 &gt; 0 的已完成组，自重组不参与、不生成估算。
      </p>
      {trends === undefined ? (
        <StateNote kind="partial">这次读取没有带回动作趋势，无法判断各动作的完成率与估算 1RM；这不代表没有训练记录，刷新页面可再读一次。</StateNote>
      ) : entries.length === 0 ? (
        <p className="empty-history">○ 暂无记录：还没有可汇总的已完成动作，不是读取失败。完成训练后，这里会按动作汇总完成率、训练量、最佳组与估算 1RM。</p>
      ) : (
        <div className="history-list">
          {entries.map((trend) => {
            const rateText = trend.completion_rate == null
              ? "—"
              : `${Math.round(trend.completion_rate * 100)}%`;
            return (
              <details className="history-row trend-row" key={`${trend.routine}-${trend.exercise_key}`}>
                <summary>
                  <span className="trend-name">{trend.exercise_name}</span>
                  <span>✓ {rateText}</span>
                  <span>{trend.estimated_one_rep_max != null ? `▲ ${trend.estimated_one_rep_max.value}${trend.unit}` : "▲ 暂无估算"}</span>
                  <i aria-hidden="true">›</i>
                </summary>
                <div className="history-detail trend-detail">
                  <div>
                    <span>✓ 工作组完成率</span>
                    <span>{trend.completed_sets}/{trend.planned_sets} 组 · {rateText}</span>
                  </div>
                  <div>
                    <span>总次数（已完成组）</span>
                    <span>{trend.total_reps.toLocaleString("zh-CN")} 次</span>
                  </div>
                  <div>
                    <span>训练量（重量 × 次数）</span>
                    <span>{Math.round(trend.volume).toLocaleString("zh-CN")} {trend.unit}</span>
                  </div>
                  <div>
                    <span>★ 最佳工作组</span>
                    <span>
                      {trend.best_set != null
                        ? `${trend.best_set.weight}${trend.unit} × ${trend.best_set.reps} 次（= ${Math.round(trend.best_set.volume).toLocaleString("zh-CN")} ${trend.unit}）${trend.best_set.date ? ` · ${formatDate(trend.best_set.date)}` : ""}`
                        : "暂无（无带重量完成的组）"}
                    </span>
                  </div>
                  <div>
                    <span>▲ 估算 1RM（Epley 公式）</span>
                    <span>
                      {trend.estimated_one_rep_max != null
                        ? `${trend.estimated_one_rep_max.value} ${trend.unit}（由 ${trend.estimated_one_rep_max.weight}${trend.unit} × ${trend.estimated_one_rep_max.reps} 次估算${trend.estimated_one_rep_max.date ? ` · ${formatDate(trend.estimated_one_rep_max.date)}` : ""}）`
                        : "暂无估算（无 1–12 次带重量完成的组）"}
                    </span>
                  </div>
                  <div>
                    <span>训练次数</span>
                    <span>{trend.session_count} 次{trend.last_date ? ` · 最近 ${formatDate(trend.last_date)}` : ""}</span>
                  </div>
                </div>
              </details>
            );
          })}
        </div>
      )}
      {entries.some((t) => t.best_set == null || t.estimated_one_rep_max == null) ? (
        <StateNote kind="partial">已有动作照常汇总，但 {entries.filter((t) => t.best_set == null).length} 个动作无带重量完成的组（无最佳组）、{entries.filter((t) => t.estimated_one_rep_max == null).length} 个动作无 1–12 次带重量组（无估算 1RM），这些结论无法判断；缺失不当 0。</StateNote>
      ) : null}
      <ProvenanceNote id="actionTrends" missingNow={entries.length === 0 ? "还没有动作记录" : `${entries.filter((t) => t.best_set == null).length} 个动作无最佳组，${entries.filter((t) => t.estimated_one_rep_max == null).length} 个动作无估算 1RM；缺重量/次数的组数接口未提供（未知）`} />
    </section>
  );
}

// --- W3.4: frequency over the last 4 complete weeks （近 4 个完整周训练频率） ---
// One expandable row per exercise, rendered ONLY from the server's
// week_frequency (buildWeekFrequency in server/src/week-frequency.ts):
// per complete week the completed sets, the sessions-per-week
// frequency, and the server's state with its reason. The client
// computes no state, baseline or expectation itself. Meaning never
// rides on colour alone: every state carries a distinct symbol AND
// a text label (✓ 已练 / ○ 没练 / — 没记录 / ▼ 主动减量（推测） /
// ? 无法判断）. Volumes — per week and the global tonnage — are
// workload reference only and are labelled as such; whether the
// user progressed is judged by the progression engine / action
// trends, never by tonnage.
const WEEK_FREQUENCY_STATE_META: Record<WeekFrequencyCell["state"], { symbol: string; label: string }> = {
  trained: { symbol: "✓", label: "已练" },
  not_trained: { symbol: "○", label: "没练" },
  no_record: { symbol: "—", label: "没记录" },
  reduced: { symbol: "▼", label: "主动减量（推测）" },
  uncertain: { symbol: "?", label: "无法判断" },
};

// week_start / week_end are calendar dates (YYYY-MM-DD), not
// instants: parse them as local calendar days so the label never
// shifts a day with the viewer's timezone.
function formatDateKey(value: string) {
  const [y = 1970, m = 1, d = 1] = value.split("-").map(Number);
  return compactDate(new Date(y, m - 1, d));
}

function weekRangeLabel(weekStart: string, weeks: WeekFrequencyData["weeks"]) {
  const week = weeks.find((entry) => entry.week_start === weekStart);
  return week ? `${formatDateKey(week.week_start)}–${formatDateKey(week.week_end)}` : formatDateKey(weekStart);
}

function WeekFrequency({ data }: { data?: WeekFrequencyData }) {
  const weeks = data?.weeks ?? [];
  const entries = data?.exercises ?? [];
  return (
    <section className="history-section" aria-labelledby="week-frequency-title">
      <div className="section-heading">
        <h2 id="week-frequency-title">近 4 个完整周训练频率</h2>
        <span>{entries.length > 0 ? `${entries.length} 个动作` : ""}</span>
      </div>
      <p className="history-boundary">
        完整周 = 周一至周日且已经结束的自然周，本周（进行中）不计入。按当前计划排期与已完成记录逐周判断：○ 没练 = 当前计划该周有安排但没有完成记录；— 没记录 = 该周既无当前计划安排、也无完成记录可依据；▼ 主动减量（推测）= 有完成记录，但完成组数明显低于其余周的个人基线（中位数）——这只是推测，也可能是漏记或状态原因；? 无法判断 = 有记录但基线不足，无法区分时如实标注、不编造分类。计划组数按当前计划推算（计划如有改动，过去周也按当前计划对照）。
      </p>
      <p className="history-boundary">
        全周训练量（所有动作的重量 × 次数，吨位）仅作为工作量参考，不用于判断是否进步——进步判定看「动作趋势」与每周复盘的渐进负荷建议。
        {weeks.length > 0 ? ` ${weeks.map((week) => `${formatDateKey(week.week_start)} 周 ${Math.round(week.volume_kg).toLocaleString("zh-CN")} kg`).join(" · ")}` : ""}
      </p>
      {data === undefined ? (
        <StateNote kind="partial">这次读取没有带回近 4 周频率，无法判断各动作的周频率；这不代表没有训练记录，刷新页面可再读一次。</StateNote>
      ) : entries.length === 0 ? (
        <p className="empty-history">○ 暂无记录：最近 4 个完整周还没有可列的动作，不是读取失败。完成训练后，这里会按动作列出最近 4 个完整周的完成组数、每周频率与状态。</p>
      ) : (
        <div className="history-list">
          {entries.map((entry) => {
            const latest = entry.weeks[entry.weeks.length - 1];
            const latestMeta = latest ? WEEK_FREQUENCY_STATE_META[latest.state] : null;
            return (
              <details className="history-row trend-row" key={`${entry.routine}-${entry.exercise_key}`}>
                <summary>
                  <span className="trend-name">{entry.exercise_name}</span>
                  <span>{latest && latestMeta ? `${latestMeta.symbol} ${latestMeta.label}` : ""}</span>
                  <span>{latest ? `完成 ${latest.completed_sets} 组 · ${latest.frequency} 次/周` : ""}</span>
                  <i aria-hidden="true">›</i>
                </summary>
                <div className="history-detail trend-detail">
                  <div>
                    <span>当前计划</span>
                    <span>
                      {entry.sets_per_session != null && entry.expected_sessions_per_week != null
                        ? `每次 ${entry.sets_per_session} 组 · 每周排 ${entry.expected_sessions_per_week} 次`
                        : "不在当前计划中（仅按历史记录展示）"}
                    </span>
                  </div>
                  {entry.weeks.map((cell) => {
                    const meta = WEEK_FREQUENCY_STATE_META[cell.state];
                    return (
                      <div key={cell.week_start}>
                        <span>{weekRangeLabel(cell.week_start, weeks)} · {meta.symbol} {meta.label}</span>
                        <span>
                          {`完成 ${cell.completed_sets} 组 · ${cell.frequency} 次/周`}
                          {cell.expected_sets != null ? ` · 计划 ${cell.expected_sets} 组` : ""}
                          {cell.baseline_sets != null ? ` · 基线 ${cell.baseline_sets} 组` : ""}
                          {` · 训练量 ${Math.round(cell.volume).toLocaleString("zh-CN")} ${entry.unit}（参考）`}
                          {` · ${cell.reason}`}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </details>
            );
          })}
        </div>
      )}
      {entries.flatMap((e) => e.weeks).some((c) => c.state === "no_record" || c.state === "uncertain") ? (
        <StateNote kind="partial">已有周照常列出，但 {entries.flatMap((e) => e.weeks).filter((c) => c.state === "no_record").length} 个动作周没记录、{entries.flatMap((e) => e.weeks).filter((c) => c.state === "uncertain").length} 个动作周基线不足无法判断是否减量；缺失不当 0、不编造分类。</StateNote>
      ) : null}
      <ProvenanceNote id="weekFrequency" missingNow={entries.length === 0 ? "还没有动作行" : `${entries.flatMap((e) => e.weeks).filter((c) => c.state === "no_record").length} 个动作周没记录，${entries.flatMap((e) => e.weeks).filter((c) => c.state === "uncertain").length} 个无法判断，${entries.flatMap((e) => e.weeks).filter((c) => c.baseline_sets == null).length} 个没有基线`} />
    </section>
  );
}

// --- W5.1: muscle-group heatmap over the last 7 days （肌群恢复热力图） ---
// Rendered ONLY from the server's muscle_heatmap (buildMuscleHeatmap
// in server/src/muscle-heatmap.ts): per muscle group, the completed
// sets of the last 7 calendar days (primary / synergist attribution
// kept apart) and the whole calendar days since the group was last
// trained. Facts only — the server computes no recovery percentage
// and no recovery score, and the client invents none either. The
// grid's tint and bar length echo the printed set count; meaning
// never rides on colour alone (the owner is colour-weak): every
// cell carries a symbol (● 已练 / ○ 未练 / — 从未训练）, a text
// state and the numbers themselves. Below the grid, the static
// exercise -> muscle-group map (muscle_map) is shown in full — the
// same MUSCLE-MAP v2 table the guide diagram paints from — so the
// owner can inspect exactly what the counts rest on.
function muscleHeatState(entry: MuscleHeatmapEntry): { symbol: string; label: string } {
  if (entry.days_since_last_trained == null) return { symbol: "—", label: "从未训练" };
  if (entry.trained_in_window) return { symbol: "●", label: "已练" };
  return { symbol: "○", label: "未练" };
}

function muscleHeatDaysText(entry: MuscleHeatmapEntry): string {
  if (entry.days_since_last_trained == null || entry.last_trained_date == null) return "尚无记录";
  if (entry.days_since_last_trained === 0) return `今天（${formatDateKey(entry.last_trained_date)}）`;
  return `${entry.days_since_last_trained} 天前（${formatDateKey(entry.last_trained_date)}）`;
}

function MuscleHeatmap({ data, muscleMap, muscleMapVersion }: {
  data?: MuscleHeatmapData;
  muscleMap?: MuscleMapEntry[];
  muscleMapVersion?: number;
}) {
  const muscles = data?.muscles ?? [];
  const maxSets = muscles.reduce((max, entry) => Math.max(max, entry.total_sets), 0);
  const mapEntries = muscleMap ?? [];
  return (
    <section className="history-section" aria-labelledby="muscle-heatmap-title">
      <div className="section-heading">
        <h2 id="muscle-heatmap-title">肌群恢复热力图</h2>
        <span>{data ? `近 7 天 · ${formatDateKey(data.window_start)}–${formatDateKey(data.window_end)}` : ""}</span>
      </div>
      <p className="history-boundary">
        口径：窗口为最近 7 个自然日（洛杉矶日期，含今天，共 7 天）；组数只计已完成组，一个动作的完成组同时计入它的每个主要肌群与协同肌群（重复归属，各肌群组数不可相加为全身总量）；距上次训练按自然日计，今天练过记 0 天。这里只列事实——组数与天数，不计算恢复百分比、不编造恢复评分。底色深浅与条形长度只复述组数本身，状态以符号＋文字＋数字为准。
      </p>
      {data === undefined ? (
        <StateNote kind="partial">这次读取没有带回肌群热力图，无法判断近 7 天各肌群组数；这不代表没有训练记录，刷新页面可再读一次。</StateNote>
      ) : muscles.length === 0 ? (
        <p className="empty-history">○ 暂无记录：还没有肌群数据，不是读取失败。完成训练后，这里会按肌群列出最近 7 天的完成组数与距上次训练天数。</p>
      ) : (
        <>
          <div className="muscle-heatmap-grid">
            {muscles.map((entry) => {
              const state = muscleHeatState(entry);
              const level = entry.total_sets === 0 || maxSets === 0
                ? 0
                : entry.total_sets * 3 <= maxSets
                  ? 1
                  : entry.total_sets * 3 <= maxSets * 2
                    ? 2
                    : 3;
              const barPct = maxSets > 0 ? Math.round((entry.total_sets / maxSets) * 100) : 0;
              return (
                <div
                  key={entry.muscle}
                  className="muscle-heat-cell"
                  data-level={level}
                  aria-label={`${entry.muscle}：${state.label}，近 7 天共 ${entry.total_sets} 组（主要 ${entry.primary_sets} 组、协同 ${entry.secondary_sets} 组），距上次训练 ${muscleHeatDaysText(entry)}`}
                >
                  <div className="muscle-heat-head">
                    <strong>{entry.muscle}</strong>
                    <span className="muscle-heat-state">{state.symbol} {state.label}</span>
                  </div>
                  <p className="muscle-heat-sets"><strong>{entry.total_sets}</strong> 组</p>
                  <div className="muscle-heat-bar" aria-hidden="true"><span style={{ width: `${barPct}%` }} /></div>
                  <p className="muscle-heat-detail">主要 {entry.primary_sets} 组 · 协同 {entry.secondary_sets} 组</p>
                  <p className="muscle-heat-detail">距上次 {muscleHeatDaysText(entry)}</p>
                </div>
              );
            })}
          </div>
          {data && data.unmapped_exercises.length > 0 ? (
            <p className="history-boundary muscle-heat-unmapped">
              ◐ 部分数据：尚无映射（未计入任何肌群，这些动作的组数无法归到肌群）：{data.unmapped_exercises.join("、")}
            </p>
          ) : null}
        </>
      )}
      {mapEntries.length > 0 ? (
        <details className="muscle-map-table">
          <summary>
            <span>动作 → 肌群映射表（与动作示意图同一套映射 · MUSCLE-MAP v{muscleMapVersion ?? 1}，共 {mapEntries.length} 个动作）</span>
            <i aria-hidden="true">›</i>
          </summary>
          <div className="muscle-map-list">
            {mapEntries.map((entry) => (
              <div key={entry.exercise_key} className="muscle-map-row">
                <span className="muscle-map-name">{EXERCISE_GUIDES[entry.exercise_key]?.title ?? entry.exercise_key}</span>
                <span>主要：{entry.primary.length > 0 ? entry.primary.join("、") : "—"}</span>
                <span>协同：{entry.secondary.length > 0 ? entry.secondary.join("、") : "—"}</span>
              </div>
            ))}
          </div>
          <p className="history-boundary">
            映射有误时告诉 Muse 即可修正；修正后热力图、动作示意图与完成小票会同步使用同一套映射。
          </p>
        </details>
      ) : null}
      <ProvenanceNote id="muscleHeatmap" missingNow={[muscles.some((e) => e.days_since_last_trained == null) ? `从未训练：${muscles.filter((e) => e.days_since_last_trained == null).map((e) => e.muscle).join("、")}` : null, data && data.unmapped_exercises.length > 0 ? `尚无映射：${data.unmapped_exercises.join("、")}` : null].filter(Boolean).join("；") || (muscles.length === 0 ? "热力图数据还没有" : "无")} />
    </section>
  );
}

// --- W6.1: planned weekly muscle-group coverage （计划肌群覆盖） ---
// Rendered ONLY from the server's plan_coverage (buildPlanCoverage
// in server/src/plan-coverage.ts): per muscle group, the sets per
// week the CURRENT plan templates + weekly schedule plan for it
// (primary / synergist attribution kept apart), the coverage state
// and the contributing exercise names. This is the plan-level
// counterpart of the W5.1 heatmap above (which reports what was
// actually trained): it answers "what does this plan not cover at
// all" before the week starts. The client computes no coverage
// figure of its own, and the section changes nothing — editing
// stays in the plan editor below. Meaning never rides on colour
// alone (the owner is colour-weak): every row carries a symbol
// (✓ 有主要动作 / ◐ 仅协同带到 / ○ 未安排）, a text state and the
// planned set numbers themselves.
function planCoverageState(entry: PlanCoverageEntry): { symbol: string; label: string } {
  if (entry.state === "primary") return { symbol: "✓", label: "有主要动作" };
  if (entry.state === "secondary_only") return { symbol: "◐", label: "仅协同带到" };
  return { symbol: "○", label: "未安排" };
}

function PlanCoverage({ data }: { data?: PlanCoverageData }) {
  const muscles = data?.muscles ?? [];
  const uncoveredNames = muscles.filter((entry) => entry.state === "none").map((entry) => entry.muscle);
  return (
    <section className="history-section" aria-labelledby="plan-coverage-title">
      <div className="section-heading">
        <h2 id="plan-coverage-title">计划肌群覆盖</h2>
        <span>{data ? "按当前计划推算 · 每周计划组数" : ""}</span>
      </div>
      <p className="history-boundary">
        口径：按当前计划模板与周安排推算——每个动作的每周计划组数 = 模板组数 × 它所在训练日每周出现的次数；一个动作的组数同时计入它的每个主要肌群与协同肌群（重复归属，各肌群组数不可相加为全身总量）。这里只列计划本身的安排，不看实际完成记录，不计算恢复或疲劳；实际练了多少看「历史」页签的「肌群恢复热力图」。想补上未安排的肌群，在下方「编辑训练计划」里调整即可，这里不改计划。
      </p>
      {muscles.length === 0 ? (
        <StateNote kind="partial">肌群覆盖这次没有数据（计划没读到，或服务器未返回覆盖），无法判断哪些肌群未安排；不按每周 0 组计算。计划读出来后，这里会按肌群列出每周计划组数。</StateNote>
      ) : (
        <>
          <div className="plan-coverage-list">
            {muscles.map((entry) => {
              const state = planCoverageState(entry);
              return (
                <div
                  key={entry.muscle}
                  className="plan-coverage-row"
                  aria-label={`${entry.muscle}：${state.label}，每周计划共 ${entry.planned_total_sets} 组（主要 ${entry.planned_primary_sets} 组、协同 ${entry.planned_secondary_sets} 组）`}
                >
                  <div className="plan-coverage-head">
                    <strong>{entry.muscle}</strong>
                    <span className="plan-coverage-state">{state.symbol} {state.label}</span>
                  </div>
                  <p className="plan-coverage-sets">
                    每周计划 <strong>{entry.planned_total_sets}</strong> 组 · 主要 {entry.planned_primary_sets} 组 · 协同 {entry.planned_secondary_sets} 组
                  </p>
                  {entry.primary_exercises.length > 0 ? (
                    <p className="plan-coverage-detail">主要动作：{entry.primary_exercises.join("、")}</p>
                  ) : null}
                  {entry.secondary_exercises.length > 0 ? (
                    <p className="plan-coverage-detail">协同动作：{entry.secondary_exercises.join("、")}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
          {data && data.uncovered_count > 0 ? (
            <p className="history-boundary plan-coverage-uncovered">
              ○ 未安排的肌群共 {data.uncovered_count} 个：{uncoveredNames.join("、")}——当前计划没有动作把它们列为主要或协同肌群。
            </p>
          ) : null}
          {data && data.unmapped_exercises.length > 0 ? (
            <p className="history-boundary plan-coverage-uncovered">
              尚无映射（未计入任何肌群）：{data.unmapped_exercises.join("、")}
            </p>
          ) : null}
        </>
      )}
      <ProvenanceNote id="planCoverage" missingNow={[uncoveredNames.length > 0 ? `未安排：${uncoveredNames.join("、")}` : null, data && data.unmapped_exercises.length > 0 ? `尚无映射：${data.unmapped_exercises.join("、")}` : null].filter(Boolean).join("；") || (muscles.length === 0 ? "计划覆盖数据还没有" : "无")} />
    </section>
  );
}

// --- W5.3: body weight + circumference trends （围度与体重趋势） ---
// Rendered ONLY from the server's body_measurements (raw recorded
// rows) and body_trends (buildBodyTrends in
// server/src/body-trends.ts): one point per recorded date, aligned
// with that week's training volume and best working set. The
// client computes no trend value, fills no gap and interpolates
// nothing: a circumference missing on a date breaks that series
// there and shows — in the table. Records and trends only — no
// weight-loss or health conclusion anywhere in this section.
// Meaning never rides on colour alone (the owner is colour-weak):
// every series has its own symbol, line style AND text label, and
// every value is also printed as a number (legend latest values +
// the full data table).

type CircKey = "waist" | "chest" | "hips" | "arm" | "thigh";
const CIRC_SERIES: { key: CircKey; label: string; symbol: string; color: string; dash?: string; styleLabel: string }[] = [
  { key: "waist", label: "腰围", symbol: "■", color: "#0072B2", styleLabel: "实线" },
  { key: "chest", label: "胸围", symbol: "▲", color: "#E69F00", dash: "7 4", styleLabel: "虚线" },
  { key: "hips", label: "臀围", symbol: "◆", color: "#009E73", dash: "2 4", styleLabel: "点线" },
  { key: "arm", label: "臂围", symbol: "▼", color: "#CC79A7", dash: "10 3 2 3", styleLabel: "点划线" },
  { key: "thigh", label: "腿围", symbol: "★", color: "#56B4E9", dash: "14 5", styleLabel: "长虚线" },
];

function dateKeyMs(value: string): number {
  const [y = 1970, m = 1, d = 1] = value.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

// Split a series into drawable segments: a null value ENDS the
// current segment (the gap stays empty — no line is drawn across
// a missing record). Single-point segments render as markers.
function seriesSegments<T>(
  items: readonly T[],
  get: (item: T) => { x: number; y: number } | null,
): { x: number; y: number }[][] {
  const segments: { x: number; y: number }[][] = [];
  let current: { x: number; y: number }[] = [];
  for (const item of items) {
    const point = get(item);
    if (point == null) {
      if (current.length > 0) segments.push(current);
      current = [];
    } else {
      current.push(point);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function scaleFor(values: number[], fallback: [number, number]): [number, number] {
  if (values.length === 0) return fallback;
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.12;
  return [min - pad, max + pad];
}

function formatMeasure(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

// The three-panel comparison chart （分区并列）: body weight,
// circumferences, and the weekly training aggregates share one
// date axis but keep separate value scales, so no series is ever
// read off the wrong axis. Geometry only — every number plotted
// here comes from body_trends verbatim.
function BodyTrendChart({ trends }: { trends: BodyTrendsData }) {
  const points = trends.points;
  const weeks = trends.weeks;
  const unit = trends.display_unit;
  const W = 720;
  const LEFT = 46;
  const RIGHT = 76;
  const PLOT_W = W - LEFT - RIGHT;
  const PANEL_LABEL_H = 18;
  const PANEL_H = 88;
  const PANEL_GAP = 12;
  const X_LABEL_H = 20;
  const H = (PANEL_LABEL_H + PANEL_H) * 3 + PANEL_GAP * 2 + X_LABEL_H;

  const firstWeek = weeks[0];
  const lastWeek = weeks[weeks.length - 1];
  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  const minMs = Math.min(
    firstWeek ? dateKeyMs(firstWeek.week_start) : Number.POSITIVE_INFINITY,
    firstPoint ? dateKeyMs(firstPoint.date) : Number.POSITIVE_INFINITY,
  );
  const maxMs = Math.max(
    lastWeek ? dateKeyMs(lastWeek.week_end) : Number.NEGATIVE_INFINITY,
    lastPoint ? dateKeyMs(lastPoint.date) : Number.NEGATIVE_INFINITY,
  );
  const span = Math.max(1, maxMs - minMs);
  const xFor = (ms: number) => LEFT + ((ms - minMs) / span) * PLOT_W;

  const panelTop = (index: number) => index * (PANEL_LABEL_H + PANEL_H + PANEL_GAP);
  const yFor = (top: number, scale: [number, number]) => (value: number) =>
    top + PANEL_LABEL_H + ((scale[1] - value) / (scale[1] - scale[0])) * PANEL_H;

  const weightScale = scaleFor(points.map((point) => point.body_weight), [0, 1]);
  const circValues: number[] = [];
  for (const point of points) {
    for (const series of CIRC_SERIES) {
      const value = point[series.key];
      if (value != null) circValues.push(value);
    }
  }
  const circScale = scaleFor(circValues, [0, 100]);
  const trainingValues: number[] = [];
  for (const week of weeks) {
    if (week.volume != null) trainingValues.push(week.volume);
    if (week.best_set_volume != null) trainingValues.push(week.best_set_volume);
  }
  const trainingScale = scaleFor(trainingValues, [0, 1]);
  if (trainingValues.length > 0) trainingScale[0] = Math.min(0, trainingScale[0]);

  const weightY = yFor(panelTop(0), weightScale);
  const circY = yFor(panelTop(1), circScale);
  const trainingY = yFor(panelTop(2), trainingScale);
  const trainingBase = panelTop(2) + PANEL_LABEL_H + PANEL_H;

  const weightSegments = seriesSegments(points, (point) => ({
    x: xFor(dateKeyMs(point.date)),
    y: weightY(point.body_weight),
  }));
  const bestSegments = seriesSegments(weeks, (week) =>
    week.best_set_volume == null
      ? null
      : {
          x: xFor((dateKeyMs(week.week_start) + dateKeyMs(week.week_end)) / 2),
          y: trainingY(week.best_set_volume),
        },
  );
  const lastWeight = lastPoint ?? null;
  const xTicks = [minMs, minMs + span / 2, maxMs];

  return (
    <svg
      className="body-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`围度与体重趋势图：共 ${points.length} 条记录。体重与围度逐日折线，训练量与最佳工作组按周对照；具体数值见下方图例与数据明细表。`}
    >
      {/* Panel 1: body weight */}
      <text x={LEFT} y={panelTop(0) + 13} className="bt-panel-title">● 体重（{unit}，实线）</text>
      <text x={LEFT - 6} y={weightY(weightScale[1]) + 4} textAnchor="end" className="bt-axis">{formatMeasure(Math.round(weightScale[1] * 10) / 10)}</text>
      <text x={LEFT - 6} y={weightY(weightScale[0]) + 4} textAnchor="end" className="bt-axis">{formatMeasure(Math.round(weightScale[0] * 10) / 10)}</text>
      <line x1={LEFT} x2={LEFT + PLOT_W} y1={panelTop(0) + PANEL_LABEL_H + PANEL_H} y2={panelTop(0) + PANEL_LABEL_H + PANEL_H} className="bt-grid" />
      {weightSegments.map((segment, i) => (
        <polyline
          key={`w-${i}`}
          points={segment.map((p) => `${p.x},${p.y}`).join(" ")}
          className="bt-line-weight"
        />
      ))}
      {points.map((point) => (
        <circle key={`wp-${point.date}`} cx={xFor(dateKeyMs(point.date))} cy={weightY(point.body_weight)} r={3.2} className="bt-dot-weight" />
      ))}
      {lastWeight ? (
        <text x={xFor(dateKeyMs(lastWeight.date)) + 7} y={weightY(lastWeight.body_weight) + 4} className="bt-end-label">
          {formatMeasure(lastWeight.body_weight)} {unit}
        </text>
      ) : null}

      {/* Panel 2: circumferences (cm) — gaps stay gaps */}
      <text x={LEFT} y={panelTop(1) + 13} className="bt-panel-title">围度（cm，各围度独立线型）</text>
      <text x={LEFT - 6} y={circY(circScale[1]) + 4} textAnchor="end" className="bt-axis">{formatMeasure(Math.round(circScale[1] * 10) / 10)}</text>
      <text x={LEFT - 6} y={circY(circScale[0]) + 4} textAnchor="end" className="bt-axis">{formatMeasure(Math.round(circScale[0] * 10) / 10)}</text>
      {CIRC_SERIES.map((series) => {
        const segments = seriesSegments(points, (point) => {
          const value = point[series.key];
          return value == null ? null : { x: xFor(dateKeyMs(point.date)), y: circY(value) };
        });
        let lastRecorded: BodyTrendPoint | null = null;
        for (const point of points) {
          if (point[series.key] != null) lastRecorded = point;
        }
        const lastValue = lastRecorded ? lastRecorded[series.key] : null;
        return (
          <g key={series.key}>
            {segments.map((segment, i) => (
              <polyline
                key={`${series.key}-${i}`}
                points={segment.map((p) => `${p.x},${p.y}`).join(" ")}
                fill="none"
                stroke={series.color}
                strokeWidth={2}
                strokeDasharray={series.dash}
              />
            ))}
            {points.map((point) => {
              const value = point[series.key];
              return value == null ? null : (
                <circle key={`${series.key}-${point.date}`} cx={xFor(dateKeyMs(point.date))} cy={circY(value)} r={2.6} fill={series.color} />
              );
            })}
            {lastRecorded && lastValue != null ? (
              <text x={xFor(dateKeyMs(lastRecorded.date)) + 7} y={circY(lastValue) + 4} className="bt-end-label" fill={series.color}>
                {series.label} {formatMeasure(lastValue)}
              </text>
            ) : null}
          </g>
        );
      })}

      {/* Panel 3: weekly training aggregates （对照） */}
      <text x={LEFT} y={panelTop(2) + 13} className="bt-panel-title">训练对照（{unit}）：▬ 周训练量（柱） · ◆ 周最佳工作组（虚线）</text>
      <text x={LEFT - 6} y={trainingY(trainingScale[1]) + 4} textAnchor="end" className="bt-axis">{Math.round(trainingScale[1]).toLocaleString("zh-CN")}</text>
      <text x={LEFT - 6} y={trainingY(trainingScale[0]) + 4} textAnchor="end" className="bt-axis">{Math.round(trainingScale[0]).toLocaleString("zh-CN")}</text>
      {weeks.map((week) => {
        if (week.volume == null) return null;
        const x1 = xFor(dateKeyMs(week.week_start));
        const x2 = xFor(dateKeyMs(week.week_end));
        const y = trainingY(week.volume);
        return (
          <rect
            key={`bar-${week.week_start}`}
            x={x1 + 1.5}
            y={y}
            width={Math.max(2, x2 - x1 - 3)}
            height={Math.max(0, trainingBase - y)}
            className="bt-bar-volume"
          />
        );
      })}
      {bestSegments.map((segment, i) => (
        <polyline
          key={`b-${i}`}
          points={segment.map((p) => `${p.x},${p.y}`).join(" ")}
          className="bt-line-best"
        />
      ))}
      {weeks.map((week) => {
        if (week.best_set_volume == null) return null;
        const cx = xFor((dateKeyMs(week.week_start) + dateKeyMs(week.week_end)) / 2);
        const cy = trainingY(week.best_set_volume);
        return (
          <path
            key={`bd-${week.week_start}`}
            d={`M ${cx} ${cy - 4.4} L ${cx + 4.4} ${cy} L ${cx} ${cy + 4.4} L ${cx - 4.4} ${cy} Z`}
            className="bt-dot-best"
          />
        );
      })}
      {xTicks.map((ms, i) => (
        <text
          key={`tick-${i}`}
          x={xFor(ms)}
          y={H - 5}
          textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"}
          className="bt-axis"
        >
          {formatDateKey(new Date(ms).toISOString().slice(0, 10))}
        </text>
      ))}
    </svg>
  );
}

function laTodayKey(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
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

function BodyTrendsSection({ measurements, trends }: {
  measurements?: BodyMeasurementEntry[];
  trends?: BodyTrendsData;
}) {
  const queryClient = useQueryClient();
  const rows = measurements ?? [];
  const points = trends?.points ?? [];
  const displayUnit: Unit = trends?.display_unit ?? "lb";
  const [date, setDate] = useState<string>(() => laTodayKey());
  const [unit, setUnit] = useState<Unit>(displayUnit);
  const [weight, setWeight] = useState("");
  const [circ, setCirc] = useState<Record<CircKey, string>>({ waist: "", chest: "", hips: "", arm: "", thigh: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  const existingForDate = rows.find((row) => row.measured_at === date) ?? null;
  // L2.3: the prefill effect below also re-runs when a save's
  // refetch lands the stored row; only a DATE change may clear the
  // ✓ saved note, or the confirmation would vanish on success.
  const noteDateRef = useRef(date);
  // Prefill the form from the stored row whenever the picked date
  // changes (or the rows reload): a same-day save is an overwrite,
  // so the owner edits what is actually stored for that date. A
  // date with no record starts blank — nothing is pre-guessed.
  useEffect(() => {
    if (existingForDate) {
      setWeight(String(existingForDate.body_weight));
      setUnit(existingForDate.unit);
      setCirc({
        waist: existingForDate.waist == null ? "" : String(existingForDate.waist),
        chest: existingForDate.chest == null ? "" : String(existingForDate.chest),
        hips: existingForDate.hips == null ? "" : String(existingForDate.hips),
        arm: existingForDate.arm == null ? "" : String(existingForDate.arm),
        thigh: existingForDate.thigh == null ? "" : String(existingForDate.thigh),
      });
    } else {
      setWeight("");
      setCirc({ waist: "", chest: "", hips: "", arm: "", thigh: "" });
    }
    if (noteDateRef.current !== date) {
      noteDateRef.current = date;
      setFormError(null);
      setSavedNote(null);
    }
    // existingForDate is derived from rows + date; keying the
    // effect on the row's identity fields keeps unrelated dashboard
    // refreshes from clobbering in-progress typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, existingForDate?.measured_at, existingForDate?.body_weight, existingForDate?.unit, existingForDate?.waist, existingForDate?.chest, existingForDate?.hips, existingForDate?.arm, existingForDate?.thigh]);

  const save = useMutation({
    mutationFn: (args: {
      measured_at: string;
      body_weight: number;
      unit: Unit;
      waist: number | null;
      chest: number | null;
      hips: number | null;
      arm: number | null;
      thigh: number | null;
    }) => api.saveBodyMeasurement(args),
    onSuccess: (result) => {
      if (result.ok) {
        setSavedNote(`✓ 已保存 ${result.measurement ? formatDateKey(result.measurement.measured_at) : ""} 的围度与体重记录`);
        setFormError(null);
        queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        setSavedNote(null);
        setFormError(`✕ 围度与体重保存失败：${result.forbidden ? "无权保存此记录" : result.error ?? "请稍后再试"}。表单输入已保留，请再点「保存记录」重试。`);
      }
    },
    onError: () => {
      setSavedNote(null);
      setFormError("✕ 围度与体重保存失败。表单输入已保留，请再点「保存记录」重试。");
    },
  });

  const handleSave = () => {
    const parsedWeight = Number(weight.trim());
    if (weight.trim() === "" || !Number.isFinite(parsedWeight) || parsedWeight <= 0) {
      setFormError("请填写体重（必填，须为大于 0 的数字）");
      return;
    }
    const parseCirc = (raw: string): number | null => {
      const trimmed = raw.trim();
      if (trimmed === "") return null;
      const value = Number(trimmed);
      return Number.isFinite(value) && value > 0 ? value : null;
    };
    for (const series of CIRC_SERIES) {
      const raw = circ[series.key].trim();
      if (raw !== "" && parseCirc(raw) == null) {
        setFormError(`${series.label}须为大于 0 的数字（单位 cm），或留空不记录`);
        return;
      }
    }
    save.mutate({
      measured_at: date,
      body_weight: parsedWeight,
      unit,
      waist: parseCirc(circ.waist),
      chest: parseCirc(circ.chest),
      hips: parseCirc(circ.hips),
      arm: parseCirc(circ.arm),
      thigh: parseCirc(circ.thigh),
    });
  };

  const latestPoint = points[points.length - 1] ?? null;
  const latestWeek: BodyTrendWeek | null = trends?.weeks[trends.weeks.length - 1] ?? null;

  return (
    <section className="history-section" aria-labelledby="body-trends-title">
      <div className="section-heading">
        <h2 id="body-trends-title">围度与体重趋势</h2>
        <span>{points.length > 0 ? `近 90 天 · ${points.length} 条记录` : ""}</span>
      </div>
      <p className="history-boundary">
        口径：以下数据均为你手动记录（体重单位随录入时选择，围度单位为 cm），仅作记录与趋势展示，不给出减重或健康结论。没有记录的日期不出现、未记录的围度留空（—），不补算、不推断。训练量与最佳工作组来自已完成的训练记录，按周一至周日的自然周与测量日期对齐，仅供对照，不与手动记录混合计算。
      </p>
      {!trends ? (
        <StateNote kind="partial">这次读取没有带回围度与体重趋势，无法显示趋势图；这不代表没有记录，下方表单仍可记录，刷新页面可再读一次。</StateNote>
      ) : points.length === 0 ? (
        <p className="empty-history">○ 暂无记录：尚未记录围度与体重（近 90 天确实没有，不是读取失败）。在下方表单记录第一次即可。</p>
      ) : (
        <>
          <BodyTrendChart trends={trends} />
          <ul className="body-legend">
            <li>
              <span aria-hidden="true">●</span>
              <span>体重（实线）{latestPoint ? `：最新 ${formatMeasure(latestPoint.body_weight)} ${trends.display_unit} · ${formatDateKey(latestPoint.date)}` : ""}</span>
            </li>
            {CIRC_SERIES.map((series) => {
              let latest: BodyTrendPoint | null = null;
              for (const point of points) {
                if (point[series.key] != null) latest = point;
              }
              const value = latest ? latest[series.key] : null;
              return (
                <li key={series.key}>
                  <span aria-hidden="true" style={{ color: series.color }}>{series.symbol}</span>
                  <span>
                    {series.label}（{series.styleLabel}）
                    {latest && value != null ? `：最新 ${formatMeasure(value)} cm · ${formatDateKey(latest.date)}` : "：尚无记录"}
                  </span>
                </li>
              );
            })}
            <li>
              <span aria-hidden="true">▬</span>
              <span>周训练量（柱，重量 × 次数）{latestWeek?.volume != null ? `：最近一周 ${Math.round(latestWeek.volume).toLocaleString("zh-CN")} ${trends.display_unit}` : "：最近一周无带重量完成的组"}</span>
            </li>
            <li>
              <span aria-hidden="true">◆</span>
              <span>周最佳工作组（虚线）{latestWeek?.best_set_volume != null ? `：最近一周 ${Math.round(latestWeek.best_set_volume).toLocaleString("zh-CN")} ${trends.display_unit}` : "：最近一周无带重量完成的组"}</span>
            </li>
          </ul>
          <details className="muscle-map-table">
            <summary>
              <span>数据明细（表格 · 共 {points.length} 条）</span>
              <i aria-hidden="true">›</i>
            </summary>
            <div>
              {[...points].reverse().map((point) => (
                <div key={point.date} className="body-table-row">
                  <span className="body-table-date">{formatDateKey(point.date)}</span>
                  <span>● 体重 {formatMeasure(point.body_weight)} {trends.display_unit}</span>
                  {CIRC_SERIES.map((series) => (
                    <span key={series.key}>
                      {series.symbol} {series.label} {point[series.key] != null ? `${formatMeasure(point[series.key] as number)} cm` : "— 未记录"}
                    </span>
                  ))}
                  <span>▬ 该周训练量 {point.week_volume != null ? `${Math.round(point.week_volume).toLocaleString("zh-CN")} ${trends.display_unit}` : "—"}</span>
                  <span>◆ 该周最佳组 {point.week_best_set_volume != null ? `${Math.round(point.week_best_set_volume).toLocaleString("zh-CN")} ${trends.display_unit}` : "—"}</span>
                </div>
              ))}
            </div>
          </details>
        </>
      )}

      <form
        className="body-form"
        aria-labelledby="body-form-title"
        onSubmit={(event) => {
          event.preventDefault();
          handleSave();
        }}
      >
        <h3 id="body-form-title">记录围度与体重</h3>
        <div className="body-form-grid">
          <label className="body-field">
            <span>日期</span>
            <input
              type="date"
              value={date}
              max={laTodayKey()}
              onChange={(event) => setDate(event.target.value)}
              aria-label="记录日期"
            />
          </label>
          <div className="body-field">
            <span id="body-unit-label">体重单位（跟随动作显示单位口径）</span>
            <div className="unit-switch body-unit-switch" role="group" aria-labelledby="body-unit-label">
              <button type="button" aria-pressed={unit === "lb"} onClick={() => setUnit("lb")}>lb</button>
              <button type="button" aria-pressed={unit === "kg"} onClick={() => setUnit("kg")}>kg</button>
            </div>
          </div>
          <label className="body-field">
            <span>体重（必填，{unit}）</span>
            <input
              {...FIELDS.saveBodyMeasurement.body_weight}
              type="number"
              inputMode="decimal"
              step="0.1"
              value={weight}
              onChange={(event) => setWeight(event.target.value)}
              aria-label={`体重，单位 ${unit}，必填`}
              placeholder="例如 176.5"
            />
          </label>
          {CIRC_SERIES.map((series) => (
            <label key={series.key} className="body-field">
              <span>{series.symbol} {series.label}（可选，cm）</span>
              <input
                {...FIELDS.saveBodyMeasurement[series.key]}
                type="number"
                inputMode="decimal"
                step="0.1"
                value={circ[series.key]}
                onChange={(event) => setCirc((prev) => ({ ...prev, [series.key]: event.target.value }))}
                aria-label={`${series.label}，单位 cm，可选`}
                placeholder="留空 = 未记录"
              />
            </label>
          ))}
        </div>
        {existingForDate ? <p className="body-form-note">这一天（{formatDateKey(date)}）已有记录，保存将覆盖当天的记录，其他日期不受影响。</p> : null}
        {formError ? <p className="error-banner" role="alert">{formError}</p> : null}
        {savedNote ? <p className="plan-saved" role="status">{savedNote}</p> : null}
        <button type="submit" className="body-save" disabled={save.isPending}>
          {save.isPending ? "⟳ 正在保存围度与体重…" : "保存记录"}
        </button>
        <p className="body-form-note">同一日期只保留一条记录；围度留空即未记录，不会用其他日期的数据填充。</p>
      </form>
      {points.some((point) => CIRC_SERIES.some((series) => point[series.key] == null)) ? (
        <StateNote kind="partial">已记录的日期照常显示，但有 {points.reduce((sum, point) => sum + CIRC_SERIES.filter((series) => point[series.key] == null).length, 0)} 个围度格未记录，这些围度的趋势线在缺失处断开、无法判断该段变化；缺失不当 0、不补算。</StateNote>
      ) : null}
      <ProvenanceNote id="bodyTrends" missingNow={points.length === 0 ? "近 90 天没有测量记录" : `${points.reduce((sum, point) => sum + CIRC_SERIES.filter((series) => point[series.key] == null).length, 0)} 个围度格未记录，${points.filter((point) => point.week_volume == null).length} 条记录所在周无训练对照`} />
    </section>
  );
}

// --- 2026-10-18 frequency sync: weekly schedule / daily micro-routine /
// plan editor. All three read the persisted plan (getPlan); the editor
// edits a local draft only — nothing is written until 保存计划 calls
// updatePlan, and server validation errors render inline.

function todayScheduleIndex(now = new Date()) {
  // Monday = 0 … Sunday = 6, matching plan_schedule.day_index.
  return (now.getDay() + 6) % 7;
}

function DailyChecklist({ plan }: { plan: Plan }) {
  const queryClient = useQueryClient();
  const doneSet = new Set(plan.daily_done);
  // L2.3: no optimistic flip — the shown state only moves on a
  // confirmed save, so a failure leaves the original state (the
  // user's input) untouched and the failed args are kept for retry.
  const [toggleNote, setToggleNote] = useState<{ kind: "saved" | "error"; text: string } | null>(null);
  const [failedToggle, setFailedToggle] = useState<{ item_key: string; done: boolean } | null>(null);
  const toggle = useMutation({
    mutationFn: async (args: { item_key: string; done: boolean }) => {
      const result = await api.toggleDailyItem({ date_key: plan.daily_date, item_key: args.item_key, done: args.done });
      if (!result.ok) throw new Error("daily-toggle-refused");
      return result;
    },
    onMutate: () => setToggleNote(null),
    onSuccess: async () => {
      setFailedToggle(null);
      setToggleNote({ kind: "saved", text: "✓ 已保存每日微练打卡。" });
      await queryClient.invalidateQueries({ queryKey: ["plan"] });
    },
    onError: (_error, args) => {
      setFailedToggle(args);
      setToggleNote({ kind: "error", text: "✕ 每日微练打卡保存失败；原来的打卡状态未改动。" });
    },
  });
  const doneCount = plan.daily_items.filter((item) => doneSet.has(item.key)).length;
  return (
    <section className="daily-section" aria-labelledby="daily-title">
      <div className="section-heading">
        <h2 id="daily-title">每日体态微练 · 5 分钟</h2>
        <span>{doneCount}/{plan.daily_items.length} 已完成</span>
      </div>
      {plan.daily_items.length === 0 ? (
        <StateNote kind="empty">当前计划里确实没有每日微练项目，不是读取失败；可在「计划」页签的「编辑训练计划」里添加。</StateNote>
      ) : null}
      <div className="daily-list">
        {plan.daily_items.map((item) => {
          const done = doneSet.has(item.key);
          return (
            <button
              key={item.key}
              type="button"
              className={`daily-item${done ? " is-done" : ""}`}
              aria-pressed={done}
              aria-label={`${item.title}，${done ? "已完成，点击取消" : "未完成，点击标记完成"}`}
              disabled={toggle.isPending}
              onClick={() => toggle.mutate({ item_key: item.key, done: !done })}
            >
              <span className="daily-check" aria-hidden="true">{done ? "✓" : "○"}</span>
              <span className="daily-text">
                <strong>{item.title}</strong>
                {item.detail ? <small>{item.detail}</small> : null}
              </span>
              <span className="daily-state">{done ? "已完成" : "未完成"}</span>
            </button>
          );
        })}
      </div>
      {toggle.isPending ? <p className="mutation-saving" role="status">⟳ 正在保存每日微练打卡…</p> : null}
      {toggleNote ? (
        <p className={toggleNote.kind === "error" ? "error-banner" : "mutation-saved"} role={toggleNote.kind === "error" ? "alert" : "status"}>
          {toggleNote.text}
          {toggleNote.kind === "error" && failedToggle ? (
            <button type="button" className="plan-read-retry" onClick={() => toggle.mutate(failedToggle)}>重试保存打卡</button>
          ) : null}
        </p>
      ) : null}
      <p className="daily-note">工作日都做，起床或工间完成即可；打卡只是记录，不影响开始训练。</p>
      <ProvenanceNote id="dailyChecklist" />
    </section>
  );
}

// W-PLAN-SAFE-001 follow-up: unconfirmed upgrade conflicts. Rendered
// only while plan.conflicts is non-empty (getPlan omits the field
// entirely when there is nothing to confirm, so a conflict-free plan
// never shows this). The notice is text-first — a heading, the count
// and an explicit 尚未确认 state — never color alone. Each candidate
// copy is listed with its plan fields and its own "以这一份为准"
// button; choosing one calls resolvePlanConflict, after which the
// panel disappears on the refetched plan. Until then the currently
// displayed copy is labelled as unconfirmed, never as the valid one.
function PlanConflicts({ plan }: { plan: Plan }) {
  const queryClient = useQueryClient();
  const conflicts = plan.conflicts ?? [];
  const [resolveError, setResolveError] = useState<string | null>(null);
  // L2.3: kept even after the last conflict disappears, so the ✓
  // confirmation is not lost with the panel it was confirmed in.
  const [resolveSaved, setResolveSaved] = useState(false);
  const resolve = useMutation({
    mutationFn: (args: {
      routine: string;
      exercise_key: string;
      selected_archive_id: number | null;
      expected_candidate_ids: number[];
      expected_plan_version: string | null;
    }) => api.resolvePlanConflict(args),
    onMutate: () => { setResolveError(null); setResolveSaved(false); },
    onSuccess: async (result) => {
      if (result.ok) {
        // Includes the already_resolved idempotent receipt: the
        // decision is recorded either way, so just refetch.
        setResolveError(null);
        setResolveSaved(true);
        await queryClient.invalidateQueries({ queryKey: ["plan"] });
        await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        setResolveError(`✕ 计划冲突确认保存失败：${result.forbidden ? "无权保存此更改" : result.error ?? "请稍后再试"}。候选副本都还保留，请核对当前候选后再点「以这一份为准」重试。`);
        if (result.outcome === "stale") {
          // The displayed candidates are outdated: refetch so the
          // owner re-decides on the candidates actually current.
          await queryClient.invalidateQueries({ queryKey: ["plan"] });
        }
      }
    },
    onError: () => setResolveError("✕ 计划冲突确认保存失败。候选副本都还保留，请再点「以这一份为准」重试。"),
  });
  if (conflicts.length === 0) {
    return resolveSaved ? <p className="mutation-saved" role="status">✓ 已保存计划冲突确认，没有待确认的冲突了。</p> : null;
  }
  return (
    <section className="plan-conflict-section" aria-labelledby="plan-conflict-title">
      <div className="section-heading">
        <h2 id="plan-conflict-title">计划冲突待确认</h2>
        <span>{conflicts.length} 处未确认</span>
      </div>
      {conflicts.map((conflict) => {
        const routineTitle = (ROUTINE_META as Record<string, { title: string }>)[conflict.routine]?.title ?? conflict.routine;
        return (
          <div key={`${conflict.routine}-${conflict.exercise_key}`} className="plan-conflict-card">
            <p className="plan-conflict-notice" role="alert">
              ▲ 尚未确认：升级时发现「{routineTitle} · {conflict.exercise_name}」有 {conflict.candidate_count} 份不同版本，
              已保留全部副本；下面当前显示的是其中一份，还没有确认以哪一份为准。
              {conflict.archived_at
                ? `（副本归档时间：${new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(new Date(conflict.archived_at))}）`
                : ""}
            </p>
            <ul className="plan-conflict-candidates">
              {conflict.candidates.map((candidate) => {
                const isLive = candidate.source === "live";
                const label = isLive ? "当前显示的版本（尚未确认）" : `归档副本${candidate.archive_id != null ? ` #${candidate.archive_id}` : ""}`;
                return (
                  <li key={isLive ? "live" : `archived-${candidate.archive_id}`} className="plan-conflict-candidate">
                    <span className="plan-conflict-candidate-text">
                      <strong>{label}</strong>
                      <span>{candidate.name} · {candidate.sets} 组 · 目标 {candidate.target}</span>
                    </span>
                    <button
                      type="button"
                      className="plan-conflict-pick"
                      aria-label={`以「${candidate.name}」（${label}）为准，确认这条冲突`}
                      disabled={resolve.isPending}
                      onClick={() => resolve.mutate({
                        routine: conflict.routine,
                        exercise_key: conflict.exercise_key,
                        selected_archive_id: candidate.archive_id,
                        // W-PLAN-SAFE-001 P0 tail: bind the decision
                        // to exactly the candidates + plan version
                        // displayed here — if the plan changed in
                        // another window, the server answers stale
                        // and nothing unseen is confirmed.
                        expected_candidate_ids: conflict.candidates.map((c) => c.id),
                        expected_plan_version: conflict.plan_version,
                      })}
                    >
                      以这一份为准
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {resolve.isPending ? <p className="mutation-saving" role="status">⟳ 正在保存计划冲突确认…</p> : null}
      {resolveSaved ? <p className="mutation-saved" role="status">✓ 已保存计划冲突确认。</p> : null}
      {resolveError ? <p className="error-banner" role="alert">{resolveError}</p> : null}
      <p className="plan-conflict-note">确认前计划照常可用；在你选择之前，不会把任何一份当作已确认的版本。</p>
      <ProvenanceNote id="planConflicts" />
    </section>
  );
}

function PlanEditor({ plan, savedNote, setSavedNote }: {
  plan: Plan;
  // L2.3: owned by StartScreen — this editor is keyed by the plan
  // JSON, so a successful save's refetch remounts it and a local
  // ✓ note would vanish exactly when it should show. Edits still
  // clear it through the same setter.
  savedNote: boolean;
  setSavedNote: (value: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [draftRoutines, setDraftRoutines] = useState<PlanDraftRoutine[]>(() =>
    plan.routines.map((entry) => ({
      routine: entry.routine,
      exercises: entry.exercises.map((exercise) => ({
        key: exercise.key,
        name: exercise.name,
        sets: exercise.sets,
        target: exercise.target,
        unit: exercise.unit ?? "lb",
        rest_seconds: exercise.rest_seconds ?? null,
      })),
    })),
  );
  const [draftSchedule, setDraftSchedule] = useState(() => plan.schedule.map((entry) => ({ ...entry })));
  const [draftDaily, setDraftDaily] = useState(() => plan.daily_items.map((item) => ({ ...item })));
  const [saveError, setSaveError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => api.updatePlan({ routines: draftRoutines, schedule: draftSchedule, daily_items: draftDaily }),
    onSuccess: async (result) => {
      if (result.ok) {
        setSaveError(null);
        setSavedNote(true);
        await queryClient.invalidateQueries({ queryKey: ["plan"] });
        await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        setSavedNote(false);
        setSaveError(`✕ 训练计划保存失败：${result.forbidden ? "无权保存此更改" : result.error ?? "请检查内容"}。编辑草稿已保留，请再点「保存计划（生成新版本）」重试。`);
      }
    },
    onError: () => {
      setSavedNote(false);
      setSaveError("✕ 训练计划保存失败。编辑草稿已保留，请再点「保存计划（生成新版本）」重试。");
    },
  });

  function clientValidate(): string | null {
    for (const entry of draftRoutines) {
      if (entry.exercises.length === 0) return `${ROUTINE_META[entry.routine].title}至少保留 1 个动作`;
      const keys = new Set<string>();
      for (const exercise of entry.exercises) {
        if (exercise.name.trim() === "") return "动作名称不能为空";
        if (exercise.target.trim() === "") return "目标次数不能为空";
        if (!Number.isInteger(exercise.sets) || exercise.sets < 1 || exercise.sets > 10) return "组数需要在 1–10 之间";
        if (exercise.rest_seconds !== null
          && (!Number.isInteger(exercise.rest_seconds) || exercise.rest_seconds < 15 || exercise.rest_seconds > 600)) {
          return "默认休息需要在 15–600 秒之间";
        }
        if (keys.has(exercise.key)) return "同一训练日内动作重复";
        keys.add(exercise.key);
      }
    }
    if (draftSchedule.length !== 7) return "周安排需要正好 7 天";
    if (draftDaily.length === 0) return "每日微练至少保留 1 项";
    for (const item of draftDaily) {
      if (item.title.trim() === "") return "微练名称不能为空";
    }
    return null;
  }

  function handleSave() {
    const error = clientValidate();
    if (error) {
      setSavedNote(false);
      setSaveError(error);
      return;
    }
    setSaveError(null);
    save.mutate();
  }

  function updateExercise(routine: Routine, index: number, patch: Partial<PlanExerciseDraft>) {
    setSavedNote(false);
    setDraftRoutines((prev) => prev.map((entry) => (entry.routine !== routine ? entry : {
      ...entry,
      exercises: entry.exercises.map((exercise, i) => (i === index ? { ...exercise, ...patch } : exercise)),
    })));
  }

  function moveExercise(routine: Routine, index: number, delta: number) {
    setSavedNote(false);
    setDraftRoutines((prev) => prev.map((entry) => {
      if (entry.routine !== routine) return entry;
      const next = [...entry.exercises];
      const target = index + delta;
      if (target < 0 || target >= next.length) return entry;
      const current = next[index];
      const other = next[target];
      if (!current || !other) return entry;
      next[index] = other;
      next[target] = current;
      return { ...entry, exercises: next };
    }));
  }

  function removeExercise(routine: Routine, index: number) {
    setSavedNote(false);
    setDraftRoutines((prev) => prev.map((entry) => (entry.routine !== routine ? entry : {
      ...entry,
      exercises: entry.exercises.filter((_, i) => i !== index),
    })));
  }

  function addExercise(routine: Routine) {
    setSavedNote(false);
    setDraftRoutines((prev) => prev.map((entry) => {
      if (entry.routine !== routine) return entry;
      let suffix = entry.exercises.length + 1;
      let key = `custom-${suffix}`;
      while (entry.exercises.some((exercise) => exercise.key === key)) {
        suffix += 1;
        key = `custom-${suffix}`;
      }
      return {
        ...entry,
        exercises: [...entry.exercises, {
          key,
          name: "新动作",
          sets: 3,
          target: "10–12",
          unit: entry.exercises[0]?.unit ?? "lb",
          rest_seconds: null,
        }],
      };
    }));
  }

  return (
    <section className="plan-editor-section" aria-labelledby="plan-editor-title">
      <details className="plan-editor">
        <summary>
          <span id="plan-editor-title">编辑训练计划</span>
          <span>模板 · 周安排 · 每日微练</span>
        </summary>
        <div className="plan-editor-body">
          {draftRoutines.map((entry) => (
            <div key={entry.routine} className="plan-routine">
              <h3>{ROUTINE_META[entry.routine].title}</h3>
              {entry.exercises.map((exercise, index) => (
                <div key={exercise.key} className="plan-exercise-row">
                  <label className="plan-field plan-field-name">
                    <span>动作名称</span>
                    <input
                      aria-label={`${ROUTINE_META[entry.routine].title}第 ${index + 1} 个动作名称`}
                      value={exercise.name}
                      onChange={(event) => updateExercise(entry.routine, index, { name: event.target.value })}
                    />
                  </label>
                  <label className="plan-field plan-field-sets">
                    <span>组数</span>
                    <input
                      aria-label={`${exercise.name}组数`}
                      type="number"
                      min="1"
                      max="10"
                      step="1"
                      value={exercise.sets}
                      onChange={(event) => updateExercise(entry.routine, index, { sets: Number(event.target.value) })}
                    />
                  </label>
                  <label className="plan-field plan-field-target">
                    <span>目标次数</span>
                    <input
                      aria-label={`${exercise.name}目标次数`}
                      value={exercise.target}
                      onChange={(event) => updateExercise(entry.routine, index, { target: event.target.value })}
                    />
                  </label>
                  <label className="plan-field plan-field-rest">
                    <span>默认休息（秒）</span>
                    <input
                      aria-label={`${exercise.name}默认休息秒数`}
                      type="number"
                      min="15"
                      max="600"
                      step="5"
                      placeholder="默认 90"
                      value={exercise.rest_seconds ?? ""}
                      onChange={(event) => updateExercise(entry.routine, index, {
                        rest_seconds: event.target.value === "" ? null : Number(event.target.value),
                      })}
                    />
                  </label>
                  <label className="plan-field plan-field-unit">
                    <span>单位</span>
                    <select
                      aria-label={`${exercise.name}单位`}
                      value={exercise.unit}
                      onChange={(event) => updateExercise(entry.routine, index, { unit: event.target.value as Unit })}
                    >
                      <option value="lb">lb</option>
                      <option value="kg">kg</option>
                    </select>
                  </label>
                  <div className="plan-row-actions">
                    <button type="button" aria-label={`上移${exercise.name}`} disabled={index === 0} onClick={() => moveExercise(entry.routine, index, -1)}>↑</button>
                    <button type="button" aria-label={`下移${exercise.name}`} disabled={index === entry.exercises.length - 1} onClick={() => moveExercise(entry.routine, index, 1)}>↓</button>
                    <button type="button" aria-label={`删除${exercise.name}`} onClick={() => removeExercise(entry.routine, index)}>删除</button>
                  </div>
                </div>
              ))}
              <button type="button" className="plan-add" onClick={() => addExercise(entry.routine)}>+ 加一个动作</button>
            </div>
          ))}

          <div className="plan-routine">
            <h3>周安排</h3>
            {[...draftSchedule].sort((a, b) => a.day_index - b.day_index).map((entry) => (
              <div key={entry.day_index} className="plan-schedule-row">
                <span className="plan-schedule-day">{SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}</span>
                <label className="plan-field">
                  <span className="sr-only">{SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}安排</span>
                  <select
                    aria-label={`${SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}安排`}
                    value={entry.routine_code}
                    onChange={(event) => {
                      setSavedNote(false);
                      setDraftSchedule((prev) => prev.map((item) => (item.day_index === entry.day_index ? { ...item, routine_code: event.target.value } : item)));
                    }}
                  >
                    {Object.entries(SCHEDULE_CODE_LABELS).map(([code, label]) => (
                      <option key={code} value={code}>{label}</option>
                    ))}
                  </select>
                </label>
                <label className="plan-field plan-field-note">
                  <span className="sr-only">{SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}备注</span>
                  <input
                    aria-label={`${SCHEDULE_DAY_LABELS[entry.day_index] ?? ""}备注`}
                    value={entry.note}
                    placeholder="备注"
                    onChange={(event) => {
                      setSavedNote(false);
                      setDraftSchedule((prev) => prev.map((item) => (item.day_index === entry.day_index ? { ...item, note: event.target.value } : item)));
                    }}
                  />
                </label>
              </div>
            ))}
          </div>

          <div className="plan-routine">
            <h3>每日体态微练</h3>
            {draftDaily.map((item, index) => (
              <div key={item.key} className="plan-exercise-row">
                <label className="plan-field plan-field-name">
                  <span>名称</span>
                  <input
                    aria-label={`微练第 ${index + 1} 项名称`}
                    value={item.title}
                    onChange={(event) => {
                      setSavedNote(false);
                      setDraftDaily((prev) => prev.map((row, i) => (i === index ? { ...row, title: event.target.value } : row)));
                    }}
                  />
                </label>
                <label className="plan-field plan-field-target">
                  <span>说明</span>
                  <input
                    aria-label={`${item.title}说明`}
                    value={item.detail}
                    onChange={(event) => {
                      setSavedNote(false);
                      setDraftDaily((prev) => prev.map((row, i) => (i === index ? { ...row, detail: event.target.value } : row)));
                    }}
                  />
                </label>
                <div className="plan-row-actions">
                  <button
                    type="button"
                    aria-label={`删除微练${item.title}`}
                    onClick={() => {
                      setSavedNote(false);
                      setDraftDaily((prev) => prev.filter((_, i) => i !== index));
                    }}
                  >删除</button>
                </div>
              </div>
            ))}
            <button
              type="button"
              className="plan-add"
              onClick={() => {
                setSavedNote(false);
                setDraftDaily((prev) => {
                  let suffix = prev.length + 1;
                  let key = `daily-custom-${suffix}`;
                  while (prev.some((item) => item.key === key)) {
                    suffix += 1;
                    key = `daily-custom-${suffix}`;
                  }
                  return [...prev, { key, title: "新微练", detail: "" }];
                });
              }}
            >+ 加一项微练</button>
          </div>

          {saveError ? <p className="error-banner" role="alert">{saveError}</p> : null}
          {savedNote ? <p className="plan-saved" role="status">✓ 已保存为新的模板版本，下次开始训练时生效</p> : null}
          <button type="button" className="plan-save" onClick={handleSave} disabled={save.isPending}>
            {save.isPending ? "⟳ 正在保存训练计划…" : "保存计划（生成新版本）"}
          </button>
          <p className="plan-editor-note">修改只保存在这里的草稿里，点保存后才生效，并生成一个新的模板版本；旧版本只读保留。已开始和已完成的训练按它开始时所用版本的快照显示，永远不会被新版本改写。</p>
          <ProvenanceNote id="planEditor" />

          {plan.versions && plan.versions.length > 0 ? (
            <div className="plan-routine plan-versions">
              <h3>模板版本历史</h3>
              <ul className="plan-version-list">
                {[...plan.versions].sort((a, b) => b.version - a.version).map((entry) => (
                  <li key={entry.version} className="plan-version-row">
                    <span className="plan-version-name">
                      模板 v{entry.version}
                      {entry.is_current ? <span className="plan-version-current"> ● 当前版本</span> : <span className="plan-version-old"> ○ 只读历史</span>}
                    </span>
                    <span className="plan-version-meta">
                      {formatVersionTime(entry.created_at)} · {entry.exercise_count} 个动作 · {entry.schedule_count} 天安排
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <StateNote kind="partial">计划本身照常可编辑，但这次没有模板版本登记，无法列出版本历史；保存一次计划后会生成新版本。</StateNote>
          )}
        </div>
      </details>
    </section>
  );
}


// --- ROTATION-001: rotation queue UI (2026-12-07) ---
// Today's plan in rotation mode reads the QUEUE, not the weekday:
// the next session is the first uncompleted step of the current
// cycle. A missed day changes nothing — the unfinished step stays
// at the head and carries over, with no skip and no penalty. The
// queue steps render as symbol + text + date, never colour alone.
function RotationQueueSteps({ rotation }: { rotation: RotationData }) {
  return (
    <ol className="rotation-steps" aria-label="本轮队列">
      {rotation.steps.map((step) => {
        const isNext = !step.done && rotation.next_code === step.code
          && rotation.steps.find((item) => !item.done)?.index === step.index;
        const stateText = step.done ? "已完成" : isNext ? "下一节" : "待完成";
        const symbol = step.done ? "✓" : isNext ? "▶" : "○";
        return (
          <li
            key={step.index}
            className={`rotation-step${step.done ? " is-done" : ""}${isNext ? " is-next" : ""}`}
            aria-current={isNext ? "step" : undefined}
          >
            <span className="rotation-step-symbol" aria-hidden="true">{symbol}</span>
            <span className="rotation-step-name">{rotationStepLabel(step.code)}</span>
            <span className="rotation-step-state">
              {stateText}
              {step.done && step.done_date ? ` · ${step.done_date.slice(5).replace("-", "/")}` : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function RotationTodayCard({
  plan,
  onStart,
  starting,
  readFailed,
}: {
  plan: Plan;
  onStart: (routine: Routine) => void;
  starting: boolean;
  readFailed: boolean;
}) {
  const queryClient = useQueryClient();
  const rotation = plan.rotation as RotationData;
  const [stepError, setStepError] = useState<string | null>(null);
  // L2.3: rendered at the card's foot, outside the per-step
  // branches — success advances the queue to another branch and
  // the ✓ confirmation must still be there.
  const [stepSaved, setStepSaved] = useState(false);
  const markStep = useMutation({
    mutationFn: () => api.completeRotationStep({}),
    onMutate: () => { setStepError(null); setStepSaved(false); },
    onSuccess: async (result) => {
      if (result.ok) {
        setStepError(null);
        setStepSaved(true);
        await queryClient.invalidateQueries({ queryKey: ["plan"] });
        await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        setStepError(`✕ 标记这一节完成保存失败：${result.forbidden ? "无权保存此更改" : result.error ?? "请稍后再试"}。队列未推进，请再点「标记完成，推进到下一节」重试。`);
      }
    },
    onError: () => setStepError("✕ 标记这一节完成保存失败。队列未推进，请再点「标记完成，推进到下一节」重试。"),
  });
  const todayKey = laTodayKey();
  const doneCount = rotation.steps.filter((step) => step.done).length;
  const nextCode = rotation.next_code;
  const nextRoutine = nextCode && (ALL_ROUTINES as readonly string[]).includes(nextCode)
    ? (nextCode as Routine)
    : null;
  const nextPlanEntry = nextRoutine
    ? plan.routines.find((entry) => entry.routine === nextRoutine)
    : undefined;
  const nextCountText = nextRoutine
    ? nextPlanEntry
      ? `${nextPlanEntry.exercises.length} 个动作 · ${nextPlanEntry.exercises.reduce((sum, exercise) => sum + exercise.sets, 0)} 组`
      : ROUTINE_META[nextRoutine].count
    : null;
  const cycleStartsInFuture = rotation.starts_on > todayKey;
  const closedToday = rotation.last_cycle_completed_on === todayKey;
  return (
    <section className="today-plan" aria-label="今天的计划（轮转）">
      <p className="today-plan-kicker">
        今天的计划 · 轮转第 {rotation.cycle} 轮 · 本轮 {doneCount}/{rotation.steps.length} 节已完成
      </p>
      {nextRoutine ? (
        <>
          <h2 className="today-plan-title">{ROUTINE_META[nextRoutine].title}</h2>
          <p className="today-plan-note">
            {nextCountText} · 先做 {warmupStepsFor(nextRoutine).length} 项准备热身（不计入正式组），然后一组一组跟着走，不用自己算。
          </p>
          {nextRoutine === "push" ? (
            <p className="today-plan-note">肩已并入推日：史密斯推肩、前平举、肩胛上顶都在这一节里（侧平举用推日原有的哑铃侧平举）。</p>
          ) : null}
          {nextRoutine === "pull" ? (
            <p className="today-plan-note">肩后束已并入拉日：面拉在这一节的最后。</p>
          ) : null}
          {cycleStartsInFuture ? (
            <p className="today-plan-note">
              {closedToday ? "上一轮已在今天完成。" : ""}下一轮从 {rotation.starts_on.slice(5).replace("-", " 月 ")} 日开始，今天开始的训练不会计入新一轮；想练可以去「训练」页签自由选。
            </p>
          ) : (
            <p className="today-plan-note">轮转不看星期几：没练完的这一节会原地顺延，漏练一天不跳过、不惩罚。</p>
          )}
          {readFailed ? <p className="today-plan-note">注：计划读取失败，以上是上次读到的队列，未经本次核实。</p> : null}
          <button
            type="button"
            className="today-plan-start"
            onClick={() => onStart(nextRoutine)}
            disabled={starting || cycleStartsInFuture}
          >
            {starting ? "⟳ 正在开始并保存训练…" : cycleStartsInFuture ? "下一轮明天开始" : "按队列开始这一节"}
          </button>
        </>
      ) : nextCode ? (
        <>
          <h2 className="today-plan-title">{rotationStepLabel(nextCode)}</h2>
          <p className="today-plan-note">
            {nextCode === "rest"
              ? "这一节是休息：不排力量训练。休息够了就标记完成，队列会推进到下一节。"
              : "这一节是游泳：轻松游 20–30 分钟即可。游完标记完成，队列会推进到下一节。"}
          </p>
          {cycleStartsInFuture ? (
            <p className="today-plan-note">下一轮从 {rotation.starts_on.slice(5).replace("-", " 月 ")} 日开始，今天的标记不会计入新一轮。</p>
          ) : null}
          {readFailed ? <p className="today-plan-note">注：计划读取失败，以上是上次读到的队列，未经本次核实。</p> : null}
          <button
            type="button"
            className="today-plan-start"
            aria-label={`标记${rotationStepLabel(nextCode)}完成，推进到下一节`}
            onClick={() => markStep.mutate()}
            disabled={markStep.isPending || cycleStartsInFuture}
          >
            {markStep.isPending ? "⟳ 正在标记并保存这一节…" : "标记完成，推进到下一节"}
          </button>
        </>
      ) : (
        <>
          <h2 className="today-plan-title">本轮已完成</h2>
          <p className="today-plan-note">这一轮的每一节都练完了，下一轮会从队列更新后开始。</p>
        </>
      )}
      {stepSaved ? <p className="mutation-saved" role="status">✓ 已保存：上一节已标记完成，队列已推进。</p> : null}
      {stepError ? <p className="error-banner" role="alert">{stepError}</p> : null}
      <RotationQueueSteps rotation={rotation} />
      <ProvenanceNote id="rotation" missingNow={nextCode ? "无（队列有下一节）" : "本轮没有下一节"} />
    </section>
  );
}

// ROTATION-001: the plan tab's scheduling-mode switch. Both modes
// keep their definitions: switching to 固定周 does not delete the
// rotation sequence or its queue progress, and switching back to
// 轮转 resumes the queue where it left off.
function ScheduleModeSection({ plan }: { plan: Plan }) {
  const queryClient = useQueryClient();
  const mode = plan.schedule_mode ?? "week";
  const rotation = plan.rotation;
  const [modeError, setModeError] = useState<string | null>(null);
  const [modeSaved, setModeSaved] = useState<string | null>(null);
  const [failedMode, setFailedMode] = useState<"week" | "rotation" | null>(null);
  const switchMode = useMutation({
    mutationFn: async (nextMode: "week" | "rotation") => await api.updateScheduleMode({ mode: nextMode }),
    onMutate: () => { setModeError(null); setModeSaved(null); },
    onSuccess: async (result, nextMode) => {
      if (result.ok) {
        setModeError(null);
        setFailedMode(null);
        setModeSaved(`✓ 已保存排课模式：当前为${nextMode === "rotation" ? "轮转" : "固定周"}。`);
        await queryClient.invalidateQueries({ queryKey: ["plan"] });
        await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        setFailedMode(nextMode);
        setModeError(`✕ 排课模式切换保存失败：${result.forbidden ? "无权保存此更改" : result.error ?? "请稍后再试"}。当前模式未改动。`);
      }
    },
    onError: (_error, nextMode) => {
      setFailedMode(nextMode);
      setModeError("✕ 排课模式切换保存失败。当前模式未改动。");
    },
  });
  const doneCount = rotation ? rotation.steps.filter((step) => step.done).length : 0;
  return (
    <section className="schedule-mode-section" aria-labelledby="schedule-mode-title">
      <div className="section-heading">
        <h2 id="schedule-mode-title">排课模式</h2>
        <span>{mode === "rotation" ? "当前：轮转" : "当前：固定周"}</span>
      </div>
      <div className="mode-toggle" role="group" aria-label="排课模式切换">
        <button
          type="button"
          aria-pressed={mode === "week"}
          className={`mode-toggle-button${mode === "week" ? " is-active" : ""}`}
          disabled={switchMode.isPending || mode === "week"}
          onClick={() => switchMode.mutate("week")}
        >
          固定周
        </button>
        <button
          type="button"
          aria-pressed={mode === "rotation"}
          className={`mode-toggle-button${mode === "rotation" ? " is-active" : ""}`}
          disabled={switchMode.isPending || mode === "rotation"}
          onClick={() => switchMode.mutate("rotation")}
        >
          轮转
        </button>
      </div>
      {mode === "rotation" ? (
        <p className="schedule-mode-note">
          轮转中：下一节课是队列里第一个没练完的，不绑星期；漏练一天原地顺延。当前第 {rotation?.cycle ?? 1} 轮，
          已完成 {doneCount}/{rotation?.steps.length ?? 0} 节，下一节是{rotation?.next_code ? `「${rotationStepLabel(rotation.next_code)}」` : "—"}。
          切回固定周不会删除这套轮转定义和进度。
        </p>
      ) : (
        <p className="schedule-mode-note">
          固定周中：按下面的周安排决定今天练什么。轮转定义还在（推 → 拉 → 腿 → 休息 → 游泳），切到轮转随时接着练。
        </p>
      )}
      {rotation ? (
        <p className="schedule-mode-sequence" aria-label="轮转序列">
          轮转序列：{rotation.sequence.map((code) => rotationStepLabel(code)).join(" → ")}
        </p>
      ) : null}
      {switchMode.isPending ? <p className="mutation-saving" role="status">⟳ 正在保存排课模式…</p> : null}
      {modeSaved ? <p className="mutation-saved" role="status">{modeSaved}</p> : null}
      {modeError ? (
        <p className="error-banner" role="alert">
          {modeError}
          {failedMode ? <button type="button" className="plan-read-retry" onClick={() => switchMode.mutate(failedMode)}>重试切换排课模式</button> : null}
        </p>
      ) : null}
      <ProvenanceNote id="rotation" missingNow={rotation ? (rotation.next_code ? "无（队列有下一节）" : "本轮没有下一节") : "轮转状态没有读到"} />
    </section>
  );
}

function StartScreen({ recent, weekSummaries, progressionAdvice, deloadAdvisory, actionTrends, weekFrequency, muscleHeatmap, muscleMap, muscleMapVersion, bodyMeasurements, bodyTrends, readinessTip, readinessSync, receiptId, onCloseReceipt, onStarted }: {
  recent: Workout[];
  weekSummaries?: readonly WeekSummary[] | null;
  progressionAdvice?: ProgressionAdviceEntry[];
  // W4.2 (additive): the server's read-only recovery tip for the
  // start page's 恢复提示 section; absent on older responses.
  readinessTip?: ReadinessTipData;
  readinessSync?: ReadinessSyncData;
  // W3.5 (additive): server-computed deload advisories for the
  // weekly review's suggestion cards; absent on older responses.
  deloadAdvisory?: DeloadAdvisoryCardData[];
  // W3.3 (additive): server-computed per-exercise trends for the
  // history area; absent on older cached responses.
  actionTrends?: ActionTrendEntry[];
  // W3.4 (additive): server-computed per-exercise frequency over
  // the last 4 complete weeks; absent on older cached responses.
  weekFrequency?: WeekFrequencyData;
  // W5.1 (additive): server-computed per-muscle-group facts for
  // the last 7 days plus the static exercise -> muscle map;
  // absent on older cached responses.
  muscleHeatmap?: MuscleHeatmapData;
  muscleMap?: MuscleMapEntry[];
  muscleMapVersion?: number;
  // W5.3 (additive): the owner's manually recorded body
  // measurements (raw rows) plus the server-computed aligned
  // comparison series; absent on older cached responses.
  bodyMeasurements?: BodyMeasurementEntry[];
  bodyTrends?: BodyTrendsData;
  // W4.3-D1: the workoutId this session just finished, or null. The
  // receipt renders non-blockingly at the top of the start page.
  receiptId: number | null;
  onCloseReceipt: () => void;
  // L2.3: fired on a confirmed start so App keeps the ✓ text
  // visible on the workout screen this screen unmounts to.
  onStarted: () => void;
}) {
  const queryClient = useQueryClient();
  // Tabbed start screen (2026-12-07): four tabs — 今日 / 训练 /
  // 历史 / 计划 — instead of one long scroll of collapsed sections.
  // The tab is in-memory only: a fresh mount (page reload, or the
  // return from a finished workout, which also lands on the
  // receipt) starts on 今日； an in-session unmount keeps it.
  const [tab, setTab] = useState<StartTab>("today");
  // W2.2: restore the ACTIVE TAB's scroll position; each tab has
  // its own view key, and the hook's cleanup saves the outgoing
  // tab's position when the tab (or the screen) goes away.
  useViewScrollRestore(startTabViewKey(tab));
  const [unit, setUnit] = useState<Unit>("lb");
  const [historyFocus, setHistoryFocus] = useState<{ id: number; n: number } | null>(null);
  const plan = useQuery({
    queryKey: ["plan"],
    queryFn: () => api.getPlan({}),
  });
  // L2.3: a refused start (forbidden / no workout) is an error,
  // never a silent no-op; the failed routine is kept so the retry
  // button re-sends exactly the user's choice (unit state is
  // untouched by the failure too).
  const [failedStart, setFailedStart] = useState<Routine | null>(null);
  const [planSavedNote, setPlanSavedNote] = useState(false);
  const start = useMutation({
    mutationFn: async (routine: Routine) => {
      const result = await api.startWorkout({ routine, unit });
      if (result.forbidden || !result.workout) throw new Error("start-refused");
      return result;
    },
    onMutate: () => setFailedStart(null),
    onSuccess: async () => {
      onStarted();
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_error, routine) => setFailedStart(routine),
  });
  // W-PLAN-SAFE-001 P0 tail: a getPlan read_error (bounded retries
  // exhausted by another window's saves) carries NO plan body — the
  // screen must keep the last good plan (and the editor's draft,
  // which is keyed to it) and offer a retry, never blank the plan.
  const freshPlan = plan.data && !plan.data.forbidden && !plan.data.read_error ? plan.data : null;
  const [lastGoodPlan, setLastGoodPlan] = useState<Plan | null>(null);
  useEffect(() => {
    if (freshPlan) setLastGoodPlan(freshPlan);
  }, [freshPlan]);
  // L2.4: a forbidden answer suppresses even the last good plan —
  // restricted data is never shown under a 无权限 state.
  const planData = plan.data?.forbidden ? null : freshPlan ?? lastGoodPlan;
  const planReadFailed = plan.isError || (plan.data != null && !plan.data.forbidden && plan.data.read_error != null);
  const planPhase = planReadPhase({
    isPending: plan.isPending,
    forbidden: plan.data?.forbidden === true,
    readFailed: planReadFailed,
    hasPlan: planData != null,
  });
  // L2.4: one plan read state, worded per phase, reused by the tabs
  // that depend on the plan (only one tab is mounted at a time).
  const planStateNote = planPhase === "loading" ? (
    <StateNote kind="loading">正在读取训练计划与轮转队列…还没读到，不代表没有计划，也不会先随便推荐一个训练日。</StateNote>
  ) : planPhase === "forbidden" ? (
    <StateNote kind="forbidden">无权查看训练计划，没有显示任何计划内容；这不是读取失败，也不是计划为空。</StateNote>
  ) : planPhase === "error" ? (
    <StateNote kind="error">
      训练计划这次没读出来，也没有上次的计划可显示；无法确认队列的下一节与周安排。
      <button type="button" className="plan-read-retry" onClick={() => plan.refetch()}>重试读取计划</button>
    </StateNote>
  ) : null;
  // W4.1: the unit switch starts from the plan's unit for today's
  // routine (the template's per-exercise unit, first exercise) until
  // the user picks a unit manually — after that their choice stands
  // for this screen, exactly as before.
  const unitTouchedRef = useRef(false);
  useEffect(() => {
    if (unitTouchedRef.current || !planData) return;
    const todayIdx = todayScheduleIndex();
    const code = planData.schedule_mode === "rotation" && planData.rotation
      ? planData.rotation.next_code ?? undefined
      : planData.schedule.find((entry) => entry.day_index === todayIdx)?.routine_code;
    const entry = code ? planData.routines.find((item) => item.routine === code) : undefined;
    const planUnit = entry?.exercises[0]?.unit;
    if (planUnit) setUnit(planUnit);
  }, [planData]);
  // LIFE-DESIGN-001-B2B (4): the no-duplication boundary — sessions
  // completed this week (Mon–today, by completed_at) are listed
  // ONLY in the merged 本周 block; History receives only earlier
  // records. Same rule workoutsInRange applies everywhere else.
  const weekRange = currentWeekRange();
  const thisWeekIds = new Set(workoutsInRange(recent, weekRange.start, weekRange.end).map((workout) => workout.id));
  const earlierWorkouts = recent.filter((workout) => !thisWeekIds.has(workout.id));
  // The receipt's 查看本次记录: the record lives in 本周会话明细
  // (train tab) when it was completed this week, else in 历史
  // (history tab) — switch to the tab that holds it, then let the
  // shared focus mechanism open and scroll to the row.
  const openRecord = (id: number) => {
    setTab(thisWeekIds.has(id) ? "train" : "history");
    setHistoryFocus((prev) => ({ id, n: (prev?.n ?? 0) + 1 }));
  };

  return (
    <main className="home-shell">
      {receiptId != null ? (
        <CompletionReceipt
          workoutId={receiptId}
          onClose={onCloseReceipt}
          onViewRecord={openRecord}
        />
      ) : null}
      {/* Tab bar (2026-12-07): the four tabs replace the old stack
          of collapsed <details> sections. The selected tab is
          marked with aria-selected, a filled pill AND a text-weight
          change — never colour alone. Only the active tab's panel
          is mounted; each tab restores its own scroll position. */}
      <div className="start-tabs" role="tablist" aria-label="分页签">
        {START_TABS.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={`start-tab-${key}`}
            aria-selected={tab === key}
            aria-controls={`start-panel-${key}`}
            className={`start-tab${tab === key ? " is-active" : ""}`}
            onClick={() => setTab(key)}
          >
            {START_TAB_LABELS[key]}
          </button>
        ))}
      </div>
      {start.isPending ? <p className="mutation-saving" role="status">⟳ 正在开始并保存训练…</p> : null}
      {failedStart ? (
        <p className="error-banner" role="alert">
          ✕ 开始训练保存失败；你选的训练日和单位已保留，没有创建训练。
          <button type="button" className="plan-read-retry" onClick={() => start.mutate(failedStart)}>重试开始训练</button>
        </p>
      ) : null}
      {tab === "today" ? (
        <div role="tabpanel" id="start-panel-today" aria-labelledby="start-tab-today">
      <section className="start-hero">
        <div className="hero-copy">
          <p className="date-line">{new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date())}</p>
          <h1>今天练什么？</h1>
          <p>选一天，动作和组数已经排好。</p>
        </div>
        <div className="unit-switch" aria-label="重量单位">
          <button type="button" aria-pressed={unit === "lb"} onClick={() => { unitTouchedRef.current = true; setUnit("lb"); }}>lb</button>
          <button type="button" aria-pressed={unit === "kg"} onClick={() => { unitTouchedRef.current = true; setUnit("kg"); }}>kg</button>
        </div>
      </section>

      <ReadinessTipSection tip={readinessTip} sync={readinessSync} />

      {planPhase === "error_with_plan" ? (
        <p className="error-banner" role="alert">
          ✕ 读取失败：{plan.data?.read_error ?? "计划读取失败"}——已保留当前显示的计划与编辑草稿，没有清空；下面的「今天的计划」是上次读到的，未经本次核实。
          <button type="button" className="plan-read-retry" onClick={() => plan.refetch()}>重试读取</button>
        </p>
      ) : null}

      {/* W-TRAIN-FLOW-001: today's plan from the real getPlan
          schedule is the one primary path. A swim / rest day is
          shown as scheduled — no strength session is substituted.
          Other training days live on the 训练 tab and every review /
          analysis surface on the 历史 / 计划 tabs (2026-12-07 tab
          restructure; previously labelled <details> entries below). */}
      {planData?.schedule_mode === "rotation" && planData.rotation ? (
        <RotationTodayCard
          plan={planData}
          onStart={(routine) => start.mutate(routine)}
          starting={start.isPending}
          readFailed={planReadFailed}
        />
      ) : !planData ? (
        <section className="today-plan" aria-label="今天的计划">
          <p className="today-plan-kicker">今天的计划 · 轮转</p>
          <h2 className="today-plan-title">{planPhase === "loading" ? "正在读取计划…" : planPhase === "forbidden" ? "无权查看计划" : "计划还没读出来"}</h2>
          {planStateNote}
          {planPhase === "error" ? (
            <p className="today-plan-note">无法确认队列的下一节，不会随便推荐一个训练日；每日微练也还没显示。可以重试读取，或在「训练」页签里自己选。</p>
          ) : null}
        </section>
      ) : (() => {
        const todayIndex = todayScheduleIndex();
        const todayEntry = planData?.schedule.find((entry) => entry.day_index === todayIndex) ?? null;
        const todayRoutine = todayEntry && (ALL_ROUTINES as readonly string[]).includes(todayEntry.routine_code)
          ? (todayEntry.routine_code as Routine)
          : null;
        const todayPlanEntry = todayRoutine
          ? planData?.routines.find((entry) => entry.routine === todayRoutine)
          : undefined;
        const todayCountText = todayRoutine
          ? todayPlanEntry
            ? `${todayPlanEntry.exercises.length} 个动作 · ${todayPlanEntry.exercises.reduce((sum, exercise) => sum + exercise.sets, 0)} 组`
            : ROUTINE_META[todayRoutine].count
          : null;
        return (
          <section className="today-plan" aria-label="今天的计划">
            <p className="today-plan-kicker">今天的计划 · {SCHEDULE_DAY_LABELS[todayIndex] ?? ""}</p>
            {!planData ? (
              <>
                <h2 className="today-plan-title">计划还没读出来</h2>
                <p className="today-plan-note">无法确认今天的安排，不会随便推荐一个训练日。可以重试读取，或在「训练」页签的「换个训练」里自己选。</p>
                <button type="button" className="today-plan-retry" onClick={() => plan.refetch()}>重试读取计划</button>
              </>
            ) : todayRoutine ? (
              <>
                <h2 className="today-plan-title">{ROUTINE_META[todayRoutine].title}</h2>
                <p className="today-plan-note">
                  {todayCountText} · 先做 {warmupStepsFor(todayRoutine).length} 项准备热身（不计入正式组），然后一组一组跟着走，不用自己算。
                </p>
                {todayEntry?.note ? <p className="today-plan-note">{todayEntry.note}</p> : null}
                {planReadFailed ? <p className="today-plan-note">注：计划读取失败，以上是上次读到的排期，未经本次核实。</p> : null}
                <button
                  type="button"
                  className="today-plan-start"
                  onClick={() => start.mutate(todayRoutine)}
                  disabled={start.isPending}
                >
                  {start.isPending ? "⟳ 正在开始并保存训练…" : "按计划开始"}
                </button>
              </>
            ) : todayEntry ? (
              <>
                <h2 className="today-plan-title">{SCHEDULE_CODE_LABELS[todayEntry.routine_code] ?? todayEntry.routine_code}</h2>
                <p className="today-plan-note">今天按排期是{SCHEDULE_CODE_LABELS[todayEntry.routine_code] ?? todayEntry.routine_code}，没有力量训练安排，不用硬练。</p>
                {todayEntry.note ? <p className="today-plan-note">{todayEntry.note}</p> : null}
                {planReadFailed ? <p className="today-plan-note">注：计划读取失败，以上是上次读到的排期，未经本次核实。</p> : null}
              </>
            ) : (
              <>
                <h2 className="today-plan-title">今天没有排期</h2>
                <p className="today-plan-note">○ 暂无记录：当前计划里今天这一天确实没有安排，不是读取失败。可以在「训练」页签里自己选，或在「计划」页签的「编辑训练计划」里调整周安排。</p>
              </>
            )}
            <ProvenanceNote id="todaySchedule" />
          </section>
        );
      })()}


      {planData ? <DailyChecklist key={`daily-${planData.daily_date}`} plan={planData} /> : null}

      {planData ? <PlanConflicts plan={planData} /> : null}
        </div>
      ) : null}

      {tab === "train" ? (
        <div role="tabpanel" id="start-panel-train" aria-labelledby="start-tab-train">
          <div className="section-heading tab-panel-heading">
            <h2>换个训练</h2>
            <span>其他训练日 · 自己选</span>
          </div>
          {!planData ? planStateNote : null}
          {!planData && planPhase !== "forbidden" ? (
            <StateNote kind="partial">计划未读到时下面各训练日的动作数与星期是内置参考，未经本次核实；开始训练时仍按服务器已存计划排动作。</StateNote>
          ) : null}
          <section className="routine-selector" aria-label="选择训练日">
            {ALL_ROUTINES.map((routine, index) => {
              const meta = ROUTINE_META[routine];
              const planEntry: PlanRoutineEntry | undefined = planData?.routines.find((entry) => entry.routine === routine);
              const countText = planEntry
                ? `${planEntry.exercises.length} 个动作 · ${planEntry.exercises.reduce((sum, exercise) => sum + exercise.sets, 0)} 组`
                : meta.count;
              const scheduledDays = planData
                ? planData.schedule.filter((entry) => entry.routine_code === routine).map((entry) => SCHEDULE_DAY_LABELS[entry.day_index] ?? "")
                : [];
              const dayText = scheduledDays.length > 0 ? scheduledDays.join(" · ") : meta.day;
              return (
                <button key={routine} type="button" className={`routine-option routine-${routine}`} onClick={() => start.mutate(routine)} disabled={start.isPending}>
                  <span className="routine-number">0{index + 1}</span>
                  <span className={`routine-name${routine.startsWith("home") ? " routine-name-home" : ""}`}>{meta.label}</span>
                  <span className="routine-detail"><b>{dayText}</b>{countText}</span>
                  <span className="routine-arrow" aria-hidden="true">→</span>
                </button>
              );
            })}
          </section>
          <ProvenanceNote id="routineSelector" />
          <ThisWeekSection plan={planData} workouts={recent} weekSummaries={weekSummaries} focus={historyFocus} />
        </div>
      ) : null}

      {tab === "history" ? (
        <div role="tabpanel" id="start-panel-history" aria-labelledby="start-tab-history">
          <WeeklyReview workouts={recent} progressionAdvice={progressionAdvice} deloadAdvisory={deloadAdvisory} />
          <History workouts={earlierWorkouts} focus={historyFocus} />
          <ActionTrends trends={actionTrends} />
          <WeekFrequency data={weekFrequency} />
          <BodyTrendsSection measurements={bodyMeasurements} trends={bodyTrends} />
          <MuscleHeatmap data={muscleHeatmap} muscleMap={muscleMap} muscleMapVersion={muscleMapVersion} />
        </div>
      ) : null}

      {tab === "plan" ? (
        <div role="tabpanel" id="start-panel-plan" aria-labelledby="start-tab-plan">
          {!planData ? planStateNote : null}
          {planPhase === "error_with_plan" ? (
            <StateNote kind="error">
              训练计划这次重读失败；下面仍是上次读到的计划与编辑草稿，未经本次核实。
              <button type="button" className="plan-read-retry" onClick={() => plan.refetch()}>重试读取计划</button>
            </StateNote>
          ) : null}
          {planData ? <ScheduleModeSection plan={planData} /> : null}
          <PlanCoverage data={planData?.plan_coverage} />
          {planData ? (
            <PlanEditor
              key={JSON.stringify([planData.routines, planData.schedule, planData.daily_items])}
              plan={planData}
              savedNote={planSavedNote}
              setSavedNote={setPlanSavedNote}
            />
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

export function App() {
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({ recent_limit: 20 }),
    // L1.2: poll only while the server's persistent readiness sync
    // state says running; any other state stops the polling. The
    // interval is just a re-read cadence — completion is whatever
    // the stored state says, never an elapsed-time guess.
    refetchInterval: (query) =>
      query.state.data?.readiness_sync?.status === "running" ? 3000 : false,
  });
  // W4.3-D1: the completion receipt's target — the exact workoutId
  // this session's completeWorkout finished, held in memory only.
  // Refresh strategy (see CompletionReceipt): a page refresh drops
  // the receipt; it is never rebuilt from the most recent record.
  const [receiptId, setReceiptId] = useState<number | null>(null);
  // L2.3: saved confirmations for the two mutations whose success
  // swaps the whole screen (start / discard) live here, above both
  // screens, so the ✓ text survives the swap until dismissed.
  const [screenNotice, setScreenNotice] = useState<string | null>(null);
  const activeWorkoutId = dashboard.data?.active_workout?.id ?? null;
  useEffect(() => {
    // A (new) active workout supersedes any receipt: the start page
    // is no longer what is on screen.
    if (activeWorkoutId != null) setReceiptId(null);
  }, [activeWorkoutId]);
  useEffect(() => {
    // The receipt itself is the completion confirmation.
    if (receiptId != null) setScreenNotice(null);
  }, [receiptId]);

  const dashboardPhase = dashboardReadPhase({
    isPending: dashboard.isPending,
    isError: dashboard.isError,
    hasData: dashboard.data != null,
    forbidden: dashboard.data?.forbidden === true,
  });
  if (dashboardPhase === "loading") {
    return (
      <main className="loading-shell">
        <div className="loading-bar" />
        <p role="status">⟳ 加载中：正在打开训练表（进行中训练、历史记录与恢复提示）…还没读到，不代表没有记录。</p>
      </main>
    );
  }
  if (dashboardPhase === "error" || !dashboard.data) {
    return (
      <main className="loading-shell">
        <h1>✕ 读取失败</h1>
        <p>暂时打不开记录：训练记录这次没读出来，也没有上次的数据可显示。检查网络后再试一次；这不代表记录被删。</p>
        <button type="button" onClick={() => dashboard.refetch()}>重新加载</button>
      </main>
    );
  }

  if (dashboardPhase === "forbidden") {
    return (
      <main className="loading-shell">
        <h1>⊘ 无权限</h1>
        <p>无权访问此训练记录，此页面仅对所有者开放；没有显示任何训练数据。这不是读取失败，也不是记录为空。</p>
      </main>
    );
  }

  return (
    <div className="app-root">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {dashboard.isError ? (
        <p className="error-banner" role="alert">
          ✕ 读取失败：这次刷新训练记录失败；下面仍是上次成功读到的数据，未经本次核实，没有清空。
          <button type="button" className="plan-read-retry" onClick={() => dashboard.refetch()}>重试读取训练记录</button>
        </p>
      ) : null}
      {screenNotice ? (
        <p className="mutation-saved mutation-saved-screen" role="status">
          {screenNotice}
          <button type="button" className="plan-read-retry" onClick={() => setScreenNotice(null)}>关闭状态提示</button>
        </p>
      ) : null}
      {dashboard.data.active_workout ? (
        <ActiveWorkout
          workout={dashboard.data.active_workout}
          recent={dashboard.data.recent_workouts}
          weekSummaries={dashboard.data.week_summaries}
          progressionAdvice={dashboard.data.progression_advice}
          onCompleted={(workoutId) => setReceiptId(workoutId)}
          onDiscarded={() => setScreenNotice("✓ 已保存：这次训练已删除，没有进入历史记录。")}
        />
      ) : (
        <StartScreen
          recent={dashboard.data.recent_workouts}
          weekSummaries={dashboard.data.week_summaries}
          progressionAdvice={dashboard.data.progression_advice}
          deloadAdvisory={dashboard.data.deload_advisory}
          actionTrends={dashboard.data.action_trends}
          weekFrequency={dashboard.data.week_frequency}
          muscleHeatmap={dashboard.data.muscle_heatmap}
          muscleMap={dashboard.data.muscle_map}
          muscleMapVersion={dashboard.data.muscle_map_version}
          bodyMeasurements={dashboard.data.body_measurements}
          bodyTrends={dashboard.data.body_trends}
          readinessTip={dashboard.data.readiness_tip}
          readinessSync={dashboard.data.readiness_sync}
          receiptId={receiptId}
          onCloseReceipt={() => setReceiptId(null)}
          onStarted={() => setScreenNotice("✓ 已保存：训练已开始，动作和组数已排好。")}
        />
      )}
    </div>
  );
}
