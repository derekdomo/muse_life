import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
Area,
AreaChart,
Bar,
CartesianGrid,
ComposedChart,
Line,
LineChart,
ReferenceLine,
ResponsiveContainer,
Tooltip,
XAxis,
YAxis,
} from "recharts";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { TradingTab, type TradingObservationsQueryState, type TradingIngestStatusData } from "./TradingTab";
import { OptionsTab, type OptionsTabData } from "./OptionsTab";
import { Provenance } from "./Provenance";
import { MutationState, type MutationFeedback } from "./MutationState";
import { DataState } from "./DataState";

const FIELDS = actionFields<typeof Actions>();

type Dashboard = NonNullable<ApiResponse<typeof api, "getDashboard">["data"]>;
type Month = Dashboard["months"][number];
type Account = Dashboard["accounts"][number];
type Range = "6m" | "12m" | "year" | "all";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const currencyPrecise = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const compactCurrency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

const percent = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  maximumFractionDigits: 1,
});

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const monthLabel = new Intl.DateTimeFormat("zh-CN", { month: "short", year: "2-digit" });
const timestampLabel = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dateLabel = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

function monthDate(key: string): Date {
  return new Date(`${key}T00:00:00`);
}

function signedCurrency(value: number | null): string {
  if (value == null) return "暂无可比快照";
  const sign = value > 0 ? "+" : "";
  return `${sign}${currency.format(value)}`;
}

function valueTone(value: number | null): "neutral" | "positive" | "negative" {
  if (value == null || value === 0) return "neutral";
  return value > 0 ? "positive" : "negative";
}

// F-UI-001: color never carries direction alone — every up/down value
// also gets a glyph so meaning survives for color-weak readers.
export function trendIndicator(value: number | null): string {
  if (value == null || value === 0) return "—";
  return value > 0 ? "▲" : "▼";
}

type RefreshStatus = "idle" | "running" | "error";

type WeeklyDeltaView = {
  comparable: boolean;
  direction: "增加" | "减少" | "持平" | null;
  percent: number | null;
};

export function statusPillText(hasData: boolean, status: RefreshStatus): string {
  if (status === "running") return "正在更新";
  if (status === "error") return hasData ? "显示上次数据" : "数据暂不可用";
  return hasData ? "数据已同步" : "等待首次同步";
}

export function emptyFooterText(status: RefreshStatus): string {
  return status === "error" ? "数据暂不可用，请重新更新。" : "尚未完成首次更新";
}

export function safeRefreshMessage(message: string | null, hasData: boolean): string | null {
  if (!message) return null;
  if (hasData) return message;
  if (message.includes("显示上次数据") || message.includes("首次")) return null;
  return message;
}

export function weeklyDeltaView(delta: number | null, netWorth: number): WeeklyDeltaView {
  if (delta == null) return { comparable: false, direction: null, percent: null };
  const prior = netWorth - delta;
  return {
    comparable: true,
    direction: delta > 0 ? "增加" : delta < 0 ? "减少" : "持平",
    percent: prior !== 0 ? delta / Math.abs(prior) : null,
  };
}

// F-COMPARE-001: the parenthetical naming the previous
// successful snapshot in comparison copy. Payloads stamped
// since the fix retain that snapshot's data date
// (previousSnapshotAsOf) and the copy names it; older payloads
// carry no such fact and keep the honest （日期未留存）.
export function previousSnapshotText(previousSnapshotAsOf: string | null | undefined): string {
  if (previousSnapshotAsOf == null) return "（日期未留存）";
  const date = new Date(previousSnapshotAsOf);
  if (Number.isNaN(date.getTime())) return "（日期未留存）";
  return `（上次快照 ${dateLabel.format(date)}）`;
}

// F2.1-D1: the source summary counts only the rows that actually
// compose net worth — the same balance selection the server uses
// (type "account" / "investment"). Income, spend, transfer and
// contribution entries are never counted as accounts or balance
// coverage. Without per-source success timestamps the live flag only
// supports "同步读取" wording, never a "当日实时" claim; the read date
// itself is stated separately via asOf.
export function balanceSourceSummary(accounts: Array<{ type: string; live: boolean }>): string {
  const balanceAccounts = accounts.filter((account) => account.type === "account" || account.type === "investment");
  if (balanceAccounts.length === 0) return "未提供";
  const liveCount = balanceAccounts.filter((account) => account.live).length;
  const snapshotCount = balanceAccounts.length - liveCount;
  if (snapshotCount === 0) return `全部 ${liveCount} 个余额账户为同步读取值`;
  if (liveCount === 0) return `全部 ${snapshotCount} 个余额账户沿用月度快照值`;
  return `${liveCount} 个余额账户为同步读取值，${snapshotCount} 个余额账户沿用月度快照值`;
}

// F-ARCH-001 合成预览演示 (ARCH-DEMO-001): a CLIENT-ONLY synthetic
// preview of the new-architecture spend model — three coverage
// scenarios × two as-of dates over a fixed, hard-coded synthetic
// ledger. No server data, no production amounts, no real
// transactions: every number below derives from the synthetic
// ledger alone, and the demo controls never touch any real card.
// The pure model lives between the ARCH-DEMO-MODEL markers so
// validate-arch-preview.mjs can extract and run the real code.
export type ArchDemoScenario = "complete" | "history-unknown" | "current-unknown";
export type ArchDemoAsOf = "2026-10-15" | "2026-10-23";
export type ArchDemoCoverage = "covered" | "unknown";
export type ArchDemoLedgerRow = {
  id: string;
  date: string;
  status: "pending" | "posted";
  amount: number;
};
export type ArchDemoDayFact = {
  date: string;
  day: number;
  amount: number;
  coverage: ArchDemoCoverage;
  realZero: boolean;
};
export type ArchDemoBaselineMonth = {
  month: string;
  coverage: ArchDemoCoverage;
  dailyFacts: ArchDemoDayFact[];
};
export type ArchDemoTransaction = {
  id: string;
  bucket: "occurred" | "pending";
  amount: number;
  lifecycle: Array<{ date: string; status: "pending" | "posted"; amount: number }>;
  lifecycleNote: string;
  statusNote: string;
};
export type ArchDemoAnomaly = {
  caliberNote: string;
  verdict: "within-candidate" | "exceeds-candidate" | "insufficient";
  verdictText: string;
  reason: string | null;
  adoptedMonths: string[];
  adoptedMonthsNote: string;
  comparisonType: string | null;
  currentProgress: number;
  baselineProgressMedian: number | null;
  baselineDailyMedian: number | null;
  relativeDeviation: number | null;
  absoluteDeviation: number | null;
};
export type ArchDemoPreview = {
  scenario: ArchDemoScenario;
  asOfDate: ArchDemoAsOf;
  occurred: number;
  pending: number;
  cumulative: number;
  storedSubtotal: boolean;
  currentCoverage: ArchDemoCoverage;
  transactions: ArchDemoTransaction[];
  dailyFacts: ArchDemoDayFact[];
  baselineMonths: ArchDemoBaselineMonth[];
  anomaly: ArchDemoAnomaly;
};

// ARCH-DEMO-MODEL-BEGIN
export const ARCH_DEMO_LEDGER: ArchDemoLedgerRow[] = [
  { id: "SYN-settled", date: "2026-10-05", status: "posted", amount: 100 },
  { id: "SYN-p", date: "2026-10-01", status: "pending", amount: 40 },
  { id: "SYN-p", date: "2026-10-20", status: "posted", amount: 40 },
];
for (const demoRow of ARCH_DEMO_LEDGER) Object.freeze(demoRow);
Object.freeze(ARCH_DEMO_LEDGER);

function archDemoMedian(values: number[]): number {
  const sorted: number[] = [...values].sort((a, b) => a - b);
  const mid: number = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function archDemoBaselineMonth(month: string, daysInMonth: number, coverageUnknown: boolean): ArchDemoBaselineMonth {
  const dailyFacts: ArchDemoDayFact[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    const amount: number = day === 5 ? 100 : day === 20 ? 40 : 0;
    dailyFacts.push({
      date: `${month}-${String(day).padStart(2, "0")}`,
      day,
      amount,
      coverage: coverageUnknown ? "unknown" : "covered",
      realZero: amount === 0 && !coverageUnknown,
    });
  }
  return { month, coverage: coverageUnknown ? "unknown" : "covered", dailyFacts };
}

export function buildArchDemoPreview(scenario: ArchDemoScenario, asOfDate: ArchDemoAsOf): ArchDemoPreview {
  const asOfDay: number = Number(asOfDate.slice(8, 10));
  const currentCoverage = scenario === "current-unknown" ? "unknown" : "covered";
  const ids = Array.from(new Set(ARCH_DEMO_LEDGER.map((row) => row.id)));
  const transactions: ArchDemoTransaction[] = ids.map((id) => {
    const rows = ARCH_DEMO_LEDGER.filter((row) => row.id === id);
    const postedRow = rows.find((row) => row.status === "posted" && row.date <= asOfDate);
    const pendingRow = rows.find((row) => row.status === "pending" && row.date <= asOfDate);
    const bucket = postedRow ? "occurred" : "pending";
    const lifecycle = rows.map((row) => ({ date: row.date, status: row.status, amount: row.amount }));
    let lifecycleNote: string = `单行记录：${rows[0]?.date ?? ""} posted`;
    if (rows.length > 1) {
      const firstPending = rows.find((row) => row.status === "pending");
      const firstPosted = rows.find((row) => row.status === "posted");
      lifecycleNote = `同一笔交易：${firstPending?.date.slice(5) ?? ""} 待入账 → ${firstPosted?.date.slice(5) ?? ""} 转入已发生`;
    }
    const statusNote: string = rows.length > 1
      ? (postedRow ? "已转入已发生" : "尚未转入已发生")
      : "已发生（posted）";
    return {
      id,
      bucket,
      amount: postedRow?.amount ?? pendingRow?.amount ?? 0,
      lifecycle,
      lifecycleNote,
      statusNote,
    };
  });
  const occurred: number = transactions
    .filter((txn) => txn.bucket === "occurred")
    .reduce((sum, txn) => sum + txn.amount, 0);
  const pending: number = transactions
    .filter((txn) => txn.bucket === "pending")
    .reduce((sum, txn) => sum + txn.amount, 0);
  const dailyFacts: ArchDemoDayFact[] = [];
  for (let day = 1; day <= asOfDay; day += 1) {
    const date = `2026-10-${String(day).padStart(2, "0")}`;
    const amount: number = ARCH_DEMO_LEDGER
      .filter((row) => row.status === "posted" && row.date === date)
      .reduce((sum, row) => sum + row.amount, 0);
    dailyFacts.push({
      date,
      day,
      amount,
      coverage: currentCoverage,
      realZero: amount === 0 && currentCoverage === "covered",
    });
  }
  const cumulative: number = dailyFacts.reduce((sum, fact) => sum + fact.amount, 0);
  const baselineMonths: ArchDemoBaselineMonth[] = [
    archDemoBaselineMonth("2026-07", 31, false),
    archDemoBaselineMonth("2026-08", 31, false),
    archDemoBaselineMonth("2026-09", 30, scenario === "history-unknown"),
  ];
  const adopted = baselineMonths.filter((entry) => entry.coverage === "covered");
  const adoptedMonths: string[] = adopted.map((entry) => entry.month);
  const adoptedLabel: string = `2026-${adoptedMonths.map((month) => month.slice(5)).join("／")}`;
  const adoptedMonthsNote: string = scenario === "history-unknown"
    ? `${adoptedLabel}（2026-09 覆盖未知，未采用）`
    : `${adoptedLabel}（覆盖完整）`;
  const baselineDailyMedian: number | null = adopted.length > 0
    ? archDemoMedian(adopted.flatMap((entry) => entry.dailyFacts.map((fact) => fact.amount)))
    : null;
  const baselineProgressMedian: number | null = adopted.length > 0
    ? archDemoMedian(adopted.map((entry) => entry.dailyFacts
      .filter((fact) => fact.day <= asOfDay)
      .reduce((sum, fact) => sum + fact.amount, 0)))
    : null;
  const absoluteDeviation: number | null = baselineProgressMedian == null
    ? null
    : Math.abs(cumulative - baselineProgressMedian);
  const relativeDeviation: number | null = baselineProgressMedian == null || baselineProgressMedian === 0 || absoluteDeviation == null
    ? null
    : absoluteDeviation / Math.abs(baselineProgressMedian);
  const exceedsCandidate: boolean = relativeDeviation != null
    && absoluteDeviation != null
    && baselineDailyMedian != null
    && relativeDeviation > 0.3
    && absoluteDeviation > baselineDailyMedian * 7;
  let anomaly: ArchDemoAnomaly;
  if (scenario === "history-unknown") {
    anomaly = {
      caliberNote: "候选口径（未定案）：相对偏差 >30% 且绝对偏差 > 日中位数×7；不作生产告警",
      verdict: "insufficient",
      verdictText: "○ 依据不足：9 月覆盖未知",
      reason: "依据不足：9 月覆盖未知",
      adoptedMonths,
      adoptedMonthsNote,
      comparisonType: null,
      currentProgress: cumulative,
      baselineProgressMedian,
      baselineDailyMedian,
      relativeDeviation,
      absoluteDeviation,
    };
  } else if (scenario === "current-unknown") {
    anomaly = {
      caliberNote: "候选口径（未定案）：相对偏差 >30% 且绝对偏差 > 日中位数×7；不作生产告警",
      verdict: "insufficient",
      verdictText: "○ 依据不足：当前覆盖未知",
      reason: "依据不足：当前覆盖未知（已存小计不作完整覆盖解读，未知不作 0）",
      adoptedMonths,
      adoptedMonthsNote,
      comparisonType: null,
      currentProgress: cumulative,
      baselineProgressMedian,
      baselineDailyMedian,
      relativeDeviation,
      absoluteDeviation,
    };
  } else {
    anomaly = {
      caliberNote: "候选口径（未定案）：相对偏差 >30% 且绝对偏差 > 日中位数×7；不作生产告警",
      verdict: exceedsCandidate ? "exceeds-candidate" : "within-candidate",
      verdictText: exceedsCandidate
        ? "▲ 候选比较：超出候选口径（月中进度，未定案口径）"
        : "✓ 候选比较：未超出候选口径（月中进度，未定案口径）",
      reason: null,
      adoptedMonths,
      adoptedMonthsNote,
      comparisonType: "月中进度",
      currentProgress: cumulative,
      baselineProgressMedian,
      baselineDailyMedian,
      relativeDeviation,
      absoluteDeviation,
    };
  }
  return {
    scenario,
    asOfDate,
    occurred,
    pending,
    cumulative,
    storedSubtotal: scenario === "current-unknown",
    currentCoverage,
    transactions,
    dailyFacts,
    baselineMonths,
    anomaly,
  };
}
// ARCH-DEMO-MODEL-END

// F0.5/F0.7: the read-only refresh status band. Status and meaning
// never ride on color alone (the user is color-weak): every state
// carries a symbol AND a text label, on an Okabe-Ito-safe neutral
// presentation. The band states facts only: the last successful
// data date (the stored payload's asOf), when the current/latest
// attempt started (startedAt), when the state row was last
// written (updatedAt — a state-write instant, never called a
// heartbeat or a data date), and the next available action. A
// background task that finished without a legal ingest save is
// never labelled "数据已更新": while running, the band says the
// page still shows the last successful data.
export function refreshStatusSymbol(status: RefreshStatus): string {
  if (status === "running") return "◐";
  if (status === "error") return "⚠";
  return "✓";
}

export function refreshStatusText(status: RefreshStatus, hasData: boolean): string {
  if (status === "running") return "正在更新";
  if (status === "error") return hasData ? "更新未成功，显示上次成功数据" : "更新未成功，暂无可用数据";
  return hasData ? "已同步" : "等待首次同步";
}

export function nextRefreshActionText(status: RefreshStatus, hasData: boolean): string {
  if (status === "running") return "等待本次更新完成（完成前不要重复启动）";
  if (status === "error") return hasData ? "可点「立即更新」重试，旧数据保留" : "可点「立即更新」重试";
  return hasData ? "可点「立即更新」手动同步" : "可点「立即更新」进行首次同步";
}

// F0.5/F0.7: month-availability facts, derived from the REAL
// stored months and their integrity metadata — never inferred
// from the refresh asOf. "上一完整月" is the last full calendar
// month before the viewer's current month; "当月" is by
// definition still in progress; earlier months from 2026-09 on
// whose integrity was never established are named as 历史未核实
// (pre-2026-09 history is assumed correct per the owner ruling
// below and never warned about).
export function monthAvailabilityFacts(months: Month[], now: Date): Array<{ label: string; text: string }> {
  if (months.length === 0) {
    return [{ label: "月份可用性", text: "尚无月度记录" }];
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  const monthOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
  const currentMonth = monthOf(now);
  const previousMonth = monthOf(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const byMonth = new Map<string, Month>();
  for (const month of months) byMonth.set(month.key.slice(0, 7), month);
  const facts: Array<{ label: string; text: string }> = [];
  const prev = byMonth.get(previousMonth);
  if (!prev) {
    facts.push({ label: "上一完整月", text: `${previousMonth} 缺失：没有该月快照` });
  } else if (prev.integrity === "complete") {
    facts.push({ label: "上一完整月", text: `${previousMonth} 已齐备（完整性：完整）` });
  } else if (prev.integrity === "partial") {
    facts.push({ label: "上一完整月", text: `${previousMonth} 未核实：完整性为部分（${prev.integrityBasis ?? "依据未提供"}）` });
  } else {
    facts.push({ label: "上一完整月", text: `${previousMonth} 未核实：完整性未提供（${prev.integrityBasis ?? "依据未提供"}）` });
  }
  const current = byMonth.get(currentMonth);
  facts.push({
    label: "当月",
    text: current
      ? `${currentMonth} 仅进行中：快照截至 ${current.snapshotDate || current.key}，月份尚未结束`
      : `${currentMonth} 尚无快照（进行中月份未取得）`,
  });
  // Owner ruling (2026-10-25, clarified the same day): unverified
  // history months before 2026-09 are assumed correct — treated
  // as verified for display. They are not counted, not named, and
  // no warning or "ignored" note is shown for them in the status
  // band. Only unverified history months from 2026-09 on keep the
  // counted-and-named presentation.
  const countedHistory = months.filter(
    (month) =>
      month.key.slice(0, 7) < previousMonth &&
      month.key.slice(0, 7) >= "2026-09" &&
      month.integrity !== "complete",
  );
  facts.push({
    label: "历史月份",
    text: countedHistory.length > 0
      ? `${countedHistory.length} 个历史月份未核实（完整性未提供或部分）：${countedHistory.map((month) => month.key.slice(0, 7)).join("、")}`
      : "较早历史月份完整性均已核实",
  });
  return facts;
}

// F0.5: the four-row source ledger the status band expands into
// （本地月度记录 / 银行余额 / 交易 / 持仓）. Each row presents TWO
// separate groups: the last usable fact this source retains (its
// real date / actual range / saved-or-not state) and this
// attempt's result (only the stages actually proven; unknown
// stages are written 未知 — no fabricated percentages, no
// invented task completion). The save result is shared because
// all four sources land through the one legal ingest write;
// transaction coverage is only ever stated through the per-month
// spend provenance the months themselves carry.
// F0.5 rework (per-source dates): the snapshot asOf is ONLY the
// total snapshot generation time （总快照时间， the band labels
// it as such) — it is never a per-source data date or a
// per-source last-success time. The bank row's
// date is the balanceDate evidence the account rows themselves
// retain, ALWAYS stated with its date coverage （日期已知 x/y):
// a known date describes only the accounts that carry date
// evidence — it is never generalised to the whole balance.
// Only when every bank account row has date evidence and they
// all share one date may a single date stand with its full
// coverage; differing known dates are stated as a range AND
// named inconsistent; accounts without evidence (null, absent
// on a legacy blob, or nulled by a metadata conflict) are
// counted and named as 日期未知 — never filled from asOf or
// the snapshot month. A present but ILLEGAL value (bad format,
// month 13+, a non-existent day) is not evidence either: it is
// counted and named separately as 日期无效， and only the valid
// dates form the stated date or range. Coverage is text, never
// colour alone.
// Holdings carry no per-source date evidence at all, so their
// date is 未知 too. With no data at all, no row may claim a
// save: every result reads 未取得 / 尚无成功快照， whatever
// the refresh state.
export function sourceLedgerRows(
  data: Dashboard | null,
  refresh: { status: RefreshStatus },
): Array<{ source: string; dataDate: string; range: string; result: string }> {
  if (!data) {
    const noDataResult = refresh.status === "running"
      ? "本次更新进行中，尚未取得，尚无成功快照"
      : refresh.status === "error"
        ? "本次未成功，未取得，尚无成功快照"
        : "未取得（尚无成功快照）";
    return [
      { source: "本地月度记录", dataDate: "未知", range: "未取得", result: noDataResult },
      { source: "银行余额", dataDate: "未知", range: "未取得", result: noDataResult },
      { source: "交易", dataDate: "未知", range: "未取得", result: "未知（平台未提供逐源结果）" },
      { source: "持仓", dataDate: "未知", range: "未取得", result: noDataResult },
    ];
  }
  const attemptResult = refresh.status === "running"
    ? "本次更新进行中，尚未落盘保存"
    : refresh.status === "error"
      ? "本次未成功，未写入新数据，保留上次成功数据"
      : "已落盘保存（当前显示即已保存范围）";
  const first = data.months[0];
  const last = data.months.at(-1);
  const provenMonths = data.months.filter((month) => month.spendProven).map((month) => month.key.slice(0, 7));
  const balanceAccounts = data.accounts.filter((account) => account.type === "account" || account.type === "investment");
  // Bank balance date evidence, from the account rows only: the
  // balance entries are the type "account" rows. EVERY bank row
  // counts toward the coverage denominator — rows whose
  // balanceDate is null/absent (legacy blob, or a field nulled
  // because its metadata conflicted) stay in the count as
  // date-unknown; they are never filtered out, which is what
  // used to let one dated row speak for the whole source.
  // F0.5 date-coverage fix (PM 2026-10-19): a present balanceDate
  // is evidence ONLY under the strict date rule
  // (isValidBalanceDateText — the client mirror of the server's
  // normalizeBalanceDate). A non-empty value that fails the rule
  // (bad format, illegal month such as 2025-14, illegal day such
  // as 2026-02-30) is counted separately as 日期无效 — never as
  // known, never shown as the source date, and never silently
  // lumped in with the merely-unknown rows; missing and empty
  // values stay 日期未知. The stated date / span is built from
  // the valid dates only.
  const bankRows = data.accounts.filter((account) => account.type === "account");
  const bankDatedRows = bankRows.filter((account) => isValidBalanceDateText(account.balanceDate));
  const bankInvalidCount = bankRows.filter(
    (account) => account.balanceDate != null && account.balanceDate !== "" && !isValidBalanceDateText(account.balanceDate),
  ).length;
  const bankBalanceDates = [...new Set(
    bankDatedRows.map((account) => account.balanceDate as string),
  )].sort();
  const bankUnknownCount = bankRows.length - bankDatedRows.length - bankInvalidCount;
  const bankCoverage = `日期已知 ${bankDatedRows.length}/${bankRows.length}`;
  const bankGapNotes: string[] = [];
  if (bankUnknownCount > 0) bankGapNotes.push(`其余 ${bankUnknownCount} 个账户日期未知`);
  if (bankInvalidCount > 0) bankGapNotes.push(`${bankInvalidCount} 个账户日期无效`);
  const bankGapNote = bankGapNotes.join("；");
  const bankDataDate = bankRows.length === 0
    ? "未知"
    : bankDatedRows.length === 0
      ? `未知（${bankCoverage}；${bankGapNote}）`
      : bankBalanceDates.length === 1
        ? bankGapNote === ""
          ? `${bankBalanceDates[0]}（${bankCoverage}）`
          : `${bankBalanceDates[0]}（${bankCoverage}；${bankGapNote}）`
        : bankGapNote === ""
          ? `${bankBalanceDates[0]} 至 ${bankBalanceDates[bankBalanceDates.length - 1]}（各账户余额日期不一致；${bankCoverage}）`
          : `${bankBalanceDates[0]} 至 ${bankBalanceDates[bankBalanceDates.length - 1]}（各账户余额日期不一致；${bankCoverage}；${bankGapNote}）`;
  return [
    {
      source: "本地月度记录",
      dataDate: data.sourceMonth,
      range: first && last ? `${first.key} 至 ${last.key} · 共 ${data.months.length} 份月度快照` : "未取得",
      result: attemptResult,
    },
    {
      source: "银行余额",
      dataDate: bankDataDate,
      range: balanceSourceSummary(data.accounts),
      result: balanceAccounts.length > 0 ? attemptResult : "未提供",
    },
    {
      source: "交易",
      dataDate: "未知",
      range: provenMonths.length > 0
        ? `支出依据齐全的月份：${provenMonths.join("、")}（逐月依据见月度记录）`
        : "无月份具备完整交易覆盖依据",
      result: "未知（平台未提供逐源结果）",
    },
    {
      source: "持仓",
      dataDate: "未知",
      range: data.holdingsComplete
        ? `全部持仓 ${data.holdingsAll.length} 只${data.holdingsTotal != null ? ` · 分母 ${currency.format(data.holdingsTotal)}` : ""}`
        : "仅 Top 10 摘要（旧缓存，长尾未保存）",
      result: data.holdings.length > 0 || data.holdingsComplete ? attemptResult : "未提供",
    },
  ];
}

// F1.1 / F0.5: average monthly spend over the most recent 3 months
// whose spend basis is proven (spendProven) and which are not
// anomalous. F1.1 depends only on spend, so missing income or
// contribution provenance must not reject a month here. Months
// without proven spend are reported as a count, never filled with 0.
export function completeSpendBasis(months: Month[]): { averageMonthlySpend: number | null; usedMonths: number; missingMonths: number; usedMonthKeys: string[] } {
  // F0.6: a month whose flexible spend is null (待核对) never enters
  // the basis — it is reported through missingMonths, not 0-filled.
  const valid = months.filter((month) => month.spendProven === true && !month.flexibleSpendAnomaly && month.flexibleSpend != null);
  const used = valid.slice(-3);
  const averageMonthlySpend = used.length > 0
    ? used.reduce((sum, month) => sum + Math.max(0, month.fixedSpend + Math.max(0, month.flexibleSpend ?? 0)), 0) / used.length
    : null;
  // F1.1: the months actually used are part of the result — the
  // coverage display names them instead of citing an unnamed
  // "last 3 months" estimate.
  return {
    averageMonthlySpend,
    usedMonths: used.length,
    missingMonths: Math.max(0, 3 - used.length),
    usedMonthKeys: used.map((month) => (month.key ?? "").slice(0, 7)),
  };
}

// F1.1: emergency coverage = 可动用现金 ÷ 近 3 个有效完整月平均支出.
// The numerator is available cash ONLY: accounts the server
// classified "cash" (availableCash flag). HSA / bond / retirement
// (non-cash), credit-card and loan (credit/debt) balances never
// count, however positive they are — live.deposits (every positive
// account balance) is a net-worth fact and is NOT the numerator.
// `excludedSources` is the owner's on-page trial selection: it only
// changes this computation in this view — nothing is saved and no
// original balance is rewritten. The figure is null (no coverage
// shown) when cash is missing (no cash account, or the server
// withheld a stale balance), when the owner excluded every cash
// account in the trial, when fewer than 3 valid complete months
// exist, or when average spend is not positive. A cash total of
// exactly 0 with accounts still selected is a true 0 and yields a
// coverage of 0 months, distinct from missing.
// F1.1 rework: the verification state of a balance entry, as text.
// Only an explicit false is "未核实"; null/absent is the legacy
// state — not provided, never presented as verified.
export function verificationText(verified: boolean | null | undefined): string {
  if (verified === true) return "已核实";
  if (verified === false) return "未核实";
  return "核实状态未提供";
}

export function emergencyCoverage(
  accounts: Array<{ source: string; type: string; value: number; availableCash?: boolean; verified?: boolean | null; status?: string | null; metadataConflict?: boolean }>,
  serverAvailableCash: number | null,
  staleSources: string[],
  excludedSources: ReadonlySet<string>,
  spendBasis: { averageMonthlySpend: number | null; usedMonths: number; missingMonths: number },
): { months: number | null; cashAmount: number | null; selectedCount: number; reason: string | null } {
  const cashAccounts = accounts.filter((account) => account.type === "account" && account.availableCash === true);
  const selected = cashAccounts.filter((account) => !excludedSources.has(account.source));
  if (cashAccounts.length === 0) {
    return { months: null, cashAmount: null, selectedCount: 0, reason: "没有分类为现金的账户，可动用现金未提供" };
  }
  if (selected.length === 0) {
    return { months: null, cashAmount: null, selectedCount: 0, reason: "本页试算已排除全部现金账户，未输出覆盖" };
  }
  // F1.1 conflict rework (same verdict as the server summary):
  // a cash account whose preserved metadata conflicts
  // (metadataConflict) is NOT a legacy unknown — its metadata
  // exists but cannot be uniquely associated, so while it is in
  // scope no coverage is produced and the reason names the
  // conflict; excluding it in this page's trial restores a
  // normal trial figure from the remaining cash. A row with no
  // metadata at all keeps the legacy caliber below.
  const conflictSelected = selected.filter((account) => account.metadataConflict === true);
  if (conflictSelected.length > 0) {
    return { months: null, cashAmount: null, selectedCount: selected.length, reason: `现金账户元数据冲突待核对（${conflictSelected.map((account) => account.source).join("、")} 的重复元数据冲突，无法唯一关联），金额只作已记录事实，未计入可动用现金，未输出覆盖` };
  }
  // F1.1 rework: explicitly unverified cash never enters the
  // coverage numerator — verified === false, or the raw Firance
  // status reading unverified / carried_forward_unverified. Its
  // balance remains a recorded fact on the account row, but while
  // it is in scope no coverage is produced and the reason names
  // it; excluding it in this page's trial restores a normal trial
  // figure from the remaining verified/legacy cash. A null
  // verification state (legacy, not provided) keeps the legacy
  // caliber.
  const unverifiedSelected = selected.filter(
    (account) =>
      account.verified === false ||
      account.status === "unverified" ||
      account.status === "carried_forward_unverified",
  );
  if (unverifiedSelected.length > 0) {
    return { months: null, cashAmount: null, selectedCount: selected.length, reason: `现金账户未核实（${unverifiedSelected.map((account) => account.source).join("、")} 标记为未核实），金额只作已记录事实，未计入可动用现金，未输出覆盖` };
  }
  // With no trial exclusion the server summary governs (it withholds
  // stale cash); a trial selection re-sums the selected rows from
  // their original balances — still never a stale-withheld figure:
  // if any selected row is stale the trial cannot produce coverage.
  const selectedStale = selected.filter((account) => staleSources.includes(account.source));
  if (selectedStale.length > 0) {
    return { months: null, cashAmount: null, selectedCount: selected.length, reason: `现金余额陈旧（${selectedStale.map((account) => account.source).join("、")} 沿用旧余额日期），未输出覆盖` };
  }
  const cashAmount = excludedSources.size === 0
    ? serverAvailableCash
    : selected.reduce((sum, account) => sum + account.value, 0);
  if (cashAmount == null) {
    return { months: null, cashAmount: null, selectedCount: selected.length, reason: "可动用现金缺失，未输出覆盖" };
  }
  if (spendBasis.missingMonths > 0 || spendBasis.averageMonthlySpend == null) {
    return { months: null, cashAmount, selectedCount: selected.length, reason: `完整有效月不足：已有 ${spendBasis.usedMonths} 个，缺 ${spendBasis.missingMonths} 个` };
  }
  if (spendBasis.averageMonthlySpend <= 0) {
    return { months: null, cashAmount, selectedCount: selected.length, reason: "近 3 个完整有效月平均支出为 0，覆盖无法计算" };
  }
  return { months: Math.max(0, cashAmount) / spendBasis.averageMonthlySpend, cashAmount, selectedCount: selected.length, reason: null };
}

export function accountCashRoleLabel(role: string | null | undefined): string {
  if (role === "cash") return "现金 · 计入可动用现金";
  if (role === "credit") return "信用卡 · 不计入";
  if (role === "debt") return "债务 · 不计入";
  if (role === "non_cash") return "非现金 · 不计入";
  return "未分类 · 不计入";
}

export function integrityLabel(integrity: Month["integrity"]): string {
  if (integrity === "complete") return "完整";
  if (integrity === "partial") return "部分";
  return "完整性未提供";
}

// F2.1: the overview tab's top summary strip — at most three
// fact cards （净资产变化 / 现金覆盖变化 / 当月支出进度）, each
// carrying its own comparison interval （比较区间） and source
// completeness （来源完整度） as text. Each card judges its own
// comparability independently: a card with no comparable fact
// states 暂无可比 / 无法比较 and never draws a fabricated
// number or a 0-filled delta, and the strip never pads itself
// to three comparable cards. Conclusion words are factual
// only （增加 / 减少 / 持平 / 无法比较） — no advice. Every
// figure reuses an existing caliber: card 1 is the
// weeklyDeltaView fact (the same value and percent caliber as
// the conclusion card's one-liner), card 2 is the F1.1
// emergencyCoverage figure, card 3 divides the current month's
// recorded spend by the completeSpendBasis average (the same
// last-3-valid-complete-months basis). Direction never rides
// on colour alone: glyph + direction word + signed number.
export type SummaryCardView = {
  title: string;
  comparable: boolean;
  direction: "增加" | "减少" | "持平" | "无法比较" | null;
  directionGlyph: string | null;
  valueLine: string;
  compareLine: string;
  sourceLine: string;
};

// F2.1 card 1 — 净资产变化. The delta and percent come from
// weeklyDeltaView over live.weeklyDelta / live.netWorth, the exact
// source the conclusion card uses; no second caliber is
// computed here. The comparison interval is stated honestly:
// F-COMPARE-001 payloads retain the previous snapshot's date
// (previousSnapshotAsOf, stamped at save time) and the line
// names it; payloads written before that fix carry no such
// fact and keep the established （日期未留存） wording, the
// same wording the caliber fold carries. Source completeness
// follows the F0.5 facts-card caliber: the data date (asOf)
// plus the balance-source composition (balanceSourceSummary).
// No comparable snapshot keeps the established 暂无可比快照
// honest state.
export function netWorthSummaryCard(delta: number | null, netWorth: number, asOf: string, accounts: Array<{ type: string; live: boolean }>, previousSnapshotAsOf: string | null | undefined): SummaryCardView {
  const view = weeklyDeltaView(delta, netWorth);
  const asOfDate = new Date(asOf);
  const asOfText = Number.isNaN(asOfDate.getTime()) ? "未提供" : dateLabel.format(asOfDate);
  const sourceLine = `来源完整度：数据日期 ${asOfText} · 余额来源：${balanceSourceSummary(accounts)}`;
  if (!view.comparable || delta == null || view.direction == null) {
    return {
      title: "净资产变化",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: "暂无可比快照",
      compareLine: "比较区间：较上次成功快照 — 无上次成功快照可比（首次同步，或上次快照不可用）",
      sourceLine,
    };
  }
  const pct = view.percent != null ? `（${view.percent > 0 ? "+" : ""}${percent.format(view.percent)}）` : "";
  return {
    title: "净资产变化",
    comparable: true,
    direction: view.direction,
    directionGlyph: trendIndicator(delta),
    valueLine: `${view.direction} ${trendIndicator(delta)} ${signedCurrency(delta)}${pct}`,
    compareLine: `比较区间：较上次成功快照${previousSnapshotText(previousSnapshotAsOf)} · 旧同步口径，与结论卡同一数值来源`,
    sourceLine,
  };
}

// F2.1 card 2 — 现金覆盖变化. The current figure is the F1.1
// emergencyCoverage result （可动用现金 ÷ 近 3 个有效完整月平均
// 支出）. A change needs the PREVIOUS successful snapshot's
// coverage as a fact: since F-COMPARE-001 the payload carries
// it (previousCoverageMonths, computed server-side from the
// prior snapshot's own facts at save time) and the caller
// passes it through; payloads written before that fix carry
// null and the card reads 暂无可比 for the change — the
// current figure is still shown as a fact with its basis
// named, and no delta is invented. When a previous figure
// exists (both non-null), the change is current − previous
// in months, with the same glyph + word + signed-number
// channels as card 1; the previous snapshot's date is named
// too when the payload retained it (previousSnapshotAsOf).
export function cashCoverageSummaryCard(currentMonths: number | null, previousMonths: number | null, cashAmount: number | null, averageMonthlySpend: number | null, usedMonthKeys: string[], blockedReason: string | null, trialActive: boolean, previousSnapshotAsOf: string | null | undefined): SummaryCardView {
  const basisLine = cashAmount != null && averageMonthlySpend != null
    ? `来源完整度：可动用现金 ${currency.format(cashAmount)} ÷ 平均月支出 ${currency.format(averageMonthlySpend)}（基期月份 ${usedMonthKeys.join("、")}）· F1.1 口径${trialActive ? " · 本页试算" : ""}`
    : `来源完整度：${blockedReason ?? "覆盖依据未提供，未输出覆盖"}`;
  if (currentMonths == null) {
    return {
      title: "现金覆盖变化",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: "覆盖未输出",
      compareLine: "比较区间：较上次成功快照 — 当前覆盖未输出，变化暂无可比",
      sourceLine: basisLine,
    };
  }
  if (previousMonths == null) {
    return {
      title: "现金覆盖变化",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: `当前覆盖 ${number.format(currentMonths)} 个月`,
      compareLine: "比较区间：较上次成功快照 — 上次覆盖率未随数据提供，变化暂无可比",
      sourceLine: basisLine,
    };
  }
  const diff = currentMonths - previousMonths;
  const direction = diff > 0 ? "增加" : diff < 0 ? "减少" : "持平";
  const previousDate = previousSnapshotAsOf != null ? new Date(previousSnapshotAsOf) : null;
  const previousText = previousDate != null && !Number.isNaN(previousDate.getTime())
    ? ` · 上次快照 ${dateLabel.format(previousDate)}`
    : "";
  return {
    title: "现金覆盖变化",
    comparable: true,
    direction,
    directionGlyph: trendIndicator(diff),
    valueLine: `${direction} ${trendIndicator(diff)} ${diff > 0 ? "+" : ""}${number.format(diff)} 个月 · 当前 ${number.format(currentMonths)} 个月（上次 ${number.format(previousMonths)} 个月）`,
    compareLine: `比较区间：较上次成功快照的覆盖率（同一 F1.1 口径）${previousText}`,
    sourceLine: basisLine,
  };
}

// F2.1 card 3 — 当月支出进度. The numerator is the current
// month's recorded spend so far (Month.totalSpend), labelled
// with its as-of date and its F0.4 integrity (partial /
// complete / unknown via integrityLabel); the denominator is
// the completeSpendBasis average over the last 3 valid
// complete months — the same basis as F1.1. When the sample
// is short the card names how many months are missing （缺几
// 月） and outputs NO progress figure; a null current spend
// （灵活支出待核对） likewise yields no progress. Progress is
// a ratio fact, not a change, so a comparable card carries no
// direction word.
export function monthSpendProgressCard(spent: number | null, asOfDate: string, integrity: Month["integrity"], averageMonthlySpend: number | null, usedMonths: number, missingMonths: number, usedMonthKeys: string[]): SummaryCardView {
  const sourceLine = `来源完整度：截至 ${asOfDate} · 完整性 ${integrityLabel(integrity)}（F0.4）`;
  if (spent == null) {
    return {
      title: "当月支出进度",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: "本月已支出未提供（灵活支出待核对）",
      compareLine: "进度：无法比较 — 本月支出未齐，未输出进度",
      sourceLine,
    };
  }
  if (missingMonths > 0 || averageMonthlySpend == null) {
    return {
      title: "当月支出进度",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: `本月已支出 ${currency.format(spent)}`,
      compareLine: `进度：无法比较 — 完整有效月不足：已有 ${usedMonths} 个，缺 ${missingMonths} 个，未输出进度`,
      sourceLine,
    };
  }
  if (averageMonthlySpend <= 0) {
    return {
      title: "当月支出进度",
      comparable: false,
      direction: "无法比较",
      directionGlyph: "○",
      valueLine: `本月已支出 ${currency.format(spent)}`,
      compareLine: "进度：无法比较 — 近 3 个有效完整月平均支出为 0，未输出进度",
      sourceLine,
    };
  }
  const progress = spent / averageMonthlySpend;
  return {
    title: "当月支出进度",
    comparable: true,
    direction: null,
    directionGlyph: null,
    valueLine: `本月已支出 ${currency.format(spent)} · 进度 ${percent.format(progress)}`,
    compareLine: `比较基期：近 3 个有效完整月平均支出 ${currency.format(averageMonthlySpend)}（基期月份 ${usedMonthKeys.join("、")}）`,
    sourceLine,
  };
}

// F2.2: fact alerts — a client-only presentation layer over
// facts getDashboard already returns; no server field, formula
// or caliber is added or changed. Four alert families, each
// derived and judged independently: an alert whose facts are
// missing, incomparable or below its stated threshold simply
// does not appear — never 0-filled, never padded, never given
// a cause. Every line states only what happened; no action
// wording of any kind appears in this section's copy. State
// and direction ride on symbol + word + number together,
// never on colour alone.
export type FactAlert = {
  kind: "stale" | "concentration" | "coverage" | "liabilities";
  symbol: string;
  label: string;
  text: string;
};

export type FactAlertInput = {
  asOf: string | null;
  today: string;
  sourceMonth: string;
  months: Array<{ key: string; snapshotDate: string; loans: number | null }>;
  bankAccounts: Array<{ source: string; balanceDate: string | null }>;
  holdingsAll: Array<{ ticker: string; name: string; share: number }>;
  coverageMonths: number | null;
  previousCoverageMonths: number | null;
  // F-COMPARE-001: the previous snapshot's data date (the
  // payload's previousSnapshotAsOf, an ISO instant) when the
  // payload retained one; null on pre-fix payloads, whose
  // coverage alert keeps the 未留存 wording.
  previousSnapshotAsOf: string | null;
};

// F2.2 thresholds (each judged only on facts already on the
// page):
// - snapshot staleness: the last successful snapshot's data
//   date is more than 7 days before today (the refresh cadence
//   is weekly, so a longer gap means at least one cycle did
//   not land — stated as a fact, not a cause).
// - bank staleness: the server's F1.1 month rule mirrored —
//   a bank row whose valid balance date falls in a month
//   earlier than the source month carries an older balance.
//   Rows without valid date evidence are not treated as
//   evidence of staleness (the F0.5 ledger states their date
//   coverage separately).
// - concentration: a single merged holding strictly above
//   25% of the F2.3 denominator (every valid non-cash holding,
//   same ticker merged; cash never enters the denominator).
// - coverage change: at least 0.5 months between the two
//   comparable F1.1 figures.
// - liability change: at least 5% of the earlier balance AND
//   at least $1,000 between two recorded months (ordinary
//   monthly mortgage amortisation sits far below both lines).
export function deriveFactAlerts(input: FactAlertInput): FactAlert[] {
  const alerts: FactAlert[] = [];
  const parseDay = (value: string): Date | null => {
    if (!isRealDateText(value)) return null;
    return new Date(`${value}T00:00:00`);
  };
  const daySpan = (from: Date, to: Date): number => Math.round((to.getTime() - from.getTime()) / 86400000);
  const balanceMonthEnd = (value: string): string => {
    if (value.length !== 7) return value;
    const probe = new Date(`${value}-01T00:00:00`);
    probe.setMonth(probe.getMonth() + 1, 0);
    return `${value}-${String(probe.getDate()).padStart(2, "0")}`;
  };
  const todayDate = parseDay(input.today);
  const asOfDayText = input.asOf != null ? input.asOf.slice(0, 10) : "";
  const asOfDate = asOfDayText !== "" ? parseDay(asOfDayText) : null;

  // 1a. Stale data — the whole snapshot's data date is old.
  if (asOfDate && todayDate) {
    const ageDays = daySpan(asOfDate, todayDate);
    if (ageDays > 7) {
      alerts.push({
        kind: "stale",
        symbol: "▲",
        label: "数据过期",
        text: `上次成功快照的数据日期为 ${asOfDayText}，距今 ${ageDays} 天（快照超过 7 天未更新）`,
      });
    }
  }

  // 1b. Stale data — bank balances dated in a month earlier
  // than the source month, named per source account (the same
  // bank-row population the F0.5 ledger counts).
  const sourceMonthKey = /^\d{4}-\d{2}/.test(input.sourceMonth) ? input.sourceMonth.slice(0, 7) : null;
  if (sourceMonthKey) {
    const staleRows: string[] = [];
    for (const account of input.bankAccounts) {
      const balanceDate = account.balanceDate;
      if (balanceDate == null || !isValidBalanceDateText(balanceDate)) continue;
      if (balanceDate.slice(0, 7) >= sourceMonthKey) continue;
      const endDate = parseDay(balanceMonthEnd(balanceDate));
      const agePart = endDate && todayDate ? `，距今 ${daySpan(endDate, todayDate)} 天` : "";
      staleRows.push(`${account.source} 余额日期 ${balanceDate}${agePart}`);
    }
    if (staleRows.length > 0) {
      alerts.push({
        kind: "stale",
        symbol: "▲",
        label: "数据过期",
        text: `银行余额：${staleRows.join("；")}（余额月份早于来源月份 ${sourceMonthKey}）`,
      });
    }
  }

  // 1c. Missing data — the previous full calendar month has
  // no snapshot (the same fact monthAvailabilityFacts states
  // in the status band, derived here from the months alone).
  if (input.months.length > 0 && todayDate) {
    const prev = new Date(todayDate.getFullYear(), todayDate.getMonth() - 1, 1);
    const prevKey = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
    if (!input.months.some((month) => month.key.slice(0, 7) === prevKey)) {
      alerts.push({
        kind: "stale",
        symbol: "▲",
        label: "数据缺失",
        text: `本地月度记录：上一完整月 ${prevKey} 缺失，没有该月快照`,
      });
    }
  }

  // 2. Concentration — merged holdings (F2.3 stored shares,
  // fixed full-set denominator) strictly above the threshold,
  // largest first. The stored share is consumed as-is; nothing
  // is recomputed from a visible subset.
  const concentrated = input.holdingsAll.filter((holding) => holding.share > 0.25);
  concentrated.sort((a, b) => b.share - a.share);
  for (const holding of concentrated) {
    alerts.push({
      kind: "concentration",
      symbol: "●",
      label: "持仓集中度",
      text: `${holding.ticker}（${holding.name}）占投资组合 ${percent.format(holding.share)}（分母：全部有效非现金持仓市值，同 ticker 已合并 · F2.3 口径）`,
    });
  }

  // 3. Cash-coverage change — F1.1 caliber. A change needs the
  // previous successful snapshot's coverage as a fact; since
  // F-COMPARE-001 the payload carries it (previousCoverage
  // Months, stamped at save time from the prior snapshot's own
  // facts), so this family fires whenever both figures exist —
  // pre-fix payloads carry null and stay silent (the F2.1 card
  // states the same 暂无可比 fact), and no delta is ever
  // invented. When both figures exist, the change is current
  // − previous in months, with the interval stated: the
  // previous snapshot's date is named when the payload
  // retained it, otherwise stated as 未留存； this snapshot's
  // data date is always named.
  if (input.coverageMonths != null && input.previousCoverageMonths != null) {
    const diff = input.coverageMonths - input.previousCoverageMonths;
    if (Math.abs(diff) >= 0.5) {
      const direction = diff > 0 ? "增加" : "减少";
      const previousDayText = input.previousSnapshotAsOf != null ? input.previousSnapshotAsOf.slice(0, 10) : "";
      const intervalText = previousDayText !== "" && isRealDateText(previousDayText)
        ? `上次快照日期 ${previousDayText}`
        : "上次快照日期未留存";
      alerts.push({
        kind: "coverage",
        symbol: trendIndicator(diff),
        label: "现金覆盖变化",
        text: `现金覆盖由上次 ${number.format(input.previousCoverageMonths)} 个月变为当前 ${number.format(input.coverageMonths)} 个月，${direction} ${trendIndicator(diff)} ${diff > 0 ? "+" : ""}${number.format(diff)} 个月（F1.1 口径；${intervalText}，本次数据日期 ${asOfDayText !== "" ? asOfDayText : "未提供"}）`,
      });
    }
  }

  // 4. Liability change — the last two recorded months whose
  // liability balance (Month.loans: the month's negative
  // account balances as a positive total, monthly-snapshot
  // caliber) is present. A month whose balance was never
  // recorded (null) is skipped, never read as 0; the two
  // months' keys and snapshot dates name the interval.
  const loanMonths = input.months.filter((month) => month.loans != null);
  const prevLoanMonth = loanMonths.at(-2);
  const curLoanMonth = loanMonths.at(-1);
  if (prevLoanMonth && curLoanMonth) {
    const prevLoans = prevLoanMonth.loans;
    const curLoans = curLoanMonth.loans;
    if (prevLoans != null && curLoans != null && prevLoans > 0) {
      const delta = curLoans - prevLoans;
      if (delta !== 0 && Math.abs(delta) >= 1000 && Math.abs(delta) / prevLoans >= 0.05) {
        const direction = delta > 0 ? "增加" : "减少";
        alerts.push({
          kind: "liabilities",
          symbol: trendIndicator(delta),
          label: "负债变化",
          text: `负债余额由 ${prevLoanMonth.key.slice(0, 7)} 的 ${currency.format(prevLoans)} 变为 ${curLoanMonth.key.slice(0, 7)} 的 ${currency.format(curLoans)}，${direction} ${trendIndicator(delta)} ${signedCurrency(delta)}（${delta > 0 ? "+" : ""}${percent.format(delta / prevLoans)}；区间 ${prevLoanMonth.snapshotDate || prevLoanMonth.key} 至 ${curLoanMonth.snapshotDate || curLoanMonth.key}，月度快照口径）`,
        });
      }
    }
  }

  return alerts;
}

// F2.2 section: renders directly under the F2.1 summary strip
// on the overview tab, and renders NOTHING when no alert
// fires — a fresh, unremarkable state needs no box. The
// previous coverage figure and the previous snapshot's date
// come from the payload's F-COMPARE-001 anchors (null on
// pre-fix payloads), exactly as the F2.1 card 2 wiring passes
// them.
function FactAlertsSection({ data, coverageMonths, trialActive }: { data: Dashboard; coverageMonths: number | null; trialActive: boolean }) {
  const alerts = deriveFactAlerts({
    asOf: data.asOf,
    today: localTodayKey(),
    sourceMonth: data.sourceMonth,
    months: data.months,
    bankAccounts: data.accounts.filter((account) => account.type === "account"),
    holdingsAll: data.holdingsAll,
    coverageMonths,
    // F-COMPARE-001: a trial-scope current figure (on-page
    // account exclusion) is never compared against the stored
    // full-scope previous — the family stays silent then.
    previousCoverageMonths: trialActive ? null : data.previousCoverageMonths,
    previousSnapshotAsOf: data.previousSnapshotAsOf,
  });
  if (alerts.length === 0) return null;
  return (
    <section className="fact-alerts" aria-label="提醒">
      <Provenance id="alerts" currentMissing={[data.holdingsAll.length===0?"持仓全集为空，集中度未判定":"", data.previousCoverageMonths==null?"上次覆盖未提供":""]} />
      <div className="fact-alerts__heading">
        <h3>提醒</h3>
      </div>
      <ul className="fact-alerts__list">
        {alerts.map((alert, index) => (
          <li className="fact-alert" key={`${alert.kind}-${index}`}>
            <span className="fact-alert__symbol" aria-hidden="true">{alert.symbol}</span>
            <span className="fact-alert__text"><strong>{alert.label}</strong> · {alert.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name?: string; value?: number; color?: string }>; label?: string }) {
  // F0.6: missing months stay in the series as null so lines break
  // at the gap; a null point must never render as $0 in the tooltip.
  const visible = (payload ?? []).filter((item) => item.value != null);
  if (!active || visible.length === 0) return null;
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip__label">{label}</div>
      {visible.map((item) => (
        <div className="chart-tooltip__row" key={item.name}>
          {/* L2.2: a pattern-filled series keeps its hatch in the tooltip swatch, not a blank dot. */}
          <span className="chart-tooltip__dot" style={{ background: item.color?.startsWith("url(") ? "repeating-linear-gradient(45deg, var(--dim) 0 2px, var(--chart-muted) 2px 4px)" : item.color }} />
          <span>{item.name}</span>
          <strong>{currency.format(item.value ?? 0)}</strong>
        </div>
      ))}
    </div>
  );
}

function Metric({ label, value, note, tone = "neutral" }: { label: string; value: ReactNode; note?: string; tone?: string }) {
  return (
    <div className="metric">
      <div className="metric__label">{label}</div>
      <div className={`metric__value ${tone}`}>{value}</div>
      {note ? <div className="metric__note">{note}</div> : null}
    </div>
  );
}

function SectionTitle({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="section-title">
      <h2>{title}</h2>
      {meta ? <span>{meta}</span> : null}
    </div>
  );
}

function DistributionRow({ label, value, maximum, tone = "primary" }: { label: string; value: number; maximum: number; tone?: "primary" | "muted" | "danger" }) {
  const width = maximum > 0 ? Math.max(2, Math.min(100, (Math.abs(value) / maximum) * 100)) : 0;
  return (
    <div className="distribution-row">
      <div className="distribution-row__copy"><span>{label}</span><strong>{currency.format(value)}</strong></div>
      <div className={`distribution-row__track distribution-row__track--${tone}`} aria-hidden="true"><span style={{ width: `${width}%` }} /></div>
    </div>
  );
}

function DistributionPanel({ current, live }: { current: Month; live: Dashboard["live"] }) {
  const assetRows = [
    { label: "投资", value: live.investment, tone: "primary" as const },
    ...(live.deposits != null ? [{ label: "存款", value: live.deposits, tone: "muted" as const }] : []),
    // F1.1: available cash is a subset of 存款 above — only the
    // accounts classified cash. Shown as its own row (when the
    // server could determine it) so the emergency numerator is
    // never confused with every positive balance.
    ...(live.availableCash != null
      ? [{ label: "可动用现金（仅现金账户）", value: live.availableCash, tone: "muted" as const }]
      : []),
    ...(live.loans != null ? [{ label: "贷款", value: live.loans, tone: "muted" as const }] : []),
  ];
  const spendRows = [
    { label: "固定支出", value: current.fixedSpend, tone: "primary" as const },
    ...(current.flexibleSpend != null
      ? [{ label: "灵活支出", value: current.flexibleSpend, tone: "muted" as const }]
      : []),
  ];
  const assetMax = Math.max(0, ...assetRows.map((item) => Math.abs(item.value)));
  const spendMax = Math.max(0, ...spendRows.map((item) => Math.abs(item.value)));

  return (
    <article className="chart-panel distribution-panel">
      <Provenance id="distribution" currentMissing={[current.flexibleSpend==null?"当月灵活支出待核对":"", live.availableCash==null?"可动用现金缺失":"", live.deposits==null?"存款缺失":"", live.loans==null?"贷款缺失":""]} />
      <div className="chart-heading"><h3>资产 / 支出分布</h3><span>当前结构</span></div>
      <div className="distribution-group">
        <p>资产与负债</p>
        {assetRows.map((item) => <DistributionRow key={item.label} {...item} maximum={assetMax} />)}
        {live.deposits == null || live.loans == null || live.availableCash == null ? <DataState kind="partial">已显示有记录的资产行；缺失：{[live.deposits == null ? "存款" : "", live.loans == null ? "贷款" : "", live.availableCash == null ? "可动用现金" : ""].filter(Boolean).join("、")}。缺失项不按 0 或 0% 显示，资产结构占比因此无法判断。</DataState> : null}
      </div>
      <div className="distribution-group">
        <p>本月支出 · 截至 {current.snapshotDate || current.key}</p>
        {spendRows.map((item) => <DistributionRow key={item.label} {...item} maximum={spendMax} />)}
        {current.flexibleSpend == null ? (
          <p className="distribution-missing">灵活支出待核对：{current.anomalyReason ?? "依据不足，未估算"}</p>
        ) : null}
      </div>
    </article>
  );
}

// LIFE-DESIGN-001-B1A: one-line summary of the distribution
// panel for the detail tab's folded evidence layer (R3a: a
// fold's summary carries the key numbers, never just a title).
// Shares are of |投资| + |存款| + |贷款|; available cash is a
// subset of deposits and is labelled as such. Presentation-only
// derivation from the same live figures the panel renders.
export function distributionSummaryLine(live: Dashboard["live"]): string {
  const investment = Math.abs(live.investment);
  if (live.deposits == null || live.loans == null) return `◑ 部分数据：缺失${[live.deposits == null ? "存款" : "", live.loans == null ? "贷款" : ""].filter(Boolean).join("、")}，占比无法判断（不按 0%）`;
  const deposits = Math.abs(live.deposits);
  const loans = Math.abs(live.loans);
  const total = investment + deposits + loans;
  if (total <= 0) return "暂无可计算的余额";
  const share = (value: number) => percent.format(value / total);
  const cashPart = live.availableCash != null ? ` · 存款中现金 ${share(Math.abs(live.availableCash))}` : "";
  return `投资 ${share(investment)} · 存款 ${share(deposits)}${cashPart} · 贷款 ${share(loans)}`;
}

function TrendCharts({ months }: { months: Month[] }) {
  const anomalyMonths = months.filter((month) => month.flexibleSpendAnomaly);
  // F0.6: months stay in the series even when spend is missing —
  // their spend/surplus points are null, so bars vanish and lines
  // break at the gap instead of connecting across it or plotting a
  // fabricated 0. Net-worth (total) is a balance fact and always
  // plots.
  const data = months.map((month) => ({
    ...month,
    label: monthLabel.format(monthDate(month.key)),
    monthlySurplus: month.totalSpend == null ? null : month.income - month.totalSpend,
  }));
  const surplusValues = data.flatMap((month) => [month.income, month.totalSpend ?? 0, month.monthlySurplus ?? 0]);
  const surplusDomain = [Math.min(0, ...surplusValues), Math.max(0, ...surplusValues)] as [number, number];

  return (
    <div className="chart-stack">
      <Provenance id="trends" currentMissing={[anomalyMonths.length?`异常月 ${anomalyMonths.length} 个`:"", months.some(m=>m.totalSpend==null)?"有月份总支出缺失（断点）":""]} />
      {months.length === 0 ? <DataState kind="empty">走势读取成功，但确实没有月度快照；完成一次成功同步后再查看。</DataState> : months.some((m) => m.totalSpend == null) ? <DataState kind="partial">月度快照已显示；{months.filter((m) => m.totalSpend == null).map((m) => m.key.slice(0, 7)).join("、")} 总支出缺失，这些月份的支出与结余无法判断，图表保留断点、不按 0。</DataState> : null}
      <article className="chart-panel chart-panel--wide">
        <div className="chart-heading"><h3>净值长期分布</h3><span>纵轴：万美元</span></div>
        <div className="chart-frame">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 12, right: 6, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="netWorthFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tickFormatter={(value: number) => (value / 10_000).toFixed(0)} tickLine={false} axisLine={false} width={50} />
              <Tooltip content={<ChartTooltip />} />
              <Area type="monotone" dataKey="total" name="净资产" stroke="var(--accent)" strokeWidth={2.5} fill="url(#netWorthFill)" dot={false} activeDot={{ r: 4 }} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </article>

      <article className="chart-panel">
        <div className="chart-heading"><h3>每月结余</h3><span>收入 − 支出</span></div>
        {/* L2.2: the two bar series differ by pattern as well as colour, and the legend names each shape. */}
        <p className="chart-legend">斜纹柱：月收入 · 实心柱：月支出 · 折线＋圆点：月结余</p>
        <div className="chart-frame chart-frame--small">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 10, right: 4, left: -22, bottom: 0 }}>
              <defs>
                <pattern id="incomeHatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
                  <rect width="6" height="6" fill="var(--chart-muted)" />
                  <rect width="2" height="6" fill="var(--dim)" />
                </pattern>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={22} />
              <YAxis domain={surplusDomain} tickFormatter={(value: number) => (value / 10_000).toFixed(1)} tickLine={false} axisLine={false} width={48} />
              <Tooltip content={<ChartTooltip />} />
              <ReferenceLine y={0} stroke="var(--border-strong)" />
              <Bar dataKey="income" name="月收入" fill="url(#incomeHatch)" radius={[3, 3, 0, 0]} />
              <Bar dataKey="totalSpend" name="月支出" fill="var(--accent-soft-strong)" radius={[3, 3, 0, 0]} />
              <Line type="monotone" dataKey="monthlySurplus" name="月结余" stroke="var(--accent)" strokeWidth={2.5} dot={{ r: 2.5 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </article>

      {anomalyMonths.length > 0 ? (
        <div className="data-anomaly" role="note" aria-label="数据异常月份">
          <strong>数据异常</strong>
          <span>{anomalyMonths.map((month) => monthLabel.format(monthDate(month.key))).join("、")} 仍保留在月度记录中；支出在图表中为断点，不进入 FIRE 年支出。</span>
        </div>
      ) : null}
    </div>
  );
}

// F0.6: the monthly record doubles as the cashflow reconciliation
// entry — it states whether flexible spend was recorded, estimated
// or is still 待核对, and expands to the interval, the formula, the
// open issues and the preserved per-source classification /
// balance-date / verification metadata.
export function flexibleSpendSourceLabel(source: Month["flexibleSpendSource"]): string {
  if (source === "recorded") return "已记录";
  if (source === "estimated") return "估算";
  return "待核对";
}

// F1.6: the monthly investment return is a reconciled figure, not a
// raw balance difference. Its label is text (收益/亏损/持平/待核对),
// never color alone — color-weak readers get the word plus the
// ▲/▼ glyph and the signed amount.
export function investmentReturnLabel(month: Month): string {
  if (month.investmentReturn == null) return "待核对";
  if (month.investmentReturn > 0) return "收益";
  if (month.investmentReturn < 0) return "亏损";
  return "持平";
}

export function contributionSourceLabel(source: Month["contributionSource"]): string {
  if (source === "standard") return "标准字段 investment_contribution";
  if (source === "alias") return "旧 transfer 别名";
  if (source === "conflict") return "标准字段与旧别名冲突，待核对";
  return "未提供";
}

export function cashflowRoleLabel(role: string | null): string {
  if (role === "cash") return "现金";
  if (role === "credit") return "信用卡";
  if (role === "debt") return "债务";
  if (role === "non_cash") return "非现金";
  return "未分类";
}

// F0.6/F1.6 rework: the cash/credit endpoint rows of a month —
// the accounts that take part in the cashflow back-calculation
// and in the available-cash caliber. Shared by the monthly
// record's dual-end reconciliation block.
function cashCreditEntries(month: Month) {
  return (month.entryMeta ?? []).filter(
    (entry) => entry.type === "account" && (entry.cashflowRole === "cash" || entry.cashflowRole === "credit"),
  );
}

function nextDateText(key: string): string {
  const date = new Date(`${key}T00:00:00`);
  if (Number.isNaN(date.getTime())) return key;
  date.setDate(date.getDate() + 1);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// F1.6 period proof (client mirror): a strict real-calendar-date
// check for period bounds shown on the card. An illegal day such
// as 09-00 or 09-31 is rejected outright — the same verdict the
// server gate applies — never compared as text.
export function isRealDateText(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// F0.5 date-coverage fix (PM 2026-10-19): the client mirror of
// the server's strict balance-date rule (normalizeBalanceDate).
// A balanceDate is date EVIDENCE only when it is a YYYY-MM with
// month 01..12 (that month's last day) or a real YYYY-MM-DD
// calendar date. Missing, empty, malformed, an illegal month
// (2025-13 / 2025-14) or an illegal day (2026-02-30) is NOT
// evidence — the same verdict the server gates apply, so the
// ledger's 日期已知 x/y can never be satisfied by a bad value,
// and a bad value shown in a detail row is marked 日期无效.
export function isValidBalanceDateText(value: string | null | undefined): boolean {
  if (value == null || value === "") return false;
  if (/^\d{4}-\d{2}$/.test(value)) {
    const month = Number(value.slice(5, 7));
    return month >= 1 && month <= 12;
  }
  return isRealDateText(value);
}

// F1.6 rework: the effective period of an entry — the generic
// period when present, the Firance-native period filling its
// absence (generic ?? native). One resolver shared by the
// coverage verdict, the card's flow rows and the monthly
// records, so every surface shows and judges the same period.
export function effectivePeriodOf(entry: {
  periodStart: string | null;
  periodEnd: string | null;
  nativePeriodStart?: string | null;
  nativePeriodEnd?: string | null;
}): { start: string | null; end: string | null } {
  return {
    start: entry.periodStart ?? entry.nativePeriodStart ?? null,
    end: entry.periodEnd ?? entry.nativePeriodEnd ?? null,
  };
}

export function effectivePeriodText(entry: {
  periodStart: string | null;
  periodEnd: string | null;
  nativePeriodStart?: string | null;
  nativePeriodEnd?: string | null;
}): string {
  const period = effectivePeriodOf(entry);
  return `${period.start ?? "—"} 至 ${period.end ?? "—"}`;
}

// F1.6 rework: the coverage verdict for one flow entry is judged
// against the interval that entry itself belongs to — (the
// previous snapshot date, its own snapshot date] — never against
// the whole card range. The period shown and judged is the
// EFFECTIVE period: the generic period when present, otherwise
// the Firance-native period. A period reaching outside its
// interval is labelled 跨出本区间 (its amount cannot be
// attributed to the interval), one falling short is 仅覆盖部分,
// one outside entirely is 不在本区间内， and a record without a
// period is 未提供期间. Text is the primary channel — the verdict
// is a sentence, not a color.
export function flowPeriodCoverageLabel(
  entry: { periodStart: string | null; periodEnd: string | null; nativePeriodStart?: string | null; nativePeriodEnd?: string | null },
  startKey: string | null,
  endKey: string | null,
): string {
  const { start, end } = effectivePeriodOf(entry);
  if (!start || !end) return "未提供期间";
  // F1.6 period proof: period material that is not a legal,
  // complete period (illegal calendar dates such as 09-00, or a
  // start after its end) is not proof — the same verdict the
  // server gate reaches, shown as text on the card.
  if (!isRealDateText(start) || !isRealDateText(end) || start > end) return "期间不完整或日期非法，不作证明";
  if (!startKey || !endKey) return "期间已提供，所属区间未定";
  if (end <= startKey || start > endKey) return "不在本区间内";
  const intervalStart = nextDateText(startKey);
  if (start <= startKey || end > endKey) return "跨出本区间，金额无法归属";
  if (start > intervalStart || end < endKey) return "仅覆盖部分";
  return "覆盖本区间";
}

function MonthlyRecords({ months }: { months: Month[] }) {
  const rows = months
    .map((month, index) => ({ month, previous: index > 0 ? months[index - 1] : undefined }))
    .reverse();
  return (
    <div className="month-records">
      <Provenance id="monthly" currentMissing={[months.some(m=>m.integrity!=="complete")?`非完整月 ${months.filter(m=>m.integrity!=="complete").length} 个`:"", months.some(m=>m.flexibleSpend==null)?"有月份灵活支出待核对":""]} />
      {months.length === 0 ? <DataState kind="empty">月度记录读取成功，但确实没有 Firance 月度快照；完成一次成功同步后再查看。</DataState> : null}
      {rows.map(({ month, previous }) => {
        const snapshotDate = month.snapshotDate || month.key;
        const balanceMeta = (month.entryMeta ?? []).filter(
          (entry) => entry.type === "account" || entry.type === "investment",
        );
        return (
          <details className="month-record" key={month.key}>
            <summary aria-label={`${monthLabel.format(monthDate(month.key))}月度记录详情`}>
              <span className="month-record__title">{monthLabel.format(monthDate(month.key))}</span>
              <span className="month-record__meta">截至 {snapshotDate} · {integrityLabel(month.integrity)}</span>
              {month.flexibleSpendAnomaly ? <span className="month-record__flag">数据异常</span> : null}
              <span className="month-record__total">{currency.format(month.total)}</span>
            </summary>
            <div className="month-record__detail">
              <p>所用快照：{snapshotDate}{month.supersededSnapshots > 0 ? `（同月另有 ${month.supersededSnapshots} 份较早快照已被替代）` : "（同月仅此一份快照）"}</p>
              <p>完整性：{integrityLabel(month.integrity)}{month.integrityBasis ? ` · ${month.integrityBasis}` : " · 无完整覆盖依据"}</p>
              <p>指标依据：支出 {month.spendProven ? "有依据" : "未提供"} · 收入 {month.incomeProven ? "有依据" : "未提供"} · 投入 {month.contributionProven ? "有依据" : "未提供"}</p>
              <p>
                灵活支出（{flexibleSpendSourceLabel(month.flexibleSpendSource)}）：
                {month.flexibleSpend == null ? "未提供" : currency.format(month.flexibleSpend)}
                {month.cashflowDifference != null ? ` · 反推差额 ${currency.format(month.cashflowDifference)}` : ""}
              </p>
              {month.cashflowNote ? <p>核对式：{month.cashflowNote}</p> : null}
              {month.flexibleSpendAnomaly ? (
                <p>待核对：{month.anomalyReason ?? "灵活支出未能核实"}（保留在月度记录中，支出图表为断点，不进入 FIRE 计算）</p>
              ) : null}
              {month.flexibleSpendSource !== "recorded" ? (
                <div className="month-record__meta-list">
                  <p>现金流反推双端核对（期初 {previous ? previous.key : "无上期快照"} → 期末 {month.key}）：</p>
                  {previous ? (
                    cashCreditEntries(previous).map((entry, entryIndex) => (
                      <p key={`cf-start-${entry.financeSource}-${entryIndex}`}>
                        期初 · {entry.financeSource} · {cashflowRoleLabel(entry.cashflowRole)} · 余额日期 {entry.balanceDate ?? `未提供（按快照 ${previous.key}）`} · {verificationText(entry.verified)}
                      </p>
                    ))
                  ) : <p>期初：缺少上期快照，无法核对期初端点</p>}
                  {cashCreditEntries(month).map((entry, entryIndex) => (
                    <p key={`cf-end-${entry.financeSource}-${entryIndex}`}>
                      期末 · {entry.financeSource} · {cashflowRoleLabel(entry.cashflowRole)} · 余额日期 {entry.balanceDate ?? `未提供（按快照 ${month.key}）`} · {verificationText(entry.verified)}
                    </p>
                  ))}
                </div>
              ) : null}
              <p>投入（{contributionSourceLabel(month.contributionSource)}）：{month.contributionSource === "missing" ? "未提供" : currency.format(month.contribution)}</p>
              <p>
                投资收益（{investmentReturnLabel(month)}）：
                {month.investmentReturn == null ? "待核对" : `${trendIndicator(month.investmentReturn)} ${signedCurrency(month.investmentReturn)}`}
                {month.investmentReturnReason ? ` · ${month.investmentReturnReason}` : ""}
              </p>
              <p>
                外部净投入：{month.investmentNetFlow == null
                  ? "未提供"
                  : `${currency.format(month.investmentNetFlow)}（现金投入 ${currency.format(month.contribution)} + 非银行直接投入 ${currency.format(month.investmentExternalAdjustment)}；提现为负）`}
              </p>
              <p>收入 {month.incomeProven ? currency.format(month.income) : "未提供"} · 支出 {month.totalSpend == null ? "未提供" : currency.format(month.totalSpend)} · 投入 {month.contributionProven ? currency.format(month.contribution) : "未提供"}</p>
              {balanceMeta.length > 0 ? (
                <div className="month-record__meta-list">
                  {balanceMeta.map((entry) => {
                    // F1.6 rework: the period shown is the EFFECTIVE
                    // period — generic first, the Firance-native
                    // period when the generic one is absent.
                    const period = effectivePeriodOf(entry);
                    return (
                      <p key={`${entry.type}-${entry.financeSource}`}>
                        {entry.financeSource} · {cashflowRoleLabel(entry.cashflowRole)} · 余额日期 {entry.balanceDate ?? "未知"}{entry.balanceDate != null && entry.balanceDate !== "" && !isValidBalanceDateText(entry.balanceDate) ? "（日期无效）" : ""}
                        {entry.status ? ` · 状态 ${entry.status}` : ""}
                        {entry.verified != null ? ` · ${entry.verified ? "已核实" : "未核实"}` : ""}
                        {period.start || period.end ? ` · 期间 ${effectivePeriodText(entry)}${entry.periodStart == null && entry.nativePeriodStart != null ? "（原生期间）" : ""}` : ""}
                      </p>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </details>
        );
      })}
    </div>
  );
}

// F1.6: whole-period investment performance card. The figure is
// 期末全部投资账户余额 − 期初同范围余额 − 整个期间外部净投入
// (cash net transfers in plus non-bank direct investment such as
// RSU / employer contributions; withdrawals negative). It is a
// separate reconciliation from the net-worth balance-difference
// fact card above: that card stays a balance fact and is never
// re-labelled as market return, and holdings detail never
// substitutes for the full investment-account balances here.
function InvestmentPerformanceCard({ data }: { data: Dashboard }) {
  const perf = data.investmentPerformance;
  const reconciled = perf.returnAmount != null;
  const returnLabel = perf.returnAmount == null
    ? "待核对"
    : perf.returnAmount > 0 ? "收益" : perf.returnAmount < 0 ? "亏损" : "持平";
  // F1.6 rework: the expansion reuses the months' preserved
  // entryMeta — endpoint balance rows for the first/last month,
  // then ONE ROW PER REAL INTERVAL (each adjacent snapshot pair):
  // its recorded cash / non-bank amounts, the net flow that
  // interval can actually be reconciled with (— while unproven),
  // and its return or its 待核对 reason. Every flow record is
  // listed under its own interval with its effective period
  // (generic ?? native), its native verification state as text,
  // and a coverage verdict judged against ITS interval only. It
  // is read-only reconciliation display: nothing is written back
  // to the source history and no new source system is introduced.
  const startMonth = data.months.find((month) => month.key === perf.startKey) ?? data.months[0];
  const endMonth = data.months.find((month) => month.key === perf.endKey) ?? data.months.at(-1);
  const startIndex = startMonth ? data.months.indexOf(startMonth) : -1;
  const endIndex = endMonth ? data.months.indexOf(endMonth) : -1;
  const periodMonths = startIndex >= 0 && endIndex >= startIndex
    ? data.months.slice(startIndex, endIndex + 1)
    : data.months;
  const endpointRows = (month: Month | undefined, label: "期初" | "期末") =>
    (month?.entryMeta ?? [])
      .filter((entry) => entry.type === "investment")
      .map((entry, entryIndex) => (
        <p key={`${label}-${entry.financeSource}-${entryIndex}`}>
          {label} · {entry.financeSource} · 投资 · 余额日期 {entry.balanceDate ?? `未提供（按快照 ${month?.key ?? "—"}）`} · {verificationText(entry.verified)}
        </p>
      ));
  const intervalRows = periodMonths.slice(1).map((month, offset) => {
    const previousMonth = periodMonths[offset];
    return (
      <p key={`interval-${month.key}`}>
        区间 {month.key}：{previousMonth ? `${previousMonth.key} → ${month.key} · ` : ""}
        现金投入已记录 {month.contributionSource === "missing" ? "未提供" : currency.format(month.contribution)}
        {" · "}非银行直接投入已记录 {currency.format(month.investmentExternalAdjustment)}
        {" · "}本段可用于核对的净投入 {month.investmentNetFlow == null ? "—" : currency.format(month.investmentNetFlow)}
        {" · "}{month.investmentReturn == null
          ? `待核对：${month.investmentReturnReason ?? "该区间收益待核对"}`
          : `本段收益 ${investmentReturnLabel(month)} ${signedCurrency(month.investmentReturn)}`}
      </p>
    );
  });
  const flowRows = periodMonths.slice(1).flatMap((month, offset) => {
    const previousMonth = periodMonths[offset];
    return (month.entryMeta ?? [])
      .filter((entry) => entry.type === "investment_contribution" || entry.type === "transfer" || entry.type === "investment_external_adjustment")
      .map((entry, entryIndex) => {
        const hasNativePeriod = entry.nativePeriodStart != null || entry.nativePeriodEnd != null;
        return (
          <p key={`flow-${month.key}-${entry.financeSource}-${entryIndex}`}>
            投入 · {entry.financeSource} · {entry.type === "investment_external_adjustment" ? "非银行直接投入" : entry.type === "transfer" ? "旧 transfer 别名" : "现金投入"}
            {" · "}期间 {effectivePeriodText(entry)}
            {entry.periodStart == null && hasNativePeriod ? "（原生期间）" : ""}
            {entry.periodStart != null && hasNativePeriod ? ` · 原生期间 ${entry.nativePeriodStart ?? "—"} 至 ${entry.nativePeriodEnd ?? "—"}` : ""}
            {" · "}{verificationText(entry.verified)}
            {" · "}原生核实状态：{entry.nativeFlowVerified === true ? "已核实" : entry.nativeFlowVerified === false ? "未核实" : "未提供"}
            {" · "}{flowPeriodCoverageLabel(entry, previousMonth?.key ?? null, month.key)}
          </p>
        );
      });
  });
  return (
    <section className="fact-card" aria-label="投资收益核对（整个期间）">
      <Provenance id="investPerf" currentMissing={[perf.returnAmount==null?"全期间收益待核对":"", perf.netFlow==null?"全期间净投入未知":""]} />
      <div className="fact-card__heading">
        <h2>投资收益核对</h2>
        <span>{perf.startKey && perf.endKey ? `${perf.startKey} → ${perf.endKey} · ${reconciled ? "已核对" : "待核对"} · 共 ${perf.monthsCovered} 个区间` : "尚无期间"}</span>
      </div>
      {perf.returnAmount != null ? (
        <div className={`fact-card__value ${valueTone(perf.returnAmount)}`}>
          <strong>{trendIndicator(perf.returnAmount)} {signedCurrency(perf.returnAmount)}</strong>
          <span>{returnLabel}</span>
        </div>
      ) : (
        <div className="fact-card__value neutral">
          <strong className="fact-card__none">—</strong>
          <span>待核对</span>
        </div>
      )}
      <p className="fact-card__note">
        期初投资余额 {perf.startBalance == null ? "未提供" : currency.format(perf.startBalance)}
        {" · "}期末投资余额 {perf.endBalance == null ? "未提供" : currency.format(perf.endBalance)}
        {" · "}整个期间外部净投入 {perf.netFlow == null ? "未知（任一区间未核实时不给整个期间合计，各区间已记录金额见下方明细）" : currency.format(perf.netFlow)}
        （现金净转入 + 非银行直接投入如 RSU、雇主缴款；提现为负）
      </p>
      {perf.reason ? <DataState kind="partial">已记录的双端与区间明细照常显示；待核对：{perf.reason}。整个期间收益因此无法判断，不跨缺口补 0；已成立区间的月度收益仍可在下方「月度记录」中查看。</DataState> : null}
      <details className="fact-card__details">
        <summary aria-label="投资收益期间核对明细">期间核对明细（双端余额与投入期间）</summary>
        <div className="month-record__meta-list">
          {endpointRows(startMonth, "期初")}
          {endpointRows(endMonth, "期末")}
          {intervalRows}
          {flowRows}
        </div>
      </details>
      <p className="fact-card__source">收益只按全部投资账户余额核对：持仓明细不替代账户余额；上方「本次余额差」是净资产（含存贷款）之差，不是投资收益。FIRE 达标进度同样以投资余额为本金，与本卡同一投资账户边界。</p>
    </section>
  );
}

// LIFE-DESIGN-001-B1A: the FIRE years estimate, shared by the
// full panel and the daily view's one-line FIRE summary so the
// two never diverge. Same math as the panel has
// always used: gap covered by the recent contribution pace.
export function fireYearsEstimate(fire: Dashboard["fire"]): number | null {
  if (fire.gap <= 0) return 0;
  return fire.annualContribution > 0 ? Math.ceil(fire.gap / fire.annualContribution) : null;
}

// The daily view's FIRE line (design draft: progress % + gap +
// estimated years, one line, anchor to the full panel).
export function fireSummaryLine(fire: Dashboard["fire"]): string {
  if (fire.completeMonthsUsed === 0) return "◑ 部分数据：FIRE 完整有效月为 0，目标与进度无法判断";
  if (fire.progress == null) return "◑ 部分数据：FIRE 进度字段缺失，进度无法判断（不按 0%）";
  const years = fireYearsEstimate(fire);
  const yearsText = years == null
    ? "当前投入节奏不足以估算达标时间"
    : years === 0
      ? "已达到目标"
      : `预计还需 ${years} 年（线性估算，不含投资回报）`;
  return `FIRE 进度 ${percent.format(Math.max(0, fire.progress))} · 缺口 ${currency.format(fire.gap)} · ${yearsText}`;
}

// F1.3 P1: conservative / neutral editable assumptions for the
// FIRE panel. Both scenarios run the EXACT F1.3 fireYearsEstimate
// expression (gap ÷ assumed annual contribution, ceil to whole
// years) over the stored fire figure — the caliber never changes.
// Each scenario's only input is an editable coefficient on the
// current contribution pace (neutral defaults to 1.00, i.e. the
// panel's own figure; conservative defaults to 0.80). The assumed
// annual pace is rounded to cents before the estimate so an exact
// division boundary cannot flip on floating-point dust. Inputs are
// pure UI state in the component; nothing is saved, no schema, no
// new data source. The panel outputs years / target dates and the
// assumption numbers only — never advice.
export type FireAssumptionKey = "neutral" | "conservative";

export interface FireAssumptionScenario {
  key: FireAssumptionKey;
  label: string;
  coefficient: number | null;
  assumedAnnual: number | null;
  years: number | null;
  blockedReason: string | null;
}

export function fireAssumptionDefault(key: FireAssumptionKey): number {
  return key === "conservative" ? 0.8 : 1;
}

export function fireAssumptionLabel(key: FireAssumptionKey): string {
  return key === "conservative" ? "保守假设" : "中性假设";
}

export function fireAssumptionScenarios(
  fire: Dashboard["fire"],
  coefficients: Record<FireAssumptionKey, number | null>,
): Array<FireAssumptionScenario> {
  const order: Array<FireAssumptionKey> = ["neutral", "conservative"];
  return order.map((key) => {
    const coefficient = coefficients[key];
    let assumedAnnual: number | null = null;
    let years: number | null = null;
    let blockedReason: string | null = null;
    if (coefficient == null) {
      blockedReason = "假设系数未填写";
    } else if (fire.completeMonthsUsed === 0) {
      blockedReason = "完整月份不足，暂不估算";
    } else {
      // Input rounding (to cents), not a caliber change: the
      // estimate below is the verbatim F1.3 expression.
      assumedAnnual = Math.round(fire.annualContribution * coefficient * 100) / 100;
      years = fireYearsEstimate({ ...fire, annualContribution: assumedAnnual });
      if (years == null) blockedReason = "按该假设的投入节奏不足以估算达标时间";
    }
    return { key, label: fireAssumptionLabel(key), coefficient, assumedAnnual, years, blockedReason };
  });
}

// F3.4 目标情景试算 (What-if): pure scenario math for the FIRE
// tab's what-if panel. The owner edits five inputs on the page
// （月支出 / 月投入 / 应急金目标 / FIRE 目标 / 购房首付目标）;
// the estimates below compare the CURRENT values (the panel's
// existing calibers) against the adjusted ones. Inputs are UI
// state only — nothing here reads or writes storage, calls an
// action, or persists anything. Calibers are NOT new formulas:
// - emergency coverage months = available cash ÷ monthly spend
//   (the F1.1 definition: only cash-classified balances enter
//   the numerator); a target shortfall fills linearly at the
//   monthly contribution pace.
// - FIRE years use the exact F1.3 fireYearsEstimate expression
//   (ceil of gap ÷ annual contribution; annual = monthly × 12),
//   a linear estimate with no investment return; the panel
//   keeps the 「线性估算，不含投资回报」 label next to it.
// - down payment: target ÷ monthly contribution, linear from
//   zero (the dashboard has no separate saved-for-down-payment
//   caliber, so no existing balance is credited).
// The three goals are estimated independently — the same
// monthly contribution is not allocated between them — and
// the panel prints that assumption next to the results. It
// outputs dates / month counts and their assumptions only.
export interface WhatIfInputs {
  monthlySpend: number | null;
  monthlyContribution: number | null;
  emergencyTarget: number | null;
  fireTarget: number | null;
  downPaymentTarget: number | null;
}

export interface WhatIfFacts {
  availableCash: number | null;
  firePrincipal: number;
}

export interface WhatIfGoalEstimate {
  months: number | null;
  reached: boolean;
  blockedReason: string | null;
}

export interface WhatIfEstimates {
  emergency: WhatIfGoalEstimate & { coverageMonths: number | null };
  fire: WhatIfGoalEstimate & { years: number | null };
  downPayment: WhatIfGoalEstimate;
}

// Months to cover a shortfall at a fixed monthly pace, linear,
// no return: ceil(shortfall ÷ pace). A non-positive shortfall
// is already covered (0); a non-positive or unknown pace can
// never cover a positive shortfall (null, never a fabricated
// figure).
export function whatIfMonthsForShortfall(shortfall: number, monthlyContribution: number | null): number | null {
  if (shortfall <= 0) return 0;
  if (monthlyContribution == null || monthlyContribution <= 0) return null;
  return Math.ceil(shortfall / monthlyContribution);
}

export function whatIfEstimates(facts: WhatIfFacts, inputs: WhatIfInputs): WhatIfEstimates {
  const coverageMonths: number | null = facts.availableCash != null && inputs.monthlySpend != null && inputs.monthlySpend > 0
    ? Math.max(0, facts.availableCash) / inputs.monthlySpend
    : null;
  let emergencyMonths: number | null = null;
  let emergencyReached = false;
  let emergencyBlocked: string | null = null;
  if (inputs.emergencyTarget == null || inputs.emergencyTarget <= 0) {
    emergencyBlocked = "未设定应急金目标金额";
  } else if (facts.availableCash == null) {
    emergencyBlocked = "可动用现金未提供（F1.1 口径）";
  } else {
    emergencyMonths = whatIfMonthsForShortfall(inputs.emergencyTarget - facts.availableCash, inputs.monthlyContribution);
    emergencyReached = emergencyMonths === 0;
    if (emergencyMonths == null) emergencyBlocked = "月投入为 0 或未填，缺口无法按月补足推算";
  }
  let fireYears: number | null = null;
  let fireBlocked: string | null = null;
  if (inputs.fireTarget == null || inputs.fireTarget <= 0) {
    fireBlocked = "未设定 FIRE 目标金额";
  } else {
    const gap = inputs.fireTarget - Math.max(0, facts.firePrincipal);
    // F1.3 caliber, verbatim expression from fireYearsEstimate:
    // gap covered by the contribution pace, ceil to whole years.
    fireYears = gap <= 0 ? 0 : inputs.monthlyContribution == null || inputs.monthlyContribution <= 0
      ? null
      : Math.ceil(gap / (inputs.monthlyContribution * 12));
    if (fireYears == null) fireBlocked = "月投入为 0 或未填，无法按投入节奏推算";
  }
  let downPaymentMonths: number | null = null;
  let downPaymentBlocked: string | null = null;
  if (inputs.downPaymentTarget == null || inputs.downPaymentTarget <= 0) {
    downPaymentBlocked = "未设定购房首付目标金额";
  } else {
    downPaymentMonths = whatIfMonthsForShortfall(inputs.downPaymentTarget, inputs.monthlyContribution);
    if (downPaymentMonths == null) downPaymentBlocked = "月投入为 0 或未填，无法按月积累推算";
  }
  return {
    emergency: { months: emergencyMonths, reached: emergencyReached, blockedReason: emergencyBlocked, coverageMonths },
    fire: { months: fireYears == null ? null : fireYears * 12, years: fireYears, reached: fireYears === 0, blockedReason: fireBlocked },
    downPayment: { months: downPaymentMonths, reached: downPaymentMonths === 0, blockedReason: downPaymentBlocked },
  };
}

// The projected calendar month for an estimate, counted from
// the current month. Reached reads 已达标； unestimable reads
// 无法估算 — a missing figure is never dressed up as a date.
export function whatIfDateLabel(now: Date, estimate: WhatIfGoalEstimate): string {
  if (estimate.reached) return "已达标";
  if (estimate.months == null) return "无法估算";
  const date = new Date(now.getFullYear(), now.getMonth() + estimate.months, 1);
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

// Change between the current-value and adjusted estimates.
// Meaning rides on glyph + direction word + month count,
// never on colour alone (the user is color-weak): ▲ 提前 /
// ▼ 延后 / ● 无变化 / — 无法比较.
export function whatIfDeltaLabel(baselineMonths: number | null, scenarioMonths: number | null): string {
  if (baselineMonths == null || scenarioMonths == null) return "— 无法比较（至少一组无法估算）";
  const diff = scenarioMonths - baselineMonths;
  if (diff < 0) return `▲ 提前 ${-diff} 个月`;
  if (diff > 0) return `▼ 延后 ${diff} 个月`;
  return "● 无变化（相差 0 个月）";
}

// One what-if input field: blank, non-numeric or negative text
// is "not set" (null) — never silently coerced to 0, so an
// emptied field blocks its estimates honestly instead of
// fabricating a reached / zero-month result.
export function parseWhatIfInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, "");
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

type WhatIfFieldKey = "monthlySpend" | "monthlyContribution" | "emergencyTarget" | "fireTarget" | "downPaymentTarget";

const WHATIF_FIELDS: Array<{ key: WhatIfFieldKey; label: string }> = [
  { key: "monthlySpend", label: "月支出（元/月）" },
  { key: "monthlyContribution", label: "月投入（元/月）" },
  { key: "emergencyTarget", label: "应急金目标金额（元）" },
  { key: "fireTarget", label: "FIRE 目标金额（元）" },
  { key: "downPaymentTarget", label: "购房首付目标金额（元）" },
];

function whatIfFieldText(value: number | null): string {
  return value == null ? "" : String(Math.round(value));
}

function WhatIfGoalBlock({ title, baseline, scenario, now, baselineExtra, scenarioExtra, assumption }: {
  title: string;
  baseline: WhatIfGoalEstimate;
  scenario: WhatIfGoalEstimate;
  now: Date;
  baselineExtra?: string | null;
  scenarioExtra?: string | null;
  assumption: string;
}) {
  const monthsText = (estimate: WhatIfGoalEstimate): string => estimate.reached
    ? "当前已达到该目标金额（还差 0 个月）"
    : estimate.months == null
      ? `无法估算：${estimate.blockedReason ?? "输入不足"}`
      : `还差 ${estimate.months} 个月`;
  return (
    <div className="whatif-goal">
      <h4>{title}</h4>
      <div className="whatif-rows">
        <p>
          <span>当前值</span>
          <strong>{whatIfDateLabel(now, baseline)}</strong>
          <em>{monthsText(baseline)}{baselineExtra ? ` · ${baselineExtra}` : ""}</em>
        </p>
        <p>
          <span>调整后</span>
          <strong>{whatIfDateLabel(now, scenario)}</strong>
          <em>{monthsText(scenario)}{scenarioExtra ? ` · ${scenarioExtra}` : ""}</em>
        </p>
        <p className="whatif-delta">
          <span>变化</span>
          <strong>{whatIfDeltaLabel(baseline.months, scenario.months)}</strong>
        </p>
      </div>
      <p className="whatif-assumption">假设：{assumption}</p>
    </div>
  );
}

// F3.4: the what-if panel at the foot of the FIRE tab. All
// state is mount-time component state (edited field text);
// untouched fields fall back to the exact current values, so
// an unedited panel shows ● 无变化 for every goal.
function WhatIfPanel({ data, spendBasis }: { data: Dashboard; spendBasis: ReturnType<typeof completeSpendBasis> }) {
  const baselineInputs: WhatIfInputs = {
    monthlySpend: spendBasis.averageMonthlySpend,
    monthlyContribution: data.fire.annualContribution / 12,
    emergencyTarget: spendBasis.averageMonthlySpend != null ? spendBasis.averageMonthlySpend * 6 : null,
    fireTarget: data.fire.target > 0 ? data.fire.target : null,
    downPaymentTarget: null,
  };
  const [edited, setEdited] = useState<Partial<Record<WhatIfFieldKey, string>>>({});
  const facts: WhatIfFacts = { availableCash: data.live.availableCash, firePrincipal: data.live.investment };
  const scenarioInputs: WhatIfInputs = {
    monthlySpend: edited.monthlySpend != null ? parseWhatIfInput(edited.monthlySpend) : baselineInputs.monthlySpend,
    monthlyContribution: edited.monthlyContribution != null ? parseWhatIfInput(edited.monthlyContribution) : baselineInputs.monthlyContribution,
    emergencyTarget: edited.emergencyTarget != null ? parseWhatIfInput(edited.emergencyTarget) : baselineInputs.emergencyTarget,
    fireTarget: edited.fireTarget != null ? parseWhatIfInput(edited.fireTarget) : baselineInputs.fireTarget,
    downPaymentTarget: edited.downPaymentTarget != null ? parseWhatIfInput(edited.downPaymentTarget) : baselineInputs.downPaymentTarget,
  };
  const baseline = whatIfEstimates(facts, baselineInputs);
  const scenario = whatIfEstimates(facts, scenarioInputs);
  // The FIRE baseline row is the panel's own F1.3 figure
  // (fireYearsEstimate over the stored gap / annual pace), so
  // the 当前值 group can never drift from the panel above it.
  const baselineFireYears = fireYearsEstimate(data.fire);
  const baselineFire: WhatIfEstimates["fire"] = {
    months: baselineFireYears == null ? null : baselineFireYears * 12,
    years: baselineFireYears,
    reached: baselineFireYears === 0,
    blockedReason: baselineFireYears == null ? "当前投入节奏不足以估算达标时间" : null,
  };
  const now = new Date();
  const coverageText = (estimate: WhatIfEstimates["emergency"]): string | null => estimate.coverageMonths == null
    ? "覆盖月数无法计算"
    : `覆盖月数 ${number.format(estimate.coverageMonths)} 个月`;
  const fireYearsText = (years: number | null): string | null => years == null ? null : years === 0 ? "已达到目标" : `约 ${years} 年（向上取整到整年）`;
  const emergencyAssumption = `可动用现金 ${facts.availableCash == null ? "未提供" : currency.format(facts.availableCash)}（F1.1 口径：仅现金类账户余额）保持不变；覆盖月数 = 可动用现金 ÷ 月支出，当前值一组的月支出为近 3 个有效完整月平均支出${spendBasis.usedMonthKeys.length > 0 ? `（所用月份 ${spendBasis.usedMonthKeys.join("、")}）` : ""}；目标缺口按月投入逐月线性补足，不含投资回报。`;
  const fireAssumption = "线性估算，不含投资回报；与 F1.3 口径一致（同上方面板的 fireYearsEstimate：缺口按年投入 = 月投入 × 12 线性补足、向上取整到整年，达标日期按年数 × 12 个月折算）；本金为当前投资账户余额（与 FIRE 进度同一口径），不随输入变化。";
  const downPaymentAssumption = "按目标金额与月投入线性推算：从 0 起按月积累，不含投资回报；本看板没有首付已积累金额的独立口径，故不计现有存款与投资余额。";
  return (
    <section className="whatif" aria-label="目标情景试算">
      <Provenance id="whatif" currentMissing={[facts.availableCash==null?"可动用现金缺失":"", spendBasis.missingMonths?`有效完整月缺 ${spendBasis.missingMonths} 个`:""]} />
      <h3>目标情景试算（What-if）</h3>
      <p className="whatif-note">
        手动调整下方输入，比较三个目标的预计达标日期（当前值 vs 调整后）。输入只在本页试算，不保存、不写入任何数据；
        三个目标各自独立试算，同一笔月投入未在目标之间分配。预填值：月支出为近 3 个有效完整月平均支出、应急金目标为其 6 倍、
        月投入为年投入 ÷ 12、FIRE 目标为上方面板的现有目标——均为可改的试算起点。
      </p>
      <div className="whatif-inputs">
        {WHATIF_FIELDS.map((field) => (
          <label className="whatif-field" key={field.key}>
            <span>{field.label}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              value={edited[field.key] ?? whatIfFieldText(baselineInputs[field.key])}
              onChange={(event) => setEdited((prev) => ({ ...prev, [field.key]: event.target.value }))}
            />
          </label>
        ))}
      </div>
      <button type="button" className="whatif-reset" onClick={() => setEdited({})}>恢复当前值</button>
      <div className="whatif-goals">
        <WhatIfGoalBlock
          title="应急金达标"
          baseline={baseline.emergency}
          scenario={scenario.emergency}
          now={now}
          baselineExtra={coverageText(baseline.emergency)}
          scenarioExtra={coverageText(scenario.emergency)}
          assumption={emergencyAssumption}
        />
        <WhatIfGoalBlock
          title="FIRE 达标"
          baseline={baselineFire}
          scenario={scenario.fire}
          now={now}
          baselineExtra={fireYearsText(baselineFire.years)}
          scenarioExtra={fireYearsText(scenario.fire.years)}
          assumption={fireAssumption}
        />
        <WhatIfGoalBlock
          title="购房首付达标"
          baseline={baseline.downPayment}
          scenario={scenario.downPayment}
          now={now}
          assumption={downPaymentAssumption}
        />
      </div>
    </section>
  );
}

// F1.3 P1: the conservative / neutral assumption panel in the
// FIRE tab, mounted directly under FireProgress. Two editable
// coefficients (neutral 1.00 / conservative 0.80 defaults) scale
// the current contribution pace; each scenario re-runs the exact
// F1.3 fireYearsEstimate expression. Pure useState, no save, no
// action, no schema. Years and dates only — no advice wording.
function FireAssumptionsPanel({ data }: { data: Dashboard }) {
  const [edited, setEdited] = useState<Partial<Record<FireAssumptionKey, string>>>({});
  const coefficients: Record<FireAssumptionKey, number | null> = {
    neutral: edited.neutral != null ? parseWhatIfInput(edited.neutral) : fireAssumptionDefault("neutral"),
    conservative: edited.conservative != null ? parseWhatIfInput(edited.conservative) : fireAssumptionDefault("conservative"),
  };
  const scenarios = fireAssumptionScenarios(data.fire, coefficients);
  const now = new Date();
  const assumptionLine = `年投入假设 = 当前年投入（${currency.format(data.fire.annualContribution)}）× 系数；缺口按 F1.3 口径（缺口 ÷ 年投入，向上取整到整年）线性补足；线性估算，不含投资回报；系数清空或投入为 0 时不编造年限。`;
  return (
    <section className="whatif" aria-label="FIRE 假设情景">
      <Provenance id="fireAssumptions" currentMissing={[data.fire.completeMonthsUsed===0?"完整有效月为 0":""]} />
      <h3>FIRE 假设情景（保守 / 中性）</h3>
      <p className="whatif-note">
        在当前投入节奏上试算两种假设：中性假设按当前节奏（系数 1.00，可改），保守假设按其折减（系数 0.80，可改）。
        输入只在本页试算，不保存、不写入任何数据；清空输入则该组诚实显示未填写，不编造数字。
      </p>
      <div className="whatif-inputs">
        {(["neutral", "conservative"] as Array<FireAssumptionKey>).map((key) => (
          <label className="whatif-field" key={key}>
            <span>{fireAssumptionLabel(key)}系数</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.05"
              value={edited[key] ?? String(fireAssumptionDefault(key))}
              onChange={(event) => setEdited((prev) => ({ ...prev, [key]: event.target.value }))}
            />
          </label>
        ))}
      </div>
      <button type="button" className="whatif-reset" onClick={() => setEdited({})}>恢复默认系数</button>
      <div className="whatif-goals">
        {scenarios.map((scenario) => {
          const estimate: WhatIfGoalEstimate = {
            months: scenario.years == null ? null : scenario.years * 12,
            reached: scenario.years === 0,
            blockedReason: scenario.blockedReason,
          };
          const yearsText = scenario.years == null
            ? "无法估算"
            : scenario.years === 0
              ? "已达到目标"
              : `约 ${scenario.years} 年`;
          return (
            <div className="whatif-goal" key={scenario.key}>
              <h4>{scenario.label}（系数 {scenario.coefficient == null ? "未填写" : number.format(scenario.coefficient)}）</h4>
              <div className="whatif-rows">
                <p>
                  <span>预计年限</span>
                  <strong>{yearsText}</strong>
                  <em>向上取整到整年 · 线性估算，不含投资回报</em>
                </p>
                <p>
                  <span>预计达标</span>
                  <strong>{whatIfDateLabel(now, estimate)}</strong>
                  <em>按年数 × 12 个月折算</em>
                </p>
                <p>
                  <span>假设年投入</span>
                  <strong>{scenario.assumedAnnual == null ? "—" : currency.format(scenario.assumedAnnual)}</strong>
                  <em>{scenario.coefficient == null ? "系数未填写" : `当前年投入 × ${number.format(scenario.coefficient)}`}</em>
                </p>
                {scenario.blockedReason != null ? (
                  <p>
                    <span>说明</span>
                    <strong>—</strong>
                    <em>{scenario.blockedReason}</em>
                  </p>
                ) : null}
              </div>
              <p className="whatif-assumption">假设：{assumptionLine}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function FireProgress({ data }: { data: Dashboard }) {
  const rawProgress = data.fire.progress == null ? Number.NaN : Math.max(0, data.fire.progress); // null is gated below, never rendered as 0%
  const ringProgress = Math.min(rawProgress, 1);
  const circumference = 2 * Math.PI * 46;
  const offset = circumference * (1 - ringProgress);
  const years = fireYearsEstimate(data.fire);
  const history = data.months
    .map((month, index) => {
      const prior = data.months.slice(Math.max(0, index - 12), index)
        .filter((item) => item.integrity === "complete" && !item.flexibleSpendAnomaly);
      const monthlySpend = prior.length > 0 && prior.every((item) => item.totalSpend != null) ? prior.reduce((sum, item) => sum + (item.totalSpend ?? 0), 0) / prior.length : 0;
      const target = monthlySpend > 0 ? monthlySpend * 12 * 25 : 0;
      return {
        label: monthLabel.format(monthDate(month.key)),
        // F1.6 rework: the trajectory uses the same principal as
        // the headline progress — the month's investment-account
        // balance (month.investment), never its net worth
        // (month.total), so deposits / HSA / liabilities cannot
        // move a trajectory point.
        progress: target > 0 && !month.flexibleSpendAnomaly ? (month.investment / target) * 100 : null,
      };
    })
    .filter((item) => item.progress != null);

  if (data.fire.completeMonthsUsed === 0) {
    return (
      <div className="fire-layout">
        <DataState kind="partial">月度事实已保留在「月度记录」；缺失完整且有效的月份，FIRE 目标、进度与年限因此无法判断。形成完整月份后，这里会按近 12 个完整有效月自动计算，不以不完整月份推算或按 0% 显示。</DataState>
        <div className="fire-history">
          <div className="chart-heading"><h3>FIRE% 历史轨迹</h3><span>观察斜率</span></div>
          <div className="fire-history__chart"><DataState kind="partial">可用于轨迹的完整月份点不足（缺总支出的月份不按 0 计入），斜率无法判断；形成更多完整月份后再查看。</DataState></div>
        </div>
      </div>
    );
  }

  if (data.fire.progress == null) {
    return <DataState kind="partial">FIRE 已有 {data.fire.completeMonthsUsed} 个完整有效月，但进度字段缺失；进度环无法判断，不按 0% 显示。目标 {currency.format(data.fire.target)} 与缺口 {currency.format(data.fire.gap)} 仍为已记录值。</DataState>;
  }
  return (
    <div className="fire-layout">
      <div className="fire-overview">
        <div className="fire-ring" role="img" aria-label={`FIRE 进度 ${percent.format(rawProgress)}`}>
          <svg viewBox="0 0 112 112" aria-hidden="true">
            <circle className="fire-ring__track" cx="56" cy="56" r="46" />
            <circle className="fire-ring__value" cx="56" cy="56" r="46" strokeDasharray={circumference} strokeDashoffset={offset} />
          </svg>
          <div><strong>{percent.format(rawProgress)}</strong><span>已完成</span></div>
        </div>
        <div className="fire-copy">
          <span>目标资产</span>
          <strong>{currency.format(data.fire.target)}</strong>
          <p className="fire-gap">缺口 {currency.format(data.fire.gap)}</p>
          <p className="fire-years">{years == null ? "当前投入节奏不足以估算达标时间" : years === 0 ? "已达到目标" : `距目标还差 ${years} 年`}</p>
          {years != null && years > 0 ? <small>线性估算，不含投资回报；按近 {data.fire.completeMonthsUsed} 个完整有效月的投入节奏估算</small> : null}
        </div>
      </div>

      <div className="fire-history">
        <div className="chart-heading"><h3>FIRE% 历史轨迹</h3><span>观察斜率</span></div>
        <div className="fire-history__chart">
          {history.length > 1 ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={history} margin={{ top: 8, right: 8, left: -28, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tickFormatter={(value: number) => `${value.toFixed(0)}%`} tickLine={false} axisLine={false} width={48} />
                <Tooltip formatter={(value: number) => [`${value.toFixed(1)}%`, "FIRE 进度"]} />
                <Line type="monotone" dataKey="progress" stroke="var(--accent)" strokeWidth={2.5} dot={false} activeDot={{ r: 4 }} />
              </LineChart>
            </ResponsiveContainer>
          ) : <DataState kind="partial">可用于轨迹的完整月份点不足（缺总支出的月份不按 0 计入），斜率无法判断；形成更多完整月份后再查看。</DataState>}
        </div>
      </div>

      <div className="fire-stats">
        <div><span>年投入</span><strong>{currency.format(data.fire.annualContribution)}</strong></div>
        <div><span>年支出</span><strong>{currency.format(data.fire.annualSpend)}</strong></div>
      </div>
      <p className="fire-rule">月支出每降 $1k，FI 目标减少约 $300k</p>
    </div>
  );
}

const sourceInstitutionRules: Array<[RegExp, string]> = [
  [/^fidelity/i, "Fidelity"],
  [/^robinhood/i, "Robinhood"],
  [/^wells[ _-]?fargo/i, "Wells Fargo"],
  [/^schwab/i, "Charles Schwab"],
  [/^chase/i, "Chase"],
  [/^titan/i, "Titan"],
  [/^wealthfront/i, "Wealthfront"],
  [/^citi/i, "Citi"],
  [/^usbank/i, "U.S. Bank"],
  [/^bonds/i, "Bonds"],
];

function institutionName(account: Account): string {
  if (account.institution) return account.institution;
  return sourceInstitutionRules.find(([pattern]) => pattern.test(account.source))?.[1] ?? "其他账户";
}

function accountTypeLabel(type: Account["type"]): string {
  if (type === "investment") return "投资";
  if (type === "account") return "存贷款";
  if (type === "income") return "收入";
  if (type === "fixed_spend") return "固定支出";
  if (type === "investment_contribution") return "投资投入";
  if (type === "flexible_spend") return "灵活支出实录";
  if (type === "cashflow_adjustment") return "现金流调整";
  if (type === "investment_external_adjustment") return "投资外部投入";
  return "历史转入";
}

// LIFE-DESIGN-001-B1A: the three former total-assets cards —
// the 本次余额差 fact card, the live-net-worth hero and the
// F-ARCH card — merge into ONE conclusion card at the top of
// the overview tab. OVERVIEW-TRIM-001 (owner feedback
// 2026-10-25 00:10 PT): the overview keeps only numbers,
// short labels, status symbols and ONE conclusion sentence —
// every caliber / coverage / source paragraph that used to
// sit on this card now lives, wording preserved, in the
// detail tab's 「口径与来源说明」 fold (ConclusionCaliberDetail).
// What stays here: the headline figure (the F-ARCH total when
// a stored figure exists, the live net worth otherwise), the
// one-line conclusion (the snapshot delta, carrying its
// 旧同步口径 short label when the headline is the arch
// figure — the delta's percent denominator stays the OLD
// live.netWorth and is never read as the headline's own
// change), the amounts/dates coverage counts + Plaid pull
// time as one short numeric freshness line, the partial /
// stale status lines in short form, and the archived monthly
// snapshot compare line (numbers only). Presentation only —
// no formula changed.

// The card's single conclusion sentence. The glyph, signed
// amount, percent and direction word all ride on text /
// numbers / symbols, never on colour alone.
export function conclusionOneLiner(delta: number | null, view: WeeklyDeltaView, hasArch: boolean, previousSnapshotAsOf: string | null | undefined): string {
  if (!view.comparable || delta == null || view.direction == null) return "暂无可比快照";
  const caliber = hasArch ? "旧同步口径 · " : "";
  const pct = view.percent != null ? `（${view.percent > 0 ? "+" : ""}${percent.format(view.percent)}）` : "";
  // F-COMPARE-001: name the previous snapshot's date when the
  // payload retained it; pre-fix payloads keep 日期未留存.
  return `结论：${caliber}较上次成功快照${previousSnapshotText(previousSnapshotAsOf)}${view.direction} ${trendIndicator(delta)} ${signedCurrency(delta)}${pct}`;
}

function TotalAssetsConclusionCard({ data, refreshFailed }: { data: Dashboard; refreshFailed: boolean }) {
  const arch = data.archNetWorth;
  const delta = data.live.weeklyDelta;
  const view = weeklyDeltaView(delta, data.live.netWorth);
  const current = data.months.at(-1);
  const previous = data.months.at(-2);
  const monthDelta = current && previous ? current.total - previous.total : null;
  const pulled = arch ? new Date(arch.pulledAt) : null;
  const pulledText = !arch || !pulled
    ? ""
    : Number.isNaN(pulled.getTime())
      ? arch.pulledAt
      : `${dateLabel.format(pulled)} ${pulled.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  return (
    <section className="fact-card conclusion-card" aria-label={arch ? "总资产 · 新架构（F-ARCH-001）" : "总资产"}>
      <Provenance id="conclusion" currentMissing={[!arch?"新架构 arch 缺失，显示旧同步口径":"", arch?.partial?"arch 有账户缺失（部分合计）":"", delta==null?"无可比上次快照":""]} />
      <p className="eyebrow">{arch ? "总资产 · 新架构（F-ARCH-001）" : "总资产 · 同步读取净资产"}</p>
      <div className="conclusion-card__value">
        <strong>{currency.format(arch ? arch.total : data.live.netWorth)}</strong>
      </div>
      <p className={`conclusion-card__conclusion ${valueTone(delta)}`}>{conclusionOneLiner(delta, view, arch != null, data.previousSnapshotAsOf)}</p>
      {arch ? (
        <p className="fact-card__note">金额已计入 {arch.amountIncluded}/{arch.amountTotal} 个账户 · 有效余额日期 {arch.validDateCount}/{arch.dateTotal} 个账户 · Plaid 层拉取于 {pulledText}</p>
      ) : null}
      {!arch ? <DataState kind="partial">旧同步净资产照常显示；新架构总资产未取得（响应未记录是尚未写入、旧数据层不可用还是已存行不可解析），新架构总额与逐户覆盖无法判断，不冒充还没有数据。</DataState> : arch.partial ? <DataState kind="partial">已计入 {arch.amountIncluded}/{arch.amountTotal} 个账户；缺失：{arch.rows.filter((row) => row.coverage === "missing").map((row) => archDisplayLabel(row.id)).join("、") || "服务端未列名"}。主数字为部分合计，完整总额无法判断。</DataState> : null}
      {refreshFailed ? <p className="fact-card__stale">▲ 本次未更新 · 显示上次成功数据</p> : null}
      {current ? (
        <div className="snapshot-compare">
          <span>月度快照 · {data.sourceMonth}（存档口径）</span>
          <strong>{currency.format(current.total)}</strong>
          <small className={valueTone(monthDelta)}>{monthDelta == null ? "暂无可比快照" : `${trendIndicator(monthDelta)} ${signedCurrency(monthDelta)} 环比`}</small>
        </div>
      ) : null}
    </section>
  );
}

// OVERVIEW-TRIM-001: the detail tab's home for every caliber /
// coverage / source paragraph the overview card no longer
// carries flat. Wording is the pre-trim wording verbatim —
// only the location pointers that named the old layout were
// adjusted （「明细」页签 → 本页签/下方） — plus the metric
// caliber notes （储蓄率 / 应急金覆盖 / 投资 / 贷款 /
// 可动用现金） that used to sit under the overview metrics.
function ConclusionCaliberDetail({ data, savingsRateNote, emergencyNote }: { data: Dashboard; savingsRateNote: string; emergencyNote: string }) {
  const arch = data.archNetWorth;
  const delta = data.live.weeklyDelta;
  const view = weeklyDeltaView(delta, data.live.netWorth);
  const asOfDate = new Date(data.asOf);
  const asOfText = Number.isNaN(asOfDate.getTime()) ? "未提供" : dateLabel.format(asOfDate);
  const pulled = arch ? new Date(arch.pulledAt) : null;
  const pulledText = !arch || !pulled
    ? ""
    : Number.isNaN(pulled.getTime())
      ? arch.pulledAt
      : `${dateLabel.format(pulled)} ${pulled.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  const plaidHasRows = arch?.rows.some((row) => row.coverage === "plaid") ?? false;
  const snapshotHasRows = arch?.rows.some((row) => row.coverage === "snapshot") ?? false;
  return (
    <section className="section-block" aria-label="总资产口径与来源说明">
      <Provenance id="caliber" currentMissing={[!arch?"arch 缺失":""]} />
      <SectionTitle title="口径与来源说明" meta="结论卡与指标口径原文" />
      {arch ? <p className="fact-card__note">主数字口径：混合余额日期的最近已知净值（新架构 F-ARCH-001）</p> : null}
      <p className="fact-card__note">
        {view.comparable
          ? arch
            ? `旧同步口径 · 较上次成功快照${previousSnapshotText(data.previousSnapshotAsOf)}：旧同步净资产与上次成功快照之差，分母同为旧同步净资产；不是上方新架构主数字的变化，两者不要互相推导。两次快照的间隔不固定，不代表固定时间间隔。`
            : `较上次成功快照${previousSnapshotText(data.previousSnapshotAsOf)}：与上次成功快照的净资产之差；两次快照的间隔不固定，不代表固定时间间隔。`
          : arch
            ? "旧同步口径：首次同步、或上次快照不可用时没有可比对象；下一次成功同步后生成对比。"
            : "首次同步、或上次快照不可用时没有可比对象；下一次成功同步后生成对比。"}
      </p>
      {arch?.partial ? (
        <p className="fact-card__note">有账户缺失，总额为部分合计，缺失项见下方「总资产账户明细」。</p>
      ) : null}
      {arch ? (
        <>
          <p className="fact-card__note">Plaid 层拉取于 {pulledText}</p>
          <p className="fact-card__note">{archCoverageLine(arch)}</p>
          <p className="fact-card__note">
            ● Plaid 同步层：{archLayerLine(arch.plaidRange, plaidHasRows)}
          </p>
          <p className="fact-card__note">
            ● 快照层（Firance 月度快照沿用）：
            {arch.snapshotRange
              ? `${archLayerLine(arch.snapshotRange, snapshotHasRows)}，逐户日期见下方「总资产账户明细」`
              : archLayerLine(arch.snapshotRange, snapshotHasRows)}
          </p>
        </>
      ) : null}
      <p className="fact-card__note">储蓄率口径：{savingsRateNote}</p>
      <p className="fact-card__note">应急金覆盖口径：{emergencyNote}</p>
      <p className="fact-card__note">投资口径：已融合实时余额；贷款口径：按未偿余额显示；可动用现金口径：仅现金类账户，不含 HSA/债券/退休/信用卡/贷款，账户范围与本页试算见上方「可动用现金账户范围」。</p>
      <p className="fact-card__source">数据日期 {asOfText} · 月度快照 {data.sourceMonth} · 余额来源：{balanceSourceSummary(data.accounts)}</p>
      {arch ? <p className="fact-card__source">旧同步口径净资产 {currency.format(data.live.netWorth)}（旧同步口径变化量的基准，逐项见下方「总资产账户明细」）；旧月度快照保留在本页签「月度记录」作对账存档。</p> : null}
    </section>
  );
}

// F1.1: the available-cash scope panel. Every balance account of
// the latest snapshot is listed with its classification (text, not
// color alone): only 现金 rows can enter the emergency numerator;
// HSA / bonds / retirement （非现金）, credit cards and loans are
// shown as 不计入 with their original balances untouched. The owner
// may uncheck cash accounts to trial a narrower scope — the trial
// is labelled 仅本页试算， lives only in this view's state, is
// never saved, and never rewrites an original balance.
function AvailableCashPanel({
  data,
  excludedSources,
  onToggle,
  trialCashAmount,
}: {
  data: Dashboard;
  excludedSources: ReadonlySet<string>;
  onToggle: (source: string) => void;
  trialCashAmount: number | null;
}) {
  const balanceAccounts = data.accounts.filter((account) => account.type === "account");
  const stale = data.live.availableCashStale ?? [];
  // The stale warning must agree with the coverage result: a stale
  // account the owner excluded in this page's trial no longer
  // blocks the trial figure, so it is reported as excluded instead
  // of claiming no coverage was produced.
  const activeStale = stale.filter((source) => !excludedSources.has(source));
  const excludedStale = stale.filter((source) => excludedSources.has(source));
  // Same agreement rule for unverified cash: while in scope it
  // blocks coverage and is named as blocking; once excluded in
  // this page's trial it is reported as excluded, and the default
  // caliber still never counts its amount.
  const unverifiedCash = balanceAccounts.filter(
    (account) =>
      account.availableCash === true &&
      (account.verified === false ||
        account.status === "unverified" ||
        account.status === "carried_forward_unverified"),
  );
  const activeUnverified = unverifiedCash.filter((account) => !excludedSources.has(account.source));
  const excludedUnverified = unverifiedCash.filter((account) => excludedSources.has(account.source));
  // Same agreement rule for metadata-conflicted cash: in scope
  // it blocks coverage and is named as 元数据冲突待核对 (text,
  // not color alone); excluded in this page's trial it is
  // reported as excluded, and the default caliber never counts
  // its amount either way.
  const conflictCash = balanceAccounts.filter(
    (account) => account.availableCash === true && account.metadataConflict === true,
  );
  const activeConflict = conflictCash.filter((account) => !excludedSources.has(account.source));
  const excludedConflict = conflictCash.filter((account) => excludedSources.has(account.source));
  const trialActive = excludedSources.size > 0;
  return (
    <section className="fact-card" aria-label="可动用现金账户范围">
      <Provenance id="cash" currentMissing={[activeStale.length?`陈旧现金账户 ${activeStale.length} 个`:"", activeUnverified.length?`未核实现金账户 ${activeUnverified.length} 个`:"", activeConflict.length?`冲突现金账户 ${activeConflict.length} 个`:""]} />
      <div className="fact-card__heading">
        <h2>可动用现金账户范围</h2>
        <span>{trialActive ? "本页试算中（不保存）" : "默认范围：全部分类为现金的账户"}</span>
      </div>
      <p className="fact-card__note">
        服务端口径可动用现金 {data.live.availableCash == null ? "未提供" : currency.format(data.live.availableCash)}
        {trialActive ? ` · 本页试算 ${trialCashAmount == null ? "未输出" : currency.format(trialCashAmount)}` : ""}
        {" · "}勾选仅在本页试算，不保存、不改动任何原始余额；应急金覆盖的分子只用这里计入的现金。
      </p>
      {activeStale.length > 0 ? (
        <p className="fact-card__stale">▲ 现金余额陈旧：{activeStale.join("、")} 沿用旧余额日期，本次未输出覆盖，等待下次同步更新。</p>
      ) : null}
      {excludedStale.length > 0 ? (
        <p className="fact-card__note">陈旧现金账户 {excludedStale.join("、")} 已在本页试算中排除，未计入试算金额；默认口径仍待下次同步更新。</p>
      ) : null}
      {activeUnverified.length > 0 ? (
        <p className="fact-card__stale">▲ 现金账户未核实：{activeUnverified.map((account) => account.source).join("、")} 标记为未核实，金额只作已记录事实，未计入可动用现金，本次未输出覆盖。</p>
      ) : null}
      {excludedUnverified.length > 0 ? (
        <p className="fact-card__note">未核实现金账户 {excludedUnverified.map((account) => account.source).join("、")} 已在本页试算中排除，未计入试算金额；默认口径同样不计入其金额。</p>
      ) : null}
      {activeConflict.length > 0 ? (
        <p className="fact-card__stale">▲ 现金账户元数据冲突待核对：{activeConflict.map((account) => account.source).join("、")} 的重复元数据冲突，无法唯一关联，金额只作已记录事实，未计入可动用现金，本次未输出覆盖。</p>
      ) : null}
      {excludedConflict.length > 0 ? (
        <p className="fact-card__note">元数据冲突现金账户 {excludedConflict.map((account) => account.source).join("、")} 已在本页试算中排除，未计入试算金额；默认口径同样不计入其金额，待核对后恢复。</p>
      ) : null}
      <div className="cash-scope-list">
        {balanceAccounts.length === 0 ? <DataState kind="empty">账户范围读取成功，但最新快照确实没有余额账户；下一次成功同步后再查看。</DataState> : null}
        {balanceAccounts.map((account) => {
          const eligible = account.availableCash === true;
          const included = eligible && !excludedSources.has(account.source);
          return (
            <div className="cash-scope-row" key={`cash-scope-${account.source}`}>
              <div>
                <strong>{account.label}</strong>
                <span>
                  {accountCashRoleLabel(account.cashflowRole ?? null)}
                  {" · "}余额日期 {account.balanceDate ?? "未知"}{account.balanceDate != null && account.balanceDate !== "" && !isValidBalanceDateText(account.balanceDate) ? "（日期无效）" : ""}
                  {" · "}{verificationText(account.verified ?? null)}
                  {account.metadataConflict ? " · 元数据冲突待核对" : ""}
                  {account.status ? ` · 状态 ${account.status}` : ""}
                  {" · "}{account.live ? "同步读取" : "月度快照"}
                </span>
              </div>
              <b className="neutral">{currencyPrecise.format(account.value)}</b>
              {eligible ? (
                <label className="cash-scope-toggle">
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() => onToggle(account.source)}
                    aria-label={`本页试算纳入可动用现金：${account.label}`}
                  />
                  纳入
                </label>
              ) : (
                <span className="cash-scope-excluded">不计入</span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// F2.3: search over the full holdings set. Filtering only selects
// which rows are visible — a row's stored share and the fixed
// denominator (holdingsTotal) are never recomputed from the
// filtered subset, so searching cannot move the concentration
// figures.
export function filterHoldings<T extends { ticker: string; name: string }>(rows: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => row.ticker.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle));
}

// F2.3: the holdings section. The Top 10 stays a concise summary
// (shares and the Top-3 concentration divide by the fixed
// denominator — every valid non-cash holding, long tail
// included). Below it, a read-only explorer searches and expands
// the full normalized set the server persisted: cash is listed
// separately row by row, and positions the source could not
// classify （缺市值 / 负头寸 / 币种不明或非美元） are listed as
// 待核对 with their reason — never silently dropped, never
// defaulted to USD holdings. Holdings market values are a Plaid
// detail caliber and are never added to the investment account
// balances shown elsewhere. Nothing here trades, predicts or
// backtests. Legacy caches (holdingsComplete=false) stored only
// the Top 10: the long tail is stated as unrecoverable until the
// next refresh, and the stored full-set denominator is kept as
// recorded rather than recomputed from the Top 10.
function HoldingsSection({ data }: { data: Dashboard }) {
  const [expanded, setExpanded] = useState(false);
  // LIFE-DESIGN-001-B1A: the summary list defaults to the Top 5;
  // the full Top 10 is one tap away and the full-set explorer
  // below is unchanged.
  const [showAllTop, setShowAllTop] = useState(false);
  const topRows = showAllTop ? data.holdings : data.holdings.slice(0, 5);
  const [query, setQuery] = useState("");
  const complete = data.holdingsComplete;
  const all = data.holdingsAll;
  const rankByTicker = new Map(all.map((row, index) => [row.ticker, index + 1] as const));
  const visible = filterHoldings(all, query);
  const coveredInstitutions = [...new Set(all.flatMap((row) => row.institutions))];
  const asOfDate = new Date(data.asOf);
  const asOfText = Number.isNaN(asOfDate.getTime()) ? "未提供" : dateLabel.format(asOfDate);
  return (
    <section className="holdings-section section-block">
      <Provenance id="holdings" currentMissing={[!complete?"仅 Top 10 摘要，长尾未保存":"", data.holdingsTotal==null?"持仓分母缺失":"", data.holdingsTruncated?"超过 500 只保存上限":""]} />
      <SectionTitle
        title="持仓 Top 10"
        meta={complete && data.holdingsTotal != null
          ? `前三集中度 ${percent.format(data.concentrationTop3)} · 分母 全部有效持仓 ${currency.format(data.holdingsTotal)}`
          : `前三集中度 ${percent.format(data.concentrationTop3)}（同步时按全部持仓计算）`}
      />
      {data.holdings.length ? (
        <div className="holding-list">
          {topRows.map((holding, index) => (
            <div className="holding-row" key={`${holding.ticker}-${index}`}>
              <div className="holding-rank">{String(index + 1).padStart(2, "0")}</div>
              <div className="holding-name"><strong>{holding.ticker}</strong>{holding.name ? <span>{holding.name}</span> : null}</div>
              <div className="holding-bar" aria-hidden="true"><span style={{ width: `${Math.min(holding.share * 100, 100)}%` }} /></div>
              <div className="holding-value"><strong>{currency.format(holding.value)}</strong><span>{percent.format(holding.share)}</span></div>
            </div>
          ))}
        </div>
      ) : <DataState kind="empty">持仓读取成功，但本次已存快照确实没有可展示的持仓行；下一次成功同步后再查看。</DataState>}

      {data.holdings.length > 5 ? (
        <button
          type="button"
          className="holdings-toggle holdings-toggle--top"
          aria-expanded={showAllTop}
          aria-label={showAllTop ? "收起至 Top 5" : `查看全部 Top 10（共 ${data.holdings.length} 只）`}
          onClick={() => setShowAllTop((value) => !value)}
        >
          {showAllTop ? "收起至 Top 5" : `查看全部 Top 10（共 ${data.holdings.length} 只）`}
        </button>
      ) : null}

      {data.holdingsCash.length > 0 ? (
        <div aria-label="现金（单列）">
          {data.holdingsCash.map((row) => (
            <div className="cash-position" key={`${row.ticker}-${row.currency ?? ""}`}>
              <div className="institution-icon" aria-hidden="true">$</div>
              <div>
                <strong>现金 · {row.ticker}</strong>
                <span>{row.name ? `${row.name} · ` : ""}单列，不计入持仓分母与集中度</span>
              </div>
              <b>{currency.format(row.value)}{row.currency ? ` ${row.currency}` : ""}</b>
            </div>
          ))}
          {data.cashPosition != null && data.holdingsCash.length > 1 ? (
            <p className="holdings-cash-total">其中美元现金合计 {currency.format(data.cashPosition)}（与存款分开解读）</p>
          ) : null}
        </div>
      ) : data.cashPosition != null ? (
        <div className="cash-position">
          <div className="institution-icon" aria-hidden="true">$</div>
          <div><strong>现金头寸</strong><span>CUR:USD · 与存款分开解读</span></div>
          <b>{currency.format(data.cashPosition)}</b>
        </div>
      ) : null}

      {complete ? (
        <div className="holdings-explorer">
          <button
            type="button"
            className="holdings-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? "收起全部持仓" : `查看全部持仓（共 ${all.length} 只）`}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起全部持仓" : `查看全部持仓（共 ${all.length} 只）`}
          </button>
          {expanded ? (
            <div className="holdings-explorer__panel">
              <label className="holdings-search">
                <span>搜索全部持仓</span>
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="代码或名称，如 VOO"
                  aria-label="搜索全部持仓（代码或名称）"
                />
              </label>
              <p className="holdings-coverage">
                数据日期 {asOfText}
                {" · "}覆盖机构 {coveredInstitutions.length > 0 ? `${coveredInstitutions.length} 家（${coveredInstitutions.join("、")}）` : "未提供"}
                {" · "}分母：全部有效持仓市值 {data.holdingsTotal != null ? currency.format(data.holdingsTotal) : "未提供"}（现金与待核对持仓不计入；搜索只筛选显示，不改变分母与占比）
                {" · "}持仓明细与投资账户余额是两个口径，不叠加
              </p>
              {data.holdingsTruncated ? (
                <p className="holdings-note">持仓只数超过保存上限，仅保留市值最大的 500 只；分母仍为全部有效持仓市值。</p>
              ) : null}
              {visible.length > 0 ? (
                <div className="holding-list">
                  {visible.map((row) => (
                    <div className="holding-row" key={row.ticker}>
                      <div className="holding-rank">{String(rankByTicker.get(row.ticker) ?? 0).padStart(2, "0")}</div>
                      <div className="holding-name">
                        <strong>{row.ticker}</strong>
                        {row.name ? <span>{row.name}</span> : null}
                        {row.institutions.length > 1
                          ? <span>{row.institutions.length} 家机构持有：{row.institutions.join("、")}（同代码已合并）</span>
                          : row.institutions.length === 1 ? <span>机构：{row.institutions[0]}</span> : null}
                      </div>
                      <div className="holding-bar" aria-hidden="true"><span style={{ width: `${Math.min(row.share * 100, 100)}%` }} /></div>
                      <div className="holding-value"><strong>{currency.format(row.value)}</strong><span>{percent.format(row.share)}</span></div>
                    </div>
                  ))}
                </div>
              ) : (
                <DataState kind="filtered">全部持仓中没有匹配「{query}」的显示行；这只是当前搜索结果，分母与占比口径不变，可清空搜索。</DataState>
              )}
              <p className="holdings-count">显示 {visible.length} / {all.length} 只 · 只读，不提供买卖建议</p>
              {data.holdingsUnclassified.length > 0 ? (
                <div className="holdings-unclassified">
                  <h3>待核对（未计入分母）</h3>
                  <div className="holding-list">
                    {data.holdingsUnclassified.map((row, index) => (
                      <div className="holding-row holding-row--plain" key={`${row.ticker}-${index}`}>
                        <div className="holding-name">
                          <strong>{row.ticker}</strong>
                          {row.name ? <span>{row.name}</span> : null}
                          <span>{row.reason}</span>
                        </div>
                        <div className="holding-value">
                          <strong>{row.value == null ? "市值未提供" : `${currencyPrecise.format(row.value)}${row.currency ? ` ${row.currency}` : ""}`}</strong>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <DataState kind="partial">Top 10 摘要照常显示；长尾持仓未保存、不可恢复，全部持仓搜索因此无法提供。下一次成功刷新后可展开；占比与前三集中度沿用同步时全集分母，不以 Top 10 重算。</DataState>
      )}
    </section>
  );
}

type ArchNetWorthData = NonNullable<Dashboard["archNetWorth"]>;

// Same display rule as the server's displayLabel: underscores
// become spaces and each word is capitalized.
function archDisplayLabel(id: string): string {
  return id.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// F-ARCH-001·DATE-1 (P1) card model: pure text derivations for
// the arch card, exported so the offline validator can exercise
// the exact strings the card renders. All date validity goes
// through the existing isRealDateText — no second rule.

// The one-line coverage statement: denominators are always the
// full row count; the numerators count included amounts and
// included rows carrying a valid calendar balance date.
export function archCoverageLine(arch: ArchNetWorthData): string {
  return `金额已计入 ${arch.amountIncluded}/${arch.amountTotal}；有效余额日期 ${arch.validDateCount}/${arch.dateTotal}`;
}

// A layer's range line. Ranges arrive pre-sanitized from the
// server (valid calendar dates only). A null range with rows in
// the layer means every balance date in it is invalid/unknown —
// stated as such, never as "no accounts".
export function archLayerLine(
  range: ArchNetWorthData["plaidRange"],
  layerHasRows: boolean,
): string {
  if (range) return `余额日期 ${range.oldest} 至 ${range.newest}`;
  return layerHasRows ? "无有效余额日期（日期无效或未知）" : "本层无账户";
}

// One detail row's date label. The stored value is always shown
// as-is: a valid date plainly, a non-null invalid date with its
// original text plus 日期无效， a null date as 日期未知.
// Missing rows are a separate category （缺失未计入） and never
// borrow a date label.
export function archRowDateLabel(row: ArchNetWorthData["rows"][number]): string {
  if (row.coverage === "missing") return "缺失未计入";
  const layer = row.coverage === "plaid" ? "Plaid 同步" : "快照";
  if (row.asOf === null) return `${layer} · 日期未知`;
  if (!isRealDateText(row.asOf)) return `${layer} · ${row.asOf} · 日期无效`;
  return `${layer} · ${row.asOf}`;
}

// LIFE-DESIGN-001-B1A: the F-ARCH per-account rows move from
// the old card's fold into the detail tab's ledger layer —
// this is the 「逐户日期见「明细」页签「总资产账户明细」」 the conclusion card's
// snapshot layer line points at. Row rendering (name, DATE-1
// date label, signed amount) is unchanged; freshness is stated
// per layer in text + symbol, never by color alone.
function ArchAccountsDetail({ arch, liveNetWorth, weeklyDelta, previousSnapshotAsOf }: { arch: ArchNetWorthData; liveNetWorth: number; weeklyDelta: number | null; previousSnapshotAsOf: string | null }) {
  return (
    <section className="section-block" aria-label="总资产账户明细（新架构）">
      <Provenance id="archAccounts" currentMissing={[arch.rows.some(r=>r.coverage==="missing")?`缺失账户 ${arch.rows.filter(r=>r.coverage==="missing").length} 个`:""]} />
      <SectionTitle title="总资产账户明细" meta={`新架构（F-ARCH-001）· ${arch.rows.length} 个账户`} />
      <p className="fact-card__note">
        旧同步口径对照（明细追溯）：旧同步净资产 {currency.format(liveNetWorth)}
        {weeklyDelta != null
          ? ` · 旧同步口径 · 较上次成功快照${previousSnapshotText(previousSnapshotAsOf)}${trendIndicator(weeklyDelta)} ${signedCurrency(weeklyDelta)}`
          : " · 旧同步口径暂无可比快照"}
        ；本节逐户金额与总览主数字为新架构（F-ARCH-001）口径，与旧同步口径不要互相推导。
      </p>
      {arch.rows.length === 0 ? <DataState kind="empty">新架构账户明细读取成功，但确实没有账户行；下一次成功写入后再查看。</DataState> : arch.rows.some((row) => row.coverage === "missing") ? <DataState kind="partial">已计入账户照常显示；缺失账户：{arch.rows.filter((row) => row.coverage === "missing").map((row) => archDisplayLabel(row.id)).join("、")}。总额为部分合计，缺失金额无法判断、不按 0。</DataState> : null}
      <div className="arch-rows arch-rows--detail">
        {arch.rows.map((row) => (
          <div className="arch-row" key={row.id}>
            <span className="arch-row__name">{archDisplayLabel(row.id)}</span>
            <span className="arch-row__tag">{archRowDateLabel(row)}</span>
            <b>{row.included && row.signed != null ? signedCurrency(row.signed) : "—"}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

// LIFE-DESIGN-001-B1A: one-line summaries for the detail
// tab's folded evidence layer (R3a — every fold's summary
// carries its key numbers). All three derive from the same
// figures their full panels render; nothing is recomputed
// under a new caliber.

// Available-cash scope: the server-caliber amount, how many
// accounts are counted in, and — when coverage was blocked —
// a visible flag in the folded state (R6: anomaly states are
// never fully hidden inside a fold).
export function cashScopeSummaryLine(cashAmount: number | null, selectedCount: number, blockedReason: string | null): string {
  const amount = cashAmount == null ? "未提供" : currency.format(cashAmount);
  const blocked = blockedReason ? " · 覆盖未输出，展开查看原因" : "";
  return `可动用现金账户范围 — ${amount} · 计入 ${selectedCount} 个账户${blocked}`;
}

// Whole-period investment reconciliation: the reconciled
// return (or 待核对） the full card reports.
export function investmentSummaryLine(perf: Dashboard["investmentPerformance"]): string {
  if (perf.returnAmount == null) return "投资收益核对 — 全期间待核对";
  const label = perf.returnAmount > 0 ? "收益" : perf.returnAmount < 0 ? "亏损" : "持平";
  return `投资收益核对 — 全期间${label} ${trendIndicator(perf.returnAmount)} ${signedCurrency(perf.returnAmount)} · 已核对`;
}

// Holdings: the Top-3 concentration (already the section's
// headline meta) plus the full-set count.
export function holdingsSummaryLine(data: Dashboard): string {
  const count = data.holdingsAll.length > 0 ? ` · 全部持仓 ${data.holdingsAll.length} 只` : "";
  return `持仓 — 前三集中度 ${percent.format(data.concentrationTop3)}${count}`;
}

// F3.2 订阅与周期支出体检：display helpers for the recurring
// charges the server inferred at ingest (detectRecurringCharges
// in server/src/recurringCharges.ts). Cadence labels avoid the
// swept weekly-refresh wording; meaning always rides on the
// glyph + text + numbers together, never colour alone.
export type RecurringChargeRow = Dashboard["recurringCharges"][number];

export function recurringCadenceLabel(cadence: RecurringChargeRow["cadence"]): string {
  if (cadence === "weekly") return "按周";
  if (cadence === "monthly") return "按月";
  if (cadence === "quarterly") return "按季";
  return "按年";
}

export function recurringPriceChangeText(charge: RecurringChargeRow): string {
  const delta = charge.priceDelta;
  const pctText = charge.pricePercent == null
    ? ""
    : `（${charge.pricePercent > 0 ? "+" : ""}${percent.format(charge.pricePercent)}）`;
  if (charge.priceDirection === "up") return `▲ 涨价 +${currencyPrecise.format(delta)}${pctText}`;
  if (charge.priceDirection === "down") return `▼ 降价 −${currencyPrecise.format(Math.abs(delta))}${pctText}`;
  return `● 持平 ${currencyPrecise.format(0)}（0.0%）`;
}

export function recurringAnnualizedTotal(charges: RecurringChargeRow[]): number {
  return charges.reduce((sum, charge) => sum + charge.annualizedCost, 0);
}

// DAILY-MERGE-001 — CORRECTED (owner correction 2026-10-24
// 21:16 PT): the 20:25 "merge" ruling means the daily/weekly
// DATA CALIBER is unified (everything derives from daily
// rows); it never meant removing the page organisation. The
// previous build flattened everything into one page — that
// was an implementer misreading. Page organisation is
// restored to the owner-approved ruling 1: tabs, 「总览」
// (overview) and 「明细」 (detail) — since FIRE-TAB-001
// (2026-10-25 00:16 PT) three tabs: 总览 / FIRE / 明细.
// Tab state is mount-time component state only, default
// 「总览」, never persisted; every fold still defaults
// closed and resets on every open. Daily spend presentation
// changes from a per-day LIST to a true Calendar month grid
// (see SpendCalendar).
// The only multi-day aggregate numbers are the near-7-day
// rows summed from the daily rows themselves
// (recentDailySpendSummary over archDailySpend.days,
// recentDailyNetWorthChange over archNetWorthSeries) — no
// separate multi-day caliber remains in the presentation.
// The snapshot-to-snapshot delta line inside the conclusion
// card is a snapshot comparison fact carrying its own in-place
// 旧同步口径 label; it is not a multi-day aggregate.
// Reachability (former single-page location -> new location):
//   conclusion card / 7 key metrics / anomaly strip / FIRE
//     one-liner / net-worth daily series -> 「总览」 tab, in order
//   daily spend near-7-day summary row -> 「总览」 tab strip
//     with a 「查看日历明细」 button switching to 「明细」
//   daily spend per-day LIST fold -> REMOVED; replaced by the
//     Calendar month grid at the top of the 「明细」 tab; the
//     old section header's current-month total row moves to
//     the Calendar's monthly summary row (moved, not deleted)
//   cash scope / distribution / investment / holdings panels
//     -> the four evidence folds in the 「明细」 tab
//   trend charts + range control -> 「走势」 ledger fold (明细)
//   monthly records (Firance archive) -> 「月度记录」 fold (明细)
//   full FIRE panel -> its own 「FIRE」 tab (FIRE-TAB-001,
//     owner ruling 2026-10-25 00:16 PT), expanded as the
//     tab's main content with id fire-panel on its root; the
//     overview one-liner's button switches to that tab
//   conclusion-card caliber paragraphs + metric caliber
//     notes -> 「口径与来源说明」 ledger fold (明细)
//     (OVERVIEW-TRIM-001, owner feedback 2026-10-25 00:10 PT)
//   F-ARCH per-account rows -> 「总资产账户明细」 fold (明细)
//   snapshot account detail -> 「账户明细」 fold (明细)
export const dailyCategoryLabels: Record<string, string> = {
  FOOD_AND_DRINK: "餐饮",
  TRANSPORTATION: "交通",
  TRAVEL: "旅行",
  RENT_AND_UTILITIES: "住房与水电",
  GENERAL_MERCHANDISE: "购物",
  ENTERTAINMENT: "娱乐",
  PERSONAL_CARE: "个人护理",
  GENERAL_SERVICES: "服务",
  MEDICAL: "医疗",
  EDUCATION: "教育",
  BANK_FEES: "银行费用",
  GOVERNMENT_AND_NON_PROFIT: "政府与非营利",
  LOAN_PAYMENTS: "贷款",
  UNCATEGORIZED: "未分类",
};

export function dailyCategoryLabel(key: string): string {
  return dailyCategoryLabels[key] ?? key;
}

type DailySpendDayLike = { date: string; posted: number };
type DailyNetWorthPointLike = { date: string; total: number };

// DAILY-MERGE-001: the near-7-day spend aggregate, summed ONLY
// from the stored daily-spend rows (the most recent `count`
// days by date). It is a summary row over daily rows — never a
// separately-sourced figure. Null when there are no daily rows.
export function recentDailySpendSummary(days: DailySpendDayLike[], count = 7) {
  if (days.length === 0) return null;
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const recent = sorted.slice(-count);
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (!first || !last) return null;
  return {
    total: recent.reduce((sum, day) => sum + day.posted, 0),
    days: recent.length,
    startDate: first.date,
    endDate: last.date,
  };
}

// DAILY-MERGE-001: the near-7-day net-worth change, read ONLY
// from the stored daily net-worth series (last point minus the
// point `count` days earlier in the series). Null when the
// series has fewer than two points.
export function recentDailyNetWorthChange(series: DailyNetWorthPointLike[], count = 7) {
  if (series.length < 2) return null;
  const sorted = [...series].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const last = sorted[sorted.length - 1];
  const baseIndex = Math.max(0, sorted.length - 1 - count);
  const base = sorted[baseIndex];
  if (!last || !base || baseIndex === sorted.length - 1) return null;
  return {
    change: last.total - base.total,
    days: sorted.length - 1 - baseIndex,
    startDate: base.date,
    endDate: last.date,
  };
}

export type SpendCalendarDayLike = {
  date: string;
  posted: number;
  pending: number;
  pendingCount: number;
  spendCount: number;
  partial: boolean;
  categories: Array<{ key: string; amount: number }>;
  unclassified: string[];
};

export type SpendCalendarCell = {
  date: string | null;
  day: number | null;
  hasData: boolean;
  amount: number | null;
  partial: boolean;
  isToday: boolean;
  isFuture: boolean;
  isBlank: boolean;
};

// Calendar helpers (pure, exported for the offline validator):
// the month grid is built here, never inline in the component,
// so weekday alignment / zero-spend / missing / future / partial
// / today behaviour is testable against the production function.
export function buildSpendCalendarMonth(days: SpendCalendarDayLike[], monthKey: string, todayKey: string) {
  const parts = monthKey.split("-").map(Number);
  const year = parts[0] ?? 1970;
  const month = parts[1] ?? 1;
  const pad = (value: number) => String(value).padStart(2, "0");
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const byDate = new Map();
  for (const day of days) byDate.set(day.date, day);
  const cells: SpendCalendarCell[] = [];
  for (let i = 0; i < firstOffset; i += 1) {
    cells.push({ date: null, day: null, hasData: false, amount: null, partial: false, isToday: false, isFuture: false, isBlank: true });
  }
  for (let dayNum = 1; dayNum <= daysInMonth; dayNum += 1) {
    const date = `${year}-${pad(month)}-${pad(dayNum)}`;
    const entry = byDate.get(date);
    const hasData = entry != null;
    cells.push({
      date,
      day: dayNum,
      hasData,
      amount: hasData ? entry.posted : null,
      partial: hasData ? entry.partial === true : false,
      isToday: date === todayKey,
      isFuture: date > todayKey,
      isBlank: false,
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, day: null, hasData: false, amount: null, partial: false, isToday: false, isFuture: false, isBlank: true });
  }
  const weeks: SpendCalendarCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return { monthKey, year, month, daysInMonth, firstOffset, weeks, cells };
}

export function spendCalendarMonthSummary(days: SpendCalendarDayLike[], monthKey: string, throughDate: string) {
  const monthDays = days.filter((day) => day.date.startsWith(monthKey));
  const total = monthDays.reduce((sum, day) => sum + day.posted, 0);
  const count = monthDays.length;
  let maxAmount: number | null = null;
  let maxDate: string | null = null;
  for (const day of monthDays) {
    if (maxAmount == null || day.posted > maxAmount) {
      maxAmount = day.posted;
      maxDate = day.date;
    }
  }
  const isThroughMonth = throughDate.slice(0, 7) === monthKey;
  return {
    total,
    count,
    average: count > 0 ? total / count : null,
    maxAmount,
    maxDate,
    isThroughMonth,
    throughDate: isThroughMonth ? throughDate : null,
  };
}

export function spendCalendarMonthBounds(coverageStart: string, todayKey: string) {
  return { minMonth: coverageStart.slice(0, 7), maxMonth: todayKey.slice(0, 7) };
}

export function shiftSpendCalendarMonth(monthKey: string, delta: number) {
  const parts = monthKey.split("-").map(Number);
  const year = parts[0] ?? 1970;
  const month = parts[1] ?? 1;
  const shifted = new Date(year, month - 1 + delta, 1);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}`;
}

export type SpendDayDetail = {
  hasData: boolean;
  date: string | null;
  posted: number | null;
  pending: number;
  pendingCount: number;
  spendCount: number;
  partial: boolean;
  categories: Array<{ key: string; amount: number; label: string }>;
  unclassifiedCount: number;
  netWorth: number | null;
  hasNetWorth: boolean;
};

export function buildSpendDayDetail(day: SpendCalendarDayLike | null, netWorthTotal: number | null): SpendDayDetail {
  if (!day) {
    return {
      hasData: false,
      date: null,
      posted: null,
      pending: 0,
      pendingCount: 0,
      spendCount: 0,
      partial: false,
      categories: [],
      unclassifiedCount: 0,
      netWorth: netWorthTotal,
      hasNetWorth: netWorthTotal != null,
    };
  }
  const categories = [...day.categories]
    .sort((a, b) => b.amount - a.amount)
    .map((cat) => ({ key: cat.key, amount: cat.amount, label: dailyCategoryLabel(cat.key) }));
  return {
    hasData: true,
    date: day.date,
    posted: day.posted,
    pending: day.pending,
    pendingCount: day.pendingCount,
    spendCount: day.spendCount,
    partial: day.partial === true,
    categories,
    unclassifiedCount: day.unclassified?.length ?? 0,
    netWorth: netWorthTotal,
    hasNetWorth: netWorthTotal != null,
  };
}

// NW-TREND-SEAM-001 (owner feedback 2026-10-25 00:10 PT):
// the overview net-worth chart used to start at the first
// arch daily point (2026-10-24), leaving a one-point chart.
// The history before the seam is now filled with the EXISTING
// monthly snapshots — the very same `months` rows the detail
// tab's 「月度记录」 renders, each month contributing exactly
// ONE point: its snapshot date (month.key) and its total
// assets (month.total). No second computation, and monthly
// values are never interpolated, smoothed or split into
// pseudo-daily points. The seam is the first daily point's
// date; monthly snapshots dated on/after the seam are left
// out (the daily segment owns that range). The two segments
// are distinguished by line style + markers + text labels,
// never by colour alone: monthly = dashed line with dots,
// daily = solid line.
export type NetWorthTrendMonthLike = { key: string; total: number };
export type NetWorthTrendPoint = { date: string; total: number; segment: "monthly" | "daily" };
export type NetWorthTrendModel = {
  seamDate: string | null;
  monthlyPoints: NetWorthTrendPoint[];
  dailyPoints: NetWorthTrendPoint[];
  points: NetWorthTrendPoint[];
};

export function buildNetWorthTrend(months: NetWorthTrendMonthLike[], daily: DailyNetWorthPointLike[]): NetWorthTrendModel {
  const dailyPoints: NetWorthTrendPoint[] = [...daily]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((point) => ({ date: point.date, total: point.total, segment: "daily" }));
  const seamDate = dailyPoints[0]?.date ?? null;
  const monthlyTotals = new Map();
  for (const month of months) {
    if (seamDate != null && month.key >= seamDate) continue;
    monthlyTotals.set(month.key, month.total);
  }
  const monthlyPoints: NetWorthTrendPoint[] = [...monthlyTotals.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([date, total]) => ({ date, total, segment: "monthly" }));
  const points: NetWorthTrendPoint[] = [...monthlyPoints, ...dailyPoints];
  return { seamDate, monthlyPoints, dailyPoints, points };
}

// The chart's range window start, counted back from the
// trend's last point (the same ranges the detail trend uses).
export function netWorthTrendRangeStart(range: Range, endDate: string): string | null {
  if (range === "all" || endDate === "") return null;
  if (range === "year") return `${endDate.slice(0, 4)}-01-01`;
  const monthsBack = range === "6m" ? 6 : 12;
  const base = new Date(`${endDate}T00:00:00`);
  base.setMonth(base.getMonth() - monthsBack);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}`;
}

export type NetWorthTrendView = {
  rows: Array<{ date: string; label: string; monthly: number | null; daily: number | null }>;
  monthlyCount: number;
  dailyCount: number;
  seamVisible: boolean;
};

// Rows for the two-line chart: one row per real point date.
// The seam row (the first daily point) ALSO carries its value
// in the monthly column — a bridge so the dashed monthly
// segment visually reaches the seam; it adds no new point and
// no interpolated value (it is the daily point's own value).
export function filterNetWorthTrend(model: NetWorthTrendModel, range: Range): NetWorthTrendView {
  const endDate = model.points.at(-1)?.date ?? "";
  const start = netWorthTrendRangeStart(range, endDate);
  const inRange = (date: string) => start == null || date >= start;
  const monthlyPoints = model.monthlyPoints.filter((point) => inRange(point.date));
  const dailyPoints = model.dailyPoints.filter((point) => inRange(point.date));
  const rowsByDate = new Map();
  for (const point of monthlyPoints) {
    rowsByDate.set(point.date, { date: point.date, label: point.date, monthly: point.total, daily: null });
  }
  for (const point of dailyPoints) {
    const row = rowsByDate.get(point.date) ?? { date: point.date, label: point.date, monthly: null, daily: null };
    row.daily = point.total;
    rowsByDate.set(point.date, row);
  }
  const seamPoint = dailyPoints[0];
  if (seamPoint && monthlyPoints.length > 0) {
    const seamRow = rowsByDate.get(seamPoint.date);
    if (seamRow) seamRow.monthly = seamPoint.total;
  }
  const rows = [...rowsByDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    rows,
    monthlyCount: monthlyPoints.length,
    dailyCount: dailyPoints.length,
    seamVisible: model.seamDate != null && monthlyPoints.length > 0 && dailyPoints.length > 0 && inRange(model.seamDate),
  };
}

// CAL-METRICS-001 (owner ruling 2026-10-25 00:17 PT): the
// Calendar gains two more metrics next to 花销 — 入账
// (external inflows: income + refunds, transfers and loan
// flows excluded, stored by ingestArchDailyIncome over the
// same window) and 投资收益·损失 (daily pnl = value change
// − net flow, stored by ingestArchDailyInvest). Investment
// daily granularity exists only from the arch daily era
// (2026-10-24, the server's INVEST_DAILY_ERA_START); earlier
// months carry only their monthly F1.6 figure, presented as
// 月度 and NEVER split into days.
export const INVEST_DAILY_ERA_START_CLIENT = "2026-10-24";

export const incomeSourceLabels: Record<string, string> = {
  REFUND: "退款",
  OTHER_INCOME: "其他收入",
  INCOME_WAGES: "工资",
  INCOME_INTEREST_EARNED: "利息收入",
  INCOME_DIVIDENDS: "股息",
  INCOME_TAX_REFUND: "退税",
  INCOME_OTHER_INCOME: "其他收入",
};

export function incomeSourceLabel(key: string): string {
  return incomeSourceLabels[key] ?? key;
}

// Gain/loss presentation: the sign rides on a glyph AND a
// +/- sign AND the signed digits — never on colour alone
// (the user is color-weak; red/green is not a channel).
export function signedCompactCurrency(value: number): string {
  if (value > 0) return `▲ +${compactCurrency.format(value)}`;
  if (value < 0) return `▼ −${compactCurrency.format(Math.abs(value))}`;
  return "$0";
}

export function signedPreciseCurrency(value: number): string {
  if (value > 0) return `▲ +${currencyPrecise.format(value)}`;
  if (value < 0) return `▼ −${currencyPrecise.format(Math.abs(value))}`;
  return currencyPrecise.format(0);
}

export type InvestDayLike = { date: string; pnl: number };
export type MonthlyReturnLike = {
  key: string;
  investmentReturn: number | null;
  investmentReturnReason?: string | null;
};
// One candidate return interval: the server derives each
// month row's investmentReturn over the span between two
// ADJACENT snapshots (previous snapshot key -> this row's
// key), so the figure belongs to that interval — not to
// the calendar month its end happens to land in. startKey
// is null only for the very first snapshot (no predecessor).
// conflict marks two rows sharing one endKey with different
// values: no amount is taken from either.
export type InvestInterval = {
  startKey: string | null;
  endKey: string;
  amount: number | null;
  reason: string | null;
  fullMonth: boolean;
  conflict: boolean;
};
export type InvestMonthCell = {
  date: string | null;
  day: number | null;
  mode: "blank" | "daily" | "monthly-only" | "none" | "future";
  pnl: number | null;
  isToday: boolean;
  isBlank: boolean;
};
export type InvestMonthView = {
  monthKey: string;
  year: number;
  month: number;
  cells: InvestMonthCell[];
  mode: "daily" | "monthly" | "interval" | "pending" | "none";
  total: number | null;
  average: number | null;
  maxAmount: number | null;
  maxDate: string | null;
  dailyCount: number;
  // Only a PROVEN full-natural-month value (previous month's
  // last day -> this month's last day) may land here.
  monthlyTotal: number | null;
  intervals: InvestInterval[];
  monthlyInterval: InvestInterval | null;
  dailyFirstDate: string | null;
  dailyLastDate: string | null;
};

// The investment month view: weekday-aligned cells like the
// spend calendar, but a day is one of — daily (a real daily
// pnl point), monthly-only (before the daily era and the
// month carries a PROVEN full-month figure: the cell states
// 仅月度 and no amount), none, or future. A monthly figure
// is never divided across days and never added to daily
// points.
//
// CAL-METRICS-001 fix: each server month row's return covers
// the interval between adjacent snapshots, so the client
// rebuilds those intervals from a key-sorted copy of the
// month rows (input order never changes adjacency): an
// interval's startKey is the previous row's key, its endKey
// its own ("YYYY-MM" keys normalise to that month's last
// day before comparing). Candidates are the intervals whose
// endKey lands in the viewed month; same-endKey duplicates
// with the same value count once, with different values
// they conflict and contribute no amount. Only an interval
// spanning exactly the previous month's last day -> this
// month's last day may be called the month's return.
export function buildInvestMonthView(
  investDays: InvestDayLike[],
  monthlyReturns: MonthlyReturnLike[],
  monthKey: string,
  todayKey: string,
  eraStart: string,
): InvestMonthView {
  const parts = monthKey.split("-").map(Number);
  const year = parts[0] ?? 1970;
  const month = parts[1] ?? 1;
  const pad = (value: number) => String(value).padStart(2, "0");
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const byDate = new Map();
  for (const day of investDays) byDate.set(day.date, day.pnl);
  const monthLastDay = `${monthKey}-${pad(daysInMonth)}`;
  const prevMonthDate = new Date(year, month - 1, 0);
  const prevMonthLastDay = `${prevMonthDate.getFullYear()}-${pad(prevMonthDate.getMonth() + 1)}-${pad(prevMonthDate.getDate())}`;
  const normalizeKey = (key: string): string => {
    if (/^\d{4}-\d{2}$/.test(key)) {
      const [ky = 1970, km = 1] = key.split("-").map(Number);
      return `${key}-${pad(new Date(ky, km, 0).getDate())}`;
    }
    return key;
  };
  const sorted = monthlyReturns
    .map((entry, index) => ({ entry, index, endKey: normalizeKey(entry.key) }))
    .sort((a, b) => (a.endKey < b.endKey ? -1 : a.endKey > b.endKey ? 1 : a.index - b.index));
  const chain: InvestInterval[] = [];
  sorted.forEach((item, i) => {
    const startKey = i > 0 ? (sorted[i - 1]?.endKey ?? null) : null;
    const amount = item.entry.investmentReturn;
    const reason = item.entry.investmentReturnReason ?? null;
    const existing = chain.find((iv) => iv.endKey === item.endKey);
    if (existing) {
      if (!existing.conflict && existing.amount !== amount) {
        existing.conflict = true;
        existing.amount = null;
        existing.reason = reason ?? existing.reason;
      }
      return;
    }
    chain.push({ startKey, endKey: item.endKey, amount, reason, fullMonth: false, conflict: false });
  });
  const intervals = chain
    .filter((iv) => iv.endKey.slice(0, 7) === monthKey)
    .map((iv) => ({ ...iv, fullMonth: iv.startKey === prevMonthLastDay && iv.endKey === monthLastDay }));
  const monthlyInterval = intervals.find((iv) => iv.fullMonth) ?? null;
  const monthlyTotal = monthlyInterval != null && !monthlyInterval.conflict ? monthlyInterval.amount : null;
  const cells: InvestMonthCell[] = [];
  for (let i = 0; i < firstOffset; i += 1) {
    cells.push({ date: null, day: null, mode: "blank", pnl: null, isToday: false, isBlank: true });
  }
  let total = 0;
  let dailyCount = 0;
  let maxAmount: number | null = null;
  let maxDate: string | null = null;
  let dailyFirstDate: string | null = null;
  let dailyLastDate: string | null = null;
  for (let dayNum = 1; dayNum <= daysInMonth; dayNum += 1) {
    const date = `${year}-${pad(month)}-${pad(dayNum)}`;
    const pnl = byDate.get(date) ?? null;
    const cellMode = date > todayKey
      ? "future"
      : pnl != null
        ? "daily"
        : date < eraStart && monthlyTotal != null
          ? "monthly-only"
          : "none";
    if (cellMode === "daily" && pnl != null) {
      total += pnl;
      dailyCount += 1;
      if (dailyFirstDate == null) dailyFirstDate = date;
      dailyLastDate = date;
      if (maxAmount == null || pnl > maxAmount) {
        maxAmount = pnl;
        maxDate = date;
      }
    }
    cells.push({ date, day: dayNum, mode: cellMode, pnl: cellMode === "daily" ? pnl : null, isToday: date === todayKey, isBlank: false });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, day: null, mode: "blank", pnl: null, isToday: false, isBlank: true });
  }
  const hasValuedInterval = intervals.some((iv) => iv.amount != null);
  const mode = dailyCount > 0
    ? "daily"
    : monthlyTotal != null
      ? "monthly"
      : intervals.length === 0
        ? "none"
        : hasValuedInterval
          ? "interval"
          : "pending";
  return {
    monthKey,
    year,
    month,
    cells,
    mode,
    total: mode === "daily"
      ? total
      : mode === "monthly"
        ? monthlyTotal
        : mode === "interval" && intervals.length === 1
          ? (intervals[0]?.amount ?? null)
          : null,
    average: mode === "daily" && dailyCount > 0 ? total / dailyCount : null,
    maxAmount: mode === "daily" ? maxAmount : null,
    maxDate: mode === "daily" ? maxDate : null,
    dailyCount,
    monthlyTotal,
    intervals,
    monthlyInterval,
    dailyFirstDate,
    dailyLastDate,
  };
}

// Display range for one candidate interval; a null startKey
// is the first snapshot ever recorded (no predecessor).
export function investIntervalRange(interval: InvestInterval): string {
  return `${interval.startKey ?? "无上期快照"} → ${interval.endKey}`;
}

function NetWorthDailySeries({ months, series }: { months: Dashboard["months"]; series: Dashboard["archNetWorthSeries"] }) {
  const [range, setRange] = useState<Range>("all");
  const model = useMemo(() => buildNetWorthTrend(months, series), [months, series]);
  const view = useMemo(() => filterNetWorthTrend(model, range), [model, range]);
  const recentChange = recentDailyNetWorthChange(series);
  const seamDate = model.seamDate;
  return (
    <article className="chart-panel chart-panel--wide" style={{ marginBottom: 12 }}>
      <Provenance id="netWorthSeries" currentMissing={[series.length===0?"无日粒度点":"", !recentChange?"日序列不足以算近 7 天变化":""]} />
      <div className="chart-heading"><h3>净值日序列</h3><span>纵轴：万美元</span></div>
      <div className="trend-control-row">
        <span className="trend-legend">月度快照：虚线＋圆点 · 日净值：实线</span>
        <div className="range-control" aria-label="净值趋势时间范围">
          {(["6m", "12m", "year", "all"] as Range[]).map((item) => (
            <button key={item} type="button" className={range === item ? "active" : ""} onClick={() => setRange(item)} aria-pressed={range === item}>
              {item === "6m" ? "6月" : item === "12m" ? "12月" : item === "year" ? "今年" : "全部"}
            </button>
          ))}
        </div>
      </div>
      <div className="chart-frame">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={view.rows} margin={{ top: 12, right: 6, left: -20, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis tickFormatter={(value: number) => (value / 10_000).toFixed(0)} tickLine={false} axisLine={false} width={50} />
            <Tooltip content={<ChartTooltip />} />
            {view.seamVisible && seamDate ? (
              <ReferenceLine x={seamDate} stroke="var(--dim)" strokeDasharray="3 3" label={{ value: "接缝", position: "insideTopLeft", fontSize: 10, fill: "var(--dim)" }} />
            ) : null}
            <Line type="linear" dataKey="monthly" name="月度快照" stroke="var(--dim)" strokeWidth={2} strokeDasharray="6 4" dot={{ r: 3, fill: "var(--dim)" }} activeDot={{ r: 4 }} />
            <Line type="monotone" dataKey="daily" name="日净值" stroke="var(--accent)" strokeWidth={2.5} dot={false} activeDot={{ r: 4 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="fact-card__note" style={{ margin: "8px 8px 4px" }}>
        {seamDate && model.monthlyPoints.length > 0
          ? `${seamDate} 起为日粒度；此前为月度快照（每月一个点）`
          : seamDate
            ? `日粒度 · 自 ${seamDate} 起`
            : "月度快照 · 每月一个点（暂无日粒度点）"}
      </p>
      {series.length === 0 ? <DataState kind="partial">月度快照线照常显示；日净值点未取得，近 7 天日粒度变化无法判断。此处没有既有新鲜度阈值，只显示图内真实日期。</DataState> : !recentChange ? <DataState kind="partial">已有日净值点，但不足以计算近 7 天变化；不补点、不按 0。</DataState> : null}
      {recentChange ? (
        <p className="fact-card__note" style={{ margin: "2px 8px 4px" }}>近 {recentChange.days} 天净值变化 {trendIndicator(recentChange.change)} {signedCurrency(recentChange.change)}（按日净值序列汇总 · {recentChange.startDate} 至 {recentChange.endDate}）</p>
      ) : null}
    </article>
  );
}

function localTodayKey(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Overview-tab daily-spend strip: ONLY the near-7-day summary
// row (summed from the daily rows) + coverage meta + the jump
// to the detail tab's Calendar. The current-month total that
// used to head the old section lives in the Calendar's monthly
// summary row in the detail tab (moved, not deleted).
function DailySpendSummaryStrip({ data, onViewCalendar }: { data: Dashboard; onViewCalendar: () => void }) {
  const daily = data.archDailySpend;
  if (!daily) return <section className="spend-summary-strip" aria-label="日花销摘要"><Provenance id="dailyStrip" currentMissing={["日花销未取得"]} /><h2>日花销</h2><DataState kind="partial">财务快照照常显示；日花销数据集未取得（响应未记录是尚未写入、旧数据层不可用还是已存行不可解析），近 7 天花销无法判断，不按 0。</DataState></section>;
  const recentSpend = recentDailySpendSummary(daily.days);
  const metaParts = [`覆盖 ${daily.coverageStart} 至 ${daily.throughDate}`];
  if (daily.fullCoverageStart && daily.fullCoverageStart !== daily.coverageStart) {
    metaParts.push(`全覆盖自 ${daily.fullCoverageStart}`);
  }
  return (
    <section className="spend-summary-strip" aria-label="日花销摘要">
      <Provenance id="dailyStrip" currentMissing={[daily.days.some(d=>d.partial)?"含部分覆盖日":"", daily.days.length===0?"无日记录":""]} />
      <div className="spend-summary-strip__head">
        <h2>日花销</h2>
        <span>{metaParts.join(" · ")}</span>
      </div>
      {recentSpend ? (
        <p className="spend-summary-strip__row">近 {recentSpend.days} 天花销合计 {currency.format(recentSpend.total)}（按日花销汇总 · {recentSpend.startDate} 至 {recentSpend.endDate}）</p>
      ) : (
        <DataState kind="empty">日花销数据集读取成功，但确实没有日记录；下一次成功写入后再查看。</DataState>
      )}
      <button type="button" className="spend-summary-strip__button" onClick={onViewCalendar} aria-label="查看日历明细">查看日历明细</button>
    </section>
  );
}

// Detail-tab Calendar: a TRUE month grid (owner correction
// 2026-10-24) — weekday header Mon-Sun, date cells aligned to
// weekday columns with blank padding, the amount as TEXT in
// every cell (the primary channel, never colour alone),
// today / selected / partial carried by text and border, a
// monthly summary row, bounded month navigation and a
// tap-to-expand day drill-down. CAL-METRICS-001 adds the
// metric switch on top: 花销 (daily spend) / 入账 (daily
// income) / 投资收益·损失 (daily investment pnl, monthly-only
// before 2026-10-24). Every metric drives the cells, the
// summary row and the drill-down; the selected state rides
// on text + border (the range-control active pill), never
// colour alone.
type CalendarMetric = "spend" | "income" | "invest";

function SpendCalendar({ data }: { data: Dashboard }) {
  const daily = data.archDailySpend;
  const incomeData = data.archDailyIncome;
  const investData = data.archDailyInvest;
  const todayKey = localTodayKey();
  const [metric, setMetric] = useState<CalendarMetric>("spend");
  const [monthKey, setMonthKey] = useState<string>(() => (daily ? daily.throughDate.slice(0, 7) : todayKey.slice(0, 7)));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const currentMonthKey = todayKey.slice(0, 7);
  const spendBounds = daily ? spendCalendarMonthBounds(daily.coverageStart, todayKey) : { minMonth: currentMonthKey, maxMonth: currentMonthKey };
  const incomeBounds = incomeData ? spendCalendarMonthBounds(incomeData.coverageStart, todayKey) : spendBounds;
  const investBounds = { minMonth: data.months[0]?.key.slice(0, 7) ?? currentMonthKey, maxMonth: currentMonthKey };
  const bounds = metric === "spend" ? spendBounds : metric === "income" ? incomeBounds : investBounds;
  const canPrev = monthKey > bounds.minMonth;
  const canNext = monthKey < bounds.maxMonth;
  const switchMetric = (next: CalendarMetric) => {
    setMetric(next);
    setSelectedDate(null);
    const nextBounds = next === "spend" ? spendBounds : next === "income" ? incomeBounds : investBounds;
    setMonthKey((previous) => (previous < nextBounds.minMonth ? nextBounds.minMonth : previous > nextBounds.maxMonth ? nextBounds.maxMonth : previous));
  };
  const goMonth = (delta: number) => {
    setMonthKey((previous) => {
      const shifted = shiftSpendCalendarMonth(previous, delta);
      return shifted < bounds.minMonth ? bounds.minMonth : shifted > bounds.maxMonth ? bounds.maxMonth : shifted;
    });
    setSelectedDate(null);
  };

  // Flow metrics （花销 / 入账） share the grid + summary
  // machinery: income days are adapted onto the spend day
  // shape (total -> posted, sources -> categories).
  const incomeDays: SpendCalendarDayLike[] = (incomeData?.days ?? []).map((day) => ({
    date: day.date,
    posted: day.total,
    pending: day.pending,
    pendingCount: day.pendingCount,
    spendCount: day.incomeCount,
    partial: day.partial,
    categories: day.sources,
    unclassified: [],
  }));
  const flowDays = metric === "income" ? incomeDays : daily?.days ?? [];
  const flowPayload = metric === "income" ? incomeData : daily;
  const model = buildSpendCalendarMonth(flowDays, monthKey, todayKey);
  const summary = spendCalendarMonthSummary(flowDays, monthKey, flowPayload?.throughDate ?? todayKey);
  const showPartialPeriodNote = metric !== "invest" && flowPayload?.fullCoverageStart != null && `${monthKey}-01` < flowPayload.fullCoverageStart;
  const maxAmount = summary.maxAmount ?? 0;

  const investView = buildInvestMonthView(investData?.days ?? [], data.months, monthKey, todayKey, INVEST_DAILY_ERA_START_CLIENT);
  const viewYear = metric === "invest" ? investView.year : model.year;
  const viewMonth = metric === "invest" ? investView.month : model.month;

  const selectedFlowDay = selectedDate && metric !== "invest" ? flowDays.find((day) => day.date === selectedDate) ?? null : null;
  const selectedIncomeDay = selectedDate && metric === "income" ? incomeData?.days.find((day) => day.date === selectedDate) ?? null : null;
  const selectedInvestDay = selectedDate && metric === "invest" ? investData?.days.find((day) => day.date === selectedDate) ?? null : null;
  const selectedNetWorth = selectedDate ? data.archNetWorthSeries.find((point) => point.date === selectedDate)?.total ?? null : null;
  const detail = selectedDate && metric === "spend" ? buildSpendDayDetail(selectedFlowDay, selectedNetWorth) : null;

  const metricLabel = metric === "spend" ? "花销" : metric === "income" ? "入账" : "投资收益·损失";
  const titleMeta = metric === "invest"
    ? `日粒度自 ${INVEST_DAILY_ERA_START_CLIENT} · 此前月度`
    : flowPayload
      ? `覆盖 ${flowPayload.coverageStart} 至 ${flowPayload.throughDate}`
      : "暂无数据";
  const caliberNote = metric === "spend"
    ? "日花销为 Plaid 交易日流口径；月度记录为 Firance 月度快照，仅作对账存档。"
    : metric === "income"
      ? "入账口径：外部流入（收入＋退款），排除账户间转移与贷款相关流；覆盖与花销同窗。"
      : `投资收益·损失口径：当日投资价值变化 − 当日净投入；日粒度自 ${INVEST_DAILY_ERA_START_CLIENT} 起，此前只有月度值，不摊分到日。`;

  return (
    <section className="section-block spend-cal-section" id="spend-calendar" aria-label="日历（花销 / 入账 / 投资收益·损失）">
      <Provenance id="calendar" currentMissing={[!daily?"日花销缺失":"", !incomeData?"日入账缺失":"", !investData?"日投资缺失":""]} />
      <SectionTitle title={metric === "spend" ? "日花销" : metricLabel} meta={titleMeta} />
      <div className="spend-cal__metrics">
        <div className="range-control" role="group" aria-label="日历指标切换">
          {([["spend", "花销"], ["income", "入账"], ["invest", "投资收益·损失"]] as Array<[CalendarMetric, string]>).map(([key, label]) => (
            <button key={key} type="button" className={metric === key ? "active" : ""} onClick={() => switchMetric(key)} aria-pressed={metric === key}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="spend-cal__nav">
        <button type="button" className="spend-cal__nav-button" onClick={() => goMonth(-1)} disabled={!canPrev} aria-label="前月">‹ 前月</button>
        <h3 className="spend-cal__title">{viewYear} 年 {viewMonth} 月</h3>
        <button type="button" className="spend-cal__nav-button" onClick={() => goMonth(1)} disabled={!canNext} aria-label="后月">后月 ›</button>
        <button type="button" className="spend-cal__nav-button" onClick={() => { setMonthKey(currentMonthKey); setSelectedDate(null); }} aria-label="回到本月">回到本月</button>
      </div>
      {metric === "invest" && !investData ? <DataState kind="partial">月度投资记录照常按已有口径显示；日投资数据集未取得（原因未随响应记录），日粒度收益·损失无法判断，不摊分月度值。</DataState> : null}
      {showPartialPeriodNote ? (
        <p className="fact-card__note">部分覆盖期间 · 全覆盖自 {flowPayload?.fullCoverageStart}</p>
      ) : null}
      {metric === "invest" ? (
        investView.mode === "daily" ? (
          <p className="spend-cal__summary">
            已记录日收益·损失小计 {signedPreciseCurrency(investView.total ?? 0)}（已记录 {investView.dailyCount} 天 · {investView.dailyFirstDate} 至 {investView.dailyLastDate}）{" · "}日均（按已记录 {investView.dailyCount} 天）{investView.average == null ? "—" : signedPreciseCurrency(investView.average)}{" · "}最高单日 {investView.maxAmount == null || investView.maxDate == null ? "—" : `${signedPreciseCurrency(investView.maxAmount)}（${investView.maxDate}）`}
          </p>
        ) : investView.mode === "monthly" && investView.monthlyInterval ? (
          <p className="spend-cal__summary">
            本月收益·损失 {signedPreciseCurrency(investView.monthlyTotal ?? 0)}（{investIntervalRange(investView.monthlyInterval)} · 完整自然月）
          </p>
        ) : investView.mode === "interval" ? (
          <>
            {investView.intervals.map((iv) => (
              <p key={iv.endKey} className="spend-cal__summary">
                {iv.amount != null ? (
                  <>区间收益·损失 {signedPreciseCurrency(iv.amount)}（{investIntervalRange(iv)}）· 非完整自然月</>
                ) : (
                  <>区间收益待核对（{investIntervalRange(iv)}）{iv.conflict ? "：同日数值冲突" : iv.reason ? `：${iv.reason}` : ""}</>
                )}
              </p>
            ))}
          </>
        ) : investView.mode === "pending" ? (
          <>
            {investView.intervals.map((iv) => (
              <p key={iv.endKey} className="spend-cal__summary">
                该月收益待核对（{investIntervalRange(iv)}）{iv.conflict ? "：同日数值冲突" : iv.reason ? `：${iv.reason}` : ""}
              </p>
            ))}
          </>
        ) : (
          <DataState kind="filtered">当前选择的 {monthKey} 没有可显示的投资收益·损失记录；这不表示其它月份没有数据，可切换月份。</DataState>
        )
      ) : flowPayload && summary.count === 0 ? (
        <DataState kind="filtered">当前选择的 {monthKey} 在已取得的{metricLabel}覆盖中没有日记录；不把无记录月份合计成 0，可切换月份。</DataState>
      ) : flowPayload ? (
        <p className="spend-cal__summary">
          {metric === "income" ? "本月入账合计" : "本月已发生合计"} {currency.format(summary.total)}
          {summary.isThroughMonth ? `（截至 ${summary.throughDate}）` : ""}
          {" · "}日均 {summary.average == null ? "—" : currency.format(summary.average)}
          {" · "}最高单日 {summary.maxAmount == null || summary.maxDate == null ? "—" : `${currency.format(summary.maxAmount)}（${summary.maxDate}）`}
        </p>
      ) : (
        <DataState kind="partial">日历框架与其它指标保留；{metricLabel}数据集未取得（响应未记录是尚未写入、旧数据层不可用还是已存行不可解析），本月合计、日均与最高单日无法判断，不按 0。</DataState>
      )}
      <div className="spend-cal" role="grid" aria-label={`${viewYear} 年 ${viewMonth} 月${metricLabel}日历`}>
        <div className="spend-cal__weekdays" aria-hidden="true">
          {["一", "二", "三", "四", "五", "六", "日"].map((label) => (
            <span key={label} className="spend-cal__weekday">{label}</span>
          ))}
        </div>
        <div className="spend-cal__grid">
          {metric === "invest" ? investView.cells.map((cell, index) => {
            if (cell.isBlank || cell.date == null || cell.day == null) {
              return <div key={`blank-${index}`} className="spend-cal__cell spend-cal__cell--blank" aria-hidden="true" />;
            }
            const isSelected = selectedDate === cell.date;
            const amountText = cell.mode === "future" ? "" : cell.mode === "daily" ? signedCompactCurrency(cell.pnl ?? 0) : cell.mode === "monthly-only" ? "仅月度" : "—";
            const inner = (
              <>
                <span className="spend-cal__day">{cell.day}</span>
                <span className="spend-cal__amount">{amountText}</span>
                <span className="spend-cal__marks">
                  {cell.isToday ? <span className="spend-cal__mark">今天</span> : null}
                  {isSelected ? <span className="spend-cal__mark">已选</span> : null}
                </span>
              </>
            );
            const className = [
              "spend-cal__cell",
              cell.isToday ? "spend-cal__cell--today" : "",
              isSelected ? "spend-cal__cell--selected" : "",
              cell.mode === "future" ? "spend-cal__cell--future" : "",
            ].filter(Boolean).join(" ");
            if (cell.mode === "daily" || cell.mode === "monthly-only") {
              return (
                <button
                  key={cell.date}
                  type="button"
                  className={className}
                  aria-pressed={isSelected}
                  aria-label={cell.mode === "daily" ? `${cell.date} 投资收益·损失 ${signedPreciseCurrency(cell.pnl ?? 0)}${cell.isToday ? "，今天" : ""}` : `${cell.date} 仅月度数据${cell.isToday ? "，今天" : ""}`}
                  onClick={() => setSelectedDate((previous) => (previous === cell.date ? null : cell.date))}
                >
                  {inner}
                </button>
              );
            }
            return (
              <div key={cell.date} className={className} aria-label={cell.mode === "future" ? `${cell.date} 未来日期` : `${cell.date} 无数据`}>
                {inner}
              </div>
            );
          }) : model.cells.map((cell, index) => {
            if (cell.isBlank || cell.date == null || cell.day == null) {
              return <div key={`blank-${index}`} className="spend-cal__cell spend-cal__cell--blank" aria-hidden="true" />;
            }
            const isSelected = selectedDate === cell.date;
            const amountText = cell.isFuture ? "" : cell.hasData ? compactCurrency.format(cell.amount ?? 0) : "—";
            const intensity = cell.hasData && (cell.amount ?? 0) > 0 && maxAmount > 0
              ? 8 + Math.round(((cell.amount ?? 0) / maxAmount) * 20)
              : 0;
            const cellStyle = intensity > 0 ? { background: `color-mix(in srgb, var(--accent) ${intensity}%, transparent)` } : undefined;
            const inner = (
              <>
                <span className="spend-cal__day">{cell.day}</span>
                <span className="spend-cal__amount">{amountText}</span>
                <span className="spend-cal__marks">
                  {cell.isToday ? <span className="spend-cal__mark">今天</span> : null}
                  {cell.partial ? <span className="spend-cal__mark">◑ 部分</span> : null}
                  {isSelected ? <span className="spend-cal__mark">已选</span> : null}
                </span>
              </>
            );
            const className = [
              "spend-cal__cell",
              cell.isToday ? "spend-cal__cell--today" : "",
              isSelected ? "spend-cal__cell--selected" : "",
              cell.isFuture ? "spend-cal__cell--future" : "",
            ].filter(Boolean).join(" ");
            if (cell.hasData && !cell.isFuture) {
              return (
                <button
                  key={cell.date}
                  type="button"
                  className={className}
                  style={cellStyle}
                  aria-pressed={isSelected}
                  aria-label={`${cell.date} ${metricLabel} ${currency.format(cell.amount ?? 0)}${cell.partial ? "，部分覆盖" : ""}${cell.isToday ? "，今天" : ""}`}
                  onClick={() => setSelectedDate((previous) => (previous === cell.date ? null : cell.date))}
                >
                  {inner}
                </button>
              );
            }
            return (
              <div key={cell.date} className={className} aria-label={cell.isFuture ? `${cell.date} 未来日期` : `${cell.date} 无数据`}>
                {inner}
              </div>
            );
          })}
        </div>
      </div>
      {detail && detail.hasData && detail.date ? (
        <div className="spend-cal__detail" aria-label="日花销详情">
          <h4>{dateLabel.format(new Date(`${detail.date}T00:00:00`))}</h4>
          <p>已入账 {currencyPrecise.format(detail.posted ?? 0)} · 已入账 {detail.spendCount} 笔</p>
          {detail.pending > 0 ? <p>待入账 {currencyPrecise.format(detail.pending)} · {detail.pendingCount} 笔</p> : null}
          {detail.categories.length > 0 ? detail.categories.map((cat) => (
            <p key={cat.key}>{cat.label} · {currencyPrecise.format(cat.amount)}</p>
          )) : <p>当日无已入账花销分类</p>}
          {detail.unclassifiedCount > 0 ? <p>未分类 {detail.unclassifiedCount} 笔待确认</p> : null}
          {detail.partial ? <p>部分覆盖：当日为部分覆盖，金额可能不完整。</p> : null}
          <p>{detail.hasNetWorth ? `当日净值 ${currency.format(detail.netWorth ?? 0)}` : "当日净值暂无记录"}</p>
        </div>
      ) : null}
      {metric === "income" && selectedIncomeDay ? (
        <div className="spend-cal__detail" aria-label="入账详情">
          <h4>{dateLabel.format(new Date(`${selectedIncomeDay.date}T00:00:00`))}</h4>
          <p>入账合计 {currencyPrecise.format(selectedIncomeDay.total)} · {selectedIncomeDay.incomeCount} 笔</p>
          {selectedIncomeDay.pending > 0 ? <p>待入账 {currencyPrecise.format(selectedIncomeDay.pending)} · {selectedIncomeDay.pendingCount} 笔</p> : null}
          {selectedIncomeDay.sources.length > 0 ? selectedIncomeDay.sources.map((src) => (
            <p key={src.key}>{incomeSourceLabel(src.key)} · {currencyPrecise.format(src.amount)}</p>
          )) : <p>当日无入账来源</p>}
          {selectedIncomeDay.partial ? <p>部分覆盖：当日为部分覆盖，金额可能不完整。</p> : null}
          <p>{selectedNetWorth != null ? `当日净值 ${currency.format(selectedNetWorth)}` : "当日净值暂无记录"}</p>
        </div>
      ) : null}
      {metric === "invest" && selectedDate ? (
        <div className="spend-cal__detail" aria-label="投资收益·损失详情">
          <h4>{dateLabel.format(new Date(`${selectedDate}T00:00:00`))}</h4>
          {selectedInvestDay ? (
            <>
              <p>收益·损失 {signedPreciseCurrency(selectedInvestDay.pnl)}</p>
              <p>当日价值变化 {signedPreciseCurrency(selectedInvestDay.valueChange)}</p>
              <p>当日净投入 {signedPreciseCurrency(selectedInvestDay.netFlow)}</p>
            </>
          ) : investView.monthlyInterval != null && investView.monthlyTotal != null ? (
            <>
              <p>本月收益·损失（月度）{signedPreciseCurrency(investView.monthlyTotal)} · {investIntervalRange(investView.monthlyInterval)}</p>
              <p>日粒度自 {INVEST_DAILY_ERA_START_CLIENT} 起；此前只有月度值，不摊分到日。</p>
            </>
          ) : investView.intervals.length > 0 ? (
            <>
              {investView.intervals.map((iv) => (
                <p key={iv.endKey}>
                  {iv.amount != null
                    ? `区间收益·损失 ${signedPreciseCurrency(iv.amount)}（${investIntervalRange(iv)}）· 非完整自然月`
                    : `区间收益待核对（${investIntervalRange(iv)}）${iv.conflict ? "：同日数值冲突" : iv.reason ? `：${iv.reason}` : ""}`}
                </p>
              ))}
            </>
          ) : (
            <p>当日暂无投资收益·损失记录</p>
          )}
        </div>
      ) : null}
      <p className="fact-card__note" style={{ marginTop: 10 }}>{caliberNote}</p>
    </section>
  );
}

// F2.1: the top summary strip of the overview tab — at most
// three fact cards （净资产变化 / 现金覆盖变化 / 当月支出进度）
// rendered above the conclusion card, each built by its pure
// F2.1 builder above and each judging comparability on its
// own facts. The cash-coverage change passes the payload's
// F-COMPARE-001 previousCoverageMonths (the prior snapshot's
// own coverage, stamped server-side at save time): pre-fix
// payloads carry null there and the card honestly reads
// 暂无可比 for the change instead of inventing a comparison
// value. The strip is display-only (no control, nothing to
// tap), and the FIRE one-liner below keeps its own
// 「线性估算，不含投资回报」 line.
function TopSummaryCards({
  data,
  current,
  coverage,
  spendBasis,
  trialActive,
}: {
  data: Dashboard;
  current: Month;
  coverage: ReturnType<typeof emergencyCoverage>;
  spendBasis: ReturnType<typeof completeSpendBasis>;
  trialActive: boolean;
}) {
  const cards = [
    netWorthSummaryCard(data.live.weeklyDelta, data.live.netWorth, data.asOf, data.accounts, data.previousSnapshotAsOf),
    // F-COMPARE-001: while the on-page trial is active the
    // current figure is a trial-scope re-sum, which has no
    // comparable stored previous — the change stays 暂无可比
    // (previous passed as null) rather than comparing a trial
    // figure against the full-scope snapshot fact.
    cashCoverageSummaryCard(coverage.months, trialActive ? null : data.previousCoverageMonths, coverage.cashAmount, spendBasis.averageMonthlySpend, spendBasis.usedMonthKeys, coverage.reason, trialActive, data.previousSnapshotAsOf),
    monthSpendProgressCard(current.totalSpend, current.snapshotDate || current.key, current.integrity, spendBasis.averageMonthlySpend, spendBasis.usedMonths, spendBasis.missingMonths, spendBasis.usedMonthKeys),
  ];
  return (
    <section className="summary-cards" aria-label="顶部摘要：净资产变化、现金覆盖变化、当月支出进度">
      <Provenance id="summaryCards" currentMissing={[data.live.weeklyDelta==null?"无可比快照":"", coverage.reason??"", spendBasis.missingMonths?`有效完整月缺 ${spendBasis.missingMonths} 个`:""]} />
      {cards.map((card) => (
        <article className="summary-card" key={card.title}>
          <div className="summary-card__heading">
            <h3>{card.title}</h3>
            {card.direction != null ? (
              <span className="summary-card__direction">{card.directionGlyph} {card.direction}</span>
            ) : null}
          </div>
          <p className="summary-card__value">{card.valueLine}</p>
          <p className="summary-card__meta">{card.compareLine}</p>
          <p className="summary-card__meta">{card.sourceLine}</p>
        </article>
      ))}
    </section>
  );
}

// F-DASH-P0-4 overview upgrade (purely additive): the dual
// net-worth hero, the fact action bar, the TWR/MWR return
// pair with its three-factor split, and the Plaid freshness
// line. Every figure is computed SERVER-side by the pure
// overviewUpgrade module and rides getDashboard's additive
// `overviewUpgrade` field; these components render it
// verbatim and compute nothing. Missing components read
// 暂无可比数据 / 暂无可比 / 新鲜度未核实 — never a filled-in
// number. Meaning rides on symbol + text + digits together,
// never on colour alone.
export type OverviewUpgradeData = NonNullable<ApiResponse<typeof api, "getDashboard">["overviewUpgrade"]>;

const freshnessTimeLabel = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

function OverviewFreshnessLine({ view }: { view: OverviewUpgradeData }) {
  const freshness = view.freshness;
  const priceRange =
    freshness.priceDateMin != null && freshness.priceDateMax != null
      ? `持仓价格日期 ${freshness.priceDateMin.slice(5)} 至 ${freshness.priceDateMax.slice(5)}`
      : "持仓价格日期未收录";
  const pulled =
    freshness.generatedAt != null
      ? `数据拉取时间 ${freshnessTimeLabel.format(new Date(freshness.generatedAt))}`
      : "数据拉取时间未收录";
  const volPanel =
    freshness.volPanelAsOf != null ? `vol_panel asof ${freshness.volPanelAsOf}` : "vol_panel asof 未收录";
  return (
    <>
    <p className="overview-freshness" aria-label="数据新鲜度">
      {freshness.verified ? "● " : `○ ${freshness.unverifiedText} · `}
      {priceRange} · {pulled} · {volPanel}
    </p>
    <Provenance id="freshness" currentMissing={[freshness.priceDateMin==null||freshness.priceDateMax==null?"持仓价格日期未收录":"", freshness.generatedAt==null?"拉取时间未收录":"", freshness.volPanelAsOf==null?"vol_panel asof 未收录":""]} />
    </>
  );
}

function DualNetWorthHero({ dual }: { dual: OverviewUpgradeData["dualNetWorth"] }) {
  return (
    <section className="dual-hero" aria-label="双净值">
      <Provenance id="dual" currentMissing={[dual.investable==null?"可投资净值不可用":"", dual.total==null?"总净值不可用":"", dual.homeValue==null?"无单独自住房估值行":""]} />
      <div className="dual-hero__main">
        <h3>可投资净值</h3>
        <strong>{dual.investableAvailable && dual.investable != null ? currency.format(dual.investable) : "暂无可比数据"}</strong>
        <p>{dual.investableNote}</p>
      </div>
      <div className="dual-hero__side">
        <h3>总净值</h3>
        <span className="dual-hero__total">{dual.totalAvailable && dual.total != null ? currency.format(dual.total) : "暂无可比数据"}</span>
        <p>{dual.totalNote}</p>
      </div>
      {dual.investable == null || dual.total == null || dual.difference == null || dual.bankDeposits == null || dual.loans == null ? <DataState kind="partial">已有净值照常显示；缺失：{[dual.investable == null ? "可投资净值" : "", dual.total == null ? "总净值" : "", dual.bankDeposits == null ? "银行存款" : "", dual.loans == null ? "负债" : "", dual.difference == null ? "差额拆分" : ""].filter(Boolean).join("、")}。缺失结论无法判断，不按 0。</DataState> : null}
      {dual.difference != null && dual.bankDeposits != null && dual.loans != null ? (
        <p className="dual-hero__diff">
          差额 {signedCurrency(dual.difference)}：银行存款 {currency.format(dual.bankDeposits)}
          {dual.homeValue != null ? ` + 自住房估值 ${currency.format(dual.homeValue)}` : ""} − 负债 {currency.format(dual.loans)}
        </p>
      ) : null}
    </section>
  );
}

// The action bar renders NOTHING when no fact qualifies —
// no empty block, no placeholder.
function OverviewActionBar({ items }: { items: OverviewUpgradeData["actions"] }) {
  if (items.length === 0) return <section className="overview-actions" aria-label="行动条"><Provenance id="actionBar" /><DataState kind="empty">行动条读取成功，但当前确实没有符合既有事实条件的事项；这不证明各数据源齐备。</DataState></section>;
  return (
    <section className="overview-actions" aria-label="行动条">
      <Provenance id="actionBar" />
      <ul className="overview-actions__list">
        {items.map((item, index) => (
          <li className="overview-action" key={`${item.kind}-${index}`}>
            <span className="overview-action__symbol" aria-hidden="true">{item.symbol}</span>
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReturnMetricsSection({ view }: { view: OverviewUpgradeData }) {
  const returns = view.returns;
  const factors = view.factors;
  const interval =
    returns.startDate != null && returns.endDate != null
      ? `计算区间 ${returns.startDate} 至 ${returns.endDate} · ${returns.days} 天`
      : "计算区间未收录";
  return (
    <section className="return-metrics" aria-label="回报口径">
      <Provenance id="returns" currentMissing={[returns.twr==null?"TWR 不可得":"", returns.mwr==null?"MWR 不可得":"", factors.totalReturn==null?"区间总回报不可得":""]} />
      <h3>回报口径</h3>
      <div className="return-metrics__pair">
        <div className="return-metric">
          <span className="return-metric__label">时间加权回报率 TWR</span>
          <strong>{returns.twr != null ? `${trendIndicator(returns.twr)} ${percent.format(returns.twr)}` : "暂无可比"}</strong>
          <p>{returns.twrNote}</p>
        </div>
        <div className="return-metric">
          <span className="return-metric__label">资金加权回报率 MWR</span>
          <strong>{returns.mwr != null ? `${trendIndicator(returns.mwr)} ${percent.format(returns.mwr)}` : "暂无可比"}</strong>
          <p>{returns.mwrNote}</p>
        </div>
      </div>
      <p className="return-metrics__interval">{interval}</p>
      {returns.twr == null || returns.mwr == null || factors.totalReturn == null || factors.factors.some((f) => f.amount == null) ? <DataState kind="partial">已有回报成分照常显示；缺失：{[returns.twr == null ? "TWR" : "", returns.mwr == null ? "MWR" : "", factors.totalReturn == null ? "区间总回报" : "", ...factors.factors.filter((f) => f.amount == null).map((f) => f.label)].filter(Boolean).join("、")}。对应回报与占比无法判断，不按 0 或 0%。</DataState> : null}
      <div className="return-factors" aria-label="回报三因子拆分">
        {factors.factors.map((factor) => (
          <div className="return-factor" key={factor.key}>
            <span className="return-factor__label">
              {factor.label}
              {factor.note != null ? <span className="return-factor__note">{factor.note}</span> : null}
            </span>
            <b>{factor.amount != null ? signedCurrency(factor.amount) : "暂无可比"}</b>
            <span className="return-factor__share">{factor.share != null ? `占比 ${percent.format(factor.share)}` : "占比 —"}</span>
          </div>
        ))}
        {factors.totalReturn != null ? (
          <p className="return-factors__total">区间总回报 {signedCurrency(factors.totalReturn)}</p>
        ) : null}
        {factors.difference != null && factors.differenceReason != null ? (
          <p className="return-factors__diff">勾稽差 {signedCurrency(factors.difference)} · {factors.differenceReason}</p>
        ) : null}
      </div>
    </section>
  );
}

// 「总览」 tab (owner ruling 1, restored 2026-10-24): kept
// short, conclusion first — F2.1 top summary strip (at most
// three fact cards) → F2.2 fact alerts (rendered only when
// at least one alert fires) → total-assets conclusion card →
// this month's 7 key metrics → data-anomaly strip (never
// folded) → one-line FIRE summary → net-worth daily series
// (with its near-7-day change row) → daily-spend summary strip
// (near-7-day row + coverage meta + 查看日历明细 jump).
function OverviewTab({
  data,
  refreshFailed,
  current,
  savingsRate,
  coverage,
  spendBasis,
  emergencyMonths,
  emergencyShortNote,
  anomalyMonths,
  excludedCashSources,
  overviewUpgrade,
  onOpenFireTab,
  onViewCalendar,
}: {
  data: Dashboard;
  refreshFailed: boolean;
  current: Month;
  savingsRate: number | null;
  coverage: ReturnType<typeof emergencyCoverage>;
  spendBasis: ReturnType<typeof completeSpendBasis>;
  emergencyMonths: number | null;
  emergencyShortNote: string | null;
  anomalyMonths: Month[];
  excludedCashSources: ReadonlySet<string>;
  overviewUpgrade: OverviewUpgradeData | null;
  onOpenFireTab: () => void;
  onViewCalendar: () => void;
}) {
  return (
    <>
      {!overviewUpgrade ? <DataState kind="partial">财务快照照常显示；总览升级视图未取得，数据新鲜度、双净值、行动条与 TWR/MWR 因此无法判断。响应未记录具体原因，不冒充真空态。</DataState> : null}
      {overviewUpgrade ? <OverviewFreshnessLine view={overviewUpgrade} /> : null}
      {overviewUpgrade ? <DualNetWorthHero dual={overviewUpgrade.dualNetWorth} /> : null}
      {overviewUpgrade ? <OverviewActionBar items={overviewUpgrade.actions} /> : null}
      <TopSummaryCards data={data} current={current} coverage={coverage} spendBasis={spendBasis} trialActive={excludedCashSources.size > 0} />
      <FactAlertsSection data={data} coverageMonths={coverage.months} trialActive={excludedCashSources.size > 0} />
      <TotalAssetsConclusionCard data={data} refreshFailed={refreshFailed} />
      <section className="metric-grid" aria-label="本月关键指标">
        <Provenance id="metrics" currentMissing={[current.totalSpend==null?"当月总支出待核对":"", coverage.reason??""]} />
        <Metric label="月收入" value={<span title={currency.format(current.income)}>{compactCurrency.format(current.income)}</span>} />
        <Metric label="月支出" value={current.totalSpend == null ? "—" : <span title={currency.format(current.totalSpend)}>{compactCurrency.format(current.totalSpend)}</span>} note={current.totalSpend == null ? `固定 ${compactCurrency.format(current.fixedSpend)} · 灵活支出待核对` : `固定 ${compactCurrency.format(current.fixedSpend)}`} />
        <Metric label="储蓄率" value={savingsRate == null ? "—" : <>{trendIndicator(savingsRate)} {percent.format(savingsRate)}</>} tone={valueTone(savingsRate)} />
        <Metric label="应急金覆盖" value={emergencyMonths == null ? "—" : `${number.format(emergencyMonths)} 个月`} note={emergencyShortNote ?? undefined} />
        <Metric label="投资" value={<span title={currency.format(data.live.investment)}>{compactCurrency.format(data.live.investment)}</span>} />
        <Metric label="可动用现金" value={coverage.cashAmount == null ? "—" : <span title={currency.format(coverage.cashAmount)}>{compactCurrency.format(coverage.cashAmount)}</span>} note={coverage.cashAmount == null ? (coverage.reason ?? "现金未提供") : `现金账户 ${coverage.selectedCount} 个${excludedCashSources.size > 0 ? " · 本页试算" : ""}`} />
        <Metric label="贷款" value={data.live.loans == null ? "—" : <span title={currency.format(data.live.loans)}>{compactCurrency.format(data.live.loans)}</span>} note={data.live.loans == null ? "◑ 部分数据：贷款缺失，不按 0" : undefined} />
      </section>
      {anomalyMonths.length > 0 ? (
        <div className="data-anomaly" role="note" aria-label="数据异常月份">
          <strong>数据异常</strong>
          <span>{anomalyMonths.map((month) => monthLabel.format(monthDate(month.key))).join("、")} · 不计入 FIRE 年支出</span>
        </div>
      ) : null}
      <section className="fire-teaser" aria-label="FIRE 进度摘要">
        <Provenance id="fireTeaser" currentMissing={[data.fire.completeMonthsUsed===0?"完整有效月为 0":""]} />
        <p>{fireSummaryLine(data.fire)}</p>
        <button type="button" onClick={onOpenFireTab}>查看完整 FIRE 面板</button>
      </section>
      {data.months.length > 0 || data.archNetWorthSeries.length > 0 ? (
        <div style={{ marginTop: 14 }}>
          <NetWorthDailySeries months={data.months} series={data.archNetWorthSeries} />
        </div>
      ) : null}
      {overviewUpgrade ? <ReturnMetricsSection view={overviewUpgrade} /> : null}
      <DailySpendSummaryStrip data={data} onViewCalendar={onViewCalendar} />
    </>
  );
}

// FIRE-TAB-001 (owner ruling 2026-10-25 00:16 PT): the full
// FIRE panel is its own tab (order 总览 / FIRE / 明细),
// presented expanded as the tab's main content — no fold.
// Content, caliber and formulas are exactly the panel that
// used to sit folded in the detail tab; only its location
// and expansion changed. The fire-panel id stays on the
// panel's root element for deep links.
function FireTab({ data, spendBasis }: { data: Dashboard; spendBasis: ReturnType<typeof completeSpendBasis> }) {
  return (
    <section className="fire-section section-block" id="fire-panel">
      <SectionTitle title="FIRE 进度" meta={data.fire.completeMonthsUsed > 0 ? `4% 规则 · 近 ${data.fire.completeMonthsUsed} 个完整有效月` : "4% 规则 · 完整月份不足"} />
      <FireProgress data={data} />
      <Provenance id="fire" currentMissing={[data.fire.completeMonthsUsed===0?"完整有效月为 0":data.fire.completeMonthsUsed<12?`完整有效月仅 ${data.fire.completeMonthsUsed} 个（目标 12）`:""]} />
      <FireAssumptionsPanel data={data} />
      <WhatIfPanel data={data} spendBasis={spendBasis} />
    </section>
  );
}

// ARCH-DEMO-001: the synthetic spend preview fold inside the
// 「明细」 tab. Renders ONLY the pure buildArchDemoPreview
// model over the hard-coded synthetic ledger — no production
// data flows in or out, and the demo controls cannot affect
// the net-worth card or any real figure on the page. Scenario
// and as-of state are page-local and never persisted.
const ARCH_DEMO_SCENARIOS: Array<{ key: ArchDemoScenario; label: string }> = [
  { key: "complete", label: "记录齐全" },
  { key: "history-unknown", label: "历史覆盖未知" },
  { key: "current-unknown", label: "当前覆盖未知" },
];
const ARCH_DEMO_AS_OF: Array<{ key: ArchDemoAsOf; label: string }> = [
  { key: "2026-10-15", label: "截至 2026-10-15" },
  { key: "2026-10-23", label: "截至 2026-10-23" },
];

function ArchDemoPreviewSection({ foldHint }: { foldHint: ReactNode }) {
  const [scenario, setScenario] = useState<ArchDemoScenario>("complete");
  const [asOfDate, setAsOfDate] = useState<ArchDemoAsOf>("2026-10-23");
  const [expandedTxn, setExpandedTxn] = useState<string | null>(null);
  const model = buildArchDemoPreview(scenario, asOfDate);
  const anomaly = model.anomaly;
  const changeScenario = (next: ArchDemoScenario) => {
    setScenario(next);
    setExpandedTxn(null);
  };
  return (
    <details className="evidence-fold" data-arch-demo="spend-preview">
      <summary>
        <span>合成预览 · 花销演示（F-ARCH-001）<span className="arch-demo-badge">合成数据 · 非生产</span></span>
        {foldHint}
      </summary>
      <div className="arch-demo">
        <Provenance id="archDemo" />
        <div className="arch-demo-switch arch-demo-switch--3" role="group" aria-label="演示场景">
          {ARCH_DEMO_SCENARIOS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={scenario === item.key ? "active" : ""}
              aria-pressed={scenario === item.key}
              onClick={() => changeScenario(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="arch-demo-switch arch-demo-switch--2" role="group" aria-label="演示截至日">
          {ARCH_DEMO_AS_OF.map((item) => (
            <button
              key={item.key}
              type="button"
              className={asOfDate === item.key ? "active" : ""}
              aria-pressed={asOfDate === item.key}
              onClick={() => setAsOfDate(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <section className="arch-demo-card" aria-label="花销演示卡">
          <h3>花销演示卡（合成）</h3>
          <div className="arch-demo-row">
            <span>已发生 spend</span>
            <b>
              {currency.format(model.occurred)}
              {model.storedSubtotal ? <span className="arch-demo-subtotal">已存小计</span> : null}
            </b>
          </div>
          {model.storedSubtotal ? (
            <p className="arch-demo-note">当前覆盖未知：上方金额为已存小计，未知部分未计入，不把未知当 0。</p>
          ) : null}
          <div className="arch-demo-row">
            <span>待入账交易（未计入已发生）</span>
            <b>{currency.format(model.pending)}</b>
          </div>
          <div className="arch-demo-row">
            <span>逐日累计（截至所选日）</span>
            <b>{currency.format(model.cumulative)}</b>
          </div>
          <p className="arch-demo-note">截至 {model.asOfDate} · 本卡为合成演示，不构成全账户历史余额重建。</p>
          <div className="arch-demo-txns">
            {model.transactions.map((txn) => {
              const expanded = expandedTxn === txn.id;
              return (
                <div className="arch-demo-txn" key={txn.id}>
                  <button
                    type="button"
                    className="arch-demo-txn__toggle"
                    aria-expanded={expanded}
                    aria-label={`展开合成交易 ${txn.id} 生命周期`}
                    onClick={() => setExpandedTxn(expanded ? null : txn.id)}
                  >
                    <span>{txn.id} · {txn.bucket === "occurred" ? "已发生" : "待入账"}</span>
                    <b>{currency.format(txn.amount)}</b>
                    <span className="fold-hint">{expanded ? "收起" : "展开"}</span>
                  </button>
                  {expanded ? (
                    <div className="arch-demo-txn__detail">
                      {txn.lifecycle.map((row) => (
                        <p key={`${row.date}-${row.status}`}>
                          {row.date} · {row.status === "pending" ? "待入账 pending" : "已入账 posted"} · {currency.format(row.amount)}
                        </p>
                      ))}
                      <p>{txn.lifecycleNote}</p>
                      <p>{txn.statusNote}</p>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
        <section className="arch-demo-card" aria-label="逐日事实（合成演示）">
          <h3>逐日事实 · 2026-10-01 至 {model.asOfDate}</h3>
          <ul className="arch-demo-days">
            {model.dailyFacts.map((fact) => (
              <li key={fact.date}>
                <span>{fact.date}</span>
                <b>
                  {fact.coverage === "unknown"
                    ? `已存 ${currency.format(fact.amount)} · 覆盖未知`
                    : fact.realZero
                      ? "0 · 真实 0（已覆盖，无 posted 花销）"
                      : currency.format(fact.amount)}
                </b>
              </li>
            ))}
          </ul>
        </section>
        <section className="arch-demo-card" aria-label="异常演示卡">
          <h3>异常演示卡（合成）</h3>
          <p className="arch-demo-note">{anomaly.caliberNote}</p>
          <p className="arch-demo-verdict">{anomaly.verdictText}</p>
          {anomaly.reason ? <p className="arch-demo-note">{anomaly.reason}</p> : null}
          <p className="arch-demo-note">采用基准月：{anomaly.adoptedMonthsNote}</p>
          {anomaly.comparisonType ? (
            <p className="arch-demo-note">
              比较类型：{anomaly.comparisonType} · 当前进度累计 {currency.format(anomaly.currentProgress)}
              {anomaly.baselineProgressMedian != null ? ` · 基准月同进度中位数 ${currency.format(anomaly.baselineProgressMedian)}` : ""}
              {anomaly.absoluteDeviation != null ? ` · 绝对偏差 ${currency.format(anomaly.absoluteDeviation)}` : ""}
              {anomaly.relativeDeviation != null ? ` · 相对偏差 ${percent.format(anomaly.relativeDeviation)}` : ""}
              {anomaly.baselineDailyMedian != null ? ` · 基准日中位数 ${currency.format(anomaly.baselineDailyMedian)}` : ""}
            </p>
          ) : null}
        </section>
        <p className="arch-demo-note">净资产卡不受本演示控件影响，仍显示自身最新已知值与两层日期。</p>
      </div>
    </details>
  );
}

// F3.2 订阅与周期支出 panel: facts only, rendered from the
// dashboard's recurringCharges (inferred server-side at ingest
// from the refresh transactions). No buttons and no actions of
// any kind — display and reminder only. Rows are >=44px tall;
// price movement is carried by glyph + text + amount + percent.
function RecurringChargesPanel({ charges }: { charges: RecurringChargeRow[] }) {
  return (
    <section className="recurring-panel" aria-label="订阅与周期支出">
      <Provenance id="recurring" currentMissing={[charges.length===0?"暂无识别结果":""]} />
      <div className="recurring-panel__heading">
        <h2>订阅与周期支出</h2>
        <span>{charges.length > 0 ? `${charges.length} 项 · 年化合计 ${currencyPrecise.format(recurringAnnualizedTotal(charges))}` : "暂无识别结果"}</span>
      </div>
      <p className="recurring-panel__note">基于历史交易推断的周期性扣费，仅供核对</p>
      <p className="recurring-panel__note">只做事实展示，不提供代取消/代谈判操作</p>
      {charges.length === 0 ? (
        <DataState kind="empty">周期支出读取成功，但确实没有证据充足的识别结果；下次刷新后会按最新交易重新推断。</DataState>
      ) : (
        <div className="recurring-list">
          {charges.map((charge) => (
            <div className="recurring-row" key={charge.normalizedMerchant}>
              <div className="recurring-row__main">
                <strong>{charge.merchant}</strong>
                <span>{recurringCadenceLabel(charge.cadence)} · 最近一次 {currencyPrecise.format(charge.latestAmount)} · 共 {charge.occurrences} 笔</span>
              </div>
              <div className="recurring-row__facts">
                <span>年化成本 <b className="font-num">{currencyPrecise.format(charge.annualizedCost)}</b></span>
                <span>最近价格变化 <b>{recurringPriceChangeText(charge)}</b></span>
                <span>下次预计扣费日 <b className="font-num">{dateLabel.format(monthDate(charge.nextExpectedDate))}</b></span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// F3.3 未来现金流预测 panel: renders ONLY the server-computed
// forecast (dashboard.cashFlowForecast) — the client never
// re-derives balances; the 90/60/30 range switch is a pure
// array slice of the stored days, and the visible low point is
// read off that same slice. No verdict words （充足/不足） are
// emitted anywhere: curve, numbers and stated assumptions only.
// Meaning rides on glyph + text + numbers (▼ low point, ＋/−
// signs, the word 预测 next to the dashed line), never colour.
export type CashFlowForecastData = NonNullable<Dashboard["cashFlowForecast"]>;
export type CashFlowForecastDay = CashFlowForecastData["days"][number];

export function forecastVisibleLowPoint(days: CashFlowForecastDay[]): { date: string; balance: number } | null {
  let low: { date: string; balance: number } | null = null;
  for (const day of days) {
    if (!low || day.balance < low.balance) low = { date: day.date, balance: day.balance };
  }
  return low;
}

export function forecastChartPoints(
  days: CashFlowForecastDay[],
  startBalance: number,
  width: number,
  height: number,
  padX: number,
  padTop: number,
  padBottom: number,
): { points: string; lowX: number; lowY: number; startY: number } {
  const balances = days.map((day) => day.balance);
  let min = Math.min(startBalance, ...balances);
  let max = Math.max(startBalance, ...balances);
  if (min === max) { min -= 1; max += 1; }
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const x = (index: number) => padX + (days.length <= 1 ? innerW / 2 : (index / (days.length - 1)) * innerW);
  const y = (value: number) => padTop + (1 - (value - min) / (max - min)) * innerH;
  const points = days.map((day, index) => `${x(index).toFixed(1)},${y(day.balance).toFixed(1)}`).join(" ");
  const low = forecastVisibleLowPoint(days);
  const lowIndex = low ? days.findIndex((day) => day.date === low.date) : -1;
  return {
    points,
    lowX: lowIndex >= 0 ? x(lowIndex) : 0,
    lowY: low ? y(low.balance) : 0,
    startY: y(startBalance),
  };
}

function CashFlowForecastPanel({ forecast }: { forecast: Dashboard["cashFlowForecast"] }) {
  const [rangeDays, setRangeDays] = useState<30 | 60 | 90>(90);
  if (!forecast) {
    return (
      <section className="forecast-panel" aria-label="未来现金流预测">
        <Provenance id="forecast" currentMissing={[!forecast?"预测数据缺失":""]} />
        <div className="recurring-panel__heading">
          <h2>未来现金流预测</h2>
          <span>◑ 部分数据</span>
        </div>
        <p className="forecast-disclaimer">基于历史周期推断，不构成承诺</p>
        <DataState kind="partial">已存财务快照照常显示；未来现金流预测字段未取得（响应未记录是旧快照未生成还是输入不足），未来 90 天余额与低点无法判断。下一次成功刷新后再查看。</DataState>
      </section>
    );
  }
  const visibleDays = forecast.days.slice(0, rangeDays);
  const low = forecastVisibleLowPoint(visibleDays);
  const lastDay = visibleDays[visibleDays.length - 1];
  const chartWidth = 640;
  const chartHeight = 200;
  const chart = forecastChartPoints(visibleDays, forecast.startBalance, chartWidth, chartHeight, 10, 20, 24);
  const landingDays = visibleDays.filter((day) => day.items.length > 0);
  return (
    <section className="forecast-panel" aria-label="未来现金流预测">
        <Provenance id="forecast" currentMissing={[!forecast?"预测数据缺失":""]} />
      <div className="recurring-panel__heading">
        <h2>未来现金流预测</h2>
        <span>未来 {rangeDays} 天 · 起点 {dateLabel.format(monthDate(forecast.startDate))}</span>
      </div>
      <p className="forecast-disclaimer">基于历史周期推断，不构成承诺：曲线只按已识别的周期收支与当前存款余额推演，未计入临时收支、金额变动与未识别的周期项。</p>
      <div className="forecast-range" role="group" aria-label="预测范围">
        {([90, 60, 30] as const).map((days) => (
          <button
            key={days}
            type="button"
            className={rangeDays === days ? "active" : ""}
            aria-pressed={rangeDays === days}
            onClick={() => setRangeDays(days)}
          >
            未来 {days} 天
          </button>
        ))}
      </div>
      <p className="forecast-summary">
        今日存款余额 <b className="font-num">{currencyPrecise.format(forecast.startBalance)}</b>
        {lastDay ? <> · {rangeDays} 天后预计 <b className="font-num">{currencyPrecise.format(lastDay.balance)}</b></> : null}
        {low ? <> · <span className="forecast-lowpoint-text">▼ 预计低点 {dateLabel.format(monthDate(low.date))} · {currencyPrecise.format(low.balance)}</span></> : null}
      </p>
      <svg
        className="forecast-chart"
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        role="img"
        aria-label={low ? `未来 ${rangeDays} 天预计余额预测曲线，预计低点 ${dateLabel.format(monthDate(low.date))} ${currencyPrecise.format(low.balance)}` : `未来 ${rangeDays} 天预计余额预测曲线`}
      >
        <line x1="10" x2={chartWidth - 10} y1={chart.startY} y2={chart.startY} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="2 4" />
        <text x="10" y={Math.max(10, chart.startY - 5)} fontSize="10" fill="var(--dim)">今日余额 {currency.format(forecast.startBalance)}</text>
        <polyline points={chart.points} fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="6 4" strokeLinejoin="round" strokeLinecap="round" />
        <text x="10" y="14" fontSize="11" fontWeight="700" fill="var(--accent)">┄ 预测余额曲线</text>
        {low ? (
          <>
            <circle cx={chart.lowX} cy={chart.lowY} r="5" fill="var(--negative)" stroke="var(--surface)" strokeWidth="2" />
            <text x={chart.lowX} y={Math.max(12, chart.lowY - 10)} fontSize="12" fontWeight="700" fill="var(--negative)" textAnchor="middle">▼</text>
          </>
        ) : null}
        {visibleDays[0] ? <text x="10" y={chartHeight - 6} fontSize="10" fill="var(--dim)">{dateLabel.format(monthDate(visibleDays[0].date))}</text> : null}
        {lastDay ? <text x={chartWidth - 10} y={chartHeight - 6} fontSize="10" fill="var(--dim)" textAnchor="end">{dateLabel.format(monthDate(lastDay.date))}</text> : null}
      </svg>
      {forecast.assumptions.length === 0 ? (
        <DataState kind="empty">预测读取成功，但确实没有证据充足的周期收支假设；曲线只按当前存款余额平直延伸，下次刷新后重新推断。</DataState>
      ) : (
        <>
          <h3 className="forecast-subhead">预测假设（{forecast.assumptions.length} 项）</h3>
          <div className="forecast-assumptions">
            {forecast.assumptions.map((assumption) => (
              <div className="forecast-assumption" key={`${assumption.kind}-${assumption.merchant}`}>
                <div className="recurring-row__main">
                  <strong>{assumption.merchant}</strong>
                  <span>{assumption.kind === "income" ? "＋ 收入" : "− 支出"} · {assumption.cadenceLabel} · {signedCurrency(assumption.amount)}</span>
                </div>
                <div className="recurring-row__facts">
                  <span>下次预计 <b className="font-num">{dateLabel.format(monthDate(assumption.nextExpectedDate))}</b></span>
                  <span>{assumption.basisText}</span>
                </div>
              </div>
            ))}
          </div>
          <h3 className="forecast-subhead">预计落点（未来 {rangeDays} 天内）</h3>
          {landingDays.length === 0 ? (
            <DataState kind="filtered">当前选择的未来 {rangeDays} 天没有预计落点；假设本身仍在上方，可扩大范围。</DataState>
          ) : (
            <div className="forecast-landing-days">
              {landingDays.map((day) => (
                <div className="forecast-landing-day" key={day.date}>
                  <span className="font-num">{dateLabel.format(monthDate(day.date))}</span>
                  <span className="forecast-landing-day__items">
                    {day.items.map((item) => `${item.merchant} ${signedCurrency(item.amount)}`).join("；")}
                  </span>
                  <b className="font-num">{currencyPrecise.format(day.balance)}</b>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// F3.5 交易待复核队列：纯渲染服务端结果（getDashboard 的
// txReviewQueue 字段）——客户端不自行判定候选、不重算异常。
// 每行两个 owner 动作：确认为当前分类 / 改为新分类，两者都
// 经 saveCategoryRule 落成「商户 → 分类」规则；规则在服务端
// 读时应用，同商户交易随即自动归类并离开待复核列表。保存
// 失败时保留已输入文本并给出原因，可直接重试。分类只影响
// 本面板展示（见顶部免责声明）。
export type TxReviewQueueData = NonNullable<ApiResponse<typeof api, "getDashboard">["txReviewQueue"]>;

// F0.5 本体（服务端四源台账）: getDashboard 的 sourceLedger 字段
// 由服务端纯函数 buildSourceLedger 派生，客户端只渲染、不自算。
// 服务端字段缺失时（旧服务端）回退到既有客户端 sourceLedgerRows
// ——该函数保持现状，不在本轮改动。
export type SourceLedgerData = NonNullable<ApiResponse<typeof api, "getDashboard">["sourceLedger"]>;
export type SourceLedgerRowData = SourceLedgerData["rows"][number];
export type TxReviewCandidateRow = TxReviewQueueData["candidates"][number];
export type TxCategoryRuleRow = TxReviewQueueData["rules"][number];

export function txReviewFlagLabel(flag: TxReviewCandidateRow["flag"]): string {
  switch (flag) {
    case "UNCATEGORIZED": return "○ 待分类";
    case "CATEGORY_UNCERTAIN": return "◐ 存疑分类";
    case "AMOUNT_ANOMALY": return "▲ 金额异常";
  }
}

export function txReviewIssueText(issue: string | null): string {
  switch (issue) {
    case "forbidden": return "仅所有者可修改分类规则";
    case "missing_merchant": return "缺少商户名，无法保存规则";
    case "missing_category": return "分类不能为空";
    case "write_failed": return "保存失败，已保留输入，可重试";
    default: return "保存失败，已保留输入，可重试";
  }
}

function TxReviewCandidateItem({ candidate, onSaved }: { candidate: TxReviewCandidateRow; onSaved: (feedback: MutationFeedback) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [feedback, setFeedback] = useState<MutationFeedback | null>(null);
  const [failedCategory, setFailedCategory] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const merchantKey = candidate.normalizedMerchant;
  const confirmCategory = candidate.displayCategory ?? candidate.category ?? "UNCATEGORIZED";
  const merchantLabel = candidate.merchant ?? "—";

  const save = async (category: string) => {
    if (!merchantKey) {
      setFailedCategory(null);
      setFeedback({ kind: "error", text: "保存失败：该交易缺少商户名，无法建立分类规则；原样重试不会改变结果。" });
      return;
    }
    const trimmed = category.trim();
    if (!trimmed) {
      setFailedCategory(null);
      setFeedback({ kind: "error", text: "尚未保存：请先输入新的分类，再点「改为此分类」。" });
      return;
    }
    setFailedCategory(null);
    setFeedback({ kind: "saving", text: "正在保存分类规则…" });
    setSaving(true);
    try {
      const result = await api.saveCategoryRule({ normalizedMerchant: merchantKey, category: trimmed });
      if (result.ok !== true || !result.rule) {
        const terminal = result.issue === "forbidden" || result.issue === "missing_merchant" || result.issue === "missing_category";
        setFailedCategory(terminal ? null : trimmed);
        setFeedback({
          kind: "error",
          text: terminal
            ? `保存失败：${txReviewIssueText(result.issue)}；输入已保留，原样重试不会改变结果，请按原因修正或换所有者账号。`
            : `保存失败：${txReviewIssueText(result.issue)}；输入与本次分类已保留。`,
        });
      } else {
        // Success lives in the panel, so refetching/removing this
        // candidate row cannot erase the confirmation.
        onSaved({ kind: "saved", text: `已保存分类规则：${result.rule.normalizedMerchant} → ${result.rule.category}。` });
        setFeedback(null);
        setDraft("");
        await queryClient.invalidateQueries({ queryKey: ["finance-dashboard"] });
      }
    } catch {
      setFailedCategory(trimmed);
      setFeedback({ kind: "error", text: "保存请求未完成：输入与本次分类已保留，可原样重试。" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="tx-review-row">
      <div className="recurring-row__main">
        <strong>{merchantLabel}</strong>
        <span className={`tx-review-flag tx-review-flag--${candidate.flag.toLowerCase()}`}>{txReviewFlagLabel(candidate.flag)}</span>
        <span>{dateLabel.format(monthDate(candidate.date))} · {currencyPrecise.format(Math.abs(candidate.amount))}</span>
      </div>
      <p className="tx-review-reason">{candidate.reason}</p>
      <p className="tx-review-current">当前分类：{candidate.displayCategory ?? candidate.category ?? "—"}</p>
      {merchantKey ? (
        <div className="tx-review-actions">
          <button
            type="button"
            className="tx-review-confirm"
            disabled={saving}
            aria-label={`确认为当前分类：${merchantLabel} 归类为 ${confirmCategory}`}
            onClick={() => void save(confirmCategory)}
          >
            确认为当前分类
          </button>
          <input
            {...FIELDS.saveCategoryRule.category}
            type="text"
            className="tx-review-input"
            value={draft}
            disabled={saving}
            aria-label={`为 ${merchantLabel} 输入新的分类`}
            placeholder="输入新的分类"
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="button"
            className="tx-review-change"
            disabled={saving}
            aria-label={`把 ${merchantLabel} 改为输入的分类`}
            onClick={() => void save(draft)}
          >
            改为此分类
          </button>
        </div>
      ) : (
        <p className="tx-review-nomerchant">缺少商户名：可复核，但无法建立分类规则。</p>
      )}
      <MutationState feedback={feedback} onRetry={failedCategory ? () => void save(failedCategory) : undefined} />
    </div>
  );
}

function TxReviewQueuePanel({ queue }: { queue: TxReviewQueueData | null }) {
  const queryClient = useQueryClient();
  const [saveFeedback, setSaveFeedback] = useState<MutationFeedback | null>(null);
  const [deleteFeedback, setDeleteFeedback] = useState<MutationFeedback | null>(null);
  const [failedDelete, setFailedDelete] = useState<TxCategoryRuleRow | null>(null);
  const [deleteNeedsReload, setDeleteNeedsReload] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const deleteRule = async (rule: TxCategoryRuleRow) => {
    setFailedDelete(null);
    setDeleteNeedsReload(false);
    setDeleteFeedback({ kind: "saving", text: `正在删除规则：${rule.normalizedMerchant} → ${rule.category}…` });
    setDeletingId(rule.id);
    try {
      const result = await api.deleteCategoryRule({ id: rule.id });
      if (result.ok !== true) {
        const terminal = result.issue === "forbidden";
        setFailedDelete(terminal ? null : rule);
        setDeleteFeedback({
          kind: "error",
          text: terminal
            ? "删除失败：仅所有者可修改分类规则；规则仍保留，原样重试不会改变结果，请换所有者账号。"
            : `删除失败：${txReviewIssueText(result.issue)}；规则仍保留。`,
        });
      } else if (!result.deleted) {
        setDeleteNeedsReload(true);
        setDeleteFeedback({ kind: "error", text: "删除未确认：服务端未找到这条规则，可能已在别处删除；原样重试无意义，请重新读取列表确认。" });
      } else {
        // Panel-level state survives the deleted row unmounting.
        setDeleteFeedback({ kind: "saved", text: `已删除规则：${rule.normalizedMerchant} → ${rule.category}。` });
        await queryClient.invalidateQueries({ queryKey: ["finance-dashboard"] });
      }
    } catch {
      setFailedDelete(rule);
      setDeleteFeedback({ kind: "error", text: "删除请求未完成：规则选择已保留，可原样重试；若其实已删除，服务端会明确返回未找到。" });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="tx-review-panel" aria-label="交易待复核队列">
      <Provenance id="txReview" currentMissing={[queue==null?"队列暂不可用":""]} />
      <div className="recurring-panel__heading">
        <h2>交易待复核队列</h2>
        <span>{queue ? `待复核 ${queue.pendingTotal} 笔` : "◑ 部分数据"}</span>
      </div>
      <p className="tx-review-disclaimer">分类仅用于本看板展示；与 Firance 月度口径不一致时以 Firance 为准。</p>
      <MutationState feedback={saveFeedback} />
      {queue == null ? (
        <DataState kind="partial">财务快照照常显示；待复核队列未取得（响应未记录是旧数据层不可用还是队列读取未成功），待复核笔数与分类规则无法判断，不按 0 笔。下一次日花销同步成功后再查看。</DataState>
      ) : (
        <>
          {queue.autoClassifiedCount > 0 ? (
            <p className="recurring-panel__note">另有 {queue.autoClassifiedCount} 笔已按已生效规则自动归类，不再列入待复核。</p>
          ) : null}
          {queue.pendingTotal > queue.candidates.length ? (
            <p className="recurring-panel__note">待复核共 {queue.pendingTotal} 笔，下面只显示最近 {queue.candidates.length} 笔。</p>
          ) : null}
          {queue.candidates.length === 0 ? (
            <DataState kind="empty">待复核队列读取成功，当前确实没有待复核交易；分类缺失、泛类或金额异常交易会在日花销同步后出现。</DataState>
          ) : (
            <div className="tx-review-list">
              {queue.candidates.map((candidate) => (
                <TxReviewCandidateItem key={candidate.id} candidate={candidate} onSaved={setSaveFeedback} />
              ))}
            </div>
          )}
          <h3 className="forecast-subhead">已生效规则（{queue.rules.length} 条）</h3>
          <MutationState
            feedback={deleteFeedback}
            retryLabel={deleteNeedsReload ? "重新读取列表" : "原样重试"}
            onRetry={failedDelete ? () => void deleteRule(failedDelete) : deleteNeedsReload ? () => void queryClient.invalidateQueries({ queryKey: ["finance-dashboard"] }) : undefined}
          />
          {queue.rules.length === 0 ? (
            <DataState kind="empty">分类规则读取成功，但确实还没有已生效规则；在候选行确认或修改分类后会建立规则。</DataState>
          ) : (
            <div className="tx-review-rules">
              {queue.rules.map((rule) => (
                <div className="tx-review-rule" key={rule.id}>
                  <span className="tx-review-rule__map"><strong>{rule.normalizedMerchant}</strong> → {rule.category}</span>
                  <button
                    type="button"
                    className="tx-review-delete"
                    disabled={deletingId !== null}
                    aria-label={`删除规则 ${rule.normalizedMerchant} → ${rule.category}`}
                    onClick={() => void deleteRule(rule)}
                  >
                    {deletingId === rule.id ? "◐ 删除中…" : "删除规则"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

// 「明细」 tab: daily-spend Calendar first, then the four
// evidence folds, then the ledger folds （口径与来源说明 /
// trend + range / monthly records / F-ARCH account rows /
// snapshot account detail).
function DetailTab({
  data,
  current,
  coverage,
  excludedCashSources,
  onToggleCashSource,
  months,
  range,
  onSetRange,
  accountGroups,
  foldHint,
  savingsRateNote,
  emergencyNote,
  txReviewQueue,
}: {
  data: Dashboard;
  current: Month;
  coverage: ReturnType<typeof emergencyCoverage>;
  excludedCashSources: ReadonlySet<string>;
  onToggleCashSource: (source: string) => void;
  months: Month[];
  range: Range;
  onSetRange: (range: Range) => void;
  accountGroups: Array<[string, Account[]]>;
  foldHint: ReactNode;
  savingsRateNote: string;
  emergencyNote: string;
  txReviewQueue: TxReviewQueueData | null;
}) {
  return (
    <>
      <SpendCalendar data={data} />
      <div className="evidence-layer">
        <ArchDemoPreviewSection foldHint={foldHint} />
      </div>
      <div className="evidence-layer">
        <details className="evidence-fold">
          <summary><span>{cashScopeSummaryLine(coverage.cashAmount, coverage.selectedCount, coverage.reason)}</span>{foldHint}</summary>
          <AvailableCashPanel
            data={data}
            excludedSources={excludedCashSources}
            onToggle={onToggleCashSource}
            trialCashAmount={coverage.cashAmount}
          />
        </details>
        <details className="evidence-fold">
          <summary><span>资产 / 支出分布 — {distributionSummaryLine(data.live)}</span>{foldHint}</summary>
          <DistributionPanel current={current} live={data.live} />
        </details>
        <details className="evidence-fold">
          <summary><span>{investmentSummaryLine(data.investmentPerformance)}</span>{foldHint}</summary>
          <InvestmentPerformanceCard data={data} />
        </details>
        <details className="evidence-fold">
          <summary><span>{holdingsSummaryLine(data)}</span>{foldHint}</summary>
          <HoldingsSection data={data} />
        </details>
      </div>
      <div className="evidence-layer">
        <details className="evidence-fold">
          <summary><span>口径与来源说明 — 结论卡与指标口径原文</span>{foldHint}</summary>
          <ConclusionCaliberDetail data={data} savingsRateNote={savingsRateNote} emergencyNote={emergencyNote} />
        </details>
        <details className="evidence-fold">
          <summary><span>走势 — 月度趋势 · {data.months.length} 份快照（存档口径）</span>{foldHint}</summary>
          <section className="section-block">
            <div className="section-heading-row">
              <SectionTitle title="走势" meta={`${months.filter((month) => !month.flexibleSpendAnomaly).length} 个有效快照`} />
              <div className="range-control" aria-label="趋势时间范围">
                {(["6m", "12m", "year", "all"] as Range[]).map((item) => (
                  <button key={item} type="button" className={range === item ? "active" : ""} onClick={() => onSetRange(item)} aria-pressed={range === item}>
                    {item === "6m" ? "6月" : item === "12m" ? "12月" : item === "year" ? "今年" : "全部"}
                  </button>
                ))}
              </div>
            </div>
            <TrendCharts months={months} />
          </section>
        </details>
        <details className="evidence-fold">
          <summary><span>月度记录 — {data.months.length} 份 Firance 月度快照 · 对账存档</span>{foldHint}</summary>
          <section className="section-block">
            <SectionTitle title="月度记录" meta="Firance 月度快照 · 对账存档 · 点按展开" />
            <MonthlyRecords months={data.months} />
          </section>
        </details>
        {data.archNetWorth ? (
          <details className="evidence-fold">
            <summary><span>总资产账户明细 — {data.archNetWorth.rows.length} 个账户 · 新架构（F-ARCH-001）</span>{foldHint}</summary>
            <ArchAccountsDetail arch={data.archNetWorth} liveNetWorth={data.live.netWorth} weeklyDelta={data.live.weeklyDelta} previousSnapshotAsOf={data.previousSnapshotAsOf} />
          </details>
        ) : null}
        <details className="evidence-fold">
          <summary><span>账户明细 — {data.accounts.length} 条 · 快照 {data.sourceMonth}</span>{foldHint}</summary>
          <section className="accounts-section section-block">
            <Provenance id="accounts" currentMissing={[data.accounts.some(a=>!a.live)?"有账户沿用月度快照":""]} />
            <SectionTitle title="账户明细" meta={`快照 ${data.sourceMonth}`} />
            {data.accounts.length === 0 ? <DataState kind="empty">账户明细读取成功，但已存快照确实没有账户行；下一次成功同步后再查看。</DataState> : null}
            <div className="account-groups">
              {accountGroups.map(([institution, rows]) => (
                <div className="account-group" key={institution}>
                  <div className="account-group__heading"><span className="institution-icon" aria-hidden="true">{institution.slice(0, 1).toUpperCase()}</span><h3>{institution}</h3></div>
                  <div>
                    {rows.map((account) => {
                      const isLoan = account.type === "account" && account.value < 0;
                      return (
                        <div className="account-row" key={`${account.type}-${account.source}`}>
                          <div>
                            <strong>{account.label}</strong>
                            <span>{accountTypeLabel(account.type)}{isLoan ? " · 负债" : ""} · {account.live ? "同步读取" : "月度快照"}{account.mask ? ` ···${account.mask}` : ""}{account.type === "account" ? ` · 分类：${cashflowRoleLabel(account.cashflowRole ?? null)}` : ""}</span>
                          </div>
                          <b className="neutral">{isLoan ? `−${currencyPrecise.format(Math.abs(account.value))}` : currencyPrecise.format(account.value)}</b>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </details>
      </div>
      <RecurringChargesPanel charges={data.recurringCharges} />
      <CashFlowForecastPanel forecast={data.cashFlowForecast} />
      <TxReviewQueuePanel queue={txReviewQueue} />
    </>
  );
}

// DAILY-MERGE-001 corrected + FIRE-TAB-001 + TRADING-MERGE-001
// + F-DASH-P0-3: DashboardView is the state-holding parent
// shell for the five tabs （总览 / FIRE / 明细 / 交易 / 期权）. It
// owns the tab state (mount-time only, default 「总览」, never
// persisted), the trend range and the available-cash trial
// selection, so switching tabs never loses either; every
// feature keeps exactly one rendering home in exactly one tab.
// The 交易 tab renders only the trading dataset (getDashboard's
// optional `trading` field) and the 期权 tab only the
// server-computed options view (the additive `optionsTab`
// field) — none of the finance sections move.
function DashboardView({ data, refreshFailed, trading, tradingIngest, tradingObservations, txReviewQueue, optionsTab, overviewUpgrade }: { data: Dashboard; refreshFailed: boolean; trading: Record<string, unknown> | null; tradingIngest: TradingIngestStatusData | null; tradingObservations: TradingObservationsQueryState; txReviewQueue: TxReviewQueueData | null; optionsTab: OptionsTabData | null; overviewUpgrade: OverviewUpgradeData | null }) {
  const [activeTab, setActiveTab] = useState<"overview" | "fire" | "detail" | "trading" | "options">("overview");
  const [range, setRange] = useState<Range>("12m");
  // F1.1: the owner's available-cash trial selection. Page-local
  // state only — never persisted, never sent to the server.
  const [excludedCashSources, setExcludedCashSources] = useState<ReadonlySet<string>>(new Set());
  const toggleCashSource = (source: string) => {
    setExcludedCashSources((previous) => {
      const next = new Set(previous);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };
  // FIRE-TAB-001: the overview FIRE one-liner's button now
  // simply switches to the FIRE tab — the panel is expanded
  // there, so the old open-the-fold + scroll logic is gone.
  const openFireTab = () => {
    setActiveTab("fire");
  };
  const viewCalendar = () => {
    setActiveTab("detail");
    window.setTimeout(() => {
      document.getElementById("spend-calendar")?.scrollIntoView({ block: "start" });
    }, 80);
  };
  const months = useMemo(() => {
    if (range === "6m") return data.months.slice(-6);
    if (range === "12m") return data.months.slice(-12);
    if (range === "year") {
      const year = data.months.at(-1)?.key.slice(0, 4);
      return data.months.filter((month) => month.key.startsWith(year ?? ""));
    }
    return data.months;
  }, [data.months, range]);
  const current = data.months.at(-1);
  if (!current) return <DataState kind="partial">财务快照外壳已读取，但月度快照为空；总览、FIRE 与明细结论无法判断，不把未知金额写成 0。请完成一次成功同步后重新读取。</DataState>;

  const savingsRate = current.income > 0 && current.totalSpend != null ? (current.income - current.totalSpend) / current.income : null;
  // F0.5: when the latest month lacks income or spend provenance, the
  // rate is a recorded value only, not a complete-month savings rate.
  const savingsRateNote = current.incomeProven && current.spendProven
    ? "（收入 − 支出）÷ 收入"
    : "（收入 − 支出）÷ 收入；已记录值，收入/支出依据未齐，非完整月储蓄率";
  // F1.1: emergency coverage divides AVAILABLE CASH (only accounts
  // classified cash — never every positive balance) by the average
  // spend of the last 3 valid complete months only. With fewer
  // than 3 months, stale/missing cash, a non-positive spend basis
  // or an exclude-all trial, no coverage figure is produced — the
  // gap is stated, never 0-filled. A true cash 0 is a real 0.
  const spendBasis = completeSpendBasis(data.months);
  const coverage = emergencyCoverage(
    data.accounts,
    data.live.availableCash,
    data.live.availableCashStale ?? [],
    excludedCashSources,
    spendBasis,
  );
  const emergencyMonths = coverage.months;
  const emergencyNote = coverage.reason
    ?? `可动用现金 ${currency.format(coverage.cashAmount ?? 0)} ÷ 平均月支出 ${currency.format(spendBasis.averageMonthlySpend ?? 0)}（所用月份 ${spendBasis.usedMonthKeys.join("、")}）${excludedCashSources.size > 0 ? " · 本页试算" : ""}`;
  // OVERVIEW-TRIM-001: the overview metric keeps only a short
  // numeric note (the blocked reason, or the monthly-average
  // spend figure); the full caliber sentence lives in the
  // detail tab's 「口径与来源说明」 fold via emergencyNote.
  const emergencyShortNote = coverage.reason
    ?? (spendBasis.averageMonthlySpend != null ? `月均支出 ${currency.format(spendBasis.averageMonthlySpend)}` : null);
  const anomalyMonths = data.months.filter((month) => month.flexibleSpendAnomaly);
  const foldHint = (
    <>
      <span className="fold-hint fold-hint--open">展开</span>
      <span className="fold-hint fold-hint--close">收起</span>
    </>
  );
  const grouped = new Map<string, Account[]>();
  for (const account of data.accounts) {
    const institution = institutionName(account);
    grouped.set(institution, [...(grouped.get(institution) ?? []), account]);
  }
  const accountGroups = [...grouped.entries()].sort((a, b) => {
    const aTotal = a[1].reduce((sum, item) => sum + Math.abs(item.value), 0);
    const bTotal = b[1].reduce((sum, item) => sum + Math.abs(item.value), 0);
    return bTotal - aTotal;
  });

  return (
    <>
      <div className="view-tabs" role="tablist" aria-label="财务视图">
        <button type="button" role="tab" aria-selected={activeTab === "overview"} className={activeTab === "overview" ? "view-tab active" : "view-tab"} onClick={() => setActiveTab("overview")}>总览</button>
        <button type="button" role="tab" aria-selected={activeTab === "fire"} className={activeTab === "fire" ? "view-tab active" : "view-tab"} onClick={() => setActiveTab("fire")}>FIRE</button>
        <button type="button" role="tab" aria-selected={activeTab === "detail"} className={activeTab === "detail" ? "view-tab active" : "view-tab"} onClick={() => setActiveTab("detail")}>明细</button>
        <button type="button" role="tab" aria-selected={activeTab === "trading"} className={activeTab === "trading" ? "view-tab active" : "view-tab"} onClick={() => setActiveTab("trading")}>交易</button>
        <button type="button" role="tab" aria-selected={activeTab === "options"} className={activeTab === "options" ? "view-tab active" : "view-tab"} onClick={() => setActiveTab("options")}>期权</button>
      </div>
      {activeTab === "overview" ? (
        <OverviewTab
          data={data}
          refreshFailed={refreshFailed}
          current={current}
          savingsRate={savingsRate}
          coverage={coverage}
          spendBasis={spendBasis}
          emergencyMonths={emergencyMonths}
          emergencyShortNote={emergencyShortNote}
          anomalyMonths={anomalyMonths}
          excludedCashSources={excludedCashSources}
          overviewUpgrade={overviewUpgrade}
          onOpenFireTab={openFireTab}
          onViewCalendar={viewCalendar}
        />
      ) : activeTab === "fire" ? (
        <FireTab data={data} spendBasis={spendBasis} />
      ) : activeTab === "trading" ? (
        <TradingTab trading={trading} ingest={tradingIngest} observations={tradingObservations} />
      ) : activeTab === "options" ? (
        <OptionsTab view={optionsTab} />
      ) : (
        <DetailTab
          data={data}
          current={current}
          coverage={coverage}
          excludedCashSources={excludedCashSources}
          onToggleCashSource={toggleCashSource}
          months={months}
          range={range}
          onSetRange={setRange}
          accountGroups={accountGroups}
          foldHint={foldHint}
          savingsRateNote={savingsRateNote}
          emergencyNote={emergencyNote}
          txReviewQueue={txReviewQueue}
        />
      )}
    </>
  );
}

// F0.7 observability: text labels for the refresh-chain
// observation stream. Meaning rides on words and symbols, never
// on color alone (the user is color-weak): each event and each
// ignore-reason code has a plain Chinese reading, and the
// diagnosis carries a symbol next to its sentence.
export function observationEventText(event: string): string {
  switch (event) {
    case "refresh_started": return "刷新已启动（代次已领取）";
    case "spawn_attached": return "任务已启动并附着";
    case "spawn_failed": return "任务启动失败";
    case "spawn_tail_unattached": return "任务尾部未能附着（状态已归他人）";
    case "callback_received": return "收到回调";
    case "callback_applied_success": return "回调已落盘（成功）";
    case "callback_applied_failure": return "回调已落盘（失败收尾）";
    case "callback_ignored": return "回调被忽略（未落盘）";
    default: return event;
  }
}

export function observationOutcomeText(outcome: string): string {
  switch (outcome) {
    case "success_flag": return "回调报成功";
    case "failure_flag": return "回调报失败";
    case "claimed": return "领取成功";
    case "task_attached": return "已附着任务";
    case "spawn_returned_failure": return "spawn 返回失败";
    case "spawn_ok_tail": return "spawn 成功但尾部未命中";
    case "spawn_failed_tail": return "spawn 失败且尾部未命中";
    default: return outcome;
  }
}

export function observationDetailText(detail: string | null): string | null {
  if (detail == null) return null;
  if (detail.startsWith("saved_months:")) {
    return `保存 ${detail.slice("saved_months:".length)} 个月`;
  }
  switch (detail) {
    case "generation_gate": return "代次不符（旧代/外来回调）";
    case "stale_decision": return "数据不新于已存快照或属于上一代";
    case "claim_lost": return "领取仲裁未胜出";
    case "settle_superseded": return "落盘时已被新一代取代";
    case "spawn_error": return "spawn 出错";
    case "spawn_tail": return "尾部写入未命中";
    case "status_idle": return "当时状态：已完成";
    case "status_error": return "当时状态：失败";
    case "status_running": return "当时状态：进行中（新一代）";
    case "normalization_issue": return "快照数据校验未通过";
    case "no_dashboard": return "无可用月度数据";
    default: return detail;
  }
}

export function refreshDiagnosisSymbol(code: string): string {
  switch (code) {
    case "settled_success": return "✓";
    case "settled_success_unrecorded": return "✓";
    case "settled_failure": return "▲";
    case "spawn_failed": return "▲";
    case "callback_ignored": return "●";
    case "awaiting_callback": return "↻";
    default: return "○";
  }
}

// F0.7-OBS-001: per-row attempt attribution as a plain text tag —
// the row's relation to the current attempt rides on words, never
// on color alone. History rows name their own attempt ordinal;
// unattributable rows say so.
export function observationRelationText(relation: string, attempt: number | null): string {
  if (relation === "current") return attempt != null ? `当前尝试 #${attempt}` : "当前尝试";
  if (relation === "history") return attempt != null ? `历史尝试 #${attempt}` : "历史尝试";
  return "归属未知";
}

// F0.7-OBS-001 (B-class presentation increment): the read-only
// 「检查进度」 check. One channel's outcome of a single manual
// progress check: whether THIS session actually received a fresh
// response, when the local device received it (epoch ms — a
// client-side receipt instant, never a server update time), the
// refresh status that response carried, whether it carried
// successful data, and the attempt start it reported. The
// dashboard channel additionally carries its own message (the
// only client-visible signal that a saved payload is unreadable)
// and the stored payload's asOf; the observations channel
// additionally carries the CURRENT generation's diagnosis code,
// attempt ordinal, and diagnosis text, because the dashboard's
// status is only a projection (a stored "running" past the wait
// window, or an unreadable saved payload, both surface as "error"
// without any state write) and must never be read as a terminal
// verdict. The diagnosis text is the server's own current-
// generation wording: under code "awaiting_callback" it alone
// distinguishes "this generation's callback has arrived, its
// result event is not yet recorded" from "no callback of this
// generation has arrived" — the code by itself cannot.
export type ProgressReadOutcome = {
  ok: boolean;
  receivedAt: number | null;
  refreshStatus: RefreshStatus | null;
  hasData: boolean;
  startedAt: string | null;
  message: string | null;
  asOf: string | null;
  diagnosisCode: string | null;
  diagnosisAttempt: number | null;
  diagnosisText: string | null;
};

export type ProgressReadRaw = {
  refreshStatus: RefreshStatus | null;
  hasData: boolean;
  startedAt: string | null;
  message?: string | null;
  asOf?: string | null;
  diagnosisCode?: string | null;
  diagnosisAttempt?: number | null;
  diagnosisText?: string | null;
};

export type CheckProgressFeedback = {
  anyRead: boolean;
  allRead: boolean;
  headline: string;
  dashboardLine: string;
  observationsLine: string;
  refreshResultLine: string;
  dataFactLine: string;
  waitedText: string | null;
  note: string;
};

// Runs ONE manual progress check: exactly the two read-only
// refetches (dashboard + observations), in parallel, each settled
// independently so one channel's failure never fails the other.
// The shared gate makes a double-click a no-op (returns null)
// instead of a second pair of reads; the gate is released when
// the check settles, so a later click checks again. There is no
// mutation path here at all — no refresh is started, no task is
// spawned, no new generation is created. A failed channel keeps
// receivedAt null: the "最近读取" time is only ever stamped by a
// response this session actually received.
export async function performProgressCheck(args: {
  gate: { inFlight: boolean };
  readDashboard: () => Promise<ProgressReadRaw>;
  readObservations: () => Promise<ProgressReadRaw>;
  now: () => number;
}): Promise<{ dashboard: ProgressReadOutcome; observations: ProgressReadOutcome } | null> {
  if (args.gate.inFlight) return null;
  args.gate.inFlight = true;
  const settle = async (read: () => Promise<ProgressReadRaw>): Promise<ProgressReadOutcome> => {
    try {
      const raw = await read();
      return {
        ok: true,
        receivedAt: args.now(),
        refreshStatus: raw.refreshStatus,
        hasData: raw.hasData,
        startedAt: raw.startedAt,
        message: raw.message ?? null,
        asOf: raw.asOf ?? null,
        diagnosisCode: raw.diagnosisCode ?? null,
        diagnosisAttempt: raw.diagnosisAttempt ?? null,
        diagnosisText: raw.diagnosisText ?? null,
      };
    } catch {
      return {
        ok: false,
        receivedAt: null,
        refreshStatus: null,
        hasData: false,
        startedAt: null,
        message: null,
        asOf: null,
        diagnosisCode: null,
        diagnosisAttempt: null,
        diagnosisText: null,
      };
    }
  };
  try {
    const dashboardRead = settle(args.readDashboard);
    const observationsRead = settle(args.readObservations);
    return { dashboard: await dashboardRead, observations: await observationsRead };
  } finally {
    args.gate.inFlight = false;
  }
}

// Pure feedback wording for one manual progress check, in three
// separately-attributed layers — the two reads settle at
// different instants, so each layer states only what its own
// channel actually showed, never a merged instant conclusion:
//  1. 读取结果 — each channel on its own line with its own
//     result and its own local receipt time; a partial read is
//     never merged into an "all verified" claim.
//  2. 刷新结果 — derived ONLY from the observations channel's
//     current-generation diagnosis and the RAW stored state. The
//     dashboard's status is a projection (stored "running" past
//     the wait window, or an unreadable saved payload, both read
//     as "error" with no state write), so it can never by itself
//     earn a terminal verdict: a projected "error" over a still-
//     running generation is "超过等待窗口，执行终态尚不能确认",
//     never a failure terminal, and a legacy "idle" with no bound
//     generation is never a completed terminal either. When the
//     observations channel itself failed to read, the projection
//     alone still earns no terminal claim.
//  3. 数据事实 — what the dashboard read carried: the last
//     successful snapshot, no successful data yet, or saved data
//     unreadable — plus the standing fact that this check is
//     read-only and changed nothing.
// Reading successfully is never worded as the refresh having
// succeeded, let alone as a bank reconciliation. The waited
// duration shows while the current generation is still awaiting
// its callback (the observations channel's startedAt preferred),
// and is only computed from a present, parseable attempt start
// that is not in the future; a missing or invalid startedAt
// yields no waited claim at all.
export function checkProgressFeedback(input: {
  dashboard: ProgressReadOutcome;
  observations: ProgressReadOutcome;
  nowMs: number;
  formatTime: (ms: number) => string;
}): CheckProgressFeedback {
  const { dashboard, observations } = input;
  const readLine = (label: string, read: ProgressReadOutcome): string => {
    if (!read.ok || read.receivedAt == null) {
      return `${label}：▲ 未读出（读取失败，最近读取时间未更新，保留此前显示）`;
    }
    const statusText = read.refreshStatus == null
      ? "状态未提供"
      : refreshStatusText(read.refreshStatus, read.hasData);
    return `${label}：✓ 已读取 · 最近读取状态：${input.formatTime(read.receivedAt)}（仅本次会话；本机收到响应的时刻，非服务器更新时间）· 当时状态：${statusText}`;
  };
  // The dashboard read itself reports an unreadable saved
  // payload: projected "error", no data carried, and the
  // dashboard's own message naming the saved data as corrupted.
  const payloadUnreadable = dashboard.ok
    && dashboard.refreshStatus === "error"
    && !dashboard.hasData
    && dashboard.message != null
    && dashboard.message.includes("已保存数据损坏");
  let headline: string;
  if (!dashboard.ok && !observations.ok) {
    headline = "进度暂未读出，尚不能确认本次更新结果";
  } else if (!dashboard.ok) {
    headline = "看板状态暂未读出，尚不能确认本次更新结果（观测记录一路已读出，见下方分路结果，不合成全部已核实）";
  } else if (!observations.ok) {
    headline = "看板状态已读取；观测记录一路未读出（见下方分路结果）";
  } else {
    headline = "状态已读取（两路结果分列如下）";
  }
  // Layer 2 — the refresh outcome, from the observations
  // channel's current-generation diagnosis and raw state only.
  const attemptTag = observations.ok && observations.diagnosisAttempt != null
    ? `（当前尝试 #${observations.diagnosisAttempt}）`
    : "";
  let refreshResultLine: string;
  if (payloadUnreadable) {
    refreshResultLine = "刷新结果：▲ 已保存数据无法读取，不能据此判定本次尝试结果";
  } else if (observations.ok) {
    const code = observations.diagnosisCode;
    const symbol = refreshDiagnosisSymbol(code ?? "");
    switch (code) {
      case "settled_success":
        refreshResultLine = `刷新结果${attemptTag}：${symbol} 最近一次尝试已成功收尾，新数据已保存（依据观测记录的业务状态与当前代事件）`;
        break;
      case "settled_success_unrecorded":
        refreshResultLine = `刷新结果${attemptTag}：${symbol} 最近一次尝试已成功收尾（以业务状态为准），但终态事件未记录`;
        break;
      case "settled_failure":
        refreshResultLine = `刷新结果${attemptTag}：${symbol} 最近一次尝试已结算失败（终态）`;
        break;
      case "spawn_failed":
        refreshResultLine = `刷新结果${attemptTag}：${symbol} 最近一次尝试未能启动（任务启动失败）`;
        break;
      case "callback_ignored":
        refreshResultLine = `刷新结果${attemptTag}：${symbol} 当前尝试的回调已到达但被忽略（未落盘保存）`;
        break;
      case "awaiting_callback": {
        // The code alone cannot say whether THIS generation's
        // callback has arrived: the server's diagnosis text can
        // (its arrived variant states 当前代回调已到达; the
        // default variant states no callback of this generation
        // has arrived). The text is scoped to the current
        // generation by the server — a historical generation's
        // received-callback event never reaches this diagnosis,
        // and nothing here infers arrival from event rows. Arrival
        // is progress, not a terminal: never word it as saved
        // or finished.
        const callbackArrived = observations.diagnosisText != null
          && observations.diagnosisText.includes("当前代回调已到达");
        // Raw state still running while the dashboard projects
        // "error": the stored attempt has outlived the wait
        // window — its execution terminal is unconfirmed, and
        // the projection must never be worded as a failure.
        const projectedPastWindow = dashboard.ok
          && dashboard.refreshStatus === "error"
          && observations.refreshStatus === "running";
        if (callbackArrived) {
          refreshResultLine = projectedPastWindow
            ? `刷新结果${attemptTag}：${symbol} 本代回调已到达，正在等待处理结果：已超过等待窗口，终态尚不能确认（看板状态为投影，原始状态仍为进行中）`
            : `刷新结果${attemptTag}：${symbol} 本代回调已到达，正在等待处理结果，终态尚不能确认`;
        } else {
          refreshResultLine = projectedPastWindow
            ? `刷新结果${attemptTag}：${symbol} 当前尝试仍在等待回调：已超过等待窗口，执行终态尚不能确认（看板状态为投影，原始状态仍为进行中）`
            : `刷新结果${attemptTag}：${symbol} 正在等待当前代回调，终态尚不能确认`;
        }
        break;
      }
      case "unattributed_history":
        refreshResultLine = `刷新结果：${symbol} 当前无进行中的刷新，最近尝试结果未证实（现有记录无法归属到当前尝试）`;
        break;
      case "no_attempt":
        refreshResultLine = `刷新结果：${symbol} 尚无刷新尝试记录`;
        break;
      default:
        // Read succeeded but carried no diagnosis: fall back to
        // the raw state alone, with no terminal claim beyond it.
        if (observations.refreshStatus === "running") {
          refreshResultLine = "刷新结果：当前尝试仍在进行中，仍未观测到终态（未提供当前代诊断）";
        } else if (observations.refreshStatus === "error") {
          refreshResultLine = "刷新结果：原始状态为失败，但未提供当前代诊断，不能仅凭此确认终态";
        } else if (observations.refreshStatus === "idle") {
          refreshResultLine = "刷新结果：原始状态为空闲，但未提供当前代诊断，最近尝试结果未证实";
        } else {
          refreshResultLine = "刷新结果：观测记录未包含当前尝试状态，尚不能确认本次尝试结果";
        }
    }
  } else if (dashboard.ok) {
    // The observations channel failed to read: the dashboard
    // projection alone never earns a terminal conclusion.
    if (dashboard.refreshStatus === "error") {
      refreshResultLine = "刷新结果：观测记录未读出，仅凭看板状态不能据此判定已失败（终态尚不能确认）";
    } else if (dashboard.refreshStatus === "idle") {
      refreshResultLine = "刷新结果：观测记录未读出，最近尝试结果未证实";
    } else if (dashboard.refreshStatus === "running") {
      refreshResultLine = "刷新结果：观测记录未读出，本次尝试仍未观测到终态";
    } else {
      refreshResultLine = "刷新结果：观测记录未读出，尚不能确认本次尝试结果";
    }
  } else {
    refreshResultLine = "刷新结果：两路均未读出，尚不能确认本次尝试结果";
  }
  // Layer 3 — the data facts the dashboard read carried.
  let dataFactLine: string;
  if (!dashboard.ok) {
    dataFactLine = "数据事实：看板一路未读出，本次检查未能确认当前数据状态；本次检查只读，未改变任何数据";
  } else if (payloadUnreadable) {
    dataFactLine = "数据事实：已保存数据无法读取，当前无可展示的成功数据；本次检查只读，未改变任何数据";
  } else if (dashboard.hasData) {
    const asOfMs = dashboard.asOf ? new Date(dashboard.asOf).getTime() : Number.NaN;
    const asOfText = Number.isNaN(asOfMs) ? "快照时间未提供" : `快照时间 ${input.formatTime(asOfMs)}`;
    dataFactLine = `数据事实：当前显示最后成功快照（${asOfText}）；本次检查只读，未改变任何数据`;
  } else {
    dataFactLine = "数据事实：尚无成功数据；本次检查只读，未改变任何数据";
  }
  // The waited duration tracks the CURRENT generation still
  // awaiting its callback — it survives a projected dashboard
  // "error", and prefers the observations channel's startedAt.
  const stillAwaiting = observations.ok
    ? observations.diagnosisCode === "awaiting_callback"
      || (observations.diagnosisCode == null && observations.refreshStatus === "running")
    : dashboard.ok && dashboard.refreshStatus === "running";
  let waitedText: string | null = null;
  if (stillAwaiting) {
    const startedAt = observations.ok
      ? (observations.startedAt ?? dashboard.startedAt)
      : dashboard.startedAt;
    if (startedAt) {
      const startMs = new Date(startedAt).getTime();
      if (!Number.isNaN(startMs) && input.nowMs >= startMs) {
        const minutes = Math.floor((input.nowMs - startMs) / 60000);
        waitedText = minutes >= 1 ? `本次尝试已等待约 ${minutes} 分钟（按尝试开始时刻计）` : "本次尝试已等待不足 1 分钟（按尝试开始时刻计）";
      }
    }
  }
  return {
    anyRead: dashboard.ok || observations.ok,
    allRead: dashboard.ok && observations.ok,
    headline,
    dashboardLine: readLine("看板状态", dashboard),
    observationsLine: readLine("观测记录", observations),
    refreshResultLine,
    dataFactLine,
    waitedText,
    note: "读取成功只表示本机读到了当时的状态，不等于刷新成功，也不等于银行对账成功。",
  };
}

// F0.7 observability panel: an expandable, read-only view of the
// refresh chain's recorded events, rendered inside the status
// band. It distinguishes the three failures the band alone cannot
// tell apart — task never ran, callback never arrived, callback
// arrived but was ignored. With no recorded rows it says so
// plainly; it never fabricates history.
//
// F0.7-OBS-001: the diagnosis line is the CURRENT attempt's
// conclusion (with its attempt ordinal), and the event list is
// split into the current attempt's own events vs history /
// unrelated events, each row carrying a text relation tag —
// older generations' events are never presented as evidence
// about the current attempt.
function RefreshObservationsPanel({
  observations,
}: {
  observations: UseQueryResult<ApiResponse<typeof api, "getRefreshObservations">>;
}) {
  const result = observations.data;
  const formatInstant = (value: string): string => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "未提供" : timestampLabel.format(date);
  };
  return (
    <details className="refresh-band__ledger">
      <summary aria-label="刷新观测（刷新链各阶段的只读记录）">刷新观测</summary>
      <Provenance id="refreshObs" />
      {observations.isPending && !result ? (
        <DataState kind="loading">正在读取刷新观测记录；尚未知道是否有记录，不先显示空态或 0 条。</DataState>
      ) : result && result.access !== "owner" ? (
        <DataState kind="forbidden">刷新观测仅所有者可查看；未展示受限记录或相关控件。</DataState>
      ) : observations.isError && !result ? (
        <DataState kind="error" onRetry={() => void observations.refetch()}>刷新观测查询未成功，且本页没有旧观测可保留；这不是没有记录。重试只重新读取同一查询，不启动刷新或同步。</DataState>
      ) : !result ? (
        <DataState kind="loading">正在等待刷新观测查询结果；尚未知道是否有记录。</DataState>
      ) : result.observations.length === 0 ? (
        <>{observations.isError ? <DataState kind="error" onRetry={() => void observations.refetch()}>本次刷新观测重新读取失败；下方保留上次成功读取的空结果。重试只读，不启动刷新。</DataState> : null}<DataState kind="empty">刷新观测读取成功，但确实没有观测记录；下一次刷新开始后会记录。</DataState></>
      ) : (
        <>{observations.isError ? <DataState kind="error" onRetry={() => void observations.refetch()}>本次刷新观测重新读取失败；下方保留上次成功读取的记录。重试只重新读取同一查询，不启动刷新或同步。</DataState> : null}
        <>
          {result.diagnosis ? (
            <p className="refresh-band__note">
              <span aria-hidden="true">{refreshDiagnosisSymbol(result.diagnosis.code)}</span>
              {" "}当前尝试诊断{result.diagnosis.attempt != null ? `（尝试 #${result.diagnosis.attempt}）` : "（尝试序号未知）"}：{result.diagnosis.text}
            </p>
          ) : null}
          {result.state ? (
            <p className="refresh-band__note">
              当前状态：{result.state.status === "running" ? "进行中" : result.state.status === "error" ? "失败" : "空闲"}
              {" · "}当前尝试：{result.state.attempt != null ? `#${result.state.attempt}` : "未知"}
              {" · "}任务标识：{result.state.hasTaskId ? "有" : "无"}
              {" · "}代次标识：{result.state.hasGeneration ? "有" : "无"}
            </p>
          ) : null}
          {(() => {
            const currentRows = result.observations.filter((row) => row.relation === "current");
            const otherRows = result.observations.filter((row) => row.relation !== "current");
            const renderRow = (row: (typeof result.observations)[number], index: number) => {
              const detailText = observationDetailText(row.detail);
              return (
                <p key={`${row.createdAt}-${index}`}>
                  <strong>{formatInstant(row.createdAt)}</strong>
                  {" · "}【{observationRelationText(row.relation, row.attempt)}】
                  {" · "}{observationEventText(row.event)}
                  {" · "}{observationOutcomeText(row.outcome)}
                  {detailText ? ` · ${detailText}` : ""}
                </p>
              );
            };
            return (
              <>
                <p className="refresh-band__note"><strong>当前尝试事件</strong></p>
                {currentRows.length > 0 ? (
                  <div className="refresh-band__ledger-rows">
                    {currentRows.map(renderRow)}
                  </div>
                ) : (
                  <p className="refresh-band__note">当前尝试尚无自身事件记录（下方历史事件不作为当前尝试的证据）</p>
                )}
                {otherRows.length > 0 ? (
                  <>
                    <p className="refresh-band__note"><strong>历史 / 无关事件（不属于当前尝试）</strong></p>
                    <div className="refresh-band__ledger-rows">
                      {otherRows.map(renderRow)}
                    </div>
                  </>
                ) : null}
              </>
            );
          })()}
        </></>
      )}
    </details>
  );
}

// F0.5/F0.7: the read-only refresh status band, shown right after
// the access check. It never writes anything: retrying stays on
// the existing 「立即更新」 button, and a retry never clears the
// old cards — the dashboard below keeps rendering the last
// successful payload until a legal ingest save replaces it.
function RefreshStatusBand({
  data,
  refresh,
  message,
  observations,
  checking,
  checkFeedback,
  onCheckProgress,
  serverLedger,
}: {
  data: Dashboard | null;
  refresh: { status: RefreshStatus; updatedAt: string | null; startedAt: string | null };
  message: string | null;
  observations: UseQueryResult<ApiResponse<typeof api, "getRefreshObservations">>;
  checking: boolean;
  checkFeedback: CheckProgressFeedback | null;
  onCheckProgress: () => void;
  // F0.5 本体：服务端四源台账（getDashboard.sourceLedger)，客户
  // 端只渲染。缺失时回退既有 sourceLedgerRows（保持现状）。
  serverLedger?: SourceLedgerData | null;
}) {
  const hasData = data != null;
  const formatInstant = (value: string | null, dateOnly: boolean): string => {
    if (!value) return "未提供";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "未提供";
    return dateOnly ? dateLabel.format(date) : timestampLabel.format(date);
  };
  const facts = data ? monthAvailabilityFacts(data.months, new Date()) : [];
  // F0.5 本体：优先渲染服务端台账（符号+文字的成功证据、逐源
  // 最后成功时间、推断降级行都由服务端给出，客户端不自算）；
  // 服务端字段缺失时回退既有客户端台账行（呈现保持现状，无
  // 证据/降级附加行）。
  const ledger = serverLedger
    ? serverLedger.rows.map((row) => ({
        source: row.label,
        dataDate: row.dataDate,
        range: row.coverage,
        result: row.attemptText,
        evidenceLine: `${row.evidenceSymbol} ${row.evidenceLabel} · ${row.evidenceText}`,
        lastSuccessAt: row.lastSuccessAt,
        degraded: row.degraded,
      }))
    : sourceLedgerRows(data, refresh).map((row) => ({
        ...row,
        evidenceLine: null as string | null,
        lastSuccessAt: null as string | null,
        degraded: [] as string[],
      }));
  return (
    <section className="refresh-band" aria-label="刷新状态与数据可用性">
      <Provenance id="refreshBand" currentMissing={[!hasData?"尚无成功数据":"", !serverLedger?"服务端来源台账缺失，客户端回退":""]} />
      <div className="refresh-band__row">
        <span className="refresh-band__status">
          <span aria-hidden="true">{refreshStatusSymbol(refresh.status)}</span>
          {refreshStatusText(refresh.status, hasData)}
        </span>
        <span>总快照时间：{hasData ? formatInstant(data.asOf, true) : "尚无成功数据"}</span>
        <span>{refresh.status === "running" ? "本次尝试开始" : "最近一次尝试开始"}：{formatInstant(refresh.startedAt, false)}</span>
        <span>状态写入时刻：{formatInstant(refresh.updatedAt, false)}</span>
        <span>下一可用操作：{nextRefreshActionText(refresh.status, hasData)}</span>
      </div>
      {refresh.status === "running" ? (
        <p className="refresh-band__note">{hasData ? "正在更新，当前显示上次成功数据；合法落盘保存后才会替换。" : "正在更新，尚无成功数据可显示。"}</p>
      ) : null}
      {message ? <p className="refresh-band__note">{message}</p> : null}
      <div className="refresh-band__check">
        <button
          type="button"
          className="refresh-band__check-button"
          onClick={onCheckProgress}
          disabled={checking}
          aria-label="检查进度（只读：只重新读取当前状态，不启动更新）"
        >
          {checking ? "◐ 正在检查…" : "检查进度"}
        </button>
        <span>只读检查：只重新读取状态，不启动更新、不生成新代次</span>
      </div>
      {checking ? <p className="refresh-band__note" role="status">◐ 正在只读检查进度，不启动更新…</p> : null}
      {checkFeedback ? (
        <div className="refresh-band__check-feedback">
          <p><strong>{checkFeedback.headline}</strong></p>
          <p>{checkFeedback.dashboardLine}</p>
          <p>{checkFeedback.observationsLine}</p>
          <p>{checkFeedback.refreshResultLine}</p>
          {checkFeedback.waitedText ? <p>{checkFeedback.waitedText}</p> : null}
          <p>{checkFeedback.dataFactLine}</p>
          <p>{checkFeedback.note}</p>
        </div>
      ) : null}
      {facts.length > 0 ? (
        <div className="refresh-band__facts">
          {facts.map((fact) => (
            <p key={fact.label}><strong>{fact.label}：</strong>{fact.text}</p>
          ))}
        </div>
      ) : null}
      <details className="refresh-band__ledger">
        <summary aria-label="来源台账（本地月度记录、银行余额、交易、持仓）">来源台账</summary>
        {!serverLedger ? <DataState kind="partial">服务端来源台账字段未取得；下方只显示既有客户端回退行，逐源成功证据与最后成功时间无法判断。</DataState> : null}
        <div className="refresh-band__ledger-rows">
          {ledger.map((row) => (
            <div key={row.source}>
              <p>
                <strong>{row.source}</strong>
                {" · "}上次可用事实 — 数据日期：{row.dataDate}
                {" · "}实际范围：{row.range}
                {" · "}本次尝试：{row.result}
              </p>
              {row.evidenceLine ? (
                <p className="refresh-band__ledger-sub">
                  {row.evidenceLine}
                  {" · "}最后成功时间：{row.lastSuccessAt ? formatInstant(row.lastSuccessAt, false) : "未知"}
                </p>
              ) : null}
              {row.degraded.map((line) => (
                <p key={line} className="refresh-band__ledger-sub">推断降级：{line}</p>
              ))}
            </div>
          ))}
        </div>
      </details>
      <RefreshObservationsPanel observations={observations} />
    </section>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const dashboard = useQuery({
    queryKey: ["finance-dashboard"],
    queryFn: () => api.getDashboard({}),
    refetchInterval: (query) => query.state.data?.refresh.status === "running" ? 3000 : false,
  });
  const [refreshFeedback, setRefreshFeedback] = useState<{
    origin: "top" | "empty";
    feedback: MutationFeedback;
    retryable: boolean;
  } | null>(null);
  const refresh = useMutation({
    mutationFn: async (_origin: "top" | "empty") => await api.refreshFinanceData({}),
    onMutate: (origin) => {
      setRefreshFeedback({ origin, feedback: { kind: "saving", text: "正在启动更新…" }, retryable: false });
    },
    onSuccess: (result, origin) => {
      if (result.ok !== true) {
        const forbidden = result.status === "forbidden";
        setRefreshFeedback({
          origin,
          feedback: {
            kind: "error",
            text: forbidden
              ? "启动失败：财务数据仅所有者可更新；原样重试不会改变结果，请换所有者账号。"
              : `启动失败：${result.message}；现有数据未被替换。`,
          },
          retryable: !forbidden,
        });
      } else if (result.status === "already_running") {
        setRefreshFeedback({
          origin,
          feedback: { kind: "saved", text: "更新已在进行中，未重复启动；请等待或用「检查进度」只读查看。" },
          retryable: false,
        });
      } else {
        setRefreshFeedback({
          origin,
          feedback: { kind: "saved", text: result.message.includes("已完成") ? "更新已完成。" : "更新已启动；完成前继续显示上次成功数据。" },
          retryable: false,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["finance-dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["finance-refresh-observations"] });
    },
    onError: (_error, origin) => {
      setRefreshFeedback({
        origin,
        feedback: { kind: "error", text: "启动请求未确认：可原样重试；若任务其实已启动，服务端不会重复启动。" },
        retryable: true,
      });
    },
  });
  const refreshMutationState = (origin: "top" | "empty") =>
    refreshFeedback?.origin === origin ? (
      <MutationState
        feedback={refreshFeedback.feedback}
        retryLabel="原样重试启动"
        onRetry={refreshFeedback.retryable ? () => refresh.mutate(origin) : undefined}
      />
    ) : null;
  // The observations query lives here (not in the panel) so the
  // manual 「检查进度」 check refetches the exact same two read-only
  // queries the page already polls. Owner-only: it stays disabled
  // until the dashboard read has confirmed owner access, and the
  // server independently rejects non-owners with zero data.
  const observations = useQuery({
    queryKey: ["finance-refresh-observations"],
    queryFn: () => api.getRefreshObservations({}),
    enabled: dashboard.data?.access === "owner",
    refetchInterval: (query) => query.state.data?.state?.status === "running" ? 3000 : false,
  });
  // TRADING-PROBE/PUSH-002: the trading ingest observations
  // behind the 「交易」 tab's diagnostics panel (recent attempts
  // + stored counts; the probe itself is a mutation inside the
  // panel). Owner-only, same pattern as the refresh
  // observations: disabled until the dashboard read confirms
  // owner access, and the server independently returns
  // guest_denied with zero data to anyone else.
  const tradingObservations = useQuery({
    queryKey: ["finance-trading-ingest-observations"],
    queryFn: () => api.getTradingIngestObservations({}),
    enabled: dashboard.data?.access === "owner",
  });
  // 「检查进度」 session state: the gate blocks a double-click from
  // starting a second pair of reads (only this check's own button
  // is disabled meanwhile — nothing else is locked), and the last
  // check's per-channel outcomes stay visible until the next check.
  const checkGateRef = useRef({ inFlight: false });
  const [checking, setChecking] = useState(false);
  const [checkReads, setCheckReads] = useState<{ dashboard: ProgressReadOutcome; observations: ProgressReadOutcome } | null>(null);
  const handleCheckProgress = () => {
    if (checkGateRef.current.inFlight) return;
    setChecking(true);
    void performProgressCheck({
      gate: checkGateRef.current,
      readDashboard: async () => {
        const result = await dashboard.refetch();
        if (result.isError || !result.data || result.data.access !== "owner") {
          throw new Error("dashboard progress read failed");
        }
        return {
          refreshStatus: result.data.refresh.status,
          hasData: result.data.data != null,
          startedAt: result.data.refresh.startedAt,
          message: result.data.refresh.message,
          asOf: result.data.data?.asOf ?? null,
        };
      },
      readObservations: async () => {
        const result = await observations.refetch();
        if (result.isError || !result.data || result.data.access !== "owner") {
          throw new Error("observations progress read failed");
        }
        return {
          refreshStatus: result.data.state?.status ?? null,
          hasData: false,
          startedAt: result.data.state?.startedAt ?? null,
          diagnosisCode: result.data.diagnosis?.code ?? null,
          diagnosisAttempt: result.data.diagnosis?.attempt ?? null,
          diagnosisText: result.data.diagnosis?.text ?? null,
        };
      },
      now: () => Date.now(),
    }).then((reads) => {
      if (reads) setCheckReads(reads);
    }).finally(() => {
      setChecking(false);
    });
  };
  const checkFeedback = checkReads
    ? checkProgressFeedback({
        dashboard: checkReads.dashboard,
        observations: checkReads.observations,
        nowMs: Date.now(),
        formatTime: (ms) => timestampLabel.format(new Date(ms)),
      })
    : null;

  const response = dashboard.data;
  const status: RefreshStatus = response?.refresh.status ?? "idle";
  const isRefreshing = status === "running" || refresh.isPending;
  const guestDenied = response?.access === "guest_denied";
  const visibleMessage = safeRefreshMessage(response?.refresh.message ?? null, response?.data != null);

  return (
    <div className="app-shell">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main>
        {!guestDenied ? (
          <div className="utility-row">
            <div className={`source-status source-status--${status}`}>
              <span className="status-dot" />
              {dashboard.isPending && !response ? "◐ 加载中：正在读取财务快照" : dashboard.isError && !response ? "⚠ 读取失败" : statusPillText(response?.data != null, status)}
            </div>
            <button type="button" className="refresh-button" onClick={() => refresh.mutate("top")} disabled={isRefreshing || (dashboard.isPending && !response)} aria-label="立即更新财务数据">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5M18.5 9A7 7 0 0 0 6.4 6.4L4 9m16 6-2.4 2.6A7 7 0 0 1 5.5 15" /></svg>
              {isRefreshing ? "◐ 更新中" : "立即更新"}
            </button>
          </div>
        ) : null}
        {!guestDenied ? refreshMutationState("top") : null}

        {!guestDenied && response && dashboard.isError ? <DataState kind="error" onRetry={() => void dashboard.refetch()}>本次财务看板重新读取失败；下方保留本页上次成功读取的数据与时间，未清空、未按空态处理。重试只重新读取同一 getDashboard 查询，不触发刷新、同步或 Plaid。</DataState> : null}
        {!guestDenied && response ? (
          <RefreshStatusBand
            data={response.data}
            refresh={response.refresh}
            message={visibleMessage}
            observations={observations}
            checking={checking}
            checkFeedback={checkFeedback}
            onCheckProgress={handleCheckProgress}
            serverLedger={response.sourceLedger ?? null}
          />
        ) : null}

        {dashboard.isPending && !response ? (
          <div className="state-screen"><div className="loader" /><DataState kind="loading">正在读取财务快照、刷新状态与附属视图；尚未知道是否有已存数据，不先显示空态、0 或旧结论。</DataState></div>
        ) : dashboard.isError && !response ? (
          <div className="state-screen"><Provenance id="appState" currentMissing={["dashboard 读取失败"]} /><h1>财务看板读取失败</h1><DataState kind="error" onRetry={() => void dashboard.refetch()}>getDashboard 查询未成功，且本页没有旧数据可保留；这不是空态，也不能判断已存数据是否存在。重试只重新读取同一查询，不触发刷新、同步或 Plaid。</DataState></div>
        ) : guestDenied ? (
          <div className="state-screen private-state"><div className="private-state__mark" aria-hidden="true">⊘</div><h1>财务数据仅所有者可查看</h1><DataState kind="forbidden">当前账号无权查看私人账户、持仓、交易与观测；受限数据和控件均未渲染。请换所有者账号。</DataState></div>
        ) : response?.data ? (
          <DashboardView data={response.data} refreshFailed={status === "error"} trading={response.trading ?? null} tradingIngest={response.tradingIngest ?? null} tradingObservations={{ data: tradingObservations.data ?? null, isPending: tradingObservations.isPending, isError: tradingObservations.isError, refetch: () => void tradingObservations.refetch() }} txReviewQueue={response.txReviewQueue ?? null} optionsTab={response.optionsTab ?? null} overviewUpgrade={response.overviewUpgrade ?? null} />
        ) : status === "error" ? (
          <div className="empty-state"><Provenance id="appState" currentMissing={["尚无已保存 dashboard 数据"]} />
            <div className="empty-state__rule" />
            {visibleMessage?.includes("损坏") ? <DataState kind="corrupt">服务端确认已保存的财务快照损坏或不可解析；这不是还没有数据，旧金额无法安全展示。下一步可由所有者重新更新以生成新快照。</DataState> : <DataState kind="error">看板查询已成功，但最近一次刷新未成功且没有可展示的成功快照；这不是真空态。最近尝试与状态写入时间见上方状态带，下一步可重新更新。</DataState>}
            <button type="button" onClick={() => refresh.mutate("empty")} disabled={isRefreshing}>{isRefreshing ? "◐ 正在更新…" : "重新更新"}</button>
            {refreshMutationState("empty")}
            {visibleMessage ? <small>{visibleMessage}</small> : null}
          </div>
        ) : (
          <div className="empty-state"><Provenance id="appState" currentMissing={["尚无已保存 dashboard 数据"]} />
            <div className="empty-state__rule" />
            {status === "running" ? <DataState kind="loading">首次更新正在进行，正在等待合法落盘的财务快照；完成前不把未知金额写成 0。</DataState> : <DataState kind="empty">看板读取成功，服务端确实还没有已保存的财务快照。下一步可开始首次同步，读取 Firance 月度快照并更新可匹配的账户余额。</DataState>}
            <button type="button" onClick={() => refresh.mutate("empty")} disabled={isRefreshing}>{isRefreshing ? "◐ 正在同步…" : "开始首次同步"}</button>
            {refreshMutationState("empty")}
            {response?.refresh.message ? <small>{response.refresh.message}</small> : null}
          </div>
        )}

        {!guestDenied && response ? (
          <footer>
            <p>{response?.data ? `更新时间 ${timestampLabel.format(new Date(response.data.asOf))}` : emptyFooterText(status)}</p>
            {status === "error" ? <p className="footer-error">{visibleMessage ?? (response?.data ? "本次更新失败，显示上次数据。" : "数据暂不可用，请重新更新。")}</p> : null}
            <p>月度来自 Firance 快照；投资与银行余额经 Plaid 同步刷新，非 Plaid 账户沿用快照值；银行同步可能延迟；内容仅供参考，不构成投资建议。</p>
          </footer>
        ) : null}
      </main>
    </div>
  );
}
