// L0.3/L0.5 synthetic validation. Run: bun validate-l0-access-logs.mjs
// Real production handlers; fakes only at ctx boundaries (db spy / in-memory
// SQLite from real migrations / agent). No real data, session, or network.
import { Database } from "bun:sqlite";
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/bun-sqlite";

const { Actions } = await import(process.env.L0_ACTIONS_PATH ?? "./server/src/actions.ts");
let passed = 0, failures = 0;
const check = (name, ok) => { ok ? passed++ : failures++; console.log(`${ok ? "PASS" : "FAIL"}: ${name}`); };

const SENTINEL = "SENTINEL /home/synthetic/private/app.db {\"hrv\":98765,\"volume\":43210} balance=13579";
const owner = { source: "local", authenticated: true, spaceSlug: "space-4", userId: "synthetic-owner", ownerUserId: "synthetic-owner", isOwner: true };
const nonOwner = { ...owner, userId: "synthetic-non-owner", isOwner: false };
const SYNC = ["refreshHealthData", "saveHealthSnapshot", "saveStrengthTrainingSnapshot"];

const ARGS = {
  getDashboard: {}, getGameState: {}, allocateAttribute: { attribute: "strength", count: 1 },
  buyEquipment: { itemId: SENTINEL }, equipItem: { itemId: SENTINEL }, unequipItem: { slot: "weapon" },
  getRewards: {}, getRewardsSnapshot: {}, saveReward: { id: null, name: SENTINEL, price: 13579 },
  setRewardGoal: { rewardId: 98765 },
  redeemReward: { requestId: "sentinel-request-1", rewardId: 98765, rewardRevision: 1, price: 13579, expectedBalanceVersion: 0 },
  getRedemptionReceipt: { requestId: SENTINEL }, initializeSnapshot: {},
  saveMorningCheckin: { date: "2026-01-01", feeling: 7 },
  saveStatusPeriod: { id: null, mode: "生病", startDate: "2026-01-01", endDate: "2026-01-02" },
  deleteStatusPeriod: { id: 98765 },
  saveWeekFocusFeedback: { windowStart: "2026-01-01", windowEnd: "2026-01-07", focusText: SENTINEL, basisText: SENTINEL, snapshotVersion: SENTINEL, feedback: "有帮助", expectedRevision: 0, operationId: "sentinel-op-1" },
  saveHealthSnapshot: { note: SENTINEL }, saveStrengthTrainingSnapshot: { note: SENTINEL },
  refreshHealth: {}, refreshStrengthTraining: {}, getRefreshStatus: { taskId: SENTINEL },
  logSyncEvent: { source: "health", status: "failed", note: SENTINEL },
  getSyncDiagnostics: {}, refreshHealthData: {},
};

function spyCtx(viewer) {
  const calls = { db: 0, spawn: 0, status: 0, invalidate: 0, fetch: 0 };
  return { calls, ctx: {
    slug: "space-4", invocationId: "synthetic", spaceDir: "/synthetic", viewer,
    db: () => { calls.db++; throw new Error("db touched"); },
    blobs: {}, inference: {}, tool: {}, emit() {},
    agent: { spawnTask: async () => { calls.spawn++; return { ok: false }; }, status: async () => { calls.status++; return { status: "unknown" }; } },
    invalidateQueries: () => { calls.invalidate++; },
  } };
}

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error("network forbidden in test"); };

check("action inventory exact (25, args cover all)", Object.keys(Actions).length === 25
  && Object.keys(Actions).every((k) => k in ARGS));

for (const [label, viewer, names] of [
  ["non-owner", nonOwner, Object.keys(Actions)],
  ["no-viewer", undefined, Object.keys(Actions).filter((k) => !SYNC.includes(k))],
  ["null-viewer", null, Object.keys(Actions).filter((k) => !SYNC.includes(k))],
]) {
  for (const name of names) {
    const { ctx, calls } = spyCtx(viewer);
    let result, threw = false;
    try { result = await Actions[name].handler(ctx, structuredClone(ARGS[name])); } catch { threw = true; }
    const text = JSON.stringify(result ?? null);
    check(`${label} ${name}: typed forbidden, zero db/spawn/status/invalidate, no sentinel echo`,
      !threw && result?.forbidden === true && calls.db === 0 && calls.spawn === 0 && calls.status === 0
      && calls.invalidate === 0 && !text.includes("SENTINEL") && !text.includes("98765") && !text.includes("13579"));
  }
}
check("zero fetch across matrix", fetchCalls === 0);

// In-memory DB harness (real migrations) for authorized + L0.5 paths.
function harness() {
  const sqlite = new Database(":memory:");
  for (const f of readdirSync(new URL("./drizzle/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort())
    for (const st of readFileSync(new URL(`./drizzle/${f}`, import.meta.url), "utf8").split("--> statement-breakpoint"))
      if (st.trim()) sqlite.exec(st);
  const orm = drizzle(sqlite); let spawns = 0;
  const base = { slug: "space-4", invocationId: "synthetic", spaceDir: "/synthetic", viewer: owner,
    db: () => orm, blobs: {}, inference: {}, tool: {}, emit() {}, invalidateQueries() {},
    agent: { spawnTask: async () => ({ ok: true, taskId: `synthetic-${++spawns}`, agentId: "a", messageId: "m" }),
             status: async () => ({ status: "running", returnContractStatus: "pending" }) } };
  return { sqlite, ctx: base, as: (viewer) => ({ ...base, viewer }), spawns: () => spawns };
}

{
  const h = harness();
  const dash = await Actions.getDashboard.handler(h.ctx, {});
  check("owner empty dashboard distinguishable from forbidden", dash.forbidden === false && dash.snapshot === null);
  const rewards = await Actions.getRewardsSnapshot.handler(h.ctx, {});
  check("owner empty rewards distinguishable", rewards.forbidden === false && rewards.rewards.length === 0);
  // L0.1 exception intact: no-viewer refresh entry spawns via fake agent.
  const h2 = harness();
  const r = await Actions.refreshHealthData.handler(h2.as(undefined), {});
  check("L0.1 no-viewer refreshHealthData still works", r.forbidden === false && h2.spawns() === 2);
  const s = await Actions.saveStrengthTrainingSnapshot.handler(h2.as(undefined),
    { updatedAt: new Date().toISOString(), displayUnit: "lb", workouts: [], weeklyTrend: [], note: "synthetic" });
  check("L0.1 no-viewer save callback still works", s.forbidden === false && s.outcome === "applied");
  const log = h2.sqlite.query("SELECT note, item_count FROM sync_log").all();
  check("saved ledger fixed text, no counts", log.every((x) => x.item_count === 0 && !/\d/.test(x.note)));
}
{
  const h = harness();
  await Actions.logSyncEvent.handler(h.ctx, { source: "health", status: "failed", note: SENTINEL });
  const rows = h.sqlite.query("SELECT note FROM sync_log").all();
  check("logSyncEvent sentinel never stored", rows.length === 1 && !rows[0].note.includes("SENTINEL") && !/\d/.test(rows[0].note));
  // Legacy free-text row + legacy refresh error/result must read back fixed.
  const now = Date.now();
  h.sqlite.query("INSERT INTO sync_log (source,status,item_count,note,created_at) VALUES ('strength','failed',43210,?,?)").run(SENTINEL, now);
  h.sqlite.query("INSERT INTO refresh_state (source,status,error,error_code,result,created_at,updated_at) VALUES ('health','error',?,'task_failed',?,?,?)").run(SENTINEL, SENTINEL, now, now);
  const diag = await Actions.getSyncDiagnostics.handler(h.ctx, {});
  const text = JSON.stringify(diag);
  check("legacy ledger/refresh sentinel never presented", !text.includes("SENTINEL") && !text.includes("43210") && !text.includes("/home/synthetic"));
  check("diagnostics ledger row fixed", h.sqlite.query("SELECT note FROM sync_log WHERE status='diagnosed'").all().every((x) => x.note === "一键体检已完成"));
}

// L0.5 source scan: no console logging, no upstream exception text in
// returned/stored strings, ledger writers take categories only.
if (!process.env.L0_ACTIONS_PATH) {
  const server = readdirSync(new URL("./server/src/", import.meta.url)).filter((n) => n.endsWith(".ts"))
    .map((n) => readFileSync(new URL(`./server/src/${n}`, import.meta.url), "utf8")).join("\n");
  const client = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
  check("scan: no console.* in server/client", !/console\.(log|warn|error|info|debug)/.test(server + client));
  check("scan: error.message only in shared-capability code check", (server.match(/error\.message/g) ?? []).length === 1 && server.includes("shared_artifact_vm_capability_unavailable"));
  check("scan: client never renders raw error message", !client.includes("error.message") && !client.includes("String(error"));
  check("scan: recordSyncLog has no free-text note param", !/recordSyncLog\(ctx, \{[^}]*note:/s.test(server) && server.includes("category: SyncLogCategory"));
  check("scan: no balance numbers in insufficient error text", !server.includes("已保存余额 ${") && !server.includes("当前余额 ${"));
  check("scan: thrown errors fixed", [...server.matchAll(/throw new Error\(([^)]*)\)/g)].every((m) => /^"[^"$]*"$/.test(m[1].trim())));
}

// Mutation tests: each mutant must flip this suite to failure.
if (!process.env.L0_ACTIONS_PATH) {
  const mutants = [
    ["isOwner always true", "actions.ts", "return ctx.viewer?.isOwner === true;", "return true;"],
    ["sync channel admits non-owner", "actions.ts", "return ctx.viewer === undefined || ctx.viewer === null || ctx.viewer.isOwner === true;", "return true;"],
    ["ledger read echoes stored text", "sync-log-text.ts", "  }\n  return genericNote(source, status);\n}", "  }\n  return stored;\n}"],
    ["refresh read echoes stored error", "refresh-state.ts", "KNOWN_REFRESH_ERRORS.has(row.error) ? row.error", "true ? row.error"],
  ];
  for (const [label, file, from, to] of mutants) {
    const dir = new URL("./.l0-mutant/", import.meta.url);
    rmSync(dir, { recursive: true, force: true });
    cpSync(new URL("./server/src/", import.meta.url), dir, { recursive: true });
    const path = new URL(file, dir); const src = readFileSync(path, "utf8");
    if (!src.includes(from)) { check(`mutation ${label}: anchor present`, false); continue; }
    writeFileSync(path, src.replace(from, to));
    const proc = Bun.spawnSync(["bun", "validate-l0-access-logs.mjs"],
      { cwd: new URL(".", import.meta.url).pathname, env: { ...process.env, L0_ACTIONS_PATH: "./.l0-mutant/actions.ts" }, stdout: "pipe", stderr: "pipe" });
    check(`mutation flips suite: ${label}`, proc.exitCode !== 0);
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
