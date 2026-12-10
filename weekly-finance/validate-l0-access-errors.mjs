// L0.3/L0.5 (space-3 repository slice) validation.
//
// Repository inventory is deliberately pinned to the 14 actions in
// weekly-finance/server/src/actions.ts. The live artifact has
// additional unbackfilled actions; this validator neither invents
// nor reconstructs them. It drives the REAL repository handlers
// against in-memory SQLite databases built from the app's own
// migrations, proves identified guests are rejected before any
// private DB access/spawn/fetch, distinguishes forbidden from
// granted-empty/operational failure, scans the L0.5 error surface,
// and really executes four source mutations that must flip.
//
// All fixtures are synthetic. Run: bun validate-l0-access-errors.mjs
import { Database } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APP_DIR = new URL(".", import.meta.url).pathname;
const appRequire = createRequire(join(APP_DIR, "package.json"));
const { drizzle } = appRequire("drizzle-orm/bun-sqlite");
const schema = await import(join(APP_DIR, "server/src/schema.ts"));
const {
  Actions,
  summarizeIncomeDailyServer,
  summarizeSpendDailyServer,
} = await import(join(APP_DIR, "server/src/actions.ts"));

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed += 1;
  } else {
    failed += 1;
    console.log("FAIL:", name, detail);
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function checkSchema(action, response, label = action) {
  const parsed = Actions[action].response.safeParse(response);
  check(`${label}: response satisfies the declared schema`, parsed.success,
    parsed.success ? "" : JSON.stringify(parsed.error.issues));
}

// ---------- in-memory DB / context scaffolding ----------
function applyMigrationFile(sqlite, file) {
  const sql = readFileSync(join(APP_DIR, "drizzle", file), "utf8");
  for (const stmt of sql.split("--> statement-breakpoint")) {
    const s = stmt.trim();
    if (s) sqlite.exec(s);
  }
}
function freshDb() {
  const sqlite = new Database(":memory:");
  const files = readdirSync(join(APP_DIR, "drizzle"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) applyMigrationFile(sqlite, f);
  const db = drizzle(sqlite, { schema });
  // Production D1 provides db.batch; drizzle-orm/bun-sqlite does
  // not. The only repository batch is trading_state delete+insert,
  // so the in-memory harness executes those real Drizzle builders
  // sequentially against the same SQLite database.
  if (typeof db.batch !== "function") {
    db.batch = async (statements) => {
      const results = [];
      for (const statement of statements) results.push(await statement);
      return results;
    };
  }
  return { sqlite, db };
}
function dbSnapshot(sqlite) {
  const tables = sqlite.query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  return Object.fromEntries(tables.map((table) => [
    table,
    sqlite.query(`SELECT * FROM "${table}" ORDER BY rowid`).all(),
  ]));
}
function rowCount(sqlite, table) {
  return sqlite.query(`SELECT COUNT(*) AS n FROM "${table}"`).get().n;
}
function makeCounters() {
  return { db: 0, spawn: 0, invalidate: 0 };
}
function makeCtx(db, { viewer, counters = makeCounters(), spawnResult } = {}) {
  return {
    slug: "space-3",
    invocationId: "l0-validator",
    spaceDir: APP_DIR,
    viewer,
    db: () => {
      counters.db += 1;
      return db;
    },
    blobs: undefined,
    invalidateQueries: () => { counters.invalidate += 1; },
    agent: {
      spawnTask: async () => {
        counters.spawn += 1;
        return spawnResult ?? { ok: true, taskId: "task-synthetic" };
      },
    },
    executePrivileged: async () => { throw new Error("not used"); },
  };
}
const ownerCtx = (db, extra = {}) => makeCtx(db, { viewer: { isOwner: true }, ...extra });
const guestCtx = (db, extra = {}) => makeCtx(db, { viewer: { isOwner: false }, ...extra });
const syncCtx = (db, extra = {}) => makeCtx(db, { ...extra });

// No validator path may reach the real network. Public-URL cases
// replace fetchImpl with a synthetic response or failure.
const realFetch = globalThis.fetch;
let fetchCalls = 0;
let fetchImpl = async () => ({ ok: false, json: async () => ({}) });
globalThis.fetch = async (...args) => {
  fetchCalls += 1;
  return fetchImpl(...args);
};

// ---------- exact repository inventory and typed states ----------
const EXPECTED_ACTIONS = [
  "getDashboard",
  "refreshFinanceData",
  "ingestFinanceData",
  "getRefreshObservations",
  "ingestArchNetWorth",
  "ingestArchDailySpend",
  "ingestArchDailyIncome",
  "ingestArchDailyInvest",
  "saveTradingData",
  "appendTradingJournal",
  "getTradingSummary",
  "ingestTradingDataFromUrl",
  "saveCategoryRule",
  "deleteCategoryRule",
];
const ACCESS_ACTIONS = [
  "ingestFinanceData",
  "ingestArchNetWorth",
  "ingestArchDailySpend",
  "ingestArchDailyIncome",
  "ingestArchDailyInvest",
  "saveTradingData",
  "appendTradingJournal",
  "getTradingSummary",
  "ingestTradingDataFromUrl",
  "saveCategoryRule",
  "deleteCategoryRule",
];
check("inventory: repository has exactly the 14 known actions, in order",
  same(Object.keys(Actions), EXPECTED_ACTIONS), JSON.stringify(Object.keys(Actions)));
check("inventory: exactly 11 responses use the new granted/forbidden state",
  ACCESS_ACTIONS.length === 11 && ACCESS_ACTIONS.every((name) => {
    const access = Actions[name].response.shape.access;
    return access?.safeParse("granted").success
      && access?.safeParse("forbidden").success
      && !access?.safeParse("owner").success
      && !access?.safeParse("guest_denied").success;
  }));
check("inventory: dashboard/observations retain owner|guest_denied",
  ["getDashboard", "getRefreshObservations"].every((name) => {
    const access = Actions[name].response.shape.access;
    return access.safeParse("owner").success
      && access.safeParse("guest_denied").success
      && !access.safeParse("granted").success;
  }));
check("inventory: refresh retains its status enum and gains no access field",
  !("access" in Actions.refreshFinanceData.response.shape)
    && ["started", "already_running", "error", "forbidden"].every(
      (status) => Actions.refreshFinanceData.response.shape.status.safeParse(status).success,
    )
    && !Actions.refreshFinanceData.response.shape.status.safeParse("granted").success);

// ---------- synthetic fixtures ----------
const CALLER_START = "2099-01-02";
const CALLER_THROUGH = "2099-01-03";
const PULLED_AT = "2099-01-04T12:00:00.000Z";
const PRIVATE_MARKER = "SYNTHETIC_PRIVATE_MARKER";

function netWorthRequest(overrides = {}) {
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: PULLED_AT,
    accounts: [
      { id: "synthetic_asset", balance: 100, kind: "asset", coverage: "snapshot", asOf: CALLER_START },
      { id: "synthetic_liability", balance: 25, kind: "liability", coverage: "snapshot", asOf: CALLER_START },
    ],
    total: 75,
    ...overrides,
  };
}
function spendRequest(overrides = {}) {
  const transactions = [{
    id: "synthetic-spend-1",
    date: CALLER_START,
    amount: -10,
    status: "posted",
    kind: "spend",
    category: "SYNTHETIC",
    account: "synthetic_account",
  }];
  const recomputed = summarizeSpendDailyServer(transactions, {
    fromDate: CALLER_START,
    toDate: CALLER_THROUGH,
  });
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: PULLED_AT,
    coverageStart: CALLER_START,
    throughDate: CALLER_THROUGH,
    fullCoverageStart: recomputed.fullCoverageStart,
    transactions,
    days: recomputed.days,
    ...overrides,
  };
}
function incomeRequest(overrides = {}) {
  const transactions = [{
    id: "synthetic-income-1",
    date: CALLER_START,
    amount: 20,
    status: "posted",
    kind: "income",
    category: "SYNTHETIC",
    account: "synthetic_account",
  }];
  const recomputed = summarizeIncomeDailyServer(transactions, {
    fromDate: CALLER_START,
    toDate: CALLER_THROUGH,
  });
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: PULLED_AT,
    coverageStart: CALLER_START,
    throughDate: CALLER_THROUGH,
    fullCoverageStart: recomputed.fullCoverageStart,
    transactions,
    days: recomputed.days,
    ...overrides,
  };
}
function investRequest(overrides = {}) {
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: PULLED_AT,
    days: [{ date: CALLER_START, valueChange: 12, netFlow: 2, pnl: 10 }],
    ...overrides,
  };
}
function tradingDataset(generatedAt = "2099-01-04T12:00:00.000Z") {
  return {
    generated_at: generatedAt,
    current_total: 123,
    journal: [{ id: "synthetic-journal-1" }],
    closed_trades: [{ id: "synthetic-closed-1" }],
    positions: [{ id: "synthetic-position-1" }],
  };
}
function financeSuccess(generation, asOf, months) {
  return {
    success: true,
    generation,
    asOf,
    months,
    plaidAccounts: [],
    holdings: [],
    plaidTransactions: [],
    transactionCoverage: null,
  };
}

// ---------- guest: every repository action, before DB/spawn/fetch ----------
{
  const { sqlite, db } = freshDb();
  // Seed private-looking synthetic state in every relevant store.
  // The counters below prove the handlers do not even ask for ctx.db;
  // the snapshot independently proves zero writes.
  sqlite.exec(`
    INSERT INTO finance_state (id, payload, status, message, generation, updated_at)
      VALUES (1, '{"synthetic":"private"}', 'idle', 'synthetic', 'synthetic-generation', 1);
    INSERT INTO refresh_observations (generation, event, outcome, detail, created_at)
      VALUES ('synthetic-generation', 'refresh_started', 'claimed', NULL, 1);
    INSERT INTO arch_net_worth (payload, pulled_at, created_at) VALUES ('{}', 1, 1);
    INSERT INTO arch_daily_spend (payload, pulled_at, created_at) VALUES ('{}', 1, 1);
    INSERT INTO arch_daily_income (payload, pulled_at, created_at) VALUES ('{}', 1, 1);
    INSERT INTO arch_daily_invest (payload, pulled_at, created_at) VALUES ('{}', 1, 1);
    INSERT INTO trading_state (id, payload, updated_at)
      VALUES (1, '{"generated_at":"2099-01-01T00:00:00.000Z","current_total":999,"journal":[{}]}', 1);
    INSERT INTO tx_category_rules (id, normalized_merchant, category, created_at)
      VALUES (1, 'synthetic merchant', 'SYNTHETIC', 1);
  `);
  const before = dbSnapshot(sqlite);
  const counters = makeCounters();
  fetchCalls = 0;
  fetchImpl = async () => { throw new Error(PRIVATE_MARKER); };
  const ctx = guestCtx(db, { counters });

  const dashboard = await Actions.getDashboard.handler(ctx, {});
  const refresh = await Actions.refreshFinanceData.handler(ctx, {});
  const ingest = await Actions.ingestFinanceData.handler(ctx, {
    success: false,
    error: PRIVATE_MARKER,
    generation: "synthetic-generation",
  });
  const observations = await Actions.getRefreshObservations.handler(ctx, {});
  const netWorth = await Actions.ingestArchNetWorth.handler(ctx, netWorthRequest());
  const spend = await Actions.ingestArchDailySpend.handler(ctx, spendRequest());
  const income = await Actions.ingestArchDailyIncome.handler(ctx, incomeRequest());
  const invest = await Actions.ingestArchDailyInvest.handler(ctx, investRequest());
  const saveTrading = await Actions.saveTradingData.handler(ctx, { dataset: tradingDataset() });
  const append = await Actions.appendTradingJournal.handler(ctx, { rows: [{ id: "guest-row" }] });
  const summary = await Actions.getTradingSummary.handler(ctx, {});
  const fromUrl = await Actions.ingestTradingDataFromUrl.handler(ctx, {
    url: "https://example.invalid/board_data.json",
  });
  const saveRule = await Actions.saveCategoryRule.handler(ctx, {
    normalizedMerchant: "Synthetic Merchant",
    category: "OTHER",
  });
  const deleteRule = await Actions.deleteCategoryRule.handler(ctx, { id: 1 });

  for (const [action, response] of Object.entries({
    getDashboard: dashboard,
    refreshFinanceData: refresh,
    ingestFinanceData: ingest,
    getRefreshObservations: observations,
    ingestArchNetWorth: netWorth,
    ingestArchDailySpend: spend,
    ingestArchDailyIncome: income,
    ingestArchDailyInvest: invest,
    saveTradingData: saveTrading,
    appendTradingJournal: append,
    getTradingSummary: summary,
    ingestTradingDataFromUrl: fromUrl,
    saveCategoryRule: saveRule,
    deleteCategoryRule: deleteRule,
  })) checkSchema(action, response, `guest ${action}`);

  check("guest dashboard: guest_denied with every private field null",
    dashboard.access === "guest_denied" && dashboard.data === null
      && dashboard.trading === null && dashboard.txReviewQueue === null
      && dashboard.sourceLedger === null && dashboard.optionsTab === null
      && dashboard.overviewUpgrade === null);
  check("guest refresh: pre-existing forbidden status and fixed copy",
    refresh.ok === false && refresh.status === "forbidden"
      && refresh.message === "财务数据仅所有者可更新");
  check("guest ingest: forbidden, pre-existing issue:null, caller error not echoed",
    ingest.access === "forbidden" && ingest.ok === false && ingest.savedMonths === 0
      && ingest.issue === null && !JSON.stringify(ingest).includes(PRIVATE_MARKER));
  check("guest observations: guest_denied with zero state/rows/diagnosis",
    observations.access === "guest_denied" && observations.state === null
      && observations.currentAttempt === null && observations.observations.length === 0
      && observations.diagnosis === null);
  check("guest arch: all four typed forbidden with the existing issue code",
    [netWorth, spend, income, invest].every(
      (r) => r.access === "forbidden" && r.ok === false && r.issue === "forbidden",
    ));
  check("guest daily arch: caller coverage/through dates are not echoed",
    spend.coverageStart === "" && spend.throughDate === ""
      && income.coverageStart === "" && income.throughDate === ""
      && !JSON.stringify([spend, income]).includes(CALLER_START)
      && !JSON.stringify([spend, income]).includes(CALLER_THROUGH));
  check("guest trading writes: save/append forbidden and zeroed",
    saveTrading.access === "forbidden" && saveTrading.ok === false && saveTrading.generated_at === null
      && append.access === "forbidden" && append.ok === false && append.journal_count === 0);
  check("guest trading summary: forbidden is distinct from granted-empty",
    summary.access === "forbidden" && summary.generated_at === null
      && summary.current_total === null && summary.journal_count === 0);
  check("guest URL ingest: forbidden and zeroed before fetch",
    fromUrl.access === "forbidden" && fromUrl.ok === false && fromUrl.journal_count === 0);
  check("guest category rules: save/delete forbidden",
    saveRule.access === "forbidden" && saveRule.issue === "forbidden" && saveRule.rule === null
      && deleteRule.access === "forbidden" && deleteRule.issue === "forbidden" && deleteRule.deleted === false);
  check("guest side effects: zero ctx.db calls, zero spawns, zero fetches, zero invalidations",
    counters.db === 0 && counters.spawn === 0 && counters.invalidate === 0 && fetchCalls === 0,
    JSON.stringify({ counters, fetchCalls }));
  check("guest side effects: complete in-memory DB snapshot unchanged",
    same(dbSnapshot(sqlite), before));
}

// ---------- viewer-less channel: gates neither widened nor tightened ----------
{
  const { sqlite, db } = freshDb();
  const before = dbSnapshot(sqlite);
  const counters = makeCounters();
  const ctx = syncCtx(db, { counters });
  const dashboard = await Actions.getDashboard.handler(ctx, {});
  const refresh = await Actions.refreshFinanceData.handler(ctx, {});
  const ingest = await Actions.ingestFinanceData.handler(ctx, { success: false, error: PRIVATE_MARKER });
  const observations = await Actions.getRefreshObservations.handler(ctx, {});
  const saveRule = await Actions.saveCategoryRule.handler(ctx, {
    normalizedMerchant: "Synthetic Merchant",
    category: "SYNTHETIC",
  });
  const deleteRule = await Actions.deleteCategoryRule.handler(ctx, { id: 1 });
  check("sync channel: strict-owner reads/refresh/ingest/rules remain denied",
    dashboard.access === "guest_denied" && refresh.status === "forbidden"
      && ingest.access === "forbidden" && observations.access === "guest_denied"
      && saveRule.access === "forbidden" && deleteRule.access === "forbidden");
  check("sync channel: strict-owner denials still precede DB/spawn",
    counters.db === 0 && counters.spawn === 0 && same(dbSnapshot(sqlite), before));
}

// ---------- granted refresh/ingest: ignored, failure, issue, success ----------
{
  const { sqlite, db } = freshDb();
  const counters = makeCounters();
  const ctx = ownerCtx(db, { counters });

  const ignored = await Actions.ingestFinanceData.handler(ctx, {
    success: false,
    error: PRIVATE_MARKER,
  });
  checkSchema("ingestFinanceData", ignored, "owner ignored ingest");
  check("owner ingest ignored: granted, not forbidden",
    ignored.access === "granted" && ignored.ok === false && ignored.savedMonths === 0);

  let started = await Actions.refreshFinanceData.handler(ctx, {});
  let generation = sqlite.query("SELECT generation FROM finance_state WHERE id = 1").get().generation;
  const failedCallback = await Actions.ingestFinanceData.handler(ctx, {
    success: false,
    error: PRIVATE_MARKER,
    generation,
  });
  let state = sqlite.query("SELECT status, message, payload FROM finance_state WHERE id = 1").get();
  check("owner refresh/ingest failure: spawn granted path, fixed stored copy, free-text error discarded",
    started.status === "started" && counters.spawn === 1
      && failedCallback.access === "granted" && failedCallback.ok === false
      && state.status === "error" && state.message === "本次更新失败，显示上次数据"
      && !JSON.stringify([failedCallback, dbSnapshot(sqlite)]).includes(PRIVATE_MARKER));

  started = await Actions.refreshFinanceData.handler(ctx, {});
  generation = sqlite.query("SELECT generation FROM finance_state WHERE id = 1").get().generation;
  const invalidDate = await Actions.ingestFinanceData.handler(ctx, financeSuccess(
    generation,
    "2099-01-04T12:00:00.000Z",
    [{ key: "2099-02-30", entries: [{ financeSource: "synthetic", type: "investment", number: 100 }] }],
  ));
  checkSchema("ingestFinanceData", invalidDate, "owner invalid-date ingest");
  check("owner ingest normalization failure: granted with only the regex-shaped date in the issue",
    started.status === "started" && invalidDate.access === "granted"
      && invalidDate.issue === "快照日期 2099-02-30 不是真实日历日期");

  started = await Actions.refreshFinanceData.handler(ctx, {});
  generation = sqlite.query("SELECT generation FROM finance_state WHERE id = 1").get().generation;
  const payload = financeSuccess(generation, "2099-01-05T12:00:00.000Z", [
    { key: "2098-11-30", entries: [{ financeSource: "synthetic", type: "investment", number: 100 }] },
    { key: "2098-12-31", entries: [{ financeSource: "synthetic", type: "investment", number: 110 }] },
  ]);
  const saved = await Actions.ingestFinanceData.handler(ctx, payload);
  const duplicate = await Actions.ingestFinanceData.handler(ctx, payload);
  const dashboard = await Actions.getDashboard.handler(ctx, {});
  const observations = await Actions.getRefreshObservations.handler(ctx, {});
  checkSchema("ingestFinanceData", saved, "owner successful ingest");
  checkSchema("getDashboard", dashboard, "owner dashboard");
  checkSchema("getRefreshObservations", observations, "owner observations");
  check("owner ingest success + settled duplicate: both granted, duplicate saves zero",
    saved.access === "granted" && saved.ok === true && saved.savedMonths === 2
      && duplicate.access === "granted" && duplicate.savedMonths === 0);
  check("owner reads retain owner access after the L0.3 slice",
    dashboard.access === "owner" && dashboard.data !== null && observations.access === "owner");
}

// ---------- granted arch: operational failures and successes ----------
{
  const { sqlite, db } = freshDb();
  const owner = ownerCtx(db);
  const sync = syncCtx(db);

  const mismatch = await Actions.ingestArchNetWorth.handler(owner, netWorthRequest({ total: 76 }));
  const netWorth = await Actions.ingestArchNetWorth.handler(sync, netWorthRequest());
  checkSchema("ingestArchNetWorth", mismatch, "arch total mismatch");
  checkSchema("ingestArchNetWorth", netWorth, "sync arch success");
  check("arch net worth: mismatch and sync-channel success are both granted",
    mismatch.access === "granted" && mismatch.issue === "total_mismatch"
      && netWorth.access === "granted" && netWorth.ok === true && netWorth.readBackVerified === true);

  const spendInvalid = await Actions.ingestArchDailySpend.handler(owner, {
    ...spendRequest(), transactions: undefined, days: undefined,
  });
  const spendDays = spendRequest().days.map((day, i) => i === 0 ? { ...day, posted: day.posted + 1 } : day);
  const spendMismatch = await Actions.ingestArchDailySpend.handler(owner, spendRequest({ days: spendDays }));
  const spend = await Actions.ingestArchDailySpend.handler(owner, spendRequest());
  check("arch daily spend: invalid/mismatch/success all granted; granted dates remain available",
    spendInvalid.access === "granted" && spendInvalid.issue === "invalid_request"
      && spendMismatch.access === "granted" && spendMismatch.issue === "daily_mismatch"
      && spend.access === "granted" && spend.ok === true
      && spend.coverageStart === CALLER_START && spend.throughDate === CALLER_THROUGH);

  const incomeInvalid = await Actions.ingestArchDailyIncome.handler(owner, {
    ...incomeRequest(), transactions: undefined, days: undefined,
  });
  const income = await Actions.ingestArchDailyIncome.handler(sync, incomeRequest());
  check("arch daily income: invalid and sync-channel success are granted",
    incomeInvalid.access === "granted" && incomeInvalid.issue === "invalid_request"
      && income.access === "granted" && income.ok === true && income.readBackVerified === true);

  const investMismatch = await Actions.ingestArchDailyInvest.handler(owner, investRequest({
    days: [{ date: CALLER_START, valueChange: 12, netFlow: 2, pnl: 11 }],
  }));
  const invest = await Actions.ingestArchDailyInvest.handler(owner, investRequest());
  check("arch daily invest: pnl mismatch and success are granted",
    investMismatch.access === "granted" && investMismatch.issue === "pnl_mismatch"
      && invest.access === "granted" && invest.ok === true && invest.readBackVerified === true);
  check("arch granted successes: one row in each publish store",
    ["arch_net_worth", "arch_daily_spend", "arch_daily_income", "arch_daily_invest"]
      .every((table) => rowCount(sqlite, table) === 1));
}

// ---------- granted trading/category: empty, failures, successes ----------
{
  const { sqlite, db } = freshDb();
  const owner = ownerCtx(db);
  const sync = syncCtx(db);

  const emptyOwner = await Actions.getTradingSummary.handler(owner, {});
  const emptySync = await Actions.getTradingSummary.handler(sync, {});
  checkSchema("getTradingSummary", emptyOwner, "granted-empty summary");
  check("trading summary: owner and sync empty stores are granted-empty",
    [emptyOwner, emptySync].every((r) => r.access === "granted"
      && r.generated_at === null && r.current_total === null && r.journal_count === 0));

  fetchCalls = 0;
  fetchImpl = async () => ({ ok: false, json: async () => ({}) });
  const invalidUrl = await Actions.ingestTradingDataFromUrl.handler(owner, { url: "not a url" });
  const privateUrl = await Actions.ingestTradingDataFromUrl.handler(owner, {
    url: "https://127.0.0.1/board_data.json",
  });
  check("URL granted validation failures: granted, zero fetch, zero writes",
    invalidUrl.access === "granted" && privateUrl.access === "granted"
      && fetchCalls === 0 && rowCount(sqlite, "trading_state") === 0);
  const httpFailure = await Actions.ingestTradingDataFromUrl.handler(owner, {
    url: "https://example.invalid/board_data.json",
  });
  fetchImpl = async () => { throw new Error(PRIVATE_MARKER); };
  const thrownFailure = await Actions.ingestTradingDataFromUrl.handler(owner, {
    url: "https://example.invalid/board_data.json",
  });
  check("URL granted fetch failures: granted, zero writes, raw exception discarded",
    httpFailure.access === "granted" && thrownFailure.access === "granted"
      && fetchCalls === 2 && rowCount(sqlite, "trading_state") === 0
      && !JSON.stringify(thrownFailure).includes(PRIVATE_MARKER));

  const saved = await Actions.saveTradingData.handler(sync, { dataset: tradingDataset() });
  const appended = await Actions.appendTradingJournal.handler(owner, {
    rows: [{ id: "synthetic-journal-2" }],
  });
  const summary = await Actions.getTradingSummary.handler(owner, {});
  check("trading save/append/summary: sync and owner successes granted",
    saved.access === "granted" && saved.ok === true
      && appended.access === "granted" && appended.journal_count === 2
      && summary.access === "granted" && summary.journal_count === 2
      && summary.closed_count === 1 && summary.positions_count === 1);

  fetchImpl = async () => ({
    ok: true,
    json: async () => tradingDataset("2099-01-06T12:00:00.000Z"),
  });
  const fromUrl = await Actions.ingestTradingDataFromUrl.handler(sync, {
    url: "https://example.invalid/board_data.json",
  });
  checkSchema("ingestTradingDataFromUrl", fromUrl, "URL success");
  check("URL success: granted and replaces the synthetic dataset",
    fromUrl.access === "granted" && fromUrl.ok === true
      && fromUrl.generated_at === "2099-01-06T12:00:00.000Z" && fromUrl.journal_count === 1);

  const missingMerchant = await Actions.saveCategoryRule.handler(owner, {
    normalizedMerchant: "   ", category: "SYNTHETIC",
  });
  const missingCategory = await Actions.saveCategoryRule.handler(owner, {
    normalizedMerchant: "Synthetic Merchant", category: "   ",
  });
  const rule = await Actions.saveCategoryRule.handler(owner, {
    normalizedMerchant: "Synthetic Merchant", category: "SYNTHETIC",
  });
  const deleted = await Actions.deleteCategoryRule.handler(owner, { id: rule.rule.id });
  const deletedAgain = await Actions.deleteCategoryRule.handler(owner, { id: rule.rule.id });
  check("category rules: validation/success/delete/idempotent delete all granted",
    missingMerchant.access === "granted" && missingMerchant.issue === "missing_merchant"
      && missingCategory.access === "granted" && missingCategory.issue === "missing_category"
      && rule.access === "granted" && rule.ok === true
      && deleted.access === "granted" && deleted.deleted === true
      && deletedAgain.access === "granted" && deletedAgain.deleted === false);
}
{
  const { sqlite, db } = freshDb();
  sqlite.exec("DROP TABLE tx_category_rules; DROP TABLE trading_state;");
  const owner = ownerCtx(db);
  const summary = await Actions.getTradingSummary.handler(owner, {});
  const saveRule = await Actions.saveCategoryRule.handler(owner, {
    normalizedMerchant: "Synthetic Merchant", category: "SYNTHETIC",
  });
  const deleteRule = await Actions.deleteCategoryRule.handler(owner, { id: 1 });
  check("granted storage failures: summary stays granted-empty; rules use fixed write_failed",
    summary.access === "granted" && summary.journal_count === 0
      && saveRule.access === "granted" && saveRule.issue === "write_failed"
      && deleteRule.access === "granted" && deleteRule.issue === "write_failed");
}

// ---------- L0.5 static error-surface scan ----------
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}
const actionsSrc = readFileSync(join(APP_DIR, "server/src/actions.ts"), "utf8");
const themeSrc = readFileSync(join(APP_DIR, "client/src/theme.css"), "utf8");
const allSource = [...sourceFiles(join(APP_DIR, "server/src")), ...sourceFiles(join(APP_DIR, "client/src"))]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

check("L0.3 wiring: one shared schema/helper and exactly 11 schema references",
  actionsSrc.includes('const accessStateSchema = z.enum(["granted", "forbidden"]);')
    && actionsSrc.includes('return issue === "forbidden" ? "forbidden" : "granted";')
    && actionsSrc.split("access: accessStateSchema,").length - 1 === 11);
check("authorization本体 unchanged: strict owner and owner-or-sync predicates verbatim",
  actionsSrc.includes("function isOwner(ctx: Ctx): boolean {\n  return ctx.viewer?.isOwner === true;\n}")
    && actionsSrc.includes("return ctx.viewer == null || ctx.viewer.isOwner === true;"));
check("L0.5: no console calls in server/client source", !/\bconsole\s*\./.test(allSource));
check("L0.5: catches bind no raw exception and no error.message/String(error) surface exists",
  !/\bcatch\s*\(/.test(allSource)
    && !/\b(?:error|err|e)\.message\b/.test(allSource)
    && !/\bString\s*\(\s*(?:error|err|e)\s*\)/.test(allSource));
check("L0.5: ingest callback free-text args.error is never read",
  !actionsSrc.includes("args.error"));
check("L0.5: no absolute home path in server/client source",
  !/(?:^|["'`\s])\/(?:home|Users)\/[A-Za-z0-9._-]+\//m.test(allSource));
check("L0.5: fixed failure copy is pinned",
  [
    "财务数据仅所有者可查看",
    "财务数据仅所有者可更新",
    "本次更新失败，显示上次数据",
    "刷新任务未能启动",
    "本次更新没有可用的月度数据，显示上次数据",
    "已保存数据损坏，重新更新可恢复",
  ].every((text) => actionsSrc.includes(text)));
check("L0.5: snapshot/transaction/real-date keys keep their strict regexes",
  actionsSrc.includes(String.raw`key: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/),`)
    && actionsSrc.includes(String.raw`date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),`)
    && actionsSrc.includes(String.raw`const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);`));
const throws = [...allSource.matchAll(/\bthrow\s+new Error\("([^"]+)"\)/g)].map((m) => m[1]).sort();
check("L0.5: the only throws are three fixed literals",
  same(throws, [
    "dashboard progress read failed",
    "missing generated space root element",
    "observations progress read failed",
  ]) && [...allSource.matchAll(/\bthrow\b/g)].length === 3,
  JSON.stringify(throws));
check("L0.5: observation details remain allowlisted codes/counts only",
  actionsSrc.includes("observationDetailCodes.has(row.detail)")
    && actionsSrc.includes(String.raw`/^saved_months:\d+$/.test(row.detail)`));
check("theme: --on-accent is the handoff white token",
  themeSrc.includes("--on-accent: #ffffff;"));

// ---------- mutations: copied real actions, really executed ----------
async function mutatedActions(replacements) {
  const dir = mkdtempSync(join(tmpdir(), "space3-l0-mut-"));
  try {
    cpSync(join(APP_DIR, "server/src"), join(dir, "server/src"), { recursive: true });
    const modules = join(APP_DIR, "node_modules");
    if (!existsSync(modules)) throw new Error("node_modules is required for mutation imports");
    symlinkSync(modules, join(dir, "node_modules"), "dir");
    const path = join(dir, "server/src/actions.ts");
    let src = readFileSync(path, "utf8");
    for (const [anchor, replacement] of replacements) {
      if (src.split(anchor).length - 1 !== 1) {
        throw new Error(`mutation anchor is not unique: ${anchor}`);
      }
      src = src.replace(anchor, replacement);
    }
    writeFileSync(path, src);
    return await import(join(dir, "server/src/actions.ts"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const { db } = freshDb();
  const guest = guestCtx(db);

  const m1 = await mutatedActions([[
    'return issue === "forbidden" ? "forbidden" : "granted";',
    'return issue === "forbidden" ? "granted" : "forbidden";',
  ]]);
  const m1Res = await m1.Actions.ingestArchNetWorth.handler(guest, netWorthRequest());
  check("mutation M1 (accessForIssue inverted) flips guest arch forbidden -> granted",
    m1Res.issue === "forbidden" && m1Res.access === "granted");

  const m2 = await mutatedActions([[
    'return dailySpendFailure("forbidden");',
    'return dailySpendFailure("forbidden", args.coverageStart, args.throughDate);',
  ]]);
  const m2Res = await m2.Actions.ingestArchDailySpend.handler(guest, spendRequest());
  check("mutation M2 (echo caller dates) flips forbidden dates empty -> caller window",
    m2Res.access === "forbidden" && m2Res.coverageStart === CALLER_START
      && m2Res.throughDate === CALLER_THROUGH);

  const m3 = await mutatedActions([[
    'return { ...empty, access: "forbidden" };',
    'return { ...empty, access: "granted" };',
  ]]);
  const m3Res = await m3.Actions.getTradingSummary.handler(guest, {});
  check("mutation M3 (summary gate mislabelled) flips forbidden -> granted-empty",
    m3Res.access === "granted" && m3Res.journal_count === 0);

  const m4 = await mutatedActions([[
    'if (!isOwnerOrSyncChannel(ctx)) return { ...failure, access: "forbidden" };',
    'if (false) return { ...failure, access: "forbidden" };',
  ]]);
  fetchCalls = 0;
  fetchImpl = async () => ({ ok: false, json: async () => ({}) });
  const m4Res = await m4.Actions.ingestTradingDataFromUrl.handler(guest, {
    url: "https://example.invalid/board_data.json",
  });
  check("mutation M4 (URL gate removed) flips zero-fetch forbidden -> one-fetch granted failure",
    fetchCalls === 1 && m4Res.access === "granted" && m4Res.ok === false);
}

globalThis.fetch = realFetch;
console.log(`validate-l0-access-errors: ${passed}/${passed + failed} passed`);
if (failed > 0) process.exit(1);
