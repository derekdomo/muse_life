// L2.2 validation (muse_life plans.md, space-15 slice, 2026-12-10):
// 「重要状态不只靠颜色表达；键盘焦点可见，dialog 打开后聚焦并限制在
// dialog 内，关闭后回到触发按钮。」
//
// Audit scope (all client views): App / Home / Books / Reader /
// Snippets / Cards / Tags. Interactive JSX sites at audit time:
// 100 <button>, 25 <input> (2 hidden file inputs, opened by visible
// buttons), 9 <select>, 12 <textarea>, 0 <a> (EPUB hrefs are
// stripped at import), 0 <details>/<summary>, 0 custom role
// controls. Overlays: the full-screen Reader is the ONE true modal
// dialog. Not dialogs (normal page flow, deliberately not trapped):
// reader TOC list, reader selection bar + status toast, Q&A panel,
// and every expand/collapse form.
//
// Layers: (1) source properties, each as a function of the source
// text so mutation controls can re-run them on mutated copies;
// (2) behavior of the REAL client/src/dialogFocus.ts functions
// against a fake DOM; (3) executed mutations that must flip.
// No real data, no server, no mutations of user rows.
// Run with: bun validate-l2-accessibility.mjs
import { readFileSync } from "node:fs";

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const SRC = {
  theme: read("./client/src/theme.css"),
  app: read("./client/src/App.tsx"),
  home: read("./client/src/Home.tsx"),
  books: read("./client/src/Books.tsx"),
  reader: read("./client/src/Reader.tsx"),
  snippets: read("./client/src/Snippets.tsx"),
  cards: read("./client/src/Cards.tsx"),
  tags: read("./client/src/Tags.tsx"),
  lib: read("./client/src/lib.ts"),
  mutationStatus: read("./client/src/MutationStatus.tsx"),
  // L2.4: shared read-state component (2 button sites; App/Home
  // dropped 2 inline buttons into it, total stays 103).
  readStates: read("./client/src/ReadStates.tsx"),
};
const allTsx = [SRC.app, SRC.home, SRC.books, SRC.reader, SRC.snippets, SRC.cards, SRC.tags, SRC.mutationStatus, SRC.readStates].join("\n");

/* ---- inventory ---- */
const count = (re) => (allTsx.match(re) ?? []).length;
check("inventory: interactive JSX sites (103 button / 25 input / 9 select / 12 textarea / 0 a / 0 summary)",
  count(/<button[\s>]/g) === 103 && count(/<input[\s>]/g) === 25 &&
  count(/<select[\s>]/g) === 9 && count(/<textarea[\s>]/g) === 12 &&
  count(/<a[\s>]/g) === 0 && count(/<summary[\s>]/g) === 0,
  `${count(/<button[\s>]/g)}/${count(/<input[\s>]/g)}/${count(/<select[\s>]/g)}/${count(/<textarea[\s>]/g)}`);

/* ---- 1. visible keyboard focus ---- */
const focusRuleOk = (css) => {
  const m = css.match(/([^{}]*:focus-visible[^{}]*)\{([^{}]*)\}/);
  if (!m) return false;
  const [, selectors, body] = m;
  return ["button", "a[href]", "input", "select", "textarea", "summary", "[tabindex]"]
    .every((s) => selectors.includes(s)) &&
    /outline:\s*3px solid var\(--accent\)/.test(body) &&
    /outline-offset:\s*2px/.test(body);
};
check("focus: theme.css :focus-visible ring covers button/a/input/select/textarea/summary/[tabindex], 3px solid + offset",
  focusRuleOk(SRC.theme));
const noOutlineDefeat = (s) => !/outline-none|outline:\s*none|outline:\s*0/.test(s);
check("focus: nothing defeats the ring (no outline-none / outline:none anywhere in client)",
  noOutlineDefeat(allTsx + SRC.theme));
check("focus: no overflow-hidden container can clip the ring; the one scrolling list (TOC) pads rows px-4 > 2px offset",
  !allTsx.includes("overflow-hidden") &&
  SRC.reader.includes('className="max-h-64 overflow-y-auto') &&
  SRC.reader.includes('className="mx-auto max-w-2xl px-4 py-2"'));
check("focus: hidden file inputs are display:none (not tab stops) and opened by visible buttons",
  (allTsx.match(/type="file"/g) ?? []).length === 2 &&
  SRC.books.includes('className="hidden"') && SRC.snippets.includes("hidden"));

/* ---- 2. status never by color alone ---- */
const cues = {
  "tab selected: ● + semibold + aria-current": (s) =>
    s.app.includes('tab === t.id ? "● "') && s.app.includes("font-semibold") && s.app.includes("aria-current"),
  "TOC current chapter: ●/○ + semibold + aria-current": (s) =>
    s.reader.includes('t.idx === chapterIdx ? "● " : "○ "') && s.reader.includes("aria-current"),
  "book status labels carry ○/●/✓": (s) =>
    s.lib.includes('"○ 想读"') && s.lib.includes('"● 在读"') && s.lib.includes('"✓ 读完"'),
  "import failed carries ▲ (ready already ✓)": (s) =>
    s.lib.includes('"▲ 导入失败"') && s.lib.includes('"✓ 可读"'),
  "book import/error lines carry ▲/⚠, success note ✓ (L2.3: mutation errors via shared MutationStatus ⚠)": (s) =>
    s.books.includes("▲ 失败原因") && s.books.includes("⚠ 导入失败：") &&
    s.books.includes("notice={saveOp.notice}") && s.books.includes("notice={addOp.notice}") &&
    s.mutationStatus.includes("⚠ {shown.text}") && s.books.includes("✓ {importNote}"),
  "reader stale + switch-failed banners carry ▲ (not border color alone)": (s) =>
    s.reader.includes("▲ 书籍已有新版本") && s.reader.includes("▲ 新版本切换失败"),
  "highlighted card is labeled ◎ 已定位到这张卡 (not ring color alone)": (s) =>
    s.cards.includes("◎ 已定位到这张卡"),
  "highlighted snippet is labeled ◎ 已定位到这条片段": (s) =>
    s.snippets.includes("◎ 已定位到这条片段"),
  "Q&A source toggle shows ●/○ + border-2 + underline + semibold (was: aria-pressed only, zero visual difference)": (s) =>
    (s.snippets.match(/border-2 border-\[var\(--text\)\] font-semibold underline/g) ?? []).length === 2 &&
    s.snippets.includes('sourceCompare === "pinned" ? "● " : "○ "') &&
    s.snippets.includes('sourceCompare === "current" ? "● " : "○ "'),
  "draft: dashed border-2 + 待确认 text; its error carries ⚠ via MutationStatus (L2.3)": (s) =>
    s.snippets.includes("border-2 border-dashed") && s.snippets.includes("待确认草稿") &&
    s.snippets.includes("notice={confirmOp.notice}") && s.mutationStatus.includes("⚠ {shown.text}"),
  "suggested tags: dashed + （建议）text": (s) =>
    s.home.includes("border-dashed") && s.home.includes("（建议）"),
  "internalized: ✓/○ text + aria-pressed": (s) =>
    s.snippets.includes("✓ 已内化") && s.snippets.includes("○ 未内化"),
  "reuse: ↻ + real counts; just-registered row labeled in text": (s) =>
    s.cards.includes("↻ 已复用") && s.cards.includes("刚登记的这一笔"),
  "expand/collapse: ▲/▼ text + aria-expanded": (s) =>
    s.tags.includes("▲ 收起") && s.tags.includes("▼ 展开") && s.cards.includes("aria-expanded"),
  "disabled: not-allowed cursor rule + pending labels change text （保存中… etc.)": (s) =>
    /button:disabled[^{}]*\{[^{}]*cursor: not-allowed/.test(s.theme) &&
    s.books.includes("保存中…") && s.reader.includes("保存中…"),
  "Q&A receipts: ✓ success / ▲ failure text, not ok/accent2 color alone": (s) =>
    s.snippets.includes("✓ 已保存为知识卡") && s.snippets.includes("▲ 原讨论来源已更新"),
};
for (const [name, fn] of Object.entries(cues)) check(`non-color: ${name}`, fn(SRC));

/* ---- 3. dialog wiring ---- */
const dialogWiringOk = (r) =>
  r.includes('role="dialog"') && r.includes('aria-modal="true"') &&
  r.includes("focusDialogInitial(container)") &&
  r.includes("handleDialogKeyDown(e, container, document.activeElement") &&
  r.includes("restoreDialogFocus(trigger") &&
  r.includes('nav [aria-current="page"]') &&
  r.includes('document.addEventListener("keydown", onKeyDown, true)') &&
  r.includes('document.removeEventListener("keydown", onKeyDown, true)');
check("dialog: Reader is role=dialog aria-modal, focuses on open, traps keys, restores trigger (nav-tab fallback), listener cleaned up",
  dialogWiringOk(SRC.reader));
check("dialog: exactly one modal in the app; inline panels were not turned into dialogs",
  (allTsx.match(/aria-modal/g) ?? []).length === 1);

/* ---- behavior: the REAL dialogFocus functions ---- */
const { visibleFocusableControls, focusDialogInitial, handleDialogKeyDown, restoreDialogFocus } =
  await import("./client/src/dialogFocus.ts");

let focused = null;
const el = (name, opts = {}) => ({
  name, hidden: !!opts.hidden, disabled: !!opts.disabled,
  isConnected: opts.isConnected !== false,
  getAttribute: (a) => (a === "aria-hidden" && opts.ariaHidden ? "true" : null),
  getClientRects: () => (opts.invisible ? [] : [{}]),
  focus() { focused = this; },
});
// Fake container: querySelectorAll returns the CURRENT list, so a
// changed list proves the trap re-queries instead of caching.
function container(list) {
  const c = el("container");
  c.list = list;
  c.querySelectorAll = () => c.list;
  return c;
}
const ev = (key, shiftKey = false) => ({ key, shiftKey, prevented: false, preventDefault() { this.prevented = true; } });

{
  const [a, b, c] = [el("a"), el("b"), el("c")];
  const box = container([a, el("hid", { hidden: true }), el("inv", { invisible: true }),
    el("ah", { ariaHidden: true }), b, c]);
  check("behavior: visibleFocusableControls drops hidden/invisible/aria-hidden",
    visibleFocusableControls(box).map((x) => x.name).join() === "a,b,c");
  focusDialogInitial(box);
  check("behavior: open focuses first visible control", focused === a);
  let e = ev("Tab");
  check("behavior: Tab mid-list left to browser", handleDialogKeyDown(e, box, b, () => {}) === false && !e.prevented);
  e = ev("Tab");
  check("behavior: Tab on last wraps to first", handleDialogKeyDown(e, box, c, () => {}) && e.prevented && focused === a);
  e = ev("Tab", true);
  check("behavior: Shift+Tab on first wraps to last", handleDialogKeyDown(e, box, a, () => {}) && focused === c);
  e = ev("Tab");
  check("behavior: focus outside the list is pulled back to first",
    handleDialogKeyDown(e, box, el("outside"), () => {}) && focused === a);
  // Dynamic content: a new control appears (selection bar) — the
  // next Tab must see it without any re-registration.
  const d = el("d"); box.list = [a, b, c, d];
  e = ev("Tab");
  check("behavior: re-queries per Tab (new last control honored; c no longer wraps)",
    handleDialogKeyDown(e, box, c, () => {}) === false);
  e = ev("Tab");
  check("behavior: Tab on the new last wraps to first", handleDialogKeyDown(e, box, d, () => {}) && focused === a);
  let closed = 0;
  e = ev("Escape");
  check("behavior: Escape closes once, prevented", handleDialogKeyDown(e, box, a, () => closed++) && closed === 1 && e.prevented);
  check("behavior: other keys untouched", handleDialogKeyDown(ev("Enter"), box, a, () => closed++) === false && closed === 1);
}
{
  const box = container([]);
  focusDialogInitial(box);
  check("behavior: empty dialog focuses the container itself", focused === box);
  const e = ev("Tab");
  check("behavior: Tab with no controls stays on container", handleDialogKeyDown(e, box, box, () => {}) && e.prevented && focused === box);
}
{
  const trigger = el("trigger"), tab = el("navtab");
  restoreDialogFocus(trigger, () => tab);
  check("behavior: close returns focus to the trigger", focused === trigger);
  restoreDialogFocus(el("gone", { isConnected: false }), () => tab);
  check("behavior: vanished trigger falls back safely", focused === tab);
  restoreDialogFocus(el("dis", { disabled: true }), () => tab);
  check("behavior: disabled trigger falls back safely", focused === tab);
  restoreDialogFocus(null, () => tab);
  check("behavior: no trigger (mouse click without focus) falls back", focused === tab);
}

/* ---- executed mutations: each must flip its check ---- */
check("mutation: removing the :focus-visible rule flips focus check",
  !focusRuleOk(SRC.theme.replace(/button:focus-visible[\s\S]*?outline-offset: 2px;\n\}/, "")));
check("mutation: adding outline-none flips no-defeat check",
  !noOutlineDefeat(allTsx + ' className="outline-none"'));
check("mutation: dropping the ◎ card label flips its cue check",
  !cues["highlighted card is labeled ◎ 已定位到这张卡 (not ring color alone)"]({ ...SRC, cards: SRC.cards.replace("◎ 已定位到这张卡", "") }));
check("mutation: dropping ▲ from import-failed flips its cue check",
  !cues["import failed carries ▲ (ready already ✓)"]({ ...SRC, lib: SRC.lib.replace("▲ 导入失败", "导入失败") }));
check("mutation: removing focus restore flips dialog wiring check",
  !dialogWiringOk(SRC.reader.replace("restoreDialogFocus(trigger", "void (trigger")));
{
  // Behavioral mutation: a trap that never wraps must fail the wrap fixture.
  const [a, b] = [el("a"), el("b")];
  const box = container([a, b]);
  const brokenTrap = () => false; // pre-L2.2: no handler at all
  focused = b;
  check("mutation: no trap (pre-fix) fails the Tab-wrap fixture",
    !(brokenTrap(ev("Tab"), box, b) && focused === a) &&
    handleDialogKeyDown(ev("Tab"), box, b, () => {}) && focused === a);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
