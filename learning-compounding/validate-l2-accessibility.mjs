// L2.2 validation — accessibility of 学习复利's client:
//   「重要状态不只靠颜色表达；键盘焦点可见，dialog 打开后聚焦并限制在
//     dialog 内，关闭后回到触发按钮。」
//
// Static source analysis of client/src/App.tsx + client/src/theme.css
// (no database, no mutation, no personal data — the real app.db is
// never opened):
//   1. Interactive inventory: every interactive element in the client
//      is a native button/input/select or details/summary (the L2.1
//      provenance notes, 2026-12-10; no links, no textarea, no
//      custom clickable/focusable controls), and
//      the global :focus-visible ring covers all of those plus the
//      element kinds that could appear later (a/textarea/summary/
//      [tabindex]/[role=button]/[role=tab]).
//   2. The ring is a real outline (2px solid, offset), specific enough
//      (element + :focus-visible = 0,1,1, unlayered) to override the
//      Tailwind outline-none utility on inputs/selects, whose old
//      focus cue was border color alone. Segmented controls that clip
//      their children get an inset ring so it cannot be cut off.
//   3. Important states carry a non-color cue: selected tab / pressed
//      segmented buttons (underline + weight + aria), conversion
//      badges (✓/◐/○ + text), alerts (⚠ + text), charts (solid vs
//      dashed + a written key on both the main chart and the skill
//      sparkline), today-logged (✓/○ + text), expansion (▸/▾ +
//      aria-expanded), uncomputable rate (「无法计算」text).
//   4. Dialog conclusion: this client has NO dialog/modal/drawer layer
//      (confirms and forms are inline), so there is no focus trap to
//      wire. The check fails loudly if one ever appears without the
//      L2.2 wiring being revisited.
//   5. Mutation controls: each key style/cue above is broken in a copy
//      of the source and the matching check must flip to FAIL.
//
// Run with: bun validate-l2-accessibility.mjs
import { readFileSync } from "node:fs";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const app = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./client/src/theme.css", import.meta.url), "utf8");

// --- the checks, as a pure function of (app, css) so mutations can
// --- rerun exactly the same assertions on broken copies.
function runChecks(appSrc, cssSrc) {
  const out = {};
  const count = (s, needle) => s.split(needle).length - 1;

  // CSS rules: selector-list { body } pairs (comments stripped).
  const bare = cssSrc.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(",").map((s) => s.trim()).filter(Boolean),
    body: m[2],
  }));
  const focusRule = rules.find((r) => r.selectors.includes("a:focus-visible"));
  const groupRule = rules.find((r) =>
    r.selectors.includes('[role="group"] > button:focus-visible'));

  // 1. Focus ring coverage + strength
  const NEEDED = [
    "a:focus-visible", "button:focus-visible", "input:focus-visible",
    "select:focus-visible", "textarea:focus-visible", "summary:focus-visible",
    '[tabindex]:not([tabindex="-1"]):focus-visible',
    '[role="button"]:focus-visible', '[role="tab"]:focus-visible',
  ];
  out["focus: global :focus-visible rule covers every interactive kind"] =
    !!focusRule && NEEDED.every((s) => focusRule.selectors.includes(s));
  out["focus: ring is a real 2px solid outline with an offset gap"] =
    !!focusRule &&
    /outline:\s*2px\s+solid\s+var\(--accent\)/.test(focusRule.body) &&
    /outline-offset:\s*2px/.test(focusRule.body);
  out["focus: no stylesheet rule kills the outline"] =
    !/outline:\s*(none|0)\b/.test(bare) && !/outline-style:\s*none/.test(bare);
  out["focus: clipped segmented controls get an inset ring"] =
    !!groupRule && /outline-offset:\s*-3px/.test(groupRule.body) &&
    // the two segmented groups really do clip, so the rule is load-bearing
    count(appSrc, 'role="group"') === 2 &&
    count(appSrc, "flex overflow-hidden rounded-lg") === 2;
  // Inputs/selects keep outline-none at rest; the element+:focus-visible
  // selectors above (0,1,1, unlayered) outrank that single utility class.
  out["focus: outline-none inputs are covered by input/select :focus-visible"] =
    count(appSrc, "outline-none") > 0 && !!focusRule &&
    focusRule.selectors.includes("input:focus-visible") &&
    focusRule.selectors.includes("select:focus-visible");

  // 2. Interactive inventory — native controls only
  out["inventory: native buttons/inputs/selects present"] =
    count(appSrc, "<button") >= 20 && count(appSrc, "<input") >= 8 &&
    count(appSrc, "<select") >= 5;
  // L2.1 (2026-12-10) added native details/summary provenance notes;
  // summary is in the global :focus-visible rule above, so the ring
  // covers them. Links/textarea still do not exist.
  out["inventory: no links or textarea; details/summary are native"] =
    !/<a[\s>]/.test(appSrc) && !appSrc.includes("<textarea") &&
    appSrc.includes("<details") && appSrc.includes("<summary") &&
    !!focusRule && focusRule.selectors.includes("summary:focus-visible");
  out["inventory: no custom clickable/focusable controls"] =
    !appSrc.includes("tabIndex") && !appSrc.includes('role="button"') &&
    !/<(div|span|li|p|section|article)\b[^>]*onClick/.test(appSrc) &&
    !appSrc.includes("onKeyDown");

  // 3. Non-color state cues
  out["state: all 3 selected/pressed styles carry underline + weight"] =
    count(appSrc, "font-semibold text-[var(--text)] underline decoration-2 underline-offset-4") === 2 &&
    count(appSrc, "font-semibold underline decoration-2 underline-offset-4") === 1;
  out["state: selection is also in the accessibility tree"] =
    appSrc.includes("aria-selected={tab === t.key}") &&
    count(appSrc, "aria-pressed={") === 2;
  out["state: conversion badges are symbol + text (✓/◐/○)"] =
    appSrc.includes("✓ 已转化") && appSrc.includes("◐ 尝试中") &&
    appSrc.includes("○ 待转化");
  // L2.3 (2026-12-10): the four hand-rolled alerts became the one
  // shared MutationStatus alert every write renders through.
  const alertLines = appSrc.split("\n").filter((l) => l.includes('role="alert"'));
  out["state: every alert carries ⚠, not orange alone"] =
    alertLines.length === 1 && alertLines.every((l) => l.includes("⚠")) &&
    count(appSrc, "<MutationStatus") >= 8 &&
    appSrc.includes("⚠ 加载失败。");
  out["state: both charts separate series by dash, with a written key"] =
    count(appSrc, "strokeDasharray=") === 2 &&
    appSrc.includes("累计输入（实线）") && appSrc.includes("累计转化（虚线）") &&
    appSrc.includes("实线输入 · 虚线转化") &&
    appSrc.includes("border-dashed") && appSrc.includes("border-solid");
  out["state: today-logged and attempt states are symbol + text"] =
    appSrc.includes("✓ 今天已记录") && appSrc.includes("○ 今天还没记") &&
    appSrc.includes("◐ 已开始尝试") && appSrc.includes("✓ {doneText}");
  out["state: expansion is ▸/▾ + aria-expanded"] =
    appSrc.includes("▸ 展开详情") && appSrc.includes("▾ 收起") &&
    count(appSrc, "aria-expanded") >= 4;
  out["state: missing/uncomputable values are words, not color"] =
    appSrc.includes('"无法计算"') && appSrc.includes("时长未知") &&
    appSrc.includes("来源不明") && appSrc.includes("还没有输入记录");
  out["state: destructive confirm is labelled in words"] =
    appSrc.includes("确认删除这条") && appSrc.includes("确认删除") &&
    appSrc.includes("不删");

  // 4. Dialog conclusion: none exists (inline confirms/forms only).
  // If a modal layer ever appears this fails, forcing the L2.2 focus
  // trap / restore wiring to be built and asserted here.
  out["dialog: no dialog/modal/drawer/backdrop layer exists"] =
    !/<dialog\b/.test(appSrc) && !appSrc.includes('role="dialog"') &&
    !appSrc.includes("aria-modal") && !/\bmodal\b/i.test(appSrc) &&
    !/\bdrawer\b/i.test(appSrc) && !/\bbackdrop\b/i.test(appSrc) &&
    !appSrc.includes("fixed inset") && !appSrc.includes("showModal");

  return out;
}

const results = runChecks(app, css);
for (const [name, ok] of Object.entries(results)) check(name, ok);

// --- 5. Mutation controls: break one thing, the named check must flip.
function mutation(name, target, mutatedApp, mutatedCss) {
  const changed = mutatedApp !== app || mutatedCss !== css;
  const flipped = runChecks(mutatedApp, mutatedCss)[target] === false;
  check(`mutation: ${name}`, changed && flipped,
    changed ? (flipped ? "check flipped" : "check did NOT flip") : "mutation was a no-op");
}

mutation("drop button from the focus rule",
  "focus: global :focus-visible rule covers every interactive kind",
  app, css.replace("button:focus-visible,\n", ""));
mutation("focus ring weakened to outline: none",
  "focus: ring is a real 2px solid outline with an offset gap",
  app, css.replace("outline: 2px solid var(--accent);", "outline: none;"));
mutation("remove the inset ring for clipped segmented controls",
  "focus: clipped segmented controls get an inset ring",
  app, css.replace("outline-offset: -3px;", "outline-offset: 2px;"));
mutation("selected tab loses its underline",
  "state: all 3 selected/pressed styles carry underline + weight",
  app.replace("font-semibold underline decoration-2 underline-offset-4", "font-semibold"), css);
mutation("an alert loses its ⚠",
  "state: every alert carries ⚠, not orange alone",
  app.replace("⚠ {notice.text}", "{notice.text}"), css);
mutation("converted series loses its dash",
  "state: both charts separate series by dash, with a written key",
  app.replace('strokeDasharray="7 5"', ""), css);
mutation("badge symbol removed, color left to speak alone",
  "state: conversion badges are symbol + text (✓/◐/○)",
  app.replace("◐ 尝试中", "尝试中"), css);
mutation("a dialog appears without L2.2 wiring",
  "dialog: no dialog/modal/drawer/backdrop layer exists",
  app.replace("</main>", '<div role="dialog" aria-modal="true" /></main>'), css);
mutation("a clickable div appears",
  "inventory: no custom clickable/focusable controls",
  app.replace("</main>", "<div onClick={() => {}} /></main>"), css);

console.log(`\n${passed} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
