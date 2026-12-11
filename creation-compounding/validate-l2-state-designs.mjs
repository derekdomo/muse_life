// L2.4 validation — independent designs for empty / loading /
// forbidden / partial / error / data-time (stale) in 创造复利.
//
// Audited surfaces & read paths (2026-12-10): the ONLY read path is
// the getDashboard query (one useQuery, no other api.* read, no
// fetch); every surface renders from that payload — nav, data-time
// line, reconciliation, week summary, partial-data section, week
// project cards, this-week entries, accumulation chart, project
// cards + stage ruler, ledger (filter + groups), add-progress and
// add-project forms, plus the whole-page loading / forbidden /
// error states. Mutation states are L2.3's contract, untouched.
//
// Method: the REAL L2.4 pure chunk is extracted verbatim from
// client/src/App.tsx and executed (read-state decision, every
// notice builder, partial items, data-time line); source wiring
// assertions pin each surface to its notice, the read-only retry,
// kept data on refetch error, and the 44px control floor; in-memory
// mutation controls must flip the audit red. No database is opened,
// no mutation triggered, no personal data read. Limitation: proves
// pure logic + wiring, not a rendered browser walk of every state
// (forbidden/error need a refused or failing server to see live).
//
// Run with: bun validate-l2-state-designs.mjs
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}
const here = new URL(".", import.meta.url).pathname;
const app = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const css = readFileSync(join(here, "client/src/theme.css"), "utf8");
const server = readFileSync(join(here, "server/src/actions.ts"), "utf8");

const chunkOf = (src) => {
  const a = src.indexOf("export type StateKind");
  const b = src.indexOf("/* ---------------- L2.1 provenance notes", a);
  if (a < 0 || b <= a) throw new Error("L2.4 chunk not found");
  return src.slice(a, b);
};
const tmp = mkdtempSync(join(tmpdir(), "space12-l24-"));
let n = 0;
async function load(code) {
  const f = join(tmp, `chunk-${++n}.ts`);
  writeFileSync(f, code);
  return import(f);
}

const base = {
  projectCount: 2, totalEntries: 3, totalStages: 2, seriesLength: 4,
  totalEvents: 5, futureCount: 0, orphanCount: 0,
  projectsWithoutEntries: [], projectsWithoutStages: [], projectsWithoutMilestone: [],
};

function auditLogic(m) {
  const bad = [];
  const eq = (name, got, want) => { if (got !== want) bad.push(`${name}:${got}!=${want}`); };
  const has = (name, text, sub) => { if (!String(text).includes(sub)) bad.push(`${name} missing ${sub}`); };
  const lacks = (name, text, sub) => { if (String(text).includes(sub)) bad.push(`${name} must not say ${sub}`); };

  // six designs: distinct symbol + label each
  const kinds = ["loading", "empty", "noMatch", "forbidden", "partial", "error", "dataTime"];
  const marks = kinds.map((k) => m.STATE_MARKS[k]);
  if (new Set(marks.map((x) => x.symbol)).size !== kinds.length) bad.push("symbols not distinct");
  if (new Set(marks.map((x) => x.label)).size !== kinds.length) bad.push("labels not distinct");

  // read-state decision: forbidden first, pending never empty,
  // error splits on kept data
  eq("forbidden", m.dashboardReadState({ isPending: false, isError: true, hasData: true, forbidden: true }), "forbidden");
  eq("loading", m.dashboardReadState({ isPending: true, isError: false, hasData: false, forbidden: false }), "loading");
  eq("errorNoData", m.dashboardReadState({ isPending: false, isError: true, hasData: false, forbidden: false }), "errorNoData");
  eq("errorWithData", m.dashboardReadState({ isPending: false, isError: true, hasData: true, forbidden: false }), "errorWithData");
  eq("ready", m.dashboardReadState({ isPending: false, isError: false, hasData: true, forbidden: false }), "ready");

  const load = m.loadingNotice(false);
  eq("loading kind", load.kind, "loading");
  for (const w of ["项目", "阶段标尺", "推进账本", "积累曲线", "不显示空态"]) has("loading", load.detail, w);
  has("refetch keeps data", m.loadingNotice(true).detail, "保留上一次");

  const forb = m.forbiddenNotice();
  eq("forbidden kind", forb.kind, "forbidden");
  has("forbidden not empty", forb.detail, "不是空账本");
  has("forbidden not error", forb.detail, "也不是读取失败");
  has("forbidden leaks nothing", forb.detail, "都不返回");

  const t = Date.UTC(2026, 11, 10, 18, 30, 5);
  const e0 = m.readErrorNotice(false, 0), e1 = m.readErrorNotice(true, t);
  has("error no-data", e0.detail, "不冒充空账本");
  has("error keeps data", e1.detail, "一条也没有清掉");
  has("error names read time", e1.detail, m.formatReadTime(t));
  for (const e of [e0, e1]) has("read-only retry", e.detail, "只读重试");

  for (const w of ["week", "projects", "form"]) {
    const x = m.emptyProjectsNotice(w);
    eq(`empty projects ${w}`, x.kind, "empty");
    has(`empty projects ${w} read ok`, x.detail, "读取成功");
  }
  has("empty ledger read ok", m.emptyLedgerNotice().detail, "读取成功");
  const tw = m.emptyThisWeekNotice(7);
  has("this week 0 vs total", tw.detail, "累计的 7 条");
  has("this week unknown", tw.detail, "页面不知道");
  const nm = m.noMatchLedgerNotice("甲", 7);
  eq("no-match kind", nm.kind, "noMatch");
  has("no-match not empty", nm.detail, "不是空账本");
  has("no-match total", nm.detail, "全部共 7 条");

  eq("chart ready", m.chartStateNotice(3, 5), null);
  eq("chart empty", m.chartStateNotice(0, 0).kind, "empty");
  const cp = m.chartStateNotice(0, 4);
  eq("chart all-future is partial", cp.kind, "partial");
  has("chart partial count", cp.detail, "4 项记录");

  // partial: complete => none; each gap named with blocked conclusion
  eq("partial none", m.partialDataItems(base).length, 0);
  eq("partial no projects", m.partialDataItems({ ...base, projectCount: 0 }).length, 0);
  const items = m.partialDataItems({
    ...base, totalEntries: 0, totalStages: 0, seriesLength: 0, totalEvents: 0,
    projectsWithoutMilestone: ["甲"],
  });
  const joined = items.join(" ");
  has("partial entries", joined, "无法判断本周是否推进");
  has("partial stages not zero", joined, "只表示未标记");
  has("partial milestone", joined, "不是你定的计划");
  const items2 = m.partialDataItems({
    ...base, futureCount: 2, orphanCount: 1,
    projectsWithoutEntries: ["乙"], projectsWithoutStages: ["乙"],
  }).join(" ");
  has("partial named project", items2, "「乙」");
  has("partial future", items2, "2 项记录日期在今天之后");
  has("partial orphan", items2, "项目已不存在");
  has("partial all-future", m.partialDataItems({ ...base, seriesLength: 0 }).join(" "), "全在未来周");

  // data time: real timestamps, no invented freshness verdict
  const line = m.dataTimeLine(t, "2026-12-10", "2026-12-09");
  has("data time read at", line, m.formatReadTime(t));
  has("data time today", line, "2026-12-10");
  has("data time last entry", line, "2026-12-09");
  has("data time no threshold", line, "没有既定的新旧阈值");
  for (const w of ["已过期", "数据新鲜", "太旧", "stale"]) lacks("data time verdict", line, w);
  has("data time no entries", m.dataTimeLine(t, "2026-12-10", null), "尚无推进记录");
  return bad;
}

function auditWiring(src, cssSrc) {
  const bad = [];
  const need = (name, sub) => { if (!src.includes(sub)) bad.push(`${name} missing: ${sub.slice(0, 60)}`); };
  // single read path
  if ((src.match(/useQuery\(/g) ?? []).length !== 1) bad.push("read paths != 1");
  need("read state decided once", "const readState = dashboardReadState({");
  need("loading surface", 'readState === "loading"');
  need("loading notice", "loadingNotice(false)");
  need("refetch notice", "loadingNotice(true)");
  need("forbidden surface", 'readState === "forbidden"');
  need("forbidden notice", "forbiddenNotice()");
  need("error no data", 'readState === "errorNoData"');
  need("error with data keeps page", 'readState === "errorWithData"');
  need("error notice kept", "readErrorNotice(true, dashboard.dataUpdatedAt)");
  need("error notice none", "readErrorNotice(false, dashboard.dataUpdatedAt)");
  if ((src.match(/只读重试/g) ?? []).length < 2) bad.push("read-only retry buttons < 2");
  if ((src.match(/void dashboard\.refetch\(\)/g) ?? []).length < 2) bad.push("retry must refetch the read query");
  need("data time line", "dashboard.dataUpdatedAt,\n              data.today,");
  need("partial section", 'aria-label="部分数据"');
  need("partial items", "partialDataItems({");
  need("week empty", 'emptyProjectsNotice("week")');
  need("projects empty", 'emptyProjectsNotice("projects")');
  need("form empty", 'emptyProjectsNotice("form")');
  need("ledger empty", "emptyLedgerNotice()");
  need("ledger no-match", "noMatchLedgerNotice(");
  need("clear filter", 'onFilterChange("all")');
  need("this-week empty", "emptyThisWeekNotice(data.totals.totalEntries)");
  need("chart state", "chartStateNotice(series.length, totalEvents)");
  need("state kind attr", "data-state={notice.kind}");
  need("symbol+label rendered", "{notice.symbol} {notice.label}");
  if (src.includes("加载中…") || src.includes(">加载失败。<")) bad.push("vague legacy prompt remains");
  if (!/button,\s*\nselect,\s*\ninput \{\s*\n\s*min-height: 44px;/.test(cssSrc)) bad.push("44px control floor missing");
  return bad;
}

const prod = await load(chunkOf(app));
const logicBad = auditLogic(prod);
check("logic: six distinct states, decision, notices, partial, data-time", logicBad.length === 0, logicBad.join("; "));
const wiringBad = auditWiring(app, css);
check("wiring: every surface on its notice, kept data, read-only retry, 44px", wiringBad.length === 0, wiringBad.join("; "));
check("server untouched contract: owner gate + fixed error category still present",
  server.includes("if (!isOwner(ctx)) return forbiddenDashboard();") &&
  server.includes('const DASHBOARD_UNAVAILABLE = "creation_dashboard_unavailable";') &&
  !/freshness|过期阈值|STALE_/.test(server));

/* mutation controls — each must flip red */
const chunk = chunkOf(app);
const mutations = [
  ["forbidden demoted below error", chunk.replace('if (q.forbidden) return "forbidden";', "")],
  ["pending renders error/empty", chunk.replace('q.isPending && !q.isError ? "loading"', 'q.isPending && !q.isError ? "errorNoData"')],
  ["refetch error drops kept data", chunk.replace('q.isError ? "errorWithData"', 'q.isError ? "errorNoData"')],
  ["all-future chart called empty", chunk.replace('stateNotice(\n      "partial",\n      "有记录，但曲线还画不出来"', 'stateNotice(\n      "empty",\n      "有记录，但曲线还画不出来"')],
  ["no-match merged into empty", chunk.replace('stateNotice(\n    "noMatch",', 'stateNotice(\n    "empty",')],
  ["missing read as zero progress", chunk.replaceAll("只表示未标记", "就是 0 进展")],
  ["invented freshness verdict", chunk.replace("不判断新旧。", "数据新鲜。")],
  ["shared symbol", chunk.replace('forbidden: { symbol: "⊘"', 'forbidden: { symbol: "∅"')],
];
for (const [name, code] of mutations) {
  if (code === chunk) { check(`mutation applied: ${name}`, false, "pattern not found"); continue; }
  const m = await load(code);
  check(`mutation flips red: ${name}`, auditLogic(m).length > 0);
}
const srcMutations = [
  ["retry removed", app.replaceAll("void dashboard.refetch()", "void 0"), css],
  ["partial section unwired", app.replace('aria-label="部分数据"', 'aria-label="x"'), css],
  ["data-time line dropped", app.replace("dashboard.dataUpdatedAt,\n              data.today,", "0, data.today,"), css],
  ["44px floor dropped", app, css.replace("min-height: 44px;\n}\n", "min-height: 32px;\n}\n")],
  ["second read path", app.replace("const dashboard = useQuery(", "const extra = useQuery({queryKey:[\"x\"],queryFn:()=>api.getDashboard({})}); const dashboard = useQuery("), css],
];
for (const [name, src, c] of srcMutations) {
  check(`mutation flips red: ${name}`, auditWiring(src, c).length > 0);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
