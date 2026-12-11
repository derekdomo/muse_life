// L2.2 accessibility validation — 陪伴复利 (space-13).
// 「重要状态不只靠颜色表达；键盘焦点可见，dialog 打开后聚焦并限制在
// dialog 内，关闭后回到触发按钮。」
// This app has NO dialog/modal (asserted below), so the dialog clause is
// satisfied by absence; if one is ever added, the inventory check fails
// and this validator must grow focus-trap checks before it ships.
// Checks run over the real client sources; mutation controls re-run the
// same check function over in-memory copies with one rule removed and
// must flip that check to FAIL. The save-status wording is exercised
// through the real production functions in saveOutcome.ts.
// Run: bun validate-l2-accessibility.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decideSaveOutcome } from "./client/src/saveOutcome.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
const real = {
  app: readFileSync(join(root, "client/src/App.tsx"), "utf8"),
  main: readFileSync(join(root, "client/src/main.tsx"), "utf8"),
  theme: readFileSync(join(root, "client/src/theme.css"), "utf8"),
};

const count = (s, re) => (s.match(re) ?? []).length;

// Returns { name: boolean } for every L2.2 property, given sources.
function runChecks({ app, main, theme }) {
  const client = `${app}\n${main}`;
  const focusRule = theme.match(/(^|\n):focus-visible\s*\{([^}]*)\}/);
  const focusBody = focusRule?.[2] ?? "";
  // Unlayered = the rule is not inside any @layer block (theme.css has no
  // @layer at all; unlayered CSS beats Tailwind's layered utilities).
  const alerts = count(app, /role="alert"/g);
  return {
    // ---- inventory (the audit surface itself) ----
    "inventory: button/input sites present, no link/select/textarea/details":
      count(client, /<button\b/g) > 0 &&
      count(client, /<input\b/g) > 0 &&
      count(client, /<a[\s>]|<select\b|<textarea\b|<details\b|<summary\b/g) === 0,
    "inventory: no dialog/modal (no <dialog, role=dialog/alertdialog, Modal)":
      !/<dialog\b|role="(alert)?dialog"|\bModal\b|aria-modal/.test(client),
    "inventory: no custom interactive roles (button/link/checkbox/switch/tab)":
      !/role="(button|link|checkbox|switch|tab|menuitem|option)"/.test(client) &&
      !/tabIndex=/.test(client),

    // ---- (1) keyboard focus visible ----
    "focus: unlayered :focus-visible rule with >=2px solid outline + offset":
      !!focusRule &&
      !/@layer/.test(theme) &&
      /outline:\s*([2-9]|\d{2,})px solid/.test(focusBody) &&
      /outline-offset:\s*[1-9]\d*px/.test(focusBody),
    "focus: nothing defeats the ring (no outline-none / outline:none / outline-0)":
      !/outline-none|outline-0\b|outline:\s*(none|0)\b/.test(client + theme),
    "focus: no overflow clipping container can cut the ring off":
      !/overflow-(hidden|clip|x-hidden|y-hidden|auto|scroll)|overflow:\s*(hidden|clip|auto|scroll)/.test(
        client + theme,
      ),
    "disabled: cursor not-allowed in addition to opacity":
      /button:disabled\s*\{[^}]*cursor:\s*not-allowed/.test(theme),

    // ---- (2) important status never color alone ----
    "error: every role=alert carries ⚠ and bold":
      alerts > 0 &&
      count(app, /⚠/g) >= alerts &&
      !/role="alert" className="[^"]*"(?![^>]*font-bold)/.test(
        app.replace(/role="alert" className="[^"]*font-bold[^"]*"/g, ""),
      ),
    "error: form/delete/load failures each prefixed ⚠":
      app.includes("⚠ 未保存（error）：{error}") &&
      app.includes("⚠ 删除失败：") &&
      app.includes("⚠ 账本暂时打不开。"),
    "type manager: success ✓ vs failure ⚠ + bold, kind tracked in state":
      app.includes('{msg.ok ? "✓ " : "⚠ "}') &&
      app.includes("useState<{ ok: boolean; text: string } | null>") &&
      count(app, /setMsg\(\{ ok: false/g) >= 4 &&
      count(app, /setMsg\(\{ ok: true/g) >= 2,
    "selected type: ●/○ symbol + bold + aria-pressed, not accent alone":
      app.includes('{active ? "● " : "○ "}') &&
      app.includes("aria-pressed={active}") &&
      /active\s*\?\s*"[^"]*font-bold/.test(app),
    "calendar: count as ● ×N text, today ring + 今天 label + aria-label":
      app.includes("● ×{cell.count}") &&
      app.includes(">今天</span>") &&
      app.includes("次家庭活动"),
    "chart: single series, +N numeric labels, axis numbers, text legend":
      app.includes("+{p.newCount}") &&
      app.includes("实线 · 圆点是按周累计的记录次数") &&
      count(app, /stroke="var\(--accent\)"/g) === 1,
    "pending/disabled meaning in words: 保存中… label, native disabled":
      app.includes('add.isPending ? "保存中…"') && count(app, /disabled=\{/g) >= 5,
    "confirm-delete: explicit 确认删除 text + bold, not orange alone":
      count(app, /确认删除/g) >= 2 &&
      !/border-\[var\(--accent-2\)\][^"]*"/.test(
        app.replace(/border-\[var\(--accent-2\)\][^"]*font-bold[^"]*"/g, ""),
      ),
    "folds/toggles: 展开/收起 words + aria-expanded":
      app.includes('open ? "收起" : "展开"') && count(app, /aria-expanded=/g) >= 3,
    "forbidden/empty/future states are sentences, not color":
      app.includes("这本账只对所有者开放") &&
      app.includes("账本还是空的") &&
      app.includes("条记录日期在今天之后，未计入累计"),
  };
}

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const client = `${real.app}\n${real.main}`;
console.log(
  `audit counts: <button> sites=${count(client, /<button\b/g)} <input> sites=${count(client, /<input\b/g)} ` +
  `links=${count(client, /<a[\s>]/g)} select=${count(client, /<select\b/g)} textarea=${count(client, /<textarea\b/g)} ` +
  `details/summary=${count(client, /<details\b|<summary\b/g)} dialogs=${count(client, /<dialog\b|role="(alert)?dialog"/g)} ` +
  `role=alert=${count(real.app, /role="alert"/g)} disabled= sites=${count(real.app, /disabled=\{/g)}`,
);

const base = runChecks(real);
for (const [name, ok] of Object.entries(base)) check(name, ok);

/* ---- real production functions: save status is words, not color ---- */
for (const kind of ["conflict", "future", "forbidden", "invalid", "internal", "networkError"]) {
  const d = decideSaveOutcome(kind, true);
  check(`saveOutcome ${kind}: non-empty errorMessage text (rendered with ⚠)`,
    typeof d.errorMessage === "string" && d.errorMessage.length > 4);
}
for (const kind of ["ok", "duplicate", "deleted"]) {
  for (const match of [true, false]) {
    const d = decideSaveOutcome(kind, match);
    check(`saveOutcome ${kind}/match=${match}: non-empty statusMessage text`,
      typeof d.statusMessage === "string" && d.statusMessage.length > 2);
  }
}

/* ---- mutation controls: removing a rule must flip its check ---- */
const mutations = [
  ["focus: unlayered :focus-visible rule with >=2px solid outline + offset",
    { theme: real.theme.replace(/:focus-visible\s*\{[^}]*\}/, "") }],
  ["focus: nothing defeats the ring (no outline-none / outline:none / outline-0)",
    { app: real.app.replace("focus:border-[var(--accent)]", "outline-none focus:border-[var(--accent)]") }],
  ["focus: no overflow clipping container can cut the ring off",
    { app: real.app.replace('className="min-h-full', 'className="overflow-hidden min-h-full') }],
  ["disabled: cursor not-allowed in addition to opacity",
    { theme: real.theme.replace(/button:disabled\s*\{[^}]*\}/, "") }],
  ["error: form/delete/load failures each prefixed ⚠",
    { app: real.app.replaceAll("⚠ ", "") }],
  ["type manager: success ✓ vs failure ⚠ + bold, kind tracked in state",
    { app: real.app.replace('{msg.ok ? "✓ " : "⚠ "}', "") }],
  ["selected type: ●/○ symbol + bold + aria-pressed, not accent alone",
    { app: real.app.replace('{active ? "● " : "○ "}', "") }],
  ["calendar: count as ● ×N text, today ring + 今天 label + aria-label",
    { app: real.app.replace(">今天</span>", "></span>") }],
  ["chart: single series, +N numeric labels, axis numbers, text legend",
    { app: real.app.replace("+{p.newCount}", "") }],
  ["pending/disabled meaning in words: 保存中… label, native disabled",
    { app: real.app.replace('add.isPending ? "保存中…"', 'add.isPending ? "记下这一次"') }],
  ["inventory: no dialog/modal (no <dialog, role=dialog/alertdialog, Modal)",
    { app: `${real.app}\n<div role="dialog" />` }],
  ["inventory: button/input sites present, no link/select/textarea/details",
    { app: `${real.app}\n<select />` }],
];
for (const [name, patch] of mutations) {
  const mutated = { ...real, ...patch };
  const changed = Object.entries(patch).some(([k, v]) => v !== real[k]);
  check(`mutation flips: ${name}`, changed && base[name] === true && runChecks(mutated)[name] === false);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
