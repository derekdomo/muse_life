// L2.2 validation — focus visibility, non-color status cues, dialog
// wiring for 创造复利.
//
// L2.2: important state is never expressed by color alone; keyboard focus
// is visible; a dialog, if one exists, takes focus on open, traps it, and
// returns it to the trigger on close.
//
// Method: static audit of the shipped client source (client/src/App.tsx +
// client/src/theme.css, resolved relative to this file so it runs the same
// in the live space and in the muse_life repo copy). A pure checker maps
// each property to a boolean; the real sources must pass every property,
// and in-memory mutation controls that break the focus ring, a non-color
// cue, or introduce an unwired dialog must flip exactly the property they
// break. No database is opened, no mutation is triggered, no personal data
// is read. Limitation: this proves the source wiring, not a rendered
// browser's computed styles or a human keyboard walk.
//
// Run with: bun validate-l2-accessibility.mjs   (or node)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const css = readFileSync(join(here, "client/src/theme.css"), "utf8");

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const FOCUS_TARGETS = [
  "button",
  "a",
  "input",
  "select",
  "textarea",
  "summary",
  "[tabindex]",
];

function evaluate(appSrc, cssRaw) {
  const cssSrc = cssRaw.replace(/\/\*[\s\S]*?\*\//g, "");
  // The unlayered :focus-visible rule: collect every rule block whose
  // selector list mentions :focus-visible.
  const focusBlocks = [...cssSrc.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].includes(":focus-visible"))
    .map((m) => ({ selectors: m[1], body: m[2] }));
  const ringBlock = focusBlocks.find((b) =>
    /outline:\s*([2-9]|\d{2,})px\s+solid/.test(b.body),
  );
  const covered = (target) =>
    !!ringBlock &&
    ringBlock.selectors
      .split(",")
      .map((s) => s.trim())
      .includes(`${target}:focus-visible`);

  const hasDialog = /<dialog[\s>]|role="(?:alert)?dialog"|aria-modal/.test(appSrc);
  // If a dialog ever appears it must come with initial focus, a live
  // Tab/Shift+Tab trap, Escape handling, and trigger-focus restore.
  const dialogWired =
    /keydown/i.test(appSrc) &&
    /["']Tab["']/.test(appSrc) &&
    /shiftKey/.test(appSrc) &&
    /["']Escape["']/.test(appSrc) &&
    /\.focus\(\)/.test(appSrc);

  const tabLine = appSrc.split("\n").find((l) => l.includes("tab === t.key ?")) ?? "";

  return {
    // --- keyboard focus ---
    focusRingExists: !!ringBlock,
    focusRingOffset: !!ringBlock && /outline-offset:\s*[1-9]\d*px/.test(ringBlock.body),
    ...Object.fromEntries(
      FOCUS_TARGETS.map((t) => [`focusCovers:${t}`, covered(t)]),
    ),
    // The ring rule must stay unlayered (no @layer wrapper in the file)
    // so it beats Tailwind's layered `outline-none` on inputs/selects.
    focusRingUnlayered: !/@layer\b/.test(cssSrc),
    // No custom clickable non-controls that would escape the ring.
    noCustomClickables:
      !/<(?:div|span|li|section|article|p|h\d)[^>]*\bonClick=/.test(appSrc) &&
      !/role="button"/.test(appSrc),

    // --- non-color status cues ---
    // Selected tab: weight + underline + aria-selected, not just bg color.
    tabSelectedCue:
      tabLine.includes("font-semibold") &&
      tabLine.includes("underline") &&
      appSrc.includes("aria-selected={tab === t.key}"),
    // Stage reached / not: symbol + words + date. Pinned to the ruler's
    // own render strings — L2.1 provenance copy quotes the same words.
    stageCue:
      appSrc.includes("`✓ 已达成 · ${date}`") && appSrc.includes(': "○ 未达成"'),
    allDoneCue: appSrc.includes("✓ 阶段 5 / 5"),
    weekBadgeCue:
      appSrc.includes("✓ 本周 +") && appSrc.includes("○ 本周暂无产出"),
    weekSummaryCue:
      appSrc.includes("✓ 本周已经推进了") && appSrc.includes("○ 本周还没记产出"),
    // Chart lines: solid+circles vs dashed+squares, named in the legend.
    chartCue:
      appSrc.includes("strokeDasharray") &&
      appSrc.includes("<circle") &&
      appSrc.includes("<rect") &&
      appSrc.includes("实线 · 圆点") &&
      appSrc.includes("虚线 · 方点"),
    // Evidence link underlined, not color-only.
    linkCue: /text-\[var\(--accent\)\] underline/.test(appSrc),
    // Every role="alert" failure/validation message gets a ⚠ symbol.
    alertCue:
      /\[role="alert"\]::before\s*\{[^}]*content:\s*"⚠/.test(cssSrc) &&
      (appSrc.match(/role="alert"/g) ?? []).length > 0,
    successCue: appSrc.includes("✓ 已记入账本"),
    reconciliationCue: appSrc.includes("⚠ 重复记录对账"),
    // Expand/collapse: triangle + word + aria-expanded.
    disclosureCue:
      appSrc.includes("▾ 收起") &&
      appSrc.includes("▸ 展开") &&
      appSrc.includes("aria-expanded"),
    // Destructive confirms are spelled out, not just orange.
    destructiveCue:
      appSrc.includes("确认删除项目") &&
      appSrc.includes("确认撤销") &&
      appSrc.includes("确认删除这条"),

    // --- dialog ---
    dialogAbsentOrWired: !hasDialog || dialogWired,
    _hasDialog: hasDialog,
  };
}

const real = evaluate(app, css);
const properties = Object.keys(real).filter((k) => !k.startsWith("_"));
for (const name of properties) check(name, real[name] === true);

const counts = {
  buttons: (app.match(/<button/g) ?? []).length,
  inputs: (app.match(/<input/g) ?? []).length,
  selects: (app.match(/<select/g) ?? []).length,
  links: (app.match(/<a\s/g) ?? []).length,
  textareas: (app.match(/<textarea/g) ?? []).length,
  summaries: (app.match(/<summary/g) ?? []).length,
  alerts: (app.match(/role="alert"/g) ?? []).length,
  outlineNone: (app.match(/outline-none/g) ?? []).length,
};
console.log(
  `inventory: ${JSON.stringify(counts)} dialog=${real._hasDialog ? "present" : "none"}`,
);
check("inventory: interactive elements present", counts.buttons > 0 && counts.inputs > 0);
check("dialog conclusion: no dialog/modal in client", real._hasDialog === false);

/* ---------------- mutation controls ---------------- */
// Each control breaks one thing in memory; the named property must flip
// to false while the mutation demonstrably changed the source.
const mutations = [
  {
    name: "drop input from focus ring",
    property: "focusCovers:input",
    app,
    css: css.replace("input:focus-visible,\n", ""),
  },
  {
    name: "focus outline set to none",
    property: "focusRingExists",
    app,
    css: css.replace("outline: 2px solid var(--accent);", "outline: none;"),
  },
  {
    name: "wrap stylesheet in a layer",
    property: "focusRingUnlayered",
    app,
    css: `${css}\n@layer utilities {}\n`,
  },
  {
    name: "remove alert symbol",
    property: "alertCue",
    app,
    css: css.replace('content: "⚠ ";', 'content: "";'),
  },
  {
    name: "selected tab back to color+weight only (no underline)",
    property: "tabSelectedCue",
    app: app.replace(" underline decoration-2 underline-offset-4", ""),
    css,
  },
  {
    name: "stage reached loses symbol+words",
    property: "stageCue",
    app: app.replace("`✓ 已达成 · ${date}`", "`已达成 · ${date}`"),
    css,
  },
  {
    name: "chart second line no longer dashed",
    property: "chartCue",
    app: app.replaceAll("strokeDasharray", "data-dash"),
    css,
  },
  {
    name: "unwired dialog introduced",
    property: "dialogAbsentOrWired",
    app: `${app}\nconst _x = <dialog open>hi</dialog>;\n`,
    css,
  },
  {
    name: "clickable div introduced",
    property: "noCustomClickables",
    app: `${app}\nconst _y = <div onClick={() => {}}>x</div>;\n`,
    css,
  },
];

for (const m of mutations) {
  const changed = m.app !== app || m.css !== css;
  const flipped = evaluate(m.app, m.css)[m.property] === false;
  check(`mutation flips ${m.property}: ${m.name}`, changed && flipped);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
