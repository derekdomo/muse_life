// L2.4 (muse_life plans.md): 空态、加载、无权限、部分数据、错误和
// stale 都有独立设计，不复用模糊的通用提示。 Presentation only —
// this component renders words; it reads nothing, writes nothing,
// and every retry it can show is handed in by the caller as a
// read-only re-read of the SAME query (never an import / AI / OCR /
// write mutation).
//
// The six kinds, each with its own symbol + Chinese label so no
// state rides on color alone (color-weak friendly):
//   ◐ 加载中     names what is being read; never a fake empty, never 0
//   ○ 真空态     the read SUCCEEDED and the data really is absent
//   ◍ 分组/筛选无符合项  data exists, this group/filter matches none
//   ⛔ 无权限     not an empty state, not a read failure, no content
//   ◑ 部分数据   what exists is shown; what is missing is named item
//                by item and never counted as 0 / 0%
//   ⚠ 读取失败   apart from empty; old data, when kept, is labeled
//   ◔ 旧数据     only a real timestamp or the code's existing
//                live-version token — this app has NO freshness
//                threshold, so no freshness verdict is invented
// Locked by validate-l2-state-designs.mjs.

import type { ReactNode } from "react";

export type ReadStateKind =
  | "loading"
  | "empty"
  | "filtered"
  | "forbidden"
  | "partial"
  | "error"
  | "stale";

export const READ_STATE_META: Record<
  ReadStateKind,
  { symbol: string; label: string }
> = {
  loading: { symbol: "◐", label: "加载中" },
  empty: { symbol: "○", label: "真空态" },
  filtered: { symbol: "◍", label: "分组/筛选无符合项" },
  forbidden: { symbol: "⛔", label: "无权限" },
  partial: { symbol: "◑", label: "部分数据" },
  error: { symbol: "⚠", label: "读取失败" },
  stale: { symbol: "◔", label: "旧数据" },
};

/** A real react-query dataUpdatedAt, shown as-is. 0 / invalid means
 *  no successful read has landed — say so instead of inventing a
 *  time. No age, no "新鲜/过期" verdict: the code has no threshold. */
export function fmtReadTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "尚无成功读取时间";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

export function ReadState({
  kind,
  title,
  detail,
  actions,
  compact,
  children,
}: {
  kind: ReadStateKind;
  title: string;
  detail?: string;
  /** Read-only retries / navigation only, each ≥44px tall. */
  actions?: Array<{ label: string; onClick: () => void; disabled?: boolean }>;
  compact?: boolean;
  children?: ReactNode;
}) {
  const meta = READ_STATE_META[kind];
  const urgent = kind === "error" || kind === "forbidden";
  if (compact) {
    return (
      <div
        role={urgent ? "alert" : "status"}
        data-read-state={kind}
        className="mt-2 text-sm leading-relaxed text-[var(--dim)]"
      >
        <p>
          <span className="font-semibold text-[var(--text)]">
            {meta.symbol} {meta.label}：
          </span>
          {title}
          {detail ? ` ${detail}` : ""}
        </p>
        {actions && actions.length > 0 && (
          <p className="mt-2 flex flex-wrap gap-2">
            {actions.map((a) => (
              <button
                key={a.label}
                type="button"
                disabled={a.disabled}
                onClick={a.onClick}
                className="min-h-[44px] rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-medium text-[var(--text)] disabled:opacity-50"
              >
                {a.label}
              </button>
            ))}
          </p>
        )}
        {children}
      </div>
    );
  }
  return (
    <div
      role={urgent ? "alert" : "status"}
      data-read-state={kind}
      className={`mt-3 rounded-xl border p-4 ${
        kind === "empty" || kind === "filtered"
          ? "border-dashed border-[var(--border)]"
          : urgent
            ? "border-[var(--accent2)]"
            : "border-[var(--border)] bg-[var(--surface)]"
      }`}
    >
      <p className="text-sm font-semibold">
        {meta.symbol} {meta.label}：{title}
      </p>
      {detail && (
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{detail}</p>
      )}
      {actions && actions.length > 0 && (
        <p className="mt-3 flex flex-wrap gap-2">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              disabled={a.disabled}
              onClick={a.onClick}
              className="min-h-[44px] rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {a.label}
            </button>
          ))}
        </p>
      )}
      {children}
    </div>
  );
}
