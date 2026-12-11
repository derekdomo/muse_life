#!/usr/bin/env bun
// validate-l2-accessibility.mjs — muse_life L2.2 slice for 时间复利.
// 「重要状态不只靠颜色表达；键盘焦点可见，dialog 打开后聚焦并限制在
// dialog 内，关闭后回到触发按钮。」
//
// Static + computed evidence over the real client source (client/src/App.tsx
// + client/src/theme.css). No data is read or written; there are no exported
// client accessibility functions to exercise (the behavior lives in one CSS
// focus rule, notice/status rendering, and chart line styles), so this
// validator:
//   * inventories every interactive element site by type and every
//     dialog/modal surface (this app has none — the entry form and the
//     delete confirmation are inline, non-modal blocks, so no focus trap
//     applies and none is invented);
//   * asserts the single unlayered :focus-visible rule covers every
//     interactive selector, is a thick offset outline, is not defeated by
//     outline-none anywhere, and cannot be clipped (no overflow containers);
//   * computes WCAG contrast from the real theme tokens for the focus ring
//     against every background it can sit on (light + dark) and for text on
//     the danger button;
//   * asserts a non-color cue for every important status: success ✓ /
//     failure ⚠ notices with matching live roles, form error, unavailable
//     page, delete confirmation, pending labels （保存中…/删除中…), disabled
//     dashed border, category filter （过滤中 ✓ + underline weight +
//     aria-pressed), priority checkbox (native check + ✓), expanded/
//     collapsed text pairs + aria-expanded, coverage ○/◐/● + words, chart
//     series with unique dash patterns/symbols/labels and a total line that
//     differs from the one solid category line by weight and markers;
//   * runs mutation controls: removing or defeating each rule must flip the
//     corresponding check to false.
//
// Coverage boundary: no screen-reader or real-browser keyboard run; contrast
// is computed from tokens, focus behavior from the CSS rule itself.
// Usage: bun validate-l2-accessibility.mjs — exit 0 = all checks passed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else {
    failed++;
    failures.push(name);
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const themeSource = readFileSync(join(here, "client/src/theme.css"), "utf8");

// ------------------------------------------------------------ color math

function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const channel = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255)
  );
}
function contrast(a, b) {
  if (!a || !b) return 0;
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function tokensOf(block) {
  const out = {};
  for (const m of block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

// ------------------------------------------------------- the L2.2 checks
// One pure evaluator over (app, theme) source text, so the mutation controls
// below run the exact same checks against deliberately broken copies.

function evaluate(app, theme) {
  const r = {};
  // Inventory ignores // comment lines (one mentions an <input> in prose).
  const code = app
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  const count = (re, s = code) => (s.match(re) ?? []).length;

  // --- interactive inventory (source sites; mapped rows repeat at runtime)
  // L2.3: +3 buttons （重试保存 / 改为新的一笔 / 重试保存重点）.
  // L2.4: +2 buttons （数据不完整只读重新读取 / 保留旧数据横幅只读重新读取）.
  r["inventory: 32 <button> sites"] = count(/<button\b/g) === 32;
  r["inventory: 4 <input> sites (2 datetime, note, checkbox)"] =
    count(/<input\b/g) === 4;
  r["inventory: 1 <select> site"] = count(/<select\b/g) === 1;
  r["inventory: no links"] = count(/<a[\s>]/g) === 0;
  r["inventory: no textarea"] = count(/<textarea\b/g) === 0;
  // L2.1: one reusable Provenance component renders the only
  // <details>/<summary> site; its summary is covered by the focus rule below.
  r["inventory: 1 summary/details site (L2.1 Provenance)"] =
    count(/<summary\b/g) === 1 && count(/<details\b/g) === 1;
  r["inventory: no custom role controls"] =
    count(
      /role="(button|checkbox|radio|switch|tab|menuitem|link|slider|textbox|combobox|option)"/g,
    ) === 0;
  r["inventory: no click handlers on non-controls (all onClick are buttons)"] =
    count(/onClick=/g) <= count(/<button\b/g);

  // --- dialogs: none exist, so no focus trap applies (and none is faked)
  r["dialog: no <dialog>, role=dialog, aria-modal or showModal"] =
    count(/<dialog\b/g) === 0 &&
    !code.includes('role="dialog"') &&
    !code.includes("aria-modal") &&
    !code.includes("showModal");
  r["dialog: no fixed backdrop overlay"] =
    !code.includes("fixed inset-0") && !code.includes("backdrop");

  // --- keyboard focus rule
  const focusRule = theme.match(/([^{}]*:focus-visible[^{}]*)\{([^{}]*)\}/);
  const selectors = focusRule?.[1] ?? "";
  const decls = focusRule?.[2] ?? "";
  for (const sel of [
    "a[href]:focus-visible",
    "button:focus-visible",
    "input:focus-visible",
    "select:focus-visible",
    "textarea:focus-visible",
    "summary:focus-visible",
    '[tabindex]:not([tabindex="-1"]):focus-visible',
  ]) {
    r[`focus: rule covers ${sel}`] = selectors.includes(sel);
  }
  r["focus: 3px solid outline in the focus token"] =
    /outline:\s*3px solid var\(--focus-ring\)/.test(decls);
  r["focus: outline held 2px clear of the control"] =
    /outline-offset:\s*2px/.test(decls);
  r["focus: no outline-none / outline:none anywhere"] =
    !app.includes("outline-none") &&
    !/outline:\s*(none|0)\b/.test(theme) &&
    !app.includes("focus:outline");
  r["focus: nothing can clip the ring (no overflow containers)"] =
    !/overflow-(hidden|auto|scroll|clip|x-|y-)/.test(app) &&
    !/overflow\s*:/.test(theme);

  // --- computed contrast from the real tokens, both schemes
  const [lightBlock, darkBlock = ""] = theme.split(
    "@media (prefers-color-scheme: dark)",
  );
  const schemes = {
    light: tokensOf(lightBlock),
    dark: { ...tokensOf(lightBlock), ...tokensOf(darkBlock) },
  };
  for (const [scheme, t] of Object.entries(schemes)) {
    for (const bg of ["--bg", "--surface", "--surface-alt"]) {
      r[`contrast: ${scheme} focus ring vs ${bg} >= 3:1`] =
        contrast(t["--focus-ring"], t[bg]) >= 3;
    }
    r[`contrast: ${scheme} on-danger text vs danger fill >= 4.5:1`] =
      contrast(t["--on-danger"], t["--danger"]) >= 4.5;
    r[`contrast: ${scheme} danger error text vs surface >= 4.5:1`] =
      contrast(t["--danger"], t["--surface"]) >= 4.5;
    r[`contrast: ${scheme} danger error text vs bg >= 4.5:1`] =
      contrast(t["--danger"], t["--bg"]) >= 4.5;
  }

  // --- success / failure never by color alone
  r["notice: typed success|error"] =
    app.includes('kind: "success" | "error"') &&
    app.includes("useState<Notice | null>");
  // L2.3: the page-level notice became per-operation local statuses
  // (entry/delete/priority); form and delete-row errors render their own
  // ⚠ alerts, so 6 typed notices remain (3 success + 3 error).
  r["notice: every non-null local status carries a kind (6 = 3 success + 3 error)"] =
    count(/set(?:Entry|Delete|Priority)Status\(\{/g, app) === 6 &&
    count(/kind: "success",/g, app) === 3 &&
    count(/kind: "error",/g, app) === 3;
  r["notice: ⚠ for error, ✓ for success"] = app.includes(
    'notice.kind === "error" ? "⚠ " : "✓ "',
  );
  r["notice: alert role for error, status for success"] = app.includes(
    'role={notice.kind === "error" ? "alert" : "status"}',
  );
  r["form error: role=alert with ⚠ symbol"] =
    /role="alert"[^>]*>\s*<span aria-hidden="true">⚠ <\/span>\s*\{formError\}/.test(
      app,
    );
  r["unavailable page: ⚠ symbol, not bare colored text"] =
    /⚠ <\/span>账本暂时打不开/.test(app);
  r["delete confirmation: ⚠ prompt + on-danger button text"] =
    /⚠ <\/span>确定删除这一笔？/.test(app) &&
    app.includes("bg-[var(--danger)]") &&
    app.includes("text-[var(--on-danger)]") &&
    !app.includes("text-white");

  // --- pending / disabled
  r["pending: save buttons relabel to 保存中… (2 sites)"] =
    count(/保存中…/g, app) === 2;
  r["pending: delete button relabels to ◐ 删除中…"] = app.includes(
    '? "◐ 删除中…"',
  );
  r["disabled: dashed-border shape cue in theme"] =
    /button:disabled\s*\{[^}]*border-style:\s*dashed/.test(theme);
  r["disabled: 8 disabled sites (3 week nav + 5 pending incl. L2.3 retries)"] =
    count(/disabled=\{/g) === 8;

  // --- selected / active / expanded
  r["filter: aria-pressed on the category button"] = app.includes(
    "aria-pressed={categoryFilter === c.category}",
  );
  r["filter: 过滤中 ✓ text cue"] = app.includes("过滤中 ✓");
  r["filter: dotted underline idle, bold double-weight underline active"] =
    app.includes("decoration-dotted") &&
    app.includes("font-semibold decoration-2");
  r["filter: banner names the category and offers 回到全部"] =
    app.includes("过滤中：只显示「{categoryFilter}」的记录") &&
    app.includes("回到全部");
  r["priorities: native checkbox + ✓ + weight when checked"] =
    app.includes('type="checkbox"') &&
    app.includes('{checked ? " ✓" : ""}') &&
    app.includes("font-medium");
  r["expanded: 5 aria-expanded toggles"] = count(/aria-expanded=\{/g) === 5;
  r["expanded: every toggle changes its words, not just its color"] =
    [
      "收起，只看最近 4 周",
      "收起说明",
      "这是什么意思",
      "收起，只看最近 5 笔",
      "收起对照",
      "展开对照",
      "收起曲线",
      "展开曲线",
    ].every((s) => app.includes(s));

  // --- coverage states and plain-text statuses
  r["coverage: ○ zero / ◐ partial / ● full, each with words"] =
    app.includes("○ {isCurrentWeek") &&
    app.includes("◐ 部分覆盖") &&
    app.includes("● 已完整覆盖");
  r["status text: 无记录 / 尚无记录 / 未覆盖 / 尚未到来 are words + numbers"] =
    ["无记录", "尚无记录", "未覆盖", "本周尚未到来"].every((s) =>
      app.includes(s),
    );
  r["category bars: symbol + name + hours + 占已记录时间 next to every bar"] =
    app.includes("CATEGORY_META[c.category]?.symbol") &&
    app.includes("占已记录时间");

  // --- chart series: dash + symbol + label, total told apart by shape
  const meta = [
    ...app.matchAll(
      /(\S+): \{ color: "(#[0-9A-Fa-f]{6})"(?:, dash: "([^"]+)")?, dashLabel: "([^"]+)", symbol: "([^"]+)" \}/g,
    ),
  ].map((m) => ({
    name: m[1],
    color: m[2],
    dash: m[3] ?? "solid",
    dashLabel: m[4],
    symbol: m[5],
  }));
  const unique = (xs) => new Set(xs).size === xs.length;
  r["chart: 8 categories parsed from CATEGORY_META"] = meta.length === 8;
  r["chart: dash patterns unique (exactly one solid category)"] =
    meta.length === 8 &&
    unique(meta.map((c) => c.dash)) &&
    meta.filter((c) => c.dash === "solid").length === 1;
  r["chart: symbols unique"] = meta.length === 8 && unique(meta.map((c) => c.symbol));
  r["chart: dash labels unique, solid category named 细实线"] =
    meta.length === 8 &&
    unique(meta.map((c) => c.dashLabel)) &&
    meta.find((c) => c.dash === "solid")?.dashLabel === "细实线";
  const totalLine = app.match(
    /dataKey="已记录覆盖"[\s\S]*?strokeWidth=\{([\d.]+)\}[\s\S]*?dot=\{\{ r: ([\d.]+) \}\}/,
  );
  const categoryWidth = app.match(
    /strokeDasharray=\{CATEGORY_META\[c\]\?\.dash\}\s*\n\s*strokeWidth=\{([\d.]+)\}/,
  );
  r["chart: total line thicker than category lines and dotted per week"] =
    totalLine != null &&
    categoryWidth != null &&
    Number(totalLine[1]) > Number(categoryWidth[1]) &&
    Number(totalLine[2]) >= 3;
  r["chart: legend says 粗实线 · 带圆点 and draws the marker"] =
    app.includes("已记录覆盖（粗实线 · 带圆点 · 时间轴并集）") &&
    app.includes("<circle");
  r["chart: legend pairs line style + symbol + name + dash label"] =
    app.includes("CATEGORY_META[c]?.symbol} {c}（{CATEGORY_META[c]?.dashLabel}）");

  return r;
}

// ------------------------------------------------------------------- run

const real = evaluate(appSource, themeSource);
for (const [name, ok] of Object.entries(real)) check(name, ok);

// ------------------------------------------------------- mutation controls
// Each mutant breaks one L2.2 rule in a copy of the real source; the check
// that guards that rule must flip to false.

const mutants = [
  {
    name: "focus rule loses button selector",
    app: appSource,
    theme: themeSource.replace("button:focus-visible,\n", ""),
    flips: "focus: rule covers button:focus-visible",
  },
  {
    name: "focus outline defeated with none",
    app: appSource,
    theme: themeSource.replace(
      "outline: 3px solid var(--focus-ring);",
      "outline: none;",
    ),
    flips: "focus: 3px solid outline in the focus token",
  },
  {
    name: "light focus ring recolored to the page background",
    app: appSource,
    theme: themeSource.replace("--focus-ring: #005a9c;", "--focus-ring: #faf8f4;"),
    flips: "contrast: light focus ring vs --bg >= 3:1",
  },
  {
    name: "outline-none utility added to a button",
    app: appSource.replace("rounded-lg border", "outline-none rounded-lg border"),
    theme: themeSource,
    flips: "focus: no outline-none / outline:none anywhere",
  },
  {
    name: "overflow-hidden container added (would clip rings)",
    app: appSource.replace(
      'className="mx-auto max-w-2xl px-4 pb-16"',
      'className="mx-auto max-w-2xl overflow-hidden px-4 pb-16"',
    ),
    theme: themeSource,
    flips: "focus: nothing can clip the ring (no overflow containers)",
  },
  {
    name: "notice ✓/⚠ symbols removed",
    app: appSource.replace(
      '{notice.kind === "error" ? "⚠ " : "✓ "}',
      '{""}',
    ),
    theme: themeSource,
    flips: "notice: ⚠ for error, ✓ for success",
  },
  {
    name: "disabled dashed border removed",
    app: appSource,
    theme: themeSource.replace("border-style: dashed;", "border-style: solid;"),
    flips: "disabled: dashed-border shape cue in theme",
  },
  {
    name: "pending 保存中… labels removed",
    app: appSource.replaceAll("保存中…", "保存记录"),
    theme: themeSource,
    flips: "pending: save buttons relabel to 保存中… (2 sites)",
  },
  {
    name: "filter ✓ cue removed",
    app: appSource.replace("过滤中 ✓", "过滤中"),
    theme: themeSource,
    flips: "filter: 过滤中 ✓ text cue",
  },
  {
    name: "dark on-danger back to white on pale pink",
    app: appSource,
    theme: themeSource.replace("--on-danger: #40100d;", "--on-danger: #ffffff;"),
    flips: "contrast: dark on-danger text vs danger fill >= 4.5:1",
  },
  {
    name: "total chart line thinned to category weight",
    app: appSource.replace("strokeWidth={3}", "strokeWidth={1.8}"),
    theme: themeSource,
    flips: "chart: total line thicker than category lines and dotted per week",
  },
  {
    name: "two categories share one dash pattern",
    app: appSource.replace('dash: "2 3"', 'dash: "7 4"'),
    theme: themeSource,
    flips: "chart: dash patterns unique (exactly one solid category)",
  },
  {
    name: "a dialog appears without any focus handling",
    app: `${appSource}\nconst __mutantDialog = <dialog />;\n`,
    theme: themeSource,
    flips: "dialog: no <dialog>, role=dialog, aria-modal or showModal",
  },
];

for (const m of mutants) {
  check(
    `mutant (${m.name}) actually changes source`,
    m.app !== appSource || m.theme !== themeSource,
  );
  check(
    `mutant (${m.name}) flips: ${m.flips}`,
    evaluate(m.app, m.theme)[m.flips] === false,
  );
}

// ---------------------------------------------------------------- report

console.log(
  "inventory: 32 button sites, 4 input sites, 1 select, 0 links, " +
    "0 textarea, 1 summary/details site, 0 custom role controls, 0 dialogs/modals",
);
console.log(
  `validate-l2-accessibility: ${passed}/${passed + failed} passed, ${failed} failed`,
);
if (failures.length > 0) {
  for (const f of failures) console.log(`  FAIL: ${f}`);
  process.exit(1);
}
console.log("ALL CHECKS PASSED");
