// L0.3 + L0.5 validation — 陪伴复利 (space-13).
// L0.3: every action is strict owner-only (ctx.viewer?.isOwner === true),
//   guard before any DB/seed/spawn/fetch/invalidate; refused calls return a
//   stable typed forbidden state with no caller echo and no personal payload.
// L0.5: no sensitive logs; unexpected exceptions are discarded whole at the
//   handler boundary and only the fixed category failure:"internal" leaves.
// Real handlers run against throwaway in-memory libsql DBs; synthetic data
// only, the real app.db is never opened. Mutations are executed from mutated
// copies of the real source and must flip the corresponding check.
// Run: bun validate-l0-access-errors.mjs
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}
const root = fileURLToPath(new URL(".", import.meta.url));
const serverSrc = readFileSync(join(root, "server/src/actions.ts"), "utf8");
const clientSrc = ["App.tsx", "saveOutcome.ts", "main.tsx", "api.ts"]
  .map((f) => readFileSync(join(root, "client/src", f), "utf8")).join("\n");

const SENTINELS = [
  "SENTINEL_PRIVATE_FAMILY_NOTE_9f3",           // personal-detail style
  "/home/sentinel-user/private/app.db",          // full local path style
  '{"sentinel_raw":"upstream-json-9f3"}',        // raw upstream JSON style
];
const SENTINEL_TEXT = SENTINELS.join(" ");
const noSentinel = (v) => !SENTINELS.some((s) => JSON.stringify(v).includes(s));

/* ---------- source scan ---------- */
check("source: strict gate is ctx.viewer?.isOwner === true",
  serverSrc.includes("return ctx.viewer?.isOwner === true;"));
check("source: no console/logger/stdout logging in server or client",
  !/console\.|logger\.|process\.std(out|err)/.test(serverSrc + clientSrc));
check("source: no raw error message rendering/echo (.message, String(error/e), JSON.stringify(error))",
  !/\.message\b|String\((e|error|err)\)|JSON\.stringify\((e|error|err)\)/.test(serverSrc + clientSrc));
check("source: every catch discards the exception binding (catch { only)",
  !/catch\s*\(/.test(serverSrc) && (serverSrc.match(/catch \{/g) ?? []).length >= 6);
check("source: client failure notice is fixed wording",
  clientSrc.includes('setFailureNoticeText(() => "操作失败，请重试。")'));
check("source: no viewer identity fields (v28)",
  !/viewerFbid|ownerFbid|displayName/.test(serverSrc));

const { Actions } = await import("./server/src/actions.ts");
const schema = await import("./server/src/schema.ts");
const { createClient } = await import("@libsql/client");
const { drizzle } = await import("drizzle-orm/libsql");

const EXPECTED = ["getDashboard", "addActivity", "recordFamilyActivityFromChat", "deleteActivity", "addType", "deleteType"];
check("inventory: action list is exactly the 6 audited actions",
  JSON.stringify(Object.keys(Actions).sort()) === JSON.stringify([...EXPECTED].sort()),
  Object.keys(Actions).join(","));
check("v26: every action has a description",
  EXPECTED.every((n) => typeof Actions[n].description === "string" && Actions[n].description.length > 10));

async function makeDb() {
  const client = createClient({ url: ":memory:" });
  for (const f of readdirSync(join(root, "drizzle")).filter((x) => x.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(join(root, "drizzle", f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await client.execute(stmt.trim());
    }
  }
  return { client, db: drizzle(client, { schema }) };
}
function makeCtx(db, viewer) {
  const state = { dbCalls: 0, invalidates: 0, spawns: 0, tools: 0 };
  const ctx = {
    slug: "space-13-validate", invocationId: "l0", spaceDir: "", viewer,
    db: () => { state.dbCalls++; return db; },
    invalidateQueries: () => { state.invalidates++; },
    agent: { spawnTask: async () => { state.spawns++; throw new Error(SENTINEL_TEXT); } },
    tool: new Proxy({}, { get: () => { state.tools++; throw new Error(SENTINEL_TEXT); } }),
    inference: { complete: async () => { state.tools++; throw new Error(SENTINEL_TEXT); } },
    executePrivileged: async () => { state.tools++; throw new Error(SENTINEL_TEXT); },
  };
  return { ctx, state };
}
const OWNER = { id: "owner-1", isOwner: true };
const NON_OWNER = { id: "someone-else", isOwner: false };
async function call(actions, name, ctx, args) {
  const a = actions[name];
  const res = await a.handler(ctx, a.request.parse(args));
  a.response.parse(res);
  return res;
}
function todayKey() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
const TODAY = todayKey();
const PAST = "2026-01-15";
// Caller inputs deliberately carry sentinels (within schema limits).
const INPUTS = {
  getDashboard: {},
  addActivity: { date: PAST, typeName: "陪玩", minutes: 33, note: SENTINELS[0], requestKey: "l0-sentinel-key-0001" },
  recordFamilyActivityFromChat: { date: PAST, typeName: "户外", minutes: null, note: SENTINELS[1], requestKey: "l0-sentinel-key-0002" },
  deleteActivity: { id: 1 },
  addType: { name: "哨兵类型9f3" },
  deleteType: { id: 1 },
};
const isForbidden = (n, r) => n === "getDashboard"
  ? r.forbidden === true && r.failure === null && r.totalCount === 0 && r.types.length === 0 &&
    r.series.length === 0 && r.calendar.length === 0 && r.recentActivities.length === 0 &&
    r.lastActivityDate === null && r.futureRecordCount === 0 && r.totalKnownMinutes === 0
  : r.ok === false && r.forbidden === true && r.failure === null &&
    (r.id === undefined || r.id === null);
async function dump(client) {
  const out = {};
  for (const t of ["activity_types", "ledger_meta", "family_request_keys", "family_activities"]) {
    const r = await client.execute(`SELECT * FROM ${t} ORDER BY rowid`);
    out[t] = r.rows.map((row) => ({ ...row }));
  }
  return JSON.stringify(out);
}

/* ---------- owner normal flow (all 6) + seed sentinel rows ---------- */
const { client, db } = await makeDb();
{
  const { ctx } = makeCtx(db, OWNER);
  const dash = await call(Actions, "getDashboard", ctx, {});
  check("owner: getDashboard normal (7 presets, no failure)", dash.forbidden === false && dash.failure === null && dash.types.length === 7);
  const add = await call(Actions, "addActivity", ctx, INPUTS.addActivity);
  check("owner: addActivity normal", add.ok === true && add.failure === null && add.id !== null);
  const chat = await call(Actions, "recordFamilyActivityFromChat", ctx,
    { date: PAST, typeName: "户外", minutes: null, note: SENTINELS[2], requestKey: "l0-owner-chat-00001" });
  check("owner: recordFamilyActivityFromChat normal", chat.ok === true && chat.source === "聊天记录" && chat.failure === null);
  const t = await call(Actions, "addType", ctx, { name: "临时类型" });
  check("owner: addType normal", t.ok === true && t.id !== null && t.failure === null);
  const dt = await call(Actions, "deleteType", ctx, { id: t.id });
  check("owner: deleteType normal", dt.ok === true && dt.failure === null);
  const extra = await call(Actions, "addActivity", ctx,
    { date: PAST, typeName: "阅读", minutes: 5, note: null, requestKey: "l0-owner-del-000001" });
  const del = await call(Actions, "deleteActivity", ctx, { id: extra.id });
  check("owner: deleteActivity normal", del.ok === true && del.failure === null);
}

/* ---------- non-owner + anonymous matrix: forbidden, zero touch, rows unchanged ---------- */
const before = await dump(client);
let fetchCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { fetchCalls++; throw new Error(SENTINEL_TEXT); };
try {
  for (const [label, viewer] of [["non-owner", NON_OWNER], ["anonymous", undefined], ["null-viewer", null]]) {
    for (const name of EXPECTED) {
      const { ctx, state } = makeCtx(db, viewer);
      const res = await call(Actions, name, ctx, INPUTS[name]);
      check(`L0.3 ${label} ${name}: typed forbidden, zero payload`, isForbidden(name, res));
      check(`L0.3 ${label} ${name}: zero DB/spawn/tool/invalidate`,
        state.dbCalls === 0 && state.spawns === 0 && state.tools === 0 && state.invalidates === 0);
      check(`L0.3/L0.5 ${label} ${name}: no sentinel/caller echo`,
        noSentinel(res) && !JSON.stringify(res).includes("l0-sentinel") &&
        !JSON.stringify(res).includes("哨兵类型") &&
        (name === "getDashboard" || !JSON.stringify(res).includes(PAST)));
    }
  }
} finally { globalThis.fetch = realFetch; }
check("L0.3: zero fetch during refused matrix", fetchCalls === 0);
check("L0.3: existing rows byte-unchanged after refused matrix", (await dump(client)) === before);

/* ---------- L0.5: sentinel-throwing DB substitute -> fixed category only ---------- */
const throwingDb = new Proxy({}, { get: () => { throw new Error(SENTINEL_TEXT); } });
for (const name of EXPECTED) {
  const { ctx, state } = makeCtx(throwingDb, OWNER);
  let res, threw = false;
  try { res = await call(Actions, name, ctx, INPUTS[name]); } catch { threw = true; }
  check(`L0.5 ${name}: sentinel DB exception discarded, failure="internal" only`,
    !threw && res.failure === "internal" && res.forbidden === false && noSentinel(res) &&
    !JSON.stringify(res).includes("l0-sentinel") &&
    (name === "getDashboard" ? res.totalCount === 0 && res.recentActivities.length === 0 : res.ok === false));
  check(`L0.5 ${name}: no invalidate on internal failure`, state.invalidates === 0);
}
// ctx.db() itself throwing
{
  const { ctx } = makeCtx(db, OWNER);
  ctx.db = () => { throw new Error(SENTINEL_TEXT); };
  const res = await call(Actions, "getDashboard", ctx, {});
  check('L0.5 getDashboard: ctx.db() throwing also fixed category', res.failure === "internal" && noSentinel(res));
}

/* ---------- mutations: executed, must flip ---------- */
async function loadMutant(label, mutate) {
  const dir = mkdtempSync(join(root, "server/src/.l0-mutant-"));
  try {
    const src = mutate(serverSrc);
    if (src === serverSrc) throw new Error(`mutation ${label} did not change source`);
    writeFileSync(join(dir, "actions.ts"), src.replace('from "./schema"', 'from "../schema"'));
    return { actions: (await import(join(dir, "actions.ts"))).Actions, dir };
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
}
const mutantDirs = [];
try {
  // M1: drop getDashboard guard -> anonymous must no longer be forbidden/untouched
  {
    const m = await loadMutant("drop-guard", (s) =>
      s.replace("if (!isOwner(ctx)) return forbiddenDashboard();", ""));
    mutantDirs.push(m.dir);
    const fresh = await makeDb();
    const { ctx, state } = makeCtx(fresh.db, undefined);
    const res = await call(m.actions, "getDashboard", ctx, {});
    check("mutation M1 drop-guard: check flips (anon not forbidden / DB touched)",
      !(isForbidden("getDashboard", res) && state.dbCalls === 0));
  }
  // M2: echo exception原文 in chat catch -> sentinel must appear
  {
    const m = await loadMutant("echo-error", (s) =>
      s.replace(/} catch \{\n(\s*)\/\/ L0\.5: discard[^\n]*\n\s*return chatRefusal\(\{ failure: "internal" \}\);/,
        '} catch (e) {\n        return chatRefusal({ failure: "internal", date: String(e) });'));
    mutantDirs.push(m.dir);
    const { ctx } = makeCtx(throwingDb, OWNER);
    const res = await call(m.actions, "recordFamilyActivityFromChat", ctx, INPUTS.recordFamilyActivityFromChat);
    check("mutation M2 echo-exception: check flips (sentinel leaks)", !noSentinel(res));
  }
  // M3: guard moved after DB access in deleteType -> anon DB calls > 0
  {
    const m = await loadMutant("guard-after-db", (s) => {
      const i = s.indexOf("  deleteType: defineAction({");
      const head = s.slice(0, i), tail = s.slice(i);
      return head + tail.replace(
        /if \(!isOwner\(ctx\)\) return \{ ok: false, forbidden: true, failure: null \};\n(\s*)const db = ctx\.db<typeof schema>\(\);/,
        "const db = ctx.db<typeof schema>();\n$1if (!isOwner(ctx)) return { ok: false, forbidden: true, failure: null };");
    });
    mutantDirs.push(m.dir);
    const { ctx, state } = makeCtx(db, undefined);
    await call(m.actions, "deleteType", ctx, { id: 1 });
    check("mutation M3 guard-after-DB: check flips (anon touches DB)", state.dbCalls > 0);
  }
} finally {
  for (const d of mutantDirs) rmSync(d, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
