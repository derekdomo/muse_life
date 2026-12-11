// AUDIT-12 (space-2 / house-hunting batch): direct named-handler
// coverage of the AUTHORIZED business paths of all five actions,
// outside the identity matrix in validate-l0-access-errors.mjs
// (which owns caller/permission/forbidden checks; none repeated here).
//
// Run: bun validate-audit12-house-handlers.mjs
//
// Executes the REAL production handlers from server/src/actions.ts
// (Actions.getReport.handler, Actions.setListingDecision.handler,
// Actions.initializeReport.handler, Actions.refreshReport.handler,
// Actions.ingestResearch.handler) against recording in-memory
// ctx/db/agent doubles and synthetic fixtures only. It never reads
// app.db, never spawns a real task (spawnTask is a capturing fake),
// never triggers a real refresh/sync/ingest/mutation, and reads no
// real personal data. Fixture listing URLs are synthetic audit-only
// values that exist solely inside this file. initializeReport's
// initial snapshot is asserted by status / write structure / counts
// only — its listing details are neither printed nor copied here.
//
// Limits (what synthetic doubles cannot prove): the doubles replay
// queued select/returning results, so they do NOT prove real SQLite
// WHERE/CAS matching, transaction atomicity, schema (zod) validation
// at the action boundary (handlers are called directly), or the real
// agent backend. Conditional-write outcomes are proven only as "given
// the conditional update matched / matched zero rows, the handler
// does X". This is not owner runtime evidence and not PM acceptance.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

// ---- recording db / ctx doubles -------------------------------------
// Same shape as validate-l0-access-errors.mjs, plus onConflictDoNothing
// (refreshReport's no-state-row insert) and spawn argument capture.
// Selects and returnings are consumed from queues in call order; the
// traces in the comments below name that order per scenario.
function makeDb({ selects = [], returnings = [] } = {}) {
  const rec = { selects: 0, sets: [], inserts: [], updates: 0 };
  const chain = (result) => {
    const c = {
      from: () => c, where: () => c, limit: () => c, orderBy: () => c,
      onConflictDoNothing: () => c,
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
  const calls = { db: 0, spawn: 0, spawnArgs: [], invalidated: 0 };
  return {
    calls, rec,
    ctx: {
      viewer, invocationId,
      db: () => { calls.db += 1; return db; },
      invalidateQueries: () => { calls.invalidated += 1; },
      agent: {
        spawnTask: async (...a) => {
          calls.spawn += 1; calls.spawnArgs.push(a);
          return spawn ? spawn(...a) : { ok: true, taskId: "synthetic-task" };
        },
      },
    },
  };
}

const OWNER = { isOwner: true };
const TASK_CHANNEL = "space-task-return-audit12";
const now = new Date();

// ---- synthetic fixtures ----------------------------------------------
const stateRow = (over = {}) => ({
  id: 1, status: "idle", taskId: null, message: null, updatedAt: now,
  generation: null, claimedGeneration: null, publishedReportId: null,
  lastAttemptAt: null, lastSuccessAt: null, ...over,
});
const reportRow = (over = {}) => ({
  id: 7, published: 1, asOf: "2026-12-01T12:00:00-08:00", mortgageRate: 7,
  rateLabel: "synthetic label", rateSource: "synthetic source",
  rateUrl: "https://example.com/rate", summary: "synthetic summary",
  rateAsOf: null, createdAt: now, ...over,
});
const listingRow = (over = {}) => ({
  id: 3, reportId: 7, rank: 1, score: 80, address: "1 Synthetic St", city: "Santa Clara",
  url: "https://www.redfin.com/synthetic/1", price: 2400000, bedrooms: 3, bathrooms: 2,
  sqft: 1800, lotSqft: 6000, yearBuilt: 1960, daysOnMarket: 5, pricePerSqft: 1333,
  priceChange: null, hoaMonthly: null, status: "active", statusVerifiedAt: null,
  scoreHardCriteria: null, scoreEnvironment: null, scoreSchool: null,
  scoreAgeCondition: null, scoreSpace: null, scorePriceComps: null,
  schoolSummary: "synthetic", schoolSource: null, schoolAsOf: null,
  prevPrice: null, prevStatus: null,
  environmentSummary: "synthetic", conditionSummary: "synthetic",
  verdict: "synthetic", caution: null, ...over,
});
const allSub = (v) => ({
  hardCriteria: v, environment: v, school: v, ageCondition: v, space: v, priceComps: v,
});
const inputListing = (over = {}) => ({
  rank: 1, score: 50, address: "1 Synthetic St", city: "Santa Clara",
  url: "https://www.redfin.com/synthetic/1", price: 2400000, bedrooms: 3, bathrooms: 2,
  sqft: 1800, lotSqft: 6000, yearBuilt: 1960, daysOnMarket: 5, pricePerSqft: 1333,
  priceChange: null, hoaMonthly: null, status: "active", statusVerifiedAt: null,
  subScores: allSub(80), schoolSummary: "synthetic", schoolSource: null, schoolAsOf: null,
  environmentSummary: "synthetic", conditionSummary: "synthetic",
  verdict: "synthetic", caution: null, ...over,
});

// ---- behavioural checks against a module's real handlers -----------
async function behaviour(mod) {
  const bad = [];
  let total = 0;
  const check = (name, cond) => { total += 1; if (!cond) bad.push(name); };
  const Actions = mod.Actions;

  // ===== getReport: honest empty state, no published report =====
  {
    // Trace: loadPublishedReport [state: none, published reports: none],
    // then getReport's own state read [none].
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[], [], []] } });
    const r = await Actions.getReport.handler(h.ctx, {});
    check("getReport empty: report is null, nothing fabricated", r.report === null);
    check("getReport empty: refresh idle with null times/task",
      r.refresh.status === "idle" && r.refresh.taskId === null && r.refresh.message === null &&
      r.refresh.updatedAt === null && r.refresh.lastAttemptAt === null && r.refresh.lastSuccessAt === null);
    check("getReport empty: viewerIsOwner still reported", r.viewerIsOwner === true);
    check("getReport empty: zero writes", h.rec.inserts.length === 0 && h.rec.updates === 0);
  }
  {
    // An unpublished candidate named by the pointer must never become
    // visible (HH0.3): pointer row has published=0, no flagged report.
    // Trace: [state, byPointer(unpublished), flagged: none, state].
    const st = stateRow({ publishedReportId: 9 });
    const h = makeCtx({ viewer: OWNER,
      dbOpts: { selects: [[st], [reportRow({ id: 9, published: 0 })], [], [st]] } });
    const r = await Actions.getReport.handler(h.ctx, {});
    check("getReport unpublished candidate stays invisible", r.report === null);
  }

  // ===== getReport: actionable / degraded partition, excluded out =====
  {
    const st = stateRow({ publishedReportId: 7 });
    const rows = [
      listingRow({ id: 1, rank: 1, address: "1 Active St", status: "active" }),
      listingRow({ id: 2, rank: 2, address: "2 Active St", status: "active", url: "https://www.redfin.com/synthetic/2" }),
      listingRow({ id: 3, rank: 3, address: "3 Contingent St", status: "contingent", url: "https://www.redfin.com/synthetic/3" }),
      listingRow({ id: 4, rank: 4, address: "4 Pending St", status: "pending", url: "https://www.redfin.com/synthetic/4" }),
      listingRow({ id: 5, rank: 5, address: "5 Unknown St", status: "unknown", url: "https://www.redfin.com/synthetic/5" }),
      listingRow({ id: 6, rank: 6, address: "6 Sold St", status: "sold", url: "https://www.redfin.com/synthetic/6" }),
      listingRow({ id: 7, rank: 7, address: "7 Offmarket St", status: "off_market", url: "https://www.redfin.com/synthetic/7" }),
    ];
    // Trace: [state, byPointer, state, listings, owner decisions].
    const h = makeCtx({ viewer: OWNER,
      dbOpts: { selects: [[st], [reportRow()], [st], rows, []] } });
    const r = await Actions.getReport.handler(h.ctx, {});
    check("getReport partition: actionable = active only, rank order kept",
      JSON.stringify(r.report?.listings.map((l) => l.address)) === JSON.stringify(["1 Active St", "2 Active St"]) &&
      r.report.listings.every((l) => l.statusTier === "actionable" && l.status === "active"));
    check("getReport partition: degraded = contingent/pending/unknown",
      JSON.stringify(r.report?.degradedListings.map((l) => l.status)) ===
        JSON.stringify(["contingent", "pending", "unknown"]) &&
      r.report.degradedListings.every((l) => l.statusTier === "degraded"));
    const surface = JSON.stringify(r.report);
    check("getReport partition: sold/off_market absent from the whole recommendation surface",
      !surface.includes("6 Sold St") && !surface.includes("7 Offmarket St") &&
      !surface.includes('"sold"') && !surface.includes('"off_market"'));
  }

  // ===== setListingDecision: update existing, then clear =====
  {
    const existing = { stableKey: "1 synthetic st|santa clara", decision: "favorite", updatedAt: now };
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[existing]] } });
    const r = await Actions.setListingDecision.handler(h.ctx,
      { stableKey: existing.stableKey, decision: "viewed" });
    check("decision update: saved with new decision",
      r.ok === true && r.status === "saved" && r.decision === "viewed");
    check("decision update: one UPDATE (mutually exclusive), no second row inserted",
      h.rec.updates === 1 && h.rec.inserts.length === 0 &&
      h.rec.sets[0].decision === "viewed" && h.rec.sets[0].updatedAt instanceof Date);
    check("decision update: queries invalidated", h.calls.invalidated === 1);
  }
  {
    const existing = { stableKey: "1 synthetic st|santa clara", decision: "excluded", updatedAt: now };
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[existing]] } });
    const r = await Actions.setListingDecision.handler(h.ctx,
      { stableKey: existing.stableKey, decision: null });
    check("decision clear: decision=null saved and echoed",
      r.ok === true && r.status === "saved" && r.decision === null);
    check("decision clear: stored row updated to null, nothing inserted",
      h.rec.updates === 1 && h.rec.sets[0].decision === null && h.rec.inserts.length === 0);
  }

  // ===== initializeReport: empty database, first creation =====
  // Status / write structure / counts only; snapshot details unprinted.
  {
    // Trace: [existing reports: none, setRefreshState state: none];
    // report insert returning [{id:42}].
    const h = makeCtx({ viewer: OWNER, dbOpts: { selects: [[], []], returnings: [[{ id: 42 }]] } });
    const r = await Actions.initializeReport.handler(h.ctx, {});
    check("initialize empty: created", r.ok === true && r.created === true && r.status === "created");
    check("initialize empty: exactly 3 writes (report, listings, refresh state)",
      h.rec.inserts.length === 3 && h.rec.updates === 0);
    check("initialize empty: snapshot report inserted published=1",
      h.rec.inserts[0].published === 1 && typeof h.rec.inserts[0].asOf === "string");
    const seeded = h.rec.inserts[1];
    check("initialize empty: listings are one non-empty batch, all bound to the new report id",
      Array.isArray(seeded) && seeded.length >= 3 && seeded.every((l) => l.reportId === 42));
    check("initialize empty: seeded ranks are unique",
      new Set(seeded.map((l) => l.rank)).size === seeded.length);
    check("initialize empty: refresh state idle, pointer on the new report",
      h.rec.inserts[2].id === 1 && h.rec.inserts[2].status === "idle" &&
      h.rec.inserts[2].publishedReportId === 42 && h.rec.inserts[2].taskId === null);
  }

  // ===== refreshReport: synthetic spawn success =====
  {
    // Trace: [idle state]; conditional start UPDATE matched [{id:1}],
    // fake spawn ok, post-spawn CAS matched [{id:1}].
    const h = makeCtx({ viewer: OWNER,
      dbOpts: { selects: [[stateRow()]], returnings: [[{ id: 1 }], [{ id: 1 }]] } });
    const r = await Actions.refreshReport.handler(h.ctx, {});
    check("refresh start: started", r.ok === true && r.status === "started");
    const start = h.rec.sets[0];
    check("refresh start: generation minted, claim cleared, attempt recorded in the start write",
      start.status === "running" && typeof start.generation === "string" && start.generation.length > 0 &&
      start.claimedGeneration === null && start.lastAttemptAt instanceof Date &&
      start.updatedAt === start.lastAttemptAt && start.taskId === null);
    check("refresh start: previous success time untouched by the start write",
      !("lastSuccessAt" in start));
    check("refresh start: exactly one (fake) spawn", h.calls.spawn === 1);
    const [prompt, opts] = h.calls.spawnArgs[0];
    check("refresh start: task return contract expects ingestResearch with the dedupe key",
      opts.expectsAction === "ingestResearch" && opts.dedupeKey === "weekly-south-bay-home-report");
    check("refresh start: prompt carries the stored generation verbatim for the callback echo",
      typeof prompt === "string" && prompt.includes(start.generation) && prompt.includes("generation"));
    check("refresh start: post-spawn CAS write stores the task id, still running",
      h.rec.sets.length === 2 && h.rec.sets[1].status === "running" &&
      h.rec.sets[1].taskId === "synthetic-task");
  }
  {
    // Stale running (>2h) is a dead refresh: a new generation may start
    // over it. (The double reports the conditional start as matched;
    // real WHERE matching is out of doubles' reach — see header.)
    const stale = stateRow({
      status: "running", generation: "gen-dead", taskId: "dead-task",
      updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
    });
    const h = makeCtx({ viewer: OWNER,
      dbOpts: { selects: [[stale]], returnings: [[{ id: 1 }], [{ id: 1 }]] } });
    const r = await Actions.refreshReport.handler(h.ctx, {});
    check("refresh stale running: restarts instead of staying blocked",
      r.status === "started" && h.calls.spawn === 1);
    check("refresh stale running: fresh generation replaces the dead one",
      h.rec.sets[0].generation !== "gen-dead" && h.rec.sets[0].claimedGeneration === null);
  }
  {
    // Conditional start matched zero rows (a concurrent caller won):
    // reuse the running task, never spawn a second one.
    const h = makeCtx({ viewer: OWNER,
      dbOpts: { selects: [[stateRow()]], returnings: [[]] } });
    const r = await Actions.refreshReport.handler(h.ctx, {});
    check("refresh conditional-write miss: already_running, zero spawn",
      r.ok === true && r.status === "already_running" && h.calls.spawn === 0);
  }

  // ===== ingestResearch: synthetic success publish =====
  // Running generation gen-1 started 2026-12-10T00:00Z; previous
  // published issue 2026-12-01; incoming 2026-12-10T12:00Z (newer
  // than both, so gate + decision pass on the task channel).
  const running = stateRow({
    status: "running", generation: "gen-1", taskId: "synthetic-task",
    publishedReportId: 7, updatedAt: new Date("2026-12-10T00:00:00Z"),
    lastAttemptAt: new Date("2026-12-10T00:00:00Z"),
  });
  const successArgs = (over = {}) => ({
    success: true, generation: "gen-1", asOf: "2026-12-10T12:00:00Z",
    mortgageRate: 7, rateLabel: "synthetic label", rateSource: "synthetic source",
    rateUrl: "https://example.com/rate", rateAsOf: null,
    summary: "synthetic audit summary",
    listings: [
      // Scrambled agent ranks; agent score 50 everywhere so the stored
      // totals can only come from the rubric sub-scores.
      inputListing({ rank: 4, address: "2 Active St", url: "https://www.redfin.com/synthetic/2", subScores: allSub(80) }),
      inputListing({ rank: 3, address: "1 Active St", url: "https://www.redfin.com/synthetic/1", subScores: allSub(90), price: 2500000 }),
      inputListing({ rank: 2, address: "3 Pending St", url: "https://www.redfin.com/synthetic/3", status: "pending", subScores: allSub(99) }),
      inputListing({ rank: 1, address: "4 Sold St", url: "https://www.redfin.com/synthetic/4", status: "sold", subScores: allSub(100) }),
      // Acceptance filter: non-Redfin row never enters the issue.
      inputListing({ rank: 5, address: "5 Elsewhere St", url: "https://example.com/synthetic/5", subScores: allSub(100) }),
    ],
    ...over,
  });
  {
    // Trace: readIngestInputs [state, state, byPointer]; claim [{id:1}];
    // previous issue [state, byPointer, prev listings]; candidate
    // insert [{id:99}]; listings insert; publish CAS [{id:1}];
    // published=1 flip.
    const prevListings = [listingRow({ address: "1 Active St", price: 2600000, status: "active" })];
    const h = makeCtx({ viewer: undefined, invocationId: TASK_CHANNEL,
      dbOpts: {
        selects: [[running], [running], [reportRow()], [running], [reportRow()], prevListings],
        returnings: [[{ id: 1 }], [{ id: 99 }], [{ id: 1 }]],
      } });
    const r = await Actions.ingestResearch.handler(h.ctx, successArgs());
    check("ingest success: saved the 4 accepted rows (non-Redfin filtered)",
      r.ok === true && r.status === "saved" && r.saved === 4);
    check("ingest success: candidate written invisible (published=0) first",
      h.rec.inserts[0].published === 0 && h.rec.inserts[0].asOf === "2026-12-10T12:00:00Z");
    const rows = h.rec.inserts[1];
    check("ingest success: ranking actionable-by-rubric, degraded after, sold trailing (history kept)",
      JSON.stringify(rows.map((l) => [l.rank, l.address, l.score])) === JSON.stringify([
        [1, "1 Active St", 90], [2, "2 Active St", 80],
        [3, "3 Pending St", 99], [4, "4 Sold St", 100],
      ]));
    check("ingest success: stored totals are rubric totals, not the agent score; sub-scores persisted",
      rows.every((l) => l.score !== 50) && rows[0].scoreHardCriteria === 90 &&
      rows.every((l) => l.reportId === 99));
    check("ingest success: previous-issue price change recorded by stable key, first appearances null",
      rows[0].prevPrice === 2600000 && rows[1].prevPrice === null);
    const publish = h.rec.sets.find((s) => s.status === "success");
    check("ingest success: publish CAS switches pointer + stamps success in one write",
      !!publish && publish.publishedReportId === 99 && publish.lastSuccessAt instanceof Date &&
      publish.claimedGeneration === null && publish.taskId === null);
    check("ingest success: claim stamped before publish; published=1 flip is the last write",
      typeof h.rec.sets[0].claimedGeneration === "string" &&
      h.rec.sets[h.rec.sets.length - 1].published === 1);
  }
  {
    // Wrong generation on the task channel: ignored, state untouched.
    const h = makeCtx({ viewer: undefined, invocationId: TASK_CHANNEL,
      dbOpts: { selects: [[running], [running], [reportRow()]] } });
    const r = await Actions.ingestResearch.handler(h.ctx, successArgs({ generation: "gen-OLD" }));
    check("ingest wrong generation: ignored, saved=0",
      r.status === "ignored" && r.saved === 0);
    check("ingest wrong generation: zero writes (no claim, no insert, no publish)",
      h.rec.inserts.length === 0 && h.rec.updates === 0);
  }
  {
    // Missing generation on the task channel: same hard ignore.
    const args = successArgs(); delete args.generation;
    const h = makeCtx({ viewer: undefined, invocationId: TASK_CHANNEL,
      dbOpts: { selects: [[running], [running], [reportRow()]] } });
    const r = await Actions.ingestResearch.handler(h.ctx, args);
    check("ingest missing generation: ignored, saved=0, zero writes",
      r.status === "ignored" && r.saved === 0 &&
      h.rec.inserts.length === 0 && h.rec.updates === 0);
  }
  {
    // Acceptance contract: rows outside the Redfin / $2M–$3M / 3+bd
    // filter do not count; fewer than 3 accepted rows is an error
    // settle that publishes nothing and keeps the previous issue.
    // Trace: [state, state, byPointer]; claim [{id:1}]; error settle [{id:1}].
    const h = makeCtx({ viewer: undefined, invocationId: TASK_CHANNEL,
      dbOpts: { selects: [[running], [running], [reportRow()]], returnings: [[{ id: 1 }], [{ id: 1 }]] } });
    const r = await Actions.ingestResearch.handler(h.ctx, successArgs({
      listings: [
        inputListing({ rank: 1, address: "1 Active St", url: "https://www.redfin.com/synthetic/1" }),
        inputListing({ rank: 2, address: "2 Active St", url: "https://www.redfin.com/synthetic/2" }),
        inputListing({ rank: 3, address: "3 Overbudget St", url: "https://www.redfin.com/synthetic/3", price: 3500000 }),
        inputListing({ rank: 4, address: "4 Elsewhere St", url: "https://example.com/synthetic/4" }),
        inputListing({ rank: 5, address: "5 Small St", url: "https://www.redfin.com/synthetic/5", bedrooms: 2 }),
      ],
    }));
    check("ingest under-accepted: typed error, saved=0", r.ok === false && r.status === "error" && r.saved === 0);
    check("ingest under-accepted: nothing inserted, no publish write",
      h.rec.inserts.length === 0 && !h.rec.sets.some((s) => s.status === "success" || "publishedReportId" in s));
    check("ingest under-accepted: fixed keep-previous error message settled",
      h.rec.sets.some((s) => s.status === "error" && s.message === "刷新结果不足 3 套已核实房源，保留上一期报告"));
  }
  {
    // Acceptance contract: a duplicated URL in the accepted set makes
    // the round untrustworthy — error settle, nothing inserted.
    const h = makeCtx({ viewer: undefined, invocationId: TASK_CHANNEL,
      dbOpts: { selects: [[running], [running], [reportRow()]], returnings: [[{ id: 1 }], [{ id: 1 }]] } });
    const r = await Actions.ingestResearch.handler(h.ctx, successArgs({
      listings: [
        inputListing({ rank: 1, address: "1 Active St", url: "https://www.redfin.com/synthetic/1" }),
        inputListing({ rank: 2, address: "2 Active St", url: "https://www.redfin.com/synthetic/1" }),
        inputListing({ rank: 3, address: "3 Active St", url: "https://www.redfin.com/synthetic/3" }),
      ],
    }));
    check("ingest duplicate: typed error, saved=0, nothing inserted or published",
      r.ok === false && r.status === "error" && r.saved === 0 && h.rec.inserts.length === 0 &&
      !h.rec.sets.some((s) => s.status === "success"));
    check("ingest duplicate: fixed duplicate error message settled",
      h.rec.sets.some((s) => s.status === "error" && s.message === "刷新结果存在重复房源，保留上一期报告"));
  }

  return { bad, total };
}

// ---- run + mutation controls (isolated copies only) ------------------
const failures = [];
const real = await import(join(ROOT, "server/src/actions.ts"));
const main = await behaviour(real);
failures.push(...main.bad);

const MUTANTS = [
  // Exclusion is doubly enforced (visibleRows filter AND the tier
  // partition, since excluded is neither actionable nor degraded),
  // so the mutant breaks the partition itself.
  ["sold-offmarket-leaks-into-degraded",
    'degradedListings: visibleRows.filter((row) => statusTier(row.status) === "degraded").map(presentListing),',
    'degradedListings: rows.filter((row) => statusTier(row.status) !== "actionable").map(presentListing),'],
  ["generation-gate-mismatch-passes",
    'return input.incomingGeneration === input.storedGeneration ? "pass" : "ignore";',
    'return "pass";'],
  ["ingest-minimum-accepted-lowered",
    "if (clean.length < 3) {",
    "if (clean.length < 1) {"],
];
let flipped = 0;
for (const [name, from, to] of MUTANTS) {
  const dir = join(ROOT, `.validate-audit12-tmp-${name}`);
  try {
    cpSync(join(ROOT, "server/src"), dir, { recursive: true });
    const p = join(dir, "actions.ts");
    const src = readFileSync(p, "utf8");
    if (!src.includes(from)) { failures.push(`mutant ${name}: anchor missing`); continue; }
    writeFileSync(p, src.replace(from, to));
    const mod = await import(p);
    const { bad } = await behaviour(mod);
    if (bad.length > 0) { flipped += 1; console.log(`mutant ${name}: flipped (${bad[0]})`); }
    else failures.push(`mutant ${name}: did NOT flip`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log(`validate-audit12-house-handlers: ${main.total - main.bad.length}/${main.total} handler checks passed, ${flipped}/${MUTANTS.length} mutants flipped`);
if (failures.length) {
  console.error(`FAIL (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("PASS validate-audit12-house-handlers: getReport empty/partition, decision update+clear, initialize empty-db, refresh spawn/stale/miss, ingest publish/generation/acceptance (synthetic doubles only; not owner runtime evidence, not PM acceptance)");
