// L2.1 validation — 来源 / 公式·假设 / 缺失项 beside every conclusion
// surface of 创造复利， with 【原始记录】 / 【派生值】 / 【计划值】
// text labels (client presentation only; space-12 slice).
//
// Three layers:
// 1. The REAL provenance specs + line/summary builders, extracted
// verbatim from client/src/App.tsx and evaluated: every spec
// carries a kind label, value classes, source, formula/assumptions
// and missing-data handling, and the rendered lines keep all four
// plus the dynamic 当前缺失.
// 2. Wiring + source cross-locks: each audited surface (week summary,
// week project cards incl. empty state, this-week entries, chart,
// project cards incl. empty state, stage ruler, ledger,
// reconciliation, both entry forms, forbidden, load error) renders
// its ProvenanceNote inside its own component, every spec is used
// and every used id exists, and the formula facts in the copy
// still match the production code they restate (Monday week,
// first-unmarked stage position, row-count totals, 520-week chart
// cap, id-desc ledger order, duplicate identities, owner gate,
// no fetch/inference anywhere).
// 3. Behavior: the REAL getDashboard handler from
// server/src/actions.ts runs read-only against throwaway in-memory
// libsql databases (schema from drizzle/*.sql) seeded with
// synthetic rows, proving the stated formulas including the
// awkward edges the copy discloses — skipped stages do not
// advance the position, future rows count in totals but not the
// chart, an all-future ledger has an empty series, duplicates
// stay counted and are listed, the 520-week cap truncates, and a
// non-owner reads zero rows. No mutation handler is called.
//
// Mutation controls then break the kind label, the 缺失项 line, a
// surface's wiring, the chart cap in copy and in server code, and a
// spec formula; each must flip its audit red.
//
// Synthetic data only; the real app.db is never opened, no real
// refresh/sync/mutation is triggered. Limitation: this proves the
// source wiring, the copy/code agreement and the handler arithmetic,
// not a rendered browser walk of every card.
//
// Run with: bun validate-l2-provenance.mjs
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import { tmpdir} from "node:os";
import { join} from "node:path";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
if (ok) passed++;
else failures++;
console.log(`${ok? "PASS": "FAIL"}: ${name}${note? ` (${note})`: ""}`);
}

const clientSrc = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
const serverSrc = readFileSync(new URL("./server/src/actions.ts", import.meta.url), "utf8");
const cssSrc = readFileSync(new URL("./client/src/theme.css", import.meta.url), "utf8");

/* ---------------- 1. real specs + builders ---------------- */

const chunkStart = clientSrc.indexOf("export type ProvenanceSpec");
const chunkEnd = clientSrc.indexOf("function ProvenanceNote");
if (chunkStart < 0 || chunkEnd <= chunkStart) throw new Error("provenance chunk not found");
const productionCode = clientSrc.slice(chunkStart, chunkEnd);
const componentEnd = clientSrc.indexOf("\n/* ---------------- accumulation chart", chunkEnd);
const componentCode = clientSrc.slice(chunkEnd, componentEnd);

const tmp = mkdtempSync(join(tmpdir(), "space12-l21-"));
let loadCount = 0;
async function load(code) {
loadCount += 1;
const file = join(tmp, `chunk-${loadCount}.ts`);
writeFileSync(file, code);
return import(file);
}
const prod = await load(productionCode);

const EXPECTED_SPECS = [
"weekSummary",
"weekProject",
"thisWeekEntries",
"chart",
"projectCard",
"stageRuler",
"ledger",
"reconciliation",
"addProgress",
"addProject",
"forbidden",
"loadError",
];

function auditSpecs(mod) {
const problems = [];
const ids = Object.keys(mod.PROVENANCE_SPECS);
if (JSON.stringify([...ids].sort())!== JSON.stringify([...EXPECTED_SPECS].sort())) {
problems.push(`spec ids ${ids.join(",")}!= expected 12`);
}
for (const id of ids) {
const spec = mod.PROVENANCE_SPECS[id];
for (const field of ["kind", "values", "source", "formula", "missing"]) {
if (!spec[field] || spec[field].trim().length < (field === "kind"? 3: 20)) {
problems.push(`${id}.${field} empty/short`);
}
}
if (!/【(原始记录|派生值|计划值)/.test(spec.values)) problems.push(`${id} values has no text label`);
const summary = mod.provenanceSummary(spec);
if (!summary.includes("来源、公式与缺失项") ||!summary.includes(`【${spec.kind}】`)) {
problems.push(`${id} summary lost its label`);
}
const joined = mod.provenanceLines(spec, "合成缺失项").join("\n");
for (const [label, body] of [
["值别：", spec.values],
["来源：", spec.source],
["公式/假设：", spec.formula],
["缺失项：", spec.missing],
["当前缺失：", "合成缺失项"],
]) {
if (!joined.includes(label) ||!joined.includes(body)) problems.push(`${id} lines lost ${label}`);
}
if (mod.provenanceLines(spec).some((line) => line.startsWith("当前缺失"))) {
problems.push(`${id} invents a current-missing line`);
}
}
return problems;
}

const specProblems = auditSpecs(prod);
check("specs: 12 surfaces, every spec labelled with source/formula/missing lines", specProblems.length === 0, specProblems.join("; "));

/* ---------------- 2. wiring + cross-locks ---------------- */

function componentSlice(src, name) {
const start = src.search(new RegExp(`\\n(?:export\\s+)?function ${name}\\b`));
if (start < 0) return "";
const rest = src.slice(start + 1);
const next = rest.search(/\n(?:export\s+)?function \w+/);
return next < 0? src.slice(start): src.slice(start, start + 1 + next);
}

const EXPECTED_WIRING = {
StageRuler: ["stageRuler"],
ProjectCard: ["projectCard"],
AddProgressForm: ["addProgress"],
Ledger: ["ledger"],
AddProjectForm: ["addProject"],
App: [
"forbidden",
"reconciliation",
"loadError",
"weekSummary",
"weekProject",
"weekProject",
"thisWeekEntries",
"chart",
"projectCard",
],
};

function auditWiring(src, mod) {
const problems = [];
for (const [component, ids] of Object.entries(EXPECTED_WIRING)) {
const slice = componentSlice(src, component);
const used = [...slice.matchAll(/<ProvenanceNote\s+id="(\w+)"/g)].map((m) => m[1]);
if (JSON.stringify(used)!== JSON.stringify(ids)) {
problems.push(`${component} wiring ${used.join(",")}!= ${ids.join(",")}`);
}
}
const allUsed = [...src.matchAll(/<ProvenanceNote\s+id="(\w+)"/g)].map((m) => m[1]);
if (allUsed.length!== 14) problems.push(`placements ${allUsed.length}!= 14`);
for (const id of new Set(allUsed)) {
if (!mod.PROVENANCE_SPECS[id]) problems.push(`used id ${id} has no spec`);
}
for (const id of Object.keys(mod.PROVENANCE_SPECS)) {
if (!allUsed.includes(id)) problems.push(`spec ${id} never rendered`);
}
return problems;
}

const wiringProblems = auditWiring(clientSrc, prod);
check("wiring: 14 adjacent notes, each inside its own surface, specs and ids match", wiringProblems.length === 0, wiringProblems.join("; "));

// Each row: a fact the copy states, the production code that makes it
// true, and where that code lives. If either side drifts, this fails.
function auditCrossLocks(mod, client, server) {
const s = mod.PROVENANCE_SPECS;
const rows = [
["timezone America/Los_Angeles", s.weekSummary.source.includes("America/Los_Angeles"), server.includes('const TZ = "America/Los_Angeles";')],
["Monday week start", s.weekSummary.source.includes("周一至周日"), server.includes("const sinceMonday = (dow + 6) % 7;")],
["week end is Monday+6, inclusive", s.weekSummary.formula.includes("周一至周日内"), server.includes("const weekEnd = shiftDay(weekStart, 6);") && server.includes("date >= weekStart && date <= weekEnd")],
["this-week count is entries only", s.weekSummary.formula.includes("阶段标记不进这个数"), server.includes("thisWeekCount: entries.filter((e) => inThisWeek(e.date)).length")],
["totals are row counts", s.weekSummary.formula.includes("推进记录行数 + 阶段日期行数"), server.includes("totalEvents: entryRows.length + stageRows.length") && server.includes("totalStagesReached: stageRows.length")],
["active weeks from chart series", s.weekSummary.formula.includes("当周新增大于 0 的周数"), server.includes("activeWeeks: series.filter((p) => p.newCount > 0).length")],
["stage position is first unmarked", s.projectCard.formula.includes("第一个未标记阶段的位置"), server.includes("STAGE_KEYS.findIndex((k) => !reached.has(k))")],
["skipped stage disclosed", s.weekProject.formula.includes("跳着标记"), server.includes("firstUnreached === -1 ? STAGE_KEYS.length : firstUnreached")],
["last entry is max date", s.projectCard.formula.includes("最大日期，不是最近写入"), server.includes("orderBy(asc(schema.progressEntries.date), asc(schema.progressEntries.id))")],
["520-week chart cap", s.chart.formula.includes("520") || s.chart.source.includes("520"), server.includes("i < 520 && cursor <= weekStart")],
["chart stops at current week", s.chart.missing.includes("本周之后的未来周不画"), server.includes("cursor <= weekStart")],
["all-future empty chart disclosed", s.chart.missing.includes("全部事件都在未来周时曲线为空"), client.includes("还没有记录。标下第一个阶段")],
["ledger is id-desc write order", s.ledger.formula.includes("记录编号从大到小"), server.includes(".sort((a, b) => b.id - a.id)")],
["this-week entries capped at 5", s.thisWeekEntries.formula.includes("最近写入的 5 条"), client.includes("data.thisWeekEntries.slice(0, 5)")],
["evidence link rule", s.ledger.formula.includes("无空格的 http(s)://"), client.includes("/^https?:\\/\\/\\S+$/")],
["duplicate progress identity excludes note", s.reconciliation.formula.includes("备注不算在内"), server.includes("`${e.projectId}|${e.date}|${e.description}|${e.evidence}`")],
["duplicate stage identity", s.reconciliation.formula.includes("项目 + 阶段"), server.includes("`${s.projectId}|${s.stage}`")],
["date format-only validation", s.stageRuler.missing.includes("只校验格式"), server.includes("const dateKeyRe = /^\\d{4}-\\d{2}-\\d{2}$/;")],
["ruler display is latest duplicate row", s.stageRuler.formula.includes("最晚写入一行的日期"), client.includes("new Map(project.stages.map((s) => [s.stage, s.date]))")],
["owner gate before data", s.forbidden.source.includes("根本不读数据库"), server.includes("return ctx.viewer?.isOwner === true;") && server.includes("if (!isOwner(ctx)) return forbiddenDashboard();")],
["fixed load-error category", s.loadError.formula.includes("固定类别"), server.includes('const DASHBOARD_UNAVAILABLE = "creation_dashboard_unavailable";')],
["no inference/estimate/score", s.weekSummary.values.includes("没有推断值、估算值或评分"),!/ctx\.inference|fetch\(|spawnTask/.test(server)],
["evidence never verified", s.addProgress.missing.includes("证据真伪不核验"),!/(^|[^a-zA-Z])fetch\(/.test(server + client)],
["duration never converted", s.addProgress.formula.includes("永不折算"), server.includes("Never converted into value or") || client.includes("只作备注，不折算进度")],
["new project starts 0/5, name not deduped", s.addProject.formula.includes("不会自动标「构思」") && s.addProject.formula.includes("同名可以并存"), server.includes("addProject: defineAction({") &&!server.includes("eq(schema.projects.name")],
["unknowns stated, not invented", [s.ledger, s.stageRuler, s.forbidden, s.loadError, s.reconciliation].every((x) => (x.missing + x.formula).includes("未知") || x.missing.includes("不知道")), true],
];
return rows.filter(([, copy, code]) =>!(copy && code)).map(([name, copy, code]) => `${name} (copy=${copy} code=${code})`);
}

const crossProblems = auditCrossLocks(prod, clientSrc, serverSrc);
check("cross-locks: every stated formula still matches production code", crossProblems.length === 0, crossProblems.join("; "));

check(
"visible labels: hero 【派生值】, milestone 【计划值】/【派生值】, entry 【原始记录】",
clientSrc.includes("本周新增可验证产出（条）【派生值】") &&
(clientSrc.match(/"【计划值】" : "【派生值】"/g)?? []).length === 2 &&
componentSlice(clientSrc, "EntryCard").includes("【原始记录】"),
);
check(
"note component is read-only presentation (details/summary, no api/mutation/click)",
componentCode.includes("<details") &&
componentCode.includes("<summary>") &&
!/api\.|useMutation|onClick|fetch\(/.test(componentCode + productionCode),
);
check(
"css: 44px summary target, text label not colour-only, focus ring covers summary",
/\.provenance-note > summary \{[^}]*min-height: 44px/.test(cssSrc) && cssSrc.includes("summary:focus-visible"),
);
check(
"dynamic 当前缺失 wired on data surfaces (not static-only)",
(clientSrc.match(/missingNow=/g)?? []).length >= 11,
`missingNow=${(clientSrc.match(/missingNow=/g)?? []).length}`,
);

/* ---------------- 3. real getDashboard, synthetic rows ---------------- */

const { Actions} = await import("./server/src/actions.ts");
const schema = await import("./server/src/schema.ts");
const { createClient} = await import("@libsql/client");
const { drizzle} = await import("drizzle-orm/libsql");

const TZ = "America/Los_Angeles";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date());
function shiftDay(key, delta) {
const [y, m, d] = key.split("-").map(Number);
const dt = new Date(Date.UTC(y, m - 1, d + delta));
return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}
function weekStartOf(key) {
const [y, m, d] = key.split("-").map(Number);
return shiftDay(key, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7));
}
const ws = weekStartOf(today);

async function makeDb() {
const client = createClient({ url: ":memory:"});
const dir = new URL("./drizzle/", import.meta.url);
for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
for (const stmt of readFileSync(new URL(file, dir), "utf8").split("--> statement-breakpoint")) {
if (stmt.trim()) await client.execute(stmt.trim());
}
}
return { client, db: drizzle(client, { schema})};
}

async function dashboard(db, viewer = { id: "owner-1", isOwner: true}) {
let dbCalls = 0;
const ctx = {
slug: "space-12-validate-l21",
invocationId: "validate-l21",
spaceDir: "",
viewer,
db: () => {
dbCalls += 1;
return db;
},
invalidateQueries: () => {},
};
const res = await Actions.getDashboard.handler(ctx, Actions.getDashboard.request.parse({}));
Actions.getDashboard.response.parse(res);
return { res, dbCalls};
}

const seedProject = (c, name, note, next) =>
c.execute({ sql: "INSERT INTO projects (name, note, next_milestone, created_at) VALUES (?,?,?, 1)", args: [name, note, next]});
const seedStage = (c, projectId, stage, date) =>
c.execute({ sql: "INSERT INTO project_stages (project_id, stage, date, created_at) VALUES (?,?,?, 1)", args: [projectId, stage, date]});
const seedEntry = (c, projectId, date, description, evidence, note = null) =>
c.execute({
sql: "INSERT INTO progress_entries (project_id, date, description, evidence, note, created_at) VALUES (?,?,?,?,?, 1)",
args: [projectId, date, description, evidence, note],
});

// Scenario A: skipped stage, Sunday entry, duplicates, future row.
{
const { client, db} = await makeDb();
await seedProject(client, "合成项目甲", "合成备注", "合成下一里程碑");
await seedProject(client, "合成项目乙", null, null);
await seedEntry(client, 1, ws, "合成产出本周一", "合成证据一"); // e1 this week
await seedEntry(client, 1, shiftDay(ws, 6), "合成产出本周日", "合成证据二"); // e2 Sunday, still this week
await seedEntry(client, 1, shiftDay(ws, -7), "合成产出上周", "合成证据三"); // e3
await seedEntry(client, 1, shiftDay(ws, -7), "合成产出上周", "合成证据三", "备注不同也算重复"); // e4 legacy dup
await seedEntry(client, 1, shiftDay(ws, 14), "合成产出未来", "合成证据四"); // e5 future week
await seedEntry(client, 2, shiftDay(ws, -21), "合成产出三周前", "合成证据五"); // e6
await seedStage(client, 1, "shipped", shiftDay(ws, -14)); // skipped idea/first_version
await seedStage(client, 2, "idea", shiftDay(ws, -21));
await seedStage(client, 2, "idea", shiftDay(ws, -20)); // legacy dup stage
const { res} = await dashboard(db);
const p1 = res.projects.find((p) => p.id === 1);
check("behavior: week window Monday..Sunday inclusive (Sunday counts)", res.weekStart === ws && res.totals.thisWeekCount === 2, `ws=${res.weekStart} n=${res.totals.thisWeekCount}`);
check("behavior: totals are row counts incl. duplicates and future", res.totals.totalEntries === 6 && res.totals.totalStagesReached === 3 && res.totals.totalEvents === 9);
check("behavior: skipped stage does not advance position (0/5, next=构思)", p1.currentStageIndex === 0 && p1.nextStage === "idea" && p1.stages.length === 1);
check("behavior: 最近一条 is max date (the future row), entryCount counts all rows", p1.lastEntryDate === shiftDay(ws, 14) && p1.entryCount === 5 && p1.thisWeekCount === 2);
const last = res.series[res.series.length - 1];
check(
"behavior: chart excludes future weeks, two lines counted separately",
res.series.length === 4 && last.weekStart === ws && last.cumulativeEntries === 5 && last.cumulativeStages === 3 && res.totals.activeWeeks === 4,
`points=${res.series.length} entries=${last?.cumulativeEntries} stages=${last?.cumulativeStages}`,
);
check(
"behavior: duplicates listed (progress identity ignores note, stage identity) and still counted",
res.reconciliation.length === 2 &&
res.reconciliation.some((g) => g.kind === "progress" && g.count === 2) &&
res.reconciliation.some((g) => g.kind === "stage" && g.count === 2),
);
check(
"behavior: ledger order is write order (id desc), this-week list likewise",
JSON.stringify(res.entries.map((e) => e.id)) === JSON.stringify([6, 5, 4, 3, 2, 1]) &&
JSON.stringify(res.thisWeekEntries.map((e) => e.id)) === JSON.stringify([2, 1]),
);
const refused = await dashboard(db, { id: "someone-else", isOwner: false});
check("behavior: non-owner gets empty forbidden dashboard, zero DB access", refused.res.forbidden === true && refused.res.projects.length === 0 && refused.dbCalls === 0);
}

// Scenario B: everything in a future week — empty series, nonzero totals.
{
const { client, db} = await makeDb();
await seedProject(client, "合成未来项目", null, null);
await seedEntry(client, 1, shiftDay(ws, 14), "合成未来产出", "合成证据");
const { res} = await dashboard(db);
check("behavior: all-future ledger renders empty chart despite totalEvents=1", res.series.length === 0 && res.totals.totalEvents === 1 && res.totals.activeWeeks === 0 && res.totals.thisWeekCount === 0);
}

// Scenario C: empty ledger, gap weeks stay flat.
{
const { client, db} = await makeDb();
const empty = (await dashboard(db)).res;
check("behavior: empty ledger is zeros and no series (nothing invented)", empty.totals.totalEvents === 0 && empty.series.length === 0 && empty.projects.length === 0);
await seedProject(client, "合成间隔项目", null, null);
await seedEntry(client, 1, shiftDay(ws, -21), "合成旧产出", "合成证据");
await seedEntry(client, 1, ws, "合成新产出", "合成证据二");
const { res} = await dashboard(db);
check(
"behavior: gap weeks stay in the series flat with 0 new",
res.series.length === 4 && res.series[1].newCount === 0 && res.series[2].newCount === 0 && res.series[1].cumulativeEntries === 1 && res.totals.activeWeeks === 2,
);
}

// Scenario D: 520-week cap truncates before the current week.
{
const { client, db} = await makeDb();
await seedProject(client, "合成长线项目", null, null);
await seedEntry(client, 1, shiftDay(ws, -600 * 7), "合成远古产出", "合成证据");
await seedEntry(client, 1, ws, "合成本周产出", "合成证据二");
const { res} = await dashboard(db);
check(
"behavior: chart capped at 520 weeks from the first event",
res.series.length === 520 && res.series[res.series.length - 1].weekStart!== ws && res.totals.totalEntries === 2,
`points=${res.series.length}`,
);
}

/* ---------------- 4. mutation controls ---------------- */

async function mutation(name, run) {
let red = false;
try {
red = (await run()).length > 0;
} catch {
red = true;
}
check(`mutation flips red: ${name}`, red);
}

await mutation("kind label removed from summary builder", async () =>
auditSpecs(await load(productionCode.replace("· 【${spec.kind}】", ""))),
);
await mutation("缺失项 line dropped from line builder", async () =>
auditSpecs(await load(productionCode.replace("`缺失项：${spec.missing}`,", ""))),
);
await mutation("a spec formula emptied", async () =>
auditSpecs(await load(productionCode.replace(/formula:\n\s+"事件按其记录日期[^"]*",/, 'formula: "",'))),
);
await mutation("chart note unwired from App", async () =>
auditWiring(clientSrc.replace('id="chart"', 'id="ledger"'), prod),
);
await mutation("stage ruler note deleted", async () =>
auditWiring(clientSrc.replace('id="stageRuler"', 'id="chart"'), prod),
);
await mutation("chart cap changed in server code only", async () =>
auditCrossLocks(prod, clientSrc, serverSrc.replace("i < 520", "i < 999")),
);
await mutation("stage position formula changed in server code only", async () =>
auditCrossLocks(prod, clientSrc, serverSrc.replace("STAGE_KEYS.findIndex((k) => !reached.has(k))", "reached.size")),
);
await mutation("copy stops disclosing the 520 cap", async () => {
const mod = await load(productionCode.replaceAll("520", "很多"));
return auditCrossLocks(mod, clientSrc, serverSrc);
});

rmSync(tmp, { recursive: true, force: true});
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0? 0: 1);
