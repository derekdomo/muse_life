// L2.3: one presentation contract for every user-started
// operation. Meaning always rides on a symbol plus Chinese text,
// never colour alone. This file owns no request or business
// semantics; callers classify thrown errors and business
// rejections before rendering a state here.
export type MutationFeedback = {
  kind: "saving" | "saved" | "error";
  text: string;
};

export function mutationSymbol(kind: MutationFeedback["kind"]): string {
  if (kind === "saving") return "◐";
  if (kind === "saved") return "✓";
  return "⚠";
}

export function MutationState({
  feedback,
  retryLabel,
  onRetry,
}: {
  feedback: MutationFeedback | null;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  if (!feedback) return null;
  return (
    <div
      className={`mutation-state mutation-state--${feedback.kind}`}
      role={feedback.kind === "error" ? "alert" : "status"}
      aria-live="polite"
    >
      <span>
        <span aria-hidden="true">{mutationSymbol(feedback.kind)}</span> {feedback.text}
      </span>
      {feedback.kind === "error" && onRetry ? (
        <button type="button" className="mutation-state__retry" onClick={onRetry}>
          {retryLabel ?? "原样重试"}
        </button>
      ) : null}
    </div>
  );
}
