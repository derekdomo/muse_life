import { useState } from "react";
import { statusMessage } from "./lib";

/* ---------------- L2.3 mutation 三态 ----------------
   Every write / user-started long task the client calls shows the
   same three visible states in words + symbol, never color alone,
   adjacent to the control that started it:
     ◐ 正在…  while the request is in flight,
     ✓ …      only after the server confirms (ok === true),
     ⚠ …      on a thrown error OR a business rejection
              (ok !== true: conflict / deleted / notFound /
              refused-forbidden, or the ok:false shapes of
              suggestSnippetMeta / askSnippetQuestion / ocrExtract).
   A failure keeps the typed input and the current selection exactly
   as they were. A thrown (transport/unknown) failure remembers the
   EXACT variables that failed and the retry button resubmits those
   same variables unchanged — for request-key saves that means the
   same key, so the server ledger replays instead of duplicating.
   Terminal business rejections get NO same-args retry button,
   because the server would refuse the identical call again
   (version conflict, tombstoned key, missing row, forbidden); the
   copy in lib.ts statusMessage says so and names the correct next
   step instead. The import pipeline keeps its own persistent
   generation state machine (a retry is a NEW generation attempt
   with the same file, by design) and the Q&A ask keeps its
   question-key discipline (retry submits the textarea's current
   text; unchanged text reuses the same question key). Success
   notices for rows that unmount on success (deletes, draft
   confirm) live in the parent list, so a refetch cannot lose them.
   Error copy is fixed Chinese authored here — never a raw
   exception (L0.5). Locked by validate-l2-mutation-states.mjs. */

export type MutationNotice = {
  state: "saving" | "saved" | "error";
  text: string;
};

export interface OpNotice<V> {
  notice: MutationNotice | null;
  failedVars: { vars: V } | null;
  saved: (text: string) => void;
  /** vars present = a thrown failure that may be retried verbatim;
   *  vars absent = a terminal rejection with no retry button. */
  failed: (text: string, vars?: V) => void;
  clear: () => void;
}

export function useOpNotice<V = void>(): OpNotice<V> {
  const [notice, setNotice] = useState<MutationNotice | null>(null);
  const [failedVars, setFailedVars] = useState<{ vars: V } | null>(null);
  return {
    notice,
    failedVars,
    saved: (text) => {
      setFailedVars(null);
      setNotice({ state: "saved", text });
    },
    failed: (text, vars) => {
      setFailedVars(vars === undefined ? null : { vars });
      setNotice({ state: "error", text });
    },
    clear: () => {
      setNotice(null);
      setFailedVars(null);
    },
  };
}

/** The verbatim-retry handler for a thrown failure, or undefined
 *  when there is nothing retryable (idle / saved / terminal). */
export function retryHandler<V>(
  op: OpNotice<V>,
  mutate: (vars: V) => void,
): (() => void) | undefined {
  const failed = op.failedVars;
  if (!failed || op.notice?.state !== "error") return undefined;
  return () => mutate(failed.vars);
}

/** Business-rejection copy: the known terminal statuses carry their
 *  exception + next step (lib.ts); anything else is the caller's
 *  fixed fallback. Never a success, never silent. */
export function rejectionText(status: string, fallback: string): string {
  return statusMessage(status) ?? fallback;
}

export function MutationStatus({
  notice,
  pending,
  pendingText,
  onRetry,
  retryLabel,
}: {
  notice: MutationNotice | null;
  pending?: boolean;
  pendingText?: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  const shown: MutationNotice | null = pending
    ? { state: "saving", text: pendingText ?? "正在保存…" }
    : notice;
  if (!shown) return null;
  if (shown.state === "error") {
    return (
      <div className="mt-2">
        <p role="alert" className="text-sm text-[var(--accent2)]">
          ⚠ {shown.text}
        </p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-2 rounded-lg border border-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-[var(--accent2)]"
          >
            ↻ {retryLabel ?? "重试（原样重交刚才失败的内容）"}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <p role="status" className="mt-2 text-sm font-medium">
      {shown.state === "saving" ? `◐ ${shown.text}` : `✓ ${shown.text}`}
    </p>
  );
}
