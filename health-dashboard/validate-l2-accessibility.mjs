// L2.2 accessibility validation (health dashboard slice):
// 「重要状态不只靠颜色表达；键盘焦点可见，dialog 打开后聚焦并限制在
// dialog 内，关闭后回到触发按钮。」
//
// Static source audit of the real client (client/src/App.tsx +
// client/src/theme.css); no health data, no app.db, no network.
// Asserts: (1) a bare :focus-visible ring (covers button / a /
// input / summary and any future select / textarea / custom
// focusable), no outline: 0/none anywhere (so no inner input needs
// a focus-within substitute), and an explicit ring for the one
// programmatic tabIndex={-1} target; (2) shape/text/symbol cues for
// selected, expanded, success/failure/stale/missing/warning, trend
// direction, and score bands — never color alone; (3) dialog
// conclusion: the client has NO dialog/modal/drawer layer (only
// native <details>, inline panels, and a non-modal role="alert"
// toast), so no focus trap is wired and none may be claimed — if a
// dialog ever appears this validator fails until initial focus,
// Tab/Shift+Tab trap, and trigger-restore are implemented and
// asserted here. Mutation controls corrupt key styles/wiring in
// memory and each must flip its assertion. Pure Node, no deps.
import { readFileSync } from 'node:fs';

const css0 = readFileSync(new URL('./client/src/theme.css', import.meta.url), 'utf8');
const app0 = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');

// Concatenated bodies of every rule whose selector text contains
// `needle` (the cascade for that selector, base rule + L2.2 block).
function ruleBody(css, needle) {
  let out = '', i = css.indexOf(needle);
  while (i >= 0) {
    const open = css.indexOf('{', i);
    const close = css.indexOf('}', open);
    if (open < 0 || close < 0) break;
    out += css.slice(open + 1, close);
    i = css.indexOf(needle, close);
  }
  return out;
}

function checks(css, app) {
  const focus = ruleBody(css, '\n:focus-visible');
  const selected = ruleBody(css, '.view-tabs button.selected, .seven-facts-switch');
  const expanded = ruleBody(css, '.seven-facts-day[aria-expanded="true"] {');
  return {
    // --- keyboard focus ---
    'bare :focus-visible ring (3px solid + offset)':
      /outline:\s*3px solid/.test(focus) && /outline-offset:\s*2px/.test(focus),
    'no outline: 0/none anywhere (no focus-within substitute needed)':
      !/outline:\s*(0|none)\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')),
    'programmatic tabIndex={-1} rewards list has explicit ring':
      /outline:\s*3px solid/.test(ruleBody(css, '#game-rewards-list:focus')),
    'exactly one custom tabIndex, and it is the covered rewards list':
      (app.match(/tabIndex=/g) ?? []).length === 1 && app.includes('id="game-rewards-list" tabIndex={-1}'),
    'no role=button/menu/listbox custom controls outside native elements':
      !/role="(button|menu|listbox|tab|switch|checkbox)"/.test(app),
    'interactive inventory present (button/a/input/summary)':
      ['<button', '<a ', '<input', '<summary'].every((t) => app.includes(t)),
    // --- selected / expanded: shape, not color ---
    'selected tabs+switches: underline + inset ring + weight':
      ['.view-tabs button.selected', '.seven-facts-switch button.selected',
       '.trend-window-switch button.selected', '.workout-filter button.selected']
        .every((s) => css.includes(s)) &&
      /text-decoration:\s*underline/.test(selected) &&
      /box-shadow:\s*inset/.test(selected) && /font-weight:\s*850/.test(selected),
    'behavior tags / status options show ✓/○ symbols':
      (app.match(/selected \? "✓" : "○"/g) ?? []).length >= 2,
    'week-review feedback selected shows ✓':
      app.includes('{selected ? "✓ " : ""}{choice}'),
    'expanded seven-day cell: doubled border + underlined value':
      /box-shadow:\s*inset/.test(expanded) &&
      /text-decoration:\s*underline/.test(ruleBody(css, '.seven-facts-day[aria-expanded="true"] strong')),
    'flex summaries regain ▸ marker, ▾ when open':
      /content:\s*"▸"/.test(css) && /\[open\][^{]*\{\s*content:\s*"▾"/.test(css) &&
      ['.history-fold-summary', '.game-fold-summary', '.trends-daily-summary',
       '.acwr-method-summary', '.sleep-debt-method-summary', '.month-review-method-summary']
        .every((s) => css.split('L2.2 accessibility')[1]?.includes(s)),
    'chevron toggles (muscle / sleep regularity) keep ▸/▾':
      app.includes('{expanded ? "▾" : "▸"}') && app.includes('{unseenOpen ? "▾" : "▸"}'),
    'links underlined, not color-only':
      /text-decoration:\s*underline/.test(ruleBody(css, '.whoop-strain-note a')),
    // --- statuses already carrying symbol + text (+ number/position) ---
    'KPI/sleep status chips: symbol + status word':
      app.includes('{statusSymbol(status)}</span> {status}') &&
      app.includes('{statusSymbol(sleep.status)}</span> {sleep.status}'),
    'refresh success/error/running chip: symbol + label':
      app.includes('{refreshStatusSymbol(row.refresh.status)}</span> {refreshStatusLabel(row.refresh.status)}'),
    'sync log saved/failed spelled out in text':
      app.includes('log.status === "saved" ? "已保存" : log.status === "failed" ? "失败"'),
    'diagnostics checks ✓ / ! plus label+detail':
      app.includes('{check.ok ? "✓" : "!"}'),
    'seven-day gap/conflict are words （缺口/冲突/无记录/不可用）':
      app.includes('day.conflict ? "冲突" : day.value === null ? "缺口"') &&
      app.includes('day.conflict ? "不可用" : day.value === null ? "无记录"'),
    'missing bars striped pattern + 缺失 text':
      /repeating-linear-gradient/.test(ruleBody(css, '.bar-missing')) && app.includes('"缺失"'),
    'score bands: symbol + band label + marker position + zone words':
      app.includes('{bandSymbol(score.band)}</span> {score.bandLabel}') &&
      app.includes('whoop-band-zones') && app.includes('<span>低</span><span>中</span><span>高</span>'),
    'confidence is text （置信度高/中/低 + signal count)':
      app.includes('置信度{readiness.confidence} · {readiness.signalCount} 项'),
    'trend direction ▲/▼ symbols with legend words':
      app.includes('▲</span> 偏高') && app.includes('▼</span> 偏低'),
    'dual-line charts: solid vs dashed, named 实线/虚线':
      (app.match(/strokeDasharray="7 4"/g) ?? []).length >= 2 &&
      app.includes('（实线）') && app.includes('（虚线）'),
    'sleep stages differ by pattern/shape, not hue alone':
      /repeating-linear-gradient/.test(ruleBody(css, '.stage-deep')) &&
      /radial-gradient/.test(ruleBody(css, '.stage-rem')) &&
      /clip-path/.test(ruleBody(css, '.dot.rem')),
    'radar missing axes dashed':
      /stroke-dasharray/.test(ruleBody(css, '.radar-axis-missing')),
    'game/status states spelled out （已装备/当前生效/未核实/下一奖励）':
      ['✓</span> 已装备', '当前生效', '▲ 未核实', '◎</span> 下一奖励'].every((s) => app.includes(s)),
    'status-mode marks are symbol + mode text':
      app.includes('{mark.symbol}</span> {mark.mode}·状态期'),
    // --- dialog conclusion ---
    'NO dialog/modal/drawer layer exists (details + inline panels and inline alerts only)':
      !/<dialog|aria-modal|role="(dialog|alertdialog)"|showModal|className="[^"]*(modal|drawer|backdrop|overlay)/.test(app) &&
      app.includes('outcome.phase === "error" ? "alert" : "status"'),
  };
}

let pass = 0, fail = 0;
const base = checks(css0, app0);
for (const [name, ok] of Object.entries(base)) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  ok ? pass++ : fail++;
}

// Mutation controls: each corruption must flip its assertion.
const mutations = [
  ['drop focus ring', css0.replace('\n:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }', ''), app0,
    'bare :focus-visible ring (3px solid + offset)'],
  ['add outline:none', `${css0}\nbutton { outline: none; }\n`, app0,
    'no outline: 0/none anywhere (no focus-within substitute needed)'],
  ['selected back to color-only', css0.replace('text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 3px; box-shadow: inset 0 0 0 1px currentColor;', ''), app0,
    'selected tabs+switches: underline + inset ring + weight'],
  ['remove open chevron', css0.replace('content: "▾"; }', 'content: ""; }'), app0,
    'flex summaries regain ▸ marker, ▾ when open'],
  ['remove feedback ✓', css0, app0.replace('{selected ? "✓ " : ""}{choice}', '{choice}'),
    'week-review feedback selected shows ✓'],
  ['gap cell color-only', css0, app0.replace('day.conflict ? "冲突" : day.value === null ? "缺口"', 'day.conflict ? "" : day.value === null ? ""'),
    'seven-day gap/conflict are words （缺口/冲突/无记录/不可用）'],
  ['introduce a dialog', css0, `${app0}\nconst x = <dialog aria-modal="true" />;\n`,
    'NO dialog/modal/drawer layer exists (details + inline panels and inline alerts only)'],
];
for (const [name, css, app, key] of mutations) {
  const flipped = base[key] === true && checks(css, app)[key] === false;
  console.log(`${flipped ? 'PASS' : 'FAIL'}  mutation: ${name} flips「${key}」`);
  flipped ? pass++ : fail++;
}

console.log(`\nL2.2 accessibility: ${pass} passed, ${fail} failed (${Object.keys(base).length} assertions + ${mutations.length} mutation controls)`);
console.log('Dialog conclusion: none exists — no focus trap wired or claimed.');
process.exit(fail ? 1 : 0);
