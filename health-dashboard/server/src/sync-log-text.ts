import type { RefreshErrorCode } from "./refresh-state";

// L0.5: sync-ledger text is a fixed category, never free text. No caller
// string, health/training value, date, count, local path, upstream JSON,
// or upstream exception can reach a sync_log note: writers name one of
// these categories, and readers re-map every stored row through the same
// allowlist, so a legacy free-text note is presented only as its generic
// source/status category.

export type SyncLogSource = "health" | "strength" | "system";
export type SyncLogStatus = "saved" | "failed" | "diagnosed";
export type SyncLogCategory =
  | "snapshot_saved"
  | "readiness_archive_failed"
  | "diagnostics_run"
  | "client_reported"
  | `refresh_failed_${RefreshErrorCode}`;

const SOURCE_LABELS: Record<SyncLogSource, string> = {
  health: "Apple 健康",
  strength: "训练记录",
  system: "系统",
};

const REFRESH_FAILURE_TEXT: Record<RefreshErrorCode, string> = {
  spawn_failed: "同步任务暂时无法启动，可重试；上次成功数据保持不变。",
  task_failed: "同步任务失败，可重试；上次成功数据保持不变。",
  contract_unsatisfied: "同步任务已结束但没有回传快照，可重试；上次成功数据保持不变。",
  timeout: "同步任务超时仍未回传，可安全重试；上次成功数据保持不变。",
  stale_callback: "回传版本较旧，未覆盖较新数据；可重试。",
  conflict: "同一版本已有不同快照，已保留先到数据；可重试。",
  unconfirmed: "同步任务已结束，但本次保存状态未确认，可重试；页面保留已存数据。",
};

export const REFRESH_ERROR_CODES = Object.keys(REFRESH_FAILURE_TEXT) as RefreshErrorCode[];

function genericNote(source: SyncLogSource, status: SyncLogStatus): string {
  if (status === "saved") return `${SOURCE_LABELS[source]}快照已保存`;
  if (status === "diagnosed") return "一键体检已完成";
  return `${SOURCE_LABELS[source]}同步失败，可重试；上次成功数据保持不变。`;
}

export function syncLogNote(source: SyncLogSource, status: SyncLogStatus, category: SyncLogCategory): string {
  if (category === "snapshot_saved" && status === "saved") return `${SOURCE_LABELS[source]}快照已保存`;
  if (category === "readiness_archive_failed") return "准备度评分存档写入失败；趋势位可能缺当日分数";
  if (category === "diagnostics_run") return "一键体检已完成";
  if (category.startsWith("refresh_failed_")) {
    const code = category.slice("refresh_failed_".length) as RefreshErrorCode;
    const text = REFRESH_FAILURE_TEXT[code];
    if (text) return `${SOURCE_LABELS[source]}同步失败 · ${text}`;
  }
  return genericNote(source, status);
}

const ALL_CATEGORIES: SyncLogCategory[] = [
  "snapshot_saved",
  "readiness_archive_failed",
  "diagnostics_run",
  "client_reported",
  ...REFRESH_ERROR_CODES.map((code): SyncLogCategory => `refresh_failed_${code}`),
];

/** Read-side allowlist: exact current category text survives; anything else (legacy free text) becomes the generic category. */
export function syncLogNoteForRead(source: SyncLogSource, status: SyncLogStatus, stored: string): string {
  for (const category of ALL_CATEGORIES) {
    if (syncLogNote(source, status, category) === stored) return stored;
  }
  return genericNote(source, status);
}
