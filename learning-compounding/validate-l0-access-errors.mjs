// L0.3 / L0.5 validation — typed forbidden state + error hygiene for
// ALL actions of 学习复利.
//
// Real handlers from server/src/actions.ts run against a throwaway
// in-memory libsql database (schema from drizzle/*.sql) behind
// synthetic contexts. Coverage:
//   1. Action inventory: exactly the 10 known actions, each described.
//   2. Three-identity matrix (owner / signed-in non-owner / anonymous)
//      for every action. Refused calls must return the stable typed
//      forbidden state, touch zero DB / spawn / fetch / invalidate,
//      echo no caller field or personal payload, and leave every table
//      byte-identical. This app has NO approved no-viewer exception:
//      all 10 actions are strict owner.
//   3. Error hygiene: with a database that throws a sentinel-laden
//      upstream error (personal value + full local path + raw JSON),
//      every action surfaces only the fixed category
//      "operation_failed".
//   4. Source scan: no logging, no raw-error rendering on the client,
//      fixed failure notice, gates before any DB access.
//   5. Three mutations of the production source, actually executed,
//      each flipping a check above (gate weakened, sanitizer removed,
//      forbidden response echoing the caller payload).
//
// Synthetic data only; the real app.db is never opened.
// Run with: bun validate-l0-access-errors.mjs
import { readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const SENTINEL = "SENTINEL_PERSONAL_9f3";
const LOCAL_PATH = "/home/hatch/private/app.db";
const RAW_JSON = '{"balance":987654321}';
const LEAK = `${SENTINEL} ${LOCAL_PATH} ${RAW_JSON}`;
const leaks = (v) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.includes(SENTINEL) || s.includes(LOCAL_PATH) || s.includes("987654321");
};

const EXPECTED = [
  "getDashboard", "addSkill", "updateSkill", "deleteSkill",
  "recordLearningInput", "markConverted", "unmarkConverted",
  "startAttempt", "saveOutput", "deleteInput",
];

const { Actions } = await import("./server/src/actions.ts");
const schema = await import("./server/src/schema.ts");
const { createClient } = await import("@libsql/client");
const { drizzle } = await import("drizzle-orm/libsql");

check("inventory: exactly the 10 known actions",
  JSON.stringify(Object.keys(Actions).sort()) === JSON.stringify([...EXPECTED].sort()),
  Object.keys(Actions).join(","));
for (const name of EXPECTED) {
  check(`inventory: ${name} has a description`,
    typeof Actions[name].description === "string" && Actions[name].description.length > 0);
}

const client = createClient({ url: ":memory:" });
const migrationDir = new URL("./drizzle/", import.meta.url);
for (const file of readdirSync(migrationDir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = readFileSync(new URL(file, migrationDir), "utf8");
  for (const stmt of sql.split("--> statement-breakpoint")) {
    if (stmt.trim()) await client.execute(stmt.trim());
  }
}
const db = drizzle(client, { schema });

let fetchCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (...a) => { fetchCalls++; return realFetch(...a); };

function makeCtx(viewer, dbImpl = db) {
  const state = { dbCalls: 0, invalidations: 0, spawns: 0, tools: 0 };
  const ctx = {
    slug: "space-10-validate", invocationId: "validate-l0", spaceDir: "",
    viewer,
    db: () => { state.dbCalls++; return dbImpl; },
    invalidateQueries: () => { state.invalidations++; },
    agent: { spawnTask: async () => { state.spawns++; } },
    tool: new Proxy({}, { get: () => async () => { state.tools++; } }),
    executePrivileged: async () => { state.tools++; },
  };
  return { ctx, state };
}
const OWNER = { id: "owner-1", isOwner: true };
const NON_OWNER = { id: "someone-else", isOwner: false };

async function call(actions, name, ctx, args) {
  const action = actions[name];
  const res = await action.handler(ctx, action.request.parse(args));
  action.response.parse(res); // typed state must satisfy the schema
  return res;
}
async function snapshot() {
  return JSON.stringify({
    skills: await db.select().from(schema.skills),
    inputs: await db.select().from(schema.learningInputs),
    receipts: await db.select().from(schema.conversionReceipts),
  });
}

/* ----- owner path: every action works, sentinel data in the DB ----- */
const o = () => makeCtx(OWNER).ctx;
const dash0 = await call(Actions, "getDashboard", o(), {});
check("owner: getDashboard ok", dash0.forbidden === false);
const skill = await call(Actions, "addSkill", o(), { name: LEAK, note: LEAK });
check("owner: addSkill ok", skill.ok && !skill.forbidden && skill.id != null);
const upd = await call(Actions, "updateSkill", o(), { id: skill.id, name: LEAK, note: LEAK });
check("owner: updateSkill ok", upd.ok && !upd.forbidden);
const inp1 = await call(Actions, "recordLearningInput", o(),
  { sourceType: "article", topic: LEAK, skillId: skill.id, minutes: 42 });
const inp2 = await call(Actions, "recordLearningInput", o(),
  { sourceType: "video", topic: LEAK, skillId: skill.id });
const inp3 = await call(Actions, "recordLearningInput", o(),
  { sourceType: "course", topic: "to delete" });
check("owner: recordLearningInput ok", inp1.ok && inp2.ok && inp3.ok);
const att = await call(Actions, "startAttempt", o(), { inputId: inp1.id });
check("owner: startAttempt ok", att.ok && !att.forbidden);
const saved = await call(Actions, "saveOutput", o(),
  { inputId: inp1.id, requestId: "l0-req-1", outputType: "note", outputNote: LEAK });
check("owner: saveOutput converted", saved.ok && saved.status === "converted");
const marked = await call(Actions, "markConverted", o(),
  { id: inp2.id, requestId: "l0-req-2", outputType: "decision", outputNote: LEAK });
check("owner: markConverted ok", marked.ok && !marked.forbidden);
const unmarked = await call(Actions, "unmarkConverted", o(), { id: inp2.id });
check("owner: unmarkConverted ok", unmarked.ok && !unmarked.forbidden);
const delInp = await call(Actions, "deleteInput", o(), { id: inp3.id });
check("owner: deleteInput ok", delInp.ok && !delInp.forbidden);
const extra = await call(Actions, "addSkill", o(), { name: "extra skill" });
const delSkill = await call(Actions, "deleteSkill", o(), { id: extra.id });
check("owner: deleteSkill ok", delSkill.ok && !delSkill.forbidden);

/* ----- refused identities: typed forbidden, zero side effects ----- */
const REFUSED_ARGS = {
  getDashboard: {},
  addSkill: { name: LEAK, note: LEAK },
  updateSkill: { id: skill.id, name: LEAK, note: LEAK },
  deleteSkill: { id: skill.id },
  recordLearningInput: { sourceType: "article", topic: LEAK, skillName: LEAK, minutes: 42 },
  markConverted: { id: inp2.id, requestId: "l0-evil", outputType: "note", outputNote: LEAK },
  unmarkConverted: { id: inp1.id },
  startAttempt: { inputId: inp2.id },
  saveOutput: { inputId: inp2.id, requestId: "l0-evil-2", outputType: "note", outputNote: LEAK },
  deleteInput: { id: inp1.id },
};
for (const [label, viewer] of [["non-owner", NON_OWNER], ["anonymous", undefined]]) {
  for (const name of EXPECTED) {
    const before = await snapshot();
    const { ctx, state } = makeCtx(viewer);
    const fetchBefore = fetchCalls;
    const res = await call(Actions, name, ctx, REFUSED_ARGS[name]);
    check(`${label}: ${name} typed forbidden`,
      res.forbidden === true && (name === "getDashboard" || res.ok === false));
    if (name === "getDashboard") {
      check(`${label}: getDashboard payload empty`,
        res.skills.length === 0 && res.inputs.length === 0 && res.totals.totalInputs === 0);
    }
    if (name === "saveOutput" || name === "markConverted") {
      check(`${label}: ${name} status refused`, res.status === "refused");
    }
    check(`${label}: ${name} zero db/spawn/fetch/invalidate`,
      state.dbCalls === 0 && state.spawns === 0 && state.tools === 0 &&
      state.invalidations === 0 && fetchCalls === fetchBefore);
    check(`${label}: ${name} echoes no sentinel/path/JSON`, !leaks(res));
    check(`${label}: ${name} tables byte-identical`, (await snapshot()) === before);
  }
}

/* ----- error hygiene: upstream exception never surfaces ----- */
const throwingDb = new Proxy({}, {
  get: () => { throw new Error(`SQLITE_ERROR insert failed ${LEAK} sql=INSERT`); },
});
for (const name of EXPECTED) {
  const { ctx } = makeCtx(OWNER, throwingDb);
  let message = null;
  try {
    const res = await call(Actions, name, ctx, REFUSED_ARGS[name]);
    message = `NO-THROW ${JSON.stringify(res)}`;
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  check(`errors: ${name} fixed category only`, message === "operation_failed", message.slice(0, 60));
  check(`errors: ${name} no sentinel/path/JSON`, !leaks(message));
}

/* ----- source scan ----- */
const serverSrc = readFileSync(new URL("./server/src/actions.ts", import.meta.url), "utf8");
const clientSrc = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
check("source: no console logging server or client",
  !/console\.(log|error|warn|info|debug)/.test(serverSrc + clientSrc));
check("source: server throws only the fixed category",
  [...serverSrc.matchAll(/throw new Error\("([^"]*)"\)/g)].every((m) => m[1] === "operation_failed") &&
  !/throw new Error\(`/.test(serverSrc) && !/\bthrow e\b/.test(serverSrc));
check("source: every handler body runs through runSanitized",
  (serverSrc.match(/return runSanitized\(async \(\) => \{/g) ?? []).length === EXPECTED.length);
check("source: strict gate, no no-viewer exception",
  serverSrc.includes("return ctx.viewer?.isOwner === true;") &&
  !/viewer\s*===\s*(undefined|null)/.test(serverSrc));
check("source: no fetch/spawn/inference in server actions",
  !/\bfetch\(|spawnTask|ctx\.inference|ctx\.tool/.test(serverSrc));
check("source: no removed viewer identity fields",
  !/viewerFbid|ownerFbid|displayName/.test(serverSrc + clientSrc));
check("source: client never renders raw errors",
  !/String\(e\)|error\.message|e\.message|err\.message/.test(clientSrc));
check("source: client failure notice is fixed copy",
  clientSrc.includes('setFailureNoticeText(() => "操作失败，请重试。")'));
for (const name of EXPECTED) {
  const start = serverSrc.indexOf(`  ${name}: defineAction({`);
  const rest = serverSrc.slice(start + 1);
  const next = rest.search(/\n  \w+: defineAction\(\{/);
  const slice = next < 0 ? serverSrc.slice(start) : serverSrc.slice(start, start + 1 + next);
  const gate = slice.indexOf("if (!isOwner(ctx))");
  const dbIdx = slice.indexOf("ctx.db");
  const inv = slice.indexOf("ctx.invalidateQueries");
  check(`source: ${name} gate precedes DB and invalidate`,
    gate > -1 && (dbIdx === -1 || gate < dbIdx) && (inv === -1 || gate < inv));
}

/* ----- mutations: executed, each must flip a check ----- */
async function mutant(label, transform, probe) {
  const file = new URL(`./server/src/.mutant-${label}.ts`, import.meta.url);
  const mutated = transform(serverSrc);
  check(`mutation ${label}: source actually changed`, mutated !== serverSrc);
  writeFileSync(file, mutated);
  try {
    const mod = await import(file.href);
    check(`mutation ${label}: defect detected by probe`, await probe(mod.Actions));
  } finally {
    rmSync(file, { force: true });
  }
}
// 1. Weakened gate admits anonymous callers.
await mutant("gate",
  (s) => s.replace("return ctx.viewer?.isOwner === true;", "return ctx.viewer?.isOwner !== false;"),
  async (A) => {
    const { ctx, state } = makeCtx(undefined);
    const res = await call(A, "getDashboard", ctx, {});
    return res.forbidden === false || state.dbCalls > 0; // production check would FAIL
  });
// 2. Sanitizer re-throws the upstream exception.
await mutant("errors",
  (s) => s.replace("  } catch {\n    throw new Error(\"operation_failed\");",
                   "  } catch (e) {\n    throw e;"),
  async (A) => {
    const { ctx } = makeCtx(OWNER, throwingDb);
    try {
      await call(A, "addSkill", ctx, { name: "x" });
      return false;
    } catch (e) {
      return leaks(e instanceof Error ? e.message : String(e));
    }
  });
// 3. Forbidden response echoes the caller payload.
await mutant("echo",
  (s) => s.replace("if (!isOwner(ctx)) return { ok: false, forbidden: true, id: null, name: null };",
                   "if (!isOwner(ctx)) return { ok: false, forbidden: true, id: null, name: args.name };"),
  async (A) => {
    const { ctx } = makeCtx(NON_OWNER);
    const res = await call(A, "addSkill", ctx, { name: LEAK });
    return leaks(res);
  });

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
