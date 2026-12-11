import { useState} from "react";
import { useQuery} from "@tanstack/react-query";
import { SafeAreaTopScrim} from "@hatch/space-sdk/client";
import { api} from "./api";
import { Home} from "./Home";
import { Books} from "./Books";
import { Snippets} from "./Snippets";
import { Cards} from "./Cards";
import { Tags} from "./Tags";
import { Reader} from "./Reader";
import type { Book} from "./lib";
import { Provenance} from "./Provenance";
import { ReadState, fmtReadTime} from "./ReadStates";

type Tab = "home" | "books" | "snippets" | "cards" | "tags";

const TABS: Array<{ id: Tab; label: string}> = [
{ id: "home", label: "回味"},
{ id: "books", label: "书单"},
{ id: "snippets", label: "片段"},
{ id: "cards", label: "知识卡"},
{ id: "tags", label: "主题"},
];

interface ReaderState {
book: Book;
chapter?: number;
offset?: number;
}

export function App() {
const [tab, setTab] = useState<Tab>("home");
const [reader, setReader] = useState<ReaderState | null>(null);
const [focusSnippetId, setFocusSnippetId] = useState<number | null>(null);
const [focusCardId, setFocusCardId] = useState<number | null>(null);

// The app's two page-level read paths (L2.4 inventory; the reader
// adds getChapter + getBookLiveVersion, and the Q&A receipt
// re-reads ["library"] only). Each query keeps its OWN state:
// one failing never discards the other, and a failed re-read
// keeps the last successful data on screen, labeled as old.
const dashboard = useQuery({
queryKey: ["dashboard"],
queryFn: () => api.getDashboard({}),
});
const library = useQuery({
queryKey: ["library"],
queryFn: () => api.getLibrary({}),
});

const forbidden =
dashboard.data?.forbidden === true || library.data?.forbidden === true;
const dashboardData =
dashboard.data &&!dashboard.data.forbidden? dashboard.data: null;
const libraryData =
library.data &&!library.data.forbidden? library.data: null;

const reads = [
{
key: "dashboard",
name: "总览",
what: "总览（片刻回味、知识卡与复用计数、阅读天数、累计曲线、最近复用）",
has: dashboardData!= null,
isPending: dashboard.isPending,
isFetching: dashboard.isFetching,
error: dashboard.error,
dataUpdatedAt: dashboard.dataUpdatedAt,
// Read-only retry: re-read this same query, nothing else.
refetch: () => void dashboard.refetch(),
},
{
key: "library",
name: "书房",
what: "书房（书单与每书进度、阅读记录、片段与草稿、知识卡、复用账本、主题标签）",
has: libraryData!= null,
isPending: library.isPending,
isFetching: library.isFetching,
error: library.error,
dataUpdatedAt: library.dataUpdatedAt,
refetch: () => void library.refetch(),
},
];
const abnormal = reads.some((r) => r.error ||!r.has);

const openReader = (book: Book, chapter?: number, offset?: number) =>
setReader({ book, chapter, offset});

const goSnippet = (id: number) => {
setFocusSnippetId(id);
setTab("snippets");
};

// Jump to one specific knowledge card by id (CMP-READ-001 receipt):
// the cards tab scrolls to and highlights exactly that card.
const goCard = (id: number) => {
setFocusCardId(id);
setTab("cards");
};

return (
<div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
<SafeAreaTopScrim backgroundColor="var(--bg)" />
<main className="mx-auto max-w-2xl px-4 pb-28 pt-4">
{forbidden? (
<div className="py-10">
<ReadState
kind="forbidden"
title="这本读书账只对所有者开放"
detail="当前身份未通过所有者校验，服务端没有返回任何内容——这不是空态，也不是读取失败，本页无法确认账内是否已有数据。书单、片段、知识卡与全部控件都不渲染。以所有者身份打开后，这里会是你的书单、片段与知识卡复用账。"
/>
<Provenance
title="访问状态"
lines={[
"服务端每个动作先校验当前身份是否为所有者，未通过就返回零内容——本页因此没有任何书单、片段或数字可显示，也无法确认账内是否已有数据。校验依据的身份细节不在本页 payload 中。",
]}
missing={["全部内容（未通过所有者校验）"]}
/>
</div>
): (
<>
{/* L2.4: each read path states its own condition. */}
{reads.map((r) =>
r.error? (
<ReadState
key={r.key}
kind="error"
title={`${r.what}本次没有读成功`}
detail={
r.has
? `以下保留上次成功读取的${r.name}（读取于 ${fmtReadTime(r.dataUpdatedAt)}），明示为旧数据、不是本次结果；这段时间里的变化无法判断。失败的具体原因未记录在本页，无法确认是网络还是服务端问题。`
: `手上也没有上次的${r.name}可显示。这不是空态：不能判断${r.name}里有没有数据，更不能把未知写成 0。失败的具体原因未记录在本页，无法确认是网络还是服务端问题。`
}
actions={[
{
label: r.isFetching
? `◐ 正在重新读取${r.name}…`
: `↻ 只读重试：重新读取${r.name}`,
onClick: r.refetch,
disabled: r.isFetching,
},
]}
/>
):!r.has && r.isPending? (
<ReadState
key={r.key}
kind="loading"
title={`正在读取${r.what}`}
detail="读到之前不显示空态，也不把未知写成 0 或 0%。"
/>
): r.has && r.isFetching? (
<ReadState
key={r.key}
kind="loading"
compact
title={`正在重新读取${r.name}`}
detail={`下方仍是上次成功读取的内容（读取于 ${fmtReadTime(r.dataUpdatedAt)}），读完才会替换。`}
/>
): null,
)}
{(dashboardData == null)!== (libraryData == null) && (
<ReadState
kind="partial"
title={
libraryData
? "书房已读到，总览缺失"
: "总览已读到，书房缺失"
}
detail={
libraryData
? "已读到的书单、片段、知识卡与主题照常显示；缺总览，所以片刻回味选哪条、知识卡/复用/阅读天数计数、累计曲线与最近复用都无法判断，不拿书房在本机硬凑这些结论。"
: "已读到的总览照常显示；缺书房，所以书单、阅读记录、片段与草稿、知识卡账本、主题，以及回味片段关联到哪本书、能否回原文，都无法判断。"
}
/>
)}
{(dashboardData || libraryData) && (
<p className="mt-2 text-xs text-[var(--dim)]">
◔ 读取时间：
{dashboardData
? `总览 ${fmtReadTime(dashboard.dataUpdatedAt)}`
: "总览尚无成功读取"}
{" · "}
{libraryData
? `书房 ${fmtReadTime(library.dataUpdatedAt)}`
: "书房尚无成功读取"}
。本 app 没有新鲜度阈值，这里只显示真实读取时间，不判定新鲜或过期。
</p>
)}
{abnormal && (
<Provenance
title="加载状态"
lines={[
"总览与书房是两条独立读取：一条失败或未到时，另一条已读到的部分照常显示并逐项点名缺失；重新读取失败时保留上次成功数据并明示读取时间，绝不冒充本次结论。失败的具体原因未记录在本页，无法确认是网络还是服务端问题。重试只是重新读取同一查询，不触发导入、AI、OCR 或任何写入。",
"本 app 代码与服务端都没有新鲜度阈值（无 staleTime、定时刷新或过期判定），所以只显示真实读取时间；唯一的时间外过期判定是阅读器的 live 版本标记是否已变。",
]}
missing={reads
.filter((r) =>!r.has)
.map((r) => `${r.name}（${r.error? "本次读取失败": "尚未读到"}）`)}
/>
)}

{tab === "home" &&
(dashboardData? (
<div className="mt-4">
<Home
dashboard={dashboardData}
library={libraryData}
onOpenReader={openReader}
onGoSnippets={() => setTab("snippets")}
onGoBooks={() => setTab("books")}
onGoCards={() => setTab("cards")}
/>
</div>
): libraryData? (
<ReadState
kind="partial"
title="回味页需要总览，总览不在手上"
detail="书房本身已读到，书单、片段、知识卡与主题四页都可用；回味与计数等总览读到后再显示。"
actions={[{ label: "先去书单", onClick: () => setTab("books")}]}
/>
): null)}
{tab!== "home" &&
(libraryData? (
<div className="mt-4">
{tab === "books" && (
<Books library={libraryData} onOpenReader={(b) => openReader(b)} />
)}
{tab === "snippets" && (
<Snippets
library={libraryData}
focusId={focusSnippetId}
onOpenReader={openReader}
onViewCard={goCard}
/>
)}
{tab === "cards" && (
<Cards library={libraryData} focusId={focusCardId} />
)}
{tab === "tags" && (
<Tags
library={libraryData}
onGoSnippet={goSnippet}
onGoCards={() => setTab("cards")}
/>
)}
</div>
): dashboardData? (
<ReadState
kind="partial"
title="这一页需要书房，书房不在手上"
detail="总览本身已读到，回味页可用；书单、片段、知识卡与主题等书房读到后再显示，不拿总览计数硬凑清单。"
actions={[{ label: "先去回味", onClick: () => setTab("home")}]}
/>
): null)}
</>
)}
</main>

{!forbidden && (
<nav
aria-label="主要视图"
className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe"
>
<div className="mx-auto flex max-w-2xl">
{TABS.map((t) => (
<button
key={t.id}
type="button"
aria-current={tab === t.id? "page": undefined}
onClick={() => setTab(t.id)}
className={`min-h-[44px] flex-1 py-3 text-sm ${
tab === t.id
? "font-semibold text-[var(--accent)]"
: "text-[var(--dim)]"
}`}
>
{tab === t.id ? "● " : ""}
{t.label}
</button>
))}
</div>
</nav>
)}

{reader &&!forbidden && (
<Reader
book={reader.book}
startChapter={reader.chapter}
startOffset={reader.offset}
onClose={() => setReader(null)}
/>
)}
</div>
);
}
