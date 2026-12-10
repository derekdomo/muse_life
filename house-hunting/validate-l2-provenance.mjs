// L2.1 validation for space-2 (南湾看房周报): every visible conclusion
// or derived value carries, beside it or in its adjacent expander, its
// source, the formula/assumptions the code actually uses, and its
// missing items; inferred values and raw fields use different text
// labels; state never rides on colour alone.
// Run: bun validate-l2-provenance.mjs
// Static checks over the REAL production source (App.tsx) cross-checked
// against the server口径 (rubric.ts weights, decision.ts thresholds,
// actions.ts ingest filter / stale refresh) — no database, no refresh,
// no mutation — then mutants of the real App.tsx that must each flip.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const sources = {
  app: read("client/src/App.tsx"),
  rubric: read("server/src/rubric.ts"),
  decision: read("server/src/decision.ts"),
  actions: read("server/src/actions.ts"),
};

function runChecks({ app, rubric, decision, actions }) {
  const failures = [];
  let total = 0;
  const check = (name, cond) => { total += 1; if (!cond) failures.push(name); };
  const has = (name, src, needle) => check(`${name} (${needle.slice(0, 42)}…)`, src.includes(needle));

  // 1. Report-level conclusion: source, selection口径, freshness formula.
  has("report expander", app, "查看报告结论的来源与口径");
  has("summary labelled research, not raw", app, "已发布报告的研究文本，不是原始挂牌字段");
  has("unrecorded per-sentence source admitted", app, "代码未记录逐句来源与日期（缺失项）");
  has("ingest filter stated", app, "仅保留 Redfin 房源链接、价格 $2,000,000–$3,000,000、至少 3 卧");
  has("unverifiable criteria admitted", app, "独栋与街道安静度是研究判断，代码没有对应字段可校验");
  has("stale formula strict >", app, "严格超过 7 天标「⚠ stale」，恰好 7 天仍算新鲜");
  has("label classes named", app, "区分原始字段、研究结论、评估分、估算值与派生值");
  // Cross-check: the code really does what the copy claims.
  check("server ingest filter matches copy (Redfin + 2M–3M + 3+ beds)",
    actions.includes('item.url.startsWith("https://www.redfin.com/")') &&
    actions.includes("item.price >= 2_000_000 && item.price <= 3_000_000 && item.bedrooms >= 3"));
  check("server stale threshold is 7 days, strict >",
    decision.includes("STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000") &&
    decision.includes("nowMs - t > STALE_THRESHOLD_MS"));

  // 2. Sync state source + 2h mapping; unknown times never derived.
  has("sync source + 2h mapping", app, "服务端持久同步记录；运行超过 2 小时仍未回传时，读取时映射为可重试失败");
  has("sync unknown not derived", app, "无记录的时间显示「未知」，不从报告日期推导");
  check("server stale refresh is 2h", actions.includes("staleRefreshThresholdMs = 2 * 60 * 60 * 1000"));

  // 3. Hero pick is a derived value with its selection rule; verdict is
  //    labelled a research conclusion; hero cost is an estimate.
  has("hero derived label", app, "当前筛选首选（派生值）");
  has("hero selection rule", app, "在售列表按报告排名的第一套；上面这句是研究结论");
  check("hero really is filtered[0]", app.includes("const top = filtered[0];"));
  has("hero cost estimate + missing HOA", app, "估算值，公式同下方月成本分项");
  has("hero HOA missing named", app, "缺失项：HOA 未知，未计入");

  // 4. Score / ranking: weights shown per dimension and equal to the
  //    server rubric; formula, fallback, ranking, dynamic missing.
  const serverWeights = {};
  for (const m of rubric.matchAll(/(\w+): (\d+),/g)) serverWeights[m[1]] = Number(m[2]);
  const uiFields = [...app.matchAll(/\["(\w+)", "([^"]+)", (\d+)\]/g)];
  check("UI shows six weighted sub-score fields", uiFields.length === 6);
  for (const [, key, label, weight] of uiFields) {
    check(`UI weight for ${label} equals server RUBRIC_WEIGHTS.${key} (${weight} vs ${serverWeights[key]})`,
      serverWeights[key] === Number(weight));
  }
  has("weight rendered beside dimension", app, "（权重 {weight}%）");
  has("sub-scores labelled 评估分", app, "分项分（评估分 · 总分");
  has("score formula", app, "总分 = 四舍五入（Σ 已评分项 × 权重 ÷ Σ 已评分项权重），缺项未按 0 分计");
  check("server formula is renormalized round", rubric.includes("Math.round(weightedSum / presentWeight)"));
  has("no-subscore fallback honest", app, "沿用报告回传的综合评估分，未按分项权重公式计算");
  has("all-six missing named", app, "缺失项：六项分项分全部未评分");
  has("dynamic missing dimensions", app, "缺失项：{missing.join(\"、\")");
  has("ranking口径", app, "排名（派生值）：刷新落库时在售在前、降级在后，组内按总分降序，同分价格低者优先，再按回传顺序");
  check("server ranking tie-breaks match copy",
    rubric.includes("b.score - a.score") && rubric.includes("a.item.price - b.item.price") && rubric.includes("a.index - b.index"));

  // 5. Per-listing provenance block, wired into the existing expander.
  check("ListingProvenance rendered in details", app.includes("<ListingProvenance listing={listing} />"));
  has("raw fields label", app, "原始字段：价格、卧卫、室内/占地面积、建造年份、单价、挂牌天数、HOA 与挂牌状态均按已发布报告的记录原样显示");
  has("price/sqft not recomputed", app, "单价是报告字段，本页未用价格 ÷ 面积重算，挂牌天数也不按今天重算");
  has("price cut is report field", app, "「降价」只在报告的价格变化字段为负时显示其绝对值");
  check("price cut code really is priceChange < 0", app.includes("listing.priceChange < 0"));
  has("research text label", app, "研究结论：推荐理由、居住环境、学校、房屋状态与要确认事项是报告的研究文本，不是原始字段");
  has("unrecorded paragraph source", app, "代码未记录逐段来源与日期");
  has("tier + change-marker derivation", app, "派生值：状态分级只把「在售」算可直接行动");
  has("change matching key", app, "按规范化的地址 + 城市与上一期已发布报告匹配，仅数值不同才显示，无标记可能是未变或首次出现，代码不区分");
  check("server stable key is normalized address+city",
    decision.includes("listingStableKey") && decision.includes("trim().toLowerCase()"));
  has("owner marks are not conclusions", app, "收藏/排除/已看房是本人标记，不是研究结论");
  for (const field of ["lotSqft", "yearBuilt", "daysOnMarket", "pricePerSqft", "hoaMonthly", "statusVerifiedAt"]) {
    check(`dynamic missing covers ${field}`, app.includes(`if (listing.${field} === null) missing.push(`));
  }
  check("dynamic missing covers school source/date + caution",
    app.includes('missing.push("学校评分来源")') && app.includes('missing.push("学校评分日期")') && app.includes('missing.push("要确认事项")'));
  has("missing rendered, never guessed", app, "未记录（页面显示未知/未标注，不猜测填充）");

  // 6. Monthly cost: formula beside every estimate, HOA raw, assumptions.
  has("cost formula", app, "公式（估算值）：贷款额 = 房价 ×（1 − 首付比例）；本金 + 利息按 30 年、360 期固定摊还（月利率 = 年利率 ÷ 12）；地税与保险 = 房价 × 各自年费率 ÷ 12");
  check("client formula code is 360 months / 12", app.includes("const months = 360;") && app.includes("annualRatePct / 100 / 12"));
  check("server formula code is 360 months", decision.includes("const months = 360;"));
  has("HOA labelled raw field", app, "HOA（原始字段）");
  has("rate source pointer", app, "年利率的来源与日期见上方筛选区");
  has("cost missing HOA", app, "缺失项：HOA 无记录或未知，合计为不含 HOA 的小计，没有按 0 计入");
  has("defaults vs own assumptions", app, "改动后是本人假设、不是实际账单");
  has("rate report vs modified", app, "标「已修改」时是本人假设");
  check("defaults match server COST_DEFAULTS",
    decision.includes("taxRatePct: 1.18") && decision.includes("insuranceRatePct: 0.2") &&
    app.includes("DEFAULT_TAX_RATE_PCT = 1.18") && app.includes("DEFAULT_INSURANCE_RATE_PCT = 0.2"));

  // 7. Checklist: always-unverified items + dynamic lot/HOA missing.
  has("checklist no-field items", app, "采光与屋顶 / HVAC / 电气在报告里没有对应字段，恒为未核实");
  check("checklist dynamic missing wired", app.includes("listing.lotSqft === null || listing.hoaMonthly === null"));

  // 8. Counts are derived with their filter口径.
  has("shortlist count口径", app, "计数（派生值）：当前城市与最低面积筛选后的在售房源数；默认不含本人已排除");
  has("sold/off-market excluded from count", app, "已售出/已下架由服务端过滤、不计入");
  has("degraded count口径", app, "计数（派生值）与上面同一筛选口径，分级只按报告挂牌状态派生");

  // 9. Comparison: every fixed column carries label + source/formula,
  //    rendered; school/status cells carry provenance; missing honest.
  const cols = [...app.matchAll(/\{ key: "(\w+)", label: "([^"]+)", provenance: "([^"]+)" \}/g)];
  check("nine compare columns each with provenance", cols.length === 9);
  for (const [, key, , prov] of cols) {
    check(`compare ${key} provenance has a label class`, /原始字段|原始状态|研究结论|派生值|估算值/.test(prov));
  }
  check("compare provenance rendered", app.includes("{col.provenance}"));
  has("age formula", app, "派生值 · 当前年份 − 建造年份");
  check("age code is currentYear - yearBuilt", app.includes("currentYear - listing.yearBuilt"));
  check("school cell carries source/date/stale",
    app.includes('listing.schoolSource ?? "来源未知"') && app.includes("⚠ stale · 已超过 7 天"));
  check("status cell carries verification label", app.includes("· ${listing.statusVerifiedLabel}"));
  has("risk missing caution", app, "要确认事项未记录");

  // 10. Presentation-only: no new action calls (no refresh/mutation
  //     added by this slice), state still symbol + text.
  const calls = [...new Set([...app.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))].sort();
  check(`client action calls unchanged (${calls.join(",")})`,
    calls.join(",") === "getReport,refreshReport,setListingDecision");
  for (const needle of ["● 在售", "⚠ stale · 已超过 7 天", "无 / 未知 · 未计入合计"]) {
    check(`symbol+text state kept: ${needle}`, (app + rubric).includes(needle));
  }

  failures.total = total;
  return failures;
}

const real = runChecks(sources);
console.log(`real source (${real.total} checks): ${real.length === 0 ? "all checks pass" : "FAILURES:\n  - " + real.join("\n  - ")}`);

// Mutants of the real App.tsx — deleting a label / source / formula /
// missing-item note, or drifting a weight, must each flip a check.
const mutants = [
  ["M1 delete the research-conclusion label block",
    (a) => a.replace(/<p>研究结论：推荐理由[\s\S]*?<\/p>/, "")],
  ["M2 delete the monthly-cost formula",
    (a) => a.replace(/<p className="cost-note">公式（估算值）[\s\S]*?<\/p>/, "")],
  ["M3 delete the per-listing missing-items line",
    (a) => a.replace(/<p>缺失项：\{missing\.length[\s\S]*?<\/p>/, "")],
  ["M4 delete the report source/口径 expander",
    (a) => a.replace("查看报告结论的来源与口径", "更多")],
  ["M5 drift a displayed rubric weight (环境 20 -> 25)",
    (a) => a.replace('["environment", "环境", 20]', '["environment", "环境", 25]')],
  ["M6 drop compare-column provenance rendering",
    (a) => a.replace('<p className="cost-note">{col.provenance}</p>', "")],
  ["M7 unwire ListingProvenance from the expander",
    (a) => a.replace("<ListingProvenance listing={listing} />", "")],
];
let mutantFailures = 0;
for (const [name, mutate] of mutants) {
  const mutated = mutate(sources.app);
  if (mutated === sources.app) {
    console.log(`${name}: MUTATION DID NOT APPLY`);
    mutantFailures += 1;
    continue;
  }
  const failures = runChecks({ ...sources, app: mutated });
  const flipped = failures.filter((f) => !real.includes(f));
  console.log(`${name}: ${flipped.length ? `flipped ${flipped.length} check(s) — ${flipped[0]}` : "DID NOT FLIP"}`);
  if (!flipped.length) mutantFailures += 1;
}

if (real.length || mutantFailures) {
  console.log(`\nL2.1 VALIDATION FAILED (${real.length} real, ${mutantFailures} mutant)`);
  process.exit(1);
}
console.log("\nL2.1 VALIDATION PASSED");
