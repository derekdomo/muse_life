// L0.3 + L0.5 validation (muse_life plans.md P0, space-15 slice).
//  L0.3: EVERY action, three identities (owner / signed-in non-owner /
//        anonymous). No viewerless exception exists in this app: the
//        strict ctx.viewer?.isOwner === true gate must precede any DB /
//        seed / inference / blob / fetch / invalidate, and refusal is a
//        stable typed forbidden state with zero personal payload and
//        no echo of caller input.
//  L0.5: no log or error text may carry book/chapter/snippet/card
//        content, a full local path, or upstream raw JSON / exception
//        text. Unexpected exceptions are discarded whole at the handler
//        boundary (one fixed category); a caller-supplied import error
//        is stored only if it is an exact fixed category; the client
//        renders only FixedFailureError categories.
// Real handlers, in-memory DB, synthetic fixtures and stubs only — the
// real app.db is never opened, no real AI/OCR/import is triggered.
// Three mutations are actually executed and must flip the result.
// Run with: bun validate-l0-access-errors.mjs
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}
const SENTINELS = ["SENTINEL-PERSONAL-书摘内容", "/home/sentinel/private/book.epub", '{"raw":"SENTINEL-UPSTREAM-JSON"}'];
const S = SENTINELS.join(" ");
const leaks = (v) => SENTINELS.some((x) => JSON.stringify(v ?? "").includes(x) || String(v ?? "").includes(x));

const serverSrc = readFileSync(new URL("./server/src/actions.ts", import.meta.url), "utf8");
const { Actions, FIXED_FAILURE_MESSAGE } = await import("./server/src/actions.ts");
const schema = await import("./server/src/schema.ts");
const { createClient } = await import("@libsql/client");
const { drizzle } = await import("drizzle-orm/libsql");

const EXPECTED = ["addBook","askSnippetQuestion","beginImport","confirmSnippetDraft","createCard","createSnippet","createSnippetDraft","deleteBook","deleteCard","deleteReadingSession","deleteSnippet","finishImport","getBookLiveVersion","getChapter","getDashboard","getLibrary","logReading","ocrExtract","recordCardReuse","recordKnowledgeCardFromChat","saveImportChapters","savePosition","setCardTags","setSnippetInternalized","setSnippetTags","suggestSnippetMeta","updateBook","updateCard","updateSnippetReflection","uploadImportFile"];
check("inventory: exactly the 30 expected actions", JSON.stringify(Object.keys(Actions).sort()) === JSON.stringify([...EXPECTED].sort()), Object.keys(Actions).sort().join(","));
check("v26: every action has a description", Object.values(Actions).every((a) => typeof a.description === "string" && a.description.length > 0));

/* source wiring: gate first in every handler; zero logging/raw echo */
function slice(name) {
  const start = serverSrc.indexOf(`  ${name}: defineAction({`);
  const rest = serverSrc.slice(start + 1);
  const next = rest.search(/\n  \w+: defineAction\(\{/);
  return next < 0 ? serverSrc.slice(start) : serverSrc.slice(start, start + 1 + next);
}
for (const name of EXPECTED) {
  const h = slice(name).slice(slice(name).indexOf("handler("));
  const gate = h.indexOf("if (!isOwner(ctx))");
  const touches = ["ctx.db", "ctx.inference", "ctx.blobs", "ctx.invalidateQueries", "ensureSeeded", "ctx.agent", "ctx.tool", "fetch("]
    .map((t) => h.indexOf(t)).filter((i) => i >= 0);
  check(`source ${name}: strict gate before DB/seed/inference/blob/fetch/invalidate`, gate >= 0 && touches.every((i) => gate < i));
}
check("source: isOwner is exactly ctx.viewer?.isOwner === true", serverSrc.includes("return ctx.viewer?.isOwner === true;"));
check("source: handler boundary discards exception whole (fixed category only)",
  serverSrc.includes("} catch {\n        throw new Error(FIXED_FAILURE_MESSAGE);"));
const clientFiles = readdirSync(new URL("./client/src/", import.meta.url)).filter((f) => /\.tsx?$/.test(f));
const allSrc = [["server/src/actions.ts", serverSrc], ...clientFiles.map((f) => [`client/src/${f}`, readFileSync(new URL(`./client/src/${f}`, import.meta.url), "utf8")])];
check("source scan: zero console/logging calls in server+client", allSrc.every(([, s]) => !/console\.|logger\.|process\.std(out|err)\.write/.test(s)));
check("source scan: no raw error .message outside fixedFailureText",
  allSrc.every(([f, s]) => f === "client/src/lib.ts" ? (s.match(/\.message/g) ?? []).length === 1 && s.includes("error instanceof FixedFailureError ? error.message") : !/\b(e|err|error)\.message\b/.test(s)));
check("source scan: no String(err)/JSON.stringify(err) echo", allSrc.every(([, s]) => !/(String|JSON\.stringify)\((e|err|error)\)/.test(s)));

/* in-memory DB + synthetic ctx */
const client = createClient({ url: ":memory:" });
const migDir = new URL("./drizzle/", import.meta.url);
for (const f of readdirSync(migDir).filter((x) => x.endsWith(".sql")).sort())
  for (const stmt of readFileSync(new URL(f, migDir), "utf8").split("--> statement-breakpoint"))
    if (stmt.trim()) await client.execute(stmt.trim());
const db = drizzle(client, { schema });
const blobStore = new Map();
let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error(S); };

function makeCtx(viewer, opts = {}) {
  const state = { db: 0, inference: 0, blobs: 0, invalidate: 0, agent: 0, tool: 0 };
  const boom = () => { throw new Error(S); };
  const ctx = {
    slug: "space-15-validate", invocationId: "l0", spaceDir: "", viewer,
    db: () => { state.db++; if (opts.throwAll) boom(); return db; },
    blobs: {
      put: async (k, b) => { state.blobs++; if (opts.throwAll) boom(); blobStore.set(k, Buffer.from(b).toString("base64")); },
      getUrl: async () => { state.blobs++; return ""; },
      head: async (k) => { state.blobs++; return blobStore.has(k) ? { contentType: "application/epub+zip" } : null; },
      delete: async (k) => { state.blobs++; blobStore.delete(k); },
    },
    inference: { complete: async () => { state.inference++; if (opts.throwAll) boom();
      return { answer: "合成回答", suggestedCore: "合成核心", tags: ["合成标签"], thinkPrompt: "合成提示？", text: "合成转录" }; } },
    agent: { spawnTask: async () => { state.agent++; boom(); } },
    tool: new Proxy({}, { get: () => async () => { state.tool++; boom(); } }),
    invalidateQueries: () => { state.invalidate++; },
    executePrivileged: async () => boom(),
  };
  return { ctx, state };
}
const OWNER = { id: "o", isOwner: true }, NON = { id: "n", isOwner: false };
async function call(acts, name, ctx, args) {
  const a = acts[name]; const res = await a.handler(ctx, a.request.parse(args)); a.response.parse(res); return res;
}
const { ctx: own } = makeCtx(OWNER);
const c = (n, a) => call(Actions, n, own, a);

/* owner: walk every action's post-guard path on synthetic data */
const done = {};
done.getLibrary = await c("getLibrary", {});
done.getDashboard = await c("getDashboard", {});
const book = await c("addBook", { requestId: "l0-book", title: "合成书", source: "owner", status: "reading" }); done.addBook = book;
done.updateBook = await c("updateBook", { id: book.id, version: 1, note: "合成注" });
const sess = await c("logReading", { requestId: "l0-sess", bookId: book.id, minutes: 10 }); done.logReading = sess;
const begun = await c("beginImport", { requestId: "l0-gen", title: "合成导入书", versionLabel: "synthetic.epub" }); done.beginImport = begun;
done.uploadImportFile = await c("uploadImportFile", { bookId: begun.id, importId: "l0-gen", dataBase64: Buffer.from("synthetic-epub").toString("base64") });
done.saveImportChapters = await c("saveImportChapters", { bookId: begun.id, importId: "l0-gen", chapters: [{ idx: 0, title: "合成章", html: "<p>合成正文</p>" }] });
done.finishImport = await c("finishImport", { bookId: begun.id, importId: "l0-gen", ok: true, chapterCount: 1 });
done.getChapter = await c("getChapter", { bookId: begun.id, idx: 0 });
done.getBookLiveVersion = await c("getBookLiveVersion", { bookId: begun.id });
done.savePosition = await c("savePosition", { bookId: begun.id, chapterIdx: 0, charOffset: 3, liveVersion: "l0-gen" });
const snip = await c("createSnippet", { requestId: "l0-snip", bookId: begun.id, text: "合成原文", chapterIdx: 0, chapterLabel: "合成章", liveVersion: "l0-gen" }); done.createSnippet = snip;
const draft = await c("createSnippetDraft", { requestId: "l0-draft", source: "paste", text: "合成草稿", bookTitle: "合成书" }); done.createSnippetDraft = draft;
done.confirmSnippetDraft = await c("confirmSnippetDraft", { id: draft.id, version: 1, text: "合成草稿", bookTitle: "合成书" });
done.updateSnippetReflection = await c("updateSnippetReflection", { id: snip.id, version: 1, reflection: "合成感悟" });
done.setSnippetInternalized = await c("setSnippetInternalized", { id: snip.id, internalized: true });
done.setSnippetTags = await c("setSnippetTags", { id: snip.id, tags: ["合成"] });
done.suggestSnippetMeta = await c("suggestSnippetMeta", { id: snip.id });
done.askSnippetQuestion = await c("askSnippetQuestion", { snippetId: snip.id, question: "合成问题？", questionRequestId: "l0-q" });
done.ocrExtract = await c("ocrExtract", { dataBase64: "aGVsbG8=", mimeType: "image/png" });
const card = await c("createCard", { requestId: "l0-card", core: "合成核心", snippetId: snip.id }); done.createCard = card;
const chatCard = await c("recordKnowledgeCardFromChat", { requestId: "l0-chat", core: "合成聊天卡", snippetText: "合成", bookTitle: "合成书" }); done.recordKnowledgeCardFromChat = chatCard;
done.updateCard = await c("updateCard", { id: card.id, version: 1, annotation: "合成批注" });
done.setCardTags = await c("setCardTags", { id: card.id, tags: ["合成"] });
done.recordCardReuse = await c("recordCardReuse", { requestId: "l0-reuse", cardId: card.id, scene: "合成场景", outcome: "合成结果" });
done.deleteReadingSession = await c("deleteReadingSession", { id: sess.id });
done.deleteSnippet = await c("deleteSnippet", { id: draft.id });
done.deleteCard = await c("deleteCard", { id: chatCard.id });
const extra = await c("addBook", { requestId: "l0-extra", title: "合成待删", source: "owner" });
done.deleteBook = await c("deleteBook", { id: extra.id });
for (const n of EXPECTED)
  check(`owner ${n}: post-guard path ok, not forbidden`, done[n] != null && done[n].forbidden === false && done[n].ok !== false, JSON.stringify(done[n]).slice(0, 90));

/* forbidden matrix: sentinel-laden valid args, both non-owner identities */
const ARGS = {
  getDashboard: {}, getLibrary: {},
  addBook: { requestId: "x1", title: S, source: "owner" },
  updateBook: { id: book.id, version: 1, title: S },
  deleteBook: { id: book.id },
  logReading: { requestId: "x2", bookId: book.id, note: S },
  deleteReadingSession: { id: 1 },
  beginImport: { requestId: "x3", title: S, versionLabel: S.slice(0, 190) },
  uploadImportFile: { bookId: begun.id, importId: "l0-gen", dataBase64: Buffer.from(S).toString("base64") },
  saveImportChapters: { bookId: begun.id, importId: "l0-gen", chapters: [{ idx: 0, title: S, html: S }] },
  finishImport: { bookId: begun.id, importId: "l0-gen", ok: false, error: S },
  getChapter: { bookId: begun.id, idx: 0 }, getBookLiveVersion: { bookId: begun.id },
  savePosition: { bookId: begun.id, chapterIdx: 0, charOffset: 9, liveVersion: "l0-gen" },
  createSnippet: { requestId: "x4", bookId: begun.id, text: S },
  createSnippetDraft: { requestId: "x5", source: "paste", text: S },
  confirmSnippetDraft: { id: snip.id, version: 1, text: S, bookTitle: S },
  updateSnippetReflection: { id: snip.id, version: 1, reflection: S },
  setSnippetInternalized: { id: snip.id, internalized: false },
  deleteSnippet: { id: snip.id }, setSnippetTags: { id: snip.id, tags: ["SENTINEL-PERSONAL-书摘内容"] },
  suggestSnippetMeta: { id: snip.id },
  askSnippetQuestion: { snippetId: snip.id, question: S, questionRequestId: "x-q" },
  ocrExtract: { dataBase64: Buffer.from(S).toString("base64"), mimeType: "image/png" },
  createCard: { requestId: "x6", core: S },
  recordKnowledgeCardFromChat: { requestId: "x7", core: S, snippetText: S },
  updateCard: { id: card.id, version: 1, core: S }, deleteCard: { id: card.id },
  setCardTags: { id: card.id, tags: ["SENTINEL-PERSONAL-书摘内容"] },
  recordCardReuse: { requestId: "x8", cardId: card.id, scene: S, outcome: S },
};
async function snapshot() {
  const tables = ["books","book_chapters","import_staged_chapters","reading_sessions","snippets","snippet_tags","knowledge_cards","card_tags","card_reuses","request_keys"];
  const out = {};
  for (const t of tables) out[t] = (await client.execute(`SELECT * FROM ${t}`)).rows;
  return JSON.stringify({ out, blobs: [...blobStore.entries()].sort() });
}
const before = await snapshot(); const fetchBefore = fetchCalls;
for (const n of EXPECTED) {
  const results = [];
  for (const viewer of [NON, undefined]) {
    const { ctx, state } = makeCtx(viewer);
    const res = await call(Actions, n, ctx, ARGS[n]);
    results.push(res);
    check(`forbidden ${n} (${viewer ? "non-owner" : "anon"}): typed forbidden, zero DB/inference/blob/agent/tool/invalidate, no sentinel/payload echo`,
      res.forbidden === true && Object.values(state).every((v) => v === 0) && !leaks(res) && !JSON.stringify(res).includes("合成"),
      JSON.stringify(state));
  }
  check(`forbidden ${n}: stable identical state for both identities`, JSON.stringify(results[0]) === JSON.stringify(results[1]));
}
check("forbidden matrix: existing rows+blobs byte-identical, zero fetch", (await snapshot()) === before && fetchCalls === fetchBefore);

/* L0.5: sentinel-throwing DB/upstream stubs -> fixed category only */
for (const n of EXPECTED) {
  const { ctx } = makeCtx(OWNER, { throwAll: true });
  let msg = null;
  try { await call(Actions, n, ctx, ARGS[n]); } catch (e) { msg = e instanceof Error ? e.message : String(e); }
  check(`error ${n}: unexpected sentinel exception -> fixed category only`, msg === FIXED_FAILURE_MESSAGE && !leaks(msg), String(msg));
}
/* caller import error: sentinel never stored; fixed category kept */
{
  const b2 = await c("beginImport", { requestId: "l0-gen2", title: "合成失败书" });
  await c("finishImport", { bookId: b2.id, importId: "l0-gen2", ok: false, error: S });
  const b3 = await c("beginImport", { requestId: "l0-gen3", title: "合成失败书二" });
  await c("finishImport", { bookId: b3.id, importId: "l0-gen3", ok: false, error: "EPUB 里没有解析到任何正文章节" });
  const lib = await c("getLibrary", {});
  check("import error: sentinel collapsed to 导入失败, fixed category preserved",
    lib.books.find((b) => b.id === b2.id)?.importError === "导入失败" &&
    lib.books.find((b) => b.id === b3.id)?.importError === "EPUB 里没有解析到任何正文章节" && !leaks(lib.books));
}

/* mutations actually executed: each must flip a check above */
const tmp = new URL("./.validate-l0-tmp/", import.meta.url);
rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp);
cpSync(new URL("./server/src/schema.ts", import.meta.url), new URL("schema.ts", tmp));
async function mutant(name, mutate) {
  const src = mutate(serverSrc);
  if (src === serverSrc) throw new Error(`mutation ${name} did not apply`);
  writeFileSync(new URL(`${name}.ts`, tmp), src);
  return (await import(new URL(`${name}.ts`, tmp).href)).Actions;
}
{
  // 1. drop getLibrary's gate -> non-owner reads payload
  const m = await mutant("m1", (s) => s.replace("if (!isOwner(ctx)) return forbiddenLibrary();", ""));
  const { ctx, state } = makeCtx(NON);
  const res = await call(m, "getLibrary", ctx, {});
  check("mutation 1 (gate removed) flips: non-owner NOT forbidden + DB touched", res.forbidden === false && state.db > 0);
  // 2. boundary rethrows original -> sentinel leaks
  const m2 = await mutant("m2", (s) => s.replace("} catch {\n        throw new Error(FIXED_FAILURE_MESSAGE);", "} catch (e) {\n        throw e;"));
  const { ctx: c2 } = makeCtx(OWNER, { throwAll: true });
  let msg = ""; try { await call(m2, "getLibrary", c2, {}); } catch (e) { msg = String(e?.message ?? e); }
  check("mutation 2 (raw exception echoed) flips: sentinel present", leaks(msg));
  // 3. DB touch moved before the gate -> forbidden but dbCalls > 0
  const m3 = await mutant("m3", (s) => s.replace("if (!isOwner(ctx)) return forbiddenLibrary();", "ctx.db(); if (!isOwner(ctx)) return forbiddenLibrary();"));
  const { ctx: c3, state: s3 } = makeCtx(undefined);
  const r3 = await call(m3, "getLibrary", c3, {});
  check("mutation 3 (DB before gate) flips: zero-DB assertion fails", r3.forbidden === true && s3.db > 0);
  // 4. import error stored verbatim -> sentinel in library
  const m4 = await mutant("m4", (s) => s.replaceAll("fixedImportError(args.error)", '(args.error || "导入失败")'));
  const b = await c("beginImport", { requestId: "l0-gen4", title: "合成变异书" });
  await call(m4, "finishImport", own, { bookId: b.id, importId: "l0-gen4", ok: false, error: S });
  const lib = await c("getLibrary", {});
  check("mutation 4 (verbatim import error) flips: sentinel stored", leaks(lib.books.find((x) => x.id === b.id)?.importError));
}
rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
