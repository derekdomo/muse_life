// L2.4 validation for space-2 (南湾看房周报): loading, empty,
// forbidden, partial data, error and stale each have their own
// recognisable design (distinct symbol + Chinese label + concrete
// explanation) — no shared vague generic prompt, never colour alone.
// Run: bun validate-l2-state-designs.mjs
// Static checks over the REAL production sources — no database, no
// refresh, no mutation of real data — then mutants of the real source
// that must each flip at least one check.
//
// Audited user-visible data surfaces (locked below by their anchors):
//  1 报告头 (summary / 报告数据日期 / 新鲜度 / 来源与口径)
//  2 同步状态 (persistent refresh state + three times)
//  3 当前筛选首选 hero (+ its empty variant)
//  4 筛选与贷款假设 + 按揭利率来源/日期
//  5 在售短名单列表 (rows: status, facts, 月成本分项)
//  6 待成交/未确认降级分区
//  7 判断依据展开区 (环境/学校/状态/要确认, 分项分, 来源与缺失项,
//    看房核对清单)
//  8 本人标记 (收藏/排除/已看房, owner-only)
//  9 对比选择条 + 固定九列对比
// 10 全页壳 (加载 / 读取失败 / 暂无报告)
// The only read path is api.getReport; the only client writes are
// refreshReport and setListingDecision (L2.3 locks their feedback).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const sources = {
  app: read("client/src/App.tsx"),
  css: read("client/src/theme.css"),
  decision: read("server/src/decision.ts"),
  actions: read("server/src/actions.ts"),
  rubric: read("server/src/rubric.ts"),
  others: readdirSync(join(ROOT, "client/src"))
    .filter((f) => /\.(ts|tsx)$/.test(f) && f !== "App.tsx")
    .map((f) => read(`client/src/${f}`)).join("\n"),
};

function runChecks({ app, css, decision, actions, rubric, others }) {
  const failures = [];
  const check = (name, cond) => { if (!cond) failures.push(name); };
  const client = app + "\n" + others;
  const has = (name, needle) => check(name, app.includes(needle));

  // 0. Surface inventory: every audited surface still exists, and no
  //    unaudited read/write path appeared.
  for (const [name, needle] of [
    ["surface 报告头", "查看报告结论的来源与口径"],
    ["surface 同步状态", 'aria-label="周研究同步状态"'],
    ["surface 首选 hero", "当前筛选首选（派生值）"],
    ["surface 筛选与假设", 'aria-label="筛选与贷款假设"'],
    ["surface 利率来源", "来源日期：{rateDate"],
    ["surface 在售列表", "套进入短名单"],
    ["surface 降级分区", "降级展示 · 非可直接行动"],
    ["surface 判断依据", "查看判断依据"],
    ["surface 分项分", "分项分（评估分"],
    ["surface 看房清单", "看房核对清单"],
    ["surface 月成本", "月成本估算（分项）"],
    ["surface 本人标记", "收藏 / 排除 / 已看房 三选一"],
    ["surface 对比", "对比列固定"],
  ]) has(name, needle);
  const apiCalls = [...client.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]);
  check("only read is getReport; only writes refresh/decision",
    JSON.stringify([...new Set(apiCalls)].sort()) ===
    JSON.stringify(["getReport", "refreshReport", "setListingDecision"]));

  // 1. Loading ◐: names what is loading, promises no fake empty, and
  //    is gated on isPending BEFORE the error/empty shells.
  has("loading symbol+label", "<strong>◐ 加载中</strong>");
  has("loading names the surfaces", "正在加载看房报告：房源短名单、待成交 / 未确认房源、按揭利率与同步状态。加载完成前不显示空态或任何结论。");
  check("loading branch precedes error and empty shells",
    app.indexOf("if (reportQuery.isPending)") > -1 &&
    app.indexOf("if (reportQuery.isPending)") < app.indexOf("if (reportQuery.error && !reportQuery.data)") &&
    app.indexOf("if (reportQuery.error && !reportQuery.data)") < app.indexOf("还没有已发布的看房报告"));
  has("loading is a status region", 'role="status" aria-label="看房报告加载中"');

  // 2. Empty ○: really-no-data vs no-match are different sentences,
  //    each with a next step, none dressed as an error.
  has("no report yet is ○ 暂无数据", "○ 暂无数据");
  has("no report says read succeeded, not a failure", "读取成功，但确实还没有一期报告——这不是读取失败。");
  has("hero no-match label", "○ 无符合项 · 筛选结果");
  has("hero no-match names real report counts", "报告本身有 {report.listings.length} 套在售、{report.degradedListings.length} 套待成交 / 未确认，只是当前城市、最低面积与已排除筛选下没有符合项——这不是读取失败。");
  has("list no-match distinguishes empty report", "本期报告确实没有在售房源（待成交");
  has("hero distinguishes a truly empty report from a filter miss", "本期报告确实没有在售房源{report.degradedListings.length > 0");
  check("hero empty branches on listings.length === 0",
    (app.match(/report\.listings\.length === 0/g) ?? []).length === 2);
  has("clear-filter next step also unhides excluded", 'setCity("全部"); setMinSqft(0); setShowExcluded(true);');
  has("degraded empty is stated, not silently absent", "○ 无符合项：当前筛选下没有待成交 / 未确认房源");
  has("compare insufficient selection explained", "○ 还差 1 套：再勾选至少 1 套才能对比");

  // 3. Forbidden ⊘: non-owner gets an explicit read-only design on
  //    both shells, no refresh/mark controls, no owner data leaked
  //    (server trims decisions; L0 locks it), and a raced forbidden
  //    response is ⊘, never a generic failure.
  has("report page read-only banner", "⊘ 无权限 · 只读查看：刷新报告与收藏 / 排除 / 已看房标记仅报告所有者可操作，所有者的本人标记不会显示给你；这不是暂无数据或读取失败");
  has("empty shell read-only banner", "⊘ 无权限 · 只读查看：启动刷新仅报告所有者可操作");
  check("both refresh buttons are owner-gated",
    (app.match(/\{isOwner \? <button/g) ?? []).length === 2);
  has("mark controls owner-gated", "{isOwner ? (\n          <DecisionControls");
  has("forbidden refresh response is ⊘", "⊘ 无权限：${result.message}。这不是读取失败，现有报告未改动。");
  has("forbidden mark row is ⊘, not save failure", "⊘ 无权限：{saveState.errorText} 这不是保存失败或暂无数据");
  check("forbidden flag set only on the typed forbidden result",
    (app.match(/forbidden: true/g) ?? []).length === 1);
  check("server still trims owner decisions for non-owners",
    /viewerIsOwner: owner/.test(actions) && actions.includes("ctx.viewer?.isOwner === true"));

  // 4. Partial ◑: present data renders, missing fields are named,
  //    the blocked conclusion is stated, missing is never 0.
  has("listing partial banner, blocked conclusions per actual field", "◑ 部分数据：已有字段照常显示；下面点名的缺失字段没有按 0 或猜测填充，因此无法确认的只有：{missing.map((field) => MISSING_BLOCKS[field] ?? field).join(\"、\")}。");
  check("every missing-field name has its own blocked conclusion",
    ["占地面积", "建造年份", "挂牌天数", "单价", "HOA", "状态核验时间", "学校评分来源", "学校评分日期", "要确认事项"]
      .every((f) => app.includes(`"${f}": "`)));
  has("dynamic missing fields still named", "缺失项：{missing.length > 0");
  has("HOA missing not folded in as 0", "缺失项：HOA 无记录或未知，合计为不含 HOA 的小计，没有按 0 计入");
  has("subscore missing not 0", "缺项未按 0 分计");
  has("rate date missing partial", "◑ 部分数据：来源日期缺失，无法判断是否过期，月成本仍按上面利率估算");
  has("school source/date missing partial", "◑ 部分数据：来源或日期缺失，无法判断是否过期");
  has("report date invalid partial", "◑ 部分数据：报告日期无效，无法判断是否过期");
  has("checklist partial", "◑ 部分数据：标「未核实」");
  has("compare partial cells", "◑ 部分数据时缺失字段显示「—」，该列无法据此比较，不猜测填充、也不按 0 计。");
  check("status verified time honestly unknown (server label)", rubric.includes("核验时间未知") && app.includes("{listing.statusVerifiedLabel}"));

  // 5. Error ✕: no-data failure and failed re-read are different;
  //    old data stays on screen; retry is the existing read-only
  //    refetch, never a mutation.
  has("error shell label", '<p className="state-label">✕ 读取失败</p>');
  has("error shell names what failed + no old data", "房源、按揭利率与同步状态这次都没读到，本页也没有可显示的旧数据。这不是暂无数据");
  has("retry is read-only, said out loud", "只重新读取，不会触发研究刷新或改动任何数据");
  has("failed re-read keeps old data", "✕ 读取失败：最新一次读取看房报告失败；下面仍是上次成功读到的旧数据");
  check("error shell only when there is no data at all",
    app.includes("if (reportQuery.error && !reportQuery.data)"));
  check("banner gated on error WITH data, rendered on both shells",
    app.includes("reportQuery.error && reportQuery.data ?") &&
    (app.match(/\{readErrorBanner\}/g) ?? []).length === 2);
  check("both retries call refetch, no mutation",
    (app.match(/onClick=\{\(\) => reportQuery\.refetch\(\)\}/g) ?? []).length === 2);
  has("retry pending text", "◐ 正在重新读取…");
  check("no raw error rendered (L0.5)", !/error\.(message|stack)/.test(client));

  // 6. Stale ⚠: only the pre-existing strict->7-day rule, dates shown
  //    beside the badge; threshold-less surfaces say so and claim no
  //    freshness verdict.
  check("server threshold unchanged: 7 days, strict >",
    decision.includes("STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000") &&
    decision.includes("nowMs - t > STALE_THRESHOLD_MS"));
  has("report stale badge beside data date", "⚠ stale · 数据已超过 7 天");
  has("rate/school stale badge", "⚠ stale · 已超过 7 天");
  check("freshness comes from the server payload, not recomputed",
    app.includes('report.dataFreshness === "stale"') &&
    app.includes('report.rateFreshness === "stale"') &&
    app.includes('listing.schoolFreshness === "stale"') &&
    !/7 \* 24|604800|STALE_THRESHOLD/.test(app));
  has("status verified time: no invented threshold", "状态核验时间没有既定过期阈值，只如实显示核验时刻，不据此宣称 stale。");
  has("last success: no invented threshold", "最后成功同步没有另设过期阈值，只显示真实时间。");
  has("running 2h mapping is the existing one", "运行超过 2 小时仍未回传时，读取时映射为可重试失败");

  // 7. Six distinct symbols, no shared generic prompt, 44px targets.
  for (const label of ["◐ 加载中", "○ 暂无数据", "⊘ 无权限", "◑ 部分数据", "✕ 读取失败", "⚠ stale"]) {
    has(`distinct state label: ${label}`, label);
  }
  check("old generic prompts are gone",
    !app.includes("报告暂时打不开") && !app.includes("数据读取失败了。请稍后再试。") &&
    !app.includes("正在打开看房报告…"));
  check("state banner + 44px shell/refresh buttons in CSS",
    /\.state-banner \{/.test(css) &&
    /\.empty-shell button, \.no-results button \{ min-height: 44px; \}/.test(css) &&
    /\.refresh-button \{ min-height: 44px; \}/.test(css) &&
    /\.mutation-retry \{[^}]*min-height: 44px/.test(css));

  return failures;
}

const real = runChecks(sources);
console.log(`real source: ${real.length === 0 ? "all checks pass" : "FAILURES:\n  - " + real.join("\n  - ")}`);

const mutants = [
  ["M1 loading back to a vague spinner line", "app",
    (s) => s.replace("正在加载看房报告：房源短名单、待成交 / 未确认房源、按揭利率与同步状态。加载完成前不显示空态或任何结论。", "正在打开看房报告…")],
  ["M2 failed re-read wipes old data again", "app",
    (s) => s.replace("if (reportQuery.error && !reportQuery.data)", "if (reportQuery.error)")],
  ["M3 forbidden refresh dressed as a failure", "app",
    (s) => s.replace("⊘ 无权限：${result.message}。这不是读取失败，现有报告未改动。", "⚠ 刷新失败：${result.message}。")],
  ["M4 non-owner silently loses the refresh button", "app",
    (s) => s.replace(/\{!isOwner \? <p className="state-banner">⊘ 无权限 · 只读查看：刷新报告[^<]*<\/p> : null\}/, "")],
  ["M5 partial data banner dropped", "app",
    (s) => s.replace(/\{missing\.length > 0 \? <p>◑ 部分数据：[^<]*<\/p> : null\}/, "")],
  ["M6 empty report dressed as an error", "app",
    (s) => s.replace("读取成功，但确实还没有一期报告——这不是读取失败。", "数据读取失败了。请稍后再试。")],
  ["M7 client invents its own stale threshold", "app",
    (s) => s + "\nconst STALE_THRESHOLD = 7 * 24 * 3600 * 1000;\n"],
  ["M8 retry triggers the refresh mutation", "app",
    (s) => s.replace("onClick={() => reportQuery.refetch()} aria-label=\"重新读取看房报告\"",
      "onClick={() => refresh.mutate()} aria-label=\"重新读取看房报告\"")],
];
let mutantFailures = 0;
for (const [name, key, mutate] of mutants) {
  const mutated = mutate(sources[key]);
  if (mutated === sources[key]) {
    console.log(`${name}: MUTATION DID NOT APPLY`);
    mutantFailures += 1;
    continue;
  }
  const failures = runChecks({ ...sources, [key]: mutated });
  const flipped = failures.filter((f) => !real.includes(f));
  console.log(`${name}: ${flipped.length ? `flipped ${flipped.length} check(s) — ${flipped[0]}` : "DID NOT FLIP"}`);
  if (!flipped.length) mutantFailures += 1;
}

if (real.length || mutantFailures) {
  console.log(`\nL2.4 VALIDATION FAILED (${real.length} real, ${mutantFailures} mutant)`);
  process.exit(1);
}
console.log(`\nL2.4 VALIDATION PASSED (${mutants.length} mutants flipped)`);
