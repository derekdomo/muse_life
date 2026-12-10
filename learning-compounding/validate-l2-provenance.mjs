// L2.1 validation — 「结论旁能查看来源、公式/假设和缺失项；推断值与
// 原始值使用不同标签。」(space-10 学习复利 slice, 2026-12-10)
//
// Evaluates the REAL provenance specs + line/summary/missing builders
// extracted verbatim from client/src/App.tsx, then checks:
// - every spec carries a kind label, / value
// classes, source + window, the formula/assumptions the code
// actually runs, and missing-data handling; rendered lines keep
// all four plus the dynamic 当前缺失;
// - the wiring table: each audited surface （复利总账/页签徽标、发生
// 时间曲线、挑一条去用+回执、技能资产行、技能卡、批次转化率折叠与
// 明细、输入账本、技能管理） renders its ProvenanceNote inside its
// own component, every spec is used and every used id exists;
// - formula facts in the copy still match production code (streak
// today/yesterday rule, totals/rate/minutes arithmetic, 3700-day
// series cap ending today, today-29 cohort window and cutoffs,
// id-descending order behind 挑一条去用 and 「最近已转化」, preset
// skills, format-only date check, integer-percent rounding);
// - the note is read-only presentation (no api/mutation in the
// chunk or component) with a 44px summary touch target;
// - mutation controls: dropping the kind label, the 来源 line, the
// 缺失项 line, a surface's wiring, a restated constant, or the
// 当前缺失 fallback each flips the matching check red.
//
// No server action, mutation or real data is touched; the real
// app.db is never opened. Run with: node validate-l2-provenance.mjs
import { readFileSync} from "node:fs";
import { stripTypeScriptTypes} from "node:module";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const clientSrc = read("./client/src/App.tsx");
const serverSrc = read("./server/src/actions.ts");

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
if (ok) passed++;
else failures++;
console.log(`${ok? "PASS": "FAIL"}: ${name}${note? ` (${note})`: ""}`);
}

const chunkStart = clientSrc.indexOf("export type ProvenanceSpec");
const chunkEnd = clientSrc.indexOf("function ProvenanceNote");
if (chunkStart < 0 || chunkEnd <= chunkStart) throw new Error("provenance chunk not found");
const productionCode = clientSrc.slice(chunkStart, chunkEnd).replace(/^export /gm, "");
const componentEnd = clientSrc.indexOf("\n/* ---------------- charts", chunkEnd);
const componentCode = clientSrc.slice(chunkEnd, componentEnd);

function load(code) {
return new Function(
`${stripTypeScriptTypes(code)}\nreturn { PROVENANCE_SPECS, provenanceLines, provenanceSummary, joinMissing};`,
)();
}
const prod = load(productionCode);

const EXPECTED = ["totals", "curve", "actionCard", "skillRows", "skillCard", "cohort", "ledger", "skillManager"];

// --- spec / line audit (reused verbatim by the mutation controls) ---
function auditSpecs(p) {
const out = {};
const specs = p.PROVENANCE_SPECS;
out["specs: exactly the 8 audited surfaces"] =
JSON.stringify(Object.keys(specs).sort()) === JSON.stringify([...EXPECTED].sort());
out["specs: every spec has kind/values/source/formula/missing, none trivial"] =
EXPECTED.every((id) => {
const s = specs[id];
return s && s.kind.length >= 3 && [s.values, s.source, s.formula, s.missing]
.every((t) => typeof t === "string" && t.length >= 40);
});
out["specs: values carry / text labels, kind agrees"] =
EXPECTED.every((id) => {
const s = specs[id];
return (s.values.includes("") || s.values.includes("")) &&
(!s.kind.includes("原始记录") || s.values.includes("")) &&
(!s.kind.includes("派生值") || s.values.includes(""));
});
out["specs: no invented inferred/planned values are claimed"] =
specs.totals.values.includes("没有推断值或计划值") &&
specs.actionCard.values.includes("没有推荐分") &&
specs.skillCard.values.includes("不是系统计划值");
out["lines: rendered note keeps 值别/来源/公式·假设/缺失项 + 当前缺失"] =
EXPECTED.every((id) => {
const lines = p.provenanceLines(specs[id], "合成缺失示例");
return lines.length === 5 &&
lines[0].startsWith("值别：") && lines[1].startsWith("来源：") &&
lines[2].startsWith("公式/假设：") && lines[3].startsWith("缺失项：") &&
lines[4] === "当前缺失：合成缺失示例" &&
p.provenanceLines(specs[id]).length === 4;
});
out["summary: 来源、公式与缺失项 + kind as text"] =
EXPECTED.every((id) =>
p.provenanceSummary(specs[id]) === `来源、公式与缺失项 · 【${specs[id].kind}】`);
out["joinMissing: keeps applicable parts, honest empty fallback"] =
p.joinMissing([null, "甲", "", "乙"]) === "甲；乙" &&
p.joinMissing([null, ""]) === "无已知的";
return out;
}

// --- wiring: each note inside its own component --------------------
function slice(src, from, to) {
const a = src.indexOf(from);
const b = to? src.indexOf(to, a + 1): src.length;
return a < 0 || b < 0? "": src.slice(a, b);
}
function auditWiring(app) {
const out = {};
const parts = {
skillCard: slice(app, "function SkillCard", "function QuickAdd"),
actionCard: slice(app, "function ActionCard", "function CohortView"),
cohort: slice(app, "function CohortFold", "function ConvertForm"),
ledger: slice(app, "function Ledger(", "function SkillManager"),
skillManager: slice(app, "function SkillManager", "export function App"),
app: slice(app, "export function App", null),
};
out["wiring: skill card carries its note"] = parts.skillCard.includes('id="skillCard"');
out["wiring: 挑一条去用 carries its note"] = parts.actionCard.includes('id="actionCard"');
out["wiring: cohort fold+detail share one adjacent note"] =
parts.cohort.includes('id="cohort"') && parts.cohort.includes("<CohortView");
out["wiring: ledger carries its note"] = parts.ledger.includes('id="ledger"');
out["wiring: skill manager carries its note"] = parts.skillManager.includes('id="skillManager"');
out["wiring: overview totals/curve/skill rows each carry a note"] =
['id="totals"', 'id="curve"', 'id="skillRows"'].every((n) => parts.app.includes(n));
const used = [...app.matchAll(/<ProvenanceNote\s+id="(\w+)"/g)].map((m) => m[1]);
out["wiring: every spec used exactly once, no unknown id"] =
JSON.stringify([...used].sort()) === JSON.stringify([...EXPECTED].sort());
out["wiring: every note passes a dynamic 当前缺失"] =
(app.match(/missingNow=\{joinMissing\(/g)?? []).length === EXPECTED.length;
return out;
}

// --- cross-locks: copy restates the production formulas ------------
function auditFormulas(p, app, server) {
const s = p.PROVENANCE_SPECS;
const out = {};
const lock = (name, code, copy) => { out[name] = code && copy;};
lock("formula: streak = today, else yesterday, else 0",
server.includes("const yesterday = shiftDay(today, -1);") &&
server.includes("if (dates.has(yesterday)) return streakEndingAt(dates, yesterday);"),
s.totals.formula.includes("从今天（今天没记则从昨天）") && s.totals.formula.includes("为 0"));
lock("formula: totals rate/minutes/unconverted arithmetic",
server.includes("inputRows.length > 0 ? totalConverted / inputRows.length : null") &&
server.includes("sum + (r.minutes ?? 0)") &&
server.includes("unconvertedCount: inputRows.length - totalConverted") &&
server.includes("activeDays: allDates.size"),
s.totals.formula.includes("累计转化 ÷ 累计输入") &&
s.totals.formula.includes("时长未知的行不计入、0 分计 0") &&
s.curve.formula.includes("不同输入日期的个数"));
lock("formula: series ends today, 3700-day cap, conversion LA day",
server.includes("i < 3700 && cursor <= today") &&
server.includes("bump(convKey).converted += 1") &&
server.includes("const convKey = laDateKey(row.convertedAt);"),
s.curve.source.includes("3700 天") && s.curve.formula.includes("首次转化时刻的洛杉矶日") &&
s.curve.missing.includes("不进曲线"));
lock("formula: cohort today-29 window, cutoffs, null denominator",
server.includes("shiftDay(today, -29)") &&
server.includes("r.date >= windowStart && r.date <= asOf") &&
server.includes("laDateKey(r.convertedAt) <= asOf") &&
server.includes("inWindow.length > 0 ? converted / inWindow.length : null"),
s.cohort.source.includes("往前 29 天至今天、共 30 天") &&
s.cohort.formula.includes("无法计算") && s.cohort.formula.includes("被排除"));
lock("formula: per-skill rate and last input date",
server.includes("mine.length > 0 ? convertedCount / mine.length : null") &&
server.includes("mine[mine.length - 1]?.date"),
s.skillRows.formula.includes("已转化行数 ÷ 该技能输入行数") &&
s.skillRows.formula.includes("最大的输入日期"));
lock("formula: id-descending order behind pick + 最近已转化",
server.includes(".sort((a, b) => b.id - a.id)") &&
app.includes("pending[pickIdx % pending.length]") &&
app.includes("filter((r) => r.converted).slice(0, 3)"),
s.actionCard.formula.includes("跳过次数 mod 条数") &&
s.actionCard.formula.includes("不是按转化时间排序") &&
s.actionCard.formula.includes("没有评分、推荐或随机算法"));
lock("formula: integer-percent rounding, 无法计算, logged-today",
app.includes("Math.round(rate * 100)") && app.includes('"无法计算"') &&
app.includes("data.inputs.some((r) => r.date === data.today)"),
s.totals.formula.includes("四舍五入到整数") &&
s.totals.formula.includes("存在输入日等于今天的行"));
lock("formula: format-only date check, unrecorded recorder",
server.includes("const dateKeyRe = /^\\d{4}-\\d{2}-\\d{2}$/;") &&
!server.includes("recordedBy") &&!server.includes("enteredBy"),
s.totals.missing.includes("只校验日期格式") &&
s.ledger.missing.includes("是谁录入的（本人还是 Muse 代记）未记录"));
lock("formula: preset skills and delete-keeps-rows",
server.includes('name: "单板 Snowboard"') && server.includes('name: "AI / 多智能体工作流"') &&
server.includes(".set({ skillId: null })"),
s.skillManager.source.includes("预置过两个技能") &&
s.skillManager.formula.includes("账本行保留"));
lock("formula: ledger status/search/grouping rules",
app.includes("row.converted ?") && app.includes("row.attemptStartedAt ?") &&
app.includes("r.topic.toLowerCase().includes(q)") &&
app.includes("a.date === b.date ? b.id - a.id"),
s.ledger.formula.includes("转化时刻非空 = 已转化") &&
s.ledger.formula.includes("小写子串匹配"));
return out;
}

for (const [name, ok] of Object.entries({
...auditSpecs(prod),
...auditWiring(clientSrc),
...auditFormulas(prod, clientSrc, serverSrc),
})) check(name, ok);

check("note: read-only presentation, no api/mutation in chunk or component",
!/api\.|useMutation|mutate/.test(productionCode + componentCode));
check("note: native details/summary with 44px touch target",
componentCode.includes("<details") && componentCode.includes("<summary") &&
componentCode.includes("min-h-[44px]") && componentCode.includes("data-provenance={id}"));

// --- mutation controls: break one thing, the named check must flip -
function mutation(name, target, results, changed) {
const flipped = results[target] === false;
check(`mutation: ${name}`, changed && flipped,
changed? (flipped? "check flipped": "check did NOT flip"): "mutation was a no-op");
}
const mutateCode = (from, to) => {
const code = productionCode.replace(from, to);
return { code, changed: code!== productionCode};
};
{
const m = mutateCode(" · 【${spec.kind}】", "");
mutation("summary loses the kind label", "summary: 来源、公式与缺失项 + kind as text",
auditSpecs(load(m.code)), m.changed);
}
{
const m = mutateCode("`来源：${spec.source}`,", "");
mutation("来源 line dropped", "lines: rendered note keeps 值别/来源/公式·假设/缺失项 + 当前缺失",
auditSpecs(load(m.code)), m.changed);
}
{
const m = mutateCode("`缺失项：${spec.missing}`,", "");
mutation("缺失项 line dropped", "lines: rendered note keeps 值别/来源/公式·假设/缺失项 + 当前缺失",
auditSpecs(load(m.code)), m.changed);
}
{
const m = mutateCode('"无已知的"', '""');
mutation("当前缺失 fallback blanked", "joinMissing: keeps applicable parts, honest empty fallback",
auditSpecs(load(m.code)), m.changed);
}
{
const m = mutateCode("3700 天", "365 天");
mutation("copy restates a wrong series cap", "formula: series ends today, 3700-day cap, conversion LA day",
auditFormulas(load(m.code), clientSrc, serverSrc), m.changed);
}
{
const broken = clientSrc.replace('id="curve"', 'id="totals"');
mutation("curve note unwired", "wiring: overview totals/curve/skill rows each carry a note",
auditWiring(broken), broken!== clientSrc);
}
{
const brokenServer = serverSrc.replace("shiftDay(today, -29)", "shiftDay(today, -30)");
mutation("server cohort window drifts from copy",
"formula: cohort today-29 window, cutoffs, null denominator",
auditFormulas(prod, clientSrc, brokenServer), brokenServer!== serverSrc);
}

console.log(`\n${passed} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
