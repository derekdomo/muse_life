import { useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

// L0.5: failure copy is a fixed category, never the raw error — no
// learning details, personal values, local paths or upstream JSON
// can reach the screen through an exception message.
setFailureNoticeText(() => "操作失败，请重试。");
import { api, type ApiRequest, type ApiResponse } from "./api";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type SkillStat = Dashboard["skills"][number];
type InputRow = Dashboard["inputs"][number];
type SeriesPoint = Dashboard["series"][number];
type SourceType = InputRow["sourceType"];
type OutputType = NonNullable<InputRow["outputType"]>;

const SOURCE_LABEL: Record<SourceType, string> = {
  article: "文章",
  video: "视频",
  research: "调研",
  practice: "实操",
  course: "课程",
};
const SOURCE_TYPES = Object.keys(SOURCE_LABEL) as SourceType[];

const OUTPUT_LABEL: Record<OutputType, string> = {
  note: "笔记",
  experiment: "实验",
  project: "项目推进",
  decision: "决策",
};
const OUTPUT_TYPES = Object.keys(OUTPUT_LABEL) as OutputType[];

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function parseKey(key: string): Date {
  const [y = 1970, m = 1, d = 1] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function formatDay(key: string, today: string): string {
  const dt = parseKey(key);
  const label = `${dt.getMonth() + 1}月${dt.getDate()}日 · 周${WEEKDAYS[dt.getDay()] ?? ""}`;
  if (key === today) return `今天 · ${label}`;
  return label;
}

function formatMinutes(min: number): string {
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest === 0 ? `${h} 小时` : `${h} 小时 ${rest} 分`;
}

function pct(rate: number | null): string {
  return rate == null ? "—" : `${Math.round(rate * 100)}%`;
}

// Cohort rates with a zero denominator are not 0% and not 100% — they
// cannot be computed at all.
function cohortPct(rate: number | null): string {
  return rate == null ? "无法计算" : `${Math.round(rate * 100)}%`;
}

// The America/Los_Angeles calendar day (YYYY-MM-DD) of an ISO instant —
// the day a conversion counts toward.
function laDayOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function newRequestId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/* ---------------- L2.3 mutation 三态 ----------------
   Every write the client calls (recordLearningInput, startAttempt,
   saveOutput, markConverted, unmarkConverted, deleteInput, addSkill,
   updateSkill, deleteSkill — getDashboard is the only read, and the
   server has no other entry point) shows the same three visible
   states in words + symbol, never color alone: ◐ 正在… while the
   request is in flight, ✓ … only after the server confirms the
   write, ⚠ … on a thrown error OR a business rejection
   (ok !== true / forbidden / conflict / revoked / notFound).
   A failure keeps the typed input and the current selection exactly
   as they were, remembers the exact variables that failed, and the
   retry button below resubmits those same variables unchanged
   (the one exception is a revoked conversion key, which the server
   tombstoned forever: the retry keeps the same payload under a
   fresh key, and the copy says so). Local state never claims a save
   the server did not confirm, error copy is fixed Chinese (never a
   raw exception), and a success notice lives in a component that
   survives the post-save refetch — for rows that disappear on
   success (deletes, filter changes) the parent section holds it.
   Locked by validate-l2-mutation-states.mjs. */

type MutationNotice = { state: "saving" | "saved" | "error"; text: string };

function MutationStatus({
  notice,
  onRetry,
}: {
  notice: MutationNotice | null;
  onRetry?: () => void;
}) {
  if (!notice) return null;
  if (notice.state === "error") {
    return (
      <div className="mt-3">
        <p role="alert" className="text-sm text-[var(--accent-2)]">⚠ {notice.text}</p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-medium text-[var(--accent-2)]"
          >
            ↻ 重试（原样重交刚才失败的内容）
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <p role="status" className="mt-3 text-sm font-medium">
      {notice.state === "saving" ? `◐ ${notice.text}` : `✓ ${notice.text}`}
    </p>
  );
}

/* ---------------- L2.4 六类读取状态 ----------------
   The app has exactly one read path (getDashboard); every surface
   below (tabs, totals, curve, 挑一条去用 + receipt, skill rows/card,
   cohort fold/view, ledger, quick-add skill list, skill manager)
   renders from that one response. Six states, each its own symbol +
   Chinese label + specific copy, never color alone and never one
   vague shared prompt: ⟳ 加载中 (names what is being read, shown
   before any data so no fake empty flashes), ○ 确实没有 (the read
   succeeded and there really is nothing; ⊘ 筛选无符合项 is the
   separate filter/search outcome), ⛔ 无权限 (its own screen, no
   data, no write entry points), ◑ 部分数据 (what exists still
   shows; each gap and the conclusion it blocks is named, missing
   is never 0), ⚠ 读取失败 (with vs without earlier data; earlier
   data stays on screen, retry is read-only), and ◷ 读取时间 —
   this app has no pre-existing freshness threshold, so only the
   real read timestamp is shown and no stale/fresh verdict is
   invented. Presentation only; locked by
   validate-l2-state-designs.mjs. */

// L2.4-PURE-START
export type ReadStateKind =
  | "loading" | "empty" | "noMatch" | "forbidden" | "partial" | "error" | "readAt";

export const STATE_DESIGNS: Record<ReadStateKind, { symbol: string; label: string }> = {
  loading: { symbol: "⟳", label: "加载中" },
  empty: { symbol: "○", label: "确实没有" },
  noMatch: { symbol: "⊘", label: "筛选无符合项" },
  forbidden: { symbol: "⛔", label: "无权限" },
  partial: { symbol: "◑", label: "部分数据" },
  error: { symbol: "⚠", label: "加载失败" },
  readAt: { symbol: "◷", label: "读取时间" },
};

// Which screen the single read is in. Loading wins before any data
// (no fake empty); a refusal is its own screen; a failed read with
// earlier data keeps that data ("data", plus the error banner).
export function readPhase(q: {
  isPending: boolean; isError: boolean; hasData: boolean; forbidden: boolean;
}): "loading" | "forbidden" | "errorNoData" | "data" {
  if (q.isPending && !q.hasData) return "loading";
  if (q.forbidden) return "forbidden";
  if (!q.hasData) return "errorNoData";
  return "data";
}

export function loadingCopy(refetch: boolean): string {
  return refetch
    ? "正在重新读取学习账本、技能与转化统计；下面先保留上一次读到的数据。"
    : "正在读取学习账本、技能与转化统计。读完之前不下「没有记录」的结论。";
}

export function readErrorCopy(hasOldData: boolean): string {
  return hasOldData
    ? "⚠ 加载失败。这次重新读取没成功；下面保留的是上一次成功读到的数据，没有被清掉，也不当作最新。重试只重新读取，不写入任何记录。"
    : "⚠ 加载失败。学习账本、技能与转化统计这次没读到，手边也没有旧数据可显示；这不等于账本是空的。重试只重新读取，不写入任何记录。";
}

export function forbiddenCopy(): string {
  return "这里记录的是所有者的个人学习账本与技能资产，当前访问身份无权查看，也不能写入或删除任何记录。这不是账本为空，也不是读取失败；受限数据不在本页显示。";
}

// True empties: the read succeeded and the named thing really is
// absent. Filter/search misses are noMatch, never this.
export const EMPTY_COPY: Record<string, string> = {
  totals: "读取成功，账本里确实还没有任何学习输入；连续天数与条数是 0，总转化率无从计算（显示「—」，不是 0%）。",
  curve: "读取成功，确实还没有记录可画。记下第一笔输入，积累曲线从这里开始。",
  sparkline: "确实没有输入，暂无积累曲线",
  skillCard: "读取成功，这个技能确实还没有输入记录；转化率与曲线无从计算，不是 0%。",
  skillsOverview: "读取成功，确实还没有技能。去「技能管理」添加第一个在学的技能。",
  skillManager: "读取成功，技能表确实是空的。用上面的表单添加第一个技能；账本记录不受影响。",
  quickAddSkills: "读取成功，确实还没有技能可选；这条会先记为未关联技能。",
  cohort: "读取成功，窗口内确实没有有效输入；批次转化率无法计算，不是 0% 或 100%。",
  ledger: "读取成功，账本确实还是空的。用上面的「记一笔输入」记下今天的第一条学习输入。",
  actionNoInputs: "读取成功，账本确实还是空的，所以没有可挑的输入。先去记一笔输入吧。",
  actionAllConverted: "读取成功，确实没有待转化的输入了——记下的都已转化。",
};

export function ledgerListState(total: number, filtered: number): { kind: ReadStateKind; text: string } | null {
  if (total === 0) return { kind: "empty", text: EMPTY_COPY.ledger ?? "" };
  if (filtered === 0)
    return { kind: "noMatch", text: `账本共 ${total} 条，但当前状态、技能与搜索条件下没有符合的记录；账本本身不是空的。放宽或清掉筛选即可看到。` };
  return null;
}

export function actionEmptyState(q: {
  totalInputs: number; totalPending: number; filterActive: boolean; hasConverted: boolean;
}): { kind: ReadStateKind; text: string } {
  // The recent-converted list is only promised when it exists.
  const tail = q.hasConverted ? "下面是最近的已转化记录，可以回看当时的产出：" : "";
  if (q.totalInputs === 0) return { kind: "empty", text: EMPTY_COPY.actionNoInputs ?? "" };
  if (q.filterActive && q.totalPending > 0)
    return { kind: "noMatch", text: `账本里还有 ${q.totalPending} 条待转化，但当前技能筛选下没有符合的；换「全部技能」即可看到。${tail}` };
  return { kind: "empty", text: `${EMPTY_COPY.actionAllConverted ?? ""}${tail}` };
}

// Partial data: one line per gap, naming what is missing and which
// conclusion cannot be drawn. Missing durations are never counted
// as 0 minutes; uncomputable rates are never 0%.
export function totalsPartialGaps(q: {
  totalInputs: number; unknownMinutes: number; zeroMinutes: number;
  unlinked: number; futureRows: number; bareConverted: number; emptySkills: number;
}): string[] {
  if (q.totalInputs === 0) return [];
  const gaps: string[] = [];
  if (q.unknownMinutes > 0) gaps.push(`${q.unknownMinutes} 条时长未知，未计入已知时长（不当 0 分钟）——总投入时长无法判断，只能报已知合计`);
  if (q.zeroMinutes > 0) gaps.push(`${q.zeroMinutes} 条时长 0 分钟（来源不明）——这几条实际花了多久无法判断`);
  if (q.unlinked > 0) gaps.push(`${q.unlinked} 条未关联技能——它们不进任何技能行，各技能的条数与转化率可能偏低`);
  if (q.futureRows > 0) gaps.push(`${q.futureRows} 条输入日期在今天之后——总账含、曲线与批次窗口不含，两处条数对不上时以窗口口径为准`);
  if (q.bareConverted > 0) gaps.push(`${q.bareConverted} 条已转化但没有产出类型——产出构成无法判断`);
  if (q.emptySkills > 0) gaps.push(`${q.emptySkills} 个技能还没有输入记录——这些技能的转化率无法计算，不是 0%`);
  return gaps;
}

export function skillPartialGaps(q: {
  inputCount: number; unknownMinutes: number; days30Eligible: number;
}): string[] {
  if (q.inputCount === 0) return [];
  const gaps: string[] = [];
  if (q.unknownMinutes > 0) gaps.push(`${q.unknownMinutes} 条时长未知，未计入已知时长（不当 0 分钟）——这个技能的总投入无法判断`);
  if (q.days30Eligible === 0) gaps.push("近 30 天窗口内没有输入——批次转化率无法计算，不是 0%");
  return gaps;
}

export function cohortPartialGaps(q: {
  totalInputs: number; eligibleAll: number; emptySkills: number; futureRows: number;
}): string[] {
  if (q.totalInputs === 0 || q.eligibleAll === 0) return [];
  const gaps: string[] = [];
  if (q.emptySkills > 0) gaps.push(`${q.emptySkills} 个技能在全部时间窗口内没有有效输入——它们的转化率无法计算，不是 0%`);
  if (q.futureRows > 0) gaps.push(`${q.futureRows} 条输入日期在今天之后、被批次窗口排除——批次条数小于总账，不是丢数据`);
  return gaps;
}

// The real instant the shown response was read (America/Los_Angeles),
// or null when nothing has been read yet. No threshold exists in
// this app, so no fresh/stale verdict is derived from it.
export function formatReadAt(ms: number): string | null {
  if (!ms) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "America/Los_Angeles",
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
}

export function readAtCopy(ms: number): string | null {
  const at = formatReadAt(ms);
  return at ? `本页数据读取于 ${at}（洛杉矶时间）。本页没有新鲜度阈值，不据此下过期或最新的结论。` : null;
}
// L2.4-PURE-END

function StateNote({ kind, text, className }: { kind: ReadStateKind; text: string; className?: string }) {
  const d = STATE_DESIGNS[kind];
  return (
    <p role="status" data-state={kind} className={`text-sm leading-relaxed text-[var(--dim)] ${className ?? ""}`}>
      <span className="font-semibold text-[var(--text)]">{d.symbol} {d.label}：</span>{text}
    </p>
  );
}

function PartialNote({ gaps }: { gaps: string[] }) {
  if (gaps.length === 0) return null;
  const d = STATE_DESIGNS.partial;
  return (
    <div data-state="partial" className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
      <p className="text-sm font-semibold">{d.symbol} {d.label}：已有的照常显示，缺的逐项如下</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-[var(--dim)]">
        {gaps.map((g) => <li key={g}>{g}</li>)}
      </ul>
    </div>
  );
}

/* ---------------- L2.1 来源、公式与缺失项 ----------------
   Every conclusion / summary / chart / status surface carries one of
   these specs in an adjacent expandable note. The copy restates the
   formulas the production code actually runs (server getDashboard +
   this client), cross-locked by validate-l2-provenance.mjs; anything
   the app does not record is said plainly, never invented. This app
   has no inferred or planned values: rows are 【原始记录】 and every
   number computed from them is a 【派生值】. */

export type ProvenanceSpec = {
  kind: string;
  values: string;
  source: string;
  formula: string;
  missing: string;
};

export const PROVENANCE_SPECS: Record<string, ProvenanceSpec> = {
  totals: {
    kind: "派生值",
    values: "【派生值】连续天数、「今天已记录/还没记」、累计输入、累计转化产出、总转化率、已知投入时长，以及页签上的「○ N」待转化数；本 app 没有推断值或计划值。",
    source: "服务端 getDashboard 现读本 app 数据库的全部学习输入行，没有外部数据源、没有同步；「今天」是 America/Los_Angeles 的当天。窗口是全部时间，含日期填在今天之后的行（若有）。",
    formula: "连续天数 = 输入日期集合里从今天（今天没记则从昨天）逐日往前不断的天数，今天和昨天都没输入为 0，同一天多条只算一天，转化和尝试都不产生学习日；「今天已记录」= 存在输入日等于今天的行；累计输入 = 全部行数，累计转化 = 转化时刻非空的行数，总转化率 = 累计转化 ÷ 累计输入（无输入显示「—」，百分比四舍五入到整数）；已知投入时长 = 各行时长的合计，时长未知的行不计入、0 分计 0；页签「○ N」= 累计输入 − 累计转化。",
    missing: "时长未知不估算、只另报条数；0 分钟是来源不明的旧值。每条是谁录入的（本人在表单记的还是 Muse 代记的）未记录；输入日期可以补记或填未来，服务端只校验日期格式，学习是否真的在那天发生本页无法校验。",
  },
  curve: {
    kind: "派生值",
    values: "【派生值】累计输入线（实线）、累计转化线（虚线）、图例条数与活跃学习日；图只画条数，不画时长。",
    source: "与总账同一批输入行，服务端逐日累计：起点是「最早输入日、最早转化洛杉矶日、今天」三者最早的一个，终点是今天（洛杉矶日期），最多走 3700 天。",
    formula: "输入在它的输入日 +1，产出在首次转化时刻的洛杉矶日 +1，两条线各自累计；历史输入今天才转化只抬升今天，过去的日期不改写；撤销转化后那个产出从曲线消失，重新标记按新的转化日计。活跃学习日 = 不同输入日期的个数（含填在未来的日期）。纵轴上限 = 两条线最大值与 1 取大。",
    missing: "日期在今天之后的输入、以及转化日还没到的产出不进曲线，所以曲线末端可能小于上方总账；这不是丢数据，是窗口不同。没有记录的日子就是平线，本页不插值、不推断那天学没学。",
  },
  actionCard: {
    kind: "原始记录＋派生值",
    values: "【原始记录】挑出的输入主题、输入日、来源类型、技能、产出类型与说明；【派生值】待转化条数、尝试/转化状态与保存回执。没有推荐分、优先级或推断值。",
    source: "本 app 数据库的输入行；待转化 = 转化时刻为空的行，可按技能筛选。服务端按账本编号从大到小返回（后记入的在前）。",
    formula: "当前这条 = 筛选后待转化列表的第「跳过次数 mod 条数」条——没有评分、推荐或随机算法，就是记入顺序倒着轮。「开始尝试」只记首次尝试时刻、不算转化；「保存为产出」由服务端原子仲裁首次转化，同一请求重试不重复计数，回执里是服务端记录的事实（已转化过时显示首次转化的类型与说明，不是本次草稿）。没有待转化时列的「最近已转化」实为账本编号最大的 3 条已转化，按记入顺序、不是按转化时间排序。",
    missing: "输入没有优先级、难度、预计耗时字段，哪条最值得先做本页未知；「跳过」不留痕，刷新或换筛选就从头轮。产出说明是录入的文字，产出本身是否真实存在本页无法校验。",
  },
  skillRows: {
    kind: "原始记录＋派生值",
    values: "【原始记录】技能名称；【派生值】每行的连续天数、转化率与最近输入日。展开后的卡片另有自己的说明。",
    source: "技能表 + 关联到该技能的输入行（未关联技能的输入不进任何技能行）；「今天」是洛杉矶当天，窗口是全部时间、含未来日期的行。",
    formula: "连续天数与总账同一规则（从今天或昨天逐日往前数），只算该技能的输入日期；转化率 = 该技能已转化行数 ÷ 该技能输入行数（无输入显示「—」，百分比四舍五入到整数）；最近输入 = 该技能最大的输入日期，填了未来日期就会显示未来。",
    missing: "技能没有等级、熟练度或目标进度字段，连续天数和转化率只是账本计数、不是能力评估；没记进账本的学习本页未知。",
  },
  skillCard: {
    kind: "原始记录＋派生值",
    values: "【原始记录】技能名称与备注（备注里写的目标是录入的文字，不参与任何计算、不是系统计划值）；【派生值】连续天数、已知投入时长、已转化/输入、转化率、近 30 天批次行、最近输入与小曲线。",
    source: "只算关联到这个技能的输入行；「今天」是洛杉矶当天。全部批次是全部时间（含未来日期行），近 30 天是输入日在「今天往前 29 天至今天」共 30 天内。",
    formula: "已知投入时长 = 该技能各行时长合计（未知不计入、0 分计 0）；转化率（全部批次）= 已转化行数 ÷ 输入行数；近 30 天批次：有效输入 = 输入日在窗口内的行，已转化 = 其中转化时刻非空且转化洛杉矶日不晚于今天的行，转化率 = 两者相除，窗口内没输入显示「无法计算」；百分比都四舍五入到整数。小曲线与总览曲线同一规则（输入按输入日、产出按首次转化洛杉矶日累计到今天），未来日期的行不进小曲线。",
    missing: "时长未知只另报条数、不估算；0 分钟来源不明。没有等级/熟练度模型，这些数字只是账本计数；未关联到本技能、或根本没记账的学习不在里面。",
  },
  cohort: {
    kind: "派生值",
    values: "【派生值】折叠行上的总转化率与窗口，展开后每行的已转化/有效输入与转化率；没有推断值。",
    source: "本 app 数据库的输入行，观察截至今天（洛杉矶日期）。「全部时间」的起点是该行那批输入的最早输入日（每个技能各不相同，页脚只显示「全部输入」那行的窗口；没有输入时窗口就是今天至今天）；「近 30 天」是今天往前 29 天至今天、共 30 天。",
    formula: "有效输入 = 输入日落在窗口内的行（日期在今天之后的行被排除，这点与含未来行的总账转化率不同）；已转化 = 其中转化时刻非空且转化洛杉矶日不晚于今天的行；转化率 = 已转化 ÷ 有效输入，窗口内没输入显示「无法计算」、不写 0% 或 100%，百分比四舍五入到整数。折叠行的总转化率就是「全部输入 · 全部时间」那一格。",
    missing: "各技能「全部时间」的各自起点页面没有逐行显示（只显示全部输入的窗口）；批次还没来得及转化的部分不会被预测，转化率只说截至今天的事实。",
  },
  ledger: {
    kind: "原始记录＋派生值",
    values: "【原始记录】每条的主题、输入日、来源类型、技能关联、时长、产出类型与说明，都是录入时原样存下的；【派生值】状态徽章（已转化/尝试中/待转化，符号加文字）、转化日、尝试日、分组与筛选计数，页签「○ N」= 全部输入 − 已转化。",
    source: "本 app 数据库的输入行与技能表，没有外部数据源；技能名按当前技能表现查（技能改名后旧行显示新名，技能已删除或未关联显示「未关联技能」）。",
    formula: "状态：转化时刻非空 = 已转化，否则尝试时刻非空 = 尝试中，否则待转化；转化日/尝试日 = 对应时刻换算的洛杉矶日期。列表按输入日从新到旧分组、同日账本编号大的在前；筛选按状态与技能，搜索是主题或产出说明的小写子串匹配；计数就是筛选后条数与账本总条数。",
    missing: "每条是谁录入的（本人还是 Muse 代记）未记录，录入时刻数据库里有、但本页未显示；输入日期只校验格式、可补记可填未来。时长留空 = 未知，0 分钟 = 来源不明的旧值；产出说明可选、可能为空，早期转化可能没有产出类型。主题与说明的真实性本页无法校验。",
  },
  skillManager: {
    kind: "原始记录＋派生值",
    values: "【原始记录】技能名称与备注（备注里的目标是录入文字、不参与计算）；【派生值】每行的输入条数、产出个数、已知时长与时长未知条数。",
    source: "技能表 + 关联到该技能的输入行，全部时间、含未来日期的行。首次打开且技能表为空时，系统预置过两个技能（单板 Snowboard、AI / 多智能体工作流），之后都是账本里的现行记录，可改名可删除。",
    formula: "输入 = 关联行数，产出 = 其中转化时刻非空的行数，已知时长 = 各行时长合计（未知不计入、0 分计 0），与总览技能卡同一口径。删除技能只解除关联，账本行保留为「未关联技能」。",
    missing: "技能没有等级、目标进度或截止日字段；时长未知只报条数。没记账的学习、未关联的输入都不进这些计数。",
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

// Dynamic 当前缺失: keep the parts that apply right now, or say so.
function joinMissing(parts: Array<string | null>): string {
  const kept = parts.filter((p): p is string => p != null && p !== "");
  return kept.length > 0 ? kept.join("；") : "无已知的";
}

function ProvenanceNote({ id, missingNow }: { id: string; missingNow?: string }) {
  const spec = PROVENANCE_SPECS[id];
  if (!spec) return null;
  return (
    <details className="mt-2" data-provenance={id}>
      <summary className="flex min-h-[44px] cursor-pointer items-center text-xs text-[var(--dim)]">
        {provenanceSummary(spec)}
      </summary>
      <ul className="space-y-1.5 pb-2 text-xs leading-relaxed text-[var(--dim)]">
        {provenanceLines(spec, missingNow).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

/* ---------------- charts ---------------- */

function CompoundChart({ series }: { series: SeriesPoint[] }) {
  const W = 660;
  const H = 230;
  const padL = 36;
  const padR = 12;
  const padT = 16;
  const padB = 24;
  if (series.length === 0) {
    return (
      <StateNote kind="empty" text={EMPTY_COPY.curve ?? ""} className="py-8 text-center" />
    );
  }
  const maxY = Math.max(1, ...series.map((p) => Math.max(p.inputs, p.converted)));
  const n = series.length;
  const x = (i: number) =>
    n === 1 ? padL + (W - padL - padR) / 2 : padL + (i * (W - padL - padR)) / (n - 1);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / maxY);
  const path = (get: (p: SeriesPoint) => number) =>
    series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(get(p)).toFixed(1)}`).join(" ");
  const last = series[n - 1];
  const gridVals = [0, Math.round(maxY / 2), maxY];
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`积累曲线：累计输入 ${last?.inputs ?? 0} 条，累计转化 ${last?.converted ?? 0} 条`}
      >
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--faint)" className="tnum">
              {v}
            </text>
          </g>
        ))}
        <path d={path((p) => p.inputs)} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
        <path
          d={path((p) => p.converted)}
          fill="none"
          stroke="var(--accent-2)"
          strokeWidth="2.5"
          strokeDasharray="7 5"
        />
        {last ? (
          <>
            <circle cx={x(n - 1)} cy={y(last.inputs)} r="4" fill="var(--accent)" />
            <circle cx={x(n - 1)} cy={y(last.converted)} r="4" fill="var(--accent-2)" />
          </>
        ) : null}
        <text x={padL} y={H - 6} fontSize="11" fill="var(--faint)">
          {series[0]?.date ?? ""}
        </text>
        <text x={W - padR} y={H - 6} fontSize="11" fill="var(--faint)" textAnchor="end">
          {last?.date ?? ""}
        </text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm text-[var(--dim)]">
        <span>
          <span aria-hidden="true" className="mr-1 inline-block h-0 w-6 border-t-[3px] border-solid align-middle" style={{ borderColor: "var(--accent)" }} />
          累计输入（实线）{last?.inputs ?? 0} 条
        </span>
        <span>
          <span aria-hidden="true" className="mr-1 inline-block h-0 w-6 border-t-[3px] border-dashed align-middle" style={{ borderColor: "var(--accent-2)" }} />
          累计转化（虚线）{last?.converted ?? 0} 条
        </span>
      </div>
    </div>
  );
}

function Sparkline({ series }: { series: SeriesPoint[] }) {
  const W = 132;
  const H = 40;
  const pad = 3;
  if (series.length === 0) {
    return <p data-state="empty" className="text-xs text-[var(--faint)]">{STATE_DESIGNS.empty.symbol} {EMPTY_COPY.sparkline}</p>;
  }
  const maxY = Math.max(1, ...series.map((p) => Math.max(p.inputs, p.converted)));
  const n = series.length;
  const x = (i: number) => (n === 1 ? W / 2 : pad + (i * (W - pad * 2)) / (n - 1));
  const y = (v: number) => pad + (H - pad * 2) * (1 - v / maxY);
  const path = (get: (p: SeriesPoint) => number) =>
    series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(get(p)).toFixed(1)}`).join(" ");
  return (
    <div className="shrink-0">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full max-w-[132px]"
        role="img"
        aria-label="该技能的积累曲线（累计输入与累计转化）"
      >
        <path d={path((p) => p.inputs)} fill="none" stroke="var(--accent)" strokeWidth="2" />
        <path d={path((p) => p.converted)} fill="none" stroke="var(--accent-2)" strokeWidth="2" strokeDasharray="4 3" />
      </svg>
      <p className="mt-0.5 text-right text-xs text-[var(--faint)]">实线输入 · 虚线转化</p>
    </div>
  );
}

/* ---------------- skill card ---------------- */

function SkillCard({ skill }: { skill: SkillStat }) {
  return (
    <section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-bold leading-snug">{skill.name}</h3>
          {skill.note ? <p className="mt-0.5 text-sm text-[var(--dim)]">{skill.note}</p> : null}
        </div>
        <div className="shrink-0 text-right">
          <p className="tnum text-2xl font-semibold leading-none">{skill.streakDays}</p>
          <p className="mt-1 text-xs text-[var(--dim)]">连续学习（天）</p>
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
        <div>
          <dt className="text-xs text-[var(--dim)]">已知投入时长</dt>
          <dd className="tnum mt-0.5 text-base font-medium">{formatMinutes(skill.totalMinutes)}</dd>
          {skill.unknownMinutesCount > 0 ? (
            <dd className="text-xs text-[var(--dim)]">另有 {skill.unknownMinutesCount} 条时长未知</dd>
          ) : null}
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">已转化产出</dt>
          <dd className="tnum mt-0.5 text-base font-medium">
            {skill.convertedCount} <span className="text-xs text-[var(--dim)]">/ 输入 {skill.inputCount}</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--dim)]">转化率（全部批次）</dt>
          <dd className="tnum mt-0.5 text-base font-medium">{pct(skill.conversionRate)}</dd>
        </div>
      </dl>
      <p className="tnum mt-3 text-xs text-[var(--dim)]">
        近 30 天输入批次：已转化 {skill.cohorts.days30.convertedInputs} / 有效输入{" "}
        {skill.cohorts.days30.eligibleInputs} · 转化率 {cohortPct(skill.cohorts.days30.rate)}
      </p>
      <div className="mt-3 flex items-end justify-between gap-3 border-t border-[var(--border)] pt-3">
        <p className="text-xs text-[var(--dim)]">
          {skill.lastInputDate ? `最近输入 ${skill.lastInputDate}` : "还没有输入记录"}
        </p>
        <Sparkline series={skill.series} />
      </div>
      {skill.inputCount === 0 ? (
        <StateNote kind="empty" text={EMPTY_COPY.skillCard ?? ""} className="mt-3" />
      ) : (
        <PartialNote gaps={skillPartialGaps({ inputCount: skill.inputCount, unknownMinutes: skill.unknownMinutesCount, days30Eligible: skill.cohorts.days30.eligibleInputs })} />
      )}
      <ProvenanceNote
        id="skillCard"
        missingNow={joinMissing([
          skill.inputCount === 0 ? "这个技能还没有输入记录，转化率与曲线都无从计算" : null,
          skill.unknownMinutesCount > 0 ? `${skill.unknownMinutesCount} 条时长未知、未计入已知时长` : null,
          skill.inputCount > 0 && skill.cohorts.days30.eligibleInputs === 0
            ? "近 30 天窗口内没有输入，批次转化率无法计算"
            : null,
        ])}
      />
    </section>
  );
}

/* ---------------- quick add ---------------- */

function QuickAdd({ data }: { data: Dashboard }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState("");
  const [sourceType, setSourceType] = useState<SourceType>("article");
  const [topic, setTopic] = useState("");
  const [skillId, setSkillId] = useState<string>("");
  const [minutes, setMinutes] = useState("");
  const [notice, setNotice] = useState<MutationNotice | null>(null);
  const [failedVars, setFailedVars] = useState<ApiRequest<typeof api, "recordLearningInput"> | null>(null);

  const add = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "recordLearningInput">) =>
      api.recordLearningInput(vars),
    onMutate: () => setNotice({ state: "saving", text: "正在保存这条输入…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        // Business rejection is a failure: keep every field as typed.
        setFailedVars(vars);
        setNotice({ state: "error", text: "保存失败：当前身份无权记录，学习数据仅所有者可写。你填的内容还在。" });
        return;
      }
      setFailedVars(null);
      setTopic("");
      setMinutes("");
      setNotice({
        state: "saved",
        text: res.id != null ? `已保存：这条输入已记入账本（#${res.id}）。` : "已保存：这条输入已记入账本。",
      });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_err, vars) => {
      setFailedVars(vars);
      setNotice({ state: "error", text: "保存失败，你填的内容还在。" });
    },
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!topic.trim()) {
      setFailedVars(null);
      setNotice({ state: "error", text: "先写下这条输入的主题。" });
      return;
    }
    add.mutate({
      date: date || data.today,
      sourceType,
      topic: topic.trim(),
      skillId: skillId === "" ? null : Number(skillId),
      // Blank duration = unknown (stored as NULL), never a fake 0.
      minutes: minutes === "" ? undefined : Number(minutes),
      converted: false,
    });
  };

  const inputCls =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

  return (
    <form onSubmit={submit} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h2 className="font-display text-lg font-bold">记一笔输入</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">读了、看了、练了——先记下来，转化可以之后再标。</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="qa-date" className="mb-1 block text-sm text-[var(--dim)]">日期</label>
          <input id="qa-date" aria-label="日期" type="date" className={inputCls} value={date || data.today} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label htmlFor="qa-source" className="mb-1 block text-sm text-[var(--dim)]">来源类型</label>
          <select id="qa-source" aria-label="来源类型" className={inputCls} value={sourceType} onChange={(e) => setSourceType(e.target.value as SourceType)}>
            {SOURCE_TYPES.map((t) => (
              <option key={t} value={t}>{SOURCE_LABEL[t]}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="mt-3">
        <label htmlFor="qa-topic" className="mb-1 block text-sm text-[var(--dim)]">主题</label>
        <input {...FIELDS.recordLearningInput.topic} id="qa-topic" aria-label="主题" type="text" className={inputCls} placeholder="例如：多智能体任务拆分模式" value={topic} onChange={(e) => setTopic(e.target.value)} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="qa-skill" className="mb-1 block text-sm text-[var(--dim)]">关联技能</label>
          <select id="qa-skill" aria-label="关联技能" className={inputCls} value={skillId} onChange={(e) => setSkillId(e.target.value)}>
            <option value="">不关联技能</option>
            {data.skills.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="qa-minutes" className="mb-1 block text-sm text-[var(--dim)]">时长（分钟，可留空）</label>
          <input {...FIELDS.recordLearningInput.minutes} id="qa-minutes" aria-label="时长（分钟）" type="number" inputMode="numeric" className={inputCls} placeholder="留空 = 未知" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        </div>
      </div>
      {data.skills.length === 0 ? <StateNote kind="empty" text={EMPTY_COPY.quickAddSkills ?? ""} className="mt-3" /> : null}
      <MutationStatus
        notice={notice}
        onRetry={failedVars ? () => add.mutate(failedVars) : undefined}
      />
      <button
        type="submit"
        disabled={add.isPending}
        className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-3 text-base font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        {add.isPending ? "◐ 正在保存…" : "＋ 记入账本"}
      </button>
      <p className="mt-3 text-xs text-[var(--faint)]">Muse 交付调研报告、点子扫描或小红书摘要时，也会直接记入这本账。</p>
    </form>
  );
}

/* ---------------- 挑一条去用 (apply one input) ---------------- */

function ActionCard({ data }: { data: Dashboard }) {
  const queryClient = useQueryClient();
  const [skillSel, setSkillSel] = useState<string>("all");
  const [pickIdx, setPickIdx] = useState(0);
  const [phase, setPhase] = useState<"idle" | "trying" | "done">("idle");
  const [outputType, setOutputType] = useState<OutputType>("note");
  const [note, setNote] = useState("");
  const [startNotice, setStartNotice] = useState<MutationNotice | null>(null);
  const [failedStart, setFailedStart] = useState<ApiRequest<typeof api, "startAttempt"> | null>(null);
  const [saveNotice, setSaveNotice] = useState<MutationNotice | null>(null);
  const [failedSave, setFailedSave] = useState<
    (ApiRequest<typeof api, "saveOutput"> & { topic: string }) | null
  >(null);
  const [doneText, setDoneText] = useState<string | null>(null);
  // Save receipt: the FULL saveOutput response exactly as the server
  // returned it, plus the identity of the input that was saved. On an
  // alreadyConverted result these are the WINNER's facts (first
  // convertedAt, the stored outputType/outputNote) — never the draft
  // currently in the form, which may differ from what actually won.
  const [receipt, setReceipt] = useState<{
    inputId: number;
    topic: string;
    alreadyConverted: boolean;
    convertedAt: string | null;
    outputType: OutputType | null;
    outputNote: string | null;
  } | null>(null);
  // One requestId per save flow: a failed save keeps the draft AND the
  // same requestId, so the retry can never double-count the conversion.
  const requestIdRef = useRef<string | null>(null);

  const pending = useMemo(
    () =>
      data.inputs.filter((r) => {
        if (r.converted) return false;
        if (skillSel === "all") return true;
        if (skillSel === "none") return r.skillId == null;
        return r.skillId === Number(skillSel);
      }),
    [data.inputs, skillSel],
  );
  const current = pending.length > 0 ? pending[pickIdx % pending.length] : undefined;
  const recentConverted = useMemo(
    () => data.inputs.filter((r) => r.converted).slice(0, 3),
    [data.inputs],
  );

  const resetPick = (nextIdx: number) => {
    setPickIdx(nextIdx);
    setPhase("idle");
    setNote("");
    setStartNotice(null);
    setFailedStart(null);
    setSaveNotice(null);
    setFailedSave(null);
    setDoneText(null);
    setReceipt(null);
    requestIdRef.current = null;
  };

  const start = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "startAttempt">) => api.startAttempt(vars),
    onMutate: () => setStartNotice({ state: "saving", text: "正在记下这次尝试…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedStart(vars);
        setStartNotice({
          state: "error",
          text: res.forbidden
            ? "开始尝试失败：当前身份无权写入。这条输入还选着。"
            : "开始尝试失败：这条输入可能已经转化或不存在。这条输入还选着。",
        });
        return;
      }
      setFailedStart(null);
      requestIdRef.current = newRequestId();
      setPhase("trying");
      setStartNotice({ state: "saved", text: "已开始尝试（只记尝试状态，不算转化）。" });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_err, vars) => {
      setFailedStart(vars);
      setStartNotice({ state: "error", text: "开始尝试失败，这条输入还选着。" });
    },
  });

  const save = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "saveOutput"> & { topic: string }) => {
      const { topic: _topic, ...request } = vars;
      return api.saveOutput(request);
    },
    onMutate: () => setSaveNotice({ state: "saving", text: "正在保存产出…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden) {
        setFailedSave(vars);
        setSaveNotice({ state: "error", text: "保存失败：当前身份无权保存产出。草稿还在。" });
        return;
      }
      if (!res.ok) {
        if (res.status === "revoked") {
          // This request's earlier conversion was revoked; the same
          // key can never resurrect it. The retry keeps the exact
          // same payload under a fresh key, so it is a deliberate
          // new conversion — the only place a retry is not byte-for-
          // byte the failed request, and the copy says so.
          const fresh = newRequestId();
          requestIdRef.current = fresh;
          setFailedSave({ ...vars, requestId: fresh });
          setSaveNotice({ state: "error", text: "这条输入之前的转化已被撤销，这次保存没有生效。草稿还在；重试会用同一份内容、换一个新请求记为一次新的转化。" });
          return;
        }
        setFailedSave(vars);
        if (res.status === "conflict") {
          setSaveNotice({ state: "error", text: "保存失败：这次保存与同一次请求先前保存的内容不一致，已被拒绝，没有写入。草稿还在。" });
          return;
        }
        if (res.status === "notFound") {
          setSaveNotice({ state: "error", text: "保存失败：这条输入已经不在账本里了，没有写入。草稿还在。" });
          return;
        }
        setSaveNotice({ state: "error", text: "保存失败，草稿还在。用同一请求重试不会重复计数。" });
        return;
      }
      setFailedSave(null);
      setSaveNotice(null);
      setDoneText(
        res.alreadyConverted
          ? "这条输入此前已经记过产出了，没有重复计数。"
          : "已保存为产出，这条输入正式计为一次转化。",
      );
      // Receipt facts come from the server response only — on
      // alreadyConverted they are the earlier winner's output and
      // first conversion instant, not this form's draft.
      setReceipt({
        inputId: vars.inputId,
        topic: vars.topic,
        alreadyConverted: res.alreadyConverted,
        convertedAt: res.convertedAt,
        outputType: res.outputType,
        outputNote: res.outputNote,
      });
      setPhase("done");
      setNote("");
      requestIdRef.current = null;
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (_err, vars) => {
      setFailedSave(vars);
      setSaveNotice({ state: "error", text: "保存失败，草稿还在。用同一请求重试不会重复计数。" });
    },
  });

  const submitSave = (inputId: number, topic: string) => {
    if (!requestIdRef.current) requestIdRef.current = newRequestId();
    save.mutate({
      inputId,
      topic,
      requestId: requestIdRef.current,
      outputType,
      outputNote: note.trim(),
    });
  };

  const selectCls =
    "rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]";
  const inputCls =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

  return (
    <section aria-label="挑一条去用" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold">挑一条去用</h2>
        <select
          aria-label="按技能筛选待转化输入"
          className={selectCls}
          value={skillSel}
          onChange={(e) => {
            setSkillSel(e.target.value);
            resetPick(0);
          }}
        >
          <option value="all">全部技能</option>
          {data.skills.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
          <option value="none">未关联技能</option>
        </select>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        把一条旧输入变成一个真实产出。「开始尝试」只进入尝试状态、不算转化；填好实际结果点「保存为产出」才计一次转化。补记历史输入的产出只计入转化发生的今天，不会奖励今天的连续天数。
      </p>
      <ProvenanceNote
        id="actionCard"
        missingNow={joinMissing([
          pending.length === 0 ? "当前筛选范围里没有待转化输入" : null,
          data.inputs.length === 0 ? "账本还是空的" : null,
        ])}
      />

      {phase === "done" ? (
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          <p className="text-sm font-medium">✓ {doneText}</p>
          {receipt ? (
            <dl aria-label="保存回执" className="mt-3 space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-sm">
              <div className="flex flex-wrap gap-x-2">
                <dt className="shrink-0 text-[var(--dim)]">原输入</dt>
                <dd className="min-w-0">
                  {receipt.topic}
                  <span className="tnum text-[var(--dim)]">（账本 #{receipt.inputId}，可在输入账本中按此定位）</span>
                </dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="shrink-0 text-[var(--dim)]">首次转化日期</dt>
                <dd className="tnum">
                  {receipt.convertedAt ? laDayOf(receipt.convertedAt) : "未记录"}
                  <span className="text-[var(--dim)]">（America/Los_Angeles）</span>
                </dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="shrink-0 text-[var(--dim)]">产出</dt>
                <dd className="min-w-0">
                  {receipt.outputType == null && !receipt.outputNote ? (
                    "历史产出未记录"
                  ) : (
                    <>
                      {receipt.outputType ? OUTPUT_LABEL[receipt.outputType] : "类型未记录"}
                      {receipt.outputNote ? `：${receipt.outputNote}` : ""}
                    </>
                  )}
                </dd>
              </div>
              {receipt.alreadyConverted ? (
                <p className="text-xs text-[var(--dim)]">
                  以上为服务端记录的首次转化事实；本次表单里选的类型与备注没有覆盖它。
                </p>
              ) : null}
            </dl>
          ) : null}
          <button
            type="button"
            onClick={() => resetPick(0)}
            className="mt-3 rounded-lg border border-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent)]"
          >
            再挑一条
          </button>
        </div>
      ) : current ? (
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          <p className="text-sm font-medium leading-snug">{current.topic}</p>
          <p className="mt-1.5 text-sm text-[var(--dim)]">
            输入于 {formatDay(current.date, data.today)} · {SOURCE_LABEL[current.sourceType]}
            {current.skillName ? ` · ${current.skillName}` : " · 未关联技能"}
            {current.attemptStartedAt ? ` · ◐ 已开始尝试（${laDayOf(current.attemptStartedAt)}）` : ""}
          </p>
          {phase === "idle" ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={start.isPending}
                onClick={() => start.mutate({ inputId: current.id })}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
              >
                {start.isPending ? "◐ 正在记下尝试…" : current.attemptStartedAt ? "继续尝试" : "开始尝试"}
              </button>
              <button
                type="button"
                onClick={() => resetPick(pickIdx + 1)}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]"
              >
                跳过，换一条
              </button>
              <span className="tnum self-center text-xs text-[var(--faint)]">
                待转化共 {pending.length} 条
              </span>
            </div>
          ) : (
            <div className="mt-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ac-type" className="mb-1 block text-sm text-[var(--dim)]">产出类型</label>
                  <select id="ac-type" aria-label="产出类型" className={inputCls} value={outputType} onChange={(e) => setOutputType(e.target.value as OutputType)}>
                    {OUTPUT_TYPES.map((t) => (
                      <option key={t} value={t}>{OUTPUT_LABEL[t]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ac-note" className="mb-1 block text-sm text-[var(--dim)]">实际结果 / 作品引用</label>
                  <input
                    {...FIELDS.saveOutput.outputNote}
                    id="ac-note"
                    aria-label="实际结果或作品引用"
                    type="text"
                    className={inputCls}
                    placeholder="例如：拿这套拆分法跑通了周报任务"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={save.isPending || !note.trim()}
                  onClick={() => submitSave(current.id, current.topic)}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
                >
                  {save.isPending ? "◐ 正在保存…" : "保存为产出"}
                </button>
                <button
                  type="button"
                  onClick={() => resetPick(pickIdx + 1)}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]"
                >
                  换一条（会清掉未保存的草稿）
                </button>
              </div>
            </div>
          )}
          <MutationStatus
            notice={startNotice}
            onRetry={failedStart ? () => start.mutate(failedStart) : undefined}
          />
          <MutationStatus
            notice={saveNotice}
            onRetry={failedSave ? () => save.mutate(failedSave) : undefined}
          />
        </div>
      ) : (
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          {(() => {
            const st = actionEmptyState({
              totalInputs: data.inputs.length,
              totalPending: data.inputs.filter((r) => !r.converted).length,
              filterActive: skillSel !== "all",
              hasConverted: recentConverted.length > 0,
            });
            return <StateNote kind={st.kind} text={st.text} />;
          })()}
          {recentConverted.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {recentConverted.map((r) => (
                <li key={r.id} className="text-sm leading-snug">
                  <span className="font-medium">✓ {r.topic}</span>
                  <span className="text-[var(--dim)]">
                    {" "}— {r.outputType ? OUTPUT_LABEL[r.outputType] : "已转化"}
                    {r.outputNote ? `：${r.outputNote}` : ""}
                    {r.convertedAt ? `（转化于 ${laDayOf(r.convertedAt)}）` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            data.inputs.length > 0 ? <p className="mt-3 text-sm text-[var(--dim)]">○ 确实没有：读取成功，还没有任何已转化记录。</p> : null
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------- cohort view ---------------- */

function CohortView({ data }: { data: Dashboard }) {
  const [win, setWin] = useState<"all" | "days30">("all");
  const head = data.totals.cohorts[win];
  const rows: Array<{ name: string; cohort: Dashboard["totals"]["cohorts"]["all"] }> = [
    { name: "全部输入（含未关联）", cohort: data.totals.cohorts[win] },
    ...data.skills.map((s) => ({ name: s.name, cohort: s.cohorts[win] })),
  ];
  return (
    <section aria-label="输入批次转化率" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold">视图二 · 输入批次转化率</h2>
        <div role="group" aria-label="输入窗口" className="flex overflow-hidden rounded-lg border border-[var(--border)]">
          {(
            [
              ["all", "全部时间"],
              ["days30", "近 30 天"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={win === key}
              onClick={() => setWin(key)}
              className={`px-3 py-1.5 text-sm ${win === key ? "bg-[var(--surface-2)] font-semibold text-[var(--text)] underline decoration-2 underline-offset-4" : "text-[var(--dim)]"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        同一技能、同一输入窗口内的输入里，有多少已经变成产出。它回答的是批次的转化，不是某一天的产出曲线；窗口内没有输入时显示「无法计算」。
      </p>
      <div className="mt-3 divide-y divide-[var(--border)]">
        {rows.map((row) => (
          <div key={row.name} className="flex items-baseline justify-between gap-3 py-2">
            <p className="text-sm font-medium">{row.name}</p>
            <p className="tnum text-sm text-[var(--dim)]">
              已转化 {row.cohort.convertedInputs} / 有效输入 {row.cohort.eligibleInputs} ·{" "}
              <span className="font-semibold text-[var(--text)]">{cohortPct(row.cohort.rate)}</span>
            </p>
          </div>
        ))}
      </div>
      <p className="tnum mt-2 text-xs text-[var(--faint)]">
        输入窗口 {head.windowStart} 至 {head.windowEnd} · 观察截至 {head.asOf}（洛杉矶日期）
      </p>
    </section>
  );
}

/* ---------------- overview: compact skill rows + cohort fold ---------------- */

// Compact one-line-per-skill summary for the overview. Expanding a row
// swaps in the existing full SkillCard. Expansion state is plain
// component state: it resets every time the overview is reopened and
// is never persisted.
function SkillAssetRow({ skill }: { skill: SkillStat }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="block w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left"
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="font-display text-base font-bold leading-snug">{skill.name}</span>
          <span className="tnum shrink-0 text-sm text-[var(--dim)]">连续 {skill.streakDays} 天</span>
        </span>
        <span className="tnum mt-1.5 block text-sm text-[var(--dim)]">
          转化率 {pct(skill.conversionRate)} ·{" "}
          {skill.lastInputDate ? `最近输入 ${skill.lastInputDate}` : "还没有输入记录"} ·{" "}
          <span className="text-[var(--accent)]">▸ 展开详情</span>
        </span>
      </button>
    );
  }
  return (
    <div>
      <SkillCard skill={skill} />
      <button
        type="button"
        aria-expanded={true}
        onClick={() => setOpen(false)}
        className="mt-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
      >
        ▾ 收起「{skill.name}」
      </button>
    </div>
  );
}

// The cohort (batch conversion) view demoted to an evidence-layer
// fold: the summary line carries the overall rate and the window;
// expanding swaps in the existing full CohortView. Like the skill
// rows, the fold resets to collapsed on every open.
function CohortFold({ data }: { data: Dashboard }) {
  const [open, setOpen] = useState(false);
  const all = data.totals.cohorts.all;
  const emptySkills = data.skills.filter((s) => s.cohorts.all.eligibleInputs === 0).length;
  const futureRows = data.inputs.filter((r) => r.date > data.today).length;
  return (
    <div>
      {!open ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setOpen(true)}
          className="block w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-left"
        >
          <span className="font-display text-base font-bold">输入批次转化率（依据层）</span>
          <span className="tnum mt-1 block text-sm text-[var(--dim)]">
            总转化率 {cohortPct(all.rate)} · 窗口 {all.windowStart} 至 {all.windowEnd} ·{" "}
            <span className="text-[var(--accent)]">▸ 展开明细</span>
          </span>
        </button>
      ) : (
        <div>
          <CohortView data={data} />
          <button
            type="button"
            aria-expanded={true}
            onClick={() => setOpen(false)}
            className="mt-2 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
          >
            ▾ 收起批次转化率
          </button>
        </div>
      )}
      {all.eligibleInputs === 0 ? (
        <StateNote kind="empty" text={EMPTY_COPY.cohort ?? ""} className="mt-3" />
      ) : (
        <PartialNote gaps={cohortPartialGaps({ totalInputs: data.inputs.length, eligibleAll: all.eligibleInputs, emptySkills, futureRows })} />
      )}
      <ProvenanceNote
        id="cohort"
        missingNow={joinMissing([
          all.eligibleInputs === 0 ? "全部时间窗口内没有有效输入，总转化率无法计算" : null,
          emptySkills > 0 ? `${emptySkills} 个技能在全部时间窗口内没有有效输入` : null,
          futureRows > 0 ? `${futureRows} 条输入日期在今天之后、被批次窗口排除` : null,
        ])}
      />
    </div>
  );
}

/* ---------------- ledger ---------------- */

function ConvertForm({
  row,
  onDone,
  onSaved,
}: {
  row: InputRow;
  onDone: () => void;
  // Success is reported to the ledger section, which stays mounted
  // when this form closes and the refetch re-filters the row away.
  onSaved: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [outputType, setOutputType] = useState<OutputType>("note");
  const [note, setNote] = useState("");
  // One idempotency key per confirm session: retries of this confirm
  // reuse it (same key + same payload = idempotent replay), and the
  // server arbitrates the first conversion atomically. The key is
  // dropped when the form closes, so a deliberate re-mark after an
  // unmark always presents a fresh key (a new generation).
  const requestIdRef = useRef<string | null>(null);
  const [notice, setNotice] = useState<MutationNotice | null>(null);
  const [failedVars, setFailedVars] = useState<ApiRequest<typeof api, "markConverted"> | null>(null);
  const mark = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "markConverted">) => api.markConverted(vars),
    onMutate: () => setNotice({ state: "saving", text: "正在保存这次转化…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        // A refused mark used to close over silence; now every
        // rejection is a visible failure and the draft stays put.
        if (res.status === "revoked") {
          const fresh = newRequestId();
          requestIdRef.current = fresh;
          setFailedVars({ ...vars, requestId: fresh });
          setNotice({ state: "error", text: "这条输入之前的转化已被撤销，这次标记没有生效。草稿还在；重试会用同一份内容、换一个新请求记为一次新的转化。" });
          return;
        }
        setFailedVars(vars);
        setNotice({
          state: "error",
          text: res.forbidden
            ? "保存失败：当前身份无权写入。草稿还在。"
            : res.status === "conflict"
              ? "保存失败：这次标记与同一次请求先前保存的内容不一致，已被拒绝，没有写入。草稿还在。"
              : res.status === "notFound"
                ? "保存失败：这条输入已经不在账本里了，没有写入。草稿还在。"
                : "保存失败，草稿还在。用同一请求重试不会重复计数。",
        });
        return;
      }
      setFailedVars(null);
      requestIdRef.current = null;
      onSaved(
        res.status === "alreadyConverted"
          ? `#${row.id} 此前已经记过产出了，没有重复计数。`
          : `已保存：#${row.id} 已标记为已转化。`,
      );
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      onDone();
    },
    onError: (_err, vars) => {
      setFailedVars(vars);
      setNotice({ state: "error", text: "保存失败，草稿还在。用同一请求重试不会重复计数。" });
    },
  });
  const submitMark = () => {
    if (!requestIdRef.current) requestIdRef.current = newRequestId();
    mark.mutate({
      id: row.id,
      requestId: requestIdRef.current,
      outputType,
      outputNote: note.trim() || undefined,
    });
  };
  const inputCls =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={`cv-type-${row.id}`} className="mb-1 block text-sm text-[var(--dim)]">产出类型</label>
          <select id={`cv-type-${row.id}`} aria-label="产出类型" className={inputCls} value={outputType} onChange={(e) => setOutputType(e.target.value as OutputType)}>
            {OUTPUT_TYPES.map((t) => (
              <option key={t} value={t}>{OUTPUT_LABEL[t]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`cv-note-${row.id}`} className="mb-1 block text-sm text-[var(--dim)]">产出说明（可选）</label>
          <input {...FIELDS.markConverted.outputNote} id={`cv-note-${row.id}`} aria-label="产出说明" type="text" className={inputCls} placeholder="例如：写成实验方案" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={mark.isPending}
          onClick={submitMark}
          className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
        >
          {mark.isPending ? "◐ 正在保存…" : "确认转化"}
        </button>
        <button type="button" onClick={onDone} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]">
          取消
        </button>
      </div>
      <MutationStatus
        notice={notice}
        onRetry={failedVars ? () => mark.mutate(failedVars) : undefined}
      />
    </div>
  );
}

function LedgerRow({
  row,
  today,
  onSaved,
}: {
  row: InputRow;
  today: string;
  onSaved: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [converting, setConverting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  // Saving / error live on the row; success goes to the ledger
  // section (onSaved) because a delete or a status filter can unmount
  // this row the moment the refetch lands. A rejection is NOT
  // invalidated away: the row, the confirm state and the retry stay.
  const [notice, setNotice] = useState<MutationNotice | null>(null);
  const [failedVars, setFailedVars] = useState<
    | { kind: "unmark"; vars: ApiRequest<typeof api, "unmarkConverted"> }
    | { kind: "delete"; vars: ApiRequest<typeof api, "deleteInput"> }
    | null
  >(null);
  const unmark = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "unmarkConverted">) => api.unmarkConverted(vars),
    onMutate: () => setNotice({ state: "saving", text: "正在撤销这次转化…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedVars({ kind: "unmark", vars });
        setNotice({ state: "error", text: "撤销失败：当前身份无权写入。这条还保持已转化。" });
        return;
      }
      setFailedVars(null);
      setNotice(null);
      onSaved(`已保存：#${row.id} 的转化已撤销，回到待转化。`);
      invalidate();
    },
    onError: (_err, vars) => {
      setFailedVars({ kind: "unmark", vars });
      setNotice({ state: "error", text: "撤销失败，这条还保持已转化。" });
    },
  });
  const del = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "deleteInput">) => api.deleteInput(vars),
    onMutate: () => setNotice({ state: "saving", text: "正在删除这条…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedVars({ kind: "delete", vars });
        setNotice({ state: "error", text: "删除失败：当前身份无权写入。这条还在账本里。" });
        return;
      }
      setFailedVars(null);
      setNotice(null);
      onSaved(`已删除：#${row.id}「${row.topic}」已从账本删除。`);
      invalidate();
    },
    onError: (_err, vars) => {
      setFailedVars({ kind: "delete", vars });
      setNotice({ state: "error", text: "删除失败，这条还在账本里。" });
    },
  });
  return (
    <article
      id={`ledger-row-${row.id}`}
      className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium leading-snug">{row.topic}</p>
        {row.converted ? (
          <span className="shrink-0 rounded-full border border-[var(--accent-2)] px-2 py-0.5 text-xs font-medium text-[var(--accent-2)]">
            ✓ 已转化
          </span>
        ) : row.attemptStartedAt ? (
          <span className="shrink-0 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-medium text-[var(--accent)]">
            ◐ 尝试中
          </span>
        ) : (
          <span className="shrink-0 rounded-full border border-[var(--border)] px-2 py-0.5 text-xs font-medium text-[var(--dim)]">
            ○ 待转化
          </span>
        )}
      </div>
      <p className="mt-1.5 text-sm text-[var(--dim)]">
        <span className="tnum">#{row.id}</span>
        {" · "}
        {formatDay(row.date, today)} · {SOURCE_LABEL[row.sourceType]}
        {row.skillName ? ` · ${row.skillName}` : " · 未关联技能"}
        {row.minutes == null
          ? " · 时长未知"
          : row.minutes === 0
            ? " · 时长 0 分（来源不明）"
            : ` · ${row.minutes} 分钟`}
        {!row.converted && row.attemptStartedAt
          ? ` · 尝试始于 ${laDayOf(row.attemptStartedAt)}`
          : ""}
      </p>
      {row.converted ? (
        <p className="mt-2 text-sm">
          <span className="text-[var(--dim)]">产出：</span>
          {row.outputType ? OUTPUT_LABEL[row.outputType] : "已转化"}
          {row.outputNote ? ` — ${row.outputNote}` : ""}
          {row.convertedAt ? (
            <span className="text-[var(--dim)]">（转化于 {laDayOf(row.convertedAt)}）</span>
          ) : null}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {row.converted ? (
          <button
            type="button"
            disabled={unmark.isPending}
            onClick={() => unmark.mutate({ id: row.id })}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)] disabled:opacity-50"
          >
            {unmark.isPending ? "◐ 正在撤销…" : "撤销转化"}
          </button>
        ) : (
          <button
            type="button"
            aria-expanded={converting}
            onClick={() => setConverting((v) => !v)}
            className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
          >
            标记已转化
          </button>
        )}
        {confirmDelete ? (
          <>
            <button
              type="button"
              disabled={del.isPending}
              onClick={() => del.mutate({ id: row.id })}
              className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-medium text-[var(--accent-2)] disabled:opacity-50"
            >
              {del.isPending ? "◐ 正在删除…" : "确认删除这条"}
            </button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
              不删
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--faint)]">
            删除
          </button>
        )}
      </div>
      {row.converted ? (
        <p className="mt-2 text-xs text-[var(--faint)]">
          撤销转化后这条回到待转化；之后重新标记会以新的转化时间重新计入，不会恢复旧的转化日。
        </p>
      ) : null}
      <MutationStatus
        notice={notice}
        onRetry={
          failedVars
            ? () =>
                failedVars.kind === "unmark"
                  ? unmark.mutate(failedVars.vars)
                  : del.mutate(failedVars.vars)
            : undefined
        }
      />
      {converting && !row.converted ? (
        <ConvertForm row={row} onDone={() => setConverting(false)} onSaved={onSaved} />
      ) : null}
    </article>
  );
}

function Ledger({ data }: { data: Dashboard }) {
  const [status, setStatus] = useState<"all" | "converted" | "pending">("all");
  const [skillFilter, setSkillFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  // Row successes land here: this section survives the refetch that
  // deletes or re-filters the row that was just written.
  const [savedNotice, setSavedNotice] = useState<MutationNotice | null>(null);
  const reportSaved = (text: string) => setSavedNotice({ state: "saved", text });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.inputs.filter((r) => {
      if (status === "converted" && !r.converted) return false;
      if (status === "pending" && r.converted) return false;
      if (skillFilter === "none" && r.skillId != null) return false;
      if (skillFilter !== "all" && skillFilter !== "none" && r.skillId !== Number(skillFilter)) return false;
      if (q && !r.topic.toLowerCase().includes(q) && !(r.outputNote ?? "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data.inputs, status, skillFilter, search]);

  const groups = useMemo(() => {
    const sorted = [...filtered].sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
    const out: Array<{ date: string; rows: InputRow[] }> = [];
    for (const row of sorted) {
      const lastGroup = out[out.length - 1];
      if (lastGroup && lastGroup.date === row.date) lastGroup.rows.push(row);
      else out.push({ date: row.date, rows: [row] });
    }
    return out;
  }, [filtered]);

  const selectCls =
    "rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]";

  const unknownMinutes = data.inputs.filter((r) => r.minutes == null).length;
  const zeroMinutes = data.inputs.filter((r) => r.minutes === 0).length;
  const unlinked = data.inputs.filter((r) => r.skillId == null).length;
  const futureRows = data.inputs.filter((r) => r.date > data.today).length;
  const bareConverted = data.inputs.filter((r) => r.converted && r.outputType == null).length;

  return (
    <div>
      <ProvenanceNote
        id="ledger"
        missingNow={joinMissing([
          data.inputs.length === 0 ? "账本还是空的" : null,
          unknownMinutes > 0 ? `${unknownMinutes} 条时长未知` : null,
          zeroMinutes > 0 ? `${zeroMinutes} 条时长 0 分钟（来源不明）` : null,
          unlinked > 0 ? `${unlinked} 条未关联技能` : null,
          futureRows > 0 ? `${futureRows} 条输入日期在今天之后` : null,
          bareConverted > 0 ? `${bareConverted} 条已转化但没有产出类型` : null,
        ])}
      />
      {savedNotice ? (
        <div className="sticky top-[68px] z-10 mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 pb-3">
          <MutationStatus notice={savedNotice} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="按转化状态筛选" className="flex overflow-hidden rounded-lg border border-[var(--border)]">
          {(
            [
              ["all", "全部"],
              ["pending", "○ 待转化"],
              ["converted", "✓ 已转化"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={status === key}
              onClick={() => setStatus(key)}
              className={`px-3 py-2 text-sm ${status === key ? "bg-[var(--surface-2)] font-semibold text-[var(--text)] underline decoration-2 underline-offset-4" : "text-[var(--dim)]"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <select aria-label="按技能筛选" className={selectCls} value={skillFilter} onChange={(e) => setSkillFilter(e.target.value)}>
          <option value="all">全部技能</option>
          {data.skills.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
          <option value="none">未关联技能</option>
        </select>
        <input
          aria-label="搜索主题"
          type="search"
          placeholder="搜索主题…"
          className={`${selectCls} min-w-[140px] flex-1`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {ledgerListState(data.inputs.length, filtered.length) ? (
        <div className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-6">
          <StateNote
            kind={ledgerListState(data.inputs.length, filtered.length)?.kind ?? "empty"}
            text={ledgerListState(data.inputs.length, filtered.length)?.text ?? ""}
          />
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.date} className="mt-5">
            <h3 className="text-sm font-medium text-[var(--dim)]">{formatDay(g.date, data.today)}</h3>
            <div className="mt-2 space-y-3">
              {g.rows.map((row) => (
                <LedgerRow key={row.id} row={row} today={data.today} onSaved={reportSaved} />
              ))}
            </div>
          </div>
        ))
      )}
      <p className="tnum mt-6 text-sm text-[var(--dim)]">
        当前筛选结果 {filtered.length} 条（账本共 {data.inputs.length} 条）
      </p>
    </div>
  );
}

/* ---------------- skills manager ---------------- */

function SkillManager({ data }: { data: Dashboard }) {
  const queryClient = useQueryClient();
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const [newName, setNewName] = useState("");
  const [newNote, setNewNote] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editNote, setEditNote] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [addNotice, setAddNotice] = useState<MutationNotice | null>(null);
  const [failedAdd, setFailedAdd] = useState<ApiRequest<typeof api, "addSkill"> | null>(null);
  // Update / delete saving+error show next to the list, and their
  // success lives here too: the editor closes and a deleted skill's
  // row unmounts on refetch, this section does not.
  const [updateNotice, setUpdateNotice] = useState<MutationNotice | null>(null);
  const [failedUpdate, setFailedUpdate] = useState<ApiRequest<typeof api, "updateSkill"> | null>(null);
  const [deleteNotice, setDeleteNotice] = useState<MutationNotice | null>(null);
  const [failedDelete, setFailedDelete] = useState<
    (ApiRequest<typeof api, "deleteSkill"> & { name: string }) | null
  >(null);

  const addSkill = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "addSkill">) => api.addSkill(vars),
    onMutate: () => setAddNotice({ state: "saving", text: "正在添加技能…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedAdd(vars);
        setAddNotice({ state: "error", text: "添加失败：当前身份无权写入。你填的内容还在。" });
        return;
      }
      setFailedAdd(null);
      setNewName("");
      setNewNote("");
      setAddNotice({ state: "saved", text: `已保存：技能「${res.name ?? vars.name}」已添加。` });
      invalidate();
    },
    onError: (_err, vars) => {
      setFailedAdd(vars);
      setAddNotice({ state: "error", text: "添加失败，你填的内容还在。" });
    },
  });
  const updateSkill = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "updateSkill">) => api.updateSkill(vars),
    onMutate: () => setUpdateNotice({ state: "saving", text: "正在保存技能修改…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedUpdate(vars);
        setUpdateNotice({ state: "error", text: "保存失败：当前身份无权写入。你改的内容还在编辑框里。" });
        return;
      }
      setFailedUpdate(null);
      setEditingId(null);
      setUpdateNotice({ state: "saved", text: `已保存：技能「${vars.name}」的修改已生效。` });
      invalidate();
    },
    onError: (_err, vars) => {
      setFailedUpdate(vars);
      setUpdateNotice({ state: "error", text: "保存失败，你改的内容还在编辑框里。" });
    },
  });
  const deleteSkill = useMutation({
    mutationFn: (vars: ApiRequest<typeof api, "deleteSkill"> & { name: string }) =>
      api.deleteSkill({ id: vars.id }),
    onMutate: () => setDeleteNotice({ state: "saving", text: "正在删除技能…" }),
    onSuccess: (res, vars) => {
      if (res.forbidden || !res.ok) {
        setFailedDelete(vars);
        setDeleteNotice({ state: "error", text: "删除失败：当前身份无权写入。这个技能还在。" });
        return;
      }
      setFailedDelete(null);
      setConfirmDeleteId(null);
      setDeleteNotice({ state: "saved", text: `已删除：技能「${vars.name}」已删除，它的账本记录保留为未关联技能。` });
      invalidate();
    },
    onError: (_err, vars) => {
      setFailedDelete(vars);
      setDeleteNotice({ state: "error", text: "删除失败，这个技能还在。" });
    },
  });

  const inputCls =
    "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

  return (
    <div>
      <form
        onSubmit={(ev: FormEvent) => {
          ev.preventDefault();
          if (!newName.trim()) {
            setFailedAdd(null);
            setAddNotice({ state: "error", text: "先写下技能名称。" });
            return;
          }
          addSkill.mutate({ name: newName.trim(), note: newNote.trim() || undefined });
        }}
        className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <h2 className="font-display text-lg font-bold">新增技能</h2>
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="ns-name" className="mb-1 block text-sm text-[var(--dim)]">技能名称</label>
            <input {...FIELDS.addSkill.name} id="ns-name" aria-label="技能名称" type="text" className={inputCls} placeholder="例如：英语口语" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
          <div>
            <label htmlFor="ns-note" className="mb-1 block text-sm text-[var(--dim)]">备注（可选）</label>
            <input {...FIELDS.addSkill.note} id="ns-note" aria-label="技能备注" type="text" className={inputCls} placeholder="在学什么、目标是什么" value={newNote} onChange={(e) => setNewNote(e.target.value)} />
          </div>
        </div>
        <button
          type="submit"
          disabled={addSkill.isPending || !newName.trim()}
          className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-2.5 text-base font-semibold text-[var(--on-accent)] disabled:opacity-50"
        >
          {addSkill.isPending ? "◐ 正在添加…" : "＋ 添加技能"}
        </button>
        <MutationStatus
          notice={addNotice}
          onRetry={failedAdd ? () => addSkill.mutate(failedAdd) : undefined}
        />
      </form>

      {data.skills.length > 0 ? (
        <ProvenanceNote
          id="skillManager"
          missingNow={joinMissing([
            data.skills.some((s) => s.inputCount === 0)
              ? `${data.skills.filter((s) => s.inputCount === 0).length} 个技能还没有输入记录`
              : null,
            data.totals.unknownMinutesCount > 0
              ? `账本共 ${data.totals.unknownMinutesCount} 条时长未知（未关联的也在内）`
              : null,
          ])}
        />
      ) : null}
      {updateNotice || deleteNotice ? (
        <div className="sticky top-[68px] z-10 mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 pb-3">
          <MutationStatus
            notice={updateNotice}
            onRetry={failedUpdate ? () => updateSkill.mutate(failedUpdate) : undefined}
          />
          <MutationStatus
            notice={deleteNotice}
            onRetry={failedDelete ? () => deleteSkill.mutate(failedDelete) : undefined}
          />
        </div>
      ) : null}
      {data.skills.length === 0 ? <StateNote kind="empty" text={EMPTY_COPY.skillManager ?? ""} className="mt-4" /> : null}
      <div className="mt-4 space-y-3">
        {data.skills.map((skill) => (
          <section key={skill.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
            {editingId === skill.id ? (
              <div>
                <div className="space-y-3">
                  <div>
                    <label htmlFor={`es-name-${skill.id}`} className="mb-1 block text-sm text-[var(--dim)]">技能名称</label>
                    <input {...FIELDS.updateSkill.name} id={`es-name-${skill.id}`} aria-label="编辑技能名称" type="text" className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} />
                  </div>
                  <div>
                    <label htmlFor={`es-note-${skill.id}`} className="mb-1 block text-sm text-[var(--dim)]">备注</label>
                    <input {...FIELDS.updateSkill.note} id={`es-note-${skill.id}`} aria-label="编辑技能备注" type="text" className={inputCls} value={editNote} onChange={(e) => setEditNote(e.target.value)} />
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={updateSkill.isPending || !editName.trim()}
                    onClick={() => updateSkill.mutate({ id: skill.id, name: editName.trim(), note: editNote.trim() || null })}
                    className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
                  >
                    {updateSkill.isPending ? "◐ 正在保存…" : "保存"}
                  </button>
                  <button type="button" onClick={() => setEditingId(null)} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]">
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold">{skill.name}</h3>
                  {skill.note ? <p className="mt-0.5 text-sm text-[var(--dim)]">{skill.note}</p> : null}
                  <p className="tnum mt-1 text-sm text-[var(--dim)]">
                    输入 {skill.inputCount} 条 · 产出 {skill.convertedCount} 个 · 已知时长 {formatMinutes(skill.totalMinutes)}
                    {skill.unknownMinutesCount > 0 ? ` · 时长未知 ${skill.unknownMinutesCount} 条` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setUpdateNotice(null);
                      setFailedUpdate(null);
                      setEditingId(skill.id);
                      setEditName(skill.name);
                      setEditNote(skill.note ?? "");
                    }}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
                  >
                    编辑
                  </button>
                  {confirmDeleteId === skill.id ? (
                    <>
                      <button
                        type="button"
                        disabled={deleteSkill.isPending}
                        onClick={() => deleteSkill.mutate({ id: skill.id, name: skill.name })}
                        className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-medium text-[var(--accent-2)] disabled:opacity-50"
                      >
                        {deleteSkill.isPending ? "◐ 正在删除…" : "确认删除"}
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
                        不删
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmDeleteId(skill.id)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--faint)]">
                      删除
                    </button>
                  )}
                </div>
              </div>
            )}
            {confirmDeleteId === skill.id ? (
              <p className="mt-2 text-xs text-[var(--dim)]">删除技能不会删账本记录，那些输入会变成「未关联技能」保留。</p>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  );
}

/* ---------------- app ---------------- */

type Tab = "overview" | "ledger" | "skills";

export function App() {
  const [tab, setTab] = useState<Tab>("overview");
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const data = dashboard.data;

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "overview", label: "总览" },
    { key: "ledger", label: "输入账本" },
    { key: "skills", label: "技能管理" },
  ];

  const loggedToday = data ? data.inputs.some((r) => r.date === data.today) : false;

  const phase = readPhase({
    isPending: dashboard.isPending,
    isError: dashboard.isError,
    hasData: data != null,
    forbidden: data?.forbidden === true,
  });

  // Owner-only data: a refused dashboard renders no learning data and
  // no write entry points at all — just the permission notice.
  if (phase === "forbidden") {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-3xl px-4 pb-10">
          <div className="py-16 text-center">
            <h1 className="font-display text-xl font-bold">{STATE_DESIGNS.forbidden.symbol} {STATE_DESIGNS.forbidden.label}：学习数据仅所有者可查看</h1>
            <p data-state="forbidden" className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
              {forbiddenCopy()}
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <nav aria-label="学习复利视图" className="sticky top-0 z-10 -mx-4 bg-[var(--bg)] px-4 pb-2 pt-3">
          <div role="tablist" className="flex gap-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`flex-1 rounded-lg px-3 py-2 text-sm ${tab === t.key ? "bg-[var(--surface-2)] font-semibold underline decoration-2 underline-offset-4" : "text-[var(--dim)]"}`}
              >
                {t.label}
                {t.key === "ledger" && data && data.totals.unconvertedCount > 0
                  ? ` · ○ ${data.totals.unconvertedCount}`
                  : ""}
              </button>
            ))}
          </div>
        </nav>

        {phase === "data" && data ? (
          <div className="mt-2 space-y-2">
            {dashboard.isError ? (
              <div className="rounded-[var(--radius)] border border-[var(--accent-2)] bg-[var(--surface)] p-4">
                <p data-state="error" role="status" className="text-sm leading-relaxed">{readErrorCopy(true)}</p>
                <button
                  type="button"
                  onClick={() => void dashboard.refetch()}
                  className="mt-3 min-h-[44px] rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-medium"
                >
                  ↻ 只读重试（重新读取）
                </button>
              </div>
            ) : dashboard.isFetching ? (
              <StateNote kind="loading" text={loadingCopy(true)} />
            ) : null}
            {readAtCopy(dashboard.dataUpdatedAt) ? (
              <StateNote kind="readAt" text={readAtCopy(dashboard.dataUpdatedAt) ?? ""} />
            ) : null}
          </div>
        ) : null}
        {phase === "loading" ? (
          <div className="py-16">
            <StateNote kind="loading" text={loadingCopy(false)} className="text-center" />
          </div>
        ) : phase === "errorNoData" || !data ? (
          <div className="py-16">
            <p data-state="error" role="status" className="mx-auto max-w-sm text-sm leading-relaxed text-[var(--dim)]">{readErrorCopy(false)}</p>
            <div className="text-center">
              <button
                type="button"
                onClick={() => void dashboard.refetch()}
                className="mt-4 min-h-[44px] rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-medium"
              >
                ↻ 只读重试（重新读取）
              </button>
            </div>
          </div>
        ) : tab === "overview" ? (
          <div>
            <section aria-label="复利总账" className="mt-2">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="tnum font-display text-6xl font-black leading-none">{data.totals.streakDays}</p>
                  <p className="mt-2 text-sm text-[var(--dim)]">当前连续学习天数（天）</p>
                </div>
                <p className="max-w-[180px] text-right text-sm leading-relaxed text-[var(--dim)]">
                  {data.totals.totalInputs === 0
                    ? "从第一笔输入开始滚。"
                    : loggedToday
                      ? "✓ 今天已记录，连续天数保住了。"
                      : "○ 今天还没记 — 记一笔，连续天数继续。"}
                </p>
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--border)] sm:grid-cols-4">
                {[
                  ["累计输入", `${data.totals.totalInputs} 条`],
                  ["累计转化产出", `${data.totals.totalConverted} 个`],
                  ["总转化率（全部批次）", pct(data.totals.conversionRate)],
                  ["已知投入时长", formatMinutes(data.totals.totalMinutes)],
                ].map(([label, value]) => (
                  <div key={label} className="bg-[var(--surface)] px-3 py-3">
                    <dt className="text-xs text-[var(--dim)]">{label}</dt>
                    <dd className="tnum mt-0.5 text-lg font-semibold">{value}</dd>
                  </div>
                ))}
              </dl>
              {data.totals.unknownMinutesCount > 0 ? (
                <p className="tnum mt-2 text-xs text-[var(--dim)]">
                  时长口径：已知合计 {formatMinutes(data.totals.totalMinutes)} · 另有 {data.totals.unknownMinutesCount} 条时长未知（未计入合计）
                </p>
              ) : null}
              {data.totals.totalInputs === 0 ? (
                <StateNote kind="empty" text={EMPTY_COPY.totals ?? ""} className="mt-3" />
              ) : (
                <PartialNote gaps={totalsPartialGaps({
                  totalInputs: data.totals.totalInputs,
                  unknownMinutes: data.totals.unknownMinutesCount,
                  zeroMinutes: data.inputs.filter((r) => r.minutes === 0).length,
                  unlinked: data.inputs.filter((r) => r.skillId == null).length,
                  futureRows: data.inputs.filter((r) => r.date > data.today).length,
                  bareConverted: data.inputs.filter((r) => r.converted && r.outputType == null).length,
                  emptySkills: data.skills.filter((sk) => sk.inputCount === 0).length,
                })} />
              )}
              <ProvenanceNote
                id="totals"
                missingNow={joinMissing([
                  data.totals.totalInputs === 0 ? "账本还是空的，转化率无从计算" : null,
                  data.totals.unknownMinutesCount > 0
                    ? `${data.totals.unknownMinutesCount} 条时长未知、未计入已知时长`
                    : null,
                  data.inputs.some((r) => r.minutes === 0)
                    ? `${data.inputs.filter((r) => r.minutes === 0).length} 条时长 0 分钟（来源不明）`
                    : null,
                  data.inputs.some((r) => r.date > data.today)
                    ? `${data.inputs.filter((r) => r.date > data.today).length} 条输入日期在今天之后（总账含、曲线与批次不含）`
                    : null,
                ])}
              />
              <div className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-base font-bold">视图一 · 发生时间累计曲线</h2>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  输入按输入日累计；产出按首次转化的洛杉矶日期累计。历史输入今天才转化，只抬升今天的产出，过去的日期不会被改写。
                </p>
                <div className="mt-2">
                  <CompoundChart series={data.series} />
                </div>
                <p className="mt-2 text-xs text-[var(--faint)]">
                  活跃学习日 {data.totals.activeDays} 天
                </p>
                <ProvenanceNote
                  id="curve"
                  missingNow={joinMissing([
                    data.series.length === 0 ? "还没有记录，曲线为空" : null,
                    data.inputs.some((r) => r.date > data.today)
                      ? `${data.inputs.filter((r) => r.date > data.today).length} 条未来日期输入不在曲线里`
                      : null,
                  ])}
                />
              </div>
            </section>

            <button
              type="button"
              onClick={() => setTab("ledger")}
              className="mt-5 w-full rounded-lg border border-[var(--accent)] px-4 py-3 text-base font-semibold text-[var(--accent)]"
            >
              ＋ 记一笔输入
            </button>

            <div className="mt-5">
              <ActionCard data={data} />
            </div>

            <section aria-label="技能资产" className="mt-6">
              <h2 className="font-display text-xl font-bold">技能资产</h2>
              {data.skills.length > 0 ? (
                <ProvenanceNote
                  id="skillRows"
                  missingNow={joinMissing([
                    data.skills.some((s) => s.inputCount === 0)
                      ? `${data.skills.filter((s) => s.inputCount === 0).length} 个技能还没有输入记录`
                      : null,
                    data.inputs.some((r) => r.skillId == null)
                      ? `${data.inputs.filter((r) => r.skillId == null).length} 条未关联技能的输入不在任何技能行里`
                      : null,
                  ])}
                />
              ) : null}
              <div className="mt-3 space-y-3">
                {data.skills.map((skill) => (
                  <SkillAssetRow key={skill.id} skill={skill} />
                ))}
              </div>
              {data.skills.length === 0 ? (
                <StateNote kind="empty" text={EMPTY_COPY.skillsOverview ?? ""} className="mt-3" />
              ) : null}
            </section>

            <div className="mt-5">
              <CohortFold data={data} />
            </div>
          </div>
        ) : tab === "ledger" ? (
          <div className="mt-2">
            <QuickAdd data={data} />
            <div className="mt-6">
              <Ledger data={data} />
            </div>
          </div>
        ) : (
          <div className="mt-2">
            <SkillManager data={data} />
          </div>
        )}
      </main>
    </div>
  );
}
