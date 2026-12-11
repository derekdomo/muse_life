import type { Ctx } from "@hatch/space-sdk";
import { and, eq, sql } from "drizzle-orm";
import * as schema from "./schema";

// L1 / H0.4: durable per-source refresh state for the dashboard's two
// external sources. This module owns lifecycle metadata only. It does
// not read or write either snapshot, does not change snapshot version
// arbitration, and contains no health or training values.
//
// Identity model:
// - An attempt id is minted and claimed in SQLite BEFORE an agent task
//   is spawned. The task prompt carries that id and the save callback
//   returns it, so callback order is never used as identity.
// - The daemon task id is attached to the same attempt when spawn
//   returns. If a very fast callback lands first, attaching the task
//   id is still allowed for that attempt.
// - A missing row is a real historical state, not a row to backfill:
//   it reads as idle with every task/attempt/success field null.

export type RefreshSource = "health" | "strength";
export type RefreshStatus = "idle" | "running" | "success" | "error";
export type RefreshErrorCode =
  | "spawn_failed"
  | "task_failed"
  | "contract_unsatisfied"
  | "timeout"
  | "stale_callback"
  | "conflict"
  | "unconfirmed";

export interface RefreshStateView {
  status: RefreshStatus;
  taskId: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  result: string | null;
  error: string | null;
}

export interface StoredRefreshState extends RefreshStateView {
  source: RefreshSource;
  attemptId: string | null;
  errorCode: RefreshErrorCode | null;
}

// Agent reads can legitimately take several minutes. Ten minutes is
// the server-side limit after which a still-running attempt becomes
// a retryable timeout; the client never declares completion or
// timeout from its own clock.
export const REFRESH_TIMEOUT_MS = 10 * 60_000;

// The strength source is local to a sibling artifact and is pulled
// on open, but dashboard refetches during one open must not fan out.
// A new automatic attempt is due only when the previous recorded
// attempt is at least two minutes old. Manual retries are not gated
// by this interval once the previous attempt is terminal.
export const STRENGTH_AUTO_SYNC_INTERVAL_MS = 2 * 60_000;

// Both sources are expected to produce a snapshot version at least
// daily (HealthKit by the daily schedule; training on open/manual
// sync). This preserves the dashboard's existing >24-hour stale
// boundary while naming it as the expected refresh cycle.
export const REFRESH_EXPECTED_CYCLE_MS = 24 * 60 * 60_000;

type RefreshRow = typeof schema.refreshState.$inferSelect;

export function idleRefreshState(source: RefreshSource): StoredRefreshState {
  return {
    source,
    status: "idle",
    taskId: null,
    attemptId: null,
    lastAttemptAt: null,
    lastSuccessAt: null,
    result: null,
    error: null,
    errorCode: null,
  };
}

// L0.5 read-side allowlist: every writer below stores one of these fixed
// strings, but a row written before that discipline (or by anything else)
// must never surface free text — an unrecognised error reads as the fixed
// text for its error code, an unrecognised result as the generic saved text.
const KNOWN_REFRESH_ERRORS = new Set([
  "共享页面不能启动本地同步任务；请在 Muse 原看板同步，已存数据保持不变。",
  "同步任务暂时无法启动，可重试；上次成功数据保持不变。",
  "同步任务超过 10 分钟仍未回传，可安全重试；上次成功数据保持不变。",
  "同一版本已有不同快照，已保留先到数据；可重试。",
  "回传版本较旧，未覆盖较新数据；可重试。",
  "同步任务失败，可重试；上次成功数据保持不变。",
  "同步任务已结束但没有回传快照，可重试；上次成功数据保持不变。",
  "同步任务已结束，但本次保存状态未确认，可重试；页面保留已存数据。",
]);
const REFRESH_ERROR_BY_CODE: Record<RefreshErrorCode, string> = {
  spawn_failed: "同步任务暂时无法启动，可重试；上次成功数据保持不变。",
  task_failed: "同步任务失败，可重试；上次成功数据保持不变。",
  contract_unsatisfied: "同步任务已结束但没有回传快照，可重试；上次成功数据保持不变。",
  timeout: "同步任务超过 10 分钟仍未回传，可安全重试；上次成功数据保持不变。",
  stale_callback: "回传版本较旧，未覆盖较新数据；可重试。",
  conflict: "同一版本已有不同快照，已保留先到数据；可重试。",
  unconfirmed: "同步任务已结束，但本次保存状态未确认，可重试；页面保留已存数据。",
};
const KNOWN_REFRESH_RESULTS = new Set(["已保存新快照", "已确认同一版本，未重复写入"]);

function stateFromRow(row: RefreshRow): StoredRefreshState {
  return {
    source: row.source,
    status: row.status,
    taskId: row.taskId,
    attemptId: row.attemptId,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    result: row.result === null ? null : KNOWN_REFRESH_RESULTS.has(row.result) ? row.result : "已保存新快照",
    error: row.error === null ? null : KNOWN_REFRESH_ERRORS.has(row.error) ? row.error : row.errorCode ? REFRESH_ERROR_BY_CODE[row.errorCode] : "同步任务失败，可重试；上次成功数据保持不变。",
    errorCode: row.errorCode,
  };
}

export function refreshStateView(state: StoredRefreshState): RefreshStateView {
  return {
    status: state.status,
    taskId: state.taskId,
    lastAttemptAt: state.lastAttemptAt,
    lastSuccessAt: state.lastSuccessAt,
    result: state.result,
    error: state.error,
  };
}

export async function loadRefreshState(ctx: Ctx, source: RefreshSource): Promise<StoredRefreshState> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.source, source)).limit(1);
  return rows[0] ? stateFromRow(rows[0]) : idleRefreshState(source);
}

export async function loadRefreshStates(ctx: Ctx): Promise<Record<RefreshSource, StoredRefreshState>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.refreshState);
  const bySource = new Map(rows.map((row) => [row.source, stateFromRow(row)]));
  return {
    health: bySource.get("health") ?? idleRefreshState("health"),
    strength: bySource.get("strength") ?? idleRefreshState("strength"),
  };
}

// Atomically claim one source. The insert/conflict-update statement
// is the single-flight gate: it writes only when no row exists, the
// previous attempt is terminal/idle, or a running attempt has passed
// the server timeout. Concurrent clicks therefore cannot both claim
// the source; the loser re-reads and reuses the winner's running
// attempt (including the brief interval before its task id lands).
// last_success_at is deliberately absent from the conflict update,
// so every new attempt retains the last successful sync time.
export async function claimRefreshAttempt(
  ctx: Ctx,
  source: RefreshSource,
  now: Date = new Date(),
  attemptId: string = crypto.randomUUID(),
): Promise<{ claimed: boolean; state: StoredRefreshState }> {
  const db = ctx.db<typeof schema>();
  const table = schema.refreshState;
  const cutoff = now.getTime() - REFRESH_TIMEOUT_MS;
  const written = await db.insert(table).values({
    source,
    status: "running",
    taskId: null,
    attemptId,
    lastAttemptAt: now,
    lastSuccessAt: null,
    result: null,
    error: null,
    errorCode: null,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: table.source,
    set: {
      status: "running",
      taskId: null,
      attemptId,
      lastAttemptAt: now,
      result: null,
      error: null,
      errorCode: null,
      updatedAt: now,
    },
    setWhere: sql`${table.status} != 'running' OR ${table.lastAttemptAt} IS NULL OR ${table.lastAttemptAt} <= ${cutoff}`,
  }).returning();
  if (written[0]) return { claimed: true, state: stateFromRow(written[0]) };
  return { claimed: false, state: await loadRefreshState(ctx, source) };
}

export async function attachRefreshTask(
  ctx: Ctx,
  source: RefreshSource,
  attemptId: string,
  taskId: string,
  now: Date = new Date(),
): Promise<{ transitioned: boolean; state: StoredRefreshState }> {
  const db = ctx.db<typeof schema>();
  const table = schema.refreshState;
  const written = await db.update(table)
    .set({ taskId, updatedAt: now })
    .where(and(eq(table.source, source), eq(table.attemptId, attemptId), sql`${table.taskId} IS NULL`))
    .returning();
  // H-FRESH-001: report whether THIS call attached the task, so
  // telemetry records only a real dispatch clock.
  return written[0]
    ? { transitioned: true, state: stateFromRow(written[0]) }
    : { transitioned: false, state: await loadRefreshState(ctx, source) };
}

const completableAttempt = (table: typeof schema.refreshState) =>
  sql`(${table.status} = 'running' OR (${table.status} = 'error' AND ${table.errorCode} = 'timeout'))`;

export async function failRefreshAttempt(
  ctx: Ctx,
  source: RefreshSource,
  attemptId: string,
  errorCode: RefreshErrorCode,
  error: string,
  now: Date = new Date(),
): Promise<{ transitioned: boolean; state: StoredRefreshState }> {
  const db = ctx.db<typeof schema>();
  const table = schema.refreshState;
  const written = await db.update(table)
    .set({ status: "error", result: null, error, errorCode, updatedAt: now })
    .where(and(eq(table.source, source), eq(table.attemptId, attemptId), eq(table.status, "running")))
    .returning();
  return written[0]
    ? { transitioned: true, state: stateFromRow(written[0]) }
    : { transitioned: false, state: await loadRefreshState(ctx, source) };
}

export async function expireRefreshAttempt(
  ctx: Ctx,
  state: StoredRefreshState,
  now: Date = new Date(),
): Promise<{ transitioned: boolean; state: StoredRefreshState }> {
  if (state.status !== "running" || !state.attemptId || !state.lastAttemptAt) {
    return { transitioned: false, state };
  }
  const db = ctx.db<typeof schema>();
  const table = schema.refreshState;
  const cutoff = now.getTime() - REFRESH_TIMEOUT_MS;
  const written = await db.update(table)
    .set({
      status: "error",
      result: null,
      error: "同步任务超过 10 分钟仍未回传，可安全重试；上次成功数据保持不变。",
      errorCode: "timeout",
      updatedAt: now,
    })
    .where(and(
      eq(table.source, state.source),
      eq(table.attemptId, state.attemptId),
      eq(table.status, "running"),
      sql`${table.lastAttemptAt} IS NOT NULL AND ${table.lastAttemptAt} <= ${cutoff}`,
    ))
    .returning();
  return written[0]
    ? { transitioned: true, state: stateFromRow(written[0]) }
    : { transitioned: false, state: await loadRefreshState(ctx, state.source) };
}

export type RefreshCallbackDisposition = "apply" | "duplicate" | "ignored" | "legacy";

// Decide what a save callback may do before any snapshot write.
// - No attempt id: a pre-L1/legacy callback. The approved internal
//   sync channel and snapshot version guard still apply, but it can
//   never settle or fabricate per-source state.
// - Matching running attempt, or matching timeout with no retry yet:
//   apply through the existing snapshot arbitration.
// - Matching success: an idempotent repeat; do not write again.
// - Any other id or terminal attempt: ignore whole, so a late old
//   task cannot overwrite either newer data or newer state.
export function refreshCallbackDisposition(
  state: StoredRefreshState,
  attemptId: string | undefined,
): RefreshCallbackDisposition {
  if (!attemptId) return "legacy";
  if (state.attemptId !== attemptId) return "ignored";
  if (state.status === "success") return "duplicate";
  if (state.status === "running") return "apply";
  if (state.status === "error" && state.errorCode === "timeout") return "apply";
  return "ignored";
}

export type RefreshPersistOutcome = "applied" | "duplicate" | "conflict" | "ignored";

// Settle the current attempt from the snapshot store's own outcome.
// Applied and same-version identical duplicate are successful syncs;
// conflict and older-version ignored are retryable errors and retain
// last_success_at. The conditional update rechecks attempt identity
// at write time, so a retry claimed while the snapshot was being
// persisted cannot be settled by the old callback.
export async function settleRefreshCallback(
  ctx: Ctx,
  source: RefreshSource,
  attemptId: string,
  outcome: RefreshPersistOutcome,
  now: Date = new Date(),
): Promise<{ transitioned: boolean; state: StoredRefreshState }> {
  const db = ctx.db<typeof schema>();
  const table = schema.refreshState;
  const success = outcome === "applied" || outcome === "duplicate";
  const written = await db.update(table)
    .set(success
      ? {
          status: "success",
          lastSuccessAt: now,
          result: outcome === "applied" ? "已保存新快照" : "已确认同一版本，未重复写入",
          error: null,
          errorCode: null,
          updatedAt: now,
        }
      : {
          status: "error",
          result: null,
          error: outcome === "conflict"
            ? "同一版本已有不同快照，已保留先到数据；可重试。"
            : "回传版本较旧，未覆盖较新数据；可重试。",
          errorCode: outcome === "conflict" ? "conflict" : "stale_callback",
          updatedAt: now,
        })
    .where(and(eq(table.source, source), eq(table.attemptId, attemptId), completableAttempt(table)))
    .returning();
  return written[0]
    ? { transitioned: true, state: stateFromRow(written[0]) }
    : { transitioned: false, state: await loadRefreshState(ctx, source) };
}

export function refreshTaskStatusDecision(
  status: string,
  returnContractStatus: string | undefined,
): { errorCode: RefreshErrorCode; error: string } | null {
  if (status === "failed") {
    return { errorCode: "task_failed", error: "同步任务失败，可重试；上次成功数据保持不变。" };
  }
  if (status === "completed" && returnContractStatus !== "satisfied") {
    return { errorCode: "contract_unsatisfied", error: "同步任务已结束但没有回传快照，可重试；上次成功数据保持不变。" };
  }
  if (status === "completed") {
    // A tokenized callback settles state before the task can complete.
    // Still running here means the callback did not identify this
    // attempt (or its state write failed), so success is unproven.
    return { errorCode: "unconfirmed", error: "同步任务已结束，但本次保存状态未确认，可重试；页面保留已存数据。" };
  }
  // queued / running / not_found / unknown stay running until the
  // durable attempt itself reaches the server timeout. In particular,
  // an in-memory task lookup miss is not proof that work failed.
  return null;
}

export function strengthAutoSyncDue(state: StoredRefreshState, now: Date = new Date()): boolean {
  if (state.status === "running") return false;
  if (!state.lastAttemptAt) return true;
  const attemptedAt = Date.parse(state.lastAttemptAt);
  return Number.isNaN(attemptedAt) || attemptedAt <= now.getTime() - STRENGTH_AUTO_SYNC_INTERVAL_MS;
}

export function refreshDataIsStale(updatedAt: string | null, now: Date = new Date()): boolean {
  if (!updatedAt) return false;
  const updated = Date.parse(updatedAt);
  return Number.isNaN(updated) || now.getTime() - updated > REFRESH_EXPECTED_CYCLE_MS;
}
