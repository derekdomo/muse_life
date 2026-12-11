import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiRequest } from "./api";
import { MutationStatus, rejectionText, retryHandler, useOpNotice, type MutationNotice } from "./MutationStatus";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";
import {
FIELDS,
newRequestId,
type Card,
type Library,
} from "./lib";

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[15px]";
const labelCls = "block text-sm font-medium mb-1";

function parseTagInput(raw: string): string[] {
  return [...new Set(raw.split(/[,，、]/).map((t) => t.trim()).filter(Boolean))];
}

function CardItem({
  card,
  library,
  highlighted,
  onDeleted,
}: {
  card: Card;
  library: Library;
  highlighted: boolean;
  // L2.3: delete success lives in the parent list (this card
  // unmounts on the confirming refetch).
  onDeleted: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [core, setCore] = useState(card.core);
  const [annotation, setAnnotation] = useState(card.annotation ?? "");
  const [tagDraft, setTagDraft] = useState<string | null>(null);
  const [showReuse, setShowReuse] = useState(false);
  // The pinned Q&A citation this card was distilled from (stored
  // on the card row itself): shown on demand, never re-read from
  // the live snippet, so it survives later snippet updates.
  const [showQaRef, setShowQaRef] = useState(false);
  const [rDate, setRDate] = useState(library.today);
  const [rScene, setRScene] = useState("");
  const [rOutcome, setROutcome] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editOp = useOpNotice<ApiRequest<typeof api, "updateCard">>();
  const tagsOp = useOpNotice<string[]>();
  const reuseOp = useOpNotice<ApiRequest<typeof api, "recordCardReuse">>();
  const deleteOp = useOpNotice<number>();
  // The reuse event this panel most recently registered (or replayed
  // after a lost response): located and highlighted in the list
  // below by its real server id, never re-registered.
  const [lastReuseId, setLastReuseId] = useState<number | null>(null);
  const reuseKeyRef = useRef<string>(newRequestId());
  // Compact by default (LIFE-DESIGN-001-B2A): core + reuse count on
  // the summary lines; the snippet quote, annotation, tags, edit form
  // and reuse registration appear on expand. A jump target
  // (highlighted) opens expanded (R8). Fold state never persists.
  const [expanded, setExpanded] = useState(highlighted);
  useEffect(() => {
    if (highlighted) setExpanded(true);
  }, [highlighted]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["library"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  const snippet = card.snippetId != null
    ? library.snippets.find((s) => s.id === card.snippetId)
    : undefined;
  const reuses = library.reuses.filter((r) => r.cardId === card.id);
  const ownerTags = card.tags.filter((t) => t.origin === "owner").map((t) => t.tag);

  const saveEdit = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "updateCard">) => api.updateCard(args),
    onSuccess: (res) => {
      if (res.ok) {
        setEditing(false);
        editOp.saved("这张卡的修改已保存");
        invalidate();
      } else {
        if (res.status === "conflict") invalidate();
        editOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => editOp.failed("保存失败，输入还在。", args),
  });

  const saveTags = useMutation({
    mutationFn: (tags: string[]) => api.setCardTags({ id: card.id, tags }),
    onSuccess: (res) => {
      if (res.ok) {
        setTagDraft(null);
        tagsOp.saved("标签已保存");
        invalidate();
      } else tagsOp.failed(rejectionText(res.status, "标签保存失败，输入还在。"));
    },
    onError: (_e, tags) => tagsOp.failed("标签保存失败，输入还在。", tags),
  });

  const registerReuse = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "recordCardReuse">) =>
      api.recordCardReuse(args),
    onSuccess: (res) => {
      if (res.ok) {
        reuseKeyRef.current = newRequestId();
        setShowReuse(false);
        setRScene("");
        setROutcome("");
        // Locate the actual stored event (on a replay this is the
        // ORIGINAL event the lost response belonged to).
        if (res.id != null) setLastReuseId(res.id);
        reuseOp.saved(res.status === "replayed" ? "这次复用已经登记过了，没有重复计数 — 已在下方定位到那一笔。" : "复用已登记 — 已在下方定位到那一笔。");
        invalidate();
      } else {
        if (res.status === "conflict" || res.status === "deleted") reuseKeyRef.current = newRequestId();
        reuseOp.failed(rejectionText(res.status, "登记失败，输入还在。"));
      }
    },
    onError: (_e, args) => reuseOp.failed("登记失败，输入还在。", args),
  });

  // Scroll the just-registered event into view once the refreshed
  // library actually contains it (once per event, not per render).
  const reuseScrolledRef = useRef<number | null>(null);
  useEffect(() => {
    if (lastReuseId == null || reuseScrolledRef.current === lastReuseId) return;
    if (!reuses.some((r) => r.id === lastReuseId)) return;
    reuseScrolledRef.current = lastReuseId;
    const t = window.setTimeout(() => {
      document.getElementById(`reuse-${lastReuseId}`)?.scrollIntoView({ block: "center" });
    }, 80);
    return () => window.clearTimeout(t);
  }, [lastReuseId, reuses]);

  const del = useMutation({
    mutationFn: (id: number) => api.deleteCard({ id }),
    onSuccess: (res) => {
      if (res.ok) {
        onDeleted("这张知识卡已删除（它的复用记录也一并退出账本）");
        invalidate();
      } else deleteOp.failed(rejectionText(res.status, "删除失败，这张卡还在。"));
    },
    onError: (_e, id) => deleteOp.failed("删除失败，这张卡还在。", id),
  });

  return (
    <article
      id={`card-${card.id}`}
      className={`rounded-xl border bg-[var(--surface)] p-4 ${
        highlighted ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/40" : "border-[var(--border)]"
      }`}
    >
      {highlighted && (
        <p className="mb-1.5 text-xs font-semibold text-[var(--accent)]">
          ◎ 已定位到这张卡
        </p>
      )}
      <p className="font-serif-book text-[19px] font-semibold leading-snug">{card.core}</p>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
        {card.sourceLabel ? <span>出处：{card.sourceLabel}</span> : <span>出处未记录（未知，不猜）</span>}
        <span>{card.origin === "chat" ? "聊天沉淀" : "应用内创建"}</span>
        <span className={card.reuseCount > 0 ? "font-medium text-[var(--accent2)]" : ""}>
          ↻ 已复用 {card.reuseCount} 次
          {card.lastReuseDate ? ` · 最近 ${card.lastReuseDate}` : ""}
        </span>
      </p>

      <Provenance
        title="这张卡的出处与复用数"
        lines={[
          "【原始记录】一句话核心、批注与标签按存下的行显示；核心可能由问答的【推断值】建议改写而来，但卡上未记录改动多少，存下的文字即正式记录。应用内创建/聊天沉淀是入账路径；聊天沉淀的原文与出处由聊天入账时传入，代码未与原书核对。",
          "出处标签是建卡时的快照（书名，有章节再加章节），之后片段改名不回改；展开里的片段引文则现查当前片段行，片段已删除时引文不出现。当次讨论引用是落卡时固定的原文快照，不随片段更新。",
          "【派生值】已复用 N 次 = 本卡复用记录行数（全时段）；最近日期 = 这些记录日期字符串的最大值（未来日期也会成为「最近」）；展开里的复用列表按编号倒序，是登记顺序、不是日期顺序。复用场景与结果是登记时写下的【原始记录】，代码不校验是否属实。",
        ]}
        missing={[
          ...(card.sourceLabel == null ? ["出处未记录"] : []),
          ...(card.snippetId == null ? ["未关联片段"] : snippet == null ? ["关联片段已不存在"] : []),
          ...(card.qaSourceText == null ? ["无问答讨论引用"] : []),
          ...(card.annotation == null ? ["无批注"] : []),
          ...(card.reuseCount === 0 ? ["暂无复用记录"] : []),
        ]}
      />

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="mt-3 rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
      >
        {expanded ? "▲ 收起" : "▼ 展开（片段引用 · 批注 · 标签 · 复用登记）"}
      </button>
      {expanded && (
        <>
      {snippet ? (
        <blockquote className="font-serif-book mt-3 border-l-2 border-[var(--border)] pl-3 text-[15px] leading-relaxed text-[var(--dim)]">
          「{snippet.text}」
        </blockquote>
      ) : card.snippetId != null ? (
        <ReadState kind="partial" compact title="关联片段已不存在" detail="卡与出处快照保留，片段引文无法显示；不从卡面文字重建原文。" />
      ) : (
        <ReadState kind="partial" compact title="未关联片段" detail="这张卡没有对应原文片段，出处只能看卡上记录。" />
      )}
      {reuses.length === 0 && (
        <ReadState kind="empty" compact title="这张卡确实还没有复用记录" detail="真正用上后用「登记复用」记一笔；未登记的调用无法判断。" />
      )}
      {card.qaSourceText != null && (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={showQaRef}
            onClick={() => setShowQaRef((v) => !v)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            {showQaRef ? "收起当次讨论引用" : "查看当次讨论引用"}
          </button>
          {showQaRef && (
            <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <p className="text-xs font-semibold">
                当次讨论引用 · 落卡时固定，不随片段更新
              </p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">{card.qaSourceLabel}</p>
              <blockquote className="font-serif-book mt-2 text-[15px] leading-relaxed">
                「{card.qaSourceText}」
              </blockquote>
            </div>
          )}
        </div>
      )}
      {card.annotation && !editing && (
        <p className="mt-3 border-l-2 border-[var(--ok)] pl-3 text-[15px] leading-relaxed">
          <span className="mr-2 text-xs font-medium text-[var(--ok)]">我的批注</span>
          {card.annotation}
        </p>
      )}

      {tagDraft == null ? (
        <p className="mt-3 flex flex-wrap items-center gap-1.5">
          {ownerTags.map((t) => (
            <span key={t} className="rounded-full bg-[var(--accent)]/10 px-2 py-0.5 text-xs text-[var(--accent)]">
              {t}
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
        <div className="mt-3">
          <label htmlFor={`ct-${card.id}`} className={labelCls}>标签（逗号分隔）</label>
          <div className="flex gap-2">
            <input id={`ct-${card.id}`} value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} className={inputCls} />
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

      <MutationStatus
        notice={tagsOp.notice}
        pending={saveTags.isPending}
        pendingText="正在保存标签…"
        onRetry={retryHandler(tagsOp, (v) => saveTags.mutate(v))}
      />
      {editing && (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
          <div>
            <label htmlFor={`cc-${card.id}`} className={labelCls}>一句话核心</label>
            <input {...FIELDS.updateCard.core} id={`cc-${card.id}`} value={core} onChange={(e) => setCore(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`ca-${card.id}`} className={labelCls}>我的批注</label>
            <textarea {...FIELDS.updateCard.annotation} id={`ca-${card.id}`} value={annotation} onChange={(e) => setAnnotation(e.target.value)} rows={3} className={inputCls} />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saveEdit.isPending || !core.trim()}
              onClick={() =>
                saveEdit.mutate({
                  id: card.id,
                  version: card.version,
                  core: core.trim(),
                  annotation: annotation.trim() || null,
                })
              }
              className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
            >
              {saveEdit.isPending ? "◐ 保存中…" : "保存"}
            </button>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <MutationStatus
        notice={editOp.notice}
        pending={saveEdit.isPending}
        pendingText="正在保存这张卡的修改…"
        onRetry={retryHandler(editOp, (v) => saveEdit.mutate(v))}
      />
      {showReuse && (
        <div className="mt-3 space-y-3 border-t border-[var(--border)] pt-3">
          <p className="text-xs text-[var(--dim)]">
            只登记真实发生过的调用——在某个决策、项目或讨论里实际用上了这张卡。「以后可能用得上」不算。
          </p>
          <div>
            <label htmlFor={`rd-${card.id}`} className={labelCls}>日期</label>
            <input id={`rd-${card.id}`} type="date" value={rDate} onChange={(e) => setRDate(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`rs-${card.id}`} className={labelCls}>场景（在哪次决策/项目/讨论里用的）</label>
            <input {...FIELDS.recordCardReuse.scene} id={`rs-${card.id}`} value={rScene} onChange={(e) => setRScene(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label htmlFor={`ro-${card.id}`} className={labelCls}>解决了什么</label>
            <textarea {...FIELDS.recordCardReuse.outcome} id={`ro-${card.id}`} value={rOutcome} onChange={(e) => setROutcome(e.target.value)} rows={2} className={inputCls} />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={registerReuse.isPending || !rScene.trim() || !rOutcome.trim()}
              onClick={() =>
                registerReuse.mutate({
                  requestId: reuseKeyRef.current,
                  cardId: card.id,
                  date: rDate || undefined,
                  scene: rScene.trim(),
                  outcome: rOutcome.trim(),
                })
              }
              className="rounded-lg bg-[var(--accent2)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {registerReuse.isPending ? "◐ 登记中…" : "登记这次复用"}
            </button>
            <button
              type="button"
              onClick={() => setShowReuse(false)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {!showReuse && (
          <button
            type="button"
            onClick={() => setShowReuse(true)}
            className="rounded-lg bg-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-white"
          >
            ↻ 登记复用
          </button>
        )}
        {!editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm"
          >
            编辑
          </button>
        )}
        {confirmDelete ? (
          <button
            type="button"
            disabled={del.isPending}
            onClick={() => del.mutate(card.id)}
            className="rounded-lg bg-[var(--accent2)] px-3 py-1.5 text-sm font-medium text-white"
          >
            {del.isPending ? "◐ 正在删除…" : "确认删除这张卡？"}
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

      {reuses.length > 0 && (
        <ul className="mt-3 space-y-1.5 border-t border-[var(--border)] pt-3">
          {[...reuses].reverse().map((r) => (
            <li
              key={r.id}
              id={`reuse-${r.id}`}
              className={`text-sm ${r.id === lastReuseId ? "rounded bg-[var(--accent)]/10 px-1.5 py-0.5 font-medium" : ""}`}
            >
              <span className="text-[var(--accent2)]">↻</span>{" "}
              <span className="tabular-nums text-[var(--dim)]">{r.date}</span> {r.scene}
              <span className="text-[var(--dim)]"> → {r.outcome}</span>
              {r.id === lastReuseId ? <span className="text-[var(--accent)]"> · 刚登记的这一笔</span> : null}
            </li>
          ))}
        </ul>
      )}
      <MutationStatus
        notice={reuseOp.notice}
        pending={registerReuse.isPending}
        pendingText="正在登记这次复用…"
        onRetry={retryHandler(reuseOp, (v) => registerReuse.mutate(v))}
      />
      <MutationStatus
        notice={deleteOp.notice}
        pending={del.isPending}
        pendingText="正在删除这张卡…"
        onRetry={retryHandler(deleteOp, (v) => del.mutate(v))}
      />
        </>
      )}
    </article>
  );
}

export function Cards({
  library,
  focusId,
}: {
  library: Library;
  focusId?: number | null;
}) {
  const queryClient = useQueryClient();
  const cardKeyRef = useRef<string>(newRequestId());
  const [core, setCore] = useState("");
  const [snippetId, setSnippetId] = useState<string>("");
  const [annotation, setAnnotation] = useState("");
  const [tags, setTags] = useState("");
  const createOp = useOpNotice<ApiRequest<typeof api, "createCard">>();
  const [listNotice, setListNotice] = useState<MutationNotice | null>(null);
  // The new-card form starts collapsed behind its button on every
  // open (LIFE-DESIGN-001-B2A); fold state is never persisted.
  const [showNew, setShowNew] = useState(false);

  const create = useMutation({
    mutationFn: (args: ApiRequest<typeof api, "createCard">) => api.createCard(args),
    onSuccess: (res) => {
      if (res.ok) {
        cardKeyRef.current = newRequestId();
        setCore("");
        setAnnotation("");
        setTags("");
        setSnippetId("");
        createOp.saved(res.status === "replayed" ? "原键已保存，就是先前那张卡，没有重复建卡" : "知识卡已保存");
        void queryClient.invalidateQueries({ queryKey: ["library"] });
        void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      } else {
        if (res.status === "conflict" || res.status === "deleted") cardKeyRef.current = newRequestId();
        createOp.failed(rejectionText(res.status, "保存失败，输入还在。"));
      }
    },
    onError: (_e, args) => createOp.failed("保存失败，输入还在。", args),
  });

  const savedSnippets = library.snippets.filter((s) => s.status === "saved");
  const cards = [...library.cards].reverse();
  const allReuses = [...library.reuses].reverse();
  const focusMissing = focusId != null && !library.cards.some((c) => c.id === focusId);

  // Arriving from a receipt's 「查看这张卡」: scroll to exactly that
  // card. If it is not in the library it was deleted — say so plainly
  // instead of silently landing on the full list.
  useEffect(() => {
    if (focusId == null) return;
    const t = window.setTimeout(() => {
      document.getElementById(`card-${focusId}`)?.scrollIntoView({ block: "center" });
    }, 80);
    return () => window.clearTimeout(t);
  }, [focusId]);

  return (
    <div className="space-y-6">
      <section aria-label="新建知识卡" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <button
          type="button"
          aria-expanded={showNew}
          onClick={() => setShowNew((v) => !v)}
          className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
        >
          {showNew ? "▲ 收起" : "＋ 新建知识卡"}
        </button>
        <MutationStatus
          notice={createOp.notice}
          pending={create.isPending}
          pendingText="正在保存知识卡…"
          onRetry={retryHandler(createOp, (v) => create.mutate(v))}
        />
        {showNew && (
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="new-core" className={labelCls}>一句话核心</label>
            <input {...FIELDS.createCard.core} id="new-core" value={core} onChange={(e) => setCore(e.target.value)} placeholder="用自己的一句话概括" className={inputCls} />
          </div>
          <div>
            <label htmlFor="new-snippet" className={labelCls}>对应片段（可不选）</label>
            <select id="new-snippet" value={snippetId} onChange={(e) => setSnippetId(e.target.value)} className={inputCls}>
              <option value="">不关联片段</option>
              {savedSnippets.map((s) => (
                <option key={s.id} value={s.id}>
                  《{s.bookTitle}》「{s.text.slice(0, 40)}…」
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="new-ann" className={labelCls}>我的批注（可空）</label>
            <textarea {...FIELDS.createCard.annotation} id="new-ann" value={annotation} onChange={(e) => setAnnotation(e.target.value)} rows={2} className={inputCls} />
          </div>
          <div>
            <label htmlFor="new-tags" className={labelCls}>标签（可空，逗号分隔）</label>
            <input id="new-tags" value={tags} onChange={(e) => setTags(e.target.value)} className={inputCls} />
          </div>
          <button
            type="button"
            disabled={create.isPending || !core.trim()}
            onClick={() =>
              create.mutate({
                requestId: cardKeyRef.current,
                core: core.trim(),
                snippetId: snippetId ? Number(snippetId) : null,
                annotation: annotation.trim() || undefined,
                tags: parseTagInput(tags),
              })
            }
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50"
          >
            {create.isPending ? "◐ 保存中…" : "保存知识卡"}
          </button>
        </div>
        )}
      </section>

      <section aria-label="全部知识卡" className="space-y-3">
        <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">
          全部知识卡（{cards.length}）
        </h2>
        <Provenance
          title="知识卡总数与排序"
          lines={[
            "【派生值】总数 = 未删除知识卡行数（全时段），按编号倒序整表列出、不截断；排序是登记顺序，不是复用多少或最近复用。新建表单里片段下拉只显示原文前 40 字（视觉截断）。",
            "要定位的卡不在未删除卡中时明说已不存在，不拿别的卡代替；它曾被删除还是编号有误，本页 payload 无法确认。",
          ]}
          missing={[
            ...(cards.length === 0 ? ["暂无知识卡"] : []),
            ...(focusMissing ? ["要定位的卡不在现有卡中"] : []),
          ]}
        />
        {focusMissing && (
          <ReadState kind="partial" title="▲ 要定位的那张卡已不存在（可能已被删除），出处不可用" detail="下面是现有的全部知识卡，不拿别的卡代替；它曾被删除还是编号有误，本页无法确认。" />
        )}
        {cards.length === 0 && (
          <ReadState kind="empty" title="读取成功，确实没有知识卡" detail="下一步：从一条片段「写成知识卡」，用上方表单新建，或在和 Muse 聊书时让它把讨论沉淀成卡。" />
        )}
        <MutationStatus notice={listNotice} />
        {cards.map((c) => (
          <CardItem
            key={c.id}
            card={c}
            library={library}
            highlighted={focusId === c.id}
            onDeleted={(text) => setListNotice({ state: "saved", text })}
          />
        ))}
      </section>

      {(
        <section aria-label="复用账本">
          <h2 className="text-xs font-medium tracking-wide text-[var(--dim)]">
            复用账本 ↻（共 {allReuses.length} 笔）
          </h2>
          {allReuses.length === 0 && (
            <ReadState kind="empty" title="读取成功，复用账本确实是空的" detail="有卡不等于用过——在决策、项目或讨论里真正用上一张卡后登记复用，这里才有账。" />
          )}
          <Provenance
            title="复用账本"
            lines={[
              "【派生值】共 N 笔 = 卡仍未删除的全部复用记录行数，按编号倒序整表列出（登记顺序，不是日期顺序）；卡被删除后它的复用退出账本。账本为空时显示真空态。",
              "【原始记录】日期按存下的 YYYY-MM-DD 原样显示（登记表单初值是服务端 America/Los_Angeles 今日、可改），场景与结果是登记时写下的文字；卡核心取当前核心、不是复用当时快照。未登记的调用未记录/无法确认，无复用率或分数。",
            ]}
            missing={[]}
          />
          <ul className="mt-2 divide-y divide-[var(--border)]">
            {allReuses.map((r) => (
              <li key={r.id} className="py-2.5 text-sm">
                <span className="tabular-nums text-[var(--dim)]">{r.date}</span>{" "}
                <span className="font-medium">「{r.cardCore}」</span>
                <p className="mt-0.5 text-[var(--dim)]">
                  {r.scene} → {r.outcome}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
