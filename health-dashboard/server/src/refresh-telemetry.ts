import type { Ctx } from "@hatch/space-sdk";
import { and, eq } from "drizzle-orm";
import * as schema from "./schema";
import type { RefreshPersistOutcome, RefreshSource } from "./refresh-state";

// H-FRESH-001: privacy-minimal, attempt-linked refresh telemetry.
// This module records only fixed lifecycle events and real clocks,
// then derives an aggregate diagnostic summary. Attempt ids are used
// solely as the server-internal join key and never appear in the
// summary. No task id, payload, value, count from a payload, free
// text, prompt, or error message is accepted by this API.

export type RefreshTelemetryEvent =
  | "claimed" | "reused" | "task_attached" | "spawn_failed"
  | "callback_settled" | "callback_duplicate" | "callback_ignored"
  | "task_failed" | "contract_unsatisfied" | "unconfirmed" | "timeout";

export interface RefreshTelemetryRow {
  source: RefreshSource;
  attemptId: string;
  event: RefreshTelemetryEvent;
  outcome: RefreshPersistOutcome | null;
  occurredAt: Date;
  sourceReadStartedAt: Date | null;
  dataDate: string | null;
}

export const TELEMETRY_MEDIAN_MIN_SAMPLES = 5;
export const TELEMETRY_P90_MIN_SAMPLES = 10;

export interface DurationSummary {
  sampleCount: number;
  latestMs: number | null;
  medianMs: number | null;
  p90Ms: number | null;
}

export interface SourceTelemetrySummary {
  source: RefreshSource;
  observationStart: string | null;
  observationEnd: string | null;
  attemptCount: number;
  completedSampleCount: number;
  reuseCount: number;
  failureCount: number;
  timeoutCount: number;
  failures: {
    spawnFailed: number;
    taskFailed: number;
    contractUnsatisfied: number;
    unconfirmed: number;
    callbackConflict: number;
    callbackIgnored: number;
  };
  duplicateCallbackCount: number;
  ignoredCallbackCount: number;
  durations: {
    claimToTask: DurationSummary;
    taskToCallback: DurationSummary;
    claimToCallback: DurationSummary;
    readStartToCallback: DurationSummary;
  };
  upstreamLatency: string;
}

export interface RefreshTelemetrySummary {
  available: boolean;
  health: SourceTelemetrySummary;
  strength: SourceTelemetrySummary;
  clientDisplay: string;
}

// Best-effort by contract: telemetry must never break or roll back a
// claim, spawn, snapshot persistence, or refresh-state settlement.
export async function recordRefreshTelemetry(
  ctx: Ctx,
  row: {
    source: RefreshSource;
    attemptId: string;
    event: RefreshTelemetryEvent;
    outcome?: RefreshPersistOutcome | null;
    occurredAt?: Date;
    sourceReadStartedAt?: Date | null;
    dataDate?: string | null;
  },
): Promise<boolean> {
  try {
    await ctx.db<typeof schema>().insert(schema.refreshTelemetryEvents).values({
      source: row.source,
      attemptId: row.attemptId,
      event: row.event,
      outcome: row.outcome ?? null,
      occurredAt: row.occurredAt ?? new Date(),
      sourceReadStartedAt: row.sourceReadStartedAt ?? null,
      dataDate: row.dataDate ?? null,
    });
    return true;
  } catch {
    return false;
  }
}

export async function hasClaimedTelemetry(ctx: Ctx, source: RefreshSource, attemptId: string): Promise<boolean> {
  try {
    const table = schema.refreshTelemetryEvents;
    const rows = await ctx.db<typeof schema>().select({ id: table.id }).from(table)
      .where(and(eq(table.source, source), eq(table.attemptId, attemptId), eq(table.event, "claimed")))
      .limit(1);
    return rows.length > 0;
  } catch {
    return false;
  }
}

const emptyDuration = (): DurationSummary => ({ sampleCount: 0, latestMs: null, medianMs: null, p90Ms: null });

function summarizeDurations(samples: Array<{ end: number; ms: number }>): DurationSummary {
  if (!samples.length) return emptyDuration();
  const sorted = samples.map((s) => s.ms).sort((a, b) => a - b);
  const latest = [...samples].sort((a, b) => a.end - b.end).at(-1);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2
    ? sorted[mid] ?? null
    : sorted[mid - 1] !== undefined && sorted[mid] !== undefined ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : null;
  return {
    sampleCount: sorted.length,
    latestMs: latest?.ms ?? null,
    medianMs: sorted.length >= TELEMETRY_MEDIAN_MIN_SAMPLES ? median : null,
    // Nearest-rank p90; only once ten comparable samples exist.
    p90Ms: sorted.length >= TELEMETRY_P90_MIN_SAMPLES ? sorted[Math.ceil(0.9 * sorted.length) - 1] ?? null : null,
  };
}

function duration(start: number | null | undefined, end: number | null | undefined): { end: number; ms: number } | null {
  if (start === null || start === undefined || end === null || end === undefined) return null;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { end, ms: end - start };
}

export function summarizeSourceTelemetry(source: RefreshSource, allRows: RefreshTelemetryRow[]): SourceTelemetrySummary {
  const byAttempt = new Map<string, RefreshTelemetryRow[]>();
  for (const row of allRows) {
    if (row.source !== source) continue;
    const rows = byAttempt.get(row.attemptId) ?? [];
    rows.push(row);
    byAttempt.set(row.attemptId, rows);
  }
  // Attempt-linked only: an event without a claimed row (legacy,
  // unlinked, or a lost claim write) contributes nothing—not an
  // attempt, not a zero duration, not a failure.
  const attempts = [...byAttempt.values()]
    .map((rows) => [...rows].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()))
    .filter((rows) => rows.some((r) => r.event === "claimed"));
  const linked = attempts.flat();
  const count = (event: RefreshTelemetryEvent) => linked.filter((r) => r.event === event).length;
  const samples = { claimToTask: [] as Array<{ end: number; ms: number }>, taskToCallback: [] as Array<{ end: number; ms: number }>, claimToCallback: [] as Array<{ end: number; ms: number }>, readStartToCallback: [] as Array<{ end: number; ms: number }> };
  for (const rows of attempts) {
    const claimed = rows.find((r) => r.event === "claimed");
    const attached = rows.find((r) => r.event === "task_attached");
    const settled = rows.find((r) => r.event === "callback_settled");
    const claimAt = claimed?.occurredAt.getTime();
    const attachAt = attached?.occurredAt.getTime();
    const settleAt = settled?.occurredAt.getTime();
    const pairs = [
      ["claimToTask", duration(claimAt, attachAt)],
      ["taskToCallback", duration(attachAt, settleAt)],
      ["claimToCallback", duration(claimAt, settleAt)],
      ["readStartToCallback", duration(settled?.sourceReadStartedAt?.getTime() ?? null, settleAt)],
    ] as const;
    for (const [key, sample] of pairs) if (sample) samples[key].push(sample);
  }
  const failures = {
    spawnFailed: count("spawn_failed"),
    taskFailed: count("task_failed"),
    contractUnsatisfied: count("contract_unsatisfied"),
    unconfirmed: count("unconfirmed"),
    callbackConflict: linked.filter((r) => r.event === "callback_settled" && r.outcome === "conflict").length,
    callbackIgnored: linked.filter((r) => r.event === "callback_settled" && r.outcome === "ignored").length,
  };
  const times = linked.map((r) => r.occurredAt.getTime()).filter(Number.isFinite);
  return {
    source,
    observationStart: times.length ? new Date(Math.min(...times)).toISOString() : null,
    observationEnd: times.length ? new Date(Math.max(...times)).toISOString() : null,
    attemptCount: attempts.length,
    // Comparable completed samples = claimed attempts with a real,
    // nonnegative claim→callback-settlement interval.
    completedSampleCount: samples.claimToCallback.length,
    reuseCount: count("reused"),
    failureCount: Object.values(failures).reduce((a, b) => a + b, 0),
    timeoutCount: count("timeout"),
    failures,
    duplicateCallbackCount: count("callback_duplicate"),
    ignoredCallbackCount: count("callback_ignored"),
    durations: {
      claimToTask: summarizeDurations(samples.claimToTask),
      taskToCallback: summarizeDurations(samples.taskToCallback),
      claimToCallback: summarizeDurations(samples.claimToCallback),
      readStartToCallback: summarizeDurations(samples.readStartToCallback),
    },
    upstreamLatency: source === "health"
      ? "未知（无上游采集/上传时钟）"
      : "不适用（训练记录无上游采集/上传时钟）",
  };
}

export function emptyRefreshTelemetry(available = true): RefreshTelemetrySummary {
  return {
    available,
    health: summarizeSourceTelemetry("health", []),
    strength: summarizeSourceTelemetry("strength", []),
    clientDisplay: "未记录（未知；不以服务端响应生成时刻代替）",
  };
}

export async function loadRefreshTelemetry(ctx: Ctx): Promise<RefreshTelemetrySummary> {
  try {
    const rows = await ctx.db<typeof schema>().select().from(schema.refreshTelemetryEvents);
    return {
      available: true,
      health: summarizeSourceTelemetry("health", rows),
      strength: summarizeSourceTelemetry("strength", rows),
      clientDisplay: "未记录（未知；不以服务端响应生成时刻代替）",
    };
  } catch {
    return emptyRefreshTelemetry(false);
  }
}
