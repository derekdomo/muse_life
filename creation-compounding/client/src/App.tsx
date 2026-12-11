import { useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

// Input limits (maxLength / required) come from the actions' request
// schemas at build time, so the page and the server cannot disagree.
const FIELDS = actionFields<typeof Actions>();

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Project = Dashboard["projects"][number];
type EntryRow = Dashboard["entries"][number];
type WeekPoint = Dashboard["series"][number];
type StageKey = Project["stages"][number]["stage"];

const STAGE_ORDER: StageKey[] = [
  "idea",
  "first_version",
  "shipped",
  "first_user",
  "first_payment",
];

const STAGE_LABEL: Record<StageKey, string> = {
  idea: "构思",
  first_version: "已做出首版",
  shipped: "内部提交 / 上线",
  first_user: "首位实际使用",
  first_payment: "首笔付费",
};

const STAGE_HINT: Record<StageKey, string> = {
  idea: "想法成形，开始动手",
  first_version: "第一个能跑的版本做出来了",
  shipped: "代码提交或产品上线",
  first_user: "自己以外的人真的用过",
  first_payment: "收到第一笔真实付费",
};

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

function formatWeek(weekStart: string): string {
  const dt = parseKey(weekStart);
  return `${dt.getMonth() + 1}月${dt.getDate()}日当周`;
}

function isUrl(text: string): boolean {
  return /^https?:\/\/\S+$/.test(text.trim());
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

/* ---------------- L2.3 mutation states ---------------- */

// L2.3: every client mutation shows visible text states — saving
// (◐ …), saved (✓ …) and error (⚠ via the [role="alert"] rule in
// theme.css, plus fixed Chinese wording) — never colour alone. A
// failure (transport error OR business rejection: ok !== true,
// forbidden, duplicate, project_deleted) keeps the typed input and
// selection exactly as they were and offers a 「重试」 button that
// resubmits the exact failed variables captured in onMutate. Local
// state never claims saved before the server answers ok. Saved text
// lives in component state that the post-save refetch does not clear
// (stable keys); deletions, whose card unmounts on refetch, also go
// through the App-level banner below so the confirmation stays
// visible until dismissed.
function MutationStatusLine({
  pending,
  pendingText,
  saved,
  error,
  onRetry,
}: {
  pending: boolean;
  pendingText: string;
  saved: string | null;
  error: string | null;
  onRetry: (() => void) | null;
}) {
  if (pending) {
    return (
      <p role="status" className="mt-2 text-sm text-[var(--dim)]">
        {pendingText}
      </p>
    );
  }
  if (error) {
    return (
      <div role="alert" className="mt-2 text-sm text-[var(--accent-2)]">
        {error}
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="ml-2 rounded-md border border-[var(--accent-2)] px-2.5 py-1 text-xs font-medium text-[var(--accent-2)]"
          >
            重试
          </button>
        ) : null}
      </div>
    );
  }
  if (saved) {
    return (
      <p role="status" className="mt-2 text-sm text-[var(--accent)]">
        {saved}
      </p>
    );
  }
  return null;
}

// App-level saved banner for deletions: the deleted card unmounts when
// the dashboard refetches, so its local ✓ would vanish unseen. This
// module-level notice survives refetch and tab switches until the
// owner dismisses it.
let savedNotice: string | null = null;
const savedNoticeListeners = new Set<() => void>();
function announceSaved(text: string | null) {
  savedNotice = text;
  savedNoticeListeners.forEach((fn) => fn());
}
function useSavedNotice(): string | null {
  return useSyncExternalStore(
    (fn) => {
      savedNoticeListeners.add(fn);
      return () => savedNoticeListeners.delete(fn);
    },
    () => savedNotice,
  );
}

/* ---------------- L2.4 state designs ---------------- */

// L2.4: empty, loading, forbidden, partial, error and data-time
// (stale) each have their own symbol + Chinese label + specific
// wording — no shared vague prompt, never colour alone. The only
// read path in this app is the getDashboard query; every surface
// (week summary / week projects / this-week entries / chart /
// project cards + ruler / ledger / reconciliation / both forms)
// renders from that one payload, so read states are decided once
// here and surface empties are named per surface. There is no sync
// job and no pre-existing freshness threshold anywhere in the code,
// so data-time shows real timestamps only and invents no freshness
// verdict. Pure presentation: no formula, permission, save-state or
// schema change.
export type StateKind = "loading" | "empty" | "noMatch" | "forbidden" | "partial" | "error" | "dataTime";

export const STATE_MARKS: Record<StateKind, { symbol: string; label: string }> = {
  loading: { symbol: "◐", label: "正在读取" },
  empty: { symbol: "∅", label: "确实为空" },
  noMatch: { symbol: "⌕", label: "筛选无符合项" },
  forbidden: { symbol: "⊘", label: "无权限" },
  partial: { symbol: "◑", label: "部分数据" },
  error: { symbol: "⚠", label: "读取失败" },
  dataTime: { symbol: "◷", label: "数据时间" },
};

export type StateNotice = { kind: StateKind; symbol: string; label: string; title: string; detail: string };

export function stateNotice(kind: StateKind, title: string, detail: string): StateNotice {
  const mark = STATE_MARKS[kind];
  return { kind, symbol: mark.symbol, label: mark.label, title, detail };
}

// One decision for the single read path. Forbidden outranks
// everything (a refused payload must never render as empty or as a
// failure); pending with no payload is loading, never a fake empty;
// an error keeps any payload already on screen.
export type DashboardReadState = "loading" | "forbidden" | "errorNoData" | "errorWithData" | "ready";

export function dashboardReadState(q: {
  isPending: boolean;
  isError: boolean;
  hasData: boolean;
  forbidden: boolean;
}): DashboardReadState {
  if (q.forbidden) return "forbidden";
  if (!q.hasData) return q.isPending && !q.isError ? "loading" : "errorNoData";
  return q.isError ? "errorWithData" : "ready";
}

export function formatReadTime(ms: number): string {
  if (!ms) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

export function loadingNotice(refetching: boolean): StateNotice {
  return refetching
    ? stateNotice("loading", "正在重新读取创造账本", "项目、阶段标尺、推进账本与积累曲线重新读取中；下面先保留上一次读到的数据，读完自动换新。")
    : stateNotice("loading", "正在读取创造账本", "正在读项目、阶段标尺、推进账本与积累曲线。读取完成之前不显示数字，也不显示空态——现在还不知道账本里有什么。");
}

export function forbiddenNotice(): StateNotice {
  return stateNotice(
    "forbidden",
    "创造数据仅所有者可查看",
    "当前访问身份无权查看这个账本，也不能写入或删除任何记录。这不是空账本、也不是读取失败：数据是否存在、有多少，都不返回。",
  );
}

export function readErrorNotice(hasData: boolean, updatedAtMs: number): StateNotice {
  return hasData
    ? stateNotice(
        "error",
        "重新读取失败，下面的数据先保留",
        `下面仍是 ${formatReadTime(updatedAtMs)} 那次读到的项目、阶段与推进记录，一条也没有清掉；失败期间账本有没有变化，现在无从确认。点「只读重试」重新请求同一个只读接口，不写任何数据。`,
      )
    : stateNotice(
        "error",
        "创造账本没读出来",
        "项目、阶段标尺与推进记录这次都没有读到，所以不显示数字、也不冒充空账本。失败原因（网络还是服务端）页面不知道。点「只读重试」重新请求同一个只读接口，不写任何数据。",
      );
}

export function emptyProjectsNotice(where: "week" | "projects" | "form"): StateNotice {
  const next =
    where === "week"
      ? "去「项目」添加第一个自有产品 / 项目，账本从那里开始。"
      : where === "projects"
        ? "点上面的「＋ 新增项目」添加第一个 — 名称、当前阶段、下一里程碑都从它开始。"
        : "先在「项目」里添加一个自有产品 / 项目，再回来记它的推进。";
  return stateNotice("empty", "还没有任何项目", `账本读取成功，确实一个项目都没有，不是没读出来。${next}`);
}

export function emptyLedgerNotice(): StateNotice {
  return stateNotice(
    "empty",
    "账本还是空的",
    "读取成功，确实还没有任何推进记录。用上面的「记一条产出」记下第一个项目的第一次推进。",
  );
}

export function emptyThisWeekNotice(totalEntries: number): StateNotice {
  return stateNotice(
    "empty",
    "本周还没有记下产出",
    totalEntries > 0
      ? `读取成功：本周（周一至周日）确实是 0 条，账本里累计的 ${totalEntries} 条都在别的周。没推进还是忘了记，页面不知道。`
      : "读取成功：本周确实是 0 条，账本里也还没有任何推进记录。没推进还是忘了记，页面不知道。",
  );
}

export function noMatchLedgerNotice(projectName: string | null, totalEntries: number): StateNotice {
  return stateNotice(
    "noMatch",
    projectName ? `项目「${projectName}」没有推进记录` : "所选项目没有推进记录",
    `这是筛选结果，不是空账本：账本读取成功，全部共 ${totalEntries} 条，只是没有一条属于这个项目。点「看全部项目」清除筛选。`,
  );
}

// Chart: a truly empty ledger and an all-future ledger are different
// states — the second has records the week axis cannot draw yet.
export function chartStateNotice(seriesLength: number, totalEvents: number): StateNotice | null {
  if (seriesLength > 0) return null;
  if (totalEvents > 0) {
    return stateNotice(
      "partial",
      "有记录，但曲线还画不出来",
      `读取成功，账本里有 ${totalEvents} 项记录，只是日期全在本周之后的未来周，曲线窗口（到本周为止）里一个点都没有。这不是空账本；总数照常含这些记录，到了那一周曲线自然出现。`,
    );
  }
  return stateNotice("empty", "还没有记录。标下第一个阶段、或记第一条产出，积累曲线从这里开始。", "读取成功，确实还没有推进记录、也没有阶段标记可画。");
}

// Partial data: what exists renders as usual; each missing piece is
// named with the conclusion it blocks. Missing is never read as 0
// progress, and an unfilled plan is never passed off as a plan.
export function partialDataItems(input: {
  projectCount: number;
  totalEntries: number;
  totalStages: number;
  seriesLength: number;
  totalEvents: number;
  futureCount: number;
  orphanCount: number;
  projectsWithoutEntries: string[];
  projectsWithoutStages: string[];
  projectsWithoutMilestone: string[];
}): string[] {
  if (input.projectCount === 0) return [];
  const items: string[] = [];
  if (input.totalEntries === 0) {
    items.push("缺推进记录：一个项目都还没记过产出——无法判断本周是否推进、积累曲线也没有产出线可画；未记录不等于没推进。");
  } else if (input.projectsWithoutEntries.length > 0) {
    items.push(`这些项目还没有推进记录：${input.projectsWithoutEntries.map((n) => `「${n}」`).join("、")}——无法判断它们本周是否推进，未记录不等于 0 进展。`);
  }
  if (input.totalStages === 0) {
    items.push("缺阶段标记：五级标尺一格都还没标——阶段 0 / 5 只表示未标记，无法判断项目实际走到哪一步。");
  } else if (input.projectsWithoutStages.length > 0) {
    items.push(`这些项目还没有阶段标记：${input.projectsWithoutStages.map((n) => `「${n}」`).join("、")}——它们的阶段 0 / 5 只表示未标记，实际进度无法判断。`);
  }
  if (input.projectsWithoutMilestone.length > 0) {
    items.push(`下一里程碑未填：${input.projectsWithoutMilestone.map((n) => `「${n}」`).join("、")}——卡片上显示的是标尺派生值，不是你定的计划。`);
  }
  if (input.seriesLength === 0 && input.totalEvents > 0) {
    items.push("记录全在未来周：积累曲线暂时画不出来（见曲线处说明），总数仍含这些记录。");
  } else if (input.futureCount > 0) {
    items.push(`有 ${input.futureCount} 项记录日期在今天之后：计入总数，但本周之后的周不进曲线，曲线末端可能低于上方总数。`);
  }
  if (input.orphanCount > 0) {
    items.push(`有 ${input.orphanCount} 条推进记录的项目已不存在：账本里显示为「（已删除项目）」，仍计入总数，无法归到任何项目。`);
  }
  return items;
}

// Data time, not a freshness verdict: this app has no sync job and
// no pre-existing staleness threshold, so only real timestamps show.
export function dataTimeLine(updatedAtMs: number, today: string, lastEntryDate: string | null): string {
  const mark = STATE_MARKS.dataTime;
  return `${mark.symbol} ${mark.label}：本次读取于 ${formatReadTime(updatedAtMs)} · 服务端今天 ${today} · ${lastEntryDate ? `最近一条推进记录 ${lastEntryDate}` : "尚无推进记录"}。全部手动自记、没有同步任务，也没有既定的新旧阈值，所以只报真实时间、不判断新旧。`;
}

/* ---------------- L2.1 provenance notes ---------------- */

// L2.1: beside every conclusion, count, judgement, chart and status
// surface, an expandable 「来源、公式与缺失项」 note. Every formula
// below restates code that already exists in this artifact (the
// getDashboard derivations in server/src/actions.ts, or the named
// client rendering rule in this file) — including the awkward edges
// (skipped stages, future dates, duplicate rows still counted, the
// 520-week chart cap). This app holds no inference, estimate or
// score at all, and the specs say so instead of inventing one.
// 【原始记录】 is a value stored as entered; 【派生值】 is
// deterministic counting / judgement over stored rows; 【计划值】 is
// the owner's own written next milestone. Meaning is in these text
// labels, never in colour alone.
export type ProvenanceSpec = {
  kind: string;
  values: string;
  source: string;
  formula: string;
  missing: string;
};

const RAW_SOURCE =
  "全部来自本 app 数据库里所有者手动记下的三张表（项目、阶段日期、推进记录），服务端 getDashboard 一次全量读出（无条数上限、无外部账号/仓库/服务、无同步或刷新任务）；「今天」按 America/Los_Angeles 取，记录日期是填写时选的日历日期，服务端只校验 YYYY-MM-DD 格式。";
const NO_INFERENCE =
  "本 app 没有推断值、估算值或评分：没有模型、没有权重，工作时长只在备注里、永不折算进度；证据引用不抓取不核验，阶段标记不要求证据，真伪由记录者负责。";
const STAGE_POSITION_FORMULA =
  "当前阶段 x / 5 = 五级标尺（构思 → 已做出首版 → 内部提交 / 上线 → 首位实际使用 → 首笔付费）里第一个未标记阶段的位置（0–5），不是已标记个数：跳着标记（只标了后面的阶段）时，数字仍停在第一个空缺，下一阶段也是那个空缺。";

export const PROVENANCE_SPECS: Record<string, ProvenanceSpec> = {
  weekSummary: {
    kind: "派生值",
    values: `【派生值】本周大数字、旁边的推进判定句、四格汇总与页签上的「+N」；【原始记录】底下的推进记录与阶段日期行。${NO_INFERENCE}`,
    source: `${RAW_SOURCE}本周窗口 = 本周一至周日（含两端）。`,
    formula:
      "本周新增 = 日期落在本周一至周日内的推进记录条数（页签「+N」是同一个数，只在本周大于 0 时显示；阶段标记不进这个数）。判定句：累计事件为 0 显示「从第一个里程碑开始滚」，否则本周大于 0 为「✓ 本周已经推进了」、等于 0 为「○ 本周还没记产出」。累计里程碑 + 产出 = 推进记录行数 + 阶段日期行数；已达成阶段 = 阶段日期行数；推进记录 = 记录行数；有记录的周 = 积累曲线里当周新增大于 0 的周数（曲线窗口见曲线自己的说明）。",
    missing:
      "没记下的产出就是没有，不补、不估。未来日期的记录照样计入总数（落在周一至周日内也计入本周），但本周之后的周不进曲线，所以「有记录的周」可能少于实际有记录的周；重复行在手动清理前仍计入每一个总数（见重复记录对账）。",
  },
  weekProject: {
    kind: "派生值＋计划值",
    values:
      "【原始记录】项目名；【计划值】自己填写的下一里程碑；【派生值】本周条数徽章、未填里程碑时顶替显示的下一阶段、当前阶段 x / 5。",
    source: `${RAW_SOURCE}本卡只数这一个项目的行。`,
    formula: `本周 +N = 该项目日期在本周一至周日内的推进记录条数，为 0 显示「○ 本周暂无产出」。${STAGE_POSITION_FORMULA}下一里程碑优先显示填写的计划值；没填才显示下一阶段名，五级全标则显示「五个阶段已全部达成」。`,
    missing:
      "下一里程碑没填时显示的是标尺派生值、不是你定的计划（值后标了【派生值】）；本周为 0 只说明本周没记下记录，不区分没推进与忘了记。",
  },
  thisWeekEntries: {
    kind: "原始记录＋派生值",
    values:
      "【原始记录】每条的产出描述、日期、证据与备注（原样显示）；【派生值】「本周共 N 条」的条数、日期旁的星期与「今天」标记。",
    source: `${RAW_SOURCE}本节只取日期在本周一至周日内的推进记录。`,
    formula:
      "按记录编号从大到小排（写入顺序新 → 旧，不是按记录日期排序），这里最多列最近写入的 5 条；「最近」指写入次序，补记的旧日期记录会排在前面。证据整串是无空格的 http(s):// 链接才做成可点链接，否则按纯文本显示。",
    missing:
      "本周超过 5 条时其余条数会写明、要去推进账本看全；备注可选，没填就不显示；证据不抓取不核验，链接打不打得开页面不知道（未知）。",
  },
  chart: {
    kind: "派生值",
    values: `【派生值】两条累计线、当周 +N、纵轴刻度与图例条数；【原始记录】底下的推进记录日期与阶段日期。${NO_INFERENCE}`,
    source: `${RAW_SOURCE}曲线窗口 = 最早一个事件所在周到本周，逐周一点，最多 520 周。`,
    formula:
      "事件按其记录日期所在的周一分桶，两条线各数各的、分别累计：实线 = 推进记录条数，虚线 = 阶段日期行数；+N 是当周新增，只在新增大于 0 的周标注。纵轴从 0 到两线累计的最大值（中线刻度四舍五入），横轴按周序等距、首尾标那周的周一日期。撤销阶段标记会删掉那一行，虚线随之回落；删推进记录同理回落。同一周内哪天发生不区分。",
    missing:
      "没有新增的周两条线都走平，不补数据。本周之后的未来周不画（但总数含未来日期的记录，所以曲线末端可能低于上方总数）；全部事件都在未来周时曲线为空、会单独显示「部分数据」说明（有记录但画不出来），不冒充空账本。最早事件距今超过 520 周时只画从最早起的 520 周，可能到不了本周。重复行清理前照样进曲线。",
  },
  projectCard: {
    kind: "原始记录＋计划值＋派生值",
    values:
      "【原始记录】项目名与备注；【计划值】自己填写的下一里程碑；【派生值】阶段徽章、标尺摘要行、推进记录条数、本周条数、最近一条日期，未填里程碑时顶替的下一阶段也是派生值。",
    source: `${RAW_SOURCE}本卡只数这一个项目的行；项目按创建编号从小到大排。`,
    formula: `${STAGE_POSITION_FORMULA}推进记录条数 = 该项目全部记录行（含未来日期与重复行）；本周 +N 只数日期在本周一至周日内的；「最近一条」是该项目记录的最大日期，不是最近写入的那条。下一里程碑优先显示计划值，没填则显示下一阶段名，五级全标显示「五个阶段已走完」。`,
    missing:
      "备注与下一里程碑都可选，没填就不显示或按标尺顶替（值后标了值别）；没有记录时不显示「最近一条」；项目名不查重复，同名项目可以并存、靠编号区分。",
  },
  stageRuler: {
    kind: "原始记录＋派生值",
    values:
      "【原始记录】每级标下的达成日期（自报，不要求证据）；【派生值】✓ 已达成 / ○ 未达成；阶段名与灰色提示是写死的五级定义，不是数据。",
    source: RAW_SOURCE,
    formula:
      "某级有日期行就是「✓ 已达成」并显示该日期，没有就是「○ 未达成」加定义提示。每级独立、顺序不强制，可以跳着标；改日期只改这一级（若该级存有重复行，改的是最早写入的一行，而页面显示的是最晚写入一行的日期）；撤销只删一行，重复行要逐次撤销。标记或撤销不产生推进记录，只动曲线的虚线。",
    missing:
      "未标记一律按未达成显示，不区分没做到与忘了标；日期可以填未来，服务端只校验格式、不校验是否合理；阶段达成没有证据字段，页面无从核验（未知）。",
  },
  ledger: {
    kind: "原始记录＋派生值",
    values:
      "【原始记录】每条的产出描述、日期、证据、备注与所属项目名；【派生值】「共 N 条」、日期分组标题、星期与「今天」标记。",
    source: `${RAW_SOURCE}账本是全部推进记录，筛选只在页面内按项目编号过滤。`,
    formula:
      "共 N 条 = 当前筛选后的条数。排序按记录编号从大到小（写入顺序新 → 旧，不是按记录日期排序），相邻同日期的合并成一组，所以补记会让同一天出现多组、旧日期也可能排在新日期前面。「今天」= 记录日期等于服务端的今天（America/Los_Angeles）。证据整串是无空格的 http(s):// 链接才做成可点链接，否则纯文本。",
    missing:
      "备注可选；证据不抓取不核验。正常删项目会连记录一起删，若库里仍有无主记录，项目名显示「（已删除项目）」。没记下的产出不在账本里，页面无从知道（未知）。",
  },
  reconciliation: {
    kind: "派生值",
    values:
      "【派生值】重复组数、每组 ×N 与记录编号；【原始记录】组里列出的项目名、日期、产出描述、证据与阶段日期。",
    source: RAW_SOURCE,
    formula:
      "产出的身份 = 项目 + 日期 + 产出描述 + 证据（备注不算在内），阶段的身份 = 项目 + 阶段；同一身份存有不止一行就成一组，×N 是行数，# 是记录编号。现在的保存路径原子防重、不会再写出同身份的新行；这里列的是库里现存的重复行。匹配是保存时去首尾空格后的精确相同，描述或证据差一个字就不算重复。",
    missing:
      "重复行不自动删除或合并，清理前仍计入所有总数、本周条数与曲线；哪一行该留页面不知道（未知），由你逐条删或逐次撤销。",
  },
  addProgress: {
    kind: "原始记录（写入规则）",
    values:
      "填进去的项目、日期、产出描述、证据、备注都是【原始记录】；「已经记过一次」的重复拒绝是【派生值】判定。",
    source: "全部手动填写，没有外部来源；日期默认填服务端的今天（America/Los_Angeles），可改。",
    formula:
      "证据必填，没有证据存不进去。同一项目 + 同一日期 + 相同产出描述 + 相同证据（去首尾空格后精确相同，备注不算）判为重复、拒绝再记，同一成果只累计一次；差一个字就是另一条。备注里的投入时长永不折算成进度或分数。日期只校验 YYYY-MM-DD 格式，可以补记过去，也可以填未来（未来日期照样计入总数）。",
    missing: "证据真伪不核验、链接不抓取；不填备注没有影响，备注不参与任何统计。",
  },
  addProject: {
    kind: "原始记录＋计划值",
    values: "【原始记录】项目名与备注；【计划值】下一里程碑。",
    source: "全部手动填写，没有外部来源，也不从任何仓库或账号导入项目。",
    formula:
      "新项目的阶段标尺全空（阶段 0 / 5），不会自动标「构思」；项目名不查重复，同名可以并存、靠编号区分；各项目标尺各记各的，互不折算、没有跨项目评分。",
    missing: "备注与下一里程碑都可选；里程碑没填时，卡片上按阶段标尺显示下一阶段并标【派生值】。",
  },
  forbidden: {
    kind: "权限状态",
    values: "【派生值】无权查看这一判定本身；本页不含任何原始记录。",
    source:
      "服务端 getDashboard 的所有者门：访问身份不是所有者（含未登录）时直接返回空总览加无权标记，根本不读数据库。",
    formula: "是所有者才返回数据；不是就整页换成本提示。没有访客、只读或分享例外，写入与删除接口用同一道门。",
    missing: "数据是否存在、有多少，一概不返回（对当前身份未知）；页面也不显示身份细节。",
  },
  loadError: {
    kind: "加载状态",
    values: "【派生值】读取失败这一状态；一次都没读到时不显示任何记录或数字，重新读取失败时保留上一次读到的数据并标明它的读取时间。",
    source: "只读接口 getDashboard 的请求结果：请求出错、或没有返回数据。",
    formula:
      "服务端内部失败只抛一个固定类别，页面只显示固定的「加载失败」，不显示上游错误原文；「重试」是重新请求同一个只读接口，不写任何数据。一次都没读到时整页换成失败提示；已有数据时保留它、标明上次读取时间，不拿旧数据冒充新数据。",
    missing: "失败原因（网络还是服务端）页面不知道（未知）；失败期间数据是否变化也无从确认。",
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
        {provenanceLines(spec, missingNow).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

/* ---------------- accumulation chart ---------------- */

function AccumulationChart({ series, totalEvents }: { series: WeekPoint[]; totalEvents: number }) {
  const W = 660;
  const H = 230;
  const padL = 36;
  const padR = 12;
  const padT = 16;
  const padB = 24;
  const chartState = chartStateNotice(series.length, totalEvents);
  if (chartState) {
    return <StateNoticeBlock notice={chartState} />;
  }
  // Two fact lines on one week axis, distinguished by line style AND
  // marker shape AND legend text — never by color alone (色弱合规):
  // 成果记录 = solid line + filled circles (Okabe-Ito sky blue);
  // 阶段里程碑 = dashed line + hollow squares (Okabe-Ito orange).
  const maxY = Math.max(
    1,
    ...series.map((p) => Math.max(p.cumulativeEntries, p.cumulativeStages)),
  );
  const n = series.length;
  const x = (i: number) =>
    n === 1 ? padL + (W - padL - padR) / 2 : padL + (i * (W - padL - padR)) / (n - 1);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / maxY);
  const linePath = (pick: (p: WeekPoint) => number) =>
    series
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(pick(p)).toFixed(1)}`)
      .join(" ");
  const last = series[n - 1];
  const gridVals = [0, Math.round(maxY / 2), maxY];
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`积累曲线（双线）：累计成果记录（实线）${last?.cumulativeEntries ?? 0} 条；已标记的阶段里程碑（虚线）${last?.cumulativeStages ?? 0} 个`}
      >
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--faint)" className="tnum">
              {v}
            </text>
          </g>
        ))}
        <path
          d={linePath((p) => p.cumulativeStages)}
          fill="none"
          stroke="var(--accent-2)"
          strokeWidth="2.5"
          strokeDasharray="7 5"
        />
        <path d={linePath((p) => p.cumulativeEntries)} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
        {series.map((p, i) =>
          p.newEntries > 0 ? (
            <g key={`e-${p.weekStart}`}>
              <circle cx={x(i)} cy={y(p.cumulativeEntries)} r="4" fill="var(--accent)" />
              <text
                x={x(i)}
                y={y(p.cumulativeEntries) - 10}
                textAnchor="middle"
                fontSize="11"
                fill="var(--dim)"
                className="tnum"
              >
                +{p.newEntries}
              </text>
            </g>
          ) : null,
        )}
        {series.map((p, i) =>
          p.newStages > 0 ? (
            <g key={`s-${p.weekStart}`}>
              <rect
                x={x(i) - 4}
                y={y(p.cumulativeStages) - 4}
                width="8"
                height="8"
                fill="var(--surface)"
                stroke="var(--accent-2)"
                strokeWidth="2"
              />
              <text
                x={x(i)}
                y={y(p.cumulativeStages) + 20}
                textAnchor="middle"
                fontSize="11"
                fill="var(--dim)"
                className="tnum"
              >
                +{p.newStages}
              </text>
            </g>
          ) : null,
        )}
        <text x={padL} y={H - 6} fontSize="11" fill="var(--faint)">
          {series[0]?.weekStart ?? ""}
        </text>
        <text x={W - padR} y={H - 6} fontSize="11" fill="var(--faint)" textAnchor="end">
          {last?.weekStart ?? ""}
        </text>
      </svg>
      <div className="mt-1 space-y-1.5 text-sm text-[var(--dim)]">
        <p>
          <span
            aria-hidden="true"
            className="mr-1.5 inline-block h-0 w-6 border-t-[3px] border-solid align-middle"
            style={{ borderColor: "var(--accent)" }}
          />
          <span className="tnum">累计成果记录（实线 · 圆点）{last?.cumulativeEntries ?? 0} 条</span>
          — 账本里逐条记下的可验证产出，+N 是当周新增条数。
        </p>
        <p>
          <span
            aria-hidden="true"
            className="mr-1.5 inline-block h-0 w-6 border-t-[3px] border-dashed align-middle"
            style={{ borderColor: "var(--accent-2)" }}
          />
          <span className="tnum">已标记的阶段里程碑（虚线 · 方点）{last?.cumulativeStages ?? 0} 个</span>
          — 各项目阶段标尺上已标达成的阶段日期，+N 是当周新标记数；撤销阶段标记只回落这条线。
        </p>
        <p>
          两条线各数各的：一条阶段标记只是项目推进的记号，不等于真实用户或收入增长；没有新增的周两条线都走平，不补数据。
        </p>
      </div>
    </div>
  );
}

/* ---------------- L2.4 state notice block ---------------- */

// One block, six distinct designs: the symbol + label come from
// STATE_MARKS, the wording is specific to the surface, and colour
// only supports the text. Retry/clear controls passed as children
// keep the 44px floor from theme.css.
function StateNoticeBlock({
  notice,
  children,
}: {
  notice: StateNotice;
  children?: ReactNode;
}) {
  const warn = notice.kind === "error" || notice.kind === "partial";
  return (
    <div
      data-state={notice.kind}
      role={notice.kind === "loading" ? "status" : undefined}
      aria-busy={notice.kind === "loading" ? true : undefined}
      className={`rounded-[var(--radius)] border bg-[var(--surface)] p-4 ${warn ? "border-[var(--accent-2)]" : "border-[var(--border)]"}`}
    >
      <p className="text-xs font-semibold text-[var(--dim)]">
        {notice.symbol} {notice.label}
      </p>
      <p className="mt-1 text-sm font-medium leading-relaxed">{notice.title}</p>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{notice.detail}</p>
      {children}
    </div>
  );
}

/* ---------------- stage ruler ---------------- */

function StageRuler({ project, today }: { project: Project; today: string }) {
  const queryClient = useQueryClient();
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const [marking, setMarking] = useState<StageKey | null>(null);
  const [markDate, setMarkDate] = useState(today);
  const [confirmClear, setConfirmClear] = useState<StageKey | null>(null);

  const [setSaved, setSetSaved] = useState<string | null>(null);
  const [setErr, setSetErr] = useState<string | null>(null);
  const setAttempt = useRef<Parameters<typeof api.setStage>[0] | null>(null);
  const setStage = useMutation({
    mutationFn: (vars: Parameters<typeof api.setStage>[0]) => api.setStage(vars),
    onMutate: (vars) => {
      setAttempt.current = vars;
      setSetSaved(null);
      setSetErr(null);
    },
    onSuccess: (res, vars) => {
      if (!res.forbidden && res.ok) {
        setMarking(null);
        setSetSaved(`✓ 已保存：「${STAGE_LABEL[vars.stage]}」标记为 ${vars.date} 达成。`);
      } else {
        // Business rejection is a failure; the chosen date stays put.
        setSetErr(res.forbidden ? "当前身份无权记录：创造数据仅所有者可写。" : "保存失败：阶段记录没有变动，填写的日期已保留。");
      }
      invalidate();
    },
    onError: () => setSetErr("保存失败：阶段记录没有变动，填写的日期已保留。"),
  });
  const [clearSaved, setClearSaved] = useState<string | null>(null);
  const [clearErr, setClearErr] = useState<string | null>(null);
  const clearAttempt = useRef<Parameters<typeof api.clearStage>[0] | null>(null);
  const clearStage = useMutation({
    mutationFn: (vars: Parameters<typeof api.clearStage>[0]) => api.clearStage(vars),
    onMutate: (vars) => {
      clearAttempt.current = vars;
      setClearSaved(null);
      setClearErr(null);
    },
    onSuccess: (res, vars) => {
      if (!res.forbidden && res.ok) {
        setConfirmClear(null);
        setClearSaved(`✓ 已保存：已撤销「${STAGE_LABEL[vars.stage]}」的达成标记。`);
      } else {
        setClearErr(res.forbidden ? "当前身份无权记录：创造数据仅所有者可写。" : "撤销失败：阶段记录没有变动。");
      }
      invalidate();
    },
    onError: () => setClearErr("撤销失败：阶段记录没有变动。"),
  });
  const setRetryVars = setAttempt.current;
  const clearRetryVars = clearAttempt.current;

  const dateByStage = new Map(project.stages.map((s) => [s.stage, s.date]));
  const unmarked = STAGE_ORDER.filter((s) => !dateByStage.has(s));
  const duplicateStageRows = project.stages.length - dateByStage.size;

  return (
    <div>
      <ol className="space-y-0">
        {STAGE_ORDER.map((stage, idx) => {
          const date = dateByStage.get(stage);
          const reached = date != null;
          return (
            <li key={stage} className="relative flex gap-3 pb-3 last:pb-0">
              {idx < STAGE_ORDER.length - 1 ? (
                <span
                  aria-hidden="true"
                  className="absolute left-[13px] top-7 h-[calc(100%-20px)] w-px bg-[var(--border)]"
                />
              ) : null}
              <span
                aria-hidden="true"
                className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                  reached
                    ? "border-[var(--accent)] bg-[var(--surface-2)] text-[var(--accent)]"
                    : "border-[var(--border)] text-[var(--faint)]"
                }`}
              >
                {reached ? "✓" : idx + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className={`text-sm font-medium ${reached ? "" : "text-[var(--dim)]"}`}>
                    {idx + 1}. {STAGE_LABEL[stage]}
                    <span className="ml-2 text-xs font-normal text-[var(--faint)]">
                      {reached ? `✓ 已达成 · ${date}` : "○ 未达成"}
                    </span>
                  </p>
                  <div className="flex shrink-0 gap-1.5">
                    {reached ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setMarking(marking === stage ? null : stage);
                            setMarkDate(date);
                            setConfirmClear(null);
                          }}
                          className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]"
                        >
                          改日期
                        </button>
                        {confirmClear === stage ? (
                          <>
                            <button
                              type="button"
                              disabled={clearStage.isPending}
                              onClick={() => clearStage.mutate({ projectId: project.id, stage })}
                              className="rounded-md border border-[var(--accent-2)] px-2 py-1 text-xs font-medium text-[var(--accent-2)] disabled:opacity-50"
                            >
                              确认撤销
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmClear(null)}
                              className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]"
                            >
                              不撤销
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmClear(stage)}
                            className="rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--faint)]"
                          >
                            撤销
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMarking(marking === stage ? null : stage);
                          setMarkDate(today);
                          setConfirmClear(null);
                        }}
                        className="rounded-md border border-[var(--accent)] px-2 py-1 text-xs font-medium text-[var(--accent)]"
                      >
                        标记达成
                      </button>
                    )}
                  </div>
                </div>
                {!reached ? (
                  <p className="mt-0.5 text-xs text-[var(--faint)]">{STAGE_HINT[stage]}</p>
                ) : null}
                {marking === stage ? (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <div>
                      <label htmlFor={`stage-date-${project.id}-${stage}`} className="mb-1 block text-xs text-[var(--dim)]">
                        达成日期
                      </label>
                      <input
                        {...FIELDS.setStage.date}
                        id={`stage-date-${project.id}-${stage}`}
                        aria-label={`「${STAGE_LABEL[stage]}」达成日期`}
                        type="date"
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]"
                        value={markDate}
                        onChange={(e) => setMarkDate(e.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={setStage.isPending}
                      onClick={() => setStage.mutate({ projectId: project.id, stage, date: markDate || today })}
                      className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
                    >
                      {reached ? "保存日期" : "确认达成"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setMarking(null)}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--dim)]"
                    >
                      取消
                    </button>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <MutationStatusLine
        pending={setStage.isPending}
        pendingText="◐ 正在保存阶段标记…"
        saved={setSaved}
        error={setErr}
        onRetry={setRetryVars ? () => setStage.mutate(setRetryVars) : null}
      />
      <MutationStatusLine
        pending={clearStage.isPending}
        pendingText="◐ 正在撤销阶段标记…"
        saved={clearSaved}
        error={clearErr}
        onRetry={clearRetryVars ? () => clearStage.mutate(clearRetryVars) : null}
      />
      <ProvenanceNote
        id="stageRuler"
        missingNow={
          [
            unmarked.length > 0
              ? `未标记：${unmarked.map((s) => STAGE_LABEL[s]).join("、")}（没做到还是忘了标，页面不知道）`
              : null,
            duplicateStageRows > 0 ? `这个项目存有 ${duplicateStageRows} 行重复阶段日期，仍计入阶段总数` : null,
          ]
            .filter(Boolean)
            .join("；") || "无（五级都标了日期）"
        }
      />
    </div>
  );
}

/* ---------------- project card ---------------- */

function ProjectCard({
  project,
  today,
  onAddProgress,
}: {
  project: Project;
  today: string;
  onAddProgress: (projectId: number) => void;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(project.name);
  const [editNote, setEditNote] = useState(project.note ?? "");
  const [editNext, setEditNext] = useState(project.nextMilestone ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSaved, setDeleteSaved] = useState<string | null>(null);
  const [updateSaved, setUpdateSaved] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  // Stage ruler is collapsed by default; the fold state is local only,
  // so every fresh open of the page/tab starts collapsed.
  const [rulerOpen, setRulerOpen] = useState(false);

  const updateAttempt = useRef<Parameters<typeof api.updateProject>[0] | null>(null);
  const update = useMutation({
    mutationFn: (vars: Parameters<typeof api.updateProject>[0]) => api.updateProject(vars),
    onMutate: (vars) => {
      updateAttempt.current = vars;
      setUpdateSaved(null);
      setUpdateError(null);
    },
    onSuccess: (res) => {
      if (!res.forbidden && res.ok) {
        setEditing(false);
        setUpdateSaved("✓ 已保存：项目修改已记下。");
      } else {
        // Rejection: the edit form stays open with every field intact.
        setUpdateError(res.forbidden ? "当前身份无权记录：创造数据仅所有者可写。" : "保存失败：填写内容已保留。");
      }
      invalidate();
    },
    // L0.5: fixed category only — upstream error text is never shown.
    onError: () => setUpdateError("保存失败：填写内容已保留。"),
  });
  const deleteAttempt = useRef<Parameters<typeof api.deleteProject>[0] | null>(null);
  const del = useMutation({
    mutationFn: (vars: Parameters<typeof api.deleteProject>[0]) => api.deleteProject(vars),
    onMutate: (vars) => {
      deleteAttempt.current = vars;
      setDeleteSaved(null);
      setDeleteError(null);
    },
    onSuccess: (res) => {
      if (res.ok && !res.forbidden) {
        setDeleteSaved("✓ 已删除这个项目。");
        // The card unmounts on refetch; the banner keeps the ✓ visible.
        announceSaved(`✓ 已删除项目「${project.name}」及其阶段日期与推进记录。`);
      } else {
        // The delete is atomic server-side: a refusal means NOTHING was
        // deleted. Say so plainly and keep the card (and its records)
        // on screen so the owner can retry from the same state.
        setDeleteError("删除失败：项目、阶段日期与推进记录都还完整保留，一条也没有删掉。");
      }
      invalidate();
    },
    onError: () => setDeleteError("删除失败：项目、阶段日期与推进记录都还完整保留，一条也没有删掉。"),
  });
  const updateRetryVars = updateAttempt.current;
  const deleteRetryVars = deleteAttempt.current;

  const allDone = project.nextStage == null;
  // The card's single statement of the next milestone lives in the
  // header below; the ruler summary line only carries stage position.
  const rulerSummary = allDone
    ? `阶段 ${STAGE_ORDER.length} / ${STAGE_ORDER.length} · ✓ 五个阶段全部达成`
    : `阶段 ${project.currentStageIndex} / ${STAGE_ORDER.length} · 下一阶段：${STAGE_LABEL[project.nextStage as StageKey]}`;

  return (
    <section className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-lg font-bold leading-snug">{project.name}</h3>
          {project.note ? <p className="mt-0.5 text-sm text-[var(--dim)]">{project.note}</p> : null}
        </div>
        <span
          className={`tnum shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${
            allDone
              ? "border-[var(--accent-2)] text-[var(--accent-2)]"
              : "border-[var(--border)] text-[var(--dim)]"
          }`}
        >
          {allDone ? "✓ 阶段 5 / 5" : `阶段 ${project.currentStageIndex} / ${STAGE_ORDER.length}`}
        </span>
      </div>

      <p className="mt-2 text-sm">
        <span className="text-[var(--dim)]">下一里程碑：</span>
        {project.nextMilestone ??
          (allDone ? "五个阶段已走完 — 下一步由你定义" : STAGE_LABEL[project.nextStage as StageKey])}
        <span className="ml-1.5 text-xs text-[var(--faint)]">
          {project.nextMilestone ? "【计划值】" : "【派生值】"}
        </span>
      </p>
      <p className="tnum mt-1 text-sm text-[var(--dim)]">
        推进记录 {project.entryCount} 条
        {project.thisWeekCount > 0 ? ` · 本周 +${project.thisWeekCount}` : " · 本周暂无"}
        {project.lastEntryDate ? ` · 最近一条 ${project.lastEntryDate}` : ""}
      </p>

      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <button
          type="button"
          aria-expanded={rulerOpen}
          aria-label={`${rulerOpen ? "收起" : "展开"}阶段标尺：${rulerSummary}`}
          onClick={() => setRulerOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 text-left"
        >
          <span className="tnum text-sm">{rulerSummary}</span>
          <span aria-hidden="true" className="shrink-0 text-sm text-[var(--dim)]">
            {rulerOpen ? "▾ 收起" : "▸ 展开"}
          </span>
        </button>
        {rulerOpen ? (
          <div className="mt-3">
            <StageRuler project={project} today={today} />
          </div>
        ) : null}
      </div>

      {editing ? (
        <div className="mt-4 border-t border-[var(--border)] pt-4">
          <div className="space-y-3">
            <div>
              <label htmlFor={`ep-name-${project.id}`} className="mb-1 block text-sm text-[var(--dim)]">项目名称</label>
              <input {...FIELDS.updateProject.name} id={`ep-name-${project.id}`} aria-label="编辑项目名称" type="text" className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div>
              <label htmlFor={`ep-note-${project.id}`} className="mb-1 block text-sm text-[var(--dim)]">备注（可选）</label>
              <input {...FIELDS.updateProject.note} id={`ep-note-${project.id}`} aria-label="编辑项目备注" type="text" className={inputCls} placeholder="这是什么、给谁用" value={editNote} onChange={(e) => setEditNote(e.target.value)} />
            </div>
            <div>
              <label htmlFor={`ep-next-${project.id}`} className="mb-1 block text-sm text-[var(--dim)]">下一里程碑（可选，留空则按阶段标尺显示）</label>
              <input {...FIELDS.updateProject.nextMilestone} id={`ep-next-${project.id}`} aria-label="编辑下一里程碑" type="text" className={inputCls} placeholder="例如：把支付链接接上" value={editNext} onChange={(e) => setEditNext(e.target.value)} />
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={update.isPending || !editName.trim()}
              onClick={() =>
                  update.mutate({
                    id: project.id,
                    name: editName.trim(),
                    note: editNote.trim() || null,
                    nextMilestone: editNext.trim() || null,
                  })
                }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
            >
              保存
            </button>
            <button type="button" onClick={() => setEditing(false)} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]">
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={() => onAddProgress(project.id)}
            className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
          >
            ＋ 记一条产出
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(true);
              setEditName(project.name);
              setEditNote(project.note ?? "");
              setEditNext(project.nextMilestone ?? "");
            }}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
          >
            编辑
          </button>
          {confirmDelete ? (
            <>
              <button
                type="button"
                disabled={del.isPending}
                onClick={() => del.mutate({ id: project.id })}
                className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-medium text-[var(--accent-2)] disabled:opacity-50"
              >
                确认删除项目
              </button>
              <button type="button" onClick={() => { setConfirmDelete(false); setDeleteError(null); }} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">
                不删
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirmDelete(true)} className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--faint)]">
              删除
            </button>
          )}
        </div>
      )}
      {confirmDelete && !editing ? (
        <p className="mt-2 text-xs text-[var(--dim)]">删除项目会同时删掉它的阶段日期与全部推进记录。</p>
      ) : null}
      <MutationStatusLine
        pending={update.isPending}
        pendingText="◐ 正在保存项目修改…"
        saved={updateSaved}
        error={updateError}
        onRetry={updateRetryVars ? () => update.mutate(updateRetryVars) : null}
      />
      <MutationStatusLine
        pending={del.isPending}
        pendingText="◐ 正在删除项目…"
        saved={deleteSaved}
        error={deleteError}
        onRetry={deleteRetryVars ? () => del.mutate(deleteRetryVars) : null}
      />
      <ProvenanceNote
        id="projectCard"
        missingNow={
          [
            project.note ? null : "备注未填",
            project.nextMilestone ? null : "下一里程碑未填（上面显示的是标尺派生值）",
            project.entryCount === 0 ? "还没有推进记录" : null,
            project.stages.length === 0 ? "还没有阶段标记" : null,
          ]
            .filter(Boolean)
            .join("；") || "无已知的（没记下的推进页面无从知道）"
        }
      />
    </section>
  );
}

/* ---------------- add progress form ---------------- */

function AddProgressForm({
  data,
  projectId,
  onProjectChange,
}: {
  data: Dashboard;
  projectId: string;
  onProjectChange: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState("");
  const [description, setDescription] = useState("");
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const attempt = useRef<Parameters<typeof api.addProgress>[0] | null>(null);

  const add = useMutation({
    mutationFn: (vars: Parameters<typeof api.addProgress>[0]) => api.addProgress(vars),
    onMutate: (vars) => {
      attempt.current = vars;
      setSaved(null);
      setError(null);
    },
    onSuccess: (res) => {
      if (res.forbidden) {
        setError("当前身份无权记录：创造数据仅所有者可写。");
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
        return;
      }
      if (res.duplicate) {
        setError("这条成果已经记过一次（同一项目、同一日期、相同产出与证据），同一成果不重复累计。");
        return;
      }
      if (res.code === "project_deleted") {
        // The project was deleted while this entry was being saved, so
        // the entry is gone with it. The draft and the selection stay
        // exactly as they were (L2.3); picking another project re-files
        // the same entry, and 重试 resubmits the failed variables as-is.
        setError("所选项目已被删除，这条记录没有保存。填写内容已保留——换一个项目再提交即可。");
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
        return;
      }
      if (!res.ok) {
        setError("保存失败，请重试。");
        return;
      }
      setDescription("");
      setEvidence("");
      setNote("");
      setError(null);
      setSaved("✓ 已记入账本。");
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    // L0.5: fixed category only — upstream error text is never shown.
    onError: () => setError("保存失败，请重试。"),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setSaved(null);
    attempt.current = null; // local validation below is not a mutation failure
    if (!projectId) {
      setError("先选一个项目。");
      return;
    }
    if (!description.trim()) {
      setError("写下这条可验证的产出是什么。");
      return;
    }
    if (!evidence.trim()) {
      setError("每条记录都要有成果 / 证据引用：一个链接，或一句话说明成果在哪。");
      return;
    }
    add.mutate({
      projectId: Number(projectId),
      date: date || data.today,
      description: description.trim(),
      evidence: evidence.trim(),
      note: note.trim() || undefined,
    });
  };
  const retryVars = attempt.current;

  if (data.projects.length === 0) {
    return (
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="font-display text-lg font-bold">记一条产出</h2>
        <div className="mt-2"><StateNoticeBlock notice={emptyProjectsNotice("form")} /></div>
        <MutationStatusLine
          pending={add.isPending}
          pendingText="◐ 正在保存产出…"
          saved={saved}
          error={error}
          onRetry={retryVars ? () => add.mutate(retryVars) : null}
        />
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h2 className="font-display text-lg font-bold">记一条产出</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        只记产出，不记学习输入。每条要有日期、产出描述和证据引用；同一成果只记一次。
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="ap-project" className="mb-1 block text-sm text-[var(--dim)]">项目</label>
          <select id="ap-project" aria-label="项目" className={inputCls} value={projectId} onChange={(e) => onProjectChange(e.target.value)}>
            <option value="">选择项目…</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="ap-date" className="mb-1 block text-sm text-[var(--dim)]">日期</label>
          <input {...FIELDS.addProgress.date} id="ap-date" aria-label="日期" type="date" className={inputCls} value={date || data.today} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="mt-3">
        <label htmlFor="ap-desc" className="mb-1 block text-sm text-[var(--dim)]">产出描述</label>
        <input {...FIELDS.addProgress.description} id="ap-desc" aria-label="产出描述" type="text" className={inputCls} placeholder="例如：v0.2 上线，落地页可访问" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div className="mt-3">
        <label htmlFor="ap-evidence" className="mb-1 block text-sm text-[var(--dim)]">成果 / 证据引用</label>
        <input {...FIELDS.addProgress.evidence} id="ap-evidence" aria-label="成果或证据引用" type="text" className={inputCls} placeholder="链接，或一句话说明成果在哪（如：仓库 tag v0.2）" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
      </div>
      <div className="mt-3">
        <label htmlFor="ap-note" className="mb-1 block text-sm text-[var(--dim)]">备注（可选，如投入时长 — 只作备注，不折算进度）</label>
        <input {...FIELDS.addProgress.note} id="ap-note" aria-label="备注" type="text" className={inputCls} placeholder="例如：约 2 小时" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <MutationStatusLine
        pending={add.isPending}
        pendingText="◐ 正在保存产出…"
        saved={saved}
        error={error}
        onRetry={retryVars ? () => add.mutate(retryVars) : null}
      />
      <button
        type="submit"
        disabled={add.isPending}
        className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-3 text-base font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        {add.isPending ? "保存中…" : "＋ 记入账本"}
      </button>
      <ProvenanceNote id="addProgress" />
    </form>
  );
}

/* ---------------- ledger ---------------- */

function EntryCard({ row, today }: { row: EntryRow; today: string }) {
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSaved, setDeleteSaved] = useState<string | null>(null);
  const attempt = useRef<Parameters<typeof api.deleteProgress>[0] | null>(null);
  const del = useMutation({
    mutationFn: (vars: Parameters<typeof api.deleteProgress>[0]) => api.deleteProgress(vars),
    onMutate: (vars) => {
      attempt.current = vars;
      setDeleteSaved(null);
      setDeleteError(null);
    },
    onSuccess: (res) => {
      if (res.ok && !res.forbidden) {
        setDeleteSaved("✓ 已删除这条推进记录。");
        // The card unmounts on refetch; the banner keeps the ✓ visible.
        announceSaved("✓ 已删除一条推进记录。");
      } else {
        setDeleteError(res.forbidden ? "当前身份无权记录：创造数据仅所有者可写。" : "删除失败：这条记录还在。");
      }
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    // L0.5: fixed category only — upstream error text is never shown.
    onError: () => setDeleteError("删除失败：这条记录还在。"),
  });
  const retryVars = attempt.current;
  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium leading-snug">{row.description}</p>
        <span className="shrink-0 rounded-full border border-[var(--border)] px-2 py-0.5 text-xs font-medium text-[var(--dim)]">
          {row.projectName}
        </span>
      </div>
      <p className="mt-1.5 text-sm text-[var(--dim)]">
        {formatDay(row.date, today)}
        <span className="ml-1.5 text-xs text-[var(--faint)]">【原始记录】</span>
      </p>
      <p className="mt-2 break-words text-sm">
        <span className="text-[var(--dim)]">证据：</span>
        {isUrl(row.evidence) ? (
          <a
            href={row.evidence.trim()}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)] underline underline-offset-2"
          >
            {row.evidence.trim()}
          </a>
        ) : (
          row.evidence
        )}
      </p>
      {row.note ? <p className="mt-1 text-sm text-[var(--dim)]">备注：{row.note}</p> : null}
      <div className="mt-3 flex gap-2">
        {confirmDelete ? (
          <>
            <button
              type="button"
              disabled={del.isPending}
              onClick={() => del.mutate({ id: row.id })}
              className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-medium text-[var(--accent-2)] disabled:opacity-50"
            >
              确认删除这条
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
      <MutationStatusLine
        pending={del.isPending}
        pendingText="◐ 正在删除这条记录…"
        saved={deleteSaved}
        error={deleteError}
        onRetry={retryVars ? () => del.mutate(retryVars) : null}
      />
    </article>
  );
}

function Ledger({ data, projectFilter, onFilterChange }: { data: Dashboard; projectFilter: string; onFilterChange: (v: string) => void }) {
  const filtered = useMemo(
    () => data.entries.filter((e) => projectFilter === "all" || e.projectId === Number(projectFilter)),
    [data.entries, projectFilter],
  );
  const groups = useMemo(() => {
    const out: Array<{ date: string; rows: EntryRow[] }> = [];
    for (const row of filtered) {
      const lastGroup = out[out.length - 1];
      if (lastGroup && lastGroup.date === row.date) lastGroup.rows.push(row);
      else out.push({ date: row.date, rows: [row] });
    }
    return out;
  }, [filtered]);

  return (
    <div>
      <div className="flex items-center gap-2">
        <select
          aria-label="按项目筛选"
          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] outline-none focus:border-[var(--accent)]"
          value={projectFilter}
          onChange={(e) => onFilterChange(e.target.value)}
        >
          <option value="all">全部项目</option>
          {data.projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <p className="tnum text-sm text-[var(--dim)]">共 {filtered.length} 条</p>
      </div>
      <ProvenanceNote
        id="ledger"
        missingNow={
          [
            data.entries.length === 0 ? "账本还是空的" : null,
            projectFilter !== "all" ? `当前只看一个项目（全部共 ${data.entries.length} 条）` : null,
            data.entries.some((e) => e.projectName === "(已删除项目)")
              ? `${data.entries.filter((e) => e.projectName === "(已删除项目)").length} 条记录的项目已不存在`
              : null,
            filtered.some((e) => !e.note)
              ? `${filtered.filter((e) => !e.note).length} 条没填备注（可选，不影响统计）`
              : null,
          ]
            .filter(Boolean)
            .join("；") || "无已知的（没记下的产出页面无从知道）"
        }
      />
      {data.entries.length === 0 ? (
        <div className="mt-6">
          <StateNoticeBlock notice={emptyLedgerNotice()} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-6">
          <StateNoticeBlock
            notice={noMatchLedgerNotice(
              data.projects.find((p) => p.id === Number(projectFilter))?.name ?? null,
              data.entries.length,
            )}
          >
            <button
              type="button"
              onClick={() => onFilterChange("all")}
              className="mt-3 min-h-11 rounded-lg border border-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--accent)]"
            >
              看全部项目
            </button>
          </StateNoticeBlock>
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.date} className="mt-5">
            <h3 className="text-sm font-medium text-[var(--dim)]">{formatDay(g.date, data.today)}</h3>
            <div className="mt-2 space-y-3">
              {g.rows.map((row) => (
                <EntryCard key={row.id} row={row} today={data.today} />
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

/* ---------------- add project form ---------------- */

function AddProjectForm() {
  const queryClient = useQueryClient();
  // Collapsed behind the 「＋ 新增项目」 button by default; local state
  // only, so every fresh open starts collapsed.
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const attempt = useRef<Parameters<typeof api.addProject>[0] | null>(null);

  const add = useMutation({
    mutationFn: (vars: Parameters<typeof api.addProject>[0]) => api.addProject(vars),
    onMutate: (vars) => {
      attempt.current = vars;
      setSaved(null);
      setError(null);
    },
    onSuccess: (res, vars) => {
      if (res.forbidden) {
        setError("当前身份无权记录：创造数据仅所有者可写。");
      } else if (res.ok) {
        setName("");
        setNote("");
        setNext("");
        setError(null);
        // The form stays open, so the ✓ survives the refetch in place.
        setSaved(`✓ 已保存：项目「${vars.name}」已添加。`);
      } else {
        setError("保存失败，请重试。");
      }
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    // L0.5: fixed category only — upstream error text is never shown.
    onError: () => setError("保存失败，请重试。"),
  });

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setSaved(null);
    attempt.current = null; // local validation below is not a mutation failure
    if (!name.trim()) {
      setError("先给项目起个名字。");
      return;
    }
    add.mutate({
      name: name.trim(),
      note: note.trim() || undefined,
      nextMilestone: next.trim() || undefined,
    });
  };
  const retryVars = attempt.current;

  if (!open) {
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="w-full rounded-[var(--radius)] border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base font-medium text-[var(--accent)]"
      >
        ＋ 新增项目
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-display text-lg font-bold">新增项目</h2>
        <button
          type="button"
          aria-expanded={true}
          onClick={() => setOpen(false)}
          className="shrink-0 rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]"
        >
          收起
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">一个自有产品 / 项目一张卡，阶段标尺各记各的，互不折算。</p>
      <div className="mt-3 space-y-3">
        <div>
          <label htmlFor="np-name" className="mb-1 block text-sm text-[var(--dim)]">项目名称</label>
          <input {...FIELDS.addProject.name} id="np-name" aria-label="项目名称" type="text" className={inputCls} placeholder="例如：我的小工具" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="np-note" className="mb-1 block text-sm text-[var(--dim)]">备注（可选）</label>
          <input {...FIELDS.addProject.note} id="np-note" aria-label="项目备注" type="text" className={inputCls} placeholder="这是什么、给谁用" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div>
          <label htmlFor="np-next" className="mb-1 block text-sm text-[var(--dim)]">下一里程碑（可选）</label>
          <input {...FIELDS.addProject.nextMilestone} id="np-next" aria-label="下一里程碑" type="text" className={inputCls} placeholder="例如：做出第一个能跑的版本" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
      </div>
      <MutationStatusLine
        pending={add.isPending}
        pendingText="◐ 正在保存项目…"
        saved={saved}
        error={error}
        onRetry={retryVars ? () => add.mutate(retryVars) : null}
      />
      <button
        type="submit"
        disabled={add.isPending || !name.trim()}
        className="mt-4 w-full rounded-lg bg-[var(--accent)] px-4 py-2.5 text-base font-semibold text-[var(--on-accent)] disabled:opacity-50"
      >
        ＋ 添加项目
      </button>
      <ProvenanceNote id="addProject" />
    </form>
  );
}

/* ---------------- app ---------------- */

type Tab = "week" | "projects" | "ledger";

export function App() {
  const [tab, setTab] = useState<Tab>("week");
  const [formProjectId, setFormProjectId] = useState<string>("");
  const [ledgerFilter, setLedgerFilter] = useState<string>("all");
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const savedBanner = useSavedNotice();
  const data = dashboard.data;
  const readState = dashboardReadState({
    isPending: dashboard.isPending,
    isError: dashboard.isError,
    hasData: data != null,
    forbidden: data?.forbidden === true,
  });

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: "week", label: "本周" },
    { key: "projects", label: "项目" },
    { key: "ledger", label: "推进账本" },
  ];

  const goAddProgress = (projectId: number) => {
    setFormProjectId(String(projectId));
    setLedgerFilter("all");
    setTab("ledger");
  };

  // Owner-only data: a refused dashboard renders no creation data and
  // no write entry points at all — just the permission notice.
  if (readState === "forbidden") {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-3xl px-4 pb-10">
          <div className="py-16">
            <div className="mx-auto max-w-sm text-left">
              <StateNoticeBlock notice={forbiddenNotice()} />
            </div>
            <div className="mx-auto max-w-sm text-left">
              <ProvenanceNote id="forbidden" missingNow="数据是否存在、有多少，对当前身份未知" />
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        <nav aria-label="创造复利视图" className="sticky top-0 z-10 -mx-4 bg-[var(--bg)] px-4 pb-2 pt-3">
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
                {t.key === "week" && data && data.totals.thisWeekCount > 0
                  ? ` · +${data.totals.thisWeekCount}`
                  : ""}
              </button>
            ))}
          </div>
        </nav>

        {savedBanner ? (
          <div
            role="status"
            className="mt-3 flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--accent)]"
          >
            <span>{savedBanner}</span>
            <button
              type="button"
              aria-label="关闭已保存提示"
              onClick={() => announceSaved(null)}
              className="shrink-0 rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--dim)]"
            >
              关闭
            </button>
          </div>
        ) : null}
        {data ? (
          <p className="tnum mt-3 text-xs leading-relaxed text-[var(--faint)]">
            {dataTimeLine(
              dashboard.dataUpdatedAt,
              data.today,
              data.entries.reduce<string | null>(
                (max, e) => (max == null || e.date > max ? e.date : max),
                null,
              ),
            )}
          </p>
        ) : null}
        {readState === "errorWithData" ? (
          <div className="mt-3">
            <StateNoticeBlock notice={readErrorNotice(true, dashboard.dataUpdatedAt)}>
              <button
                type="button"
                onClick={() => void dashboard.refetch()}
                className="mt-3 min-h-11 rounded-lg border border-[var(--accent-2)] px-4 py-2 text-sm font-medium text-[var(--accent-2)]"
              >
                只读重试
              </button>
            </StateNoticeBlock>
          </div>
        ) : dashboard.isFetching && data ? (
          <div className="mt-3">
            <StateNoticeBlock notice={loadingNotice(true)} />
          </div>
        ) : null}
        {data && data.reconciliation.length > 0 ? (
          <section
            aria-label="重复记录对账"
            className="mt-3 rounded-[var(--radius)] border border-[var(--accent-2)] bg-[var(--surface)] p-4"
          >
            <h2 className="font-display text-base font-bold">
              ⚠ 重复记录对账 · {data.reconciliation.length} 组
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              下面是早期写入留下的重复记录：已全部原样保留，没有自动删除或合并，目前仍计入总数。
              要清理时，在账本里逐条删掉多余的产出，或在项目阶段标尺上逐个「撤销」重复阶段。
            </p>
            <ul className="mt-2 space-y-1.5 text-sm">
              {data.reconciliation.map((g) => (
                <li key={`${g.kind}-${g.ids.join("-")}`} className="leading-relaxed">
                  {g.kind === "progress" ? (
                    <>
                      产出 ×{g.count}：项目「{g.projectName}」· {g.date} · {g.description}
                      <span className="text-[var(--dim)]">（证据：{g.evidence}）</span>
                      <span className="text-[var(--faint)]"> · 记录 #{g.ids.join("、#")}</span>
                    </>
                  ) : (
                    <>
                      阶段 ×{g.count}：项目「{g.projectName}」· 阶段「
                      {g.stage ? STAGE_LABEL[g.stage] : g.stage}」
                      <span className="text-[var(--dim)]">（日期：{g.dates.join("、")}）</span>
                      <span className="text-[var(--faint)]"> · 记录 #{g.ids.join("、#")}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <ProvenanceNote
              id="reconciliation"
              missingNow={`${data.reconciliation.length} 组重复行仍计入所有总数与曲线，未自动清理；哪一行该留页面不知道`}
            />
          </section>
        ) : null}

        {readState === "loading" ? (
          <div className="py-10">
            <StateNoticeBlock notice={loadingNotice(false)} />
          </div>
        ) : readState === "errorNoData" || !data ? (
          <div className="py-10">
            <StateNoticeBlock notice={readErrorNotice(false, dashboard.dataUpdatedAt)}>
              <button
                type="button"
                onClick={() => void dashboard.refetch()}
                className="mt-3 min-h-11 rounded-lg border border-[var(--accent-2)] px-4 py-2 text-sm font-medium text-[var(--accent-2)]"
              >
                只读重试
              </button>
            </StateNoticeBlock>
            <div className="mx-auto max-w-sm text-left">
              <ProvenanceNote id="loadError" missingNow="失败原因未知；失败期间数据是否变化无从确认" />
            </div>
          </div>
        ) : tab === "week" ? (
          <div>
            <section aria-label="本周推进" className="mt-2">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="tnum font-display text-6xl font-black leading-none">{data.totals.thisWeekCount}</p>
                  <p className="mt-2 text-sm text-[var(--dim)]">
                    本周新增可验证产出（条）【派生值】· {formatWeek(data.weekStart)}起
                  </p>
                </div>
                <p className="max-w-[180px] text-right text-sm leading-relaxed text-[var(--dim)]">
                  {data.totals.totalEvents === 0
                    ? "从第一个里程碑开始滚。"
                    : data.totals.thisWeekCount > 0
                      ? "✓ 本周已经推进了 — 复利又多滚了一周。"
                      : "○ 本周还没记产出 — 推进一点点，记下来。"}
                </p>
              </div>
              <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--border)] sm:grid-cols-4">
                {[
                  ["累计里程碑 + 产出", `${data.totals.totalEvents} 个`],
                  ["已达成阶段", `${data.totals.totalStagesReached} 个`],
                  ["推进记录", `${data.totals.totalEntries} 条`],
                  ["有记录的周", `${data.totals.activeWeeks} 周`],
                ].map(([label, value]) => (
                  <div key={label} className="bg-[var(--surface)] px-3 py-3">
                    <dt className="text-xs text-[var(--dim)]">{label}</dt>
                    <dd className="tnum mt-0.5 text-lg font-semibold">{value}</dd>
                  </div>
                ))}
              </dl>
              <ProvenanceNote
                id="weekSummary"
                missingNow={
                  [
                    data.projects.length === 0 ? "还没有项目" : null,
                    data.totals.totalEntries === 0 ? "还没有推进记录" : null,
                    data.totals.totalStagesReached === 0 ? "还没有阶段标记" : null,
                    data.entries.filter((e) => e.date > data.today).length +
                      data.projects.flatMap((p) => p.stages).filter((s) => s.date > data.today).length >
                    0
                      ? `${data.entries.filter((e) => e.date > data.today).length + data.projects.flatMap((p) => p.stages).filter((s) => s.date > data.today).length} 项记录日期在今天之后（计入总数，本周之后的周不进曲线）`
                      : null,
                    data.reconciliation.length > 0
                      ? `${data.reconciliation.length} 组重复记录仍计入总数`
                      : null,
                  ]
                    .filter(Boolean)
                    .join("；") || "无已知的（没记下的产出页面无从知道）"
                }
              />
            </section>

            {(() => {
              const items = partialDataItems({
                projectCount: data.projects.length,
                totalEntries: data.totals.totalEntries,
                totalStages: data.totals.totalStagesReached,
                seriesLength: data.series.length,
                totalEvents: data.totals.totalEvents,
                futureCount:
                  data.entries.filter((e) => e.date > data.today).length +
                  data.projects.flatMap((p) => p.stages).filter((st) => st.date > data.today).length,
                orphanCount: data.entries.filter((e) => e.projectName === "(已删除项目)").length,
                projectsWithoutEntries: data.projects.filter((p) => p.entryCount === 0).map((p) => p.name),
                projectsWithoutStages: data.projects.filter((p) => p.stages.length === 0).map((p) => p.name),
                projectsWithoutMilestone: data.projects.filter((p) => !p.nextMilestone).map((p) => p.name),
              });
              return items.length > 0 ? (
                <section aria-label="部分数据" className="mt-6">
                  <StateNoticeBlock
                    notice={stateNotice(
                      "partial",
                      "已有部分照常显示，下面逐项点名缺的",
                      "缺失不按 0 算、也不补估；每一项都写明它挡住哪个结论。",
                    )}
                  >
                    <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--dim)]">
                      {items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </StateNoticeBlock>
                </section>
              ) : null;
            })()}

            <section aria-label="本周各项目" className="mt-6">
              <h2 className="font-display text-xl font-bold">本周各项目</h2>
              {data.projects.length === 0 ? (
                <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-6">
                  <StateNoticeBlock notice={emptyProjectsNotice("week")} />
                  <ProvenanceNote id="weekProject" missingNow="还没有项目，本节没有可数的行" />
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  {data.projects.map((p) => (
                    <section key={p.id} className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="font-display text-base font-bold leading-snug">{p.name}</h3>
                        <span
                          className={`tnum shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${
                            p.thisWeekCount > 0
                              ? "border-[var(--accent)] text-[var(--accent)]"
                              : "border-[var(--border)] text-[var(--dim)]"
                          }`}
                        >
                          {p.thisWeekCount > 0 ? `✓ 本周 +${p.thisWeekCount} 条` : "○ 本周暂无产出"}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm">
                        <span className="text-[var(--dim)]">下一里程碑：</span>
                        {p.nextMilestone ??
                          (p.nextStage ? STAGE_LABEL[p.nextStage] : "五个阶段已全部达成 ✓")}
                        <span className="ml-1.5 text-xs text-[var(--faint)]">
                          {p.nextMilestone ? "【计划值】" : "【派生值】"}
                        </span>
                      </p>
                      <p className="tnum mt-1 text-xs text-[var(--faint)]">
                        当前阶段 {p.currentStageIndex} / {STAGE_ORDER.length}
                        {p.nextStage ? ` · 下一阶段「${STAGE_LABEL[p.nextStage]}」` : ""}
                      </p>
                      <ProvenanceNote
                        id="weekProject"
                        missingNow={
                          [
                            p.thisWeekCount === 0 ? "本周没有记下产出（没推进还是忘了记，页面不知道）" : null,
                            p.nextMilestone ? null : "下一里程碑未填（上面显示的是标尺派生值）",
                            p.entryCount === 0 ? "还没有推进记录" : null,
                            p.stages.length === 0 ? "还没有阶段标记" : null,
                          ]
                            .filter(Boolean)
                            .join("；") || "无已知的"
                        }
                      />
                    </section>
                  ))}
                </div>
              )}
            </section>

            {(
              <section aria-label="本周产出明细" className="mt-6">
                <h2 className="font-display text-xl font-bold">本周产出明细</h2>
                {data.thisWeekEntries.length === 0 ? (
                  <div className="mt-3">
                    <StateNoticeBlock notice={emptyThisWeekNotice(data.totals.totalEntries)} />
                  </div>
                ) : null}
                <div className="mt-3 space-y-3">
                  {data.thisWeekEntries.slice(0, 5).map((row) => (
                    <EntryCard key={row.id} row={row} today={data.today} />
                  ))}
                </div>
                {data.thisWeekEntries.length > 5 ? (
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <p className="tnum text-sm text-[var(--dim)]">
                      本周共 {data.thisWeekEntries.length} 条，这里只列最近 5 条
                    </p>
                    <button
                      type="button"
                      onClick={() => setTab("ledger")}
                      className="shrink-0 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
                    >
                      查看全部 →
                    </button>
                  </div>
                ) : null}
                <ProvenanceNote
                  id="thisWeekEntries"
                  missingNow={
                    data.thisWeekEntries.length > 5
                      ? `本周共 ${data.thisWeekEntries.length} 条，这里只列最近写入的 5 条，其余 ${data.thisWeekEntries.length - 5} 条在推进账本`
                      : "无（本周条数全列在这里；证据是否有效页面不知道）"
                  }
                />
              </section>
            )}

            <section aria-label="积累曲线" className="mt-6">
              <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-base font-bold">积累曲线（按周）：成果记录 × 阶段里程碑</h2>
                <div className="mt-2">
                  <AccumulationChart series={data.series} totalEvents={data.totals.totalEvents} />
                </div>
                <ProvenanceNote
                  id="chart"
                  missingNow={
                    [
                      data.series.length === 0 && data.totals.totalEvents > 0
                        ? "记录全在未来周，曲线为空（上面已按部分数据说明，不代表没有记录）"
                        : null,
                      data.series.length === 0 && data.totals.totalEvents === 0 ? "还没有任何事件可画" : null,
                      data.series.filter((w) => w.newCount === 0).length > 0
                        ? `窗口里有 ${data.series.filter((w) => w.newCount === 0).length} 周没有新增（走平，未补数据）`
                        : null,
                      data.entries.filter((e) => e.date > data.today).length +
                        data.projects.flatMap((p) => p.stages).filter((s) => s.date > data.today).length >
                      0
                        ? "有未来日期的记录：本周之后的周不画，曲线末端可能低于上方总数"
                        : null,
                      data.reconciliation.length > 0
                        ? `${data.reconciliation.length} 组重复记录仍在曲线里`
                        : null,
                    ]
                      .filter(Boolean)
                      .join("；") || "无已知的"
                  }
                />
              </div>
            </section>
          </div>
        ) : tab === "projects" ? (
          <div className="mt-2">
            <AddProjectForm />
            <div className="mt-5 space-y-3">
              {data.projects.map((p) => (
                <ProjectCard key={p.id} project={p} today={data.today} onAddProgress={goAddProgress} />
              ))}
            </div>
            {data.projects.length === 0 ? (
              <div className="mt-4">
                <StateNoticeBlock notice={emptyProjectsNotice("projects")} />
                <ProvenanceNote id="projectCard" missingNow="还没有项目，本页没有可数的行" />
              </div>
            ) : null}
          </div>
        ) : (
          <div className="mt-2">
            <AddProgressForm data={data} projectId={formProjectId} onProjectChange={setFormProjectId} />
            <div className="mt-6">
              <Ledger data={data} projectFilter={ledgerFilter} onFilterChange={setLedgerFilter} />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
