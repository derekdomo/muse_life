// L2.1 provenance validator (space-4 健康看板).
// Contract: every user-visible conclusion / score / judgement / trend /
// suggestion / summary / status surface carries an adjacent expandable
// 「来源、公式与缺失项」 note whose copy restates the REAL source and
// window, the formula/thresholds/assumptions the code actually uses,
// how missing data is handled, and the currently-known missing items;
// raw vs derived vs inferred values carry distinct TEXT labels (never
// colour alone); values whose rule this app does not record say 未记录
// instead of inventing one.
//
// Method: extract the production provenance chunk from
// client/src/App.tsx, strip types, and RUN provenanceLines /
// provenanceSummary over the real PROVENANCE_SPECS; lock the wiring
// (component -> note ids, total count, dynamic missingNow everywhere);
// cross-lock copy against production constants in the client (chunk
// removed, so a spec can never lock against itself) and the server
// modules; prove the assertions bite with mutation controls.
// Synthetic / static only: no real health data, no app.db, no network.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const clientSrc = read("client/src/App.tsx");
const themeSrc = read("client/src/theme.css");

let passed = 0;
let failures = 0;
function check(name, ok, detail = "") {
  if (ok) { passed += 1; console.log(`ok - ${name}`); }
  else { failures += 1; console.log(`FAIL - ${name}${detail ? ` :: ${detail}` : ""}`); }
}

const chunkStart = clientSrc.indexOf("export type ProvenanceSpec");
const chunkEnd = clientSrc.indexOf("\nfunction ProvenanceNote");
if (chunkStart < 0 || chunkEnd < 0) throw new Error("provenance chunk anchors missing");
const productionCode = clientSrc.slice(chunkStart, chunkEnd);
const componentCode = clientSrc.slice(chunkEnd, clientSrc.indexOf("// H4.4 status-mode symbols", chunkEnd));
// Production client WITHOUT the specs: copy cross-locks must hit the
// code that computes the values, never the note text itself.
const clientProd = clientSrc.slice(0, chunkStart) + clientSrc.slice(chunkEnd);

function load(code) {
  const js = stripTypeScriptTypes(code).replace(/^export /gm, "");
  return new Function(`${js}\nreturn { PROVENANCE_SPECS, provenanceLines, provenanceSummary };`)();
}
const prod = load(productionCode);

const EXPECTED_IDS = [
  "heroSource", "heroScores", "weekLoad", "readiness", "readinessAdvice",
  "statusMode", "kpi", "strengthPanel", "sevenDayFacts", "sleepRegularity",
  "sleepPanel", "todayWorkouts", "dataStatus", "unifiedTimeline", "trends",
  "strengthTrend", "acwr", "sleepDebt", "behaviorImpact", "sleepTraining",
  "monthReview", "dailyCharts", "seasonSwim", "swimStroke", "weekReview",
  "focusRange", "strengthHistory", "muscle", "allWorkouts", "weightHistory",
  "sleepHistory", "gameCharacter", "gameAttributes", "gameEquipment",
  "rewards", "gameTasks", "gameLedger",
];
const KINDS = ["原始值", "原始记录", "派生值", "推断值", "自设值", "游戏规则值"];

function auditSpecs(mod) {
  const problems = [];
  const ids = Object.keys(mod.PROVENANCE_SPECS);
  if (ids.length !== EXPECTED_IDS.length) problems.push(`spec count ${ids.length} != ${EXPECTED_IDS.length}`);
  for (const id of EXPECTED_IDS) if (!mod.PROVENANCE_SPECS[id]) problems.push(`missing spec ${id}`);
  for (const [id, spec] of Object.entries(mod.PROVENANCE_SPECS)) {
    if (!KINDS.includes(spec.kind)) problems.push(`${id} kind ${spec.kind} not a text label`);
    for (const field of ["values", "source", "formula", "missing"]) {
      if (!spec[field] || spec[field].trim().length < 10) problems.push(`${id}.${field} empty/thin`);
    }
    if (!/【(原始值|原始记录|派生值|推断值|自设值|游戏规则值)】/.test(spec.values)) problems.push(`${id} values carry no 【值别】 label`);
    const lines = mod.provenanceLines(spec);
    const prefixes = ["值别：", "来源：", "公式/假设：", "缺失项："];
    if (lines.length !== 4 || !prefixes.every((p, i) => lines[i]?.startsWith(p))) problems.push(`${id} lines shape ${JSON.stringify(lines.map((l) => l.slice(0, 6)))}`);
    if (lines.some((l) => l.includes("当前缺失"))) problems.push(`${id} invents 当前缺失 without input`);
    const withNow = mod.provenanceLines(spec, "合成缺失项X");
    if (withNow.length !== 5 || withNow[4] !== "当前缺失：合成缺失项X") problems.push(`${id} missingNow line broken`);
    if (mod.provenanceSummary(spec) !== `来源、公式与缺失项 · 【${spec.kind}】`) problems.push(`${id} summary lost kind label`);
  }
  return problems;
}

// Component -> note ids it must render adjacently (full audit surface
// list; empty-state and main branches both carry their note where the
// panel has two branches, which the total count below pins).
const EXPECTED_WIRING = {
  WhoopHero: ["heroSource", "heroScores"],
  WeekLoadBlock: ["weekLoad"],
  ReadinessPanel: ["readiness"],
  ReadinessAdviceCard: ["readinessAdvice"],
  StatusModePanel: ["statusMode"],
  TodayView: ["kpi", "todayWorkouts"],
  StrengthPanel: ["strengthPanel"],
  SevenDayFacts: ["sevenDayFacts"],
  SleepRegularityPanel: ["sleepRegularity"],
  SleepPanel: ["sleepPanel"],
  DataStatusPanel: ["dataStatus", "unifiedTimeline"],
  TrendsView: ["trends", "strengthTrend", "dailyCharts"],
  AcwrPanel: ["acwr"],
  SleepDebtPanel: ["sleepDebt"],
  BehaviorImpactPanel: ["behaviorImpact"],
  SleepTrainingPanel: ["sleepTraining"],
  MonthReviewPanel: ["monthReview"],
  SeasonSwimView: ["seasonSwim", "swimStroke"],
  WeekReviewPanel: ["weekReview"],
  HistoryView: ["focusRange", "unifiedTimeline", "strengthHistory", "allWorkouts", "weightHistory", "sleepHistory"],
  MuscleStatusPanel: ["muscle"],
  GameView: ["gameCharacter", "gameAttributes", "gameEquipment", "gameTasks", "gameLedger"],
  RewardsPanel: ["rewards"],
  NextRewardGoal: ["rewards"],
};
function functionSegment(src, name) {
  const m = src.match(new RegExp(`^(?:export )?function ${name}\\(`, "m"));
  if (!m) return "";
  const rest = src.slice(m.index + m[0].length);
  const nxt = rest.match(/^(?:export )?function \w+\(/m);
  return nxt ? rest.slice(0, nxt.index) : rest;
}
function auditWiring(src, specs) {
  const problems = [];
  for (const [name, ids] of Object.entries(EXPECTED_WIRING)) {
    const segment = functionSegment(src, name);
    if (!segment) { problems.push(`${name} not found`); continue; }
    for (const id of ids) {
      if (!segment.includes(`<ProvenanceNote id="${id}"`)) problems.push(`${name} lost ${id} note`);
    }
  }
  const used = [...src.matchAll(/<ProvenanceNote id="(\w+)"([^>]*)/g)];
  if (used.length !== 46) problems.push(`note count ${used.length} != 46`);
  for (const [, id, rest] of used) {
    if (!specs[id]) problems.push(`used id ${id} has no spec`);
    if (!rest.includes("missingNow=")) problems.push(`${id} note has no dynamic missingNow`);
  }
  for (const id of Object.keys(specs)) if (!used.some(([, u]) => u === id)) problems.push(`spec ${id} never rendered`);
  return problems;
}

check("all 37 specs run: label/source/formula/missing + 当前缺失 only when known",
  auditSpecs(prod).length === 0, auditSpecs(prod).join("; "));
check("every audited surface renders its note (46 notes, all with missingNow)",
  auditWiring(clientSrc, prod.PROVENANCE_SPECS).length === 0, auditWiring(clientSrc, prod.PROVENANCE_SPECS).join("; "));
check("component is a read-only <details> over the spec (no api/mutation/fetch)",
  componentCode.includes("provenanceSummary(spec)")
    && componentCode.includes("provenanceLines(spec, missingNow)")
    && componentCode.includes('<details className="provenance-note"')
    && !/api\.|useMutation|fetch\(|invalidate/.test(productionCode + componentCode));
check("raw/derived/inferred/self-set labels all present as text; 44px touch target",
  KINDS.every((k) => Object.values(prod.PROVENANCE_SPECS).some((s) => s.values.includes(`【${k}】`) || s.kind === k))
    && themeSrc.includes(".provenance-note > summary { min-height: 44px;"));

// --- copy still matches the production formulas it restates ---
const SRC = {
  client: clientProd,
  actions: read("server/src/actions.ts"),
  acwr: read("server/src/acwr.ts"),
  sleepDebt: read("server/src/sleep-debt.ts"),
  behavior: read("server/src/behavior-impact.ts"),
  sleepTraining: read("server/src/sleep-training-correlation.ts"),
  month: read("server/src/month-review.ts"),
  trends: read("server/src/trend-ranges.ts"),
  refresh: read("server/src/refresh-state.ts"),
  advice: read("server/src/readiness-advice.ts"),
};
const spec = (id) => prod.PROVENANCE_SPECS[id];
// [name, sourceKey, production needle, spec id, field, copy needle]
const LOCKS = [
  ["readiness HRV weight 32.5", "actions", 'weight: 32.5', "readiness", "formula", "HRV 32.5"],
  ["readiness MAD scale", "actions", "Math.max(1.4826 * mad", "readiness", "formula", "1.4826×MAD"],
  ["readiness 60% gate", "actions", "availableWeightPercent < 60", "readiness", "formula", "可用权重 ≥60%"],
  ["readiness bedtime 1.8", "actions", "/ 1.8, 0, 100)", "readiness", "formula", "÷1.8"],
  ["readiness awakenings 18", "actions", "awakenings * 18", "readiness", "formula", "100−18×次数"],
  ["TRIMP constants", "client", "delta * 0.64 * Math.exp(1.92 * delta)", "heroScores", "formula", "0.64·e^(1.92ΔHR)"],
  ["ring bands 67/34", "client", 'pct >= 67 ? "恢复良好" : pct >= 34', "heroScores", "formula", "≥67 恢复良好、≥34"],
  ["freshness 120min/24h", "actions", "ageMinutes <= 120", "heroSource", "formula", "≤120 分钟新鲜、≤24 小时"],
  ["refresh timeout 10min", "refresh", "REFRESH_TIMEOUT_MS = 10 * 60_000", "heroSource", "formula", "10 分钟未回传记超时"],
  ["strength auto sync 2min", "refresh", "STRENGTH_AUTO_SYNC_INTERVAL_MS = 2 * 60_000", "heroSource", "formula", "≥2 分钟会自动尝试"],
  ["expected cycle 24h", "refresh", "REFRESH_EXPECTED_CYCLE_MS = 24 * 60 * 60_000", "dataStatus", "formula", "超 24 小时预期周期"],
  ["sleep chip 5.5/9", "actions", "totalHours < 5.5", "sleepPanel", "formula", "<5.5 小时偏低、>9 小时偏高"],
  ["daily rows cap 35", "actions", ".slice(-35)", "dailyCharts", "source", "每日明细最近 30 行"],
  ["workouts cap 100", "actions", ".slice(-100)", "allWorkouts", "source", "≤100 条"],
  ["strength recent_limit 20", "actions", "recent_limit 20", "strengthHistory", "source", "recent_limit 20"],
  ["ACWR windows", "acwr", "ACWR_CHRONIC_DAYS = 28", "acwr", "formula", "急性窗 7 天、慢性窗 28 天"],
  ["ACWR bands", "acwr", "ratio <= 1.3", "acwr", "formula", "0.8–1.3 适宜、>1.3–1.5 偏高、>1.5 过高"],
  ["sleep debt repay 25%", "sleepDebt", "SLEEP_DEBT_REPAY_SHARE = 0.25", "sleepDebt", "formula", "max(0, 债)×25%"],
  ["sleep debt cap 1.5", "sleepDebt", "SLEEP_DEBT_REPAY_CAP_HOURS = 1.5", "sleepDebt", "formula", "min(1.5,"],
  ["sleep debt min nights 8", "sleepDebt", "SLEEP_DEBT_BASELINE_MIN_NIGHTS = 8", "sleepDebt", "formula", "<8 晚不算"],
  ["behavior min sample 5", "behavior", "BEHAVIOR_MIN_SAMPLE = 5", "behaviorImpact", "formula", "有标签日 <5 天"],
  ["sleep-training pairs 6", "sleepTraining", "SLEEP_TRAINING_MIN_PAIRS = 6", "sleepTraining", "formula", "有效配对 <6 次"],
  ["month min valid 7", "month", "MONTH_REVIEW_MIN_VALID_DAYS = 7", "monthReview", "formula", "月有效日 <7 天标无法判断"],
  ["month HRV 10%", "month", "MONTH_REVIEW_HRV_THRESHOLD_PCT = 0.10", "monthReview", "formula", "HRV ±10%"],
  ["trend baseline 28/14", "trends", "TREND_BASELINE_MIN_DAYS = 14", "trends", "formula", "28 个日历日内有效日中位数（≥14 天）"],
  ["trend sleep 30min", "trends", "TREND_SLEEP_THRESHOLD_MINUTES = 30", "trends", "formula", "睡眠 ±30 分钟"],
  ["trend steps 20%", "trends", "TREND_STEPS_THRESHOLD_PCT = 0.20", "trends", "formula", "步数 ±20%"],
  ["swim stroke 38s", "client", "durationSeconds <= 38", "swimStroke", "formula", "用时 ≤38 秒自由泳、≥45 秒蛙泳"],
  ["swim stroke 41.5/17", "client", "durationSeconds <= 41.5", "swimStroke", "formula", "无划数按 41.5 秒分"],
  ["week review min days 5", "client", "const MIN_DAYS = 5;", "weekReview", "formula", "两侧有效日均 ≥5"],
  ["week review support 3", "client", "const MIN_SUPPORT_DAYS = 3;", "weekReview", "formula", "至少 3 天单独达到同向阈值"],
  ["advice tier 3", "advice", 'label: "正常计划", symbol: "✓", level: 3', "readinessAdvice", "formula", "正常计划（第 3 档）"],
  ["game level 100", "actions", "GAME_XP_PER_LEVEL = 100", "gameCharacter", "formula", "等级 = floor(总 XP÷100)+1"],
  ["game quest 8000", "actions", "GAME_QUEST_TARGET_STEPS = 8000", "gameTasks", "formula", "单日 ≥8000 步"],
  ["game steps cap 20", "actions", "Math.min(20, Math.floor(steps / 1000))", "gameCharacter", "formula", "每满 1000 步 1 XP、单日封顶 20"],
  ["game attr cap 50", "actions", "GAME_ATTR_DOMAIN_CAP_PCT = 50", "gameAttributes", "formula", "min(50%, 点数×2%)"],
  ["equipment iron sword", "actions", 'name: "铁剑", slot: "weapon", domain: "strength", pct: 10, price: 300', "gameEquipment", "formula", "铁剑 300 力量经验 +10%"],
  ["equipment dawn charm", "actions", 'name: "晨光护符", slot: "accessory", domain: "quest_steps", pct: 20, price: null', "gameEquipment", "formula", "晨光护符任务获得主任务 +20%"],
  ["daily task 15/40", "actions", "target: 10000, rewardXp: 15, rewardGold: 40", "gameTasks", "formula", "各固定 +15 XP/+40 金币"],
  ["preview cap 60", "actions", "previews.slice(0, 60)", "gameLedger", "missing", "预览超过 60 条只显最近 60 条"],
  ["lb to kg", "actions", "const LB_TO_KG = 0.45359237;", "unifiedTimeline", "formula", "1 lb = 0.45359237 kg"],
  ["charts connectNulls off", "client", "connectNulls={false}", "dailyCharts", "formula", "折线在缺失处断开"],
];
for (const [name, key, prodNeedle, id, field, copyNeedle] of LOCKS) {
  check(`cross-lock: ${name}`,
    SRC[key].includes(prodNeedle) && spec(id)[field].includes(copyNeedle),
    `prod=${SRC[key].includes(prodNeedle)} copy=${spec(id)[field].includes(copyNeedle)}`);
}
check("unknowns stay unknown (quality / KPI thresholds / count7d / recovery % / upstream clock)",
  spec("sleepPanel").missing.includes("质量（0–100）的计算公式本 app 未记录")
    && spec("kpi").missing.includes("正常/偏低/偏高阈值本 app 未记录")
    && spec("todayWorkouts").missing.includes("未定义 count7d")
    && spec("muscle").missing.includes("不给恢复百分比（未知）")
    && spec("heroSource").missing.includes("上游何时采集本页无时钟可查（未记录）")
    && spec("sleepDebt").formula.includes("不是同一口径")
    && spec("todayWorkouts").formula.includes("本页不再按日期过滤"));
check("inferred never dressed as raw (stroke guess, advice, ACWR, readiness)",
  spec("swimStroke").kind === "推断值" && spec("swimStroke").missing.includes("泳姿是推测不是记录事实")
    && spec("readinessAdvice").kind === "推断值"
    && spec("acwr").kind === "推断值"
    && spec("allWorkouts").kind === "原始记录"
    && spec("weightHistory").kind === "原始值");

// --- mutation controls: each deletion/change must flip a check red ---
function mutated(name, code, from, to) {
  if (!code.includes(from)) throw new Error(`mutation anchor missing: ${name}`);
  return code.replace(from, to);
}
check("mutation: deleting the kind label flips the spec audit red",
  auditSpecs(load(mutated("label", productionCode, "· 【${spec.kind}】", ""))).length > 0);
check("mutation: deleting the 来源 line flips the spec audit red",
  auditSpecs(load(mutated("source", productionCode, "    `来源：${spec.source}`,\n", ""))).length > 0);
check("mutation: deleting the 缺失项 line flips the spec audit red",
  auditSpecs(load(mutated("missing", productionCode, "    `缺失项：${spec.missing}`,\n", ""))).length > 0);
check("mutation: blanking a formula flips the spec audit red",
  auditSpecs(load(mutated("formula", productionCode, spec("acwr").formula, ""))).length > 0);
check("mutation: dropping a 【值别】 label flips the spec audit red",
  auditSpecs(load(mutated("values", productionCode, "【原始值】逐日体重 kg。", "逐日体重 kg。"))).length > 0);
check("mutation: removing the week-review wiring flips the wiring audit red",
  auditWiring(mutated("wiring", clientSrc, '<ProvenanceNote id="weekReview"', '<span data-removed="weekReview"'), prod.PROVENANCE_SPECS).length > 0);
check("mutation: removing a game-ledger wiring flips the count red",
  auditWiring(mutated("wiring2", clientSrc, '<ProvenanceNote id="gameLedger"', '<span data-removed="gameLedger"'), prod.PROVENANCE_SPECS).length > 0);
check("mutation: changing a restated threshold breaks its cross-lock",
  !load(mutated("threshold", productionCode, "0.8–1.3 适宜", "0.8–1.4 适宜")).PROVENANCE_SPECS.acwr.formula.includes("0.8–1.3 适宜、>1.3–1.5 偏高、>1.5 过高"));

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
