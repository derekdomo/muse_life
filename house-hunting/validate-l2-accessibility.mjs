// L2.2 validation for space-2 (南湾看房周报): important state never
// rides on colour alone; keyboard focus is visible; dialog focus
// rules apply only if a dialog exists (this app has none).
// Run: bun validate-l2-accessibility.mjs
// Static checks over the REAL production source (theme.css, App.tsx,
// main.tsx, server rubric labels) — no database, no refresh — then
// three mutants of the real CSS that must each flip a check.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const sources = {
  css: read("client/src/theme.css"),
  app: read("client/src/App.tsx"),
  main: read("client/src/main.tsx"),
  rubric: read("server/src/rubric.ts"),
};

// Minimal CSS rule splitter: strip comments, then selector { body }
// pairs. Rules nested in @media still surface as their own pairs,
// which is all these checks need.
function cssRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] });
  }
  return rules;
}
const visibleOutline = (body) => {
  const m = body.match(/outline:\s*([^;]+)/);
  if (!m) return false;
  const v = m[1].trim();
  const px = v.match(/^(\d+(?:\.\d+)?)px\b/);
  return Boolean(px) && Number(px[1]) >= 2 && /\bsolid\b/.test(v);
};
const killsOutline = (body) => /outline:\s*(0|none)\b/.test(body);

function runChecks({ css, app, main, rubric }) {
  const failures = [];
  const check = (name, cond) => { if (!cond) failures.push(name); };
  const rules = cssRules(css);
  const find = (sel) => rules.filter((r) => r.selector === sel);

  // 1. Keyboard focus coverage: a bare :focus-visible rule applies to
  //    every focusable element (button, link, input, select, summary,
  //    any tabindex) and draws a real ring; outline cannot shift layout.
  const focus = find(":focus-visible");
  check("bare :focus-visible rule exists (covers button/a/input/select/summary/tabindex)", focus.length >= 1);
  check(":focus-visible draws a >=2px solid outline ring", focus.some((r) => visibleOutline(r.body)));
  check(":focus-visible ring is offset from the element", focus.some((r) => /outline-offset:\s*[1-9]/.test(r.body)));
  //    Nothing else may suppress the outline except the rate field's
  //    inner input, whose container carries the ring instead.
  const suppressors = rules.filter((r) => killsOutline(r.body)).map((r) => r.selector);
  check(`only .rate-input input suppresses outline (found: ${suppressors.join(", ") || "none"})`,
    suppressors.every((s) => s === ".rate-input input"));

  // 2. rate-input: inner input has outline: 0, so the bordered
  //    container must show the ring on :focus-within.
  const rateInput = find(".rate-input input");
  const rateContainer = find(".rate-input:focus-within");
  check("rate-input has a visible focus ring (container :focus-within, or input outline not suppressed)",
    rateContainer.some((r) => visibleOutline(r.body)) || !rateInput.some((r) => killsOutline(r.body)));

  // 3. No dialog/modal exists, so no focus-trap code is owed — and
  //    none was invented. If one is ever added this check flips and
  //    forces the L2.2 dialog rules (focus in, trap, restore) to be
  //    implemented and validated then.
  const client = app + main;
  check("no <dialog> / role=dialog / showModal / modal in client source",
    !/<dialog\b|role=["']dialog["']|showModal|\bmodal\b/i.test(client));

  // 4. Important state carries symbol + Chinese text / numbers, never
  //    colour alone. Evidence strings from the real render code.
  const evidence = [
    ["sync idle", app, "○ 未在同步"],
    ["sync running", app, "◐ 同步进行中"],
    ["sync success", app, "✓ 同步成功"],
    ["sync error", app, "⚠ 同步失败 · 可重试"],
    ["stale badge", app, "⚠ stale · 已超过 7 天"],
    ["stale report data", app, "⚠ stale · 数据已超过 7 天"],
    ["listing active", rubric, "● 在售"],
    ["listing contingent", rubric, "◐ 已有条件成交"],
    ["listing pending", rubric, "◐ 待成交"],
    ["listing unknown", rubric, "◐ 状态未确认"],
    ["listing sold", rubric, "■ 已售出"],
    ["listing off market", rubric, "■ 已下架"],
    ["status verified unknown", rubric, "核验时间未知"],
    ["degraded badge", app, "降级展示 · 非可直接行动"],
    ["price change marker", app, "价格变化：上期"],
    ["status change marker", app, "状态变化：上期"],
    ["price cut text+number", app, "降价 {compactMoney.format"],
    ["decision favorite", app, 'symbol: "★"'],
    ["decision excluded", app, 'symbol: "✕"'],
    ["decision viewed", app, 'symbol: "✓"'],
    ["decision active text", app, "已收藏"],
    ["excluded hidden count", app, "显示已排除（{excludedCount} 套）"],
    ["checklist unverified", app, "未核实"],
    ["HOA unknown text", app, "无 / 未知 · 未计入合计"],
    ["notice is text with role=status", app, 'className="notice" role="status"'],
    ["refresh failure text", app, "刷新没能启动，请稍后再试。"],
    ["aria-pressed on toggles", app, "aria-pressed={"],
  ];
  for (const [name, src, needle] of evidence) {
    check(`state text evidence: ${name} (${needle})`, src.includes(needle));
  }

  // 5. The two real colour-only gaps found in audit: selected city
  //    chip and active decision button (已看房 reads the same before
  //    and after marking) need a shape cue beyond colour inversion.
  for (const sel of [".chip.active", ".decision-button.active"]) {
    check(`${sel} has a non-colour shape cue (underline)`,
      find(sel).some((r) => /text-decoration:\s*underline/.test(r.body)));
  }

  return failures;
}

const real = runChecks(sources);
console.log(`real source: ${real.length === 0 ? "all checks pass" : "FAILURES:\n  - " + real.join("\n  - ")}`);

// Mutants of the real CSS — each must flip at least one check.
const mutants = [
  ["M1 remove the :focus-visible ring rule",
    (css) => css.replace(/:focus-visible\s*\{[^}]*\}/, "")],
  ["M2 rate-input back to outline:0 with no container focus ring",
    (css) => css.replace(/\.rate-input:focus-within\s*\{[^}]*\}/, "")],
  ["M3 selected chip back to colour inversion only",
    (css) => css.replace(/(\.chip\.active\s*\{[^}]*?)text-decoration: underline;[^}]*/, "$1")],
];
let mutantFailures = 0;
for (const [name, mutate] of mutants) {
  const mutated = mutate(sources.css);
  if (mutated === sources.css) {
    console.log(`${name}: MUTATION DID NOT APPLY`);
    mutantFailures += 1;
    continue;
  }
  const failures = runChecks({ ...sources, css: mutated });
  const flipped = failures.filter((f) => !real.includes(f));
  console.log(`${name}: ${flipped.length ? `flipped ${flipped.length} check(s) — ${flipped[0]}` : "DID NOT FLIP"}`);
  if (!flipped.length) mutantFailures += 1;
}

if (real.length || mutantFailures) {
  console.log(`\nL2.2 VALIDATION FAILED (${real.length} real, ${mutantFailures} mutant)`);
  process.exit(1);
}
console.log("\nL2.2 VALIDATION PASSED");
