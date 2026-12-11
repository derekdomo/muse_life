import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import {
decideSaveOutcome,
draftsEqual,
outcomeKindOfResult,
type SaveDecision,
type SaveOutcomeKind,
type SubmittedDraft,
} from "./saveOutcome";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type WeekPoint = Dashboard["series"][number];
type ActivityRow = Dashboard["recentActivities"][number];
type TypeRow = Dashboard["types"][number];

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
  return `${dt.getMonth() + 1}月${dt.getDate()}日`;
}

function formatMinutes(total: number): string {
  if (total < 60) return `${total} 分钟`;
  const h = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${h} 小时` : `${h} 小时 ${rest} 分钟`;
}

function monthLabel(month: string): string {
  const [y = "—", m = "1"] = month.split("-");
  return `${y}年${Number(m)}月`;
}

function shiftMonth(month: string, delta: number): string {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
}

function newRequestKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `rk-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-base text-[var(--text)] focus:border-[var(--accent)]";

const sectionCls =
  "rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5";


/* ---------------- L2.4 data states ---------------- */

// Six distinct read states, never one generic notice: ◐ 加载中 /
// ○ 空态（读取成功）/ ◌ 当前选择无符合项 / ⊘ 无权限 / ◑ 部分数据 /
// ⚠ 读取失败 (✕ 数据损坏/不可解析) / ◷ 数据时间. The only read path
// is getDashboard; there is no freshness threshold anywhere in this
// app, so the time line shows the real last-successful-read timestamp
// and invents no stale/expired verdict. Presentation only: nothing
// here fetches a new source or writes.
function DataStateNote({
  symbol,
  label,
  children,
  alert = false,
}: {
  symbol: string;
  label: string;
  children: ReactNode;
  alert?: boolean;
}) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-sm leading-6 text-[var(--dim)]"
    >
      <span className="font-bold text-[var(--text)]">
        {symbol} {label}：
      </span>
      {children}
    </div>
  );
}

function formatReadTime(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "时间未记录";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(at));
}

function isRealDateKey(key: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const [y = 0, m = 0, d = 0] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const isCount = (v: number) => Number.isInteger(v) && v >= 0;

// Corrupt / unparseable is its own state, never "还没有数据": only
// structural impossibilities count (unparseable dates, negative or
// non-integer counts, totals that contradict the series/list they
// were computed from). Legitimate absence — null minutes, null
// source, future rows, an emptied type list — is partial data below,
// not corruption. Reasons name fields only, never record content.
function dashboardCorruption(data: Dashboard): string[] {
  const reasons: string[] = [];
  if (!isRealDateKey(data.today) || data.thisMonth !== data.today.slice(0, 7)) {
    reasons.push("今天/本月日期不可解析");
  }
  if (
    !isCount(data.totalCount) ||
    !isCount(data.totalKnownMinutes) ||
    !isCount(data.unknownMinutesCount) ||
    !isCount(data.thisMonthCount) ||
    !isCount(data.futureRecordCount)
  ) {
    reasons.push("汇总计数不是非负整数");
  }
  if (data.unknownMinutesCount > data.totalCount || data.thisMonthCount > data.totalCount) {
    reasons.push("分项计数大于累计次数");
  }
  if ((data.totalCount === 0) !== (data.series.length === 0)) {
    reasons.push("累计次数与每周序列互相矛盾");
  }
  if ((data.totalCount === 0) !== (data.lastActivityDate === null)) {
    reasons.push("累计次数与最近一次日期互相矛盾");
  }
  if (data.lastActivityDate !== null && !isRealDateKey(data.lastActivityDate)) {
    reasons.push("最近一次日期不可解析");
  }
  if (data.totalCount + data.futureRecordCount > 0 && data.recentActivities.length === 0) {
    reasons.push("有已存记录但最近记录列表为空");
  }
  if (
    data.series.some(
      (w) => !isRealDateKey(w.weekStart) || !isCount(w.newCount) || !isCount(w.cumulative),
    )
  ) {
    reasons.push("每周序列有不可解析的周或计数");
  }
  if (
    data.calendar.some(
      (m) =>
        !/^\d{4}-\d{2}$/.test(m.month) ||
        m.days.some((d) => !isRealDateKey(d.date) || !isCount(d.count) || d.count === 0),
    )
  ) {
    reasons.push("月历有不可解析的月份、日期或计数");
  }
  if (
    data.recentActivities.some(
      (r) => !isRealDateKey(r.date) || (r.minutes !== null && !isCount(r.minutes)),
    )
  ) {
    reasons.push("最近记录有不可解析的日期或时长");
  }
  return reasons;
}

// What is missing from the overview's conclusions, item by item.
// Missing is never zero and never a zero percent: unknown minutes stay unknown, so
// the all-activity duration simply cannot be judged.
function OverviewPartialNote({ data }: { data: Dashboard }) {
  const items: string[] = [];
  if (data.unknownMinutesCount > 0) {
    items.push(
      `${data.unknownMinutesCount} 条已计入记录时长未知——累计已知时长只是已知部分之和，全部活动的总时长无法判断，未知不按 0 分钟算`,
    );
  }
  if (data.futureRecordCount > 0) {
    items.push(
      `${data.futureRecordCount} 条未来日期记录未计入累计、曲线和月历（仍在最近记录里），到日期前不能当已完成结论`,
    );
  }
  if (data.types.length === 0 && data.totalCount + data.futureRecordCount > 0) {
    items.push("类型列表已删空——已存活动保留保存时的类型名快照，新记录需先填类型名");
  }
  if (items.length === 0) return null;
  return (
    <DataStateNote symbol="◑" label="部分数据">
      已有部分照常显示；缺失的是：{items.join("；")}。
    </DataStateNote>
  );
}

/* ---------------- L2.1 provenance disclosure ---------------- */

// Presentation-only explanation attached to each conclusion/status
// surface. It never fetches or writes: every dynamic sentence is
// derived from the dashboard payload (or the unsaved form draft)
// already on screen, and the formulas quoted here are cross-locked
// to production code by validate-l2-provenance.mjs.
function ProvenanceNote({
  id,
  surface,
  children,
}: {
  id: string;
  surface: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panelId = `provenance-${id}`;
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`${surface}的来源、公式与缺失项（${open ? "收起" : "展开"}）`}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--border)] px-3 py-2 text-left text-sm font-bold text-[var(--text)]"
      >
        <span>来源、公式与缺失项</span>
        <span aria-hidden="true" className="shrink-0 text-[var(--dim)]">
          {open ? "− 收起" : "+ 展开"}
        </span>
      </button>
      {open ? (
        <div id={panelId} className="mt-2 space-y-2 text-sm leading-6 text-[var(--dim)]">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function AccessProvenance({ state }: { state: "loading" | "error" | "forbidden" }) {
  const surface = state === "loading" ? "读取中状态" : state === "error" ? "读取失败状态" : "无权访问状态";
  return (
    <ProvenanceNote id={`access-${state}`} surface={surface}>
      {state === "loading" ? (
        <p>
          <strong className="text-[var(--text)]">来源与判定：</strong>
          本页正在等待 getDashboard 返回；只要这次查询仍是 pending，就显示读取中。此时还没有可展示的账本
          payload，页面不会拿旧数字、外部日历或猜测值填充。
        </p>
      ) : state === "error" ? (
        <p>
          <strong className="text-[var(--text)]">来源与判定：</strong>
          查询本身失败，或服务端返回固定类别 failure = internal 时，显示读取失败；返回内容结构不一致（日期不可解析、计数矛盾）时另显数据损坏/不可解析，不当空账本。服务端会整段丢弃异常细节，
          所以具体原因未记录/无法确认；本次没有展示任何账本行或汇总数字。
        </p>
      ) : (
        <p>
          <strong className="text-[var(--text)]">来源与判定：</strong>
          服务端先检查 ctx.viewer.isOwner 是否严格等于 true，未通过时在读取数据库之前返回
          forbidden。拒绝 payload 里的 0 和空数组只是不泄漏数据的占位，不是账本真的为零，界面也不会把它们当结论展示。
        </p>
      )}
      <p>
        <strong className="text-[var(--text)]">标签与缺失项：</strong>
        当前状态是【派生值】（由查询或权限判定得到）；此分支没有【原始记录】、【推断值】、【计划值】或【自设值】。
        当前缺失的是整份可展示账本 payload，记录条数、时长、类型与日期都无法确认。
      </p>
    </ProvenanceNote>
  );
}

function OverviewProvenance({ data }: { data: Dashboard }) {
  const missing = [
    data.totalCount === 0
      ? "没有日期不晚于今天的已存记录"
      : data.unknownMinutesCount > 0
        ? `${data.unknownMinutesCount} 条已计入记录的时长未知`
        : "已计入记录的时长均有值",
    data.futureRecordCount > 0
      ? `${data.futureRecordCount} 条未来日期记录未计入本区`
      : "没有未来日期记录被排除",
    data.totalCount > 0 && data.thisMonthCount === 0 ? "本月没有已计入记录" : null,
  ].filter((item): item is string => item !== null);
  return (
    <ProvenanceNote id="overview" surface="总览">
      <p>
        <strong className="text-[var(--text)]">来源与时间窗口：</strong>
        本账本 family_activities 表的全部已存行；手动表单由服务端标为「手动」，聊天代记标为「聊天记录」，旧行可能没有来源。
        不读外部日历或外部账户。已计入集合没有起始日期下限，只取活动日期 ≤ {data.today}；今天按
        America/Los_Angeles 计算，本月是 {data.thisMonth}。
      </p>
      <p>
        <strong className="text-[var(--text)]">公式：</strong>
        累计次数 = 已计入行数；累计已知时长 = 非空 minutes 之和，minutes 为空的行只计入「时长未知」条数，永不按 0
        折算；本月次数 = 日期前 7 位等于 {data.thisMonth} 的已计入行数；最近一次 = 已计入行按日期、再按 id
        升序排列后的末行日期，星期和「今天」前缀由该日历日期与 {data.today} 比较换算；未来条数 = 全部行数 − 已计入行数。时长少于 60 分钟直接显示分钟，达到 60 分钟时用
        floor（总分钟 / 60）小时加余数分钟，余数为 0 时省略分钟，不四舍五入。
      </p>
      <p>
        <strong className="text-[var(--text)]">状态句阈值：</strong>
        累计为 0 且没有未来日期记录时显示空账本，累计为 0 但有未来日期记录时显示部分数据；累计大于 0 且本月为 0 时显示本月无符合项；本月大于 0
        时显示保持着记下来的节奏。最后一句只由「本月至少 1 条」触发，不判断频率、时长、质量或连续性；本区没有比率或分数。
      </p>
      <p>
        <strong className="text-[var(--text)]">标签、假设与缺失项：</strong>
        日期、类型快照、时长、备注和来源是【原始记录】，本区数字与状态句是【派生值】；没有【推断值】或【计划值】，
        未来日期行也只是被排除的已存行，不是计划。当前缺失项：{missing.join("；")}。每行只记录日历日期，没有开始/结束时刻或逐行时区；
        payload 不含录入时刻，也不能判断全账本有多少旧来源或空备注。没有记进账本的活动未记录/无法确认，不能解读为没有陪伴。
      </p>
    </ProvenanceNote>
  );
}

function WeeklyProvenance({ data }: { data: Dashboard }) {
  const zeroWeeks = data.series.filter((p) => p.newCount === 0).length;
  const recentPoints = Math.min(4, data.series.length);
  const first = data.series[0];
  const last = data.series[data.series.length - 1];
  return (
    <ProvenanceNote id="weekly" surface="每周积累">
      <p>
        <strong className="text-[var(--text)]">来源与时间窗口：</strong>
        与总览相同的 family_activities 已计入行（活动日期 ≤ {data.today}，今天按 America/Los_Angeles）。
        {first && last
          ? `当前序列从 ${first.weekStart} 所在周到 ${last.weekStart} 所在周，共 ${data.series.length} 个周点。`
          : "当前没有已计入记录，所以序列为空。"}
        不使用外部数据，也不按录入时刻分周。
      </p>
      <p>
        <strong className="text-[var(--text)]">公式：</strong>
        周一到周日为一周；每行归入其活动日期所在周的周一，newCount = 该周行数，cumulative =
        从首周到该周的 newCount 累加。序列从首条已计入记录所在周逐周加 7
        天，到当前周与末条记录周中较晚者；未来行已排除，所以实际止于当前周。折叠摘要的「近 4 周」=
        最后最多 4 个周点的 newCount 之和；当前实际取 {recentPoints} 个周点，不足 4 周时不补造更早的周。
      </p>
      <p>
        <strong className="text-[var(--text)]">画法与取整：</strong>
        周点横向等距，纵轴从 0 线性到 max（1，最大累计值）；网格只标 0、Math.round（最大值 / 2）和最大值并去重，
        所以只有中间网格数可能四舍五入，记录条数本身不取整。+N 只在 newCount 大于 0
        时显示；只有一个周点时放在中央。折线只是直线连接周点，不代表周内逐日数据。图下日期只显示月日，完整起止周见本说明。
      </p>
      <p>
        <strong className="text-[var(--text)]">标签与缺失项：</strong>
        活动日期是【原始记录】，周新增、累计、近 4 周合计与曲线位置是【派生值】；没有【推断值】、【计划值】、比率、分数或连续性判定。
        当前有 {zeroWeeks} 个零新增周、{data.unknownMinutesCount} 条时长未知记录（仍按 1 次计入）、
        {data.futureRecordCount} 条未来日期记录被排除。零新增只表示没有已存记录，未记活动未记录/无法确认；
        删除记录后整条序列会按现存行重算，与删除前相比可以降低。
      </p>
    </ProvenanceNote>
  );
}

function calendarBounds(data: Dashboard): { minMonth: string; maxMonth: string } {
  const dataMonths = data.calendar.map((m) => m.month);
  const firstDataMonth = dataMonths[0] ?? data.thisMonth;
  const lastDataMonth = dataMonths[dataMonths.length - 1] ?? data.thisMonth;
  return {
    minMonth: firstDataMonth < data.thisMonth ? firstDataMonth : data.thisMonth,
    maxMonth: lastDataMonth > data.thisMonth ? lastDataMonth : data.thisMonth,
  };
}

function calendarMonthStats(data: Dashboard, month: string) {
  const entry = data.calendar.find((m) => m.month === month);
  const [yy = 1970, mm = 1] = month.split("-").map(Number);
  const daysInMonth = new Date(yy, mm, 0).getDate();
  const recordedDays = entry?.days.length ?? 0;
  return {
    daysInMonth,
    recordedDays,
    blankDays: daysInMonth - recordedDays,
    total: entry?.days.reduce((sum, d) => sum + d.count, 0) ?? 0,
  };
}

function CalendarProvenance({ data, month }: { data: Dashboard; month: string }) {
  const bounds = calendarBounds(data);
  const stats = calendarMonthStats(data, month);
  return (
    <ProvenanceNote id="calendar" surface="月历">
      <p>
        <strong className="text-[var(--text)]">来源与时间窗口：</strong>
        family_activities 中活动日期 ≤ {data.today} 的已存行（今天按 America/Los_Angeles），按日期前 7
        位的月份和完整日期分组。当前查看 {month}；可翻月范围是 {bounds.minMonth} 到 {bounds.maxMonth}，
        即最早数据月与本月取较早者、最后数据月与本月取较晚者。服务端只返回有记录的月份和日期。
      </p>
      <p>
        <strong className="text-[var(--text)]">公式：</strong>
        每格 ● ×N 的 N = 活动日期恰好等于该日的已计入行数；月合计 = 该月各日 N 之和。折叠摘要的本月次数 =
        日期前 7 位等于 {data.thisMonth} 的行数，最近一次 = 已计入行按日期、再按 id 升序后的末行日期。
        日历周一排第一列，月初前置空格 =（月初星期序号 + 6）mod 7；今天同时用描边和「今天」文字标出，状态不只靠颜色。
      </p>
      <p>
        <strong className="text-[var(--text)]">标签与缺失项：</strong>
        活动日期是【原始记录】，每日次数、月合计和翻月边界是【派生值】；没有【推断值】或【计划值】。当前月共
        {stats.daysInMonth} 天，其中 {stats.recordedDays} 天有已计入记录、{stats.blankDays} 天留空，合计
        {stats.total} 次；另有 {data.futureRecordCount} 条未来日期记录不进日历，{data.unknownMinutesCount}
        条时长未知记录仍按次计入。留空包括尚未到达的日期，也可能只是没有记录；未记活动未记录/无法确认，不等于没有陪伴。
      </p>
    </ProvenanceNote>
  );
}

function RecentProvenance({ data }: { data: Dashboard }) {
  const rows = data.recentActivities;
  const allStored = data.totalCount + data.futureRecordCount;
  const omitted = Math.max(0, allStored - rows.length);
  const unknownMinutes = rows.filter((r) => r.minutes === null).length;
  const unknownSources = rows.filter((r) => r.source === null).length;
  const missingNotes = rows.filter((r) => r.note === null).length;
  const futureRows = rows.filter((r) => r.date > data.today).length;
  return (
    <ProvenanceNote id="recent" surface="最近记录">
      <p>
        <strong className="text-[var(--text)]">来源与范围：</strong>
        family_activities 的全部已存行，包括未来日期行；服务端按 id 降序取最多 30
        条，不按活动日期排序，所以「最近」指 id 较大的行，不保证是活动日期最新。界面默认显示返回结果的前 5
        条，「查看全部」也只展开本次返回的最多 30 条。当前全账本 {allStored} 条、本次返回 {rows.length} 条、
        {omitted} 条未包含在本次 payload。
      </p>
      <p>
        <strong className="text-[var(--text)]">字段与状态：</strong>
        日期、保存时的类型名快照、minutes、备注和来源照存档显示，星期和「今天」前缀由日历日期换算；时长为空写「时长未知」，非空时少于 60
        分钟显示分钟，达到 60 分钟用 floor（minutes / 60）小时加余数分钟，不四舍五入。来源只承认服务端写入的「手动」或「聊天记录」；
        服务端先把空值或其它存档值归一为 null，界面再显示「旧来源未记录」，所以下面的来源未记录条数就是 payload 中 source 为 null 的条数；具体原因无法确认。删除需两次点击确认，服务端按 id
        删除恰好一行；未确认成功时显示固定失败句，具体原因未记录/无法确认，重新读取后以账本现存行为准。
      </p>
      <p>
        <strong className="text-[var(--text)]">标签与缺失项：</strong>
        每行字段是【原始记录】，排序、截取条数和时长换算显示是【派生值】；没有【推断值】或【计划值】，未来日期行不是计划。
        本次返回行里有 {unknownMinutes} 条时长未知、{unknownSources} 条来源未记录、{missingNotes} 条无备注、
        {futureRows} 条日期在今天之后。payload 不含录入时刻和请求键；类型名当时来自预置、自设还是聊天文本也未记录/无法确认。
      </p>
    </ProvenanceNote>
  );
}

function TypeProvenance({ data }: { data: Dashboard }) {
  const presetCount = data.types.filter((t) => t.isPreset).length;
  const customCount = data.types.length - presetCount;
  const duplicateRows = data.types.length - new Set(data.types.map((t) => t.name)).size;
  return (
    <ProvenanceNote id="types" surface="管理活动类型">
      <p>
        <strong className="text-[var(--text)]">来源与范围：</strong>
        本账本 activity_types 表的当前行，按 id 升序。首次读取且没有 types_seeded 标记时，服务端在同一批里尝试写入 7
        个预置类型：一起吃饭、陪玩、户外、阅读、运动、旅行、其他，preset_key 冲突的行不重复写；标记存在后不再自动补回，即使列表被删空。
        当前共 {data.types.length} 行，其中预置 {presetCount} 行、非预置 {customCount} 行、完全同名的额外行
        {duplicateRows} 行（旧数据同名行会保留，不静默合并）。
      </p>
      <p>
        <strong className="text-[var(--text)]">规则与状态：</strong>
        isPreset 为真时显示「预置」文字。新增名称先去首尾空白，长度须为 1 到 20；已有完全同名行时返回既有行并提示已在列表，
        不再新增。删除只删类型表的一行，已存活动保留保存时的类型名快照。成功用 ✓ 加文字、失败用 ⚠
        加粗体文字，不只靠颜色；失败的具体类别没有在界面展开，无法确认是权限、行已不存在还是内部失败。
      </p>
      <p>
        <strong className="text-[var(--text)]">标签与缺失项：</strong>
        列表行是【原始记录】，非预置名称是【自设值】，行数与状态提示是【派生值】；预置名称是应用预置，不冒充自设，
        本区没有【推断值】或【计划值】。payload 不含创建时间、preset_key 或已删除类型历史，这些在界面上未记录/无法确认；
        类型本身不证明某次活动发生过，活动事实只看 family_activities 行。
      </p>
    </ProvenanceNote>
  );
}

/* ---------------- accumulation chart ---------------- */

function AccumulationChart({ data }: { data: Dashboard }) {
  const series: WeekPoint[] = data.series;
  const W = 660;
  const H = 230;
  const padL = 36;
  const padR = 12;
  const padT = 16;
  const padB = 24;
  if (series.length === 0) {
    return data.futureRecordCount > 0 ? (
      <DataStateNote symbol="◑" label="部分数据">
        读取成功，但已计入记录为 0 条：只有 {data.futureRecordCount}{" "}
        条未来日期记录被排除在曲线外，所以每周积累还无法判断——这不是空账本，也不是 0
        周积累的结论。日期到达后会自动计入，或先记一条今天及以前的活动。
      </DataStateNote>
    ) : (
      <DataStateNote symbol="○" label="空态（读取成功）">
        确实还没有任何已存记录，所以没有曲线。下一步：点上面的「＋记一条」，或在聊天里告诉
        Muse 代记，积累曲线从第一条开始。
      </DataStateNote>
    );
  }
  // One fact line: cumulative activity count per week. Meaning rides on
  // the axis numbers and the +N labels — the line is a solid sky-blue
  // stroke with filled circle markers. The current total itself is NOT
  // repeated inside the chart: it lives in the overview and in this
  // section's fold summary line.
  const maxY = Math.max(1, ...series.map((p) => p.cumulative));
  const n = series.length;
  const x = (i: number) =>
    n === 1 ? padL + (W - padL - padR) / 2 : padL + (i * (W - padL - padR)) / (n - 1);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / maxY);
  const linePath = series
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.cumulative).toFixed(1)}`)
    .join(" ");
  const last = series[n - 1];
  const gridVals = [...new Set([0, Math.round(maxY / 2), maxY])];
  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="积累曲线：按周累计的家庭活动记录次数（实线 · 圆点）"
      >
        {gridVals.map((v) => (
          <g key={v}>
            <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--faint)" className="tnum">
              {v}
            </text>
          </g>
        ))}
        <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth="2.5" />
        {series.map((p, i) => (
          <g key={p.weekStart}>
            <circle cx={x(i)} cy={y(p.cumulative)} r="4" fill="var(--accent)" />
            {p.newCount > 0 ? (
              <text
                x={x(i)}
                y={y(p.cumulative) - 10}
                textAnchor="middle"
                fontSize="11"
                fill="var(--dim)"
                className="tnum"
              >
                +{p.newCount}
              </text>
            ) : null}
          </g>
        ))}
        <text x={padL} y={H - 6} fontSize="11" fill="var(--faint)">
          {series[0] ? formatWeek(series[0].weekStart) : ""}当周
        </text>
        <text x={W - padR} y={H - 6} fontSize="11" fill="var(--faint)" textAnchor="end">
          {last ? formatWeek(last.weekStart) : ""}当周
        </text>
      </svg>
      <p className="mt-1 text-sm text-[var(--dim)]">
        实线 · 圆点是按周累计的记录次数，+N 是当周新增条数。没有记录的周曲线走平，不补数据；曲线只会持平或上升，删掉记错的记录后会按真实记录重新计算。
      </p>
    </div>
  );
}

/* ---------------- month calendar ---------------- */

function MonthCalendar({
  data,
  month,
  onMonthChange,
}: {
  data: Dashboard;
  month: string;
  onMonthChange: (month: string) => void;
}) {
  const countByDate = new Map<string, number>();
  for (const m of data.calendar) {
    for (const d of m.days) countByDate.set(d.date, d.count);
  }
  const { minMonth, maxMonth } = calendarBounds(data);
  const [yy = 1970, mm = 1] = month.split("-").map(Number);
  const { daysInMonth, total: monthTotal } = calendarMonthStats(data, month);
  const leading = (new Date(yy, mm - 1, 1).getDay() + 6) % 7; // Monday-first
  const cells: Array<{ date: string; day: number; count: number } | null> = [];
  for (let i = 0; i < leading; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    cells.push({ date, day: d, count: countByDate.get(date) ?? 0 });
  }
  const monthNum = Number(month.split("-")[1]);
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          aria-label="上个月"
          disabled={month <= minMonth}
          onClick={() => onMonthChange(shiftMonth(month, -1))}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-40"
        >
          ← 上个月
        </button>
        <p className="font-display text-lg font-bold">{monthLabel(month)}</p>
        <button
          type="button"
          aria-label="下个月"
          disabled={month >= maxMonth}
          onClick={() => onMonthChange(shiftMonth(month, 1))}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)] disabled:opacity-40"
        >
          下个月 →
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center" role="grid" aria-label={`${monthLabel(month)}家庭活动日历`}>
        {["一", "二", "三", "四", "五", "六", "日"].map((w) => (
          <div key={w} className="py-1 text-xs text-[var(--faint)]">
            周{w}
          </div>
        ))}
        {cells.map((cell, i) =>
          cell === null ? (
            <div key={`blank-${i}`} aria-hidden="true" />
          ) : (
            <div
              key={cell.date}
              role="gridcell"
              aria-label={
                cell.count > 0
                  ? `${monthNum}月${cell.day}日，${cell.count} 次家庭活动${cell.date === data.today ? "，今天" : ""}`
                  : `${monthNum}月${cell.day}日，没有记录${cell.date === data.today ? "，今天" : ""}`
              }
              className={`flex min-h-11 flex-col items-center justify-center rounded-lg px-0.5 py-1 ${
                cell.count > 0 ? "bg-[var(--surface-2)]" : ""
              } ${cell.date === data.today ? "ring-1 ring-[var(--accent)]" : ""}`}
            >
              <span className={`text-sm tnum ${cell.count > 0 ? "font-bold text-[var(--text)]" : "text-[var(--faint)]"}`}>
                {cell.day}
              </span>
              {cell.count > 0 ? (
                <span className="text-[11px] leading-4 text-[var(--accent)] tnum">
                  ● ×{cell.count}
                </span>
              ) : null}
              {cell.date === data.today ? (
                <span className="text-[10px] leading-3 text-[var(--dim)]">今天</span>
              ) : null}
            </div>
          ),
        )}
      </div>
      <p className="mt-3 text-sm text-[var(--dim)]">
        {monthLabel(month)}共 <span className="tnum font-bold text-[var(--text)]">{monthTotal}</span> 次有记录的家庭活动。
      </p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        日历上留空的日期只是没有记录，不等于没有陪伴——这本账只记你记下的部分。
      </p>
      {monthTotal === 0 && data.totalCount > 0 ? (
        <DataStateNote symbol="◌" label="当前选择无符合项">
          你正在查看的{monthLabel(month)}没有已计入记录；这是当前月份选择的结果，账本本身不空（累计{" "}
          {data.totalCount} 次）。翻到其它月份，或补记这个月的活动。
        </DataStateNote>
      ) : monthTotal === 0 && data.futureRecordCount > 0 ? (
        <DataStateNote symbol="◑" label="部分数据">
          已计入记录为 0 条，{data.futureRecordCount}{" "}
          条未来日期记录不进月历；月历留空不等于账本为空。
        </DataStateNote>
      ) : monthTotal === 0 ? (
        <DataStateNote symbol="○" label="空态（读取成功）">
          确实还没有任何已存记录，月历因此全空。下一步：记下第一条家庭活动。
        </DataStateNote>
      ) : null}
    </div>
  );
}

/* ---------------- record form ---------------- */

// What a submission's outcome does to the form is decided by the pure
// decideSaveOutcome in saveOutcome.ts: EVERY branch (ok / duplicate /
// conflict / deleted / future / forbidden / invalid / network error)
// compares the live draft against the submitted snapshot first, and
// clears fields only when the two still match. An edit made while a
// save was in flight is a new, unsaved draft and is preserved whole —
// including on a `deleted` refusal, where the changed draft stays put
// with an explicit "not saved" note and is only ever stored when the
// owner explicitly saves again (under the fresh request key).

type SaveVars = {
  date: string;
  typeName: string;
  minutes: number | null;
  note: string | null;
  requestKey: string;
  submittedSnapshot: SubmittedDraft;
};

function RecordForm({ data }: { data: Dashboard }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState(data.today);
  const [pickedType, setPickedType] = useState<string | null>(null);
  const [customType, setCustomType] = useState("");
  const [minutesText, setMinutesText] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [conflictPending, setConflictPending] = useState(false);
  // L2.3 presentation only: which outcome kind produced the current
  // status/error (symbol + exception wording), and the exact failed
  // variables for an as-is retry of a transient failure. The save
  // state machine in saveOutcome.ts is unchanged.
  const [outcomeKind, setOutcomeKind] = useState<SaveOutcomeKind | null>(null);
  const [failedSave, setFailedSave] = useState<SaveVars | null>(null);
  const requestKeyRef = useRef<string>(newRequestKey());
  // Live mirrors of the form fields. The mutation's onSuccess reads
  // these (not the render-scope state, which its closure may predate)
  // to compare the in-flight draft against what is on screen now.
  const dateRef = useRef(data.today);
  const pickedTypeRef = useRef<string | null>(null);
  const customTypeRef = useRef("");
  const minutesTextRef = useRef("");
  const noteRef = useRef("");

  const typeNames = data.types.map((t) => t.name);
  const effectiveType =
    pickedType && typeNames.includes(pickedType) ? pickedType : (typeNames[0] ?? "");

  // The draft exactly as the form currently stands, normalized the
  // same way submitDraft normalizes a submission.
  function currentDraft(): SubmittedDraft {
    const picked = pickedTypeRef.current;
    const pickedName =
      picked && typeNames.includes(picked) ? picked : (typeNames[0] ?? "");
    const typeName = typeNames.length > 0 ? pickedName : customTypeRef.current.trim();
    const mt = minutesTextRef.current.trim();
    let minutes: number | null | undefined = null;
    if (mt !== "") {
      const parsed = Number(mt);
      minutes = Number.isInteger(parsed) ? parsed : undefined;
    }
    const trimmedNote = noteRef.current.trim();
    return {
      date: dateRef.current,
      typeName,
      minutes,
      note: trimmedNote === "" ? null : trimmedNote,
    };
  }

  function draftMatchesSnapshot(submittedSnapshot: SubmittedDraft): boolean {
    return draftsEqual(currentDraft(), submittedSnapshot);
  }

  function clearFlexibleFields() {
    setMinutesText("");
    minutesTextRef.current = "";
    setNote("");
    noteRef.current = "";
  }

  // Apply a SaveDecision from saveOutcome.ts to the form state.
  // Fields the decision leaves undefined stay exactly as they are.
  function applySaveDecision(decision: SaveDecision, kind: SaveOutcomeKind, vars: SaveVars) {
    setOutcomeKind(kind);
    // Only a transient failure is retryable as-is (same request key,
    // so it can never double-count). Deterministic / terminal
    // refusals get exception wording instead of a retry button.
    setFailedSave(kind === "internal" || kind === "networkError" ? vars : null);
    if (decision.statusMessage !== undefined) setSavedMsg(decision.statusMessage);
    if (decision.errorMessage !== undefined) setError(decision.errorMessage);
    if (decision.conflictPending !== undefined) setConflictPending(decision.conflictPending);
    if (decision.rotateKey) requestKeyRef.current = newRequestKey();
    if (decision.clearFlexibleFields) clearFlexibleFields();
    if (decision.invalidateDashboard) {
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    }
  }

  const add = useMutation({
    mutationFn: (vars: SaveVars) =>
      api.addActivity({
        date: vars.date,
        typeName: vars.typeName,
        minutes: vars.minutes,
        note: vars.note,
        requestKey: vars.requestKey,
      }),
    onSuccess: (res, variables) => {
      const kind = outcomeKindOfResult(res);
      applySaveDecision(
        decideSaveOutcome(kind, draftMatchesSnapshot(variables.submittedSnapshot)),
        kind,
        variables,
      );
    },
    onError: (_err, variables) => {
      applySaveDecision(decideSaveOutcome("networkError", false), "networkError", variables);
    },
  });

  function submitDraft() {
    setSavedMsg(null);
    setOutcomeKind(null);
    setFailedSave(null);
    const typeName = typeNames.length > 0 ? effectiveType : customType.trim();
    if (!typeName) {
      setError("先选一个类型，或填一个类型名。");
      return;
    }
    let minutes: number | null = null;
    const mt = minutesText.trim();
    if (mt !== "") {
      const parsed = Number(mt);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1440) {
        setError("时长请填 1 到 1440 之间的整数分钟，或留空表示未知。");
        return;
      }
      minutes = parsed;
    }
    setError(null);
    setConflictPending(false);
    const noteValue = note.trim() === "" ? null : note.trim();
    const submittedSnapshot: SubmittedDraft = {
      date,
      typeName,
      minutes,
      note: noteValue,
    };
    add.mutate({
      date,
      typeName,
      minutes,
      note: noteValue,
      requestKey: requestKeyRef.current,
      submittedSnapshot,
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    submitDraft();
  }

  // Explicit owner choice after a conflict: rotate to a fresh request
  // key and save the current draft as a brand-new record.
  function saveAsNew() {
    requestKeyRef.current = newRequestKey();
    submitDraft();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label htmlFor="activity-date" className="mb-1.5 block text-sm text-[var(--dim)]">
          日期（可以补记过去的日子）
        </label>
        <input
          id="activity-date"
          type="date"
          value={date}
          max={data.today}
          onChange={(e) => {
            setDate(e.target.value);
            dateRef.current = e.target.value;
          }}
          className={inputCls}
          required
        />
      </div>
      <div>
        <span id="type-label" className="mb-1.5 block text-sm text-[var(--dim)]">
          类型
        </span>
        {typeNames.length > 0 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="type-label">
            {data.types.map((t) => {
              const active = effectiveType === t.name;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setPickedType(t.name);
                    pickedTypeRef.current = t.name;
                  }}
                  className={`rounded-full border px-3.5 py-2 text-sm ${
                    active
                      ? "border-[var(--accent)] bg-[var(--surface-2)] font-bold text-[var(--text)]"
                      : "border-[var(--border)] text-[var(--dim)]"
                  }`}
                >
                  {active ? "● " : "○ "}
                  {t.name}
                </button>
              );
            })}
          </div>
        ) : (
          <>
          <DataStateNote symbol="○" label="空态（读取成功）">
            类型列表确实是空的，没有可选类型；直接在下面填一个类型名即可保存这条。
          </DataStateNote>
          <input
            aria-labelledby="type-label"
            value={customType}
            onChange={(e) => {
              setCustomType(e.target.value);
              customTypeRef.current = e.target.value;
            }}
            {...FIELDS.addActivity.typeName}
            placeholder="类型名，如 一起吃饭"
            className={`${inputCls} mt-2`}
          />
          </>
        )}
      </div>
      <div>
        <label htmlFor="activity-minutes" className="mb-1.5 block text-sm text-[var(--dim)]">
          时长（分钟，可留空 = 未知，不按 0 算）
        </label>
        <input
          id="activity-minutes"
          {...FIELDS.addActivity.minutes}
          inputMode="numeric"
          value={minutesText}
          onChange={(e) => {
            setMinutesText(e.target.value);
            minutesTextRef.current = e.target.value;
          }}
          placeholder="留空表示未知"
          className={inputCls}
        />
      </div>
      <div>
        <label htmlFor="activity-note" className="mb-1.5 block text-sm text-[var(--dim)]">
          备注（一句话，可留空）
        </label>
        <input
          id="activity-note"
          type="text"
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            noteRef.current = e.target.value;
          }}
          {...FIELDS.addActivity.note}
          placeholder="如 去公园骑了车"
          className={inputCls}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm font-bold text-[var(--accent-2)]">
          ⚠ 未保存（error）：{error}
        </p>
      ) : null}
      {add.isPending ? (
        <p role="status" className="text-sm font-bold text-[var(--text)]">
          ◐ 保存中（saving）…请等这次提交返回，不要重复点。
        </p>
      ) : null}
      {savedMsg ? (
        <p
          role={outcomeKind === "deleted" ? "alert" : "status"}
          className={`text-sm ${outcomeKind === "deleted" ? "font-bold text-[var(--accent-2)]" : "text-[var(--dim)]"}`}
        >
          {outcomeKind === "deleted" ? "⚠ 未保存（error）：" : "✓ 已保存（saved）："}
          {savedMsg}
        </p>
      ) : null}
      {outcomeKind === "deleted" ? (
        <p className="text-sm text-[var(--dim)]">
          这是终局拒绝，原样重试不成立：原请求键不能复活已删记录，请求键已轮换；只有你明确再点「记下这一次」，当前内容才会作为新的一条提交。
        </p>
      ) : null}
      {outcomeKind === "future" || outcomeKind === "invalid" ? (
        <p className="text-sm text-[var(--dim)]">
          原样重试仍会被拒绝：改好日期后点「记下这一次」重新提交（请求键未变，草稿保留）。
        </p>
      ) : null}
      {outcomeKind === "forbidden" ? (
        <p className="text-sm text-[var(--dim)]">
          原样重试不会改变权限：请以所有者身份打开后再保存；草稿保留在本页。
        </p>
      ) : null}
      {failedSave && !add.isPending ? (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setSavedMsg(null);
            add.mutate(failedSave);
          }}
          className="w-full rounded-lg border border-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent)]"
        >
          原样重试这次保存（同请求键，不重复计数）
        </button>
      ) : null}
      <p className="text-xs text-[var(--faint)]">
        未点保存前，草稿只留在这次打开的页面里：收起表单或刷新不会保存。
      </p>
      <button
        type="submit"
        disabled={add.isPending}
        className="w-full rounded-lg bg-[var(--accent)] px-4 py-3 text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
      >
        {add.isPending ? "保存中…" : "记下这一次"}
      </button>
      {conflictPending ? (
        <button
          type="button"
          onClick={saveAsNew}
          disabled={add.isPending}
          className="w-full rounded-lg border border-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
        >
          作为新的一条保存
        </button>
      ) : null}
      <ProvenanceNote id="record-form" surface="手动记录与保存状态">
        <p>
          <strong className="text-[var(--text)]">来源与默认值：</strong>
          这里只处理你正在填写的手动草稿；日期默认服务端按 America/Los_Angeles 算出的 {data.today}。
          类型列表非空且尚未选择、或原选择已不在列表时，默认按 id 升序的第一行名称；列表为空时改填类型名。
          真正保存时来源由服务端固定写成「手动」，表单不能自报来源；聊天代记走另一动作并固定写成「聊天记录」。
        </p>
        <p>
          <strong className="text-[var(--text)]">校验与缺失处理：</strong>
          日期须是真实日历日期且不晚于今天；类型名去首尾空白后长度 1 到 20；时长留空存为 null（未知），
          填写时须是 1 到 1440 的整数分钟；备注去首尾空白后长度最多 80，留空存为 null。请求键长度 8 到 64，
          用来识别同一次提交的重试。当前草稿
          {typeNames.length === 0 ? "没有可选类型列表" : `有 ${typeNames.length} 个类型行可选`}、
          {minutesText.trim() === "" ? "时长留空（未知）" : "时长已填写"}、
          {note.trim() === "" ? "备注留空" : "备注已填写"}。
        </p>
        <p>
          <strong className="text-[var(--text)]">保存状态判定：</strong>
          同请求键、同日期/类型/时长/备注指纹且行仍存在是重复提交；有来源的指纹还比较来源，旧指纹没有来源键时只比较四项内容。
          指纹不同是冲突；请求键已标 deleted、或账本说已保存但活动行已不存在，是已删除拒绝；未来日期、无权、非真实日期、
          内部失败和网络失败各有固定文字，不只靠颜色。保存途中改过草稿时整份新草稿保留；只有结果已解决且当前草稿仍与提交快照逐字段相同，
          才清空时长和备注。内部或网络失败的具体原因未记录/无法确认。
        </p>
        <p>
          <strong className="text-[var(--text)]">标签与未记录项：</strong>
          未保存的日期、类型、时长和备注是【自设值】，保存成功后成为【原始记录】，校验与保存状态是【派生值】；
          没有【推断值】或【计划值】，未来日期会被拒绝而不是存成计划。表单不收集开始/结束时刻、逐行时区或活动质量，
          这些未记录/无法确认；留空时长也不会被估算。
        </p>
      </ProvenanceNote>
    </form>
  );
}

/* ---------------- recent list ---------------- */

function ActivityItem({
  row,
  today,
  onDeleted,
}: {
  row: ActivityRow;
  today: string;
  // L2.3: success is reported to the parent, so the ✓ line survives
  // this row unmounting on refetch.
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState<{ text: string; retryable: boolean } | null>(null);
  const del = useMutation({
    mutationFn: (id: number) => api.deleteActivity({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        setDeleteFailed(null);
        onDeleted();
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else if (res.forbidden) {
        setDeleteFailed({ text: "当前身份无权删除，原样重试不会改变权限；请以所有者身份打开。", retryable: false });
      } else if (res.failure === "internal") {
        setDeleteFailed({ text: "服务端未确认删除，计数以重新读取为准。", retryable: true });
      } else {
        setDeleteFailed({
          text: "服务端说这条已不存在，原样重试不成立；点「重新读取账本」以现存记录为准。",
          retryable: false,
        });
      }
    },
    // L0.5: fixed wording only; the raw error is never rendered.
    onError: () => {
      setDeleteFailed({ text: "请求没有返回，是否删掉无法确认；原样重试同一条是安全的。", retryable: true });
    },
  });
  return (
    <li className="flex items-start justify-between gap-3 border-b border-[var(--border)] py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="text-base text-[var(--text)]">
          <span className="font-bold">{row.typeName}</span>
          <span className="ml-2 text-sm text-[var(--dim)] tnum">
            {row.minutes === null ? "时长未知" : formatMinutes(row.minutes)}
          </span>
        </p>
        <p className="mt-0.5 text-sm text-[var(--dim)]">{formatDay(row.date, today)}</p>
        <p className="mt-0.5 text-xs text-[var(--faint)]">
          来源：{row.source === null ? "旧来源未记录" : row.source}
        </p>
        {row.note ? <p className="mt-0.5 break-words text-sm text-[var(--dim)]">{row.note}</p> : null}
        {del.isPending ? (
          <p role="status" className="mt-1 text-sm font-bold text-[var(--text)]">
            ◐ 删除中（saving）…
          </p>
        ) : null}
        {deleteFailed ? (
          <div className="mt-1">
            <p role="alert" className="text-sm font-bold text-[var(--accent-2)]">
              ⚠ 删除失败：{deleteFailed.text}
            </p>
            {deleteFailed.retryable ? (
              <button
                type="button"
                disabled={del.isPending}
                onClick={() => del.mutate(row.id)}
                className="mt-1.5 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
              >
                原样重试删除这条
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void queryClient.invalidateQueries({ queryKey: ["dashboard"] })}
                className="mt-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-bold text-[var(--text)]"
              >
                重新读取账本
              </button>
            )}
          </div>
        ) : null}
      </div>
      {confirmDelete ? (
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => del.mutate(row.id)}
            disabled={del.isPending}
            className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-bold text-[var(--accent-2)] disabled:opacity-50"
          >
            确认删除
          </button>
          <button
            type="button"
            onClick={() => setConfirmDelete(false)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
          >
            取消
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-label={`删除这条${row.typeName}记录`}
          onClick={() => setConfirmDelete(true)}
          className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
        >
          删除
        </button>
      )}
    </li>
  );
}

/* ---------------- type manager ---------------- */

function TypeManager({ types, storedCount }: { types: TypeRow[]; storedCount: number }) {
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const [confirmId, setConfirmId] = useState<number | null>(null);
  // L2.2: kind drives a ✓/⚠ symbol + weight, so success vs failure
  // never rides on color (both used to be identical dim text).
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // L2.3: exact failed parameters for as-is retries (transient only).
  const [failedAddName, setFailedAddName] = useState<string | null>(null);
  const [failedDeleteId, setFailedDeleteId] = useState<number | null>(null);
  const [deleteStaleId, setDeleteStaleId] = useState<number | null>(null);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["dashboard"] });

  const addType = useMutation({
    mutationFn: (name: string) => api.addType({ name }),
    onSuccess: (res, name) => {
      if (res.ok) {
        setFailedAddName(null);
        setMsg({ ok: true, text: res.duplicate ? "已保存（saved）：这个类型已经在列表里了。" : "已保存（saved）：类型已添加。" });
        setNewName("");
        invalidate();
      } else if (res.forbidden) {
        setFailedAddName(null);
        setMsg({ ok: false, text: "添加失败（error）：当前身份无权写入，原样重试不会改变权限；输入已保留。" });
      } else {
        setFailedAddName(name);
        setMsg({ ok: false, text: "添加失败（error）：服务端未确认，输入已保留，可原样重试。" });
      }
    },
    onError: (_err, name) => {
      setFailedAddName(name);
      setMsg({ ok: false, text: "添加失败（error）：请求没有返回，输入已保留，可原样重试（同名不会重复添加）。" });
    },
  });
  const deleteType = useMutation({
    mutationFn: (id: number) => api.deleteType({ id }),
    onSuccess: (res, id) => {
      if (res.ok) {
        setConfirmId(null);
        setFailedDeleteId(null);
        setDeleteStaleId(null);
        // This message lives in TypeManager, so it survives the row
        // unmounting on refetch.
        setMsg({ ok: true, text: "已删除（saved）：类型已从列表删除。已记录的活动仍保留原来的类型名，不受影响。" });
        invalidate();
      } else if (res.forbidden) {
        setFailedDeleteId(null);
        setMsg({ ok: false, text: "删除失败（error）：当前身份无权删除，原样重试不会改变权限。" });
      } else if (res.failure === "internal") {
        setFailedDeleteId(id);
        setMsg({ ok: false, text: "删除失败（error）：服务端未确认删除，可原样重试。" });
      } else {
        setFailedDeleteId(null);
        setDeleteStaleId(id);
        setMsg({ ok: false, text: "删除失败（error）：服务端说这个类型已不存在，原样重试不成立；点该行的「重新读取账本」。" });
      }
    },
    onError: (_err, id) => {
      setFailedDeleteId(id);
      setMsg({ ok: false, text: "删除失败（error）：请求没有返回，是否删掉无法确认，可原样重试。" });
    },
  });

  function onAdd(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) {
      setMsg({ ok: false, text: "先填一个类型名。" });
      return;
    }
    setMsg(null);
    addType.mutate(name);
  }

  return (
    <div>
      <ul className="divide-y divide-[var(--border)]">
        {types.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <span className="text-base text-[var(--text)]">
              {t.name}
              {t.isPreset ? <span className="ml-2 text-xs text-[var(--faint)]">预置</span> : null}
            </span>
            {confirmId === t.id ? (
              <span className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => deleteType.mutate(t.id)}
                  disabled={deleteType.isPending}
                  className="rounded-lg border border-[var(--accent-2)] px-3 py-1.5 text-sm font-bold text-[var(--accent-2)] disabled:opacity-50"
                >
                  确认删除类型
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmId(null)}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
                >
                  取消
                </button>
              </span>
            ) : (
              <button
                type="button"
                aria-label={`删除类型${t.name}`}
                onClick={() => setConfirmId(t.id)}
                className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
              >
                删除
              </button>
            )}
            {deleteType.isPending && deleteType.variables === t.id ? (
              <p role="status" className="w-full text-sm font-bold text-[var(--text)]">
                ◐ 删除类型中（saving）…
              </p>
            ) : null}
            {failedDeleteId === t.id && !deleteType.isPending ? (
              <button
                type="button"
                onClick={() => deleteType.mutate(t.id)}
                className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-bold text-[var(--accent)]"
              >
                原样重试删除这个类型
              </button>
            ) : null}
            {deleteStaleId === t.id ? (
              <button
                type="button"
                onClick={() => invalidate()}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm font-bold text-[var(--text)]"
              >
                重新读取账本
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {types.length === 0 ? (
        <DataStateNote symbol="○" label="空态（读取成功）">
          类型列表是空的，确实没有任何类型行（预置不会自动补回）。
          {storedCount > 0
            ? `账本里仍有 ${storedCount} 条已存活动，保留保存时的类型名快照，不受影响。`
            : ""}
          下一步：用下面的输入框添加第一个类型。
        </DataStateNote>
      ) : null}
      <form onSubmit={onAdd} className="mt-3 flex gap-2">
        <label htmlFor="new-type-name" className="sr-only">
          新类型名
        </label>
        <input
          id="new-type-name"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          {...FIELDS.addType.name}
          placeholder="新类型名，如 拼图"
          className={inputCls}
        />
        <button
          type="submit"
          disabled={addType.isPending || newName.trim() === ""}
          className="shrink-0 rounded-lg border border-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
        >
          添加类型
        </button>
      </form>
      {addType.isPending ? (
        <p role="status" className="mt-2 text-sm font-bold text-[var(--text)]">
          ◐ 添加类型中（saving）…
        </p>
      ) : null}
      <p className="mt-1.5 text-xs text-[var(--faint)]">未点「添加类型」前，输入只留在这次打开的页面里，不会保存。</p>
      {msg ? (
        <p
          role={msg.ok ? "status" : "alert"}
          className={`mt-2 text-sm ${msg.ok ? "text-[var(--dim)]" : "font-bold text-[var(--accent-2)]"}`}
        >
          {msg.ok ? "✓ " : "⚠ "}
          {msg.text}
        </p>
      ) : null}
      {failedAddName !== null && !addType.isPending ? (
        <button
          type="button"
          onClick={() => addType.mutate(failedAddName)}
          className="mt-2 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-bold text-[var(--accent)]"
        >
          原样重试添加这个类型
        </button>
      ) : null}
    </div>
  );
}

/* ---------------- fold section ---------------- */

// A section that starts folded: a title, a one-line summary carrying
// the section's key fact as text + numbers, and an expand toggle. The
// open state is plain component state — nothing is persisted — so
// every visit starts from the same folded defaults.
function FoldSection({
  title,
  summary,
  provenance,
  children,
}: {
  title: string;
  summary: string;
  provenance: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className={sectionCls} aria-label={title}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold">{title}</h2>
          <p className="mt-0.5 text-sm text-[var(--dim)] tnum">{summary}</p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? `收起${title}` : `展开${title}`}
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
        >
          {open ? "收起" : "展开"}
        </button>
      </div>
      {provenance}
      {open ? <div className="mt-3">{children}</div> : null}
    </section>
  );
}

/* ---------------- recent records ---------------- */

// Always visible, but bounded: the latest 5 records by default, with
// a 查看全部 toggle for the rest (the server returns up to 30). The
// per-row two-step delete confirmation is unchanged.
function RecentRecords({ data }: { data: Dashboard }) {
  const [showAll, setShowAll] = useState(false);
  // L2.3: delete success lives here, above the rows, so refetch /
  // row unmount (even to an empty list) cannot drop it.
  const [deletedMsg, setDeletedMsg] = useState<string | null>(null);
  const rows = data.recentActivities;
  const visible = showAll ? rows : rows.slice(0, 5);
  return (
    <section className={sectionCls} aria-label="最近记录">
      <h2 className="font-display text-lg font-bold">最近记录</h2>
      {deletedMsg ? (
        <p role="status" className="mt-2 text-sm text-[var(--dim)]">
          ✓ 已删除（saved）：{deletedMsg}
        </p>
      ) : null}
      <RecentProvenance data={data} />
      {rows.length === 0 ? (
        <DataStateNote symbol="○" label="空态（读取成功）">
          确实还没有任何记录，这不是读取失败。下一步：点上面的「＋记一条」，或在聊天里告诉
          Muse，由 Muse 代记（来源会标为聊天记录）。
        </DataStateNote>
      ) : (
        <>
          <ul>
            {visible.map((row) => (
              <ActivityItem
                key={row.id}
                row={row}
                today={data.today}
                onDeleted={() => setDeletedMsg("这条记录已从账本删除，总数、时长、曲线和日历按现存记录重新读取。")}
              />
            ))}
          </ul>
          {rows.length > 5 ? (
            <button
              type="button"
              aria-expanded={showAll}
              onClick={() => setShowAll((v) => !v)}
              className="mt-3 w-full rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm font-bold text-[var(--text)]"
            >
              {showAll ? "收起，只看最近 5 条" : `查看全部（共 ${rows.length} 条）`}
            </button>
          ) : null}
          <p className="mt-2 text-xs text-[var(--faint)]">
            记错了可以删掉这一条——总数、时长、曲线和日历都会按删后的记录重新计算。
          </p>
          {(() => {
            const omitted = Math.max(0, data.totalCount + data.futureRecordCount - rows.length);
            const noSource = rows.filter((r) => r.source === null).length;
            const noMinutes = rows.filter((r) => r.minutes === null).length;
            const noNote = rows.filter((r) => r.note === null).length;
            const items = [
              omitted > 0
                ? `列表本次只返回最近 ${rows.length} 条，另有 ${omitted} 条不在列表里（汇总仍按全部已存记录算，列表本身不完整）`
                : null,
              noSource > 0 ? `返回行里 ${noSource} 条旧来源未记录，无法判断是手动还是聊天记录` : null,
              noMinutes > 0 ? `${noMinutes} 条时长未知，不按 0 分钟算` : null,
              noNote > 0 ? `${noNote} 条无备注` : null,
            ].filter((x): x is string => x !== null);
            return items.length > 0 ? (
              <DataStateNote symbol="◑" label="部分数据">
                已有记录照常显示；缺失的是：{items.join("；")}。
              </DataStateNote>
            ) : null;
          })()}
        </>
      )}
    </section>
  );
}

/* ---------------- app ---------------- */

// The ledger surfaces, rendered only from a dashboard payload that
// passed the L2.4 state checks (a fresh good read, or the retained
// last-good read under a failure banner).
function DashboardContent({ data }: { data: Dashboard }) {
  const [formOpen, setFormOpen] = useState(false);
  const [calendarPickedMonth, setCalendarPickedMonth] = useState<string | null>(null);
  const calendarMonth = calendarPickedMonth ?? data.thisMonth;
  return (
    <>
      <section className={sectionCls} aria-label="总览">
        <p className="text-sm text-[var(--dim)]">累计家庭活动</p>
        <p className="mt-1 font-display text-5xl font-black leading-none tnum">
          {data.totalCount}
          <span className="ml-2 text-xl font-bold text-[var(--dim)]">次</span>
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <p className="text-[var(--faint)]">累计已知时长</p>
            <p className="mt-0.5 text-base font-bold tnum">
              {formatMinutes(data.totalKnownMinutes)}
            </p>
            {data.unknownMinutesCount > 0 ? (
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                另有 <span className="tnum">{data.unknownMinutesCount}</span> 次时长未知，未计入
              </p>
            ) : null}
          </div>
          <div>
            <p className="text-[var(--faint)]">本月次数</p>
            <p className="mt-0.5 text-base font-bold tnum">{data.thisMonthCount} 次</p>
          </div>
          <div>
            <p className="text-[var(--faint)]">最近一次</p>
            <p className="mt-0.5 text-base font-bold">
              {data.lastActivityDate
                ? formatDay(data.lastActivityDate, data.today)
                : data.futureRecordCount > 0 ? "已计入的还没有" : "还没有记录"}
            </p>
          </div>
        </div>
        <p className="mt-4 border-t border-[var(--border)] pt-3 text-base">
          {data.totalCount === 0 && data.futureRecordCount === 0
            ? "○ 空态（读取成功）：账本还是空的。记下第一条家庭活动，积累从这里开始。"
            : data.totalCount === 0
              ? "◑ 部分数据：已计入记录为 0 条，但账本不空——只有未来日期记录，累计结论要等日期到达或补记今天及以前的活动。"
              : data.thisMonthCount === 0
                ? "◌ 本月无符合项：这个月还没有新的记录（账本本身不空）。记下一次，这个月的节奏就续上了，积累也继续往前走。"
              : "这个月保持着记下来的节奏——累计是底子，本月是新长出来的部分，一次一次记，就是在长。"}
        </p>
        {data.totalCount === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            也可以在聊天里告诉 Muse，由 Muse 代记（来源会标为聊天记录）。
          </p>
        ) : null}
        {data.futureRecordCount > 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            有 <span className="tnum">{data.futureRecordCount}</span>{" "}
            条记录日期在今天之后，未计入累计；这些记录会在日期到达后自动计入累计，无需重新记录，也可以直接在最近记录里删除。
          </p>
        ) : null}
        <OverviewPartialNote data={data} />
        <OverviewProvenance data={data} />
      </section>

      <section className={sectionCls} aria-label="记一条家庭活动">
        <button
          type="button"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((v) => !v)}
          className="w-full rounded-lg border border-[var(--accent)] px-4 py-3 text-base font-bold text-[var(--accent)]"
        >
          {formOpen ? "收起" : "＋记一条"}
        </button>
        <p className="mt-2 text-sm text-[var(--dim)]">
          平时在聊天里告诉 Muse 就能代记（来源会标为聊天记录）；这里是手动记录的备用入口，需要时点开。
        </p>
        {formOpen ? (
          <div className="mt-4 border-t border-[var(--border)] pt-4">
            <p className="mb-4 text-sm text-[var(--dim)]">十秒钟记完：日期、类型必填，时长和备注都可以留空。</p>
            <RecordForm data={data} />
          </div>
        ) : null}
      </section>

      <FoldSection
        title="每周积累"
        summary={`累计 ${data.totalCount} 次 · 近 4 周 +${data.series
          .slice(-4)
          .reduce((sum, p) => sum + p.newCount, 0)} 次`}
        provenance={<WeeklyProvenance data={data} />}
      >
        <p className="mb-2 text-sm text-[var(--dim)]">按周累计次数，长期看这条线怎么长。</p>
        <AccumulationChart data={data} />
      </FoldSection>

      <FoldSection
        title="月历"
        summary={
          data.lastActivityDate
            ? `本月 ${data.thisMonthCount} 次 · 最近一次 ${formatDay(data.lastActivityDate, data.today)}`
            : `本月 ${data.thisMonthCount} 次 · ${data.futureRecordCount > 0 ? "已计入的还没有" : "还没有记录"}`
        }
        provenance={<CalendarProvenance data={data} month={calendarMonth} />}
      >
        <p className="mb-3 text-sm text-[var(--dim)]">有记录的日期标出次数（● ×N），没有标记的日期留空。</p>
        <MonthCalendar
          data={data}
          month={calendarMonth}
          onMonthChange={setCalendarPickedMonth}
        />
      </FoldSection>

      <RecentRecords data={data} />

      <FoldSection
        title="管理活动类型"
        summary="类型可以自由增删，删掉的类型不会影响已经记下的活动。"
        provenance={<TypeProvenance data={data} />}
      >
        <TypeManager types={data.types} storedCount={data.totalCount + data.futureRecordCount} />
      </FoldSection>
    </>
  );
}

export function App() {
  // The ONE client read path. Writes are addActivity / deleteActivity /
  // addType / deleteType; recordFamilyActivityFromChat is never called
  // from the client.
  const dashboard = useQuery({ queryKey: ["dashboard"], queryFn: () => api.getDashboard({}) });
  const raw = dashboard.data;
  const corruption =
    raw && !dashboard.isError && !raw.forbidden && raw.failure === null
      ? dashboardCorruption(raw)
      : [];
  const good =
    raw && !dashboard.isError && !raw.forbidden && raw.failure === null && corruption.length === 0
      ? raw
      : null;
  // Retain the last successful, uncorrupted read with its real
  // timestamp: an internal-failure payload is a zeroed success
  // response that would otherwise overwrite the cache, and a corrupt
  // payload must never replace real records with a fake empty ledger.
  // Forbidden never enters this slot and never renders it.
  const [lastGood, setLastGood] = useState<{ data: Dashboard; at: number } | null>(null);
  const dataUpdatedAt = dashboard.dataUpdatedAt;
  useEffect(() => {
    if (good) {
      setLastGood((prev) =>
        prev?.data === good && prev.at === dataUpdatedAt ? prev : { data: good, at: dataUpdatedAt },
      );
    }
  }, [good, dataUpdatedAt]);

  const forbidden = Boolean(raw && !dashboard.isError && raw.forbidden);
  const failureKind: "transport" | "internal" | "corrupt" | null = dashboard.isError
    ? "transport"
    : raw?.failure === "internal"
      ? "internal"
      : corruption.length > 0
        ? "corrupt"
        : null;
  const shown = good
    ? { data: good, at: dataUpdatedAt }
    : failureKind && !forbidden
      ? lastGood
      : null;
  const failureText =
    failureKind === "transport"
      ? "这次读取家庭活动账本的请求没有成功返回（网络或服务中断），具体原因界面无法确认。"
      : failureKind === "internal"
        ? "服务端读取账本时返回固定类别 failure = internal，异常细节已整段丢弃，具体原因未记录/无法确认。"
        : `返回的账本内容有不一致：${corruption.join("；")}。没有把这份内容当空账本或 0 显示。`;
  // Read-only retry: refetches the same getDashboard query, never a
  // write mutation.
  const retryButton = (
    <button
      type="button"
      onClick={() => void dashboard.refetch()}
      disabled={dashboard.isFetching}
      className="mt-3 min-h-11 rounded-lg border border-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--accent)] disabled:opacity-50"
    >
      {dashboard.isFetching ? "◐ 重新读取中…" : "重新读取（只读，不写入）"}
    </button>
  );

  return (
    <div className="min-h-full bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim />
      <main className="mx-auto w-full max-w-3xl space-y-5 px-4 pb-16 pt-6">
        {dashboard.isPending ? (
          <section className={sectionCls}>
            <p role="status" className="py-10 text-center text-base font-bold text-[var(--text)]">
              ◐ 加载中：正在打开账本…
            </p>
            <p className="text-center text-sm leading-6 text-[var(--dim)]">
              正在读取家庭活动的总览、每周积累、月历、最近记录和活动类型。结果出来前次数与时长都未知，不显示
              0，也不先当空账本。
            </p>
            <AccessProvenance state="loading" />
          </section>
        ) : forbidden ? (
          <section className={sectionCls}>
            <p className="font-display text-xl font-bold">⊘ 无权限：这本账只对所有者开放</p>
            <p className="mt-2 text-sm leading-6 text-[var(--dim)]">
              这里记录的是所有者的家庭时光账本，当前访问身份无权查看，也不能写入或删除任何记录。这不是空账本，也不是读取失败；账本内容没有下发，记一条、删除和管理类型等受限控件未显示。请以所有者身份打开。
            </p>
            <AccessProvenance state="forbidden" />
          </section>
        ) : failureKind && !shown ? (
          <section className={sectionCls}>
            <p role="alert" className="text-base font-bold">
              {failureKind === "corrupt" ? "✕ 数据损坏/不可解析。" : "⚠ 账本暂时打不开。"}
            </p>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
              {failureKind === "corrupt" ? "" : "⚠ 读取失败（不是空账本）："}
              {failureText}
              {failureKind === "corrupt"
                ? "这次也没有可保留的旧数据。"
                : "数据没有丢，是这次读取失败了；这次没有可保留的旧数据，所以不显示任何次数。"}
            </p>
            {retryButton}
            <AccessProvenance state="error" />
          </section>
        ) : shown ? (
          <>
            {failureKind ? (
              <section className={sectionCls}>
                <p role="alert" className="text-base font-bold">
                  {failureKind === "corrupt"
                    ? "✕ 数据损坏/不可解析：下面保留上次成功读取的账本。"
                    : "⚠ 读取失败：下面保留上次成功读取的账本。"}
                </p>
                <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
                  {failureText}下面是 {formatReadTime(shown.at)}（America/Los_Angeles）成功读取的旧数据，不是这次的新结果；在重新读取成功前，新增或删除是否已反映无法判断。
                </p>
                {retryButton}
              </section>
            ) : dashboard.isFetching ? (
              <p role="status" className="text-sm font-bold text-[var(--text)]">
                ◐ 加载中：正在重新读取账本（总览、每周积累、月历、最近记录和活动类型）…下面仍是上次成功读取的内容。
              </p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-[var(--dim)]">
                ◷ 数据时间：上次成功读取 {formatReadTime(shown.at)}（America/Los_Angeles）·
                账本今天 {shown.data.today}。本页没有既有新鲜度阈值，只显示真实时间，不判定过期。
              </p>
              {!failureKind ? (
                <button
                  type="button"
                  onClick={() => void dashboard.refetch()}
                  disabled={dashboard.isFetching}
                  className="min-h-11 shrink-0 rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-50"
                >
                  重新读取（只读）
                </button>
              ) : null}
            </div>
            <DashboardContent data={shown.data} />
          </>
        ) : (
          <section className={sectionCls}>
            <p role="alert" className="text-base font-bold">
              ⚠ 读取失败：这次读取没有返回可展示的账本。
            </p>
            {retryButton}
            <AccessProvenance state="error" />
          </section>
        )}
      </main>
    </div>
  );
}
