// TRADING-MERGE-001: the 「交易」 tab — the merged 交易日志 panel,
// rendered from the trading dataset that getDashboard returns as
// its optional `trading` field (stored via saveTradingData /
// appendTradingJournal, fully separate from the finance payload).
// Section order follows the merge brief: 总览卡 → 统计条 →
// 重要日子 → Calendar → 累计已实现曲线 + 每日已实现柱状 →
// 总市值曲线 → 标的排名 → 已平仓 → 持仓 + 未平仓期权 → 流水 →
// 口径说明. Colour never carries meaning alone: every gain/loss
// also carries a +/− sign and a ▲▼ glyph (the user is
// colour-weak); colours come from this page's Okabe-Ito tokens.

import { useMemo, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { Provenance } from "./Provenance";
import { MutationState, type MutationFeedback } from "./MutationState";
import { DataState } from "./DataState";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

/* ---------------------------------- types ---------------------------------- */

interface StatBlock {
  trades: number;
  wins: number;
  losses: number;
  win_rate: number; // fraction 0..1 or percent; fmtWinRate normalizes
  realized: number;
  avg_win: number;
  avg_loss: number;
  profit_factor: number | null;
  best: number;
  worst: number;
}

interface Position {
  account: string;
  ticker: string;
  name: string;
  qty: number;
  price: number;
  value: number;
  cost: number | null;
  is_option: boolean;
}

interface OpenOption {
  account: string;
  ticker: string;
  exp: string; // YYYY-MM-DD
  strike: number;
  type: "put" | "call";
  contracts: number; // negative = short (sold)
  avg_premium: number;
  opened: string;
}

interface ClosedTrade {
  kind: "option" | "stock";
  account: string;
  ticker: string;
  label: string;
  contracts: number | null;
  shares?: number;
  opened: string | null; // null = cost unknown / no open record (e.g. RSU sells)
  closed: string; // YYYY-MM-DD
  pnl: number | null; // null = cost basis unknown
  how: string;
  basis_known: boolean;
}

interface JournalRow {
  date: string; // YYYY-MM-DD
  account: string;
  ticker: string;
  type: string;
  subtype: string;
  qty: number;
  price: number;
  amount: number;
  name: string;
  is_option: boolean;
  is_dca: boolean;
}

interface DailyRow {
  date: string; // YYYY-MM-DD
  value: number;
  pnl: number | null; // null on the first day
  flow: number;
}

interface RealizedDailyRow {
  date: string; // YYYY-MM-DD, every calendar day
  inflow: number;
  realized: number;
  realized_options: number;
  cum_realized: number;
}

type EventType = "earnings" | "macro" | "option_expiry";

interface CalEvent {
  date: string; // YYYY-MM-DD
  label: string;
  type: EventType;
}

interface TradingDataset {
  generated_at: string; // ISO timestamp
  accounts: Record<string, string>;
  current_total: number | null;
  positions: Position[];
  open_options: OpenOption[];
  closed_trades: ClosedTrade[];
  journal: JournalRow[];
  daily: DailyRow[];
  realized_daily: RealizedDailyRow[];
  events: CalEvent[];
  stats: {
    all: StatBlock | null;
    options: StatBlock | null;
    stocks: StatBlock | null;
  };
  by_ticker: Record<string, { pnl: number; trades: number; wins: number }>;
  dividends_total: number | null;
  max_drawdown_pct: number | null;
  unusableFields: Record<string, string>;
  data_start: string; // YYYY-MM-DD
}

// The stored document is pipeline-shaped JSON; normalize the
// top level defensively so a partial or older push renders its
// honest gaps instead of crashing the whole dashboard.
function normalizeTradingDataset(raw: Record<string, unknown>): TradingDataset {
  const unusableFields: Record<string, string> = {};
  const num = (key: string): number | null => {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    unusableFields[key] = v == null ? "缺失" : "不是有限数字";
    return null;
  };
  const str = (key: string): string => {
    const v = raw[key];
    if (typeof v === "string" && v) return v;
    unusableFields[key] = v == null || v === "" ? "缺失" : "不是文字";
    return "";
  };
  const arr = (key: string): unknown[] => {
    const v = raw[key];
    if (!Array.isArray(v)) {
      unusableFields[key] = v == null ? "缺失" : "不是数组";
      return [];
    }
    const rows = v.filter((row) => row && typeof row === "object" && !Array.isArray(row));
    if (rows.length !== v.length) unusableFields[key] = `${v.length - rows.length} 行不是对象，已隔离`;
    return rows;
  };
  const statsRaw = raw["stats"] && typeof raw["stats"] === "object" && !Array.isArray(raw["stats"])
    ? (raw["stats"] as Record<string, unknown>) : {};
  if (raw["stats"] != null && Object.keys(statsRaw).length === 0 && typeof raw["stats"] !== "object") unusableFields["stats"] = "不是对象";
  const stat = (key: string): StatBlock | null => {
    const v = statsRaw[key];
    if (v == null) return null;
    if (typeof v !== "object" || Array.isArray(v)) { unusableFields[`stats.${key}`] = "不是对象"; return null; }
    const row = v as Record<string, unknown>;
    const required = ["trades", "wins", "losses", "win_rate", "realized", "avg_win", "avg_loss", "best", "worst"];
    if (required.some((field) => typeof row[field] !== "number" || !Number.isFinite(row[field]))) {
      unusableFields[`stats.${key}`] = "必要数字字段缺失或不可解析";
      return null;
    }
    return v as StatBlock;
  };
  const objectField = (key: string): Record<string, unknown> => {
    const v = raw[key];
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    unusableFields[key] = v == null ? "缺失" : "不是对象";
    return {};
  };
  return {
    generated_at: str("generated_at"),
    accounts: objectField("accounts") as Record<string, string>,
    current_total: num("current_total"),
    positions: arr("positions") as Position[],
    open_options: arr("open_options") as OpenOption[],
    closed_trades: arr("closed_trades") as ClosedTrade[],
    journal: arr("journal") as JournalRow[],
    daily: arr("daily") as DailyRow[],
    realized_daily: arr("realized_daily") as RealizedDailyRow[],
    events: arr("events") as CalEvent[],
    stats: { all: stat("all"), options: stat("options"), stocks: stat("stocks") },
    by_ticker: objectField("by_ticker") as TradingDataset["by_ticker"],
    dividends_total: num("dividends_total"),
    max_drawdown_pct: num("max_drawdown_pct"),
    data_start: str("data_start"),
    unusableFields,
  };
}

function TradingFieldState({ data, field, empty }: { data: TradingDataset; field: string; empty: string }) {
  const issue = data.unusableFields[field];
  return issue
    ? <DataState kind="corrupt">交易集字段 {field} {issue}；该表面无法安全判断，不冒充还没有数据，也不按 0。其它可用表面照常显示。</DataState>
    : <DataState kind="empty">{empty}</DataState>;
}

/* --------------------------------- formatting ------------------------------- */
// Gains/losses are ALWAYS rendered with a sign and an arrow
// symbol alongside colour — colour alone never carries meaning.

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usd0 = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

function fmtMoney(n: number): string {
  return usd.format(n);
}

function fmtMoney0(n: number): string {
  return usd0.format(n);
}

/** "+$1,234.56" / "-$56.00" / "$0.00" — sign always explicit for nonzero. */
function fmtSigned(n: number): string {
  if (n > 0) return `+${usd.format(n)}`;
  if (n < 0) return `-${usd.format(Math.abs(n))}`;
  return usd.format(0);
}

/** Compact signed for calendar cells: "+$1.2k" / "-$340". */
function fmtSignedCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k`;
  return `${sign}$${Math.round(abs)}`;
}

/**
 * Compact realized for calendar cells: "▲$1.2k" / "▼$646".
 * The ▲/▼ arrow carries the direction, so the redundant +/− sign is
 * dropped — at phone widths a 7-glyph "▲ +$1.2k" overflows the cell
 * and gets clipped. Full signed precision stays in the aria-label,
 * the tap-through day detail and the month totals.
 */
function fmtArrowCompact(n: number): string {
  const abs = Math.abs(n);
  const body =
    abs >= 1000 ? `$${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k` : `$${Math.round(abs)}`;
  return `${arrow(n)}${body}`;
}

/** ▲ for gains, ▼ for losses, — for flat. */
function arrow(n: number): string {
  if (n > 0) return "▲";
  if (n < 0) return "▼";
  return "—";
}

function pnlClass(n: number): string {
  if (n > 0) return "text-[var(--up)]";
  if (n < 0) return "text-[var(--down)]";
  return "text-[var(--dim)]";
}

/** win_rate may arrive as a fraction (0.82) or a percent (82). */
function fmtWinRate(w: number): string {
  const pct = w <= 1 ? w * 100 : w;
  return `${pct.toFixed(1)}%`;
}

function fmtPct(x: number): string {
  return `${x.toFixed(1)}%`;
}

/** "2026-10-24" -> local Date (no timezone shifting). Null/invalid -> Invalid Date. */
function parseDate(s: string | null | undefined): Date {
  if (!s || typeof s !== "string") return new Date(NaN);
  const [y = 1970, m = 1, d = 1] = s.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d))
    return new Date(NaN);
  return new Date(y, m - 1, d);
}

function fmtDate(s: string | null | undefined): string {
  const d = parseDate(s);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function fmtDateFull(s: string | null | undefined): string {
  const d = parseDate(s);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function fmtQty(n: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 4,
  }).format(n);
}

/** Whole days from `from` date string to `to` date string. */
function daysBetween(
  from: string | null | undefined,
  to: string | null | undefined,
): number {
  const a = parseDate(from).getTime();
  const b = parseDate(to).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86400000);
}

/* ---------------------------------- shared --------------------------------- */

const EVENT_LABELS: Record<EventType, string> = {
  earnings: "财报",
  macro: "宏观",
  option_expiry: "期权到期",
};

const HOW_LABELS: Record<string, string> = {
  expired: "到期作废",
  buy_to_close: "买回平仓",
  sell_to_close: "卖出平仓",
  assigned: "被指派",
  exercised: "行权",
  sell: "卖出",
  short_sell: "做空卖出",
};

const SECTION_PROVENANCE: Record<string,string> = {"每日已实现日历":"tradingCalendar","累计已实现盈亏曲线":"tradingCum","每日已实现盈亏":"tradingDaily","总市值曲线":"tradingEquity","标的已实现排名":"tradingRank","已平仓交易":"tradingClosed","当前持仓":"tradingPositions","未平仓期权":"tradingOpenOptions","交易流水":"tradingJournal"};
function Section({
  title,
  right,
  children,
  provenanceMissing,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
  provenanceMissing?: string[];
}) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
        {right}
      </div>
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
        {SECTION_PROVENANCE[title] ? <Provenance id={SECTION_PROVENANCE[title]} currentMissing={provenanceMissing} /> : null}
        {children}
      </div>
    </section>
  );
}

function SegControl<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  ariaLabel: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex rounded-full border border-[var(--border)] bg-[var(--surface-alt)] p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={
            value === o.value
              ? // L2.2: selected chip = bold + 2px underline, never background colour alone.
                "rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white underline decoration-2 underline-offset-4"
              : "rounded-full px-3 py-1 text-xs text-[var(--dim)]"
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function SignedValue({
  n,
  className = "",
  compact = false,
}: {
  n: number;
  className?: string;
  compact?: boolean;
}) {
  return (
    <span className={`font-num ${pnlClass(n)} ${className}`}>
      {arrow(n)} {compact ? fmtSignedCompact(n) : fmtSigned(n)}
    </span>
  );
}

function accountName(data: TradingDataset, key: string): string {
  return data.accounts[key] ?? key;
}

/* --------------------------- overview card + stats -------------------------- */

type Scope = "all" | "options" | "stocks";

function StatCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-[var(--surface-alt)] px-3 py-2.5">
      <p className="text-[11px] text-[var(--dim)]">{label}</p>
      <p className="font-num mt-1 text-base font-semibold text-[var(--text)]">
        {children}
      </p>
    </div>
  );
}

function TradingOverview({ data }: { data: TradingDataset }) {
  const [scope, setScope] = useState<Scope>("all");
  const s = data.stats[scope];
  const generated = new Date(data.generated_at);
  const generatedText = Number.isNaN(generated.getTime())
    ? data.generated_at
    : generated.toLocaleString("zh-CN", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });

  return (
    <>
      <section aria-label="交易总览">
        <Provenance id="tradingOverview" currentMissing={[!s?"所选口径无统计":"", !data.generated_at?"generated_at 缺失":""]} />
        <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs text-[var(--dim)]">自营账户总市值</p>
              <p className="font-num mt-1 text-4xl font-bold text-[var(--text)]">
                {data.current_total == null ? "—" : fmtMoney(data.current_total)}
              </p>
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                数据截至 {generatedText || "未提供"} · 起始 {data.data_start ? fmtDateFull(data.data_start) : "未提供"}（此处没有既有新鲜度阈值，只显示真实时间）
              </p>
            </div>
            <SegControl<Scope>
              value={scope}
              onChange={setScope}
              ariaLabel="已实现盈亏统计口径"
              options={[
                { value: "all", label: "全部" },
                { value: "options", label: "期权" },
                { value: "stocks", label: "股票" },
              ]}
            />
          </div>

          {data.current_total == null || data.dividends_total == null || data.max_drawdown_pct == null || !data.generated_at || !data.data_start ? <DataState kind="partial">可用交易统计照常显示；缺失或不可解析：{Object.entries(data.unusableFields).filter(([k]) => ["current_total","dividends_total","max_drawdown_pct","generated_at","data_start"].includes(k)).map(([k,v]) => `${k}（${v}）`).join("、")}。对应金额、回撤或日期无法判断，不按 0。</DataState> : null}
          {s ? (
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <StatCell label="已实现盈亏">
                <SignedValue n={s.realized} />
              </StatCell>
              <StatCell label="胜率">
                <span className="text-[var(--text)]">{fmtWinRate(s.win_rate)}</span>
                <span className="ml-1.5 text-xs font-normal text-[var(--dim)]">
                  {s.wins} 胜 / {s.losses} 负
                </span>
              </StatCell>
              <StatCell label="最大回撤">
                <span className="text-[var(--down)]">
                  {data.max_drawdown_pct == null ? "—" : `▼ -${fmtPct(data.max_drawdown_pct)}`}
                </span>
              </StatCell>
              <StatCell label="累计股息">
                {data.dividends_total == null ? "—" : <SignedValue n={data.dividends_total} />}
              </StatCell>
            </div>
          ) : (
            <TradingFieldState data={data} field={`stats.${scope}`} empty="交易集读取成功，但当前选择口径确实没有已平仓交易统计；可切换全部、期权或股票。" />
          )}
        </div>
      </section>

      {s ? (
        <section aria-label="交易统计条" className="mt-3">
          <div className="grid grid-cols-2 gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-5 sm:p-4">
            <StatCell label="平均盈利">
              <SignedValue n={s.avg_win} />
            </StatCell>
            <StatCell label="平均亏损">
              <SignedValue n={s.avg_loss} />
            </StatCell>
            <StatCell label="盈亏比">
              <span className="text-[var(--text)]">
                {s.profit_factor != null ? s.profit_factor.toFixed(2) : "—"}
              </span>
            </StatCell>
            <StatCell label="最佳单笔">
              <SignedValue n={s.best} />
            </StatCell>
            <StatCell label="最差单笔">
              <SignedValue n={s.worst} />
            </StatCell>
          </div>
        </section>
      ) : null}
    </>
  );
}

/* ------------------------------ upcoming events ----------------------------- */

function UpcomingEvents({ data }: { data: TradingDataset }) {
  const today = (data.generated_at ?? "").slice(0, 10);
  const upcoming = data.events
    .filter((e) => e.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 5);
  if (upcoming.length === 0) return <section aria-label="即将到来的重要日子" className="mt-4"><Provenance id="tradingEvents" />{data.events.length === 0 ? <TradingFieldState data={data} field="events" empty="重要日子读取成功，但交易集确实没有事件行；下一次交易同步后再查看。" /> : <DataState kind="filtered">交易集有 {data.events.length} 个事件，但以生成日 {today || "未提供"} 筛选后没有未来事项。</DataState>}</section>;
  return (
    <section aria-label="即将到来的重要日子" className="mt-4">
      <Provenance id="tradingEvents" />
      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
        <p className="text-xs font-semibold text-[var(--event)]">
          ◆ 接下来值得注意的日子
        </p>
        <ul className="mt-2 space-y-1.5">
          {upcoming.map((e, i) => (
            <li key={`${e.date}-${i}`} className="flex items-baseline gap-2 text-sm">
              <span className="font-num shrink-0 text-[var(--dim)]">
                {fmtDate(e.date)}
              </span>
              <span className="shrink-0 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--event)]">
                {EVENT_LABELS[e.type]}
              </span>
              <span className="text-[var(--text)]">{e.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* --------------------------------- calendar -------------------------------- */

function PnlCalendar({ data }: { data: TradingDataset }) {
  const realizedDaily: RealizedDailyRow[] = useMemo(
    () => [...(data.realized_daily ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
    [data.realized_daily],
  );
  const byDate = useMemo(
    () => new Map(realizedDaily.map((d) => [d.date, d])),
    [realizedDaily],
  );
  const eventsByDate = useMemo(() => {
    const m = new Map<string, CalEvent[]>();
    for (const e of data.events) {
      const arr = m.get(e.date) ?? [];
      arr.push(e);
      m.set(e.date, arr);
    }
    return m;
  }, [data.events]);

  const latest = realizedDaily[realizedDaily.length - 1];
  const latestMonthRaw = (latest?.date ?? data.generated_at ?? "").slice(0, 7);
  const latestMonth = /^\d{4}-\d{2}$/.test(latestMonthRaw)
    ? latestMonthRaw
    : new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState<string | null>(null);
  const ym = month ?? latestMonth;
  const [yy = 1970, mm = 1] = ym.split("-").map(Number);
  const [selected, setSelected] = useState<string | null>(null);

  const daysInMonth = new Date(yy, mm, 0).getDate();
  const startOffset = new Date(yy, mm - 1, 1).getDay();
  const cells: (string | null)[] = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++)
    cells.push(`${ym}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7 !== 0) cells.push(null);

  const monthRows = realizedDaily.filter((d) => d.date.startsWith(ym));
  const monthRealized = monthRows.reduce((sum, d) => sum + (d.realized ?? 0), 0);
  const maxAbsRealized = monthRows.reduce(
    (m, d) => Math.max(m, Math.abs(d.realized ?? 0)),
    0,
  );

  const shiftMonth = (delta: number) => {
    const nd = new Date(yy, mm - 1 + delta, 1);
    setMonth(
      `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, "0")}`,
    );
  };

  const selRow = selected ? byDate.get(selected) : undefined;
  const selEvents = selected ? (eventsByDate.get(selected) ?? []) : [];

  if (realizedDaily.length === 0) {
    return (
      <Section title="每日已实现日历" provenanceMissing={[data.realized_daily.length===0?"realized_daily 缺失":""]}>
        <TradingFieldState data={data} field="realized_daily" empty="逐日已实现读取成功，但确实没有日行；下一次交易同步后再查看日历。" />
      </Section>
    );
  }

  return (
    <Section title="每日已实现日历" provenanceMissing={[data.realized_daily.length===0?"realized_daily 缺失":""]}>
      <div className="mb-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label="上一个月"
          className="rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
        >
          ← 上月
        </button>
        <p className="font-num text-sm font-semibold text-[var(--text)]">
          {yy} 年 {mm} 月
        </p>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label="下一个月"
          className="rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--text)]"
        >
          下月 →
        </button>
      </div>

      <div className="grid grid-cols-7 gap-[3px] text-center text-[11px] text-[var(--dim)]">
        {["日", "一", "二", "三", "四", "五", "六"].map((w) => (
          <div key={w} className="py-1">
            周{w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-[3px]">
        {cells.map((date, i) => {
          if (date === null)
            return <div key={`pad-${i}`} className="min-h-[88px]" aria-hidden="true" />;
          const row = byDate.get(date);
          const evs = eventsByDate.get(date) ?? [];
          const dayNum = Number(date.slice(8));
          const isSel = selected === date;
          const realized = row?.realized ?? 0;
          const hasRealized = !!row && realized !== 0;
          // Background tint intensity is auxiliary only — meaning is carried by +/− and ▲▼ text.
          const intensity =
            hasRealized && maxAbsRealized > 0
              ? 0.06 + 0.16 * Math.min(1, Math.abs(realized) / maxAbsRealized)
              : 0;
          const tintStyle =
            hasRealized && intensity > 0
              ? {
                  backgroundColor:
                    realized > 0
                      ? `rgba(0, 158, 115, ${intensity.toFixed(3)})`
                      : `rgba(213, 94, 0, ${intensity.toFixed(3)})`,
                }
              : undefined;
          const ariaParts = [fmtDateFull(date)];
          if (row) {
            if (hasRealized)
              ariaParts.push(`已实现 ${arrow(realized)} ${fmtSigned(realized)}`);
            if (!hasRealized) ariaParts.push("已实现 0");
          } else {
            ariaParts.push("无逐日数据");
          }
          if (evs.length) ariaParts.push(`有 ${evs.length} 个重要事件`);
          return (
            <button
              key={date}
              type="button"
              onClick={() => setSelected(date)}
              aria-pressed={isSel}
              aria-label={ariaParts.join("，")}
              style={tintStyle}
              className={`relative flex min-h-[88px] flex-col items-stretch rounded-md border px-[3px] py-1 text-left ${
                isSel
                  ? // L2.2: selected day = thick inset ring + 已选 text below, not border colour alone.
                    "border-[var(--text)] bg-[var(--surface-alt)] shadow-[inset_0_0_0_2px_var(--text)]"
                  : "border-[var(--border)] bg-[var(--surface-alt)]/40"
              }`}
            >
              <span className="flex items-start justify-between">
                <span className="text-[11px] text-[var(--dim)]">
                  {dayNum}
                  {isSel ? <span className="ml-1 text-[9px] font-bold text-[var(--text)]">已选</span> : null}
                </span>
                {evs.length > 0 && (
                  <span className="text-[10px] leading-none text-[var(--event)]">
                    ◆
                  </span>
                )}
              </span>
              <span className="mt-auto flex flex-col gap-0.5">
                {hasRealized && (
                  <span
                    className={`font-num text-[9px] leading-tight font-semibold tracking-tight whitespace-nowrap ${pnlClass(realized)}`}
                  >
                    {fmtArrowCompact(realized)}
                  </span>
                )}
                {row && !hasRealized && (
                  <span className="font-num text-[10px] text-[var(--dim)]">—</span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-[var(--surface-alt)] px-3 py-2 text-sm">
        {monthRows.length === 0 ? <DataState kind="filtered">当前选择的 {ym} 没有逐日已实现行；不把无记录月份合计成 0，可切换月份。</DataState> : <span className="text-[var(--dim)]">本月已实现合计 <SignedValue n={monthRealized} /></span>}
        <span className="text-xs text-[var(--dim)]">
          （{yy} 年 {mm} 月 · {monthRows.length} 天）
        </span>
      </div>

      <p className="mt-2 text-[11px] text-[var(--dim)]">
        ◆ = 当天有重要日子（财报 / 宏观 / 期权到期），点日期查看。
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
        已实现 = 当日平仓落定的盈亏，成本未知的卖出不计入；无平仓的日子已实现记 0。
      </p>

      {selected && (
        <div className="mt-3 rounded-lg bg-[var(--surface-alt)] px-3 py-2.5 text-sm">
          <p className="font-semibold text-[var(--text)]">{fmtDateFull(selected)}</p>
          {selRow ? (
            <div className="mt-1 space-y-1 text-[var(--dim)]">
              <p>
                已实现{" "}
                {selRow.realized !== 0 ? (
                  <SignedValue n={selRow.realized} />
                ) : (
                  <span className="font-num text-[var(--text)]">$0.00</span>
                )}
              </p>
              <p className="font-num text-xs">
                其中期权已实现 {fmtSigned(selRow.realized_options ?? 0)}
                <span className="mx-1.5">·</span>
                累计已实现 {fmtSigned(selRow.cum_realized ?? 0)}
              </p>
            </div>
          ) : (
            <p className="mt-1 text-[var(--dim)]">当天不在 realized_daily 覆盖范围内。</p>
          )}
          {selEvents.length > 0 && (
            <ul className="mt-2 space-y-1">
              {selEvents.map((e, i) => (
                <li key={`${e.label}-${i}`} className="flex items-baseline gap-2">
                  <span className="shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5 text-[11px] text-[var(--event)]">
                    ◆ {EVENT_LABELS[e.type]}
                  </span>
                  <span className="text-[var(--text)]">{e.label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}

/* ------------------------- realized daily time series ------------------------ */

function RealizedTip(props: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload: RealizedDailyRow }>;
}) {
  if (!props.active || !props.payload?.length) return null;
  const row = props.payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold text-[var(--text)]">{fmtDateFull(row.date)}</p>
      <p className="font-num mt-1 text-[var(--dim)]">
        累计已实现 <span className="text-[var(--text)]">{fmtSigned(row.cum_realized)}</span>
      </p>
      <p className="mt-0.5">
        当日已实现{" "}
        {row.realized !== 0 ? <SignedValue n={row.realized} /> : <span className="font-num">$0.00</span>}
      </p>
      <p className="font-num mt-0.5 text-[var(--dim)]">
        当日进账 {row.inflow > 0 ? fmtSigned(row.inflow) : fmtMoney(0)}
      </p>
    </div>
  );
}

function DailyRealizedTip(props: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload: RealizedDailyRow }>;
}) {
  if (!props.active || !props.payload?.length) return null;
  const row = props.payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold text-[var(--text)]">{fmtDateFull(row.date)}</p>
      <p className="mt-1">
        当日已实现{" "}
        {row.realized !== 0 ? <SignedValue n={row.realized} /> : <span className="font-num">$0.00</span>}
      </p>
      <p className="font-num mt-0.5 text-[var(--dim)]">
        累计 {fmtSigned(row.cum_realized)} · 进账 {row.inflow > 0 ? fmtSigned(row.inflow) : fmtMoney(0)}
      </p>
    </div>
  );
}

function CumRealizedCurve({ data }: { data: TradingDataset }) {
  const rows = useMemo(
    () => [...(data.realized_daily ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
    [data.realized_daily],
  );
  if (rows.length < 2) {
    return (
      <Section title="累计已实现盈亏曲线" provenanceMissing={[data.realized_daily.length<2?"逐日已实现不足":""]}>
        {data.unusableFields["realized_daily"] ? <TradingFieldState data={data} field="realized_daily" empty="" /> : <DataState kind="partial">逐日已实现只有 {rows.length} 天，少于绘线所需的 2 天；趋势无法判断，不补点。</DataState>}
      </Section>
    );
  }
  const latestCum = rows[rows.length - 1]?.cum_realized ?? 0;
  return (
    <Section
      title="累计已实现盈亏曲线" provenanceMissing={[data.realized_daily.length<2?"逐日已实现不足":""]}
      right={
        <span className="text-xs text-[var(--dim)]">
          最新累计 <SignedValue n={latestCum} compact />
        </span>
      }
    >
      <div aria-label="累计已实现盈亏随时间变化的折线图，每天一个点，无平仓日曲线走平">
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={rows} margin={{ top: 10, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="date"
              type="category"
              tickFormatter={(s: string) => s.slice(5)}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              minTickGap={48}
              axisLine={{ stroke: "var(--border)" }}
              tickLine={false}
            />
            <YAxis
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              width={54}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip content={<RealizedTip />} cursor={{ stroke: "var(--dim)", strokeDasharray: "4 4" }} />
            <ReferenceLine y={0} stroke="var(--border)" />
            <Line
              type="linear"
              dataKey="cum_realized"
              stroke="var(--accent)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3.5 }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
        逐日粒度：每天一个点（共 {rows.length} 天），不做周/月聚合、不平滑。数据来自 realized_daily.cum_realized；无平仓的日子已实现记 0，累计值不变、曲线走平。
      </p>
    </Section>
  );
}

function DailyRealizedChart({ data }: { data: TradingDataset }) {
  const rows = useMemo(
    () => [...(data.realized_daily ?? [])].sort((a, b) => a.date.localeCompare(b.date)),
    [data.realized_daily],
  );
  if (rows.length === 0) {
    return (
      <Section title="每日已实现盈亏" provenanceMissing={[data.realized_daily.length===0?"逐日已实现缺失":""]}>
        <TradingFieldState data={data} field="realized_daily" empty="每日已实现读取成功，但确实没有日行；下一次交易同步后再查看。" />
      </Section>
    );
  }
  return (
    <Section title="每日已实现盈亏" provenanceMissing={[data.realized_daily.length===0?"逐日已实现缺失":""]}>
      <div aria-label="每日已实现盈亏柱状图，每天一根柱，来自 realized_daily 的 realized 逐日值">
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={rows} margin={{ top: 10, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="date"
              type="category"
              tickFormatter={(s: string) => s.slice(5)}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              minTickGap={48}
              axisLine={{ stroke: "var(--border)" }}
              tickLine={false}
            />
            <YAxis
              tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              width={54}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip content={<DailyRealizedTip />} cursor={{ fill: "var(--surface-alt)", opacity: 0.5 }} />
            <ReferenceLine y={0} stroke="var(--border)" />
            <Bar dataKey="realized" isAnimationActive={false}>
              {rows.map((r) => (
                <Cell
                  key={r.date}
                  fill={r.realized > 0 ? "var(--up)" : r.realized < 0 ? "var(--down)" : "var(--border)"}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
        逐日值来自 realized_daily.realized，每天一根柱，不做聚合；无平仓的日子为 0。正负以 +/− 号与 ▲▼ 符号（见日历与提示框）为准，颜色仅作辅助。
      </p>
    </Section>
  );
}

/* ------------------------------- equity curve ------------------------------- */

function maxDrawdownInterval(daily: DailyRow[]): {
  pct: number;
  from: string;
  to: string;
} | null {
  let peak = -Infinity;
  let peakDate = "";
  let best: { pct: number; from: string; to: string } | null = null;
  for (const d of daily) {
    if (d.value > peak) {
      peak = d.value;
      peakDate = d.date;
    } else if (peak > 0) {
      const dd = (peak - d.value) / peak;
      if (!best || dd > best.pct) best = { pct: dd, from: peakDate, to: d.date };
    }
  }
  return best && best.pct > 0 && best.from !== best.to ? best : null;
}

function CurveTip(props: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload: DailyRow }>;
}) {
  if (!props.active || !props.payload?.length) return null;
  const row = props.payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-xs shadow-lg">
      <p className="font-semibold text-[var(--text)]">{fmtDateFull(row.date)}</p>
      <p className="font-num mt-1 text-[var(--dim)]">
        市值 <span className="text-[var(--text)]">{fmtMoney(row.value)}</span>
      </p>
      {row.pnl != null && (
        <p className="mt-0.5">
          当日 <SignedValue n={row.pnl} />
        </p>
      )}
    </div>
  );
}

function EquityCurve({ data }: { data: TradingDataset }) {
  const dd = useMemo(() => maxDrawdownInterval(data.daily), [data.daily]);
  if (data.daily.length < 2) {
    return (
      <Section title="总市值曲线" provenanceMissing={[data.daily.length<2?"市值快照不足":""]}>
        {data.unusableFields["daily"] ? <TradingFieldState data={data} field="daily" empty="" /> : <DataState kind="partial">市值快照只有 {data.daily.length} 个点，少于绘线所需的 2 个；走势与回撤区间无法判断，不补点。</DataState>}
      </Section>
    );
  }
  const chartData = data.daily.map((d) => ({
    date: d.date,
    value: d.value,
    pnl: d.pnl,
    flow: d.flow,
  }));
  return (
    <Section
      title="总市值曲线" provenanceMissing={[data.daily.length<2?"市值快照不足":""]}
      right={
        dd ? (
          <span className="text-xs text-[var(--down)]">
            ▼ 最大回撤区间 {fmtDate(dd.from)} → {fmtDate(dd.to)}（-
            {(dd.pct * 100).toFixed(1)}%）
          </span>
        ) : undefined
      }
    >
      <div aria-label="账户总市值随时间变化的折线图，虚线框标出最大回撤区间">
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={chartData} margin={{ top: 10, right: 6, left: 0, bottom: 0 }}>
            <CartesianGrid
              stroke="var(--border)"
              strokeDasharray="3 3"
              vertical={false}
            />
            <XAxis
              dataKey="date"
              type="category"
              tickFormatter={(s: string) => s.slice(5)}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              minTickGap={48}
              axisLine={{ stroke: "var(--border)" }}
              tickLine={false}
            />
            <YAxis
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
              tick={{ fill: "var(--dim)", fontSize: 11 }}
              width={54}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              content={<CurveTip />}
              cursor={{ stroke: "var(--dim)", strokeDasharray: "4 4" }}
            />
            {dd && (
              <ReferenceArea
                x1={dd.from}
                x2={dd.to}
                fill="var(--down)"
                fillOpacity={0.12}
                stroke="var(--down)"
                strokeOpacity={0.55}
                strokeDasharray="4 3"
                label={{
                  value: `最大回撤 -${(dd.pct * 100).toFixed(1)}%`,
                  fill: "var(--down)",
                  fontSize: 11,
                  position: "insideTopRight",
                }}
              />
            )}
            <Line
              type="monotone"
              dataKey="value"
              stroke="var(--accent)"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 3.5 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[11px] text-[var(--dim)]">
        市值快照口径（daily）；虚线框为期间最大回撤区间（高点 → 低点）。
      </p>
    </Section>
  );
}

/* ------------------------------- ticker rank ------------------------------- */

function TickerRank({ data }: { data: TradingDataset }) {
  const [range, setRange] = useState<"all" | "month">("all");
  const monthPrefix = (data.generated_at ?? "").slice(0, 7);

  const rows = useMemo(() => {
    if (range === "all") {
      return Object.entries(data.by_ticker).map(([ticker, v]) => ({
        ticker,
        pnl: v.pnl,
        trades: v.trades,
        wins: v.wins,
      }));
    }
    const agg = new Map<string, { pnl: number; trades: number; wins: number }>();
    for (const t of data.closed_trades) {
      if (!t.closed.startsWith(monthPrefix) || t.pnl == null) continue;
      const cur = agg.get(t.ticker) ?? { pnl: 0, trades: 0, wins: 0 };
      cur.pnl += t.pnl;
      cur.trades += 1;
      if (t.pnl > 0) cur.wins += 1;
      agg.set(t.ticker, cur);
    }
    return [...agg.entries()].map(([ticker, v]) => ({ ticker, ...v }));
  }, [range, data, monthPrefix]);

  const sorted = [...rows].sort((a, b) => b.pnl - a.pnl);

  return (
    <Section
      title="标的已实现排名" provenanceMissing={[data.closed_trades.length===0?"暂无已平仓交易":""]}
      right={
        <SegControl<"all" | "month">
          value={range}
          onChange={setRange}
          ariaLabel="排名时间范围"
          options={[
            { value: "all", label: "全部" },
            { value: "month", label: "本月" },
          ]}
        />
      }
    >
      {sorted.length === 0 ? (
        range === "month" && data.closed_trades.length > 0 ? <DataState kind="filtered">当前选择本月（{monthPrefix || "生成月未提供"}）没有可排名的已平仓交易；全部范围仍可查看。</DataState> : <TradingFieldState data={data} field={range === "all" ? "by_ticker" : "closed_trades"} empty="标的排名读取成功，但确实没有可排名的已实现记录；下一次交易同步后再查看。" />
      ) : (
        <ol className="divide-y divide-[var(--border)]">
          {sorted.map((r, i) => (
            <li key={r.ticker} className="flex items-center gap-3 py-2">
              <span className="font-num w-6 shrink-0 text-sm text-[var(--dim)]">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="font-num font-semibold text-[var(--text)]">
                  {r.ticker}
                </span>
                <span className="block text-[11px] text-[var(--dim)]">
                  {r.trades} 笔 · 胜率{" "}
                  {r.trades > 0 ? fmtWinRate(r.wins / r.trades) : "—"}
                </span>
              </span>
              <SignedValue n={r.pnl} />
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/* ------------------------------- closed trades ------------------------------ */

const CLOSED_PREVIEW = 50;

function ClosedTrades({ data }: { data: TradingDataset }) {
  const [expanded, setExpanded] = useState(false);
  const sorted = useMemo(
    () => [...data.closed_trades].sort((a, b) => (b.closed ?? "").localeCompare(a.closed ?? "")),
    [data.closed_trades],
  );
  const shown = expanded ? sorted : sorted.slice(0, CLOSED_PREVIEW);

  return (
    <Section
      title="已平仓交易" provenanceMissing={[data.closed_trades.some(t=>t.pnl==null)?"有交易成本未知":""]}
      right={
        <span className="text-xs text-[var(--dim)]">共 {sorted.length} 笔</span>
      }
    >
      {sorted.length === 0 ? (
        <TradingFieldState data={data} field="closed_trades" empty="已平仓交易读取成功，但确实没有记录；下一次交易同步后再查看。" />
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {shown.map((t: ClosedTrade, i: number) => (
              <li key={`${t.closed}-${t.label}-${i}`} className="py-2.5">
                <div className="flex items-baseline gap-2">
                  <span className="font-num shrink-0 font-semibold text-[var(--text)]">
                    {t.ticker}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-[var(--text)]">
                    {t.label}
                  </span>
                  {t.pnl != null ? (
                    <SignedValue n={t.pnl} className="shrink-0" />
                  ) : (
                    <span className="shrink-0 text-xs text-[var(--dim)]">
                      成本未知
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-[var(--dim)]">
                  <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5">
                    {t.kind === "option" ? "期权" : "股票"}
                  </span>{" "}
                  {HOW_LABELS[t.how] ?? t.how}
                  <span className="mx-1.5">·</span>
                  {fmtDate(t.opened)} → {fmtDate(t.closed)}
                  <span className="mx-1.5">·</span>
                  {accountName(data, t.account)}
                </p>
              </li>
            ))}
          </ul>
          {sorted.length > CLOSED_PREVIEW && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="mt-3 w-full rounded-md border border-[var(--border)] py-2 text-sm text-[var(--text)]"
            >
              {expanded
                ? "收起"
                : `展开全部 ${sorted.length} 笔（当前 ${CLOSED_PREVIEW} 笔）`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

/* --------------------------------- positions -------------------------------- */

function Positions({ data }: { data: TradingDataset }) {
  const positions = [...data.positions].sort((a, b) => b.value - a.value);
  return (
    <Section
      title="当前持仓" provenanceMissing={[data.positions.length===0?"暂无持仓":"", data.positions.some(x=>x.cost==null)?"有持仓成本缺失":""]}
      right={
        <span className="text-xs text-[var(--dim)]">共 {positions.length} 项</span>
      }
    >
      {positions.length === 0 ? (
        <TradingFieldState data={data} field="positions" empty="当前持仓读取成功，但确实没有持仓行。" />
      ) : (
        <ul className="divide-y divide-[var(--border)]">
          {positions.map((p, i) => (
            <li key={`${p.account}-${p.ticker}-${i}`} className="py-2.5">
              <div className="flex items-baseline gap-2">
                <span className="font-num shrink-0 font-semibold text-[var(--text)]">
                  {p.ticker}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
                  {p.name}
                </span>
                {p.is_option && (
                  <span className="shrink-0 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--accent)]">
                    期权
                  </span>
                )}
                <span className="font-num shrink-0 font-semibold text-[var(--text)]">
                  {fmtMoney(p.value)}
                </span>
              </div>
              <p className="font-num mt-1 text-[11px] text-[var(--dim)]">
                {fmtQty(p.qty)} @ {fmtMoney(p.price)}
                {p.cost != null && (
                  <>
                    <span className="mx-1.5">·</span>成本 {fmtMoney(p.cost)}
                  </>
                )}
                <span className="mx-1.5">·</span>
                {accountName(data, p.account)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function OpenOptions({ data }: { data: TradingDataset }) {
  const genDate = (data.generated_at ?? "").slice(0, 10);
  const options = [...data.open_options].sort((a, b) =>
    a.exp.localeCompare(b.exp),
  );
  if (options.length === 0) return <Section title="未平仓期权" provenanceMissing={["暂无未平仓期权"]}><TradingFieldState data={data} field="open_options" empty="未平仓期权读取成功，但确实没有合约行。" /></Section>;
  return (
    <Section
      title="未平仓期权" provenanceMissing={[data.open_options.length===0?"暂无未平仓期权":""]}
      right={
        <span className="text-xs text-[var(--dim)]">共 {options.length} 个合约</span>
      }
    >
      <ul className="divide-y divide-[var(--border)]">
        {options.map((o, i) => {
          const days = daysBetween(genDate, o.exp);
          const short = o.contracts < 0;
          return (
            <li key={`${o.account}-${o.ticker}-${o.exp}-${o.strike}-${i}`} className="py-2.5">
              <div className="flex items-baseline gap-2">
                <span className="font-num shrink-0 font-semibold text-[var(--text)]">
                  {o.ticker}
                </span>
                <span className="shrink-0 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[var(--text)]">
                  {o.type === "put" ? "看跌 Put" : "看涨 Call"} {fmtMoney0(o.strike)}
                </span>
                <span className="min-w-0 flex-1" />
                <span className="font-num shrink-0 text-sm text-[var(--text)]">
                  {short ? "卖出" : "买入"} {Math.abs(o.contracts)} 张
                </span>
              </div>
              <p className="font-num mt-1 text-[11px] text-[var(--dim)]">
                到期 {fmtDate(o.exp)}
                {days >= 0 ? `（剩 ${days} 天）` : "（已到期）"}
                <span className="mx-1.5">·</span>均价权利金 {fmtMoney(o.avg_premium)}
                <span className="mx-1.5">·</span>开仓 {fmtDate(o.opened)}
                <span className="mx-1.5">·</span>
                {accountName(data, o.account)}
              </p>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/* ---------------------------------- journal --------------------------------- */

const JOURNAL_TYPES = [
  { value: "all", label: "全部类型" },
  { value: "buy", label: "买入" },
  { value: "sell", label: "卖出" },
  { value: "option", label: "期权" },
  { value: "dividend", label: "股息" },
  { value: "dca", label: "定投" },
] as const;

type JournalFilter = (typeof JOURNAL_TYPES)[number]["value"];

function isDcaRow(row: JournalRow): boolean {
  return row.is_dca || (row.subtype ?? "").toLowerCase().includes("dca");
}

function isDcaMonthlySummary(row: JournalRow): boolean {
  return (row.subtype ?? "").toLowerCase() === "dca_monthly";
}

function matchJournalType(row: JournalRow, f: JournalFilter): boolean {
  switch (f) {
    case "all":
      return true;
    case "buy":
      return row.type === "buy";
    case "sell":
      return row.type === "sell";
    case "option":
      return row.is_option;
    case "dividend":
      return (
        (row.subtype ?? "").toLowerCase().includes("dividend") ||
        (row.type ?? "").toLowerCase().includes("dividend")
      );
    case "dca":
      return isDcaRow(row);
  }
}

function journalLabel(row: JournalRow): string {
  if ((row.subtype ?? "").toLowerCase().includes("dividend")) return "股息";
  switch (row.type) {
    case "buy":
      return "买入";
    case "sell":
      return "卖出";
    case "cash":
      return "现金";
    case "fee":
      return "费用";
    case "transfer":
      return "转账";
    default:
      return row.subtype || row.type;
  }
}

const JOURNAL_PREVIEW = 100;

function Journal({ data }: { data: TradingDataset }) {
  const [account, setAccount] = useState<string>("all");
  const [type, setType] = useState<JournalFilter>("all");
  const [expanded, setExpanded] = useState(false);

  const filtered = useMemo(
    () =>
      data.journal.filter(
        (r) =>
          (account === "all" || r.account === account) &&
          matchJournalType(r, type),
      ),
    [data.journal, account, type],
  );
  const shown = expanded ? filtered : filtered.slice(0, JOURNAL_PREVIEW);

  const selectClass =
    "rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-2 py-1.5 text-sm text-[var(--text)]";

  return (
    <Section title="交易流水" provenanceMissing={[data.journal.length===0?"流水缺失":""]}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
          账户
          <select
            aria-label="按账户筛选流水"
            value={account}
            onChange={(e) => {
              setAccount(e.target.value);
              setExpanded(false);
            }}
            className={selectClass}
          >
            <option value="all">全部账户</option>
            {Object.entries(data.accounts).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
          类型
          <select
            aria-label="按类型筛选流水"
            value={type}
            onChange={(e) => {
              setType(e.target.value as JournalFilter);
              setExpanded(false);
            }}
            className={selectClass}
          >
            {JOURNAL_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <span className="text-xs text-[var(--dim)]">
          共 {filtered.length} 条{expanded ? "" : `，显示前 ${shown.length} 条`}
        </span>
      </div>

      {filtered.length === 0 ? (
        data.journal.length === 0 ? <TradingFieldState data={data} field="journal" empty="交易流水读取成功，但确实没有流水行；下一次交易同步后再查看。" /> : <DataState kind="filtered">全部 {data.journal.length} 条流水中，当前账户与类型筛选没有符合项；可改回全部账户或全部类型。</DataState>
      ) : (
        <>
          <ul className="divide-y divide-[var(--border)]">
            {shown.map((r, i) => {
              const dcaSummary = isDcaMonthlySummary(r);
              return (
                <li key={`${r.date}-${r.ticker}-${i}`} className="py-2">
                  <div className="flex items-baseline gap-2">
                    <span className="font-num shrink-0 text-xs text-[var(--dim)]">
                      {(r.date ?? "").slice(5)}
                    </span>
                    <span className="font-num shrink-0 font-semibold text-[var(--text)]">
                      {r.ticker || "—"}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-[var(--dim)]">
                      {r.name}
                    </span>
                    <span className="font-num shrink-0 text-sm text-[var(--text)]">
                      {fmtSigned(r.amount)}
                    </span>
                  </div>
                  <p className="mt-1 pl-12 text-[11px] text-[var(--dim)]">
                    <span className="rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[var(--text)]">
                      {journalLabel(r)}
                    </span>
                    {r.is_option && (
                      <span className="ml-1 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[var(--accent)]">
                        期权
                      </span>
                    )}
                    {dcaSummary ? (
                      <span className="ml-1 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[var(--event)]">
                        定投月汇总 ×{Number.isFinite(r.qty) && r.qty > 0 ? fmtQty(r.qty) : "—"}
                      </span>
                    ) : isDcaRow(r) ? (
                      <span className="ml-1 rounded bg-[var(--surface-alt)] px-1.5 py-0.5 text-[var(--event)]">
                        定投
                      </span>
                    ) : null}
                    <span className="font-num ml-2">
                      {fmtQty(r.qty)} @ {fmtMoney(r.price)}
                    </span>
                    <span className="mx-1.5">·</span>
                    {accountName(data, r.account)}
                  </p>
                </li>
              );
            })}
          </ul>
          {filtered.length > JOURNAL_PREVIEW && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="mt-3 w-full rounded-md border border-[var(--border)] py-2 text-sm text-[var(--text)]"
            >
              {expanded
                ? "收起，只看最近 100 条"
                : `展开全部 ${filtered.length} 条`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

/* ------------------------- ingest sync status (OBS-001) ------------------------- */

// TRADING-INGEST-OBS-001: the sync line under the tab. Data comes
// from getDashboard's `tradingIngest` sibling field — the server
// records every ingest attempt (stage + short-code issue) and
// derives the diagnosis; the client only renders it. Meaning
// rides on the ✓ / ✕ symbol plus text, never colour alone.
export interface TradingIngestAttemptData {
  at: string;
  source: "url" | "direct";
  stage: "applied" | "gate" | "fetch" | "http" | "redirect" | "parse" | "shape" | "write";
  issue: string | null;
  httpStatus: number | null;
  host: string | null;
  finalHost: string | null;
  redirectCount: number | null;
  bytes: number | null;
  journalCount: number | null;
  closedCount: number | null;
  positionsCount: number | null;
  datasetGeneratedAt: string | null;
}

export interface TradingIngestStatusData {
  lastAttempt: TradingIngestAttemptData | null;
  diagnosis: { code: string; text: string; consecutiveFailures: number } | null;
}

// TRADING-PROBE/PUSH-002: the owner-only observations read
// (getTradingIngestObservations) behind the diagnostics panel —
// recent attempts, the derived diagnosis and the stored
// dataset's counts, straight from the server.
export interface TradingIngestObservationsData {
  access: string;
  attempts: TradingIngestAttemptData[];
  diagnosis: { code: string; text: string; consecutiveFailures: number } | null;
  stored: {
    generated_at: string | null;
    journal_count: number;
    closed_count: number;
    positions_count: number;
  } | null;
}

export interface TradingObservationsQueryState {
  data: TradingIngestObservationsData | null;
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
}

const FIELDS = actionFields<typeof Actions>();
type ProbeResult = ApiResponse<typeof api, "probeTradingFetch">;

const probeStageLabel: Record<string, string> = {
  fetched: "已抓取",
  gate: "权限门拒绝",
  fetch: "抓取失败",
  http: "HTTP 错误",
  redirect: "重定向被拦截",
  parse: "文档解析失败",
  shape: "文档校验失败",
  write: "写入失败",
};

// The step-2/3 panel: recent push attempts with their stage
// codes, a fetch probe that tests a file link WITHOUT storing
// anything (a failed muse.ai link and a candidate replacement
// host can both be checked here safely), and the standing note
// that the chunked direct push (SHA-256 verified, no server
// fetch) is the fallback transport. Meaning rides on ✓ / ✕
// symbols plus text, never colour alone.
function TradingIngestDiagnostics({ observations }: { observations: TradingIngestObservationsData }) {
  const [probeUrl, setProbeUrl] = useState("");
  const [probeFeedback, setProbeFeedback] = useState<MutationFeedback | null>(null);
  const [failedProbeUrl, setFailedProbeUrl] = useState<string | null>(null);
  const probe = useMutation({
    mutationFn: async (url: string) => await api.probeTradingFetch({ url }),
    onMutate: () => {
      setFailedProbeUrl(null);
      setProbeFeedback({ kind: "saving", text: "正在只读测试抓取，不保存任何数据…" });
    },
    onSuccess: (result, url) => {
      if (result.ok !== true) {
        const terminal = result.access === "forbidden" || result.stage === "gate";
        setFailedProbeUrl(terminal ? null : url);
        setProbeFeedback({
          kind: "error",
          text: terminal
            ? "探测失败：链接或权限未通过检查；输入已保留，原样重试不会改变结果，请修正链接或换所有者账号。"
            : "探测失败：链接输入已保留，未保存任何数据。",
        });
      } else {
        setProbeFeedback({ kind: "saved", text: "探测完成：只读测试，未保存任何数据。" });
      }
    },
    onError: (_error, url) => {
      setFailedProbeUrl(url);
      setProbeFeedback({ kind: "error", text: "探测请求未完成：链接输入已保留，未保存任何数据。" });
    },
  });
  const result: ProbeResult | undefined = probe.data;
  const startProbe = (url: string) => {
    probe.reset();
    probe.mutate(url);
  };
  const runProbe = () => {
    const trimmed = probeUrl.trim();
    if (!trimmed) {
      setFailedProbeUrl(null);
      setProbeFeedback({ kind: "error", text: "尚未探测：请先粘贴要测试的文件链接。" });
      return;
    }
    startProbe(trimmed);
  };
  const stored = observations.stored;
  return (
    <section aria-label="交易推送诊断" className="mt-6 px-1">
      <Provenance id="tradingIngest" currentMissing={[!stored?"尚无已存交易集诊断":""]} />
      <h2 className="text-base font-semibold text-[var(--text)]">推送诊断与抓取探测</h2>
      {stored ? (
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          当前已存数据集：{stored.generated_at ?? "时间未提供"} · 流水 {stored.journal_count} · 已平仓 {stored.closed_count} · 持仓 {stored.positions_count}
        </p>
      ) : <DataState kind="partial">已存交易集诊断未取得；响应未区分尚未写入、不可解析或旧数据层不可用，行数无法判断、不按 0。</DataState>}
      {observations.attempts.length > 0 ? (
        <ul className="mt-2 space-y-1 text-xs leading-relaxed text-[var(--dim)]">
          {observations.attempts.slice(0, 5).map((attempt, index) => {
            const when = new Date(attempt.at);
            const whenText = Number.isNaN(when.getTime()) ? attempt.at : when.toLocaleString("zh-CN", { hour12: false });
            return (
              <li key={`${attempt.at}-${index}`}>
                <span aria-hidden="true">{attempt.stage === "applied" ? "✓" : "✕"}</span>{" "}
                {whenText} · {attempt.source === "url" ? "链接抓取" : "直推"} · {ingestStageLabel[attempt.stage]}
                {attempt.issue ? ` · ${attempt.issue}` : ""}
                {attempt.httpStatus != null ? ` · HTTP ${attempt.httpStatus}` : ""}
                {attempt.host ? ` · 主机 ${attempt.finalHost ?? attempt.host}` : ""}
              </li>
            );
          })}
        </ul>
      ) : (
        <DataState kind="partial">交易观测查询已返回，但没有推送行；响应未区分确实尚无记录、旧数据层不可用或观测读取未成功，因此不冒充真空态。</DataState>
      )}
      <div className="mt-3">
        <label htmlFor="trading-probe-url" className="text-xs font-medium text-[var(--text)]">
          测试文件链接抓取（只测不存，不写入数据）
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id="trading-probe-url"
            type="url"
            inputMode="url"
            placeholder="粘贴文件链接"
            className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-sm text-[var(--text)]"
            {...FIELDS.probeTradingFetch.url}
            value={probeUrl}
            onChange={(event) => setProbeUrl(event.target.value)}
          />
          <button
            type="button"
            className="shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium text-[var(--text)] disabled:opacity-50"
            onClick={runProbe}
            disabled={probe.isPending}
          >
            {probe.isPending ? "◐ 测试中…" : "测试抓取"}
          </button>
        </div>
        <MutationState feedback={probeFeedback} onRetry={failedProbeUrl ? () => startProbe(failedProbeUrl) : undefined} />
        {result ? (
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            <span aria-hidden="true">{result.ok ? "✓" : "⚠"}</span>{" "}
            探测结果：{probeStageLabel[result.stage] ?? result.stage}
            {result.issue ? ` · ${result.issue}` : ""}
            {result.http_status != null ? ` · HTTP ${result.http_status}` : ""}
            {result.host ? ` · 主机 ${result.final_host ?? result.host}` : ""}
            {result.bytes != null ? ` · ${result.bytes} 字节` : ""}
            {result.ok && result.is_board_data
              ? ` · 识别为 board_data 文档（流水 ${result.journal_count} · 已平仓 ${result.closed_count} · 持仓 ${result.positions_count}）`
              : result.ok
                ? " · 内容不是 board_data 文档"
                : ""}
          </p>
        ) : null}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        备用通道：分片直推不依赖服务端抓取——管线把 board_data.json 文本分片推送，服务端按 SHA-256 全文校验后才落盘；链接抓取失败时可改走直推。
      </p>
    </section>
  );
}

const ingestStageLabel: Record<TradingIngestAttemptData["stage"], string> = {
  applied: "已落盘",
  gate: "权限门拒绝",
  fetch: "抓取失败",
  http: "HTTP 错误",
  redirect: "重定向被拦截",
  parse: "文档解析失败",
  shape: "文档校验失败",
  write: "写入失败",
};

function TradingIngestStatus({ ingest }: { ingest: TradingIngestStatusData }) {
  const attempt = ingest.lastAttempt;
  const diagnosis = ingest.diagnosis;
  if (!attempt && !diagnosis) {
    return <><Provenance id="tradingIngest" currentMissing={["推送诊断未取得"]} /><DataState kind="partial">交易同步诊断未取得；响应未区分旧数据层不可用或观测读取未成功，不冒充暂无推送记录。</DataState></>;
  }
  if (!attempt && diagnosis?.code === "no_attempt") {
    return <><Provenance id="tradingIngest" currentMissing={["暂无推送记录"]} /><DataState kind="partial">同步状态没有返回推送行；响应未区分确实尚无记录或观测层不可用，因此不冒充真空态。</DataState></>;
  }
  const applied = attempt?.stage === "applied";
  const when = attempt ? new Date(attempt.at) : null;
  const whenText = when && !Number.isNaN(when.getTime())
    ? when.toLocaleString("zh-CN", { hour12: false })
    : attempt?.at ?? "";
  return (
    <div className="px-1 pt-3 text-xs leading-relaxed text-[var(--dim)]"><Provenance id="tradingIngest" currentMissing={[!attempt?"暂无推送记录":""]} />
      <p>
        <span aria-hidden="true">{applied ? "✓" : "✕"}</span>{" "}
        最近一次推送{attempt ? `（${whenText}）` : ""}：
        {attempt ? ingestStageLabel[attempt.stage] : "暂无记录"}
        {attempt && !applied && attempt.issue ? ` · ${attempt.issue}` : ""}
        {attempt?.stage === "http" && attempt.httpStatus != null ? ` · HTTP ${attempt.httpStatus}` : ""}
        {attempt?.host ? ` · 主机 ${attempt.finalHost ?? attempt.host}` : ""}
        {diagnosis && diagnosis.consecutiveFailures > 1 ? ` · 已连续失败 ${diagnosis.consecutiveFailures} 次` : ""}
      </p>
      {diagnosis && !applied ? <p>{diagnosis.text}</p> : null}
    </div>
  );
}

/* ----------------------------------- tab ----------------------------------- */

export function TradingTab({
  trading,
  ingest,
  observations,
}: {
  trading: Record<string, unknown> | null;
  ingest?: TradingIngestStatusData | null;
  observations?: TradingObservationsQueryState;
}) {
  const diagnostics = !observations ? (
    <DataState kind="partial">交易观测查询状态未提供，推送诊断无法判断。</DataState>
  ) : observations.isPending && !observations.data ? (
    <DataState kind="loading">正在读取交易推送观测；尚未知道是否有记录，不先显示空态。</DataState>
  ) : observations.data && observations.data.access !== "owner" ? (
    <DataState kind="forbidden">交易推送观测与抓取探测仅所有者可使用；受限记录和控件未渲染。</DataState>
  ) : observations.isError && !observations.data ? (
    <DataState kind="error" onRetry={observations.refetch}>交易推送观测查询未成功，且本页没有旧观测可保留；这不是没有记录。重试只重新读取同一查询，不推送、不抓取、不写入。</DataState>
  ) : observations.data ? (
    <>{observations.isError ? <DataState kind="error" onRetry={observations.refetch}>本次交易推送观测重新读取失败；下方保留上次成功读取的诊断。重试只读，不推送、不抓取、不写入。</DataState> : null}<TradingIngestDiagnostics observations={observations.data} /></>
  ) : <DataState kind="loading">正在等待交易推送观测查询结果。</DataState>;
  if (!trading) {
    return (
      <div className="py-16 text-center"><Provenance id="tradingEmpty" currentMissing={["trading 整体缺失"]} />
        <p className="text-lg font-semibold text-[var(--text)]">交易数据集未取得</p>
        <div className="mx-auto mt-2 max-w-sm"><DataState kind="partial">财务快照照常可用；交易数据集为 null，响应未记录是尚未首次写入、已存文档损坏或不可解析、还是旧数据层不可用，因此不冒充真空态。总市值、日历、曲线与统计均无法判断；请看下方推送诊断。</DataState></div>
        {ingest ? <div className="mx-auto max-w-sm text-left"><TradingIngestStatus ingest={ingest} /></div> : <div className="mx-auto max-w-sm"><DataState kind="partial">交易同步状态字段未取得，最近推送结果无法判断。</DataState></div>}
        {diagnostics ? (
          <div className="mx-auto max-w-sm text-left">{diagnostics}</div>
        ) : null}
      </div>
    );
  }
  const data = normalizeTradingDataset(trading);
  return (
    <>
      {Object.keys(data.unusableFields).length > 0 ? <DataState kind="corrupt">交易集可用表面照常显示；以下字段缺失或不可解析：{Object.entries(data.unusableFields).map(([k, v]) => `${k}（${v}）`).join("、")}。受影响结论无法判断，不按空数组或 0 解读。</DataState> : null}
      <TradingOverview data={data} />
      <UpcomingEvents data={data} />
      <PnlCalendar data={data} />
      <CumRealizedCurve data={data} />
      <DailyRealizedChart data={data} />
      <EquityCurve data={data} />
      <TickerRank data={data} />
      <ClosedTrades data={data} />
      <Positions data={data} />
      <OpenOptions data={data} />
      <Journal data={data} />
      {ingest ? <TradingIngestStatus ingest={ingest} /> : <DataState kind="partial">交易集照常显示；同步状态字段未取得，最近推送结果无法判断。</DataState>}
      {diagnostics}
      <footer className="mt-8 space-y-1.5 px-1 pb-4 text-[11px] leading-relaxed text-[var(--dim)]">
        <p>
          交易页签为自营券商账户口径（Robinhood/Schwab/BrokerageLink），不含 401k 与 HSA，与总览的全账户口径不同；每日盈亏为已实现口径。
        </p>
        <p>
          日历与已实现曲线为逐日落账口径（realized_daily）：进账 = 当日卖出成交回款 + 股息/利息入账，不含转入存款；已实现 = 当日平仓落定的盈亏，无平仓日记 0。总市值曲线为市值快照口径（daily），两者口径不同。
        </p>
        <p>
          成本未知的卖出（多为 RSU 归属股卖出）在已平仓列表中标为「成本未知」，不计入盈亏与胜率统计。
        </p>
        <p>
          涨跌以 +/− 号与 ▲▼ 符号为准，颜色仅作辅助；期权到期日由未平仓合约自动标注。
        </p>
      </footer>
    </>
  );
}
