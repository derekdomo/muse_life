// L2.4 validation — 「空态、加载、无权限、部分数据、错误和 stale 都有
// 独立设计，不复用模糊的通用提示。」(space-10 学习复利 slice, 2026-12-10)
//
// Audited surfaces / read paths: the app has exactly ONE read
// (getDashboard via one useQuery); tabs, totals, occurrence-time
// curve, 挑一条去用 + receipt + recent-converted, skill rows/card +
// sparkline, cohort fold/view, ledger list, quick-add skill list and
// the skill manager all render from that one response. The nine
// writes keep their L2.3 saving/saved/error machine (asserted there,
// untouched here).
//
// This file EXECUTES the real pure state functions extracted verbatim
// from client/src/App.tsx (L2.4-PURE markers) and asserts:
//   - six classes, each its own symbol + Chinese label (loading ⟳,
//     true empty ○ with ⊘ filter-no-match kept separate, forbidden
//     ⛔, partial ◑, error ⚠, read-time ◷), never color alone;
//   - loading names what is being read and wins before any data (no
//     fake empty flash); a background refetch keeps the old data;
//   - true empties say the read succeeded and the named thing is
//     really absent, distinct from filter/search misses;
//   - forbidden is its own screen: not empty, not a failure, no
//     restricted data and no write entry points;
//   - partial data still shows what exists, names each gap and the
//     conclusion it blocks, and never counts missing as 0 / 0%;
//   - a read error distinguishes no-old-data from has-old-data,
//     keeps earlier data on screen, and offers read-only retry;
//   - stale: no pre-existing threshold exists in this app, so only
//     the real read timestamp is shown, no freshness verdict invented;
//   - controls >= 44px; presentation only (one query, nine writes,
//     no new data source).
// Mutation controls break one wire at a time and must flip red.
// No server action, mutation or real data is touched.
// Run with: node validate-l2-state-designs.mjs
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("./client/src/App.tsx");
const css = read("./client/src/theme.css");
const server = read("./server/src/actions.ts");

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

function loadPure(src) {
  const a = src.indexOf("// L2.4-PURE-START");
  const b = src.indexOf("// L2.4-PURE-END");
  if (a < 0 || b <= a) throw new Error("L2.4 pure chunk not found");
  const code = src.slice(a, b).replace(/^export /gm, "");
  return new Function(
    `${stripTypeScriptTypes(code)}\nreturn { STATE_DESIGNS, readPhase, loadingCopy, readErrorCopy, forbiddenCopy, EMPTY_COPY, ledgerListState, actionEmptyState, totalsPartialGaps, skillPartialGaps, cohortPartialGaps, formatReadAt, readAtCopy };`,
  )();
}

function runChecks(appSrc, cssSrc, serverSrc) {
  const out = {};
  const count = (s, n) => s.split(n).length - 1;
  let p;
  try { p = loadPure(appSrc); } catch { return { "pure chunk loads": false }; }

  // Inventory: one read path, writes untouched.
  const actions = [...serverSrc.matchAll(/^  (\w+): defineAction\(/gm)].map((m) => m[1]);
  out["inventory: exactly one read (getDashboard, one useQuery), nine writes"] =
    actions.includes("getDashboard") && actions.length === 10 &&
    count(appSrc, "useQuery({") === 1 && count(appSrc, "useMutation({") === 9 &&
    appSrc.includes('queryFn: () => api.getDashboard({})');

  // Six independent designs (+ no-match split from empty).
  const d = p.STATE_DESIGNS;
  const kinds = ["loading", "empty", "noMatch", "forbidden", "partial", "error", "readAt"];
  out["designs: every class has its own symbol + Chinese label"] =
    kinds.every((k) => d[k] && d[k].symbol && /[一-鿿]{2,}/.test(d[k].label)) &&
    new Set(kinds.map((k) => d[k].symbol)).size === kinds.length &&
    new Set(kinds.map((k) => d[k].label)).size === kinds.length;

  // Phase logic, executed.
  out["loading: pending without data is loading, never a fake empty"] =
    p.readPhase({ isPending: true, isError: false, hasData: false, forbidden: false }) === "loading" &&
    appSrc.includes('phase === "loading"') && appSrc.includes("loadingCopy(false)");
  out["loading: copy names what is read; refetch keeps old data named"] =
    p.loadingCopy(false).includes("学习账本、技能与转化统计") &&
    p.loadingCopy(false).includes("不下「没有记录」的结论") &&
    p.loadingCopy(true).includes("保留上一次读到的数据") &&
    appSrc.includes("dashboard.isFetching") && appSrc.includes("loadingCopy(true)");
  out["forbidden: own phase, ahead of data"] =
    p.readPhase({ isPending: false, isError: false, hasData: true, forbidden: true }) === "forbidden";
  out["error: no old data vs has old data are different screens"] =
    p.readPhase({ isPending: false, isError: true, hasData: false, forbidden: false }) === "errorNoData" &&
    p.readPhase({ isPending: false, isError: true, hasData: true, forbidden: false }) === "data" &&
    p.readPhase({ isPending: false, isError: false, hasData: true, forbidden: false }) === "data";
  out["error: copy distinguishes, keeps old data, read-only retry, not empty"] =
    p.readErrorCopy(true) !== p.readErrorCopy(false) &&
    p.readErrorCopy(true).includes("保留的是上一次成功读到的数据") &&
    p.readErrorCopy(true).includes("不当作最新") &&
    p.readErrorCopy(false).includes("不等于账本是空的") &&
    [true, false].every((v) => p.readErrorCopy(v).includes("重试只重新读取，不写入")) &&
    appSrc.includes("readErrorCopy(true)") && appSrc.includes("readErrorCopy(false)") &&
    count(appSrc, "void dashboard.refetch()") === 2 &&
    count(appSrc, "↻ 只读重试（重新读取）") === 2;
  out["error: old data is not hidden behind isError any more"] =
    !appSrc.includes("dashboard.isError || !data") && appSrc.includes('phase === "errorNoData"');

  // Forbidden screen: no data fields, no controls.
  const fStart = appSrc.indexOf('if (phase === "forbidden")');
  const fBlock = fStart >= 0 ? appSrc.slice(fStart, appSrc.indexOf("\n  return (", fStart)) : "";
  out["forbidden: not empty/failure, leaks no data, no write entries"] =
    p.forbiddenCopy().includes("这不是账本为空，也不是读取失败") &&
    p.forbiddenCopy().includes("受限数据不在本页显示") &&
    fBlock.includes("forbiddenCopy()") && !fBlock.includes("<button") &&
    !/data\.(inputs|skills|totals|series)/.test(fBlock);

  // True empties vs filter misses, executed.
  out["empty: every surface copy says the read succeeded"] =
    ["totals", "curve", "skillCard", "skillsOverview", "skillManager", "quickAddSkills", "cohort", "ledger", "actionNoInputs", "actionAllConverted"]
      .every((k) => (p.EMPTY_COPY[k] ?? "").includes("读取成功")) &&
    p.EMPTY_COPY.totals.includes("不是 0%") && p.EMPTY_COPY.cohort.includes("不是 0% 或 100%");
  const le = p.ledgerListState(0, 0), ln = p.ledgerListState(7, 0);
  out["empty vs no-match: ledger splits empty book from filter miss"] =
    le.kind === "empty" && ln.kind === "noMatch" &&
    ln.text.includes("账本共 7 条") && ln.text.includes("账本本身不是空的") &&
    p.ledgerListState(7, 3) === null &&
    appSrc.includes("ledgerListState(data.inputs.length, filtered.length)");
  out["empty vs no-match: 挑一条去用 splits no inputs / filter miss / all converted"] =
    p.actionEmptyState({ totalInputs: 0, totalPending: 0, filterActive: false, hasConverted: false }).kind === "empty" &&
    p.actionEmptyState({ totalInputs: 9, totalPending: 4, filterActive: true, hasConverted: true }).kind === "noMatch" &&
    p.actionEmptyState({ totalInputs: 9, totalPending: 4, filterActive: true, hasConverted: true }).text.includes("还有 4 条待转化") &&
    !p.actionEmptyState({ totalInputs: 9, totalPending: 4, filterActive: true, hasConverted: false }).text.includes("下面是最近的已转化记录") &&
    p.actionEmptyState({ totalInputs: 9, totalPending: 0, filterActive: true, hasConverted: true }).kind === "empty" &&
    appSrc.includes("actionEmptyState({");
  out["empty: all audited surfaces wired (totals/curve/sparkline/skill/skills/manager/quick-add/cohort)"] =
    ["EMPTY_COPY.totals", "EMPTY_COPY.curve", "EMPTY_COPY.sparkline", "EMPTY_COPY.skillCard",
     "EMPTY_COPY.skillsOverview", "EMPTY_COPY.skillManager", "EMPTY_COPY.quickAddSkills", "EMPTY_COPY.cohort"]
      .every((n) => count(appSrc, n) >= 1 && appSrc.indexOf(n) !== appSrc.indexOf("EMPTY_COPY:"));

  // Partial data, executed.
  const gaps = p.totalsPartialGaps({ totalInputs: 10, unknownMinutes: 2, zeroMinutes: 1, unlinked: 3, futureRows: 1, bareConverted: 1, emptySkills: 2 });
  out["partial: totals name each gap + blocked conclusion, missing is not 0"] =
    gaps.length === 6 &&
    gaps[0].includes("不当 0 分钟") && gaps[0].includes("总投入时长无法判断") &&
    gaps.some((g) => g.includes("未关联技能")) && gaps.some((g) => g.includes("今天之后")) &&
    gaps.some((g) => g.includes("产出构成无法判断")) && gaps.some((g) => g.includes("不是 0%")) &&
    p.totalsPartialGaps({ totalInputs: 0, unknownMinutes: 0, zeroMinutes: 0, unlinked: 0, futureRows: 0, bareConverted: 0, emptySkills: 0 }).length === 0 &&
    p.totalsPartialGaps({ totalInputs: 5, unknownMinutes: 0, zeroMinutes: 0, unlinked: 0, futureRows: 0, bareConverted: 0, emptySkills: 0 }).length === 0;
  out["partial: skill + cohort gaps executed, empty is not partial"] =
    p.skillPartialGaps({ inputCount: 4, unknownMinutes: 1, days30Eligible: 0 }).length === 2 &&
    p.skillPartialGaps({ inputCount: 0, unknownMinutes: 0, days30Eligible: 0 }).length === 0 &&
    p.cohortPartialGaps({ totalInputs: 8, eligibleAll: 6, emptySkills: 1, futureRows: 2 }).length === 2 &&
    p.cohortPartialGaps({ totalInputs: 8, eligibleAll: 0, emptySkills: 1, futureRows: 8 }).length === 0 &&
    count(appSrc, "<PartialNote") === 3 &&
    appSrc.includes("已有的照常显示，缺的逐项如下");

  // Stale: real timestamp only, no invented threshold/verdict.
  out["stale: real read timestamp shown, no freshness verdict invented"] =
    p.formatReadAt(0) === null && p.readAtCopy(0) === null &&
    typeof p.formatReadAt(Date.UTC(2026, 11, 11, 4, 5)) === "string" &&
    p.readAtCopy(Date.UTC(2026, 11, 11, 4, 5)).includes("没有新鲜度阈值，不据此下过期或最新的结论") &&
    appSrc.includes("dashboard.dataUpdatedAt") &&
    !/可能过期|数据已过期|已过期|分钟前|staleTime|FRESH|TTL/.test(appSrc);

  out["controls: buttons/inputs/selects >= 44px, retries named 44px"] =
    /button,\s*\ninput,\s*\nselect \{\s*\n\s*min-height: 44px;/.test(cssSrc) &&
    count(appSrc, 'min-h-[44px] rounded-lg border') === 2;
  out["presentation only: state chunk calls no api / mutation"] =
    (() => {
      const a = appSrc.indexOf("// L2.4-PURE-START"), b = appSrc.indexOf("// L2.4-PURE-END");
      const chunk = appSrc.slice(a, b);
      return !chunk.includes("api.") && !chunk.includes("mutate") && !chunk.includes("fetch(");
    })();
  return out;
}

const results = runChecks(app, css, server);
for (const [name, ok] of Object.entries(results)) check(name, ok);

function mutation(name, target, mutatedApp, mutatedCss = css) {
  const changed = mutatedApp !== app || mutatedCss !== css;
  const flipped = runChecks(mutatedApp, mutatedCss, server)[target] === false;
  check(`mutation: ${name}`, changed && flipped,
    changed ? (flipped ? "check flipped" : "check did NOT flip") : "mutation was a no-op");
}

mutation("loading no longer wins before data",
  "loading: pending without data is loading, never a fake empty",
  app.replace('if (q.isPending && !q.hasData) return "loading";', ""));
mutation("error with old data hides the data",
  "error: no old data vs has old data are different screens",
  app.replace('if (!q.hasData) return "errorNoData";', 'if (q.isError || !q.hasData) return "errorNoData";'));
mutation("filter miss relabelled as true empty",
  "empty vs no-match: ledger splits empty book from filter miss",
  app.replace('return { kind: "noMatch", text: `账本共', 'return { kind: "empty", text: `账本共'));
mutation("unknown minutes dropped from partial gaps",
  "partial: totals name each gap + blocked conclusion, missing is not 0",
  app.replace("if (q.unknownMinutes > 0) gaps.push(`${q.unknownMinutes} 条时长未知，未计入已知时长（不当 0 分钟）——总投入时长无法判断，只能报已知合计`);", ""));
mutation("freshness verdict invented",
  "stale: real read timestamp shown, no freshness verdict invented",
  app.replace("本页没有新鲜度阈值，不据此下过期或最新的结论。", "数据可能过期。"));
mutation("forbidden copy stops distinguishing empty/failure",
  "forbidden: not empty/failure, leaks no data, no write entries",
  app.replace("这不是账本为空，也不是读取失败；", ""));
mutation("44px control floor removed",
  "controls: buttons/inputs/selects >= 44px, retries named 44px",
  app, css.replace("min-height: 44px;", "min-height: 32px;"));
mutation("loading copy stops naming what is read",
  "loading: copy names what is read; refetch keeps old data named",
  app.replace("正在读取学习账本、技能与转化统计。读完之前不下「没有记录」的结论。", "加载中…"));

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
