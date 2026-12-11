// L2.3 static/synthetic audit only: never calls an action, refresh,
// sync, database, or network endpoint.
import { readFileSync, readdirSync } from "node:fs";

const root = new URL(".", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const clientFiles = readdirSync(new URL("client/src/", root))
  .filter((f) => /\.(tsx?|css)$/.test(f)).sort();
const base = {
  app: read("client/src/App.tsx"),
  trading: read("client/src/TradingTab.tsx"),
  state: read("client/src/MutationState.tsx"),
  theme: read("client/src/theme.css"),
  server: read("server/src/actions.ts"),
  allClient: clientFiles.map((f) => read(`client/src/${f}`)).join("\n"),
};

export const USER_MUTATIONS = ["deleteCategoryRule", "refreshFinanceData", "saveCategoryRule"];
export const READ_ONLY = ["getDashboard", "getRefreshObservations", "getTradingIngestObservations", "probeTradingFetch"];
export const NOT_CLIENT_CALLED = [
  "appendTradingJournal", "finalizeTradingDataPush", "getTradingSummary",
  "ingestArchDailyIncome", "ingestArchDailyInvest", "ingestArchDailySpend",
  "ingestArchNetWorth", "ingestFinanceData", "ingestTradingDataFromDisk",
  "ingestTradingDataFromUrl", "saveTradingData", "stageTradingDataChunk",
];

// Known tree divergence, registered in prior rounds: the live space-3
// server has five actions that have not been backfilled into the
// muse_life weekly-finance repository tree (the live tree was audited
// in full). They are named explicitly so the inventory check below can
// lock exactly two known trees — never a subset/containment rule.
export const LIVE_ONLY_SERVER_ACTIONS = [
  "finalizeTradingDataPush", "getTradingIngestObservations",
  "ingestTradingDataFromDisk", "probeTradingFetch", "stageTradingDataChunk",
];
const FULL_SERVER_ACTIONS = [...USER_MUTATIONS, ...READ_ONLY, ...NOT_CLIENT_CALLED];
const REPO_SERVER_ACTIONS = FULL_SERVER_ACTIONS.filter(
  (action) => !LIVE_ONLY_SERVER_ACTIONS.includes(action));

const sorted = (a) => [...new Set(a)].sort();
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const parseServerActions = (source) =>
  [...source.matchAll(/^  ([A-Za-z][A-Za-z0-9]*): defineAction\(\{/gm)].map((m) => m[1]);
// Exact inventory: same names AND same count, so a duplicate definition
// is an addition that goes red too (same() alone would dedupe it away).
const exactInventory = (actual, expected) =>
  actual.length === expected.length && same(actual, expected);

function audit(s) {
  const failures = [];
  const check = (name, ok) => { if (!ok) failures.push(name); };
  const serverActions = parseServerActions(s.server);
  const clientCalls = [...s.allClient.matchAll(/\bapi\.([A-Za-z][A-Za-z0-9]*)\s*\(/g)].map((m) => m[1]);
  // Exactly one of the two known trees: the live full inventory (19,
  // the three locked sets), or the repository tree (14 = full minus
  // the five named live-only actions). Any other addition, deletion
  // or duplicate goes red.
  check("server action inventory is exactly one of the two locked trees (live 19 or repo 14)",
    exactInventory(serverActions, FULL_SERVER_ACTIONS) ||
    exactInventory(serverActions, REPO_SERVER_ACTIONS));
  check("dual-tree constants partition the full inventory (19 = repo 14 + named live-only 5)",
    FULL_SERVER_ACTIONS.length === 19 && REPO_SERVER_ACTIONS.length === 14 &&
    LIVE_ONLY_SERVER_ACTIONS.length === 5 &&
    new Set(LIVE_ONLY_SERVER_ACTIONS).size === 5 &&
    exactInventory([...REPO_SERVER_ACTIONS, ...LIVE_ONLY_SERVER_ACTIONS], FULL_SERVER_ACTIONS));
  check("client api calls are exactly user mutations plus read-only",
    same(clientCalls, [...USER_MUTATIONS, ...READ_ONLY]));
  check("sets are disjoint and counts are 3/4/12",
    USER_MUTATIONS.length === 3 && READ_ONLY.length === 4 && NOT_CLIENT_CALLED.length === 12 &&
    new Set([...USER_MUTATIONS, ...READ_ONLY, ...NOT_CLIENT_CALLED]).size === 19);
  check("shared symbols saving/saved/error",
    s.state.includes('return "◐"') && s.state.includes('return "✓"') && s.state.includes('return "⚠"'));
  check("shared state is symbol+text, alert/status, explicit retry",
    s.state.includes("{mutationSymbol(feedback.kind)}") && s.state.includes("{feedback.text}") &&
    s.state.includes('feedback.kind === "error" ? "alert" : "status"') &&
    s.state.includes('feedback.kind === "error" && onRetry'));
  // Refresh: local start result plus persistent band, business refusal
  // and thrown request are errors; already-running is not a duplicate.
  for (const [name, needle] of [
    ["refresh saving", 'kind: "saving", text: "正在启动更新…"'],
    ["refresh saved", '"更新已启动；完成前继续显示上次成功数据。"'],
    ["refresh business rejection", "if (result.ok !== true) {\n        const forbidden"],
    ["refresh forbidden terminal", "原样重试不会改变结果，请换所有者账号"],
    ["refresh already running exception", "更新已在进行中，未重复启动"],
    ["refresh thrown retry", "启动请求未确认：可原样重试；若任务其实已启动，服务端不会重复启动。"],
    ["refresh retry wiring", 'refreshFeedback.retryable ? () => refresh.mutate(origin)'],
    ["refresh top adjacent", '{!guestDenied ? refreshMutationState("top") : null}'],
    ["refresh empty adjacent", '{refreshMutationState("empty")}'],
    ["persistent running symbol", 'if (status === "running") return "◐";'],
    ["persistent error symbol", 'if (status === "error") return "⚠";'],
    ["persistent saved text", 'return hasData ? "已同步"'],
    ["save saving", 'kind: "saving", text: "正在保存分类规则…"'],
    ["save panel success", "onSaved({ kind: \"saved\""],
    ["save business rejection incl missing rule", "if (result.ok !== true || !result.rule)"],
    ["save failed params retained", "setFailedCategory(terminal ? null : trimmed)"],
    ["save thrown params retained", "setFailedCategory(trimmed)"],
    ["save exact retry", "failedCategory ? () => void save(failedCategory)"],
    ["save terminal next step", "请按原因修正或换所有者账号"],
    ["save success panel render", "<MutationState feedback={saveFeedback} />"],
    ["delete saving", 'kind: "saving", text: `正在删除规则：'],
    ["delete panel success", 'setDeleteFeedback({ kind: "saved", text: `已删除规则：'],
    ["delete business rejection", "if (result.ok !== true) {\n        const terminal = result.issue === \"forbidden\";"],
    ["delete not-found is error", "} else if (!result.deleted) {"],
    ["delete not-found next step", "原样重试无意义，请重新读取列表确认"],
    ["delete failed selection retained", "setFailedDelete(terminal ? null : rule)"],
    ["delete exact retry", "failedDelete ? () => void deleteRule(failedDelete)"],
    ["delete concurrent guard", "disabled={deletingId !== null}"],
    ["local whatif not saved", "输入只在本页试算，不保存、不写入任何数据"],
    ["local cash not saved", "勾选仅在本页试算，不保存、不改动任何原始余额"],
    ["read-only progress symbol", "◐ 正在只读检查进度，不启动更新"],
  ]) check(name, s.app.includes(needle));
  check("save draft clears only in success branch",
    s.app.indexOf("onSaved({ kind: \"saved\"") < s.app.indexOf('setDraft("");', s.app.indexOf("onSaved({ kind: \"saved\"")) &&
    (s.app.match(/setDraft\(""\);/g) ?? []).length === 1);
  for (const [name, needle] of [
    ["probe saving read-only", 'kind: "saving", text: "正在只读测试抓取，不保存任何数据…"'],
    ["probe completed not saved", 'kind: "saved", text: "探测完成：只读测试，未保存任何数据。"'],
    ["probe business rejection", "if (result.ok !== true)"],
    ["probe gate/forbidden terminal", 'result.access === "forbidden" || result.stage === "gate"'],
    ["probe failed URL retained", "setFailedProbeUrl(terminal ? null : url)"],
    ["probe thrown URL retained", "setFailedProbeUrl(url)"],
    ["probe exact retry", "failedProbeUrl ? () => startProbe(failedProbeUrl)"],
    ["probe input remains controlled", "value={probeUrl}"],
  ]) check(name, s.trading.includes(needle));
  check("mutation state styling does not hide retry",
    s.theme.includes(".mutation-state__retry") && s.theme.includes("flex-wrap:wrap"));
  return failures;
}

let passed = 0, failed = 0;
const report = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); ok ? passed++ : failed++; };
const failures = audit(base);
report(`production audit (${failures.length ? failures.join("; ") : "all checks"})`, failures.length === 0);

// Real executed mutation tests: each altered in-memory source must
// make the same audit go red. No files or data are touched.
// Reconstruct the exact live full inventory in memory (a no-op on the
// live tree; on the repository tree it appends stubs for the five
// named live-only actions) so the deletion mutation below removes an
// unnamed action from the FULL inventory in either tree.
const baseServerActions = parseServerActions(base.server);
const fullServerSource = [
  base.server,
  ...LIVE_ONLY_SERVER_ACTIONS
    .filter((action) => !baseServerActions.includes(action))
    .map((action) => `  ${action}: defineAction({`),
].join("\n");
const mutations = [
  ["new unclassified client call", { allClient: `${base.allClient}\napi.saveTradingData({})` }],
  ["new unclassified server action", { server: `${base.server}\n  surpriseWrite: defineAction({` }],
  ["unnamed server action removed from full inventory",
    { server: fullServerSource.replace(/^  getDashboard: defineAction\(\{.*$/m, "") }],
  ["refresh ok:false treated as success", { app: base.app.replace("if (result.ok !== true) {\n        const forbidden", "if (false) {\n        const forbidden") }],
  ["save retry uses current draft", { app: base.app.replace("void save(failedCategory)", "void save(draft)") }],
  ["delete not-found success", { app: base.app.replace("} else if (!result.deleted) {", "} else if (false) {") }],
  ["probe rejection ignored", { trading: base.trading.replace("if (result.ok !== true) {", "if (false) {") }],
  ["error symbol removed", { state: base.state.replace('return "⚠";', 'return "";') }],
  ["panel save success removed", { app: base.app.replace("<MutationState feedback={saveFeedback} />", "") }],
];
for (const [name, patch] of mutations) {
  report(`mutation goes red: ${name}`, audit({ ...base, ...patch }).length > 0);
}
console.log(`validate-l2-mutation-states: ${passed} passed, ${failed} failed; inventory user=${USER_MUTATIONS.length} read=${READ_ONLY.length} not-client=${NOT_CLIENT_CALLED.length}`);
if (failed) process.exit(1);
