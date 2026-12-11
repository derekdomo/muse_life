// L2.3 mutation-states validator (space-4 健康看板).
// Contract: 「所有 mutation 都展示 saving / saved / error，失败后保留
// 用户输入并可重试。」 Every write the client actually starts shows
// three worded states (◐ in flight / ✓ server-confirmed / ⚠ failed
// with the reason — symbol + text, never colour alone); a business
// rejection (ok !== true, forbidden, accepted === false, a requested
// refresh source in error, a typed redemption rejection, a feedback
// conflict) is a failure, never a success; a failure keeps the typed
// input/selection and offers an explicit retry that resubmits the
// failed variables verbatim (the one domain exception: a terminally
// arbitrated redemption rejection re-opens a fresh preview of the
// same reward, because the pinned price/balance version can only be
// refused again — transport loss and busy keep the exact requestId).
// Success confirmations live in component state beside the control,
// so the refetch a success triggers cannot clear them. The durable
// per-source refresh state machine and the feedback/redemption state
// machines are locked as-is, not rebuilt. Local-only state never
// claims to be saved. Server entries the client never calls are
// listed and asserted absent from the client.
//
// Method: extract and RUN the production pure helpers
// (mutationStatusSymbol/Line, okMutationOutcome,
// failedMutationOutcome, refreshStartOutcome) over synthetic
// results; inventory every api.* call in the client against the
// audited set; lock each mutation's three-state wiring, retention,
// and retry in source; prove the assertions bite with mutation
// controls. Synthetic/static only: no real health data, no app.db,
// no network, no mutation is ever triggered.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const app0 = read("client/src/App.tsx");
const css0 = read("client/src/theme.css");
const server0 = read("server/src/actions.ts");

function loadHelpers(app) {
  const start = app.indexOf("export type MutationPhase");
  const end = app.indexOf("\nfunction MutationStatus", start);
  if (start < 0 || end < 0) throw new Error("L2.3 helper anchors missing");
  const js = stripTypeScriptTypes(app.slice(start, end)).replace(/^export /gm, "");
  return new Function(`${js}\nreturn { mutationStatusSymbol, mutationStatusLine, okMutationOutcome, failedMutationOutcome, refreshStartOutcome };`)();
}

// Audited client surface. Writes (user-started mutations):
const WRITES = [
  "saveWeekFocusFeedback", "saveMorningCheckin", "getSyncDiagnostics",
  "saveStatusPeriod", "deleteStatusPeriod", "saveReward", "setRewardGoal",
  "redeemReward", "allocateAttribute", "buyEquipment", "equipItem",
  "unequipItem", "refreshHealthData", "refreshHealth", "refreshStrengthTraining",
];
// Reads the client calls (getGameState/getRewards settle server-side
// on read, but start no user write and carry no user input):
const READS = ["getDashboard", "getGameState", "getRewards", "getRewardsSnapshot", "getRedemptionReceipt"];
// Server entries the client never calls — sync-task callbacks, the
// schedule/compat channels, and the no-seed initializer. Not
// applicable to client saving/saved/error presentation:
const SERVER_ONLY = ["initializeSnapshot", "saveHealthSnapshot", "saveStrengthTrainingSnapshot", "getRefreshStatus", "logSyncEvent"];

function suite(app, css, h) {
  const out = [];
  const check = (name, ok) => out.push([name, Boolean(ok)]);
  const has = (...needles) => needles.every((n) => app.includes(n));
  const retry = () => {};

  // --- pure helpers, run for real ---
  check("symbols: ◐/✓/⚠ distinct, line carries symbol + words",
    h.mutationStatusLine("saving", "正在保存…") === "◐ 正在保存…"
    && h.mutationStatusLine("saved", "已保存") === "✓ 已保存"
    && h.mutationStatusLine("error", "未保存") === "⚠ 未保存");
  const okOut = h.okMutationOutcome({ ok: true, message: "状态已保存" }, "已保存状态期", "未保存", retry);
  check("ok===true is saved with no retry", okOut.phase === "saved" && okOut.retry === null);
  const rej = h.okMutationOutcome({ ok: false, message: "仅所有者可设置状态" }, "已保存状态期", "未保存", retry);
  check("business rejection ok!==true is error + server reason + retry",
    rej.phase === "error" && rej.text === "未保存：仅所有者可设置状态" && rej.retry === retry);
  const bare = h.okMutationOutcome({ ok: false }, "已保存晨检", "未保存：仅所有者可保存晨检", retry);
  check("message-less rejection uses fixed Chinese, still error", bare.phase === "error" && bare.text === "未保存：仅所有者可保存晨检");
  const refresh = (over) => ({ forbidden: false, accepted: true, message: "已开始同步", refresh: { health: { status: "running" }, strength: { status: "running" } }, ...over });
  check("refresh accepted+running is saved (request accepted, machine owns the sync)",
    h.refreshStartOutcome(refresh({}), ["health", "strength"], retry).phase === "saved");
  check("refresh forbidden is error + retry",
    h.refreshStartOutcome(refresh({ forbidden: true, accepted: false }), ["health"], retry).phase === "error");
  check("refresh accepted===false is error, never success",
    h.refreshStartOutcome(refresh({ accepted: false }), ["health"], retry).phase === "error");
  check("全部同步: one source in error is not hidden behind the other's acceptance",
    h.refreshStartOutcome(refresh({ refresh: { health: { status: "running" }, strength: { status: "error" } } }), ["health", "strength"], retry).phase === "error");
  check("single-source refresh ignores the other source's state",
    h.refreshStartOutcome(refresh({ refresh: { health: { status: "running" }, strength: { status: "error" } } }), ["health"], retry).phase === "saved");
  check("failed outcome carries retry + label",
    h.failedMutationOutcome("未保存", retry, "重试保存").retryLabel === "重试保存");

  // --- inventory: no unaudited client call can appear silently ---
  const called = [...new Set([...app.matchAll(/api\.([a-zA-Z]+)/g)].map((m) => m[1]))].sort();
  check("inventory: client api.* set is exactly the audited writes + reads",
    JSON.stringify(called) === JSON.stringify([...WRITES, ...READS].sort()));
  check("server-only entries exist server-side and are never called by the client",
    SERVER_ONLY.every((n) => server0.includes(`${n}: defineAction`) && !app.includes(`api.${n}`)));
  check("shared component: pending line, alert on error, retry button only on error",
    has('mutationStatusLine("saving", pendingText)', 'outcome.phase === "error" ? "alert" : "status"',
      'outcome.phase === "error" && outcome.retry', 'className="mutation-retry-btn"'));
  check("css: retry touch target ≥44px, meaning not colour-only",
    /\.mutation-retry-btn \{[^}]*min-height: 44px/.test(css) && css.includes(".mutation-status"));

  // --- per-mutation wiring ---
  check("feedback: ◐/✓/⚠ worded states on the existing state machine",
    has('"◐ 保存中…"', "`✓ 已反馈：${feedbackState.selection}`", '"⚠ 未保存：这次反馈还没有记下来。"',
      '"⚠ 保存冲突：', "`⚠ 另一处已保存了", '"○ 尚未反馈"'));
  check("feedback: conflict/failure never saved; same-operation retry + conflict re-choose kept",
    has('result.conflict', '{ kind: "conflict"', "feedbackState.pendingOperationId ?? newRewardRequestId()",
      "重试保存", "改用我的选择", "recordFocusSaveOutcome(focusDraftStore"));
  check("checkin: ok adjudicated (forbidden ≠ 已保存), verbatim retry, status beside form",
    has("okMutationOutcome(result, \"已保存晨检\"", "() => saveFeeling.mutate(vars)",
      'pendingText="正在保存晨检…"', "if (result.ok) void queryClient.invalidateQueries")
    && !app.includes("saveFeeling.isSuccess"));
  check("diagnostics: forbidden is failure not verdict, lost request keeps last verdict + retry",
    has("if (result.forbidden)", "体检没有运行：仅所有者可查看数据状态。", '"体检完成，结果见下"',
      'pendingText="正在运行体检…"', "页面保留上次结果"));
  check("status save: three states, typed mode/dates kept on failure, verbatim retry",
    has('okMutationOutcome(result, "已保存状态期"', "() => save.mutate(vars)",
      "已填的类型和日期还在", 'pendingText="正在保存状态期…"'));
  check("status delete: no longer silent — pending row, ✓/⚠ outcome, same-id retry",
    has('"◐ 删除中…"', "已删除状态期（${vars.label}）", "() => remove.mutate(vars)",
      'pendingText="正在删除状态期…"'));
  check("reward save: row-keyed outcome survives edit close + refetch, verbatim retry",
    has("saveRewardStatus?.id === reward.id", "() => saveReward.mutate(args)",
      "已填写的名称和金币还在", 'pendingText="正在保存奖励…"'));
  check("reward goal: failure keeps previous goal in words + retry",
    has("原来的下一奖励目标保持不变", "() => setGoal.mutate(rewardId)", 'pendingText="正在保存下一奖励…"'));
  check("redeem: ◐ pending, ✓ receipt, ▲ unverified/unconfirmed kept",
    has('"◐ 兑换中…"', "已兑换 · 回执", "未核实 · 历史回执", "兑换结果未确认", "用同一请求重试兑换"));
  check("redeem: typed rejection is worded failure + fresh-preview retry, busy/loss keep requestId",
    has("兑换没有完成：${result.message}", '"重新预览这条奖励"', 'result.status === "busy"',
      "storePendingRedemption(draft)") && !app.includes("setNote(result.message);\n      setStage"));
  check("receipt lookup (read): ◐ pending, ⚠ failure notes, same-request buttons stay",
    has('"◐ 查询中…"', "⚠ 查询也失败了", "⚠ 还没有查到这笔兑换的回执"));
  check("game writes: all four adjudicated in-section with verbatim retries",
    has("settleGame(\"attrs\", result, () => allocate.mutate(args))",
      "settleGame(\"equip\", result, () => buy.mutate(itemId))",
      "settleGame(\"equip\", result, () => equip.mutate(itemId))",
      "settleGame(\"equip\", result, () => unequip.mutate(slot))",
      'failGame("attrs", "属性分配"', 'pendingText="正在分配属性点…"', "正在购买装备…")
    && !app.includes("actionNote"));
  check("refresh starts: dashboard 3 + shell 2 adjudicated, ◐ buttons, durable machine untouched",
    (app.match(/settleRefresh\(result, \[/g) ?? []).length === 5
    && has('"◐ 同步中…"', 'pendingText="正在启动同步…"', "persistentRefreshLine", "refreshPollingInterval",
      'status === "running" ? "●"') && !app.includes("syncRequestError"));
  check("refresh durable states still worded: ● 同步中 / ✓ 同步成功 / ✕ 同步失败，可重试",
    has('"同步失败，可重试"', '"同步成功"', "refreshStatusSymbol"));
  check("reads checked: dashboard/game/rewards errors worded ⚠ with refetch retry",
    // L2.4: the ⚠ design now comes from readErrorStateLine (symbol +
    // 读取失败 label locked in validate-l2-state-designs.mjs); each
    // read still words its failure and retries by read-only refetch.
    has('readErrorStateLine("健康看板", false)', "dashboard.refetch()", 'readErrorStateLine("角色与经验数据", false)', "game.refetch()",
      'readErrorStateLine("奖励清单", false)', "rewards.refetch()"));

  // --- retention / honesty guards ---
  const onErrorLines = app.split("\n").filter((l) => l.includes("onError:"));
  check("no onError clears typed input or selection",
    onErrorLines.length >= 12 && !onErrorLines.some((l) => /set(NewName|NewPrice|EditName|EditPrice|Feeling|Tags|Mode|StartDate|EndDate)\(/.test(l)));
  check("input clears happen only under result.ok (reward form)",
    app.includes('if (args.id === null) { setNewName(""); setNewPrice(""); }')
    && app.indexOf("if (result.ok) {", app.indexOf("const saveReward")) < app.indexOf('setNewName("")'));
  check("error wording: no transport error object reaches the UI",
    !/set\w*Outcome\([^)]*error\.(message|stack)/.test(app) && !app.includes("String(error)"));
  check("local-only state never claims saved (no MutationStatus on tabs/folds)",
    (app.match(/<MutationStatus /g) ?? []).length === 13);
  check("every write mutation defines onError (no silent SDK-only failure)",
    (app.match(/useMutation\(\{/g) ?? []).length === (app.match(/onError:/g) ?? []).length);
  return out;
}

let passed = 0;
let failures = 0;
const base = suite(app0, css0, loadHelpers(app0));
for (const [name, ok] of base) {
  if (ok) { passed += 1; console.log(`ok - ${name}`); }
  else { failures += 1; console.log(`FAIL - ${name}`); }
}

// Mutation controls: corrupt one wire at a time; the named check
// must flip red.
const controls = [
  ["rejection treated as saved", (a) => a.replace('if (result.ok) return { phase: "saved"', 'if (true) return { phase: "saved"'), "business rejection"],
  ["refresh partial failure hidden", (a) => a.replace("|| sourceFailed", ""), "one source in error"],
  ["checkin back to isSuccess", (a) => a.replace('pendingText="正在保存晨检…"', 'pendingText="x"'), "checkin:"],
  ["delete silent again", (a) => a.replace('pendingText="正在删除状态期…"', 'pendingText="x"'), "status delete:"],
  ["redeem rejection plain note", (a) => a.replace('"重新预览这条奖励"', '"x"'), "typed rejection"],
  ["game retry dropped", (a) => a.replace("() => buy.mutate(itemId))", "() => {})"), "game writes:"],
  ["unaudited client call", (a) => a.replace("api.getDashboard({})", "api.logSyncEvent({})"), "inventory:"],
  ["feedback symbol stripped", (a) => a.replace('"⚠ 未保存：这次反馈还没有记下来。"', '"未保存：这次反馈还没有记下来。"'), "feedback: ◐"],
  ["input cleared on error", (a) => a.replace('onError: (_error, args) => setSaveRewardStatus', 'onError: (_error, args) => { setNewName(""); setSaveRewardStatus'), "no onError clears"],
];
for (const [name, corrupt, needle] of controls) {
  const mutated = corrupt(app0);
  let flipped = false;
  try {
    flipped = suite(mutated, css0, loadHelpers(mutated)).some(([n, ok]) => n.includes(needle) && !ok);
  } catch { flipped = true; }
  if (mutated !== app0 && flipped) { passed += 1; console.log(`ok - mutation control flips red: ${name}`); }
  else { failures += 1; console.log(`FAIL - mutation control did not flip: ${name}`); }
}

console.log(`\nL2.3 mutation states: ${passed} passed, ${failures} failed (${base.length} assertions + ${controls.length} mutation controls)`);
process.exit(failures ? 1 : 0);
