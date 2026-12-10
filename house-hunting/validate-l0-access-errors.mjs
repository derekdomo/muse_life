// L0.3 / L0.5 validation for space-2 (南湾看房周报).
// Run: bun validate-l0-access-errors.mjs
// Executes the REAL production handlers from server/src/actions.ts
// against recording in-memory ctx/db doubles (no real database, no
// real refresh, synthetic fixtures only), scans production source for
// L0.5 forbidden patterns, then re-executes three mutants of the real
// source and requires each to flip a check.
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SENTINEL = "RAW-UPSTREAM-SENTINEL /home/example/secret {\"balance\":1}";
const failures = [];
const check = (list, name, cond) => { if (!cond) list.push(name); };

// ---- recording db / ctx doubles -------------------------------------
function makeDb({ selects = [], returnings = [] } = {}) {
  const rec = { selects: 0, sets: [], inserts: [], updates: 0 };
  const chain = (result) => {
    const c = {
      from: () => c, where: () => c, limit: () => c, orderBy: () => c,
      returning: async () => (returnings.length ? returnings.shift() : [{ id: 1 }]),
      then: (res, rej) => Promise.resolve(result).then(res, rej),
    };
    return c;
  };
  const db = {
    select: () => { rec.selects += 1; return chain(selects.length ? selects.shift() : []); },
    update: () => { rec.updates += 1; return { set: (v) => { rec.sets.push(v); return chain([]); } }; },
    insert: () => ({ values: (v) => { rec.inserts.push(v); return chain([]); } }),
    delete: () => chain([]),
  };
  return { db, rec };
}
function makeCtx({ viewer, invocationId = "ordinary-1", dbOpts, spawn } = {}) {
  const { db, rec } = makeDb(dbOpts);
  const calls = { db: 0, spawn: 0, invalidated: 0 };
  return {
    calls, rec,
    ctx: {
      viewer, invocationId,
      db: () => { calls.db += 1; return db; },
      invalidateQueries: () => { calls.invalidated += 1; },
      agent: { spawnTask: async (...a) => { calls.spawn += 1; return spawn ? spawn(...a) : { ok: true, taskId: "t1" }; } },
    },
  };
}
const OWNER = { isOwner: true };
const NONOWNER = { isOwner: false };
const now = new Date();
const runningState = { id: 1, status: "running", taskId: "task-1", message: "正在核对房源、街道环境、学校与利率", updatedAt: now, generation: "gen-1", claimedGeneration: null, publishedReportId: null };
const errorState = { ...runningState, status: "error", taskId: "task-secret", message: SENTINEL, publishedReportId: 7 };
const reportRow = { id: 7, published: 1, asOf: "2026-01-01T00:00:00-08:00", mortgageRate: 7, rateLabel: "label", rateSource: "source", rateUrl: "https://example.com/rate", summary: "synthetic summary", rateAsOf: null, createdAt: now };
const listingRow = {
  id: 3, reportId: 7, rank: 1, score: 80, address: "1 Example St", city: "Santa Clara",
  url: "https://www.redfin.com/example", price: 2400000, bedrooms: 3, bathrooms: 2, sqft: 1800,
  lotSqft: 6000, yearBuilt: 1960, daysOnMarket: 5, pricePerSqft: 1333, priceChange: null,
  hoaMonthly: null, status: "active", statusVerifiedAt: null,
  scoreHardCriteria: null, scoreEnvironment: null, scoreSchool: null,
  scoreAgeCondition: null, scoreSpace: null, scorePriceComps: null,
  schoolSummary: "synthetic", schoolSource: null, schoolAsOf: null, prevPrice: null, prevStatus: null,
  environmentSummary: "synthetic", conditionSummary: "synthetic", verdict: "synthetic", caution: null,
};

// ---- behavioural checks against a module's real handlers -----------
async function behaviour(mod) {
  const bad = [];
  const A = mod.Actions;
  check(bad, "action-set", JSON.stringify(Object.keys(A).sort()) ===
    JSON.stringify(["getReport", "ingestResearch", "initializeReport", "refreshReport", "setListingDecision"]));

  // Permission matrix: every write/trigger action x unauthorized
  // callers (guest, signed-in non-owner, viewer-less direct tool call,
  // and the WRONG trusted platform channel) -> typed forbidden, zero
  // db access, zero spawn, no private payload.
  const writeActions = [
    ["setListingDecision", { stableKey: "1 example st|santa clara", decision: "favorite" }, ["space-action-x", "space-task-return-x"]],
    ["initializeReport", {}, ["space-action-x", "space-task-return-x"]],
    ["refreshReport", {}, ["space-task-return-x"]],
    ["ingestResearch", { success: false, error: SENTINEL, generation: "gen-1" }, ["space-action-x"]],
  ];
  for (const [name, args, wrongChannels] of writeActions) {
    const callers = [
      ["guest", { viewer: undefined }],
      ["nonowner", { viewer: NONOWNER }],
      ["direct-tool", { viewer: undefined, invocationId: "artifact-action-tool-x" }],
      // A browser caller cannot borrow a platform channel: viewer present.
      ["nonowner-on-platform-id", { viewer: NONOWNER, invocationId: "space-action-x" }],
      ...wrongChannels.map((id) => [`wrong-channel:${id}`, { viewer: undefined, invocationId: id }]),
    ];
    for (const [who, opts] of callers) {
      const h = makeCtx(opts);
      const r = await A[name].handler(h.ctx, args);
      check(bad, `${name}/${who} typed-forbidden`, r.status === "forbidden" && r.ok === false);
      check(bad, `${name}/${who} zero-db-spawn`, h.calls.db === 0 && h.calls.spawn === 0);
      check(bad, `${name}/${who} no-payload`, !JSON.stringify(r).includes("SENTINEL") && !("report" in r) && !("listings" in r));
    }
  }

  // Authorized semantics unchanged.
  {
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[{ id: 1 }]] } });
    const r = await A.initializeReport.handler(h.ctx, {});
    check(bad, "initialize owner already_initialized", r.ok === true && r.created === false && r.status === "already_initialized");
  }
  {
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[]] } });
    const r = await A.setListingDecision.handler(h.ctx, { stableKey: "1 example st|santa clara", decision: "viewed" });
    check(bad, "decision owner saved", r.ok === true && r.status === "saved" && h.rec.inserts.length === 1);
  }
  for (const [who, opts] of [["owner", { viewer: OWNER }], ["scheduler", { viewer: undefined, invocationId: "space-action-x" }]]) {
    const h = makeCtx({ ...opts, dbOpts: { selects: [[runningState]] } });
    const r = await A.refreshReport.handler(h.ctx, {});
    check(bad, `refresh ${who} admitted`, r.status === "already_running" && h.calls.spawn === 0);
  }
  {
    // Task-return failure callback: typed error, and the free-text
    // error is discarded — only the fixed category message is stored.
    const h = makeCtx({ viewer: undefined, invocationId: "space-task-return-x",
      dbOpts: { selects: [[runningState], [runningState], []] } });
    const r = await A.ingestResearch.handler(h.ctx, { success: false, error: SENTINEL, generation: "gen-1" });
    check(bad, "ingest failure typed-error", r.ok === false && r.saved === 0 && r.status === "error");
    check(bad, "ingest failure fixed-message",
      h.rec.sets.some((s) => s.message === "研究刷新未完成，保留上一期报告") &&
      !JSON.stringify(h.rec.sets).includes("SENTINEL"));
  }
  {
    // Unavailable agent backend (e.g. shared copy): raw exception
    // never surfaces; fixed error message only.
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[], []] },
      spawn: () => { throw new Error(SENTINEL); } });
    const r = await A.refreshReport.handler(h.ctx, {});
    check(bad, "refresh spawn-unavailable fixed", r.status === "error" && !JSON.stringify(r).includes("SENTINEL") &&
      !JSON.stringify(h.rec.sets).includes("SENTINEL"));
  }

  // Public getReport: owner-only fields trimmed server-side; a legacy
  // raw stored message is mapped to the fixed category text.
  for (const [who, viewer] of [["guest", undefined], ["nonowner", NONOWNER]]) {
    const h = makeCtx({ viewer, dbOpts: { selects: [[errorState], [reportRow], [errorState], [listingRow]] } });
    const r = await A.getReport.handler(h.ctx, {});
    check(bad, `getReport ${who} public`, r.report?.listings.length === 1 && r.viewerIsOwner === false);
    check(bad, `getReport ${who} taskId-trimmed`, r.refresh.taskId === null);
    check(bad, `getReport ${who} decision-trimmed`, r.report.listings[0].decision === null);
    check(bad, `getReport ${who} legacy-message-fixed`, r.refresh.message === "刷新未完成，请稍后重试");
  }
  {
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[errorState], [reportRow], [errorState], [listingRow],
      [{ stableKey: "1 example st|santa clara", decision: "favorite", updatedAt: now }]] } });
    const r = await A.getReport.handler(h.ctx, {});
    check(bad, "getReport owner fields", r.viewerIsOwner === true && r.refresh.taskId === "task-secret" &&
      r.report.listings[0].decision === "favorite");
  }
  return bad;
}

// ---- L0.5 / guard-order source scan ---------------------------------
function sourceScan() {
  const bad = [];
  const files = [
    ...readdirSync(join(ROOT, "server/src")).filter((f) => f.endsWith(".ts")).map((f) => `server/src/${f}`),
    ...readdirSync(join(ROOT, "client/src")).filter((f) => /\.tsx?$/.test(f)).map((f) => `client/src/${f}`),
  ];
  for (const rel of files) {
    const code = readFileSync(join(ROOT, rel), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    const banned = [
      ["console", /\bconsole\s*\./], ["stack", /\.stack\b/],
      ["raw-exception-message", /\b(?:e|err|error|exception)\s*(?:\?\.|\.)\s*message\b/],
      ["json-stringify", /JSON\.stringify/], ["abs-home-path", /\/home\/[A-Za-z]/],
      ["process-env", /process\.env/], ["catch-binding", /\bcatch\s*\(\s*[A-Za-z_$]/],
      ["nonfixed-throw", /throw new Error\((?!")/],
      ["args-error-use", /args\.error/],
    ];
    for (const [name, re] of banned) check(bad, `L0.5 ${rel} ${name}`, !re.test(code));
  }
  const actions = readFileSync(join(ROOT, "server/src/actions.ts"), "utf8");
  // Stored refresh text reaches a response only via safeRefreshMessage.
  for (const line of actions.split("\n")) {
    if (/(?:state|cur)\??\.message/.test(line) && !line.trim().startsWith("//"))
      check(bad, `L0.5 stored-message-allowlist: ${line.trim().slice(0, 60)}`, line.includes("safeRefreshMessage"));
  }
  // Guard precedes first db/spawn/fetch in each write handler.
  const segments = {
    setListingDecision: "if (!isOwner(ctx))",
    initializeReport: "if (!isOwner(ctx))",
    refreshReport: "if (!isOwner(ctx) && !isScheduledPlatformCall(ctx))",
    ingestResearch: "if (!isOwner(ctx) && !isTaskReturnCallback(ctx))",
  };
  for (const [name, guard] of Object.entries(segments)) {
    const start = actions.indexOf(`  ${name}: defineAction({`);
    const seg = actions.slice(start, start + 6000);
    const g = seg.indexOf(guard);
    const firstUse = Math.min(...["ctx.db<", "spawnTask", "fetch("].map((t) => {
      const i = seg.indexOf(t); return i === -1 ? Infinity : i;
    }));
    check(bad, `guard-order ${name}`, g !== -1 && g < firstUse);
  }
  check(bad, "owner-check strict", actions.includes("ctx.viewer?.isOwner === true"));
  return bad;
}

// ---- run + mutants ----------------------------------------------------
const real = await import(join(ROOT, "server/src/actions.ts"));
failures.push(...await behaviour(real), ...sourceScan());

const MUTANTS = [
  ["ingest-guard-removed",
    'if (!isOwner(ctx) && !isTaskReturnCallback(ctx)) return { ok: false, saved: 0, status: "forbidden" as const };', ""],
  ["raw-failure-text-stored",
    'await settleClaimed("error", RESEARCH_FAILURE_MESSAGE);', 'await settleClaimed("error", args.error);'],
  ["taskId-not-trimmed",
    "taskId: owner ? (state?.taskId ?? null) : null,", "taskId: state?.taskId ?? null,"],
];
let flipped = 0;
for (const [name, from, to] of MUTANTS) {
  const dir = join(ROOT, `.validate-l0-tmp-${name}`);
  try {
    cpSync(join(ROOT, "server/src"), dir, { recursive: true });
    const p = join(dir, "actions.ts");
    const src = readFileSync(p, "utf8");
    if (!src.includes(from)) { failures.push(`mutant ${name}: anchor missing`); continue; }
    writeFileSync(p, src.replace(from, to));
    const mod = await import(p);
    const bad = await behaviour(mod);
    if (bad.length > 0) { flipped += 1; console.log(`mutant ${name}: flipped (${bad[0]})`); }
    else failures.push(`mutant ${name}: did NOT flip`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (failures.length) {
  console.error(`FAIL (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`PASS validate-l0-access-errors: permission matrix (5 actions), typed forbidden + zero db/spawn, owner trimming, fixed error text, L0.5 source scan, ${flipped}/3 mutants flipped`);
