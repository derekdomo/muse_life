// AUDIT-12 / P2 finance handler slice (space-3).
//
// Directly drives ten real production handlers outside the identity
// matrix validator:
//   refreshFinanceData, ingestFinanceData, getRefreshObservations,
//   ingestArchNetWorth, ingestArchDailyIncome, ingestArchDailyInvest,
//   saveTradingData, appendTradingJournal, getTradingSummary,
//   ingestTradingDataFromUrl.
//
// Rerunnable from the artifact root:
//   bun validate-audit12-finance-handlers.mjs
//
// Every fixture is explicitly synthetic. The ctx, DB and agent are
// recording in-memory doubles; spawnTask is fake; global fetch is
// replaced before the production module is imported and is either a
// poison double or a scenario-local fake Response. This validator
// never reads app.db, never calls Plaid, never starts a real agent,
// and never makes a real network request.
//
// Limitations: synthetic doubles do not prove real SQLite WHERE/CAS
// behaviour, transaction atomicity, zod transport-layer validation,
// or real agent/network backends. The DB double models only the
// equality / IS NULL conditions, ordering, limits, writes and
// conditional arch INSERT shapes these scenarios exercise, while
// recording every operation for assertions. This is implementer
// self-check evidence only, not PM acceptance.
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getTableName } from "drizzle-orm";

const APP_DIR = new URL(".", import.meta.url).pathname;

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    console.log(`FAIL ${name}`);
  }
}
const clone = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const D = (iso) => new Date(iso);

// ---------- fake fetch: installed before importing production ----------
let fetchCalls = [];
let fetchImpl = async () => {
  throw new Error("synthetic fetch double was not configured");
};
globalThis.fetch = async (input, options = {}) => {
  const call = { url: String(input), options };
  fetchCalls.push(call);
  return fetchImpl(input, options, call);
};
function setFetch(impl = null) {
  fetchCalls = [];
  fetchImpl = impl ?? (async () => {
    throw new Error("synthetic fetch double was not configured");
  });
}

const { Actions } = await import(join(APP_DIR, "server/src/actions.ts"));

// ---------- recording in-memory DB double ----------
// Table and column metadata are derived from whichever Drizzle schema
// object the handler passes in. That matters for mutation controls:
// their isolated copies have distinct schema object identities, but
// the same table/column names and therefore the same double.
const tableMetaCache = new WeakMap();
function isColumn(value) {
  return Boolean(
    value
    && typeof value === "object"
    && typeof value.name === "string"
    && value.table
    && typeof value.columnType === "string",
  );
}
function tableMeta(table) {
  let meta = tableMetaCache.get(table);
  if (meta) return meta;
  const entries = Object.entries(table).filter(([, column]) => isColumn(column));
  meta = {
    name: getTableName(table),
    entries,
    byJsKey: new Map(entries),
    byDbName: new Map(entries.map(([key, column]) => [column.name, key])),
  };
  tableMetaCache.set(table, meta);
  return meta;
}
function columnJsKey(column) {
  const meta = tableMeta(column.table);
  return meta.entries.find(([, candidate]) => candidate === column)?.[0]
    ?? meta.byDbName.get(column.name);
}
function sqlTokens(value, out = []) {
  if (Array.isArray(value?.queryChunks)) {
    for (const chunk of value.queryChunks) sqlTokens(chunk, out);
  } else if (value?.constructor?.name === "StringChunk") {
    out.push({
      type: "string",
      value: Array.isArray(value.value) ? value.value.join("") : String(value.value),
    });
  } else if (value?.constructor?.name === "Param") {
    out.push({ type: "param", value: value.value });
  } else if (isColumn(value)) {
    out.push({ type: "column", value });
  } else {
    out.push({ type: "value", value });
  }
  return out;
}
function parseCondition(condition) {
  if (!condition) return [];
  const tokens = sqlTokens(condition);
  const text = tokens.filter((t) => t.type === "string").map((t) => t.value).join(" ");
  if (/\bor\b/i.test(text)) {
    throw new Error("synthetic DB double does not model OR conditions");
  }
  const predicates = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== "column") continue;
    let j = i + 1;
    let operatorText = "";
    while (j < tokens.length && tokens[j].type === "string") {
      operatorText += tokens[j].value;
      j += 1;
    }
    const key = columnJsKey(token.value);
    if (/is null/i.test(operatorText)) {
      predicates.push({ key, op: "is_null" });
      i = j - 1;
    } else if (operatorText.includes("=") && (tokens[j]?.type === "param" || tokens[j]?.type === "value")) {
      predicates.push({ key, op: "eq", value: clone(tokens[j].value) });
      i = j;
    } else {
      throw new Error(`synthetic DB double does not model condition operator: ${operatorText}`);
    }
  }
  return predicates;
}
function valuesEqual(a, b) {
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  return Object.is(a, b);
}
function matches(row, predicates) {
  return predicates.every((predicate) => (
    predicate.op === "is_null"
      ? row[predicate.key] == null
      : valuesEqual(row[predicate.key], predicate.value)
  ));
}
function parseOrder(order) {
  if (isColumn(order)) return { key: columnJsKey(order), direction: "asc" };
  const tokens = sqlTokens(order);
  const column = tokens.find((t) => t.type === "column")?.value;
  if (!column) throw new Error("synthetic DB double could not parse ORDER BY");
  const text = tokens.filter((t) => t.type === "string").map((t) => t.value).join(" ");
  return { key: columnJsKey(column), direction: /\bdesc\b/i.test(text) ? "desc" : "asc" };
}
function compareValues(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  const av = a instanceof Date ? a.getTime() : a;
  const bv = b instanceof Date ? b.getTime() : b;
  return av < bv ? -1 : av > bv ? 1 : 0;
}
function project(row, fields) {
  if (!fields) return clone(row);
  return Object.fromEntries(
    Object.entries(fields).map(([alias, column]) => [alias, clone(row[columnJsKey(column)])]),
  );
}

function makeDb(initial = {}) {
  const tables = new Map(
    Object.entries(initial).map(([name, rows]) => [name, clone(rows)]),
  );
  const operations = [];
  const rowsFor = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const record = (entry) => {
    operations.push(entry);
    return entry;
  };
  const nextId = (rows) => rows.reduce(
    (max, row) => Math.max(max, Number.isInteger(row.id) ? row.id : 0),
    0,
  ) + 1;
  function builder(query, execute) {
    let promise = null;
    query.execute = () => {
      promise ??= Promise.resolve().then(execute);
      return promise;
    };
    query.then = (onFulfilled, onRejected) => query.execute().then(onFulfilled, onRejected);
    query.catch = (onRejected) => query.execute().catch(onRejected);
    query.finally = (onFinally) => query.execute().finally(onFinally);
    return query;
  }

  function select(fields) {
    let table;
    let condition;
    let orders = [];
    let limit;
    const query = {
      from(t) { table = t; return query; },
      where(c) { condition = c; return query; },
      orderBy(...o) { orders = o; return query; },
      limit(n) { limit = n; return query; },
    };
    return builder(query, async () => {
      const meta = tableMeta(table);
      const predicates = parseCondition(condition);
      const parsedOrders = orders.map(parseOrder);
      let result = rowsFor(meta.name).filter((row) => matches(row, predicates));
      if (parsedOrders.length > 0) {
        result = [...result].sort((a, b) => {
          for (const order of parsedOrders) {
            const compared = compareValues(a[order.key], b[order.key]);
            if (compared !== 0) return order.direction === "desc" ? -compared : compared;
          }
          return 0;
        });
      }
      if (limit !== undefined) result = result.slice(0, limit);
      record({
        op: "select",
        table: meta.name,
        predicates: clone(predicates),
        orders: parsedOrders,
        limit: limit ?? null,
        returned: result.length,
      });
      return result.map((row) => project(row, fields));
    });
  }

  function insert(table) {
    let submittedValues;
    let conflictNothing = false;
    let conflictUpdate = null;
    let returningFields;
    const query = {
      values(v) { submittedValues = v; return query; },
      onConflictDoNothing() { conflictNothing = true; return query; },
      onConflictDoUpdate(c) { conflictUpdate = c; return query; },
      returning(f) { returningFields = f; return query; },
    };
    return builder(query, async () => {
      const meta = tableMeta(table);
      const rows = rowsFor(meta.name);
      const changedRows = [];
      for (const raw of Array.isArray(submittedValues) ? submittedValues : [submittedValues]) {
        const row = clone(raw);
        if (conflictUpdate) {
          const targetKey = columnJsKey(conflictUpdate.target);
          const existing = rows.find((candidate) => valuesEqual(candidate[targetKey], row[targetKey]));
          if (existing) {
            Object.assign(existing, clone(conflictUpdate.set));
            changedRows.push(existing);
            continue;
          }
        }
        if (conflictNothing && row.id !== undefined && rows.some((candidate) => candidate.id === row.id)) {
          continue;
        }
        if (meta.byJsKey.has("id") && row.id === undefined) row.id = nextId(rows);
        if (meta.byJsKey.has("createdAt") && row.createdAt === undefined) row.createdAt = new Date();
        if (meta.byJsKey.has("updatedAt") && row.updatedAt === undefined) row.updatedAt = new Date();
        rows.push(row);
        changedRows.push(row);
      }
      record({
        op: "insert",
        table: meta.name,
        values: clone(submittedValues),
        conflict: conflictNothing ? "nothing" : conflictUpdate ? "update" : null,
        changed: changedRows.length,
      });
      return changedRows.map((row) => project(row, returningFields));
    });
  }

  function update(table) {
    let patch;
    let condition;
    let returningFields;
    const query = {
      set(p) { patch = p; return query; },
      where(c) { condition = c; return query; },
      returning(f) { returningFields = f; return query; },
    };
    return builder(query, async () => {
      const meta = tableMeta(table);
      const predicates = parseCondition(condition);
      const matched = rowsFor(meta.name).filter((row) => matches(row, predicates));
      for (const row of matched) Object.assign(row, clone(patch));
      record({
        op: "update",
        table: meta.name,
        patch: clone(patch),
        predicates: clone(predicates),
        changed: matched.length,
      });
      return matched.map((row) => project(row, returningFields));
    });
  }

  function deleteRows(table) {
    let condition;
    const query = {
      where(c) { condition = c; return query; },
    };
    return builder(query, async () => {
      const meta = tableMeta(table);
      const predicates = parseCondition(condition);
      const rows = rowsFor(meta.name);
      const removed = [];
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matches(rows[i], predicates)) removed.unshift(rows.splice(i, 1)[0]);
      }
      record({
        op: "delete",
        table: meta.name,
        predicates: clone(predicates),
        changed: removed.length,
      });
      return removed.map((row) => clone(row));
    });
  }

  async function all(query) {
    const tokens = sqlTokens(query);
    let text = "";
    const params = [];
    for (const token of tokens) {
      if (token.type === "string") {
        text += token.value;
      } else if (token.type === "param" || token.type === "value") {
        text += "?";
        params.push(token.value);
      } else {
        throw new Error("synthetic DB double does not model columns in raw SQL");
      }
    }
    const normalizedSql = text.replace(/\s+/g, " ").trim();
    const tableName = normalizedSql.match(/^INSERT INTO (\w+) \(payload, pulled_at, created_at\)/)?.[1];
    if (!tableName || !normalizedSql.includes("WHERE NOT EXISTS") || params.length !== 4) {
      throw new Error(`synthetic DB double does not model raw SQL: ${normalizedSql}`);
    }
    const [payload, pulledAtMs, createdAtMs, guardMs] = params;
    const rows = rowsFor(tableName);
    const blocked = rows.some((row) => {
      const rowMs = row.pulledAt instanceof Date ? row.pulledAt.getTime() : Number(row.pulledAt);
      let jsonValid = true;
      try { JSON.parse(row.payload); } catch { jsonValid = false; }
      return rowMs >= guardMs && jsonValid;
    });
    if (blocked) {
      record({ op: "raw_insert", table: tableName, sql: normalizedSql, params: clone(params), changed: 0 });
      return [];
    }
    const row = {
      id: nextId(rows),
      payload,
      pulledAt: new Date(pulledAtMs),
      createdAt: new Date(createdAtMs),
    };
    rows.push(row);
    record({ op: "raw_insert", table: tableName, sql: normalizedSql, params: clone(params), changed: 1 });
    return [{ id: row.id }];
  }

  async function batch(statements) {
    record({ op: "batch", table: null, count: statements.length });
    const out = [];
    for (const statement of statements) out.push(await statement.execute());
    return out;
  }

  const writeOps = new Set(["insert", "update", "delete", "raw_insert"]);
  return {
    select,
    insert,
    update,
    delete: deleteRows,
    all,
    batch,
    operations,
    rows: (name) => clone(rowsFor(name)),
    writes: () => operations.filter((entry) => writeOps.has(entry.op)),
    writesFor: (name) => operations.filter((entry) => writeOps.has(entry.op) && entry.table === name),
    opsFor: (name) => operations.filter((entry) => entry.table === name),
  };
}

function makeCtx(db, options = {}) {
  const calls = { spawn: [], invalidations: 0, privileged: [] };
  const viewer = Object.hasOwn(options, "viewer") ? options.viewer : { isOwner: true };
  const ctx = {
    slug: "space-3",
    viewer,
    db: () => db,
    invalidateQueries: () => { calls.invalidations += 1; },
    agent: {
      spawnTask: async (prompt, spawnOptions) => {
        calls.spawn.push({ prompt, options: clone(spawnOptions) });
        return options.spawnResult ?? { ok: true, taskId: "synthetic-task" };
      },
    },
    executePrivileged: async (...args) => {
      calls.privileged.push(args);
      throw new Error("synthetic privileged double was not configured");
    },
  };
  return { ctx, calls };
}
const guest = { isOwner: false };
const writeShape = (db) => db.writes().map((entry) => `${entry.op}:${entry.table}`);

// ---------- explicitly synthetic fixtures ----------
function financeState(overrides = {}) {
  return {
    id: 1,
    payload: null,
    previousLiveNetWorth: null,
    status: "idle",
    taskId: null,
    message: null,
    generation: null,
    claimedGeneration: null,
    startedAt: null,
    updatedAt: D("2099-01-01T00:00:00Z"),
    ...overrides,
  };
}
function tradingDataset(overrides = {}) {
  return {
    generated_at: "2099-01-02T00:00:00Z",
    current_total: 1234,
    journal: [{ id: "synthetic-j1" }],
    closed_trades: [{ id: "synthetic-c1" }],
    positions: [{ id: "synthetic-p1" }, { id: "synthetic-p2" }],
    ...overrides,
  };
}
function tradingRow(dataset) {
  return {
    id: 1,
    payload: JSON.stringify(dataset),
    updatedAt: D("2099-01-02T00:00:00Z"),
  };
}
function netWorthRequest(total = 750) {
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: "2099-01-03T00:00:00Z",
    accounts: [
      { id: "synthetic-asset", balance: 1000, kind: "asset", coverage: "plaid", asOf: "2099-01-02" },
      { id: "synthetic-liability", balance: 250, kind: "liability", coverage: "snapshot", asOf: "2099-01-01" },
      { id: "synthetic-missing", balance: null, kind: "asset", coverage: "missing", asOf: null },
    ],
    total,
  };
}
function incomeRequest({ mismatch = false } = {}) {
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: "2099-01-04T00:00:00Z",
    coverageStart: "2099-01-01",
    throughDate: "2099-01-03",
    fullCoverageStart: "2099-01-01",
    mode: "full",
    transactions: [
      { id: "synthetic-income-1", date: "2099-01-01", amount: -100, status: "posted", kind: "income", category: "SYNTHETIC_PAY", account: "synthetic-account" },
      { id: "synthetic-refund-1", date: "2099-01-02", amount: -25, status: "posted", kind: "refund", account: "synthetic-account" },
      { id: "synthetic-transfer-1", date: "2099-01-02", amount: -999, status: "posted", kind: "transfer", account: "synthetic-account" },
      { id: "synthetic-income-2", date: "2099-01-03", amount: -40, status: "pending", kind: "income", category: "SYNTHETIC_PAY", account: "synthetic-account" },
    ],
    days: [
      { date: "2099-01-01", total: mismatch ? 101 : 100, pending: 0, sources: [{ key: "SYNTHETIC_PAY", amount: 100 }], incomeCount: 1, pendingCount: 0, partial: false },
      { date: "2099-01-02", total: 25, pending: 0, sources: [{ key: "REFUND", amount: 25 }], incomeCount: 1, pendingCount: 0, partial: false },
      { date: "2099-01-03", total: 0, pending: 40, sources: [], incomeCount: 0, pendingCount: 1, partial: false },
    ],
  };
}
function investRequest(pnl = 100) {
  return {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: "2099-01-03T00:00:00Z",
    days: [
      { date: "2099-01-01", valueChange: 120, netFlow: 20, pnl },
      { date: "2099-01-02", valueChange: -30, netFlow: 10, pnl: -40 },
    ],
  };
}

// Reusable probes for production assertions and mutation controls.
// Each probe calls the real handler object it is given by name.
async function probeForeignIngest(A) {
  const initial = financeState({
    status: "running",
    taskId: "synthetic-task",
    message: "synthetic running",
    generation: "synthetic-current",
    startedAt: D("2099-01-01T00:00:00Z"),
    updatedAt: D("2099-01-01T00:00:00Z"),
  });
  const db = makeDb({ finance_state: [initial] });
  const { ctx, calls } = makeCtx(db);
  const result = await A.ingestFinanceData.handler(ctx, {
    success: false,
    error: "synthetic foreign failure",
    generation: "synthetic-foreign",
  });
  return {
    initial,
    db,
    calls,
    result,
    state: db.rows("finance_state")[0],
    observations: db.rows("refresh_observations"),
  };
}
function foreignIngestGuardHolds(x) {
  return same(x.result, { access: "granted", ok: false, savedMonths: 0, issue: null })
    && same(x.state, x.initial)
    && x.db.writesFor("finance_state").length === 0
    && same(x.observations.map((row) => row.event), ["callback_received", "callback_ignored"])
    && same(x.observations.map((row) => row.detail), [null, "generation_gate"])
    && x.calls.invalidations === 0;
}

async function probeNetWorthMismatch(A) {
  const db = makeDb();
  const { ctx, calls } = makeCtx(db);
  const result = await A.ingestArchNetWorth.handler(ctx, netWorthRequest(751));
  return { db, calls, result };
}
function netWorthMismatchGuardHolds(x) {
  return same(x.result, {
    access: "granted",
    ok: false,
    issue: "total_mismatch",
    rows: 3,
    included: 2,
    missing: 1,
    totalMatches: false,
    readBackVerified: false,
  }) && x.db.operations.length === 0 && x.db.rows("arch_net_worth").length === 0;
}

async function probeInvestMismatch(A) {
  const db = makeDb();
  const { ctx, calls } = makeCtx(db);
  const result = await A.ingestArchDailyInvest.handler(ctx, investRequest(101));
  return { db, calls, result };
}
function investMismatchGuardHolds(x) {
  return same(x.result, {
    access: "granted",
    ok: false,
    issue: "pnl_mismatch",
    days: 0,
    readBackVerified: false,
  }) && x.db.operations.length === 0 && x.db.rows("arch_daily_invest").length === 0;
}

async function probeAppendJournal(A) {
  const initial = tradingDataset();
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db);
  const result = await A.appendTradingJournal.handler(ctx, {
    rows: [{ id: "synthetic-j2" }, { id: "synthetic-j3" }],
  });
  return {
    initial,
    db,
    calls,
    result,
    stored: JSON.parse(db.rows("trading_state")[0].payload),
    attempts: db.rows("trading_ingest_attempts"),
  };
}
function appendJournalHolds(x) {
  return same(x.result, {
    access: "granted",
    ok: true,
    journal_count: 3,
    generated_at: "2099-01-02T00:00:00Z",
  })
    && same(x.stored.journal.map((row) => row.id), ["synthetic-j1", "synthetic-j2", "synthetic-j3"])
    && x.attempts.length === 1
    && x.attempts[0].source === "direct"
    && x.attempts[0].stage === "applied"
    && x.attempts[0].journalCount === 3
    && x.attempts[0].closedCount === 1
    && x.attempts[0].positionsCount === 2
    && same(writeShape(x.db), [
      "delete:trading_state",
      "insert:trading_state",
      "insert:trading_ingest_attempts",
    ])
    && x.calls.invalidations === 1;
}

async function probeBlockedTradingUrl(A) {
  const initial = tradingDataset({ generated_at: "2099-01-01T00:00:00Z", current_total: 111 });
  const fetched = tradingDataset({
    generated_at: "2099-03-01T00:00:00Z",
    current_total: 9876,
    journal: [{ id: "synthetic-fetched" }],
  });
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db);
  setFetch(async () => new Response(JSON.stringify(fetched), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  const result = await A.ingestTradingDataFromUrl.handler(ctx, {
    url: "https://127.0.0.1/synthetic.json",
  });
  return {
    initial,
    fetched,
    db,
    calls,
    result,
    fetchCalls: [...fetchCalls],
    stored: JSON.parse(db.rows("trading_state")[0].payload),
    attempts: db.rows("trading_ingest_attempts"),
  };
}
function blockedTradingUrlGuardHolds(x) {
  return x.result.access === "granted"
    && x.result.ok === false
    && x.result.issue === "blocked_host"
    && x.result.http_status === null
    && x.fetchCalls.length === 0
    && same(x.stored, x.initial)
    && x.db.writesFor("trading_state").length === 0
    && x.attempts.length === 1
    && x.attempts[0].stage === "gate"
    && x.attempts[0].issue === "blocked_host"
    && x.attempts[0].host === "127.0.0.1"
    && x.calls.invalidations === 0;
}

// ---------- refreshFinanceData ----------
{
  setFetch();
  const db = makeDb();
  const { ctx, calls } = makeCtx(db, {
    spawnResult: { ok: true, taskId: "synthetic-task-1" },
  });
  const result = await Actions.refreshFinanceData.handler(ctx, {});
  const state = db.rows("finance_state")[0];
  const observations = db.rows("refresh_observations");
  check("refreshFinanceData success: started result",
    same(result, { ok: true, status: "started", message: "更新已开始" }));
  check("refreshFinanceData success: one fake spawn bound to the stored generation",
    calls.spawn.length === 1
    && typeof state.generation === "string"
    && state.generation.length > 0
    && calls.spawn[0].options.expectsAction === "ingestFinanceData"
    && calls.spawn[0].options.dedupeKey === `weekly-firance-finance-refresh-${state.generation}`
    && calls.spawn[0].prompt.includes(state.generation));
  check("refreshFinanceData success: running state carries fake task and no claim",
    state.status === "running" && state.taskId === "synthetic-task-1"
    && state.claimedGeneration === null && state.payload === null);
  check("refreshFinanceData success: exact recording-double write sequence",
    same(writeShape(db), [
      "insert:finance_state",
      "insert:refresh_observations",
      "update:finance_state",
      "insert:refresh_observations",
    ]));
  check("refreshFinanceData success: start and attach observations only",
    same(observations.map((row) => [row.event, row.outcome]), [
      ["refresh_started", "claimed"],
      ["spawn_attached", "task_attached"],
    ]) && observations.every((row) => row.generation === state.generation));
  check("refreshFinanceData success: one invalidation, zero privileged/fetch calls",
    calls.invalidations === 1 && calls.privileged.length === 0 && fetchCalls.length === 0);
}
{
  const now = new Date();
  const initial = financeState({
    status: "running",
    taskId: "synthetic-task",
    generation: "synthetic-current",
    startedAt: now,
    updatedAt: now,
  });
  const db = makeDb({ finance_state: [initial] });
  const { ctx, calls } = makeCtx(db);
  const result = await Actions.refreshFinanceData.handler(ctx, {});
  check("refreshFinanceData guard: fresh running state is already_running",
    same(result, { ok: true, status: "already_running", message: "更新正在进行中" }));
  check("refreshFinanceData guard: no advance, zero writes/spawn/invalidation",
    same(db.rows("finance_state")[0], initial) && db.writes().length === 0
    && calls.spawn.length === 0 && calls.invalidations === 0 && db.operations.length === 1);
}
{
  const db = makeDb();
  const { ctx, calls } = makeCtx(db, { viewer: guest });
  const result = await Actions.refreshFinanceData.handler(ctx, {});
  check("refreshFinanceData guard: guest forbidden before DB or spawn",
    result.ok === false && result.status === "forbidden"
    && db.operations.length === 0 && calls.spawn.length === 0);
}

// ---------- ingestFinanceData ----------
{
  const db = makeDb({
    finance_state: [financeState({
      status: "running",
      taskId: "synthetic-task",
      message: "synthetic running",
      generation: "synthetic-current",
      startedAt: D("2099-01-01T00:00:00Z"),
      updatedAt: D("2099-01-01T00:00:00Z"),
    })],
  });
  const { ctx, calls } = makeCtx(db);
  const result = await Actions.ingestFinanceData.handler(ctx, {
    success: true,
    generation: "synthetic-current",
    asOf: "2099-04-01T00:00:00Z",
    months: [{
      key: "2099-03-31",
      entries: [
        { financeSource: "synthetic_bank", type: "account", number: 1000, balanceDate: "2099-03-31" },
        { financeSource: "synthetic_broker", type: "investment", number: 500, balanceDate: "2099-03-31" },
        { financeSource: "synthetic_job", type: "income", number: 900 },
        { financeSource: "synthetic_rent", type: "fixed_spend", number: 200 },
      ],
    }],
    plaidAccounts: [],
    holdings: [],
    plaidTransactions: [],
    transactionCoverage: null,
  });
  const state = db.rows("finance_state")[0];
  const payload = JSON.parse(state.payload);
  const observations = db.rows("refresh_observations");
  check("ingestFinanceData success: one synthetic month saved",
    same(result, { access: "granted", ok: true, savedMonths: 1, issue: null }));
  check("ingestFinanceData success: claim-bound settle leaves idle current generation",
    state.status === "idle" && state.message === "更新完成" && state.taskId === null
    && state.generation === "synthetic-current" && state.claimedGeneration === null);
  check("ingestFinanceData success: payload recomputed from synthetic entries",
    payload.asOf === "2099-04-01T00:00:00Z" && payload.sourceMonth === "2099-03-31"
    && payload.months.length === 1 && payload.live.netWorth === 1500
    && payload.live.deposits === 1000 && payload.live.investment === 500
    && payload.cashFlowForecast.startBalance === 1000);
  check("ingestFinanceData success: arrival/claim/settle/result write sequence",
    same(writeShape(db), [
      "insert:refresh_observations",
      "update:finance_state",
      "update:finance_state",
      "insert:refresh_observations",
    ]));
  check("ingestFinanceData success: observations carry codes and saved-month count only",
    same(observations.map((row) => [row.event, row.outcome, row.detail]), [
      ["callback_received", "success_flag", null],
      ["callback_applied_success", "success_flag", "saved_months:1"],
    ]) && calls.invalidations === 1);
}
{
  const x = await probeForeignIngest(Actions);
  check("ingestFinanceData guard: foreign generation recorded but state does not advance",
    foreignIngestGuardHolds(x));
}
{
  const db = makeDb({ finance_state: [financeState({ status: "running", generation: "synthetic-current" })] });
  const { ctx } = makeCtx(db, { viewer: guest });
  const result = await Actions.ingestFinanceData.handler(ctx, {
    success: false,
    error: "synthetic guest failure",
    generation: "synthetic-current",
  });
  check("ingestFinanceData guard: guest forbidden with zero DB operations",
    same(result, { access: "forbidden", ok: false, savedMonths: 0, issue: null })
    && db.operations.length === 0);
}

// ---------- getRefreshObservations ----------
{
  const db = makeDb({
    finance_state: [financeState({
      status: "running",
      taskId: "synthetic-task-id",
      generation: "synthetic-gen-2",
      startedAt: D("2099-01-02T00:00:00Z"),
      updatedAt: D("2099-01-02T00:01:00Z"),
    })],
    refresh_observations: [
      { id: 1, generation: "synthetic-gen-1", event: "refresh_started", outcome: "claimed", detail: null, createdAt: D("2099-01-01T00:00:00Z") },
      { id: 2, generation: "synthetic-gen-1", event: "callback_applied_success", outcome: "success_flag", detail: "saved_months:1", createdAt: D("2099-01-01T00:01:00Z") },
      { id: 3, generation: "synthetic-gen-2", event: "refresh_started", outcome: "claimed", detail: null, createdAt: D("2099-01-02T00:00:00Z") },
      { id: 4, generation: "synthetic-gen-2", event: "spawn_attached", outcome: "task_attached", detail: null, createdAt: D("2099-01-02T00:00:01Z") },
      { id: 5, generation: "synthetic-gen-1", event: "callback_ignored", outcome: "failure_flag", detail: "generation_gate", createdAt: D("2099-01-02T00:00:02Z") },
      { id: 6, generation: null, event: "callback_received", outcome: "failure_flag", detail: null, createdAt: D("2099-01-02T00:00:03Z") },
    ],
  });
  const { ctx } = makeCtx(db);
  const result = await Actions.getRefreshObservations.handler(ctx, {});
  check("getRefreshObservations success: owner state summary and current attempt",
    result.access === "owner" && result.currentAttempt === 2
    && same(result.state, {
      status: "running",
      startedAt: "2099-01-02T00:00:00.000Z",
      updatedAt: "2099-01-02T00:01:00.000Z",
      hasTaskId: true,
      hasGeneration: true,
      attempt: 2,
    }));
  check("getRefreshObservations success: newest-first stream with attempt attribution",
    same(result.observations.map((row) => row.event), [
      "callback_received",
      "callback_ignored",
      "spawn_attached",
      "refresh_started",
      "callback_applied_success",
      "refresh_started",
    ])
    && same(result.observations.map((row) => row.relation), [
      "unknown", "history", "current", "current", "history", "history",
    ])
    && same(result.observations.map((row) => row.attempt), [null, 1, 2, 2, 1, 1]));
  check("getRefreshObservations success: history/unknown events do not pollute current diagnosis",
    result.diagnosis.code === "awaiting_callback" && result.diagnosis.attempt === 2);
  check("getRefreshObservations success: raw generation/task ids never leave handler; zero writes",
    !JSON.stringify(result).includes("synthetic-gen-")
    && !JSON.stringify(result).includes("synthetic-task-id")
    && db.writes().length === 0 && db.operations.length === 4);
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.getRefreshObservations.handler(ctx, {});
  check("getRefreshObservations honest empty: idle, no attempt, no invented stream",
    result.access === "owner" && result.state.status === "idle"
    && result.currentAttempt === null && result.observations.length === 0
    && result.diagnosis.code === "no_attempt" && db.writes().length === 0);
}
{
  const db = makeDb({ finance_state: [financeState({ generation: "synthetic-current" })] });
  const { ctx } = makeCtx(db, { viewer: guest });
  const result = await Actions.getRefreshObservations.handler(ctx, {});
  check("getRefreshObservations guard: guest_denied before any DB read",
    same(result, {
      access: "guest_denied",
      state: null,
      currentAttempt: null,
      observations: [],
      diagnosis: null,
    }) && db.operations.length === 0);
}

// ---------- ingestArchNetWorth ----------
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.ingestArchNetWorth.handler(ctx, netWorthRequest());
  const stored = db.rows("arch_net_worth")[0];
  const payload = JSON.parse(stored.payload);
  const raw = db.writes()[0];
  check("ingestArchNetWorth success: counts and read-back verification",
    same(result, {
      access: "granted",
      ok: true,
      issue: null,
      rows: 3,
      included: 2,
      missing: 1,
      totalMatches: true,
      readBackVerified: true,
    }));
  check("ingestArchNetWorth success: server signs liability and derives coverage/ranges",
    payload.total === 750 && payload.partial === true
    && same(payload.missing, ["synthetic-missing"])
    && payload.rows[1].signed === -250
    && payload.amountIncluded === 2 && payload.amountTotal === 3
    && payload.validDateCount === 2 && payload.dateTotal === 3
    && same(payload.plaidRange, { oldest: "2099-01-02", newest: "2099-01-02" })
    && same(payload.snapshotRange, { oldest: "2099-01-01", newest: "2099-01-01" }));
  check("ingestArchNetWorth success: one conditional raw insert between precheck and read-back",
    same(db.operations.map((entry) => entry.op), ["select", "raw_insert", "select"])
    && raw.table === "arch_net_worth" && raw.sql.includes("WHERE NOT EXISTS")
    && raw.params[1] === Date.parse("2099-01-03T00:00:00Z")
    && raw.changed === 1 && stored.id === 1);
}
{
  const x = await probeNetWorthMismatch(Actions);
  check("ingestArchNetWorth guard: total mismatch rejected with zero DB operations",
    netWorthMismatchGuardHolds(x));
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db, { viewer: guest });
  const result = await Actions.ingestArchNetWorth.handler(ctx, netWorthRequest());
  check("ingestArchNetWorth guard: identified guest forbidden with zero DB operations",
    result.access === "forbidden" && result.issue === "forbidden" && db.operations.length === 0);
}

// ---------- ingestArchDailyIncome ----------
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.ingestArchDailyIncome.handler(ctx, incomeRequest());
  const payload = JSON.parse(db.rows("arch_daily_income")[0].payload);
  check("ingestArchDailyIncome success: full window published and read back",
    same(result, {
      access: "granted",
      ok: true,
      issue: null,
      days: 3,
      coverageStart: "2099-01-01",
      throughDate: "2099-01-03",
      totalMatches: true,
      readBackVerified: true,
      chunksReceived: 0,
      chunksExpected: 0,
      newThroughDate: null,
      daysMerged: 0,
    }));
  check("ingestArchDailyIncome success: recompute counts income/refund/pending and excludes transfer",
    same(payload.totals, { total: 125, pending: 40 })
    && same(payload.counts, {
      transactions: 4,
      conflicts: 0,
      unclassified: 0,
      excludedTransfer: 1,
      excludedLoanPrincipal: 0,
    })
    && same(payload.days, incomeRequest().days)
    && payload.fullCoverageStart === "2099-01-01");
  check("ingestArchDailyIncome success: one conditional raw insert and exact read-back select",
    same(db.operations.map((entry) => entry.op), ["select", "raw_insert", "select"])
    && db.writes().length === 1 && db.writes()[0].table === "arch_daily_income"
    && db.writes()[0].changed === 1);
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.ingestArchDailyIncome.handler(ctx, incomeRequest({ mismatch: true }));
  check("ingestArchDailyIncome guard: submitted day mismatch rejected before DB",
    result.access === "granted" && result.ok === false && result.issue === "daily_mismatch"
    && result.days === 0 && result.totalMatches === false
    && db.operations.length === 0 && db.rows("arch_daily_income").length === 0);
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db, { viewer: guest });
  const result = await Actions.ingestArchDailyIncome.handler(ctx, incomeRequest());
  check("ingestArchDailyIncome guard: identified guest forbidden with zero DB operations",
    result.access === "forbidden" && result.issue === "forbidden" && db.operations.length === 0);
}

// ---------- ingestArchDailyInvest ----------
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.ingestArchDailyInvest.handler(ctx, investRequest());
  const payload = JSON.parse(db.rows("arch_daily_invest")[0].payload);
  check("ingestArchDailyInvest success: identity-valid series published and read back",
    same(result, { access: "granted", ok: true, issue: null, days: 2, readBackVerified: true }));
  check("ingestArchDailyInvest success: stored days are the synthetic identity-valid rows",
    same(payload.days, investRequest().days)
    && payload.kind === "daily-invest"
    && payload.days.every((day) => day.pnl === day.valueChange - day.netFlow));
  check("ingestArchDailyInvest success: one conditional raw insert between precheck and read-back",
    same(db.operations.map((entry) => entry.op), ["select", "raw_insert", "select"])
    && db.writes().length === 1 && db.writes()[0].table === "arch_daily_invest");
}
{
  const x = await probeInvestMismatch(Actions);
  check("ingestArchDailyInvest guard: pnl identity mismatch rejected with zero DB operations",
    investMismatchGuardHolds(x));
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.ingestArchDailyInvest.handler(ctx, {
    arch: "F-ARCH-001",
    version: 1,
    pulledAt: "2099-01-03T00:00:00Z",
    days: [{ date: "2026-10-23", valueChange: 10, netFlow: 0, pnl: 10 }],
  });
  check("ingestArchDailyInvest guard: pre-daily-era day rejected, never split or stored",
    result.ok === false && result.issue === "before_daily_era" && db.operations.length === 0);
}

// ---------- saveTradingData ----------
{
  const initial = tradingDataset({ generated_at: "2099-01-01T00:00:00Z", current_total: 111 });
  const next = tradingDataset({
    generated_at: "2099-02-01T00:00:00Z",
    current_total: 4321,
    journal: [{ id: "synthetic-j1" }, { id: "synthetic-j2" }],
    closed_trades: [{ id: "synthetic-c1" }],
    positions: [{ id: "synthetic-p1" }, { id: "synthetic-p2" }, { id: "synthetic-p3" }],
  });
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db);
  const result = await Actions.saveTradingData.handler(ctx, { dataset: next });
  const attempt = db.rows("trading_ingest_attempts")[0];
  check("saveTradingData success: wholesale synthetic dataset replaces prior row",
    same(result, { access: "granted", ok: true, generated_at: "2099-02-01T00:00:00Z" })
    && same(JSON.parse(db.rows("trading_state")[0].payload), next));
  check("saveTradingData success: batch delete/insert plus direct applied attempt",
    same(db.operations.map((entry) => entry.op), ["batch", "delete", "insert", "insert"])
    && same(writeShape(db), [
      "delete:trading_state",
      "insert:trading_state",
      "insert:trading_ingest_attempts",
    ])
    && calls.invalidations === 1);
  check("saveTradingData success: attempt records counts/generated_at, not amounts or payload",
    attempt.source === "direct" && attempt.stage === "applied" && attempt.issue === null
    && attempt.journalCount === 2 && attempt.closedCount === 1 && attempt.positionsCount === 3
    && attempt.datasetGeneratedAt === "2099-02-01T00:00:00Z"
    && !JSON.stringify(attempt).includes("4321"));
}
{
  const initial = tradingDataset();
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db, { viewer: guest });
  const result = await Actions.saveTradingData.handler(ctx, {
    dataset: tradingDataset({ generated_at: "2099-02-01T00:00:00Z" }),
  });
  check("saveTradingData guard: guest forbidden, existing dataset unchanged, zero operations",
    same(result, { access: "forbidden", ok: false, generated_at: null })
    && same(JSON.parse(db.rows("trading_state")[0].payload), initial)
    && db.operations.length === 0 && calls.invalidations === 0);
}

// ---------- appendTradingJournal ----------
{
  const x = await probeAppendJournal(Actions);
  check("appendTradingJournal success: existing tail preserved in order with applied attempt",
    appendJournalHolds(x));
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.appendTradingJournal.handler(ctx, {
    rows: [{ id: "synthetic-only" }],
  });
  const stored = JSON.parse(db.rows("trading_state")[0].payload);
  check("appendTradingJournal honest empty: creates empty dataset, then appends one row",
    result.access === "granted" && result.ok === true && result.journal_count === 1
    && typeof result.generated_at === "string"
    && stored.current_total === 0 && same(stored.journal, [{ id: "synthetic-only" }])
    && stored.closed_trades.length === 0 && stored.positions.length === 0);
}
{
  const initial = tradingDataset();
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db, { viewer: guest });
  const result = await Actions.appendTradingJournal.handler(ctx, {
    rows: [{ id: "synthetic-guest" }],
  });
  check("appendTradingJournal guard: guest forbidden before read/write, dataset unchanged",
    same(result, { access: "forbidden", ok: false, journal_count: 0, generated_at: null })
    && same(JSON.parse(db.rows("trading_state")[0].payload), initial)
    && db.operations.length === 0 && calls.invalidations === 0);
}

// ---------- getTradingSummary ----------
{
  const dataset = tradingDataset({
    generated_at: "2099-02-01T00:00:00Z",
    current_total: 4321,
    journal: [{ id: "synthetic-j1" }, { id: "synthetic-j2" }],
    closed_trades: [{ id: "synthetic-c1" }, { id: "synthetic-c2" }, { id: "synthetic-c3" }],
    positions: [{ id: "synthetic-p1" }],
  });
  const db = makeDb({ trading_state: [tradingRow(dataset)] });
  const { ctx } = makeCtx(db);
  const result = await Actions.getTradingSummary.handler(ctx, {});
  check("getTradingSummary success: generated_at/current total/counts from stored synthetic row",
    same(result, {
      access: "granted",
      generated_at: "2099-02-01T00:00:00Z",
      current_total: 4321,
      journal_count: 2,
      closed_count: 3,
      positions_count: 1,
    }) && db.operations.length === 1 && db.writes().length === 0);
}
{
  const db = makeDb();
  const { ctx } = makeCtx(db);
  const result = await Actions.getTradingSummary.handler(ctx, {});
  check("getTradingSummary honest empty: granted nulls and zero counts",
    same(result, {
      access: "granted",
      generated_at: null,
      current_total: null,
      journal_count: 0,
      closed_count: 0,
      positions_count: 0,
    }) && db.writes().length === 0);
}
{
  const db = makeDb({ trading_state: [tradingRow(tradingDataset())] });
  const { ctx } = makeCtx(db, { viewer: guest });
  const result = await Actions.getTradingSummary.handler(ctx, {});
  check("getTradingSummary guard: guest forbidden is distinct from empty and reads nothing",
    same(result, {
      access: "forbidden",
      generated_at: null,
      current_total: null,
      journal_count: 0,
      closed_count: 0,
      positions_count: 0,
    }) && db.operations.length === 0);
}

// ---------- ingestTradingDataFromUrl ----------
{
  const initial = tradingDataset({ generated_at: "2099-01-01T00:00:00Z", current_total: 111 });
  const fetched = tradingDataset({
    generated_at: "2099-03-01T00:00:00Z",
    current_total: 9876,
    journal: [{ id: "synthetic-j1" }, { id: "synthetic-j2" }],
    closed_trades: [{ id: "synthetic-c1" }, { id: "synthetic-c2" }, { id: "synthetic-c3" }],
    positions: [{ id: "synthetic-p1" }],
  });
  const body = JSON.stringify(fetched);
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db);
  setFetch(async () => new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  const result = await Actions.ingestTradingDataFromUrl.handler(ctx, {
    url: "https://files.example.invalid/synthetic/board.json",
  });
  const attempt = db.rows("trading_ingest_attempts")[0];
  check("ingestTradingDataFromUrl success: fake Response dataset applied with counts/status",
    same(result, {
      access: "granted",
      ok: true,
      journal_count: 2,
      closed_count: 3,
      positions_count: 1,
      current_total: 9876,
      generated_at: "2099-03-01T00:00:00Z",
      issue: null,
      http_status: 200,
    }) && same(JSON.parse(db.rows("trading_state")[0].payload), fetched));
  check("ingestTradingDataFromUrl success: exactly one fake fetch, manual redirect, JSON accept, abort signal",
    fetchCalls.length === 1
    && fetchCalls[0].url === "https://files.example.invalid/synthetic/board.json"
    && fetchCalls[0].options.redirect === "manual"
    && fetchCalls[0].options.headers.accept === "application/json"
    && fetchCalls[0].options.signal instanceof AbortSignal);
  check("ingestTradingDataFromUrl success: dataset write plus host/count/byte attempt diagnostics",
    same(writeShape(db), [
      "delete:trading_state",
      "insert:trading_state",
      "insert:trading_ingest_attempts",
    ])
    && attempt.source === "url" && attempt.stage === "applied"
    && attempt.host === "files.example.invalid" && attempt.finalHost === "files.example.invalid"
    && attempt.redirectCount === 0 && attempt.httpStatus === 200
    && attempt.bytes === new TextEncoder().encode(body).length
    && attempt.journalCount === 2 && attempt.closedCount === 3 && attempt.positionsCount === 1
    && calls.invalidations === 1);
}
{
  const x = await probeBlockedTradingUrl(Actions);
  check("ingestTradingDataFromUrl guard: loopback blocked before fetch, dataset does not advance",
    blockedTradingUrlGuardHolds(x));
}
{
  const initial = tradingDataset();
  const db = makeDb({ trading_state: [tradingRow(initial)] });
  const { ctx, calls } = makeCtx(db, { viewer: guest });
  setFetch();
  const result = await Actions.ingestTradingDataFromUrl.handler(ctx, {
    url: "https://files.example.invalid/synthetic/board.json",
  });
  check("ingestTradingDataFromUrl guard: guest forbidden with zero fetch/DB operations",
    result.access === "forbidden" && result.ok === false && result.issue === "forbidden"
    && fetchCalls.length === 0 && db.operations.length === 0
    && same(JSON.parse(db.rows("trading_state")[0].payload), initial)
    && calls.invalidations === 0);
}

// ---------- isolated-copy mutation controls (must flip red) ----------
async function withMutatedActions(label, anchor, replacement, fn) {
  const dir = mkdtempSync(join(tmpdir(), `space3-audit12-${label}-`));
  try {
    cpSync(join(APP_DIR, "server/src"), join(dir, "server/src"), { recursive: true });
    cpSync(join(APP_DIR, "server/.generated"), join(dir, "server/.generated"), { recursive: true });
    cpSync(join(APP_DIR, "server/tsconfig.json"), join(dir, "server/tsconfig.json"));
    cpSync(join(APP_DIR, "tsconfig.base.json"), join(dir, "tsconfig.base.json"));
    cpSync(join(APP_DIR, "package.json"), join(dir, "package.json"));
    symlinkSync(join(APP_DIR, "node_modules"), join(dir, "node_modules"), "dir");
    const path = join(dir, "server/src/actions.ts");
    const source = readFileSync(path, "utf8");
    const occurrences = source.split(anchor).length - 1;
    if (occurrences !== 1) {
      throw new Error(`mutation ${label} anchor occurrences=${occurrences}`);
    }
    const mutated = source.replace(anchor, replacement);
    if (mutated === source) throw new Error(`mutation ${label} did not change its isolated copy`);
    writeFileSync(path, mutated);
    const mod = await import(pathToFileURL(path).href);
    return await fn(mod.Actions);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const x = await withMutatedActions(
    "generation-gate",
    'return input.incomingGeneration === input.storedGeneration ? "pass" : "ignore";',
    'return "pass";',
    (A) => probeForeignIngest(A),
  );
  check("mutation M1 generation gate always passes: production foreign-ingest assertion flips red",
    !foreignIngestGuardHolds(x)
    && x.state.status === "error"
    && x.db.writesFor("finance_state").length === 2
    && x.observations.at(-1).event === "callback_applied_failure");
}
{
  const x = await withMutatedActions(
    "net-worth-tolerance",
    "if (Math.abs(total - args.total) > 0.01) {",
    "if (Math.abs(total - args.total) > 1000000) {",
    (A) => probeNetWorthMismatch(A),
  );
  check("mutation M2 net-worth mismatch tolerance widened: production rejection assertion flips red",
    !netWorthMismatchGuardHolds(x)
    && x.result.ok === true
    && x.db.rows("arch_net_worth").length === 1);
}
{
  const x = await withMutatedActions(
    "invest-identity",
    "if (Math.abs(day.pnl - (day.valueChange - day.netFlow)) > 0.01) {",
    "if (Math.abs(day.pnl - (day.valueChange - day.netFlow)) > 1000000) {",
    (A) => probeInvestMismatch(A),
  );
  check("mutation M3 daily-invest identity tolerance widened: production rejection assertion flips red",
    !investMismatchGuardHolds(x)
    && x.result.ok === true
    && x.db.rows("arch_daily_invest").length === 1);
}
{
  const x = await withMutatedActions(
    "journal-tail",
    "const nextJournal = [...existingJournal, ...args.rows];",
    "const nextJournal = [...args.rows];",
    (A) => probeAppendJournal(A),
  );
  check("mutation M4 journal append drops existing tail: production append assertion flips red",
    !appendJournalHolds(x)
    && x.result.journal_count === 2
    && same(x.stored.journal.map((row) => row.id), ["synthetic-j2", "synthetic-j3"]));
}
{
  const x = await withMutatedActions(
    "blocked-host",
    'if (host === "" || tradingHostLiteralBlocked(host)) {',
    "if (false) {",
    (A) => probeBlockedTradingUrl(A),
  );
  check("mutation M5 literal blocked-host gate removed: production loopback assertion flips red",
    !blockedTradingUrlGuardHolds(x)
    && x.fetchCalls.length === 1
    && x.result.ok === true
    && same(x.stored, x.fetched));
}

console.log(
  "LIMITATIONS: synthetic recording doubles only; does not prove real SQLite WHERE/CAS, "
  + "transaction atomicity, zod transport-layer validation, or real agent/network backends.",
);
console.log("EVIDENCE: implementer self-check only, not PM acceptance.");
console.log(`validate-audit12-finance-handlers: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
