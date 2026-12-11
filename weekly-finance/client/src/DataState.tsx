import type { ReactNode } from "react";

// L2.4 presentation-only state designs. A state is never carried by
// colour: each kind has its own symbol and Chinese label, while the
// caller supplies the concrete surface, missing item and next step.
// "filtered" is deliberately not a true empty state, and "corrupt"
// is deliberately not "no data".
export type DataStateKind =
  | "loading"
  | "empty"
  | "filtered"
  | "forbidden"
  | "partial"
  | "error"
  | "stale"
  | "corrupt";

const STATE_DESIGN: Record<DataStateKind, { symbol: string; label: string }> = {
  loading: { symbol: "◐", label: "加载中" },
  empty: { symbol: "○", label: "确实没有数据" },
  filtered: { symbol: "◇", label: "当前筛选无符合项" },
  forbidden: { symbol: "⊘", label: "无权限" },
  partial: { symbol: "◑", label: "部分数据" },
  error: { symbol: "⚠", label: "读取失败" },
  stale: { symbol: "▲", label: "数据过期" },
  corrupt: { symbol: "✕", label: "数据损坏或不可解析" },
};

export function DataState({
  kind,
  children,
  onRetry,
  retryLabel = "只读重试读取",
}: {
  kind: DataStateKind;
  children: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const design = STATE_DESIGN[kind];
  return (
    <div
      className={`data-state data-state--${kind}`}
      role={kind === "error" || kind === "corrupt" ? "alert" : "status"}
    >
      <p>
        <strong>
          <span aria-hidden="true">{design.symbol}</span> {design.label}：
        </strong>
        {children}
      </p>
      {onRetry ? (
        <button type="button" className="data-state__retry" onClick={onRetry}>
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}
