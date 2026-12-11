// L2.4 (muse_life plans.md, space-15 slice): 「空态、加载、无权限、
// 部分数据、错误和 stale 都有独立设计，不复用模糊的通用提示。」
//
// Audit scope (online code, 2026-12-10): the client's read paths are
// exactly 3 useQuery sites — App ["dashboard"]=getDashboard,
// ["library"]=getLibrary; Reader ["chapter",id,idx]=getChapter —
// plus one metadata read called through useMutation
// (getBookLiveVersion, 检查新版本） and Q&A receipt/conflict
// re-reads of ["library"] only (3 refetchQueries sites in
// Snippets.tsx). 30 server actions = 4 client reads + 25 client
// writes/long tasks + 1 client-never-calls
// (recordKnowledgeCardFromChat). Surfaces: App gate/banners, Home
// 片刻回味/总览计数/阅读行/曲线/最近复用， Books 每书正文·导入·
// 进度·位置/分组/阅读记录， Snippets 草稿/列表范围/定位/每条回原文/
// 问答轮次/回执回读， Cards 每卡出处·片段·复用/定位/账本， Tags
// 聚合完整性， Reader 正文/目录/版本检查/切换/选文. There is NO
// user search or filter control in this app; the only
// filtered-no-match surface is the book status grouping, and no
// freshness threshold exists anywhere (no staleTime/interval) —
// stale is a real read timestamp or the live-version token.
//
// Static only: no server, no real data, no mutation/import/AI/OCR.
// Run with plain node from the repo directory (no node_modules):
//   node validate-l2-state-designs.mjs
import { readFileSync, readdirSync } from "node:fs";

let passed = 0, failed = 0;
const check = (name, ok, extra = "") => {
  if (ok) { passed++; console.log(`PASS: ${name}`); }
  else { failed++; console.log(`FAIL: ${name} ${extra}`); }
};
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const S = {
  server: read("./server/src/actions.ts"),
  app: read("./client/src/App.tsx"),
  home: read("./client/src/Home.tsx"),
  books: read("./client/src/Books.tsx"),
  snippets: read("./client/src/Snippets.tsx"),
  cards: read("./client/src/Cards.tsx"),
  tags: read("./client/src/Tags.tsx"),
  reader: read("./client/src/Reader.tsx"),
  states: read("./client/src/ReadStates.tsx"),
  theme: read("./client/src/theme.css"),
};
const clientAll = readdirSync(new URL("./client/src/", import.meta.url))
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => read(`./client/src/${f}`))
  .join("\n");
const eq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const has = (s, ...xs) => xs.every((x) => s.includes(x));

/* ---- 1. inventory: read paths + action sets, locked ---- */
const READS = new Set(["getDashboard", "getLibrary", "getChapter", "getBookLiveVersion"]);
const WRITES = new Set([
  "addBook", "updateBook", "deleteBook", "logReading", "deleteReadingSession",
  "beginImport", "uploadImportFile", "saveImportChapters", "finishImport",
  "savePosition", "createSnippet", "createSnippetDraft", "confirmSnippetDraft",
  "updateSnippetReflection", "setSnippetInternalized", "deleteSnippet",
  "setSnippetTags", "suggestSnippetMeta", "askSnippetQuestion", "ocrExtract",
  "createCard", "updateCard", "deleteCard", "setCardTags", "recordCardReuse",
]);
const NEVER = new Set(["recordKnowledgeCardFromChat"]);
const serverActions = new Set([...S.server.matchAll(/^  (\w+): defineAction\(/gm)].map((m) => m[1]));
const clientCalls = new Set([...clientAll.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]));
check("inventory: 30 server actions = 4 reads + 25 writes/long tasks + 1 client-never-calls",
  serverActions.size === 30 && eq(serverActions, new Set([...READS, ...WRITES, ...NEVER])),
  [...serverActions].join(","));
check("inventory: client calls exactly the 4 reads + 25 writes, never recordKnowledgeCardFromChat",
  eq(clientCalls, new Set([...READS, ...WRITES])), [...clientCalls].join(","));
check("inventory: exactly 3 useQuery sites (dashboard/library/chapter) + metadata read + 3 library re-reads",
  (clientAll.match(/useQuery\(\{/g) ?? []).length === 3 &&
  has(S.app, 'queryKey: ["dashboard"]', 'queryKey: ["library"]', "api.getDashboard({})", "api.getLibrary({})") &&
  has(S.reader, 'queryKey: ["chapter", book.id, chapterIdx]', "api.getChapter(", "api.getBookLiveVersion(") &&
  (S.snippets.match(/refetchQueries\(\{ queryKey: \["library"\] \}\)/g) ?? []).length === 3);
check("inventory: no search/filter control and no freshness threshold exists to reuse",
  !/type="search"|staleTime\s*:|refetchInterval\s*:|gcTime\s*:/.test(clientAll));

/* ---- 2. shared six-state contract ---- */
const C = {
  "meta: 6 kinds + filtered, each own symbol + Chinese label": (s) =>
    has(s.states,
      'loading: { symbol: "◐", label: "加载中" }',
      'empty: { symbol: "○", label: "真空态" }',
      'filtered: { symbol: "◍", label: "分组/筛选无符合项" }',
      'forbidden: { symbol: "⛔", label: "无权限" }',
      'partial: { symbol: "◑", label: "部分数据" }',
      'error: { symbol: "⚠", label: "读取失败" }',
      'stale: { symbol: "◔", label: "旧数据" }',
      "data-read-state={kind}"),
  "meta: state actions >=44px and theme floors every tappable control at 44px": (s) =>
    (s.states.match(/min-h-\[44px\]/g) ?? []).length === 2 &&
    /button,\ninput,\nselect,\nsummary \{\n  min-height: 44px;\n\}/.test(s.theme),
  "stale: fmtReadTime shows the real timestamp, 0 = 尚无成功读取时间, no age verdict": (s) =>
    has(s.states, "尚无成功读取时间", "toLocaleString") &&
    !/Date\.now\(\)\s*-|分钟前|小时前|已过期/.test(s.states),

  /* ---- 3. App: per-query states ---- */
  "app loading: names what is being read per query, no fake empty / 0": (s) =>
    has(s.app, "正在读取${r.what}", "读到之前不显示空态，也不把未知写成 0 或 0%",
      "总览（片刻回味", "书房（书单与每书进度") && !s.app.includes("正在打开书房…"),
  "app error: old data kept + labeled with its read time; no data is not empty": (s) =>
    has(s.app, "以下保留上次成功读取的", "明示为旧数据、不是本次结果",
      "这不是空态：不能判断", "fmtReadTime(r.dataUpdatedAt)") &&
    !s.app.includes("整页不显示任何旧数字"),
  "app retry: read-only re-read of the same query only": (s) =>
    has(s.app, "只读重试：重新读取${r.name}", "void dashboard.refetch()", "void library.refetch()") &&
    !/api\.(beginImport|askSnippetQuestion|ocrExtract|create|add|update|delete|save|record|log|set|confirm|suggest|finish|upload)/.test(s.app),
  "app partial: one query missing renders the other, missing conclusions named": (s) =>
    has(s.app, "书房已读到，总览缺失", "总览已读到，书房缺失",
      "不拿书房在本机硬凑这些结论", "library={libraryData}",
      "回味页需要总览", "这一页需要书房"),
  "app forbidden: independent, zero content, nav and reader not rendered": (s) =>
    has(s.app, 'kind="forbidden"', "这不是空态，也不是读取失败",
      "全部控件都不渲染", "{!forbidden && (", "{reader &&!forbidden && ("),
  "app stale: real read times only, no invented freshness": (s) =>
    has(s.app, "◔ 读取时间：", "本 app 没有新鲜度阈值，这里只显示真实读取时间，不判定新鲜或过期",
      "dashboard.dataUpdatedAt", "library.dataUpdatedAt"),
  "app refetch: loading line keeps last successful data on screen": (s) =>
    has(s.app, "正在重新读取${r.name}", "下方仍是上次成功读取的内容"),

  /* ---- 4. Home ---- */
  "home: savor true-empty separates drafts; linkage partials named": (s) =>
    has(s.home, "读取成功，确实没有已保存片段", "条待确认草稿不在回味范围里",
      "书房不在手上", "未关联到书单中的书", "关联的书无已保存正文"),
  "home: unknown minutes partial (not 0), no-sessions true empty": (s) =>
    has(s.home, "次阅读时长未记", "真实总时长无法判断，未记不按 0 分钟折算",
      "读取成功，确实没有阅读记录"),
  "home: curve no-cards empty vs cards-but-no-points partial vs末值不一致": (s) =>
    has(s.home, "读取成功，确实没有知识卡", "但画不出曲线",
      "这不是还没有知识卡", "不一致", "totals.cardTotal > 0"),
  "home: recent reuses always present, empty vs count/list mismatch": (s) =>
    has(s.home, "读取成功，确实没有复用记录", "但最近复用清单为空",
      'totals.reuseTotal > 0 ? "partial" : "empty"') &&
    !s.home.includes("dashboard.recentReuses.length > 0 && ("),

  /* ---- 5. Books ---- */
  "books: body states apart (none/pending/processing/failed/ready-inconsistent)": (s) =>
    has(s.books, "仅书单条目，无正文", "待导入，正文尚未进来",
      "导入未完成（服务端记录为处理中）", "无法确认它是否仍在进行还是中途停住",
      "导入失败，无可读正文", "记录不一致：状态为可读，但没有正文章节",
      "不把损坏当成还没有数据"),
  "books: progress unknown not 0, unit default named, position out of range": (s) =>
    has(s.books, "自设进度未填（未知，不按 0）", "单位未记录，「页」只是显示默认",
      "超出当前正文", "book.curChapter >= book.chapterCount"),
  "books: empty shelf vs filtered empty groups; sessions empty + 20 cap": (s) =>
    has(s.books, "读取成功，书单里确实没有书", 'kind="filtered"',
      "这是当前分组的结果，不是书单为空", "读取成功，确实没有阅读记录",
      "另有 ${sessionTotal - 20} 条未在本页列出"),
  "books: live copy + processing/failed kept from CMP slice (not redone)": (s) =>
    has(s.books, "继续阅读已保存版本", "新版本正在导入", "新版本未替换成功，旧版本仍可用"),

  /* ---- 6. Snippets / Q&A ---- */
  "snippets: drafts empty, saved empty separates drafts, focus missing, 10 cap": (s) =>
    has(s.snippets, "待确认草稿：读取成功，确实没有", "读取成功，确实没有已保存片段",
      "要定位的那条片段不在已保存列表里", "focusIdx === -1",
      "这是列表范围、不是那些片段不存在"),
  "snippets: return-to-source unavailable reasons named per snippet": (s) =>
    has(s.snippets, "未关联到书单中的书", "关联的书无已保存正文", "章节序号未记录",
      "原文版本已替换", "无法确认这段原文与当前版本是否一致"),
  "qa: no turns is memory-only empty; failed re-read never proves card gone": (s) =>
    has(s.snippets, "本面板确实还没有问答轮次", "不代表从没问过",
      'state?.status !== "success" || !lib || lib.forbidden',
      "重新读取书房失败", "不能凭它判断这张卡在不在"),

  /* ---- 7. Cards / Tags ---- */
  "cards: source/snippet/reuse partials, focus, empty list and ledger": (s) =>
    has(s.cards, "出处未记录（未知，不猜）", "关联片段已不存在", "未关联片段",
      "这张卡确实还没有复用记录", "要定位的那张卡已不存在（可能已被删除）",
      "读取成功，确实没有知识卡", "读取成功，复用账本确实是空的") &&
    !s.cards.includes("allReuses.length > 0 && ("),
  "tags: no-tags separates no-content; untagged partial counts": (s) =>
    has(s.tags, "读取成功，确实没有标签", "连已保存片段和知识卡都还没有",
      "聚合不完整：", "主题全貌无法判断"),

  /* ---- 8. Reader ---- */
  "reader loading: named chapter, old snapshot kept while next loads": (s) =>
    has(s.reader, "章与目录", "读到之前不显示空章，也不把章数写成 0",
      "章的旧快照，读完才会替换", "chapterIdx !== snapshot.idx"),
  "reader error: with and without snapshot, read-only same-chapter retry": (s) =>
    has(s.reader, "章本次没有读成功", "明示为旧快照、不是这一章的本次结果",
      "这不是空章：不能判断这一章有没有正文", "只读重试：重新读取这一章",
      'queryKey: ["chapter", book.id, chapterIdx]') &&
    !s.reader.includes("chapter.refetch()"),
  "reader forbidden: own state, body/TOC/selection not rendered; switch note": (s) =>
    has(s.reader, "当前身份无权读取这本书的正文", "chapterForbidden",
      "!chapterForbidden && (", "⛔ 无权限：新版本的请求未通过所有者校验"),
  "reader partial: missing chapter vs no body vs empty/damaged html vs TOC": (s) =>
    has(s.reader, "章没有存入正文（目录共", "这本书没有已保存正文",
      "本次响应无法区分", "净化后无可显示内容", "不冒充还没有数据",
      "目录为空：这本书没有已保存章节", 'safeHtml.trim() === ""'),
  "reader stale: version token only; check verdicts split forbidden/missing/error": (s) =>
    has(s.reader, "◔ 旧数据 · ▲ 书籍已有新版本", "⛔ 无权限：当前身份未通过所有者校验，版本信息没有返回",
      "◑ 部分数据：这本书的版本记录读不到", "⚠ 读取失败：版本信息本次没读到",
      'message: "已是最新版本。"'),
  "reader untouched: dialog trap/Escape/restore + switch machine still wired": (s) =>
    has(s.reader, "handleDialogKeyDown(e, container, document.activeElement",
      "restoreDialogFocus(trigger", "resolveSwitchPhase({", "onClick={retrySwitch}"),
  "prior slices kept: provenance titles, mutation status, owner gate copy": (s) =>
    has(s.app, 'title="访问状态"', 'title="加载状态"', "先校验当前身份是否为所有者") &&
    has(s.home, 'title="片刻回味"', "MutationStatus") &&
    has(s.books, 'title="书单分组"') && has(s.cards, 'title="复用账本"'),
};
for (const [name, fn] of Object.entries(C)) check(name, fn(S));

/* ---- 9. executed mutations: breaking wiring must flip red ---- */
const MUT = [
  ["meta: 6 kinds + filtered, each own symbol + Chinese label", "states", 'label: "真空态"', 'label: "暂无数据"'],
  ["app error: old data kept + labeled with its read time; no data is not empty", "app", "以下保留上次成功读取的", "以下为最新"],
  ["app partial: one query missing renders the other, missing conclusions named", "app", "library={libraryData}", "library={library.data}"],
  ["app forbidden: independent, zero content, nav and reader not rendered", "app", "{reader &&!forbidden && (", "{reader && ("],
  ["app stale: real read times only, no invented freshness", "app", "不判定新鲜或过期", "超过一小时即过期"],
  ["home: curve no-cards empty vs cards-but-no-points partial vs末值不一致", "home", "但画不出曲线", "还没有知识卡"],
  ["books: body states apart (none/pending/processing/failed/ready-inconsistent)", "books", "记录不一致：状态为可读，但没有正文章节", "还没有数据"],
  ["books: empty shelf vs filtered empty groups; sessions empty + 20 cap", "books", 'kind="filtered"', 'kind="empty"'],
  ["qa: no turns is memory-only empty; failed re-read never proves card gone", "snippets", 'state?.status !== "success" || !lib || lib.forbidden', "!lib"],
  ["cards: source/snippet/reuse partials, focus, empty list and ledger", "cards", "读取成功，复用账本确实是空的", "暂无"],
  ["tags: no-tags separates no-content; untagged partial counts", "tags", "聚合不完整：", ""],
  ["reader error: with and without snapshot, read-only same-chapter retry", "reader", "只读重试：重新读取这一章", "重试"],
  ["reader forbidden: own state, body/TOC/selection not rendered; switch note", "reader", "当前身份无权读取这本书的正文", "这一章是空的"],
  ["reader stale: version token only; check verdicts split forbidden/missing/error", "reader", "⚠ 读取失败：版本信息本次没读到", "暂时无法确认版本"],
];
for (const [name, file, from, to] of MUT) {
  check(`mutation: breaking ${name.split(":")[0]} wiring flips it red`,
    S[file].includes(from) && !C[name]({ ...S, [file]: S[file].replaceAll(from, to) }));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
