#!/usr/bin/env bun
// validate-l2-provenance.mjs — muse_life L2.1 slice for 时间复利.
// 「结论旁能查看来源、公式/假设和缺失项；推断值与原始值使用不同标签。」
//
// Static cross-lock over the real sources (client/src/App.tsx,
// server/src/actions.ts, client/src/theme.css, DATA-PLAN.md). No data is
// read or written and no action is invoked. It:
// * inventories all 13 user-visible conclusion/status surfaces and
// asserts exactly one adjacent <Provenance> explainer per surface,
// each stating 来源 / 公式-or-判定 / 当前缺失项 and text labels;
// * extracts production constants (history weeks, caps, 31-day and
// 60-second validation, note limit, 1-second full-coverage tolerance,
// rounding) and asserts the copy states those extracted values, so a
// production change without a copy change flips red;
// * asserts the production formulas the copy describes (LA Monday week,
// union coverage, raw category sums, overlap difference, uncovered /
// not-yet, cumulative union, current-only priorities, chart gaps);
// * asserts no inference/planned values are claimed, unrecorded calibers
// say 未记录/无法确认, and the explainer itself triggers no mutation;
// * runs mutation controls that must flip named checks to false.
//
// Usage: bun validate-l2-provenance.mjs — exit 0 = all checks passed.

import { readFileSync} from "node:fs";
import { dirname, join} from "node:path";
import { fileURLToPath} from "node:url";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
if (cond) passed++;
else { failed++; failures.push(name);}
}

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const actionsSource = readFileSync(join(here, "server/src/actions.ts"), "utf8");
const themeSource = readFileSync(join(here, "client/src/theme.css"), "utf8");
const planSource = readFileSync(join(here, "DATA-PLAN.md"), "utf8");

const SURFACES = [
"加载状态", "账本不可用状态", "无权查看状态", "周窗口与截止时刻",
"操作结果通知", "已记录覆盖与覆盖状态", "未覆盖与尚未到来",
"分类时长占比与重叠", "记录表单校验与冲突判定", "本周记录列表与过滤",
"自述重点与实际记录对照", "累计覆盖与有记录周数", "每周积累曲线与逐周列表",
];

function evaluate(app, actions, theme = themeSource, plan = planSource) {
const r = {};
const blocks = {};
for (const s of SURFACES) {
const m = app.match(new RegExp(`<Provenance surface="${s}">([\\s\\S]*?)</Provenance>`));
blocks[s] = m?.[1]?? "";
r[`surface present once: ${s}`] =
(app.match(new RegExp(`<Provenance surface="${s}">`, "g"))?? []).length === 1;
r[`surface states source+missing: ${s}`] =
blocks[s].includes("来源") && blocks[s].includes("当前缺失项");
r[`surface states formula/judgment: ${s}`] =
/公式|判定|校验/.test(blocks[s]);
r[`surface labels inference honestly: ${s}`] =
blocks[s].includes("【推断值】");
}
r["exactly 13 provenance sites"] =
(app.match(/<Provenance surface=/g)?? []).length === 13;

// ---- component: native, collapsed, focusable, no side effects
const comp = app.match(/function Provenance\([\s\S]*?\n\}\n/)?.[0]?? "";
r["component: native details/summary"] =
comp.includes("<details") && comp.includes("<summary");
r["component: collapsed by default (no open)"] =!/<details[^>]*\bopen\b/.test(comp);
r["component: titled 来源、公式与缺失项 with per-surface aria-label"] =
comp.includes("来源、公式与缺失项") && comp.includes("aria-label={`${surface}：来源、公式与缺失项`}");
r["component: no mutation / api / click side effect"] =
!/api\.|mutate|onClick|fetch\(/.test(comp);
r["focus: theme covers summary:focus-visible"] = theme.includes("summary:focus-visible");

// ---- extracted production constants cross-locked into copy
const num = (re, s) => { const m = s.match(re); return m? Number(m[1].replaceAll("_", "")): NaN;};
const historyWeeks = num(/HISTORY_WEEKS = (\d+)/, actions);
const maxDays = num(/MAX_DURATION_MS = (\d+) \*/, actions);
const futureMs = num(/FUTURE_TOLERANCE_MS = ([\d_]+)/, actions);
const noteMax = num(/note: z\.string\(\)\.max\((\d+)\)/, actions);
const entryCap = num(/shownEntries\.slice\(-(\d+)\)/, app);
const weekCap = num(/recentWeeks\.slice\(0, (\d+)\)/, app);
const fullTol = app.match(/uncoveredElapsedMinutes <= 1 \/ (\d+)/)?.[1];
r["const: history weeks stated in week+chart+cumulative copy"] =
Number.isFinite(historyWeeks) &&
blocks["周窗口与截止时刻"].includes(`最近 ${historyWeeks} 周`) &&
blocks["每周积累曲线与逐周列表"].includes(`最近 ${historyWeeks} 个洛杉矶周`) &&
blocks["累计覆盖与有记录周数"].includes(`最近 ${historyWeeks} 周`);
r["const: max duration days stated"] =
blocks["记录表单校验与冲突判定"].includes(`不超过 ${maxDays} 天`);
r["const: future tolerance seconds stated"] =
blocks["记录表单校验与冲突判定"].includes(`${futureMs / 1000} 秒时钟容差`);
r["const: note limit stated"] =
blocks["记录表单校验与冲突判定"].includes(`最长 ${noteMax} 字`);
r["const: entry cap stated"] =
blocks["本周记录列表与过滤"].includes(`最后 ${entryCap} 笔`);
r["const: week list cap stated"] =
blocks["每周积累曲线与逐周列表"].includes(`最近 ${weekCap} 周`);
r["const: full-coverage tolerance 1s (1/60 min) stated"] =
fullTol === "60" && blocks["已记录覆盖与覆盖状态"].includes("1 秒（1/60 分钟");
r["const: rounding code is round-minutes / 0.1h / integer pct"] =
app.includes("Math.round(minutes)") &&
app.includes("Math.round((minutes / 60) * 10) / 10") &&
app.includes("Math.round((part / whole) * 100)") &&
blocks["分类时长占比与重叠"].includes("整数百分比") &&
blocks["分类时长占比与重叠"].includes("0.1 小时");
r["const: eight categories in production and copy"] =
["工作","家庭陪伴","学习","创造","健康运动","休息睡眠","社交","其他"]
.every((c) => actions.includes(`"${c}"`)) &&
blocks["分类时长占比与重叠"].includes("八个分类");

// ---- production formulas the copy describes
r["formula: LA timezone + Monday window"] =
actions.includes('const LA_TZ = "America/Los_Angeles"') &&
actions.includes("const back = (dow + 6) % 7") &&
blocks["周窗口与截止时刻"].includes("周一 00:00 到下周一 00:00");
r["formula: week hours from actual window, not hardcoded 168"] =
actions.includes("totalHours: (endMs - startMs) / 3_600_000") &&
blocks["周窗口与截止时刻"].includes("3,600,000") &&
blocks["周窗口与截止时刻"].includes("167 或 169");
r["formula: coverage is union of clipped intervals"] =
actions.includes("const coverage = unionMinutes(clipped)") &&
blocks["已记录覆盖与覆盖状态"].includes("并集分钟数，重叠分钟只算一次");
r["formula: category raw sums + overlap difference incl same-category"] =
actions.includes("overlapMinutes: Math.max(0, categorySum - coverage)") &&
blocks["分类时长占比与重叠"].includes("同分类记录互相重叠也会计入") &&
blocks["分类时长占比与重叠"].includes("分母不是整周");
r["formula: bar width vs max category"] =
app.includes("(c.minutes / maxCatMinutes) * 100") &&
blocks["分类时长占比与重叠"].includes("本周最大分类时长");
r["formula: uncovered null before start, not-yet future only"] =
actions.includes("elapsedStarted") && actions.includes(": null;") &&
actions.includes("const notYetMinutes = Math.max(") &&
blocks["未覆盖与尚未到来"].includes("不冒充 0");
r["formula: cumulative union over all entries"] =
actions.includes("const cumulativeCoverageMinutes = unionMinutes(entries)") &&
blocks["累计覆盖与有记录周数"].includes("全部手动");
r["formula: priorities single current settings key, no targets"] =
actions.includes('eq(schema.settings.key, "priorities")') &&
blocks["自述重点与实际记录对照"].includes("不按周保存") &&
blocks["自述重点与实际记录对照"].includes("无目标小时");
r["formula: chart total gaps on no-record weeks, category gaps connectNulls=false"] =
app.includes("已记录覆盖: w.hasRecords") &&
app.includes("? Math.round((w.coverageMinutes / 60) * 10) / 10\n            : null,") &&
(app.match(/connectNulls=\{false\}/g)?? []).length === 2 &&
blocks["每周积累曲线与逐周列表"].includes("粗线不给数据点、线在此断开，不把缺失画成 0 小时") &&
blocks["每周积累曲线与逐周列表"].includes("线在此断开");
r["formula: entry list unclipped duration + exact filter"] =
app.includes("(e.endMs - e.startMs) / 60_000") &&
blocks["本周记录列表与过滤"].includes("列表时长不裁剪");
r["formula: owner-only + fixed unavailable"] =
actions.includes("ctx.viewer?.isOwner === true") &&
actions.includes('emptyDashboard("unavailable")') &&
blocks["无权查看状态"].includes("零数据") &&
blocks["账本不可用状态"].includes("未记录/无法确认");
r["formula: stale conflict zero-write base revision"] =
actions.includes('"stale_conflict"') &&
blocks["记录表单校验与冲突判定"].includes("零写入");

// ---- labels and honesty
r["labels: raw records named"] = blocks["已记录覆盖与覆盖状态"].includes("【原始记录】");
r["labels: derived values named"] = blocks["分类时长占比与重叠"].includes("【派生值】");
r["labels: self-set priorities named"] = blocks["自述重点与实际记录对照"].includes("【自设值】");
r["labels: no planned target claimed"] =
blocks["自述重点与实际记录对照"].includes("也不是带目标数值的【计划值】");
r["honesty: unrecorded calibers stated"] =
(app.match(/未记录\/无法确认/g)?? []).length >= 6;
r["honesty: dynamic missing from payload"] =
blocks["分类时长占比与重叠"].includes("missingCategories") &&
blocks["自述重点与实际记录对照"].includes("missingPriorities") &&
blocks["每周积累曲线与逐周列表"].includes("missingWeeks") &&
blocks["本周记录列表与过滤"].includes("shownEntries.length - visibleEntries.length");
r["honesty: status not color alone"] =
blocks["已记录覆盖与覆盖状态"].includes("符号与文字同时表达") &&
blocks["操作结果通知"].includes("不只靠颜色");
r["plan: DATA-PLAN records L2.1 surfaces"] =
plan.includes("13 个用户可见") && plan.includes("validate-l2-provenance.mjs");
r["no external source introduced"] =
!/fetch\(|https?:\/\//.test(app.slice(app.indexOf("function Provenance"), app.indexOf("function Provenance") + 1200));
return r;
}

const base = evaluate(appSource, actionsSource);
for (const [name, ok] of Object.entries(base)) check(name, ok);

// ---- mutation controls: each must change source and flip its check
const mutants = [
{ name: "history weeks 12->8 in production", app: appSource,
actions: actionsSource.replace("HISTORY_WEEKS = 12", "HISTORY_WEEKS = 8"),
flips: "const: history weeks stated in week+chart+cumulative copy"},
{ name: "max duration 31->7 days", app: appSource,
actions: actionsSource.replace("MAX_DURATION_MS = 31 *", "MAX_DURATION_MS = 7 *"),
flips: "const: max duration days stated"},
{ name: "full tolerance widened", app: appSource.replace("uncoveredElapsedMinutes <= 1 / 60", "uncoveredElapsedMinutes <= 1 / 6"),
actions: actionsSource, flips: "const: full-coverage tolerance 1s (1/60 min) stated"},
{ name: "entry cap 5->9", app: appSource.replace("shownEntries.slice(-5)", "shownEntries.slice(-9)"),
actions: actionsSource, flips: "const: entry cap stated"},
{ name: "chart explainer removed", app: appSource.replace('<Provenance surface="每周积累曲线与逐周列表">', "<div>"),
actions: actionsSource, flips: "surface present once: 每周积累曲线与逐周列表"},
  { name: "inference label dropped from coverage", app: appSource.replace("没记下的时间不猜测用途，本表面没有【推断值】", "没记下的时间不猜测用途"),
actions: actionsSource, flips: "surface labels inference honestly: 已记录覆盖与覆盖状态"},
{ name: "connectNulls turned on", app: appSource.replace("connectNulls={false}", "connectNulls"),
actions: actionsSource, flips: "formula: chart total gaps on no-record weeks, category gaps connectNulls=false"},
{ name: "overlap formula changed", app: appSource,
actions: actionsSource.replace("overlapMinutes: Math.max(0, categorySum - coverage)", "overlapMinutes: 0"),
flips: "formula: category raw sums + overlap difference incl same-category"},
];
for (const m of mutants) {
check(`mutant (${m.name}) changes source`, m.app!== appSource || m.actions!== actionsSource);
check(`mutant (${m.name}) flips: ${m.flips}`, evaluate(m.app, m.actions)[m.flips] === false);
}

console.log(`surfaces: ${SURFACES.length} provenance explainers`);
console.log(`validate-l2-provenance: ${passed}/${passed + failed} passed, ${failed} failed`);
if (failures.length) { for (const f of failures) console.log(` FAIL: ${f}`); process.exit(1);}
console.log("ALL CHECKS PASSED");
