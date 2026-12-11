// L2.4 state-designs validator (space-4 健康看板).
// Contract (plans.md L2.4): 「空态、加载、无权限、部分数据、错误和
// stale 都有独立设计，不复用模糊的通用提示。」 Each of the six
// states — plus 筛选无符合项, kept separate from the true empty —
// carries its own symbol + Chinese label + specific detail, never
// colour alone. Loading names what is being read and can never flash
// a fake empty; a true empty says the read succeeded and there really
// is nothing; forbidden is its own state (never empty, never failed,
// no restricted data); partial keeps the existing part, names every
// missing item and every conclusion that cannot be drawn, and never
// counts missing as 0; a read error distinguishes old-data-kept from
// nothing-to-show and retries read-only (refetch, never a refresh /
// sync mutation); stale only restates the server's existing freshness
// verdict with the real snapshot timestamp — surfaces without an
// existing threshold gain no freshness conclusion. Controls >= 44px.
// Presentation only: no formula, caliber, threshold, permission
// semantic, sync/save state machine, schema or data source changed.
//
// Method: extract and RUN the production pure helpers
// (SURFACE_STATE_DESIGNS, surfaceStateLine, loadingStateLine,
// emptyStateLine, filterEmptyStateLine, forbiddenStateLine,
// partialStateLine, readErrorStateLine, staleStateLine,
// readSurfaceState, strengthSourceState, muscleSourceState,
// sleepRegularityEmptyState) over synthetic inputs;
// inventory every api.* call in the client against the audited set;
// lock each surface's state wiring in source; prove the assertions
// bite with mutation controls executed for real. Synthetic/static
// only: no real health data, no app.db, no network, no mutation,
// refresh, sync or HealthKit read is ever triggered.
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(root, rel), "utf8");
const app0 = read("client/src/App.tsx");
const css0 = read("client/src/theme.css");
const server0 = read("server/src/actions.ts");
const refreshState0 = read("server/src/refresh-state.ts");

function loadHelpers(app) {
  const start = app.indexOf("export type SurfaceStateKind");
  const end = app.indexOf("\nfunction StateNotice", start);
  if (start < 0 || end < 0) throw new Error("L2.4 helper anchors missing");
  const js = stripTypeScriptTypes(app.slice(start, end)).replace(/^export /gm, "");
  return new Function(`${js}\nreturn { SURFACE_STATE_DESIGNS, surfaceStateLine, loadingStateLine, emptyStateLine, filterEmptyStateLine, forbiddenStateLine, partialStateLine, readErrorStateLine, staleStateLine, readSurfaceState, strengthSourceState, muscleSourceState, sleepRegularityEmptyState };`)();
}

// Audited client surface (same inventory L2.3 locked; L2.4 adds no
// call). Reads whose states this round designs:
const READS = ["getDashboard", "getGameState", "getRewards", "getRewardsSnapshot", "getRedemptionReceipt"];
const WRITES = [
  "saveWeekFocusFeedback", "saveMorningCheckin", "getSyncDiagnostics",
  "saveStatusPeriod", "deleteStatusPeriod", "saveReward", "setRewardGoal",
  "redeemReward", "allocateAttribute", "buyEquipment", "equipItem",
  "unequipItem", "refreshHealthData", "refreshHealth", "refreshStrengthTraining",
];
const SERVER_ONLY = ["initializeSnapshot", "saveHealthSnapshot", "saveStrengthTrainingSnapshot", "getRefreshStatus", "logSyncEvent"];

function suite(app, css, h) {
  const out = [];
  const check = (name, ok) => out.push([name, Boolean(ok)]);
  const has = (...needles) => needles.every((n) => app.includes(n));
  const count = (needle) => app.split(needle).length - 1;

  // --- pure helpers, run for real ---
  const designs = Object.values(h.SURFACE_STATE_DESIGNS);
  check("designs: 7 states, every symbol and label distinct",
    designs.length === 7
    && new Set(designs.map((d) => d.symbol)).size === 7
    && new Set(designs.map((d) => d.label)).size === 7
    && h.SURFACE_STATE_DESIGNS.loading.symbol === "◐"
    && h.SURFACE_STATE_DESIGNS.empty.symbol === "○"
    && h.SURFACE_STATE_DESIGNS.filterEmpty.symbol === "∅"
    && h.SURFACE_STATE_DESIGNS.forbidden.symbol === "⊘"
    && h.SURFACE_STATE_DESIGNS.partial.symbol === "◑"
    && h.SURFACE_STATE_DESIGNS.error.symbol === "⚠"
    && h.SURFACE_STATE_DESIGNS.stale.symbol === "▲");
  check("loading: names what is being read, claims no empty and no conclusion",
    h.loadingStateLine("奖励清单与兑换回执").startsWith("◐ 加载中：正在读取奖励清单与兑换回执")
    && h.loadingStateLine("x").includes("不显示空态"));
  check("empty: says the read succeeded",
    h.emptyStateLine("确实还没有记录。") === "○ 暂无数据：读取成功，确实还没有记录。");
  const filtered = h.filterEmptyStateLine("只看游泳", 12, "次 HealthKit 运动记录");
  check("filterEmpty: own design, names filter + unfiltered total, not no-data",
    filtered.startsWith("∅ 筛选无符合项：") && filtered.includes("「只看游泳」")
    && filtered.includes("共有 12 次") && filtered.includes("这不是没有数据"));
  const forbidden = h.forbiddenStateLine("奖励清单");
  check("forbidden: own design, no restricted data, not empty, not failed",
    forbidden.startsWith("⊘ 无权限：") && forbidden.includes("不显示任何受限数据")
    && forbidden.includes("这不是没有数据，也不是读取失败"));
  const partial = h.partialStateLine(["睡眠分期", "HRV"], ["深睡构成", "准备度"], "总时长");
  check("partial: shown part + each missing + each undecidable + never 0",
    partial.startsWith("◑ 部分数据：已有部分照常显示（总时长）")
    && partial.includes("缺失：睡眠分期、HRV")
    && partial.includes("因此无法判断：深睡构成、准备度")
    && partial.includes("缺失不按 0 计"));
  const errOld = h.readErrorStateLine("健康看板", true);
  const errNone = h.readErrorStateLine("健康看板", false);
  check("error: old-data-kept differs from nothing-to-show, retry read-only",
    errOld !== errNone
    && errOld.startsWith("⚠ 读取失败：") && errOld.includes("保留上次成功读到的数据")
    && errNone.includes("也没有上次成功读到的数据可显示")
    && errOld.includes("只读重试读取，不会触发同步")
    && errNone.includes("只读重试读取，不会触发同步")
    && errOld.includes("没有被改动") && errNone.includes("没有被改动"));
  check("stale: only the existing stale verdict, real timestamp attached",
    h.staleStateLine("stale", "Apple 健康", "12月8日 09:12", "2 天前")
      === "▲ 数据已过期：Apple 健康快照版本 12月8日 09:12（2 天前），已超过 24 小时预期刷新周期；页面上仍是这份已存数据，不代表现在的状态。"
    && h.staleStateLine("fresh", "Apple 健康", "t", "a") === null
    && h.staleStateLine("today", "Apple 健康", "t", "a") === null
    && h.staleStateLine("missing", "Apple 健康", null, null) === null
    && h.staleStateLine("stale", "训练记录", null, null).includes("时刻不可解析"));
  const rs = h.readSurfaceState;
  check("adjudication: forbidden outranks error and pending",
    rs({ isPending: false, isError: true, hasData: true, forbidden: true }) === "forbidden"
    && rs({ isPending: true, isError: false, hasData: false, forbidden: true }) === "forbidden");
  check("adjudication: error keeps old data; error without data is its own state",
    rs({ isPending: false, isError: true, hasData: true, forbidden: false }) === "error-with-data"
    && rs({ isPending: false, isError: true, hasData: false, forbidden: false }) === "error-no-data");
  check("adjudication: no data and no error is loading, never a fake empty",
    rs({ isPending: true, isError: false, hasData: false, forbidden: false }) === "loading"
    && rs({ isPending: false, isError: false, hasData: false, forbidden: false }) === "loading"
    && rs({ isPending: false, isError: false, hasData: true, forbidden: false }) === "ready");
  check("strength source: corrupt is a read failure, missing/ok are distinct empties",
    h.strengthSourceState("corrupt", "n").kind === "error"
    && h.strengthSourceState("corrupt", "n").text.includes("这不是没有训练")
    && h.strengthSourceState("missing", "n").kind === "empty"
    && h.strengthSourceState("missing", "n").text.includes("还没有同步过")
    && h.strengthSourceState("ok", "n").kind === "empty"
    && h.strengthSourceState("ok", "n").text.includes("快照里确实还没有训练")
    && h.strengthSourceState("ok", "note-x").text.includes("note-x"));
  // Muscle distribution, no workouts: the corrupt placeholder also
  // carries no workouts, so corrupt must be 读取失败 and must never
  // claim 读取成功； only missing/ok are true empties, worded apart.
  check("muscle source: corrupt placeholder is 读取失败, missing/ok distinct true empties",
    h.muscleSourceState("corrupt", "n").kind === "error"
    && h.muscleSourceState("corrupt", "n").text.startsWith("⚠ 读取失败：")
    && h.muscleSourceState("corrupt", "n").text.includes("肌群分布无法显示")
    && h.muscleSourceState("corrupt", "n").text.includes("这不是没有训练")
    && !h.muscleSourceState("corrupt", "n").text.includes("读取成功")
    && !h.muscleSourceState("corrupt", "n").text.includes("确实尚无力量训练记录")
    && h.muscleSourceState("missing", "n").kind === "empty"
    && h.muscleSourceState("missing", "n").text.startsWith("○ 暂无数据：读取成功，确实还没有同步过训练记录")
    && h.muscleSourceState("ok", "n").kind === "empty"
    && h.muscleSourceState("ok", "n").text.startsWith("○ 暂无数据：读取成功，已存快照里确实尚无力量训练记录")
    && new Set(["corrupt", "missing", "ok"].map((s) => h.muscleSourceState(s, "n").text)).size === 3);
  // Sleep regularity, no usable night: 当天没戴表 is the only label a
  // complete sleep query produces, so only it is the true empty;
  // unconfirmed/incomplete coverage is ◑ partial naming the missing
  // records and both undecidable standard deviations.
  const sleepPartial = (label) => h.sleepRegularityEmptyState(label);
  check("sleep regularity empty: confirmed coverage is ○, unconfirmed is ◑ naming missing + both SDs",
    h.sleepRegularityEmptyState("当天没戴表").kind === "empty"
    && h.sleepRegularityEmptyState("当天没戴表").text.startsWith("○ 暂无数据：读取成功，本窗口确实没有可用睡眠记录（睡眠查询覆盖已确认完整")
    && ["覆盖未确认", "还没同步完", "来源不可用", null].every((label) => {
      const state = sleepPartial(label);
      return state.kind === "partial"
        && state.text.startsWith("◑ 部分数据：已有部分照常显示（窗口与有效晚数）")
        && state.text.includes(`缺失：本窗口可用睡眠记录（${label ?? "覆盖未确认"}，不能断定确实没有睡眠）`)
        && state.text.includes("因此无法判断：睡眠中点标准差、开始时刻（代理）标准差")
        && state.text.includes("缺失不按 0 计")
        && !state.text.includes("读取成功");
    }));

  // --- inventory ---
  const called = [...new Set([...app.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))].sort();
  check("inventory: client calls exactly the audited reads + writes, no server-only entry",
    JSON.stringify(called) === JSON.stringify([...READS, ...WRITES].sort())
    && SERVER_ONLY.every((name) => !app.includes(`api.${name}(`)));

  // --- query read paths ---
  check("dashboard: adjudicated surface, error-with-data banner above kept data, named loading, own forbidden",
    has("const surface = readSurfaceState({ isPending: dashboard.isPending",
      'surface === "error-with-data" ? <StateNotice kind="error" text={readErrorStateLine("健康看板", true)}',
      'loadingStateLine("健康看板（Apple 健康快照、训练记录、准备度与数据状态）")',
      "<h1>⊘ 无权限</h1>", 'forbiddenStateLine("此看板的所有者个人健康记录")')
    && app.indexOf('readErrorStateLine("健康看板", true)') < app.indexOf("<Dashboard snapshot="));
  check("dashboard shell: corrupt health is 读取失败 not 还没有; corrupt strength named too",
    has('dashboard.data.healthState === "corrupt" ? "健康快照损坏" : "还没有健康数据"',
      "这不是没有健康数据。重新同步 Apple 健康后",
      'dashboard.data.strengthState === "corrupt"',
      'emptyStateLine("确实尚未同步过 Apple 健康。'));
  check("strength-only: partial design names every undecidable health conclusion",
    has('["步数", "心率", "HRV", "睡眠", "准备度"]', "独立保存的训练记录，不受影响"));
  check("game: ok===false is a read failure, forbidden separate, old character kept",
    has("isError: game.isError || (game.data !== undefined && !game.data.forbidden && !game.data.ok)",
      "hasData: game.data?.ok === true",
      'forbiddenStateLine("角色、经验与结算账本")',
      'readErrorStateLine("角色与经验数据", true)',
      'loadingStateLine("角色、经验、金币与结算账本")')
    && !app.includes("game.isError || !game.data || game.data.forbidden"));
  check("rewards + goal: forbidden separate, error-with-data kept, header claims nothing when refused",
    has('forbiddenStateLine("奖励清单与兑换回执")', 'forbiddenStateLine("下一奖励目标")',
      'readErrorStateLine("奖励清单", true)', 'readErrorStateLine("下一奖励目标", true)',
      'surface !== "ready" && surface !== "error-with-data" ? "自设清单"',
      'pendingIntent && surface !== "forbidden"')
    && !app.includes("rewards.isError || !data || data.forbidden"));
  check("receipt lookup forbidden is not not-found; recheck failure worded at both sites",
    has('lookupNote: forbiddenStateLine("兑换回执")')
    && count('readErrorStateLine("金币余额的只读重查", true)') === 2
    && has("Promise<boolean>"));
  check("feedback read failure keeps last look-back under the error design",
    has('surfaceStateLine("error", "暂时读不到最新状态，下面保留上次成功读到的回看。")',
      "⚠ 读取失败：暂时读不到最新状态，上次保存的反馈是"));

  // --- empty / filter / partial surfaces ---
  check("no vague generic empty remains: empty-inline gone, StateNotice everywhere",
    !app.includes('className="empty-inline"') && count("<StateNotice") >= 60);
  check("filter: swim filter over a non-empty list is ∅, an empty list stays ○",
    has('workoutFilter === "swim" && allWorkouts.length ? <StateNotice kind="filterEmpty" text={filterEmptyStateLine("只看游泳", allWorkouts.length,'));
  check("true empties worded as read-succeeded across panels",
    has('emptyStateLine("同步台账里确实还没有任何记录',
      'emptyStateLine("确实尚未设置任何状态期',
      'emptyStateLine("确实还没有自设奖励',
      'emptyStateLine("确实还没有兑换回执',
      'emptyStateLine("确实暂无结算记录',
      'emptyStateLine("统一时间线里确实还没有任何有记录的日子',
      'emptyStateLine("确实还没有设下一奖励目标'));
  check("partial panels: sleep stages / ACWR history / sleep-debt nights / samples / month anchor",
    has('partialStateLine(["睡眠分期（本次同步暂未返回）"]',
      "历史不足 28 天`], [\"满 28 天口径的慢性负荷\"]",
      "晚无睡眠记录（${sleepDebt.missingDates",
      "样本不足（当前 ${pairedCount}/${threshold}",
      'partialStateLine(["合法的数据日期（月度窗口的锚点）"]',
      "◑ 部分数据：样本不足 · 已记录"));
  check("partial panels: rolled-out detail / trends fallback / readiness absent / coverage chip / balance",
    has('partialStateLine(["当时明细未保留（已存样本只覆盖最近一段，这段时间的明细已滚出）"], ["这段时间练了什么"]',
      'partialStateLine(["服务端趋势窗口"]',
      '["身体准备度分数", "今日训练建议"]',
      "◑ 部分数据：${gappedFields.join",
      'partialStateLine(["可核实的金币余额（余额暂不可核实）"], ["能否发起新的兑换（暂时不能）"]',
      'partialStateLine(["逐源数据状态（这次读取没有带回）"]'));
  check("strength panels use the source verdict, never the bare note as an empty",
    count("strengthSourceState(") >= 3
    && has("sourceState={strengthState}", 'strengthState ?? "ok"')
    && !app.includes("{strength.note}</p>") && !app.includes("{snapshot.strengthTraining.note}</p>"));
  check("muscle wiring: strengthState threaded into the panel at both call sites, no unconditional empty",
    has('function MuscleStatusPanel({ strength, strengthState }: { strength: StrengthTraining; strengthState: DashboardResponse["strengthState"] })',
      "<StateNotice {...muscleSourceState(strengthState, strength.note)} />",
      '<MuscleStatusPanel strength={snapshot.strengthTraining} strengthState={strengthState ?? "ok"} />',
      "<MuscleStatusPanel strength={strength} strengthState={strengthState} />",
      "strengthState={dashboard.data.strengthState} dataStatus={dashboard.data.dataStatus}")
    && (app.match(/<MuscleStatusPanel /g) ?? []).length === 2
    && !app.includes('kind="empty" text={emptyStateLine("已存快照里确实尚无力量训练记录'));
  check("sleep wiring: no-usable-night branch and collapsed summary use the adjudicated design, old — line gone",
    has("const emptyState = sleepRegularityEmptyState(result.missingLabel);",
      "<StateNotice {...emptyState} />",
      '${emptyDesign.symbol} ${emptyDesign.label} · ${result.missingLabel ?? "覆盖未确认"}')
    && !app.includes("暂无可用睡眠记录 ·"));

  // --- stale discipline ---
  check("stale: only DataStatus restates the server verdict with the real timestamp",
    has("staleStateLine(row.freshness, row.label, row.updatedAt ? updatedLabel(row.updatedAt) : null")
    && count("staleStateLine(row.freshness") === 2
    && !/staleStateLine\("(?!stale)/.test(app.replace(/export function staleStateLine[\s\S]*?\n}\n/, "")));
  check("stale thresholds unchanged server-side (120min / 24h / expected cycle)",
    server0.includes("ageMinutes <= 120") && server0.includes("ageMinutes <= 24 * 60")
    && refreshState0.includes("REFRESH_EXPECTED_CYCLE_MS = 24 * 60 * 60_000")
    && server0.includes('"▲ 数据已超过 24 小时预期刷新周期"'));
  const gameSlice = app.slice(app.indexOf("function NextRewardGoal"), app.indexOf("function Dashboard"));
  check("no invented freshness where no threshold exists (game / rewards / receipts)",
    !gameSlice.includes("已过期") && !gameSlice.includes("staleStateLine")
    && gameSlice.includes("已结算至 ${fullDateLabel(data.settledThroughDate)}"));

  // --- retries + controls ---
  const retryLines = app.split("\n").filter((l) => l.includes("retry={") || l.includes("retry={recheck}"));
  check("every state retry is read-only (refetch / recheck, never a sync mutation)",
    retryLines.length >= 8
    && retryLines.every((l) => !/\.mutate\(|refreshHealth|refreshStrength/.test(l.replace(/<Dashboard[\s\S]*$/, "")) || l.includes("dashboard.refetch()")));
  check("controls >= 44px: state retry and state sync buttons",
    css.includes(".state-retry-btn { min-height: 44px; min-width: 44px;")
    && css.includes(".empty-state .sync-button, .source-notice .sync-button { min-height: 44px;"));
  check("state line inherits panel colour (readable light and dark, colour never alone)",
    css.includes(".state-notice {") && css.includes("color: inherit;"));
  check("permissions untouched: server owner gates still return forbidden with no data",
    server0.includes("if (!isOwner(ctx)) return { forbidden: true, snapshot: null")
    && server0.includes("if (!isOwner(ctx)) return { forbidden: true, found: false, receipt: null };"));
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
  ["forbidden merged into error", (a) => a.replace('if (input.forbidden) return "forbidden";', ""), "forbidden outranks"],
  ["error drops old data", (a) => a.replace('input.hasData ? "error-with-data" : "error-no-data"', '"error-no-data"'), "error keeps old data"],
  ["fake empty while loading", (a) => a.replace('if (input.isPending || !input.hasData) return "loading";', 'if (input.isPending) return "loading";'), "never a fake empty"],
  ["empty loses read-succeeded", (a) => a.replace('`读取成功，${detail}`', "`${detail}`"), "empty: says the read succeeded"],
  ["partial counts missing as 0 silently", (a) => a.replace("。缺失不按 0 计。", "。"), "never 0"],
  ["stale invented for fresh", (a) => a.replace('if (freshness !== "stale") return null;', ""), "stale: only the existing"],
  ["corrupt strength as empty", (a) => a.replace('if (state === "corrupt") {', 'if (state === "never") {'), "strength source:"],
  ["filter empty as true empty", (a) => a.replace('workoutFilter === "swim" && allWorkouts.length', 'workoutFilter === "never" && allWorkouts.length'), "filter: swim filter"],
  ["game forbidden merged again", (a) => a.replace('forbiddenStateLine("角色、经验与结算账本")', 'readErrorStateLine("角色", false)'), "game: ok===false"],
  ["retry becomes a sync mutation", (a) => a.replace("retry={() => void game.refetch()}", "retry={() => refreshHealth.mutate()}"), "every state retry is read-only"],
  ["unaudited client call", (a) => a.replace("api.getDashboard({})", "api.logSyncEvent({})"), "inventory:"],
  ["designs share a symbol", (a) => a.replace('forbidden: { symbol: "⊘"', 'forbidden: { symbol: "⚠"'), "every symbol and label distinct"],
  ["muscle corrupt placeholder poses as empty", (a) => a.replace('return { kind: "error", text: surfaceStateLine("error", `训练快照已损坏，暂时读不出来，肌群分布无法显示', 'return { kind: "empty", text: emptyStateLine(`已存快照里确实尚无力量训练记录，肌群分布无法显示'), "muscle source:"],
  ["muscle panel drops strengthState", (a) => a.replace("muscleSourceState(strengthState, strength.note)", 'muscleSourceState("ok", strength.note)'), "muscle wiring:"],
  ["sleep unconfirmed coverage poses as true empty", (a) => a.replace('if (missingLabel === "当天没戴表") {', "if (true) {"), "sleep regularity empty:"],
  ["sleep partial drops the undecidable SDs", (a) => a.replace('["睡眠中点标准差", "开始时刻（代理）标准差"]', "[]"), "sleep regularity empty:"],
  ["sleep branch back to the old — line", (a) => a.replace("<StateNotice {...emptyState} />", '<p className="sleep-reg-warn">— 暂无可用睡眠记录 · 覆盖未确认</p>'), "sleep wiring:"],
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

console.log(`\nL2.4 state designs: ${passed} passed, ${failures} failed (${base.length} assertions + ${controls.length} mutation controls)`);
process.exit(failures ? 1 : 0);
