import { useEffect, useMemo, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
Area,
AreaChart,
Bar,
BarChart,
CartesianGrid,
Line,
LineChart,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

// Mutations without a local onError use the SDK notice; keep that
// notice in the page's language instead of exposing an English SDK
// default. Local handlers below still show their more specific text.
setFailureNoticeText(() => "操作失败，请稍后再试；已填写的内容还在。");

type DashboardResponse = ApiResponse<typeof api, "getDashboard">;
type Snapshot = NonNullable<DashboardResponse["snapshot"]>;
type Readiness = NonNullable<DashboardResponse["readiness"]>;
type Daily = Snapshot["historyDaily"][number];
type StrengthWorkout = Snapshot["strengthTraining"]["workouts"][number];
type DataStatus = NonNullable<DashboardResponse["dataStatus"]>;
type SourceStatus = DataStatus["health"];
type RefreshState = SourceStatus["refresh"];
type UnifiedDay = DashboardResponse["unifiedTimeline"][number];
type StrengthTraining = NonNullable<DashboardResponse["strength"]>;
type ReadinessHistoryPoint = DashboardResponse["readinessHistory"][number];
type Acwr = DashboardResponse["acwr"];
type BehaviorImpact = DashboardResponse["behaviorImpact"];
type BehaviorImpactItem = BehaviorImpact["items"][number];
type SleepDebt = DashboardResponse["sleepDebt"];
type SleepTraining = DashboardResponse["sleepTraining"];
type SleepTrainingGroup = NonNullable<NonNullable<SleepTraining>["goodGroup"]>;
type MonthReview = DashboardResponse["monthReview"];
type MonthReviewMetric = NonNullable<MonthReview>["metrics"][number];
type TrendRanges = DashboardResponse["trendRanges"];
type TrendWindowData = NonNullable<TrendRanges>["windows"][number];
type TrendMetricKey = TrendWindowData["metrics"][number]["key"];
type BehaviorTag = BehaviorImpact["todayTags"][number];
type StatusModeData = DashboardResponse["statusMode"];
type ReadinessAdvice = NonNullable<DashboardResponse["readinessAdvice"]>;
type StatusPeriodView = StatusModeData["periods"][number];
type StatusMarkMap = Map<string, { mode: StatusPeriodView["mode"]; symbol: string }>;


// --- L2.3: saving / saved / error for every client mutation ---
// Presentation only: nothing below changes a formula, a stored
// value, a permission, or the durable refresh state machine. Every
// write the client starts shows three worded states — ◐ in flight,
// ✓ confirmed by the server, ⚠ failed with the reason — never
// colour alone. A business rejection (ok !== true, forbidden,
// accepted === false, a requested refresh source already in error)
// is an error here, never a success. The outcome lives in component
// state beside the control that started the write, so the refetch a
// success triggers cannot clear the confirmation before it is seen;
// a failure keeps the user's input/selection exactly as typed and
// carries a retry closure that resubmits the failed variables
// verbatim. Error wording is fixed Chinese or the server's own
// already-sanitised message — never a transport error object.
// Local-only state (tabs, folds, filters) never uses this: it is
// not saved and must not claim to be.
export type MutationPhase = "saving" | "saved" | "error";
export type MutationOutcome = { phase: "saved" | "error"; text: string; retry: (() => void) | null; retryLabel?: string };

export function mutationStatusSymbol(phase: MutationPhase): string {
  return phase === "saving" ? "◐" : phase === "saved" ? "✓" : "⚠";
}

export function mutationStatusLine(phase: MutationPhase, text: string): string {
  return `${mutationStatusSymbol(phase)} ${text}`;
}

// One adjudication for the { ok, message? } mutation family: only
// ok === true is saved; every other resolved value is an error that
// keeps its retry.
export function okMutationOutcome(result: { ok: boolean; message?: string }, savedText: string, errorText: string, retry: () => void): MutationOutcome {
  if (result.ok) return { phase: "saved", text: savedText, retry: null };
  return { phase: "error", text: result.message ? `${errorText}：${result.message}` : errorText, retry };
}

export function failedMutationOutcome(text: string, retry: () => void, retryLabel?: string): MutationOutcome {
  return { phase: "error", text, retry, retryLabel };
}

// A refresh START request, adjudicated without touching the durable
// per-source state machine (which stays the authority for running /
// final success / final error): forbidden, a refused request
// (accepted === false), or any requested source already in error
// is a failure with a retry — refreshHealthData reports
// accepted = health || strength, so one failed source must not hide
// behind the other source's acceptance. Otherwise the request was
// accepted (started or reused); the durable lines keep showing the
// sync itself.
export function refreshStartOutcome(
  result: { forbidden: boolean; accepted: boolean; message: string; refresh: { health: { status: string }; strength: { status: string } } },
  sources: ReadonlyArray<"health" | "strength">,
  retry: () => void,
): MutationOutcome {
  const sourceFailed = sources.some((source) => result.refresh[source].status === "error");
  if (result.forbidden || !result.accepted || sourceFailed) {
    return { phase: "error", text: `同步没有启动成功：${result.message}。页面保留上次成功数据。`, retry, retryLabel: "重试同步" };
  }
  return { phase: "saved", text: `同步请求已接受：${result.message}`, retry: null };
}

function MutationStatus({ pending, pendingText, outcome, retryLabel = "重试" }: {
  pending: boolean; pendingText: string; outcome: MutationOutcome | null; retryLabel?: string;
}) {
  if (pending) return <p className="mutation-status" role="status">{mutationStatusLine("saving", pendingText)}</p>;
  if (!outcome) return null;
  return (
    <p className={`mutation-status mutation-${outcome.phase}`} role={outcome.phase === "error" ? "alert" : "status"}>
      {mutationStatusLine(outcome.phase, outcome.text)}
      {outcome.phase === "error" && outcome.retry ? (
        <> <button type="button" className="mutation-retry-btn" aria-label={outcome.retryLabel ?? retryLabel} onClick={outcome.retry}>{outcome.retryLabel ?? retryLabel}</button></>
      ) : null}
    </p>
  );
}

// --- L2.4: one independent design per surface state ---
// Presentation only: nothing below changes a formula, a threshold, a
// stored value, a permission, or any sync/save state machine. The six
// states of plans.md L2.4 — 空态 / 加载 / 无权限 / 部分数据 / 错误 /
// stale — each carry their OWN symbol + Chinese label + specific
// detail, never colour alone and never one vague generic prompt;
// 筛选无符合项 is a seventh, separate design so a filtered-out list
// is never painted as "no data". Symbols already in use keep their
// meaning where they had one: ◐ is the in-flight mark of L2.3, ▲ is
// the existing freshness "已过期" mark (freshnessSymbol / the server's
// staleNote), ⚠ is the existing failure mark. Domain marks inside
// charts and controls （○ 缺失段， ✓/○ selection, band shapes) are not
// surface states and stay untouched; a surface state always shows
// its label in words next to the symbol, so the two never collide.
//   loading     names what is being read; it only renders while no
//               data exists yet, so no fake empty state can flash.
//   empty       says the read SUCCEEDED and there really is nothing.
//   filterEmpty names the filter and the unfiltered total.
//   forbidden   is its own state — never an empty state, never a
//               failure — and shows no restricted data at all.
//   partial     keeps the existing part on screen, names each missing
//               item and each conclusion that therefore cannot be
//               drawn; missing is never 0.
//   error       distinguishes "old data kept below" from "nothing to
//               show", and its retry is a read-only refetch — it
//               never starts a refresh/sync mutation.
//   stale       only ever restates the EXISTING server freshness
//               verdict (freshness === "stale", the ≤120 分钟 / ≤24
//               小时 thresholds in actions.ts) with the real snapshot
//               timestamp; surfaces without an existing threshold
//               (game settlement date, receipts) show the real time
//               only and gain no freshness conclusion here.
export type SurfaceStateKind = "loading" | "empty" | "filterEmpty" | "forbidden" | "partial" | "error" | "stale";

export const SURFACE_STATE_DESIGNS: Record<SurfaceStateKind, { symbol: string; label: string }> = {
  loading: { symbol: "◐", label: "加载中" },
  empty: { symbol: "○", label: "暂无数据" },
  filterEmpty: { symbol: "∅", label: "筛选无符合项" },
  forbidden: { symbol: "⊘", label: "无权限" },
  partial: { symbol: "◑", label: "部分数据" },
  error: { symbol: "⚠", label: "读取失败" },
  stale: { symbol: "▲", label: "数据已过期" },
};

export function surfaceStateLine(kind: SurfaceStateKind, detail: string): string {
  const design = SURFACE_STATE_DESIGNS[kind];
  return `${design.symbol} ${design.label}：${detail}`;
}

export function loadingStateLine(what: string): string {
  return surfaceStateLine("loading", `正在读取${what}…读到之前不显示空态，也不下任何结论。`);
}

// A true empty state is only reachable after a successful read, and
// says so: "nothing there" must never be confusable with "could not
// read it" or "still loading".
export function emptyStateLine(detail: string): string {
  return surfaceStateLine("empty", `读取成功，${detail}`);
}

export function filterEmptyStateLine(filterLabel: string, totalCount: number, totalLabel: string): string {
  return surfaceStateLine("filterEmpty", `当前筛选「${filterLabel}」没有符合项；未筛选时共有 ${totalCount} ${totalLabel}，这不是没有数据，换回「全部」即可看到。`);
}

export function forbiddenStateLine(what: string): string {
  return surfaceStateLine("forbidden", `${what}仅所有者可查看，当前访问身份无权查看；这里不显示任何受限数据。这不是没有数据，也不是读取失败。`);
}

// Partial data: the existing part stays on screen (the caller keeps
// rendering it), every missing item is named, every conclusion that
// cannot be drawn is named, and missing is never counted as 0.
export function partialStateLine(missing: string[], undecidable: string[], shown?: string): string {
  const head = shown ? `已有部分照常显示（${shown}）` : "已有部分照常显示";
  const tail = undecidable.length ? `；因此无法判断：${undecidable.join("、")}` : "";
  return surfaceStateLine("partial", `${head}；缺失：${missing.join("、")}${tail}。缺失不按 0 计。`);
}

// A read failure says which of the two situations the reader is in.
// The retry beside it is always the query's own read-only refetch.
export function readErrorStateLine(what: string, hasOldData: boolean): string {
  return surfaceStateLine("error", hasOldData
    ? `这次没能重新读到${what}；下面保留上次成功读到的数据，没有被改动。可以只读重试读取，不会触发同步。`
    : `暂时读不到${what}，也没有上次成功读到的数据可显示；已存数据没有被改动。可以只读重试读取，不会触发同步。`);
}

// Stale is never invented here: only the server's existing freshness
// verdict "stale" (snapshot version older than the 24-hour expected
// cycle, or an unparseable version time) produces this line, with the
// real snapshot timestamp attached. Any other freshness — and every
// surface with no existing threshold — returns null and shows its
// real time without a freshness conclusion.
export function staleStateLine(freshness: string, sourceLabel: string, updatedText: string | null, ageText: string | null): string | null {
  if (freshness !== "stale") return null;
  const when = updatedText ? `快照版本 ${updatedText}${ageText ? `（${ageText}）` : ""}` : "快照版本时刻不可解析";
  return surfaceStateLine("stale", `${sourceLabel}${when}，已超过 24 小时预期刷新周期；页面上仍是这份已存数据，不代表现在的状态。`);
}

// One adjudication for every query-backed surface (dashboard, game,
// rewards, next-reward goal), so the states cannot be merged back
// together at a call site: forbidden outranks everything (a refused
// read must not leak, and must not pose as empty or failed); loading
// only while nothing has been read yet (no fake empty flash); an
// error keeps any previously read data on screen; a surface with no
// data and no error is still loading, never empty.
export type ReadSurfaceState = "loading" | "forbidden" | "error-no-data" | "error-with-data" | "ready";

export function readSurfaceState(input: { isPending: boolean; isError: boolean; hasData: boolean; forbidden: boolean }): ReadSurfaceState {
  if (input.forbidden) return "forbidden";
  if (input.isError) return input.hasData ? "error-with-data" : "error-no-data";
  if (input.isPending || !input.hasData) return "loading";
  return "ready";
}

// The strength source's own verdict (getDashboard's existing
// strengthState: ok / missing / corrupt) decides the design where a
// panel has no training to show. A corrupt snapshot is a read
// failure of that source — never the empty state, even though the
// server's honest placeholder carries no workouts; missing and
// ok-but-no-workouts are true empties with different details. The
// snapshot's own note stays attached verbatim.
export function strengthSourceState(state: string, note: string): { kind: SurfaceStateKind; text: string } {
  if (state === "corrupt") {
    return { kind: "error", text: surfaceStateLine("error", `训练快照已损坏，暂时读不出来；这不是没有训练，健康数据不受影响、照常显示。${note}`) };
  }
  if (state === "missing") {
    return { kind: "empty", text: emptyStateLine(`确实还没有同步过训练记录。${note}`) };
  }
  return { kind: "empty", text: emptyStateLine(`已存训练快照里确实还没有训练。${note}`) };
}

// The muscle distribution's no-workouts branch reads the SAME source
// verdict: the server's corrupt placeholder carries no workouts, so
// "workouts.length === 0" alone can never say 读取成功，确实尚无记录 —
// a corrupt snapshot is a read failure of that source, not an absence
// of training. Only missing (never synced) and ok (snapshot read fine,
// really no sessions) are true empties, with different details.
export function muscleSourceState(state: string, note: string): { kind: SurfaceStateKind; text: string } {
  if (state === "corrupt") {
    return { kind: "error", text: surfaceStateLine("error", `训练快照已损坏，暂时读不出来，肌群分布无法显示；这不是没有训练，健康数据不受影响、照常显示。${note}`) };
  }
  if (state === "missing") {
    return { kind: "empty", text: emptyStateLine(`确实还没有同步过训练记录，肌群分布尚无可显示的训练。完成训练并同步后，这里会按肌群显示最近训练日期与近 7 天完成组数。${note}`) };
  }
  return { kind: "empty", text: emptyStateLine("已存快照里确实尚无力量训练记录。完成训练并同步后，这里会按肌群显示最近训练日期与近 7 天完成组数。") };
}

// Sleep regularity with no usable night: the sleep field's own
// coverage label (H0.2) decides. 当天没戴表 is the one label a
// COMPLETE sleep query produces, so only it may claim the true empty
// （读取成功，窗口里确实没有可用记录）. 还没同步完 / 来源不可用 /
// 覆盖未确认 cannot rule out records the sync never confirmed, so
// they are partial data: the window and night count stay on screen,
// the missing records and both undecidable standard deviations are
// named, and nothing is counted as 0.
export function sleepRegularityEmptyState(missingLabel: string | null): { kind: SurfaceStateKind; text: string } {
  if (missingLabel === "当天没戴表") {
    return { kind: "empty", text: emptyStateLine("本窗口确实没有可用睡眠记录（睡眠查询覆盖已确认完整，当天没戴表）；同步到睡眠记录后自动计算。") };
  }
  const label = missingLabel ?? "覆盖未确认";
  return { kind: "partial", text: partialStateLine([`本窗口可用睡眠记录（${label}，不能断定确实没有睡眠）`], ["睡眠中点标准差", "开始时刻（代理）标准差"], "窗口与有效晚数") };
}

function StateNotice({ kind, text, retry, retryLabel = "重试读取", retryAriaLabel }: {
  kind: SurfaceStateKind; text: string; retry?: () => void; retryLabel?: string; retryAriaLabel?: string;
}) {
  return (
    <div className={`state-notice state-${kind}`} role={kind === "error" ? "alert" : kind === "loading" ? "status" : undefined}>
      {text}
      {retry ? <> <button type="button" className="state-retry-btn" aria-label={retryAriaLabel ?? retryLabel} onClick={retry}>{retryLabel}</button></> : null}
    </div>
  );
}

// --- L2.1: provenance beside every conclusion / derived value ---
// Presentation only: nothing below computes a health verdict, changes
// a formula, or reads/writes data. Each spec restates the source,
// formula/assumptions and missing-data handling of code that already
// exists in this artifact (client derivations in this file, the pure
// server modules, server/src/actions.ts, or the sync prompts stored
// there). Where a value is produced by the sync task without a rule
// this artifact records (sleep quality, KPI status thresholds, the
// 7-day workout count), the spec says 未记录 instead of inventing one.
// 【原始值/原始记录】 is a value stored as synced or entered;
// 【派生值】 is deterministic arithmetic / counting over stored rows;
// 【推断值】 is a rule-based judgement, grade or suggestion;
// 【自设值】 is the owner's own declaration or price; 【游戏规则值】
// is a fixed game constant. Meaning is in these text labels, never
// in colour alone (the owner is colour-vision deficient).
export type ProvenanceSpec = {
    kind: string;
    values: string;
    source: string;
    formula: string;
    missing: string;
};

const HEALTH_SNAPSHOT_SOURCE =
  "Apple 健康快照（本 app 同步任务按 America/Los_Angeles 日历查询：最近 30 个完整日的每日指标、同窗运动、近 40 天睡眠会话，存下时服务端归一化为每日明细 ≤35 行、主睡眠 ≤35 晚、运动 ≤100 次；当天未完整日只作今晨参考，不进完整日序列）";
const STRENGTH_SNAPSHOT_SOURCE =
  "「训练记录」快照（同步任务读该 app 的 getDashboard，recent_limit 20：进行中场次加最近已完成场次，服务端归一化后场次 ≤20、周汇总 ≤8 周；只有本周与上周可能带整周覆盖确认）";
const READINESS_FORMULA =
  "准备度（server/src/actions.ts calculateReadiness）：六组件各算 z 后加权，总分 = 钳制到 0–10 的 5 + 2×（可用组件 z×权重之和 ÷ 可用权重）。权重 HRV 32.5（先取 ln）、静息心率 25、昨晚睡眠 10、7 天睡眠银行 10、训练负荷 15、呼吸频率 5（合计 97.5）。基线为被评分日/晚之前最多 28 个日历日、状态期已剔除、每项至少 14 个有效日/晚：中心取中位数，尺度取 max(1.4826×MAD, 固定下限 ln HRV 0.05/静息 1 bpm/睡眠 0.25 小时/就寝 15 分/运动 5 分/呼吸 0.5)，z 钳制 ±2.5；静息心率方向校正（越低越好），呼吸只在升高时扣分（z ≤ 0），训练负荷只在近 7 天运动分钟（至少 5 天有值）超过日中位数×7 时扣分，睡眠银行 = 近 7 个已记录夜晚逐晚（个人需求中位数 − 当晚）之和取 max(0,·)、只扣分。昨晚睡眠复合 = 时长 50%（50+20z 钳制 0–100）+ 就寝规律 30%（100 − |就寝 − 中位数|÷1.8）+ 中断 20%（有醒来次数时 100−18×次数，否则用效率），三项齐全才成立，z =（复合−50）÷20。门槛：至少 2 项信号、可用权重 ≥60%、HRV/静息至少一项有效，否则无分数。修正：HRV 与静息 z 均 < −0.5 降一档、睡眠债 > 3 小时再降一档、今晨无睡眠封顶 7.9、主观晨检低于分数时取晨检值。分档 <2 恢复、<5 量力而行、<8 准备就绪、其余全力以赴。置信度：高需可用权重 ≥85%+双核心+今晨睡眠，中需 ≥60%+至少一核心；缺睡眠/单核心/纳入字段覆盖不全或未确认/数据超 24 小时封顶中，超 48 小时或年龄未知为低。雷达每维 = 对应组件分（5+2z）的均值，无可用组件为缺口。";
const WEEK_REVIEW_FORMULA =
  "周复盘（本文件 weekReview）：复盘窗 = 数据日期往前滚动 7 天，对照窗 = 再往前 7 天，基线窗 = 复盘窗之前 28 天；状态期日期全部剔除，同日记录冲突的字段按缺失。睡眠/HRV/静息心率/呼吸频率/步数/运动分钟取窗内有效日均值（缺日不按 0），基线至少 5 个有效日才成立。洞察门槛：两侧有效日均 ≥5、均值差达到实用阈值（睡眠 0.5 小时、HRV 对照均值 10%、静息 3 bpm、呼吸 1 次/分、步数 20%、运动分钟 30%）、复盘窗至少 3 天单独达到同向阈值、且两侧留一单日检查后差异仍达阈值不翻向；每指标取 |差|÷阈值较大的一侧，至多 3 条。置信度较高需两侧满覆盖且来源覆盖已确认完整，否则中等。可能解释与下周动作是按指标×方向写死的固定文案，不是因果推断；下周重点 = 第一条洞察的动作，无洞察时为固定兜底句，来源覆盖不完整时整批不生成洞察。HealthKit 运动次数只在覆盖已确认完整且窗口被运动记录自身证明覆盖全程（列表非空、未达 100 条上限、最早记录不晚于窗首）时才作总量；力量次数为快照内场次日期计数，两来源永不合并。";
const GAME_XP_FORMULA =
  "游戏规则 v2（server/src/actions.ts）：基础经验——步数每满 1000 步 1 XP、单日封顶 20；主睡眠 ≥7 小时 10 XP，不足按 floor(小时÷7×10)；力量每完成一场 10 XP（同日多场相加）；单日步数 ≥8000 另记主任务 10 XP。领域加成 = 属性（每点 +2%、属性部分封顶 +50%）+ 已装备同领域装备百分比，实得 = floor(基础×(1+加成%))；金币增发 = floor(实得 XP×(1+金币装备%))。每日任务固定 +15 XP/+40 金币不吃加成、每任务每日至多一笔。等级 = floor(总 XP÷100)+1，每升一级 3 点属性点；总 XP = 账本 XP 之和，余额按账本金币和与水位对账（最初按当时累计 XP 一次性折算）。步数/睡眠字段覆盖未完整时只预览不入账；同规则版本下更新的快照可按差额修订已入账行，旧版本行不重算、行不删除。";

export const PROVENANCE_SPECS: Record<string, ProvenanceSpec> = {
  heroSource: {
    kind: "派生值",
    values: "【原始记录】数据日期、两源快照版本时刻与刷新台账状态；【派生值】新鲜度词、覆盖缺口行与右侧按钮去向。",
    source: "健康与训练两份已存快照 + 服务端逐源持久刷新状态（refresh_state）与快照内逐字段覆盖（步数/静息心率/HRV/睡眠/呼吸频率/运动）。",
    formula: "新鲜度按快照版本（同步任务开始读源的时刻）距现在算：≤120 分钟新鲜、≤24 小时今天更新、其余或时刻不可解析为已过期，无快照为还没有；超过 24 小时预期刷新周期另标 stale。覆盖行只列逐字段状态为 partial（还没同步完）或 unavailable（来源不可用）的字段；旧快照无逐字段状态时只说逐字段未确认。按钮：无准备度或健康缺失/过期→重新同步健康，否则训练缺失/过期→同步训练，否则查看数据状态。刷新任务 10 分钟未回传记超时可重试；训练源在打开页面时距上次尝试 ≥2 分钟会自动尝试一次。",
    missing: "手表/手机上游何时采集本页无时钟可查（未记录），不声称上游耗时；无刷新行表示该源在本表存在后未尝试过，历史快照不回填尝试/成功时刻。",
  },
  heroScores: {
    kind: "推断值",
    values: "【推断值】恢复/睡眠/负荷三环、今日结论与下周重点预告；【原始值】环下睡眠时长与起止、运动分钟/活动能量/步数事实；【派生值】TRIMP 原值。",
    source: `${HEALTH_SNAPSHOT_SOURCE}；恢复与睡眠环读服务端准备度结果，下周重点读本文件 weekReview 的同一结果。`,
    formula: `恢复环 = round(准备度分数×10)%，≥67 恢复良好、≥34 恢复一般、其余需要恢复。睡眠环 = 准备度雷达睡眠维（昨晚睡眠与睡眠银行组件分均值）×10 取整，同阈值分档；无准备度时退回实际睡眠 ÷ 已存睡眠历史全部夜晚均值×100（钳制 0–100，历史 <8 晚不评分），今晨无主睡眠一律不评分、只报最近一晚日期。负荷 = 数据日期当天 HealthKit 运动的 Banister TRIMP 之和：单次 = 时长（分）×ΔHR×0.64·e^(1.92ΔHR)，ΔHR =（平均心率−当日静息心率）÷（最高心率−静息心率）钳制 0–1，最高心率取已存每日明细 hrMax 的最大值（不是固定 30 天窗外的值）；0–21 分 = 21×(1−e^(−TRIMP/150)) 取一位小数，<10 轻、<14 中等、<18 高、其余全力以赴。今日结论直接用准备度状态与摘要（状态期改用状态说明）；下周重点预告只摘周复盘重点句与窗口。${READINESS_FORMULA}`,
    missing: "运动缺时长或平均心率不计入 TRIMP 并在环下计数；静息心率缺失、最高心率未同步或不高于静息时不算负荷分，改显当日活动事实（缺项写未记录，不按 0）。非运动日常活动不进 TRIMP。Whoop/Garmin 原始公式未公开，此分不冒充官方分数。",
  },
  weekLoad: {
    kind: "推断值",
    values: "【推断值】本周负荷 vs 恢复判定；【派生值】次数/时长/容量与较上周百分比；【原始记录】readiness 存档分（存档当时算出的分数）。",
    source: "健康快照每日明细与 HealthKit 运动 + 训练快照已完成场次与周汇总 + 服务端准备度 + readiness 评分存档表。",
    formula: "本周 = 数据日期所在周周一至数据日期，上周同期 = 同跨度前移 7 天。次数 = 已完成力量场次 + HealthKit 运动（不跨源去重）；时长两侧任一场缺时长即整侧不完整；容量 = 已完成场次 totalVolume 按 1 lb = 0.45359237 kg 换到显示单位求和；百分比 =（本周−上周）÷上周×100，仅两窗完整且上周 >0 时算。完整性门禁：两窗每日行齐全不重复、运动分钟不缺、力量周汇总存在且整周覆盖已确认、无未测已完成组、列表次数与整周汇总一致、同日两处力量记录归属未确认即降级、来源覆盖不完整且缺口不可定位也降级。判定顺序：不完整→数据不足；无准备度分→先不下结论；准备度 <2、或 HRV z ≤−1 且静息 z ≤−0.5、或睡眠债 ≥5 小时、或时长 +40% 且恢复转弱→该歇了；时长 +20%、HRV z ≤−0.5 或睡眠债 ≥3 小时→负荷偏高；置信度低→先不下结论；其余状态稳定。readiness 近 7 天只读存档（准备度日期往前 7 天），存档只在准备度日期等于洛杉矶今天且不在状态期时于打开看板写入、旧日期不回补。",
    missing: "任一门禁不过只报已知事实与未比较原因，不给百分比与判定；无存档日期显示缺口，不复制今日值；状态期日期不显示分数。",
  },
  readiness: {
    kind: "推断值",
    values: "【推断值】分数、等级、置信度、雷达与修正；【原始值】组件详情里的测量值；【派生值】基线、z 与贡献；【自设值】主观晨检与行为标签。",
    source: `${HEALTH_SNAPSHOT_SOURCE}；HRV/静息/呼吸为上一完整日测量，今晨参考平均心率不进评分；晨检为本人在本 app 保存的行。`,
    formula: READINESS_FORMULA,
    missing: "组件缺值、基线有效日不足 14、睡眠三项不全或近 7 晚不满 7 晚时该组件不纳入并逐项写明；低于门槛只显示数据不足与未满足项。腕温未纳入（本 app 未存该字段）。状态期内整卡只显示状态说明。",
  },
  readinessAdvice: {
    kind: "推断值",
    values: "【推断值】建议档与一句建议；【派生值】触发依据里引用的分数、置信度与组件分。",
    source: "服务端已算出的准备度结果（server/src/readiness-advice.ts 纯映射，不重算分数、不读训练记录）。",
    formula: "只按准备度状态映射：准备就绪/全力以赴→正常计划（第 3 档）、量力而行→降强度（第 2 档）、恢复→恢复日（第 1 档）、数据不足→数据不足（第 0 档）；分数本身不重新分档。依据列状态、分数、置信度与信号数、全部保守修正，正常计划列分数最高的至多 2 个组件、降强度/恢复日列最低的至多 2 个，缺失信号逐项点名。建议句为每档写死的一句，无重量/组数/次数处方。",
    missing: "状态期内不产生建议卡；无准备度结果时无卡。建议不写入训练记录，平台无应用间深链（不编造链接）。",
  },
  statusMode: {
    kind: "自设值",
    values: "【自设值】生病/受伤/旅行期间与起止日期；【派生值】当前生效标记与各处日期标记。",
    source: "本人在本 app 保存的状态期表（server/src/status-mode.ts 派生全部效果，不存健康值）。",
    formula: "日期含起止两端（洛杉矶日历）；某日命中多段时取按开始日期、再按 id 排序的第一段。效果：准备度日期在期内则分数/组件/雷达全部置空只留状态说明，状态日期不进准备度/趋势/周与月复盘基线、结论按缺口、图表打符号+状态名标记；不判恢复进度、不改任何原始记录。",
    missing: "未设置即无状态期，行为与加此功能前一致；期间之外的身体状态本 app 不推断（未知）。",
  },
  kpi: {
    kind: "原始值",
    values: "【原始值】步数/距离/静息心率/HRV/今晨 HRV 与平均心率；【派生值】基线与常见范围、睡眠小时；【推断值】正常/偏低/偏高芯片。",
    source: `${HEALTH_SNAPSHOT_SOURCE}；主卡为数据日期（最近完整日），今晨参考为当天未完整日的单独查询。`,
    formula: "同步契约写明：步数基线 = 之前 14 个有步数完整日的均值、常见范围 = 均值 ± 标准差（下限钳制 0，不足 14 天三项全空）；静息心率/HRV 基线与范围 = 之前 14 个完整日的均值与均值 ± 标准差（契约未写不足时的处理，且这两项基线在结构上不可为空，样本不足时同步任务如何填未记录）。睡眠小时 = 本页 actualSleepHours：核心+深睡+REM 中有值者之和（>0 时），否则用服务端存的主睡眠时长。睡眠芯片由服务端按实际睡眠 <5.5 小时偏低、>9 小时偏高、其余正常（无已存会话时沿用同步任务给的状态）。步数芯片在本页先判：无值→数据缺失，基线/范围不全→基线不足，其余用同步任务给的状态。",
    missing: "步数/静息/HRV 的正常/偏低/偏高阈值本 app 未记录——同步契约只限定取值集合、未给判定规则，芯片是同步任务带回的结论，不要当本 app 公式。缺值显示 — 并按该字段自己的覆盖状态标注还没同步完/当天没戴表/来源不可用/覆盖未确认。",
  },
  strengthPanel: {
    kind: "派生值",
    values: "【原始记录】最近一次日期/类型/组数；【派生值】总训练量、本周负荷与对比上周百分比。",
    source: STRENGTH_SNAPSHOT_SOURCE,
    formula: "最近一次 = 快照场次按开始时刻倒序第一条（进行中也算）；单场总训练量由同步契约算：已完成且重量次数双全的组逐组重量×次数之和，时长 = 完成时刻（进行中用同步时刻）减开始时刻。本周/上周取周汇总数组最后两条（周一为周首、容量已换到显示单位，1 lb = 0.45359237 kg）；对比百分比 = round((本周−上周)÷上周×100)，仅两周都整周覆盖已确认、有组数计数且未测已完成组为 0 时算，上周为 0 时显示 —。",
    missing: "周汇总只有本周与上周可能带整周确认；有未测组标不完整、覆盖未确认标未确认并写无法比较。快照场次至多 20 条，样本外场次不在本 app（未知）。",
  },
  sevenDayFacts: {
    kind: "原始值",
    values: "【原始值】逐日运动分钟/步数/HRV/静息心率；【派生值】覆盖天数与游泳小计；【自设值】状态期标记。",
    source: "健康快照每日明细与 HealthKit 运动；窗口为数据日期结尾的 7 个洛杉矶日历日。",
    formula: "逐日值原样取每日明细对应字段，不插值不补 0（真 0 算有值）；同日多行值不一致（含值对空）标冲突/不可用；覆盖 = 有可用值的天数。边界检查：数据日期无每日行、等于洛杉矶今天（未结束）或在未来时整条只作未完整呈现。游泳距离取当日每日明细 swimMeters（>0 时），时长为当日游泳场次已知时长之和取整，未知场次另行计数。覆盖警告只读所选指标自己的逐字段状态；运动分钟不在六字段契约内，不下覆盖结论。",
    missing: "每日行没有逐日来源时刻（未记录），详情只给快照级更新时刻；缺口如实标注。",
  },
  sleepRegularity: {
    kind: "派生值",
    values: "【原始记录】每晚起止时刻；【派生值】中点与开始时刻的圆周标准差和平均时刻（参考指标，无等级）。",
    source: "健康快照睡眠历史，按醒来日期取数据日期结尾的 14 个日历日，每日只取主睡眠（在床最长、并列取开始较早者）。",
    formula: "时刻分钟 m 换角度 θ = m÷1440×2π，R = 单位向量均值长度，圆周标准差 = √(−2 ln R)×1440÷2π 分钟，平均时刻为均值向量方向；中点 = 开始 + 时长÷2（跨午夜按圆周）。开始时刻（代理）是记录开始时刻，不是测得的入睡时刻。有效 <7 晚不给标准差，7–13 晚标 partial 并写原因；R 近 0 时该项为空并说明。",
    missing: "缺晚不补、不向窗口外借数；起止不可解析或时长为 0 的行不算可用晚。不计入恢复分数或任何评分。",
  },
  sleepPanel: {
    kind: "原始值",
    values: "【原始记录】入睡/起床、分期、清醒分钟、醒来次数；【派生值】实际睡眠小时与效率；【推断值】状态芯片；质量为同步任务带回值。",
    source: "健康快照主睡眠：优先准备度当晨结束的会话，无则最近更早一晚并标真实日期；同日多条取在床最长者。",
    formula: "本页实际睡眠 = 核心+深睡+REM 中有值者之和（>0 时），否则服务端存的时长（服务端口径：三阶段齐全才严格求和，不全沿用同步任务给的总时长）。效率由服务端重算 = 实际睡眠 ÷ 在床时长（起止时钟差，跨午夜加 24 小时）×100，钳制 0–100，时钟不可解析为空，上游效率不沿用。状态：实际睡眠 <5.5 小时偏低、>9 小时偏高、其余正常（无已存会话时沿用同步任务状态）。分期条宽度按各段占实际睡眠+清醒的比例。",
    missing: "质量（0–100）的计算公式本 app 未记录——同步契约未定义，是同步任务带回的值。分期不全时不画分期条；醒来次数/效率缺失显示 —。",
  },
  todayWorkouts: {
    kind: "原始记录",
    values: "【原始记录】最近运动的日期/类型/距离/时长/平均心率/消耗；【派生值】近 7 天游泳小计与游泳次数；近 7 天运动次数与说明为同步任务带回值。",
    source: "健康快照 HealthKit 运动（≤100 次、只到数据日期）与快照 workouts 汇总字段。",
    formula: "最近 5 次 = 已存运动按日期倒序（同日按 id）取前 5。近 7 天游泳 = 数据日期结尾 7 个日历日内类型含 swim 的场次计数，距离只加已知距离并另报未知场次。「近30天游泳」实际是已存运动列表里游泳场次总数（同步查询窗为最近 30 个完整日、列表上限 100 条，本页不再按日期过滤）。",
    missing: "近 7 天运动次数与说明句的窗口和计数规则本 app 未记录——同步契约只要求说明只指 Apple Watch 运动，未定义 count7d。场次缺距离/时长/心率/消耗显示 —，不按 0。",
  },
  dataStatus: {
    kind: "派生值",
    values: "【原始记录】两源数据日期、最后成功/本次尝试/快照版本时刻、同步台账；【派生值】新鲜度、总体结论与一键体检逐项判定。",
    source: "两份已存快照、逐源持久刷新状态与同步台账表（最近 8 条）。",
    formula: "新鲜度：快照版本距现在 ≤120 分钟新鲜、≤24 小时今天更新、其余已过期，无快照还没有；超 24 小时预期周期另标 stale。总体：任一源刷新运行中/出错先报逐源状态，两边无数据→还没有数据，一边无→有一边还没有，一边过期→超周期，一边今天更新→数据在今天更新过，其余两边新鲜。刷新状态 idle/running/success/error 为服务端持久状态，任务 10 分钟未回传记超时，晚到旧回传不覆盖新数据。一键体检逐项查：健康/训练新鲜度（新鲜或今天更新为过）、最近一次力量训练存在、最近 8 条台账无失败、统一时间线非空；结论按损坏/单边/全过/有待留意拼句，并往台账记一条体检事件。训练数据日期 = 快照场次最晚日期。",
    missing: "无刷新行显示未记录，不回填历史尝试；台账只留最近 8 条展示、条目数不记录（恒不展示）；上游采集时刻未记录。任务号只显前 8 位。",
  },
  unifiedTimeline: {
    kind: "派生值",
    values: "【原始值】逐日步数/静息/HRV；【派生值】睡眠小时、力量次数与容量、运动分组时长与两边都有/只有一边徽章。",
    source: "服务端把健康快照每日明细、睡眠、HealthKit 运动与训练快照场次按日期合并，倒序至多 14 天（数据状态区显前 7 天）。",
    formula: "睡眠小时 = 当日主睡眠实际睡眠（三阶段齐全求和、否则存的总时长）取一位小数；力量次数含进行中场次，容量为各场 totalVolume 换到显示单位求和（1 lb = 0.45359237 kg）；HealthKit 按类型分组计数，时长只加有记录者（全缺为空），游泳米数只加已知距离。徽章只看当日两边是否各有任一记录。",
    missing: "只有有记录的日期进时间线，缺日不占行；两源同日力量是否同一场无跨源 id 可证（未知），不去重也不合并成一个总数。快照上限外的日期不在内。",
  },
  trends: {
    kind: "派生值",
    values: "【原始值】逐日步数/静息/HRV 与 readiness 存档分；【派生值】睡眠小时、基线、缺失段/训练日/偏离标记。",
    source: "服务端 trend-ranges：健康快照每日明细与主睡眠、readiness 存档、训练快照已完成场次日期与 HealthKit 运动日期；7/30 天窗都以数据日期结尾。",
    formula: "基线锚在窗口末日（含末日）：HRV/静息/步数取末日往前 28 个日历日内有效日中位数（≥14 天），睡眠取末日及之前最近 ≤14 个已记录夜晚均值（≥8 晚）；状态期与未完整日剔除，HRV 为 0 或同日冲突按缺失。偏离标记阈值：HRV ±10% 基线、静息 ±3 bpm、睡眠 ±30 分钟、步数 ±20% 基线，达到才标偏高/偏低，状态日不标偏离。缺失段 = 已观察跨度内四指标全无有效值且非状态期的连续日；训练日 = 当日有已完成力量和/或 HealthKit 运动。柱高按窗内最大值（含基线）线性缩放，缺失柱为固定矮柱。服务端趋势缺席时退回快照自带 7 天 trends 与 KPI 基线（口径见关键指标说明，状态阈值未记录）。",
    missing: "历史不足只显已有天数并标仅 X 天数据；readiness 无存档或存档为数据不足即缺口，不回补；缺失不按 0。",
  },
  strengthTrend: {
    kind: "派生值",
    values: "【派生值】每周力量容量柱。",
    source: STRENGTH_SNAPSHOT_SOURCE,
    formula: "直接画快照周汇总（至多最近 8 个周一为首的自然周、中间零量周保留）：同步契约中本周/上周若有整周汇总则用来源全量 volume_lb 与 volume_kg 换到显示单位相加（1 lb = 0.45359237 kg），其余周由同步任务按已完成且重量次数双全的组汇总；本页不重算。单场容量 = 已完成双全组逐组重量×次数。",
    missing: "更早周是否整周完整本 app 未记录（只有本周/上周可能带覆盖确认，本图不逐柱标注）；未测组不进容量；8 周之前不在快照内。",
  },
  acwr: {
    kind: "推断值",
    values: "【派生值】急性/慢性日均与比值；【推断值】不足/适宜/偏高/过高分档。",
    source: "训练快照已完成场次（≤20 条），锚在数据日期（无健康快照时锚最近已完成场次日期）；历史起点取周汇总最早周首，无则最早场次日期。",
    formula: "急性窗 7 天、慢性窗 28 天（都含锚日，慢性含急性）；日均 = 窗内总量 ÷ 实际观察天数（历史起点晚于窗首时按已有天数），ACWR = 急性日均 ÷ 慢性日均，训练量与时长分开算。训练量为场次 totalVolume 换单位求和（1 lb = 0.45359237 kg）。分档借 Garmin 公开口径：<0.8 不足、0.8–1.3 适宜、>1.3–1.5 偏高、>1.5 过高（按取整后比值判）。",
    missing: "窗内任一场缺时长则时长 ACWR 不算（不按 0）；慢性日均 0 或无已完成记录不给比值。场次样本至多 20 条，窗内样本外场次本 app 不知道（未知）；不是 Garmin 官方分数。",
  },
  sleepDebt: {
    kind: "推断值",
    values: "【派生值】基线与累计睡眠债；【推断值】有债/盈余/持平、今晚建议睡眠与就寝时间。",
    source: "健康快照主睡眠（每日在床最长者，实际睡眠三阶段齐全求和、否则存的总时长），锚在准备度日期。",
    formula: "基线 = 锚日及之前最近 ≤14 个已记录夜晚的均值（按记录夜晚数取、不是 14 个日历日，含今晨一晚；与准备度的 28 天中位数基线不是同一口径），<8 晚不算。睡眠债 = 锚日结尾 14 个日历日内有记录夜晚逐晚（基线−当晚）之和，可为负；>0.5 小时有睡眠债、<−0.5 睡眠盈余、其余基本持平。今晚建议 = 基线 + min(1.5, max(0, 债)×25%)；建议就寝 = 常用起床（基线夜晚起床时刻中位数，无样本用默认 07:00 并注明）− 今晚建议。",
    missing: "窗口缺晚逐日点名、不计入债、不按 0、不用更早记录补；状态期夜晚本面板不剔除（代码未传状态期）。作息参考，不是医疗建议。",
  },
  behaviorImpact: {
    kind: "派生值",
    values: "【自设值】晨检行为标签；【原始值】次日 HRV 与准备度存档分；【派生值】均值、平均差与样本计数（仅相关）。",
    source: "本 app 全部晨检行 + 健康快照每日明细 HRV（≤35 行）+ readiness 存档全部行。",
    formula: "每种标签：有标签日取次日（+1 天）HRV/准备度均值，基线为其余晨检日（未贴该标签，含贴了别的标签的日子）的次日均值，差 = 有标签均值 − 基线均值。有标签日 <5 天只显样本不足不给差值；次日缺失配对剔除并计数。",
    missing: "无晨检的日期不进任何一侧；HRV 只在快照 35 行内可查，更早晨检的次日 HRV按缺失剔除。未控制其他因素，不能读作因果。",
  },
  sleepTraining: {
    kind: "派生值",
    values: "【原始记录】已完成力量场次与主睡眠；【派生值】分组均值与平均差（观察性相关）。",
    source: "训练快照已完成场次（≤20 条）+ 健康快照主睡眠 + readiness 存档。",
    formula: "配对 = 一场已完成训练 + 以训练日为醒来日的主睡眠；基线 = 最近 ≤14 个已记录夜晚均值（≥8 晚），前一晚 ≥基线为睡得好组、低于为睡得差组。容量为场次 totalVolume 换单位（1 lb = 0.45359237 kg），差 = 好组均值 − 差组均值（容量/时长/当日准备度分别算）。有效配对 <6 次只显样本不足，不渲染差值。",
    missing: "缺前一晚睡眠的场次不配对并计数；缺时长/无准备度存档的配对只退出该项均值。样本小、未控制其他因素，不改训练计划。",
  },
  monthReview: {
    kind: "派生值",
    values: "【原始值】月内逐日值；【派生值】月均值、长期基线、偏移与方向词。",
    source: "健康快照每日明细（≤35 行）与主睡眠（≤35 晚），锚在准备度日期，回顾上一个完整自然月。",
    formula: "月均值 = 月内有效日均值（完整日、非状态期、非未完整日；各指标独立计数）。基线锚在回顾月末（含月末）：HRV/静息/步数取月末往前 28 个日历日有效日中位数（≥14 天），睡眠取月末及之前最近 ≤14 个已记录夜晚均值（≥8 晚），状态期剔除。偏移 = 月均值 − 基线；方向阈值 HRV ±10%、静息 ±3 bpm、睡眠 ±30 分钟、步数 ±20%，达到标偏高/偏低、未达到标与基线接近。基线不足或月有效日 <7 天标无法判断。",
    missing: "快照只存 ≤35 行每日明细与 ≤35 晚睡眠，回顾月较早日期常已滚出、按缺失逐日列出（不按 0）；基线窗与回顾月重叠是代码口径本身。单月噪声大，不下趋势结论。",
  },
  dailyCharts: {
    kind: "原始值",
    values: "【原始值】步数/活动能量/运动分钟/静息心率/HRV/游泳米数/体重逐日点。",
    source: "健康快照每日明细最近 30 行，再按所选 7/30 天趋势窗过滤（无服务端趋势时不过滤）。",
    formula: "不做聚合与平滑计算：点为存的原值，折线在缺失处断开（connectNulls 关闭）；步数与活动图用 monotone 曲线连接、静息/HRV/体重用直线段，曲线形状是绘图插值不是测量。轴域：量类从 0 起，静息数据极值 ±3、HRV ±5、体重 ±0.5。",
    missing: "缺失保留为空白不按 0；没有每日行的日期不占横轴位置（横轴是已有行序列，不是等距日历）。体重为同步带回的当日 body_mass_average，称重时刻未记录。",
  },
  seasonSwim: {
    kind: "派生值",
    values: "【原始记录】距离/时长/总划数/心率/热量/逐趟用时划数；【派生值】配速、单趟划数、个人最佳、30 天差值与后半程衰减。",
    source: "健康快照已存运动中类型含 swim 的场次（列表 ≤100 条、只到数据日期）及其 swimDetail（同步时只保留 lap 段、剔除重叠的 segment 聚合段）。",
    formula: "配速 = 场次时长 ÷ 距离 ×100（分/100米，用场次总量不用逐趟和）；单趟划数 = 总划数 ÷ 趟数（趟数先用记录值、无则逐趟条数；池长无记录时按距离÷趟数推）。个人最佳 = 已存场次内最快配速/最长距离/最低单趟划数，并列取更早一场。最近 vs 均值：最近一场日期结尾 30 个日历日内场次（含最近一场）各指标已知值均值，差 = 最近 − 均值，持平阈值配速 0.005、划数 0.05、距离 0.5 米。衰减：前半程取前 floor(n/2) 趟、奇数中间趟归后半程，衰减% =（后半均值−前半均值）÷前半均值×100，|%|≤0.05 读基本持平；<2 趟不算。趋势图逐场一点，缺失断开。",
    missing: "快照上限外的游泳不在内，个人最佳只是已存样本内最佳；缺距离/时长/划数显示 —，逐趟未同步不由总数推算；靠墙休息不属任何一趟。",
  },
  swimStroke: {
    kind: "推断值",
    values: "【推断值】自由泳/蛙泳归属与分组距离、占比、配速；【原始记录】逐趟用时/划数/心率。",
    source: "已存游泳场次的逐趟段；Apple Health 无原生泳姿标签，阈值按本人数据两簇定标。",
    formula: "逐趟分类：用时 ≤38 秒自由泳、≥45 秒蛙泳；38–45 秒看划数（≤17 自由泳、>17 蛙泳），无划数按 41.5 秒分；无用时只看划数，两者都缺为未分类。分组距离 = 趟数 × 该场池长（池长未知按 25 米假设），占比只对已分类距离；分组配速 = 平均趟用时 ÷ 有效池长 ×100÷60，划数/心率均值只对有该值的趟。",
    missing: "泳姿是推测不是记录事实，阈值换池长或状态变化会误判（本 app 不校验）；未分类趟数另行报出。",
  },
  weekReview: {
    kind: "推断值",
    values: "【派生值】三窗均值/次数/差值；【推断值】洞察、置信度与下周重点；【自设值】有帮助/不适用反馈；【原始记录】上次已反馈重点的存档文案。",
    source: "健康快照每日明细/主睡眠/HealthKit 运动 + 训练快照场次日期 + 状态期标记；反馈存本 app 表，键 = 复盘窗起止 + 健康快照版本。",
    formula: `${WEEK_REVIEW_FORMULA} 反馈只记录适用意见（同键改选修订号递增、同选择重交幂等），不改计划/评分/记录；上次重点回看是保存当时的重点与依据文案快照，规则版本随行存。`,
    missing: "快照上限（每日 ≤35 行、睡眠 ≤35 晚、运动 ≤100 条、力量 ≤20 场）外的窗口数据按缺失/未确认处理，覆盖注记逐行写明；反馈读取失败时保留上次成功读到的回看并注明。",
  },
  focusRange: {
    kind: "原始记录",
    values: "【原始记录】所选范围已存力量与 HealthKit 明细；【派生值】自然周整周汇总、样本数与缺口；【推断值】卡上当时的重点与依据文案。",
    source: "当前快照内场次与运动（力量 ≤20 场、运动 ≤100 次）+ 周汇总 + 打开卡时绑定的重点上下文。",
    formula: "明细只按日期落在所选范围内过滤，两来源分列不合并；相关自然周只列与范围重叠且整周覆盖已确认的周汇总，缺口 = 整周次数 − 同周已存已完成样本数（样本多于整周时标口径冲突、不硬补 0）。依据卡按打开时的重点呈现，当前重点已更新时只提示不自动切换。",
    missing: "明细已滚出快照样本时明说当时明细未保留，不新造数字；自然周与滚动复盘窗不是同一窗口。",
  },
  strengthHistory: {
    kind: "原始记录",
    values: "【原始记录】场次日期/类型/组与重量次数；【派生值】单场与单动作容量、时长。",
    source: STRENGTH_SNAPSHOT_SOURCE,
    formula: "按开始时刻倒序列快照全部场次（含进行中）。容量由同步契约算：已完成且重量次数双全的组逐组重量×次数（场次自身单位）；展开行只列已完成组的重量×次数，缺重量写自重、缺次数写 —。时长 = 完成时刻（进行中用同步时刻）减开始时刻。",
    missing: "至多 20 场样本，更早历史在本 app 不存在（未知，以训练记录为准）；未完成组不进容量。",
  },
  muscle: {
    kind: "派生值",
    values: "【原始记录】来源场次与完成组；【派生值】最近训练日、近 7 天主要/次要组数与容量、映射覆盖。",
    source: "训练快照场次（≤20 条）+ 动作→肌群映射表 v1（与训练记录共用表的本 app 副本）；窗口为洛杉矶今天结尾 7 天。",
    formula: "只计已完成场次的已完成组，未来日期场次忽略；动作按 exercise key 查映射，主要与次要肌群各记全组数与全容量（同一动作在每个关联肌群重复计，各肌群不可相加当全身总量）。容量只加重量次数双全组，先换到 kg（1 lb = 0.45359237 kg）；未测组与未知单位组分别计数。分组：近 7 天有记录/更早快照内/本快照未见，组内按最近日期倒序。",
    missing: "无映射动作不猜归属、逐个点名；本快照未见只是样本内无记录、不断言更早历史。修复进度参考间隔规则未定，本 app 不给恢复百分比（未知）。",
  },
  allWorkouts: {
    kind: "原始记录",
    values: "【原始记录】HealthKit 运动日期/类型/距离/时长/平均心率/消耗；【派生值】次数与游泳筛选计数。",
    source: "健康快照已存运动（同步查最近 30 个完整日、服务端按 id 去重、只到数据日期、≤100 条）。",
    formula: "按日期倒序（同日按 id）原样列出；游泳筛选 = 类型字符串含 swim。时长为同步时由秒换的分钟，类型中文名是本页对照表（未收录类型显原字符串）。",
    missing: "上限或查询窗之外的运动不在内；缺字段显示 —，距离 0 与缺失分开写。场次开始/结束时刻本 app 未存（未记录）。",
  },
  weightHistory: {
    kind: "原始值",
    values: "【原始值】逐日体重 kg。",
    source: "健康快照每日明细 weightKg（同步查询的 body_mass_average，≤35 行）。",
    formula: "只列有值的日期倒序，两位小数；不做均线、变化量或结论。",
    missing: "无称重日不占行；当日称重次数与时刻未记录，平均口径在上游、本 app 未记录。",
  },
  sleepHistory: {
    kind: "原始记录",
    values: "【原始记录】每晚起止时刻；【派生值】实际睡眠小时；质量为同步任务带回值。",
    source: "健康快照主睡眠历史（每日在床最长者、≤35 晚、只到准备度日期）。",
    formula: "实际睡眠由服务端归一化：核心+深睡+REM 三阶段齐全才严格求和，不全沿用同步任务给的总时长；日期为醒来日。",
    missing: "质量公式本 app 未记录；午睡等非主睡眠不列；35 晚之前已滚出。",
  },
  gameCharacter: {
    kind: "派生值",
    values: "【派生值】等级、总经验、金币余额、进度与未分配点；【游戏规则值】每级 100 XP、每级 3 点。",
    source: "本 app 游戏账本与角色行；结算只读健康/训练快照，账本只存日期/类别/XP/金币/规则版本与来源引用，不存健康原值。",
    formula: GAME_XP_FORMULA,
    missing: "健康快照缺失/损坏时步行与睡眠暂不结算，已入账不受影响；覆盖未完整字段只预览。打开角色页才触发结算，结算时刻之外的实时进度未知。",
  },
  gameAttributes: {
    kind: "自设值",
    values: "【自设值】四属性已分配点；【派生值】各领域属性/装备/合计加成百分比。",
    source: "本 app 角色行（属性分配与已装备）+ 账本推出的等级。",
    formula: "力量→力量训练、耐力→步行、精神→睡眠、体力→主任务；属性加成 = min(50%, 点数×2%)，装备加成为已装备同领域装备百分比之和，合计相加后在结算时 floor(基础×(1+合计%))。已得点 =（等级−1）×3，未分配 = 已得 − 已分配（不小于 0）。",
    missing: "分配不可撤销（无洗点），只影响之后新结算；旧账本不按新加成重算。",
  },
  gameEquipment: {
    kind: "游戏规则值",
    values: "【游戏规则值】8 件固定装备的价格与效果；【自设值】拥有与装备状态；【派生值】金币余额。",
    source: "服务端写死目录（server/src/actions.ts GAME_EQUIPMENT）+ 角色行。",
    formula: "铁剑 300 力量经验 +10%、疾风短刃 600 步行 +15%、橡木法杖 300 睡眠 +10%、皮甲 250 金币 +10%、精钢板甲 650 力量 +15%、夜行斗篷 650 睡眠 +15%、疾行护符 280 步行 +10%、晨光护符任务获得主任务 +20%（首次完成主睡眠 ≥7.5 小时每日任务）。每槽一件、换装替换；效果与属性叠加，只对之后新结算生效，金币加成只放大增发 floor(实得 XP×(1+金币%))。",
    missing: "无抽卡/随机词缀/真实付费；余额不足或已拥有时服务端拒绝且零写入。",
  },
  rewards: {
    kind: "自设值",
    values: "【自设值】奖励名称/价格/下一奖励目标；【派生值】已保存余额、还差/兑换后剩余；【原始记录】兑换回执快照。",
    source: "本 app 奖励/回执/目标表 + 游戏账本对账后的已保存金币余额。",
    formula: "还差 = 价格 − 已保存余额，兑换后剩余 = 余额 − 价格；余额只含已结算入账金币，当天预览经验不算。兑换按预览固定的奖励版本、价格与余额版本原子扣账并写负金币流水，期间变化即拒绝重确认；同一请求编号重试只回原回执。回执存当时名称/价格/扣账/扣后余额，改价不改旧回执；无逐笔完成证明的历史回执标未核实。",
    missing: "余额暂不可核实时不能发起兑换（清单与回执可看）；回执只证明金币已兑换，不证明现实奖励已享用，不代购不下单。未设目标时不自动挑一项。",
  },
  gameTasks: {
    kind: "派生值",
    values: "【游戏规则值】任务目标与固定奖励；【原始值】今日步数/力量次数/今晨主睡眠；【派生值】进度与状态。",
    source: "健康快照今日行与今晨主睡眠、训练快照今日已完成场次；主任务读今日步数与账本入账状态。",
    formula: "每日任务：步行 10,000 步、完成 1 次力量、主睡眠 ≥7.5 小时，各固定 +15 XP/+40 金币、每任务每日至多一笔、达标在结算时自动入账（不吃领域加成）。主任务单日 ≥8000 步基础 +10 XP（吃体力与装备加成，环上标的是基础值），数据完整后入账。进度条 = min(100%, 进度÷目标)。",
    missing: "今日步数/睡眠未同步时进度为空不按 0 判失败；健康每日明细只到数据日期时今日行常缺席，昨天的结果看账本。",
  },
  gameLedger: {
    kind: "原始记录",
    values: "【原始记录】账本逐笔 XP/金币/规则版本；【派生值】待结算预览与缺失条目。",
    source: "本 app 游戏账本（日期+类别+明细为一笔）+ 本次结算按快照算出的预览（至多 60 条）。",
    formula: `${GAME_XP_FORMULA} 预览为覆盖未完整或今日未完整日的应得经验（不入账），缺失条目为完整日无步数、或近 7 天内无主睡眠的日期。奖励兑换以负金币流水入同一账本。`,
    missing: "账本不存健康原值，逐笔背后的原始步数/睡眠只能回快照核对，快照滚出后未知；预览超过 60 条只显最近 60 条。",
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

// H4.4 status-mode symbols, mirroring the server's preset set
// (server/src/status-mode.ts STATUS_MODE_SYMBOLS). The client only
// looks marks up by date and renders symbol + mode text together —
// every coverage/suppression decision is computed server-side.
const STATUS_MODE_SYMBOLS: Record<StatusPeriodView["mode"], string> = { "生病": "✚", "受伤": "✖", "旅行": "✈" };
const STATUS_MODE_OPTIONS: Array<StatusPeriodView["mode"]> = ["生病", "受伤", "旅行"];

// H0.1/H0.2/AUDIT-07 per-field coverage (client mirror of the server's
// fieldMissingLabel / fieldCoverageGated): a single field's missing
// wording reads ONLY that field's own query verdict — partial ->
// 还没同步完， missing (complete query, no record that day) ->
// 当天没戴表， unavailable -> 来源不可用， legacy snapshot without
// per-field state (or complete-but-absent) -> 覆盖未确认， never a
// guess from the global boolean. The derived coverageIncomplete
// boolean remains in use ONLY for genuinely multi-field aggregate
// suppression (weekly review / load conclusion / sync chip), never
// for a single-field judgement. Status is always text (plus symbol
// where rendered), never color alone.
type FieldCoverageKey = keyof NonNullable<Snapshot["fieldCoverage"]>;
type FieldMissingLabel = "还没同步完" | "当天没戴表" | "来源不可用" | "覆盖未确认";
const FIELD_COVERAGE_LABELS: Record<FieldCoverageKey, string> = {
  steps: "步数", restingHr: "静息心率", hrv: "HRV", sleep: "睡眠", respiratoryRate: "呼吸频率", workouts: "运动",
};
function fieldMissingLabel(snapshot: Snapshot, key: FieldCoverageKey): FieldMissingLabel {
  const status = snapshot.fieldCoverage?.[key].status ?? null;
  if (status === "partial") return "还没同步完";
  if (status === "missing") return "当天没戴表";
  if (status === "unavailable") return "来源不可用";
  return "覆盖未确认";
}

function statusMarkMap(statusMode: StatusModeData): StatusMarkMap {
  return new Map(statusMode.marks.map((mark) => [mark.date, { mode: mark.mode, symbol: mark.symbol }]));
}

// H4.1 preset behaviour tags for the morning check-in multi-select.
// This list mirrors the server's preset set (server/src/behavior-impact.ts
// BEHAVIOR_TAGS); the client only offers the choices and renders the
// server's saved selection — every impact number is computed server-side.
const BEHAVIOR_TAG_OPTIONS: BehaviorTag[] = ["饮酒", "咖啡因", "晚睡", "晚进食", "出差"];
type SourceState = DashboardResponse["healthState"];
type FocusFeedbackData = DashboardResponse["focusFeedback"];
type GameState = ApiResponse<typeof api, "getGameState">;
type GameCategory = GameState["settlements"][number]["category"];
type RewardsState = ApiResponse<typeof api, "getRewards">;
type RewardItem = RewardsState["rewards"][number];
type RewardReceipt = RewardsState["receipts"][number];
type Tab = "today" | "trends" | "history" | "game" | "season";
type Status = "正常" | "偏低" | "偏高" | "数据缺失" | "基线不足";

// Routine labels (L1-ROUTINE-001): all five source values, with the two
// home routines labelled exactly as 训练记录 (space-6) labels them —
// home_posture is 「在家 A · 体态」, home_snowboard is 「在家 B · 单板」.
// The raw value is never relabelled as one of the gym routines.
const ROUTINE_LABELS: Record<StrengthWorkout["routine"], string> = {
  push: "推",
  pull: "拉",
  legs: "腿",
  home_posture: "在家 A · 体态",
  home_snowboard: "在家 B · 单板",
};

// HealthKit workout_type values arrive as raw English codes ("swimming",
// "cycling", "elliptical"). The UI is Chinese: rendering the raw code made
// real records unrecognizable — a list full of "swimming" does not read as
// 游泳记录 to the user scanning for it. Unknown types keep their raw value
// rather than being relabeled by guesswork.
const WORKOUT_TYPE_LABELS: Record<string, string> = {
  swimming: "游泳",
  swim: "游泳",
  cycling: "骑行",
  biking: "骑行",
  elliptical: "椭圆机",
  running: "跑步",
  walking: "步行",
  hiking: "徒步",
  rowing: "划船",
  yoga: "瑜伽",
  core_training: "核心训练",
  traditional_strength_training: "力量训练",
  functional_strength_training: "力量训练",
  strength_training: "力量训练",
};

function workoutTypeLabel(type: string): string {
  return WORKOUT_TYPE_LABELS[type.toLowerCase()] ?? type;
}

function isSwimWorkout(type: string): boolean {
  const normalized = type.toLowerCase();
  return normalized.includes("swim") || normalized.includes("游泳");
}

// One-line workout summary for a unified-timeline day, e.g.
// "运动 1 次 · 游泳 600 米". Empty string when the day has no workouts.
function unifiedWorkoutText(day: UnifiedDay): string {
  if (!day.workoutSessions) return "";
  const types = day.workoutTypes.map(workoutTypeLabel).join("、");
  const swim = day.swimMeters !== null && day.swimMeters > 0 ? ` · 游泳 ${numberLabel(day.swimMeters)} 米` : "";
  return `运动 ${day.workoutSessions} 次${types ? ` · ${types}` : ""}${swim}`;
}

// Per-type HealthKit workout label for a unified-timeline day
// (H-WORKOUTS-001 item 2), e.g. "运动 3 次 · Running、Swimming · 已知时长 50 分".
// Types are the raw HealthKit strings; the duration segment appears only
// when at least one group's duration is known — a group whose sessions
// all lack durations contributes its count but no minutes, and a real
// 0-minute total still shows "已知时长 0 分". The durations are only the
// recorded subtotal (missing durations are not counted as 0), labeled
// 已知时长 rather than a blanket total. Empty string when the day has
// no HK workout groups (or the field is absent on an older payload).
function unifiedHkLabel(day: UnifiedDay): string {
  const groups = day.hkWorkouts ?? [];
  if (!groups.length) return "";
  const totalSessions = groups.reduce((sum, group) => sum + group.sessions, 0);
  const types = groups.map((group) => group.type).join("、");
  const knownDurations = groups.map((group) => group.durationMinutes).filter((value): value is number => value !== null);
  const totalMinutes = Math.round(knownDurations.reduce((a, b) => a + b, 0) * 10) / 10;
  const duration = knownDurations.length ? ` · 已知时长 ${totalMinutes.toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 分` : "";
  return `运动 ${totalSessions} 次 · ${types}${duration}`;
}

function statusClass(status: Status): string {
  if (status === "正常") return "status-ok";
  if (status === "数据缺失" || status === "基线不足") return "status-missing";
  return "status-watch";
}

// Status is never carried by color alone (the owner is color-vision
// deficient): every status also gets a shape/symbol and its text label,
// and numeric deviations get a direction arrow. Symbols are chosen to
// differ in shape, not hue: ✓ normal, ↓ low, ↑ high, — missing.
function statusSymbol(status: Status): string {
  if (status === "正常") return "✓";
  if (status === "偏低") return "↓";
  if (status === "偏高") return "↑";
  return "—";
}

// Same rule for the Whoop bands: the band word is always paired with a
// distinct shape (✓ / ● / ▲ / ○ / —) and the marker's position on the
// segmented track, so red-vs-green is never the only signal.
function bandSymbol(band: WhoopBand): string {
  if (band === "green") return "✓";
  if (band === "yellow") return "●";
  if (band === "red") return "▲";
  if (band === "blue") return "○";
  return "—";
}

function dateLabel(date: string): string {
  const [, month = "", day = ""] = date.split("-");
  return `${Number(month)}/${Number(day)}`;
}

function fullDateLabel(date: string): string {
  const [year = "", month = "", day = ""] = date.split("-");
  return `${year}年${Number(month)}月${Number(day)}日`;
}

function updatedLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

// L1/H0.4 presentation of the server's durable refresh state. Status
// always carries a symbol and words, never color alone. Data date,
// last successful sync, and this attempt are separate clocks and are
// labelled separately every time; a historical source with no attempt
// row says 未记录 instead of borrowing the snapshot timestamp.
export function refreshStatusSymbol(status: RefreshState["status"]): string {
  if (status === "running") return "●";
  if (status === "success") return "✓";
  if (status === "error") return "✕";
  return "○";
}

export function refreshStatusLabel(status: RefreshState["status"]): string {
  if (status === "running") return "同步中";
  if (status === "success") return "同步成功";
  if (status === "error") return "同步失败，可重试";
  return "尚无刷新记录";
}

export function persistentRefreshLine(row: SourceStatus): string {
  const time = (value: string | null): string => {
    if (!value) return "未记录";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
  };
  const symbol = row.refresh.status === "running" ? "●" : row.refresh.status === "success" ? "✓" : row.refresh.status === "error" ? "✕" : "○";
  const label = row.refresh.status === "running" ? "同步中" : row.refresh.status === "success" ? "同步成功" : row.refresh.status === "error" ? "同步失败，可重试" : "尚无刷新记录";
  const outcome = row.refresh.error ?? row.refresh.result;
  return `${symbol} ${label} · 数据日期 ${row.dataDate ?? "暂无"} · 最后成功同步 ${time(row.refresh.lastSuccessAt)} · 本次尝试 ${time(row.refresh.lastAttemptAt)}${row.staleNote ? ` · ${row.staleNote}` : ""}${outcome ? ` · ${outcome}` : ""}`;
}

// The only client polling rule: refetch the dashboard while the
// durable state itself says a source is running, and stop as soon as
// a returned state is terminal. No elapsed-time branch can declare a
// sync complete, failed, or timed out; the server owns those states.
export function refreshPollingInterval(dataStatus: DataStatus | null | undefined): number | false {
  return dataStatus && (dataStatus.health.refresh.status === "running" || dataStatus.strength.refresh.status === "running") ? 4_000 : false;
}

function numberLabel(value: number | null, digits = 0): string {
  if (value === null) return "—";
  return value.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function volumeLabel(value: number): string {
  return Math.round(value).toLocaleString("zh-CN");
}

function durationLabel(value: number | null): string {
  if (value === null) return "进行中";
  if (value < 60) return `${Math.round(value)} 分钟`;
  return `${Math.floor(value / 60)} 小时 ${Math.round(value % 60)} 分`;
}

function actualSleepHours(sleep: Pick<Snapshot["sleep"], "coreHours" | "deepHours" | "remHours" | "inBedHours">): number {
  const stageTotal = (sleep.coreHours ?? 0) + (sleep.deepHours ?? 0) + (sleep.remHours ?? 0);
  return stageTotal > 0 ? stageTotal : sleep.inBedHours;
}

function Kpi({ label, value, unit, detail, status, anchorLabel, anchorTargetId }: { label: string; value: string; unit?: string; detail: string; status: Status; anchorLabel?: string; anchorTargetId?: string }) {
  return (
    <div className="kpi">
      <div className="kpi-topline"><span>{label}</span><span className={`status-chip ${statusClass(status)}`}><span aria-hidden="true">{statusSymbol(status)}</span> {status}</span></div>
      <div className="kpi-value">{value}{unit ? <span>{unit}</span> : null}</div>
      <p>{detail}</p>
      {anchorLabel && anchorTargetId ? (
        <button type="button" className="kpi-anchor" aria-label={anchorLabel} onClick={() => document.getElementById(anchorTargetId)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{anchorLabel}</button>
      ) : null}
    </div>
  );
}

// H2.3: the trend bar chart renders SERVER-computed series points
// only (getDashboard.trendRanges) — it never slices, baselines, or
// marks anything itself. `annotations` carries the server's per-date
// mark lines for this chart (symbol + short text: ✦ 训练 / ○ 缺失 /
// ▲ 偏高 / ▼ 偏低), rendered under the bar next to the H4.4 status
// mark; the full mark wording with numbers lives in the 日期标记明细
// list below the charts. `dense` is the 30-day form: narrower bars,
// no per-bar value labels (values stay in each bar's aria-label and
// in the 每日明细 charts), sparse date labels, symbols-only marks.
function MetricBars<TPoint extends { date: string }>({ title, unit, points, getValue, baseline, formatValue, marks, annotations, dense }: {
  title: string; unit: string; points: TPoint[]; getValue: (point: TPoint) => number | null; baseline: number | null; formatValue: (value: number) => string; marks?: StatusMarkMap; annotations?: Map<string, string[]>; dense?: boolean;
}) {
  const values = points.map(getValue).filter((value): value is number => value !== null);
  const max = Math.max(...values, ...(baseline === null ? [] : [baseline]), 1);
  const hasMarks = points.some((point) => marks?.has(point.date) || (annotations?.get(point.date)?.length ?? 0) > 0);
  return (
    <section className="trend-block" aria-label={`${title}趋势`}>
      <div className="section-line"><h3>{title}</h3><span>{baseline === null ? "基线 数据不足" : `基线 ${formatValue(baseline)} ${unit}`}</span></div>
      <div className={`bar-chart${hasMarks ? " bar-chart-status" : ""}${dense ? " bar-chart-dense" : ""}`}>
        {points.map((point, index) => {
          const value = getValue(point);
          const height = value === null ? 12 : Math.max(12, Math.round((value / max) * 92));
          const mark = marks?.get(point.date);
          const notes = annotations?.get(point.date) ?? [];
          const showDate = !dense || index === 0 || index === points.length - 1 || (index + 1) % 5 === 0;
          const ariaMarks = [mark ? `状态期 ${mark.mode}` : null, ...notes].filter((line): line is string => line !== null).join("，");
          return (
            <div className="bar-column" key={`${title}-${point.date}`}>
              <span className={`bar-value ${value === null ? "missing-text" : ""}`}>{dense ? "" : value === null ? "缺失" : formatValue(value)}</span>
              <div className={`bar ${value === null ? "bar-missing" : ""}`} style={{ height: `${height}px` }} aria-label={`${dateLabel(point.date)} ${value === null ? "缺失" : `${formatValue(value)} ${unit}`}${ariaMarks ? `，${ariaMarks}` : ""}`} />
              <span className="bar-date">{showDate ? dateLabel(point.date) : ""}</span>
              {mark || notes.length ? (
                <span className="bar-status">
                  {mark ? <span className="bar-mark-line"><span aria-hidden="true">{mark.symbol}</span>{dense ? null : ` ${mark.mode}`}</span> : null}
                  {notes.map((note) => <span className="bar-mark-line" key={note}>{dense ? note.split(" ")[0] : note}</span>)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// H2.3: per-date annotation lines for one trend chart, formatted
// from the server's window result — day-level marks （训练日 / 缺失）
// on every chart, plus this metric's own deviation marks when a
// metric key is given (readiness passes none: it has no deviation
// caliber). Pure formatting of server data; no date is judged here.
function trendAnnotationMap(win: TrendWindowData, metricKey: TrendMetricKey | null): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const push = (date: string, line: string) => {
    const lines = map.get(date);
    if (lines) lines.push(line);
    else map.set(date, [line]);
  };
  for (const date of win.missingDates) push(date, "○ 缺失");
  for (const day of win.trainingDays) push(day.date, "✦ 训练");
  if (metricKey !== null) {
    for (const deviation of win.deviations) {
      if (deviation.metric === metricKey) push(deviation.date, `${deviation.symbol} ${deviation.word}`);
    }
  }
  return map;
}

function trendFormatValue(digits: number): (value: number) => string {
  return (value: number) => value.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function trendSignedValue(value: number, digits: number): string {
  return `${value > 0 ? "+" : ""}${trendFormatValue(digits)(value)}`;
}

// H2.3: the marked dates of the selected window, enumerated with
// symbol + text + numbers — the full-text form of the marks the
// charts show as symbols, so no meaning rides on the chart alone.
function TrendMarksSummary({ win }: { win: TrendWindowData }) {
  if (!win.missingSegments.length && !win.trainingDays.length && !win.deviations.length) return null;
  return (
    <div className="trend-marks trend-wide" aria-label={`日期标记明细，近 ${win.days} 天`}>
      <h3>日期标记明细（近 {win.days} 天）</h3>
      <ul className="trend-marks-list">
        {win.missingSegments.map((segment) => (
          <li key={`missing-${segment.startDate}`}>
            <span aria-hidden="true">○</span>
            <span>缺失段 {dateLabel(segment.startDate)}{segment.days > 1 ? `–${dateLabel(segment.endDate)}` : ""} · 共 {segment.days} 天 · 无有效数据，只标记缺口，不作结论</span>
          </li>
        ))}
        {win.trainingDays.map((day) => (
          <li key={`training-${day.date}`}>
            <span aria-hidden="true">✦</span>
            <span>训练日 {dateLabel(day.date)} · {day.strength && day.hkWorkout ? "力量训练＋运动记录" : day.strength ? "力量训练（训练记录）" : "运动记录（Apple 健康）"}</span>
          </li>
        ))}
        {win.deviations.map((deviation) => (
          <li key={`deviation-${deviation.date}-${deviation.metric}`}>
            <span aria-hidden="true">{deviation.symbol}</span>
            <span>{dateLabel(deviation.date)} {deviation.label} {deviation.word} · 当日 {trendFormatValue(deviation.digits)(deviation.value)} {deviation.unit}，基线 {trendFormatValue(deviation.digits)(deviation.baseline)} {deviation.unit}，差 {trendSignedValue(deviation.offset, deviation.digits)} {deviation.unit}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// H2.3: the public legend — the three mark kinds, their exact
//判定口径 (baseline caliber + practical-difference thresholds),
// and the window rule, printed next to the charts they describe.
function TrendLegend() {
  return (
    <div className="trend-legend trend-wide" aria-label="趋势标记图例与判定口径">
      <h3>标记图例与判定口径</h3>
      <ul>
        <li><span aria-hidden="true">○</span> 缺失段：窗口内连续多日四项指标（HRV、静息心率、睡眠、步数）均无有效值的区间，只标记数据缺口，不作结论；状态期日期不算缺失段，另有状态标记。</li>
        <li><span aria-hidden="true">✦</span> 训练日：当天有已同步的训练记录——训练记录里的力量训练，或 Apple 健康里的运动记录。</li>
        <li><span aria-hidden="true">▲</span> 偏高 / <span aria-hidden="true">▼</span> 偏低：当日值与个人长期基线之差达到实用差异阈值才标记，未达阈值的单日波动不标记。基线口径：HRV、静息心率、步数取窗口结束前 28 天内有效日的中位数（有效日 ≥ 14 天才判定，不足则不标）；睡眠取最近 ≤14 晚主睡眠均值（≥ 8 晚才判定）。阈值：HRV ±10%、静息心率 ±3 bpm、睡眠 ±30 分钟、步数 ±20%（相对基线）。</li>
        <li>数据窗口：7 天 / 30 天窗口都以最新完整日结尾；历史不足时只展示已有天数并标注「仅 X 天数据」，缺失值保留为空缺，不以 0 填充。状态期标记（符号＋状态名）可与上述标记叠加显示；状态日期不作偏离判定，也不进入基线。</li>
      </ul>
    </div>
  );
}

function SleepPanel({ sleep, sessionDate, readinessDate }: { sleep: Snapshot["sleep"]; sessionDate: string | null; readinessDate: string }) {
  // H1.3: only a session that ended on the readiness morning is 昨晚睡眠;
  // an earlier fallback night carries its real date, and an unbacked
  // display says its date is unconfirmed.
  const sleepKicker = sessionDate === readinessDate
    ? "昨晚睡眠"
    : sessionDate ? `最近一晚睡眠 · ${sessionDate}（今晨无记录）` : "睡眠 · 日期未确认";
  const actualHours = actualSleepHours(sleep);
  const hasStages = sleep.coreHours !== null && sleep.deepHours !== null && sleep.remHours !== null;
  const timelineHours = actualHours + (sleep.awakeMinutes ?? 0) / 60;
  const pct = (value: number) => `${Math.max(0, (value / Math.max(timelineHours, 0.01)) * 100)}%`;
  return (
    <section className="sleep-panel" id="sleep-records" aria-labelledby="sleep-title">
      <div className="section-heading">
        <div><p className="section-kicker">{sleepKicker}</p><h2 id="sleep-title">{actualHours.toFixed(1)} 小时</h2></div>
        <span className={`status-chip ${statusClass(sleep.status)}`}><span aria-hidden="true">{statusSymbol(sleep.status)}</span> {sleep.status}</span>
      </div>
      <div className="sleep-clock"><div><span>入睡</span><strong>{sleep.bedtime}</strong></div><div className="sleep-line" aria-hidden="true" /><div><span>起床</span><strong>{sleep.wakeTime}</strong></div></div>
      {hasStages ? (
        <>
          <div className="sleep-stages" aria-label="睡眠分期">
            <span className="stage-core" style={{ width: pct(sleep.coreHours ?? 0) }} /><span className="stage-deep" style={{ width: pct(sleep.deepHours ?? 0) }} />
            <span className="stage-rem" style={{ width: pct(sleep.remHours ?? 0) }} /><span className="stage-awake" style={{ width: pct((sleep.awakeMinutes ?? 0) / 60) }} />
          </div>
          <div className="stage-legend">
            <span><i className="dot core" />浅睡 <b>{(sleep.coreHours ?? 0).toFixed(1)}h</b></span><span><i className="dot deep" />深睡 <b>{Math.round((sleep.deepHours ?? 0) * 60)}m</b></span><span><i className="dot rem" />REM <b>{(sleep.remHours ?? 0).toFixed(1)}h</b></span><span><i className="dot awake" />清醒 <b>{Math.round(sleep.awakeMinutes ?? 0)}m</b></span>
          </div>
        </>
      ) : <StateNotice kind="partial" text={partialStateLine(["睡眠分期（本次同步暂未返回）"], ["浅睡/深睡/REM 的构成"], "入睡、起床与总时长")} />}
      <div className="sleep-stats"><div><span>质量</span><strong>{numberLabel(sleep.quality)}</strong></div><div><span>效率</span><strong>{sleep.efficiency === null ? "—" : `${sleep.efficiency.toFixed(1)}%`}</strong></div><div><span>醒来</span><strong>{sleep.awakenings === null ? "—" : `${sleep.awakenings} 次`}</strong></div></div>
      <ProvenanceNote id="sleepPanel" missingNow={[hasStages ? null : "睡眠分期不全", sleep.efficiency === null ? "效率" : null, sleep.awakenings === null ? "醒来次数" : null, sleep.quality === null ? "质量" : "质量公式未记录", sessionDate === readinessDate ? null : "今晨主睡眠"].filter(Boolean).join("；")} />
    </section>
  );
}

export type RefreshPhase = "idle" | "requested" | "waiting" | "saved" | "failed";

// H-FRESH-001 (first slice): the page-side refresh phase line shown
// next to the manual sync control. It names only the segments this
// page can actually observe — the request was dispatched, the poll
// is waiting, a new snapshot version was saved, or the sync did not
// complete and the last successful data still stands. The upstream
// segment (watch / phone HealthKit export) has no clock available to
// this page, so no duration is ever claimed here; the timestamps
// attached are the sources' own snapshot update times, formatted
// with the page's existing updatedLabel. idle renders nothing.
export function refreshPhaseLabel(input: {
  phase: RefreshPhase;
  healthUpdatedAt: string | null;
  strengthUpdatedAt: string | null;
}): string {
  if (input.phase === "idle") return "";
  if (input.phase === "requested") return "已请求同步，正在派发…";
  if (input.phase === "waiting") return "等待同步结果…（保留当前数据）";
  const stamps = [input.healthUpdatedAt, input.strengthUpdatedAt]
    .filter((value): value is string => value !== null)
    .map((value) => ({ value, time: new Date(value).getTime() }))
    .filter((entry) => !Number.isNaN(entry.time));
  const latest = stamps.length
    ? stamps.reduce((a, b) => (b.time > a.time ? b : a)).value
    : null;
  if (input.phase === "saved") {
    return latest ? `已保存新版本 · 更新于 ${updatedLabel(latest)}` : "已保存新版本";
  }
  return latest
    ? `同步未完成，仍显示上次成功的数据 · 上次成功更新于 ${updatedLabel(latest)}`
    : "同步未完成，仍显示上次成功的数据";
}

// ---------------------------------------------------------------------------
// H-FRESH-001 · PHASE-1 pure read-back machine, retained for its
// standalone validator. L1/H0.4 supersedes it as the page authority:
// rendered status and polling now come only from durable server state.
// The legacy refreshPhaseLabel above could claim "已保存新版本" from a
// task's completion alone, shared one line across both sources, and
// let the newer source's timestamp speak for both. This machine is
// the honest replacement for the first-screen stage rows: every
// manual sync is an attempt (attemptId) with an independent stage per
// source, and a source may only reach "confirmed-new" when a real
// dashboard read-back — a getDashboard response generated AFTER that
// source's task ended — shows the source's own updatedAt strictly
// beyond the baseline captured when the attempt began. A task ending
// is never itself proof of a save: it lands in "unconfirmed" (or
// "failed") and waits for the read-back. All transitions are pure;
// events carrying a different attemptId are ignored whole, so a late
// event from an older attempt (or the background auto-sync) can
// never clear or overwrite this attempt's presentation.

export type SyncAttemptSource = "health" | "strength";
export type SyncAttemptSourceStage = "requested" | "waiting" | "unconfirmed" | "confirmed-new" | "no-new-version" | "failed";

export interface SyncAttemptSourceState {
  stage: SyncAttemptSourceStage;
  // The source's updatedAt when the attempt began — the baseline a
  // read-back must strictly exceed to count as a new version.
  baselineUpdatedAt: string | null;
  // The source's own new updatedAt, set only on confirmed-new.
  confirmedUpdatedAt: string | null;
  // The dashboard read stamp (dataStatus.generatedAt) current when
  // this source's task ended. A read-back counts only when its stamp
  // is STRICTLY LATER than this one — a read generated before (or at)
  // the task's end proves nothing about the save (H-FRESH-001
  // PHASE-1 strict ordering; mere difference is not evidence).
  taskEndStamp: string | null;
  // H-FRESH-001 PHASE-1 follow-up (post-task-end read sequence): the
  // sequence number of the latest dashboard read that had ARRIVED
  // when this source's task ended. The stamp above is only a cache
  // reading: a late read generated after the baseline but before the
  // task actually ended can sit in the cache at callback time, and a
  // null cache used to block every later read from ever confirming.
  // So the wiring no longer trusts the cache stamp as the moment of
  // task end: at task end it explicitly initiates a fresh dashboard
  // read for this attempt, and the first read that RETURNS with a
  // strictly higher sequence is that post-task-end read's own return
  // — it may confirm through the sequence path in applySyncReadback
  // (its stamp must still parse; it need not beat a cache stamp that
  // may not exist). Null when the wiring supplied no sequence, in
  // which case only the strict stamp path can ever confirm.
  taskEndReadSeq: number | null;
}

export interface SyncAttemptState {
  attemptId: string;
  sources: Partial<Record<SyncAttemptSource, SyncAttemptSourceState>>;
}

// Begin an attempt: record each covered source's baseline updatedAt
// and clear that source's previous terminal state back to
// "requested". Sources the attempt does not cover keep their prior
// presentation untouched.
export function beginSyncAttempt(
  state: SyncAttemptState | null,
  attemptId: string,
  baselines: Record<SyncAttemptSource, string | null>,
  sources: SyncAttemptSource[] = ["health", "strength"],
): SyncAttemptState {
  const next: SyncAttemptState = { attemptId, sources: { ...(state?.sources ?? {}) } };
  for (const source of sources) {
    next.sources[source] = {
      stage: "requested",
      baselineUpdatedAt: baselines[source],
      confirmedUpdatedAt: null,
      taskEndStamp: null,
      taskEndReadSeq: null,
    };
  }
  return next;
}

// The dispatch result for one source: accepted moves it to
// "waiting"; a refusal (accepted=false, including forbidden) or a
// thrown request fails it immediately — the source keeps showing its
// last successful data, and no stale earlier stage survives.
export function applySyncDispatchResult(
  state: SyncAttemptState | null,
  attemptId: string,
  source: SyncAttemptSource,
  result: { accepted: boolean } | { threw: true },
): SyncAttemptState | null {
  if (!state || state.attemptId !== attemptId) return state;
  const entry = state.sources[source];
  if (!entry) return state;
  if (entry.stage !== "requested" && entry.stage !== "waiting") return state;
  const failed = "threw" in result ? true : !result.accepted;
  const nextEntry: SyncAttemptSourceState = failed ? { ...entry, stage: "failed" } : { ...entry, stage: "waiting" };
  return { ...state, sources: { ...state.sources, [source]: nextEntry } };
}

// A source's task reached its end (or the poll gave up on it). A
// failed task, or a completed one whose save contract was not
// satisfied, fails the source. Anything else — including a clean
// completion — only proves the task ended: the source becomes
// "unconfirmed" and the end evidence is recorded, so the following
// read-back can be told apart from reads that predate the end. The
// end evidence is twofold: the cache stamp current at the callback
// (kept for the strict stamp path) AND the read sequence current at
// the callback — the wiring explicitly initiates a post-task-end
// read at this moment, and only a return sequenced strictly after
// this point is that read's own return. A task end NEVER produces
// confirmed-new directly.
export function applySyncTaskEnd(
  state: SyncAttemptState | null,
  attemptId: string,
  source: SyncAttemptSource,
  result: { status: string; contractSatisfied: boolean },
  stamp: string | null,
  readSeq?: number | null,
): SyncAttemptState | null {
  if (!state || state.attemptId !== attemptId) return state;
  const entry = state.sources[source];
  if (!entry) return state;
  if (entry.stage !== "requested" && entry.stage !== "waiting") return state;
  const failed = result.status === "failed" || (result.status === "completed" && !result.contractSatisfied);
  const nextEntry: SyncAttemptSourceState = failed
    ? { ...entry, stage: "failed" }
    : { ...entry, stage: "unconfirmed", taskEndStamp: stamp, taskEndReadSeq: readSeq ?? null };
  return { ...state, sources: { ...state.sources, [source]: nextEntry } };
}

// The read-back adjudication, driven by dashboard data arriving
// after the task ended. Only an "unconfirmed" source is judged.
//
// H-FRESH-001 · PHASE-1 (strict ordering): "confirmed-new" requires
// STRICT evidence on BOTH axes —
//   (a) the read-back must be proven to postdate the task's end, by
//       ONE of two strict paths:
//       · stamp path — the read-back's own stamp
//         (dataStatus.generatedAt) parses and is STRICTLY later than
//         this source's taskEndStamp (the read was generated after
//         the task ended); or
//       · sequence path (PHASE-1 follow-up) — the read-back carries
//         the sequence of a dashboard read the wiring explicitly
//         initiated at this source's task end (see taskEndReadSeq):
//         its seq parses as a number STRICTLY greater than the
//         sequence recorded at task end, so this return IS the
//         post-task-end read's own return, and its stamp still
//         parses. This path exists because the cache stamp at
//         callback time is not the task's end: a late read generated
//         after the baseline but before the actual end could pose as
//         the boundary, and a null cache blocked legitimate
//         post-task reads outright. No arbitrary client clock is
//         ever compared against the server's generatedAt — the
//         sequence orders READS, and the stamp still comes from the
//         server's own clock.
//   (b) the source's read-back updatedAt must parse and be STRICTLY
//       later than the attempt baseline (when a baseline exists; a
//       non-null but unparseable baseline can never be strictly
//       exceeded, so it blocks confirmation too).
// Anything weaker keeps the source "unconfirmed" — the page goes on
// showing the last successful data with its own timestamp and never
// dresses it up as a new save: a missing / unparseable / older /
// equal read stamp with no sequence proof, a missing / unparseable
// / not-advanced updatedAt, a failed read (ok=false), and a
// same-version read-back ALL stay unconfirmed. (The earlier rule
// confirmed on mere stamp difference, so an older, null or garbage
// stamp could pose as a fresh save.) Each source is judged
// independently against its own baseline and its own task-end
// evidence, and the attemptId guard above means a late read-back
// offered under an older attempt can never confirm a newer one.
// Self-contained (no outside helper) so a repo-side validator can
// extract it by name and run it standalone.
export function applySyncReadback(
  state: SyncAttemptState | null,
  attemptId: string,
  source: SyncAttemptSource,
  readback: { ok: boolean; updatedAt: string | null; stamp: string | null; seq?: number },
): SyncAttemptState | null {
  if (!state || state.attemptId !== attemptId) return state;
  const entry = state.sources[source];
  if (!entry || entry.stage !== "unconfirmed") return state;
  if (!readback.ok) return state;
  const parseStamp = (value: string | null): number | null => {
    if (value === null) return null;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? null : time;
  };
  const readTime = parseStamp(readback.stamp);
  const taskEndTime = parseStamp(entry.taskEndStamp);
  const updatedTime = parseStamp(readback.updatedAt);
  const baselineTime = parseStamp(entry.baselineUpdatedAt);
  const stampPath = readTime !== null && taskEndTime !== null && readTime > taskEndTime;
  const sequencePath = readTime !== null
    && entry.taskEndReadSeq !== null
    && typeof readback.seq === "number"
    && Number.isFinite(readback.seq)
    && readback.seq > entry.taskEndReadSeq;
  const readAfterTaskEnd = stampPath || sequencePath;
  const versionAdvanced = updatedTime !== null
    && (entry.baselineUpdatedAt === null || (baselineTime !== null && updatedTime > baselineTime));
  if (!readAfterTaskEnd || !versionAdvanced) return state;
  const nextEntry: SyncAttemptSourceState = { ...entry, stage: "confirmed-new", confirmedUpdatedAt: readback.updatedAt };
  return { ...state, sources: { ...state.sources, [source]: nextEntry } };
}

// The one honest line per source for the current attempt. Without
// authoritative read-back evidence the only wording allowed is
// "任务已结束，保存结果待确认"; "已保存新版本" appears exclusively
// for confirmed-new and carries that source's own new timestamp.
export function syncAttemptSourceLabel(entry: SyncAttemptSourceState | undefined): string {
  if (!entry) return "";
  switch (entry.stage) {
    case "requested": return "已请求同步，正在派发…";
    case "waiting": return "等待同步结果…（保留当前数据）";
    case "unconfirmed": return "任务已结束，保存结果待确认";
    case "confirmed-new": return entry.confirmedUpdatedAt ? `已保存新版本 · 更新于 ${updatedLabel(entry.confirmedUpdatedAt)}` : "已保存新版本";
    case "no-new-version": return "本次没有新版本，仍显示上次成功数据";
    case "failed": return "同步未完成，仍显示上次成功的数据";
  }
}

// One polled task's terminal (or poll-timeout) result, as fed to the
// sync attempt machine by the polling hook's settle callback.
export interface RefreshTaskSettleResult {
  taskId: string;
  status: string;
  contractSatisfied: boolean;
}

// Which attempt + source each polled task belongs to. Supplied by
// the caller that dispatched the tasks; tasks polled without meta
// (the App shell's background auto-sync) settle exactly as before
// and feed no attempt.
export type RefreshTaskMeta = Record<string, { attemptId: string; source: SyncAttemptSource }>;

type StrengthWeek = Snapshot["strengthTraining"]["weeklyTrend"][number];

// A week is comparable only when its whole-week coverage is confirmed
// (coverageComplete from the source's server-computed week summary), its
// measured-set count is recorded, and it contains no completed set missing
// weight or reps — bodyweight sets included, their load is not comparable.
// A week carrying counts without coverageComplete (older snapshot) is
// conservatively not comparable: its counts may come from a truncated
// sample, and comparing a partial volume against a real total would
// fabricate a percentage (e.g. a fake −100%).
function weekIsComparable(week: StrengthWeek | undefined): week is StrengthWeek {
  return week !== undefined
    && week.coverageComplete === true
    && week.measuredCompletedSets !== undefined
    && week.unmeasuredCompletedSets === 0;
}

// Why a pair of weeks cannot be compared, or null when they can. A week
// known to contain unmeasured completed sets means the load itself is
// incomplete; anything else (counts missing, whole-week coverage not yet
// confirmed) is reported as unconfirmed coverage.
function weekComparisonReason(current: StrengthWeek | undefined, previous: StrengthWeek | undefined): string | null {
  if (current === undefined || previous === undefined) return null;
  if (weekIsComparable(current) && weekIsComparable(previous)) return null;
  if ((current.unmeasuredCompletedSets ?? 0) > 0 || (previous.unmeasuredCompletedSets ?? 0) > 0) {
    return "部分已完成组缺重量或次数（含自重组），负荷不完整，周对比不计算百分比。";
  }
  return "整周覆盖尚未确认，周对比不计算百分比。";
}

function weekComparisonLabel(current: StrengthWeek | undefined, previous: StrengthWeek | undefined): string {
  if (current === undefined || previous === undefined) return "—";
  if (!weekIsComparable(current) || !weekIsComparable(previous)) return "无法比较";
  // Both weeks fully measured but last week is a genuine zero baseline:
  // there is no meaningful percentage, and it is not "无法比较" either.
  if (previous.volume === 0) return "—";
  const delta = Math.round(((current.volume - previous.volume) / previous.volume) * 100);
  return `${delta > 0 ? "+" : ""}${delta}%`;
}

// ---------------------------------------------------------------------------
// H4.6 肌群视图：动作→肌群映射与聚合（MUSCLE-MAP v1）
//
// The mapping below is the shared W6.2/H4.6 table whose single source of
// truth is workout-log/MUSCLE-MAP.md (map_version 1, maintained with
// 训练记录 space-6). This is a verbatim copy of that version — space-4
// consumes the same table and must not grow a divergent hand-made one;
// when the source table bumps its version, this copy is updated to match.
// Keys are the stable exercise_key values the strength snapshot already
// carries. An unknown key is NEVER mapped by name similarity: it is
// reported separately as 尚无映射.
//
// Recovery progress (H4.6 定案): the reference interval T has no decided
// rule source yet, so this section shows NO percentage and NO recovery
// conclusion — only the last trained date and the rule-undefined note.
// It is a distribution of training facts, unrelated to the readiness
// score, and not a medical recovery measurement.

export const MUSCLE_GROUPS = [
  "胸", "肩前束", "肩中束", "肩后束", "背阔肌", "斜方肌", "菱形肌",
  "肱二头肌", "肱三头肌", "前锯肌", "核心", "腹斜肌", "股四头肌",
  "腘绳肌", "臀大肌", "小腿", "胫骨前肌", "颈深屈肌", "胸椎伸展肌群",
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

export interface MuscleMapEntry {
  primary: MuscleGroup[];
  secondary: MuscleGroup[];
}

export const MUSCLE_MAP_V1: Record<string, MuscleMapEntry> = {
  "barbell-bench": { primary: ["胸"], secondary: ["肱三头肌", "肩前束"] },
  "overhead-press": { primary: ["肩前束", "肩中束"], secondary: ["肱三头肌", "核心"] },
  "incline-dumbbell-press": { primary: ["胸"], secondary: ["肩前束", "肱三头肌"] },
  "dips": { primary: ["胸", "肱三头肌"], secondary: ["肩前束"] },
  "lateral-raise": { primary: ["肩中束"], secondary: ["斜方肌"] },
  "push-up-plus": { primary: ["前锯肌"], secondary: ["胸", "核心"] },
  "wide-lat-pulldown": { primary: ["背阔肌"], secondary: ["肱二头肌", "肩后束"] },
  "close-lat-pulldown": { primary: ["背阔肌"], secondary: ["肱二头肌"] },
  "close-seated-row": { primary: ["背阔肌", "菱形肌"], secondary: ["肱二头肌", "斜方肌"] },
  "wide-seated-row": { primary: ["菱形肌", "肩后束"], secondary: ["背阔肌", "斜方肌"] },
  "face-pull": { primary: ["肩后束"], secondary: ["斜方肌", "菱形肌"] },
  "reverse-pec-deck": { primary: ["肩后束"], secondary: ["斜方肌"] },
  "rope-curl": { primary: ["肱二头肌"], secondary: [] },
  "back-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["核心", "腘绳肌"] },
  "romanian-deadlift": { primary: ["腘绳肌", "臀大肌"], secondary: ["斜方肌", "核心"] },
  "bulgarian-split-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿", "核心"] },
  "lying-leg-curl": { primary: ["腘绳肌"], secondary: ["小腿"] },
  "calf-raise": { primary: ["小腿"], secondary: [] },
  "tibialis-raise": { primary: ["胫骨前肌"], secondary: [] },
  "supine-chin-tuck": { primary: ["颈深屈肌"], secondary: [] },
  "prone-ytw": { primary: ["斜方肌", "肩后束"], secondary: ["菱形肌", "胸椎伸展肌群"] },
  "side-external-rotation": { primary: ["肩后束"], secondary: [] },
  "thoracic-extension": { primary: ["胸椎伸展肌群"], secondary: [] },
  "single-leg-balance": { primary: ["小腿", "臀大肌"], secondary: ["核心"] },
  "home-bulgarian-split-squat": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿", "核心"] },
  "bench-step-up": { primary: ["股四头肌", "臀大肌"], secondary: ["小腿"] },
  "home-calf-raise": { primary: ["小腿"], secondary: [] },
  "wall-sit": { primary: ["股四头肌"], secondary: ["臀大肌"] },
  "dead-bug": { primary: ["核心"], secondary: [] },
  "side-plank": { primary: ["腹斜肌", "核心"], secondary: ["臀大肌"] },
};

export interface MuscleSource {
  // The stored workout id, rendered verbatim as text — never turned
  // into a link: a snapshot may be truncated, and a wrong deep link is
  // worse than no link.
  workoutId: string;
  date: string;
  exerciseKey: string;
  // The exercise's display name as stored in the snapshot itself
  // (exercise.name), passed through verbatim — never guessed from the
  // key. Null when the snapshot carries no name for this exercise, in
  // which case the row falls back to showing the key alone.
  exerciseName: string | null;
  // Whether this muscle is a primary or secondary target of the
  // exercise under MUSCLE-MAP v1.
  role: "primary" | "secondary";
  completedSets: number;
  // External load summed over this exercise's completed sets that carry
  // both weight and reps, in the workout's own unit (the dashboard-wide
  // missing-set rule). Completed sets missing weight or reps add no load
  // and are counted in unmeasuredSets instead. Loads are never totalled
  // across muscles: one exercise legitimately appears under several.
  load: number;
  unit: "lb" | "kg";
  unmeasuredSets: number;
  // False when the workout predates the 7-day window: the source is
  // still shown with its real date but contributes nothing to the
  // 7-day set counts.
  inWindow: boolean;
}

export interface MuscleGroupStatus {
  muscle: MuscleGroup;
  // Latest date (<= today) of a completed workout in which an exercise
  // mapping to this muscle had at least one completed set; null when the
  // snapshot holds no such training — never backfilled with a fake date.
  lastDate: string | null;
  // Whole calendar days from lastDate to today; null exactly when
  // lastDate is null.
  daysSince: number | null;
  // Completed sets in the 7-day window [today-6, today], counted from
  // the per-set completed flags only, primary and secondary kept apart.
  primarySets7d: number;
  secondarySets7d: number;
  // 7-day training capacity per role (H4.6 close-out, MUSCLE-MAP
  // counting caliber): the window's completed sets carrying BOTH
  // weight and reps, summed as weight × reps with every weight first
  // converted into the target unit (lb → kg at 0.45359237; the target
  // is muscleStatus's explicit volumeUnit parameter, default kg).
  // Null when the role has NO measurable set in the window: capacity
  // unknown, never a fabricated 0. The same set is attributed to every
  // muscle its exercise maps to, so per-muscle capacities must never
  // be added together as a whole-body total.
  primaryVolume7d: number | null;
  secondaryVolume7d: number | null;
  // Completed in-window sets that could not enter the capacity sums,
  // counted per muscle across both roles: missing weight or reps
  // (volumeUnmeasuredSets7d), or carrying both but in a unit that is
  // neither lb nor kg (volumeUnknownUnitSets7d) — counted apart and
  // presented as such, never mixed into the sums and never read as 0.
  volumeUnmeasuredSets7d: number;
  volumeUnknownUnitSets7d: number;
  // Every snapshot source behind this muscle's facts (completed
  // workouts only, at least one completed set), newest first. Includes
  // out-of-window records, flagged as such on each entry.
  sources: MuscleSource[];
}

export interface MuscleStatus {
  // True when at least one completed workout contributed at least one
  // completed set (mapped or not). False drives the honest empty state
  // instead of a table of zeros.
  hasCompletedTraining: boolean;
  groups: MuscleGroupStatus[];
  // Distinct exercise keys with completed sets in completed workouts
  // that MUSCLE-MAP v1 does not cover, sorted; never guessed into a
  // muscle.
  unmappedKeys: string[];
  mappedKeyCount: number;
  seenKeyCount: number;
  windowStart: string;
  windowEnd: string;
  // Target unit of the per-muscle 7-day capacity sums (muscleStatus's
  // explicit parameter, default "kg").
  volumeUnit: "lb" | "kg";
  // The same groups partitioned for display: trained inside the 7-day
  // window, trained earlier in the snapshot, and not seen in this
  // snapshot. The first two are ordered by last trained date descending
  // (most recent first), same-day ties broken by the fixed MUSCLE_GROUPS
  // order; unseen groups keep the fixed order. "Not seen" is a statement
  // about this snapshot only — never a claim about all history.
  sections: {
    recent: MuscleGroupStatus[];
    older: MuscleGroupStatus[];
    unseen: MuscleGroupStatus[];
  };
}

// Pure aggregation over the strength snapshot's workouts (H4.6). Only
// workouts with status "completed" count, and only sets whose completed
// flag is set — an exercise with zero completed sets trained nothing and
// sets no last date. Workouts dated after today are ignored entirely (a
// future-dated record cannot be "days since"). The 7-day capacity sums
// follow the MUSCLE-MAP counting caliber stated on MuscleGroupStatus:
// units are unified into the explicit target unit before summing,
// unmeasured and unknown-unit sets are counted apart, never as 0.
// Self-contained (own date math, own map) so validate-muscle-status.mjs
// can extract it by name and run it standalone over synthetic fixtures.
export function muscleStatus(
  workouts: Array<Pick<StrengthWorkout, "id" | "date" | "status" | "unit" | "exercises">> | null | undefined,
  today: string,
  volumeUnit: "lb" | "kg" = "kg",
): MuscleStatus {
  const shift = (date: string, days: number): string => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return shifted.toISOString().slice(0, 10);
  };
  const dayDiff = (from: string, to: string): number =>
    Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / 86400000);
  const windowStart = shift(today, -6);
  const stats = new Map<MuscleGroup, { lastDate: string | null; primarySets7d: number; secondarySets7d: number; primaryVolume7d: number | null; secondaryVolume7d: number | null; volumeUnmeasuredSets7d: number; volumeUnknownUnitSets7d: number; sources: MuscleSource[] }>();
  for (const muscle of MUSCLE_GROUPS) stats.set(muscle, { lastDate: null, primarySets7d: 0, secondarySets7d: 0, primaryVolume7d: null, secondaryVolume7d: null, volumeUnmeasuredSets7d: 0, volumeUnknownUnitSets7d: 0, sources: [] });
  const seenKeys = new Set<string>();
  const unmapped = new Set<string>();
  let hasCompletedTraining = false;
  for (const workout of workouts ?? []) {
    if (workout.status !== "completed") continue;
    if (workout.date > today) continue;
    const inWindow = workout.date >= windowStart;
    for (const exercise of workout.exercises) {
      const completedList = exercise.sets.filter((set) => set.completed);
      const completedSets = completedList.length;
      if (completedSets === 0) continue;
      hasCompletedTraining = true;
      seenKeys.add(exercise.key);
      const entry = MUSCLE_MAP_V1[exercise.key];
      if (!entry) {
        unmapped.add(exercise.key);
        continue;
      }
      // External load for this source, in the workout's own unit: only
      // completed sets carrying both weight and reps add load; a
      // completed set missing either is tallied as unmeasured instead.
      // The per-muscle 7-day capacity uses the same measured sets, but
      // with every weight converted into the target unit BEFORE
      // summing (1 lb = 0.45359237 kg). A measured set whose unit is
      // neither lb nor kg is counted apart as unknown-unit and never
      // mixed into the sums; an unmeasured set never contributes a 0 —
      // volumeMeasured stays false, so the role's capacity stays null
      // (unknown) unless another set measures it.
      let load = 0;
      let unmeasuredSets = 0;
      let volume = 0;
      let volumeMeasured = false;
      let unknownUnitSets = 0;
      const unitKnown = workout.unit === "lb" || workout.unit === "kg";
      for (const set of completedList) {
        if (set.weight !== null && set.weight !== undefined && set.reps !== null && set.reps !== undefined) {
          load += set.weight * set.reps;
          if (unitKnown) {
            const rawVolume = set.weight * set.reps;
            volume += workout.unit === volumeUnit ? rawVolume : workout.unit === "lb" ? rawVolume * 0.45359237 : rawVolume / 0.45359237;
            volumeMeasured = true;
          } else {
            unknownUnitSets += 1;
          }
        } else {
          unmeasuredSets += 1;
        }
      }
      const base = {
        workoutId: workout.id,
        date: workout.date,
        exerciseKey: exercise.key,
        exerciseName: exercise.name ?? null,
        completedSets,
        load,
        unit: workout.unit,
        unmeasuredSets,
        inWindow,
      };
      for (const muscle of entry.primary) {
        const stat = stats.get(muscle);
        if (!stat) continue;
        if (stat.lastDate === null || workout.date > stat.lastDate) stat.lastDate = workout.date;
        if (inWindow) {
          stat.primarySets7d += completedSets;
          if (volumeMeasured) stat.primaryVolume7d = (stat.primaryVolume7d ?? 0) + volume;
          stat.volumeUnmeasuredSets7d += unmeasuredSets;
          stat.volumeUnknownUnitSets7d += unknownUnitSets;
        }
        stat.sources.push({ ...base, role: "primary" });
      }
      for (const muscle of entry.secondary) {
        const stat = stats.get(muscle);
        if (!stat) continue;
        if (stat.lastDate === null || workout.date > stat.lastDate) stat.lastDate = workout.date;
        if (inWindow) {
          stat.secondarySets7d += completedSets;
          if (volumeMeasured) stat.secondaryVolume7d = (stat.secondaryVolume7d ?? 0) + volume;
          stat.volumeUnmeasuredSets7d += unmeasuredSets;
          stat.volumeUnknownUnitSets7d += unknownUnitSets;
        }
        stat.sources.push({ ...base, role: "secondary" });
      }
    }
  }
  const groups: MuscleGroupStatus[] = MUSCLE_GROUPS.map((muscle) => {
    const stat = stats.get(muscle) ?? { lastDate: null, primarySets7d: 0, secondarySets7d: 0, primaryVolume7d: null, secondaryVolume7d: null, volumeUnmeasuredSets7d: 0, volumeUnknownUnitSets7d: 0, sources: [] };
    // Newest source first; the sort is stable, so same-day sources keep
    // their snapshot order.
    const sources = [...stat.sources].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return {
      muscle,
      lastDate: stat.lastDate,
      daysSince: stat.lastDate === null ? null : dayDiff(stat.lastDate, today),
      primarySets7d: stat.primarySets7d,
      secondarySets7d: stat.secondarySets7d,
      primaryVolume7d: stat.primaryVolume7d,
      secondaryVolume7d: stat.secondaryVolume7d,
      volumeUnmeasuredSets7d: stat.volumeUnmeasuredSets7d,
      volumeUnknownUnitSets7d: stat.volumeUnknownUnitSets7d,
      sources,
    };
  });
  // Display partition: last trained date descending inside the two
  // trained groups (most recent first — a record of what happened, not
  // a ranking of what to train next), fixed-order tie-break.
  const fixedOrder = new Map<MuscleGroup, number>();
  MUSCLE_GROUPS.forEach((muscle, index) => fixedOrder.set(muscle, index));
  const byRecency = (a: MuscleGroupStatus, b: MuscleGroupStatus): number => {
    if (a.lastDate !== b.lastDate) return (a.lastDate ?? "") < (b.lastDate ?? "") ? 1 : -1;
    return (fixedOrder.get(a.muscle) ?? 0) - (fixedOrder.get(b.muscle) ?? 0);
  };
  const sections = {
    recent: groups.filter((group) => group.lastDate !== null && group.lastDate >= windowStart).sort(byRecency),
    older: groups.filter((group) => group.lastDate !== null && group.lastDate < windowStart).sort(byRecency),
    unseen: groups.filter((group) => group.lastDate === null),
  };
  const unmappedKeys = [...unmapped].sort();
  return {
    hasCompletedTraining,
    groups,
    unmappedKeys,
    mappedKeyCount: seenKeys.size - unmappedKeys.length,
    seenKeyCount: seenKeys.size,
    windowStart,
    windowEnd: today,
    volumeUnit,
    sections,
  };
}

function StrengthPanel({ strength, onSync, syncing, sourceState = "ok" }: { strength: Snapshot["strengthTraining"]; onSync: () => void; syncing: boolean; sourceState?: DashboardResponse["strengthState"] }) {
  const workouts = [...strength.workouts].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const latest = workouts[0];
  const currentWeek = strength.weeklyTrend[strength.weeklyTrend.length - 1];
  const previousWeek = strength.weeklyTrend[strength.weeklyTrend.length - 2];
  const comparison = weekComparisonLabel(currentWeek, previousWeek);
  const comparisonReason = weekComparisonReason(currentWeek, previousWeek);
  // Tag beside 本周负荷: a week known to miss sets is 不完整; a week whose
  // whole-week coverage is merely unconfirmed is 未确认.
  const currentUnmeasured = currentWeek?.unmeasuredCompletedSets ?? 0;
  const currentWeekTag = currentWeek === undefined || weekIsComparable(currentWeek)
    ? null
    : currentUnmeasured > 0 ? "不完整" : "未确认";

  return (
    <section className="strength-panel" aria-labelledby="strength-title">
      <div className="section-heading">
        <div><p className="section-kicker">训练记录</p><h2 id="strength-title">力量训练</h2></div>
        <span className="record-count">{currentWeek?.sessions ?? 0} 次 / 本周</span>
      </div>
      <div className="strength-sync-row">
        <span>{strength.updatedAt ? `训练数据更新于 ${updatedLabel(strength.updatedAt)}` : "训练数据尚未同步"}</span>
        <button className="sync-button" type="button" aria-label="同步训练记录" onClick={onSync} disabled={syncing}>{syncing ? "◐ 同步中…" : "同步训练"}</button>
      </div>
      {latest ? (
        <>
          {/* LIFE-DESIGN-001-B1B shrink: the default layer keeps the
              source-limited this-week count (heading above), the most
              recent training and the record entry (sync row above).
              The traceable detail — latest session volume/sets, this
              week's load, the week-over-week comparison and its
              explanation — moves to the expanded layer below; the
              same facts keep their full home in 历史/趋势. */}
          <p className="strength-latest-line">最近一次：{dateLabel(latest.date)} · {ROUTINE_LABELS[latest.routine]} · {latest.status === "active" ? "进行中" : durationLabel(latest.durationMinutes)}</p>
          <details className="strength-details-fold">
            <summary aria-label="展开力量训练明细">训练明细</summary>
            <div className="strength-latest">
              <div className={`routine-badge routine-${latest.routine}`}><span>{dateLabel(latest.date)}</span><strong>{ROUTINE_LABELS[latest.routine]}</strong></div>
              <div className="strength-primary"><span>{latest.status === "active" ? "当前已完成训练量" : "总训练量"}</span><strong>{volumeLabel(latest.totalVolume)} <small>{latest.unit}</small></strong><p>{latest.completedSets}/{latest.totalSets} 组 · {durationLabel(latest.durationMinutes)}</p></div>
            </div>
            <div className="strength-week">
              <div><span>本周负荷</span><strong>{volumeLabel(currentWeek?.volume ?? 0)} {strength.displayUnit}{currentWeekTag ? <small className="incomplete-tag">{currentWeekTag}</small> : null}</strong></div>
              <div><span>对比上周</span><strong>{comparison}</strong></div>
            </div>
            <p className="strength-note">{comparisonReason ?? "仅计算已完成且同时填写重量与次数的组。"}</p>
          </details>
        </>
      ) : <StateNotice {...strengthSourceState(sourceState, strength.note)} />}
      <ProvenanceNote id="strengthPanel" missingNow={[strength.updatedAt ? null : "训练快照尚未同步", currentWeek ? null : "本周周汇总", previousWeek ? null : "上周周汇总", comparisonReason].filter(Boolean).join("；") || "无已知的（20 场样本外未知）"} />
    </section>
  );
}

// H4.6 肌群区：per-muscle training facts from the strength snapshot,
// presented as three factual groups under the existing 7-day window:
// trained inside the window, trained earlier in the snapshot, and not
// seen in this snapshot. Group identity rides on the heading text, its
// symbol and its position in the list — never on color alone (the
// owner is color-vision deficient). Inside the two trained groups rows
// are ordered by last trained date descending (most recent first): a
// record of what happened, not a suggestion of what to train next —
// the longest-ago muscles are deliberately NOT surfaced as a priority
// list. "Not seen" describes this snapshot only and is never worded as
// never-trained. No recovery percentage or conclusion is rendered
// anywhere: the reference-interval rule is undecided (see
// muscleStatus). Tapping a muscle row expands its source workouts in
// place; expanding or collapsing never remounts the list, so the
// scroll position and the group the row sits in stay put.
const MUSCLE_SECTION_HEADS: Record<"recent" | "older" | "unseen", { symbol: string; label: string }> = {
  recent: { symbol: "●", label: "近7天有记录" },
  older: { symbol: "◆", label: "更早的快照内记录" },
  unseen: { symbol: "○", label: "本快照未见记录" },
};

function MuscleRow({ group, volumeUnit, expanded, onToggle }: { group: MuscleGroupStatus; volumeUnit: "lb" | "kg"; expanded: boolean; onToggle: () => void }) {
  // 7-day capacity line: one decimal, in the aggregation's target unit.
  // A role with no measurable set reads "—"; a muscle with no
  // measurable set at all reads 容量未知 — never 0. Unmeasured and
  // unknown-unit sets are named as their own counts, not folded in.
  const volumeText = (value: number | null): string | null =>
    value === null ? null : value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const primaryVolume = volumeText(group.primaryVolume7d);
  const secondaryVolume = volumeText(group.secondaryVolume7d);
  const capacityNotes: string[] = [];
  if (group.volumeUnmeasuredSets7d > 0) capacityNotes.push(`另有 ${group.volumeUnmeasuredSets7d} 组未测容量`);
  if (group.volumeUnknownUnitSets7d > 0) capacityNotes.push(`另有 ${group.volumeUnknownUnitSets7d} 组单位未知，未计入容量`);
  const capacitySuffix = capacityNotes.length > 0 ? ` · ${capacityNotes.join(" · ")}` : "";
  const capacityLine = primaryVolume === null && secondaryVolume === null
    ? `近7天容量未知${capacitySuffix}`
    : `近7天容量 主要 ${primaryVolume === null ? "—" : `${primaryVolume} ${volumeUnit}`} · 次要 ${secondaryVolume === null ? "—" : `${secondaryVolume} ${volumeUnit}`}${capacitySuffix}`;
  return (
    <div className="muscle-row">
      <button type="button" className="muscle-row-head" aria-expanded={expanded} aria-label={`${group.muscle}的来源明细`} onClick={onToggle}>
        <span className="muscle-main">
          <strong>{group.muscle}</strong>
          {group.lastDate !== null ? (
            <span>最近训练 {dateLabel(group.lastDate)} · {group.daysSince === 0 ? "今天" : group.daysSince === 1 ? "昨天" : `${group.daysSince} 天前`}</span>
          ) : <span>本快照内未见已完成记录</span>}
        </span>
        <span className="muscle-facts">
          {group.lastDate !== null ? (
            <>
              <span>近7天 主要 {group.primarySets7d} 组 · 次要 {group.secondarySets7d} 组</span>
              <span>{capacityLine}</span>
            </>
          ) : <span>近7天 —</span>}
          <small>修复进度：参考间隔规则未定，无法判断恢复进度</small>
        </span>
        <span className="muscle-chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
      </button>
      {expanded ? (
        <div className="muscle-sources">
          {group.sources.length > 0 ? group.sources.map((source, index) => (
            <div className="muscle-source" key={`${source.workoutId}-${source.exerciseKey}-${index}`}>
              <div className="muscle-source-top">
                <span className="muscle-source-name">{source.exerciseName ?? source.exerciseKey}</span>
                {source.exerciseName !== null ? <small className="muscle-source-key">{source.exerciseKey}</small> : null}
                <span>{fullDateLabel(source.date)}</span>
                {source.inWindow ? null : <span className="muscle-source-badge">本窗口外</span>}
              </div>
              <p className="muscle-source-detail">
                场次 {source.workoutId} · 本肌群为{source.role === "primary" ? "主要" : "次要"} · 完成 {source.completedSets} 组 · 外加负荷 {volumeLabel(source.load)} {source.unit}
                {source.unmeasuredSets > 0 ? `（其中 ${source.unmeasuredSets} 组缺重量或次数，未计入负荷）` : ""}
              </p>
            </div>
          )) : <p className="muscle-source-empty">本快照内没有该肌群的来源记录。</p>}
        </div>
      ) : null}
    </div>
  );
}

function MuscleStatusPanel({ strength, strengthState }: { strength: StrengthTraining; strengthState: DashboardResponse["strengthState"] }) {
  const status = muscleStatus(strength.workouts, laTodayDateString());
  const [expandedMuscle, setExpandedMuscle] = useState<MuscleGroup | null>(null);
  const [unseenOpen, setUnseenOpen] = useState(false);
  const toggleMuscle = (muscle: MuscleGroup) => {
    setExpandedMuscle((current) => (current === muscle ? null : muscle));
  };
  const sectionBlock = (key: "recent" | "older") => {
    const groups = status.sections[key];
    if (groups.length === 0) return null;
    const head = MUSCLE_SECTION_HEADS[key];
    return (
      <div className="muscle-group-block">
        <h3 className="muscle-group-head"><span aria-hidden="true">{head.symbol}</span><span>{head.label}</span><span className="muscle-group-count">{groups.length} 个肌群</span></h3>
        <div className="muscle-list muscle-list-grouped">
          {groups.map((group) => (
            <MuscleRow key={group.muscle} group={group} volumeUnit={status.volumeUnit} expanded={expandedMuscle === group.muscle} onToggle={() => toggleMuscle(group.muscle)} />
          ))}
        </div>
      </div>
    );
  };
  return (
    <section className="history-section muscle-section" aria-labelledby="muscle-status-title">
      <div className="section-heading">
        <div><p className="section-kicker">训练记录 · 映射 v1</p><h2 id="muscle-status-title">肌群</h2></div>
        <span className="record-count">近7天 {dateLabel(status.windowStart)}–{dateLabel(status.windowEnd)}</span>
      </div>
      <p className="muscle-note">本区只汇总训练事实：练过哪个肌群、最近一次何时、近 7 天完成了多少组（主要与次要分开计，只计已完成组）。与 readiness 恢复分数无关，不是医学恢复测量。</p>
      <p className="muscle-note">数据来自最近同步的力量快照{strength.updatedAt ? `（更新于 ${updatedLabel(strength.updatedAt)}）` : ""}，只含快照内的训练记录，可能不完整。</p>
      <p className="muscle-note">点任意肌群行，可在原行展开它的来源场次：场次 ID、日期、动作、主要/次要归属与完成组数。近 7 天之外的来源标为「本窗口外」，不计入近 7 天组数。</p>
      <p className="muscle-note">近7天容量按肌群汇总：只计重量与次数双全的已完成组，重量先统一换算再相加（1 lb = 0.45359237 kg），主要与次要分开计；同一动作关联多个肌群时在每个肌群重复计入，各肌群容量不可相加当作全身总容量。缺重量或次数的组只记组数、容量记未知，不当 0。</p>
      <ProvenanceNote id="muscle" missingNow={[status.unmappedKeys.length ? `无映射动作 ${status.unmappedKeys.length} 个` : null, status.sections.unseen.length ? `本快照未见 ${status.sections.unseen.length} 个肌群` : null, "修复进度规则未定"].filter(Boolean).join("；")} />
      {status.hasCompletedTraining ? (
        <>
          {sectionBlock("recent")}
          {sectionBlock("older")}
          {status.sections.unseen.length > 0 ? (
            <div className="muscle-group-block">
              <button type="button" className="muscle-group-toggle" aria-expanded={unseenOpen} aria-label="展开或收起本快照未见记录的肌群" onClick={() => setUnseenOpen((open) => !open)}>
                <span aria-hidden="true">{MUSCLE_SECTION_HEADS.unseen.symbol}</span>
                <span>{MUSCLE_SECTION_HEADS.unseen.label}</span>
                <span className="muscle-group-count">{status.sections.unseen.length} 个肌群</span>
                <span className="muscle-chevron" aria-hidden="true">{unseenOpen ? "▾" : "▸"}</span>
              </button>
              {unseenOpen ? (
                <div className="muscle-list muscle-list-grouped">
                  {status.sections.unseen.map((group) => (
                    <MuscleRow key={group.muscle} group={group} volumeUnit={status.volumeUnit} expanded={expandedMuscle === group.muscle} onToggle={() => toggleMuscle(group.muscle)} />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {status.seenKeyCount > 0 ? (
            <p className="muscle-note">
              动作映射覆盖 {status.mappedKeyCount}/{status.seenKeyCount}（映射表 v1）。
              {status.unmappedKeys.length > 0 ? <> 其中尚无映射的动作 {status.unmappedKeys.length} 个：{status.unmappedKeys.join("、")}——未猜测归属，不计入任何肌群。</> : null}
            </p>
          ) : null}
        </>
      ) : strength.workouts.length === 0 ? (
        <StateNotice {...muscleSourceState(strengthState, strength.note)} />
      ) : (
        <StateNotice kind="empty" text={emptyStateLine("快照中确实尚无已完成的训练（进行中的训练与没有完成组的动作不计入）。完成一次训练并同步后，这里会显示各肌群的训练分布。")} />
      )}
    </section>
  );
}

type WhoopBand = "green" | "yellow" | "red" | "blue" | "slate";

interface WhoopScore {
  pct: number | null;
  display: string;
  band: WhoopBand;
  bandLabel: string;
  detail: string;
}

function percentBand(pct: number): WhoopBand {
  return pct >= 67 ? "green" : pct >= 34 ? "yellow" : "red";
}

function recoveryScore(readiness: Readiness | null): WhoopScore {
  if (!readiness || readiness.score === null) {
    return { pct: null, display: "—", band: "slate", bandLabel: "数据不足", detail: "信号不足，暂不评分" };
  }
  const pct = Math.round(readiness.score * 10);
  return {
    pct,
    display: String(pct),
    band: percentBand(pct),
    bandLabel: pct >= 67 ? "恢复良好" : pct >= 34 ? "恢复一般" : "需要恢复",
    // No visible caption: the status word is already the hero headline,
    // and repeating it under the ring is the kind of duplicate text the
    // owner flagged as clutter. The band label carries the glance value.
    detail: "",
  };
}

function hasSleepSession(snapshot: Snapshot): boolean {
  return snapshot.sleep.status !== "数据缺失" && actualSleepHours(snapshot.sleep) > 0;
}

function sleepScore(snapshot: Snapshot, readiness: Readiness | null): WhoopScore {
  const hours = actualSleepHours(snapshot.sleep);
  const detail = `${hours.toFixed(1)} 小时 · ${snapshot.sleep.bedtime}–${snapshot.sleep.wakeTime}`;
  if (!hasSleepSession(snapshot)) {
    return { pct: null, display: "—", band: "slate", bandLabel: "数据不足", detail: "昨晚睡眠未记录" };
  }
  // H1.3: a fallback earlier night is never scored as last night; the
  // ring says 数据不足 and names the real session date.
  const readinessDate = readiness?.date ?? snapshot.morningReference?.date ?? shiftDateStr(snapshot.dataDate, 1);
  if ((snapshot.sleepSessionDate ?? null) !== readinessDate) {
    return { pct: null, display: "—", band: "slate", bandLabel: "数据不足", detail: snapshot.sleepSessionDate ? `今晨无睡眠记录 · 最近一晚 ${snapshot.sleepSessionDate}` : "今晨无睡眠记录" };
  }
  const radarSleep = readiness?.radar.find((dimension) => dimension.key === "sleep");
  if (radarSleep) {
    // H1.8: a missing radar dimension is null on the server — no neutral
    // default exists to distrust; null simply means no sleep signal.
    if (radarSleep.score === null) {
      return { pct: null, display: "—", band: "slate", bandLabel: "数据不足", detail: `${detail} · 睡眠信号不足` };
    }
    const pct = Math.round(radarSleep.score * 10);
    return {
      pct,
      display: String(pct),
      band: percentBand(pct),
      bandLabel: pct >= 67 ? "睡眠充足" : pct >= 34 ? "睡眠一般" : "睡眠不足",
      detail,
    };
  }
  // Fallback without readiness: duration against the personal mean of the
  // stored sleep history (the same need estimate the server uses). Fewer
  // than 8 nights means no honest score.
  const history = snapshot.historySleeps.map((row) => row.totalHours);
  if (history.length >= 8) {
    const need = history.reduce((sum, value) => sum + value, 0) / history.length;
    const pct = Math.max(0, Math.min(100, Math.round((hours / Math.max(need, 0.1)) * 100)));
    return {
      pct,
      display: String(pct),
      band: percentBand(pct),
      bandLabel: pct >= 67 ? "睡眠充足" : pct >= 34 ? "睡眠一般" : "睡眠不足",
      detail,
    };
  }
  return { pct: null, display: "—", band: "slate", bandLabel: "数据不足", detail };
}

interface StrainFacts {
  hasRow: boolean;
  exerciseMinutes: number | null;
  activeKcal: number | null;
  steps: number | null;
  detail: string;
}

function strainFacts(snapshot: Snapshot): StrainFacts {
  // No strain score is shown — the third hero slot presents the data
  // date's own recorded activity facts instead of an empty ring. Only
  // that day's record counts: never splice in another day's activity,
  // and never treat a missing quantity as zero.
  const row = snapshot.historyDaily.find((daily) => daily.date === snapshot.dataDate);
  if (!row) {
    return { hasRow: false, exerciseMinutes: null, activeKcal: null, steps: null, detail: `${dateLabel(snapshot.dataDate)} 的活动记录缺失` };
  }
  const detail = [
    row.activeKcal === null ? "活动能量未记录" : `活动 ${Math.round(row.activeKcal)} kcal`,
    row.steps === null ? "步数未记录" : `${numberLabel(row.steps)} 步`,
  ].join(" · ");
  return { hasRow: true, exerciseMinutes: row.exerciseMinutes, activeKcal: row.activeKcal, steps: row.steps, detail };
}

interface StrainScore extends WhoopScore {
  computable: boolean;
  trimp: number | null;
  scoredSessions: number;
  totalSessions: number;
  hrMaxBpm: number | null;
  missingReason: string | null;
}

// Daily load score (definition adopted by the user 2026-10-17, "按学术
// 来"): Banister TRIMP (1991) — the published academic formula underneath
// this product class. WHOOP's Strain formula and Garmin/Firstbeat's EPOC
// model are both proprietary and unpublished, so neither can be copied;
// TRIMP can, exactly. Per session:
//   ΔHR   = (session average HR − resting HR) / (HRmax − resting HR)
//   TRIMP = duration (min) × ΔHR × 0.64 · e^(1.92 · ΔHR)   (men's constants)
// The day's sessions sum to the daily TRIMP. The 0–21 display is a
// saturating map, 21 × (1 − e^(−TRIMP/150)), banded by WHOOP's published
// ranges (Light 0–9 / Moderate 10–13 / High 14–17 / All Out 18–21) — the
// map and bands are presentation only; the score is TRIMP, never WHOOP's
// formula, and the raw TRIMP value stays visible in the ring detail.
// HRmax is the highest daily hr_max_bpm observed in the stored window;
// resting HR is the data date's own daily value (falling back to the
// snapshot's main value, which is that same day's). A session missing
// duration or average HR cannot be scored: it is counted in the detail,
// never silently dropped and never treated as zero load. When resting HR
// or HRmax is unavailable the score is not computed at all. Only workout
// sessions count — non-workout daily activity is not in this definition,
// and the detail says so on workout-free days. Self-contained so it can
// be extracted and run standalone, like sevenDayFacts below.
function strainScore(snapshot: Snapshot): StrainScore {
  const date = snapshot.dataDate;
  const sessions = snapshot.historyWorkouts.filter((workout) => workout.date === date);
  const dailyRow = snapshot.historyDaily.find((row) => row.date === date);
  const resting = dailyRow?.restingHr ?? snapshot.restingHr.value;
  const hrMaxValues = snapshot.historyDaily.flatMap((row) => (row.hrMax !== null && row.hrMax !== undefined ? [row.hrMax] : []));
  const hrMax = hrMaxValues.length ? Math.max(...hrMaxValues) : null;
  const notComputable = (bandLabel: string, detail: string, missingReason: string): StrainScore => ({
    computable: false, trimp: null, scoredSessions: 0, totalSessions: sessions.length, hrMaxBpm: hrMax,
    pct: null, display: "—", band: "slate", bandLabel, detail, missingReason,
  });
  if (resting === null) {
    return notComputable("数据不足", `${dateLabel(date)} 静息心率缺失，TRIMP 无法计算`, "静息心率缺失");
  }
  if (hrMax === null || hrMax <= resting) {
    return notComputable("待同步", "最高心率未同步，下次同步后自动计算", "最高心率未同步");
  }
  let trimp = 0;
  let scored = 0;
  for (const session of sessions) {
    if (session.durationMinutes === null || session.averageHr === null) continue;
    const delta = Math.min(1, Math.max(0, (session.averageHr - resting) / (hrMax - resting)));
    trimp += session.durationMinutes * delta * 0.64 * Math.exp(1.92 * delta);
    scored += 1;
  }
  if (sessions.length > 0 && scored === 0) {
    return notComputable("数据不足", `${dateLabel(date)} 的运动缺平均心率或时长，TRIMP 无法计算`, "运动缺心率或时长");
  }
  const value = Math.round(21 * (1 - Math.exp(-trimp / 150)) * 10) / 10;
  const band: WhoopBand = value < 10 ? "blue" : value < 14 ? "green" : value < 18 ? "yellow" : "red";
  const bandLabel = value < 10 ? "轻负荷" : value < 14 ? "中等负荷" : value < 18 ? "高负荷" : "全力以赴";
  // Caption stays to the number itself; the HRmax provenance lives in
  // the collapsed 负荷口径 note (hrMaxBpm below), not under the ring.
  const parts = [`TRIMP ${Math.round(trimp)} · ${scored} 次运动`];
  if (sessions.length > scored) parts.push(`另 ${sessions.length - scored} 次缺心率/时长未计入`);
  if (sessions.length === 0) {
    const exercise = dailyRow?.exerciseMinutes;
    parts.push(exercise !== null && exercise !== undefined && exercise > 0
      ? `当日运动 ${Math.round(exercise)} 分钟无单次心率记录，未计入`
      : "当日无运动记录");
  }
  return {
    computable: true, trimp, scoredSessions: scored, totalSessions: sessions.length, hrMaxBpm: hrMax,
    pct: Math.round((value / 21) * 100), display: value.toFixed(1), band, bandLabel,
    detail: parts.join(" · "), missingReason: null,
  };
}

function mondayOf(date: string): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  const weekday = parsed.getUTCDay();
  parsed.setUTCDate(parsed.getUTCDate() + (weekday === 0 ? -6 : 1 - weekday));
  return parsed.toISOString().slice(0, 10);
}

function shiftDateStr(date: string, days: number): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

interface WeekLoadWindow {
  sessions: number;
  strengthSessions: number;
  healthKitSessions: number;
  durationMinutes: number | null;
  strengthDurationMinutes: number | null;
  healthKitDurationMinutes: number | null;
  strengthVolume: number;
}

interface WeekDayFact {
  date: string;
  exerciseMinutes: number | null;
  steps: number | null;
  sleepHours: number | null;
  sessions: number;
}

interface WeekLoad {
  band: WhoopBand;
  verdict: string;
  detail: string;
  sufficient: boolean;
  reasons: string[];
  previousDetail: string;
  current: WeekLoadWindow;
  previous: WeekLoadWindow;
  sessionsChangePct: number | null;
  durationChangePct: number | null;
  volumeChangePct: number | null;
  dayFacts: WeekDayFact[];
}

const LB_TO_KG = 0.45359237;

function volumeInDisplayUnit(volume: number, unit: "lb" | "kg", displayUnit: "lb" | "kg"): number {
  if (unit === displayUnit) return volume;
  return unit === "lb" ? volume * LB_TO_KG : volume / LB_TO_KG;
}

// H-LOAD-001 (rework): this week's load next to the recovery signals, with
// a three-tier verdict. Both windows are explicit same-span date ranges —
// this week mondayOf(dataDate)..dataDate and the same span shifted 7 days
// back — and every fact comes from session-level records: HealthKit
// workout sessions plus completed strength workouts from 训练记录. HK
// records carry only id/date/type/duration — no start/end instants and no
// cross-source link id — so a same-day HK strength session and a completed
// strength workout cannot be proven to be the same session: instead of
// merging them, the overlap downgrades the whole comparison to data
// insufficient (no percentage, no verdict), while both sides' known facts
// stay visible. Any coverage gap in either window — a missing or
// duplicated daily row, an unsynced or partially measured strength week, a
// session without a duration — means no percentage and no verdict, never
// a guessed one. Percentages are only computed per metric when both
// windows are complete and last week's value is above zero. The
// snapshot-level coverageIncomplete flag has no locatable detail (no
// query, no date), so when it is set and no concrete window gap was
// found it still downgrades the comparison conservatively — an
// unlocated gap must never be asserted to sit outside the windows.
function weekLoad(snapshot: Snapshot, readiness: Readiness | null): WeekLoad {
  const weekStart = mondayOf(snapshot.dataDate);
  const prevStart = shiftDateStr(weekStart, -7);
  const elapsedDays = Math.round((Date.parse(`${snapshot.dataDate}T12:00:00Z`) - Date.parse(`${weekStart}T12:00:00Z`)) / 86_400_000) + 1;
  const currentDates = Array.from({ length: elapsedDays }, (_, index) => shiftDateStr(weekStart, index));
  const previousDates = Array.from({ length: elapsedDays }, (_, index) => shiftDateStr(prevStart, index));
  const strength = snapshot.strengthTraining;
  const reasons: string[] = [];
  const addReason = (reason: string) => { if (!reasons.includes(reason)) reasons.push(reason); };

  // The snapshot-level coverageIncomplete flag carries no locatable
  // detail: it does not say which query or which day is incomplete.
  // Concrete gaps inside the two comparison windows are named below —
  // which dates lack a daily row, which window metric is null, which
  // strength week lacks whole-week coverage. The flag itself is applied
  // after every window check (see the coverage downgrade next to the
  // sufficiency gate): with no verifiable way to place the gap outside
  // the windows, it downgrades the comparison instead of being waved
  // through as irrelevant.

  // Daily coverage: every enumerated date in both windows must appear in
  // historyDaily exactly once.
  const dailyCounts = new Map<string, number>();
  for (const row of snapshot.historyDaily) dailyCounts.set(row.date, (dailyCounts.get(row.date) ?? 0) + 1);
  const checkDaily = (dates: string[], label: string) => {
    const missing = dates.filter((date) => !dailyCounts.has(date));
    if (missing.length) addReason(`${label}每日记录缺 ${missing.join("、")}`);
    const duplicated = dates.filter((date) => (dailyCounts.get(date) ?? 0) > 1);
    if (duplicated.length) addReason(`${label}每日记录 ${duplicated.join("、")} 重复`);
    // A present row whose exercise minutes were never recorded is a
    // concrete gap in a metric this panel shows per day — name the
    // dates instead of a blanket "not synced yet".
    const noExercise = dates.filter((date) => {
      const row = snapshot.historyDaily.find((daily) => daily.date === date);
      return row !== undefined && row.exerciseMinutes === null;
    });
    if (noExercise.length) addReason(`${label}${noExercise.map((date) => dateLabel(date)).join("、")} 运动分钟未记录`);
  };
  checkDaily(currentDates, "本周");
  checkDaily(previousDates, "上周同期");

  // Strength completeness per window week: the weeklyTrend entry for the
  // week the window starts in must exist, carry confirmed whole-week
  // coverage and both set counts, contain no unmeasured completed set, and
  // agree with the workouts list on the whole week's completed sessions —
  // otherwise the (capped) list cannot prove the window is complete.
  if (strength.updatedAt === null) {
    addReason("力量训练尚未同步");
  } else {
    const checkStrengthWeek = (start: string, label: string) => {
      const week = strength.weeklyTrend.find((entry) => entry.weekStart === start);
      if (!week) { addReason(`${label}力量周汇总缺失`); return; }
      if (week.coverageComplete !== true) addReason(`${label}力量整周覆盖未确认`);
      if (week.measuredCompletedSets === undefined || week.unmeasuredCompletedSets === undefined) {
        addReason(`${label}力量已完成组计数缺失`);
      } else if (week.unmeasuredCompletedSets > 0) {
        addReason("部分已完成组缺重量或次数，负荷不完整");
      }
      const weekEnd = shiftDateStr(start, 6);
      const listed = strength.workouts.filter((workout) => workout.status === "completed" && workout.date >= start && workout.date <= weekEnd).length;
      if (listed !== week.sessions) addReason("力量训练列表与整周汇总不一致，无法证明同窗完整");
    };
    checkStrengthWeek(weekStart, "本周");
    checkStrengthWeek(prevStart, "上周");
  }

  const windowFacts = (dates: string[], label: string): WeekLoadWindow => {
    const inWindow = new Set(dates);
    const strengthDone = strength.workouts.filter((workout) => workout.status === "completed" && inWindow.has(workout.date));
    // No cross-source dedup: every HK session is kept and counted. An HK
    // record has no start/end instant or link id, so when a date carries
    // both a completed strength workout and an HK strength session the
    // pair is ambiguous — flag it and let the sufficiency gate downgrade
    // instead of silently dropping one side.
    const hkAll = snapshot.historyWorkouts.filter((session) => inWindow.has(session.date));
    const strengthDates = new Set(strengthDone.map((workout) => workout.date));
    const hkStrengthDates = new Set(hkAll.filter((session) => session.type.toLowerCase().includes("strength")).map((session) => session.date));
    for (const date of strengthDates) {
      if (hkStrengthDates.has(date)) {
        addReason(`${dateLabel(date)} 两处力量记录归属未确认`);
      }
    }
    const strengthDuration = strengthDone.some((workout) => workout.durationMinutes === null)
      ? null
      : strengthDone.reduce((sum, workout) => sum + (workout.durationMinutes ?? 0), 0);
    if (strengthDuration === null) addReason(`${label}有力量场次时长缺失，时长不完整`);
    const hkDuration = hkAll.some((session) => session.durationMinutes === null)
      ? null
      : hkAll.reduce((sum, session) => sum + (session.durationMinutes ?? 0), 0);
    if (hkDuration === null) addReason(`${label}有训练时长缺失，时长不完整`);
    return {
      sessions: strengthDone.length + hkAll.length,
      strengthSessions: strengthDone.length,
      healthKitSessions: hkAll.length,
      durationMinutes: strengthDuration === null || hkDuration === null ? null : strengthDuration + hkDuration,
      strengthDurationMinutes: strengthDuration,
      healthKitDurationMinutes: hkDuration,
      strengthVolume: strengthDone.reduce((sum, workout) => sum + volumeInDisplayUnit(workout.totalVolume, workout.unit, strength.displayUnit), 0),
    };
  };
  const current = windowFacts(currentDates, "本周");
  const previous = windowFacts(previousDates, "上周同期");

  // Coverage downgrade (H-LOAD-001 / H-SYNC-DIVERGE-001; H0.1 note:
  // this comparison spans daily rows, exercise minutes, and workout
  // sessions together, so it is a genuinely MULTI-field aggregate and
  // may keep reading the server-derived coverageIncomplete summary —
  // that boolean is never a single-field judgement): every concrete
  // check above passed, yet the source still reports incomplete coverage
  // somewhere unlocatable. The comparison is downgraded — no percentage,
  // no verdict — with the reason stated plainly, instead of claiming the
  // gap lies outside the windows when nothing can prove that.
  if (snapshot.coverageIncomplete && reasons.length === 0) {
    addReason("来源覆盖不完整且无法定位缺口日期，无法确认本周对比");
  }

  const sufficient = reasons.length === 0;
  const pctChange = (now: number, before: number): number | null => (sufficient && before > 0 ? ((now - before) / before) * 100 : null);
  const sessionsChangePct = pctChange(current.sessions, previous.sessions);
  const durationChangePct = current.durationMinutes !== null && previous.durationMinutes !== null
    ? pctChange(current.durationMinutes, previous.durationMinutes)
    : null;
  const volumeChangePct = pctChange(current.strengthVolume, previous.strengthVolume);
  // Per-day facts for the 7 completed days ending at dataDate, taken
  // from records the snapshot already carries (daily rows, sleep
  // sessions, workout sessions from both sources). The server keeps
  // only today's readiness score, so a day-by-day recovery strip would
  // be six holes out of seven; these facts are what those days actually
  // contain. A missing row or metric stays null — never 0, never a copy
  // of another day.
  const dayFacts: WeekDayFact[] = Array.from({ length: 7 }, (_, index) => {
    const date = shiftDateStr(snapshot.dataDate, index - 6);
    const daily = snapshot.historyDaily.find((row) => row.date === date);
    const sleepRow = snapshot.historySleeps.filter((row) => row.date === date).at(-1);
    const sessions = snapshot.historyWorkouts.filter((session) => session.date === date).length
      + strength.workouts.filter((workout) => workout.status === "completed" && workout.date === date).length;
    return {
      date,
      exerciseMinutes: daily?.exerciseMinutes ?? null,
      steps: daily?.steps ?? null,
      sleepHours: sleepRow ? sleepRow.totalHours : null,
      sessions,
    };
  });
  // Previous-week absolutes (H-LOAD-001 / H-SYNC-DIVERGE-001): the
  // first-screen detail line stays compact (this week + percentages),
  // while last week's same-span values — sessions, duration, strength
  // volume from the session windows, plus exercise minutes and steps
  // summed from the daily rows — are carried here for the expandable
  // detail area, labelled with their exact window. A metric whose daily
  // rows are missing or null in that window is "未记录", never summed
  // over the days that happen to exist.
  const dailySums = (dates: string[]): { exerciseMinutes: number | null; steps: number | null } => {
    let exerciseMinutes: number | null = 0;
    let steps: number | null = 0;
    for (const date of dates) {
      const row = snapshot.historyDaily.find((daily) => daily.date === date);
      if (!row || row.exerciseMinutes === null) exerciseMinutes = null;
      else if (exerciseMinutes !== null) exerciseMinutes += row.exerciseMinutes;
      if (!row || row.steps === null) steps = null;
      else if (steps !== null) steps += row.steps;
    }
    return { exerciseMinutes, steps };
  };
  const previousDaily = dailySums(previousDates);
  const previousDetail = `上周同期（${dateLabel(prevStart)}–${dateLabel(shiftDateStr(snapshot.dataDate, -7))}）：训练 ${previous.sessions} 次 · 时长 ${previous.durationMinutes === null ? "不完整" : `${Math.round(previous.durationMinutes)} 分钟`} · 力量 ${previous.strengthSessions} 次 · 容量 ${volumeLabel(previous.strengthVolume)} ${strength.displayUnit} · 运动 ${previousDaily.exerciseMinutes === null ? "未记录" : `${Math.round(previousDaily.exerciseMinutes)} 分钟`} · 步数 ${previousDaily.steps === null ? "未记录" : `${volumeLabel(previousDaily.steps)} 步`}`;
  const facts = { sufficient, reasons, previousDetail, current, previous, sessionsChangePct, durationChangePct, volumeChangePct, dayFacts };

  const hrvZ = readiness?.components.find((component) => component.key === "hrv")?.zScore ?? null;
  const restingZ = readiness?.components.find((component) => component.key === "restingHr")?.zScore ?? null;
  const debt = readiness?.sleepDebtHours ?? null;
  const pctText = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value)}%`;
  // One compact line: this week's numbers, then the week-over-week
  // deltas. The previous week's absolutes live in previousDetail (the
  // expandable area under this line) and the recovery figure already
  // headlines the hero, so neither is restated here. A metric whose
  // previous window is a genuine zero gets "无基数" instead of an
  // invented percentage.
  const factsDetail = (withPct: boolean): string => {
    const main = `本周 ${current.sessions} 次 · ${current.durationMinutes === null ? "时长不完整" : `${Math.round(current.durationMinutes)} 分钟`} · 力量 ${current.strengthSessions} 次 · 容量 ${volumeLabel(current.strengthVolume)} ${strength.displayUnit}`;
    if (!withPct) return main;
    const changes: string[] = [];
    if (sessionsChangePct !== null) changes.push(`次数 ${pctText(sessionsChangePct)}`);
    else if (previous.sessions === 0) changes.push("次数无基数");
    if (durationChangePct !== null) changes.push(`时长 ${pctText(durationChangePct)}`);
    else if (previous.durationMinutes === 0) changes.push("时长无基数");
    if (volumeChangePct !== null) changes.push(`容量 ${pctText(volumeChangePct)}`);
    else if (previous.strengthVolume === 0) changes.push("容量无基数");
    return changes.length ? `${main} · 较上周 ${changes.join(" · ")}` : main;
  };

  if (!sufficient) {
    const knownParts = [
      `本周已知 ${current.sessions} 次`,
      current.durationMinutes === null ? "时长不完整" : `${Math.round(current.durationMinutes)} 分钟`,
    ];
    if (strength.updatedAt !== null) knownParts.push(`力量 ${current.strengthSessions} 次 · 容量 ${volumeLabel(current.strengthVolume)} ${strength.displayUnit}`);
    // The blocking reasons are stated once, here in the detail line;
    // the header verdict stays a short label instead of repeating the
    // first reason a second time.
    knownParts.push(`未比较：${reasons.join("；")}`);
    return { band: "slate", verdict: "数据不足，暂不比较", detail: knownParts.join(" · "), ...facts };
  }
  if (!readiness || readiness.score === null) {
    return { band: "slate", verdict: "恢复数据不足，先不下结论", detail: factsDetail(true), ...facts };
  }
  const detail = factsDetail(true);
  const recoveryWorsening = (hrvZ !== null && hrvZ < 0) || (restingZ !== null && restingZ < 0);
  if (readiness.score < 2
    || (hrvZ !== null && restingZ !== null && hrvZ <= -1 && restingZ <= -0.5)
    || (debt !== null && debt >= 5)
    || (durationChangePct !== null && durationChangePct >= 40 && recoveryWorsening)) {
    return { band: "red", verdict: "该歇了：恢复跟不上，今天休息或只做轻活动", detail, ...facts };
  }
  if ((durationChangePct !== null && durationChangePct >= 20)
    || (hrvZ !== null && hrvZ <= -0.5)
    || (debt !== null && debt >= 3)) {
    return { band: "yellow", verdict: "负荷偏高：今天降强度、早点睡", detail, ...facts };
  }
  if (readiness.confidence === "低") {
    return { band: "slate", verdict: "恢复置信度低，先不下结论", detail, ...facts };
  }
  return { band: "green", verdict: "状态稳定，可以按计划训练", detail, ...facts };
}

type SevenDayMetricKey = "exerciseMinutes" | "steps" | "hrvMs" | "restingHr";

interface SevenDayMetricDef {
  key: SevenDayMetricKey;
  label: string;
  unit: string;
  digits: number;
}

interface SevenDayCell {
  date: string;
  value: number | null;
  conflict: boolean;
}

interface SevenDayFactsResult {
  metric: SevenDayMetricDef;
  metrics: SevenDayMetricDef[];
  days: SevenDayCell[];
  covered: number;
  boundaryOk: boolean;
  boundaryNote: string | null;
  coverageIncomplete: boolean;
}

// Today's America/Los_Angeles calendar date as YYYY-MM-DD, computed via
// Intl so DST transitions and the LA midnight boundary are handled by
// the platform tz database. `now` is injectable so the computation stays
// testable around midnight and across DST; production callers use the
// default (the current instant).
function laTodayDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const part = (type: string): string => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// H-LOAD-001-D1: the seven-day facts strip. Pure derivation over the
// already-legal historyDaily rows only — no new data path, no scoring.
// The window is the 7 consecutive America/Los_Angeles calendar dates
// ending at dataDate (historyDaily dates are already LA calendar dates,
// so plain calendar arithmetic on the date strings is DST-safe). A day
// with no row, or a row whose metric is null, is a gap — never filled
// with 0 or interpolated; a real 0 is a value and counts as covered.
// Duplicate rows for one date: identical metric values dedupe to that
// value; any disagreement (including value vs null) marks the day
// conflict/unavailable — never summed, never max-picked. covered counts
// only days carrying a usable value. The boundary is unsatisfied when
// dataDate is not a real calendar date (no window can be anchored),
// when dataDate itself has no daily row (that day is not complete), or
// when dataDate has not strictly ended yet — a row for LA today is
// partial data for a day still in progress, and a future dataDate is a
// boundary anomaly; having a row never by itself proves the day ended.
// todayLa is the caller's LA today (see laTodayDateString); this
// function never reads the system clock, so it stays testable. The raw
// per-day values are still presented in every unsatisfied case, with
// the boundary note as the warning. Sleep is NOT offered: the legacy
// historySleeps totalHours basis is unproven. Self-contained so
// repo-side validate-seven-day-facts.mjs can extract it by name and
// run it standalone over synthetic fixtures.
function sevenDayFacts(
  historyDaily: Array<Pick<Daily, "date" | "steps" | "exerciseMinutes" | "hrvMs" | "restingHr">>,
  dataDate: string,
  coverageIncomplete: boolean,
  metricKey: SevenDayMetricKey,
  todayLa: string,
): SevenDayFactsResult {
  const defs: Record<SevenDayMetricKey, Omit<SevenDayMetricDef, "key">> = {
    exerciseMinutes: { label: "运动分钟", unit: "分钟", digits: 0 },
    steps: { label: "步数", unit: "步", digits: 0 },
    hrvMs: { label: "HRV", unit: "ms", digits: 1 },
    restingHr: { label: "静息心率", unit: "bpm", digits: 1 },
  };
  const metric: SevenDayMetricDef = { key: metricKey, ...defs[metricKey] };
  const metrics: SevenDayMetricDef[] = (Object.keys(defs) as SevenDayMetricKey[]).map((key) => ({ key, ...defs[key] }));
  const isRealDate = (value: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const candidate = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(candidate.getTime()) && candidate.toISOString().slice(0, 10) === value;
  };
  const validDate = isRealDate(dataDate);
  if (!validDate) {
    return {
      metric, metrics, days: [], covered: 0, boundaryOk: false,
      boundaryNote: `数据日期「${dataDate}」不合法，近 7 天窗口无法确定。`,
      coverageIncomplete,
    };
  }
  const shift = (date: string, days: number): string => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return shifted.toISOString().slice(0, 10);
  };
  const dates = Array.from({ length: 7 }, (_, index) => shift(dataDate, index - 6));
  const valuesByDate = new Map<string, Array<number | null>>();
  for (const row of historyDaily) {
    const list = valuesByDate.get(row.date) ?? [];
    list.push(row[metricKey]);
    valuesByDate.set(row.date, list);
  }
  const days: SevenDayCell[] = dates.map((date) => {
    const distinct = [...new Set(valuesByDate.get(date) ?? [])];
    if (distinct.length > 1) return { date, value: null, conflict: true };
    return { date, value: distinct[0] ?? null, conflict: false };
  });
  const covered = days.filter((day) => !day.conflict && day.value !== null).length;
  const hasEndRow = valuesByDate.has(dataDate);
  // Complete-day boundary: the end day must exist AND have strictly
  // ended, i.e. dataDate is before LA today. dataDate === todayLa means
  // the day is still in progress (partial); dataDate after todayLa is a
  // future-date anomaly. An unusable todayLa can never prove the day
  // ended, so it also fails the boundary.
  const boundaryOk = hasEndRow && isRealDate(todayLa) && dataDate < todayLa;
  let boundaryNote: string | null = null;
  if (!boundaryOk) {
    if (!hasEndRow) boundaryNote = "当天尚无每日记录，不作完整趋势。";
    else if (!isRealDate(todayLa)) boundaryNote = "无法确认数据日期是否已结束，以下逐日值不作为完整趋势。";
    else if (dataDate === todayLa) boundaryNote = "数据日期为今天，当天尚未结束，以下逐日值为当日未完整数据，不作为完整趋势。";
    else boundaryNote = "数据日期在未来，日期边界异常，以下逐日值不作为完整趋势。";
  }
  return {
    metric, metrics, days, covered, boundaryOk, boundaryNote,
    coverageIncomplete,
  };
}

// H-SWIM-VIS-001: per-day swim presentation derived from the already-
// stored snapshot rows only — no new data path, no formula change.
//
// Partial semantics (A 部分语义）: a day's known subset is NEVER
// presented as the complete total. The info record keeps the known
// and unknown components apart:
// - meters: the day's historyDaily swimMeters when it is a real
//   value (> 0); otherwise null — including the case where swim
//   sessions exist but the daily distance is null (the day still
//   gets a visible count entry; no distance is fabricated, and no
//   session-distance sum is dressed up as the day total).
// - minutes: the summed KNOWN durationMinutes of that date's swim
//   workouts, rounded to an integer; null when no swim that day has
//   a known duration （时长未知） — an unknown duration is never 0.
// - sessionCount / unknownDurationCount / unknownDistanceCount:
//   how many swim sessions the date carries and how many of them
//   lack a duration / a distance, so the labels can mark partial
//   （已知 + 另有未知） instead of silently totalling the known part.
// A date enters the map when its daily row carries a real swim
// distance OR it has swim sessions; a true daily 0 (and no sessions)
// never enters. Non-swim workouts never contribute.
export interface SwimDayInfo {
  meters: number | null;
  minutes: number | null;
  sessionCount: number;
  unknownDurationCount: number;
  unknownDistanceCount: number;
}

function swimInfoByDate(
  historyDaily: Array<Pick<Daily, "date" | "swimMeters">>,
  historyWorkouts: HistoryWorkout[],
): Map<string, SwimDayInfo> {
  const sessionsByDate = new Map<string, HistoryWorkout[]>();
  for (const workout of historyWorkouts) {
    if (!isSwimWorkout(workout.type)) continue;
    const list = sessionsByDate.get(workout.date) ?? [];
    list.push(workout);
    sessionsByDate.set(workout.date, list);
  }
  const dailyMeters = new Map<string, number>();
  for (const row of historyDaily) {
    if (row.swimMeters === null || row.swimMeters <= 0) continue;
    dailyMeters.set(row.date, row.swimMeters);
  }
  const result = new Map<string, SwimDayInfo>();
  const dates = new Set<string>([...dailyMeters.keys(), ...sessionsByDate.keys()]);
  for (const date of dates) {
    const sessions = sessionsByDate.get(date) ?? [];
    const knownDurations = sessions
      .map((workout) => workout.durationMinutes)
      .filter((value): value is number => value !== null);
    result.set(date, {
      meters: dailyMeters.get(date) ?? null,
      minutes: knownDurations.length ? Math.round(knownDurations.reduce((sum, value) => sum + value, 0)) : null,
      sessionCount: sessions.length,
      unknownDurationCount: sessions.length - knownDurations.length,
      unknownDistanceCount: sessions.filter((workout) => workout.distanceMeters === null).length,
    });
  }
  return result;
}

function swimDayLabel(info: SwimDayInfo): string {
  if (info.meters !== null) return `游泳 ${numberLabel(info.meters)} 米`;
  return `游泳 ${info.sessionCount} 次`;
}

function swimDayDetail(info: SwimDayInfo): string {
  const distancePart = info.meters !== null
    ? info.unknownDistanceCount > 0
      ? `游泳 ${numberLabel(info.meters)} 米（已知，另有记录距离未知）`
      : `游泳 ${numberLabel(info.meters)} 米`
    : `游泳 ${info.sessionCount} 次 · 距离 —`;
  if (info.sessionCount === 0) return `${distancePart} · 时长未知`;
  if (info.minutes === null) return `${distancePart} · 时长未知（共 ${info.sessionCount} 次）`;
  if (info.unknownDurationCount > 0) {
    return `${distancePart} · 时长已知 ${info.minutes} 分（共 ${info.sessionCount} 次，${info.unknownDurationCount} 次时长未知）`;
  }
  return `${distancePart} · ${info.minutes} 分`;
}

// H-SWIM-VIS-001: the 近7天 swim subtotal for the today page workout
// line, over the CALLER's window dates — a 7-CALENDAR-day window
// anchored on dataDate, shared with the seven-day facts strip (never
// "the last 7 daily rows": on sparse weeks those are not 7 calendar
// days). meters sums the known distanceMeters values only, and when
// some swims in the window have no distance the label marks the sum
// as the known part （已知 X 米，另有 M 次距离未知） instead of calling
// it the total; a window of distance-less swims still shows its
// count without inventing a 0 米 total. label is empty when count
// is 0.
function swimWeekSummary(
  historyWorkouts: HistoryWorkout[],
  dates: string[],
): { count: number; meters: number; metersKnown: boolean; unknownDistanceCount: number; label: string } {
  const dateSet = new Set(dates);
  const swims = historyWorkouts.filter((workout) => dateSet.has(workout.date) && isSwimWorkout(workout.type));
  const count = swims.length;
  const knownDistances = swims
    .map((workout) => workout.distanceMeters)
    .filter((value): value is number => value !== null);
  const meters = knownDistances.reduce((sum, value) => sum + value, 0);
  const metersKnown = knownDistances.length > 0;
  const unknownDistanceCount = count - knownDistances.length;
  const label = count === 0
    ? ""
    : !metersKnown
      ? `近7天游泳 ${count} 次 · 距离未知`
      : unknownDistanceCount > 0
        ? `近7天游泳 ${count} 次 · 已知 ${numberLabel(meters)} 米（另有 ${unknownDistanceCount} 次距离未知）`
        : `近7天游泳 ${count} 次 · 共 ${numberLabel(meters)} 米`;
  return { count, meters, metersKnown, unknownDistanceCount, label };
}

// ---------------------------------------------------------------------------
// H-SEASON-TAB-001 （季节专项 · 游泳版）: everything in this block is a
// pure derivation over the stored snapshot — the swimDetail the refresh
// pipeline now carries on each swimming workout row (session totals +
// per-lap segments). No score, formula, or readiness input changes;
// the today page renders nothing from this block.
//
// Calibers (single definitions, shared by cards, trends, and the
// recent-vs-average row):
// - pace (配速） = durationMinutes ÷ distanceMeters × 100, in
//   min/100m, from the SESSION totals (active duration and recorded
//   distance) — the same basis the owner's health-cli checks use.
//   Per-lap times never feed the pace: wall-rest time belongs to no
//   lap, so lap durations sum to less than the session duration.
// - strokes per lap （单趟平均划数） = totalStrokes ÷ lapCount, using
//   the record's own lap count; when lapCount is absent it falls back
//   to the stored segment count; with neither, it stays unknown.
// - lapCount / lapLengthMeters fall back the same way: the record's
//   own values first, then the segments (count, and the session
//   distance ÷ count for the length); still unknown → null, shown
//   as —, never guessed.
// - personal bests: fastest pace (minimum), longest distance
//   (maximum), lowest strokes per lap (minimum); ties keep the
//   earliest session.
// - recent vs trailing-30-day mean: the window is the 30 calendar
//   days ending at the latest swim's own date (anchored on the data,
//   not on today), the latest swim included; deltas are latest minus
//   mean. Direction words are fixed text （更快/更慢， 更少/更多，
//   更长/更短） paired with ▲▼ symbols and signed numbers — meaning
//   never rides on color alone.
interface SeasonSwimSession {
  id: string;
  date: string;
  distanceMeters: number | null;
  durationMinutes: number | null;
  energyKcal: number | null;
  averageHr: number | null;
  maxHr: number | null;
  totalStrokes: number | null;
  lapCount: number | null;
  lapLengthMeters: number | null;
  paceMinPer100m: number | null;
  strokesPerLap: number | null;
  segments: Array<{ durationSeconds: number; strokes: number | null; averageHr: number | null }> | null;
}

interface SeasonSwimDecay {
  lapCount: number;
  fastest: { index: number; seconds: number };
  slowest: { index: number; seconds: number };
  firstHalfAvgSeconds: number;
  secondHalfAvgSeconds: number;
  decayPercent: number;
  midNote: string;
  text: string;
}

interface SeasonSwimSummary {
  sessions: SeasonSwimSession[];
  bestPaceId: string | null;
  bestDistanceId: string | null;
  bestStrokesPerLapId: string | null;
  comparison: {
    anchorDate: string;
    windowCount: number;
    paceDelta: number | null;
    strokesPerLapDelta: number | null;
    distanceDelta: number | null;
  } | null;
}

function seasonSwimSessions(historyWorkouts: HistoryWorkout[]): SeasonSwimSession[] {
  const sessions: SeasonSwimSession[] = [];
  for (const workout of historyWorkouts) {
    if (!isSwimWorkout(workout.type)) continue;
    const detail = workout.swimDetail ?? null;
    const segments = detail?.segments ?? null;
    const lapCount = detail?.lapCount ?? (segments ? segments.length : null);
    const lapLengthMeters = detail?.lapLengthMeters
      ?? (segments && segments.length && workout.distanceMeters !== null ? workout.distanceMeters / segments.length : null);
    const totalStrokes = detail?.totalStrokes ?? null;
    const paceMinPer100m = workout.durationMinutes !== null && workout.distanceMeters !== null && workout.distanceMeters > 0
      ? workout.durationMinutes / workout.distanceMeters * 100
      : null;
    const strokesPerLap = totalStrokes !== null && lapCount !== null && lapCount > 0 ? totalStrokes / lapCount : null;
    sessions.push({
      id: workout.id,
      date: workout.date,
      distanceMeters: workout.distanceMeters,
      durationMinutes: workout.durationMinutes,
      energyKcal: workout.energyKcal,
      averageHr: workout.averageHr,
      maxHr: workout.maxHr ?? null,
      totalStrokes,
      lapCount,
      lapLengthMeters,
      paceMinPer100m,
      strokesPerLap,
      segments,
    });
  }
  return sessions.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));
}

function seasonSwimSummary(historyWorkouts: HistoryWorkout[]): SeasonSwimSummary {
  const sessions = seasonSwimSessions(historyWorkouts);
  let bestPaceId: string | null = null;
  let bestPace = Number.POSITIVE_INFINITY;
  let bestDistanceId: string | null = null;
  let bestDistance = Number.NEGATIVE_INFINITY;
  let bestStrokesPerLapId: string | null = null;
  let bestStrokesPerLap = Number.POSITIVE_INFINITY;
  for (const session of sessions) {
    if (session.paceMinPer100m !== null && session.paceMinPer100m < bestPace) { bestPace = session.paceMinPer100m; bestPaceId = session.id; }
    if (session.distanceMeters !== null && session.distanceMeters > bestDistance) { bestDistance = session.distanceMeters; bestDistanceId = session.id; }
    if (session.strokesPerLap !== null && session.strokesPerLap < bestStrokesPerLap) { bestStrokesPerLap = session.strokesPerLap; bestStrokesPerLapId = session.id; }
  }
  let comparison: SeasonSwimSummary["comparison"] = null;
  const latest = sessions[sessions.length - 1];
  if (latest) {
    // 30 calendar days ending at the latest swim's date, the latest
    // swim itself included (string dates compare lexicographically).
    const windowStart = shiftDateStr(latest.date, -29);
    const windowSessions = sessions.filter((session) => session.date >= windowStart && session.date <= latest.date);
    const mean = (pick: (session: SeasonSwimSession) => number | null): number | null => {
      const values = windowSessions.map(pick).filter((value): value is number => value !== null);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const delta = (value: number | null, average: number | null): number | null =>
      value !== null && average !== null ? value - average : null;
    comparison = {
      anchorDate: latest.date,
      windowCount: windowSessions.length,
      paceDelta: delta(latest.paceMinPer100m, mean((session) => session.paceMinPer100m)),
      strokesPerLapDelta: delta(latest.strokesPerLap, mean((session) => session.strokesPerLap)),
      distanceDelta: delta(latest.distanceMeters, mean((session) => session.distanceMeters)),
    };
  }
  return { sessions, bestPaceId, bestDistanceId, bestStrokesPerLapId, comparison };
}

// Decay conclusion for one swim's laps. Halves by lap count: the
// FIRST half takes the first floor(n/2) laps and the second half the
// remaining ceil(n/2); with an odd lap count the middle lap belongs
// to the SECOND half — the same rule is stated on the page next to
// the conclusion, so the number never needs a footnote chase.
// decayPercent = (second-half mean − first-half mean) ÷ first-half
// mean × 100; positive means the second half was slower per lap.
// Returns null when fewer than 2 laps carry durations.
function seasonSwimDecay(segments: SeasonSwimSession["segments"]): SeasonSwimDecay | null {
  if (!segments || segments.length < 2) return null;
  const durations = segments.map((lap) => lap.durationSeconds);
  const n = durations.length;
  const firstCount = Math.floor(n / 2);
  const first = durations.slice(0, firstCount);
  const second = durations.slice(firstCount);
  const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  const firstAvg = mean(first);
  const secondAvg = mean(second);
  if (!(firstAvg > 0)) return null;
  const decayPercent = (secondAvg - firstAvg) / firstAvg * 100;
  let fastest = 0;
  let slowest = 0;
  durations.forEach((seconds, index) => {
    if (seconds < (durations[fastest] ?? 0)) fastest = index;
    if (seconds > (durations[slowest] ?? 0)) slowest = index;
  });
  const midNote = n % 2 === 1 ? "趟数为奇数，中间趟计入后半程" : "前后半程趟数相同";
  const direction = decayPercent > 0.05 ? "后半程变慢" : decayPercent < -0.05 ? "后半程变快" : "前后半程基本持平";
  const fastestSeconds = durations[fastest] ?? 0;
  const slowestSeconds = durations[slowest] ?? 0;
  const text = `最快第 ${fastest + 1} 趟 ${numberLabel(fastestSeconds, 1)} 秒 · 最慢第 ${slowest + 1} 趟 ${numberLabel(slowestSeconds, 1)} 秒 · 前半程平均 ${numberLabel(firstAvg, 1)} 秒/趟，后半程 ${numberLabel(secondAvg, 1)} 秒/趟，后半程${decayPercent >= 0 ? "+" : ""}${numberLabel(decayPercent, 1)}%，${direction}（${midNote}）`;
  return {
    lapCount: n,
    fastest: { index: fastest + 1, seconds: fastestSeconds },
    slowest: { index: slowest + 1, seconds: slowestSeconds },
    firstHalfAvgSeconds: firstAvg,
    secondHalfAvgSeconds: secondAvg,
    decayPercent,
    midNote,
    text,
  };
}

// H-SWIM-STROKE-001: per-lap stroke inference. Apple Health carries
// NO native stroke label on any path available here (workout record,
// per-lap segments, sample types — no swimmingStrokeStyle or
// equivalent), so a lap's stroke can only be inferred. The owner
// calibrated the two clusters against their own data on 2026-10-24:
// the fast cluster is freestyle （自由泳）, the slow cluster is
// breaststroke （蛙泳）. Every surface labels this 推测 (inferred),
// never a recorded fact. Classification is duration-first,
// strokes-second; the thresholds are integer modelling constants at
// the valley between the two clusters of the owner's own laps:
// - duration ≤ 38s → freestyle; ≥ 45s → breaststroke;
// - the (38, 45)s overlap band falls back to strokes: ≤ 17 strokes
//   freestyle, > 17 breaststroke; with no strokes in the band the
//   split is 41.5s;
// - duration missing → strokes only (≤ 17 freestyle, else
//   breaststroke); both missing → null (unclassified).
type SwimStrokeGroup = "freestyle" | "breaststroke";

function classifySwimLap(durationSeconds: number | null, strokes: number | null): SwimStrokeGroup | null {
  if (durationSeconds !== null) {
    if (durationSeconds <= 38) return "freestyle";
    if (durationSeconds >= 45) return "breaststroke";
    if (strokes !== null) return strokes <= 17 ? "freestyle" : "breaststroke";
    return durationSeconds <= 41.5 ? "freestyle" : "breaststroke";
  }
  if (strokes !== null) return strokes <= 17 ? "freestyle" : "breaststroke";
  return null;
}

interface SeasonSwimStrokeGroupStats {
  group: SwimStrokeGroup;
  lapCount: number;
  // lapCount × the session's lap length (25 m when the length is
  // unknown — the stated pool caliber).
  distanceMeters: number;
  // Share of the CLASSIFIED distance only; null when nothing was
  // classified.
  distanceSharePercent: number | null;
  // From the group's mean lap duration: mean seconds ÷ lap length
  // × 100 ÷ 60. Null when no lap in the group carries a duration.
  paceMinPer100m: number | null;
  avgStrokesPerLap: number | null;
  // Mean over laps that carry a heart rate only.
  avgHr: number | null;
}

interface SeasonSwimStrokeBreakdown {
  freestyle: SeasonSwimStrokeGroupStats;
  breaststroke: SeasonSwimStrokeGroupStats;
  unclassifiedCount: number;
}

function aggregateSwimStrokes(sessions: SeasonSwimSession[]): SeasonSwimStrokeBreakdown {
  interface Acc {
    lapCount: number;
    distanceMeters: number;
    durationSum: number;
    durationCount: number;
    strokesSum: number;
    strokesCount: number;
    hrSum: number;
    hrCount: number;
  }
  const fresh = (): Acc => ({ lapCount: 0, distanceMeters: 0, durationSum: 0, durationCount: 0, strokesSum: 0, strokesCount: 0, hrSum: 0, hrCount: 0 });
  const acc: Record<SwimStrokeGroup, Acc> = { freestyle: fresh(), breaststroke: fresh() };
  let unclassifiedCount = 0;
  for (const session of sessions) {
    if (!session.segments) continue;
    const lapLength = session.lapLengthMeters ?? 25;
    for (const lap of session.segments) {
      const group = classifySwimLap(lap.durationSeconds, lap.strokes);
      if (group === null) { unclassifiedCount += 1; continue; }
      const bucket = acc[group];
      bucket.lapCount += 1;
      bucket.distanceMeters += lapLength;
      if (typeof lap.durationSeconds === "number") { bucket.durationSum += lap.durationSeconds; bucket.durationCount += 1; }
      if (lap.strokes !== null) { bucket.strokesSum += lap.strokes; bucket.strokesCount += 1; }
      if (lap.averageHr !== null) { bucket.hrSum += lap.averageHr; bucket.hrCount += 1; }
    }
  }
  const classifiedDistance = acc.freestyle.distanceMeters + acc.breaststroke.distanceMeters;
  const finish = (group: SwimStrokeGroup): SeasonSwimStrokeGroupStats => {
    const bucket = acc[group];
    const meanSeconds = bucket.durationCount ? bucket.durationSum / bucket.durationCount : null;
    const effectiveLapLength = bucket.lapCount ? bucket.distanceMeters / bucket.lapCount : null;
    return {
      group,
      lapCount: bucket.lapCount,
      distanceMeters: bucket.distanceMeters,
      distanceSharePercent: classifiedDistance > 0 ? bucket.distanceMeters / classifiedDistance * 100 : null,
      paceMinPer100m: meanSeconds !== null && effectiveLapLength !== null && effectiveLapLength > 0
        ? meanSeconds / effectiveLapLength * 100 / 60
        : null,
      avgStrokesPerLap: bucket.strokesCount ? bucket.strokesSum / bucket.strokesCount : null,
      avgHr: bucket.hrCount ? bucket.hrSum / bucket.hrCount : null,
    };
  };
  return { freestyle: finish("freestyle"), breaststroke: finish("breaststroke"), unclassifiedCount };
}

function swimStrokeBreakdown(session: SeasonSwimSession): SeasonSwimStrokeBreakdown {
  return aggregateSwimStrokes([session]);
}

function swimStrokeTotals(sessions: SeasonSwimSession[]): SeasonSwimStrokeBreakdown {
  return aggregateSwimStrokes(sessions);
}

const SWIM_STROKE_LABELS: Record<SwimStrokeGroup, string> = { freestyle: "自由泳", breaststroke: "蛙泳" };

function swimStrokeGroupLine(stats: SeasonSwimStrokeGroupStats): string {
  const share = stats.distanceSharePercent === null ? "—" : `${numberLabel(stats.distanceSharePercent, 1)}%`;
  const pace = stats.paceMinPer100m === null ? "—" : `${numberLabel(stats.paceMinPer100m, 2)} 分/100米`;
  const strokes = stats.avgStrokesPerLap === null ? "—" : `${numberLabel(stats.avgStrokesPerLap, 1)} 划/趟`;
  const hr = stats.avgHr === null ? "—" : `${numberLabel(stats.avgHr)} bpm`;
  return `${stats.lapCount} 趟 · ${numberLabel(stats.distanceMeters)} 米（占已分类距离 ${share}）· 配速 ${pace} · 单趟平均划数 ${strokes} · 心率均值 ${hr}`;
}

function seasonDeltaText(delta: number | null, kind: "pace" | "strokesPerLap" | "distance"): string {
  if (delta === null) return "— 数据不足，无法比较";
  const abs = Math.abs(delta);
  if (kind === "pace") {
    if (abs < 0.005) return "→ 与均值持平（±0.00 分/100米）";
    return delta < 0
      ? `▼ 快 ${numberLabel(abs, 2)} 分/100米（配速更低 = 更快）`
      : `▲ 慢 ${numberLabel(abs, 2)} 分/100米（配速更高 = 更慢）`;
  }
  if (kind === "strokesPerLap") {
    if (abs < 0.05) return "→ 与均值持平（±0.0 划/趟）";
    return delta < 0
      ? `▼ 少 ${numberLabel(abs, 1)} 划/趟（单趟划数更少）`
      : `▲ 多 ${numberLabel(abs, 1)} 划/趟（单趟划数更多）`;
  }
  if (abs < 0.5) return "→ 与均值持平（±0 米）";
  return delta > 0
    ? `▲ 多 ${numberLabel(abs)} 米（距离更长）`
    : `▼ 少 ${numberLabel(abs)} 米（距离更短）`;
}

interface SleepRegularityResult {
  // Usable nights in the window: calendar dates (wake dates) whose
  // main sleep could be determined. This is the "n" of 有效 n/14 晚.
  sampleCount: number;
  windowDays: number;
  // The 14-calendar-day window, anchored on the latest record's
  // wake date (dataDate): windowEnd is that anchor, windowStart is
  // anchor − 13 days. Both null when no record carries a usable date.
  windowStart: string | null;
  windowEnd: string | null;
  // 7 ≤ n < 14: SDs are computed but the window is not full — the
  // panel must say so (partial) with the reason.
  partial: boolean;
  partialReason: string | null;
  requiredSamples: number;
  sufficient: boolean;
  status: "ok" | "insufficient" | "empty";
  missingLabel: "还没同步完" | "当天没戴表" | "来源不可用" | "覆盖未确认" | null;
  onsetSdMinutes: number | null;
  midpointSdMinutes: number | null;
  onsetMeanClockMinutes: number | null;
  midpointMeanClockMinutes: number | null;
  // A metric whose resultant length R is ~0 has its times spread
  // around the whole clock: no mean direction and no finite circular
  // SD exist, so both stay null and the panel says why.
  onsetSpreadUndefined: boolean;
  midpointSpreadUndefined: boolean;
}

// H-SLEEP-REG-001: sleep regularity as a DESCRIPTIVE reference statistic
// only — no new data path, no server or schema change, and the result
// NEVER feeds readiness or any score: it describes how spread out the
// recent nights' clock times are, nothing more.
//
// Window (A 公式/窗口）: a 14-CALENDAR-day grid over wake dates (each
// record's dataDate, already an America/Los_Angeles calendar date),
// anchored on the SNAPSHOT's dataDate — the LA wake-day the dashboard
// itself is showing — passed in by the caller (H-SLEEP-REG-001 fix:
// the window used to anchor on the latest record's date, so stale
// records could pose as a recent window). The window is anchor−13 ..
// anchor whether or not any record falls inside it: a snapshot dated
// 2032-05-20 whose records all sit in April yields n=0 for the May
// window, not a full April window. Only a caller that supplies no
// usable anchor (standalone use) falls back to the latest record's
// date. A missing night is simply absent: it is never filled with
// 0 and never back-filled from older records outside the window (the
// previous rule took the last 14 SESSIONS, so several sessions of one
// night could crowd out real nights and stale sessions could pose as
// recent ones). Within one wake date, only the MAIN sleep counts,
// chosen by the same deterministic rule the server uses
// (selectMainSleep): the session with the longest time in bed
// (end − start, wrapping past midnight); ties go to the earlier
// start, with evening starts (12:00–23:59) ordering before
// after-midnight starts of the same night. Naps and short rests on a
// date that has a main sleep therefore never count, and each wake
// date contributes at most one night.
//
// Statistics: clock times live on a circle, so both quantities — the
// sleep midpoint (start + duration/2, duration wrapping past
// midnight) and the start time — are summarised with CIRCULAR
// statistics: each clock minute m becomes the angle θ = m/1440·2π,
// R is the length of the mean unit vector, the mean is the vector's
// direction converted back to a clock time, and the circular SD is
// √(−2·ln R) converted back to minutes (×1440/2π). This handles the
// midnight AND noon cut correctly by construction: alternating
// 23:50 / 00:10 starts sit 20 minutes apart on the circle (small SD),
// where the old noon-unfolded linear SD read them as ~12 hours apart
// (>700 min). When R ≈ 0 the times are spread around the whole
// clock — no mean or finite SD exists, so that metric stays null
// (spreadUndefined) instead of printing a huge fake number. The
// start time is only a PROXY for sleep onset （开始时刻（代理）): the
// record's start, not a measured falling-asleep moment. A row with an
// unparseable start/end or a zero duration is not a usable night and
// is excluded, never counted as a value. Fewer than 7 usable nights
// is 样本不足： the SD fields stay null so no surface can present a
// number the sample cannot support; 7–13 usable nights still compute
// but are flagged partial with the reason. With no usable night at
// all, missingLabel is the caller-supplied SLEEP field's own coverage
// label (H0.2: 还没同步完 / 当天没戴表 / 来源不可用 / 覆盖未确认 from
// fieldCoverage.sleep alone — another query's gap never relabels
// sleep; no label supplied reads 覆盖未确认， never a guess).
// Self-contained (no outside helper is
// referenced) so a repo-side validator can extract it by name and
// recompute it standalone over synthetic fixtures.
function sleepRegularity(
  historySleeps: Array<Pick<Snapshot["historySleeps"][number], "date" | "start" | "end">>,
  sleepMissingLabel?: "还没同步完" | "当天没戴表" | "来源不可用" | "覆盖未确认",
  anchorDate?: string | null,
): SleepRegularityResult {
  const REQUIRED = 7;
  const WINDOW_DAYS = 14;
  const DAY = 1440;
  const parseClockMinutes = (value: unknown): number | null => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    const timePart = trimmed.includes("T") ? trimmed.slice(trimmed.indexOf("T") + 1) : trimmed;
    const match = timePart.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  };
  const isRealDate = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const candidate = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(candidate.getTime()) && candidate.toISOString().slice(0, 10) === value;
  };
  const shiftDate = (date: string, days: number): string => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return shifted.toISOString().slice(0, 10);
  };
  const rows = Array.isArray(historySleeps) ? historySleeps : [];
  // Anchor: the caller-supplied snapshot dataDate when it is a real
  // date; records can neither move it nor extend the window around
  // themselves. Without a usable supplied anchor, the latest
  // record's wake date anchors (standalone fallback). Records
  // without a usable date can never enter the window.
  let anchor: string | null = isRealDate(anchorDate) ? anchorDate : null;
  if (anchor === null) {
    for (const row of rows) {
      if (isRealDate(row?.date) && (anchor === null || row.date > anchor)) anchor = row.date;
    }
  }
  const emptyResult = (windowStart: string | null, windowEnd: string | null): SleepRegularityResult => ({
    sampleCount: 0,
    windowDays: WINDOW_DAYS,
    windowStart,
    windowEnd,
    partial: false,
    partialReason: null,
    requiredSamples: REQUIRED,
    sufficient: false,
    status: "empty",
    missingLabel: sleepMissingLabel ?? "覆盖未确认",
    onsetSdMinutes: null,
    midpointSdMinutes: null,
    onsetMeanClockMinutes: null,
    midpointMeanClockMinutes: null,
    onsetSpreadUndefined: false,
    midpointSpreadUndefined: false,
  });
  if (anchor === null) return emptyResult(null, null);
  const windowStart = shiftDate(anchor, -(WINDOW_DAYS - 1));
  const windowEnd = anchor;
  // One main sleep per wake date (selectMainSleep caliber): longest
  // time in bed wins; ties go to the earlier start under the
  // evening-first ordering key.
  const startOrderKey = (startMinutes: number): number => (startMinutes >= 720 ? startMinutes : startMinutes + DAY);
  const mainByDate = new Map<string, { start: number; duration: number }>();
  for (const row of rows) {
    if (!isRealDate(row?.date) || row.date < windowStart || row.date > windowEnd) continue;
    const start = parseClockMinutes(row.start);
    const end = parseClockMinutes(row.end);
    if (start === null || end === null) continue;
    const duration = (((end - start) % DAY) + DAY) % DAY;
    if (duration <= 0) continue;
    const current = mainByDate.get(row.date);
    if (
      current === undefined
      || duration > current.duration
      || (duration === current.duration && startOrderKey(start) < startOrderKey(current.start))
    ) {
      mainByDate.set(row.date, { start, duration });
    }
  }
  const onsetValues: number[] = [];
  const midpointValues: number[] = [];
  for (const date of [...mainByDate.keys()].sort()) {
    const main = mainByDate.get(date);
    if (!main) continue;
    onsetValues.push(main.start);
    midpointValues.push((main.start + main.duration / 2) % DAY);
  }
  const sampleCount = onsetValues.length;
  if (sampleCount === 0) return emptyResult(windowStart, windowEnd);
  const sufficient = sampleCount >= REQUIRED;
  const partial = sufficient && sampleCount < WINDOW_DAYS;
  const circular = (values: number[]): { meanClock: number | null; sdMinutes: number | null; spreadUndefined: boolean } => {
    let cosSum = 0;
    let sinSum = 0;
    for (const minutes of values) {
      const angle = (minutes / DAY) * Math.PI * 2;
      cosSum += Math.cos(angle);
      sinSum += Math.sin(angle);
    }
    const r = Math.min(1, Math.hypot(cosSum / values.length, sinSum / values.length));
    if (r < 1e-9) return { meanClock: null, sdMinutes: null, spreadUndefined: true };
    const meanAngle = Math.atan2(sinSum / values.length, cosSum / values.length);
    const meanClock = (((meanAngle / (Math.PI * 2)) * DAY) % DAY + DAY) % DAY;
    const sdMinutes = Math.sqrt(-2 * Math.log(r)) * (DAY / (Math.PI * 2));
    return { meanClock, sdMinutes, spreadUndefined: false };
  };
  const onset = sufficient ? circular(onsetValues) : { meanClock: null, sdMinutes: null, spreadUndefined: false };
  const midpoint = sufficient ? circular(midpointValues) : { meanClock: null, sdMinutes: null, spreadUndefined: false };
  return {
    sampleCount,
    windowDays: WINDOW_DAYS,
    windowStart,
    windowEnd,
    partial,
    partialReason: partial
      ? `窗口内 ${WINDOW_DAYS - sampleCount} 晚没有可用的主睡眠记录，未向窗口外更早的日期借数，只按有效 ${sampleCount} 晚计算。`
      : null,
    requiredSamples: REQUIRED,
    sufficient,
    status: sufficient ? "ok" : "insufficient",
    missingLabel: null,
    onsetSdMinutes: onset.sdMinutes,
    midpointSdMinutes: midpoint.sdMinutes,
    onsetMeanClockMinutes: onset.meanClock,
    midpointMeanClockMinutes: midpoint.meanClock,
    onsetSpreadUndefined: onset.spreadUndefined,
    midpointSpreadUndefined: midpoint.spreadUndefined,
  };
}

// H3.1/H3.2/H3.3 weekly health review (first slice): a pure client-side
// derivation over the already-stored snapshot history — no server,
// schema, sync, readiness-formula, or permission change, and nothing is
// persisted. Windows are anchored on snapshot.dataDate, the most recent
// complete day (history dates are already America/Los_Angeles calendar
// dates; the current partial day never enters because dataDate is by
// definition complete): review = dataDate-6..dataDate (rolling complete
// 7 days), comparison = dataDate-13..dataDate-7, baseline =
// dataDate-34..dataDate-7 (28 days). Missing values are EXCLUDED from
// every mean — never counted as 0 — and a window with no usable value
// yields a null mean, never a fabricated one; duplicate rows for one
// date whose values disagree mark that date unusable for that metric
// (same rule as sevenDayFacts). An insight is generated only when BOTH
// windows carry >= 5 valid days AND the mean difference reaches the
// metric's pre-defined practical threshold (sleep ±30 min, HRV ±10%,
// resting HR ±3 bpm, respiratory rate ±1 /min, steps ±20%, exercise
// minutes ±30%), so a single abnormal day can never trigger one on its
// own. At most 3 insights, ordered by normalized difference magnitude.
// Self-contained (own date math, own formatting) so repo-side
// validate-week-review.mjs can extract it by name and run the real
// production function over synthetic fixtures.
//
// H3.3 multi-day support rule (fixed, explainable): the two gates above
// are NOT sufficient. A trend insight for a given comparison (versus
// the comparison window OR versus the baseline window — the same rule
// applies to both paths) additionally requires at least 3 days inside
// the review window that EACH deviate from the other window's mean by
// at least the metric's practical threshold in the SAME direction as
// the mean difference (percentage thresholds are converted against the
// other window's mean). One isolated spike day — however large — can
// lift the 7-day mean past the threshold but can never supply 3
// supporting days, so it produces no trend insight and no action. The
// spike itself is NOT removed: window means are still computed over
// every stored value exactly as recorded.
//
// H3.1 source / coverage honesty: callers may pass the snapshot's
// derived coverageIncomplete aggregate (H0.1: true iff some field is
// partial/unavailable — this review suppresses conclusions across
// MANY fields at once, which is exactly the multi-field aggregate use
// that boolean is kept for; single-field wording elsewhere reads
// fieldCoverage instead) plus the strength-training dates (a
// separate source from HealthKit, never merged into the HealthKit
// session count). Only an explicit coverageIncomplete === false may be
// described as 覆盖完整 or earn 置信度较高. true (source coverage
// incomplete, with no per-metric completeness proof) suppresses every
// trend insight and every definite training adjustment — stored facts
// (means, valid-day counts) are still presented, and the focus degrades
// to cannot-judge / keep observing. undefined (legacy payload,
// completeness unknown) likewise never claims completeness, caps
// insight confidence at 中等, and marks the completeness as unconfirmed.
// A HealthKit session count is a provable TOTAL only when the window
// holds total qualification (below); otherwise ANY stored count —
// 0 or N > 0 — is reported as unknown (null), with the stored count
// kept only in the notes （已存 N 次，完整性未确认 / 快照内 0 次，
// 完整性未确认）.
//
// H3.1 total qualification (baseline-count completeness, PM
// re-review 2026-10-23 00:57; source-separated proof, PM re-review
// 2026-10-23 03:59; N>0 tightening, this round): a window's HealthKit
// count earns total qualification only when BOTH hold — (a) source
// completeness is explicitly confirmed (coverageIncomplete ===
// false), and (b) the window is proven covered end to end by the
// workout records themselves. coverageIncomplete === false only
// proves the QUERIED range was complete — the refresh contract
// queries workouts over the latest 30 completed days while the
// baseline window reaches back 35, so a complete 30-day query still
// cannot prove a 28-day baseline total. The count logic therefore
// also checks the stored range — and since the 03:59 re-review it
// checks it PER SOURCE: workout coverage is proven only by
// historyWorkouts itself. If the workout list is empty, is at the
// 100-entry cap, or its earliest stored date is later than a
// window's start, that window is not range-covered. A window without
// total qualification returns a null count whatever it stores —
// a stored N > 0 no longer stands as the value (earlier rounds let
// it through as a labelled stored count; that is exactly the
// masquerade this round removes) — and is never baseline-sufficient.
// Daily rows reaching back 35 days no longer testify for workouts.
// H3.3 (same re-review): the multi-day support rule guards the
// REVIEW side; the comparison/baseline side gets a leave-one-out
// single-day influence check — if removing the single most
// deviating day from EITHER side drops the difference below the
// practical threshold, one isolated abnormal day is driving the
// apparent trend and no insight is generated. Sustained multi-day
// or whole-window differences survive the check on both sides.

export interface WeekReviewWindowInfo {
  start: string;
  end: string;
  days: number;
}

export interface WeekReviewMetricRow {
  key: string;
  label: string;
  unit: string;
  digits: number;
  kind: "mean" | "count";
  // Window means for kind "mean", session counts for kind "count".
  // A null mean means the window held no usable value — never a 0.
  // For kind "count" a null value means UNKNOWN, not zero: the window
  // lacks total qualification (source completeness unconfirmed, or
  // the window not proven covered end to end), so no stored count —
  // 0 or N > 0 — may stand as the window's total (H3.1); the stored
  // count survives only in the notes.
  reviewValue: number | null;
  reviewN: number;
  comparisonValue: number | null;
  comparisonN: number;
  // Null unless the baseline window carries at least 5 valid days;
  // baselineNote then reads 基线数据不足 instead of a mean.
  baselineValue: number | null;
  baselineN: number;
  baselineSufficient: boolean;
  baselineNote: string | null;
  coverageNote: string;
  // Difference of the review window against the comparison window.
  diff: number | null;
  diffSymbol: "▲" | "▼" | "—";
  diffText: string;
}

export interface WeekReviewInsight {
  metricKey: string;
  label: string;
  versus: "comparison" | "baseline";
  observation: string;
  explanation: string;
  action: string;
  confidence: "较高" | "中等";
  confidenceNote: string;
  // |diff| / practical threshold for the chosen comparison; the sort
  // key for the at-most-3 selection. Not a score and never rendered.
  magnitude: number;
}

export interface WeekReviewResult {
  valid: boolean;
  note: string | null;
  dataDate: string;
  reviewWindow: WeekReviewWindowInfo;
  comparisonWindow: WeekReviewWindowInfo;
  baselineWindow: WeekReviewWindowInfo;
  metrics: WeekReviewMetricRow[];
  insights: WeekReviewInsight[];
  canJudge: boolean;
  focus: string;
  // H3.1: the source/coverage state the caller supplied, echoed back
  // for presentation. null = completeness unknown (legacy payload or
  // no source info passed); only an explicit false means the source
  // coverage was confirmed complete.
  coverageIncomplete: boolean | null;
  coverageStatusNote: string;
  // H3.1: strength-training sessions (source: 训练记录) counted per
  // window from the dates the caller passed, kept strictly separate
  // from the HealthKit session count — never merged into one total.
  // null when the caller passed no strength dates at all.
  strengthCounts: { review: number; comparison: number; baseline: number } | null;
  // H4.4: status-period days inside the review window, named as gaps
  // (date + mode, from the server-computed marks the caller passed).
  // These days were excluded from every window statistic above — no
  // trend conclusion rests on them — and the panel names them so the
  // gap is visible instead of silent. statusGapComparison counts the
  // comparison window's excluded status days the same way.
  statusGapReview: Array<{ date: string; mode: string }>;
  statusGapComparison: number;
}

interface WeekReviewMetricDef {
  key: string;
  label: string;
  unit: string;
  digits: number;
  thresholdKind: "abs" | "pct";
  threshold: number;
  pick: (date: string) => number | null;
}

export function weekReview(
  historyDaily: Array<Pick<Daily, "date" | "steps" | "exerciseMinutes" | "hrvMs" | "restingHr" | "respiratoryRate">>,
  historySleeps: Array<Pick<Snapshot["historySleeps"][number], "date" | "totalHours">>,
  historyWorkouts: Array<Pick<Snapshot["historyWorkouts"][number], "date">>,
  dataDate: string,
  // H3.1: optional source info. Existing four-argument calls keep
  // working; an absent coverageIncomplete means completeness UNKNOWN
  // (legacy payload), which is never treated as complete.
  // H4.4: statusMarks carries the server-computed status-period
  // marks (date + mode); a marked day is excluded from every window
  // statistic and reported back as a named gap, never as data.
  options?: { coverageIncomplete?: boolean; strengthDates?: string[]; statusMarks?: Array<{ date: string; mode: string }> },
): WeekReviewResult {
  const MIN_DAYS = 5;
  // H3.3: minimum number of review-window days that must EACH reach
  // the practical threshold in the trend's direction (see the header
  // comment) before a trend insight may be generated at all.
  const MIN_SUPPORT_DAYS = 3;
  const fallbackFocus = "保持现有节奏，继续积累完整数据。";
  const coverageIncomplete: boolean | null = options?.coverageIncomplete ?? null;
  const coverageComplete = coverageIncomplete === false;
  // H4.4: the status-day set for this call. Days in it contribute to
  // NO window statistic (excluded in collect/collectDated below, the
  // only gathering points) and surface only as named gaps.
  const statusMarkByDate = new Map((options?.statusMarks ?? []).map((mark) => [mark.date, mark.mode]));
  const statusDaySet = new Set(statusMarkByDate.keys());
  const coverageStatusNote = coverageIncomplete === true
    ? "来源覆盖不完整：以下为已存事实，完整性未确认"
    : coverageIncomplete === null
      ? "来源完整性未确认：以下为已存事实，完整性未经确认"
      : "来源覆盖完整（已确认）";
  const shift = (date: string, days: number): string => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return shifted.toISOString().slice(0, 10);
  };
  const isRealDate = (value: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const candidate = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(candidate.getTime()) && candidate.toISOString().slice(0, 10) === value;
  };
  const fmt = (value: number, digits: number): string =>
    value.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const md = (date: string): string => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  const anchorWindow: WeekReviewWindowInfo = { start: dataDate, end: dataDate, days: 0 };
  if (!isRealDate(dataDate)) {
    return {
      valid: false,
      note: `数据日期「${dataDate}」不合法，无法确定复盘窗口。`,
      dataDate,
      reviewWindow: anchorWindow,
      comparisonWindow: anchorWindow,
      baselineWindow: anchorWindow,
      metrics: [],
      insights: [],
      canJudge: false,
      focus: fallbackFocus,
      coverageIncomplete,
      coverageStatusNote,
      strengthCounts: null,
      statusGapReview: [],
      statusGapComparison: 0,
    };
  }
  const datesBack = (count: number, endOffset: number): string[] =>
    Array.from({ length: count }, (_, index) => shift(dataDate, endOffset - (count - 1 - index)));
  const reviewDates = datesBack(7, 0);
  const comparisonDates = datesBack(7, -7);
  const baselineDates = datesBack(28, -7);

  type DailyField = "steps" | "exerciseMinutes" | "hrvMs" | "restingHr" | "respiratoryRate";
  const dailyFields: DailyField[] = ["steps", "exerciseMinutes", "hrvMs", "restingHr", "respiratoryRate"];
  const dailyByDate = new Map<string, Record<DailyField, number | null>>();
  const dailyConflicts = new Set<string>();
  for (const row of historyDaily) {
    const existing = dailyByDate.get(row.date);
    if (existing === undefined) {
      const record = {} as Record<DailyField, number | null>;
      for (const field of dailyFields) record[field] = row[field] ?? null;
      dailyByDate.set(row.date, record);
      continue;
    }
    for (const field of dailyFields) {
      if (existing[field] !== (row[field] ?? null)) dailyConflicts.add(`${row.date}|${field}`);
    }
  }
  const dailyValue = (date: string, field: DailyField): number | null => {
    if (dailyConflicts.has(`${date}|${field}`)) return null;
    return dailyByDate.get(date)?.[field] ?? null;
  };
  const sleepByDate = new Map<string, number>();
  const sleepConflicts = new Set<string>();
  for (const row of historySleeps) {
    const value = typeof row.totalHours === "number" && Number.isFinite(row.totalHours) ? row.totalHours : null;
    if (value === null) continue;
    const existing = sleepByDate.get(row.date);
    if (existing === undefined) sleepByDate.set(row.date, value);
    else if (existing !== value) sleepConflicts.add(row.date);
  }
  const sleepValue = (date: string): number | null =>
    sleepConflicts.has(date) ? null : sleepByDate.get(date) ?? null;

  // The only place window values are gathered: a day contributes its
  // value only when one is actually recorded. A missing day adds
  // nothing — it is never pushed as 0. A status-period day (H4.4)
  // adds nothing either, however complete its record looks: status
  // days are gaps for every conclusion, by the owner's declaration.
  const collect = (dates: string[], pick: (date: string) => number | null): number[] => {
    const values: number[] = [];
    for (const date of dates) {
      if (statusDaySet.has(date)) continue;
      const value = pick(date);
      if (value !== null) values.push(value);
    }
    return values;
  };
  // Same gathering as collect but keeps each value's date, so the
  // H3.3 multi-day support rule can count individual review-window
  // days instead of only looking at the window mean.
  const collectDated = (dates: string[], pick: (date: string) => number | null): Array<{ date: string; value: number }> => {
    const entries: Array<{ date: string; value: number }> = [];
    for (const date of dates) {
      if (statusDaySet.has(date)) continue;
      const value = pick(date);
      if (value !== null) entries.push({ date, value });
    }
    return entries;
  };
  const meanOf = (values: number[]): number | null =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

  const defs: WeekReviewMetricDef[] = [
    { key: "sleep", label: "睡眠", unit: "小时", digits: 1, thresholdKind: "abs", threshold: 0.5, pick: sleepValue },
    { key: "hrv", label: "HRV", unit: "ms", digits: 1, thresholdKind: "pct", threshold: 0.1, pick: (date) => dailyValue(date, "hrvMs") },
    { key: "restingHr", label: "静息心率", unit: "bpm", digits: 1, thresholdKind: "abs", threshold: 3, pick: (date) => dailyValue(date, "restingHr") },
    { key: "respiratoryRate", label: "呼吸频率", unit: "次/分", digits: 1, thresholdKind: "abs", threshold: 1, pick: (date) => dailyValue(date, "respiratoryRate") },
    { key: "steps", label: "步数", unit: "步", digits: 0, thresholdKind: "pct", threshold: 0.2, pick: (date) => dailyValue(date, "steps") },
    { key: "exerciseMinutes", label: "运动分钟", unit: "分钟", digits: 0, thresholdKind: "pct", threshold: 0.3, pick: (date) => dailyValue(date, "exerciseMinutes") },
  ];
  // Possible explanations only: every entry is a possibility, and the
  // fixed disclaimer appended at build time states it is neither a
  // causal conclusion nor a medical judgment.
  const explanations: Record<string, { up: string; down: string }> = {
    sleep: { up: "可能与这段时间作息更规律、白天活动量或训练安排的变化有关", down: "可能与这段时间就寝时间推迟、白天活动或训练安排的变化有关" },
    hrv: { up: "可能与近期恢复更充分、训练与休息安排更均衡有关", down: "可能与近期训练负荷、睡眠或生活节奏的变化有关" },
    restingHr: { up: "可能与近期训练负荷偏高、睡眠不足或身体状态波动有关", down: "可能与近期有氧状态改善或恢复更充分有关" },
    respiratoryRate: { up: "可能与近期身体状态、睡眠环境或测量时点的变化有关", down: "可能与近期身体状态趋于平稳或睡眠环境变化有关" },
    steps: { up: "可能与这段时间出行或日常活动安排增多有关", down: "可能与这段时间出行减少或久坐安排增多有关" },
    exerciseMinutes: { up: "可能与这段时间训练或活动安排加密有关", down: "可能与这段时间训练安排减少或休息日增多有关" },
  };
  const actions: Record<string, { up: string; down: string }> = {
    sleep: { up: "保持现在的作息节奏，下周继续按同一时间上床睡觉", down: "下周把上床时间提前 15–30 分钟，先稳定一周再看变化" },
    hrv: { up: "保持当前训练与休息节奏，下周维持现有强度即可", down: "下周安排 1–2 天低强度活动（散步或轻松游泳），避免连续高强度训练" },
    restingHr: { up: "下周训练先不加量，保证睡眠与补水，继续观察一周", down: "保持现有训练与作息节奏，下周维持当前安排" },
    respiratoryRate: { up: "下周先降低训练强度并保证睡眠；若持续升高或伴随不适，请咨询医生", down: "保持现有节奏，下周继续记录观察" },
    steps: { up: "保持当前活动量，下周不要再突然加量，给身体留出恢复空间", down: "下周每天多安排一次 10 分钟步行，把日均步数慢慢补回来" },
    exerciseMinutes: { up: "下周运动量先维持不加，留出至少 1 天完整恢复日", down: "下周先恢复每周 2–3 次短时运动，不急于把量补满" },
  };
  const copyFor = (table: Record<string, { up: string; down: string }>, key: string, direction: "up" | "down", fallback: string): string =>
    table[key]?.[direction] ?? fallback;

  const diffOf = (reviewValue: number | null, comparisonValue: number | null, digits: number, unit: string): { diff: number | null; diffSymbol: "▲" | "▼" | "—"; diffText: string } => {
    if (reviewValue === null || comparisonValue === null) return { diff: null, diffSymbol: "—", diffText: "无法比较" };
    const diff = reviewValue - comparisonValue;
    if (diff === 0) return { diff, diffSymbol: "—", diffText: "持平" };
    return {
      diff,
      diffSymbol: diff > 0 ? "▲" : "▼",
      diffText: `${diff > 0 ? "增加" : "减少"} ${fmt(Math.abs(diff), digits)} ${unit}`,
    };
  };

  const metrics: WeekReviewMetricRow[] = [];
  const stats = new Map<string, { reviewMean: number; reviewN: number; reviewDated: Array<{ date: string; value: number }>; comparisonMean: number | null; comparisonN: number; comparisonDated: Array<{ date: string; value: number }>; baselineMean: number | null; baselineN: number; baselineDated: Array<{ date: string; value: number }> }>();
  for (const def of defs) {
    const reviewValues = collect(reviewDates, def.pick);
    const reviewDated = collectDated(reviewDates, def.pick);
    const comparisonValues = collect(comparisonDates, def.pick);
    const comparisonDated = collectDated(comparisonDates, def.pick);
    const baselineValues = collect(baselineDates, def.pick);
    const baselineDated = collectDated(baselineDates, def.pick);
    const reviewMean = meanOf(reviewValues);
    const comparisonMean = meanOf(comparisonValues);
    const baselineSufficient = baselineValues.length >= MIN_DAYS;
    const baselineMean = baselineSufficient ? meanOf(baselineValues) : null;
    // H3.1: a full set of stored rows is NOT proof of complete source
    // coverage. Only an explicit coverageIncomplete === false may be
    // called 覆盖完整; true always reads 来源覆盖不完整 (even with all
    // 7 rows present) and unknown completeness is named as such.
    // H4.4: status days inside the review window are gaps, not
    // missing records — the 缺 N 天 count below names only days that
    // are neither recorded nor status days, and the status days are
    // named separately in the result's gap fields.
    const reviewStatusDays = reviewDates.filter((date) => statusDaySet.has(date)).length;
    const reviewMissingDays = reviewDates.length - reviewStatusDays - reviewValues.length;
    const coverageNote = reviewValues.length === 0
      ? "无记录"
      : coverageIncomplete === true
        ? "来源覆盖不完整"
        : coverageIncomplete === null
          ? reviewMissingDays === 0
            ? "完整性未确认"
            : `缺 ${reviewMissingDays} 天记录 · 完整性未确认`
          : reviewMissingDays === 0
            ? "覆盖完整"
            : `缺 ${reviewMissingDays} 天记录`;
    const baselineNote = !baselineSufficient
      ? "基线数据不足"
      : def.key === "sleep" && baselineValues.length < baselineDates.length
        ? `睡眠历史仅保留近 35 晚，基线可用 ${baselineValues.length} 晚`
        : null;
    const d = diffOf(reviewMean, comparisonMean, def.digits, def.unit);
    metrics.push({
      key: def.key, label: def.label, unit: def.unit, digits: def.digits, kind: "mean",
      reviewValue: reviewMean, reviewN: reviewValues.length,
      comparisonValue: comparisonMean, comparisonN: comparisonValues.length,
      baselineValue: baselineMean, baselineN: baselineValues.length,
      baselineSufficient, baselineNote, coverageNote,
      diff: d.diff, diffSymbol: d.diffSymbol, diffText: d.diffText,
    });
    if (reviewMean !== null) {
      stats.set(def.key, {
        reviewMean, reviewN: reviewValues.length, reviewDated,
        comparisonMean, comparisonN: comparisonValues.length, comparisonDated,
        baselineMean, baselineN: baselineValues.length, baselineDated,
      });
    }
  }

  // Training sessions are counted per window from historyWorkouts
  // (HealthKit) — a count, not a mean, so it never feeds an insight.
  // H3.1: this count is labelled with its source and never stands for
  // ALL training — strength training lives in a separate source (see
  // strengthCounts below) and the two are never merged into one total.
  const countSessions = (dates: string[]): { sessions: number; days: number } => {
    const inWindow = new Set(dates);
    let sessions = 0;
    const days = new Set<string>();
    for (const workout of historyWorkouts) {
      if (!inWindow.has(workout.date)) continue;
      sessions += 1;
      days.add(workout.date);
    }
    return { sessions, days: days.size };
  };
  const reviewWorkouts = countSessions(reviewDates);
  const comparisonWorkouts = countSessions(comparisonDates);
  const baselineWorkouts = countSessions(baselineDates);
  // H3.1 total qualification (PM re-review): a window's HealthKit
  // count may stand as a TOTAL only when BOTH hold — (a) source
  // completeness is explicitly confirmed (coverageIncomplete ===
  // false) and (b) the window is proven covered end to end by the
  // workout records themselves (rangeCovered below). Without total
  // qualification the value is null for ANY stored count: a stored 0
  // stays unknown, and a stored N > 0 is presented only as a stored
  // count in the notes （已存 N 次，完整性未确认） — never as a total
  // value, and the baseline is never sufficient on it. The diff is
  // computed only when both windows are qualified (diffOf already
  // yields null when either side is null). With qualification, a
  // stored 0 IS a provable true 0.
  // H3.1 (PM 2026-10-23) + source-separated proof (PM 2026-10-23
  // re-review): completeness of the QUERIED range is not completeness
  // of the WINDOW, and each source's coverage is proven ONLY by that
  // source itself. For the HealthKit workout count the evidence is
  // historyWorkouts alone — its own earliest date and its list state:
  // an EMPTY workout list proves nothing (a window may simply have
  // never been queried for sessions, however far back the daily rows
  // reach — daily dates must never testify for workouts), a list at
  // the 100-entry schema cap may be truncated and proves no total,
  // and a window whose start predates the earliest stored workout was
  // not covered for its whole span. No unproven coverage field is
  // invented to paper over the gap — the list itself is the only
  // evidence admitted.
  const workoutRangeStart = (() => {
    let earliest: string | null = null;
    for (const workout of historyWorkouts) if (earliest === null || workout.date < earliest) earliest = workout.date;
    return earliest;
  })();
  const listAtCap = historyWorkouts.length >= 100;
  const windowRangeCovered = (dates: string[]): boolean =>
    !listAtCap && workoutRangeStart !== null && dates.length > 0 && workoutRangeStart <= (dates[0] ?? "");
  const reviewRangeCovered = windowRangeCovered(reviewDates);
  const comparisonRangeCovered = windowRangeCovered(comparisonDates);
  const baselineRangeCovered = windowRangeCovered(baselineDates);
  const totalQualified = (rangeCovered: boolean): boolean => coverageComplete && rangeCovered;
  const trustedCount = (sessions: number, rangeCovered: boolean): number | null =>
    totalQualified(rangeCovered) ? sessions : null;
  // Why a window missed total qualification, named distinctly: source
  // coverage incomplete / source completeness unconfirmed / the query
  // range did not cover the whole window (with the 100-entry cap
  // called out when it applies). Null when the window IS qualified.
  const qualificationGap = (rangeCovered: boolean): string | null => {
    if (coverageIncomplete === true) return "来源覆盖不完整";
    if (coverageIncomplete === null) return "来源完整性未确认";
    if (!rangeCovered) return `查询范围未覆盖窗口全程${listAtCap ? "（列表已达 100 条上限）" : ""}`;
    return null;
  };
  const reviewWorkoutValue = trustedCount(reviewWorkouts.sessions, reviewRangeCovered);
  const comparisonWorkoutValue = trustedCount(comparisonWorkouts.sessions, comparisonRangeCovered);
  const baselineWorkoutValue = trustedCount(baselineWorkouts.sessions, baselineRangeCovered);
  const workoutDiff = diffOf(reviewWorkoutValue, comparisonWorkoutValue, 0, "次");
  const baselineGap = qualificationGap(baselineRangeCovered);
  const reviewGap = qualificationGap(reviewRangeCovered);
  metrics.push({
    key: "workouts", label: "运动次数（HealthKit 来源）", unit: "次", digits: 0, kind: "count",
    reviewValue: reviewWorkoutValue, reviewN: reviewWorkouts.days,
    comparisonValue: comparisonWorkoutValue, comparisonN: comparisonWorkouts.days,
    baselineValue: baselineWorkoutValue, baselineN: baselineWorkouts.days,
    baselineSufficient: baselineWorkoutValue !== null,
    baselineNote: baselineGap !== null
      ? baselineWorkouts.sessions === 0
        ? `快照内 0 次，完整性未确认（${baselineGap}）`
        : `基线窗内已存 ${baselineWorkouts.sessions} 次，完整性未确认（${baselineGap}）`
      : `基线窗 28 天共 ${baselineWorkouts.sessions} 次`,
    coverageNote: reviewGap !== null
      ? reviewWorkouts.sessions === 0
        ? "快照内 0 次，完整性未确认"
        : `已存 ${reviewWorkouts.sessions} 次，完整性未确认`
      : reviewWorkouts.sessions === 0
        ? "复盘窗 7 天共 0 次（HealthKit）"
        : `复盘窗 ${reviewWorkouts.days}/7 天有训练记录（HealthKit）`,
    diff: workoutDiff.diff, diffSymbol: workoutDiff.diffSymbol, diffText: workoutDiff.diffText,
  });

  // H3.1: strength-training sessions per window, counted from the
  // caller-supplied dates (snapshot.strengthTraining.workouts). Each
  // supplied date is one stored session. Presented separately from
  // the HealthKit count above; the two sources are never summed and
  // no combined total is inferred.
  const strengthDates = options?.strengthDates;
  const strengthCounts: WeekReviewResult["strengthCounts"] = strengthDates === undefined
    ? null
    : {
        review: strengthDates.filter((date) => reviewDates.includes(date)).length,
        comparison: strengthDates.filter((date) => comparisonDates.includes(date)).length,
        baseline: strengthDates.filter((date) => baselineDates.includes(date)).length,
      };

  const candidates: WeekReviewInsight[] = [];
  const reviewStart = reviewDates[0] ?? dataDate;
  const reviewEnd = reviewDates[reviewDates.length - 1] ?? dataDate;
  // H3.1: with source coverage incomplete (coverageIncomplete ===
  // true) and no per-metric completeness proof, NO definite training
  // adjustment may be derived — the candidate loop is skipped whole,
  // the stored per-metric facts above are still presented, and the
  // focus below degrades to cannot-judge / keep observing.
  for (const def of coverageIncomplete === true ? [] : defs) {
    const stat = stats.get(def.key);
    if (stat === undefined) continue;
    const reviewMean = stat.reviewMean;
    const versusWindows = [
      { versus: "comparison" as const, label: "前 7 天", mean: stat.comparisonMean, n: stat.comparisonN, days: comparisonDates.length, start: comparisonDates[0] ?? dataDate, end: comparisonDates[comparisonDates.length - 1] ?? dataDate, dated: stat.comparisonDated },
      { versus: "baseline" as const, label: "28 天基线", mean: stat.baselineMean, n: stat.baselineN, days: baselineDates.length, start: baselineDates[0] ?? dataDate, end: baselineDates[baselineDates.length - 1] ?? dataDate, dated: stat.baselineDated },
    ];
    let best: WeekReviewInsight | null = null;
    for (const other of versusWindows) {
      const otherMean = other.mean;
      if (otherMean === null) continue;
      if (stat.reviewN < MIN_DAYS || other.n < MIN_DAYS) continue;
      const diff = reviewMean - otherMean;
      const thresholdAbs = def.thresholdKind === "abs" ? def.threshold : def.threshold * otherMean;
      if (thresholdAbs <= 0) continue;
      if (Math.abs(diff) < thresholdAbs) continue;
      // H3.3 multi-day support: at least MIN_SUPPORT_DAYS (3) days in
      // the review window must EACH deviate from this window's mean by
      // >= the practical threshold in the same direction as the mean
      // difference. An isolated 1-day spike (either direction) that
      // drags the mean past the threshold fails here and yields no
      // trend insight and no action; 3+ same-direction days, or a
      // whole week shifted, still pass. Applies identically to the
      // comparison-window and baseline-window paths.
      const directionSign = diff > 0 ? 1 : -1;
      const supportDays = stat.reviewDated.filter((entry) => {
        const deviation = entry.value - otherMean;
        return deviation * directionSign > 0 && Math.abs(deviation) >= thresholdAbs;
      }).length;
      if (supportDays < MIN_SUPPORT_DAYS) continue;
      // H3.3 leave-one-out influence check, applied to BOTH windows:
      // removing the single most influential day from either side
      // must leave a difference that still reaches the practical
      // threshold — percentage thresholds recomputed against the
      // post-removal other-window mean — and keeps its direction.
      // (Checking every single-day removal is equivalent: the mean
      // moves monotonically with the removed value, so the removal
      // that hurts the difference most is the binding one.) An
      // isolated abnormal day on the comparison or baseline side —
      // invisible to the review-side support rule above — fails
      // here, so it generates no insight and no action. The stored
      // values themselves are untouched: every mean and count above
      // still includes the day exactly as recorded. Three-plus
      // consecutive same-direction days and a whole shifted week
      // survive, because no single removal collapses them.
      const reviewValuesOnly = stat.reviewDated.map((entry) => entry.value);
      const otherValuesOnly = other.dated.map((entry) => entry.value);
      const looHolds = (rMean: number, oMean: number): boolean => {
        const looDiff = rMean - oMean;
        if (looDiff === 0 || (looDiff > 0) !== (directionSign > 0)) return false;
        const looThreshold = def.thresholdKind === "abs" ? def.threshold : def.threshold * oMean;
        return looThreshold > 0 && Math.abs(looDiff) >= looThreshold;
      };
      let looSurvives = true;
      for (let i = 0; i < reviewValuesOnly.length && looSurvives; i++) {
        const restMean = meanOf(reviewValuesOnly.filter((_, j) => j !== i));
        if (restMean === null || !looHolds(restMean, otherMean)) looSurvives = false;
      }
      for (let i = 0; i < otherValuesOnly.length && looSurvives; i++) {
        const restMean = meanOf(otherValuesOnly.filter((_, j) => j !== i));
        if (restMean === null || !looHolds(reviewMean, restMean)) looSurvives = false;
      }
      if (!looSurvives) continue;
      const magnitude = Math.abs(diff) / thresholdAbs;
      const direction: "up" | "down" = diff > 0 ? "up" : "down";
      const pctText = otherMean > 0 ? `（约 ${diff > 0 ? "+" : "−"}${fmt(Math.abs(diff / otherMean) * 100, 0)}%）` : "";
      const observation = `${def.label}：复盘窗（${md(reviewStart)}–${md(reviewEnd)}）均值 ${fmt(reviewMean, def.digits)} ${def.unit}，${other.label}（${md(other.start)}–${md(other.end)}）均值 ${fmt(otherMean, def.digits)} ${def.unit}，${direction === "up" ? "增加" : "减少"} ${fmt(Math.abs(diff), def.digits)} ${def.unit}${pctText}。`;
      // H3.1: 置信度较高 requires BOTH windows fully covered AND an
      // explicitly confirmed-complete source (coverageIncomplete ===
      // false). Unknown completeness caps confidence at 中等 and the
      // note says the completeness is unconfirmed.
      const confidence: "较高" | "中等" = coverageComplete && stat.reviewN === reviewDates.length && other.n === other.days ? "较高" : "中等";
      const insight: WeekReviewInsight = {
        metricKey: def.key,
        label: def.label,
        versus: other.versus,
        observation,
        explanation: `${copyFor(explanations, def.key, direction, "可能与近期生活与训练安排的变化有关")}；这只是可能性，不是因果结论，也不是医疗判断。`,
        action: copyFor(actions, def.key, direction, "保持现有节奏，下周继续观察。"),
        confidence,
        confidenceNote: `复盘窗有效 ${stat.reviewN}/${reviewDates.length} 天 · 对照窗有效 ${other.n}/${other.days} 天 · 复盘窗 ${supportDays} 天单独达到同向实用差异（趋势洞察要求至少 ${MIN_SUPPORT_DAYS} 天，单日异常不触发） · 已做两侧留一单日影响检查${coverageComplete ? "" : " · 完整性未确认"}`,
        magnitude,
      };
      if (best === null || insight.magnitude > best.magnitude) best = insight;
    }
    if (best !== null) candidates.push(best);
  }
  candidates.sort((a, b) => b.magnitude - a.magnitude);
  const insights = candidates.slice(0, 3);
  return {
    valid: true,
    note: null,
    dataDate,
    reviewWindow: { start: reviewStart, end: reviewEnd, days: reviewDates.length },
    comparisonWindow: { start: comparisonDates[0] ?? dataDate, end: comparisonDates[comparisonDates.length - 1] ?? dataDate, days: comparisonDates.length },
    baselineWindow: { start: baselineDates[0] ?? dataDate, end: baselineDates[baselineDates.length - 1] ?? dataDate, days: baselineDates.length },
    metrics,
    insights,
    canJudge: insights.length > 0,
    // H3.1: under incomplete source coverage the focus must not land
    // on a definite training action — it degrades to cannot-judge /
    // keep observing while the stored facts above remain visible.
    focus: coverageIncomplete === true
      ? "来源覆盖不完整，无法据此判断下周训练安排：先保持现有节奏，继续观察，等数据补全后再判断。"
      : insights[0]?.action ?? fallbackFocus,
    coverageIncomplete,
    coverageStatusNote,
    strengthCounts,
    // H4.4: the review window's status days, named as gaps with
    // their modes; the comparison window's are counted. Neither fed
    // any statistic above — this is reporting, not input.
    statusGapReview: reviewDates
      .filter((date) => statusDaySet.has(date))
      .map((date) => ({ date, mode: statusMarkByDate.get(date) ?? "" })),
    statusGapComparison: comparisonDates.filter((date) => statusDaySet.has(date)).length,
  };
}

type HeroActionKind = "sync-health" | "sync-strength" | "view-status";

interface HeroSourceStatus {
  dataDateLine: string;
  healthLine: string;
  strengthLine: string;
  coverageLine: string | null;
  action: { kind: HeroActionKind; label: string };
}

// Pure derivation of the hero's source-status strip: which day the numbers
// describe, how fresh each source is, and the single next action worth
// offering. The data date (snapshot.dataDate, the most recent complete day)
// and the readiness reference date are different clocks and are never
// merged into one date. Freshness wording matches freshnessLabel and the
// update-time format matches updatedLabel; both are inlined so this
// function stays self-contained and can be extracted from this file by
// name and run standalone (repo-side validate-hero-status.mjs does that).
// Nothing is guessed: a null dataStatus means both sources are unknown
// and the action falls back to retrying the health sync.
function heroSourceStatus(snapshot: Snapshot, readiness: Readiness | null, dataStatus: DataStatus | null): HeroSourceStatus {
  const dataDate = snapshot.dataDate;
  const dataDateLine = readiness === null
    ? `数据日期 ${dataDate}（最近完整日）`
    : readiness.date === dataDate
      ? `数据日期 ${dataDate}（最近完整日）· 恢复参考同日`
      : `数据日期 ${dataDate}（最近完整日）· 恢复参考日期 ${readiness.date}`;
  const freshnessText = (freshness: DataStatus["health"]["freshness"]): string =>
    freshness === "fresh" ? "新鲜" : freshness === "today" ? "今天更新" : freshness === "stale" ? "已过期" : "还没有";
  const updatedText = (value: string): string => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
  };
  const sourceLine = (source: DataStatus["health"] | DataStatus["strength"] | undefined): string => {
    if (source === undefined) return "来源状态未知";
    // A missing source shows the server-provided detail verbatim: it
    // distinguishes "never synced" from "snapshot damaged, resync" —
    // collapsing both to one "not synced" wording would hide damage.
    if (source.freshness === "missing") return source.detail ? source.detail : "尚未同步";
    return `${freshnessText(source.freshness)} · ${source.updatedAt ? `更新于 ${updatedText(source.updatedAt)}` : "尚未同步"}`;
  };
  const healthLine = sourceLine(dataStatus?.health);
  const strengthLine = sourceLine(dataStatus?.strength);
  // A fresh update timestamp does not mean the health data is complete.
  // H0.1/H0.2: the chip names each gapped field with its OWN verdict in
  // text （步数还没同步完 / 睡眠来源不可用） instead of one global
  // "覆盖不完整" — a complete query's missing day is not a coverage
  // gap and never appears here, and this morning's partial day never
  // enters any field's verdict. A legacy snapshot without per-field
  // state keeps the old aggregate chip, labelled unconfirmed per field.
  const fieldLabels: Record<string, string> = { steps: "步数", restingHr: "静息心率", hrv: "HRV", sleep: "睡眠", respiratoryRate: "呼吸频率", workouts: "运动" };
  const gappedFields = snapshot.fieldCoverage
    ? Object.entries(snapshot.fieldCoverage)
      .filter(([, entry]) => entry.status === "partial" || entry.status === "unavailable")
      .map(([key, entry]) => `${fieldLabels[key] ?? key}${entry.status === "partial" ? "还没同步完" : "来源不可用"}`)
    : [];
  const coverageLine = snapshot.fieldCoverage
    ? (gappedFields.length ? `◑ 部分数据：${gappedFields.join(" · ")}；缺失不按 0 计` : null)
    : snapshot.coverageIncomplete
      ? "◑ 部分数据：覆盖不完整（逐字段未确认）；缺失不按 0 计"
      : null;
  const healthStale = dataStatus === null || dataStatus.health.freshness === "missing" || dataStatus.health.freshness === "stale";
  const strengthStale = dataStatus !== null && (dataStatus.strength.freshness === "missing" || dataStatus.strength.freshness === "stale");
  const action: HeroSourceStatus["action"] = readiness === null || healthStale
    ? { kind: "sync-health", label: "重新同步健康数据" }
    : strengthStale
      ? { kind: "sync-strength", label: "同步训练记录" }
      : { kind: "view-status", label: "查看数据状态" };
  return { dataDateLine, healthLine, strengthLine, coverageLine, action };
}

// H-UI-002 layer 3: the hero's one-line conclusion for today. With a
// readiness score the conclusion is exactly that score's status +
// summary — nothing reworded, nothing added. Without one it says so
// plainly and names the missing inputs (each with its OWN field's
// H0.2 coverage label, as the missing-note uses) instead of inventing
// a verdict. Self-contained so repo validators can extract it by name
// and run it standalone.
export function todayConclusion(readiness: Readiness | null, snapshot: Snapshot): { title: string; text: string } {
  if (readiness !== null) return { title: readiness.status, text: readiness.summary };
  // H0.2, inlined to stay self-contained: each missing input carries
  // its own field's label; a legacy snapshot reads 覆盖未确认.
  const labelFor = (key: "restingHr" | "hrv"): string => {
    const status = snapshot.fieldCoverage?.[key].status ?? null;
    return status === "partial" ? "还没同步完" : status === "missing" ? "当天没戴表" : status === "unavailable" ? "来源不可用" : "覆盖未确认";
  };
  const missing = [
    snapshot.restingHr.value === null ? `静息心率无记录（${labelFor("restingHr")}）` : null,
    snapshot.hrv.value === null ? `HRV 无记录（${labelFor("hrv")}）` : null,
  ]
    .filter((item): item is string => item !== null)
    .join("、");
  const missingText = missing ? `${snapshot.dataDate} ${missing}，` : "";
  return { title: "数据不足", text: `${missingText}至少需要两项具备历史基线的信号才能评分。` };
}

// H-UI-002 layer 3: the week-focus teaser on the first screen — only
// the derived focus line plus the review window's dates, taken from
// the existing weekReview() result. The basis, the feedback controls
// and everything else stay in the full WeekReviewPanel below; the
// teaser never duplicates them. Self-contained for the same reason.
export function weekFocusTeaser(review: WeekReviewResult): { focusText: string; windowLabel: string } {
  const md = (date: string): string => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  return {
    focusText: review.focus,
    windowLabel: `复盘窗 ${md(review.reviewWindow.start)}–${md(review.reviewWindow.end)}`,
  };
}

function ScoreRing({ label, score, suffix, bandKind }: { label: string; score: WhoopScore; suffix: string; bandKind: "recovery" | "strain" }) {
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  const filled = score.pct === null ? 0 : score.pct / 100;
  return (
    <div className={`whoop-score whoop-${score.band}`}>
      <div className="whoop-ring" role="img" aria-label={`${label} ${score.display}${suffix}，${score.bandLabel}${score.detail ? `。${score.detail}` : ""}`}>
        <svg viewBox="0 0 96 96" aria-hidden="true">
          <circle className="whoop-ring-track" cx="48" cy="48" r={radius} />
          <circle className="whoop-ring-value" cx="48" cy="48" r={radius} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - filled)} />
        </svg>
        <div className="whoop-ring-center"><strong>{score.display}</strong><span>{suffix}</span></div>
      </div>
      <span className="whoop-score-label">{label}</span>
      <span className="whoop-band-label"><span className="band-symbol" aria-hidden="true">{bandSymbol(score.band)}</span> {score.bandLabel}</span>
      <div className={`whoop-band ${bandKind === "strain" ? "whoop-band-strain" : ""}`} aria-hidden="true">{score.pct === null ? null : <i style={{ left: `${score.pct}%` }} />}</div>
      <div className="whoop-band-zones" aria-hidden="true">{bandKind === "strain" ? <><span>轻</span><span>中</span><span>高</span><span>全力</span></> : <><span>低</span><span>中</span><span>高</span></>}</div>
      {score.detail ? <p>{score.detail}</p> : null}
    </div>
  );
}

// H-UI-002: the hero is now only the first screen's three layers —
// (1) a per-source freshness strip, (2) the three score rings with
// the TRIMP note, (3) the status title + one-line conclusion + the
// week-focus teaser + two anchor buttons. Everything else that used
// to live here (driver tiles, the week load verdict, the readiness
// trend, the 7-day facts, the week review) moved below the hero in
// TodayView; nothing was deleted, only relocated.
function WhoopHero({ snapshot, readiness, statusMode, dataStatus, onSyncHealth, onSyncStrength, healthSyncing, strengthSyncing, onViewReadiness, onViewWeekReview, onViewDataStatus }: {
  snapshot: Snapshot; readiness: Readiness | null; statusMode: StatusModeData; dataStatus: DataStatus | null;
  onSyncHealth: () => void; onSyncStrength: () => void; healthSyncing: boolean; strengthSyncing: boolean;
  onViewReadiness?: () => void;
  onViewWeekReview?: () => void;
  onViewDataStatus?: () => void;
}) {
  // H4.4: during a status period the hero shows the status note
  // instead of any grade — the recovery ring carries the mode's
  // symbol + 状态期 · 模式 text (never a number), the sleep ring is
  // derived without the suppressed readiness (facts only), and the
  // headline conclusion IS the server-computed status note.
  const statusSuppressed = statusMode.suppressed && statusMode.active !== null;
  const recovery: WhoopScore = statusSuppressed && statusMode.active
    ? { pct: null, display: STATUS_MODE_SYMBOLS[statusMode.active.mode], band: "slate", bandLabel: `状态期 · ${statusMode.active.mode}`, detail: "" }
    : recoveryScore(readiness);
  const sleep = sleepScore(snapshot, statusSuppressed ? null : readiness);
  const facts = strainFacts(snapshot);
  const strain = strainScore(snapshot);
  const source = heroSourceStatus(snapshot, readiness, dataStatus);
  const conclusion = statusSuppressed && statusMode.active && statusMode.note
    ? { title: `状态期 · ${statusMode.active.mode}`, text: statusMode.note }
    : todayConclusion(readiness, snapshot);
  const review = useMemo(
    () => weekReview(snapshot.historyDaily, snapshot.historySleeps, snapshot.historyWorkouts, snapshot.dataDate, {
      coverageIncomplete: snapshot.coverageIncomplete,
      strengthDates: snapshot.strengthTraining.workouts.map((workout) => workout.date),
      statusMarks: statusMode.marks,
    }),
    [snapshot, statusMode.marks],
  );
  const teaser = weekFocusTeaser(review);
  const scrollToId = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const handleSourceAction = () => {
    if (source.action.kind === "sync-health") onSyncHealth();
    else if (source.action.kind === "sync-strength") onSyncStrength();
    else if (onViewDataStatus) onViewDataStatus();
    else scrollToId("data-status-panel");
  };
  const actionSyncing = source.action.kind === "sync-health" ? healthSyncing : source.action.kind === "sync-strength" ? strengthSyncing : false;
  return (
    <section className="whoop-hero" aria-labelledby="whoop-title">
      <div className="whoop-source-bar">
        <div className="whoop-source-lines">
          <p className="whoop-source-line"><strong>{dateLabel(snapshot.dataDate)}</strong><span>{source.dataDateLine}</span></p>
          <p className="whoop-source-line">
            <span className="whoop-source-name">健康</span>
            <span aria-hidden="true">{freshnessSymbol(dataStatus?.health.freshness ?? "missing")}</span>
            <span role="status">{dataStatus ? persistentRefreshLine(dataStatus.health) : source.healthLine}</span>
            {source.coverageLine ? <span className="whoop-source-coverage">{source.coverageLine}</span> : null}
          </p>
          <p className="whoop-source-line">
            <span className="whoop-source-name">训练</span>
            <span aria-hidden="true">{freshnessSymbol(dataStatus?.strength.freshness ?? "missing")}</span>
            <span role="status">{dataStatus ? persistentRefreshLine(dataStatus.strength) : source.strengthLine}</span>
          </p>
        </div>
        <button className="whoop-source-action" type="button" aria-label={source.action.label} onClick={handleSourceAction} disabled={actionSyncing}>{actionSyncing ? "◐ 同步中…" : source.action.label}</button>
      </div>
      <ProvenanceNote id="heroSource" missingNow={[dataStatus ? null : "两源持久刷新状态", snapshot.fieldCoverage ? null : "逐字段覆盖（旧快照无此字段）", dataStatus && !dataStatus.health.refresh.lastSuccessAt ? "健康最后成功同步未记录" : null, dataStatus && !dataStatus.strength.refresh.lastSuccessAt ? "训练最后成功同步未记录" : null].filter(Boolean).join("；") || "无已知的（上游采集时刻本就不记录）"} />
      <div className="whoop-scores">
        <ScoreRing label="恢复" score={recovery} suffix="%" bandKind="recovery" />
        <ScoreRing label="睡眠" score={sleep} suffix="%" bandKind="recovery" />
        {strain.computable ? (
          <ScoreRing label="负荷" score={strain} suffix="/ 21" bandKind="strain" />
        ) : (
          <div className="whoop-score whoop-slate">
            <div className="whoop-fact-tile" role="img" aria-label={`负荷，${dateLabel(snapshot.dataDate)} 活动事实：运动 ${facts.exerciseMinutes === null ? "未记录" : `${Math.round(facts.exerciseMinutes)} 分钟`}，${facts.detail}`}>
              <strong>{facts.exerciseMinutes === null ? "—" : Math.round(facts.exerciseMinutes)}</strong>
              <span>{facts.exerciseMinutes === null ? "运动时长未记录" : "分钟 · 运动"}</span>
              <small>{facts.detail}</small>
            </div>
            <span className="whoop-score-label">负荷</span>
            <span className="whoop-band-label"><span className="band-symbol" aria-hidden="true">{bandSymbol(strain.band)}</span> {strain.bandLabel}</span>
            <p>{strain.detail}</p>
          </div>
        )}
      </div>
      <details className="whoop-strain-note">
        <summary>负荷口径 · Banister TRIMP</summary>
        <p>
          单次负荷 = 时长（分）× ΔHR × 0.64·e^(1.92·ΔHR)，ΔHR =（平均心率 − 静息心率）÷（最高心率 − 静息心率），当日各次运动求和；0–21 分为饱和映射 21×(1 − e^(−TRIMP/150))，分档参照 Whoop 公布标准（轻 0–9 · 中 10–13 · 高 14–17 · 全力 18–21）。Whoop 与 Garmin 的原始公式均未公开，此分不冒充任何一家的官方分数；原始 TRIMP 值见负荷环下。{strain.hrMaxBpm !== null ? `本次最高心率取近 30 天实测最大值 ${Math.round(strain.hrMaxBpm)} bpm。` : ""}来源：
          <a href="https://www.whoop.com/us/en/thelocker/how-does-whoop-strain-work-101/" target="_blank" rel="noreferrer">Whoop Strain 说明</a>
          {" · "}
          <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC6162408/" target="_blank" rel="noreferrer">TRIMP 方法综述</a>
        </p>
      </details>
      <div className="whoop-head">
        <div>
          <p className="whoop-kicker">{dateLabel(readiness?.date ?? snapshot.dataDate)} · 今日状态</p>
          <h1 id="whoop-title">{conclusion.title}</h1>
        </div>
        {readiness && !statusSuppressed ? <span className="whoop-confidence">置信度{readiness.confidence} · 可用权重 {readiness.availableWeightPercent.toFixed(1)}% · {readiness.signalCount} 项信号</span> : null}
      </div>
      <p className="whoop-summary">{conclusion.text}</p>
      <div className="whoop-focus-teaser">
        <p><span>下周重点</span>{teaser.focusText}</p>
        <small>{teaser.windowLabel}</small>
      </div>
      <div className="whoop-anchors">
        {readiness ? (
          <button type="button" className="whoop-anchor-btn" aria-label="查看依据" onClick={() => { if (onViewReadiness) onViewReadiness(); else scrollToId("readiness-basis"); }}>查看依据</button>
        ) : null}
        <button type="button" className="whoop-anchor-btn" aria-label="查看周复盘依据/反馈" onClick={() => { if (onViewWeekReview) onViewWeekReview(); else scrollToId("week-review-panel"); }}>查看周复盘依据/反馈</button>
      </div>
      <ProvenanceNote id="heroScores" missingNow={[recovery.pct === null ? `恢复分（${recovery.bandLabel}）` : null, sleep.pct === null ? `睡眠分（${sleep.detail || sleep.bandLabel}）` : null, strain.computable ? (strain.totalSessions > strain.scoredSessions ? `${strain.totalSessions - strain.scoredSessions} 次运动缺心率/时长未计入负荷` : null) : `负荷分（${strain.missingReason ?? "不可算"}）`].filter(Boolean).join("；") || "无"} />
    </section>
  );
}

// H-UI-002: the week load-vs-recovery verdict and the readiness 7-day
// trend used to sit inside the hero; they now render directly below
// it, on the same weekLoad / readinessHistory data and wording — the
// judgement itself is unchanged.
function WeekLoadBlock({ snapshot, readiness, readinessHistory, statusMode }: {
  snapshot: Snapshot; readiness: Readiness | null; readinessHistory: ReadinessHistoryPoint[]; statusMode: StatusModeData;
}) {
  const load = weekLoad(snapshot, readiness);
  const marks = statusMarkMap(statusMode);
  const trendHasStatusDay = readinessHistory.some((point) => marks.has(point.date));
  return (
    <div className="dark-panel">
      <div className={`whoop-load whoop-${load.band}`}>
        <div className="whoop-load-head"><span>本周负荷 vs 恢复</span><strong><span className="band-symbol" aria-hidden="true">{bandSymbol(load.band)}</span> {load.verdict}</strong></div>
        {/* LIFE-DESIGN-001-B1B shrink: the default layer keeps only
            the verdict line. The traceable detail — this week's load
            basis, last week's same-period data and the 7-day
            readiness archive — lives in this expanded layer, one tap
            away, worded exactly as before (nothing deleted). */}
        <details>
          <summary className="whoop-load-note">负荷依据 · 上周同期数据 · readiness 近 7 天</summary>
          <p>{load.detail}</p>
          <p>{load.previousDetail}</p>
          {readinessHistory.length ? (
            <>
              <div className="whoop-readiness-trend" aria-label="readiness 近 7 天趋势">
                <span className="whoop-trend-label">readiness 近 7 天</span>
                {readinessHistory.map((point) => {
                  const mark = marks.get(point.date);
                  return (
                    <span className="whoop-trend-point" key={point.date}>{dateLabel(point.date)} {mark ? <span className="whoop-trend-status"><span aria-hidden="true">{mark.symbol}</span> {mark.mode}·状态期</span> : point.score === null ? "—" : point.score.toFixed(1)}</span>
                  );
                })}
              </div>
              <p className="whoop-load-note">readiness 近 7 天：有存档的日期显示当日分数；无存档的日期历史未提供，显示缺口，不复制今日值。存档自上线日起逐日积累，旧日期不回补。</p>
              {trendHasStatusDay ? <p className="whoop-load-note">带符号 + 状态名的日期为状态期：不显示分数，按缺口处理，不计入趋势结论。</p> : null}
            </>
          ) : null}
        </details>
          <ProvenanceNote id="weekLoad" missingNow={[load.sufficient ? null : `完整性门禁未过：${load.reasons.join("；")}`, readinessHistory.filter((point) => point.score === null).length ? `readiness 存档缺 ${readinessHistory.filter((point) => point.score === null).length}/7 天` : null].filter(Boolean).join("；") || "无"} />
      </div>
    </div>
  );
}

// H-LOAD-001-D1: raw per-day facts for the 7 LA calendar days ending at
// dataDate, rendered next to the load verdict. Switching the metric only
// swaps the values and unit; tapping a day expands just that day's raw
// value, unit, source, and update time. Daily rows carry no per-day
// source or timestamp fields, so the detail says so instead of inventing
// them (the snapshot-level source and update time are labelled as such).
function SevenDayFacts({ snapshot, statusMode }: { snapshot: Snapshot; statusMode: StatusModeData }) {
  const [metricKey, setMetricKey] = useState<SevenDayMetricKey>("exerciseMinutes");
  const [openDate, setOpenDate] = useState<string | null>(null);
  // H0.2: the strip's coverage warning reads the SELECTED metric's own
  // field only. 运动分钟 has no per-field entry in the six-field
  // contract, so it claims no coverage verdict at all (gaps stay gaps);
  // a legacy snapshot's tracked fields read 覆盖未确认 instead of the
  // old global flag's guess. sevenDayFacts keeps its boolean parameter
  // as "this metric's window is partial/unavailable".
  const metricField: FieldCoverageKey | null = metricKey === "steps" ? "steps" : metricKey === "hrvMs" ? "hrv" : metricKey === "restingHr" ? "restingHr" : null;
  const metricStatus = metricField ? snapshot.fieldCoverage?.[metricField].status ?? null : null;
  const facts = sevenDayFacts(snapshot.historyDaily, snapshot.dataDate, metricStatus === "partial" || metricStatus === "unavailable", metricKey, laTodayDateString());
  const coverageNote = metricField === null
    ? null
    : metricStatus === "partial"
      ? `○ ${FIELD_COVERAGE_LABELS[metricField]}窗口还没同步完，缺口如实标注。`
      : metricStatus === "unavailable"
        ? `○ ${FIELD_COVERAGE_LABELS[metricField]}来源不可用，缺口如实标注。`
        : metricStatus === null && facts.days.some((day) => day.value === null && !day.conflict)
          ? `○ ${FIELD_COVERAGE_LABELS[metricField]}覆盖未确认（旧快照无逐字段状态），缺口如实标注。`
          : null;
  const swimByDate = swimInfoByDate(snapshot.historyDaily, snapshot.historyWorkouts);
  const marks = statusMarkMap(statusMode);
  const openCell = openDate === null ? undefined : facts.days.find((day) => day.date === openDate);
  const openSwim = openCell ? swimByDate.get(openCell.date) : undefined;
  const cellText = (day: SevenDayCell): string => day.conflict ? "冲突/不可用" : day.value === null ? "无记录" : `${numberLabel(day.value, facts.metric.digits)} ${facts.metric.unit}`;
  return (
    <div className="seven-facts" aria-label="近 7 天事实">
      <div className="seven-facts-head">
        <span>近 7 天</span>
        <span className="seven-facts-coverage">覆盖 {facts.covered}/7 天</span>
      </div>
      <div className="seven-facts-switch" role="group" aria-label="切换近 7 天事实指标">
        {facts.metrics.map((metric) => (
          <button
            key={metric.key}
            type="button"
            className={metric.key === metricKey ? "selected" : ""}
            aria-pressed={metric.key === metricKey}
            aria-label={`查看${metric.label}`}
            onClick={() => setMetricKey(metric.key)}
          >{metric.label}</button>
        ))}
      </div>
      {facts.boundaryNote ? <p className="seven-facts-warn">{facts.boundaryNote}</p> : null}
      {coverageNote ? <p className="seven-facts-warn">{coverageNote}</p> : null}
      {facts.days.length ? (
        <div className="seven-facts-grid">
          {facts.days.map((day) => {
            const swim = swimByDate.get(day.date);
            const mark = marks.get(day.date);
            return (
            <button
              key={day.date}
              type="button"
              className={`seven-facts-day${day.conflict ? " conflict" : ""}${!day.conflict && day.value === null ? " gap" : ""}`}
              aria-expanded={openDate === day.date}
              aria-label={`${fullDateLabel(day.date)} ${facts.metric.label} ${cellText(day)}${mark ? ` 状态期 ${mark.mode}` : ""}${swim ? ` ${swimDayDetail(swim)}` : ""}`}
              onClick={() => setOpenDate(openDate === day.date ? null : day.date)}
            >
              <span>{dateLabel(day.date)}</span>
              <strong>{day.conflict ? "冲突" : day.value === null ? "缺口" : numberLabel(day.value, facts.metric.digits)}</strong>
              <small>{day.conflict ? "不可用" : day.value === null ? "无记录" : facts.metric.unit}</small>
              {mark ? <small className="seven-facts-status"><span aria-hidden="true">{mark.symbol}</span> {mark.mode}·状态期</small> : null}
              {swim ? <small className="seven-facts-swim">{swimDayLabel(swim)}</small> : null}
            </button>
            );
          })}
        </div>
      ) : null}
      {openCell ? (
        <dl className="seven-facts-detail">
          <div><dt>日期</dt><dd>{fullDateLabel(openCell.date)}</dd></div>
          {marks.get(openCell.date) ? <div><dt>状态期</dt><dd>{marks.get(openCell.date)?.symbol} {marks.get(openCell.date)?.mode} · 状态期（只作记录，不进基线、不下结论）</dd></div> : null}
          <div><dt>{facts.metric.label}原值</dt><dd>{openCell.conflict ? "冲突/不可用（同日记录不一致，未合并）" : cellText(openCell)}</dd></div>
          {openSwim ? <div><dt>游泳</dt><dd>{swimDayDetail(openSwim)}</dd></div> : null}
          <div><dt>来源 · 更新</dt><dd>Apple 健康 · 快照更新于 {updatedLabel(snapshot.updatedAt)}</dd></div>
        </dl>
      ) : null}
      <ProvenanceNote id="sevenDayFacts" missingNow={facts.days.length ? `${facts.metric.label}缺口 ${facts.days.filter((d) => !d.conflict && d.value === null).length} 天、冲突 ${facts.days.filter((d) => d.conflict).length} 天${facts.boundaryNote ? `；${facts.boundaryNote}` : ""}` : "窗口无法确定"} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// H-SLEEP-REG-001: the sleep-regularity reference panel, rendered on the
// today page directly after the seven-day facts strip. It presents ONLY
// the descriptive output of sleepRegularity above — circular standard
// deviations of the sleep midpoint and the start time over the 14
// calendar days by wake date ending at the snapshot's own dataDate —
// labelled 参考指标， with the fixed
// note that it is a descriptive statistic, not a medical conclusion,
// and never counts toward the recovery (readiness) score or any other
// score. No 好坏等级 and no health score is attached. Meaning is
// carried by symbol + text label + number together, never by color
// alone (owner is color-vision deficient): ◑ marks the midpoint row,
// ◐ the start-time row; the surface states are the L2.4 designs
// (◑ 部分数据 for an insufficient sample or unconfirmed coverage,
// ○ 暂无数据 only when sleep coverage is confirmed complete).
//
// Presentation (PM): the card defaults to ONE line — 有效 n/14 晚 plus
// the two usable SDs, or the 样本不足 state. Tapping the card expands
// it in place to the two metrics, the formula, the window, the
// partial reason and the records entry. The start time is labelled
// 开始时刻（代理） everywhere: it is the record's start time standing
// in for sleep onset, not a measured falling-asleep moment. Under 7
// usable nights no SD number is shown at all; with no usable night
// the panel follows the sleep field's own coverage label （还没同步完 /
// 当天没戴表 / 来源不可用 / 覆盖未确认， H0.2) from the derivation itself.
function SleepRegularityPanel({ snapshot }: { snapshot: Snapshot }) {
  const [expanded, setExpanded] = useState(false);
  // H-SLEEP-REG-001: the window anchors on the snapshot's dataDate
  // (the LA wake-day this dashboard shows), never on the last sleep
  // record — old records outside the window cannot fill it.
  const result = sleepRegularity(snapshot.historySleeps, fieldMissingLabel(snapshot, "sleep"), snapshot.dataDate);
  // The newest record anywhere in the snapshot, named only to label
  // the gap when it falls outside the current window — it is never
  // substituted for the recent window or its statistics.
  const latestRecordDate = snapshot.historySleeps.reduce<string | null>(
    (max, row) => (/^\d{4}-\d{2}-\d{2}$/.test(row.date) && (max === null || row.date > max) ? row.date : max),
    null,
  );
  const outOfWindowLatest = latestRecordDate !== null && result.windowStart !== null && latestRecordDate < result.windowStart
    ? latestRecordDate
    : null;
  const clockLabel = (clockMinutes: number | null): string => {
    if (clockMinutes === null) return "—";
    const rounded = ((Math.round(clockMinutes) % 1440) + 1440) % 1440;
    const hh = Math.floor(rounded / 60);
    const mm = rounded % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  };
  const sdLabel = (sd: number | null): string => (sd === null ? "—" : `${Math.round(sd)} 分钟`);
  // L2.4: no usable night is adjudicated by the sleep field's own
  // coverage label — confirmed-complete coverage is the true empty,
  // anything unconfirmed is partial data — in the collapsed summary
  // and the expanded detail alike.
  const emptyState = sleepRegularityEmptyState(result.missingLabel);
  const emptyDesign = SURFACE_STATE_DESIGNS[emptyState.kind];
  const summaryLine = result.status === "ok"
    ? `中点 SD ${sdLabel(result.midpointSdMinutes)} · 开始 SD ${sdLabel(result.onsetSdMinutes)}${result.partial ? " · partial" : ""}`
    : result.status === "insufficient"
      ? "样本不足，暂不显示标准差"
      : `${emptyDesign.symbol} ${emptyDesign.label} · ${result.missingLabel ?? "覆盖未确认"}`;
  return (
    <div className="sleep-reg" aria-label="睡眠规律性参考指标">
      <button
        type="button"
        className="sleep-reg-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? "收起睡眠规律性详情" : "展开睡眠规律性详情"}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="sleep-reg-head">
          <span className="sleep-reg-title">睡眠规律性</span>
          <span className="sleep-reg-tag">参考指标</span>
          <span className="sleep-reg-sample">有效 {result.sampleCount}/{result.windowDays} 晚</span>
        </span>
        <span className="sleep-reg-summary">
          <span>{summaryLine}</span>
          <span className="sleep-reg-chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
        </span>
      </button>
      {expanded ? (
        <div className="sleep-reg-detail">
          <p className="sleep-reg-note">仅为描述统计：按醒来日期取近 14 个日历日的主睡眠，算时刻的离散程度，不是医学结论，也不计入恢复分数或任何评分，没有好坏等级。标准差越小，时刻越集中；越大，分布越分散。</p>
          {result.status === "ok" ? (
            <div className="sleep-reg-rows">
              <div className="sleep-reg-row">
                <span className="sleep-reg-metric"><span aria-hidden="true">◑</span> 睡眠中点</span>
                <strong>标准差 {sdLabel(result.midpointSdMinutes)}</strong>
                <small>{result.midpointSpreadUndefined ? "时刻分散在整个时钟上（圆周 R 近 0），平均时刻与标准差无法计算" : `平均中点 ${clockLabel(result.midpointMeanClockMinutes)}`} · 有效 {result.sampleCount}/{result.windowDays} 晚</small>
              </div>
              <div className="sleep-reg-row">
                <span className="sleep-reg-metric"><span aria-hidden="true">◐</span> 开始时刻（代理）</span>
                <strong>标准差 {sdLabel(result.onsetSdMinutes)}</strong>
                <small>{result.onsetSpreadUndefined ? "时刻分散在整个时钟上（圆周 R 近 0），平均时刻与标准差无法计算" : `平均开始 ${clockLabel(result.onsetMeanClockMinutes)}`} · 有效 {result.sampleCount}/{result.windowDays} 晚</small>
              </div>
            </div>
          ) : result.status === "insufficient" ? (
            <StateNotice kind="partial" text={partialStateLine([`样本不足（目前可用 ${result.sampleCount} 晚，至少需要 ${result.requiredSamples} 晚）`], ["就寝/起床标准差数值"], "已有晚数")} />
          ) : (
            <StateNotice {...emptyState} />
          )}
          {outOfWindowLatest && result.windowStart && result.windowEnd ? (
            <p className="sleep-reg-note">窗口外最近一条睡眠记录在 {outOfWindowLatest}，早于本窗口（{result.windowStart} – {result.windowEnd}，以快照日期为锚），不计入本窗口：本窗口仍为 {result.sampleCount}/{result.windowDays} 晚，上面的数字不拿旧窗口顶替。</p>
          ) : null}
          <p className="sleep-reg-note">公式：每晚时刻换成圆周角度 θ = 时刻（分钟）÷ 1440 × 360°；R = 各晚单位向量的平均长度；圆周标准差 = √(−2 ln R) × (1440 ÷ 2π)，单位：分钟。平均时刻为平均向量的方向换回的时钟时刻。睡眠中点 = 开始时刻 + 时长 ÷ 2（跨午夜按圆周处理）。开始时刻（代理）是睡眠记录的开始时刻，不是测得的确切入睡时刻。</p>
          {result.windowStart && result.windowEnd ? (
            <p className="sleep-reg-note">窗口：{result.windowStart} – {result.windowEnd}（按醒来日期的近 {result.windowDays} 个日历日）· 有效 {result.sampleCount}/{result.windowDays} 晚 · 来源：Apple 健康睡眠记录；同一晚多条记录只取主睡眠（在床最长的一条），午睡/小憩不另计，缺晚不补、不向窗口外借数。</p>
          ) : null}
          {result.partial && result.partialReason ? (
            <p className="sleep-reg-warn">partial（有效 {result.sampleCount}/{result.windowDays} 晚）：{result.partialReason}</p>
          ) : null}
          <button
            type="button"
            className="sleep-reg-records-link"
            aria-label="查看睡眠记录"
            onClick={() => document.getElementById("sleep-records")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >查看睡眠记录</button>
        </div>
      ) : null}
      <ProvenanceNote id="sleepRegularity" missingNow={`窗口内缺 ${result.windowDays - result.sampleCount} 晚${result.partialReason ? `；${result.partialReason}` : ""}`} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// H3.5: pure save-state machine for the week-review focus feedback card.
// No React, no I/O — the panel feeds it server reads and save outcomes
// and renders whatever state comes back; repo validators extract these
// functions by name and run them standalone.
//
// boundKey is the focus identity the card is bound to: review-window
// start + end + health snapshot version — the same string the server
// computes its focus_key from. confirmed is the last server-confirmed
// feedback for that key (or a save this machine has seen succeed);
// selection is what the card currently shows as chosen; status is the
// save lifecycle. The two guards that matter:
//  - a save callback only lands when the key it was started for still
//    equals boundKey: a late success for a previous window/snapshot can
//    never stamp its choice onto the new focus;
//  - a failed re-read (readFailed) never overwrites a known confirmed
//    value with "not yet given" — the unknown stays visibly unknown.

export type FocusFeedbackChoice = "有帮助" | "不适用";
// "unconfirmed" (H3.5 RT-2 identity fix): a re-read has brought back
// the server's existing value, but the row's persistent identity
// (lastOperationId) does not name THIS card's current intent — the
// value may be another tab's commit of the same choice while this
// intent's own save failed. The submission is unconfirmed, never
// "saved"; it stays retryable against the real (just-read) baseline.
export type FocusFeedbackSaveStatus = "idle" | "saving" | "saved" | "error" | "conflict" | "unconfirmed";

export interface FocusFeedbackState {
  boundKey: string | null;
  confirmed: FocusFeedbackChoice | null;
  // The confirmed row's revision — the expectedRevision the next new
  // intent arbitrates against. 0 means no confirmed row is known.
  confirmedRevision: number;
  selection: FocusFeedbackChoice | null;
  status: FocusFeedbackSaveStatus;
  readFailed: boolean;
  // The in-flight (or last attempted) intent's arbitration identity.
  // A network-failure retry reuses pendingOperationId verbatim; only a
  // genuinely new intent (a fresh choice, or 「改用我的选择」 after a
  // conflict) mints a new one. pendingExpectedRevision is the revision
  // that attempt was gated on.
  pendingOperationId: string | null;
  // RT-2 follow-up (intent generation): the operationId of the most
  // recent intent begun on this card. Unlike pendingOperationId it
  // is NOT cleared when the intent settles or is confirmed by a
  // re-read — it names the current intent generation, so a late
  // callback from an OLDER operation can be told apart from the
  // current intent's own late callback after that intent was already
  // confirmed (see settleFocusSaveOutcome).
  lastIntentOperationId: string | null;
  // RT-2 follow-up (readback-confirmation evidence): when an
  // authoritative re-read confirms the current intent landed
  // (syncFocusFeedbackState's RT-1 exit), the intent's identity AND
  // the revision the re-read confirmed it at are recorded here.
  // This is the ONLY proof that may protect the saved state from
  // that same intent's own late transport failure — value equality
  // alone (same choice / same revision from another intent) never
  // counts as confirmation. Cleared when a new intent begins.
  readbackConfirmedOperationId: string | null;
  readbackConfirmedRevision: number;
  pendingExpectedRevision: number;
  // On conflict: the server's currently saved choice + revision, kept
  // so the card can name exactly what stands and what was refused.
  conflictFeedback: FocusFeedbackChoice | null;
  conflictRevision: number | null;
}

export function focusFeedbackKey(windowStart: string, windowEnd: string, snapshotVersion: string): string {
  return `${windowStart}|${windowEnd}|${snapshotVersion}`;
}

export function createFocusFeedbackState(): FocusFeedbackState {
  return {
    boundKey: null, confirmed: null, confirmedRevision: 0, selection: null,
    status: "idle", readFailed: false,
    pendingOperationId: null, lastIntentOperationId: null, pendingExpectedRevision: 0,
    readbackConfirmedOperationId: null, readbackConfirmedRevision: 0,
    conflictFeedback: null, conflictRevision: null,
  };
}

// Bind the card to a (possibly new) focus identity and merge the latest
// server read. A different key starts a fresh card state from the
// server row for THAT key — feedback never migrates across windows or
// snapshot versions, even when the focus wording is identical. On the
// same key, a failed re-read keeps the previously confirmed value (and
// its revision) and flags readFailed; a successful re-read updates
// confirmed but never clobbers an in-flight save, an unsaved choice
// awaiting retry, or a conflict awaiting the owner's decision.
// Monotonicity (H3.5 re-review): within one boundKey the confirmed
// revision only ever moves forward. A successful read that arrives
// with a LOWER revision than the one already confirmed is a stale
// read (an older response landing late) — its content is refused
// whole: confirmed, confirmedRevision, selection and status all stay
// exactly as they are and only readFailed clears. A read reporting
// NO row (serverConfirmed null) for a key this card has already
// confirmed at revision > 0 is stale for the same reason — that row
// cannot have vanished — and is refused the same way.
export function syncFocusFeedbackState(
  state: FocusFeedbackState,
  boundKey: string,
  serverConfirmed: FocusFeedbackChoice | null,
  readFailed: boolean,
  serverRevision?: number | null,
  serverOperationId?: string | null,
): FocusFeedbackState {
  if (state.boundKey !== boundKey) {
    return {
      boundKey,
      confirmed: serverConfirmed,
      confirmedRevision: serverConfirmed ? (serverRevision ?? 0) : 0,
      selection: serverConfirmed,
      status: serverConfirmed ? "saved" : "idle",
      readFailed,
      pendingOperationId: null, lastIntentOperationId: null, pendingExpectedRevision: 0,
      readbackConfirmedOperationId: null, readbackConfirmedRevision: 0,
      conflictFeedback: null, conflictRevision: null,
    };
  }
  if (readFailed) return { ...state, readFailed: true };
  const incomingRevision = serverConfirmed ? (serverRevision ?? 0) : 0;
  const staleRead = serverConfirmed === null
    ? state.confirmed !== null && state.confirmedRevision > 0
    : incomingRevision < state.confirmedRevision;
  if (staleRead) return { ...state, readFailed: false };
  // RT-1 (H3.5 re-review): a save whose callback lands after the panel
  // unmounted is recorded into the session draft store; when the owner
  // returns, the remounted card may still sit in "saving" locally
  // while a successful re-read already shows this intent's choice on
  // the server at a revision beyond the one the intent was gated on.
  // That combination proves the intent landed: exit saving into the
  // saved state (confirmed + selection sync to the read value, the
  // confirmed revision takes the incoming one). A read naming a
  // DIFFERENT value, or one at/below the gated revision, proves
  // nothing about this intent — the ordinary saving merge below
  // stands (confirmed only moves forward, selection never clobbered).
  //
  // RT-2 identity fix (H3.5 re-review): value + revision alone do NOT
  // prove THIS intent landed — another tab's intent can commit the
  // SAME choice and advance the revision while this intent's own save
  // failed. The exit above therefore adjudicates the server row's
  // persistent identity (serverOperationId = the row's actual
  // lastOperationId, read back from the server) against this card's
  // current intent:
  //  - identity matches this intent -> the RT-1 exit stands, with
  //    the readback-confirmation evidence recorded as before;
  //  - identity is a DIFFERENT operation, or unknown (null — a row
  //    the server cannot attribute): the server's existing value HAS
  //    been read back, so confirmed advances to it, but THIS
  //    submission is NOT confirmed: status "unconfirmed", no
  //    readback-confirmation evidence is recorded, the pending
  //    identity is kept, and the retry re-gates on the real baseline
  //    (the revision just read) — the card reads 服务端现存值已读回，
  //    本次提交未确认；
  //  - a caller that cannot supply the identity at all (undefined —
  //    the legacy standalone path) keeps the prior value+revision
  //    behaviour.
  if (
    state.status === "saving"
    && serverConfirmed !== null
    && serverConfirmed === state.selection
    && incomingRevision > state.pendingExpectedRevision
  ) {
    const identityMatches = serverOperationId === undefined
      || (serverOperationId !== null
        && state.lastIntentOperationId !== null
        && serverOperationId === state.lastIntentOperationId);
    if (!identityMatches) {
      return {
        boundKey,
        confirmed: serverConfirmed,
        confirmedRevision: incomingRevision,
        selection: state.selection,
        status: "unconfirmed",
        readFailed: false,
        pendingOperationId: state.pendingOperationId,
        lastIntentOperationId: state.lastIntentOperationId,
        pendingExpectedRevision: incomingRevision,
        readbackConfirmedOperationId: null,
        readbackConfirmedRevision: 0,
        conflictFeedback: null, conflictRevision: null,
      };
    }
    return {
      boundKey,
      confirmed: serverConfirmed,
      confirmedRevision: incomingRevision,
      selection: serverConfirmed,
      status: "saved",
      readFailed: false,
      pendingOperationId: null, lastIntentOperationId: state.lastIntentOperationId, pendingExpectedRevision: 0,
      // RT-2 follow-up: this re-read IS the authoritative proof that
      // the current intent landed — record its identity + the
      // revision it was confirmed at, so the intent's own late
      // transport failure can be recognised and refused (see
      // settleFocusSaveOutcome).
      readbackConfirmedOperationId: state.lastIntentOperationId,
      readbackConfirmedRevision: incomingRevision,
      conflictFeedback: null, conflictRevision: null,
    };
  }
  if (state.status === "saving" || state.status === "error" || state.status === "conflict" || state.status === "unconfirmed") {
    return {
      ...state,
      confirmed: serverConfirmed ?? state.confirmed,
      confirmedRevision: serverConfirmed
        ? Math.max(incomingRevision, state.confirmedRevision)
        : state.confirmedRevision,
      readFailed: false,
    };
  }
  return {
    boundKey,
    confirmed: serverConfirmed,
    confirmedRevision: serverConfirmed ? (serverRevision ?? 0) : 0,
    selection: serverConfirmed,
    status: serverConfirmed ? "saved" : "idle",
    readFailed: false,
    pendingOperationId: null, lastIntentOperationId: state.lastIntentOperationId, pendingExpectedRevision: 0,
    // An ordinary re-read neither creates nor erases readback-
    // confirmation evidence for the current intent.
    readbackConfirmedOperationId: state.readbackConfirmedOperationId,
    readbackConfirmedRevision: state.readbackConfirmedRevision,
    conflictFeedback: null, conflictRevision: null,
  };
}

// The owner expressed a NEW intent (a fresh choice, or 「改用我的
// 选择」 after a conflict): show the choice immediately, mark the save
// in flight, and record the arbitration identity — the fresh
// operationId the caller minted for this intent, gated on the
// currently confirmed revision (after a conflict that is the server's
// revision, adopted by conflictFocusFeedbackSave).
export function beginFocusFeedbackSave(state: FocusFeedbackState, choice: FocusFeedbackChoice, operationId?: string): FocusFeedbackState {
  return {
    ...state,
    selection: choice,
    status: "saving",
    pendingOperationId: operationId ?? state.pendingOperationId,
    // A caller-minted operationId becomes the card's current intent
    // generation. Without one (the retry path re-enters saving
    // directly) the existing identity stands — the pending operation
    // if there is one, else the last intent — and is never cleared.
    lastIntentOperationId: operationId ?? state.pendingOperationId ?? state.lastIntentOperationId,
    // A genuinely new intent supersedes any earlier intent's
    // readback-confirmation evidence: that evidence names the OLD
    // operation and must never protect (or be confused with) this
    // one. The no-operationId re-entry keeps it — it is the same
    // intent continuing.
    readbackConfirmedOperationId: operationId !== undefined && operationId !== state.readbackConfirmedOperationId
      ? null
      : state.readbackConfirmedOperationId,
    readbackConfirmedRevision: operationId !== undefined && operationId !== state.readbackConfirmedOperationId
      ? 0
      : state.readbackConfirmedRevision,
    pendingExpectedRevision: state.confirmedRevision,
    conflictFeedback: null,
    conflictRevision: null,
  };
}

// A save resolved successfully. It lands only when the key it was
// started for is still the card's bound key; a stale callback for a
// previous window/snapshot is dropped whole. The confirmed revision
// advances to the revision the server returned — and only forward:
// a completion carrying a revision LOWER than the one already
// confirmed is a late callback from an older save and is dropped
// whole too, so it can never rewind the card to an older opinion.
export function completeFocusFeedbackSave(state: FocusFeedbackState, boundKey: string, choice: FocusFeedbackChoice, revision?: number): FocusFeedbackState {
  if (state.boundKey !== boundKey) return state;
  if (revision !== undefined && revision < state.confirmedRevision) return state;
  return {
    ...state,
    boundKey,
    confirmed: choice,
    confirmedRevision: revision ?? state.confirmedRevision,
    selection: choice,
    status: "saved",
    readFailed: false,
    conflictFeedback: null,
    conflictRevision: null,
  };
}

// A save failed at the transport level: keep the attempted choice on
// screen and mark it unsaved, so the card can offer a retry of the
// same key + choice + operationId (the pending identity is untouched).
export function failFocusFeedbackSave(state: FocusFeedbackState, boundKey: string): FocusFeedbackState {
  if (state.boundKey !== boundKey) return state;
  return { ...state, status: "error" };
}

// The server arbitrated against this intent: a newer saved opinion
// (this tab or another) already stands. The stored truth is adopted
// as confirmed （上次确认值留在原卡）, the attempted choice stays as
// the selection so the owner can still insist with 「改用我的选择」 —
// that retry is a new intent gated on conflictRevision, which is why
// confirmedRevision advances to it here.
//
// Stale conflict (H3.5 P1): a conflict callback can also arrive LATE
// — after a newer successful read has already merged a HIGHER
// confirmed revision into this card (syncFocusFeedbackState merges
// during "saving"). When serverRevision is strictly below the
// confirmedRevision already held, the report describes an older
// server state than the one this card has confirmed: adopting its
// content would pair the stale value with the newer revision (the
// adoption below keeps confirmedRevision at the max), a
// content/version mismatch. The report is therefore refused whole —
// confirmed and confirmedRevision keep their paired values, no
// conflict fields are adopted, and the attempted choice stays as the
// selection — but the save itself did not land, so the status
// becomes "error": the existing error retry path re-offers it (same
// operationId, same gate). If that retry is arbitrated against
// again, the new conflict's revision is >= confirmedRevision and is
// adopted normally. serverRevision === null keeps the legacy
// adoption behaviour; a different boundKey is dropped whole, as
// before.
export function conflictFocusFeedbackSave(
  state: FocusFeedbackState,
  boundKey: string,
  serverFeedback: FocusFeedbackChoice | null,
  serverRevision: number | null,
): FocusFeedbackState {
  if (state.boundKey !== boundKey) return state;
  if (serverRevision !== null && serverRevision < state.confirmedRevision) {
    return { ...state, status: "error" };
  }
  return {
    ...state,
    status: "conflict",
    confirmed: serverFeedback ?? state.confirmed,
    // Monotonicity: a conflict report can only push the confirmed
    // revision forward — if the arbitrating response itself is older
    // than what this card already confirmed, the higher local
    // revision stands (the conflict fields below still name exactly
    // what the server reported for this refusal).
    confirmedRevision: serverRevision === null
      ? state.confirmedRevision
      : Math.max(serverRevision, state.confirmedRevision),
    conflictFeedback: serverFeedback,
    conflictRevision: serverRevision,
    readFailed: false,
  };
}

// The outcome of one save attempt, as reported by the mutation
// callbacks — the same shape recordFocusSaveOutcome has always taken.
export type FocusSaveOutcome =
  | { kind: "success"; choice: FocusFeedbackChoice; revision?: number }
  | { kind: "conflict"; feedback: FocusFeedbackChoice | null; revision: number | null }
  | { kind: "failure" };

// RT-2 (H3.5 re-review): the ONE adjudication point for a save
// outcome. Every terminal callback (the panel's local state and the
// draft-store record alike) is attributed to the operation that
// produced it via operationId before it may settle anything:
//
// - a different boundKey drops the outcome whole (unchanged);
// - the outcome OF the currently pending operation (operationId ===
//   pendingOperationId, non-null) settles through the exact legacy
//   transitions — complete / fail / conflict verbatim, including
//   conflict adoption, the stale-conflict-to-error rule and the
//   same-operation retry identity;
// - RT-2 follow-up (intent generation): the same legacy settlement
//   applies when no operation is pending and the outcome belongs to
//   the card's current intent generation (operationId ===
//   lastIntentOperationId) — that is the current intent's OWN late
//   callback arriving after a re-read already confirmed it (the
//   RT-1 exit cleared pendingOperationId): it settles idempotently
//   through the same three transitions, whose own monotonic guards
//   (complete drops a lower revision, a stale conflict degrades to
//   error) keep it from rewinding the confirmed value. ONE exception,
//   the readback-confirmation guard in the body: a late FAILURE from
//   an intent an authoritative re-read already confirmed (identity +
//   revision recorded in readbackConfirmedOperationId /
//   readbackConfirmedRevision) leaves the confirmed saved state
//   untouched — the re-read is the stronger fact, and showing 未保存
//   would contradict it. A failure with no such proof still errors.
//   When no intent identity is recorded at all (pending and
//   lastIntent both null) there is nothing newer to protect, so
//   legacy settlement stands as before.
// - EVERY other outcome is a STALE operation's late callback: an
//   older operation reporting after a newer intent was begun (a
//   non-null pendingOperationId differs) or after a newer intent was
//   already confirmed (pendingOperationId null and the outcome's
//   operationId differs from lastIntentOperationId). It must never
//   settle anything: selection, status, pendingOperationId,
//   pendingExpectedRevision and the conflict fields stay exactly as
//   they are — in particular it never reaches fail / conflict
//   settlement, so an old operation's failure or stale conflict
//   cannot flip an already-confirmed newer intent to error /
//   unsaved. Only the server-confirmed value may merge into
//   confirmed / confirmedRevision, and only monotonically — a
//   success whose revision exceeds the confirmed one, or a conflict
//   whose revision is at or beyond it. Failures and lower revisions
//   merge nothing.
export function settleFocusSaveOutcome(
  state: FocusFeedbackState,
  boundKey: string,
  operationId: string,
  outcome: FocusSaveOutcome,
): FocusFeedbackState {
  if (state.boundKey !== boundKey) return state;
  const isPendingOperation = state.pendingOperationId !== null && state.pendingOperationId === operationId;
  const isCurrentIntentEcho = state.pendingOperationId === null
    && state.lastIntentOperationId !== null
    && operationId === state.lastIntentOperationId;
  const unattributed = state.pendingOperationId === null && state.lastIntentOperationId === null;
  // RT-2 readback-confirmation guard: this intent was ALREADY
  // confirmed by an authoritative re-read (syncFocusFeedbackState's
  // RT-1 exit recorded the intent's identity + the confirmed
  // revision, cleared the pending identity and set status "saved").
  // A transport failure from that same request arriving only now is
  // contradicted by the confirmed fact: it must NOT flip the card to
  // error / 未保存. The guard is identity + version evidence, never
  // value equality — a failure carrying a DIFFERENT operationId (or
  // one whose intent has no readback confirmation) falls through to
  // the ordinary settlement below and still errors when it holds no
  // proof of saving.
  if (
    outcome.kind === "failure"
    && state.status === "saved"
    && state.readbackConfirmedOperationId !== null
    && operationId === state.readbackConfirmedOperationId
  ) {
    return state;
  }
  // RT-2 identity fix: the "unconfirmed" state already records the
  // adjudicated truth — the server's existing value was read back
  // and THIS submission was not confirmed as its author. The pending
  // intent's own late failure adds nothing to that (it is exactly
  // the failure the state already accounts for): it must not flip
  // the card to a plain error that hides the read-back, and the
  // intent stays retryable against the real baseline recorded in
  // pendingExpectedRevision.
  if (outcome.kind === "failure" && state.status === "unconfirmed" && isPendingOperation) {
    return state;
  }
  if (isPendingOperation || isCurrentIntentEcho || unattributed) {
    return outcome.kind === "success"
      ? completeFocusFeedbackSave(state, boundKey, outcome.choice, outcome.revision)
      : outcome.kind === "conflict"
        ? conflictFocusFeedbackSave(state, boundKey, outcome.feedback, outcome.revision)
        : failFocusFeedbackSave(state, boundKey);
  }
  if (outcome.kind === "success") {
    if (outcome.revision !== undefined && outcome.revision > state.confirmedRevision) {
      return { ...state, confirmed: outcome.choice, confirmedRevision: outcome.revision };
    }
    return state;
  }
  if (outcome.kind === "conflict") {
    if (outcome.revision !== null && outcome.revision >= state.confirmedRevision) {
      return {
        ...state,
        confirmed: outcome.feedback ?? state.confirmed,
        confirmedRevision: Math.max(outcome.revision, state.confirmedRevision),
      };
    }
    return state;
  }
  return state;
}

// H3.5 look-back preservation: the previous window's feedback row the
// panel shows. On a successful read the incoming row (possibly null —
// genuinely no earlier feedback) replaces what was known; on a FAILED
// local read the last successfully read row stays, so a read failure
// never masquerades as "no history".
export function resolvePreviousLookback(
  lastKnown: FocusFeedbackData["previous"],
  incoming: FocusFeedbackData["previous"],
  readFailed: boolean,
): FocusFeedbackData["previous"] {
  return readFailed ? lastKnown : incoming;
}

// The three windows derived from a stored previous-focus row's own
// review window (H3.5 look-back): the review window is the row's
// windowStart–windowEnd; the comparison window is the 7 days before
// windowStart; the baseline window is the 28 days ending the day
// before windowStart. Derived from the ROW, never from the current
// card's windows — an old record is never backfilled with current
// data.
export function previousFocusWindows(windowStart: string, windowEnd: string): {
  review: { start: string; end: string };
  comparison: { start: string; end: string };
  baseline: { start: string; end: string };
} {
  const shift = (date: string, days: number): string => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return shifted.toISOString().slice(0, 10);
  };
  return {
    review: { start: windowStart, end: windowEnd },
    comparison: { start: shift(windowStart, -7), end: shift(windowStart, -1) },
    baseline: { start: shift(windowStart, -28), end: shift(windowStart, -1) },
  };
}

// H3.5 重点依据上下文往返 (P1, B layout + A window/source binding): the
// context a focus card hands to the training range page. It carries
// the source (本次 current card / 上次 previous look-back), the focus
// identity (focusKey), the focus wording and the save-time basis
// exactly as they stood when the owner tapped 查看这段训练记录， plus
// the feedback presentation at that moment — a confirmed (saved)
// value and/or an unsaved draft selection. The range page renders
// this card verbatim; it never recomputes the basis from current
// data and never backfills an old record.
export interface FocusRangeContext {
  source: "current" | "previous";
  focusKey: string;
  windowStart: string;
  windowEnd: string;
  focusText: string;
  basisText: string | null;
  savedFeedback: FocusFeedbackChoice | null;
  draftFeedback: FocusFeedbackChoice | null;
}

// The current card's context, derived from the live feedback state:
// the confirmed value is what the server has saved; a selection that
// is still in flight, failed, refused by arbitration, or simply
// different from the confirmed value rides along as the unsaved
// draft so the range page can name it 『X』尚未保存 instead of
// pretending it landed.
export function buildCurrentFocusContext(
  state: FocusFeedbackState,
  focusKey: string,
  windowStart: string,
  windowEnd: string,
  focusText: string,
  basisText: string,
): FocusRangeContext {
  const unsaved = state.selection !== null
    && (state.status === "saving" || state.status === "error" || state.status === "conflict" || state.status === "unconfirmed"
      || state.selection !== state.confirmed);
  return {
    source: "current",
    focusKey,
    windowStart,
    windowEnd,
    focusText,
    basisText,
    savedFeedback: state.confirmed,
    draftFeedback: unsaved ? state.selection : null,
  };
}

// The previous look-back's context, derived from the stored row
// alone: its own window, its own focus wording and basis, and its
// saved feedback (a stored row exists only because feedback was
// saved, so there is never a draft on this source).
export function buildPreviousFocusContext(row: {
  focusKey: string;
  windowStart: string;
  windowEnd: string;
  focusText: string;
  basisText: string;
  feedback: FocusFeedbackChoice;
}): FocusRangeContext {
  return {
    source: "previous",
    focusKey: row.focusKey,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    focusText: row.focusText,
    basisText: row.basisText,
    savedFeedback: row.feedback,
    draftFeedback: null,
  };
}

// The basis card's fixed lines, adjudicated in one place: line 1 is
// the source + window heading, line 2 the focus wording verbatim,
// then the feedback line (an unsaved draft outranks the saved value
// in presentation because it is the owner's pending intent; with
// neither, the card says 尚未反馈）, and the save-time basis display
// (an empty stored basis reads 旧记录未保存该项 — never backfilled).
export function focusBasisLines(context: FocusRangeContext): {
  heading: string;
  feedbackLine: string;
  basisDisplay: string;
} {
  const heading = `${context.source === "current" ? "本次重点依据" : "上次已反馈重点依据"} · ${fullDateLabel(context.windowStart)}–${fullDateLabel(context.windowEnd)}`;
  const feedbackLine = context.draftFeedback
    ? `对这条重点的反馈：『${context.draftFeedback}』尚未保存`
    : context.savedFeedback
      ? `对这条重点的反馈：已保存『${context.savedFeedback}』`
      : "对这条重点的反馈：尚未反馈";
  const basisDisplay = context.basisText ? context.basisText : "旧记录未保存该项";
  return { heading, feedbackLine, basisDisplay };
}

// While the owner sits on the range page the underlying focus can
// move (a new snapshot or window lands): the notice shows only when
// a current key is known AND differs from the key the basis card was
// opened with. The owner switches via 查看当前重点； nothing
// auto-navigates.
export function focusContextUpdateNotice(contextKey: string, currentKey: string | null): boolean {
  return currentKey !== null && currentKey !== contextKey;
}

// CONTEXT-1 (H3.5 re-review): the "updated since you opened this
// card" notice must be judged against the current focus key AS IT
// STOOD WHEN THE VISIT BEGAN (the entry baseline the history view
// captures at mount), never against the basis card's own key — a
// previous-source card's key differs from the current key by
// construction, so comparing against it claims an update on first
// mount. Only a genuine mid-visit change (entry baseline known,
// current key known, and the two now differ) earns the notice;
// either key unknown -> no claim.
export function focusVisitUpdateNotice(entryCurrentKey: string | null, currentKey: string | null): boolean {
  return !!entryCurrentKey && !!currentKey && currentKey !== entryCurrentKey;
}

// WINDOW-1 (H3.5 re-review): the completed-sample count for a
// natural (Mon–Sun) week is counted over the COMPLETE stored sample
// list for that week — never over a range-filtered subset. A rolling
// range that starts mid-week would otherwise miss same-week samples
// outside the range and overstate the gap against the whole-week
// total. In-progress sessions never count as completed.
export function naturalWeekSampleCompleted(
  allWorkouts: ReadonlyArray<{ date: string; status: string }>,
  weekStart: string,
  weekEnd: string,
): number {
  return allWorkouts.filter(
    (workout) => workout.status === "completed" && workout.date >= weekStart && workout.date <= weekEnd,
  ).length;
}

// The honest gap between a whole-week total and the completed
// samples stored for that same week. When the stored samples exceed
// the total the two calibres conflict: the gap is null and the
// conflict is named — never clamped to 0 and never negative.
export function naturalWeekGap(total: number, sampleCompleted: number): { gap: number | null; conflict: boolean } {
  if (sampleCompleted > total) return { gap: null, conflict: true };
  return { gap: total - sampleCompleted, conflict: false };
}

// Dual time layer for the basis card (H3.5): the card's focus
// wording, basis and window stay frozen in the context, but its
// FEEDBACK line is the live save state of that focusKey — once a
// real receipt has landed in the session draft store, the line must
// say so instead of repeating the frozen draft's "not saved". A
// live state bound to a different key (or none yet) falls back to
// the frozen context lines exactly as focusBasisLines adjudicates
// them.
export function focusBasisFeedbackLine(context: FocusRangeContext, liveState: FocusFeedbackState | null): string {
  if (!liveState || liveState.boundKey !== context.focusKey) {
    return focusBasisLines(context).feedbackLine;
  }
  if (liveState.status === "saving") {
    return liveState.selection
      ? `对这条重点的反馈：『${liveState.selection}』保存中`
      : focusBasisLines(context).feedbackLine;
  }
  if (liveState.status === "conflict") {
    const standing = liveState.conflictFeedback ?? liveState.confirmed;
    if (standing && liveState.selection) {
      return `对这条重点的反馈：已保存『${standing}』；你选『${liveState.selection}』未保存`;
    }
    if (standing) return `对这条重点的反馈：已保存『${standing}』`;
    if (liveState.selection) return `对这条重点的反馈：『${liveState.selection}』尚未保存`;
    return focusBasisLines(context).feedbackLine;
  }
  if (liveState.status === "error") {
    if (liveState.selection && liveState.confirmed) {
      return `对这条重点的反馈：『${liveState.selection}』尚未保存；已保存『${liveState.confirmed}』仍在`;
    }
    if (liveState.selection) return `对这条重点的反馈：『${liveState.selection}』尚未保存`;
    if (liveState.confirmed) return `对这条重点的反馈：已保存『${liveState.confirmed}』`;
    return "对这条重点的反馈：尚未反馈";
  }
  // saved / idle: the confirmed value is what stands.
  if (liveState.confirmed) return `对这条重点的反馈：已保存『${liveState.confirmed}』`;
  if (liveState.selection) return `对这条重点的反馈：『${liveState.selection}』尚未保存`;
  return "对这条重点的反馈：尚未反馈";
}

// Honest degradation for a source whose stored detail sample has
// rolled forward past the selected range: when the WHOLE range ends
// before the earliest date still present in that source's stored
// sample, and the visit carries a focus context, an empty in-range
// list means "the detail from back then is no longer retained" —
// never "there was no training". Each source is judged against its
// own sample. A range that reaches into the sample's coverage (or a
// sample with no rows at all to judge from) keeps the plain empty
// wording.
export function focusSampleEmptyKind(
  range: { start: string; end: string },
  earliestSampleDate: string | null,
  hasFocusContext: boolean,
): "rolled-out" | "plain-empty" {
  if (hasFocusContext && earliestSampleDate !== null && range.end < earliestSampleDate) return "rolled-out";
  return "plain-empty";
}

// Session-level draft store for the focus feedback state, keyed by
// focusKey (H3.5 round-trip): navigating to the range page unmounts
// the today view, so the panel's unsaved selection, save status and
// pending arbitration identity survive ONLY here. One key's draft
// is never read under another key — a different focus starts from
// the server row for its own key, and an old opinion is never
// migrated or auto-submitted.
export type FocusDraftListener = (focusKey: string, state: FocusFeedbackState) => void;

export interface FocusDraftStore {
  byKey: Record<string, FocusFeedbackState>;
  // RT-1 (H3.5 re-review): publish/subscribe so a save outcome that
  // lands while its panel is unmounted (or after a remount) drives
  // the CURRENTLY mounted card for that key directly — no polling,
  // no re-send. Every write through saveFocusDraft notifies each
  // subscriber with (focusKey, state); recordFocusSaveOutcome
  // publishes naturally because it writes through saveFocusDraft.
  subscribers: FocusDraftListener[];
}

export function createFocusDraftStore(): FocusDraftStore {
  return { byKey: {}, subscribers: [] };
}

export function subscribeFocusDraft(store: FocusDraftStore, listener: FocusDraftListener): () => void {
  store.subscribers.push(listener);
  return () => {
    const index = store.subscribers.indexOf(listener);
    if (index >= 0) store.subscribers.splice(index, 1);
  };
}

export function saveFocusDraft(store: FocusDraftStore, focusKey: string, state: FocusFeedbackState): FocusDraftStore {
  store.byKey[focusKey] = state;
  for (const listener of [...store.subscribers]) listener(focusKey, state);
  return store;
}

export function loadFocusDraft(store: FocusDraftStore, focusKey: string): FocusFeedbackState | null {
  return store.byKey[focusKey] ?? null;
}

// A save outcome that lands while the panel is unmounted (the owner
// is on the range page) is written into the draft store by the
// mutation callback itself, applying the SAME pure transitions the
// panel applies to its live state — so on return the restored draft
// shows the save's actual result (saved + revision, conflict with
// the server's value, or failure with the pending identity kept for
// the retry), never a stale "saving" or a lost failure. When no
// draft exists yet for the key the outcome applies to a fresh state
// bound to that key, and the transitions' own key guards decide.
export function recordFocusSaveOutcome(
  store: FocusDraftStore,
  boundKey: string,
  outcome: FocusSaveOutcome & { operationId: string },
): FocusDraftStore {
  const draft = loadFocusDraft(store, boundKey) ?? { ...createFocusFeedbackState(), boundKey };
  // RT-2: the outcome is attributed to its operation before it may
  // settle anything — a stale operation's late callback recorded
  // here can only merge its server-confirmed value monotonically,
  // never settle the draft's newer in-flight operation.
  const next = settleFocusSaveOutcome(draft, boundKey, outcome.operationId, outcome);
  return saveFocusDraft(store, boundKey, next);
}

// The one-slot hand-off for the range context: the panel saves the
// context it built, then calls the existing range navigation; the
// dashboard takes the pending context as it switches tabs. Taking
// clears the slot, so a later plain history visit never inherits a
// stale card.
export interface FocusRangeContextStore {
  pending: FocusRangeContext | null;
}

export function createFocusRangeContextStore(): FocusRangeContextStore {
  return { pending: null };
}

export function saveFocusRangeContext(store: FocusRangeContextStore, context: FocusRangeContext): FocusRangeContextStore {
  store.pending = context;
  return store;
}

export function takeFocusRangeContext(store: FocusRangeContextStore): FocusRangeContext | null {
  const context = store.pending;
  store.pending = null;
  return context;
}

// The session singletons the components actually share. They live
// at module level precisely because the today view unmounts during
// the round-trip; nothing here is persisted beyond the session.
const focusDraftStore = createFocusDraftStore();
const focusRangeContextStore = createFocusRangeContextStore();

// H3.1/H3.2/H3.3: the weekly review panel on the 今日 page, rendered
// inside the hero after the load verdict block and the seven-day facts
// strip. Every number comes from the weekReview derivation above;
// nothing is scored or graded. H3.5 adds the persisted focus feedback
// loop at the end of the panel: the owner can mark the single derived
// focus 有帮助 / 不适用 (owner-only server action, keyed by window +
// snapshot version), and the previous window's focus rolls back in a
// collapsed look-back below. Feedback is an applicability opinion only
// — it changes no plan, score, XP/gold, or training record.
// Direction is always carried by the ▲/▼/— symbol plus 增加/减少/持平
// wording, never by color alone.
function WeekReviewPanel({ snapshot, focusFeedback, focusReadFailed, onViewTraining, statusMode }: {
  snapshot: Snapshot; focusFeedback: FocusFeedbackData; focusReadFailed: boolean;
  onViewTraining?: (range: { start: string; end: string }) => void;
  statusMode?: StatusModeData;
}) {
  const queryClient = useQueryClient();
  const review = useMemo(
    () => weekReview(snapshot.historyDaily, snapshot.historySleeps, snapshot.historyWorkouts, snapshot.dataDate, {
      coverageIncomplete: snapshot.coverageIncomplete,
      strengthDates: snapshot.strengthTraining.workouts.map((workout) => workout.date),
      statusMarks: statusMode?.marks ?? [],
    }),
    [snapshot, statusMode],
  );
  // The card's focus identity: this review window of this snapshot
  // version — the same identity the server keys stored feedback by.
  const cardKey = focusFeedbackKey(review.reviewWindow.start, review.reviewWindow.end, snapshot.updatedAt);
  const serverConfirmed: FocusFeedbackChoice | null =
    focusFeedback.current && focusFeedback.current.focusKey === cardKey ? focusFeedback.current.feedback : null;
  const serverRevision: number | null =
    focusFeedback.current && focusFeedback.current.focusKey === cardKey ? focusFeedback.current.revision : null;
  // RT-2 identity fix: the server row's ACTUAL lastOperationId — the
  // persistent identity of the intent that wrote the stored value.
  // The state machine confirms a pending intent from a re-read only
  // when this names that intent; null (a row the server cannot
  // attribute) reads as identity unknown, never as a match.
  const serverOperationId: string | null =
    focusFeedback.current && focusFeedback.current.focusKey === cardKey ? focusFeedback.current.lastOperationId : null;
  // Round-trip restore (H3.5): the panel unmounts while the owner is
  // on the training range page, so the feedback state is seeded from
  // the session draft store for THIS card key and re-saved there on
  // every change (under the state's own boundKey — a rebind to a new
  // key never writes the old state under the new key). The sync
  // effect below then merges the latest server read on top with its
  // usual guards, so a restored unsaved draft survives the merge and
  // a stale draft can never rewind a confirmed value.
  const [feedbackState, setFeedbackState] = useState<FocusFeedbackState>(
    () => loadFocusDraft(focusDraftStore, cardKey) ?? createFocusFeedbackState(),
  );
  useEffect(() => {
    setFeedbackState((prev) => syncFocusFeedbackState(prev, cardKey, serverConfirmed, focusReadFailed, serverRevision, serverOperationId));
  }, [cardKey, serverConfirmed, focusReadFailed, serverRevision, serverOperationId]);
  useEffect(() => {
    if (feedbackState.boundKey) saveFocusDraft(focusDraftStore, feedbackState.boundKey, feedbackState);
  }, [feedbackState]);
  // RT-1: while mounted, follow the session draft store for THIS
  // card key. A save outcome recorded while a previous mount of this
  // panel was gone (or one landing right now) is published by
  // saveFocusDraft; when it names this card's key the live state
  // adopts the notified state, so a remounted card never sits in a
  // permanent "saving" with its buttons disabled. Same-reference
  // notifications (this panel's own write-back above) are skipped,
  // so the subscription can never loop.
  useEffect(() => subscribeFocusDraft(focusDraftStore, (key, state) => {
    if (key !== cardKey) return;
    setFeedbackState((prev) => (prev === state ? prev : state));
  }), [cardKey]);
  // The previous look-back survives a failed local read: the last
  // successfully read row is kept in state and the failed read never
  // replaces it with null (which would masquerade as "no history").
  const [lastPrevious, setLastPrevious] = useState<FocusFeedbackData["previous"]>(null);
  useEffect(() => {
    if (!focusReadFailed) setLastPrevious(focusFeedback.previous);
  }, [focusFeedback.previous, focusReadFailed]);
  const shownPrevious = resolvePreviousLookback(lastPrevious, focusFeedback.previous, focusReadFailed);
  // The save-time basis snapshot: already-derived facts only (coverage
  // status, first insight label + confidence) as a text summary — the
  // same wording family the panel itself shows.
  const firstInsight = review.insights[0];
  const basisText = [
    review.coverageStatusNote,
    firstInsight ? `首条洞察：${firstInsight.label}（置信度${firstInsight.confidence}）` : "无可用洞察",
  ].join(" · ");
  const saveFeedback = useMutation({
    mutationFn: (vars: { key: string; choice: FocusFeedbackChoice; operationId: string; expectedRevision: number }) => api.saveWeekFocusFeedback({
      windowStart: review.reviewWindow.start,
      windowEnd: review.reviewWindow.end,
      focusText: review.focus,
      basisText,
      snapshotVersion: snapshot.updatedAt,
      feedback: vars.choice,
      expectedRevision: vars.expectedRevision,
      operationId: vars.operationId,
    }),
    onSuccess: (result, vars) => {
      // Every outcome is ALSO recorded into the session draft store:
      // if the owner is on the range page when this lands, the panel
      // is unmounted and setFeedbackState is a no-op — the store is
      // what the restored panel reads on return, so the return shows
      // this save's actual result for its key.
      // RT-2: both routes (the live state and the draft-store
      // record) are adjudicated by settleFocusSaveOutcome under
      // vars.operationId — a late callback from an older operation
      // can no longer settle the operation now in flight.
      if (result.ok) {
        recordFocusSaveOutcome(focusDraftStore, vars.key, { kind: "success", operationId: vars.operationId, choice: vars.choice, revision: result.revision ?? undefined });
        setFeedbackState((prev) => settleFocusSaveOutcome(prev, vars.key, vars.operationId, { kind: "success", choice: vars.choice, revision: result.revision ?? undefined }));
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else if (result.conflict) {
        // Arbitration refused the write: the server's saved value
        // stands. Adopt it as confirmed and keep the attempted choice
        // as the selection — the owner decides whether to insist.
        recordFocusSaveOutcome(focusDraftStore, vars.key, { kind: "conflict", operationId: vars.operationId, feedback: result.feedback, revision: result.revision });
        setFeedbackState((prev) => settleFocusSaveOutcome(prev, vars.key, vars.operationId, { kind: "conflict", feedback: result.feedback, revision: result.revision }));
      } else {
        recordFocusSaveOutcome(focusDraftStore, vars.key, { kind: "failure", operationId: vars.operationId });
        setFeedbackState((prev) => settleFocusSaveOutcome(prev, vars.key, vars.operationId, { kind: "failure" }));
      }
    },
    onError: (_error, vars) => {
      recordFocusSaveOutcome(focusDraftStore, vars.key, { kind: "failure", operationId: vars.operationId });
      setFeedbackState((prev) => settleFocusSaveOutcome(prev, vars.key, vars.operationId, { kind: "failure" }));
    },
  });
  // A fresh user intent: mint a new operationId, gated on the
  // currently confirmed revision (after a conflict that is the
  // server's revision, adopted into confirmedRevision).
  const chooseFeedback = (choice: FocusFeedbackChoice) => {
    const operationId = newRewardRequestId();
    const begun = beginFocusFeedbackSave(feedbackState, choice, operationId);
    setFeedbackState(begun);
    saveFeedback.mutate({ key: cardKey, choice, operationId, expectedRevision: begun.pendingExpectedRevision });
  };
  // A transport-failure retry is the SAME intent: it reuses the
  // recorded operationId and expectedRevision verbatim, so the server
  // can recognise a landed-but-unreported save and answer idempotently.
  const retryFeedback = () => {
    if (!feedbackState.selection) return;
    if (feedbackState.status === "conflict") {
      chooseFeedback(feedbackState.selection);
      return;
    }
    const operationId = feedbackState.pendingOperationId ?? newRewardRequestId();
    const expectedRevision = feedbackState.pendingExpectedRevision;
    const choice = feedbackState.selection;
    setFeedbackState((prev) => ({ ...prev, status: "saving" }));
    saveFeedback.mutate({ key: cardKey, choice, operationId, expectedRevision });
  };
  const feedbackStatusText = feedbackState.status === "saving"
    ? "◐ 保存中…"
    : feedbackState.status === "conflict"
      ? feedbackState.conflictFeedback
        ? `⚠ 另一处已保存了『${feedbackState.conflictFeedback}』，你这次的『${feedbackState.selection ?? ""}』未覆盖它，这次的选择还没有记下来。`
        : "⚠ 保存冲突：服务端已有更新的反馈，你这次的选择还没有记下来。"
      : feedbackState.status === "unconfirmed"
        ? `⚠ 服务端现存值已读回（『${feedbackState.confirmed ?? ""}』），本次提交未确认：这条现存值不是这次提交写下的。可以重试保存，把你的『${feedbackState.selection ?? ""}』记下来。`
        : feedbackState.status === "error"
        ? "⚠ 未保存：这次反馈还没有记下来。"
        : feedbackState.readFailed
          ? feedbackState.confirmed
            ? `⚠ 读取失败：暂时读不到最新状态，上次保存的反馈是「${feedbackState.confirmed}」。`
            : "⚠ 读取失败：反馈状态未知，暂时读不到已保存的反馈。"
          : feedbackState.selection
            ? `✓ 已反馈：${feedbackState.selection}`
            : "○ 尚未反馈";
  // Item 4 training entry: stored training evidence inside THIS review
  // window — strength sessions (训练记录） or HealthKit sessions, each
  // from its own stored list, never merged. The button exists only
  // when at least one source has a stored session in the window.
  const hkSessionsInWindow = snapshot.historyWorkouts.filter(
    (workout) => workout.date >= review.reviewWindow.start && workout.date <= review.reviewWindow.end,
  ).length;
  const hasTrainingInWindow = (review.strengthCounts?.review ?? 0) > 0 || hkSessionsInWindow > 0;
  const valueText = (metric: WeekReviewMetricRow, value: number | null): string => {
    if (value === null) return metric.kind === "count" ? "未知" : "—／无记录";
    return metric.kind === "count" ? `${value} 次` : `${numberLabel(value, metric.digits)} ${metric.unit}`;
  };
  return (
    <section className="week-review" id="week-review-panel" aria-labelledby="week-review-title">
      <h2 id="week-review-title" className="week-review-title">上周复盘 · 滚动 7 天</h2>
      <ProvenanceNote id="weekReview" missingNow={review.valid ? [review.coverageIncomplete === false ? null : review.coverageStatusNote, ...review.metrics.filter((m) => m.reviewValue === null || !m.baselineSufficient).map((m) => `${m.label}${m.reviewValue === null ? "复盘值未知" : ""}${m.baselineSufficient ? "" : "基线不足/未确认"}`), focusReadFailed ? "反馈读取失败" : null].filter(Boolean).join("；") || "无已知的（快照上限外未知）" : "数据日期不合法，窗口无法确定"} />
      {!review.valid ? <StateNotice kind="partial" text={partialStateLine([review.note ?? "数据日期不合法，窗口无法确定"], ["复盘窗、基线对比与下周重点"])} /> : null}
      {review.valid && review.coverageIncomplete === true ? (
        <StateNotice kind="partial" text={partialStateLine(["来源覆盖不完整：以下为已存事实，完整性未确认。"], ["复盘数字是否完整"], "已存事实")} />
      ) : null}
      {review.valid && review.coverageIncomplete === null ? (
        <StateNotice kind="partial" text={partialStateLine(["来源完整性未确认：以下为已存事实，完整性未经确认。"], ["复盘数字是否完整"], "已存事实")} />
      ) : null}
      {review.valid ? (
        <>
          <ul className="week-review-windows">
            <li><span>复盘窗</span>{fullDateLabel(review.reviewWindow.start)} – {fullDateLabel(review.reviewWindow.end)}（最近完整 7 天）</li>
            <li><span>对比窗</span>{fullDateLabel(review.comparisonWindow.start)} – {fullDateLabel(review.comparisonWindow.end)}（此前 7 天）</li>
            <li><span>基线窗</span>{fullDateLabel(review.baselineWindow.start)} – {fullDateLabel(review.baselineWindow.end)}（28 天）</li>
          </ul>
          <p className="week-review-note">健康复盘用滚动完整 7 天，与训练记录的自然周窗口不同，不直接同窗比较。</p>
          <p className="week-review-note">趋势洞察的生成规则：复盘窗与对照窗有效天数均 ≥5 天、均值差达到该指标的实用阈值，且复盘窗至少 3 天单独达到同向实用差异才生成；单个异常日即使把周均值推过阈值，也不会触发周趋势或下周动作。对照窗与基线窗一侧的单个异常日同样不会触发：生成前已做两侧留一单日影响检查，去掉任一侧影响最大的一天后，差异若跌破实用阈值或方向翻转，则不生成该洞察。原始单日值照常计入均值，不删除、不改动。运动次数按来源查询范围呈现：只在同时满足两个条件时才作总量——来源完整性已确认（覆盖完整），且窗口被运动记录自身证明覆盖全程（覆盖只由运动记录自身证明——最早一条运动记录的日期与列表是否达到 100 条上限）；每日指标的日期再长也不能为运动次数作证。来源完整性未确认或窗口未被证明覆盖时，只呈现已存次数并注明完整性未确认，不作总量，存 0 次按未知处理，不当作确切的 0。</p>
          <div className="week-review-rows">
            {review.metrics.map((metric) => (
              <div className="week-review-row" key={metric.key}>
                <div className="week-review-row-head">
                  <span>{metric.label}</span>
                  <strong>{valueText(metric, metric.reviewValue)}</strong>
                </div>
                <div className="week-review-cells">
                  <div><span>{metric.kind === "count" ? "对比窗次数" : "对比窗均值"}</span><strong>{valueText(metric, metric.comparisonValue)}</strong></div>
                  <div><span>{metric.kind === "count" ? "基线窗次数（28 天）" : "基线均值（28 天）"}</span><strong>{metric.baselineValue !== null ? valueText(metric, metric.baselineValue) : metric.baselineNote ?? "基线数据不足"}</strong></div>
                  <div><span>差值（较对比窗）</span><strong><span aria-hidden="true">{metric.diffSymbol}</span> {metric.diffText}</strong></div>
                </div>
                <p className="week-review-coverage">
                  {metric.kind === "count"
                    ? metric.coverageNote
                    : <>复盘窗有效 {metric.reviewN}/7 天 · 对比窗有效 {metric.comparisonN}/7 天 · 基线窗有效 {metric.baselineN}/28 天 · {metric.coverageNote}</>}
                  {metric.baselineNote ? <> · {metric.baselineNote}</> : null}
                </p>
              </div>
            ))}
          </div>
          {review.strengthCounts ? (
            <p className="week-review-note">
              力量训练（来源：训练记录）：复盘窗 {review.strengthCounts.review} 次 · 对比窗 {review.strengthCounts.comparison} 次 · 基线窗（28 天）{review.strengthCounts.baseline} 次。以上为快照内已存记录，与上面的运动次数（HealthKit 来源）分列呈现，不合并为一个总数，也不据此推算全部训练量。
            </p>
          ) : null}
          {review.insights.length ? (
            <div className="week-review-insights">
              <h3>复盘洞察</h3>
              {review.insights.map((insight) => (
                <article className="week-review-insight" key={insight.metricKey}>
                  <div className="week-review-insight-head">
                    <strong>{insight.label}</strong>
                    <span className="week-review-confidence">置信度{insight.confidence}</span>
                  </div>
                  <p><b>观察：</b>{insight.observation}</p>
                  <p><b>可能解释：</b>{insight.explanation}</p>
                  <p><b>下周动作：</b>{insight.action}</p>
                  <p className="week-review-confidence-note">{insight.confidenceNote}</p>
                </article>
              ))}
            </div>
          ) : (
            <p className="week-review-nodata">无法判断：现有数据未达到生成洞察的门槛。</p>
          )}
          <div className="week-review-focus-block">
            <p className="week-review-focus"><span>下周重点</span>{review.focus}</p>
            <p className="week-review-focus-meta">本次复盘：{fullDateLabel(review.reviewWindow.start)}–{fullDateLabel(review.reviewWindow.end)}／{review.coverageStatusNote}</p>
            {review.statusGapReview.length ? (
              <p className="week-review-status-gap"><span aria-hidden="true">{STATUS_MODE_SYMBOLS[review.statusGapReview[0]?.mode as StatusPeriodView["mode"]] ?? "●"}</span> 复盘窗含状态期 {review.statusGapReview.length} 天（{review.statusGapReview.map((gap) => `${gap.mode} ${dateLabel(gap.date)}`).join("、")}），已按缺口排除，不参与趋势结论{review.statusGapComparison ? `；对比窗另有状态期 ${review.statusGapComparison} 天，同样排除` : ""}。</p>
            ) : null}
            {review.canJudge ? (
              <div className="week-review-feedback">
                <div className="week-review-feedback-actions" role="group" aria-label="下周重点反馈">
                  {(["有帮助", "不适用"] as const).map((choice) => {
                    const selected = feedbackState.selection === choice;
                    return (
                      <button
                        key={choice}
                        type="button"
                        className={`week-review-feedback-btn${selected ? " selected" : ""}`}
                        aria-pressed={selected}
                        aria-label={`反馈这条重点：${choice}`}
                        disabled={feedbackState.status === "saving"}
                        onClick={() => chooseFeedback(choice)}
                      >
                        {selected ? "✓ " : ""}{choice}
                      </button>
                    );
                  })}
                </div>
                <p className="week-review-feedback-status" role="status">{feedbackStatusText}</p>
                {feedbackState.status === "error" || feedbackState.status === "unconfirmed" ? (
                  <button type="button" className="week-review-retry-btn" aria-label="重试保存反馈" onClick={retryFeedback}>重试保存</button>
                ) : null}
                {feedbackState.status === "conflict" ? (
                  <button type="button" className="week-review-retry-btn" aria-label="改用我的选择重新保存反馈" onClick={retryFeedback}>改用我的选择</button>
                ) : null}
                <p className="week-review-note">反馈只记录这条重点对你是否适用，不会改变任何计划、评分或记录，也不代表效果证明。</p>
              </div>
            ) : null}
            {hasTrainingInWindow && onViewTraining ? (
              <button
                type="button"
                className="week-review-training-btn"
                aria-label="查看这段训练记录"
                onClick={() => {
                  saveFocusRangeContext(focusRangeContextStore, buildCurrentFocusContext(feedbackState, cardKey, review.reviewWindow.start, review.reviewWindow.end, review.focus, basisText));
                  onViewTraining({ start: review.reviewWindow.start, end: review.reviewWindow.end });
                }}
              >
                查看这段训练记录
              </button>
            ) : null}
          </div>
          {shownPrevious ? (
            <details className="week-review-previous">
              <summary>上次已反馈重点 · {dateLabel(shownPrevious.windowStart)}–{dateLabel(shownPrevious.windowEnd)} · {shownPrevious.feedback}</summary>
              {focusReadFailed ? (
                <StateNotice kind="error" text={surfaceStateLine("error", "暂时读不到最新状态，下面保留上次成功读到的回看。")} />
              ) : null}
              {shownPrevious.windowEnd === review.reviewWindow.end ? (
                <p className="week-review-previous-same-window">同一复盘窗的较早依据</p>
              ) : null}
              <p className="week-review-previous-focus">当时重点：{shownPrevious.focusText}</p>
              <p className="week-review-previous-basis">当时依据：{shownPrevious.basisText ? shownPrevious.basisText : "旧记录未保存该项"}</p>
              <p className="week-review-previous-rule">规则 v{shownPrevious.ruleVersion}</p>
              {(() => {
                const windows = previousFocusWindows(shownPrevious.windowStart, shownPrevious.windowEnd);
                return (
                  <p className="week-review-previous-windows">
                    当时窗口（按当时复盘窗推导）：复盘窗 {fullDateLabel(windows.review.start)}–{fullDateLabel(windows.review.end)} · 对比窗 {fullDateLabel(windows.comparison.start)}–{fullDateLabel(windows.comparison.end)} · 基线窗 {fullDateLabel(windows.baseline.start)}–{fullDateLabel(windows.baseline.end)}
                  </p>
                );
              })()}
              <p className="week-review-note">上次的意见只记录当时这条重点是否适用，不代表已完成或有效改善。</p>
              {onViewTraining ? (
                <button
                  type="button"
                  className="week-review-training-btn"
                  aria-label="查看上次重点这段训练记录"
                  onClick={() => {
                    saveFocusRangeContext(focusRangeContextStore, buildPreviousFocusContext(shownPrevious));
                    onViewTraining({ start: shownPrevious.windowStart, end: shownPrevious.windowEnd });
                  }}
                >
                  查看这段训练记录
                </button>
              ) : null}
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

// H1.8 radar with honest gaps: a null dimension draws no point and no
// connecting segment (adjacent segments exist only between two available
// dimensions, and the filled shape only when all five are available), its
// axis is dashed, and its label reads 不可用 in words — never a neutral 5,
// never colour alone. Available dimensions carry their numeric score.
function ReadinessRadar({ radar }: { radar: Readiness["radar"] }) {
  const centerX = 110;
  const centerY = 102;
  const radius = 60;
  const pointAt = (index: number, fraction: number) => {
    const angle = (-90 + index * 72) * (Math.PI / 180);
    return { x: centerX + Math.cos(angle) * radius * fraction, y: centerY + Math.sin(angle) * radius * fraction };
  };
  const points = radar.map((dimension, index) => dimension.score === null ? null : pointAt(index, dimension.score / 10));
  const allAvailable = points.every((point) => point !== null);
  const ariaLabel = `五维雷达图：${radar.map((dimension) => dimension.score === null ? `${dimension.label}不可用` : `${dimension.label} ${dimension.score.toFixed(1)} 分`).join("，")}`;
  return (
    <svg className="readiness-radar-svg" viewBox="0 0 220 210" role="img" aria-label={ariaLabel}>
      {[0.25, 0.5, 0.75, 1].map((fraction) => (
        <polygon
          key={fraction}
          className="radar-grid"
          points={radar.map((_, index) => { const point = pointAt(index, fraction); return `${point.x},${point.y}`; }).join(" ")}
        />
      ))}
      {radar.map((dimension, index) => {
        const end = pointAt(index, 1);
        return <line key={dimension.key} className={dimension.score === null ? "radar-axis radar-axis-missing" : "radar-axis"} x1={centerX} y1={centerY} x2={end.x} y2={end.y} />;
      })}
      {allAvailable ? (
        <polygon className="radar-fill" points={points.map((point) => point ? `${point.x},${point.y}` : "").join(" ")} />
      ) : null}
      {points.map((point, index) => {
        const next = points[(index + 1) % points.length];
        if (!point || !next) return null;
        return <line key={`segment-${radar[index]?.key ?? index}`} className="radar-segment" x1={point.x} y1={point.y} x2={next.x} y2={next.y} />;
      })}
      {points.map((point, index) => point ? <circle key={`dot-${radar[index]?.key ?? index}`} className="radar-dot" cx={point.x} cy={point.y} r={3} /> : null)}
      {radar.map((dimension, index) => {
        const label = pointAt(index, 1.22);
        return (
          <text key={`label-${dimension.key}`} className="radar-label" x={label.x} y={label.y} textAnchor="middle">
            <tspan x={label.x}>{dimension.label}</tspan>
            <tspan x={label.x} dy={11} className={dimension.score === null ? "radar-label-missing" : undefined}>{dimension.score === null ? "不可用" : dimension.score.toFixed(1)}</tspan>
          </text>
        );
      })}
    </svg>
  );
}

function ReadinessPanel({ readiness, behaviorImpact, statusMode, compact = false, open: openProp, onOpenChange }: { readiness: Readiness; behaviorImpact: BehaviorImpact; statusMode: StatusModeData; compact?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(!compact);
  const foldOpen = openProp ?? internalOpen;
  const handleFoldToggle = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const next = event.currentTarget.open;
    setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [feeling, setFeeling] = useState(readiness.morningFeeling ?? 5);
  useEffect(() => setFeeling(readiness.morningFeeling ?? 5), [readiness.morningFeeling]);
  // H4.1: today's saved behaviour tags come from the server
  // (behaviorImpact.todayTags, bound to behaviorImpact.todayDate);
  // local state only holds the in-flight selection until it is saved
  // through the same saveMorningCheckin path as the feeling.
  const savedTags = behaviorImpact.todayDate === readiness.date ? behaviorImpact.todayTags : [];
  const savedTagsKey = savedTags.join("|");
  const [tags, setTags] = useState<BehaviorTag[]>(savedTags);
  useEffect(() => { setTags(savedTags); }, [savedTagsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleTag = (tag: BehaviorTag) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
  };
  // L2.3: the check-in outcome is held beside the form — a resolved
  // ok !== true (e.g. forbidden) is a failure, not "已保存"; a
  // failure leaves the slider and tags exactly as chosen and the
  // retry resubmits the failed variables verbatim; the ✓ survives
  // the dashboard refetch the success triggers.
  const [checkinOutcome, setCheckinOutcome] = useState<MutationOutcome | null>(null);
  const saveFeeling = useMutation({
    mutationFn: (vars: { date: string; feeling: number; tags: BehaviorTag[] }) => api.saveMorningCheckin(vars),
    onSuccess: (result, vars) => {
      setCheckinOutcome(okMutationOutcome(result, "已保存晨检", "未保存：仅所有者可保存晨检", () => saveFeeling.mutate(vars)));
      if (result.ok) void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_error, vars) => setCheckinOutcome(failedMutationOutcome("未保存：晨检没有送达，已选的感觉和标签还在。", () => saveFeeling.mutate(vars), "重试保存晨检")),
  });
  // H4.4: inside a status period the panel shows ONLY the status
  // note — no ring, no grade, no radar, no components, no check-in
  // form. The suppression decision and the note text are the
  // server's (statusMode); this branch only renders them.
  if (statusMode.suppressed && statusMode.active) {
    const activePeriod = statusMode.active;
    return (
      <section className="readiness-panel status-mode-active" id="readiness-basis" aria-label="状态期说明">
        <p className="section-kicker">身体准备度 · {dateLabel(readiness.date)}</p>
        <h2 className="status-mode-active-title"><span aria-hidden="true">{STATUS_MODE_SYMBOLS[activePeriod.mode]}</span> 状态期 · {activePeriod.mode}</h2>
        <p className="status-mode-active-note">{statusMode.note}</p>
        <p className="status-mode-active-sub">状态期内不显示训练等级与今日结论；状态日期不进入基线，趋势与逐日记录带状态标记，结论按缺口处理。在下方「状态模式」里可以修改或删除这段状态期。</p>
        <ProvenanceNote id="readiness" missingNow="状态期内分数、组件与雷达按规则置空" />
      </section>
    );
  }
  const scoreStyle = { "--readiness-score": (readiness.score ?? 0) * 10 } as CSSProperties;
  const foldSummaryText = `${readiness.status} · ${readiness.score ?? "—"}/10 · 可用权重 ${readiness.availableWeightPercent.toFixed(1)}% · 置信度${readiness.confidence}${readiness.sleepDebtHours !== null ? ` · 睡眠债 ${readiness.sleepDebtHours.toFixed(1)} 小时` : ""}`;
  return (
    <details className="readiness-panel readiness-fold" id="readiness-basis" open={foldOpen} onToggle={handleFoldToggle}>
      <summary className="readiness-fold-summary" aria-label={foldOpen ? "收起恢复详情" : "展开恢复详情"}>
        <span className="readiness-fold-summary-text">恢复详情 · {foldSummaryText}</span>
        <span className="readiness-fold-action">{foldOpen ? "收起" : "展开"}</span>
      </summary>
      {compact ? (
        <div className="readiness-compact-head">
          <p className="section-kicker">恢复详情</p>
          <span>{readiness.status} · {readiness.score ?? "—"}/10 · 可用权重 {readiness.availableWeightPercent.toFixed(1)}% · 置信度{readiness.confidence}</span>
        </div>
      ) : null}
      {compact ? null : (
      <div className="readiness-score-wrap">
        <div className={`readiness-ring readiness-${readiness.status}`} style={scoreStyle} role="img" aria-label={readiness.score === null ? "身体准备度数据不足" : `身体准备度 ${readiness.score} 分，满分 10 分`}>
          <div><strong>{readiness.score ?? "—"}</strong><span>/ 10</span></div>
        </div>
        <div className="readiness-copy">
          <div className="readiness-meta"><p className="section-kicker">身体准备度 · {dateLabel(readiness.date)}</p><span className={`confidence confidence-${readiness.confidence}`}>置信度{readiness.confidence} · {readiness.signalCount} 项</span></div>
          <h2 id="readiness-title">{readiness.status}</h2>
          <p>{readiness.summary}</p>
          {readiness.sleepDebtHours !== null ? <p className="sleep-debt">7 天睡眠债 <strong>{readiness.sleepDebtHours.toFixed(1)}h</strong></p> : null}
        </div>
      </div>
      )}

      <p className="readiness-reference">{readiness.referenceLabel}</p>
      <div className="readiness-radar">
        <ReadinessRadar radar={readiness.radar} />
      </div>

      <form className="morning-checkin" onSubmit={(event) => { event.preventDefault(); saveFeeling.mutate({ date: readiness.date, feeling, tags }); }}>
        <div><label htmlFor="morning-feeling">今天感觉</label><output htmlFor="morning-feeling">{feeling}/10</output></div>
        <input {...FIELDS.saveMorningCheckin.feeling} id="morning-feeling" aria-label="今天感觉 1 到 10" type="range" value={feeling} onChange={(event) => setFeeling(Number(event.target.value))} />
        <fieldset className="behavior-tags">
          <legend>当天行为（可选，可多选，也可一个都不选）</legend>
          <div className="behavior-tag-options">
            {BEHAVIOR_TAG_OPTIONS.map((tag) => {
              const selected = tags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  className={`behavior-tag-btn${selected ? " selected" : ""}`}
                  aria-pressed={selected}
                  aria-label={`${selected ? "取消行为标签" : "选择行为标签"} ${tag}`}
                  onClick={() => toggleTag(tag)}
                >
                  <span aria-hidden="true">{selected ? "✓" : "○"}</span> {tag}
                </button>
              );
            })}
          </div>
          <p className="behavior-tags-note">记录当天的饮酒、晚睡等行为；「行为—恢复影响」会对照次日 HRV 与准备度，仅看相关性。</p>
        </fieldset>
        <button type="submit" disabled={saveFeeling.isPending}>{saveFeeling.isPending ? "◐ 保存中…" : readiness.morningFeeling === null ? "保存晨检" : "更新晨检"}</button>
        <MutationStatus pending={saveFeeling.isPending} pendingText="正在保存晨检…" outcome={checkinOutcome} retryLabel="重试保存晨检" />
      </form>

      {readiness.adjustments.length ? <div className="readiness-adjustments" aria-label="保守修正规则">{readiness.adjustments.map((item) => <p key={item}>{item}</p>)}</div> : null}

      <details className="readiness-drivers">
        <summary>谁在拉分</summary>
        <div className="readiness-components" aria-label="身体准备度组成">
          {readiness.components.map((component) => (
            <div className="readiness-component" key={component.key}>
              <div><span>{component.label}</span><small>原权重 {component.weight}%</small></div>
              <strong>{component.score ?? "—"}</strong>
              <dl><div><dt>测量日期/窗口</dt><dd>{component.measuredWindow}</dd></div><div><dt>原始值</dt><dd>{component.raw}</dd></div><div><dt>滚动基线</dt><dd>{component.baseline}</dd></div><div><dt>贡献</dt><dd>{component.contribution === null ? "未纳入" : `${component.contribution > 0 ? "+" : ""}${component.contribution.toFixed(2)} z`}</dd></div></dl>
              <p>{component.missingLabel ? <span className="missing-pill">{component.missingLabel}</span> : null}{component.detail}</p>
            </div>
          ))}
        </div>
      </details>
      <details className="readiness-method">
        <summary>评分方法</summary>
        <p>总分 = 5 + 2.0 × 加权平均 z，钳制到 0–10。HRV 32.5%（先取 ln）、静息心率 25%、昨晚睡眠 10%、7 天睡眠银行 10%、训练负荷 15%、呼吸频率 5%（合计 97.5，可用权重百分比按此合计计算）；呼吸只在升高时扣分。缺项权重按可用信号重新归一化。睡眠按时长 50 / 就寝规律 30 / 中断 20 评分。</p>
        <p>基线：被评分记录之前最多 28 个日历日的滚动窗（日指标以被评分完整日之前计，睡眠以今晨之前计，当天/当晚绝不进入自己的基线），每项至少 14 个有效日/晚才成立；中心取中位数，尺度取 1.4826 × MAD（极端值不能把尺度放大到掩盖异常），零 MAD 时用固定下限，z 钳制到 ±2.5。状态期日期不进入基线。7 天睡眠银行是真实近 7 晚累计，按排除当晚后的个人需求判定，窗口见组件详情。</p>
        <p>确定等级门槛：至少两项信号、可用权重至少 60%、HRV/静息心率至少一项有效；低于门槛只显示「数据不足」和缺什么。本次可用权重 {readiness.availableWeightPercent.toFixed(1)}%，实际可用信号：{readiness.components.filter((component) => component.score !== null).map((component) => component.label).join("、") || "无"}。{readiness.gateFailures.length ? `未满足：${readiness.gateFailures.join("；")}。` : "门槛已满足。"}</p>
        <p>修正规则：HRV 被压制且静息心率升高，或睡眠债超过 3 小时，都会直接降一档；今晨无睡眠 session 时睡眠组件缺失、置信度封顶非高、最终不给「全力以赴」；主观晨检只能保守下调。腕温不纳入；今晨参考的平均心率不是静息心率，不进入评分。HRV、静息心率、呼吸频率是上一完整日的测量，日期见组件详情。</p>
        <p>置信度{readiness.confidence}的依据：{readiness.confidenceBasis}。分数看趋势不看单日。这只是健康参考，不做诊断，身体不适请及时看医生。</p>
      </details>
      <ProvenanceNote id="readiness" missingNow={[readiness.components.filter((c) => c.score === null).length ? `未纳入组件：${readiness.components.filter((c) => c.score === null).map((c) => c.label).join("、")}` : null, readiness.morningFeeling === null ? "主观晨检未填" : null, ...readiness.gateFailures].filter(Boolean).join("；") || "无"} />
    </details>
  );
}

function ageLabel(minutes: number | null): string {
  if (minutes === null) return "尚未同步";
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / (24 * 60))} 天前`;
}

function freshnessLabel(freshness: DataStatus["health"]["freshness"]): string {
  if (freshness === "fresh") return "新鲜";
  if (freshness === "today") return "今天更新";
  if (freshness === "stale") return "已过期";
  return "还没有";
}

function freshnessSymbol(freshness: DataStatus["health"]["freshness"]): string {
  if (freshness === "fresh" || freshness === "today") return "✓";
  if (freshness === "stale") return "▲";
  return "—";
}


// H-FRESH-001 diagnostic block: aggregate counts and measurable
// internal intervals only. It intentionally has no attempt/task ids
// or personal values; missing clocks read 未知 and small samples read
// 样本不足, never zero and never a speedup claim.
type SourceTelemetry = DataStatus["telemetry"]["health"];
type TelemetryDuration = SourceTelemetry["durations"]["claimToCallback"];
function telemetryMsLabel(ms: number | null): string {
  if (ms === null) return "未知";
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${(ms / 60_000).toFixed(1)} 分钟`;
}
function TelemetryDurationLine({ label, value }: { label: string; value: TelemetryDuration }) {
  return <li><span>{label}</span><small>最近 {telemetryMsLabel(value.latestMs)} · 样本 {value.sampleCount} · 中位 {value.medianMs === null ? `样本不足（需 5）` : telemetryMsLabel(value.medianMs)} · p90 {value.p90Ms === null ? `样本不足（需 10）` : telemetryMsLabel(value.p90Ms)}</small></li>;
}
function RefreshTelemetryDetails({ telemetry }: { telemetry: DataStatus["telemetry"] }) {
  const sources: Array<{ label: string; row: SourceTelemetry }> = [
    { label: "Apple 健康", row: telemetry.health },
    { label: "训练记录", row: telemetry.strength },
  ];
  return (
    <details className="sync-log-details refresh-telemetry-details">
      <summary>◐ 同步耗时诊断 · 量测基线</summary>
      {!telemetry.available ? <p role="status">✕ 遥测读取失败；同步本身不受影响，也不把失败当成 0 样本。</p> : sources.map(({ label, row }) => (
        <div className="refresh-telemetry-source" key={row.source}>
          <strong>{row.attemptCount ? "✓" : "○"} {label}</strong>
          {row.attemptCount === 0 ? <p>尚无新遥测样本；只从本次上线后的真实尝试开始记录，不回填历史。</p> : <>
            <p>观测窗口 {row.observationStart ? updatedLabel(row.observationStart) : "未知"} → {row.observationEnd ? updatedLabel(row.observationEnd) : "未知"} · 尝试 {row.attemptCount} · 可测完成样本 {row.completedSampleCount} · 在途复用 {row.reuseCount}</p>
            <p>✕ 失败 {row.failureCount}（启动 {row.failures.spawnFailed} · 任务 {row.failures.taskFailed} · 无回传 {row.failures.contractUnsatisfied} · 未确认 {row.failures.unconfirmed} · 冲突 {row.failures.callbackConflict} · 旧版本 {row.failures.callbackIgnored}） · ▲ 超时 {row.timeoutCount} · 重复回调 {row.duplicateCallbackCount} · 忽略回调 {row.ignoredCallbackCount}</p>
            <ul>
              <TelemetryDurationLine label="认领 → 任务派发" value={row.durations.claimToTask} />
              <TelemetryDurationLine label="任务派发 → 回调结算" value={row.durations.taskToCallback} />
              <TelemetryDurationLine label="认领 → 回调结算" value={row.durations.claimToCallback} />
              <TelemetryDurationLine label="来源读取起点 → 回调结算" value={row.durations.readStartToCallback} />
            </ul>
          </>}
          <p>? 上游延迟：{row.upstreamLatency}</p>
        </div>
      ))}
      <p>? 客户端展示时刻：{telemetry.clientDisplay}。样本达到同口径门槛前不做改前/改后对比，也不调整定时器。</p>
    </details>
  );
}

function DataStatusPanel({ dataStatus, unifiedTimeline, displayUnit, marks }: { dataStatus: DataStatus | null; unifiedTimeline: UnifiedDay[]; displayUnit: string; marks?: StatusMarkMap }) {
  const queryClient = useQueryClient();
  const [diag, setDiag] = useState<{ verdict: string; checks: Array<{ key: string; label: string; ok: boolean; detail: string }> } | null>(null);
  // L2.3: 一键体检 writes a diagnosed ledger row server-side, so it
  // is a mutation here: forbidden is a failure (never painted as a
  // verdict), a transport failure keeps the previous verdict on
  // screen and offers the same request again.
  const [diagnoseOutcome, setDiagnoseOutcome] = useState<MutationOutcome | null>(null);
  const diagnose = useMutation({
    mutationFn: () => api.getSyncDiagnostics({}),
    onSuccess: (result) => {
      if (result.forbidden) {
        setDiagnoseOutcome(failedMutationOutcome("体检没有运行：仅所有者可查看数据状态。", () => diagnose.mutate(), "重试体检"));
        return;
      }
      setDiag({ verdict: result.verdict, checks: result.checks });
      setDiagnoseOutcome({ phase: "saved", text: "体检完成，结果见下", retry: null });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: () => setDiagnoseOutcome(failedMutationOutcome("体检请求没有送达，页面保留上次结果。", () => diagnose.mutate(), "重试体检")),
  });
  if (!dataStatus) {
    return (
      <section className="data-status-panel" id="data-status-panel" aria-labelledby="data-status-title">
        <div className="section-heading"><div><p className="section-kicker">数据一体 · 状态</p><h2 id="data-status-title">数据状态</h2></div></div>
        <StateNotice kind="partial" text={partialStateLine(["逐源数据状态（这次读取没有带回）"], ["两个来源的新鲜度与同步状态"], "页面上已存的健康与训练数据")} />
      </section>
    );
  }
  const rows = [dataStatus.health, dataStatus.strength];
  return (
    <section className="data-status-panel" id="data-status-panel" aria-labelledby="data-status-title">
      <div className="section-heading">
        <div><p className="section-kicker">数据一体 · 状态</p><h2 id="data-status-title">数据状态</h2></div>
        <span className={`status-chip ${dataStatus.overall === "ok" ? "status-ok" : dataStatus.overall === "empty" ? "status-missing" : "status-watch"}`}>{dataStatus.overallLabel}</span>
      </div>
      <div className="data-status-rows">
        {rows.map((row) => (
          <div className="data-status-row" key={row.source}>
            <div className="data-status-source">
              <strong>{row.label}</strong>
              <span>{row.detail}</span>
              <dl className="refresh-state-times">
                <div><dt>数据日期</dt><dd>{row.dataDate ?? "暂无"}</dd></div>
                <div><dt>最后成功同步</dt><dd>{row.refresh.lastSuccessAt ? updatedLabel(row.refresh.lastSuccessAt) : "未记录"}</dd></div>
                <div><dt>本次尝试</dt><dd>{row.refresh.lastAttemptAt ? updatedLabel(row.refresh.lastAttemptAt) : "未记录"}</dd></div>
                <div><dt>快照版本</dt><dd>{row.updatedAt ? `${updatedLabel(row.updatedAt)} · ${ageLabel(row.ageMinutes)}` : "暂无"}</dd></div>
              </dl>
              {staleStateLine(row.freshness, row.label, row.updatedAt ? updatedLabel(row.updatedAt) : null, row.ageMinutes === null ? null : ageLabel(row.ageMinutes)) ? <span className="refresh-stale-note">{staleStateLine(row.freshness, row.label, row.updatedAt ? updatedLabel(row.updatedAt) : null, row.ageMinutes === null ? null : ageLabel(row.ageMinutes))}</span> : null}
              {row.refresh.error ? <span className="refresh-error-note" role="status">✕ {row.refresh.error}</span> : row.refresh.result ? <span role="status">✓ {row.refresh.result}</span> : null}
              {row.refresh.taskId ? <small className="refresh-task-id">任务 {row.refresh.taskId.slice(0, 8)}</small> : null}
            </div>
            <div className="data-status-meta">
              <span className={`status-chip ${row.refresh.status === "success" ? "status-ok" : row.refresh.status === "error" || row.refresh.status === "running" ? "status-watch" : "status-missing"}`}><span aria-hidden="true">{refreshStatusSymbol(row.refresh.status)}</span> {refreshStatusLabel(row.refresh.status)}</span>
              <small><span aria-hidden="true">{freshnessSymbol(row.freshness)}</span> 数据{freshnessLabel(row.freshness)}</small>
            </div>
          </div>
        ))}
      </div>
      <ProvenanceNote id="dataStatus" missingNow={rows.flatMap((row) => [row.updatedAt ? null : `${row.label}快照`, row.refresh.lastSuccessAt ? null : `${row.label}最后成功同步未记录`, row.refresh.lastAttemptAt ? null : `${row.label}本次尝试未记录`]).filter(Boolean).join("；") || "无已知的（上游采集时刻未记录）"} />
      <div className="data-status-actions">
        <button className="sync-button" type="button" aria-label="检查数据状态" onClick={() => diagnose.mutate()} disabled={diagnose.isPending}>{diagnose.isPending ? "◐ 检查中…" : "一键体检"}</button>
        <MutationStatus pending={diagnose.isPending} pendingText="正在运行体检…" outcome={diagnoseOutcome} retryLabel="重试体检" />
      </div>
      {diag ? (
        <div className="diagnostics-box" role="status">
          <p><strong>{diag.verdict}</strong></p>
          <ul>{diag.checks.map((check) => <li key={check.key}><span aria-hidden="true">{check.ok ? "✓" : "!"}</span><div><strong>{check.label}</strong><small>{check.detail}</small></div></li>)}</ul>
        </div>
      ) : null}
      <RefreshTelemetryDetails telemetry={dataStatus.telemetry} />
      {dataStatus.recentLogs.length ? (
        <details className="sync-log-details">
          <summary>同步台账 · 最近 {dataStatus.recentLogs.length} 条</summary>
          <div className="sync-log-list">
            {dataStatus.recentLogs.map((log) => (
              <div className="sync-log-row" key={log.id}>
                <span className={`status-chip ${log.status === "saved" ? "status-ok" : log.status === "failed" ? "status-watch" : "status-missing"}`}>{log.status === "saved" ? "已保存" : log.status === "failed" ? "失败" : "体检"}</span>
                <div><strong>{log.source === "health" ? "Apple 健康" : log.source === "strength" ? "训练记录" : "系统"}</strong><small>{log.note}</small></div>
                <time>{updatedLabel(log.createdAt)}</time>
              </div>
            ))}
          </div>
        </details>
      ) : <StateNotice kind="empty" text={emptyStateLine("同步台账里确实还没有任何记录；同步或体检跑过之后会记在这里。")} />}
      {unifiedTimeline.length ? (
        <div className="unified-timeline" aria-label="统一时间线">
          <h3>统一时间线 · 最近 {Math.min(unifiedTimeline.length, 7)} 天</h3>
          <p className="unified-note">仅汇总有记录的时长，缺失不按0</p>
          <ProvenanceNote id="unifiedTimeline" missingNow={`时间线只有有记录的 ${unifiedTimeline.length} 天；步数缺 ${unifiedTimeline.filter((d) => d.steps === null).length} 天、睡眠缺 ${unifiedTimeline.filter((d) => d.sleepHours === null).length} 天`} />
          <div className="unified-list">
            {unifiedTimeline.slice(0, 7).map((day) => {
              const mark = marks?.get(day.date);
              return (
              <div className="unified-row" key={day.date}>
                <span className="unified-date">{dateLabel(day.date)}</span>
                <div className="unified-main">
                  <strong>{day.steps === null ? "步数 —" : `${numberLabel(day.steps)} 步`}{day.sleepHours !== null ? ` · 睡 ${day.sleepHours.toFixed(1)}h` : ""}</strong>
                  <small>{day.hasStrength ? `力量 ${day.strengthSessions} 次 · ${volumeLabel(day.strengthVolume)} ${displayUnit} · ${day.strengthRoutines.map((r) => ROUTINE_LABELS[r as StrengthWorkout["routine"]] ?? r).join("、")}` : "当天没有力量训练"}{unifiedWorkoutText(day) ? ` · ${unifiedWorkoutText(day)}` : ""}{unifiedHkLabel(day) ? ` · ${unifiedHkLabel(day)}` : ""}{day.restingHr !== null ? ` · 静息 ${day.restingHr.toFixed(0)} bpm` : ""}{day.hrvMs !== null ? ` · HRV ${day.hrvMs.toFixed(0)} ms` : ""}</small>
                  {mark ? <small className="unified-status-mark"><span aria-hidden="true">{mark.symbol}</span> 状态期 · {mark.mode}（只作记录）</small> : null}
                </div>
                <span className={`unified-badge ${day.hasHealth && day.hasStrength ? "both" : ""}`}>{day.hasHealth && day.hasStrength ? "两边都有" : day.hasStrength ? "只有力量" : "只有健康"}</span>
              </div>
              );
            })}
          </div>
        </div>
      ) : <StateNotice kind="empty" text={emptyStateLine("统一时间线里确实还没有任何有记录的日子；健康或训练同步到数据后会按天合在一起显示。")} />}
    </section>
  );
}

// H4.4 状态模式 management panel: the owner's own status periods
// （生病 / 受伤 / 旅行 + start/end dates), listed from the server's
// statusMode view and written only through the owner-gated
// saveStatusPeriod / deleteStatusPeriod actions. The panel holds
// only in-flight form state; every stored period, the active-period
// flag, and every effect of a period come from the server.
function StatusModePanel({ statusMode }: { statusMode: StatusModeData }) {
  const queryClient = useQueryClient();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [mode, setMode] = useState<StatusPeriodView["mode"]>("生病");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  // L2.3: save and delete each carry their own worded outcome.
  // A failed save keeps mode/dates/editing target exactly as typed
  // and retries the failed variables verbatim; delete is no longer
  // silent — a refused or lost delete says so beside the list and
  // retries the same period id.
  const [saveOutcome, setSaveOutcome] = useState<MutationOutcome | null>(null);
  const [deleteOutcome, setDeleteOutcome] = useState<MutationOutcome | null>(null);
  const save = useMutation({
    mutationFn: (vars: { id: number | null; mode: StatusPeriodView["mode"]; startDate: string; endDate: string }) => api.saveStatusPeriod(vars),
    onSuccess: (result, vars) => {
      setSaveOutcome(okMutationOutcome(result, "已保存状态期", "未保存", () => save.mutate(vars)));
      if (result.ok) {
        setEditingId(null);
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      }
    },
    onError: (_error, vars) => setSaveOutcome(failedMutationOutcome("未保存：状态期没有送达，已填的类型和日期还在。", () => save.mutate(vars), "重试保存状态期")),
  });
  const remove = useMutation({
    mutationFn: (vars: { id: number; label: string }) => api.deleteStatusPeriod({ id: vars.id }),
    onSuccess: (result, vars) => {
      setDeleteOutcome(okMutationOutcome(result, `已删除状态期（${vars.label}）`, "未删除", () => remove.mutate(vars)));
      if (result.ok) void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_error, vars) => setDeleteOutcome(failedMutationOutcome(`未删除：删除请求没有送达，状态期（${vars.label}）还在。`, () => remove.mutate(vars), "重试删除状态期")),
  });
  const startEdit = (period: StatusPeriodView) => {
    setEditingId(period.id);
    setMode(period.mode);
    setStartDate(period.startDate);
    setEndDate(period.endDate);
    setSaveOutcome(null);
  };
  const datesValid = startDate !== "" && endDate !== "" && startDate <= endDate;
  return (
    <section className="status-mode-panel" aria-labelledby="status-mode-title">
      <div className="section-heading">
        <div><p className="section-kicker">状态模式</p><h2 id="status-mode-title">生病 / 受伤 / 旅行时暂停评级</h2></div>
        {statusMode.active ? <span className="status-chip status-watch"><span aria-hidden="true">{STATUS_MODE_SYMBOLS[statusMode.active.mode]}</span> 状态期 · {statusMode.active.mode}</span> : null}
      </div>
      <p className="status-mode-intro">设置一段状态期后：这段时间内的身体准备度只显示状态说明，不给训练等级；状态日期不进入基线，趋势结论按缺口处理、不下结论；趋势图与逐日记录会对这些日期打标记（符号 + 状态名）。</p>
      {statusMode.periods.length ? (
        <div className="status-period-list">
          {statusMode.periods.map((period) => (
            <div className="status-period-row" key={period.id}>
              <span className="status-period-name"><span aria-hidden="true">{STATUS_MODE_SYMBOLS[period.mode]}</span> {period.mode}</span>
              <span className="status-period-dates">{fullDateLabel(period.startDate)} 至 {fullDateLabel(period.endDate)}</span>
              {statusMode.active?.id === period.id ? <span className="status-period-live">当前生效</span> : null}
              <span className="status-period-actions">
                <button type="button" className="status-period-btn" aria-label={`编辑状态期 ${period.mode} ${period.startDate} 至 ${period.endDate}`} onClick={() => startEdit(period)}>编辑</button>
                <button type="button" className="status-period-btn" aria-label={`删除状态期 ${period.mode} ${period.startDate} 至 ${period.endDate}`} onClick={() => remove.mutate({ id: period.id, label: `${period.mode} ${period.startDate} 至 ${period.endDate}` })} disabled={remove.isPending}>{remove.isPending && remove.variables?.id === period.id ? "◐ 删除中…" : "删除"}</button>
              </span>
            </div>
          ))}
        </div>
      ) : <StateNotice kind="empty" text={emptyStateLine("确实尚未设置任何状态期；不设置时所有结论照常计算。")} />}
      <MutationStatus pending={remove.isPending} pendingText="正在删除状态期…" outcome={deleteOutcome} retryLabel="重试删除状态期" />
      <form
        className="status-mode-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (datesValid) save.mutate({ id: editingId, mode, startDate, endDate });
        }}
      >
        <fieldset className="status-mode-fieldset">
          <legend>{editingId === null ? "新增状态" : "编辑状态"}</legend>
          <div className="status-mode-options" role="group" aria-label="选择状态类型">
            {STATUS_MODE_OPTIONS.map((option) => {
              const selected = mode === option;
              return (
                <button
                  key={option}
                  type="button"
                  className={`behavior-tag-btn${selected ? " selected" : ""}`}
                  aria-pressed={selected}
                  aria-label={`${selected ? "已选择状态" : "选择状态"} ${option}`}
                  onClick={() => setMode(option)}
                >
                  <span aria-hidden="true">{selected ? "✓" : "○"}</span> <span aria-hidden="true">{STATUS_MODE_SYMBOLS[option]}</span> {option}
                </button>
              );
            })}
          </div>
          <div className="status-mode-dates">
            <label className="status-mode-date-field">
              <span>开始日期</span>
              <input {...FIELDS.saveStatusPeriod.startDate} type="date" aria-label="状态开始日期" value={startDate} onChange={(event) => setStartDate(event.target.value)} required />
            </label>
            <label className="status-mode-date-field">
              <span>结束日期</span>
              <input {...FIELDS.saveStatusPeriod.endDate} type="date" aria-label="状态结束日期" value={endDate} onChange={(event) => setEndDate(event.target.value)} required />
            </label>
          </div>
          {startDate !== "" && endDate !== "" && !datesValid ? <p className="status-mode-form-note">结束日期不能早于开始日期。</p> : null}
          <div className="status-mode-form-actions">
            <button type="submit" className="status-mode-save" disabled={!datesValid || save.isPending}>{save.isPending ? "◐ 保存中…" : editingId === null ? "保存状态" : "保存修改"}</button>
            {editingId !== null ? (
              <button type="button" className="status-period-btn" aria-label="取消编辑状态期" onClick={() => { setEditingId(null); setSaveOutcome(null); }}>取消编辑</button>
            ) : null}
          </div>
          <MutationStatus pending={save.isPending} pendingText="正在保存状态期…" outcome={saveOutcome} retryLabel="重试保存状态期" />
        </fieldset>
      </form>
      <ProvenanceNote id="statusMode" missingNow={statusMode.periods.length ? "无（期间为本人声明）" : "尚未设置任何状态期"} />
    </section>
  );
}

// H2.1 今日训练建议 card: renders ONLY the server's readinessAdvice
// (getDashboard) — the tier mapping, the trigger basis, and the
// missing-signal naming are all computed by the pure server module;
// this component never derives a tier from the readiness score or
// status itself. The tier is symbol + text label + numeric level +
// readiness score together, never color alone. H2.2: the 打开训练记录
// entry is honest about the platform having no cross-app deep link —
// it never fabricates a URL; tapping it explains that 训练记录 is a
// separate app to open from the app list, and that this advice is
// never written into the training log. The two apps stay independent.
function ReadinessAdviceCard({ advice }: { advice: ReadinessAdvice }) {
  const [entryNoteOpen, setEntryNoteOpen] = useState(false);
  return (
    <section className="readiness-advice-panel" aria-labelledby="readiness-advice-title">
      <div className="section-heading">
        <div><p className="section-kicker">今日训练建议</p><h2 id="readiness-advice-title">今天练什么强度</h2></div>
        <span className="status-chip status-ok"><span aria-hidden="true">{advice.symbol}</span> {advice.label} · 第 {advice.level} 档</span>
      </div>
      <p className="readiness-advice-tier"><span aria-hidden="true">{advice.symbol}</span> {advice.label} · 第 {advice.level} 档<small>{advice.score !== null ? `准备度 ${advice.score}/10 · 状态「${advice.status}」` : `状态「${advice.status}」 · 暂无分数`}</small></p>
      <p className="readiness-advice-headline">{advice.headline}</p>
      <ul className="readiness-advice-reasons" aria-label="触发依据">
        {advice.reasons.map((reason) => <li key={reason}>{reason}</li>)}
      </ul>
      <div className="readiness-advice-entry">
        <button type="button" className="readiness-advice-entry-btn" aria-label="打开训练记录" aria-expanded={entryNoteOpen} onClick={() => setEntryNoteOpen((open) => !open)}>打开训练记录</button>
        {entryNoteOpen ? <p className="readiness-advice-entry-note" role="status">「训练记录」是另一个独立应用，本看板无法直接跳转（平台暂不支持应用间深链，这里不编造链接）。请从应用列表打开「训练记录」查看或记录训练；这条建议只作参考，不会写入训练记录。</p> : null}
      </div>
      <ProvenanceNote id="readinessAdvice" missingNow={advice.missingSignals.length ? advice.missingSignals.join("；") : "无"} />
    </section>
  );
}

function TodayView({ snapshot, readiness, readinessAdvice, readinessHistory, behaviorImpact, statusMode, onSyncHealth, onSyncStrength, healthSyncing, strengthSyncing, dataStatus, onGoToWeekReview, onGoToDataStatus, strengthState }: { snapshot: Snapshot; readiness: Readiness | null; readinessAdvice: ReadinessAdvice | null; readinessHistory: ReadinessHistoryPoint[]; behaviorImpact: BehaviorImpact; statusMode: StatusModeData; onSyncHealth: () => void; onSyncStrength: () => void; healthSyncing: boolean; strengthSyncing: boolean; dataStatus: DataStatus | null; onGoToWeekReview?: () => void; onGoToDataStatus?: () => void; strengthState: DashboardResponse["strengthState"] }) {
  const [readinessOpen, setReadinessOpen] = useState(false);
  const openReadinessBasis = () => {
    setReadinessOpen(true);
    window.setTimeout(() => document.getElementById("readiness-basis")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  // H0.2: each missing field named with its own coverage label.
  const missing = [
    snapshot.restingHr.value === null ? `静息心率无记录 · ${fieldMissingLabel(snapshot, "restingHr")}` : null,
    snapshot.hrv.value === null ? `HRV 无记录 · ${fieldMissingLabel(snapshot, "hrv")}` : null,
  ].filter(Boolean).join("；");
  const stepsBaselineIncomplete = snapshot.steps.baseline === null || snapshot.steps.usualMin === null || snapshot.steps.usualMax === null || snapshot.steps.status === "数据缺失";
  const stepStatus: Status = snapshot.steps.value === null ? "数据缺失" : stepsBaselineIncomplete ? "基线不足" : snapshot.steps.status;
  const sleepHours = actualSleepHours(snapshot.sleep);
  // H-SWIM-VIS-001: the swim week window is the 7 CALENDAR days
  // ending at dataDate — the same dataDate-anchored window the
  // seven-day facts strip uses. Taking the last 7 historyDaily rows
  // instead would silently stretch the "近7天" across more than 7
  // calendar days on sparse weeks with missing days.
  const swimWindowDates = /^\d{4}-\d{2}-\d{2}$/.test(snapshot.dataDate)
    ? Array.from({ length: 7 }, (_, index) => shiftDateStr(snapshot.dataDate, index - 6))
    : [];
  const swimSummary = swimWeekSummary(snapshot.historyWorkouts, swimWindowDates);
  // LIFE-DESIGN-001-B1B follow-up (P1): the 30-day swim count that
  // used to sit beside the 最近运动记录 heading was dropped when the
  // recent list moved into the workout fold. It is restored here as
  // an always-visible line in the workout block — a different window
  // from the 7-day swim summary above it, not a replacement for it.
  const swimCount30d = snapshot.historyWorkouts.filter((workout) => isSwimWorkout(workout.type)).length;
  const recentWorkoutCount = [...snapshot.historyWorkouts]
    .sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : a.id.localeCompare(b.id)))
    .slice(0, 5).length;
  return (
    <div className="today-view">
      <WhoopHero snapshot={snapshot} readiness={readiness} statusMode={statusMode} dataStatus={dataStatus} onSyncHealth={onSyncHealth} onSyncStrength={onSyncStrength} healthSyncing={healthSyncing} strengthSyncing={strengthSyncing} onViewReadiness={openReadinessBasis} onViewWeekReview={onGoToWeekReview} onViewDataStatus={onGoToDataStatus} />
      {missing ? <StateNotice kind="partial" text={partialStateLine([`${snapshot.dataDate} ${missing}`], ["缺失信号当天的判断"], "其余指标")} /> : null}
      <WeekLoadBlock snapshot={snapshot} readiness={readiness} readinessHistory={readinessHistory} statusMode={statusMode} />
      {readiness ? <ReadinessPanel readiness={readiness} behaviorImpact={behaviorImpact} statusMode={statusMode} compact open={readinessOpen} onOpenChange={setReadinessOpen} /> : <StateNotice kind="partial" text={partialStateLine([missing || "至少两项具备历史基线的信号"], ["身体准备度分数", "今日训练建议"], "已存的步数、睡眠与训练事实")} />}
      {readinessAdvice ? <ReadinessAdviceCard advice={readinessAdvice} /> : null}
      <StatusModePanel statusMode={statusMode} />
      <section className="kpi-board" aria-label="关键健康指标">
        <Kpi label="步数" value={numberLabel(snapshot.steps.value)} detail={snapshot.steps.baseline === null ? `基线数据不足 · ${snapshot.steps.distanceKm?.toFixed(2) ?? "—"} km` : `基线约 ${numberLabel(snapshot.steps.baseline)} · ${snapshot.steps.distanceKm?.toFixed(2) ?? "—"} km`} status={stepStatus} />
        <Kpi label="静息心率" value={numberLabel(snapshot.restingHr.value, 1)} unit="bpm" detail={`基线约 ${snapshot.restingHr.baseline} · 常见 ${snapshot.restingHr.usualMin}–${snapshot.restingHr.usualMax}`} status={snapshot.restingHr.status} />
        <Kpi label="HRV" value={numberLabel(snapshot.hrv.value, 1)} unit="ms" detail={`基线约 ${snapshot.hrv.baseline} · 常见 ${snapshot.hrv.usualMin}–${snapshot.hrv.usualMax}`} status={snapshot.hrv.status} />
        <Kpi label="睡眠" value={sleepHours.toFixed(1)} unit="h" detail={`时长 ${sleepHours.toFixed(1)} 小时`} status={snapshot.sleep.status} anchorLabel="查看睡眠记录" anchorTargetId="sleep-records" />
        {snapshot.morningReference ? (
          <div className="morning-strip kpi-morning-row" aria-label="今晨参考">
            <div><span>今晨参考 · {dateLabel(snapshot.morningReference.date)}</span><strong>HRV {numberLabel(snapshot.morningReference.hrvMs, 1)} ms</strong></div>
            <div><span>平均心率</span><strong>{numberLabel(snapshot.morningReference.avgHrBpm, 1)} bpm</strong></div>
          </div>
        ) : null}
        <ProvenanceNote id="kpi" missingNow={[snapshot.steps.value === null ? `步数（${fieldMissingLabel(snapshot, "steps")}）` : null, snapshot.restingHr.value === null ? `静息心率（${fieldMissingLabel(snapshot, "restingHr")}）` : null, snapshot.hrv.value === null ? `HRV（${fieldMissingLabel(snapshot, "hrv")}）` : null, snapshot.steps.baseline === null ? "步数基线" : null, snapshot.morningReference ? null : "今晨参考", "正常/偏低/偏高阈值未记录"].filter(Boolean).join("；")} />
      </section>
      <StrengthPanel strength={snapshot.strengthTraining} onSync={onSyncStrength} syncing={strengthSyncing} sourceState={strengthState} />
      <div className="dark-panel">
        <SevenDayFacts snapshot={snapshot} statusMode={statusMode} />
      </div>
      <div className="dark-panel">
        <SleepRegularityPanel snapshot={snapshot} />
      </div>
      <section className="data-status-anchor" aria-label="数据状态总览">
        <span>数据状态 · {dataStatus ? dataStatus.overallLabel : "暂无数据状态"}</span>
        <button type="button" className="sync-button" aria-label="查看数据状态" onClick={onGoToDataStatus}>查看数据状态</button>
      </section>
      <SleepPanel sleep={snapshot.sleep} sessionDate={snapshot.sleepSessionDate ?? null} readinessDate={snapshot.morningReference?.date ?? shiftDateStr(snapshot.dataDate, 1)} />
      <section className="workout-block" aria-label="运动记录">
        <div className="workout-line"><div><span>近7天运动</span><strong>{snapshot.workouts.count7d} 次</strong></div><p>{snapshot.workouts.note}</p>{swimSummary.count > 0 ? <p className="workout-swim-line">{swimSummary.label}</p> : null}<p className="workout-swim-line">近30天游泳 {swimCount30d} 次</p></div>
        <details className="workout-recent-fold">
          <summary aria-label={`展开最近 ${recentWorkoutCount} 次运动记录`}>最近 {recentWorkoutCount} 次运动记录</summary>
          <RecentWorkouts snapshot={snapshot} />
        </details>
        <ProvenanceNote id="todayWorkouts" missingNow={[snapshot.historyWorkouts.length ? null : "已存 HealthKit 运动", swimSummary.unknownDistanceCount ? `${swimSummary.unknownDistanceCount} 次游泳距离未知` : null, "近 7 天运动次数口径未记录"].filter(Boolean).join("；")} />
      </section>
    </div>
  );
}

// Recent HealthKit workouts on the 今日 tab. Until now this tab carried
// only a "近7天运动 N 次" count line — the actual sessions (swimming
// included) lived solely in the 历史 tab, buried below the unified
// timeline, the strength history, and the full workouts list, so real
// stored records read as missing. The latest five sessions are listed
// here with Chinese type labels; the full 30 days stay in 历史.
function RecentWorkouts({ snapshot }: { snapshot: Snapshot }) {
  const recent = [...snapshot.historyWorkouts]
    .sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : a.id.localeCompare(b.id)))
    .slice(0, 5);
  return (
    <div className="recent-workouts-list">
      {recent.length ? (
        <div className="record-list">
          {recent.map((workout) => (
            <article className="record-row" key={workout.id}>
              <div>
                <strong>{dateLabel(workout.date)} · {workoutTypeLabel(workout.type)}</strong>
                <span>{workout.distanceMeters === null ? "—" : workout.distanceMeters === 0 ? "0 米" : `${numberLabel(workout.distanceMeters)} 米`}</span>
              </div>
              <dl>
                <div><dt>时长</dt><dd>{workout.durationMinutes === null ? "—" : `${workout.durationMinutes.toFixed(1)} 分`}</dd></div>
                <div><dt>平均心率</dt><dd>{workout.averageHr === null ? "—" : `${workout.averageHr.toFixed(0)} bpm`}</dd></div>
                <div><dt>消耗</dt><dd>{workout.energyKcal === null ? "—" : `${workout.energyKcal.toFixed(0)} kcal`}</dd></div>
              </dl>
            </article>
          ))}
        </div>
      ) : <StateNotice kind="empty" text={emptyStateLine("已存快照里近30天确实没有 HealthKit 运动记录。")} />}
    </div>
  );
}

function ChartPanel({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return <section className="chart-panel"><div className="chart-title"><span>{eyebrow}</span><h2>{title}</h2></div><div className="chart-frame">{children}</div></section>;
}

const tooltipStyle = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 };

// H4.2 训练负荷平衡（ACWR）: renders ONLY the server-computed result
// (getDashboard.acwr, from the pure server module) — the client never
// recomputes a ratio, an average, or a band. Status is always symbol +
// word + number together (color-vision rule), and the calculation
// caliber plus the Garmin threshold source are printed on the panel.
function AcwrPanel({ acwr }: { acwr: Acwr }) {
  if (!acwr) {
    return (
      <section className="acwr-panel" aria-labelledby="acwr-title">
        <div className="history-intro"><p className="section-kicker">训练记录</p><h2 id="acwr-title">训练负荷平衡（ACWR）</h2></div>
        <StateNotice kind="empty" text={emptyStateLine("已存数据里还没有可算 ACWR 的训练记录；训练记录同步后，这里会显示近 7 天急性负荷与近 28 天慢性负荷之比。")} />
        <ProvenanceNote id="acwr" missingNow="训练快照或已完成场次" />
      </section>
    );
  }
  const ratioText = (value: number | null): string => (value === null ? "—" : value.toFixed(2));
  const bandText = (band: NonNullable<Acwr>["volumeBand"], ratio: number | null): string =>
    band ? `${band.symbol} ${band.label} · ACWR ${ratioText(ratio)}` : `— 数据不足 · ACWR ${ratioText(ratio)}`;
  return (
    <section className="acwr-panel" aria-labelledby="acwr-title">
      <div className="history-intro">
        <p className="section-kicker">训练记录 · 负荷平衡</p>
        <h2 id="acwr-title">训练负荷平衡（ACWR）</h2>
        <p>截至 {fullDateLabel(acwr.asOf)} · 急性窗 {dateLabel(acwr.acuteWindowStart)}–{dateLabel(acwr.acuteWindowEnd)}（{acwr.acuteDays} 天）· 慢性窗 {dateLabel(acwr.chronicWindowStart)}–{dateLabel(acwr.chronicWindowEnd)}（{acwr.chronicDays} 天）· 完成训练 急性 {acwr.sessionsAcute} 次 / 慢性 {acwr.sessionsChronic} 次</p>
      </div>
      {acwr.historyNote ? (
        <StateNotice kind="partial" text={partialStateLine([`${acwr.historyNote}，历史不足 28 天`], ["满 28 天口径的慢性负荷"], `慢性负荷按已有 ${acwr.chronicDays} 天平均`)} />
      ) : null}
      {!acwr.hasData ? (
        <StateNotice kind="empty" text={emptyStateLine("近 28 天内确实还没有已完成的训练记录，暂不计算 ACWR；有记录后会按下面的口径显示。")} />
      ) : (
        <div className="acwr-rows">
          <div className="acwr-row">
            <div className="acwr-row-head"><span>训练量 ACWR</span><strong>{bandText(acwr.volumeBand, acwr.volumeAcwr)}</strong></div>
            <p>急性日均 {acwr.acuteVolumeDailyAvg === null ? "—" : volumeLabel(acwr.acuteVolumeDailyAvg)} {acwr.displayUnit}/天（近 7 天共 {acwr.acuteVolumeTotal === null ? "—" : volumeLabel(acwr.acuteVolumeTotal)} {acwr.displayUnit}）· 慢性日均 {acwr.chronicVolumeDailyAvg === null ? "—" : volumeLabel(acwr.chronicVolumeDailyAvg)} {acwr.displayUnit}/天（近 28 天共 {acwr.chronicVolumeTotal === null ? "—" : volumeLabel(acwr.chronicVolumeTotal)} {acwr.displayUnit}）</p>
          </div>
          <div className="acwr-row">
            <div className="acwr-row-head"><span>时长 ACWR</span><strong>{bandText(acwr.durationBand, acwr.durationAcwr)}</strong></div>
            {acwr.durationAcwr === null ? (
              <p>{acwr.chronicDurationMissing > 0 || acwr.acuteDurationMissing > 0
                ? `有 ${Math.max(acwr.acuteDurationMissing, acwr.chronicDurationMissing)} 次已完成训练缺时长记录，时长负荷不完整，暂不计算时长 ACWR（缺失不按 0 计）。`
                : "慢性窗口内时长日均为 0 或无时长记录，暂不计算时长 ACWR。"}</p>
            ) : (
              <p>急性日均 {acwr.acuteDurationDailyAvg === null ? "—" : Math.round(acwr.acuteDurationDailyAvg)} 分钟/天（近 7 天共 {acwr.acuteDurationTotal === null ? "—" : Math.round(acwr.acuteDurationTotal)} 分钟）· 慢性日均 {acwr.chronicDurationDailyAvg === null ? "—" : Math.round(acwr.chronicDurationDailyAvg)} 分钟/天（近 28 天共 {acwr.chronicDurationTotal === null ? "—" : Math.round(acwr.chronicDurationTotal)} 分钟）</p>
            )}
          </div>
        </div>
      )}
      <details>
        <summary className="acwr-method-summary" aria-label="展开 ACWR 计算口径与阈值来源">计算口径与阈值来源</summary>
        <p className="acwr-method">计算口径：急性负荷 = 近 7 天日均（窗口总量 ÷ 实际观察天数）；慢性负荷 = 近 28 天日均（窗口总量 ÷ 实际观察天数）；ACWR = 急性日均 ÷ 慢性日均，训练量与时长分别计算。训练量口径与力量汇总一致：已完成组的重量 × 次数，按场次单位换算（1 lb = 0.45359237 kg）后以 {acwr.displayUnit} 汇总；只计已完成训练。阈值来源：Garmin 公开 Training Load 口径 — ACWR &lt; 0.8 不足（▼）、0.8–1.3 适宜（●）、1.3–1.5 偏高（▲）、&gt; 1.5 过高（◆）。状态始终以符号＋文字＋数字呈现，不只靠颜色区分。本指标借鉴公开概念，不是 Garmin 官方分数，也不是医学测量。</p>
      </details>
      <ProvenanceNote id="acwr" missingNow={[acwr.historyNote, acwr.chronicDurationMissing ? `慢性窗 ${acwr.chronicDurationMissing} 场缺时长` : null, acwr.hasData ? null : "近 28 天已完成训练"].filter(Boolean).join("；") || "无已知的（20 场样本外未知）"} />
    </section>
  );
}

// H4.3 睡眠债与今晚睡眠需求： renders ONLY the server-computed result
// (getDashboard.sleepDebt, from the pure server module) — the client
// never recomputes a debt sum, a baseline, or a bedtime. Status is
// always symbol + word + signed hours together (color-vision rule),
// missing nights are named as missing (never zero-filled, never
// backfilled), and the panel carries the full public formula plus
// the 作息参考、非医疗建议 disclaimer.
function SleepDebtPanel({ sleepDebt }: { sleepDebt: SleepDebt }) {
  if (!sleepDebt) {
    return (
      <section className="sleep-debt-panel" aria-labelledby="sleep-debt-title">
        <div className="history-intro"><p className="section-kicker">睡眠 · 近14天</p><h2 id="sleep-debt-title">睡眠债与今晚睡眠需求</h2></div>
        <StateNotice kind="empty" text={emptyStateLine("已存数据里还没有睡眠记录；睡眠记录同步后，这里会显示近 14 天累计睡眠债与今晚的建议睡眠。")} />
        <ProvenanceNote id="sleepDebt" missingNow="睡眠记录" />
      </section>
    );
  }
  const signedHours = (value: number): string => `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
  return (
    <section className="sleep-debt-panel" aria-labelledby="sleep-debt-title">
      <div className="history-intro">
        <p className="section-kicker">睡眠 · 近14天</p>
        <h2 id="sleep-debt-title">睡眠债与今晚睡眠需求</h2>
        <p>窗口 {dateLabel(sleepDebt.windowStart)}–{dateLabel(sleepDebt.windowEnd)}（共 {sleepDebt.windowDays} 天）· 有睡眠记录 {sleepDebt.recordedNights} 晚 · 缺失 {sleepDebt.missingNights} 晚 · 个人基线基于近 {sleepDebt.baselineNights} 晚</p>
      </div>
      {sleepDebt.missingNights > 0 ? (
        <StateNotice kind="partial" text={partialStateLine([`窗口内 ${sleepDebt.missingNights} 晚无睡眠记录（${sleepDebt.missingDates.map((date) => dateLabel(date)).join("、")}）`], ["这几晚的睡眠债（不计入、不按 0 小时填充，也不用更早日期的记录补齐）"], `已有 ${sleepDebt.recordedNights} 晚`)} />
      ) : null}
      {!sleepDebt.sufficient ? (
        sleepDebt.baselineHours === null
          ? <StateNotice kind="partial" text={partialStateLine([`个人睡眠基线（需要至少 8 晚睡眠记录，目前只有 ${sleepDebt.baselineNights} 晚）`], ["睡眠债", "今晚建议睡眠"], "窗口与已有晚数")} />
          : <StateNotice kind="empty" text={emptyStateLine("近 14 天窗口内确实没有睡眠记录，暂不计算睡眠债与今晚建议。")} />
      ) : (
        <div className="sleep-debt-rows">
          <div className="sleep-debt-row">
            <div className="sleep-debt-row-head"><span>累计睡眠债（近14天）</span><strong>{sleepDebt.status && sleepDebt.debtHours !== null ? `${sleepDebt.status.symbol} ${sleepDebt.status.word} · ${signedHours(sleepDebt.debtHours)} 小时` : "— 数据不足"}</strong></div>
            <p>个人睡眠基线 {sleepDebt.baselineHours === null ? "—" : sleepDebt.baselineHours.toFixed(1)} 小时/晚（近 {sleepDebt.baselineNights} 晚实际睡眠均值，与准备度同一口径）；窗口内 {sleepDebt.recordedNights} 晚逐晚与基线相差累加。{sleepDebt.debtHours !== null && sleepDebt.debtHours < 0 ? "结果为负表示累计睡得比基线多（睡眠盈余）。" : "正数表示累计睡得比基线少。"}</p>
          </div>
          <div className="sleep-debt-row">
            <div className="sleep-debt-row-head"><span>今晚建议睡眠</span><strong>{sleepDebt.suggestedSleepHours === null ? "—" : `${sleepDebt.suggestedSleepHours.toFixed(1)} 小时`}</strong></div>
            <p>基线 {sleepDebt.baselineHours === null ? "—" : sleepDebt.baselineHours.toFixed(1)} 小时 + 今晚偿还 {sleepDebt.extraTonightHours === null ? "—" : sleepDebt.extraTonightHours.toFixed(1)} 小时（未偿睡眠债 × 25%，上限 +1.5 小时；无债或有盈余时今晚偿还为 0）。</p>
          </div>
          <div className="sleep-debt-row">
            <div className="sleep-debt-row-head"><span>建议就寝时间</span><strong>{sleepDebt.suggestedBedtime ?? "—"}</strong></div>
            <p>按常用起床时间 {sleepDebt.usualWakeTime ?? "—"}{sleepDebt.usualWakeFromDefault ? "（暂无足够的起床时间记录，使用默认起床时间 07:00）" : "（近基线夜晚起床时刻的中位数）"}，减去今晚建议睡眠 {sleepDebt.suggestedSleepHours === null ? "—" : sleepDebt.suggestedSleepHours.toFixed(1)} 小时倒推。</p>
          </div>
        </div>
      )}
      <details>
        <summary className="sleep-debt-method-summary" aria-label="展开睡眠债计算公式与说明">计算公式与说明</summary>
        <p className="sleep-debt-method">公式（全部公开）：个人基线 = 最近 14 晚实际睡眠（核心＋深睡＋REM，不含清醒）均值，少于 8 晚不计算；累计睡眠债 = Σ（基线 − 当晚实际睡眠），只对近 14 天窗口内有记录的夜晚求和，可为负（睡眠盈余）；今晚建议睡眠 = 基线 + min（1.5 小时，未偿睡眠债 × 25%）；建议就寝时间 = 常用起床时间 − 今晚建议睡眠。本面板借鉴 Whoop Sleep Need 概念，是作息参考，不是 Whoop 官方数值，也不是医疗建议。状态始终以符号＋文字＋数字呈现，不只靠颜色区分。</p>
      </details>
      <ProvenanceNote id="sleepDebt" missingNow={[sleepDebt.missingNights ? `窗口缺 ${sleepDebt.missingNights} 晚` : null, sleepDebt.baselineHours === null ? `基线（只有 ${sleepDebt.baselineNights} 晚）` : null, sleepDebt.usualWakeFromDefault ? "常用起床样本（用了默认 07:00）" : null].filter(Boolean).join("；") || "无"} />
    </section>
  );
}

// H4.1 行为—恢复影响： renders ONLY the server-computed result
// (getDashboard.behaviorImpact, from the pure server module) — the
// client never recomputes a mean, a difference, or the sample gate.
// Below the gate the row shows 样本不足 with its counts and NO
// difference numbers. Direction is always symbol + word + signed
// number together (color-vision rule), and the panel states plainly
// that this is correlation only, never causation.
function behaviorDiffText(diff: number | null, unit: string): string {
  if (diff === null) return "— 数据不足";
  const symbol = diff > 0 ? "▲" : diff < 0 ? "▼" : "●";
  const word = diff > 0 ? "较高" : diff < 0 ? "较低" : "持平";
  const signedValue = `${diff > 0 ? "+" : ""}${diff.toFixed(1)} ${unit}`;
  return `${symbol} ${word} ${signedValue}`;
}

function BehaviorImpactPanel({ behaviorImpact }: { behaviorImpact: BehaviorImpact }) {
  const { items, threshold } = behaviorImpact;
  return (
    <section className="behavior-panel" aria-labelledby="behavior-impact-title">
      <div className="history-intro">
        <p className="section-kicker">晨检行为 · 次日恢复</p>
        <h2 id="behavior-impact-title">行为—恢复影响</h2>
        <p>每种行为取其有标签日的次日 HRV 与次日准备度均值，与未贴该标签的晨检日次日均值比较。仅相关性、非因果——这里只呈现关联与样本量，不下因果结论，也不是医疗判断。</p>
      </div>
      {!items.length ? (
        <StateNotice kind="empty" text={emptyStateLine("确实还没有晨检行为记录。在今日页的晨检里选上当天的行为标签后，这里会按下面的口径累计对照。")} />
      ) : (
        <div className="behavior-rows">
          {items.map((item: BehaviorImpactItem) => (
            <div className="behavior-row" key={item.tag}>
              <div className="behavior-row-head">
                <span>{item.label}</span>
                {item.sufficient ? (
                  <strong>● 已记录 {item.taggedDays} 天</strong>
                ) : (
                  <strong>◑ 部分数据：样本不足 · 已记录 {item.taggedDays} 天（需 ≥ {threshold} 天），暂不显示差值</strong>
                )}
              </div>
              {item.sufficient ? (
                <>
                  <dl className="behavior-diffs">
                    <div>
                      <dt>次日 HRV 平均差</dt>
                      <dd>{behaviorDiffText(item.hrvDiff, "ms")}</dd>
                      <dd className="behavior-mean">有标签次日均值 {item.hrvTaggedMean === null ? "—" : `${item.hrvTaggedMean.toFixed(1)} ms`} · 基线 {item.hrvBaselineMean === null ? "—" : `${item.hrvBaselineMean.toFixed(1)} ms`}</dd>
                    </div>
                    <div>
                      <dt>次日准备度平均差</dt>
                      <dd>{behaviorDiffText(item.readinessDiff, "分")}</dd>
                      <dd className="behavior-mean">有标签次日均值 {item.readinessTaggedMean === null ? "—" : `${item.readinessTaggedMean.toFixed(1)} 分`} · 基线 {item.readinessBaselineMean === null ? "—" : `${item.readinessBaselineMean.toFixed(1)} 分`}</dd>
                    </div>
                  </dl>
                  <p className="behavior-sample-note">样本说明：次日 HRV 可用配对 {item.hrvTaggedPairs}/{item.taggedDays} 天（次日缺失剔除 {item.hrvExcluded} 天），基线 {item.hrvBaselinePairs} 天；次日准备度可用配对 {item.readinessTaggedPairs}/{item.taggedDays} 天（次日缺失剔除 {item.readinessExcluded} 天），基线 {item.readinessBaselinePairs} 天。无晨检记录的日期不计入基线。</p>
                </>
              ) : (
                <p className="behavior-sample-note">样本说明：有标签 {item.taggedDays} 天，其中次日 HRV 可用配对 {item.hrvTaggedPairs} 天（次日缺失剔除 {item.hrvExcluded} 天）、次日准备度可用配对 {item.readinessTaggedPairs} 天（次日缺失剔除 {item.readinessExcluded} 天）。累计满 {threshold} 天后才显示平均差，目前不下结论。</p>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="behavior-method">计算口径：有标签日 = 晨检里选了该行为的日期；对照取该日期的次日（+1 天）HRV（健康快照每日明细）与次日准备度（评分存档）；基线 = 其余晨检日（未贴该标签）的同类次日均值。次日数据缺失的配对直接剔除并计入样本说明，缺失不按 0 计。任一行为累计有标签日少于 {threshold} 天只显示样本不足，不显示差值。</p>
      <ProvenanceNote id="behaviorImpact" missingNow={items.length ? items.filter((i) => !i.sufficient).map((i) => `${i.label}只有 ${i.taggedDays} 天`).join("；") || "无（各标签已满门槛，剔除数见样本说明）" : "晨检行为记录"} />
    </section>
  );
}

// H3.4 睡眠与训练表现的关联： renders ONLY the server-computed result
// (getDashboard.sleepTraining, from the pure server module) — the
// client never recomputes a pairing, a mean, a difference, or the
// sample gate. Below the hard gate (6 valid pairs) the panel shows
// only 样本不足（当前 n/6) with its counts and NO association numbers.
// Direction is always symbol + word + signed number together
// (color-vision rule), and the panel states plainly that this is
// observational correlation only — never causation, never a medical
// judgement. Display only: nothing here changes a training plan.
function sleepTrainingDiffText(diff: number | null, format: (value: number) => string): string {
  if (diff === null) return "— 数据不足";
  const symbol = diff > 0 ? "▲" : diff < 0 ? "▼" : "●";
  const word = diff > 0 ? "较高" : diff < 0 ? "较低" : "持平";
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${symbol} ${word} ${sign}${format(Math.abs(diff))}`;
}

function SleepTrainingPanel({ sleepTraining }: { sleepTraining: SleepTraining }) {
  if (!sleepTraining) {
    return (
      <section className="sleep-training-panel" aria-labelledby="sleep-training-title">
        <div className="history-intro"><p className="section-kicker">训练记录 · 前一晚睡眠</p><h2 id="sleep-training-title">睡眠与训练表现的关联</h2></div>
        <StateNotice kind="empty" text={emptyStateLine("已存数据里还没有已完成的力量训练可配对；力量训练与睡眠记录同步后，这里会把每次训练与前一晚的睡眠配对，探索两者的关联。")} />
        <ProvenanceNote id="sleepTraining" missingNow="已完成力量训练或睡眠记录" />
      </section>
    );
  }
  const { threshold, pairedCount, totalWorkouts, unpairedCount, baselineNights, baselineHours, sufficient, goodGroup, poorGroup } = sleepTraining;
  const volumeText = (value: number): string => volumeLabel(value);
  const groupLine = (label: string, group: SleepTrainingGroup | null): string => {
    if (!group) return `${label} —`;
    const sleepPart = group.sleepMeanHours === null ? "平均睡眠 —" : `平均睡眠 ${group.sleepMeanHours.toFixed(1)} 小时`;
    const volumePart = group.volumeMean === null ? "平均容量 —" : `平均容量 ${volumeLabel(group.volumeMean)} ${sleepTraining.displayUnit}`;
    const durationPart = group.durationMeanMinutes === null ? "平均时长 —（无时长记录）" : `平均时长 ${Math.round(group.durationMeanMinutes)} 分钟（${group.durationPairs} 次有时长）`;
    const readinessPart = group.readinessMean === null ? "当日准备度 —（无存档）" : `当日准备度均值 ${group.readinessMean.toFixed(1)} 分（${group.readinessPairs} 次有存档）`;
    return `${label} ${group.pairs} 次 · ${sleepPart} · ${volumePart} · ${durationPart} · ${readinessPart}`;
  };
  return (
    <section className="sleep-training-panel" aria-labelledby="sleep-training-title">
      <div className="history-intro">
        <p className="section-kicker">训练记录 · 前一晚睡眠</p>
        <h2 id="sleep-training-title">睡眠与训练表现的关联</h2>
        <p>把每次已完成力量训练与它前一晚的主睡眠配对，按前一晚睡眠相对个人基线分组，比较两组的训练容量与时长均值。本面板仅为观察性相关、不能证明睡眠/恢复导致训练表现变化，也不是医疗判断；纯展示，不改动任何训练计划与记录。</p>
      </div>
      {!sufficient ? (
        <>
          <StateNotice kind="partial" text={partialStateLine([`样本不足（当前 ${pairedCount}/${threshold}，有效配对未满 ${threshold} 次）`], ["睡眠与训练表现的分组对比（目前不渲染任何关联分析、不下任何结论）"], "配对计数")} />
          <p className="sleep-training-sample-note">样本说明：已完成训练共 {totalWorkouts} 次，其中 {unpairedCount} 次缺前一晚主睡眠记录、未进入配对（缺失按缺失处理，不按 0 小时计）。</p>
        </>
      ) : baselineHours === null || !goodGroup || !poorGroup ? (
        <>
          <StateNotice kind="partial" text={partialStateLine([`个人睡眠基线（需要至少 8 晚记录，目前 ${baselineNights} 晚，基线未成立）`], ["按基线分组的比较"], `已配对 ${pairedCount} 次，达到样本门槛`)} />
          <p className="sleep-training-sample-note">样本说明：已完成训练共 {totalWorkouts} 次，其中 {unpairedCount} 次缺前一晚主睡眠记录、未进入配对（缺失按缺失处理，不按 0 小时计）。</p>
        </>
      ) : (
        <>
          <p className="sleep-training-groupdef">分组定义：个人基线 = 最近 {baselineNights} 晚实际睡眠均值 {baselineHours.toFixed(1)} 小时；前一晚睡眠 ≥ 基线为「睡得好组」，低于基线为「睡得差组」。有效配对 {pairedCount} 次（已完成训练 {totalWorkouts} 次，缺前一晚睡眠剔除 {unpairedCount} 次）。</p>
          <div className="sleep-training-rows">
            <div className="sleep-training-row">
              <div className="sleep-training-row-head"><span>训练容量平均差（睡得好组 − 睡得差组）</span><strong>{sleepTrainingDiffText(sleepTraining.volumeDiff, volumeText)} {sleepTraining.displayUnit}</strong></div>
              <p>{groupLine("睡得好组", goodGroup)}</p>
              <p>{groupLine("睡得差组", poorGroup)}</p>
            </div>
            <div className="sleep-training-row">
              <div className="sleep-training-row-head"><span>训练时长平均差（睡得好组 − 睡得差组）</span><strong>{sleepTrainingDiffText(sleepTraining.durationDiff, (value) => `${Math.round(value)} 分钟`)}</strong></div>
              <p>时长只统计有记录的配对：睡得好组 {goodGroup.durationPairs} 次、睡得差组 {poorGroup.durationPairs} 次；缺时长的配对（共 {sleepTraining.durationMissingPairs} 次）不计入时长均值，缺失不按 0 分钟计。</p>
            </div>
            <div className="sleep-training-row">
              <div className="sleep-training-row-head"><span>当日准备度平均差（睡得好组 − 睡得差组）</span><strong>{sleepTrainingDiffText(sleepTraining.readinessDiff, (value) => `${value.toFixed(1)} 分`)}</strong></div>
              <p>当日恢复信号取训练当日的准备度存档分：睡得好组均值 {goodGroup.readinessMean === null ? "—" : `${goodGroup.readinessMean.toFixed(1)} 分`}（{goodGroup.readinessPairs} 次有存档）· 睡得差组均值 {poorGroup.readinessMean === null ? "—" : `${poorGroup.readinessMean.toFixed(1)} 分`}（{poorGroup.readinessPairs} 次有存档）；无存档的配对（共 {sleepTraining.readinessMissingPairs} 次）不计入。</p>
            </div>
          </div>
          <p className="sleep-training-sample-note">以上只是分组均值的描述性对比：样本小、未控制其他因素，只能看作观察性相关，不能据此推断睡眠或恢复造成了训练表现变化。</p>
        </>
      )}
      <p className="sleep-training-method">计算口径：配对 = 一次已完成力量训练 + 其前一晚的主睡眠（以训练日为起床日的主睡眠，实际睡眠 = 核心＋深睡＋REM，与睡眠债同一口径）；训练容量沿用力量汇总口径（已完成组的重量 × 次数，按场次单位以 1 lb = 0.45359237 kg 换算到 {sleepTraining.displayUnit}），时长为该次训练的记录时长。有效配对少于 {threshold} 次只显示样本不足，不显示任何差值。方向始终以符号＋文字＋数字呈现，不只靠颜色区分。</p>
      <ProvenanceNote id="sleepTraining" missingNow={[unpairedCount ? `${unpairedCount} 次缺前一晚睡眠` : null, sleepTraining.durationMissingPairs ? `${sleepTraining.durationMissingPairs} 个配对缺时长` : null, sleepTraining.readinessMissingPairs ? `${sleepTraining.readinessMissingPairs} 个配对无准备度存档` : null, baselineHours === null ? `睡眠基线（${baselineNights} 晚）` : null].filter(Boolean).join("；") || "无已知的（20 场样本外未知）"} />
    </section>
  );
}

// H4.5 月度回顾与长期基线漂移： renders ONLY the server-computed
// result (getDashboard.monthReview, from the pure server module) —
// the client never recomputes a month mean, a baseline, or an
// offset. Each metric row pairs its direction symbol with a word
// AND the signed offset number (color-vision rule); unjudgeable
// rows say 无法判断 and show no offset. The panel states plainly
// that a single month is noisy: offsets and directions only, no
// trend verdict, no medical judgement.
function monthMetricValue(value: number | null, metric: MonthReviewMetric): string {
  if (value === null) return "—";
  return metric.key === "steps" ? Math.round(value).toLocaleString("zh-CN") : value.toFixed(metric.digits);
}

function monthOffsetText(metric: MonthReviewMetric): string {
  if (metric.offset === null) return "";
  if (metric.key === "sleep") return `${metric.offset > 0 ? "+" : ""}${Math.round(metric.offset * 60)} 分钟`;
  const text = metric.key === "steps" ? Math.round(metric.offset).toLocaleString("zh-CN") : metric.offset.toFixed(metric.digits);
  return `${metric.offset > 0 ? "+" : ""}${text} ${metric.unit}`;
}

function MonthReviewPanel({ monthReview }: { monthReview: MonthReview }) {
  if (!monthReview) {
    return (
      <section className="month-review-panel" aria-labelledby="month-review-title">
        <div className="history-intro"><p className="section-kicker">月度回顾 · 长期基线</p><h2 id="month-review-title">月度回顾与长期基线漂移</h2></div>
        <StateNotice kind="partial" text={partialStateLine(["合法的数据日期（月度窗口的锚点）"], ["上一个完整自然月的月均值与长期基线的偏移"])} />
        <ProvenanceNote id="monthReview" missingNow="健康快照" />
      </section>
    );
  }
  return (
    <section className="month-review-panel" aria-labelledby="month-review-title">
      <div className="history-intro">
        <p className="section-kicker">月度回顾 · 长期基线</p>
        <h2 id="month-review-title">月度回顾与长期基线漂移</h2>
        <p>回顾月份：{monthReview.monthLabel}（{dateLabel(monthReview.monthStart)}–{dateLabel(monthReview.monthEnd)}，共 {monthReview.monthDays} 天）· 偏移 = 月均值 − 长期基线</p>
      </div>
      {monthReview.statusExcludedDates.length ? (
        <p className="month-review-note"><span aria-hidden="true">●</span> 回顾月内有 {monthReview.statusExcludedDates.length} 天处于状态期（{monthReview.statusExcludedDates.map((date) => dateLabel(date)).join("、")}），已按缺口排除：不计入月均值，也不计入基线。</p>
      ) : null}
      <div className="month-review-rows">
        {monthReview.metrics.map((metric: MonthReviewMetric) => (
          <div className="month-review-row" key={metric.key}>
            <div className="month-review-row-head">
              <span>{metric.label}</span>
              {metric.judgeable && metric.direction ? (
                <strong>{metric.direction.symbol} {metric.direction.word} · 偏移 {monthOffsetText(metric)}</strong>
              ) : (
                <strong>— 无法判断</strong>
              )}
            </div>
            <p>月均值 {monthMetricValue(metric.monthMean, metric)} {metric.unit}（有效 {metric.validDays}/{monthReview.monthDays} 天）· 长期基线 {metric.baselineSufficient ? `${monthMetricValue(metric.baseline, metric)} ${metric.unit}` : "基线不足"}（基线基于 {metric.baselineDays} {metric.key === "sleep" ? "晚" : "天"}）</p>
            {!metric.judgeable ? (
              <p>{!metric.baselineSufficient
                ? `长期基线有效天数不足（需 ${metric.key === "sleep" ? "≥ 8 晚" : "≥ 14 天"}），暂不判断偏移。`
                : metric.validDays < monthReview.minValidDays
                  ? `回顾月有效天数不足（${metric.validDays} 天，需 ≥ ${monthReview.minValidDays} 天），暂不判断偏移。`
                  : "数据不足，暂不判断偏移。"}</p>
            ) : null}
            {metric.missingDates.length ? (
              <p>缺失日期（不按 0 计）：{metric.missingDates.map((date) => dateLabel(date)).join("、")}。{metric.key === "sleep" ? "睡眠历史仅保留近 35 晚，更早的夜晚不在快照内，按缺失处理。" : ""}</p>
            ) : null}
          </div>
        ))}
      </div>
      <p className="month-review-disclaimer">单月数据噪声较大：本面板只呈现上月均值相对长期基线的偏移事实与方向，不下「上升／变好」一类趋势结论，也不是医疗判断。方向始终以符号＋文字＋数字呈现，不只靠颜色区分。</p>
      <details>
        <summary className="month-review-method-summary" aria-label="展开月度回顾的基线口径与覆盖说明">基线口径与覆盖说明</summary>
        <p className="month-review-method">回顾窗：上一个完整自然月（{monthReview.monthLabel}，{dateLabel(monthReview.monthStart)}–{dateLabel(monthReview.monthEnd)}）。月均值只计回顾窗内的有效日：有完整记录且不在状态期内的日期；当天未结束的部分数据不计入（沿用每日明细的完整日口径），状态期日期经状态模式剔除。各指标的有效天数独立计数；缺失日期不按 0 填充，逐日列在各指标行内。长期基线（截至回顾月末计算）：HRV、静息心率取近 ≤28 天有效日的中位数（稳健统计，至少 14 个有效日，不足则基线不足）；步数取近 ≤28 天完整日步数的中位数（至少 14 个有效日）；睡眠沿用睡眠债的既有口径——最近 ≤14 晚实际睡眠（核心＋深睡＋REM）的均值，至少 8 晚。状态期日期同样不进入任何基线窗口。方向阈值与周复盘共用：HRV ±10%、静息心率 ±3 bpm、睡眠 ±30 分钟、步数 ±20%（相对基线）；达到阈值才标「偏高／偏低」，未达到只标「与基线接近」并照常给出偏移数字。基线不足或回顾月有效天数少于 {monthReview.minValidDays} 天时标「无法判断」，不编造偏移。</p>
      </details>
      <ProvenanceNote id="monthReview" missingNow={monthReview.metrics.map((m) => `${m.label}缺 ${m.missingDates.length} 天${m.judgeable ? "" : "、无法判断"}`).join("；")} />
    </section>
  );
}

// H2.3: the 趋势 view's daily series all follow one 7 / 30-day
// window switch (default 7). Both windows arrive precomputed from
// the server (getDashboard.trendRanges) — series, baselines,
// missing segments, training days, and deviation marks — and this
// view only renders the selected one. When the server field is
// absent (an older snapshot payload), the section falls back to the
// snapshot's own 7-day trends exactly as before.
function TrendsView({ snapshot, acwr, behaviorImpact, sleepDebt, sleepTraining, monthReview, statusMode, trendRanges }: { snapshot: Snapshot; acwr: Acwr; behaviorImpact: BehaviorImpact; sleepDebt: SleepDebt; sleepTraining: SleepTraining; monthReview: MonthReview; statusMode: StatusModeData; trendRanges: TrendRanges }) {
  const [windowDays, setWindowDays] = useState<7 | 30>(7);
  const marks = statusMarkMap(statusMode);
  const activeWindow = trendRanges?.windows.find((win) => win.days === windowDays) ?? null;
  const dense = windowDays === 30;
  const history = useMemo(() => {
    const rows = snapshot.historyDaily.slice(-30);
    const ranged = activeWindow ? rows.filter((row) => row.date >= activeWindow.windowStart && row.date <= activeWindow.windowEnd) : rows;
    return ranged.map((row) => ({ ...row, label: dateLabel(row.date) }));
  }, [snapshot.historyDaily, activeWindow]);
  const trendHasStatusDay = activeWindow
    ? activeWindow.metrics[0]?.points.some((point) => marks.has(point.date)) ?? false
    : snapshot.trends.some((point) => marks.has(point.date));
  const seriesFor = (key: TrendMetricKey) => activeWindow?.metrics.find((metric) => metric.key === key) ?? null;
  const stepsSeries = seriesFor("steps");
  const restingSeries = seriesFor("restingHr");
  const hrvSeries = seriesFor("hrv");
  const sleepSeries = seriesFor("sleep");
  return (
    <div className="trends-view">
      <section className="trends" aria-labelledby="trends-title">
        <div className="section-heading"><div><p className="section-kicker">近{windowDays}天</p><h2 id="trends-title">短期趋势</h2></div><span className="trend-range">{activeWindow ? `${dateLabel(activeWindow.windowStart)}–${dateLabel(activeWindow.windowEnd)}` : `${dateLabel(snapshot.trends[0]?.date ?? snapshot.dataDate)}–${dateLabel(snapshot.trends[snapshot.trends.length - 1]?.date ?? snapshot.dataDate)}`}</span></div>
        <div className="trend-window-bar trend-wide">
          <div className="trend-window-switch" role="group" aria-label="趋势窗口切换，7 天或 30 天">
            {([7, 30] as const).map((days) => (
              <button key={days} type="button" className={windowDays === days ? "selected" : ""} aria-pressed={windowDays === days} onClick={() => setWindowDays(days)}>近 {days} 天</button>
            ))}
          </div>
          {activeWindow?.historyNote ? <span className="trend-history-note">◑ 部分数据：{activeWindow.historyNote}（窗口 {activeWindow.days} 天，实际覆盖 {activeWindow.observedDays} 天；缺失天不按 0 计）</span> : null}
        </div>
        {trendHasStatusDay ? <p className="trend-status-note trend-wide">带符号 + 状态名的日期为状态期：数值只作记录，不进入基线与趋势结论。</p> : null}
        {activeWindow && stepsSeries && restingSeries && hrvSeries && sleepSeries ? (
          <>
            <MetricBars title="步数" unit="步" points={stepsSeries.points} getValue={(point) => point.value} baseline={stepsSeries.baseline} formatValue={trendFormatValue(stepsSeries.digits)} marks={marks} annotations={trendAnnotationMap(activeWindow, "steps")} dense={dense} />
            <MetricBars title="静息心率" unit="bpm" points={restingSeries.points} getValue={(point) => point.value} baseline={restingSeries.baseline} formatValue={trendFormatValue(restingSeries.digits)} marks={marks} annotations={trendAnnotationMap(activeWindow, "restingHr")} dense={dense} />
            <MetricBars title="HRV" unit="ms" points={hrvSeries.points} getValue={(point) => point.value} baseline={hrvSeries.baseline} formatValue={trendFormatValue(hrvSeries.digits)} marks={marks} annotations={trendAnnotationMap(activeWindow, "hrv")} dense={dense} />
            <MetricBars title="睡眠" unit="小时" points={sleepSeries.points} getValue={(point) => point.value} baseline={sleepSeries.baseline} formatValue={trendFormatValue(sleepSeries.digits)} marks={marks} annotations={trendAnnotationMap(activeWindow, "sleep")} dense={dense} />
            <MetricBars title="readiness" unit="分" points={activeWindow.readiness} getValue={(point) => point.value} baseline={null} formatValue={(value) => value.toFixed(1)} marks={marks} annotations={trendAnnotationMap(activeWindow, null)} dense={dense} />
            <TrendMarksSummary win={activeWindow} />
            <TrendLegend />
          </>
        ) : (
          <>
            <StateNotice kind="partial" text={partialStateLine(["服务端趋势窗口"], ["7/30 天切换、睡眠与 readiness 趋势、日期标记"], "快照自带的步数、静息心率与 HRV 趋势")} />
            <MetricBars title="步数" unit="步" points={snapshot.trends} getValue={(point) => point.stepCount} baseline={snapshot.steps.baseline} formatValue={(value) => Math.round(value).toLocaleString("zh-CN")} marks={marks} />
            <MetricBars title="静息心率" unit="bpm" points={snapshot.trends} getValue={(point) => point.restingHrBpm} baseline={snapshot.restingHr.baseline} formatValue={(value) => value.toFixed(value % 1 === 0 ? 0 : 1)} marks={marks} />
            <MetricBars title="HRV" unit="ms" points={snapshot.trends} getValue={(point) => point.hrvMs} baseline={snapshot.hrv.baseline} formatValue={(value) => value.toFixed(value % 1 === 0 ? 0 : 1)} marks={marks} />
          </>
        )}
        <ProvenanceNote id="trends" missingNow={activeWindow ? [activeWindow.historyNote, ...activeWindow.metrics.filter((m) => m.baseline === null).map((m) => `${m.label}基线不足（${m.baselineDays} 天/晚）`), activeWindow.missingSegments.length ? `缺失段 ${activeWindow.missingSegments.length} 段` : null, `readiness 存档缺 ${activeWindow.readiness.filter((pt) => pt.value === null).length}/${activeWindow.readiness.length} 天`].filter(Boolean).join("；") : "服务端趋势缺席，正在用快照自带 7 天 trends 兜底"} />
      </section>

      <section className="strength-trend-section" aria-labelledby="strength-trend-title">
        <div className="history-intro"><p className="section-kicker">训练记录</p><h2 id="strength-trend-title">每周力量负荷</h2><p>按周汇总已完成组的重量 × 次数。</p></div>
        {snapshot.strengthTraining.weeklyTrend.length ? (
          <ChartPanel eyebrow={`总训练量 · ${snapshot.strengthTraining.displayUnit}`} title="周训练趋势">
            <ResponsiveContainer width="100%" height="100%"><BarChart data={snapshot.strengthTraining.weeklyTrend.map((week) => ({ ...week, label: dateLabel(week.weekStart) }))} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={[0, "auto"]} width={50} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Bar dataKey="volume" name="训练量" unit={` ${snapshot.strengthTraining.displayUnit}`} fill="var(--strength)" radius={[3,3,0,0]} /></BarChart></ResponsiveContainer>
          </ChartPanel>
        ) : <StateNotice kind="empty" text={emptyStateLine("已存训练快照里确实还没有周汇总；完成训练记录并同步后，这里会按周显示训练量趋势。")} />}
        <ProvenanceNote id="strengthTrend" missingNow={snapshot.strengthTraining.weeklyTrend.length ? `${snapshot.strengthTraining.weeklyTrend.filter((w) => w.coverageComplete !== true).length}/${snapshot.strengthTraining.weeklyTrend.length} 周无整周覆盖确认` : "周汇总为空"} />
      </section>

      <AcwrPanel acwr={acwr} />

      <SleepDebtPanel sleepDebt={sleepDebt} />

      <BehaviorImpactPanel behaviorImpact={behaviorImpact} />

      <SleepTrainingPanel sleepTraining={sleepTraining} />

      <MonthReviewPanel monthReview={monthReview} />

      {history.length ? (
        <details className="history-charts trends-daily-fold">
          <summary className="trends-daily-summary" aria-label={`展开每日明细，近${windowDays}天，共 ${history.length} 天数据`}>
            <span>每日明细（近{windowDays}天）</span>
            <span>近{windowDays}天 · {history.length} 天数据</span>
            <span>展开</span>
          </summary>
          <div className="history-intro"><p className="section-kicker">近{windowDays}天</p><h2 id="history-charts-title">每日明细</h2><p>缺失值保留为空白，不按 0 计算。</p></div>
          <div className="chart-grid">
            <ChartPanel eyebrow="步数 · 左轴（步）" title="日活动量">
              <ResponsiveContainer width="100%" height="100%"><AreaChart data={history} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={[0, "auto"]} width={46} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Area type="monotone" dataKey="steps" name="步数" unit=" 步" stroke="var(--accent)" fill="var(--accent-fade)" strokeWidth={2.25} connectNulls={false} /></AreaChart></ResponsiveContainer>
            </ChartPanel>
            <ChartPanel eyebrow="左轴 kcal · 右轴 分钟" title="活动能量与运动时间">
              <ResponsiveContainer width="100%" height="100%"><LineChart data={history} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis yAxisId="kcal" domain={[0, "auto"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis yAxisId="minutes" orientation="right" domain={[0, "auto"]} width={34} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Line yAxisId="kcal" type="monotone" dataKey="activeKcal" name="活动能量（实线）" unit=" kcal" stroke="var(--amber)" strokeWidth={2} dot={false} connectNulls={false} /><Line yAxisId="minutes" type="monotone" dataKey="exerciseMinutes" name="运动时间（虚线）" unit=" 分钟" stroke="var(--accent)" strokeWidth={2} strokeDasharray="7 4" dot={{ r: 2.5 }} connectNulls={false} /></LineChart></ResponsiveContainer>
            </ChartPanel>
            <ChartPanel eyebrow="左轴 bpm · 右轴 ms" title="静息心率与 HRV">
              <ResponsiveContainer width="100%" height="100%"><LineChart data={history} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis yAxisId="hr" domain={["dataMin - 3", "dataMax + 3"]} width={34} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis yAxisId="hrv" orientation="right" domain={["dataMin - 5", "dataMax + 5"]} width={34} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Line yAxisId="hr" type="linear" dataKey="restingHr" name="静息心率（实线）" unit=" bpm" stroke="var(--amber)" strokeWidth={2} dot={false} connectNulls={false} /><Line yAxisId="hrv" type="linear" dataKey="hrvMs" name="HRV（虚线）" unit=" ms" stroke="var(--accent)" strokeWidth={2} strokeDasharray="7 4" dot={{ r: 2.5 }} connectNulls={false} /></LineChart></ResponsiveContainer>
            </ChartPanel>
            <ChartPanel eyebrow="游泳 · 米" title="每日游泳距离">
              <ResponsiveContainer width="100%" height="100%"><BarChart data={history} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={[0, "auto"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Bar dataKey="swimMeters" name="游泳距离" unit=" 米" fill="var(--blue)" radius={[3,3,0,0]} /></BarChart></ResponsiveContainer>
            </ChartPanel>
            <ChartPanel eyebrow="体重 · kg" title="称重记录">
              <ResponsiveContainer width="100%" height="100%"><LineChart data={history} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={["dataMin - 0.5", "dataMax + 0.5"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Line type="linear" dataKey="weightKg" name="体重" unit=" kg" stroke="var(--blue)" strokeWidth={2.25} dot={{ r: 3 }} connectNulls={false} /></LineChart></ResponsiveContainer>
            </ChartPanel>
          </div>
          <ProvenanceNote id="dailyCharts" missingNow={`窗内已有行 ${history.length} 天；步数缺 ${history.filter((r) => r.steps === null).length}、HRV 缺 ${history.filter((r) => r.hrvMs === null).length}、体重缺 ${history.filter((r) => r.weightKg === null).length}（无行日期不占横轴）`} />
        </details>
      ) : <StateNotice kind="empty" text={emptyStateLine("这个窗口内确实没有已存的每日明细行；同步到每日数据后，这里会显示每日趋势。")} />}
    </div>
  );
}

// H-SEASON-TAB-001: the 季节专项 tab. This first version carries
// swimming only (the winter ski version is a separate, later design
// line; the swimming history is never deleted when seasons switch).
// Everything renders from seasonSwimSummary over the stored snapshot:
// per-swim cards with all recorded facts, per-session trend charts
// for pace / strokes-per-lap / distance (the compounding view: the
// progression is visible session over session), personal-best marks,
// the latest-vs-trailing-30-day comparison, and expandable per-lap
// detail with the decay conclusion. Sessions saved before the
// pipeline carried swimDetail degrade honestly: known facts show,
// unknown ones read —, and the lap expansion explains why it is
// empty instead of inventing laps.
function SeasonSwimView({ snapshot }: { snapshot: Snapshot }) {
  const summary = useMemo(() => seasonSwimSummary(snapshot.historyWorkouts), [snapshot.historyWorkouts]);
  const { sessions, comparison } = summary;
  const strokeTotals = useMemo(() => swimStrokeTotals(sessions), [sessions]);
  const hasStrokeData = sessions.some((session) => session.segments && session.segments.length);
  const chartRows = sessions.map((session) => ({
    label: dateLabel(session.date),
    pace: session.paceMinPer100m === null ? null : Math.round(session.paceMinPer100m * 100) / 100,
    strokesPerLap: session.strokesPerLap === null ? null : Math.round(session.strokesPerLap * 10) / 10,
    distance: session.distanceMeters,
  }));
  const bestLine = (session: SeasonSwimSession): string[] => {
    const marks: string[] = [];
    if (summary.bestPaceId === session.id) marks.push("★ 个人最佳 · 最快配速");
    if (summary.bestDistanceId === session.id) marks.push("★ 个人最佳 · 最长距离");
    if (summary.bestStrokesPerLapId === session.id) marks.push("★ 个人最佳 · 最低单趟划数");
    return marks;
  };
  return (
    <div className="season-view">
      <section className="season-panel" aria-labelledby="season-swim-title">
        <div className="history-intro">
          <p className="section-kicker">季节专项 · 当前：游泳</p>
          <h2 id="season-swim-title">游泳专项</h2>
          <p className="season-caliber">数据来源：Apple Health 游泳 workout · 池长 25 米（每趟 25 米）· 配速 = 时长 ÷ 距离 × 100（分/100米）· 单趟平均划数 = 总划数 ÷ 趟数 · 逐趟用时只含游进时间，趟间靠墙休息不计入任何一趟。泳姿为按本人数据定标的推测（用时为主、划数为辅）：游得快者判为自由泳、慢者判为蛙泳；Apple Health 无原生泳姿标签。</p>
          <ProvenanceNote id="seasonSwim" missingNow={sessions.length ? [sessions.filter((s) => !s.segments?.length).length ? `${sessions.filter((s) => !s.segments?.length).length} 次无逐趟明细` : null, sessions.filter((s) => s.paceMinPer100m === null).length ? `${sessions.filter((s) => s.paceMinPer100m === null).length} 次无配速` : null, sessions.filter((s) => s.strokesPerLap === null).length ? `${sessions.filter((s) => s.strokesPerLap === null).length} 次无单趟划数` : null].filter(Boolean).join("；") || "无已知的（快照上限外未知）" : "已存游泳场次"} />
        </div>
        {sessions.length ? (
          <>
            {comparison ? (
              <div className="season-compare" aria-label="最近一次与近 30 天均值比较">
                <h3>最近一次 vs 近 30 天均值</h3>
                <p className="season-compare-note">窗口：截至最近一次游泳（{fullDateLabel(comparison.anchorDate)}）的 30 天内共 {comparison.windowCount} 次，最近一次计入均值。差值 = 最近一次 − 均值。</p>
                <dl className="season-compare-grid">
                  <div><dt>配速</dt><dd>{seasonDeltaText(comparison.paceDelta, "pace")}</dd></div>
                  <div><dt>单趟划数</dt><dd>{seasonDeltaText(comparison.strokesPerLapDelta, "strokesPerLap")}</dd></div>
                  <div><dt>距离</dt><dd>{seasonDeltaText(comparison.distanceDelta, "distance")}</dd></div>
                </dl>
              </div>
            ) : null}
            {hasStrokeData ? (
              <div className="season-stroke" aria-label="泳姿构成（推测）">
                <h3>泳姿构成（推测）</h3>
                <p className="season-stroke-note">全部 {sessions.length} 次游泳合计；泳姿按本人数据定标推断，不是 Apple Health 的原生标签。</p>
                <dl className="season-stroke-list">
                  {[strokeTotals.freestyle, strokeTotals.breaststroke].map((stats) => (
                    <div key={stats.group}><dt>{SWIM_STROKE_LABELS[stats.group]}</dt><dd>{swimStrokeGroupLine(stats)}</dd></div>
                  ))}
                </dl>
                {strokeTotals.unclassifiedCount > 0 ? <p className="season-stroke-note">另有未分类 {strokeTotals.unclassifiedCount} 趟（用时与划数都缺失，无法推断）。</p> : null}
                <ProvenanceNote id="swimStroke" missingNow={strokeTotals.unclassifiedCount ? `未分类 ${strokeTotals.unclassifiedCount} 趟` : "无未分类趟（泳姿本身仍是推测）"} />
              </div>
            ) : null}
            <div className="chart-grid">
              <ChartPanel eyebrow="逐次趋势 · 分/100米" title="配速趋势（越低越快）">
                <ResponsiveContainer width="100%" height="100%"><LineChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={["dataMin - 0.1", "dataMax + 0.1"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Line type="linear" dataKey="pace" name="配速" unit=" 分/100米" stroke="var(--blue)" strokeWidth={2.25} dot={{ r: 3 }} connectNulls={false} /></LineChart></ResponsiveContainer>
              </ChartPanel>
              <ChartPanel eyebrow="逐次趋势 · 划/趟" title="单趟划数趋势（越低越省）">
                <ResponsiveContainer width="100%" height="100%"><LineChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={["dataMin - 0.5", "dataMax + 0.5"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Line type="linear" dataKey="strokesPerLap" name="单趟划数" unit=" 划/趟" stroke="var(--accent)" strokeWidth={2.25} dot={{ r: 3 }} connectNulls={false} /></LineChart></ResponsiveContainer>
              </ChartPanel>
              <ChartPanel eyebrow="逐次趋势 · 米" title="距离趋势">
                <ResponsiveContainer width="100%" height="100%"><BarChart data={chartRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}><CartesianGrid stroke="var(--grid)" vertical={false} /><XAxis dataKey="label" interval="preserveStartEnd" tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><YAxis domain={[0, "auto"]} width={42} tickLine={false} axisLine={false} tick={{ fill: "var(--dim)", fontSize: 10 }} /><Tooltip contentStyle={tooltipStyle} /><Bar dataKey="distance" name="距离" unit=" 米" fill="var(--blue)" radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer>
              </ChartPanel>
            </div>
            <div className="season-cards">
              {[...sessions].reverse().map((session) => {
                const decay = seasonSwimDecay(session.segments);
                const marks = bestLine(session);
                const strokeBreakdown = swimStrokeBreakdown(session);
                const strokeClassified = strokeBreakdown.freestyle.lapCount + strokeBreakdown.breaststroke.lapCount;
                return (
                  <article className="season-card" key={session.id} aria-label={`${fullDateLabel(session.date)} 游泳记录`}>
                    <div className="season-card-head">
                      <strong>{fullDateLabel(session.date)}</strong>
                      {marks.length ? <span className="season-best">{marks.join(" · ")}</span> : null}
                    </div>
                    <dl className="season-card-grid">
                      <div><dt>距离</dt><dd>{session.distanceMeters === null ? "—" : `${numberLabel(session.distanceMeters)} 米`}</dd></div>
                      <div><dt>时长</dt><dd>{session.durationMinutes === null ? "—" : `${numberLabel(session.durationMinutes, 1)} 分`}</dd></div>
                      <div><dt>配速</dt><dd>{session.paceMinPer100m === null ? "—" : `${numberLabel(session.paceMinPer100m, 2)} 分/100米`}</dd></div>
                      <div><dt>趟数</dt><dd>{session.lapCount === null ? "—" : `${session.lapCount} 趟`}</dd></div>
                      <div><dt>总划数</dt><dd>{session.totalStrokes === null ? "—" : `${numberLabel(session.totalStrokes)} 划`}</dd></div>
                      <div><dt>单趟平均划数</dt><dd>{session.strokesPerLap === null ? "—" : `${numberLabel(session.strokesPerLap, 1)} 划/趟`}</dd></div>
                      <div><dt>心率均值</dt><dd>{session.averageHr === null ? "—" : `${numberLabel(session.averageHr)} bpm`}</dd></div>
                      <div><dt>心率峰值</dt><dd>{session.maxHr === null ? "—" : `${numberLabel(session.maxHr)} bpm`}</dd></div>
                      <div><dt>热量</dt><dd>{session.energyKcal === null ? "—" : `${numberLabel(session.energyKcal)} kcal`}</dd></div>
                    </dl>
                    {strokeClassified > 0 ? (
                      <p className="season-card-stroke">
                        自由泳 {strokeBreakdown.freestyle.lapCount} 趟 · 蛙泳 {strokeBreakdown.breaststroke.lapCount} 趟（泳姿为推测）
                        {strokeBreakdown.freestyle.lapCount > 0 && strokeBreakdown.breaststroke.lapCount > 0 && strokeBreakdown.freestyle.paceMinPer100m !== null && strokeBreakdown.breaststroke.paceMinPer100m !== null
                          ? ` · 自由泳配速 ${numberLabel(strokeBreakdown.freestyle.paceMinPer100m, 2)} 分/100米 · 蛙泳配速 ${numberLabel(strokeBreakdown.breaststroke.paceMinPer100m, 2)} 分/100米`
                          : ""}
                        {strokeBreakdown.unclassifiedCount > 0 ? ` · 未分类 ${strokeBreakdown.unclassifiedCount} 趟` : ""}
                      </p>
                    ) : null}
                    {session.segments && session.segments.length ? (
                      <details className="season-laps">
                        <summary aria-label={`展开 ${fullDateLabel(session.date)} 逐趟明细，共 ${session.segments.length} 趟`}>逐趟明细 · {session.segments.length} 趟</summary>
                        {decay ? <p className="season-decay">{decay.text}</p> : null}
                        <p className="season-lap-note">「泳姿」列为推测：Apple Health 无原生泳姿标签，按本人数据定标推断（用时为主、划数为辅）。</p>
                        <table className="season-lap-table">
                          <thead><tr><th scope="col">趟</th><th scope="col">用时（秒）</th><th scope="col">划数</th><th scope="col">心率均值</th><th scope="col">泳姿</th></tr></thead>
                          <tbody>
                            {session.segments.map((lap, index) => {
                              const stroke = classifySwimLap(lap.durationSeconds, lap.strokes);
                              return (
                                <tr key={index}><th scope="row">{index + 1}</th><td>{numberLabel(lap.durationSeconds, 1)}</td><td>{lap.strokes === null ? "—" : lap.strokes}</td><td>{lap.averageHr === null ? "—" : numberLabel(lap.averageHr)}</td><td>{stroke === null ? "—" : SWIM_STROKE_LABELS[stroke]}</td></tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </details>
                    ) : (
                      <StateNotice kind="partial" text={partialStateLine(["逐趟明细（这一次的快照还没有逐趟数据，下次同步后补齐，不会用总数推算）"], ["逐趟配速与划水"], "这一次的总数")} />
                    )}
                  </article>
                );
              })}
            </div>
          </>
        ) : <StateNotice kind="empty" text={emptyStateLine("已存快照里确实还没有游泳记录；完成一次游泳并同步 Apple 健康后，这里会按次显示游泳卡、趋势与逐趟明细。")} />}
      </section>
    </div>
  );
}

type HistoryWorkout = Snapshot["historyWorkouts"][number];

function allWorkoutsList(historyWorkouts: HistoryWorkout[]): HistoryWorkout[] {
  return [...historyWorkouts].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.id.localeCompare(b.id);
  });
}

function HistoryView({ snapshot, unifiedTimeline, focusRange, focusContext, currentFocusKey, onReturnToFocus, onViewCurrentFocus, onClearFocusRange, dataStatus, focusFeedback, focusReadFailed, onViewTraining, statusMode, strengthState }: {
  snapshot: Snapshot;
  unifiedTimeline?: UnifiedDay[];
  focusRange?: { start: string; end: string } | null;
  focusContext?: FocusRangeContext | null;
  currentFocusKey?: string | null;
  onReturnToFocus?: () => void;
  onViewCurrentFocus?: () => void;
  onClearFocusRange?: () => void;
  dataStatus?: DataStatus | null;
  focusFeedback?: FocusFeedbackData;
  focusReadFailed?: boolean;
  onViewTraining?: (range: { start: string; end: string }) => void;
  statusMode?: StatusModeData;
  strengthState?: DashboardResponse["strengthState"];
}) {
  const marks = statusMode ? statusMarkMap(statusMode) : undefined;
  const [showAllUnified, setShowAllUnified] = useState(false);
  const [workoutFilter, setWorkoutFilter] = useState<"all" | "swim">("all");
  const strengths = [...snapshot.strengthTraining.workouts].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const allWorkouts = allWorkoutsList(snapshot.historyWorkouts);
  const swimWorkoutCount = snapshot.historyWorkouts.filter((workout) => isSwimWorkout(workout.type)).length;
  const filteredWorkouts = workoutFilter === "swim" ? allWorkouts.filter((workout) => isSwimWorkout(workout.type)) : allWorkouts;
  const muscleSummary = muscleStatus(snapshot.strengthTraining.workouts, laTodayDateString());
  const weights = snapshot.historyDaily.filter((row): row is Daily & { weightKg: number } => row.weightKg !== null).slice().reverse();
  const sleeps = snapshot.historySleeps.slice().reverse();
  // H3.5 training entry landing: the stored sessions inside the
  // review window the owner came from, per source and never merged.
  // The strength list is the snapshot's stored sample (latest
  // sessions only), so it is labelled 已存明细样本 and its possible
  // gap against the full weekly count is stated separately — the
  // weekly totals live in the review card, not in this sample.
  const focusStrengths = focusRange
    ? strengths.filter((workout) => workout.date >= focusRange.start && workout.date <= focusRange.end)
    : [];
  const focusWorkouts = focusRange
    ? allWorkouts.filter((workout) => workout.date >= focusRange.start && workout.date <= focusRange.end)
    : [];
  // H3.5 range landing loop: arriving WITH a range presents only the
  // range section — every full-history section below stays folded
  // until the owner taps 查看全部历史 (or clears the range, which
  // restores the ordinary history page). This view remounts on every
  // entry, so the fold always starts closed for a fresh landing.
  const [showAllHistory, setShowAllHistory] = useState(false);
  const fullHistoryVisible = !focusRange || showAllHistory;
  // CONTEXT-1: the current focus key as it stood when this visit
  // began, captured once at mount. The "updated since opening"
  // notice is judged against this baseline — never against the
  // basis card's own key, which differs from the current key by
  // construction for a previous-source card.
  const [entryCurrentFocusKey] = useState<string | null>(() => currentFocusKey ?? null);
  // Dual time layer: the basis card's feedback line follows the
  // LIVE draft-store state for the context's focusKey (seeded from
  // the store at mount, then kept current by subscription), while
  // the card's focus wording, basis and window stay frozen.
  const focusContextKey = focusContext?.focusKey ?? null;
  const [liveBasisState, setLiveBasisState] = useState<FocusFeedbackState | null>(
    () => (focusContextKey ? loadFocusDraft(focusDraftStore, focusContextKey) : null),
  );
  useEffect(() => {
    if (!focusContextKey) {
      setLiveBasisState(null);
      return undefined;
    }
    setLiveBasisState(loadFocusDraft(focusDraftStore, focusContextKey));
    return subscribeFocusDraft(focusDraftStore, (key, state) => {
      if (key === focusContextKey) setLiveBasisState(state);
    });
  }, [focusContextKey]);
  const focusActiveCount = focusStrengths.filter((workout) => workout.status === "active").length;
  const focusCompletedCount = focusStrengths.length - focusActiveCount;
  // Rolling window vs natural week, presented separately (H3.5):
  // the Monday natural-week buckets from weeklyTrend that overlap
  // the range. A bucket may be shown as a whole-week total ONLY when
  // its whole-week coverage is confirmed complete
  // (coverageComplete === true) and it carries a session count; the
  // gap named beside it is that week's full count minus the
  // COMPLETED stored-sample sessions inside the same natural week
  // (in-progress sessions never count as completed). No qualifying
  // bucket -> the page says so plainly and shows the sample only.
  const focusWeeks = focusRange
    ? snapshot.strengthTraining.weeklyTrend
        .filter((week) => week.coverageComplete === true && week.weekStart <= focusRange.end && shiftDateStr(week.weekStart, 6) >= focusRange.start)
        .map((week) => {
          const weekEnd = shiftDateStr(week.weekStart, 6);
          // WINDOW-1: the whole-week sample count comes from the
          // COMPLETE stored list, never the range subset — a
          // same-week sample outside the selected range still
          // counts toward the week. The in-range sample count stays
          // presented separately in the section heading above.
          const sampleCompleted = naturalWeekSampleCompleted(strengths, week.weekStart, weekEnd);
          const gapInfo = naturalWeekGap(week.sessions, sampleCompleted);
          return { week, weekEnd, sampleCompleted, gap: gapInfo.gap, gapConflict: gapInfo.conflict };
        })
    : [];
  // Rolled-out adjudication (H3.5 round-trip): each source's stored
  // sample is judged against its OWN earliest retained date. When
  // the whole selected range predates that sample and the visit
  // carries a focus context, an empty in-range list reads as
  // 当时明细未保留 — the detail rolled out of the retained sample —
  // never as "there was no training back then".
  const earliestSampleDate = (dates: string[]): string | null =>
    dates.length ? dates.reduce((min, date) => (date < min ? date : min), dates[0] ?? "") : null;
  const strengthEmptyKind = focusRange
    ? focusSampleEmptyKind(focusRange, earliestSampleDate(strengths.map((workout) => workout.date)), !!focusContext)
    : "plain-empty";
  const hkEmptyKind = focusRange
    ? focusSampleEmptyKind(focusRange, earliestSampleDate(allWorkouts.map((workout) => workout.date)), !!focusContext)
    : "plain-empty";
  const basisLines = focusContext ? focusBasisLines(focusContext) : null;
  const focusKeyChanged = focusContext ? focusVisitUpdateNotice(entryCurrentFocusKey, currentFocusKey ?? null) : false;
  const returnFocusLabel = focusContext?.source === "previous" ? "返回上次重点" : "返回本次重点";
  return (
    <div className="history-view">
      {focusRange ? (
        <section className="history-section history-focus-range" aria-labelledby="history-focus-range-title">
          <div className="section-heading"><div><p className="section-kicker">周复盘窗口</p><h2 id="history-focus-range-title">{fullDateLabel(focusRange.start)} – {fullDateLabel(focusRange.end)} 的已存训练记录</h2></div></div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "10px" }} role="group" aria-label="范围视图控制">
            <button type="button" className="week-review-training-btn" style={{ marginTop: 0 }} aria-label={returnFocusLabel} onClick={onReturnToFocus}>{returnFocusLabel}</button>
            <button type="button" className="week-review-training-btn" style={{ marginTop: 0 }} aria-label={showAllHistory ? "只看这段记录" : "查看全部历史"} aria-pressed={showAllHistory} onClick={() => setShowAllHistory((value) => !value)}>{showAllHistory ? "只看这段记录" : "查看全部历史"}</button>
            <button type="button" className="week-review-training-btn" style={{ marginTop: 0 }} aria-label="清除范围" onClick={onClearFocusRange}>清除范围</button>
          </div>
          {focusContext && basisLines ? (
            <div className="history-focus-basis">
              <p className="history-focus-basis-heading">{basisLines.heading}</p>
              <p className="history-focus-basis-focus">{focusContext.focusText}</p>
              <p className="history-focus-basis-feedback">{focusBasisFeedbackLine(focusContext, liveBasisState)}</p>
              {focusContext.source === "previous" && !focusKeyChanged ? (
                <p className="unified-note">这是历史依据卡，按打开时的重点呈现；与当前重点不同属正常回看。</p>
              ) : null}
              {focusKeyChanged ? (
                <div className="history-focus-basis-update">
                  <p>已有更新依据：打开这张卡之后，当前重点已经更新（新快照或新窗口）。这张卡仍按打开时的重点呈现，不自动切换。</p>
                  <button type="button" className="week-review-training-btn" style={{ marginTop: 0 }} aria-label="查看当前重点" onClick={onViewCurrentFocus ?? onReturnToFocus}>查看当前重点</button>
                </div>
              ) : null}
              <h3 className="history-focus-subtitle">当时记录的依据</h3>
              <p className="history-focus-basis-text">{basisLines.basisDisplay}</p>
            </div>
          ) : null}
          <p className="unified-note">以下只呈现快照内已存的明细，两来源分列，不合并为一个总数。{showAllHistory ? "下方已展开全部历史。" : "全量历史各区已收起，点「查看全部历史」才展开。"}</p>
          <ProvenanceNote id="focusRange" missingNow={[focusStrengths.length ? null : "范围内已存力量明细", focusWorkouts.length ? null : "范围内已存 HealthKit 明细", focusWeeks.length ? null : "重叠自然周的已确认整周汇总"].filter(Boolean).join("；") || "无已知的（样本外未知）"} />
          {focusContext ? <h3 className="history-focus-subtitle">当前可核对的记录</h3> : null}
          <h3 className="history-focus-subtitle">力量训练（来源：训练记录）· 已存明细样本 {focusStrengths.length} 次（已完成 {focusCompletedCount} 次{focusActiveCount ? ` · 进行中 ${focusActiveCount} 次，进行中不计入完成` : ""}）</h3>
          {focusStrengths.length ? (
            <div className="strength-history-list">{focusStrengths.map((workout) => (
              <details className="strength-history-row" key={`focus-${workout.id}`}>
                <summary>
                  <span className={`routine-dot routine-${workout.routine}`}>{ROUTINE_LABELS[workout.routine]}</span>
                  <span><strong>{dateLabel(workout.date)} · {workout.status === "active" ? "进行中（不计入完成）" : `已完成 · ${durationLabel(workout.durationMinutes)}`}</strong><small>{workout.completedSets}/{workout.totalSets} 组 · 来源：训练记录</small></span>
                  <span className="history-volume">{volumeLabel(workout.totalVolume)} {workout.unit}</span>
                  <i aria-hidden="true">›</i>
                </summary>
                <div className="strength-exercise-list">
                  {workout.exercises.length ? workout.exercises.map((exercise) => <div key={exercise.key}><span>{exercise.name}</span><strong>{volumeLabel(exercise.volume)} {workout.unit}</strong><small>{exercise.sets.filter((set) => set.completed).map((set) => `${set.weight ?? "自重"}×${set.reps ?? "—"}`).join(" / ") || "未完成"}</small></div>) : <StateNotice kind="partial" text={partialStateLine(["动作明细（该条未收录动作明细）"], ["每个动作的组数与重量"], "该条的日期与汇总")} />}
                </div>
              </details>
            ))}</div>
          ) : strengthEmptyKind === "rolled-out" ? <StateNotice kind="partial" text={partialStateLine(["当时明细未保留（已存样本只覆盖最近一段，这段时间的明细已滚出）"], ["这段时间练了什么"], "复盘窗的汇总数字")} /> : <StateNotice kind="empty" text={emptyStateLine("这段时间确实没有已存的力量训练明细。")} />}
          <p className="unified-note">力量明细是快照内已存明细样本（仅最近若干次），可能少于完整周汇总；完整周次数以复盘卡的周汇总为准，两者缺口分开呈现，不用样本冒充全量。</p>
          <div className="history-focus-weeks">
            <h3 className="history-focus-subtitle">相关自然周汇总 · 周一–周日</h3>
            <p className="unified-note">自然周按周一到周日计，可能跨出所选范围；与这段时间重叠的多个自然周各自是整周口径，不相加成七天总数。</p>
            {focusWeeks.length ? focusWeeks.map(({ week, weekEnd, sampleCompleted, gap, gapConflict }) => (
              gapConflict ? (
                <p className="unified-note" key={week.weekStart}>全量周汇总（自然周 {fullDateLabel(week.weekStart)}–{fullDateLabel(weekEnd)}）：整周汇总 {week.sessions} 次 · 容量 {volumeLabel(week.volume)} {snapshot.strengthTraining.displayUnit}。已存完成样本 {sampleCompleted} 次多于整周汇总 {week.sessions} 次，口径冲突，未硬补为 0；自然周与上面的滚动复盘窗不是同一窗口，数字分开呈现。</p>
              ) : (
                <p className="unified-note" key={week.weekStart}>全量周汇总（自然周 {fullDateLabel(week.weekStart)}–{fullDateLabel(weekEnd)}）：整周汇总 {week.sessions} 次 / 同周已存完成样本 {sampleCompleted} 次 / 缺口 {gap} 次 · 容量 {volumeLabel(week.volume)} {snapshot.strengthTraining.displayUnit}；自然周与上面的滚动复盘窗不是同一窗口，数字分开呈现。</p>
              )
            )) : (
              <p className="unified-note">本页未取得全量周汇总：与这段时间重叠的自然周没有已确认整周覆盖的周汇总；下面仍可查看已存明细样本，不新造数字。</p>
            )}
          </div>
          <h3 className="history-focus-subtitle">运动记录（HealthKit 来源）{focusWorkouts.length} 次</h3>
          {focusWorkouts.length ? (
            <div className="record-list">{focusWorkouts.map((workout) => (
              <article className="record-row" key={`focus-${workout.id}`}>
                <div><strong>{dateLabel(workout.date)} · {workoutTypeLabel(workout.type)}</strong><span>{workout.distanceMeters === null ? "—" : workout.distanceMeters === 0 ? "0 米" : `${numberLabel(workout.distanceMeters)} 米`}</span></div>
                <dl><div><dt>时长</dt><dd>{workout.durationMinutes === null ? "—" : `${workout.durationMinutes.toFixed(1)} 分`}</dd></div><div><dt>平均心率</dt><dd>{workout.averageHr === null ? "—" : `${workout.averageHr.toFixed(0)} bpm`}</dd></div><div><dt>消耗</dt><dd>{workout.energyKcal === null ? "—" : `${workout.energyKcal.toFixed(0)} kcal`}</dd></div></dl>
              </article>
            ))}</div>
          ) : hkEmptyKind === "rolled-out" ? <StateNotice kind="partial" text={partialStateLine(["当时明细未保留（已存样本只覆盖最近一段，这段时间的明细已滚出）"], ["这段时间有哪些运动"], "复盘窗的汇总数字")} /> : <StateNotice kind="empty" text={emptyStateLine("这段时间确实没有已存的 HealthKit 运动记录。")} />}
        </section>
      ) : null}
      {fullHistoryVisible ? (<>
      {focusFeedback ? (
        <div className="dark-panel history-week-review-panel">
          <WeekReviewPanel snapshot={snapshot} focusFeedback={focusFeedback} focusReadFailed={focusReadFailed ?? false} onViewTraining={onViewTraining} statusMode={statusMode} />
        </div>
      ) : null}
      <DataStatusPanel dataStatus={dataStatus ?? null} unifiedTimeline={unifiedTimeline ?? []} displayUnit={snapshot.strengthTraining.displayUnit} marks={marks} />
      {unifiedTimeline && unifiedTimeline.length ? (
        <details className="history-section history-fold">
          <summary className="history-fold-summary" aria-label={`展开一体时间线，共 ${unifiedTimeline.length} 天`}>
            <span>一体时间线 · 每天合在一起看</span>
            <span>{unifiedTimeline.length} 天</span>
            <span>展开</span>
          </summary>
        <section aria-labelledby="unified-history-title">
          <div className="section-heading"><div><p className="section-kicker">一体时间线</p><h2 id="unified-history-title">每天合在一起看</h2></div><span className="record-count">{unifiedTimeline.length} 天</span></div>
          <p className="unified-note">仅汇总有记录的时长，缺失不按0</p>
          <ProvenanceNote id="unifiedTimeline" missingNow={`时间线只有有记录的 ${unifiedTimeline.length} 天；步数缺 ${unifiedTimeline.filter((d) => d.steps === null).length} 天、睡眠缺 ${unifiedTimeline.filter((d) => d.sleepHours === null).length} 天`} />
          <div className="unified-list">
            {(showAllUnified ? unifiedTimeline : unifiedTimeline.slice(0, 7)).map((day) => {
              const mark = marks?.get(day.date);
              return (
              <div className="unified-row" key={day.date}>
                <span className="unified-date">{dateLabel(day.date)}</span>
                <div className="unified-main"><strong>{day.steps === null ? "步数 —" : `${numberLabel(day.steps)} 步`}{day.sleepHours !== null ? ` · 睡 ${day.sleepHours.toFixed(1)}h` : ""}</strong><small>{day.hasStrength ? `力量 ${day.strengthSessions} 次 · ${volumeLabel(day.strengthVolume)} ${snapshot.strengthTraining.displayUnit}` : "没有力量训练"}{unifiedWorkoutText(day) ? ` · ${unifiedWorkoutText(day)}` : ""}{unifiedHkLabel(day) ? ` · ${unifiedHkLabel(day)}` : ""}</small>{mark ? <small className="unified-status-mark"><span aria-hidden="true">{mark.symbol}</span> 状态期 · {mark.mode}（只作记录）</small> : null}</div>
                <span className={`unified-badge ${day.hasHealth && day.hasStrength ? "both" : ""}`}>{day.hasHealth && day.hasStrength ? "两边都有" : day.hasStrength ? "只有力量" : "只有健康"}</span>
              </div>
              );
            })}
          </div>
          {!showAllUnified && unifiedTimeline.length > 7 ? (
            <button type="button" className="history-show-all-btn" aria-label="查看全部时间线" onClick={() => setShowAllUnified(true)}>查看全部（共 {unifiedTimeline.length} 天）</button>
          ) : null}
        </section>
        </details>
      ) : null}
      <details className="history-section history-fold">
        <summary className="history-fold-summary" aria-label={`展开力量训练历史，共 ${strengths.length} 次`}>
          <span>力量训练历史</span>
          <span>{strengths.length} 次</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="strength-history-title">
        <div className="section-heading"><div><p className="section-kicker">训练记录</p><h2 id="strength-history-title">力量训练历史</h2></div><span className="record-count">{strengths.length} 次</span></div>
        <ProvenanceNote id="strengthHistory" missingNow={strengths.length ? "20 场样本之外的更早历史不在本 app" : "已存力量场次"} />
        {strengths.length ? <div className="strength-history-list">{strengths.map((workout) => (
          <details className="strength-history-row" key={workout.id}>
            <summary>
              <span className={`routine-dot routine-${workout.routine}`}>{ROUTINE_LABELS[workout.routine]}</span>
              <span><strong>{dateLabel(workout.date)} · {workout.status === "active" ? "进行中" : durationLabel(workout.durationMinutes)}</strong><small>{workout.completedSets}/{workout.totalSets} 组</small></span>
              <span className="history-volume">{volumeLabel(workout.totalVolume)} {workout.unit}</span>
              <i aria-hidden="true">›</i>
            </summary>
            <div className="strength-exercise-list">
              {workout.exercises.map((exercise) => <div key={exercise.key}><span>{exercise.name}</span><strong>{volumeLabel(exercise.volume)} {workout.unit}</strong><small>{exercise.sets.filter((set) => set.completed).map((set) => `${set.weight ?? "自重"}×${set.reps ?? "—"}`).join(" / ") || "未完成"}</small></div>)}
            </div>
          </details>
        ))}</div> : <StateNotice {...strengthSourceState(strengthState ?? "ok", snapshot.strengthTraining.note)} />}
      </section>
      </details>

      <details className="history-section history-fold">
        <summary className="history-fold-summary" aria-label={`展开肌群状态，共 ${muscleSummary.groups.length} 个肌群`}>
          <span>肌群状态</span>
          <span>{muscleSummary.groups.length} 个肌群 · 近7天有记录 {muscleSummary.sections.recent.length} 个</span>
          <span>展开</span>
        </summary>
        <MuscleStatusPanel strength={snapshot.strengthTraining} strengthState={strengthState ?? "ok"} />
      </details>

      <details className="history-section history-fold all-workouts-fold">
        <summary className="history-fold-summary" aria-label={`展开全部运动记录，共 ${allWorkouts.length} 次`}>
          <span>全部运动记录</span>
          <span>{allWorkouts.length} 次 · 其中游泳 {swimWorkoutCount} 次</span>
          <span>展开</span>
        </summary>
      <section className="all-workouts-section" aria-labelledby="all-workouts-title">
        <div className="section-heading"><div><p className="section-kicker">HealthKit workout</p><h2 id="all-workouts-title">全部运动记录</h2></div><span className="record-count">{filteredWorkouts.length} 次</span></div>
        <div className="workout-filter" role="group" aria-label="运动记录筛选">
          <button type="button" aria-pressed={workoutFilter === "all"} aria-label="显示全部运动记录" className={workoutFilter === "all" ? "selected" : ""} onClick={() => setWorkoutFilter("all")}>全部</button>
          <button type="button" aria-pressed={workoutFilter === "swim"} aria-label="只看游泳记录" className={workoutFilter === "swim" ? "selected" : ""} onClick={() => setWorkoutFilter("swim")}>只看游泳</button>
        </div>
        <ProvenanceNote id="allWorkouts" missingNow={allWorkouts.length ? `${allWorkouts.filter((w) => w.distanceMeters === null).length} 次缺距离、${allWorkouts.filter((w) => w.averageHr === null).length} 次缺平均心率；场次起止时刻未记录` : "已存 HealthKit 运动"} />
        {filteredWorkouts.length ? <div className="record-list">{filteredWorkouts.map((workout) => <article className="record-row" key={workout.id}><div><strong>{dateLabel(workout.date)} · {workoutTypeLabel(workout.type)}</strong><span>{workout.distanceMeters === null ? "—" : workout.distanceMeters === 0 ? "0 米" : `${numberLabel(workout.distanceMeters)} 米`}</span></div><dl><div><dt>时长</dt><dd>{workout.durationMinutes === null ? "—" : `${workout.durationMinutes.toFixed(1)} 分`}</dd></div><div><dt>平均心率</dt><dd>{workout.averageHr === null ? "—" : `${workout.averageHr.toFixed(0)} bpm`}</dd></div><div><dt>消耗</dt><dd>{workout.energyKcal === null ? "—" : `${workout.energyKcal.toFixed(0)} kcal`}</dd></div></dl></article>)}</div> : workoutFilter === "swim" && allWorkouts.length ? <StateNotice kind="filterEmpty" text={filterEmptyStateLine("只看游泳", allWorkouts.length, "次 HealthKit 运动记录")} /> : <StateNotice kind="empty" text={emptyStateLine("已存快照里近30天确实没有 HealthKit 运动记录。")} />}
      </section>
      </details>

      <details className="history-section history-fold">
        <summary className="history-fold-summary" aria-label={`展开体重记录，共 ${weights.length} 次`}>
          <span>体重记录</span>
          <span>{weights.length} 次</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="weight-history-title">
        <div className="section-heading"><div><p className="section-kicker">近30天</p><h2 id="weight-history-title">体重记录</h2></div><span className="record-count">{weights.length} 次</span></div>
        <ProvenanceNote id="weightHistory" missingNow={weights.length ? "称重时刻与当日次数未记录" : "体重记录"} />
        {weights.length ? <div className="weight-list">{weights.map((row) => <div key={row.date}><span>{dateLabel(row.date)}</span><strong>{row.weightKg.toFixed(2)} kg</strong></div>)}</div> : <StateNotice kind="empty" text={emptyStateLine("已存快照里近30天确实没有体重记录。")} />}
      </section>
      </details>

      <details className="history-section history-fold">
        <summary className="history-fold-summary" aria-label={`展开睡眠历史，共 ${sleeps.length} 晚`}>
          <span>睡眠历史</span>
          <span>{sleeps.length} 晚</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="sleep-history-title">
        <div className="section-heading"><div><p className="section-kicker">最近记录</p><h2 id="sleep-history-title">睡眠历史</h2></div><span className="record-count">{sleeps.length} 晚</span></div>
        <ProvenanceNote id="sleepHistory" missingNow={sleeps.length ? "质量公式未记录；35 晚之前已滚出" : "睡眠历史"} />
        {sleeps.length ? <div className="sleep-list">{sleeps.map((sleep) => <article key={`${sleep.date}-${sleep.start}`}><div><strong>{dateLabel(sleep.date)}</strong><span>{sleep.start}–{sleep.end}</span></div><div><strong>{sleep.totalHours.toFixed(1)} 小时</strong><span>质量 {numberLabel(sleep.quality)}</span></div></article>)}</div> : <StateNotice kind="empty" text={emptyStateLine("已存快照里确实暂无睡眠历史记录。")} />}
      </section>
      </details>
      </>) : null}
    </div>
  );
}

// LIFE-C1 人生游戏 (CWEB-MVP-001·S1 + S2) 角色 view: Diablo-style
// character sheet — level/XP/gold header, attribute list with加点
// controls, equipment slots + shop, daily tasks, main quest, ledger.
// It reads ONLY the getGameState action — its own query, fully separate
// from getDashboard — so a game-layer failure renders as a note inside
// this view and can never take the health views down with it. Mutations
// (allocate/buy/equip/unequip) are owner-only server actions; this view
// just calls them and invalidates the game query. Status is always text
// + symbol, never color alone (owner is color-vision deficient);
// category symbols differ in shape: ▲ steps, ◑ sleep, ■ strength,
// ★ quest, ✦ daily task, ✧ reward redemption.
const GAME_CATEGORY_META: Record<GameCategory, { label: string; symbol: string }> = {
  steps: { label: "步行", symbol: "▲" },
  sleep: { label: "主睡眠", symbol: "◑" },
  strength: { label: "力量训练", symbol: "■" },
  quest_steps: { label: "主任务 · 步行达标", symbol: "★" },
  daily_task: { label: "每日任务", symbol: "✦" },
  reward_redeem: { label: "奖励兑换", symbol: "✧" },
};

const GAME_TASK_LABELS: Record<string, string> = {
  steps_10000: "每日任务 · 步行 10,000 步",
  strength_1: "每日任务 · 力量训练 1 次",
  sleep_7h30: "每日任务 · 主睡眠 ≥ 7.5 小时",
};

type GameAttributeKey = "strength" | "endurance" | "spirit" | "stamina";
const GAME_ATTRIBUTE_META: { key: GameAttributeKey; label: string; symbol: string; domain: GameState["domainBonuses"][number]["domain"]; domainLabel: string }[] = [
  { key: "strength", label: "力量", symbol: "◆", domain: "strength", domainLabel: "力量训练经验" },
  { key: "endurance", label: "耐力", symbol: "▲", domain: "steps", domainLabel: "步行经验" },
  { key: "spirit", label: "精神", symbol: "◑", domain: "sleep", domainLabel: "睡眠经验" },
  { key: "stamina", label: "体力", symbol: "●", domain: "quest_steps", domainLabel: "主任务经验" },
];

const GAME_SLOT_META: { slot: "weapon" | "armor" | "accessory"; label: string; symbol: string }[] = [
  { slot: "weapon", label: "武器", symbol: "▸" },
  { slot: "armor", label: "护甲", symbol: "▣" },
  { slot: "accessory", label: "饰品", symbol: "◎" },
];

// LIFE-C1 人生游戏 S3 (CWEB-MVP-001·S3) 奖励 section: the owner's own
// reward list on the same gold ledger, in three states — list →
// confirmation preview → receipt. It runs its own ["rewards"] query
// (getRewards settles and returns the saved balance + the balance
// version a preview pins), separate from the ["game"] query, so a
// rewards failure renders as a note inside this section only. Status
// is always text + symbol + numbers, never color alone: ✓ 余额足够 /
// 还差 N 金币. Balance three-state text is fixed: verified + short →
// 还差 N; verified + enough → 可兑换 (preview pins the current
// version); unverified (getRewards ok:false) → 余额暂不可核实, with
// the list, the goal, and old receipts kept and redemption writes
// paused — never a 0 or a green "enough" standing in for an unknown
// balance. A redemption whose outcome is unknown (typed busy, a lost
// response, a transport failure) lands in an explicit 兑换结果未确认
// state that keeps the SAME requestId and the fixed request content
// and resolves only by certifying a final success (read-only receipt
// lookup, then an idempotent retry with the identical arguments) —
// never through a fresh request that could charge twice, and a
// not-found lookup says 未确认, never "没有入账". The pending draft
// is persisted on submit, so reopening the page offers a recovery
// entry for the same identity instead of minting a new key. Failed
// saves/redemptions keep the list and the drafts.
//
// Single-pending-intent rule: while one redemption is unconfirmed,
// NO entry point may mint a new intent — openPreview first routes
// back into the pending intent's unconfirmed flow along its original
// requestId (it never generates a new key and never overwrites the
// one recovery slot), and the submit hook refuses to store a
// different draft over a pending one. List edits and goal selection
// stay available throughout; only a new redemption waits until the
// pending intent reaches a terminal classification.
//
// Cross-tab hardening (P0-2): a localStorage read is not a lock, so
// the redeem mutationFn RE-CHECKS the slot at send time — a
// different pending requestId already stored (another tab submitted
// after this tab's preview opened) means the request is never sent;
// the mutation fails locally and routes into the STORED intent's
// unconfirmed flow. And clearing is compare-by-requestId: a
// callback empties the slot only when the stored identity is the
// intent that callback resolves, so a late callback or another
// tab's callback can never wipe the current key. On the server
// side, every terminal rejection is durable-arbitrated against the
// receipt table, so a typed rejection reaching this client is a
// true terminal state for its requestId.
//
// Receipt verification is a text label, never color alone: a receipt
// carrying its per-request completion proof reads ✓ 已完成; a
// historical receipt without one reads ▲ 未核实 on the list, on the
// receipt card, and in lookup results — it is never presented as a
// completed redemption, and it is never silently charged, deleted,
// or rewritten.
//
// 只读重查 (the goal card's and this panel's) calls
// getRewardsSnapshot — a genuinely read-only stored-state read (no
// settlement, no save, no task spawn) — and paints its result into
// the ["rewards"] cache. getRewards itself settles on read and is
// never described as read-only.
interface RedeemDraft {
  requestId: string;
  rewardId: number;
  rewardRevision: number;
  name: string;
  price: number;
  balance: number;
  expectedBalanceVersion: number;
}

function newRewardRequestId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") return cryptoObj.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

// The one unconfirmed redemption intent, persisted across page
// reopens under its original requestId. Written when a redemption is
// submitted, cleared only when the intent reaches a terminal
// classification (real receipt, or a typed rejection) — a reopen
// reads it back as a recovery entry and never generates a new key
// for the same intent.
const PENDING_REDEMPTION_KEY = "space4.pending-redemption.v1";

// Cross-component signal inside this page: the character screen's
// pending strip asks the rewards panel to open the stored pending
// intent's unconfirmed flow (same requestId — the panel re-reads the
// slot itself; the event carries no draft, so no new key can ever
// be minted by this path).
const OPEN_PENDING_REDEMPTION_EVENT = "space4:open-pending-redemption";

// Same-page counterpart of the cross-tab "storage" event: the
// storage event fires only in OTHER tabs, so a write or clear from
// THIS page would otherwise leave same-page subscribers (the
// character screen's pending strip) showing a stale slot until the
// next mount. storePendingRedemption dispatches this event after
// every write/clear attempt, and subscribers re-read the slot
// itself — the event carries no draft, so it can never mint or
// alter an intent, only prompt a re-read.
const PENDING_REDEMPTION_CHANGED_EVENT = "space4:pending-redemption-changed";

function loadPendingRedemption(): RedeemDraft | null {
  try {
    const raw = globalThis.localStorage?.getItem(PENDING_REDEMPTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RedeemDraft>;
    if (typeof parsed.requestId === "string" && parsed.requestId.length >= 8
      && typeof parsed.rewardId === "number" && typeof parsed.rewardRevision === "number"
      && typeof parsed.name === "string" && parsed.name.length > 0
      && typeof parsed.price === "number" && typeof parsed.balance === "number"
      && typeof parsed.expectedBalanceVersion === "number") {
      return parsed as RedeemDraft;
    }
  } catch { /* storage unavailable — the in-page unconfirmed state still works */ }
  return null;
}

function storePendingRedemption(draft: RedeemDraft | null) {
  try {
    if (draft) globalThis.localStorage?.setItem(PENDING_REDEMPTION_KEY, JSON.stringify(draft));
    else globalThis.localStorage?.removeItem(PENDING_REDEMPTION_KEY);
  } catch { /* storage unavailable — ignore */ }
  // Notify THIS page's subscribers (the storage event covers other
  // tabs only). Dispatched even when storage is unavailable, so
  // subscribers re-sync to whatever the slot actually holds.
  try { globalThis.dispatchEvent(new Event(PENDING_REDEMPTION_CHANGED_EVENT)); } catch { /* no event target — ignore */ }
}

function scrollToRewardsPanel() {
  const panel = document.getElementById("game-rewards-panel");
  const fold = panel?.closest("details");
  if (fold) fold.open = true;
  document.getElementById("game-rewards-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

// 真只读重查: fetch the stored rewards state through the read-only
// snapshot action (the server settles nothing, saves nothing, and
// spawns nothing for it) and paint it into the ["rewards"] cache.
// The snapshot's own `ok` is the stored reconciliation fact, so the
// three balance states stay distinct after a recheck: reconciled →
// verified (a stored 0 is a true zero), unreconciled → 余额暂不可核实
// with the stored goal, list, and receipts all still shown, and a
// failed read keeps whatever the panel already shows.
async function recheckStoredRewards(queryClient: ReturnType<typeof useQueryClient>): Promise<boolean> {
  try {
    const snap = await api.getRewardsSnapshot({});
    if (snap.forbidden) return false;
    queryClient.setQueryData<RewardsState>(["rewards"], {
      forbidden: snap.forbidden,
      ok: snap.ok,
      balance: snap.balance,
      balanceVersion: snap.balanceVersion,
      healthState: snap.healthState,
      healthDataDate: snap.healthDataDate,
      coverageIncomplete: snap.coverageIncomplete,
      goalRewardId: snap.goalRewardId,
      rewards: snap.rewards,
      receipts: snap.receipts,
    });
    return true;
  } catch { return false; /* a failed recheck leaves the last known state on screen; the caller words it */ }
}

// 下一奖励目标 on the character first screen (S3 余项): the owner's
// one explicitly chosen next reward, read from the same ["rewards"]
// query the rewards panel uses — the goal's CURRENT name and price
// (a rename/reprice shows the new version; old receipts keep their
// snapshots), the verified saved balance, and the gap. Balance
// three-state text matches the rewards panel exactly: 还差 N /
// 可兑换 / 余额暂不可核实. Today's unsettled XP preview never counts
// toward the balance shown here. With no preference saved, the strip
// invites a choice instead of inventing a default reward.
//
// Pending intent first (S3 恢复首屏): while a redemption is still
// unconfirmed, an independent strip ABOVE the goal names that
// intent — the ORIGINALLY submitted name and fixed price from the
// persisted draft, never the reward's current (possibly renamed or
// repriced) row — and its 继续确认 CTA scrolls to the rewards panel
// and asks it to open the SAME requestId's unconfirmed flow. No new
// preview is generated here and no new intent is minted; the goal
// below stays fully readable and changeable, and a fresh intent can
// only be started explicitly after the pending one reaches an
// authoritative terminal classification. With no pending intent,
// the goal renders the stored-balance three-state as before.
function NextRewardGoal() {
  const queryClient = useQueryClient();
  const rewards = useQuery({ queryKey: ["rewards"], queryFn: () => api.getRewards({}) });
  const data = rewards.data;
  // L2.4: forbidden is its own state (it used to pose as a read
  // failure here), and a failed re-read keeps the last goal shown.
  const surface = readSurfaceState({ isPending: rewards.isPending, isError: rewards.isError, hasData: data !== undefined, forbidden: data?.forbidden === true });
  const goalReward = data && data.goalRewardId !== null ? data.rewards.find((reward) => reward.id === data.goalRewardId) ?? null : null;
  const [pendingIntent, setPendingIntent] = useState<RedeemDraft | null>(null);
  const [recheckFailed, setRecheckFailed] = useState(false);
  const recheck = () => { void recheckStoredRewards(queryClient).then((ok) => setRecheckFailed(!ok)); };
  useEffect(() => {
    const sync = () => setPendingIntent(loadPendingRedemption());
    sync();
    // Cross-tab: another tab storing or clearing the slot repaints
    // this strip (the storage event fires in every OTHER tab).
    window.addEventListener("storage", sync);
    // Same page: this page's own store/clear (a submit in the
    // rewards panel below, a terminal classification clearing the
    // slot) dispatches the changed event from storePendingRedemption,
    // so the strip appears and disappears in step with the slot
    // without waiting for a remount.
    window.addEventListener(PENDING_REDEMPTION_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(PENDING_REDEMPTION_CHANGED_EVENT, sync);
    };
  }, []);
  const continuePending = () => {
    scrollToRewardsPanel();
    window.dispatchEvent(new Event(OPEN_PENDING_REDEMPTION_EVENT));
  };
  return (
    <>
      {pendingIntent && surface !== "forbidden" ? (
        <div className="game-goal-pending" role="alert">
          <strong><span aria-hidden="true">▲</span> 先确认这笔兑换</strong>
          <p className="game-note">{pendingIntent.name} · {numberLabel(pendingIntent.price)} 金币 · ▲ 结果未确认：它可能已经入账，也可能没有。确认出权威结果之前，不要发起新的兑换。</p>
          <button type="button" className="game-btn" aria-label="继续确认未确认的兑换" onClick={continuePending}>继续确认</button>
        </div>
      ) : null}
    <div className="game-goal" role="group" aria-label="下一奖励目标">
      <div className="section-line">
        <strong><span aria-hidden="true">◎</span> 下一奖励</strong>
        <button type="button" className="game-btn game-btn-ghost" aria-label="查看奖励清单" onClick={scrollToRewardsPanel}>查看奖励</button>
      </div>
      {surface === "loading" ? (
        <StateNotice kind="loading" text={loadingStateLine("下一奖励目标与已保存金币")} />
      ) : surface === "forbidden" ? (
        <StateNotice kind="forbidden" text={forbiddenStateLine("下一奖励目标")} />
      ) : surface === "error-no-data" || !data ? (
        <StateNotice kind="error" text={readErrorStateLine("下一奖励目标", false)} retry={() => void rewards.refetch()} retryAriaLabel="重试读取下一奖励目标" />
      ) : (
        <>
          {surface === "error-with-data" ? <StateNotice kind="error" text={readErrorStateLine("下一奖励目标", true)} retry={() => void rewards.refetch()} retryAriaLabel="重试读取下一奖励目标" /> : null}
          {goalReward ? (
        <>
          <p className="game-goal-main">{goalReward.name} · 当前价格 {numberLabel(goalReward.price)} 金币</p>
          {!data.ok ? (
            <p className="game-note">{partialStateLine(["可核实的金币余额（余额暂不可核实）"], ["还差多少金币"], "目标与清单都保留着，核实后会显示还差多少")}<button type="button" className="game-btn game-btn-ghost" aria-label="只读重查金币余额" disabled={rewards.isFetching} onClick={recheck}>只读重查</button>{recheckFailed ? <StateNotice kind="error" text={readErrorStateLine("金币余额的只读重查", true)} retry={recheck} retryLabel="重试只读重查" retryAriaLabel="重试只读重查金币余额" /> : null}</p>
          ) : data.balance >= goalReward.price ? (
            <p className="game-note"><span aria-hidden="true">✓</span> 可兑换 · 已保存金币 {numberLabel(data.balance)} 金币，去奖励清单按当前版本预览确认。</p>
          ) : (
            <p className="game-note">已保存金币 {numberLabel(data.balance)} 金币 · 还差 {numberLabel(goalReward.price - data.balance)} 金币</p>
          )}
        </>
          ) : (
            <StateNotice kind="empty" text={emptyStateLine("确实还没有设下一奖励目标（或目标奖励已不在清单）。选一项你想先实现的奖励：在下方奖励清单里点「设为下一奖励」。")} />
          )}
        </>
      )}
    </div>
      <ProvenanceNote id="rewards" missingNow={[data && !data.ok ? "可核实金币余额" : null, goalReward ? null : "下一奖励目标未设或目标奖励已不在清单"].filter(Boolean).join("；") || "无"} />
    </>
  );
}

// Thrown by the redeem mutationFn when the send-time identity
// re-check finds a DIFFERENT pending intent already occupying the
// recovery slot (typically submitted from another tab after this
// tab's preview was opened): the new request must NOT be sent at
// all — the other intent keeps its identity and this tab routes
// into ITS unconfirmed flow instead.
class PendingBlockedError extends Error {
  existing: RedeemDraft;
  constructor(existing: RedeemDraft) {
    super("pending-blocked");
    this.existing = existing;
  }
}

function RewardsPanel() {
  const queryClient = useQueryClient();
  const rewards = useQuery({ queryKey: ["rewards"], queryFn: () => api.getRewards({}) });
  const [note, setNote] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [newNameError, setNewNameError] = useState<string | null>(null);
  const [editNameError, setEditNameError] = useState<string | null>(null);
  const [stage, setStage] = useState<{ kind: "list" } | { kind: "preview"; draft: RedeemDraft } | { kind: "unconfirmed"; draft: RedeemDraft; lookupNote: string | null }>({ kind: "list" });
  const [lastReceipt, setLastReceipt] = useState<RewardReceipt | null>(null);
  const [receiptNote, setReceiptNote] = useState<string | null>(null);
  // A redemption intent recovered after a page reopen (same
  // requestId, same fixed content) — offered as a recovery entry,
  // never silently re-keyed.
  const [pendingRecovery, setPendingRecovery] = useState<RedeemDraft | null>(null);
  const [recheckFailed, setRecheckFailed] = useState(false);
  const recheck = () => { void recheckStoredRewards(queryClient).then((ok) => setRecheckFailed(!ok)); };
  useEffect(() => { setPendingRecovery(loadPendingRedemption()); }, []);

  // The character screen's pending strip asks this panel to open
  // the stored intent's unconfirmed flow: re-read the slot at that
  // moment and route into ITS draft — the original requestId, the
  // original fixed content — never a fresh preview or a new key.
  useEffect(() => {
    const openPending = () => {
      const pending = loadPendingRedemption();
      if (!pending) return;
      setPendingRecovery(pending);
      setStage({ kind: "unconfirmed", draft: pending, lookupNote: null });
    };
    window.addEventListener(OPEN_PENDING_REDEMPTION_EVENT, openPending);
    return () => window.removeEventListener(OPEN_PENDING_REDEMPTION_EVENT, openPending);
  }, []);

  // Compare-by-requestId clearing (P0-2): the slot is emptied ONLY
  // when the stored identity is the very intent this callback is
  // resolving. A late callback, or another tab's callback resolving
  // a different intent, must never wipe the current key — the
  // stored pending belongs to whichever intent submitted it until
  // THAT intent reaches a terminal classification.
  const clearPending = (requestId: string) => {
    const existing = loadPendingRedemption();
    if (existing && existing.requestId === requestId) storePendingRedemption(null);
    setPendingRecovery((prev) => (prev && prev.requestId === requestId ? null : prev));
  };

  const invalidateRewards = () => {
    void queryClient.invalidateQueries({ queryKey: ["rewards"] });
    void queryClient.invalidateQueries({ queryKey: ["game"] });
  };

  // L2.3: each reward write holds its own worded outcome, keyed to
  // the row (or the new-reward form) it belongs to, so the ✓ stays
  // visible after the edit form closes and the list refetches, and
  // a failure keeps the typed name/price with a verbatim retry.
  const [saveRewardStatus, setSaveRewardStatus] = useState<{ id: number | null; outcome: MutationOutcome } | null>(null);
  const [goalStatus, setGoalStatus] = useState<{ rewardId: number; outcome: MutationOutcome } | null>(null);
  const [redeemOutcome, setRedeemOutcome] = useState<MutationOutcome | null>(null);
  const saveReward = useMutation({
    mutationFn: (args: { id: number | null; name: string; price: number }) => api.saveReward(args),
    onSuccess: (result, args) => {
      setSaveRewardStatus({ id: args.id, outcome: okMutationOutcome(result, result.message, "未保存", () => saveReward.mutate(args)) });
      if (result.ok) {
        if (args.id === null) { setNewName(""); setNewPrice(""); }
        else setEditingId(null);
        invalidateRewards();
      }
    },
    onError: (_error, args) => setSaveRewardStatus({ id: args.id, outcome: failedMutationOutcome("未保存：奖励没有送达，已填写的名称和金币还在。", () => saveReward.mutate(args), "重试保存奖励") }),
  });

  const setGoal = useMutation({
    mutationFn: (rewardId: number) => api.setRewardGoal({ rewardId }),
    onSuccess: (result, rewardId) => {
      if (result.ok) {
        setGoalStatus({ rewardId, outcome: { phase: "saved", text: "已设为下一奖励：角色页会显示它与当前余额的差额。", retry: null } });
        invalidateRewards();
      } else {
        // Preference save failed: the previously saved goal stays
        // exactly as it was (the query data is untouched) and the
        // failure is stated, never silent.
        setGoalStatus({ rewardId, outcome: failedMutationOutcome(`未保存：${result.message}；原来的下一奖励目标保持不变。`, () => setGoal.mutate(rewardId), "重试设为下一奖励") });
      }
    },
    onError: (_error, rewardId) => setGoalStatus({ rewardId, outcome: failedMutationOutcome("未保存：下一奖励没有送达，原来的目标保持不变。", () => setGoal.mutate(rewardId), "重试设为下一奖励") }),
  });

  const redeem = useMutation({
    mutationFn: async (draft: RedeemDraft) => {
      // Send-time identity re-check (P0-2): a single localStorage
      // read at preview time is NOT a cross-tab lock — another tab
      // may have submitted and stored its own intent after this
      // tab's preview opened. Re-read the slot NOW, immediately
      // before sending: a DIFFERENT pending requestId means this
      // request must not be sent at all (the stored intent keeps
      // the slot and the recovery identity); the mutation fails
      // locally with PendingBlockedError and onError routes into
      // the stored intent's unconfirmed flow. The same requestId
      // (a retry of the stored intent itself) always passes.
      const existing = loadPendingRedemption();
      if (existing && existing.requestId !== draft.requestId) throw new PendingBlockedError(existing);
      return api.redeemReward({ requestId: draft.requestId, rewardId: draft.rewardId, rewardRevision: draft.rewardRevision, price: draft.price, expectedBalanceVersion: draft.expectedBalanceVersion });
    },
    onMutate: (draft) => {
      setRedeemOutcome(null);
      // The recovery slot holds ONE identity: never overwrite a
      // different pending intent with a new draft — the pending one
      // would become unrecoverable and could be charged twice.
      const existing = loadPendingRedemption();
      if (!existing || existing.requestId === draft.requestId) storePendingRedemption(draft);
    },
    onSuccess: (result, draft) => {
      if ((result.status === "redeemed" || result.status === "already_resolved") && result.receipt) {
        clearPending(draft.requestId);
        setLastReceipt(result.receipt);
        setReceiptNote(result.status === "already_resolved" ? "这笔兑换此前已经入账，下面是原回执，未重复扣账。" : null);
        setNote(null);
        setStage({ kind: "list" });
        invalidateRewards();
        return;
      }
      if (result.status === "unverified" && result.receipt) {
        // A historical receipt exists under this requestId but has
        // no per-request completion proof: it is NOT a success and
        // must not be shown as one. The intent is terminally
        // classified (the server charged nothing and changed
        // nothing), so the pending identity clears and the receipt
        // is displayed with its 未核实 label.
        clearPending(draft.requestId);
        setLastReceipt(result.receipt);
        setReceiptNote("这张历史回执未核实：没有逐笔完成证明，不能确认这笔兑换已经扣账。本次没有重复扣账，也没有改动原回执。");
        setNote(null);
        setStage({ kind: "list" });
        invalidateRewards();
        return;
      }
      if (result.status === "busy") {
        // Typed busy = outcome UNKNOWN (the atomic commit may or may
        // not have landed before the contention). Keep the exact
        // same requestId and fixed content in the unconfirmed state
        // and resolve only by certifying a final success — busy is
        // never a plain rejection and never drops back to the list.
        setPendingRecovery(draft);
        setStage({ kind: "unconfirmed", draft, lookupNote: result.message });
        return;
      }
      // Typed rejection (stale / insufficient / conflict / not
      // found): the server arbitrated this rejection against the
      // durable receipt table as its last step, so the intent is
      // terminally classified — clear the pending identity (only
      // if the slot still holds THIS intent), return to the list
      // with the reason; the list and the form drafts are untouched
      // and the balance refreshes for a fresh preview.
      clearPending(draft.requestId);
      // L2.3: a typed rejection is a worded failure, never a plain
      // note. It is also terminal for the pinned preview (the server
      // arbitrated it against the receipt table), so resubmitting
      // the same pinned price/balance version could only be refused
      // again — the explicit retry re-opens a fresh preview of the
      // same reward for the owner to confirm. Transport loss and
      // busy above keep the exact same requestId retry instead.
      const rejectedReward = rewards.data?.rewards.find((item) => item.id === draft.rewardId) ?? null;
      setRedeemOutcome(rejectedReward
        ? failedMutationOutcome(`兑换没有完成：${result.message}`, () => void openPreview(rejectedReward), "重新预览这条奖励")
        : { phase: "error", text: `兑换没有完成：${result.message}`, retry: null });
      setStage({ kind: "list" });
      invalidateRewards();
    },
    onError: (error, draft) => {
      if (error instanceof PendingBlockedError) {
        // Nothing was sent: another intent (another tab, or an
        // earlier flow) owns the recovery slot. Route into THAT
        // intent's unconfirmed flow on its original requestId —
        // this tab's unsent draft is simply dropped, and the slot
        // is left exactly as the other intent stored it.
        setPendingRecovery(error.existing);
        setStage({ kind: "unconfirmed", draft: error.existing, lookupNote: `另一笔兑换（${error.existing.name} · ${numberLabel(error.existing.price)} 金币）还没有确认，本次没有发出新的兑换请求。先确认它，再发起新的兑换。` });
        return;
      }
      // The response was lost — the redemption may or may not have
      // landed. Keep the exact same requestId (already persisted by
      // onMutate) and resolve from it — unless the slot meanwhile
      // came to hold a different intent, which then owns the
      // recovery flow.
      const existing = loadPendingRedemption();
      if (existing && existing.requestId !== draft.requestId) {
        setPendingRecovery(existing);
        setStage({ kind: "unconfirmed", draft: existing, lookupNote: null });
        return;
      }
      setPendingRecovery(draft);
      setStage({ kind: "unconfirmed", draft, lookupNote: null });
    },
  });

  const lookup = useMutation({
    mutationFn: (requestId: string) => api.getRedemptionReceipt({ requestId }),
    onSuccess: (result, requestId) => {
      if (result.forbidden) {
        // L2.4: a refused lookup is the forbidden design, never
        // "还没有查到回执" — it proves nothing about the receipt.
        setStage((prev) => prev.kind === "unconfirmed" ? { ...prev, lookupNote: forbiddenStateLine("兑换回执") } : prev);
        return;
      }
      if (result.receipt) {
        clearPending(requestId);
        setLastReceipt(result.receipt);
        setReceiptNote(result.receipt.verification === "verified"
          ? "已确认：这笔兑换已经入账，下面是原回执，未重复扣账。"
          : "查到了这张回执，但它未核实：没有逐笔完成证明，不能确认这笔兑换已经扣账。");
        setNote(null);
        setStage({ kind: "list" });
        invalidateRewards();
      } else {
        // Not found proves nothing about whether the gold moved —
        // the outcome stays 未确认 and the same request remains the
        // only retry identity.
        setStage((prev) => prev.kind === "unconfirmed" ? { ...prev, lookupNote: "⚠ 还没有查到这笔兑换的回执，结果仍未确认。可以稍后再查，或用同一请求重试兑换——若它其实已入账，重试只会返回原回执，不会重复扣账。" } : prev);
      }
    },
    onError: () => {
      setStage((prev) => prev.kind === "unconfirmed" ? { ...prev, lookupNote: "⚠ 查询也失败了，请稍后再查。在确认结果之前，不要重新发起新的兑换。" } : prev);
    },
  });

  const data = rewards.data;
  // L2.4: forbidden is its own state (never a read failure, and the
  // header claims no balance verdict for it); a failed re-read keeps
  // the last list/receipts on screen under a worded error line.
  const surface = readSurfaceState({ isPending: rewards.isPending, isError: rewards.isError, hasData: data !== undefined, forbidden: data?.forbidden === true });
  const balance = data?.balance ?? 0;
  // Balance three-state gate: only a verified read (ok:true) may
  // present a balance as spendable. ok:false keeps the list and
  // receipts readable but pauses every redemption write.
  const balanceVerified = !!data && data.ok;

  const openPreview = async (reward: RewardItem) => {
    // Single-pending-intent rule: while an earlier redemption is
    // still unconfirmed, this entry point must NOT mint a new
    // intent — a fresh requestId here would, on submit, overwrite
    // the one recovery slot and orphan the pending intent (which
    // could then land late and be charged again). Route back into
    // the pending intent's unconfirmed flow along its ORIGINAL
    // requestId instead; list editing and goal selection remain
    // available, and a new redemption opens only after the pending
    // intent reaches a terminal classification.
    const pending = loadPendingRedemption() ?? pendingRecovery;
    if (pending) {
      setPendingRecovery(pending);
      setNote("有一笔兑换结果还没有确认，先处理完它再发起新的兑换。");
      setStage({ kind: "unconfirmed", draft: pending, lookupNote: null });
      return;
    }
    // Pin the preview to a FRESH read: the reward's current revision
    // and price, the current saved balance, and the current balance
    // version — exactly what redeemReward re-checks server-side.
    let fresh: RewardsState | undefined;
    try {
      fresh = await queryClient.fetchQuery({ queryKey: ["rewards"], queryFn: () => api.getRewards({}) });
    } catch {
      fresh = undefined;
    }
    const source = fresh ?? data;
    if (!source || !source.ok) {
      setNote("余额暂不可核实，暂时不能发起兑换；奖励清单与历史回执仍可查看，可以稍后只读重查。");
      return;
    }
    const current = source.rewards.find((item) => item.id === reward.id) ?? reward;
    const freshBalance = source.balance;
    if (current.price > freshBalance) {
      setNote(`金币不足：兑换「${current.name}」需要 ${numberLabel(current.price)} 金币，已保存余额 ${numberLabel(freshBalance)}，还差 ${numberLabel(current.price - freshBalance)} 金币。`);
      return;
    }
    setLastReceipt(null);
    setReceiptNote(null);
    setNote(null);
    setStage({
      kind: "preview",
      draft: {
        requestId: newRewardRequestId(),
        rewardId: current.id,
        rewardRevision: current.revision,
        name: current.name,
        price: current.price,
        balance: freshBalance,
        expectedBalanceVersion: source.balanceVersion,
      },
    });
  };

  // Receipt-card 选择下一项 (S3): close the receipt card AND move
  // to the reward list's goal selection — scroll the list into
  // view and focus the first available 「设为下一奖励」 control (the
  // list itself when no other reward can be picked). The saved goal
  // is NOT touched here: it stays the current target until another
  // setGoal actually succeeds.
  const chooseNextGoal = () => {
    setLastReceipt(null);
    setReceiptNote(null);
    requestAnimationFrame(() => {
      const list = document.getElementById("game-rewards-list");
      list?.scrollIntoView({ behavior: "smooth", block: "start" });
      const pick = document.querySelector<HTMLButtonElement>("#game-rewards-panel button[data-goal-pick='true']:not([disabled])");
      if (pick) pick.focus({ preventScroll: true });
      else list?.focus({ preventScroll: true });
    });
  };

  const submitNew = () => {
    const price = Number(newPrice);
    if (!newName.trim()) { setNewNameError("先给奖励起个名字。"); return; }
    if (!Number.isInteger(price) || price < 1) { setNote("价格需要是正整数金币。"); return; }
    saveReward.mutate({ id: null, name: newName.trim(), price });
  };

  const submitEdit = (reward: RewardItem) => {
    const price = Number(editPrice);
    if (!editName.trim()) { setEditNameError("奖励名称不能为空。"); return; }
    if (!Number.isInteger(price) || price < 1) { setNote("价格需要是正整数金币。"); return; }
    saveReward.mutate({ id: reward.id, name: editName.trim(), price });
  };

  return (
    <section className="game-panel" id="game-rewards-panel" aria-labelledby="game-rewards-title">
      <div className="section-line"><h3 id="game-rewards-title">奖励</h3><span>{surface !== "ready" && surface !== "error-with-data" ? "自设清单" : balanceVerified ? `已保存金币 ${numberLabel(balance)} · 自设清单` : "金币余额暂不可核实 · 自设清单"}</span></div>
      {surface === "loading" ? (
        <StateNotice kind="loading" text={loadingStateLine("奖励清单、下一奖励目标与兑换回执")} />
      ) : surface === "forbidden" ? (
        <StateNotice kind="forbidden" text={forbiddenStateLine("奖励清单与兑换回执")} />
      ) : surface === "error-no-data" || !data ? (
        <StateNotice kind="error" text={`${readErrorStateLine("奖励清单", false)}已发出的回执不会受影响。`} retry={() => void rewards.refetch()} retryAriaLabel="重试读取奖励清单" />
      ) : (
        <>
          {surface === "error-with-data" ? <StateNotice kind="error" text={readErrorStateLine("奖励清单", true)} retry={() => void rewards.refetch()} retryAriaLabel="重试读取奖励清单" /> : null}
          {!balanceVerified ? (
            <p className="game-note">{partialStateLine(["可核实的金币余额（余额暂不可核实）"], ["能否发起新的兑换（暂时不能）"], "奖励清单、下一奖励目标与历史回执仍可查看")}
              <button type="button" className="game-btn game-btn-ghost" aria-label="只读重查金币余额" disabled={rewards.isFetching} onClick={recheck}>只读重查</button>
              {recheckFailed ? <StateNotice kind="error" text={readErrorStateLine("金币余额的只读重查", true)} retry={recheck} retryLabel="重试只读重查" retryAriaLabel="重试只读重查金币余额" /> : null}
            </p>
          ) : null}
          {data.healthState !== "ok" ? (
            <StateNotice kind="partial" text={partialStateLine([`健康数据（${data.healthState === "corrupt" ? "快照损坏" : "尚未同步"}${data.healthDataDate ? `，来源日期 ${fullDateLabel(data.healthDataDate)}` : ""}）`], ["新的健康结算"], `奖励清单与历史回执照常可看${balanceVerified ? "，已入账的真实金币仍可兑换" : ""}`)} />
          ) : data.coverageIncomplete ? (
            // H0.1: derived multi-field aggregate — some field is still
            // partial/unavailable, so unsettled preview XP may exist;
            // which field is gapped is named on the health surfaces.
            <StateNotice kind="partial" text={partialStateLine([`今日健康数据的完整覆盖（尚未完整${data.healthDataDate ? `，来源日期 ${fullDateLabel(data.healthDataDate)}` : ""}；缺哪个字段在健康页逐项写明）`], ["当天未结算的预览经验能换多少金币（它不是可消费金币，余额只含已入账金币）"], "清单与回执照常可看")} />
          ) : null}
          <p className="game-note">余额只计算已结算入账的金币；当天未结算的预览经验不在可兑换余额内。兑换只记个人回执，不代购、不下单，不动任何真实账户。</p>
          <ProvenanceNote id="rewards" missingNow={[balanceVerified ? null : "可核实金币余额", data.rewards.length ? null : "自设奖励", data.goalRewardId === null ? "下一奖励目标未设" : null, data.receipts.filter((r) => r.verification !== "verified").length ? `${data.receipts.filter((r) => r.verification !== "verified").length} 张回执未核实` : null].filter(Boolean).join("；") || "无"} />
          {note ? <p className="game-action-note" role="status">{note}</p> : null}
          <MutationStatus pending={false} pendingText="" outcome={redeemOutcome} />

          {lastReceipt ? (
            <div className="reward-receipt" role="status">
              <div className="section-line">
                <strong>{lastReceipt.verification === "verified"
                  ? <><span aria-hidden="true">✓</span> 已兑换 · 回执 #{lastReceipt.id}</>
                  : <><span aria-hidden="true">▲</span> 未核实 · 历史回执 #{lastReceipt.id}</>}</strong>
                <button type="button" className="game-btn game-btn-ghost" aria-label="关闭回执" onClick={() => { setLastReceipt(null); setReceiptNote(null); }}>关闭</button>
              </div>
              <p className="reward-receipt-main">{lastReceipt.rewardName} · 扣除 {numberLabel(lastReceipt.goldSpent)} 金币 · 剩余已保存余额 {numberLabel(lastReceipt.balanceAfter)} 金币</p>
              <p className="game-note">兑换时间 {updatedLabel(lastReceipt.redeemedAt)} · {fullDateLabel(lastReceipt.localDate)}</p>
              {receiptNote ? <p className="game-note">{receiptNote}</p> : null}
              {lastReceipt.verification === "verified" ? (
                <p className="game-note">这张回执只证明金币已兑换，不证明现实奖励已经享用。</p>
              ) : (
                <p className="game-note">这张回执未核实：没有逐笔完成证明，不能确认上面的扣账已经完成；它保留原样，不会被补扣、删除或改写。</p>
              )}
              {data.goalRewardId === lastReceipt.rewardId ? (
                <div className="reward-actions">
                  <button type="button" className="game-btn" aria-label="保留这条奖励为下一目标" onClick={() => { setLastReceipt(null); setReceiptNote(null); }}>保留该目标</button>
                  <button type="button" className="game-btn game-btn-ghost" aria-label="去选择下一项奖励作为目标" onClick={chooseNextGoal}>选择下一项</button>
                </div>
              ) : null}
            </div>
          ) : null}

          {stage.kind === "preview" ? (
            <div className="reward-preview" role="group" aria-label="兑换确认预览">
              <strong>确认兑换</strong>
              <dl>
                <div><dt>奖励</dt><dd>{stage.draft.name}</dd></div>
                <div><dt>价格</dt><dd>{numberLabel(stage.draft.price)} 金币</dd></div>
                <div><dt>当前已保存余额</dt><dd>{numberLabel(stage.draft.balance)} 金币</dd></div>
                <div><dt>兑换后剩余</dt><dd>{numberLabel(stage.draft.balance - stage.draft.price)} 金币</dd></div>
              </dl>
              <p className="game-note">兑换只记个人回执，不代购、不下单，不动任何真实账户。确认后按上面固定的价格与余额版本扣账；期间价格或余额有变化会拒绝并请你重新确认，不会按新价格直接扣。</p>
              <div className="reward-actions">
                <button type="button" className="game-btn" aria-label={`确认兑换 ${stage.draft.name}，${stage.draft.price} 金币`} disabled={redeem.isPending} onClick={() => redeem.mutate(stage.draft)}>{redeem.isPending ? "◐ 兑换中…" : "确认兑换"}</button>
                <button type="button" className="game-btn game-btn-ghost" aria-label="返回奖励清单" disabled={redeem.isPending} onClick={() => setStage({ kind: "list" })}>返回清单</button>
              </div>
            </div>
          ) : stage.kind === "unconfirmed" ? (
            <div className="reward-preview" role="alert">
              <strong><span aria-hidden="true">▲</span> 兑换结果未确认</strong>
              <p className="game-note">刚才的兑换请求没有收到回复——它可能已经入账，也可能没有。在确认之前不要重新发起新的兑换。下面用同一个请求编号查回执；查不到时可以用同一请求重试，结果只会是原回执，不会重复扣账。</p>
              <p className="reward-receipt-main">{stage.draft.name} · {numberLabel(stage.draft.price)} 金币</p>
              {stage.lookupNote ? <p className="game-note" role="status">{stage.lookupNote}</p> : null}
              <div className="reward-actions">
                <button type="button" className="game-btn" aria-label="用同一请求编号查询兑换回执" disabled={lookup.isPending} onClick={() => lookup.mutate(stage.draft.requestId)}>{lookup.isPending ? "◐ 查询中…" : "查询回执"}</button>
                <button type="button" className="game-btn game-btn-ghost" aria-label="用同一请求重试兑换" disabled={redeem.isPending} onClick={() => redeem.mutate(stage.draft)}>{redeem.isPending ? "◐ 兑换中…" : "用同一请求重试兑换"}</button>
                <button type="button" className="game-btn game-btn-ghost" aria-label="稍后再确认兑换结果" onClick={() => setStage({ kind: "list" })}>稍后再确认</button>
              </div>
            </div>
          ) : (
            <>
              {pendingRecovery && !data.receipts.some((receipt) => receipt.requestId === pendingRecovery.requestId) ? (
                <div className="reward-preview" role="alert">
                  <strong><span aria-hidden="true">▲</span> 兑换结果未确认</strong>
                  <p className="game-note">有一笔此前的兑换（{pendingRecovery.name} · {numberLabel(pendingRecovery.price)} 金币）结果还没有确认。继续确认会沿用原来的请求编号查回执或重试，不会生成新的请求。</p>
                  <div className="reward-actions">
                    <button type="button" className="game-btn" aria-label="继续确认未确认的兑换结果" onClick={() => setStage({ kind: "unconfirmed", draft: pendingRecovery, lookupNote: null })}>继续确认</button>
                  </div>
                </div>
              ) : null}
              <div className="game-shop" id="game-rewards-list" tabIndex={-1}>
                {data.rewards.length ? data.rewards.map((reward) => {
                  const shortfall = reward.price - balance;
                  const affordable = shortfall <= 0;
                  const editing = editingId === reward.id;
                  return (
                    <div className="game-item" key={reward.id}>
                      {editing ? (
                        <div className="reward-edit">
                          <label>奖励名称<input aria-label={`编辑奖励名称（当前 ${reward.name}）`} {...FIELDS.saveReward.name} type="text" value={editName} onChange={(event) => { setEditName(event.target.value); setEditNameError(null); }} />{editNameError ? <span role="alert">{editNameError}</span> : null}</label>
                          <label>所需金币<input aria-label={`编辑奖励所需金币（当前 ${reward.price}）`} {...FIELDS.saveReward.price} inputMode="numeric" value={editPrice} onChange={(event) => setEditPrice(event.target.value)} /></label>
                          <div className="reward-actions">
                            <button type="button" className="game-btn" aria-label={`保存奖励 ${reward.name} 的修改`} disabled={saveReward.isPending} onClick={() => submitEdit(reward)}>{saveReward.isPending && saveReward.variables?.id === reward.id ? "◐ 保存中…" : "保存"}</button>
                            <button type="button" className="game-btn game-btn-ghost" aria-label="取消编辑奖励" disabled={saveReward.isPending} onClick={() => { setEditingId(null); setEditNameError(null); }}>取消</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="game-item-main">
                            <strong>{reward.name}</strong>
                            {reward.id === data.goalRewardId ? <span className="status-chip status-ok"><span aria-hidden="true">◎</span> 下一奖励</span> : null}
                            <small>价格 {numberLabel(reward.price)} 金币 · {balanceVerified ? `已保存余额 ${numberLabel(balance)} 金币` : "余额暂不可核实"}</small>
                            <small>{!balanceVerified ? "余额暂不可核实，暂时不能兑换" : affordable ? `✓ 可兑换 · 兑换后剩 ${numberLabel(balance - reward.price)} 金币` : `还差 ${numberLabel(shortfall)} 金币`}</small>
                          </div>
                          <div className="reward-actions">
                            {balanceVerified && affordable ? (
                              <button type="button" className="game-btn" aria-label={`兑换 ${reward.name}，${reward.price} 金币`} disabled={redeem.isPending} onClick={() => void openPreview(reward)}>兑换</button>
                            ) : balanceVerified ? (
                              <span className="game-item-locked">还差 {numberLabel(shortfall)} 金币</span>
                            ) : null}
                            {reward.id !== data.goalRewardId ? (
                              <button type="button" className="game-btn game-btn-ghost" data-goal-pick="true" aria-label={`把 ${reward.name} 设为下一奖励`} disabled={setGoal.isPending} onClick={() => setGoal.mutate(reward.id)}>{setGoal.isPending && setGoal.variables === reward.id ? "◐ 保存中…" : "设为下一奖励"}</button>
                            ) : null}
                            <button type="button" className="game-btn game-btn-ghost" aria-label={`编辑奖励 ${reward.name}`} onClick={() => { setEditingId(reward.id); setEditName(reward.name); setEditPrice(String(reward.price)); setEditNameError(null); }}>编辑</button>
                          </div>
                        </>
                      )}
                      <MutationStatus pending={saveReward.isPending && saveReward.variables?.id === reward.id} pendingText="正在保存奖励…" outcome={saveRewardStatus?.id === reward.id ? saveRewardStatus.outcome : null} retryLabel="重试保存奖励" />
                      <MutationStatus pending={setGoal.isPending && setGoal.variables === reward.id} pendingText="正在保存下一奖励…" outcome={goalStatus?.rewardId === reward.id ? goalStatus.outcome : null} retryLabel="重试设为下一奖励" />
                    </div>
                  );
                }) : (
                  <StateNotice kind="empty" text={emptyStateLine("确实还没有自设奖励。用下面的表单添加第一条：名称 + 所需金币。")} />
                )}
              </div>
              <form className="reward-form" onSubmit={(event) => { event.preventDefault(); submitNew(); }}>
                <label>新奖励名称<input aria-label="新奖励名称" {...FIELDS.saveReward.name} type="text" placeholder="例如：一顿大餐" value={newName} onChange={(event) => { setNewName(event.target.value); setNewNameError(null); }} />{newNameError ? <span role="alert">{newNameError}</span> : null}</label>
                <label>所需金币<input aria-label="新奖励所需金币" {...FIELDS.saveReward.price} inputMode="numeric" placeholder="例如：500" value={newPrice} onChange={(event) => setNewPrice(event.target.value)} /></label>
                <button type="submit" className="game-btn" aria-label="添加奖励" disabled={saveReward.isPending}>{saveReward.isPending && saveReward.variables?.id === null ? "◐ 保存中…" : "添加奖励"}</button>
                <MutationStatus pending={saveReward.isPending && saveReward.variables?.id === null} pendingText="正在保存奖励…" outcome={saveRewardStatus && saveRewardStatus.id === null ? saveRewardStatus.outcome : null} retryLabel="重试保存奖励" />
              </form>
            </>
          )}

          {data.receipts.length ? (
            <>
              <div className="section-line reward-history-head"><h4>兑换回执</h4><span>按时间倒序 · 改价不改旧回执</span></div>
              <div className="game-ledger">
                {data.receipts.map((receipt) => (
                  <div className="game-ledger-row" key={receipt.id}>
                    <span className="unified-date">{dateLabel(receipt.localDate)}</span>
                    <div className="unified-main">
                      <strong><span aria-hidden="true">✧</span> {receipt.rewardName}</strong>
                      <small>回执 #{receipt.id} · {fullDateLabel(receipt.localDate)} · {updatedLabel(receipt.redeemedAt)} · 当时价格 {numberLabel(receipt.price)} 金币 · {receipt.verification === "verified" ? "✓ 已完成" : "▲ 未核实（无逐笔完成证明）"}</small>
                    </div>
                    <span className="game-xp">−{numberLabel(receipt.goldSpent)} 金币 · 余 {numberLabel(receipt.balanceAfter)}</span>
                  </div>
                ))}
              </div>
              <p className="game-note">标「✓ 已完成」的回执只证明金币已兑换，不证明现实奖励已经享用；标「▲ 未核实」的历史回执没有逐笔完成证明，不能确认扣账已经完成。来源迟到修订或改价不会删除回执，也不会按今天的价格改动旧回执金额。</p>
            </>
          ) : (
            <StateNotice kind="empty" text={emptyStateLine("确实还没有兑换回执。兑换成功后，回执会留在这里，之后改价也不会改动它。")} />
          )}
        </>
      )}
    </section>
  );
}

function GameView() {
  const queryClient = useQueryClient();
  const game = useQuery({ queryKey: ["game"], queryFn: () => api.getGameState({}) });
  // L2.3: the four character writes share one worded outcome held
  // in the section the button lives in (attributes / equipment),
  // not a note at the top of the page. ok !== true is a failure
  // with the server's reason; a lost request keeps the selection
  // (nothing local was changed) and retries the same variables.
  const [gameStatus, setGameStatus] = useState<{ area: "attrs" | "equip"; outcome: MutationOutcome } | null>(null);
  const settleGame = (area: "attrs" | "equip", result: { ok: boolean; message: string }, retry: () => void) => {
    setGameStatus({ area, outcome: okMutationOutcome(result, result.message, "未保存", retry) });
    if (result.ok) {
      void queryClient.invalidateQueries({ queryKey: ["game"] });
      // A purchase/allocation moves the same profile the rewards
      // preview pins (balance + balance version): refresh the rewards
      // section too, so its pins never go stale silently.
      void queryClient.invalidateQueries({ queryKey: ["rewards"] });
    }
  };
  const failGame = (area: "attrs" | "equip", what: string, retry: () => void) =>
    setGameStatus({ area, outcome: failedMutationOutcome(`未保存：${what}没有送达，角色数据保持不变。`, retry, `重试${what}`) });
  const allocate = useMutation({
    mutationFn: (args: { attribute: GameAttributeKey; count: number }) => api.allocateAttribute(args),
    onSuccess: (result, args) => settleGame("attrs", result, () => allocate.mutate(args)),
    onError: (_error, args) => failGame("attrs", "属性分配", () => allocate.mutate(args)),
  });
  const buy = useMutation({
    mutationFn: (itemId: string) => api.buyEquipment({ itemId }),
    onSuccess: (result, itemId) => settleGame("equip", result, () => buy.mutate(itemId)),
    onError: (_error, itemId) => failGame("equip", "购买装备", () => buy.mutate(itemId)),
  });
  const equip = useMutation({
    mutationFn: (itemId: string) => api.equipItem({ itemId }),
    onSuccess: (result, itemId) => settleGame("equip", result, () => equip.mutate(itemId)),
    onError: (_error, itemId) => failGame("equip", "装备", () => equip.mutate(itemId)),
  });
  const unequip = useMutation({
    mutationFn: (slot: "weapon" | "armor" | "accessory") => api.unequipItem({ slot }),
    onSuccess: (result, slot) => settleGame("equip", result, () => unequip.mutate(slot)),
    onError: (_error, slot) => failGame("equip", "卸下装备", () => unequip.mutate(slot)),
  });
  const mutating = allocate.isPending || buy.isPending || equip.isPending || unequip.isPending;
  // L2.4: the four situations this read used to merge into one
  // "暂时不可用" are now separate designs. Forbidden shows none of
  // the server's empty defaults (they are not the owner's character);
  // a server-side settlement failure (ok === false) is a read
  // failure with nothing usable to show, never a Lv 1 character with
  // 0 XP; a failed re-read keeps the last character on screen.
  const surface = readSurfaceState({
    isPending: game.isPending,
    isError: game.isError || (game.data !== undefined && !game.data.forbidden && !game.data.ok),
    hasData: game.data?.ok === true,
    forbidden: game.data?.forbidden === true,
  });
  if (surface === "loading") {
    return <div className="loading" role="status"><span /><p>{loadingStateLine("角色、经验、金币与结算账本")}</p></div>;
  }
  if (surface === "forbidden") {
    return (
      <section className="game-panel" aria-labelledby="game-forbidden-title">
        <p className="section-kicker">人生游戏</p>
        <h2 id="game-forbidden-title">⊘ 无权限</h2>
        <StateNotice kind="forbidden" text={forbiddenStateLine("角色、经验与结算账本")} />
      </section>
    );
  }
  if (surface === "error-no-data" || !game.data) {
    return (
      <section className="game-panel" aria-labelledby="game-error-title">
        <p className="section-kicker">人生游戏</p>
        <h2 id="game-error-title">游戏结算暂时不可用</h2>
        <StateNotice kind="error" text={`${readErrorStateLine("角色与经验数据", false)}健康看板的其他视图不受影响。`} retry={() => void game.refetch()} retryAriaLabel="重试读取角色数据" />
      </section>
    );
  }
  const data = game.data;
  const quest = data.quest;
  const levelPct = Math.min(100, (data.xpIntoLevel / data.xpPerLevel) * 100);
  const questPct = quest.steps === null ? 0 : Math.min(100, Math.round((quest.steps / quest.targetSteps) * 100));
  const questChip = quest.state === "settled"
    ? { symbol: "★", text: "已达标 · 奖励已入账", cls: "status-ok" }
    : quest.state === "achieved"
      ? { symbol: "✓", text: "已达标 · 奖励待入账", cls: "status-ok" }
      : quest.state === "in_progress"
        ? { symbol: "●", text: `进行中 · 还差 ${numberLabel(quest.targetSteps - (quest.steps ?? 0))} 步`, cls: "status-watch" }
        : { symbol: "—", text: "今日步数尚未同步", cls: "status-missing" };
  const bonusFor = (domain: GameState["domainBonuses"][number]["domain"]) => data.domainBonuses.find((bonus) => bonus.domain === domain);
  return (
    <div className="game-view">
      {surface === "error-with-data" ? <StateNotice kind="error" text={readErrorStateLine("角色与经验数据", true)} retry={() => void game.refetch()} retryAriaLabel="重试读取角色数据" /> : null}
      <section className="game-panel" aria-labelledby="game-character-title">
        <div className="section-line"><p className="section-kicker">人生游戏 · 角色</p><span>经验规则 v{data.ruleVersion}</span></div>
        <div className="game-level-row">
          <strong className="game-level">Lv {data.level}</strong>
          <span className="game-total">总经验 {numberLabel(data.totalXp)} XP</span>
          <span className="game-gold"><span aria-hidden="true">◉</span> 金币 {numberLabel(data.gold)}</span>
        </div>
        <div className="game-progress" role="progressbar" aria-label={`距 Lv ${data.level + 1} 进度`} aria-valuemin={0} aria-valuemax={data.xpPerLevel} aria-valuenow={data.xpIntoLevel}>
          <i style={{ width: `${levelPct}%` }} />
        </div>
        <p className="game-progress-text">本级 {data.xpIntoLevel} / {data.xpPerLevel} XP · 距 Lv {data.level + 1} 还差 {data.xpToNextLevel} XP{data.settledThroughDate ? ` · 已结算至 ${fullDateLabel(data.settledThroughDate)}` : " · 尚无结算记录"}</p>
        {data.unspentPoints > 0 ? <p className="game-points-note"><span aria-hidden="true">✚</span> 有 {data.unspentPoints} 点未分配属性点，去下方属性区加点。</p> : null}
        <NextRewardGoal />
        <details className="game-rules-fold">
          <summary aria-label="展开经验规则说明">经验规则说明</summary>
          <p className="game-rules">经验规则 v{data.ruleVersion}：步数每 1000 步 1 XP（单日封顶 20）；主睡眠满 7 小时 10 XP，不足按比例向下取整；力量训练每完成一场 10 XP；主任务达标另 +10 XP。等级每 100 XP 一级，每升一级得 3 点属性点。属性每点使对应领域结算经验 +2%（属性部分单领域封顶 +50%），装备效果叠加在属性之上；加成只对分配 / 装备之后的新结算生效，旧账本不重算（v1 账本保持原样）。金币：余额最初按累计 XP 一次性 1:1 折算，此后每次经验结算按实得 XP 1:1 增发（装备金币加成会放大增发）。每日任务奖励固定 XP 与金币，不吃领域加成，每任务每日限领一次。打开页面时按洛杉矶本地日结算，只结算数据完整的日期；缺失数据如实显示、不发经验；同一天同一类别只结算一次。</p>
          <p className="game-rules">数据完整后才结算；来源修订会自动按差额修正账本。</p>
        </details>
        <ProvenanceNote id="gameCharacter" missingNow={[data.healthState === "ok" ? null : `健康数据${data.healthState === "corrupt" ? "快照损坏" : "尚未同步"}`, data.previews.length ? `待结算/缺失 ${data.previews.length} 条（见下方）` : null].filter(Boolean).join("；") || "无已知的"} />
        {data.healthState !== "ok" ? <StateNotice kind="partial" text={partialStateLine([`健康数据（${data.healthState === "corrupt" ? "快照损坏" : "尚未同步"}）`], ["步行与睡眠经验的结算"], "已入账的经验与金币不受影响")} /> : null}
      </section>

      <details className="game-panel game-fold">
        <summary className="game-fold-summary" aria-label={`展开属性，未分配 ${data.unspentPoints} 点`}>
          <span>属性</span>
          <span>未分配 {data.unspentPoints} 点</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="game-attrs-title">
        <div className="section-line"><h3 id="game-attrs-title">属性</h3><span>未分配 {data.unspentPoints} 点 · 每级 +3 点</span></div>
        <div className="game-attrs">
          {GAME_ATTRIBUTE_META.map((meta) => {
            const value = data.attributes[meta.key];
            const bonus = bonusFor(meta.domain);
            const totalPct = (bonus?.attrPct ?? 0) + (bonus?.equipPct ?? 0);
            return (
              <div className="game-attr-row" key={meta.key}>
                <div className="game-attr-main">
                  <strong><span aria-hidden="true">{meta.symbol}</span> {meta.label}</strong>
                  <small>对应{meta.domainLabel} · 属性 +{bonus?.attrPct ?? 0}%{bonus && bonus.equipPct > 0 ? ` · 装备 +${bonus.equipPct}%` : ""} · 合计 +{totalPct}%</small>
                </div>
                <span className="game-attr-value">{value}</span>
                <button type="button" className="game-btn" aria-label={`给${meta.label}加 1 点`} disabled={data.unspentPoints <= 0 || mutating} onClick={() => allocate.mutate({ attribute: meta.key, count: 1 })}>+1</button>
              </div>
            );
          })}
        </div>
        <MutationStatus pending={allocate.isPending} pendingText="正在分配属性点…" outcome={gameStatus?.area === "attrs" ? gameStatus.outcome : null} retryLabel="重试属性分配" />
        <p className="game-note">每点 +2% 对应领域经验，属性部分单领域封顶 +50%（25 点）；分配后不可撤销（v1 无洗点），只影响之后的新结算。</p>
        <ProvenanceNote id="gameAttributes" missingNow={data.unspentPoints ? `未分配 ${data.unspentPoints} 点（未选不是缺数据）` : "无"} />
      </section>
      </details>

      <details className="game-panel game-fold">
        <summary className="game-fold-summary" aria-label={`展开装备与商店，金币余额 ${data.gold}`}>
          <span>装备与商店</span>
          <span>金币 {numberLabel(data.gold)}</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="game-equip-title">
        <div className="section-line"><h3 id="game-equip-title">装备与商店</h3><span>金币 {numberLabel(data.gold)}{data.goldBonusPct > 0 ? ` · 金币加成 +${data.goldBonusPct}%` : ""}</span></div>
        <div className="game-slots">
          {GAME_SLOT_META.map((slotMeta) => {
            const equippedItem = data.equipment.find((item) => item.slot === slotMeta.slot && item.equipped);
            return (
              <div className="game-slot" key={slotMeta.slot}>
                <span className="game-slot-label"><span aria-hidden="true">{slotMeta.symbol}</span> {slotMeta.label}</span>
                {equippedItem ? (
                  <>
                    <strong>{equippedItem.name}</strong>
                    <small>{equippedItem.effectLabel}</small>
                    <button type="button" className="game-btn game-btn-ghost" aria-label={`卸下${slotMeta.label} ${equippedItem.name}`} disabled={mutating} onClick={() => unequip.mutate(slotMeta.slot)}>卸下</button>
                  </>
                ) : (
                  <small className="game-slot-empty">空 · 未装备</small>
                )}
              </div>
            );
          })}
        </div>
        <div className="game-shop">
          {data.equipment.map((item) => {
            const slotLabel = GAME_SLOT_META.find((slotMeta) => slotMeta.slot === item.slot)?.label ?? item.slot;
            return (
              <div className="game-item" key={item.id}>
                <div className="game-item-main">
                  <strong>{item.name}</strong>
                  <small>{slotLabel} · {item.effectLabel}</small>
                  <small>{item.obtain === "task" ? item.obtainNote : item.price !== null ? `价格 ${numberLabel(item.price)} 金币` : item.obtainNote}</small>
                </div>
                {item.equipped ? (
                  <span className="status-chip status-ok"><span aria-hidden="true">✓</span> 已装备</span>
                ) : item.owned ? (
                  <button type="button" className="game-btn" aria-label={`装备 ${item.name}`} disabled={mutating} onClick={() => equip.mutate(item.id)}>装备</button>
                ) : item.obtain === "task" ? (
                  <span className="game-item-locked">任务获得</span>
                ) : (
                  <button type="button" className="game-btn" aria-label={`购买 ${item.name}，${item.price ?? 0} 金币`} disabled={mutating || item.price === null || data.gold < item.price} onClick={() => buy.mutate(item.id)}>购买</button>
                )}
              </div>
            );
          })}
        </div>
        <MutationStatus pending={buy.isPending || equip.isPending || unequip.isPending} pendingText={buy.isPending ? "正在购买装备…" : equip.isPending ? "正在装备…" : "正在卸下装备…"} outcome={gameStatus?.area === "equip" ? gameStatus.outcome : null} retryLabel="重试" />
        <p className="game-note">每槽位只能装备一件，换装直接替换；装备效果与属性加成叠加，只对之后的新结算生效。无抽卡、无随机词缀、无真实付费。</p>
        <ProvenanceNote id="gameEquipment" missingNow={GAME_SLOT_META.filter((s) => !data.equipment.some((i) => i.slot === s.slot && i.equipped)).map((s) => `${s.label}槽空`).join("；") || "无"} />
      </section>
      </details>

      <details className="game-fold game-rewards-fold">
        <summary className="game-fold-summary game-panel-summary" aria-label={`展开奖励，金币余额 ${data.gold}`}>
          <span>奖励</span>
          <span>金币 {numberLabel(data.gold)}</span>
          <span>展开</span>
        </summary>
        <RewardsPanel />
      </details>

      <section className="game-panel" aria-labelledby="game-daily-title">
        <div className="section-line"><h3 id="game-daily-title">每日额外任务</h3><span>每日 3 个 · 达标自动入账</span></div>
        <ProvenanceNote id="gameTasks" missingNow={data.dailyTasks.filter((t) => t.progress === null).map((t) => `${t.label}进度未同步`).join("；") || "无"} />
        <div className="game-tasks">
          {data.dailyTasks.map((task) => {
            const chip = task.state === "claimed"
              ? { symbol: "✓", text: "已完成 · 奖励已入账", cls: "status-ok" }
              : task.state === "completed"
                ? { symbol: "✓", text: "已达标", cls: "status-ok" }
                : task.state === "in_progress"
                  ? { symbol: "●", text: "进行中", cls: "status-watch" }
                  : { symbol: "—", text: "数据未同步", cls: "status-missing" };
            const pct = task.progress === null ? 0 : Math.min(100, Math.round((task.progress / task.target) * 100));
            return (
              <div className="game-task" key={task.id}>
                <div className="section-line">
                  <strong>{task.label}</strong>
                  <span className={`status-chip ${chip.cls}`}><span aria-hidden="true">{chip.symbol}</span> {chip.text}</span>
                </div>
                <div className="game-progress" role="progressbar" aria-label={`${task.label}进度`} aria-valuemin={0} aria-valuemax={task.target} aria-valuenow={task.progress ?? 0}>
                  <i style={{ width: `${pct}%` }} />
                </div>
                <p className="game-progress-text">{task.progressLabel} · 奖励 +{task.rewardXp} XP · +{task.rewardGold} 金币</p>
              </div>
            );
          })}
        </div>
      </section>

      <section className="game-panel" aria-labelledby="game-quest-title">
        <div className="section-line">
          <h3 id="game-quest-title">今日主任务 · 步行 {numberLabel(quest.targetSteps)} 步</h3>
          <span className={`status-chip ${questChip.cls}`}><span aria-hidden="true">{questChip.symbol}</span> {questChip.text}</span>
        </div>
        <div className="game-progress" role="progressbar" aria-label="今日步行进度" aria-valuemin={0} aria-valuemax={quest.targetSteps} aria-valuenow={quest.steps ?? 0}>
          <i style={{ width: `${questPct}%` }} />
        </div>
        <p className="game-progress-text">
          {quest.steps === null
            ? "今日步数会随健康数据每日同步进来；达标奖励在该日数据完整后自动入账，昨天的结果可以在下方账本里查。"
            : `今日已走 ${numberLabel(quest.steps)} / ${numberLabel(quest.targetSteps)} 步（${questPct}%）`}
          {" "}· 达标奖励 +{quest.rewardXp} XP
        </p>
        <ProvenanceNote id="gameTasks" missingNow={quest.steps === null ? "今日步数尚未同步（每日明细只到数据日期时今日行常缺席）" : "无"} />
      </section>

      <section className="game-panel game-camp" aria-labelledby="game-camp-title">
        <p className="section-kicker">营地</p>
        <h3 id="game-camp-title">营地建设中</h3>
        <p className="game-note">营地是后续切片的内容。当前先积累经验与金币——账本里的每一笔都不会丢失。</p>
      </section>

      {data.previews.length ? (
        <section className="game-panel" aria-labelledby="game-preview-title">
          <div className="section-line"><h3 id="game-preview-title">待结算与缺失</h3><span>预览不入账</span></div>
          <ProvenanceNote id="gameLedger" missingNow={`${data.previews.filter((x) => x.state === "missing").length} 条缺失、${data.previews.filter((x) => x.state !== "missing").length} 条预览未入账`} />
          <div className="game-ledger">
            {data.previews.map((preview) => {
              const meta = GAME_CATEGORY_META[preview.category];
              return (
                <div className="game-ledger-row" key={`preview-${preview.localDate}-${preview.category}`}>
                  <span className="unified-date">{dateLabel(preview.localDate)}</span>
                  <div className="unified-main">
                    <strong><span aria-hidden="true">{meta.symbol}</span> {meta.label}</strong>
                    <small>{preview.note}</small>
                  </div>
                  <span className="game-xp game-xp-muted">{preview.state === "missing" ? "— 未发放" : `预览 +${preview.xp ?? 0} XP`}</span>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <details className="game-panel game-fold">
        <summary className="game-fold-summary" aria-label={`展开经验账本，共 ${data.settlements.length} 条`}>
          <span>经验账本</span>
          <span>{data.settlements.length} 条</span>
          <span>展开</span>
        </summary>
      <section aria-labelledby="game-ledger-title">
        <div className="section-line"><h3 id="game-ledger-title">经验账本</h3><span>逐日逐类 · 规则 v{data.ruleVersion}</span></div>
        <ProvenanceNote id="gameLedger" missingNow={data.settlements.length ? "账本不存健康原值，快照滚出后逐笔原值未知" : "结算记录"} />
        {data.settlements.length ? (
          <div className="game-ledger">
            {data.settlements.map((entry) => {
              const meta = GAME_CATEGORY_META[entry.category];
              const label = entry.category === "daily_task" ? (GAME_TASK_LABELS[entry.detail] ?? meta.label) : meta.label;
              return (
                <div className="game-ledger-row" key={`${entry.localDate}-${entry.category}-${entry.detail}`}>
                  <span className="unified-date">{dateLabel(entry.localDate)}</span>
                  <div className="unified-main">
                    <strong><span aria-hidden="true">{meta.symbol}</span> {label}</strong>
                    <small>{fullDateLabel(entry.localDate)} · {entry.category === "reward_redeem" ? "兑换流水 · 已入账" : `已结算 · 规则 v${entry.ruleVersion}`}</small>
                  </div>
                  <span className="game-xp">{entry.category === "reward_redeem" ? `−${numberLabel(-entry.gold)} 金币` : `+${entry.xp} XP${entry.gold > 0 ? ` · +${numberLabel(entry.gold)} 金币` : entry.gold < 0 ? ` · −${numberLabel(-entry.gold)} 金币` : ""}`}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <StateNotice kind="empty" text={emptyStateLine("确实暂无结算记录。步行、主睡眠或力量训练的数据完整入账后，打开这一页就会自动结算到这里。")} />
        )}
      </section>
      </details>
    </div>
  );
}

function Dashboard({ snapshot, acwr, behaviorImpact, sleepDebt, sleepTraining, monthReview, trendRanges, statusMode, readiness, readinessAdvice, readinessHistory, dataStatus, unifiedTimeline, focusFeedback, focusReadFailed, strengthState }: { snapshot: Snapshot; acwr: Acwr; behaviorImpact: BehaviorImpact; sleepDebt: SleepDebt; sleepTraining: SleepTraining; monthReview: MonthReview; trendRanges: TrendRanges; statusMode: StatusModeData; readiness: Readiness | null; readinessAdvice: ReadinessAdvice | null; readinessHistory: ReadinessHistoryPoint[]; dataStatus: DataStatus | null; unifiedTimeline: UnifiedDay[]; focusFeedback: FocusFeedbackData; focusReadFailed: boolean; strengthState: DashboardResponse["strengthState"] }) {
  const [tab, setTab] = useState<Tab>("today");
  // H3.5 training entry: the review window the owner asked to inspect
  // from the week-review focus card. Set when they tap 查看这段训练
  // 记录 (which also switches to the history tab); the history view
  // presents the stored sessions inside exactly this range.
  const [historyFocusRange, setHistoryFocusRange] = useState<{ start: string; end: string } | null>(null);
  // H3.5 round-trip: the basis context the focus card handed over
  // for this range visit (source, focusKey, wording, save-time
  // basis, feedback state), taken from the session hand-off slot the
  // panel filled immediately before navigating.
  const [historyFocusContext, setHistoryFocusContext] = useState<FocusRangeContext | null>(null);
  const viewTrainingRange = (range: { start: string; end: string }) => {
    setHistoryFocusContext(takeFocusRangeContext(focusRangeContextStore));
    setHistoryFocusRange(range);
    setTab("history");
  };
  const clearHistoryFocusRange = () => {
    setHistoryFocusRange(null);
    setHistoryFocusContext(null);
  };
  // LIFE-DESIGN-001-B1B (R8): jumps from today's hero / data-status
  // anchor land on the history tab with the target panel visible —
  // the range landing is cleared so the full history (which contains
  // the week review and the data status area) is presented, and the
  // scroll happens once that tab has mounted.
  const [historyScrollTarget, setHistoryScrollTarget] = useState<string | null>(null);
  const goToHistoryPanel = (targetId: string) => {
    clearHistoryFocusRange();
    setHistoryScrollTarget(targetId);
    setTab("history");
  };
  // LIFE-DESIGN-001-B1B P1 (return routing): 「返回本次/上次重点」 from
  // the training-range page must land on the FULL focus/feedback
  // card in one hop. That card lives on the history page (today
  // carries only the teaser), so returning reuses the history route:
  // the range restriction is cleared (the full history, week review
  // included, renders again) and the card is located by the stored
  // context's source — the current focus block for a current-source
  // visit, the previous look-back for a previous-source one. Draft /
  // save state is untouched by the hop: the remounted panel re-reads
  // it from the same per-key draft store. (The old behaviour only
  // switched to the today tab, where no full card exists.)
  const backToFocus = () => {
    const targetId = historyFocusContext?.source === "previous" ? "week-review-previous-lookback" : "week-review-panel";
    goToHistoryPanel(targetId);
  };
  useEffect(() => {
    if (tab !== "history" || !historyScrollTarget) return;
    const timer = window.setTimeout(() => {
      let target: HTMLElement | null = document.getElementById(historyScrollTarget);
      if (!target && historyScrollTarget === "week-review-previous-lookback") {
        // The previous look-back carries no id of its own; it is the
        // panel's one .week-review-previous element.
        target = document.querySelector<HTMLElement>(".week-review-previous");
      }
      // The previous look-back is a collapsed <details>: locating it
      // means showing the full card, so open it before scrolling.
      if (target instanceof HTMLDetailsElement) target.open = true;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      setHistoryScrollTarget(null);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [tab, historyScrollTarget]);
  // The focus key the today card would bind RIGHT NOW (same
  // derivation the panel uses): the range page compares it against
  // the key its basis card was opened with, so a snapshot/window
  // change during the visit surfaces as 已有更新依据 instead of
  // silently retconning the presented basis.
  const currentFocusKey = useMemo(() => {
    const review = weekReview(snapshot.historyDaily, snapshot.historySleeps, snapshot.historyWorkouts, snapshot.dataDate, {
      coverageIncomplete: snapshot.coverageIncomplete,
      strengthDates: snapshot.strengthTraining.workouts.map((workout) => workout.date),
      statusMarks: statusMode.marks,
    });
    return focusFeedbackKey(review.reviewWindow.start, review.reviewWindow.end, snapshot.updatedAt);
  }, [snapshot, statusMode.marks]);
  const [syncOutcome, setSyncOutcome] = useState<MutationOutcome | null>(null);
  const queryClient = useQueryClient();
  // L1/H0.4: mutations only ask the server to claim/reuse an attempt.
  // Running, success, error, timeout, and polling all come back through
  // getDashboard's durable per-source state; this component keeps no
  // attempt clock and never guesses that a task finished.
  // L2.3 adds only the START request's own three states beside the
  // sync control: ◐ while the request is in flight, ✓ when the
  // server accepted it (the durable lines keep showing the sync
  // itself), ⚠ with a same-request retry when it was forbidden,
  // refused, partly failed, or lost — the state machine is untouched.
  const settleRefresh = (result: ApiResponse<typeof api, "refreshHealthData">, sources: ReadonlyArray<"health" | "strength">, retry: () => void) => {
    setSyncOutcome(refreshStartOutcome(result, sources, retry));
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const failRefresh = (retry: () => void) => {
    setSyncOutcome(failedMutationOutcome("同步请求没有送达；页面保留上次成功数据。", retry, "重试同步"));
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const refresh = useMutation({
    mutationFn: () => api.refreshHealthData({}),
    onSuccess: (result) => settleRefresh(result, ["health", "strength"], () => refresh.mutate()),
    onError: () => failRefresh(() => refresh.mutate()),
  });
  const healthRefresh = useMutation({
    mutationFn: () => api.refreshHealth({}),
    onSuccess: (result) => settleRefresh(result, ["health"], () => healthRefresh.mutate()),
    onError: () => failRefresh(() => healthRefresh.mutate()),
  });
  const strengthRefresh = useMutation({
    mutationFn: () => api.refreshStrengthTraining({}),
    onSuccess: (result) => settleRefresh(result, ["strength"], () => strengthRefresh.mutate()),
    onError: () => failRefresh(() => strengthRefresh.mutate()),
  });
  const healthSyncing = refresh.isPending || healthRefresh.isPending || dataStatus?.health.refresh.status === "running";
  const strengthSyncing = refresh.isPending || strengthRefresh.isPending || dataStatus?.strength.refresh.status === "running";
  const fullSyncDisabled = refresh.isPending || (dataStatus?.health.refresh.status === "running" && dataStatus?.strength.refresh.status === "running");
  return (
    <>
      <header className="page-meta">
        <div><p>{fullDateLabel(snapshot.dataDate)} · 最近完整日</p><span>{dataStatus ? `Apple 健康 · ${persistentRefreshLine(dataStatus.health)}` : `快照版本 ${updatedLabel(snapshot.updatedAt)} · Apple 健康`}</span></div>
        {/* H0.1: coverageIncomplete here is the derived multi-field aggregate (any field partial/unavailable) driving a whole-sync affordance, not a single-field judgement. */}
        <button className="sync-button" type="button" aria-label="同步 Apple 健康和训练记录" onClick={() => refresh.mutate()} disabled={fullSyncDisabled}>{fullSyncDisabled ? "◐ 同步中…" : snapshot.coverageIncomplete ? "待补全 · 全部同步" : "全部同步"}</button>
      </header>
      <MutationStatus pending={refresh.isPending || healthRefresh.isPending || strengthRefresh.isPending} pendingText="正在启动同步…" outcome={syncOutcome} retryLabel="重试同步" />
      <nav className="view-tabs" aria-label="健康看板视图">
        <button type="button" className={tab === "today" ? "selected" : ""} aria-current={tab === "today" ? "page" : undefined} onClick={() => setTab("today")}>今日</button>
        <button type="button" className={tab === "trends" ? "selected" : ""} aria-current={tab === "trends" ? "page" : undefined} onClick={() => setTab("trends")}>趋势</button>
        <button type="button" className={tab === "history" ? "selected" : ""} aria-current={tab === "history" ? "page" : undefined} onClick={() => setTab("history")}>历史</button>
        <button type="button" className={tab === "game" ? "selected" : ""} aria-current={tab === "game" ? "page" : undefined} onClick={() => setTab("game")}>角色</button>
        <button type="button" className={tab === "season" ? "selected" : ""} aria-current={tab === "season" ? "page" : undefined} onClick={() => setTab("season")}>季节专项</button>
      </nav>
      {tab === "today" ? <TodayView snapshot={snapshot} readiness={readiness} readinessAdvice={readinessAdvice} readinessHistory={readinessHistory} behaviorImpact={behaviorImpact} statusMode={statusMode} onSyncHealth={() => healthRefresh.mutate()} onSyncStrength={() => strengthRefresh.mutate()} healthSyncing={healthSyncing} strengthSyncing={strengthSyncing} dataStatus={dataStatus} onGoToWeekReview={() => goToHistoryPanel("week-review-panel")} onGoToDataStatus={() => goToHistoryPanel("data-status-panel")} strengthState={strengthState} /> : tab === "trends" ? <TrendsView snapshot={snapshot} acwr={acwr} behaviorImpact={behaviorImpact} sleepDebt={sleepDebt} sleepTraining={sleepTraining} monthReview={monthReview} statusMode={statusMode} trendRanges={trendRanges} /> : tab === "game" ? <GameView /> : tab === "season" ? <SeasonSwimView snapshot={snapshot} /> : <HistoryView snapshot={snapshot} unifiedTimeline={unifiedTimeline} focusRange={historyFocusRange} focusContext={historyFocusContext} currentFocusKey={currentFocusKey} onReturnToFocus={backToFocus} onViewCurrentFocus={() => goToHistoryPanel("week-review-panel")} onClearFocusRange={clearHistoryFocusRange} dataStatus={dataStatus} focusFeedback={focusFeedback} focusReadFailed={focusReadFailed} onViewTraining={viewTrainingRange} statusMode={statusMode} strengthState={strengthState} />}
    </>
  );
}

// Shown when the health snapshot is missing or corrupt but a standalone
// strength snapshot exists (H-SOURCE-001): the training data is real and
// must stay visible instead of being swallowed by the health empty state.
function StrengthOnlyView({ strength, healthState, strengthState, dataStatus, unifiedTimeline, onSyncHealth, healthSyncing, onSyncStrength, strengthSyncing }: {
  strength: StrengthTraining; healthState: SourceState; strengthState: DashboardResponse["strengthState"]; dataStatus: DataStatus | null; unifiedTimeline: UnifiedDay[];
  onSyncHealth: () => void; healthSyncing: boolean; onSyncStrength: () => void; strengthSyncing: boolean;
}) {
  const corrupt = healthState === "corrupt";
  // The game lives behind the same 角色 tab as in the main dashboard nav —
  // never embedded at the bottom of this view — so the owner reaches it
  // with one tap in every data state.
  const [view, setView] = useState<"health" | "game">("health");
  return (
    <div className="strength-only-view">
      <nav className="view-tabs view-tabs-2" aria-label="健康看板视图">
        <button type="button" className={view === "health" ? "selected" : ""} aria-current={view === "health" ? "page" : undefined} onClick={() => setView("health")}>总览</button>
        <button type="button" className={view === "game" ? "selected" : ""} aria-current={view === "game" ? "page" : undefined} onClick={() => setView("game")}>角色</button>
      </nav>
      {view === "game" ? <GameView /> : (
        <>
          <section className="source-notice" aria-labelledby="strength-only-title">
            <p className="section-kicker">只有训练数据</p>
            <h1 id="strength-only-title">{corrupt ? "健康快照损坏" : "健康数据尚未同步"}</h1>
            <StateNotice kind="partial" text={corrupt
              ? partialStateLine(["Apple 健康（保存的健康快照已损坏，暂时读不出来；这不是没有健康数据，重新同步后恢复）"], ["步数", "心率", "HRV", "睡眠", "准备度"], "独立保存的训练记录，不受影响，照常显示在下面")
              : partialStateLine(["Apple 健康（还没有同步过）"], ["步数", "心率", "HRV", "睡眠", "准备度"], "独立同步的训练记录，已有训练照常显示在下面")} />
            <button className="sync-button" type="button" aria-label="同步 Apple 健康数据" onClick={onSyncHealth} disabled={healthSyncing}>{healthSyncing ? "◐ 同步中…" : "同步 Apple 健康"}</button>
          </section>
          <StrengthPanel strength={strength} onSync={onSyncStrength} syncing={strengthSyncing} />
          <MuscleStatusPanel strength={strength} strengthState={strengthState} />
          <DataStatusPanel dataStatus={dataStatus} unifiedTimeline={unifiedTimeline} displayUnit={strength.displayUnit} />
        </>
      )}
    </div>
  );
}

export function App() {
  const dashboard = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api.getDashboard({}),
    // L1/H0.4: durable server state is the polling authority. A running
    // source refetches every four seconds; the first terminal response
    // stops polling immediately. There is no client completion timer.
    refetchInterval: (query) => refreshPollingInterval(query.state.data?.dataStatus),
  });
  const queryClient = useQueryClient();
  // L2.3: same start-request three states as the dashboard; the
  // durable per-source state remains the sync's authority.
  const [syncOutcome, setSyncOutcome] = useState<MutationOutcome | null>(null);
  const settleRefresh = (result: ApiResponse<typeof api, "refreshHealth">, sources: ReadonlyArray<"health" | "strength">, retry: () => void) => {
    setSyncOutcome(refreshStartOutcome(result, sources, retry));
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const failRefresh = (retry: () => void) => {
    setSyncOutcome(failedMutationOutcome("同步请求没有送达；页面保留已存数据。", retry, "重试同步"));
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const firstSync = useMutation({
    mutationFn: () => api.refreshHealth({}),
    onSuccess: (result) => settleRefresh(result, ["health"], () => firstSync.mutate()),
    onError: () => failRefresh(() => firstSync.mutate()),
  });
  const strengthRefresh = useMutation({
    mutationFn: () => api.refreshStrengthTraining({}),
    onSuccess: (result) => settleRefresh(result, ["strength"], () => strengthRefresh.mutate()),
    onError: () => failRefresh(() => strengthRefresh.mutate()),
  });

  const firstSyncing = firstSync.isPending || dashboard.data?.dataStatus?.health.refresh.status === "running";
  const strengthSyncing = strengthRefresh.isPending || dashboard.data?.dataStatus?.strength.refresh.status === "running";
  // Empty-state shell tab: even before the first health sync, the 角色
  // tab stays visible and reachable next to the 总览 empty state, the
  // same independent tab the main dashboard nav carries.
  const [emptyView, setEmptyView] = useState<"health" | "game">("health");
  // L2.4: a failed re-read (the 4-second sync poll, a refetch after
  // a save) no longer replaces the whole dashboard with an error
  // page — the last successfully read data stays under a worded
  // error line with a read-only retry. Forbidden keeps its own
  // design and shows no restricted data; loading names what is
  // being read and can never flash a fake empty state.
  const surface = readSurfaceState({ isPending: dashboard.isPending, isError: dashboard.isError, hasData: dashboard.data !== undefined, forbidden: dashboard.data?.forbidden === true });
  return (
    <div className="app-shell"><SafeAreaTopScrim backgroundColor="var(--bg)" /><main>
      {surface === "error-with-data" ? <StateNotice kind="error" text={readErrorStateLine("健康看板", true)} retry={() => void dashboard.refetch()} retryAriaLabel="重试读取健康数据" /> : null}
      {surface === "loading" ? <div className="loading" role="status"><span /><p>{loadingStateLine("健康看板（Apple 健康快照、训练记录、准备度与数据状态）")}</p></div> : surface === "error-no-data" || !dashboard.data ? <div className="empty-state" role="alert"><h1>⚠ 读取失败</h1><StateNotice kind="error" text={readErrorStateLine("健康看板", false)} retry={() => void dashboard.refetch()} retryAriaLabel="重试读取健康数据" /></div> : surface === "forbidden" ? <div className="empty-state"><h1>⊘ 无权限</h1><StateNotice kind="forbidden" text={forbiddenStateLine("此看板的所有者个人健康记录")} /></div> : dashboard.data.snapshot ? <Dashboard snapshot={dashboard.data.snapshot} acwr={dashboard.data.acwr} behaviorImpact={dashboard.data.behaviorImpact} sleepDebt={dashboard.data.sleepDebt} sleepTraining={dashboard.data.sleepTraining} monthReview={dashboard.data.monthReview} trendRanges={dashboard.data.trendRanges} statusMode={dashboard.data.statusMode} readiness={dashboard.data.readiness} readinessAdvice={dashboard.data.readinessAdvice} readinessHistory={dashboard.data.readinessHistory} dataStatus={dashboard.data.dataStatus} unifiedTimeline={dashboard.data.unifiedTimeline} focusFeedback={dashboard.data.focusFeedback} focusReadFailed={dashboard.data.focusFeedback.readFailed} strengthState={dashboard.data.strengthState} /> : dashboard.data.strength ? (
        <>
          <MutationStatus pending={firstSync.isPending || strengthRefresh.isPending} pendingText="正在启动同步…" outcome={syncOutcome} retryLabel="重试同步" />
          <StrengthOnlyView strength={dashboard.data.strength} healthState={dashboard.data.healthState} strengthState={dashboard.data.strengthState} dataStatus={dashboard.data.dataStatus} unifiedTimeline={dashboard.data.unifiedTimeline} onSyncHealth={() => firstSync.mutate()} healthSyncing={firstSyncing} onSyncStrength={() => strengthRefresh.mutate()} strengthSyncing={strengthSyncing} />
        </>
      ) : (
        <>
          <nav className="view-tabs view-tabs-2" aria-label="健康看板视图">
            <button type="button" className={emptyView === "health" ? "selected" : ""} aria-current={emptyView === "health" ? "page" : undefined} onClick={() => setEmptyView("health")}>总览</button>
            <button type="button" className={emptyView === "game" ? "selected" : ""} aria-current={emptyView === "game" ? "page" : undefined} onClick={() => setEmptyView("game")}>角色</button>
          </nav>
          {emptyView === "game" ? <GameView /> : (
            <>
              <div className="empty-state">
                <h1>{dashboard.data.healthState === "corrupt" ? "健康快照损坏" : "还没有健康数据"}</h1>
                {dashboard.data.healthState === "corrupt"
                  ? <StateNotice kind="error" text={surfaceStateLine("error", "保存的健康快照已损坏，暂时读不出来；这不是没有健康数据。重新同步 Apple 健康后，步数、心率、HRV 与睡眠会恢复。")} />
                  : <StateNotice kind="empty" text={emptyStateLine("确实尚未同步过 Apple 健康。点击下方按钮，从 HealthKit 同步最近的完整日数据后，这里会显示步数、心率、HRV 与睡眠。")} />}
                {dashboard.data.strengthState === "corrupt" ? <StateNotice kind="error" text={surfaceStateLine("error", "训练快照也已损坏，暂时读不出来；这不是没有训练，重新同步训练记录后恢复。")} /> : null}
                <button className="sync-button" type="button" aria-label="同步 Apple 健康数据" onClick={() => firstSync.mutate()} disabled={firstSyncing}>{firstSyncing ? "◐ 同步中…" : "同步 Apple 健康"}</button>
                <MutationStatus pending={firstSync.isPending || strengthRefresh.isPending} pendingText="正在启动同步…" outcome={syncOutcome} retryLabel="重试同步" />
              </div>
              {dashboard.data.dataStatus ? <DataStatusPanel dataStatus={dashboard.data.dataStatus} unifiedTimeline={dashboard.data.unifiedTimeline} displayUnit="lb" /> : null}
            </>
          )}
        </>
      )}
      <footer>仅供健康参考，不做医疗诊断；身体不适请及时看医生。</footer>
    </main></div>
  );
}
