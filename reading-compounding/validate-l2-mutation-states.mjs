// L2.3 — every mutation shows saving / saved / error, failure keeps
// the user's input and offers a retry (读书复利, space-15).
//
// Static + synthetic only: no server action is invoked, no real
// mutation / import / AI call is triggered, no real data appears.
// Locks:
//  1. the full inventory — server actions parsed from actions.ts and
//     client api.* calls parsed from client/src must equal the three
//     declared sets exactly (user writes+long tasks / reads /
//     client-never-calls), so a new action or call site cannot slip
//     in unaudited;
//  2. the shared MutationStatus contract (◐/✓/⚠ + words, retry only
//     on error, terminal rejections carry no retry vars);
//  3. per-site wiring: each user mutation site has a pending text, a
//     server-confirmed saved text, a thrown-failure path that keeps
//     the exact variables for verbatim retry, and a business-
//     rejection path (ok !== true) that is never success or silent;
//  4. delete/confirm success notices live in the parent list;
//  5. the import generation machine and Q&A question-key exceptions;
//  6. executed mutations: breaking any of the above in a copy of the
//     source flips the corresponding check red.
import { readFileSync, readdirSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const SRC = {
  server: read("./server/src/actions.ts"),
  lib: read("./client/src/lib.ts"),
  ms: read("./client/src/MutationStatus.tsx"),
  home: read("./client/src/Home.tsx"),
  books: read("./client/src/Books.tsx"),
  snippets: read("./client/src/Snippets.tsx"),
  cards: read("./client/src/Cards.tsx"),
  reader: read("./client/src/Reader.tsx"),
  app: read("./client/src/App.tsx"),
};
const clientAll = readdirSync(new URL("./client/src/", import.meta.url))
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => read(`./client/src/${f}`))
  .join("\n");

let passed = 0, failed = 0;
const check = (name, ok, extra = "") => {
  if (ok) { passed++; console.log(`PASS: ${name}`); }
  else { failed++; console.log(`FAIL: ${name} ${extra}`); }
};
const eq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/* ---- 1. inventory ---- */
// User writes + user-started long tasks the client calls (25):
// shelf/log CRUD, the 4-step EPUB import generation, reader
// position + snippet, draft intake/confirm, reflection/tags/
// internalized, AI suggest/ask/OCR, card CRUD + reuse.
const WRITES = new Set([
  "addBook", "updateBook", "deleteBook", "logReading", "deleteReadingSession",
  "beginImport", "uploadImportFile", "saveImportChapters", "finishImport",
  "savePosition", "createSnippet", "createSnippetDraft", "confirmSnippetDraft",
  "updateSnippetReflection", "setSnippetInternalized", "deleteSnippet",
  "setSnippetTags", "suggestSnippetMeta", "askSnippetQuestion", "ocrExtract",
  "createCard", "updateCard", "deleteCard", "setCardTags", "recordCardReuse",
]);
// Reads (4) — getBookLiveVersion is user-tapped but read-only.
const READS = new Set(["getDashboard", "getLibrary", "getChapter", "getBookLiveVersion"]);
// Client never calls (1): the main agent records chat cards through
// it; there is no client surface to give three states to.
const NOT_APPLICABLE = new Set(["recordKnowledgeCardFromChat"]);

const serverActions = (s) =>
  new Set([...s.matchAll(/^  (\w+): defineAction\(\{/gm)].map((m) => m[1]));
const clientCalls = (s) =>
  new Set([...s.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]));

const inventoryOk = (server, client) =>
  eq(serverActions(server), new Set([...WRITES, ...READS, ...NOT_APPLICABLE])) &&
  eq(clientCalls(client), new Set([...WRITES, ...READS]));
check("inventory: 30 server actions = 25 writes/long-tasks + 4 reads + 1 client-never-calls; client api.* = writes + reads exactly",
  inventoryOk(SRC.server, clientAll),
  `server=${[...serverActions(SRC.server)].length} client=${[...clientCalls(clientAll)].length}`);
check("inventory: sets are disjoint and sized 25/4/1",
  WRITES.size === 25 && READS.size === 4 && NOT_APPLICABLE.size === 1 &&
  [...WRITES].every((x) => !READS.has(x) && !NOT_APPLICABLE.has(x)));

/* ---- 2. shared contract ---- */
const sharedOk = (ms) =>
  ms.includes("◐ ${shown.text}") && ms.includes("✓ ${shown.text}") &&
  ms.includes("⚠ {shown.text}") &&
  ms.includes('role="alert"') && ms.includes('role="status"') &&
  ms.includes("重试（原样重交刚才失败的内容）") &&
  // retry exists only for an error notice carrying failed vars
  ms.includes('if (!failed || op.notice?.state !== "error") return undefined;') &&
  ms.includes("setFailedVars(vars === undefined ? null : { vars });") &&
  // saved clears any stale retry
  /saved: \(text\) => \{\s*setFailedVars\(null\);/.test(ms);
check("shared: ◐/✓/⚠ + words (never color alone), retry only on thrown error with exact vars, saved clears retry",
  sharedOk(SRC.ms));

const terminalOk = (lib) =>
  ["conflict", "deleted", "notFound", "refused"].every((k) => lib.includes(`case "${k}":`)) &&
  (lib.match(/没有原样重试按钮/g) ?? []).length >= 4 &&
  lib.includes("新建类已换新保存键") && lib.includes("不会复活已删除的那条") &&
  lib.includes("请以所有者身份打开后再提交");
check("terminal rejections: conflict/deleted/notFound/refused all say why no verbatim retry + the correct next step",
  terminalOk(SRC.lib));

/* ---- 3. per-site wiring ----
   [label, file, [tokens...]] — pending text, saved text, thrown
   failure keeping exact vars, rejection path. */
const SITES = [
  ["home updateSnippetReflection", "home", ["正在保存感悟…", 'reflectionOp.saved("感悟已记下")', "reflectionOp.failed(\"保存失败，输入还在。\", args)", "rejectionText(res.status"]],
  ["home setSnippetInternalized (was silent on rejection)", "home", ["正在保存内化标记…", "internalizedOp.saved(", "标记没有改变。\", internalized)", "internalizedOp.failed(rejectionText"]],
  ["books updateBook", "books", ["正在保存这本书的修改…", 'saveOp.saved("这本书的修改已保存")', "saveOp.failed(\"保存失败，输入还在。\", args)", 'if (res.status === "conflict") invalidate();']],
  ["books deleteBook -> parent notice", "books", ["正在删除这本书…", 'onDeleted("这本书已删除")', "deleteOp.failed(\"删除失败，这本书还在。\", id)", "deleteOp.failed(rejectionText"]],
  ["books addBook", "books", ["正在加入书单…", "已加入书单", "addOp.failed(\"保存失败，输入还在。\", args)", "原键已保存，就是先前加入的那本书"]],
  ["books logReading", "books", ["正在记下这次阅读…", "已记下这次阅读", "logOp.failed(\"保存失败，输入还在。\", args)", "没有重复计数"]],
  ["books deleteReadingSession (was silent)", "books", ["正在删除这条阅读记录…", 'sessionDeleteOp.saved("这条阅读记录已删除")', "sessionDeleteOp.failed(\"删除失败，这条记录还在。\", id)", "sessionDeleteOp.failed(rejectionText"]],
  ["snippets confirmSnippetDraft -> parent", "snippets", ["正在确认存为片段…", 'onDone("草稿已确认存为片段")', "confirmOp.failed(\"确认失败，草稿还在。\", args)", "confirmOp.failed(rejectionText"]],
  ["snippets discard draft -> parent (was silent)", "snippets", ["正在丢弃草稿…", 'onDone("草稿已丢弃")', "discardOp.failed(\"丢弃失败，草稿还在。\", id)", "discardOp.failed(rejectionText"]],
  ["snippets suggestSnippetMeta", "snippets", ["正在生成思考提示与标签建议…", "思考提示与标签建议已生成并保存", "suggestOp.failed(\"生成建议失败，片段本身没有改变。\", id)", "res.forbidden"]],
  ["snippets setSnippetTags", "snippets", ["正在保存标签…", 'tagsOp.saved("标签已保存")', "tagsOp.failed(\"标签保存失败，输入还在。\", tags)", "tagsOp.failed(rejectionText"]],
  ["snippets updateSnippetReflection", "snippets", ["正在保存批注…", 'reflectionOp.saved("批注已保存")', "reflectionOp.failed(\"保存失败，输入还在。\", args)"]],
  ["snippets setSnippetInternalized (was invalidate-on-anything)", "snippets", ["正在保存内化标记…", "internalizedOp.saved(", "标记没有改变。\", v)", "internalizedOp.failed(rejectionText"]],
  ["snippets deleteSnippet -> parent (was silent)", "snippets", ["正在删除这条片段…", 'onDeleted("这条片段已删除")', "deleteOp.failed(\"删除失败，这条片段还在。\", id)"]],
  ["snippets createCard (form)", "snippets", ["正在保存知识卡…", "已写成知识卡。", "cardOp.failed(\"保存失败，输入还在。\", args)", "没有重复建卡"]],
  ["snippets createSnippetDraft", "snippets", ["正在存为待确认草稿…", "已存为待确认草稿", "draftOp.failed(\"保存失败，输入还在。\", args)"]],
  ["cards updateCard", "cards", ["正在保存这张卡的修改…", 'editOp.saved("这张卡的修改已保存")', "editOp.failed(\"保存失败，输入还在。\", args)"]],
  ["cards setCardTags", "cards", ["正在保存标签…", 'tagsOp.saved("标签已保存")', "tagsOp.failed(\"标签保存失败，输入还在。\", tags)"]],
  ["cards recordCardReuse", "cards", ["正在登记这次复用…", "复用已登记", "reuseOp.failed(\"登记失败，输入还在。\", args)", "没有重复计数"]],
  ["cards deleteCard -> parent (was silent)", "cards", ["正在删除这张卡…", "这张知识卡已删除", "deleteOp.failed(\"删除失败，这张卡还在。\", id)"]],
  ["cards createCard (new)", "cards", ["正在保存知识卡…", "知识卡已保存", "createOp.failed(\"保存失败，输入还在。\", args)"]],
  ["reader savePosition (was silent except conflict)", "reader", ["正在保存阅读位置…", 'positionOp.saved("阅读位置已保存")', "继续滚动也会再试", "旧版本的位置不会写入新版本，原样重试仍会被拒绝"]],
  ["reader createSnippet (error now visible in selection bar)", "reader", ["正在存为片段…", "已存为片段", "snippetOp.failed(\"保存失败，选文还在下面。\", sel)", "选文尚未保存，点下方按钮才写入", "notice={snippetOp.notice}"]],
];
const siteOk = (src, [, file, tokens]) => tokens.every((t) => src[file].includes(t));
for (const site of SITES) check(`site: ${site[0]} — ◐ pending / ✓ saved / ⚠ thrown+rejection, input kept`, siteOk(SRC, site));

// Every useMutation (26 incl. the read-only version check) has an onError.
const mutationCount = (clientAll.match(/useMutation\(\{/g) ?? []).length;
const onErrorCount = (clientAll.match(/onError:/g) ?? []).length;
check("no mutation lacks onError (26 useMutation sites, 26 onError)",
  mutationCount === 26 && onErrorCount === 26, `${mutationCount}/${onErrorCount}`);
// No success-by-default: every onSuccess in write files branches on res.ok
// (ask/checkVersion branch on res.ok / outcome respectively).
check("no invalidate-on-anything onSuccess remains",
  !/onSuccess: \(\) => invalidate\(\)/.test(clientAll) &&
  !/onSuccess: \(res\) => \{\s*if \(res\.ok\) invalidate\(\);\s*\}/.test(clientAll));

/* ---- 4. keyed-create terminal rotation ---- */
const rotationOk = (s) =>
  (s.books.match(/res\.status === "conflict" \|\| res\.status === "deleted"\) \w+KeyRef\.current = newRequestId\(\)/g) ?? []).length === 2 &&
  (s.cards.match(/res\.status === "conflict" \|\| res\.status === "deleted"\) \w+KeyRef\.current = newRequestId\(\)/g) ?? []).length === 2 &&
  (s.snippets.match(/res\.status === "conflict" \|\| res\.status === "deleted"\) \w+KeyRef\.current = newRequestId\(\)/g) ?? []).length === 2 &&
  s.snippets.includes('if (res.status === "deleted") cardKeyRef.current = newRequestId();') &&
  s.reader.includes('if (res.status === "deleted") snippetKeyRef.current = newRequestId();');
check("keyed creates: conflict/deleted rotate to a fresh key (add/log/reuse/card x2/draft; QA+reader on tombstone), input kept in the form",
  rotationOk(SRC));

/* ---- 5. long-task / AI exceptions ---- */
const importOk = (b) =>
  b.includes("◐ {importPhase}") && b.includes("⚠ 导入失败：") &&
  b.includes("✓ {importNote}") && b.includes("导入完成，共") &&
  b.includes("setFailedImport({ file, target });") &&
  b.includes("重试导入（同一个文件，新的一代）") &&
  b.includes("重试不是原样重交旧代") &&
  b.includes("setImportWarning(") && b.includes("⚠ {importWarning}") &&
  // generation semantics untouched: fresh key per attempt, bound writes
  b.includes("const importRequestId = newRequestId();") &&
  (b.match(/importId: importRequestId/g) ?? []).length >= 4 &&
  // a failed failure-record write is not swallowed into a stuck phase
  b.includes("error below is still shown, never swallowed");
check("import (begin/upload/chapters/finish): ◐ phase / ✓ done note for every success / ⚠ failure + same-file new-generation retry; original-file warning kept apart; semantics unchanged",
  importOk(SRC.books));

const qaOk = (s) =>
  s.includes("◐ Muse 正在思考…") && s.includes("已得到回答（问答只在本面板内存里、未落库") &&
  s.includes("⚠ {askError}") && s.includes("没改动时沿用同一问题键，改过就是一个新问题") &&
  s.includes("↻ 重试提问") &&
  // card save: thrown failure retries exact args; conflict keeps choice UI
  s.includes("setCardRetry(vars);") && s.includes("saveCard.mutate(cardRetry)") &&
  s.includes("◐ 正在保存知识卡…") && s.includes("✓ 已保存为知识卡") &&
  s.includes("先取消整理再重新整理这轮（会换一把新保存键）") &&
  s.includes("▲ 原讨论来源已更新");
check("Q&A ask + card save: ◐/✓(未落库明示)/⚠, question-key retry semantics stated, thrown card save retries exact args, conflict/moved-source choice UI intact",
  qaOk(SRC.snippets));

const ocrOk = (s) =>
  s.includes("正在识别截图…（结果只填入文本框，不会自动保存）") &&
  s.includes("识别完成，OCR 结果已填入下方（尚未保存）") &&
  s.includes("重试识别（同一张截图）") &&
  s.includes("文本框里的输入没有改变") &&
  s.includes("retryHandler(ocrOp, (f) => void runOcr(f))");
check("OCR: ◐/✓尚未保存/⚠ + same-file retry, existing input untouched on failure", ocrOk(SRC.snippets));

check("reader dialog focus behavior untouched (L2.2 wiring still present)",
  SRC.reader.includes("focusDialogInitial(container)") &&
  SRC.reader.includes("handleDialogKeyDown(e, container, document.activeElement") &&
  SRC.reader.includes("restoreDialogFocus(trigger") &&
  SRC.reader.includes('role="dialog"') && SRC.reader.includes('aria-modal="true"'));

check("parent list notices survive refetch (books/cards/snippets)",
  [SRC.books, SRC.cards, SRC.snippets].every((s) =>
    s.includes("<MutationStatus notice={listNotice} />") &&
    s.includes('setListNotice({ state: "saved", text })')));

/* ---- 6. executed mutations flip red ---- */
check("mutation: a new unaudited server action flips inventory",
  !inventoryOk(SRC.server + '\n  sneakyWrite: defineAction({\n', clientAll));
check("mutation: a new client api call flips inventory",
  !inventoryOk(SRC.server, clientAll + "\napi.recordKnowledgeCardFromChat({});"));
check("mutation: dropping ⚠ from MutationStatus flips shared contract",
  !sharedOk(SRC.ms.replace("⚠ {shown.text}", "{shown.text}")));
check("mutation: retry offered for terminal rejections (vars always kept) flips shared contract",
  !sharedOk(SRC.ms.replace("setFailedVars(vars === undefined ? null : { vars });", "setFailedVars({ vars });")));
check("mutation: silent session delete (pre-fix) flips its site check",
  !siteOk({ ...SRC, books: SRC.books.replace('sessionDeleteOp.saved("这条阅读记录已删除")', "invalidate()") },
    SITES.find((x) => x[0].startsWith("books deleteReadingSession"))));
check("mutation: reader snippet error hidden again flips its site check",
  !siteOk({ ...SRC, reader: SRC.reader.replace("notice={snippetOp.notice}", "notice={null}") },
    SITES.find((x) => x[0].startsWith("reader createSnippet"))));
check("mutation: import retry dropping the kept file flips import check",
  !importOk(SRC.books.replace("setFailedImport({ file, target });", "")));
check("mutation: QA card thrown failure without exact-args retry flips QA check",
  !qaOk(SRC.snippets.replace("setCardRetry(vars);", "")));
check("mutation: terminal copy losing the next step flips terminal check",
  !terminalOk(SRC.lib.replaceAll("没有原样重试按钮", "请稍后再试")));
check("mutation: keyed create not rotating on tombstone flips rotation check",
  !rotationOk({ ...SRC, reader: SRC.reader.replace('if (res.status === "deleted") snippetKeyRef.current = newRequestId();', "") }));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
