// L0.3 / L0.5 validation — access control and error hygiene for 创造复利.
//
// L0.3: every action is strictly owner-only; a refused call gets a stable
// typed state (never frontend hiding), reads no payload, writes nothing,
// and touches zero DB / spawn / fetch / inference / tool / blob /
// privileged / invalidate channels. There is no approved no-viewer
// exception in this app, and none is introduced.
// L0.5: logs and error wording carry no account balances, health values,
// training or project detail, personal values, full local paths, raw
// upstream JSON, or upstream exception text. Nothing logs; every handler
// discards upstream exceptions whole and answers a fixed category; the
// client shows fixed wording only. Free-text errors are never stored or
// echoed.
//
// Method: the REAL handlers from server/src/actions.ts run against
// throwaway in-memory libsql databases (schema from drizzle/*.sql) behind
// synthetic owner / signed-in non-owner / anonymous contexts, seeded with
// sentinel personal values so "absent from the response" is meaningful.
// Upstream failure is injected as a DB whose every access throws an error
// stuffed with sentinels (personal value, local path, raw JSON, balance).
// Four source mutations are then actually executed and must flip the
// property they break. Synthetic data only; the real app.db is never
// opened, no real refresh/sync is triggered, nothing is deleted outside
// the throwaway databases.
//
// Run with: bun validate-l0-access-errors.mjs
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const ACTION_NAMES = [
  "getDashboard",
  "addProject",
  "updateProject",
  "deleteProject",
  "setStage",
  "clearStage",
  "addProgress",
  "deleteProgress",
];

// Sentinels: synthetic stand-ins for everything L0.5 forbids leaking.
const S_PERSONAL = "SENTINEL_PERSONAL_X7Q";
const S_PATH = "/home/hatch/secret-dir/app.db";
const S_JSON = "SENTINEL_RAW_JSON_X7Q";
const S_BALANCE = "987654.32";
const S_CALLER = "SENTINEL_CALLER_X7Q";
const S_ID = 987654321;
const SENTINELS = [S_PERSONAL, S_PATH, S_JSON, S_BALANCE, S_CALLER, String(S_ID)];
const leaks = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return SENTINELS.filter((s) => text.includes(s));
};

/* ---------------- 1. source scan ---------------- */

const serverSrc = readFileSync(new URL("./server/src/actions.ts", import.meta.url), "utf8");
const schemaSrc = readFileSync(new URL("./server/src/schema.ts", import.meta.url), "utf8");
const clientSrc = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
const mainSrc = readFileSync(new URL("./client/src/main.tsx", import.meta.url), "utf8");

function actionSlice(src, name) {
  const start = src.indexOf(`  ${name}: defineAction({`);
  if (start < 0) throw new Error(`action ${name} not found`);
  const rest = src.slice(start + 1);
  const next = rest.search(/\n  \w+: defineAction\(\{/);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

check(
  "source: isOwner is exactly ctx.viewer?.isOwner === true",
  serverSrc.includes("return ctx.viewer?.isOwner === true;"),
);
check(
  "source: no anonymous/guest/no-viewer exception helper exists",
  !/viewer\s*===\s*(undefined|null)/.test(serverSrc) &&
    !serverSrc.includes("isOwnerOr") &&
    !/isOwner\s*!==\s*false/.test(serverSrc),
);
check(
  "source: no removed Cloudflare viewer identity fields (v28)",
  !/viewerFbid|ownerFbid|displayName/.test(serverSrc + clientSrc),
);
check(
  "source: server has no fetch/spawn/tool/inference/blob/privileged channel at all",
  !/fetch\(|spawnTask|ctx\.tool|ctx\.inference|ctx\.blobs|executePrivileged/.test(serverSrc),
);
check("source: nothing logs (server, client, main)", !/console\./.test(serverSrc + clientSrc + mainSrc));
check(
  "source: server never binds a caught exception (no `catch (`), so upstream text cannot be reused",
  !/catch\s*\(/.test(serverSrc),
);
check(
  "source: the only server throw is the fixed DASHBOARD_UNAVAILABLE category",
  (serverSrc.match(/^\s*throw /gm) ?? []).length === 1 &&
    serverSrc.includes("throw new Error(DASHBOARD_UNAVAILABLE);") &&
    serverSrc.includes('const DASHBOARD_UNAVAILABLE = "creation_dashboard_unavailable";'),
);
check(
  "source: server interpolates no error/value into messages (no String(e), .message, JSON.stringify)",
  !/String\(e|err(or)?\.message|JSON\.stringify/.test(serverSrc),
);
for (const name of ACTION_NAMES) {
  const slice = actionSlice(serverSrc, name);
  const gate = slice.indexOf("if (!isOwner(ctx))");
  const guarded = ["ctx.db", "ctx.invalidateQueries", "try {"]
    .map((t) => slice.indexOf(t))
    .filter((i) => i > -1);
  check(
    `source: ${name} gate precedes DB, invalidate and the fixed-failure try`,
    gate > -1 && guarded.length > 0 && guarded.every((i) => gate < i),
  );
  check(
    `source: ${name} has a fixed-failure catch (L0.5) and a one-sentence description (v26)`,
    slice.includes("} catch {") && /description: "[^"]+。",/.test(slice),
  );
}
check(
  "client: no raw error rendering anywhere (no String(e), error.message, JSON.stringify)",
  !/String\(e|error\.message|err\.message|JSON\.stringify/.test(clientSrc),
);
check(
  "client: every useMutation has its own fixed-wording onError (SDK notice cannot show raw text)",
  (clientSrc.match(/useMutation\(\{/g) ?? []).length ===
    (clientSrc.match(/onError: \(\) =>/g) ?? []).length,
  `mutations=${(clientSrc.match(/useMutation\(\{/g) ?? []).length} onError=${(clientSrc.match(/onError: \(\) =>/g) ?? []).length}`,
);
check(
  "client: fixed failure wording present; main pins the SDK failure notice to one fixed category",
  clientSrc.includes('setError("保存失败，请重试。")') &&
    mainSrc.includes('setFailureNoticeText(() => "保存失败，请重试。")'),
);
check(
  "client: all 11 schema-limited inputs carry their FIELDS spread (v29), no hand-written limits",
  (clientSrc.match(/\{\.\.\.FIELDS\./g) ?? []).length === 11 &&
    !/maxLength=|minLength=/.test(clientSrc),
  `spreads=${(clientSrc.match(/\{\.\.\.FIELDS\./g) ?? []).length}`,
);
check(
  "client: blank-text submits show a visible reason, never a silent return (v29)",
  clientSrc.includes('setError("写下这条可验证的产出是什么。")') &&
    clientSrc.includes('setError("先给项目起个名字。")') &&
    !/if \(!\w+\.trim\(\)\) return;/.test(clientSrc),
);

/* ---------------- 2. behavior against real handlers ---------------- */

const { Actions } = await import("./server/src/actions.ts");
const schema = await import("./server/src/schema.ts");
const { createClient } = await import("@libsql/client");
const { drizzle } = await import("drizzle-orm/libsql");

check(
  "actions: exactly the 8 expected actions, each with a runtime description",
  JSON.stringify(Object.keys(Actions)) === JSON.stringify(ACTION_NAMES) &&
    ACTION_NAMES.every((n) => typeof Actions[n].description === "string" && Actions[n].description.length > 0),
  Object.keys(Actions).join(","),
);

// Any fetch during the whole run is counted and refused.
let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error("fetch is stubbed out in validate-l0");
};

async function makeDb() {
  const client = createClient({ url: ":memory:" });
  const dir = new URL("./drizzle/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(new URL(file, dir), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await client.execute(stmt.trim());
    }
  }
  return { client, db: drizzle(client, { schema }) };
}

const sentinelError = () =>
  new Error(`upstream boom ${S_PERSONAL} ${S_PATH} {"raw":"${S_JSON}"} balance=${S_BALANCE}`);

function makeCtx(db, viewer, { throwingDb = false } = {}) {
  const c = { db: 0, invalidate: 0, spawn: 0, inference: 0, tool: 0, blobs: 0, privileged: 0 };
  const counted = (key) =>
    new Proxy(
      {},
      {
        get: () => {
          c[key] += 1;
          return async () => {
            throw sentinelError();
          };
        },
      },
    );
  const ctx = {
    slug: "space-12-validate-l0",
    invocationId: "validate-l0",
    spaceDir: "",
    viewer,
    db: () => {
      c.db += 1;
      return throwingDb
        ? new Proxy(
            {},
            {
              get: () => {
                throw sentinelError();
              },
            },
          )
        : db;
    },
    invalidateQueries: () => {
      c.invalidate += 1;
    },
    agent: {
      spawnTask: async () => {
        c.spawn += 1;
        throw sentinelError();
      },
    },
    inference: {
      complete: async () => {
        c.inference += 1;
        throw sentinelError();
      },
    },
    tool: counted("tool"),
    blobs: counted("blobs"),
    executePrivileged: async () => {
      c.privileged += 1;
      throw sentinelError();
    },
  };
  return { ctx, c };
}
const zeroChannels = (c, fetchBefore) =>
  Object.values(c).every((v) => v === 0) && fetchCalls === fetchBefore;

const OWNER = { id: "owner-1", isOwner: true };
const NON_OWNER = { id: S_CALLER, isOwner: false };
const ANON = undefined;

async function call(actions, name, ctx, args) {
  const action = actions[name];
  const res = await action.handler(ctx, action.request.parse(args));
  action.response.parse(res); // typed state must satisfy the response schema
  return res;
}
async function snapshot(client) {
  const out = {};
  for (const t of ["projects", "project_stages", "progress_entries"]) {
    out[t] = (await client.execute(`SELECT * FROM ${t} ORDER BY id`)).rows.map((r) => JSON.stringify(r));
  }
  return JSON.stringify(out);
}

/* ----- owner: all 8 actions work, sentinel data really stored ----- */

const { client, db } = await makeDb();
const { ctx: owner } = makeCtx(db, OWNER);

const proj = await call(Actions, "addProject", owner, {
  name: S_PERSONAL,
  note: `note ${S_PATH}`,
  nextMilestone: "下一步",
});
check("owner: addProject ok", proj.ok === true && proj.forbidden === false && typeof proj.id === "number");
const pid = proj.id;
check("owner: setStage ok", (await call(Actions, "setStage", owner, { projectId: pid, stage: "idea", date: "2026-10-01" })).ok === true);
check("owner: setStage (extra, to clear) ok", (await call(Actions, "setStage", owner, { projectId: pid, stage: "shipped", date: "2026-10-02" })).ok === true);
check("owner: clearStage ok", (await call(Actions, "clearStage", owner, { projectId: pid, stage: "shipped" })).ok === true);
const entry = await call(Actions, "addProgress", owner, {
  projectId: pid,
  date: "2026-10-03",
  description: `产出 ${S_PERSONAL}`,
  evidence: S_PATH,
});
check("owner: addProgress ok", entry.ok === true && typeof entry.id === "number");
const extra = await call(Actions, "addProgress", owner, {
  projectId: pid, date: "2026-10-04", description: "待删产出", evidence: "证据",
});
check("owner: deleteProgress ok", (await call(Actions, "deleteProgress", owner, { id: extra.id })).ok === true);
check(
  "owner: updateProject ok",
  (await call(Actions, "updateProject", owner, { id: pid, name: S_PERSONAL, note: `note ${S_PATH}`, nextMilestone: "下一步" })).ok === true,
);
const doomed = await call(Actions, "addProject", owner, { name: "待删项目" });
check("owner: deleteProject ok", (await call(Actions, "deleteProject", owner, { id: doomed.id })).ok === true);
const ownerDash = await call(Actions, "getDashboard", owner, {});
check(
  "owner: getDashboard reads the stored sentinel rows (absence below is therefore meaningful)",
  ownerDash.forbidden === false &&
    JSON.stringify(ownerDash).includes(S_PERSONAL) &&
    JSON.stringify(ownerDash).includes(S_PATH),
);

/* ----- refused identities: full matrix over all 8 actions ----- */

const REFUSED_CALLS = [
  ["getDashboard", {}, null],
  ["addProject", { name: S_PERSONAL, note: S_PATH }, { ok: false, forbidden: true, id: null }],
  ["updateProject", { id: S_ID, name: S_PERSONAL }, { ok: false, forbidden: true }],
  ["deleteProject", { id: S_ID }, { ok: false, forbidden: true }],
  ["setStage", { projectId: S_ID, stage: "idea", date: "2026-10-01" }, { ok: false, forbidden: true }],
  ["clearStage", { projectId: S_ID, stage: "idea" }, { ok: false, forbidden: true }],
  [
    "addProgress",
    { projectId: S_ID, date: "2026-10-01", description: S_PERSONAL, evidence: S_PATH, note: S_JSON },
    { ok: false, forbidden: true, id: null, duplicate: false, code: null },
  ],
  ["deleteProgress", { id: S_ID }, { ok: false, forbidden: true }],
];
const isEmptyForbiddenDashboard = (r) =>
  r.forbidden === true &&
  r.projects.length === 0 &&
  r.entries.length === 0 &&
  r.thisWeekEntries.length === 0 &&
  r.reconciliation.length === 0 &&
  r.series.length === 0 &&
  Object.values(r.totals).every((v) => v === 0) &&
  /^\d{4}-\d{2}-\d{2}$/.test(r.today) &&
  /^\d{4}-\d{2}-\d{2}$/.test(r.weekStart);

const beforeMatrix = await snapshot(client);
for (const [label, viewer] of [
  ["non-owner", NON_OWNER],
  ["anonymous", ANON],
  ["forged isOwner:'true'", { id: S_CALLER, isOwner: "true" }],
]) {
  for (const [name, args, expected] of REFUSED_CALLS) {
    const { ctx, c } = makeCtx(db, viewer);
    const fetchBefore = fetchCalls;
    const res = await call(Actions, name, ctx, args);
    check(
      `${label}: ${name} returns the exact stable typed refusal`,
      expected === null ? isEmptyForbiddenDashboard(res) : JSON.stringify(res) === JSON.stringify(expected),
      JSON.stringify(res).slice(0, 120),
    );
    check(
      `${label}: ${name} touches zero DB/spawn/fetch/inference/tool/blob/privileged/invalidate`,
      zeroChannels(c, fetchBefore),
      JSON.stringify(c),
    );
    check(
      `${label}: ${name} response echoes no caller field, sentinel value, path or raw JSON`,
      leaks(res).length === 0,
      leaks(res).join(","),
    );
  }
}
check("refused matrix: stored rows byte-identical afterwards", (await snapshot(client)) === beforeMatrix);

// Gate really is first: even with a DB that throws on any access, a
// refused call still gets the typed refusal, never an upstream error.
{
  let allRefused = true;
  for (const [name, args, expected] of REFUSED_CALLS) {
    const { ctx, c } = makeCtx(db, ANON, { throwingDb: true });
    const res = await call(Actions, name, ctx, args);
    allRefused &&=
      c.db === 0 &&
      (expected === null ? isEmptyForbiddenDashboard(res) : JSON.stringify(res) === JSON.stringify(expected));
  }
  check("anonymous + throwing DB: all 8 still typed refusals with zero DB access (gate is first)", allRefused);
}

/* ----- owner + upstream failure: fixed categories only ----- */

const FIXED_FAILURE = {
  addProject: { ok: false, forbidden: false, id: null },
  updateProject: { ok: false, forbidden: false },
  deleteProject: { ok: false, forbidden: false },
  setStage: { ok: false, forbidden: false },
  clearStage: { ok: false, forbidden: false },
  addProgress: { ok: false, forbidden: false, id: null, duplicate: false, code: null },
  deleteProgress: { ok: false, forbidden: false },
};
for (const [name, args] of REFUSED_CALLS) {
  const { ctx, c } = makeCtx(db, OWNER, { throwingDb: true });
  if (name === "getDashboard") {
    let thrown = null;
    try {
      await call(Actions, name, ctx, args);
    } catch (e) {
      thrown = e;
    }
    check(
      "owner + upstream failure: getDashboard throws exactly the fixed category, no sentinel",
      thrown instanceof Error &&
        thrown.message === "creation_dashboard_unavailable" &&
        leaks(`${thrown.name} ${thrown.message}`).length === 0,
      thrown ? thrown.message : "did not throw",
    );
  } else {
    const res = await call(Actions, name, ctx, args);
    check(
      `owner + upstream failure: ${name} answers the exact fixed typed failure, no sentinel, no invalidate`,
      JSON.stringify(res) === JSON.stringify(FIXED_FAILURE[name]) &&
        leaks(res).length === 0 &&
        c.invalidate === 0,
      JSON.stringify(res),
    );
  }
}
check("upstream failures: stored rows byte-identical afterwards (no free-text error stored)", (await snapshot(client)) === beforeMatrix);
check("whole run: zero fetch calls", fetchCalls === 0, `fetchCalls=${fetchCalls}`);

/* ----- mutations: executed, must flip the property they break ----- */

const tmpRoot = new URL(`./.validate-l0-tmp-${process.pid}/`, import.meta.url);
async function loadMutated(label, mutate) {
  const dir = new URL(`${label}/`, tmpRoot);
  mkdirSync(dir, { recursive: true });
  const mutated = mutate(serverSrc);
  if (mutated === serverSrc) throw new Error(`mutation ${label} changed nothing`);
  writeFileSync(new URL("schema.ts", dir), schemaSrc);
  writeFileSync(new URL("actions.ts", dir), mutated);
  return (await import(new URL("actions.ts", dir).href)).Actions;
}
const inSlice = (src, name, from, to) => {
  const slice = actionSlice(src, name);
  if (!slice.includes(from)) throw new Error(`mutation anchor missing in ${name}: ${from}`);
  return src.replace(slice, slice.replace(from, to));
};

try {
  // M1: weaken the gate so a missing viewer passes (the v27 trap).
  const m1 = await loadMutated("m1-gate", (s) =>
    s.replace("return ctx.viewer?.isOwner === true;", "return ctx.viewer?.isOwner !== false;"),
  );
  {
    const { ctx, c } = makeCtx(db, ANON);
    const res = await call(m1, "getDashboard", ctx, {});
    check(
      "mutation M1 (gate !== false) FLIPS: anonymous now reads sentinel payload with DB access",
      res.forbidden === false && leaks(res).includes(S_PERSONAL) && c.db > 0,
    );
  }

  // M2: rethrow the upstream exception from addProject's catch.
  const m2 = await loadMutated("m2-rethrow", (s) =>
    inSlice(s, "addProject", "      } catch {", "      } catch (e) { throw e;"),
  );
  {
    const { ctx } = makeCtx(db, OWNER, { throwingDb: true });
    let thrown = null;
    try {
      await call(m2, "addProject", ctx, { name: "x" });
    } catch (e) {
      thrown = e;
    }
    check(
      "mutation M2 (rethrow upstream) FLIPS: sentinel path/JSON/balance escape in the exception",
      thrown instanceof Error && leaks(thrown.message).length >= 3,
      thrown ? leaks(thrown.message).join(",") : "did not throw",
    );
  }

  // M3: echo a caller field in addProgress's typed refusal.
  const m3 = await loadMutated("m3-echo", (s) =>
    inSlice(s, "addProgress", "forbidden: true, id: null, duplicate", "forbidden: true, id: args.projectId, duplicate"),
  );
  {
    const { ctx } = makeCtx(db, NON_OWNER);
    const res = await call(m3, "addProgress", ctx, {
      projectId: S_ID, date: "2026-10-01", description: "x", evidence: "y",
    });
    check(
      "mutation M3 (echo caller field) FLIPS: refusal now carries the caller's sentinel id",
      leaks(res).includes(String(S_ID)),
      JSON.stringify(res),
    );
  }

  // M4: drop deleteProgress's gate entirely.
  const m4 = await loadMutated("m4-nogate", (s) =>
    inSlice(s, "deleteProgress", "      if (!isOwner(ctx)) return { ok: false, forbidden: true };\n", ""),
  );
  {
    const fresh = await makeDb();
    const { ctx: freshOwner } = makeCtx(fresh.db, OWNER);
    const p = await call(Actions, "addProject", freshOwner, { name: "变异验证" });
    const e = await call(Actions, "addProgress", freshOwner, {
      projectId: p.id, date: "2026-10-01", description: "产出", evidence: "证据",
    });
    const { ctx: anonCtx } = makeCtx(fresh.db, ANON);
    const res = await call(m4, "deleteProgress", anonCtx, { id: e.id });
    const rows = (await fresh.client.execute("SELECT * FROM progress_entries")).rows;
    check(
      "mutation M4 (gate removed) FLIPS: anonymous delete now succeeds and the row is gone",
      res.ok === true && rows.length === 0,
    );
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
