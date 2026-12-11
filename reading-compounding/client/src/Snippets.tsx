import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiRequest } from "./api";
import { MutationStatus, rejectionText, retryHandler, useOpNotice, type MutationNotice } from "./MutationStatus";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";
import {
FIELDS,
FixedFailureError,
SNIPPET_SOURCE_LABEL,
fixedFailureText,
newRequestId,
snippetVersionState,
sourceLabelOf,
statusMessage,
type Book,
type Card,
type Library,
type Snippet,
} from "./lib";

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[15px]";
const labelCls = "block text-sm font-medium mb-1";

function parseTagInput(raw: string): string[] {
  return [...new Set(raw.split(/[,，、]/).map((t) => t.trim()).filter(Boolean))];
}

function DraftCard({
  draft,
  books,
  onDone,
}: {
  draft: Snippet;
  books: Book[];
  // L2.3: confirm/discard success lives in the parent list — this
  // draft card unmounts on the confirming refetch either way.
  onDone: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(draft.text);
  const [bookTitle, setBookTitle] = useState(
    draft.bookTitle === "出处待确认" ? "" : draft.bookTitle,
  );
  const [chapterLabel, setChapterLabel] = useState(draft.chapterLabel ?? "");
  const [bookId, setBookId] = useState<string>("");
  const confirmOp = useOpNotice<ApiRequest<typeof api, "confirmSnippetDraft">>();
  const discardOp = useOpNotice<number>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const confirm = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "confirmSnippetDraft">) =>
      api.confirmSnippetDraft(args),
    onSuccess: (res) => {
      if (res.ok) {
        onDone("草稿已确认存为片段");
        invalidate();
      } else {
        if (res.status === "conflict") invalidate();
        confirmOp.failed(rejectionText(res.status, "确认失败，草稿还在。"));
      }
    },
    onError: (_e, args) => confirmOp.failed("确认失败，草稿还在。", args),
  });

  const discard = useMutation({
    mutationFn: (id: number) => api.deleteSnippet({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        onDone("草稿已丢弃");
        invalidate();
      } else discardOp.failed(rejectionText(res.status, "丢弃失败，草稿还在。"));
    },
    onError: (_e, id) => discardOp.failed("丢弃失败，草稿还在。", id),
  });

  return (
    <article className="rounded-xl border-2 border-dashed border-[var(--accent2)] bg-[var(--surface)] p-4">
      <p className="text-xs font-medium text-[var(--accent2)]">
        待确认草稿 · 来源：{SNIPPET_SOURCE_LABEL[draft.source]} — 核对无误才会成为片段
      </p>
      <div className="mt-3 space-y-3">
        <div>
          <label htmlFor={`d-text-${draft.id}`} className={labelCls}>原文（逐字核对）</label>
          <textarea {...FIELDS.confirmSnippetDraft.text} id={`d-text-${draft.id}`} value={text} onChange={(e) => setText(e.target.value)} rows={3} className={`${inputCls} font-serif-book`} />
        </div>
        <div className="flex gap-2">
          <div className="flex-1">
            <label htmlFor={`d-title-${draft.id}`} className={labelCls}>书名</label>
            <input {...FIELDS.confirmSnippetDraft.bookTitle} id={`d-title-${draft.id}`} value={bookTitle} onChange={(e) => setBookTitle(e.target.value)} className={inputCls} />
          </div>
          <div className="flex-1">
            <label htmlFor={`d-ch-${draft.id}`} className={labelCls}>章节（不知可留空）</label>
            <input {...FIELDS.confirmSnippetDraft.chapterLabel} id={`d-ch-${draft.id}`} value={chapterLabel} onChange={(e) => setChapterLabel(e.target.value)} placeholder="留空显示为章节不详" className={inputCls} />
          </div>
        </div>
        <div>
          <label htmlFor={`d-book-${draft.id}`} className={labelCls}>关联书单中的书（可不选）</label>
          <select id={`d-book-${draft.id}`} value={bookId} onChange={(e) => setBookId(e.target.value)} className={inputCls}>
            <option value="">不关联</option>
            {books.map((b) => (
              <option key={b.id} value={b.id}>《{b.title}》</option>
            ))}
          </select>
        </div>
        <MutationStatus
          notice={confirmOp.notice}
          pending={confirm.isPending}
          pendingText="正在确认存为片段…"
          onRetry={retryHandler(confirmOp, (v) => confirm.mutate(v))}
        />
        <MutationStatus
          notice={discardOp.notice}
          pending={discard.isPending}
          pendingText="正在丢弃草稿…"
          onRetry={retryHandler(discardOp, (v) => discard.mutate(v))}
        />
        <div className="flex gap-2">
          <button
            type="button"
            disabled={confirm.isPending || !text.trim() || !bookTitle.trim()}
            onClick={() =>
              confirm.mutate({
                id: draft.id,
                version: draft.version,
                text: text.trim(),
                bookTitle: bookTitle.trim(),
                chapterLabel: chapterLabel.trim() || null,
                bookId: bookId ? Number(bookId) : null,
              })
            }
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {confirm.isPending ? "◐ 确认中…" : "确认存为片段"}
          </button>
          {confirmDiscard ? (
            <button
              type="button"
              disabled={discard.isPending}
              onClick={() => discard.mutate(draft.id)}
              className="rounded-lg bg-[var(--accent2)] px-4 py-2 text-sm font-medium text-white"
            >
              {discard.isPending ? "◐ 正在丢弃…" : "确认丢弃草稿？"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDiscard(true)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm text-[var(--dim)]"
            >
              丢弃
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

interface QaTurn {
  question: string;
  answer: string;
  suggestedCore: string | null;
  // The pinned citation of THIS ask (CMP-READ-001 closure), bound
  // from the server response that produced this turn: the
  // questionRequestId the ask was sent with, the snippet id and the
  // stored version actually answered against, and the response-time
  // 原文/出处 snapshot. 「查看本次原文」 shows THIS snapshot — it
  // never re-reads the library, so a later snippet update can never
  // graft this answer onto a newer source. Null only for a response
  // that carried no binding (defensive; the server always sends
  // one for an answered ask).
  questionRequestId: string | null;
  snippetId: number | null;
  snippetVersion: number | null;
  sourceText: string;
  sourceLabel: string;
}

// 「对这段提问」 panel. Three blocks are always kept apart:
//   原文 (pinned, read-only, with 书名/版本/章节 provenance)
//   我的问题 (the owner's own words)
//   Muse 的解释 (model output, labeled as such — never dressed
//   up as 原文 or as a book source)
// The exchange lives only in this panel's state. A failed/timed-out
// ask keeps the question in the textarea (draft preserved) and the
// pinned 原文 stays put; nothing becomes a knowledge card until the
// owner taps 整理这轮为卡 on ONE turn, edits that turn's draft
// （我的一句话结论 / 我的批注 kept apart), and confirms the save —
// which goes through the same request-key ledger as every other
// card save, carrying the turn's pinned citation as its binding.
//
// Ask identity discipline: each question text is bound to one
// questionRequestId. A retry of the SAME text reuses the id;
// editing the text makes it a NEW question with a fresh id (even
// while an earlier ask is still in flight). A response is applied
// only while it is still the in-flight ask — a late response for a
// superseded question is dropped, and a response never clears a
// question draft the owner has since edited.
//
// After a save the panel keeps a RECEIPT (CMP-READ-001): the
// server's actual cardId + this snippet's id, the stored row's
// 一句话核心 and 出处 read back from the library, and buttons that
// jump to that exact card / back to this exact snippet. A failed
// read-back says 「已保存，详情暂未读出」 and retries READ-ONLY —
// it never re-creates the card under a new key.
interface QaReceipt {
  cardId: number;
  replayed: boolean;
}

function SnippetQaPanel({
  snippet,
  cards,
  onViewCard,
}: {
  snippet: Snippet;
  cards: Card[];
  onViewCard: (cardId: number) => void;
}) {
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState<QaTurn[]>([]);
  const [question, setQuestion] = useState("");
  const [askError, setAskError] = useState<string | null>(null);
  const [askDone, setAskDone] = useState<string | null>(null);
  // Per-turn card draft: which turn is being distilled, and the
  // owner's own words for it. The conclusion starts from that
  // turn's suggestion (labeled 建议） but is the owner's to rewrite;
  // the annotation is always the owner's own, never prefilled.
  const [draftTurn, setDraftTurn] = useState<number | null>(null);
  const [core, setCore] = useState("");
  const [annotation, setAnnotation] = useState("");
  // The draft's source moved since its turn was answered, and the
  // owner has NOT yet chosen: the save button is replaced by the
  // explicit choice UI (old pinned citation vs current snippet).
  const [sourceChoicePending, setSourceChoicePending] = useState(false);
  const [sourceCompare, setSourceCompare] = useState<"pinned" | "current">("pinned");
  const [cardMsg, setCardMsg] = useState<string | null>(null);
  // L2.3: only a THROWN card-save failure is verbatim-retryable
  // (same save key + same args, so the ledger replays); conflict /
  // moved-source / deleted keep their dedicated choice UI below.
  const [cardRetry, setCardRetry] = useState<{
    useCurrentSource: boolean;
    args: ApiRequest<typeof api, "createCard">;
  } | null>(null);
  const [receipt, setReceipt] = useState<QaReceipt | null>(null);
  // The receipt's card was saved but a fresh read says it is gone
  // (deleted since): stated plainly, never rebuilt from the answer.
  const [receiptGone, setReceiptGone] = useState(false);
  const [readbackBusy, setReadbackBusy] = useState(false);
  // L2.4: a FAILED re-read is not evidence the card is gone — the
  // old library copy simply predates the save.
  const [readbackFailed, setReadbackFailed] = useState(false);
  // On a payload conflict the authoritative stored result for this
  // key is surfaced (the card the original save committed), while
  // the current inputs stay untouched below. That card is located
  // ONLY by the ledger resultId the server returns for this key —
  // never by guessing another card from this snippet or from a
  // list position. When no resultId comes back, or the card cannot
  // be read back by that exact id, the panel says so plainly
  // (已保存，但暂时无法定位这张卡) and offers a read-only retry.
  const [conflictCardId, setConflictCardId] = useState<number | null>(null);
  const [conflictUnlocated, setConflictUnlocated] = useState(false);
  const [conflictReadbackBusy, setConflictReadbackBusy] = useState(false);
  const [snippetGone, setSnippetGone] = useState(false);
  // Which turn's pinned citation is expanded (「查看本次原文」).
  const [sourceOpenTurn, setSourceOpenTurn] = useState<number | null>(null);
  const cardKeyRef = useRef<string>(newRequestId());
  const questionKeyRef = useRef<string>(newRequestId());
  // The question text the current questionKeyRef is bound to, the
  // in-flight ask's id + text, and a mirror of the textarea so a
  // late response can tell whether the owner has edited since.
  const keyBoundTextRef = useRef<string>("");
  const pendingAskRef = useRef<{ id: string; text: string } | null>(null);
  const questionRef = useRef<string>("");

  const onQuestionChange = (value: string) => {
    setQuestion(value);
    questionRef.current = value;
    // Editing the question makes it a NEW question: it gets a
    // fresh id, so a retry of the edited text never reuses the
    // previous question's id — and an in-flight ask for the old
    // text keeps its own id and cannot claim the new draft.
    if (value.trim() !== keyBoundTextRef.current) {
      questionKeyRef.current = newRequestId();
      keyBoundTextRef.current = value.trim();
    }
  };

  const ask = useMutation({
    mutationFn: (q: string) =>
      api.askSnippetQuestion({
        snippetId: snippet.id,
        question: q,
        questionRequestId: questionKeyRef.current,
        snippetVersion: snippet.version,
        history: turns.slice(-6).map((t) => ({ question: t.question, answer: t.answer })),
      }),
    onSuccess: (res, q) => {
      // Late-response guard: apply the answer only if this ask is
      // still the in-flight one AND the response's consumed binding
      // is that ask's id. A superseded response is dropped whole —
      // it adds no turn and clears nothing.
      const pending = pendingAskRef.current;
      if (!pending || pending.text !== q) return;
      if (res.ok && res.questionRequestId !== pending.id) return;
      pendingAskRef.current = null;
      if (res.ok) {
        // The question is consumed: the next one gets a fresh id.
        questionKeyRef.current = newRequestId();
        keyBoundTextRef.current = "";
        setTurns((prev) => [
          ...prev,
          {
            question: q,
            answer: res.answer,
            suggestedCore: res.suggestedCore,
            questionRequestId: res.questionRequestId,
            snippetId: res.snippetId,
            snippetVersion: res.snippetVersion,
            sourceText: res.sourceText,
            sourceLabel: res.sourceLabel,
          },
        ]);
        // Clear the textarea ONLY if the owner has not edited it
        // since submitting — an edited new draft is never cleared
        // by a late answer.
        if (questionRef.current.trim() === q) {
          setQuestion("");
          questionRef.current = "";
        }
        setAskError(null);
        setAskDone("已得到回答（问答只在本面板内存里、未落库，关掉即失；确认存卡才写记录）");
      } else if (res.forbidden) {
        setAskError("当前身份无权提问（仅所有者可用），原样重试仍会被拒绝。问题草稿还在输入框里，请以所有者身份打开后再问。");
      } else {
        setAskError("这段片段暂时无法提问（可能已被删除或已更新）。问题草稿还在输入框里；片段更新过的话，刷新列表后重新打开提问再问。");
      }
    },
    // Failure/timeout: the draft is NOT cleared and no turn is
    // added, so there is never a half-finished exchange or half a
    // card. The question key is NOT rotated either: a retry of the
    // same text re-asks under the same questionRequestId.
    onError: (_err, q) => {
      const pending = pendingAskRef.current;
      if (!pending || pending.text !== q) return;
      pendingAskRef.current = null;
      setAskError("提问失败或超时。问题草稿还在输入框里，原文上下文没有丢；重试提交的是输入框现在的文字——没改动时沿用同一问题键，改过就是一个新问题。");
    },
  });

  const submitAsk = () => {
    const q = question.trim();
    if (!q || ask.isPending) return;
    // The ask is sent under the id currently bound to this exact
    // text (a retry after a failure reuses it, because neither the
    // text nor the key changed).
    keyBoundTextRef.current = q;
    pendingAskRef.current = { id: questionKeyRef.current, text: q };
    setAskDone(null);
    ask.mutate(q);
  };

  // Open ONE turn's conclusion as an editable card draft. Only the
  // suggestion is carried in (as the editable conclusion, labeled
  // 建议）; the annotation starts empty — it is the owner's own
  // words or nothing.
  const openTurnDraft = (index: number) => {
    const t = turns[index];
    if (!t) return;
    setDraftTurn(index);
    setCore(t.suggestedCore ?? "");
    setAnnotation("");
    setCardMsg(null);
    setSourceChoicePending(false);
    setSourceCompare("pinned");
    setConflictCardId(null);
    setConflictUnlocated(false);
    setReceipt(null);
    setReceiptGone(false);
    // A new save intent gets a fresh save key.
    cardKeyRef.current = newRequestId();
  };

  const draftData = draftTurn != null ? turns[draftTurn] : undefined;
  // Has the live snippet moved away from the draft turn's pinned
  // citation? Compared on the live library row (version + 原文 +
  // 出处 label) against the turn's response-time snapshot.
  const draftSourceMoved =
    draftData != null &&
    draftData.snippetVersion != null &&
    (draftData.snippetVersion !== snippet.version ||
      draftData.sourceText !== snippet.text ||
      draftData.sourceLabel !== sourceLabelOf(snippet));

  const buildCardArgs = (
    useCurrentSource: boolean,
  ): ApiRequest<typeof api, "createCard"> => {
    const t = draftTurn != null ? turns[draftTurn] : undefined;
    // The save carries the turn's pinned citation as its binding.
    // When the owner explicitly chose the current source after a
    // move, the binding is re-based on the CURRENT stored row —
    // by their tap, never silently. A turn without a binding
    // saves as a plain card, exactly like before.
    const binding =
      t && t.questionRequestId != null && t.snippetVersion != null
        ? useCurrentSource
          ? {
              qaQuestionRequestId: t.questionRequestId,
              qaSnippetVersion: snippet.version,
              qaSourceText: snippet.text,
              qaSourceLabel: sourceLabelOf(snippet),
            }
          : {
              qaQuestionRequestId: t.questionRequestId,
              qaSnippetVersion: t.snippetVersion,
              qaSourceText: t.sourceText,
              qaSourceLabel: t.sourceLabel,
            }
        : {};
    return {
      requestId: cardKeyRef.current,
      core: core.trim(),
      snippetId: snippet.id,
      annotation: annotation.trim() || undefined,
      ...binding,
    };
  };

  const saveCard = useMutation({
    mutationFn: (vars: {
      useCurrentSource: boolean;
      args: ApiRequest<typeof api, "createCard">;
    }) => api.createCard(vars.args),
    onSuccess: (res, { useCurrentSource }) => {
      setCardRetry(null);
      if (res.ok && res.id != null) {
        cardKeyRef.current = newRequestId();
        // Keep the receipt bound to the SERVER's actual card id and
        // this snippet — not to anything the model suggested.
        setReceipt({ cardId: res.id, replayed: res.status === "replayed" });
        setReceiptGone(false);
        setDraftTurn(null);
        setSourceChoicePending(false);
        setConflictCardId(null);
        setConflictUnlocated(false);
        setCardMsg(null);
        void queryClient.invalidateQueries({ queryKey: ["library"] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else if (
        res.status === "conflict" &&
        res.resultId == null &&
        !useCurrentSource &&
        draftSourceMoved
      ) {
        // The server refused the pinned binding: the source moved
        // since this discussion. NOTHING was written under this
        // key. Keep the draft exactly as it is and make the owner
        // choose — old pinned citation vs the current snippet —
        // before any save goes out under a binding again.
        setSourceChoicePending(true);
        setSourceCompare("pinned");
        setCardMsg(null);
      } else if (res.status === "conflict") {
        // Same key, different payload: the original save IS on the
        // server. Keep the current inputs exactly as they are and
        // surface that authoritative stored card — located ONLY by
        // the ledger resultId the server returns for this key
        // (res.resultId), never by guessing another card from this
        // snippet or from a list position.
        setCardMsg("这个保存键先前已经存下过一张卡（内容和这次输入不同），你的输入保留在下面，没有被覆盖。原样重试会被再次拒绝，所以没有原样重试按钮；要把现在的输入另存一张，先取消整理再重新整理这轮（会换一把新保存键）。");
        const authoritativeId = res.resultId;
        if (authoritativeId != null) {
          setConflictCardId(authoritativeId);
          setConflictUnlocated(false);
          void (async () => {
            await queryClient.refetchQueries({ queryKey: ["library"] });
            const lib = queryClient.getQueryData<Library>(["library"]);
            if (!lib?.cards.some((c) => c.id === authoritativeId)) {
              setConflictUnlocated(true);
            }
          })();
        } else {
          setConflictCardId(null);
          setConflictUnlocated(true);
        }
      } else {
        // Deleted / notFound / refused: inputs stay in the form.
        // A tombstoned key rotates so the form's own save button
        // can store the kept input as a new card.
        if (res.status === "deleted") cardKeyRef.current = newRequestId();
        setCardMsg(statusMessage(res.status) ?? "保存知识卡失败，输入还在下面。");
      }
    },
    // A lost response does NOT rotate the key: retrying replays the
    // same save instead of creating a second card.
    onError: (_e, vars) => {
      setCardMsg("保存知识卡失败，输入还在下面，可以重试（会沿用同一次保存，不会重复建卡）。");
      setCardRetry(vars);
    },
  });

  // Read-only receipt read-back: refetch the library and look the
  // card up by its real id. Never calls createCard again.
  const readback = async () => {
    if (!receipt) return;
    setReadbackBusy(true);
    try {
      await queryClient.refetchQueries({ queryKey: ["library"] });
      const state = queryClient.getQueryState(["library"]);
      const lib = queryClient.getQueryData<Library>(["library"]);
      if (state?.status !== "success" || !lib || lib.forbidden) {
        setReadbackFailed(true);
      } else {
        setReadbackFailed(false);
        if (!lib.cards.some((c) => c.id === receipt.cardId)) setReceiptGone(true);
      }
    } finally {
      setReadbackBusy(false);
    }
  };

  // Read-only retry for a conflict whose authoritative card could
  // not be located: refetch the library and look up ONLY the exact
  // ledger resultId again. It never re-creates a card, and never
  // substitutes another card from this snippet. With no resultId
  // there is no exact id to look up, so it stays unlocated.
  const conflictReadback = async () => {
    if (conflictCardId == null) {
      setConflictUnlocated(true);
      return;
    }
    setConflictReadbackBusy(true);
    try {
      await queryClient.refetchQueries({ queryKey: ["library"] });
      const lib = queryClient.getQueryData<Library>(["library"]);
      setConflictUnlocated(!lib?.cards.some((c) => c.id === conflictCardId));
    } finally {
      setConflictReadbackBusy(false);
    }
  };

  const backToSnippet = () => {
    const el = document.getElementById(`snippet-${snippet.id}`);
    if (el) {
      setSnippetGone(false);
      el.scrollIntoView({ block: "center" });
    } else {
      setSnippetGone(true);
    }
  };

  const receiptCard = receipt ? cards.find((c) => c.id === receipt.cardId) : undefined;
  const conflictCard = conflictCardId != null
    ? cards.find((c) => c.id === conflictCardId)
    : undefined;

  const canAsk = question.trim().length > 0 && !ask.isPending;

  return (
    <section
      aria-label={`对这段提问：${snippet.bookTitle}`}
      className="mt-3 border-t border-[var(--border)] pt-3"
    >
      {/* Pinned source: read-only, never mixed into the answer flow. */}
      <div className="rounded-lg border-2 border-[var(--text)] bg-[var(--bg)] p-3">
        <p className="text-xs font-semibold">
          原文 · 出处固定（不可编辑）
        </p>
        <p className="mt-0.5 text-xs text-[var(--dim)]">{sourceLabelOf(snippet)}</p>
        <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
          「{snippet.text}」
        </blockquote>
      </div>

      <Provenance
        title="问答与建议核心"
        lines={[
          "【原始记录】上方原文与出处、每轮「本次原文」快照都来自存下的片段行（回答时固定，片段之后更新也不改写快照）；你的问题是你输入的文字。",
          "【推断值】Muse 的解释与「建议核心」是 AI 推断产出，不是原文、也不是已核实的书中事实。送入推断的只有这一条片段的原文与出处、你的问题、以及本面板最近 6 轮问答；提示词要求回答约 450 字内、建议核心不超过 60 字，但代码只校验它们是字符串并去首尾空白，超长不截断。生成模型、生成时刻与置信度未记录/无法确认，同一问题重问可能得到不同回答。",
          "问答本身不落库（只在本面板内存里，关掉即失）；只有你确认存卡才写记录，存下的核心与批注以你提交时的文字为准【原始记录】，卡上不记录它改动过建议多少。回执与冲突提示按保存键读回真实卡行，读不到就明说，不从答复重建。",
        ]}
        missing={[
          ...(turns.length === 0 ? ["本面板暂无问答轮次"] : []),
          ...(snippet.chapterLabel == null ? ["本条章节未记录（出处显示章节不详）"] : []),
          ...(snippet.versionLabel == null ? ["本条版本标签未记录"] : []),
        ]}
      />

      {turns.length === 0 && (
        <ReadState kind="empty" compact title="本面板确实还没有问答轮次" detail="问答只在本面板内存里、不落库；关掉重开也是这个空态，不代表从没问过。在下方提问即可开始。" />
      )}
      {turns.map((t, i) => (
        <div key={i} className="mt-3 space-y-2">
          <div className="rounded-lg border border-[var(--border)] p-3">
            <p className="text-xs font-semibold text-[var(--accent)]">我的问题</p>
            <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed">{t.question}</p>
          </div>
          <div className="rounded-lg border-l-4 border-[var(--accent)] bg-[var(--accent)]/5 p-3">
            <p className="text-xs font-semibold text-[var(--accent)]">
              Muse 的解释 · 模型生成，不是原文
            </p>
            <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed">{t.answer}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                aria-expanded={sourceOpenTurn === i}
                onClick={() => setSourceOpenTurn(sourceOpenTurn === i ? null : i)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                {sourceOpenTurn === i ? "收起本次原文" : "查看本次原文"}
              </button>
              <button
                type="button"
                onClick={() => openTurnDraft(i)}
                className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
              >
                整理这轮为卡
              </button>
            </div>
            {sourceOpenTurn === i && (
              <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                <p className="text-xs font-semibold">
                  本次原文 · 这轮回答时的固定快照
                </p>
                <p className="mt-0.5 text-xs text-[var(--dim)]">{t.sourceLabel}</p>
                <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                  「{t.sourceText}」
                </blockquote>
                <p className="mt-2 text-xs text-[var(--dim)]">
                  这是这轮讨论被回答时引用的原文，固定在本轮上；片段之后被更新也不会改写这里。
                </p>
              </div>
            )}
          </div>
        </div>
      ))}

      <div className="mt-3">
        <label htmlFor={`qa-q-${snippet.id}`} className={labelCls}>
          {turns.length > 0 ? "继续追问（就这段原文）" : "向 Muse 提问（就这段原文）"}
        </label>
        <textarea
          {...FIELDS.askSnippetQuestion.question} id={`qa-q-${snippet.id}`}
          value={question}
          onChange={(e) => onQuestionChange(e.target.value)}
          rows={3}
          placeholder="例如：这句话里的「想要」和「需要」怎么区分？"
          className={inputCls}
        />
        {ask.isPending && (
          <p role="status" className="mt-2 text-sm font-medium">
            ◐ Muse 正在思考…（回答只进本面板，不会自动保存）
          </p>
        )}
        {!ask.isPending && askDone && (
          <p role="status" className="mt-2 text-sm font-medium">
            ✓ {askDone}
          </p>
        )}
        {askError && (
          <p role="alert" className="mt-2 text-sm text-[var(--accent2)]">
            ⚠ {askError}
          </p>
        )}
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={!canAsk}
            onClick={submitAsk}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {ask.isPending ? "◐ Muse 思考中…" : turns.length > 0 ? "继续提问" : "提问"}
          </button>
          {askError && (
            <button
              type="button"
              disabled={!canAsk}
              onClick={submitAsk}
              className="rounded-lg border border-[var(--accent2)] px-4 py-2 text-sm font-medium text-[var(--accent2)] disabled:opacity-50"
            >
              ↻ 重试提问
            </button>
          )}
        </div>
      </div>

      {receipt ? (
        <div className="mt-3 rounded-lg border border-[var(--ok)] p-3" role="status">
          {receiptGone ? (
            <>
              <p className="text-sm font-medium text-[var(--accent2)]">
                ▲ 这张卡已不存在（可能已被删除），不会从答复里重建它。
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={backToSnippet}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
                >
                  回到原片段
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReceipt(null);
                    setReceiptGone(false);
                  }}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
                >
                  用当前输入另存为新卡
                </button>
              </div>
            </>
          ) : receiptCard ? (
            <>
              <p className="text-sm font-medium text-[var(--ok)]">
                {receipt.replayed
                  ? "✓ 原键已保存 — 这次保存命中的就是先前存下的那张卡，没有重复建卡。"
                  : "✓ 已保存为知识卡。"}
              </p>
              <p className="font-serif-book mt-2 text-[15px] leading-relaxed">
                {receiptCard.core}
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                出处：{receiptCard.sourceLabel ?? sourceLabelOf(snippet)}
              </p>
              {receiptCard.qaSourceText != null && (
                <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-xs font-semibold">
                    当次讨论引用 · 已固定在这张卡上
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    {receiptCard.qaSourceLabel}
                  </p>
                  <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                    「{receiptCard.qaSourceText}」
                  </blockquote>
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onViewCard(receipt.cardId)}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--on-accent)]"
                >
                  查看这张卡
                </button>
                <button
                  type="button"
                  onClick={backToSnippet}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
                >
                  回到原片段
                </button>
                <button
                  type="button"
                  onClick={() => setReceipt(null)}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
                >
                  再存一张新的
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm font-medium text-[var(--ok)]">
                ✓ 已保存，详情暂未读出。
              </p>
              <p className="mt-1 text-xs text-[var(--dim)]">
                卡已经存下（编号 {receipt.cardId}），只是这次没读出它的内容。重新读取只是读，不会再建一张卡。
              </p>
              {readbackFailed && (
                <ReadState kind="error" compact title="重新读取书房失败" detail="手上的还是保存前的旧书房，所以不能凭它判断这张卡在不在；卡的保存结果不变，可再只读重试。" />
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={readbackBusy}
                  onClick={() => void readback()}
                  className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
                >
                  {readbackBusy ? "读取中…" : "重新读取详情"}
                </button>
                <button
                  type="button"
                  onClick={backToSnippet}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
                >
                  回到原片段
                </button>
              </div>
            </>
          )}
          {snippetGone && (
            <p className="mt-2 text-sm text-[var(--accent2)]">
              ▲ 原片段已删除，出处不可用。
            </p>
          )}
        </div>
      ) : draftData ? (
          <div className="mt-3 space-y-3 rounded-lg border border-dashed border-[var(--accent)] p-3">
            <p className="text-sm font-medium">
              整理这轮为卡 · 第 {(draftTurn ?? 0) + 1} 轮讨论
            </p>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <p className="text-xs font-semibold">这轮的固定原文出处</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">{draftData.sourceLabel}</p>
              <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                「{draftData.sourceText}」
              </blockquote>
              <p className="mt-2 text-xs text-[var(--dim)]">
                保存后，这张卡会带着这轮讨论的固定引用 — 之后片段更新也不会改写它。
              </p>
            </div>
            <div>
              <label htmlFor={`qa-core-${snippet.id}`} className={labelCls}>
                我的一句话结论（带「建议」的是 Muse 的提炼，可改成你自己的话）
              </label>
              <input
                {...FIELDS.createCard.core} id={`qa-core-${snippet.id}`}
                value={core}
                onChange={(e) => setCore(e.target.value)}
                placeholder="用一句话写下这轮讨论的结论"
                className={inputCls}
              />
              {draftData.suggestedCore && (
                <p className="mt-1 text-xs text-[var(--dim)]">
                  建议核心：{draftData.suggestedCore}
                </p>
              )}
            </div>
            <div>
              <label htmlFor={`qa-ann-${snippet.id}`} className={labelCls}>我的批注（可空）</label>
              <textarea
                {...FIELDS.createCard.annotation} id={`qa-ann-${snippet.id}`}
                value={annotation}
                onChange={(e) => setAnnotation(e.target.value)}
                rows={2}
                className={inputCls}
              />
            </div>
            {saveCard.isPending && (
              <p role="status" className="text-sm font-medium">◐ 正在保存知识卡…</p>
            )}
            {cardMsg && !saveCard.isPending && (
              <div>
                <p role="alert" className="text-sm text-[var(--accent2)]">
                  ⚠ {cardMsg}
                </p>
                {cardRetry && (
                  <button
                    type="button"
                    onClick={() => saveCard.mutate(cardRetry)}
                    className="mt-2 rounded-lg border border-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-[var(--accent2)]"
                  >
                    ↻ 重试（原样重交刚才失败的内容）
                  </button>
                )}
              </div>
            )}
            {conflictCard && (
              <div className="rounded-lg border border-[var(--border)] p-3">
                <p className="text-xs text-[var(--dim)]">已存的权威结果（先前那次保存）</p>
                <p className="font-serif-book mt-1 text-[15px] leading-relaxed">{conflictCard.core}</p>
                <p className="mt-1 text-xs text-[var(--dim)]">
                  出处：{conflictCard.sourceLabel ?? "无出处记录"}
                </p>
                <button
                  type="button"
                  onClick={() => onViewCard(conflictCard.id)}
                  className="mt-2 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
                >
                  查看这张卡
                </button>
              </div>
            )}
            {conflictUnlocated && !conflictCard && (
              <div className="rounded-lg border border-[var(--border)] p-3" role="status">
                <p className="text-sm font-medium text-[var(--accent2)]">
                  ▲ 已保存，但暂时无法定位这张卡。
                </p>
                <p className="mt-1 text-xs text-[var(--dim)]">
                  先前那次保存已经存下，只是这次没能按保存键返回的编号读到它。重新读取只是读，不会再建一张卡，也不会拿同一片段的其他卡来代替。
                </p>
                <button
                  type="button"
                  disabled={conflictReadbackBusy}
                  onClick={() => void conflictReadback()}
                  className="mt-2 rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
                >
                  {conflictReadbackBusy ? "读取中…" : "重新读取定位"}
                </button>
              </div>
            )}
            {sourceChoicePending ? (
              <div className="rounded-lg border border-[var(--accent2)] p-3" role="alert">
                <p className="text-sm font-medium text-[var(--accent2)]">
                  ▲ 原讨论来源已更新
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  这轮讨论引用的是当时的原文；这段片段现在的内容已经不同。你的草稿保留在上面，没有按新版本默默保存。先看清两版，再由你明确选择。
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={sourceCompare === "pinned"}
                    onClick={() => setSourceCompare("pinned")}
                    className={`rounded-lg px-3 py-1.5 text-sm ${
                      sourceCompare === "pinned"
                        ? "border-2 border-[var(--text)] font-semibold underline underline-offset-4"
                        : "border border-[var(--border)]"
                    }`}
                  >
                    {sourceCompare === "pinned" ? "● " : "○ "}查看旧引用（当次讨论）
                  </button>
                  <button
                    type="button"
                    aria-pressed={sourceCompare === "current"}
                    onClick={() => setSourceCompare("current")}
                    className={`rounded-lg px-3 py-1.5 text-sm ${
                      sourceCompare === "current"
                        ? "border-2 border-[var(--text)] font-semibold underline underline-offset-4"
                        : "border border-[var(--border)]"
                    }`}
                  >
                    {sourceCompare === "current" ? "● " : "○ "}查看当前片段
                  </button>
                </div>
                {sourceCompare === "pinned" ? (
                  <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                    <p className="text-xs font-semibold">旧引用 · 这轮讨论当时的原文</p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">{draftData.sourceLabel}</p>
                    <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                      「{draftData.sourceText}」
                    </blockquote>
                  </div>
                ) : (
                  <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
                    <p className="text-xs font-semibold">当前片段 · 现在的原文</p>
                    <p className="mt-0.5 text-xs text-[var(--dim)]">{sourceLabelOf(snippet)}</p>
                    <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                      「{snippet.text}」
                    </blockquote>
                  </div>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={saveCard.isPending || !core.trim()}
                    onClick={() => saveCard.mutate({ useCurrentSource: true, args: buildCardArgs(true) })}
                    className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
                  >
                    {saveCard.isPending ? "◐ 保存中…" : "改用当前片段出处保存"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceChoicePending(false)}
                    className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                  >
                    先不保存，保留草稿
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saveCard.isPending || !core.trim()}
                  onClick={() => saveCard.mutate({ useCurrentSource: false, args: buildCardArgs(false) })}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
                >
                  {saveCard.isPending ? "◐ 保存中…" : "确认存为知识卡"}
                </button>
                <button
                  type="button"
                  onClick={() => setDraftTurn(null)}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
                >
                  取消整理
                </button>
              </div>
            )}
          </div>
        ) : null}
    </section>
  );
}

function SnippetCard({
  snippet,
  books,
  cards,
  onOpenReader,
  onViewCard,
  highlighted,
  onDeleted,
}: {
  snippet: Snippet;
  books: Book[];
  cards: Card[];
  onOpenReader: (book: Book, chapter?: number, offset?: number) => void;
  onViewCard: (cardId: number) => void;
  highlighted: boolean;
  // L2.3: delete success lives in the parent list.
  onDeleted: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [showCardForm, setShowCardForm] = useState(false);
  const [showQa, setShowQa] = useState(false);
  const [core, setCore] = useState("");
  const [annotation, setAnnotation] = useState("");
  const [cardTags, setCardTags] = useState("");
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [reflectionDraft, setReflectionDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const suggestOp = useOpNotice<number>();
  const tagsOp = useOpNotice<string[]>();
  const reflectionOp = useOpNotice<ApiRequest<typeof api, "updateSnippetReflection">>();
  const internalizedOp = useOpNotice<boolean>();
  const deleteOp = useOpNotice<number>();
  const cardOp = useOpNotice<ApiRequest<typeof api, "createCard">>();
  // Compact by default (LIFE-DESIGN-001-B2A): first two lines of the
  // quote + one source line + one status line; the full text and the
  // four action areas （提问/成卡/批注/标签） appear on expand via the
  // same in-place mechanisms as before. A cross-tab jump target
  // (highlighted) opens expanded (R8: jump = expand). Fold state is
  // never persisted — every open starts from the default.
  const [expanded, setExpanded] = useState(highlighted);
  useEffect(() => {
    if (highlighted) setExpanded(true);
  }, [highlighted]);
  // The card this form most recently saved (server id), so the
  // success note can jump straight to that card.
  const [lastCardId, setLastCardId] = useState<number | null>(null);
  const cardKeyRef = useRef<string>(newRequestId());

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const book = snippet.bookId != null ? books.find((b) => b.id === snippet.bookId) : undefined;
  const ownerTags = snippet.tags.filter((t) => t.origin === "owner").map((t) => t.tag);
  const suggestedTags = snippet.tags.filter((t) => t.origin === "suggested").map((t) => t.tag);

  const suggest = useMutation({
    mutationFn: (id: number) => api.suggestSnippetMeta({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        suggestOp.saved("思考提示与标签建议已生成并保存（建议标签要你采用才算你的）");
        invalidate();
      } else {
        suggestOp.failed(
          res.forbidden
            ? "当前身份无权生成建议（仅所有者可用），原样重试仍会被拒绝。"
            : "这条片段暂时无法生成建议（可能已被删除），原样重试仍会失败；请刷新列表确认现状。",
        );
      }
    },
    onError: (_e, id) => suggestOp.failed("生成建议失败，片段本身没有改变。", id),
  });

  const saveTags = useMutation({
    mutationFn: (tags: string[]) => api.setSnippetTags({ id: snippet.id, tags }),
    onSuccess: (res) => {
      if (res.ok) {
        setTagDraft(null);
        tagsOp.saved("标签已保存");
        invalidate();
      } else tagsOp.failed(rejectionText(res.status, "标签保存失败，输入还在。"));
    },
    onError: (_e, tags) => tagsOp.failed("标签保存失败，输入还在。", tags),
  });

  const saveReflection = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "updateSnippetReflection">) =>
      api.updateSnippetReflection(args),
    onSuccess: (res) => {
      if (res.ok) {
        setReflectionDraft(null);
        reflectionOp.saved("批注已保存");
        invalidate();
      } else {
        if (res.status === "conflict") invalidate();
        reflectionOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => reflectionOp.failed("保存失败，输入还在。", args),
  });

  const toggleInternalized = useMutation({
    mutationFn: (v: boolean) => api.setSnippetInternalized({ id: snippet.id, internalized: v }),
    onSuccess: (res, v) => {
      if (res.ok) {
        internalizedOp.saved(v ? "已标为已内化" : "已取消内化");
        invalidate();
      } else {
        internalizedOp.failed(rejectionText(res.status, "更新失败，标记没有改变。"));
      }
    },
    onError: (_e, v) => internalizedOp.failed("更新失败，标记没有改变。", v),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.deleteSnippet({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        onDeleted("这条片段已删除");
        invalidate();
      } else deleteOp.failed(rejectionText(res.status, "删除失败，这条片段还在。"));
    },
    onError: (_e, id) => deleteOp.failed("删除失败，这条片段还在。", id),
  });

  const createCard = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "createCard">) => api.createCard(args),
    onSuccess: (res) => {
      if (res.ok) {
        cardKeyRef.current = newRequestId();
        if (res.id != null) setLastCardId(res.id);
        setShowCardForm(false);
        setCore("");
        setAnnotation("");
        setCardTags("");
        cardOp.saved(res.status === "replayed" ? "原键已保存，就是先前那张卡，没有重复建卡。" : "已写成知识卡。");
        invalidate();
      } else {
        if (res.status === "conflict" || res.status === "deleted") cardKeyRef.current = newRequestId();
        cardOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => cardOp.failed("保存失败，输入还在。", args),
  });

  return (
    <article
      id={`snippet-${snippet.id}`}
      className={`rounded-xl border bg-[var(--surface)] p-4 ${
        highlighted ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/40" : "border-[var(--border)]"
      }`}
    >
      {highlighted && (
        <p className="mb-1.5 text-xs font-semibold text-[var(--accent)]">
          ◎ 已定位到这条片段
        </p>
      )}
      {!expanded ? (
        <>
          <blockquote className="font-serif-book text-[17px] leading-relaxed line-clamp-2">
            「{snippet.text}」
          </blockquote>
          <p className="mt-2 truncate text-xs text-[var(--dim)]">{sourceLabelOf(snippet)}</p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            来源：{SNIPPET_SOURCE_LABEL[snippet.source]}
            {snippet.internalized ? " · ✓ 已内化" : " · ○ 未内化"}
            {snippet.cardIds.length > 0 ? ` · 已成卡 ${snippet.cardIds.length} 张` : " · 未成卡"}
            {snippet.thinkPrompt ? " · 有思考提示" : ""}
            {snippet.reflection ? " · 有批注" : ""}
            {` · 标签 ${snippet.tags.length} 个`}
          </p>
          <button
            type="button"
            aria-expanded={false}
            onClick={() => setExpanded(true)}
            className="mt-3 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            ▼ 展开全文（提问 · 成卡 · 批注 · 标签）
          </button>
        </>
      ) : (
        <>
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              aria-expanded={true}
              onClick={() => setExpanded(false)}
              className="rounded-lg border border-[var(--border)] px-3 py-1 text-xs"
            >
              ▲ 收起
            </button>
          </div>
      <p className="text-xs text-[var(--dim)]">
        <span className="font-medium text-[var(--text)]">原文</span> · {sourceLabelOf(snippet)} ·{" "}
        {SNIPPET_SOURCE_LABEL[snippet.source]}
        {snippet.internalized ? " · ✓ 已内化" : ""}
        {snippet.cardIds.length > 0 ? ` · 已成卡 ${snippet.cardIds.length} 张` : ""}
      </p>
      <blockquote className="font-serif-book mt-2 text-[17px] leading-relaxed">
        「{snippet.text}」
      </blockquote>

      {snippet.thinkPrompt ? (
        <p className="mt-3 text-[15px] leading-relaxed">
          <span className="mr-2 rounded bg-[var(--accent)]/10 px-1.5 py-0.5 text-xs font-medium text-[var(--accent)]">
            Muse 思考提示
          </span>
          {snippet.thinkPrompt}
        </p>
      ) : (
        <button
          type="button"
          disabled={suggest.isPending}
          onClick={() => suggest.mutate(snippet.id)}
          className="mt-3 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-50"
        >
          {suggest.isPending ? "◐ 生成中…" : "生成思考提示 + 标签建议"}
        </button>
      )}

      <MutationStatus
        notice={suggestOp.notice}
        pending={suggest.isPending}
        pendingText="正在生成思考提示与标签建议…"
        onRetry={retryHandler(suggestOp, (v) => suggest.mutate(v))}
      />
      {snippet.reflection && reflectionDraft == null && (
        <p className="mt-3 border-l-2 border-[var(--ok)] pl-3 text-[15px] leading-relaxed">
          <span className="mr-2 text-xs font-medium text-[var(--ok)]">我的批注</span>
          {snippet.reflection}
        </p>
      )}
      {reflectionDraft != null && (
        <div className="mt-3">
          <label htmlFor={`refl-${snippet.id}`} className={labelCls}>我的批注</label>
          <textarea
            {...FIELDS.updateSnippetReflection.reflection} id={`refl-${snippet.id}`}
            value={reflectionDraft}
            onChange={(e) => setReflectionDraft(e.target.value)}
            rows={3}
            className={inputCls}
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={saveReflection.isPending}
              onClick={() =>
                saveReflection.mutate({
                  id: snippet.id,
                  version: snippet.version,
                  reflection: reflectionDraft ?? "",
                })
              }
              className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--on-accent)]"
            >
              {saveReflection.isPending ? "◐ 保存中…" : "保存批注"}
            </button>
            <button
              type="button"
              onClick={() => setReflectionDraft(null)}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="mt-3">
        {tagDraft == null ? (
          <p className="flex flex-wrap items-center gap-1.5">
            {ownerTags.map((t) => (
              <span key={t} className="rounded-full bg-[var(--accent)]/10 px-2 py-0.5 text-xs text-[var(--accent)]">
                {t}
              </span>
            ))}
            {suggestedTags.map((t) => (
              <span key={t} className="rounded-full border border-dashed border-[var(--dim)] px-2 py-0.5 text-xs text-[var(--dim)]">
                {t}（建议）
              </span>
            ))}
            <button
              type="button"
              onClick={() => setTagDraft(ownerTags.join("，"))}
              className="rounded-full border border-[var(--border)] px-2 py-0.5 text-xs"
            >
              编辑标签
            </button>
          </p>
        ) : (
          <div>
            <label htmlFor={`tags-${snippet.id}`} className={labelCls}>
              标签（逗号分隔；把建议标签写进来即视为采用）
            </label>
            <div className="flex gap-2">
              <input
                id={`tags-${snippet.id}`}
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                className={inputCls}
              />
              <button
                type="button"
                disabled={saveTags.isPending}
                onClick={() => saveTags.mutate(parseTagInput(tagDraft))}
                className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-medium text-[var(--on-accent)]"
              >
                {saveTags.isPending ? "◐ 保存中…" : "保存"}
              </button>
              <button
                type="button"
                onClick={() => setTagDraft(null)}
                className="shrink-0 rounded-lg border border-[var(--border)] px-3 py-2 text-sm"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>

      <MutationStatus
        notice={reflectionOp.notice}
        pending={saveReflection.isPending}
        pendingText="正在保存批注…"
        onRetry={retryHandler(reflectionOp, (v) => saveReflection.mutate(v))}
      />
      <MutationStatus
        notice={tagsOp.notice}
        pending={saveTags.isPending}
        pendingText="正在保存标签…"
        onRetry={retryHandler(tagsOp, (v) => saveTags.mutate(v))}
      />
      {showCardForm && (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
          <div>
            <label htmlFor={`core-${snippet.id}`} className={labelCls}>一句话核心</label>
            <input {...FIELDS.createCard.core} id={`core-${snippet.id}`} value={core} onChange={(e) => setCore(e.target.value)} placeholder="用自己的一句话概括这条片段" className={inputCls} />
          </div>
          <div>
            <label htmlFor={`ann-${snippet.id}`} className={labelCls}>我的批注（可空）</label>
            <textarea {...FIELDS.createCard.annotation} id={`ann-${snippet.id}`} value={annotation} onChange={(e) => setAnnotation(e.target.value)} rows={2} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`ctags-${snippet.id}`} className={labelCls}>标签（可空，逗号分隔）</label>
            <input id={`ctags-${snippet.id}`} value={cardTags} onChange={(e) => setCardTags(e.target.value)} className={inputCls} />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={createCard.isPending || !core.trim()}
              onClick={() =>
                createCard.mutate({
                  requestId: cardKeyRef.current,
                  core: core.trim(),
                  snippetId: snippet.id,
                  annotation: annotation.trim() || undefined,
                  tags: parseTagInput(cardTags),
                })
              }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            >
              {createCard.isPending ? "◐ 保存中…" : "存为知识卡"}
            </button>
            <button
              type="button"
              onClick={() => setShowCardForm(false)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {!showCardForm && (
          <button
            type="button"
            onClick={() => setShowCardForm(true)}
            className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--on-accent)]"
          >
            写成知识卡
          </button>
        )}
        <button
          type="button"
          aria-expanded={showQa}
          onClick={() => setShowQa((v) => !v)}
          className="rounded-lg border border-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--accent)]"
        >
          {showQa ? "收起提问" : "？对这段提问"}
        </button>
        {reflectionDraft == null && (
          <button
            type="button"
            onClick={() => setReflectionDraft(snippet.reflection ?? "")}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            {snippet.reflection ? "修改批注" : "✎ 写批注"}
          </button>
        )}
        <button
          type="button"
          aria-pressed={snippet.internalized}
          disabled={toggleInternalized.isPending}
          onClick={() => toggleInternalized.mutate(!snippet.internalized)}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
        >
          {toggleInternalized.isPending ? "◐ 保存中…" : snippet.internalized ? "↩ 取消内化" : "✓ 标为已内化"}
        </button>
        {book != null && book.chapterCount > 0 && snippet.chapterIdx != null && (() => {
          // Provenance honesty (CMP-READ-001): "回原文" may claim a
          // located position ONLY when the snippet's recorded live
          // version is provably the book's current live version.
          // A moved version keeps the saved quote visible above,
          // says so plainly, and offers the current version as a
          // separate explicit action; an unrecorded version on
          // either side is "无法确认", never guessed. The tri-state
          // itself is the shared helper in lib.ts, so Home's
          // 片刻回味 judges the same snippet identically.
          const versionState = snippetVersionState(snippet, book);
          if (versionState === "same") {
            return (
              <button
                type="button"
                onClick={() => onOpenReader(book, snippet.chapterIdx ?? undefined, snippet.charOffset ?? undefined)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                回原文
              </button>
            );
          }
          return (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="text-xs text-[var(--dim)]">
                {versionState === "replaced"
                  ? "原文版本已替换：上方是已保存的原句，旧位置无法在新版中确认。"
                  : "无法确认这段原文与当前版本是否一致（版本记录缺失）。"}
              </span>
              <button
                type="button"
                onClick={() => onOpenReader(book)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
              >
                打开当前版本
              </button>
            </span>
          );
        })()}
        {confirmDelete ? (
          <button
            type="button"
            disabled={del.isPending}
            onClick={() => del.mutate(snippet.id)}
            className="rounded-lg bg-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-white"
          >
            {del.isPending ? "◐ 正在删除…" : "确认删除？"}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]"
          >
            删除
          </button>
        )}
      </div>
      {book == null ? (
        <ReadState kind="partial" compact title="未关联到书单中的书" detail="没有回原文入口；原文与出处快照保留，不猜它出自书单里哪本。" />
      ) : book.chapterCount === 0 ? (
        <ReadState kind="partial" compact title="关联的书无已保存正文" detail="书目在、正文缺（未导入、导入未完成或失败），无法回到原文；这不是片段不存在。" />
      ) : snippet.chapterIdx == null ? (
        <ReadState kind="partial" compact title="章节序号未记录" detail="正文在，但这条没有可定位的章节序号，无法确认它在书里哪一章。" />
      ) : null}
      <MutationStatus
        notice={cardOp.notice}
        pending={createCard.isPending}
        pendingText="正在保存知识卡…"
        onRetry={retryHandler(cardOp, (v) => createCard.mutate(v))}
      />
      {cardOp.notice?.state === "saved" && lastCardId != null && (
        <button
          type="button"
          onClick={() => onViewCard(lastCardId)}
          className="mt-2 rounded-lg border border-[var(--accent)] px-2.5 py-1 text-sm font-medium text-[var(--accent)]"
        >
          查看这张卡
        </button>
      )}
      <MutationStatus
        notice={internalizedOp.notice}
        pending={toggleInternalized.isPending}
        pendingText="正在保存内化标记…"
        onRetry={retryHandler(internalizedOp, (v) => toggleInternalized.mutate(v))}
      />
      <MutationStatus
        notice={deleteOp.notice}
        pending={del.isPending}
        pendingText="正在删除这条片段…"
        onRetry={retryHandler(deleteOp, (v) => del.mutate(v))}
      />
      {showQa && (
        <SnippetQaPanel snippet={snippet} cards={cards} onViewCard={onViewCard} />
      )}
        </>
      )}
      <Provenance
        title="这条片段的标记与计数"
        lines={[
          "【原始记录】原文与书名/版本/章节快照按存下的行显示，章节未记录显示「章节不详」；来源标签（阅读器划线/粘贴/截图 OCR/聊天沉淀）是入账路径。OCR 来源的初稿是【推断值】，经你确认的文字才是这条记录，识别置信度未记录；聊天沉淀的原文由聊天入账时传入，代码未与原书核对。",
          "【推断值】Muse 思考提示与带「（建议）」的标签是 AI 推断：只送入本条原文与书名/章节，要求 1 个问题与 1–3 个标签，代码去空白、去空、最多留 3 个且跳过你已有的标签；重新生成会覆盖旧提示与旧建议，模型与生成时刻未记录/无法确认。【自设值】你采用的标签、批注与已内化标记由你设定；已内化只是显示状态，不计阅读/复用，标记日期不在 payload 中。",
          "【派生值】已成卡 N 张 = 未删除知识卡中关联本条的行数；标签 N 个 = 你的标签与建议标签合计行数。回原文判定：片段与书的 live 版本标记都存在且相等才定位，不同显示已替换，任一缺失显示无法确认；书无正文或本条无章节序号时不出现该入口。折叠时引文只显示前两行（视觉截断，原文未改）。",
        ]}
        missing={[
          ...(snippet.chapterLabel == null ? ["章节未记录"] : []),
          ...(snippet.versionLabel == null ? ["版本标签未记录"] : []),
          ...(snippet.liveGen == null ? ["live 版本标记未记录"] : []),
          ...(snippet.chapterIdx == null ? ["章节序号未记录（无回原文定位）"] : []),
          ...(snippet.thinkPrompt == null ? ["无思考提示"] : []),
          ...(snippet.reflection == null ? ["无批注"] : []),
          ...(snippet.tags.length === 0 ? ["无标签"] : []),
        ]}
      />
    </article>
  );
}

export function Snippets({
  library,
  focusId,
  onOpenReader,
  onViewCard,
}: {
  library: Library;
  focusId: number | null;
  onOpenReader: (book: Book, chapter?: number, offset?: number) => void;
  onViewCard: (cardId: number) => void;
}) {
  const queryClient = useQueryClient();
  const draftKeyRef = useRef<string>(newRequestId());
  const ocrRef = useRef<HTMLInputElement | null>(null);
  const [text, setText] = useState("");
  const [source, setSource] = useState<"paste" | "ocr">("paste");
  const [bookTitle, setBookTitle] = useState("");
  const [chapterLabel, setChapterLabel] = useState("");
  const draftOp = useOpNotice<ApiRequest<typeof api, "createSnippetDraft">>();
  const ocrOp = useOpNotice<File>();
  const [listNotice, setListNotice] = useState<MutationNotice | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  // Default list shows the 10 most recent saved snippets; the rest
  // is one tap away （查看全部）. Never persisted across opens.
  const [showAllSnippets, setShowAllSnippets] = useState(false);

  useEffect(() => {
    if (focusId != null) {
      const t = window.setTimeout(() => {
        document.getElementById(`snippet-${focusId}`)?.scrollIntoView({ block: "center" });
      }, 80);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [focusId]);

  const createDraft = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "createSnippetDraft">) =>
      api.createSnippetDraft(args),
    onSuccess: (res) => {
      if (res.ok) {
        draftKeyRef.current = newRequestId();
        setText("");
        setBookTitle("");
        setChapterLabel("");
        setSource("paste");
        draftOp.saved(res.status === "replayed" ? "原键已保存，就是先前那条待确认草稿，没有重复存。" : "已存为待确认草稿 — 在下方核对后确认，才会成为正式片段。");
        void queryClient.invalidateQueries({ queryKey: ["library"] });
      } else {
        if (res.status === "conflict" || res.status === "deleted") draftKeyRef.current = newRequestId();
        draftOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => draftOp.failed("保存失败，输入还在。", args),
  });

  const runOcr = async (file: File) => {
    setOcrBusy(true);
    ocrOp.clear();
    try {
      let blob: Blob = file;
      let mime: "image/jpeg" | "image/png" = file.type === "image/png" ? "image/png" : "image/jpeg";
      if (file.type !== "image/jpeg" && file.type !== "image/png") {
        // Convert other formats (webp/heic where the browser can draw
        // them) to JPEG through a canvas.
        const url = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new FixedFailureError("图片无法读取"));
            el.src = url;
          });
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx2d = canvas.getContext("2d");
          if (!ctx2d) throw new FixedFailureError("图片无法转换");
          ctx2d.drawImage(img, 0, 0);
          blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
              (b) => (b ? resolve(b) : reject(new FixedFailureError("图片无法转换"))),
              "image/jpeg",
              0.92,
            ),
          );
          mime = "image/jpeg";
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      const { dataBase64 } = await fileToBase64(blob);
      const res = await api.ocrExtract({ dataBase64, mimeType: mime });
      if (!res.ok) {
        ocrOp.failed(
          res.forbidden
            ? "当前身份无权识别（仅所有者可用），原样重试仍会被拒绝；文本框里的输入没有改变。"
            : "识别失败，文本框里的输入没有改变，可以改用粘贴。",
        );
        return;
      }
      setText(res.text);
      setSource("ocr");
      ocrOp.saved("识别完成，OCR 结果已填入下方（尚未保存）— 先核对文字，再存为待确认草稿。");
    } catch (e) {
      ocrOp.failed(
        `${fixedFailureText(e, "识别失败，可以改用粘贴。")}文本框里的输入没有改变。`,
        file,
      );
    } finally {
      setOcrBusy(false);
    }
  };

  const drafts = library.snippets.filter((s) => s.status === "draft");
  const saved = [...library.snippets.filter((s) => s.status === "saved")].reverse();
  // A jump target beyond the first 10 pulls the full list in, so the
  // target always exists in the DOM and opens expanded (R8).
  const focusIdx = focusId != null ? saved.findIndex((s) => s.id === focusId) : -1;
  const visibleSaved =
    showAllSnippets || focusIdx >= 10 ? saved : saved.slice(0, 10);

  return (
    <div className="space-y-6">
      <section aria-label="微信读书片段入口" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="text-base font-semibold">从微信读书带入片段</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          粘贴文字或上传截图识别，先进待确认草稿；你核对原文、书名、章节后才落为片段，并标明来源（粘贴 / OCR）。不接微信读书账号，不抓取。
        </p>
        <input
          ref={ocrRef}
          type="file"
          accept="image/*"
          aria-label="选择微信读书截图"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void runOcr(f);
          }}
        />
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="paste-text" className={labelCls}>片段原文</label>
            <textarea {...FIELDS.createSnippetDraft.text} id="paste-text" value={text} onChange={(e) => { setText(e.target.value); if (source === "ocr") setSource("paste"); }} rows={3} className={`${inputCls} font-serif-book`} placeholder="把微信读书里复制的句子粘贴到这里" />
          </div>
          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor="paste-title" className={labelCls}>书名（可先空着，确认时必填）</label>
              <input {...FIELDS.createSnippetDraft.bookTitle} id="paste-title" value={bookTitle} onChange={(e) => setBookTitle(e.target.value)} className={inputCls} />
            </div>
            <div className="flex-1">
              <label htmlFor="paste-ch" className={labelCls}>章节（可空）</label>
              <input {...FIELDS.createSnippetDraft.chapterLabel} id="paste-ch" value={chapterLabel} onChange={(e) => setChapterLabel(e.target.value)} className={inputCls} />
            </div>
          </div>
          <p className="text-xs text-[var(--dim)]">本次来源：{source === "ocr" ? "截图 OCR" : "粘贴"}</p>
          <MutationStatus
            notice={draftOp.notice}
            pending={createDraft.isPending}
            pendingText="正在存为待确认草稿…"
            onRetry={retryHandler(draftOp, (v) => createDraft.mutate(v))}
          />
          <MutationStatus
            notice={ocrOp.notice}
            pending={ocrBusy}
            pendingText="正在识别截图…（结果只填入文本框，不会自动保存）"
            onRetry={retryHandler(ocrOp, (f) => void runOcr(f))}
            retryLabel="重试识别（同一张截图）"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={createDraft.isPending || !text.trim()}
              onClick={() =>
                createDraft.mutate({
                  requestId: draftKeyRef.current,
                  source,
                  text: text.trim(),
                  bookTitle: bookTitle.trim() || undefined,
                  chapterLabel: chapterLabel.trim() || undefined,
                })
              }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            >
              {createDraft.isPending ? "◐ 保存中…" : "存为待确认草稿"}
            </button>
            <button
              type="button"
              disabled={ocrBusy}
              onClick={() => ocrRef.current?.click()}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm disabled:opacity-50"
            >
              {ocrBusy ? "◐ 识别中…" : "上传截图 OCR"}
            </button>
          </div>
        </div>
        <Provenance
          title="粘贴与截图 OCR"
          lines={[
            "【推断值】截图 OCR 是 AI 视觉推断的候选文字，不是原始事实：只送入你选的那张图（JPEG/PNG 原样，其他格式先在本机转成 JPEG 质量 0.92），要求逐字转录，代码只去首尾空白，不校验与截图是否一致，置信度、模型与时刻未记录/无法确认；可能漏字、错字或混入界面文字，所以必须核对。",
            "【原始记录】粘贴文字是你输入的。OCR 结果填入后只要你改动文本框，本次来源就改记为「粘贴」；存为草稿后在草稿卡里改字则保留 OCR 来源标签。书名/章节是你填的【自设值】，可先空着；不接微信读书账号、不抓取，截图之外的上下文未记录。",
          ]}
          missing={[
            ...(text.trim() === "" ? ["文本框为空"] : []),
            ...(bookTitle.trim() === "" ? ["书名未填（确认时必填）"] : []),
            ...(chapterLabel.trim() === "" ? ["章节未填"] : []),
          ]}
        />
      </section>

      <MutationStatus notice={listNotice} />
      {drafts.length === 0 && (
        <ReadState kind="empty" compact title="待确认草稿：读取成功，确实没有" detail="粘贴或截图 OCR 的文字会先落到这里等你确认。" />
      )}
      {drafts.length > 0 && (
        <section aria-label="待确认草稿" className="space-y-3">
          <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">
            待确认草稿（{drafts.length}）
          </h2>
          <Provenance
            title="待确认草稿"
            lines={[
              "【派生值】括号数字 = 未删除且状态为草稿的片段行数；草稿不进回味、主题与片段总数。草稿文字：粘贴的是【原始记录】输入，截图 OCR 的是【推断值】候选，未经你确认都不是正式原文。",
              "书名未填时存为「出处待确认」占位；确认时原文与书名必填、章节可空（空着以后显示章节不详），关联书单的书是你选的【自设值】。确认不校验文字是否真出自该书。",
            ]}
            missing={[
              ...(drafts.some((d) => d.bookTitle === "出处待确认") ? ["有草稿书名待确认"] : []),
              ...(drafts.some((d) => d.chapterLabel == null) ? ["有草稿章节未填"] : []),
            ]}
          />
          {drafts.map((d) => (
            <DraftCard key={d.id} draft={d} books={library.books} onDone={(text) => setListNotice({ state: "saved", text })} />
          ))}
        </section>
      )}

      <section aria-label="全部片段" className="space-y-3">
        <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">
          全部片段（{saved.length}）
        </h2>
        <Provenance
          title="片段总数与列表范围"
          lines={[
            "【派生值】总数 = 未删除且已保存的片段行数（草稿不算，全时段）；列表按编号倒序，默认只显示 10 条——「最近」指登记顺序、不是阅读日期。跳转目标在第 10 条之后时整表展开以便定位。",
            "每条的来源、内化、成卡与标签口径见各条自己的说明；账外划线未记录/无法确认。",
          ]}
          missing={[
            ...(saved.length === 0 ? ["暂无已保存片段"] : []),
            ...(visibleSaved.length < saved.length ? [`现显示 ${visibleSaved.length} 条，另有 ${saved.length - visibleSaved.length} 条未列出`] : []),
          ]}
        />
        {focusId != null && focusIdx === -1 && (
          <ReadState kind="partial" title="▲ 要定位的那条片段不在已保存列表里" detail="可能已被删除、还是草稿、或编号有误，本页无法确认；下面是现有的已保存片段，不拿别条代替。" />
        )}
        {saved.length === 0 && (
          <ReadState
            kind="empty"
            title="读取成功，确实没有已保存片段"
            detail={drafts.length > 0 ? `另有 ${drafts.length} 条待确认草稿，确认后才成为正式片段。也可以在阅读器里选中正文直接存。` : "下一步：在阅读器里选中正文即可存片段，或用上方入口从微信读书带入。"}
          />
        )}
        {visibleSaved.length < saved.length && (
          <ReadState kind="partial" compact title={`现列登记顺序最近 ${visibleSaved.length} 条，另有 ${saved.length - visibleSaved.length} 条未列出`} detail="这是列表范围、不是那些片段不存在；下方按钮可展开全部。" />
        )}
        {visibleSaved.map((s) => (
          <SnippetCard
            key={s.id}
            snippet={s}
            books={library.books}
            cards={library.cards}
            onOpenReader={onOpenReader}
            onViewCard={onViewCard}
            highlighted={focusId === s.id}
            onDeleted={(text) => setListNotice({ state: "saved", text })}
            />
        ))}
        {!showAllSnippets && saved.length > 10 && focusIdx < 10 && (
          <button
            type="button"
            onClick={() => setShowAllSnippets(true)}
            className="w-full rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm"
          >
            查看全部（共 {saved.length} 条，现显示最近 10 条）
          </button>
        )}
        {showAllSnippets && saved.length > 10 && (
          <button
            type="button"
            onClick={() => setShowAllSnippets(false)}
            className="w-full rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm"
          >
            只看最近 10 条
          </button>
        )}
      </section>
    </div>
  );
}
