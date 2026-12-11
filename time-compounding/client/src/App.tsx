// 时间复利 — weekly time-flow ledger vs self-stated priorities.
//
// All numbers come from the server (union coverage, per-category raw sums,
// overlap, uncovered-so-far, not-yet-arrived). The client only formats.
// Meaning is never carried by color alone: every category has a symbol and
// a distinct line style next to its name, and every figure has a text label.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
CartesianGrid,
Line,
LineChart,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Entry = NonNullable<Dashboard["detail"]>["entries"][number];
type WeekSummary = Dashboard["weeks"][number];

// Must mirror CATEGORIES in server/src/actions.ts (order + names).
const CATEGORY_NAMES = [
  "工作",
  "家庭陪伴",
  "学习",
  "创造",
  "健康运动",
  "休息睡眠",
  "社交",
  "其他",
] as const;

// Okabe-Ito palette + a unique symbol + a unique line style per category.
const CATEGORY_META: Record<
  string,
  { color: string; dash?: string; dashLabel: string; symbol: string }
> = {
  工作: { color: "#0072B2", dashLabel: "细实线", symbol: "●" },
  家庭陪伴: { color: "#E69F00", dash: "7 4", dashLabel: "长虚线", symbol: "▲" },
  学习: { color: "#009E73", dash: "2 3", dashLabel: "点线", symbol: "■" },
  创造: { color: "#CC79A7", dash: "12 4 3 4", dashLabel: "长短虚线", symbol: "◆" },
  健康运动: { color: "#D55E00", dash: "5 4", dashLabel: "短虚线", symbol: "✚" },
  休息睡眠: { color: "#56B4E9", dash: "14 5", dashLabel: "长划线", symbol: "▼" },
  社交: { color: "#B79F00", dash: "3 3 9 3", dashLabel: "点划线", symbol: "★" },
  其他: { color: "#8A8578", dash: "1 2", dashLabel: "密点线", symbol: "○" },
};

const TOTAL_COLOR = "#3E6D8E";

// ------------------------------------------------------------- LA formatting

const LA = "America/Los_Angeles";
const laDateDtf = new Intl.DateTimeFormat("zh-CN", {
  timeZone: LA,
  month: "numeric",
  day: "numeric",
});
const laWeekdayDtf = new Intl.DateTimeFormat("zh-CN", {
  timeZone: LA,
  weekday: "short",
});
const laTimeDtf = new Intl.DateTimeFormat("zh-CN", {
  timeZone: LA,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const laPartsDtf = new Intl.DateTimeFormat("en-US", {
  timeZone: LA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function fmtDate(ms: number): string {
  return laDateDtf.format(new Date(ms)); // e.g. 10月21日
}

function fmtDateTime(ms: number): string {
  return `${fmtDate(ms)} ${laTimeDtf.format(new Date(ms))}`;
}

function fmtHours(minutes: number): string {
  if (minutes <= 0) return "0 小时";
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const h = Math.round((minutes / 60) * 10) / 10;
  return `${h} 小时`;
}

function fmtPct(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${Math.round((part / whole) * 100)}%`;
}

// "YYYY-MM-DD" (server week label) → "10月19日"
function labelToShort(label: string): string {
  const [, m, d] = label.split("-");
  return `${Number(m)}月${Number(d)}日`;
}

// ------------------------------------------------- LA wall-clock <-> epoch

interface LaWall {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
}

function laWallParts(ms: number): LaWall {
  const p: Record<string, string> = {};
  for (const part of laPartsDtf.formatToParts(new Date(ms))) p[part.type] = part.value;
  return {
    y: Number(p.year),
    m: Number(p.month),
    d: Number(p.day),
    hh: Number(p.hh ?? p.hour),
    mm: Number(p.minute),
  };
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

// Epoch ms → value for <input type="datetime-local"> in LA wall time.
function toLocalInput(ms: number): string {
  const w = laWallParts(ms);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.hh)}:${pad(w.mm)}`;
}

// datetime-local value (LA wall time) → epoch ms.
function fromLocalInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const hh = Number(match[4]);
  const mm = Number(match[5]);
  const target = Date.UTC(y, m - 1, d, hh, mm);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const w = laWallParts(guess);
    const wallAsUtc = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm);
    guess += target - wallAsUtc;
  }
  return guess;
}

function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const ERROR_TEXT: Record<string, string> = {
  forbidden: "只有所有者可以修改记录。",
  conflict:
    "这笔提交与先前已保存的内容不一致，已保留你的草稿、没有重复记录。请核对后重新提交。",
  stale_conflict:
    "这条记录在你打开修改之后又被保存了新版本，你的草稿没有覆盖它。下方列出了当前存行：核对后再次点「保存记录」，就会按你的草稿保存；也可以先把草稿改成存行内容。",
  deleted:
    "这条记录已被删除，无法再修改，原样重试也不会成功。你的草稿已保留：点「改为新的一笔」可保留草稿内容、按新记录保存。",
  future_interval: "未来的时间还不能记为已发生。草稿已保留，把结束时间改到现在以前再提交。",
  invalid_range: "时间范围不对：结束时间要晚于开始时间，单条记录最长 31 天。草稿已保留。",
  not_found:
    "这条记录已经不存在了，原样重试也不会成功。草稿已保留：点「改为新的一笔」可保留草稿内容、按新记录保存。",
  unavailable: "账本暂时不可用，草稿或当前选择已保留，可以原样重试。",
};

// L2.3 mutation states: every user write (addEntry / updateEntry /
// deleteEntry / setPriorities) shows its state next to the control that
// started it — ◐ while pending (the button label), then ✓ saved or
// ⚠ failed here. A notice always knows whether it reports success or
// failure, so it can carry a symbol and the right live role — success and
// failure must never be told apart by color alone. Thrown transport errors
// AND business rejections (ok !== true: forbidden / conflict /
// stale_conflict / deleted / not_found / future_interval / invalid_range /
// unavailable) are all failures, never success and never silent.
interface Notice {
  kind: "success" | "error";
  text: string;
}

function MutationNotice({ notice }: { notice: Notice }) {
  return (
    <p
      role={notice.kind === "error" ? "alert" : "status"}
      className={
        notice.kind === "error"
          ? "mt-3 text-sm font-medium text-[var(--danger)]"
          : "mt-3 text-sm text-[var(--accent-soft)]"
      }
    >
      <span aria-hidden="true">{notice.kind === "error" ? "⚠ " : "✓ "}</span>
      {notice.text}
    </p>
  );
}

// Delete rejections get delete wording (the shared ERROR_TEXT speaks of a
// preserved draft, which a delete does not have).
const DELETE_ERROR_TEXT: Record<string, string> = {
  forbidden: "只有所有者可以修改记录，这一笔没有删除。",
  conflict: "这次删除与先前已保存的内容不一致，这一笔没有删除。请关掉确认后重新点删除。",
  deleted: "这一笔已经删除了（可能已在别处删除），不用再重试，列表已刷新。",
  not_found: "这一笔已经不存在了，不用再重试，列表已刷新。",
  unavailable: "账本暂时不可用，这一笔没有删除，可以原样重试。",
};

// ------------------------------------------------------------------- draft

interface Draft {
  requestId: string;
  entryId: number | null; // null = new record
  // Revision of the entry as read when this edit was opened (or as last
  // confirmed after a stale_conflict). The server applies the edit only
  // while the stored row still carries this base revision.
  baseVersion: string | null;
  category: string;
  startLocal: string;
  endLocal: string;
  note: string;
}

function freshDraft(nowMs: number): Draft {
  const end = nowMs;
  const start = nowMs - 3_600_000;
  return {
    requestId: newRequestId(),
    entryId: null,
    baseVersion: null,
    category: "工作",
    startLocal: toLocalInput(start),
    endLocal: toLocalInput(end),
    note: "",
  };
}

// New-record draft anchored in the week being viewed, so 补记 keeps the
// selected week's date: current week → the last hour ending now; a past
// week → Monday 09:00–10:00 LA of that week. Never a zero-length interval,
// never an auto-filled whole day.
function draftForWeek(
  summary: WeekSummary,
  isCurrent: boolean,
  nowMs: number,
): Draft {
  if (isCurrent) return freshDraft(nowMs);
  const start = summary.weekStartMs + 9 * 3_600_000;
  return {
    requestId: newRequestId(),
    entryId: null,
    baseVersion: null,
    category: "工作",
    startLocal: toLocalInput(start),
    endLocal: toLocalInput(start + 3_600_000),
    note: "",
  };
}

// ------------------------------------------------------- coverage states

type CoverageState = "zero" | "partial" | "full";

// The three review states. "full" = every elapsed minute of the viewed week
// is covered by the union of records (≤1s of float slack). Server numbers
// decide; the client only classifies and words them.
function coverageStateOf(
  hasRecords: boolean,
  uncoveredElapsedMinutes: number | null,
): CoverageState {
  if (!hasRecords) return "zero";
  if (uncoveredElapsedMinutes != null && uncoveredElapsedMinutes <= 1 / 60) {
    return "full";
  }
  return "partial";
}


// L2.1 provenance: one collapsed, keyboard-focusable explainer adjacent to
// each conclusion/status surface. Copy describes only what the code below
// and server/src/actions.ts actually do; it computes no new conclusion.
function Provenance({
  surface,
  children,
}: {
  surface: string;
  children: ReactNode;
}) {
  return (
    <details data-provenance={surface} className="mt-3 text-left">
      <summary
        aria-label={`${surface}：来源、公式与缺失项`}
        className="cursor-pointer text-xs font-medium text-[var(--accent-soft)] underline decoration-dotted underline-offset-4"
      >
        来源、公式与缺失项
      </summary>
      <div className="mt-2 space-y-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-alt)] p-3 text-xs leading-relaxed text-[var(--dim)]">
        {children}
      </div>
    </details>
  );
}

// ------------------------------------------------------- accumulation chart

function AccumulationChart({
  weeks,
  weeksWithRecords,
}: {
  weeks: WeekSummary[];
  weeksWithRecords: number;
}) {
  // Per-week list is capped at the most recent 4 weeks by default so the
  // page length stops growing with history; the full list is one tap away.
  const [showAllWeeks, setShowAllWeeks] = useState(false);
  const recentWeeks = [...weeks].reverse();
  const visibleWeeks = showAllWeeks ? recentWeeks : recentWeeks.slice(0, 4);
  const presentCategories = useMemo(() => {
    const set = new Set<string>();
    for (const w of weeks) for (const c of w.byCategory) set.add(c.category);
    return CATEGORY_NAMES.filter((c) => set.has(c));
  }, [weeks]);

  const data = useMemo(
    () =>
      weeks.map((w) => {
        const row: Record<string, number | string | null> = {
          name: w.startLabel.slice(5), // MM-DD
          // L2.4: a week with no records is missing, not a measured zero.
          // Null plus disabled null-connection breaks the total line there.
          已记录覆盖: w.hasRecords
            ? Math.round((w.coverageMinutes / 60) * 10) / 10
            : null,
        };
        for (const c of w.byCategory) {
          row[c.category] = Math.round((c.minutes / 60) * 10) / 10;
        }
        return row;
      }),
    [weeks],
  );

  const anyRecords = weeks.some((w) => w.hasRecords);
  const missingWeeks = weeks.filter((w) => !w.hasRecords);
  const missingChartCategories = CATEGORY_NAMES.filter(
    (c) => !presentCategories.includes(c),
  );

  return (
    <div>
      {!anyRecords ? (
        <p className="text-sm leading-relaxed text-[var(--dim)]">
          <span aria-hidden="true">○ </span>
          {weeksWithRecords === 0
            ? "还没有积累曲线（账本读取成功，确实还没有任何记录）：记下第一笔时间后，这里会按周画出已记录覆盖的走势。"
            : `最近 ${weeks.length} 周都没有记录，所以这段没有曲线可画；更早共有 ${weeksWithRecords} 个有记录的周，不在这张图的窗口里——这不是账本为空。`}
        </p>
      ) : (
        <>
          <div aria-label="每周积累曲线图：纵轴为小时，横轴为各周周一日期">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: -14 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 11, fill: "var(--dim)" }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--border)" }}
                />
                <YAxis
                  domain={[0, "auto"]}
                  tick={{ fontSize: 11, fill: "var(--dim)" }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v}h`}
                />
                <Tooltip
                  formatter={(value: unknown, name: unknown) => [
                    `${value} 小时`,
                    String(name),
                  ]}
                  labelFormatter={(label: unknown) => `周一 ${String(label)} 起的一周`}
                  contentStyle={{
                    background: "var(--surface)",
                    border: "1px solid var(--border)",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                {/* Total vs the one solid category line （工作）: thicker
                    stroke plus a dot at every recorded week, so the two
                    solid lines differ by weight and markers, not only by
                    hue. No-record weeks are null and break both lines. */}
                <Line
                  type="monotone"
                  dataKey="已记录覆盖"
                  stroke={TOTAL_COLOR}
                  strokeWidth={3}
                  dot={{ r: 3 }}
                  connectNulls={false}
                />
                {presentCategories.map((c) => (
                  <Line
                    key={c}
                    type="monotone"
                    dataKey={c}
                    stroke={CATEGORY_META[c]?.color}
                    strokeDasharray={CATEGORY_META[c]?.dash}
                    strokeWidth={1.8}
                    dot={false}
                    connectNulls={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          {/* Legend: line style + symbol + name — never color alone. */}
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
            <li className="flex items-center gap-1.5 text-xs text-[var(--text)]">
              <svg width="26" height="8" aria-hidden="true">
                <line x1="0" y1="4" x2="26" y2="4" stroke={TOTAL_COLOR} strokeWidth="3" />
                <circle cx="13" cy="4" r="3" fill={TOTAL_COLOR} />
              </svg>
              <span>已记录覆盖（粗实线 · 带圆点 · 时间轴并集）</span>
            </li>
            {presentCategories.map((c) => (
              <li key={c} className="flex items-center gap-1.5 text-xs text-[var(--text)]">
                <svg width="26" height="6" aria-hidden="true">
                  <line
                    x1="0"
                    y1="3"
                    x2="26"
                    y2="3"
                    stroke={CATEGORY_META[c]?.color}
                    strokeWidth="1.8"
                    strokeDasharray={CATEGORY_META[c]?.dash}
                  />
                </svg>
                <span>
                  {CATEGORY_META[c]?.symbol} {c}（{CATEGORY_META[c]?.dashLabel}）
                </span>
              </li>
            ))}
          </ul>
          {missingWeeks.length > 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
              <span aria-hidden="true">◐ </span>部分数据：最近 {weeks.length} 周里有{" "}
              {missingWeeks.length} 周无记录（
              {missingWeeks.map((w) => `${labelToShort(w.startLabel)}起`).join("、")}
              ）。这些周粗线与分类线都不给数据点、线在此断开，不落到 0
              小时；无记录不等于没有活动，走势只能按有记录的周看，缺口里的情况无法判断。
            </p>
          ) : null}
        </>
      )}
      <ul className="mt-4 divide-y divide-[var(--border)] border-t border-[var(--border)]">
        {visibleWeeks.map((w) => (
          <li
            key={w.weekStartMs}
            className="flex items-baseline justify-between gap-3 py-1.5 text-sm"
          >
            <span className="text-[var(--dim)]">
              {labelToShort(w.startLabel)} – {labelToShort(w.endLabel)}
            </span>
            {w.hasRecords ? (
              <span className="tabular-nums">已记录覆盖 {fmtHours(w.coverageMinutes)}</span>
            ) : (
              <span className="text-[var(--dim)]">无记录</span>
            )}
          </li>
        ))}
      </ul>
      {recentWeeks.length > 4 ? (
        <button
          type="button"
          aria-expanded={showAllWeeks}
          onClick={() => setShowAllWeeks((v) => !v)}
          className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
        >
          {showAllWeeks
            ? "收起，只看最近 4 周"
            : `查看全部 ${recentWeeks.length} 周`}
        </button>
      ) : null}
      <Provenance surface="每周积累曲线与逐周列表">
        <p>
          来源与窗口：本账本手动保存的【原始记录】，只取含本周在内的最近 12 个洛杉矶周（每周一 00:00 到下周一 00:00）；没有外部数据。当前列表默认显示最近 4 周，展开后显示这 12 周。
        </p>
        <p>
          【派生值】公式：每条记录先裁剪到各周窗口；粗线「已记录覆盖」是裁剪后区间的时间轴并集分钟数 ÷ 60，分类线是该分类裁剪后时长的原始相加 ÷ 60（重叠不去重），绘图值都四舍五入到 0.1 小时。横轴是各周周一日期，纵轴从 0 到数据自动上限。
        </p>
        <p>
          缺失处理与当前缺失项：无记录周在列表标「无记录」，粗线不给数据点、线在此断开，不把缺失画成 0 小时；某分类该周无记录时同样不给数据点、线在此断开。周与周之间的连线只是绘图连接，不是逐日数据。本表面没有【推断值】或【计划值】。当前无记录周：
          {missingWeeks.length > 0
            ? missingWeeks.map((w) => `${labelToShort(w.startLabel)}起`).join("、")
            : "无"}
          ；这 12 周从未出现的分类：
          {missingChartCategories.length > 0 ? missingChartCategories.join("、") : "无"}。
        </p>
      </Provenance>
    </div>
  );
}

// --------------------------------------------------------------------- app

export function App() {
  const queryClient = useQueryClient();
  const [detailWeekMs, setDetailWeekMs] = useState<number | undefined>(undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The stored row as the server last reported it in a stale_conflict:
  // shown next to the preserved draft so the user can compare before
  // explicitly confirming a save over it.
  const [conflictEntry, setConflictEntry] = useState<Entry | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // L2.3: how the last form failure may proceed. "retry" = the exact failed
  // draft is snapshotted in failedDraft and can be resent as-is (same
  // requestId, so the server ledger replays instead of duplicating; a
  // conflict first swaps in a fresh key). "confirm" = stale_conflict, saving
  // again is the explicit overwrite confirmation. "terminal" = deleted /
  // not_found, resending can never succeed — the draft can become a new
  // record instead. "edit" = validation / forbidden, fix or stop first.
  const [formFailureKind, setFormFailureKind] = useState<
    "retry" | "confirm" | "terminal" | "edit" | null
  >(null);
  const [failedDraft, setFailedDraft] = useState<Draft | null>(null);
  // Saved state for add/update, rendered where the form was so it survives
  // the form unmounting; delete success/terminal state lives at section
  // level so it survives the row (or the whole list) unmounting on refetch.
  const [entryStatus, setEntryStatus] = useState<Notice | null>(null);
  const [deleteStatus, setDeleteStatus] = useState<Notice | null>(null);
  const [deleteRowError, setDeleteRowError] = useState<{
    entryId: number;
    text: string;
    retryable: boolean;
  } | null>(null);
  // The open delete confirmation carries its requestId: a retry resends the
  // exact same key + entry, so a delete that committed before a transport
  // failure replays as success instead of erroring.
  const [deleteConfirm, setDeleteConfirm] = useState<{
    id: number;
    requestId: string;
  } | null>(null);
  const [priorityDraft, setPriorityDraft] = useState<string[] | null>(null);
  const [priorityStatus, setPriorityStatus] = useState<Notice | null>(null);
  const [failedPriorities, setFailedPriorities] = useState<string[] | null>(null);
  // Category filter: narrows ONLY the interval list below — the week's
  // summary, cutoff and timezone stay exactly as computed.
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  // Layered default view (LIFE-DESIGN-001-B3D): secondary blocks start
  // collapsed and every page open restores these defaults — plain useState
  // initial values, never persisted.
  const [showAllEntries, setShowAllEntries] = useState(false);
  const [uncoveredOpen, setUncoveredOpen] = useState(false);
  const [prioritiesOpen, setPrioritiesOpen] = useState(false);
  const [accumulationOpen, setAccumulationOpen] = useState(false);

  // Switching weeks (or toggling the category filter) returns the record
  // list to its capped default of the most recent 5.
  useEffect(() => {
    setShowAllEntries(false);
  }, [detailWeekMs, categoryFilter]);

  const dashboard = useQuery({
    queryKey: ["dashboard", detailWeekMs ?? "current"],
    queryFn: () =>
      api.getDashboard(detailWeekMs ? { weekStartMs: detailWeekMs } : {}),
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  // L0.5: transport/SDK failures are not bound or rendered. Each mutation
  // has its own fixed copy, which also keeps the SDK failure notice from
  // showing a raw message; entered drafts and selections stay in place.
  const addMutation = useMutation({
    mutationFn: api.addEntry,
    onSuccess: () => invalidate(),
    onError: () =>
      setFormError("账本暂时不可用，草稿已保留，可以原样重试。"),
  });
  const updateMutation = useMutation({
    mutationFn: api.updateEntry,
    onSuccess: () => invalidate(),
    onError: () =>
      setFormError("账本暂时不可用，草稿已保留，可以原样重试。"),
  });
  const deleteMutation = useMutation({
    mutationFn: api.deleteEntry,
    onSuccess: () => invalidate(),
    onError: () => {
      if (deleteConfirm) {
        setDeleteRowError({
          entryId: deleteConfirm.id,
          text: "账本暂时不可用，这一笔可能还没有删除，可以原样重试（同一提交键，不会重复处理）。",
          retryable: true,
        });
      }
    },
  });
  const prioritiesMutation = useMutation({
    mutationFn: api.setPriorities,
    onSuccess: () => invalidate(),
    onError: () =>
      setPriorityStatus({
        kind: "error",
        text: "账本暂时不可用，重点选择已保留，可以原样重试。",
      }),
  });

  // L2.4 read states. The one read path is getDashboard above; its outcome
  // is exactly one of: loading (isPending, nothing known yet), forbidden
  // (⊘, zero data — retained data is dropped, never shown), read failure
  // (⚠ transport error or the server's fixed "unavailable"), incomplete
  // payload (✕ a return arrived but week detail/summary/weeks are missing —
  // damaged, never dressed as an empty ledger), or a good dashboard whose
  // surfaces then split into true-empty / filter-empty / partial / full.
  // On a read failure the last GOOD dashboard for this same query key is
  // kept on screen, labeled with its real read time; a different week's
  // data is never substituted. Retry is dashboard.refetch() only — the
  // same read query, no write mutation.
  const dashboardKey = String(detailWeekMs ?? "current");
  const lastGoodRef = useRef<{ key: string; data: Dashboard } | null>(null);
  const freshData = dashboard.data;
  const isGood = (d: Dashboard | undefined): d is Dashboard =>
    d != null &&
    !d.forbidden &&
    d.error == null &&
    d.detail != null &&
    d.weeks.length > 0;
  useEffect(() => {
    if (freshData?.forbidden) {
      lastGoodRef.current = null; // permission lost: keep nothing
    } else if (isGood(freshData)) {
      lastGoodRef.current = { key: dashboardKey, data: freshData };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshData, dashboardKey]);
  const readFailed =
    dashboard.error != null || freshData?.error === "unavailable";
  const retainedData: Dashboard | null = !readFailed
    ? null
    : isGood(freshData)
      ? freshData // transport error: React Query still holds the last good
      : lastGoodRef.current?.key === dashboardKey
        ? lastGoodRef.current.data
        : null;
  const data = retainedData ?? freshData;
  const detail = data?.detail ?? null;
  const summary = detail?.summary ?? null;
  const isCurrentWeek =
    summary != null && data != null && summary.weekStartMs === data.currentWeekStartMs;
  const weekIndex = data?.weeks.findIndex((w) => w.weekStartMs === summary?.weekStartMs) ?? -1;
  const canGoPrev = weekIndex > 0;
  const canGoNext = data != null && summary != null && !isCurrentWeek;

  // target is the snapshotted failed draft on an exact retry; otherwise the
  // draft as currently typed.
  async function submitDraft(target?: Draft) {
    const submitted = target ?? draft;
    if (!submitted) return;
    const startMs = fromLocalInput(submitted.startLocal);
    const endMs = fromLocalInput(submitted.endLocal);
    if (startMs == null || endMs == null) {
      setFormError("时间填写不完整，请检查开始和结束时间。草稿已保留，补全后再保存。");
      setFormFailureKind("edit");
      setFailedDraft(null);
      return;
    }
    setFormError(null);
    setFormFailureKind(null);
    setFailedDraft(null);
    const payload = {
      category: submitted.category as (typeof CATEGORY_NAMES)[number],
      startMs,
      endMs,
      note: submitted.note.trim(),
    };
    let res;
    try {
      res =
        submitted.entryId == null
          ? await addMutation.mutateAsync({ requestId: submitted.requestId, ...payload })
          : await updateMutation.mutateAsync({
              requestId: submitted.requestId,
              entryId: submitted.entryId,
              baseVersion: submitted.baseVersion ?? undefined,
              ...payload,
            });
    } catch {
      // Fixed copy was set by the mutation's onError. The outcome is unknown
      // (the write may have committed), so the retry must resend this exact
      // draft with the same requestId — the ledger replays, never duplicates.
      setFormFailureKind("retry");
      setFailedDraft(submitted);
      return;
    }
    if (res.ok) {
      setDraft(null);
      setConflictEntry(null);
      setEntryStatus({
        kind: "success",
        text: submitted.entryId == null ? "已保存：已记下这一笔。" : "已保存：修改已保存。",
      });
    } else {
      // Business rejection (ok !== true) is a failure, never success. The
      // draft (and its text) stays exactly as typed; only a conflict swaps
      // in a fresh requestId so the resubmission can go through.
      setFormError(ERROR_TEXT[res.error ?? ""] ?? "保存失败，草稿已保留，可以原样重试。");
      if (res.error === "stale_conflict" && res.entry) {
        // The stored row moved under this draft. Keep the draft untouched,
        // show the current stored row for comparison, and adopt its version
        // as the draft's new base: saving again is then the user's explicit
        // confirmation, never an automatic overwrite or a blind retry.
        setFormFailureKind("confirm");
        setConflictEntry(res.entry);
        setDraft({
          ...submitted,
          requestId: newRequestId(),
          baseVersion: res.entry.version,
        });
      } else if (res.error === "conflict") {
        const fresh = { ...submitted, requestId: newRequestId() };
        setDraft(fresh);
        setFormFailureKind("retry");
        setFailedDraft(fresh);
      } else if (res.error === "deleted" || res.error === "not_found") {
        setFormFailureKind("terminal");
      } else if (
        res.error === "invalid_range" ||
        res.error === "future_interval" ||
        res.error === "forbidden"
      ) {
        setFormFailureKind("edit");
      } else {
        // unavailable or an unknown category: nothing was confirmed saved,
        // the exact draft may be resent with its original requestId.
        setFormFailureKind("retry");
        setFailedDraft(submitted);
      }
    }
  }

  async function confirmDelete(entry: Entry) {
    if (!deleteConfirm || deleteConfirm.id !== entry.id) return;
    setDeleteRowError(null);
    let res;
    try {
      // Same requestId on every attempt of this confirmation, so a retry
      // after a transport failure replays the ledger instead of re-deleting.
      res = await deleteMutation.mutateAsync({
        requestId: deleteConfirm.requestId,
        entryId: entry.id,
      });
    } catch {
      return; // row error + retry were set by the mutation's onError
    }
    if (res.ok) {
      setDeleteConfirm(null);
      // Section-level, so the confirmation survives this row (or the whole
      // list) unmounting when the refetch lands.
      setDeleteStatus({ kind: "success", text: "已保存：已删除这一笔。" });
      if (draft?.entryId === entry.id) {
        setDraft(null);
        setConflictEntry(null);
      }
    } else if (res.error === "deleted" || res.error === "not_found") {
      // Terminal: the row is already gone and will unmount on refetch, so
      // this failure also lives at section level; no retry is offered.
      setDeleteConfirm(null);
      setDeleteStatus({
        kind: "error",
        text: DELETE_ERROR_TEXT[res.error] ?? "删除失败。",
      });
    } else {
      // The row still exists: keep the confirmation open next to the error.
      // Only unavailable / unknown may be resent as-is; forbidden and
      // conflict name their own next step in the copy.
      setDeleteRowError({
        entryId: entry.id,
        text: DELETE_ERROR_TEXT[res.error ?? ""] ?? "删除失败，这一笔没有删除，可以原样重试。",
        retryable: res.error !== "forbidden" && res.error !== "conflict",
      });
    }
  }

  function scrollToId(id: string) {
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  }

  // 「补记一段」: open the existing entry form anchored in the viewed week.
  // If a draft is already open, never clobber it — just scroll to it.
  function openBackfill() {
    if (draft) {
      scrollToId("entry-form");
      return;
    }
    const s = data?.detail?.summary;
    if (!s) return;
    setFormError(null);
    setFormFailureKind(null);
    setFailedDraft(null);
    setEntryStatus(null);
    setDeleteConfirm(null);
    setDeleteRowError(null);
    setConflictEntry(null);
    setDraft(
      draftForWeek(s, s.weekStartMs === data.currentWeekStartMs, Date.now()),
    );
    window.setTimeout(() => scrollToId("entry-form"), 60);
  }

  // target is the snapshotted failed selection on an exact retry.
  async function savePriorities(target?: string[]) {
    const submitted = target ?? priorityDraft;
    if (!submitted) return;
    setPriorityStatus(null);
    setFailedPriorities(null);
    let res;
    try {
      res = await prioritiesMutation.mutateAsync({
        priorities: submitted as (typeof CATEGORY_NAMES)[number][],
      });
    } catch {
      setFailedPriorities(submitted); // fixed copy set by onError
      return;
    }
    if (res.ok) {
      setPriorityDraft(null);
      setPriorityStatus({ kind: "success", text: "已保存：本周重点已保存。" });
    } else {
      // Selection stays exactly as checked. setPriorities is an upsert with
      // no idempotency key, so resending the same selection is safe — except
      // forbidden, where a retry cannot succeed and none is offered.
      setPriorityStatus({
        kind: "error",
        text: ERROR_TEXT[res.error ?? ""] ?? "保存失败，重点选择已保留，可以原样重试。",
      });
      if (res.error !== "forbidden") setFailedPriorities(submitted);
    }
  }

  if (dashboard.isPending) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto max-w-2xl px-4 py-16 text-center text-sm text-[var(--dim)]">
          <p role="status" className="font-medium text-[var(--text)]">
            <span aria-hidden="true">◐ </span>加载中：正在读取
            {detailWeekMs
              ? `${fmtDate(detailWeekMs)}起那一周`
              : "本周"}
            的时间记录与覆盖汇总、自述重点、最近 12 周积累…
          </p>
          <p className="mt-2">
            读取完成前不显示任何数字——现在还不知道有没有记录，未知不写成 0，也不先闪一个空账本。
          </p>
          <Provenance surface="加载状态">
            <p>
              来源：页面正在等待本账本的 getDashboard 返回；此时还没有可显示的【原始记录】、【派生值】、【自设值】，也没有【推断值】或【计划值】。公式：无，只是请求尚未完成的文字状态。当前缺失项：整页数据尚未返回，返回前不作任何结论。
            </p>
          </Provenance>
        </main>
      </div>
    );
  }

  if ((readFailed && !retainedData) || !data) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto max-w-2xl px-4 py-16 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--text)]">
            <span aria-hidden="true">⚠ </span>账本暂时打不开。
          </p>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            读取失败：
            {freshData?.error === "unavailable"
              ? "服务端返回账本暂时不可用"
              : "这次读取请求没有成功"}
            ，手边也没有上次成功读取的数据可以保留。这不是「没有记录」——账本里有没有数据、记了什么，现在都无法确认，所以这里不显示 0，也不显示空账本。
          </p>
          <button
            type="button"
            onClick={() => dashboard.refetch()}
            className="mt-4 min-h-11 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm"
          >
            {dashboard.isFetching
              ? "◐ 正在重新读取…"
              : "重新读取账本（只读，不会写入）"}
          </button>
          <Provenance surface="账本不可用状态">
            <p>
              来源与判定：getDashboard 请求失败或服务端返回固定的 unavailable 类别、且手边没有同一查询上次成功读取的数据可保留时显示本状态；有旧数据时改为保留旧数据并在页首明示读取失败与真实读取时刻。重试只重新运行同一只读查询，不触发任何写入；不读取外部数据。公式：无数值公式，服务端把意外异常整体换成固定类别，不把异常原文送到页面。
            </p>
            <p>
              当前缺失项：全部记录与汇总都未显示；具体失败原因未记录/无法确认。本表面没有【原始记录】、【派生值】、【推断值】、【计划值】或【自设值】，状态由「⚠」符号加文字表达，不只靠颜色。
            </p>
          </Provenance>
        </main>
      </div>
    );
  }

  if (data.forbidden) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto max-w-2xl px-4 py-16 text-center">
          <p className="font-[family-name:var(--font-ledger)] text-lg text-[var(--text)]">
            <span aria-hidden="true">⊘ </span>无权限：这本时间账本只对所有者开放
          </p>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            当前身份无权查看或记录。这不是空账本，也不是读取失败：服务端没有返回任何记录、重点或汇总，记录与修改的控件也不会出现在这里。
          </p>
          <Provenance surface="无权查看状态">
            <p>
              来源与判定：服务端只在当前查看者是所有者时才查账本；非所有者、匿名或查看者缺失都返回 forbidden 且零数据，页面只在收到 forbidden 时显示本状态；返回不完整另有「数据不完整」状态，读取失败另有「读取失败」状态。公式：无数值公式。
            </p>
            <p>
              当前缺失项：记录、重点与全部汇总均未返回，页面无法确认账本里是否有数据。本表面没有【原始记录】、【派生值】、【推断值】、【计划值】或【自设值】。
            </p>
          </Provenance>
        </main>
      </div>
    );
  }

  if (!detail || !summary || data.weeks.length === 0) {
    // L2.4: a return arrived and is neither forbidden nor unavailable, but
    // the week detail/summary/weeks are missing — damaged or unparseable
    // data. Its own state: never an empty ledger, never 0.
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto max-w-2xl px-4 py-16 text-center">
          <p role="alert" className="text-sm font-medium text-[var(--text)]">
            <span aria-hidden="true">✕ </span>数据不完整：这次返回缺少周详情或周汇总，无法解析。
          </p>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            读取有返回，但内容不完整——这不是「还没有记录」，也不能当作 0 或空账本显示。账本里原有的数据没有被改动，可以只读地重新读取一次。
          </p>
          <button
            type="button"
            onClick={() => dashboard.refetch()}
            className="mt-4 min-h-11 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm"
          >
            {dashboard.isFetching
              ? "◐ 正在重新读取…"
              : "重新读取账本（只读，不会写入）"}
          </button>
        </main>
      </div>
    );
  }

  const nowMs = data.nowMs;
  const categories = summary.byCategory;
  const hasRecords = summary.hasRecords;
  const covState = coverageStateOf(hasRecords, detail.uncoveredElapsedMinutes);
  const shownEntries = categoryFilter
    ? detail.entries.filter((e) => e.category === categoryFilter)
    : detail.entries;
  const maxCatMinutes = Math.max(1, ...categories.map((c) => c.minutes));
  const editingPriorities = priorityDraft !== null;
  // Record list default: the most recent 5 (entries arrive oldest → newest);
  // "查看全部" reveals the rest. The cap applies to whatever the category
  // filter leaves visible.
  const visibleEntries = showAllEntries
    ? shownEntries
    : shownEntries.slice(-5);
  const missingCategories = CATEGORY_NAMES.filter(
    (c) => !categories.some((x) => x.category === c),
  );
  const missingPriorities = detail.priorityMinutes.filter((x) => x.minutes <= 0);
  // L2.4 partial data: records whose category is outside the fixed eight
  // still count into coverage and the share denominator server-side, but
  // have no category row — named, never silently dropped.
  const unknownCategoryEntries = detail.entries.filter(
    (e) => !(CATEGORY_NAMES as readonly string[]).includes(e.category),
  );

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-2xl px-4 pb-16">
        {/* L2.4: a failed re-read keeps the last good dashboard on screen,
            labeled with its real read time (no invented freshness verdict);
            an in-flight re-read says so instead of silently swapping data.
            Retry re-runs the same read query only. */}
        {retainedData ? (
          <div
            role="alert"
            className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 text-sm leading-relaxed"
          >
            <p className="font-medium">
              <span aria-hidden="true">⚠ </span>重新读取失败，下方保留的是上次成功读取的数据
            </p>
            <p className="mt-1 text-[var(--dim)]">
              这份数据读取于 {fmtDateTime(retainedData.nowMs)}（洛杉矶时间），不保证是账本此刻的状态；这次失败没有改动账本里的任何记录。
            </p>
            <button
              type="button"
              onClick={() => dashboard.refetch()}
              className="mt-2 min-h-11 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
            >
              {dashboard.isFetching
                ? "◐ 正在重新读取…"
                : "重新读取账本（只读，不会写入）"}
            </button>
          </div>
        ) : dashboard.isFetching ? (
          <p role="status" className="mt-4 text-sm text-[var(--dim)]">
            <span aria-hidden="true">◐ </span>正在重新读取账本…下方仍是上一次读取的数据（读取于{" "}
            {fmtDateTime(nowMs)}，洛杉矶时间）。
          </p>
        ) : null}
        {/* ---- Week heading: fixed facts about this page's window ---- */}
        <header className="pt-6">
          <p className="text-xs tracking-wide text-[var(--dim)]">
            洛杉矶时间（America/Los_Angeles）· 周一到周日 · 全部为手动记录
          </p>
          <h1 className="mt-1.5 font-[family-name:var(--font-ledger)] text-3xl leading-tight">
            {labelToShort(summary.startLabel)} – {labelToShort(summary.endLabel)}
            {isCurrentWeek ? " · 本周" : ""}
          </h1>
          <p className="mt-1.5 text-sm text-[var(--dim)]">
            {isCurrentWeek ? (
              <>
                截至 {fmtDate(nowMs)}（{laWeekdayDtf.format(new Date(nowMs))}）
                {laTimeDtf.format(new Date(nowMs))} · 本周共有 {summary.totalHours} 小时
                {summary.totalHours !== 168
                  ? "（夏令时切换周，实际不是 168 小时）"
                  : "（普通周参照）"}
              </>
            ) : (
              <>这一周已经结束 · 当周共有 {summary.totalHours} 小时</>
            )}
          </p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            本页数据读取于 {fmtDateTime(nowMs)}（洛杉矶时间）。代码里没有新鲜度阈值，这里只标明真实读取时刻，不判定新旧、不过期作废。
          </p>
          <nav aria-label="切换周" className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={!canGoPrev}
              onClick={() => {
                const prev = data.weeks[weekIndex - 1];
                if (prev) {
                  setCategoryFilter(null);
                  setDetailWeekMs(prev.weekStartMs);
                }
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm disabled:opacity-40"
            >
              ← 上一周
            </button>
            <button
              type="button"
              disabled={isCurrentWeek}
              onClick={() => {
                setCategoryFilter(null);
                setDetailWeekMs(undefined);
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm disabled:opacity-40"
            >
              回到本周
            </button>
            <button
              type="button"
              disabled={!canGoNext}
              onClick={() => {
                const next = data.weeks[weekIndex + 1];
                if (next) {
                  setCategoryFilter(null);
                  setDetailWeekMs(
                    next.weekStartMs === data.currentWeekStartMs
                      ? undefined
                      : next.weekStartMs,
                  );
                }
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm disabled:opacity-40"
            >
              下一周 →
            </button>
          </nav>
          <Provenance surface="周窗口与截止时刻">
            <p>
              来源与窗口：服务端按 America/Los_Angeles 把所选时刻归入周一 00:00 到下周一 00:00 的本地周；标题日期是该周周一与周日。页面导航只含含本周在内的最近 12 周，未来周不提供；「截至」是本次 getDashboard 在服务端执行时的当前时刻，不是记录的最后修改时间。
            </p>
            <p>
              【派生值】公式：本周总小时 =（下周一本地零点 − 本周一本地零点）÷ 3,600,000 毫秒，不硬编码 168，所以夏令时切换周可为 167 或 169 小时；本数不做显示取整。标题与截止时刻不含【原始记录】，也没有【推断值】、【计划值】或【自设值】。
            </p>
            <p>
              当前缺失项：
              {isCurrentWeek
                ? `本周尚未到来的 ${fmtHours(detail.notYetMinutes)} 还没有发生，不能当作未记录；`
                : "这一周已经结束，没有尚未到来的部分；"}
              记录的录入设备与录入渠道未记录/无法确认。
            </p>
          </Provenance>
        </header>

        {/* ---- Hero: coverage state (zero / partial / full) ---- */}
        <section aria-label="本周覆盖状态" className="mt-8">
          <p className="text-sm text-[var(--dim)]">已记录覆盖（时间轴并集）</p>
          {covState === "zero" ? (
            <>
              <p className="mt-1 font-[family-name:var(--font-ledger)] text-3xl leading-snug">
                ○ {isCurrentWeek ? "本周还没有时间记录" : "这一周没有时间记录"}
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                账本已读取成功，这一周确实还没有任何时间记录——不是读取失败，也不是筛选结果。没有记录只表示还没记进这本时间账本，不等于没有训练、没有陪伴或什么都没做——训练和陪伴不会因为没记在这里就不存在。从补记第一段开始即可。
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 font-[family-name:var(--font-ledger)] text-5xl tabular-nums">
                {fmtHours(summary.coverageMinutes)}
              </p>
              <p className="mt-1.5 text-sm text-[var(--dim)]">
                {covState === "full" ? (
                  <>
                    ● 已完整覆盖（
                    {isCurrentWeek
                      ? `截至 ${fmtDateTime(nowMs)}，已过去的时间全部有记录`
                      : "整周全部有记录"}
                    ）· 共 {detail.entries.length} 笔记录
                  </>
                ) : (
                  <>
                    ◐ 部分覆盖（
                    {isCurrentWeek ? `截至 ${fmtDateTime(nowMs)}` : "整周已结束"}）· 共{" "}
                    {detail.entries.length} 笔记录 · 只统计记下来的时间，不外推到整周
                  </>
                )}
              </p>
            </>
          )}
          {/* Next steps: only check/backfill or open the records — no
              inference from a missing category, no plan changes. */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-sm text-[var(--dim)]">下一步：</span>
            {covState !== "full" ? (
              <button
                type="button"
                onClick={openBackfill}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
              >
                补记一段
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => scrollToId("uncovered-block")}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
            >
              检查未覆盖时段
            </button>
            {covState === "full" ? (
              <button
                type="button"
                onClick={() => scrollToId("week-entries")}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                查看本周记录
              </button>
            ) : null}
            {covState === "full" ? (
              <button
                type="button"
                onClick={openBackfill}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                补记一段
              </button>
            ) : null}
          </div>
          <Provenance surface="已记录覆盖与覆盖状态">
            <p>
              来源与窗口：只用本账本手动保存的【原始记录】（分类、开始、结束、备注），裁剪到所选洛杉矶周周一 00:00 到下周一 00:00；不从训练、健康、日历或其他 app 补数据。跨周记录只把落在本周的部分计入覆盖，但笔数按与本周有交集的记录数。
            </p>
            <p>
              【派生值】公式：覆盖 = 裁剪后全部区间在时间轴上的并集分钟数，重叠分钟只算一次。状态判定：无交集记录为「○ 没有记录」；有记录且已过去部分的未覆盖不超过 1 秒（1/60 分钟浮点容差）为「● 已完整覆盖」；其余为「◐ 部分覆盖」，符号与文字同时表达。时长显示：不超过 0 显示 0 小时，少于 60 分钟四舍五入到整分钟，60 分钟及以上四舍五入到 0.1 小时。
            </p>
            <p>
              当前缺失项：
              {!hasRecords
                ? "本周没有任何交集记录，八个分类全部缺失；"
                : detail.uncoveredElapsedMinutes == null
                  ? "本周尚未开始，已过去部分的未覆盖无法计算；"
                  : `已过去部分仍有 ${fmtHours(detail.uncoveredElapsedMinutes)} 未覆盖；`}
              无记录的分类为{missingCategories.length > 0 ? missingCategories.join("、") : "无"}。没记下的时间不猜测用途，本表面没有【推断值】、【计划值】或【自设值】。
            </p>
          </Provenance>
        </section>

        {/* ---- Uncovered time: one-line summary under the hero; the two
            cards' explanations live in the expand ---- */}
        <section id="uncovered-block" aria-label="记录未覆盖时间" className="mt-6 scroll-mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-sm">
              <span className="text-[var(--dim)]">未覆盖（已过去、没记下）</span>{" "}
              <span className="tabular-nums">
                {detail.uncoveredElapsedMinutes == null
                  ? "—（本周尚未开始）"
                  : fmtHours(detail.uncoveredElapsedMinutes)}
              </span>
              {isCurrentWeek ? (
                <>
                  <span className="text-[var(--dim)]"> · 本周尚未到来（还没发生）</span>{" "}
                  <span className="tabular-nums">{fmtHours(detail.notYetMinutes)}</span>
                </>
              ) : null}
            </p>
            <button
              type="button"
              aria-expanded={uncoveredOpen}
              onClick={() => setUncoveredOpen((v) => !v)}
              className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-sm"
            >
              {uncoveredOpen ? "收起说明" : "这是什么意思"}
            </button>
          </div>
          {uncoveredOpen ? (
            <div className="mt-2 space-y-2 text-xs leading-relaxed text-[var(--dim)]">
              <p>
                「未覆盖」是
                {isCurrentWeek
                  ? "截至当前、已经过去但没有记录覆盖的时间"
                  : "这一周没有记录覆盖的部分"}
                。它只表示这段时间没有留下记录，不代表空闲、休息或浪费——没记下来的时间就是没记下来，仅此而已。
              </p>
              {isCurrentWeek ? (
                <p>
                  「本周尚未到来」是还没发生的时间，不算未记录。
                </p>
              ) : null}
            </div>
          ) : null}
          <Provenance surface="未覆盖与尚未到来">
            <p>
              来源与窗口：所选洛杉矶周窗口、本次请求时服务端当前时刻，以及本账本【原始记录】的时间轴并集。未覆盖只看已经过去的部分；尚未到来只在本周显示。
            </p>
            <p>
              【派生值】公式：未覆盖 = max(0,（min(现在, 周末) − 周一零点）÷ 60,000 − 该已过去窗口内的记录并集分钟数)；尚未到来 = max(0,（周末 − max(现在, 周一零点)）÷ 60,000)。周尚未开始时未覆盖返回空值并显示「—」，不冒充 0。时长按少于 60 分钟取整分钟、60 分钟及以上取 0.1 小时显示。
            </p>
            <p>
              当前缺失项：
              {detail.uncoveredElapsedMinutes == null
                ? "本周尚未开始，未覆盖未知；"
                : `未覆盖 ${fmtHours(detail.uncoveredElapsedMinutes)}；`}
              {isCurrentWeek ? `尚未到来 ${fmtHours(detail.notYetMinutes)}。` : "过去周不显示尚未到来。"}
              返回数据没有单独的缺口时段清单，缺口里实际做了什么未记录/无法确认；本表面没有【推断值】、【计划值】或【自设值】。
            </p>
          </Provenance>
        </section>

        {/* ---- Block 1: recorded time by category ---- */}
        <section aria-label="已记录时间" className="mt-10">
          <h2 className="font-[family-name:var(--font-ledger)] text-xl">已记录时间</h2>
          {hasRecords ? (
            <>
              <p className="mt-2 text-xs text-[var(--dim)]">
                点某个分类，下面的记录列表只显示该分类；本周的覆盖、占比与起止不变。
              </p>
              <ul className="mt-3 space-y-3">
                {categories.map((c) => (
                  <li key={c.category}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <button
                        type="button"
                        aria-pressed={categoryFilter === c.category}
                        aria-label={`只看「${c.category}」的记录`}
                        onClick={() => {
                          if (categoryFilter === c.category) {
                            setCategoryFilter(null);
                          } else {
                            setCategoryFilter(c.category);
                            window.setTimeout(() => scrollToId("week-entries"), 60);
                          }
                        }}
                        className={`rounded-md text-left underline underline-offset-4 ${
                          categoryFilter === c.category
                            ? "font-semibold decoration-2"
                            : "decoration-dotted"
                        }`}
                      >
                        <span aria-hidden="true">{CATEGORY_META[c.category]?.symbol} </span>
                        {c.category}
                        {categoryFilter === c.category ? (
                          <span className="text-[var(--accent-soft)]"> · 过滤中 ✓</span>
                        ) : null}
                      </button>
                      <span className="tabular-nums">
                        {fmtHours(c.minutes)}
                        <span className="text-[var(--dim)]">
                          {" "}
                          · 占已记录时间 {fmtPct(c.minutes, summary.categorySumMinutes)}
                        </span>
                      </span>
                    </div>
                    <div
                      className="mt-1 h-2 rounded-full bg-[var(--surface-alt)]"
                      role="img"
                      aria-label={`${c.category} 已记录 ${fmtHours(c.minutes)}`}
                    >
                      <div
                        className="h-2 rounded-full"
                        style={{
                          width: `${(c.minutes / maxCatMinutes) * 100}%`,
                          background: CATEGORY_META[c.category]?.color,
                        }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
                「占已记录时间」的分母是全部已记录的分类时长之和，不是整周。
                {summary.overlapMinutes > 0 ? (
                  <>
                    {" "}
                    本周有 {fmtHours(summary.overlapMinutes)}
                    的重叠：同一段时间被记进了不止一个分类，分类时长各算各的、不可相加；上方覆盖时长按时间轴并集计算，没有重复计。
                  </>
                ) : (
                  <> 本周各分类没有时间重叠。</>
                )}
              </p>
              {covState === "partial" ||
              missingCategories.length > 0 ||
              unknownCategoryEntries.length > 0 ? (
                <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
                  <span aria-hidden="true">◐ </span>
                  {covState === "full"
                    ? "已过去的时间全部有记录"
                    : "部分数据"}
                  ：
                  {detail.uncoveredElapsedMinutes != null &&
                  detail.uncoveredElapsedMinutes > 1 / 60
                    ? `已过去的时间还有 ${fmtHours(detail.uncoveredElapsedMinutes)} 未覆盖；`
                    : ""}
                  {missingCategories.length > 0
                    ? covState === "full"
                      ? `以下分类这一周确实没有记录：${missingCategories.join("、")}；`
                      : `本周无记录的分类：${missingCategories.join("、")}（缺失不显示为 0 小时或 0%）；`
                    : ""}
                  {unknownCategoryEntries.length > 0
                    ? `另有 ${unknownCategoryEntries.length} 笔记录的分类无法识别（不在固定八类里），它们计入覆盖与占比分母，但没有单独的分类行；`
                    : ""}
                  {covState === "partial"
                    ? "未覆盖时段实际做了什么、整周的真实占比都无法判断——上方占比只按已记录时间算，不硬凑结论。"
                    : "上方占比只按已记录时间算。"}
                </p>
              ) : null}
            </>
          ) : (
            <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              <span aria-hidden="true">○ </span>
              本周无记录（账本读取成功）：分类占比：暂无可计算记录，八个分类全部缺失，缺失不显示为 0 小时或
              0%。记下第一笔后，这里会按「占已记录时间」显示各分类占比。
            </p>
          )}
          <Provenance surface="分类时长占比与重叠">
            <p>
              来源与窗口：本账本【原始记录】裁剪到所选洛杉矶周后，按固定八个分类汇总；只列裁剪后时长大于 0 的分类。没有外部数据，也不把未覆盖时间分摊给任何分类。
            </p>
            <p>
              【派生值】公式：分类时长 = 该分类裁剪后区间分钟数的原始相加，重叠不去重；占已记录时间 = 分类时长 ÷ 全部分类时长之和 × 100，四舍五入到整数百分比，分母不是整周，分母为 0 时不计算占比。重叠差额 = max(0, 全部分类时长之和 − 时间轴并集覆盖)，同分类记录互相重叠也会计入这个差额。横条宽度 = 该分类时长 ÷ 本周最大分类时长 × 100，只作相对长短；时长少于 60 分钟取整分钟、60 分钟及以上取 0.1 小时。
            </p>
            <p>
              当前缺失项：
              {hasRecords
                ? `无记录分类：${missingCategories.length > 0 ? missingCategories.join("、") : "无"}；重叠差额 ${fmtHours(summary.overlapMinutes)}。`
                : "本周无记录，分类时长与占比都无法计算，八个分类全部缺失。"}
              本表面没有【推断值】、【计划值】或【自设值】，分类同时用符号、名称与数字表达，不只靠颜色。
            </p>
          </Provenance>

          {/* Entry form */}
          {draft ? (
            <form
              id="entry-form"
              className="mt-5 scroll-mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void submitDraft();
              }}
            >
              <p className="font-[family-name:var(--font-ledger)] text-base">
                {draft.entryId == null ? "记一笔时间" : "修改这笔记录"}
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                草稿只存在本页，点「保存记录」并看到「✓ 已保存」前不会入库，关掉页面即消失。
              </p>
              <div className="mt-3 grid gap-3">
                <label className="grid gap-1 text-sm">
                  <span className="text-[var(--dim)]">分类</span>
                  <select
                    aria-label="分类"
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                  >
                    {CATEGORY_NAMES.map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_META[c]?.symbol} {c}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="grid gap-1 text-sm">
                    <span className="text-[var(--dim)]">开始（洛杉矶时间）</span>
                    <input
                      aria-label="开始时间"
                      type="datetime-local"
                      value={draft.startLocal}
                      onChange={(e) => setDraft({ ...draft, startLocal: e.target.value })}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    <span className="text-[var(--dim)]">结束（洛杉矶时间）</span>
                    <input
                      aria-label="结束时间"
                      type="datetime-local"
                      value={draft.endLocal}
                      onChange={(e) => setDraft({ ...draft, endLocal: e.target.value })}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                    />
                  </label>
                </div>
                <label className="grid gap-1 text-sm">
                  <span className="text-[var(--dim)]">备注（可空）</span>
                  <input
                    {...FIELDS.addEntry.note}
                    aria-label="备注"
                    value={draft.note}
                    onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                  />
                </label>
              </div>
              {formError ? (
                <p role="alert" className="mt-3 text-sm font-medium text-[var(--danger)]">
                  <span aria-hidden="true">⚠ </span>
                  {formError}
                </p>
              ) : null}
              {conflictEntry && draft.entryId != null ? (
                <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] p-3 text-sm">
                  <p className="font-medium">当前存行（已保存的版本）</p>
                  <p className="mt-1 tabular-nums">
                    <span aria-hidden="true">
                      {CATEGORY_META[conflictEntry.category]?.symbol}{" "}
                    </span>
                    {conflictEntry.category} · {fmtDateTime(conflictEntry.startMs)}{" "}
                    – {fmtDateTime(conflictEntry.endMs)}
                    {conflictEntry.note ? ` · ${conflictEntry.note}` : ""}
                  </p>
                  <p className="mt-1.5 leading-relaxed text-[var(--dim)]">
                    你的草稿还在上面的表单里，没有被改动。核对后点「保存记录」按草稿覆盖存行；或先把草稿改成存行内容再保存。
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft({
                        ...draft,
                        category: conflictEntry.category,
                        startLocal: toLocalInput(conflictEntry.startMs),
                        endLocal: toLocalInput(conflictEntry.endMs),
                        note: conflictEntry.note,
                        baseVersion: conflictEntry.version,
                      });
                      setConflictEntry(null);
                      setFormError(null);
                    }}
                    className="mt-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1"
                  >
                    把草稿改成存行内容
                  </button>
                </div>
              ) : null}
              <div className="mt-4 flex gap-2">
                <button
                  type="submit"
                  disabled={addMutation.isPending || updateMutation.isPending}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
                >
                  {addMutation.isPending || updateMutation.isPending
                    ? "◐ 保存中…"
                    : "保存记录"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setFormError(null);
                    setFormFailureKind(null);
                    setFailedDraft(null);
                    setConflictEntry(null);
                  }}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                >
                  取消
                </button>
              </div>
              {formFailureKind === "retry" && failedDraft === draft ? (
                <button
                  type="button"
                  disabled={addMutation.isPending || updateMutation.isPending}
                  onClick={() => void submitDraft(failedDraft)}
                  className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium disabled:opacity-50"
                >
                  重试保存（按刚才失败的内容原样重发）
                </button>
              ) : null}
              {formFailureKind === "terminal" && draft.entryId != null ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraft({
                      ...draft,
                      requestId: newRequestId(),
                      entryId: null,
                      baseVersion: null,
                    });
                    setFormError(null);
                    setFormFailureKind(null);
                    setConflictEntry(null);
                  }}
                  className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium"
                >
                  改为新的一笔（保留草稿内容）
                </button>
              ) : null}
              <Provenance surface="记录表单校验与冲突判定">
                <p>
                  来源：你在这张表单里填的分类、洛杉矶开始/结束时间与备注，保存后才成为【原始记录】。新记录预填只是表单默认值（本周为打开表单前 1 小时到打开时刻；过去周为该周周一 09:00–10:00），修改时预填当前存行；预填不是【计划值】，保存前不入库。备注可空、保存时去掉首尾空白、最长 500 字；时间只填到分钟。
                </p>
                <p>
                  校验与判定：服务端要求分类属于固定八类、结束晚于开始、单条不超过 31 天，且开始与结束都不晚于服务端现在加 60 秒时钟容差。修改还带打开时读到的修订版号，存行已变动或没带版号就返回冲突并零写入，上方「当前存行」即服务端现存【原始记录】；同一提交键重复到达只回放原结果、不重复记账。表单本身不算时长结论，没有【派生值】、【推断值】或【自设值】。
                </p>
                <p>
                  当前缺失项：{draft.note.trim() ? "备注已填；" : "备注未填（可空）；"}
                  秒数不在表单里，夏令时重复或不存在的本地时刻代码不单独提示，所选偏移未记录/无法确认；若上方有错误，草稿保留、未保存部分不会进入汇总。
                </p>
              </Provenance>
            </form>
          ) : (
            <button
              type="button"
              onClick={openBackfill}
              className="mt-5 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-medium text-[var(--on-accent)]"
            >
              {hasRecords ? "＋ 记一笔时间" : "补记一段"}
            </button>
          )}

          {/* L2.3 saved/failed state for add/update/delete, at section
              level: survives the form, the row, or the whole list
              unmounting when the refetch lands. */}
          {entryStatus ? <MutationNotice notice={entryStatus} /> : null}
          {deleteStatus ? <MutationNotice notice={deleteStatus} /> : null}
          {entryStatus || deleteStatus ? (
            <Provenance surface="操作结果通知">
              <p>
                来源与判定：保存、删除或保存重点的服务端返回，状态显示在各自操作处：进行中按钮带「◐」并写明正在保存或删除，返回 ok 时才显示「✓ 已保存」；返回类型化错误（ok 不是 true）、或请求本身失败时显示「⚠」加固定中文说明，状态不只靠颜色。公式：无数值公式，本通知不重新计算任何时长。
              </p>
              <p>
                当前缺失项：若为暂时不可用，具体异常原因不会送到页面，未记录/无法确认；失败时草稿或当前选择按原样保留，可原样重试的会给出重试按钮，已删除等终局拒绝会明说重试不会成功与正确下一步。本表面不显示【原始记录】数值，也没有【派生值】、【推断值】、【计划值】或【自设值】。
              </p>
            </Provenance>
          ) : null}

          {/* This week's records (the interval list the category filter
              narrows — week, cutoff and timezone are untouched) */}
          {detail.entries.length > 0 ? (
            <div id="week-entries" className="scroll-mt-4">
              <div className="mt-5 flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium">本周记录</p>
                {categoryFilter ? (
                  <span className="text-xs text-[var(--accent-soft)]">
                    过滤中：只显示「{categoryFilter}」
                  </span>
                ) : null}
              </div>
              {categoryFilter ? (
                <div
                  role="status"
                  className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
                >
                  <span>
                    过滤中：只显示「{categoryFilter}」的记录（{shownEntries.length}{" "}
                    笔）· 仍是 {labelToShort(summary.startLabel)} –{" "}
                    {labelToShort(summary.endLabel)} 这一周 · 洛杉矶时间
                  </span>
                  <button
                    type="button"
                    onClick={() => setCategoryFilter(null)}
                    className="shrink-0 rounded-md border border-[var(--border)] px-2.5 py-1"
                  >
                    回到全部
                  </button>
                </div>
              ) : null}
              {categoryFilter && shownEntries.length === 0 ? (
                <p role="status" className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
                  <span aria-hidden="true">⊙ </span>筛选无符合项：这一周共有{" "}
                  {detail.entries.length} 笔记录，但没有「{categoryFilter}
                  」的记录——这是当前筛选的结果，不是这一周没有记录。点上方「回到全部」即可看到全部记录。
                </p>
              ) : null}
              <ul className="mt-3 divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {visibleEntries.map((e) => (
                <li key={e.id} className="py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-medium">
                      <span aria-hidden="true">{CATEGORY_META[e.category]?.symbol} </span>
                      {e.category}
                      <span className="tabular-nums text-[var(--dim)]">
                        {" "}
                        · {fmtHours((e.endMs - e.startMs) / 60_000)}
                      </span>
                    </p>
                    <div className="flex shrink-0 gap-2 text-sm">
                      <button
                        type="button"
                        aria-label={`修改记录 ${e.category} ${fmtDateTime(e.startMs)}`}
                        onClick={() => {
                          setFormError(null);
                          setFormFailureKind(null);
                          setFailedDraft(null);
                          setEntryStatus(null);
                          setDeleteConfirm(null);
                          setDeleteRowError(null);
                          setConflictEntry(null);
                          setDraft({
                            requestId: newRequestId(),
                            entryId: e.id,
                            baseVersion: e.version,
                            category: e.category,
                            startLocal: toLocalInput(e.startMs),
                            endLocal: toLocalInput(e.endMs),
                            note: e.note,
                          });
                        }}
                        className="rounded-md border border-[var(--border)] px-2.5 py-1"
                      >
                        修改
                      </button>
                      <button
                        type="button"
                        aria-label={`删除记录 ${e.category} ${fmtDateTime(e.startMs)}`}
                        onClick={() => {
                          setDeleteStatus(null);
                          setDeleteRowError(null);
                          setDeleteConfirm({ id: e.id, requestId: newRequestId() });
                        }}
                        className="rounded-md border border-[var(--border)] px-2.5 py-1"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  <p className="mt-0.5 text-sm tabular-nums text-[var(--dim)]">
                    {fmtDateTime(e.startMs)} – {fmtDateTime(e.endMs)}
                    {e.note ? ` · ${e.note}` : ""}
                  </p>
                  {deleteConfirm?.id === e.id ? (
                    <div className="mt-2 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">
                          <span aria-hidden="true">⚠ </span>确定删除这一笔？
                        </span>
                        <button
                          type="button"
                          disabled={deleteMutation.isPending}
                          onClick={() => void confirmDelete(e)}
                          className="rounded-md bg-[var(--danger)] px-2.5 py-1 font-medium text-[var(--on-danger)] disabled:opacity-50"
                        >
                          {deleteMutation.isPending
                            ? "◐ 删除中…"
                            : deleteRowError?.entryId === e.id && deleteRowError.retryable
                              ? "重试删除（原样重发）"
                              : "确认删除"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteConfirm(null);
                            setDeleteRowError(null);
                          }}
                          className="rounded-md border border-[var(--border)] px-2.5 py-1"
                        >
                          不删了
                        </button>
                      </div>
                      {deleteRowError?.entryId === e.id ? (
                        <p role="alert" className="mt-2 font-medium text-[var(--danger)]">
                          <span aria-hidden="true">⚠ </span>
                          {deleteRowError.text}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
              </ul>
              {shownEntries.length > 5 ? (
                <button
                  type="button"
                  aria-expanded={showAllEntries}
                  onClick={() => setShowAllEntries((v) => !v)}
                  className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm"
                >
                  {showAllEntries
                    ? "收起，只看最近 5 笔"
                    : `查看全部 ${shownEntries.length} 笔`}
                </button>
              ) : null}
              <Provenance surface="本周记录列表与过滤">
                <p>
                  来源与窗口：本账本里与所选洛杉矶周有交集的【原始记录】，按开始时刻从早到晚返回；分类、开始、结束、备注原样显示（时刻换算为洛杉矶时间）。跨周记录会整条出现，列表时长不裁剪，所以可大于它计入本周汇总的部分。
                </p>
                <p>
                  【派生值】公式：单笔时长 =（结束 − 开始）÷ 60,000 分钟，少于 60 分钟取整分钟、60 分钟及以上取 0.1 小时。分类过滤只按分类名精确筛选本列表，不改上方汇总；默认只显示筛选后按开始时刻排序的最后 5 笔，「查看全部」才显示其余。
                </p>
                <p>
                  当前缺失项：本周共 {detail.entries.length} 笔，
                  {categoryFilter
                    ? `过滤「${categoryFilter}」后 ${shownEntries.length} 笔，`
                    : "未过滤，"}
                  当前显示 {visibleEntries.length} 笔、折叠隐藏 {shownEntries.length - visibleEntries.length} 笔；无记录分类：
                  {missingCategories.length > 0 ? missingCategories.join("、") : "无"}。创建/修改时刻与录入渠道不在返回数据里，未记录/无法确认；本表面没有【推断值】、【计划值】或【自设值】。
                </p>
              </Provenance>
            </div>
          ) : null}
        </section>

        {/* ---- Stated priorities vs recorded time (facts only) ---- */}
        <section aria-label="自述重点与实际记录对照" className="mt-12">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-[family-name:var(--font-ledger)] text-xl">我本周想重视什么</h2>
            {editingPriorities ? (
              <div className="flex gap-2 text-sm">
                <button
                  type="button"
                  disabled={prioritiesMutation.isPending}
                  onClick={() => void savePriorities()}
                  className="rounded-md bg-[var(--accent)] px-3 py-1 font-medium text-[var(--on-accent)] disabled:opacity-50"
                >
                  {prioritiesMutation.isPending ? "◐ 保存中…" : "保存重点"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPriorityDraft(null);
                    setPriorityStatus(null);
                    setFailedPriorities(null);
                  }}
                  className="rounded-md border border-[var(--border)] px-3 py-1"
                >
                  取消
                </button>
              </div>
            ) : data.priorities.length > 0 ? (
              <button
                type="button"
                aria-expanded={prioritiesOpen}
                onClick={() => setPrioritiesOpen((v) => !v)}
                className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
              >
                {prioritiesOpen ? "收起对照" : "展开对照"}
              </button>
            ) : null}
          </div>

          {priorityStatus ? <MutationNotice notice={priorityStatus} /> : null}
          {data.prioritiesUnreadable && data.priorities.length > 0 && !editingPriorities ? (
            <p role="alert" className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              <span aria-hidden="true">◐ </span>
              部分数据：重点设置里有无法识别的内容，下方只显示读得出的重点；读不出的部分选了什么无法确认，重新勾选并保存可修复。
            </p>
          ) : null}
          {failedPriorities !== null && failedPriorities === priorityDraft ? (
            <button
              type="button"
              disabled={prioritiesMutation.isPending}
              onClick={() => void savePriorities(failedPriorities)}
              className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              重试保存重点（按刚才失败的选择原样重发）
            </button>
          ) : null}
          {editingPriorities ? (
            <fieldset className="mt-3">
              <legend className="text-sm text-[var(--dim)]">
                勾选现阶段想优先投入时间的分类（这是你的自述重点，只用来和实际记录对照，不打分、不排名；勾选只存在本页，点「保存重点」并看到「✓ 已保存」前不会保存）
              </legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {CATEGORY_NAMES.map((c) => {
                  const checked = priorityDraft.includes(c);
                  return (
                    <label
                      key={c}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm ${
                        checked
                          ? "border-[var(--accent)] bg-[var(--surface-alt)] font-medium"
                          : "border-[var(--border)]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`重点分类 ${c}`}
                        checked={checked}
                        onChange={(e) =>
                          setPriorityDraft(
                            e.target.checked
                              ? [...priorityDraft, c]
                              : priorityDraft.filter((x) => x !== c),
                          )
                        }
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      <span aria-hidden="true">{CATEGORY_META[c]?.symbol}</span> {c}
                      {checked ? " ✓" : ""}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : data.priorities.length === 0 ? (
            <div className="mt-3">
              {data.prioritiesUnreadable ? (
                <p role="alert" className="text-sm leading-relaxed text-[var(--dim)]">
                  <span aria-hidden="true">✕ </span>
                  重点设置无法解析：账本里存有一份重点设置，但内容损坏或无法识别，读不出选了什么——这不是「还没有选重点」，对照因此无法进行。重新勾选并保存会用新选择覆盖这份损坏的设置。
                </p>
              ) : (
                <p className="text-sm leading-relaxed text-[var(--dim)]">
                  <span aria-hidden="true">○ </span>
                  还没有选自述重点（账本读取成功，重点设置确实为空）。选了之后，这里会把「我想重视什么」和本周实际记录并排放在一起看。
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  setPriorityStatus(null);
                  setFailedPriorities(null);
                  setPriorityDraft([...data.priorities]);
                }}
                className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                选我的重点
              </button>
            </div>
          ) : !prioritiesOpen ? (
            /* Default: one-line summary — priority categories + recorded time. */
            <p className="mt-3 text-sm leading-relaxed">
              <span className="text-[var(--dim)]">重点：</span>
              {detail.priorityMinutes.map((p, i) => (
                <span key={p.category}>
                  {i > 0 ? <span className="text-[var(--dim)]"> · </span> : null}
                  <span aria-hidden="true">{CATEGORY_META[p.category]?.symbol} </span>
                  {p.category}{" "}
                  <span className="tabular-nums">
                    {p.minutes > 0 ? fmtHours(p.minutes) : "尚无记录"}
                  </span>
                </span>
              ))}
            </p>
          ) : (
            <>
              <ul className="mt-3 space-y-2.5">
                {detail.priorityMinutes.map((p) => (
                  <li
                    key={p.category}
                    className="flex items-baseline justify-between gap-3 text-sm"
                  >
                    <span>
                      <span aria-hidden="true">{CATEGORY_META[p.category]?.symbol} </span>
                      {p.category}
                      <span className="text-[var(--dim)]">（自述重点）</span>
                    </span>
                    <span className="tabular-nums">
                      {p.minutes > 0 ? `本周已记录 ${fmtHours(p.minutes)}` : "本周尚无记录"}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
                这里只做事实对照：重点是你说的，时长是记下来的，两边并排看，不换算成分数，也不下结论；某个重点本周没记到，只说明没记到，不代表需要补练或补记。
              </p>
              <button
                type="button"
                onClick={() => {
                  setPriorityStatus(null);
                  setFailedPriorities(null);
                  setPriorityDraft([...data.priorities]);
                }}
                className="mt-3 rounded-md border border-[var(--border)] px-3 py-1 text-sm"
              >
                修改重点
              </button>
            </>
          )}
          <Provenance surface="自述重点与实际记录对照">
            <p>
              来源：重点是你勾选保存的【自设值】，时长来自本账本【原始记录】。代码只保存一份当前重点（固定八类中勾选、去重、无目标小时、无权重、无排名），不按周保存；查看过去周时也是拿当前重点对照，当时重点未记录/无法确认。
            </p>
            <p>
              【派生值】公式：每个重点的时长 = 所选洛杉矶周内该分类裁剪后区间的原始相加（重叠不去重），无记录记为 0 并显示「尚无记录」；时长少于 60 分钟取整分钟、60 分钟及以上取 0.1 小时。不换算分数、不算完成率，本表面没有【推断值】，重点也不是带目标数值的【计划值】。
            </p>
            <p>
              当前缺失项：
              {data.prioritiesUnreadable && data.priorities.length === 0
                ? "重点设置存在但无法解析（服务端 prioritiesUnreadable 标记），对照无法进行，不冒充尚未保存。"
                : data.priorities.length === 0
                  ? "尚未保存任何自述重点，对照无法进行。"
                : missingPriorities.length > 0
                  ? `本周尚无记录的重点：${missingPriorities.map((x) => x.category).join("、")}。`
                  : "已保存重点本周都有记录。"}
              {editingPriorities ? "表单里的勾选尚未保存，上方对照仍以已保存重点为准。" : ""}
            </p>
          </Provenance>
        </section>

        {/* ---- Accumulation curve: collapsed by default; the summary line
            (cumulative coverage + weeks with records) always shows ---- */}
        <section aria-label="每周积累曲线" className="mt-12">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-[family-name:var(--font-ledger)] text-xl">每周积累</h2>
            <button
              type="button"
              aria-expanded={accumulationOpen}
              onClick={() => setAccumulationOpen((v) => !v)}
              className="rounded-md border border-[var(--border)] px-3 py-1 text-sm"
            >
              {accumulationOpen ? "收起曲线" : "展开曲线"}
            </button>
          </div>
          {data.weeksWithRecords === 0 ? (
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              <span aria-hidden="true">○ </span>
              账本里还没有任何记录（读取成功，确实为空）：累计覆盖与有记录的周数都无从计算，不显示为
              0。记下第一笔后，这里会一周一周长起来。
            </p>
          ) : (
            <p className="mt-1.5 text-sm text-[var(--dim)]">
              累计已记录覆盖{" "}
              <span className="tabular-nums text-[var(--text)]">
                {fmtHours(data.cumulativeCoverageMinutes)}
              </span>{" "}
              · 有记录的周数{" "}
              <span className="tabular-nums text-[var(--text)]">{data.weeksWithRecords} 周</span>
              。每周记下一点，曲线就是这样一周一周长起来的。
            </p>
          )}
          <Provenance surface="累计覆盖与有记录周数">
            <p>
              来源与窗口：本账本全部手动【原始记录】，不限于曲线显示的最近 12 周；没有外部数据，也不补记账本之外的活动。
            </p>
            <p>
              【派生值】公式：累计已记录覆盖 = 全部记录区间在时间轴上的并集分钟数（重叠只算一次），少于 60 分钟取整分钟、60 分钟及以上取 0.1 小时；有记录的周数 = 至少与一条记录有交集的不同洛杉矶周（周一零点起）个数，跨周记录可计入多个周。
            </p>
            <p>
              当前缺失项：
              {data.weeksWithRecords === 0
                ? "账本里还没有任何记录，服务端累计与周数都为 0、页面按真空态显示而不写 0；"
                : `已有 ${data.weeksWithRecords} 个有记录的周；`}
              返回数据不含最早记录日期与无记录周的完整清单，未记录/无法确认。本表面没有【推断值】、【计划值】或【自设值】。
            </p>
          </Provenance>
          {accumulationOpen ? (
            <>
              <div className="mt-4">
                <AccumulationChart
                  weeks={data.weeks}
                  weeksWithRecords={data.weeksWithRecords}
                />
              </div>
              <p className="mt-4 text-xs leading-relaxed text-[var(--dim)]">
                曲线只统计手动记录并按时间轴并集去重后的覆盖时长；没有记录的那一周标为「无记录」，不猜测、不补零外推。
              </p>
            </>
          ) : null}
        </section>
      </main>
    </div>
  );
}
