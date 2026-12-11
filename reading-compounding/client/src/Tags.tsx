import { useState } from "react";
import { sourceLabelOf, type Library } from "./lib";
import { Provenance } from "./Provenance";
import { ReadState } from "./ReadStates";

type TagEntry = {
  snippets: Library["snippets"];
  cards: Library["cards"];
  suggestedOnly: boolean;
};

// One topic section: collapsed by default (LIFE-DESIGN-001-B2A) —
// the summary row is the tag name + 「N 条片段 · M 张卡」; expanding
// shows the exact same jump lists as before. Fold state lives only
// in this component instance and is never persisted, so every open
// starts from the default collapsed state.
function TagSection({
  tag,
  entry,
  onGoSnippet,
  onGoCards,
}: {
  tag: string;
  entry: TagEntry;
  onGoSnippet: (id: number) => void;
  onGoCards: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={`主题：${tag}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full flex-wrap items-baseline gap-2 text-left"
      >
        <span className="rounded-full bg-[var(--accent)]/10 px-2.5 py-0.5 text-sm font-semibold text-[var(--accent)]">
          {tag}
        </span>
        <span className="text-xs text-[var(--dim)]">
          {entry.snippets.length} 条片段 · {entry.cards.length} 张卡
          {entry.suggestedOnly ? " · 仅为建议标签，尚未采用" : ""}
        </span>
        <span className="text-xs text-[var(--dim)]">{open ? "▲ 收起" : "▼ 展开"}</span>
      </button>
      {open && (
        <>
          {entry.snippets.length > 0 && (
            <ul className="mt-2 space-y-2">
              {entry.snippets.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => onGoSnippet(s.id)}
                    className="block w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left"
                  >
                    <span className="font-serif-book block text-[15px] leading-relaxed">
                      「{s.text}」
                    </span>
                    <span className="mt-1 block text-xs text-[var(--dim)]">
                      {sourceLabelOf(s)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {entry.cards.length > 0 && (
            <ul className="mt-2 space-y-2">
              {entry.cards.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={onGoCards}
                    className="block w-full rounded-xl border border-[var(--accent2)]/50 bg-[var(--surface)] p-3 text-left"
                  >
                    <span className="block text-[15px] font-medium">{c.core}</span>
                    <span className="mt-1 block text-xs text-[var(--dim)]">
                      知识卡{c.sourceLabel ? ` · ${c.sourceLabel}` : ""} · ↻ 已复用 {c.reuseCount} 次
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

// Cross-book aggregation by topic tag: the same theme surfacing in
// different books is the visible shape of compounding knowledge.
export function Tags({
  library,
  onGoSnippet,
  onGoCards,
}: {
  library: Library;
  onGoSnippet: (id: number) => void;
  onGoCards: () => void;
}) {
  const byTag = new Map<string, TagEntry>();
  const ensure = (tag: string) => {
    let entry = byTag.get(tag);
    if (!entry) {
      entry = { snippets: [], cards: [], suggestedOnly: true };
      byTag.set(tag, entry);
    }
    return entry;
  };
  for (const s of library.snippets) {
    if (s.status !== "saved") continue;
    for (const t of s.tags) {
      const entry = ensure(t.tag);
      if (!entry.snippets.some((x) => x.id === s.id)) entry.snippets.push(s);
      if (t.origin === "owner") entry.suggestedOnly = false;
    }
  }
  for (const c of library.cards) {
    for (const t of c.tags) {
      const entry = ensure(t.tag);
      if (!entry.cards.some((x) => x.id === c.id)) entry.cards.push(c);
      if (t.origin === "owner") entry.suggestedOnly = false;
    }
  }
  const tags = [...byTag.entries()].sort((a, b) => {
    const countA = a[1].snippets.length + a[1].cards.length;
    const countB = b[1].snippets.length + b[1].cards.length;
    return countB - countA || a[0].localeCompare(b[0], "zh");
  });

  const provenance = (
    <Provenance
      title="主题聚合与计数"
      lines={[
        "【派生值】在本机现算：取未删除的已保存片段（草稿不算）与未删除知识卡的全部标签行，按标签文字精确相等聚合（不做同义词或大小写归一），同一条片段/卡在同一标签下只数一次；N 条片段 · M 张卡即各自去重后的行数。排序按片段数+卡数从多到少，平手按中文 locale 标签名。",
        "【自设值】你采用的标签与【推断值】AI 建议标签都会入聚合；「仅为建议标签，尚未采用」指该标签下没有一条是你采用的。建议标签的模型与生成时刻未记录/无法确认。展开里的引文/核心是【原始记录】，已复用次数是该卡复用记录行数。",
        "没有标签的内容不会出现在这里，主题全貌因此可能不完整；代码不推断未打标签内容的主题。",
      ]}
      missing={[
        ...(tags.length === 0 ? ["暂无任何标签"] : []),
        ...(tags.some(([, e]) => e.suggestedOnly) ? ["有仅为建议、尚未采用的标签"] : []),
        ...(library.snippets.some((x) => x.status === "saved" && x.tags.length === 0) ? ["有已保存片段无标签（不入聚合）"] : []),
        ...(library.cards.some((x) => x.tags.length === 0) ? ["有知识卡无标签（不入聚合）"] : []),
      ]}
    />
  );

  const savedCount = library.snippets.filter((x) => x.status === "saved").length;
  const untaggedSnippets = library.snippets.filter((x) => x.status === "saved" && x.tags.length === 0).length;
  const untaggedCards = library.cards.filter((x) => x.tags.length === 0).length;
  if (tags.length === 0) {
    return (
      <div>
        <ReadState
          kind="empty"
          title="读取成功，确实没有标签"
          detail={
            savedCount === 0 && library.cards.length === 0
              ? "现在连已保存片段和知识卡都还没有，所以无从聚合；先存片段或建卡，再加主题标签。"
              : `已有 ${savedCount} 条已保存片段与 ${library.cards.length} 张知识卡，但一条标签都没有（草稿不算）——在片段或知识卡上加主题标签后，同一主题跨书的内容会自动聚到这里。`
          }
        />
        {provenance}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {(untaggedSnippets > 0 || untaggedCards > 0) && (
        <ReadState kind="partial" compact title={`聚合不完整：${untaggedSnippets} 条已保存片段、${untaggedCards} 张知识卡没有标签`} detail="没标签的内容不出现在这里，主题全貌无法判断；代码不推断它们的主题。" />
      )}
      {provenance}
      {tags.map(([tag, entry]) => (
        <TagSection
          key={tag}
          tag={tag}
          entry={entry}
          onGoSnippet={onGoSnippet}
          onGoCards={onGoCards}
        />
      ))}
    </div>
  );
}
