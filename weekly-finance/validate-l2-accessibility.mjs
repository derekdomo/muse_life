// L2.2 validation: important status never rides on colour alone,
// keyboard focus is visible on every interactive element, and any
// dialog traps and returns focus. This app has NO dialog/modal
// (asserted below — if one is ever added, this validator must grow
// the focus-trap checks instead of passing silently).
//
// Scope of the 2026-12-10 audit: every client tab/view
// (App.tsx 总览/FIRE/明细, TradingTab.tsx 交易, OptionsTab.tsx 期权).
// validate-color-vision.mjs already owned the Okabe-Ito palette,
// trendIndicator glyphs, the conclusion/snapshot/savings-rate
// deltas, neutral loans/spend and signed investment gain/loss;
// the options/trading/overview blocks already carried symbol +
// text + signed numbers. This file asserts the L2.2 properties
// as a whole, including the gaps that audit filled: a global
// :focus-visible ring (previously only some components had one),
// underline+weight on selected tabs/chips, a hatched income bar
// series with a shape legend, a ring+已选 trading calendar day,
// dashed disabled borders, and ✕/⚠/▲ symbols on error, anomaly
// and stale-cash lines.
//
// Behaviour runs against real production functions extracted from
// App.tsx; wiring assertions run against the real client + theme
// sources (comments stripped, so prose cannot satisfy a rule).
// Every predicate is a pure function of its source text, and the
// mutation controls feed it a copy with the rule removed and
// require the result to flip. All fixtures synthetic; no data.
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("./client/src/App.tsx");
const trading = read("./client/src/TradingTab.tsx");
const options = read("./client/src/OptionsTab.tsx");
const cssRaw = read("./client/src/theme.css");
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, "");
const dataState = read("./client/src/DataState.tsx");
const tsx = app + trading + options + dataState;

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; } else { failed++; console.log("FAIL:", name); }
}

// --- tiny CSS rule reader: [{selectors:[...], body}] ---
function cssRules(source) {
  const rules = [];
  for (const m of source.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: m[1].split(",").map((s) => s.trim()).filter(Boolean),
      body: m[2],
    });
  }
  return rules;
}
const ruleFor = (source, selector) =>
  cssRules(source).filter((r) => r.selectors.includes(selector));

// --- predicates (pure in their source, so mutations can flip them) ---

const FOCUS_SELECTORS = [
  "button:focus-visible",
  "a[href]:focus-visible",
  "input:focus-visible",
  "select:focus-visible",
  "textarea:focus-visible",
  "summary:focus-visible",
  '[tabindex]:not([tabindex="-1"]):focus-visible',
];
function globalFocusRing(source) {
  return cssRules(source).some(
    (r) =>
      FOCUS_SELECTORS.every((s) => r.selectors.includes(s)) &&
      /outline:\s*3px solid var\(--accent\)/.test(r.body) &&
      /outline-offset:\s*2px/.test(r.body) &&
      /position:\s*relative/.test(r.body) &&
      /z-index:\s*1/.test(r.body),
  );
}
function noFocusDefeat(cssSource, tsxSource) {
  return (
    !/outline:\s*(none|0)\b/.test(cssSource) &&
    !tsxSource.includes("outline-none") &&
    !/outline:\s*["']?(none|0)["']?/.test(tsxSource)
  );
}
function componentFocusRingsConsistent(source) {
  const focusRules = cssRules(source).filter((r) =>
    r.selectors.some((s) => s.includes(":focus-visible")),
  );
  return (
    focusRules.length >= 8 &&
    focusRules.every((r) => /outline:\s*3px solid var\(--accent\)/.test(r.body))
  );
}
// No container of a focusable element may clip the ring: the only
// overflow:hidden selectors allowed are bar tracks and the clamped
// holding name, none of which contains a control.
const OVERFLOW_ALLOWED = [
  ".distribution-row__track",
  ".holding-name span",
  ".holding-bar",
];
function focusNotClipped(source) {
  return cssRules(source)
    .filter((r) => /overflow:\s*hidden/.test(r.body))
    .every((r) => r.selectors.every((s) => OVERFLOW_ALLOWED.includes(s)));
}
function activeCues(source) {
  return cssRules(source).some(
    (r) =>
      [".view-tab.active", ".range-control button.active",
       ".arch-demo-switch button.active", ".forecast-range button.active"]
        .every((s) => r.selectors.includes(s)) &&
      /font-weight:\s*800/.test(r.body) &&
      /text-decoration:\s*underline/.test(r.body) &&
      /text-decoration-thickness:\s*2px/.test(r.body),
  );
}
function disabledShape(source) {
  return cssRules(source).some(
    (r) =>
      ["button:disabled", "input:disabled", "select:disabled"]
        .every((s) => r.selectors.includes(s)) &&
      /border-style:\s*dashed/.test(r.body),
  );
}
function errorSymbols(source) {
  const before = (sel) => ruleFor(source, sel).map((r) => r.body).join(" ");
  return (
    before(".tx-review-error::before").includes('"✕ "') &&
    before(".footer-error::before").includes('"✕ "') &&
    before(".data-anomaly strong::before").includes('"⚠ "') &&
    before(".month-record__flag::before").includes('"⚠ "') &&
    /transform:\s*rotate\(45deg\)/.test(
      ruleFor(source, ".source-status--error .status-dot").map((r) => r.body).join(" "),
    )
  );
}
function hatchedIncomeSeries(source) {
  return (
    source.includes('<pattern id="incomeHatch"') &&
    source.includes('<Bar dataKey="income" name="月收入" fill="url(#incomeHatch)"') &&
    source.includes('<Bar dataKey="totalSpend" name="月支出" fill="var(--accent-soft-strong)"') &&
    source.includes("斜纹柱：月收入 · 实心柱：月支出 · 折线＋圆点：月结余") &&
    source.includes("repeating-linear-gradient(45deg")
  );
}
function staleSymbols(source) {
  const stale = [...source.matchAll(/fact-card__stale">([^<]*)/g)].map((m) => m[1]);
  return stale.length === 4 && stale.every((t) => t.startsWith("▲ ")) && source.includes('<DataState kind="partial">已计入');
}
function tradingSelectedCues(source) {
  return (
    source.includes("font-bold text-white underline decoration-2 underline-offset-4") &&
    source.includes("shadow-[inset_0_0_0_2px_var(--text)]") &&
    source.includes(">已选</span>") &&
    source.includes('<MutationState feedback={probeFeedback}') &&
    source.includes('kind: "error", text: "探测请求未完成')
  );
}
function noDialog(source) {
  return (
    !source.includes("<dialog") &&
    !source.includes('role="dialog"') &&
    !source.includes("aria-modal") &&
    !source.includes("showModal")
  );
}

// --- focus ---
check("global :focus-visible ring covers button/link/input/select/textarea/summary/tabindex",
  globalFocusRing(css));
check("no outline:none / outline-none anywhere defeats the ring", noFocusDefeat(css, tsx));
check("component :focus-visible rules restate the same 3px ring",
  componentFocusRingsConsistent(css));
check("overflow:hidden only on bar tracks / clamped names — ring never clipped",
  focusNotClipped(css));

// --- non-colour status: gaps filled by this audit ---
check("selected tab/chips: weight 800 + 2px underline", activeCues(css));
check("disabled: dashed border shape cue", disabledShape(css));
check("errors ✕, anomalies ⚠, error dot is a diamond", errorSymbols(css));
check("每月结余: hatched income vs solid spend + shape legend + hatched tooltip swatch",
  hatchedIncomeSeries(app));
check("every stale/partial line opens with ▲", staleSymbols(app));
check("trading: underlined chip, ring+已选 day, ⚠ MutationState probe errors", tradingSelectedCues(trading));

// --- non-colour status: pre-existing channels this audit verified
// (kept asserted so a later edit cannot silently drop them) ---
check("app calendar: 今天/已选 text + thicker borders, ◑ 部分 mark",
  app.includes('className="spend-cal__mark">今天</span>') &&
  app.includes('className="spend-cal__mark">已选</span>') &&
  app.includes("◑ 部分") &&
  css.includes(".spend-cal__cell--selected { border: 3px solid var(--text); }"));
check("net-worth trend: dashed+dots vs solid, named in the legend",
  app.includes("月度快照：虚线＋圆点 · 日净值：实线") &&
  app.includes('strokeDasharray="6 4" dot={{ r: 3'));
check("forecast: dashed 预测 curve + ▼ low point text",
  app.includes("┄ 预测余额曲线") && app.includes('strokeDasharray="6 4" strokeLinejoin'));
check("trading gains/losses: ▲▼ + explicit sign; daily bars split by the zero line",
  trading.includes("{arrow(n)} {compact ? fmtSignedCompact(n) : fmtSigned(n)}") &&
  trading.includes('<ReferenceLine y={0} stroke="var(--border)" />') &&
  trading.includes("▼ 最大回撤区间"));
check("trading sync/probe outcomes: ✓/✕ history, ✓/⚠ probe + stage text",
  trading.includes('attempt.stage === "applied" ? "✓" : "✕"') &&
  trading.includes('result.ok ? "✓" : "⚠"'));
check("options: SignedMoney ▲ +/▼ −, gate/GEX/campaign symbols + text, 超限 text",
  options.includes('n > 0 ? "▲ +" : n < 0 ? "▼ −"') &&
  options.includes("{gate.symbol} {gate.text}") &&
  options.includes('gex.state === "stale" ? "▲"') &&
  options.includes("▲ 数据过期：该标的") &&
  options.includes("▲ 已超限（文字标注）") &&
  options.includes("✓ 未超限（文字标注）"));
check("status pill and refresh band carry text, not a bare dot",
  app.includes("statusPillText(response?.data != null, status)") &&
  app.includes("refreshStatusSymbol(refresh.status)"));
check("tabs and chips expose aria-selected / aria-pressed",
  (app.match(/aria-selected=/g) ?? []).length === 5 &&
  (tsx.match(/aria-pressed=/g) ?? []).length >= 9);

// --- real production functions ---
function extract(name, signature, plain) {
  const s = app.indexOf(`export function ${name}`);
  if (s < 0) throw new Error(`helper not found: ${name}`);
  const e = app.indexOf("\n}\n", s) + 3;
  return app.slice(s, e).replace(signature, plain);
}
const refreshStatusSymbol = new Function(
  `${extract("refreshStatusSymbol",
    "export function refreshStatusSymbol(status: RefreshStatus): string",
    "function refreshStatusSymbol(status)")}; return refreshStatusSymbol;`)();
check("refreshStatusSymbol: ◐ running / ⚠ error / ✓ ok",
  refreshStatusSymbol("running") === "◐" &&
  refreshStatusSymbol("error") === "⚠" &&
  refreshStatusSymbol("idle") === "✓");
const whatIfDeltaLabel = new Function(
  `${extract("whatIfDeltaLabel",
    "export function whatIfDeltaLabel(baselineMonths: number | null, scenarioMonths: number | null): string",
    "function whatIfDeltaLabel(baselineMonths, scenarioMonths)")}; return whatIfDeltaLabel;`)();
check("whatIfDeltaLabel: ▲ 提前 / ▼ 延后 / ● 无变化 / — 无法比较",
  whatIfDeltaLabel(24, 18).startsWith("▲ 提前 6") &&
  whatIfDeltaLabel(18, 24).startsWith("▼ 延后 6") &&
  whatIfDeltaLabel(18, 18).startsWith("● 无变化") &&
  whatIfDeltaLabel(null, 18).startsWith("— "));
const txReviewFlagLabel = new Function(
  `${extract("txReviewFlagLabel",
    'export function txReviewFlagLabel(flag: TxReviewCandidateRow["flag"]): string',
    "function txReviewFlagLabel(flag)")}; return txReviewFlagLabel;`)();
check("txReviewFlagLabel: ○/◐/▲ each with its Chinese label",
  txReviewFlagLabel("UNCATEGORIZED") === "○ 待分类" &&
  txReviewFlagLabel("CATEGORY_UNCERTAIN") === "◐ 存疑分类" &&
  txReviewFlagLabel("AMOUNT_ANOMALY") === "▲ 金额异常");

// --- inventory: the audit surface, and no dialog to trap ---
const count = (re) => (tsx.match(re) ?? []).length;
check("inventory: buttons/inputs/selects/summaries present, no links/textareas",
  count(/<button/g) === 38 && count(/<input/g) === 6 &&
  count(/<select/g) === 2 && count(/<summary/g) === 14 &&
  count(/<a[\s>]/g) === 0 && count(/<textarea/g) === 0);
check("no dialog/modal exists (focus-trap clause is vacuous, none invented)",
  noDialog(tsx));

// --- mutation controls: removing a rule must flip its predicate ---
check("mutation: dropping summary from the focus rule fails",
  !globalFocusRing(css.replace("summary:focus-visible,\n", "")));
check("mutation: thinning the ring to 1px fails",
  !globalFocusRing(css.replace("outline: 3px solid var(--accent);\n  outline-offset: 2px;\n  position",
    "outline: 1px solid var(--accent);\n  outline-offset: 2px;\n  position")));
check("mutation: an added outline:none fails",
  !noFocusDefeat(css + "\nbutton { outline: none; }", tsx));
check("mutation: clipping a control container fails",
  !focusNotClipped(css + "\n.view-tabs { overflow: hidden; }"));
check("mutation: removing the active underline fails",
  !activeCues(css.replace("text-decoration: underline;", "")));
check("mutation: removing the dashed disabled border fails",
  !disabledShape(css.replace("border-style: dashed;", "")));
check("mutation: removing the ✕ error symbol fails",
  !errorSymbols(css.replace('content: "✕ ";', 'content: "";')));
check("mutation: reverting income bars to flat colour fails",
  !hatchedIncomeSeries(app.replace('fill="url(#incomeHatch)"', 'fill="var(--chart-muted)"')));
check("mutation: dropping a stale ▲ fails",
  !staleSymbols(app.replace("▲ 现金余额陈旧", "现金余额陈旧")));
check("mutation: dropping the trading 已选 text fails",
  !tradingSelectedCues(trading.replace(">已选</span>", "></span>")));
check("mutation: adding an untrapped dialog fails",
  !noDialog(tsx + '<div role="dialog" aria-modal="true" />'));

console.log(`validate-l2-accessibility: ${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);
