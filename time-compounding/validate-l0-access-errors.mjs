#!/usr/bin/env bun
// validate-l0-access-errors.mjs — muse_life L0.3 + L0.5 slice for 时间复利.
//
// Runs the REAL handlers in server/src/actions.ts against in-memory libsql
// databases built from the actual migrations, with SYNTHETIC data only:
//   * exact action inventory + descriptions;
//   * owner / signed-in non-owner / unauthenticated matrix for every action;
//   * unauthorized calls return fixed typed forbidden states, touch no DB,
//     spawn, fetch, or invalidation surface, and leave every row unchanged;
//   * synthetic personal-detail / local-path / raw-JSON sentinels never
//     appear in forbidden or fixed-failure responses;
//   * DB doubles and a real SQLite trigger throwing sentinel text collapse
//     to fixed typed unavailable states at the handler boundary;
//   * source scan for logs and raw-error rendering;
//   * three executed source mutants (guard removed, exception echoed, DB
//     touched before guard), each required to flip the corresponding check.
//
// Coverage boundary: this calls handlers directly. SDK request-schema
// validation before a handler and the runtime's own logs are outside this
// app's code and are not claimed here.
//
// Usage: bun validate-l0-access-errors.mjs

import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as schema from "./server/src/schema.ts";
import { Actions } from "./server/src/actions.ts";

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else {
    failed++;
    failures.push(name);
  }
}
function same(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected));
}

const here = dirname(fileURLToPath(import.meta.url));
const PERSONAL = "SYNTHETIC_TIME_DETAIL_2026-01-01_12345";
const LOCAL_PATH = "/home/example/private/time-ledger.db";
const RAW_JSON = '{"upstream":"SYNTHETIC_RAW_JSON","minutes":12345}';
const SENTINELS = [PERSONAL, LOCAL_PATH, RAW_JSON];
const SENTINEL_TEXT = SENTINELS.join(" | ");
const T0 = Date.UTC(2026, 9, 19, 16, 0, 0);
const T1 = Date.UTC(2026, 9, 19, 16, 30, 0);

const forbiddenDashboard = {
  forbidden: true,
  error: "forbidden",
  nowMs: 0,
  currentWeekStartMs: 0,
  priorities: [],
  // L2.4 additive field; exact-shape lock kept, forbidden/unavailable stay zero-data.
  prioritiesUnreadable: false,
  detail: null,
  weeks: [],
  cumulativeCoverageMinutes: 0,
  weeksWithRecords: 0,
};
const unavailableDashboard = {
  ...forbiddenDashboard,
  forbidden: false,
  error: "unavailable",
};
const forbiddenMutation = { ok: false, error: "forbidden", entry: null };
const unavailableMutation = { ok: false, error: "unavailable", entry: null };

async function makeWorld() {
  const client = createClient({ url: ":memory:" });
  const migDir = join(here, "drizzle");
  for (const file of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
    const text = readFileSync(join(migDir, file), "utf8");
    for (const stmt of text.split("--> statement-breakpoint")) {
      if (stmt.trim()) await client.executeMultiple(stmt.trim());
    }
  }
  return { client, db: drizzle(client, { schema }) };
}

async function snapshot(client) {
  const out = {};
  for (const table of ["time_entries", "request_ledger", "settings"]) {
    const result = await client.execute(`SELECT * FROM ${table} ORDER BY rowid`);
    out[table] = result.rows.map((row) => ({ ...row }));
  }
  return JSON.stringify(out, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

function makeCtx(db, { viewer, dbImpl, invalidateImpl } = {}) {
  const counts = { db: 0, spawn: 0, fetch: 0, invalidate: 0 };
  const ctx = {
    viewer,
    slug: "space-14",
    db() {
      counts.db++;
      return dbImpl ? dbImpl() : db;
    },
    invalidateQueries() {
      counts.invalidate++;
      if (invalidateImpl) invalidateImpl();
    },
    agent: {
      async spawnTask() {
        counts.spawn++;
        throw new Error(SENTINEL_TEXT);
      },
    },
    async fetch() {
      counts.fetch++;
      throw new Error(SENTINEL_TEXT);
    },
  };
  return { ctx, counts };
}

async function callWithFetchGuard(counts, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    counts.fetch++;
    throw new Error(SENTINEL_TEXT);
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function noSentinels(value) {
  const text = JSON.stringify(value);
  return SENTINELS.every((sentinel) => !text.includes(sentinel));
}
function zeroEffects(counts) {
  return counts.db === 0 && counts.spawn === 0 && counts.fetch === 0 && counts.invalidate === 0;
}

// ---------------------------------------------------------- inventory
const EXPECTED_ACTIONS = [
  "addEntry",
  "deleteEntry",
  "getDashboard",
  "setPriorities",
  "updateEntry",
];
same("action inventory is exactly the five audited actions", Object.keys(Actions).sort(), EXPECTED_ACTIONS);
for (const name of EXPECTED_ACTIONS) {
  check(`${name} has an agent description`, typeof Actions[name].description === "string" && Actions[name].description.length > 0);
}

// ---------------------------------------------------------- three identities
{
  const { client, db } = await makeWorld();
  const ownerViewer = { isOwner: true };
  const owner = () => makeCtx(db, { viewer: ownerViewer }).ctx;

  const added = await Actions.addEntry.handler(owner(), {
    requestId: "l0-owner-add-0001",
    category: "学习",
    startMs: T0,
    endMs: T1,
    note: SENTINEL_TEXT,
  });
  check("owner addEntry succeeds", added.ok === true && added.entry?.id > 0);
  const entryId = added.entry.id;

  const dashboard = await Actions.getDashboard.handler(owner(), { weekStartMs: T0 });
  check(
    "owner getDashboard succeeds with the synthetic row",
    dashboard.forbidden === false && dashboard.error === null && dashboard.detail?.entries.length === 1,
  );

  const updated = await Actions.updateEntry.handler(owner(), {
    requestId: "l0-owner-update-01",
    entryId,
    category: "创造",
    startMs: T0,
    endMs: T1,
    note: SENTINEL_TEXT,
    baseVersion: added.entry.version,
  });
  check("owner updateEntry succeeds", updated.ok === true && updated.entry?.category === "创造");

  const priorities = await Actions.setPriorities.handler(owner(), {
    priorities: ["学习", "创造"],
  });
  same("owner setPriorities succeeds", priorities, { ok: true, error: null });

  const unauthorizedCases = [
    {
      name: "getDashboard",
      args: { weekStartMs: 1234567890123 },
      expected: forbiddenDashboard,
    },
    {
      name: "addEntry",
      args: {
        requestId: `unauth-${PERSONAL}`,
        category: "学习",
        startMs: T0,
        endMs: T1,
        note: SENTINEL_TEXT,
      },
      expected: forbiddenMutation,
    },
    {
      name: "updateEntry",
      args: {
        requestId: `unauth-update-${PERSONAL}`,
        entryId,
        category: "工作",
        startMs: T0,
        endMs: T1,
        note: SENTINEL_TEXT,
        baseVersion: updated.entry.version,
      },
      expected: forbiddenMutation,
    },
    {
      name: "deleteEntry",
      args: { requestId: `unauth-delete-${PERSONAL}`, entryId },
      expected: forbiddenMutation,
    },
    {
      name: "setPriorities",
      // Direct-handler probe: even a sentinel-bearing caller field that the
      // SDK schema would reject must not be echoed by the guard.
      args: { priorities: ["学习", PERSONAL] },
      expected: { ok: false, error: "forbidden" },
    },
  ];

  for (const identity of [
    { label: "signed-in non-owner", viewer: { isOwner: false } },
    { label: "unauthenticated", viewer: undefined },
  ]) {
    for (const testCase of unauthorizedCases) {
      const before = await snapshot(client);
      const { ctx, counts } = makeCtx(db, { viewer: identity.viewer });
      const result = await callWithFetchGuard(counts, () =>
        Actions[testCase.name].handler(ctx, testCase.args),
      );
      same(`${identity.label} ${testCase.name} fixed typed forbidden`, result, testCase.expected);
      check(`${identity.label} ${testCase.name} zero DB/spawn/fetch/invalidate`, zeroEffects(counts));
      check(`${identity.label} ${testCase.name} response has no sentinels`, noSentinels(result));
      check(`${identity.label} ${testCase.name} rows byte-unchanged`, (await snapshot(client)) === before);
    }
  }

  // Existing restrictions above owner remain: delegated agent callers may
  // not use any manual mutation, and the guard still precedes the DB.
  for (const testCase of unauthorizedCases.slice(1)) {
    const before = await snapshot(client);
    const { ctx, counts } = makeCtx(db, {
      viewer: { isOwner: true, delegate: "agent" },
    });
    const result = await callWithFetchGuard(counts, () =>
      Actions[testCase.name].handler(ctx, testCase.args),
    );
    same(`agent delegate ${testCase.name} remains forbidden`, result, testCase.expected);
    check(`agent delegate ${testCase.name} zero effects`, zeroEffects(counts));
    check(`agent delegate ${testCase.name} rows unchanged`, (await snapshot(client)) === before);
  }

  const deleted = await Actions.deleteEntry.handler(owner(), {
    requestId: "l0-owner-delete-01",
    entryId,
  });
  same("owner deleteEntry succeeds after unauthorized matrix", deleted, {
    ok: true,
    error: null,
    entry: null,
  });
}

// ---------------------------------------------------------- fixed failures
{
  const { db } = await makeWorld();
  const cases = [
    { name: "getDashboard", args: { weekStartMs: T0 }, expected: unavailableDashboard },
    {
      name: "addEntry",
      args: { requestId: "l0-error-add-0001", category: "学习", startMs: T0, endMs: T1, note: SENTINEL_TEXT },
      expected: unavailableMutation,
    },
    {
      name: "updateEntry",
      args: {
        requestId: "l0-error-update-1",
        entryId: 1,
        category: "学习",
        startMs: T0,
        endMs: T1,
        note: SENTINEL_TEXT,
        baseVersion: "rev-1",
      },
      expected: unavailableMutation,
    },
    {
      name: "deleteEntry",
      args: { requestId: "l0-error-delete-1", entryId: 1 },
      expected: unavailableMutation,
    },
    {
      name: "setPriorities",
      args: { priorities: ["学习"] },
      expected: { ok: false, error: "unavailable" },
    },
  ];
  for (const testCase of cases) {
    const { ctx, counts } = makeCtx(db, {
      viewer: { isOwner: true },
      dbImpl() {
        throw new Error(SENTINEL_TEXT);
      },
    });
    const result = await callWithFetchGuard(counts, () =>
      Actions[testCase.name].handler(ctx, testCase.args),
    );
    same(`${testCase.name} sentinel DB double -> fixed unavailable`, result, testCase.expected);
    check(`${testCase.name} unavailable response has no sentinels`, noSentinels(result));
    check(
      `${testCase.name} failure has no spawn/fetch/invalidate`,
      counts.spawn === 0 && counts.fetch === 0 && counts.invalidate === 0,
    );
  }
}
{
  // A real SQLite exception whose message carries every sentinel.
  const { client, db } = await makeWorld();
  await client.execute(
    `CREATE TRIGGER l0_sentinel BEFORE INSERT ON request_ledger BEGIN SELECT RAISE(ABORT, '${SENTINEL_TEXT.replaceAll("'", "''")}'); END;`,
  );
  const { ctx } = makeCtx(db, { viewer: { isOwner: true } });
  const result = await Actions.addEntry.handler(ctx, {
    requestId: "l0-trigger-add-001",
    category: "学习",
    startMs: T0,
    endMs: T1,
    note: SENTINEL_TEXT,
  });
  same("real sentinel SQLite trigger -> fixed unavailable", result, unavailableMutation);
  check("trigger failure response has no sentinels", noSentinels(result));
  const rows = await client.execute("SELECT COUNT(*) AS c FROM time_entries");
  check("trigger failure still rolls the entry back", Number(rows.rows[0].c) === 0);
}
{
  // Non-DB upstream/runtime surface: invalidation throws sentinel text.
  const { db } = await makeWorld();
  const { ctx } = makeCtx(db, {
    viewer: { isOwner: true },
    invalidateImpl() {
      throw new Error(SENTINEL_TEXT);
    },
  });
  const result = await Actions.setPriorities.handler(ctx, { priorities: ["学习"] });
  same("sentinel invalidation failure -> fixed unavailable", result, {
    ok: false,
    error: "unavailable",
  });
  check("invalidation failure response has no sentinels", noSentinels(result));
}

// ---------------------------------------------------------- source scan
const actionsSource = readFileSync(join(here, "server/src/actions.ts"), "utf8");
const schemaSource = readFileSync(join(here, "server/src/schema.ts"), "utf8");
const appSource = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const mainSource = readFileSync(join(here, "client/src/main.tsx"), "utf8");
const allSource = [actionsSource, schemaSource, appSource, mainSource].join("\n");
check("source has no console/logger/stdout/stderr logging", !/console\.|logger\.|process\.(stdout|stderr)/.test(allSource));
check("source never reads an error .message", !/\.message\b/.test(allSource));
check("source never stringifies a caught error", !/(String|JSON\.stringify)\((err|error|e)\)/.test(allSource));
check("server never rethrows a bound upstream error", !/throw err\b|catch \(/.test(actionsSource));
check("all five handlers use the fixed-failure boundary", (actionsSource.match(/return withFixedFailure\(/g) ?? []).length === 5);
check("dashboard guard is strict owner equality", actionsSource.includes("ctx.viewer?.isOwner === true"));
check("four client mutations have fixed onError copy", (appSource.match(/onError: \(\) =>/g) ?? []).length === 4);
check("client maps unavailable to fixed copy", appSource.includes('unavailable: "账本暂时不可用'));
check("client does not render mutation/query raw errors", !/(dashboard|Mutation)\.error\?*\.(message|toString)/.test(appSource));
check("note input takes schema-derived limits", appSource.includes("{...FIELDS.addEntry.note}") && !appSource.includes("maxLength={500}"));

// ---------------------------------------------------------- executed mutants
const mutantRoot = mkdtempSync(join(here, ".validate-l0-"));
try {
  async function loadMutant(name, transform) {
    const dir = join(mutantRoot, name, "server", "src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "schema.ts"), schemaSource);
    const mutated = transform(actionsSource);
    check(`mutant ${name} actually changes source`, mutated !== actionsSource);
    writeFileSync(join(dir, "actions.ts"), mutated);
    return import(`${pathToFileURL(join(dir, "actions.ts")).href}?mutant=${name}`);
  }

  function mutateAddGuard(source, replacement) {
    const actionAt = source.indexOf("  addEntry: defineAction({");
    const guard = '        if (!canMutate(ctx)) return { ok: false, error: "forbidden", entry: null };';
    const guardAt = source.indexOf(guard, actionAt);
    if (actionAt < 0 || guardAt < 0) throw new Error("addEntry guard not found");
    return source.slice(0, guardAt) + replacement + source.slice(guardAt + guard.length);
  }

  // Mutant 1: remove addEntry's guard. A non-owner write must flip from
  // fixed forbidden/zero DB to a successful DB-backed write.
  {
    const mutant = await loadMutant("guard-removed", (source) =>
      mutateAddGuard(source, "        // mutant: guard removed"),
    );
    const { db } = await makeWorld();
    const { ctx, counts } = makeCtx(db, { viewer: { isOwner: false } });
    const result = await mutant.Actions.addEntry.handler(ctx, {
      requestId: "mutant-guard-add-1",
      category: "学习",
      startMs: T0,
      endMs: T1,
      note: "SYNTHETIC",
    });
    check("mutant guard-removed flips non-owner add to success", result.ok === true && counts.db > 0);
  }

  // Mutant 2: echo the caught exception. Sentinel text must flip from
  // absent to present in the response.
  {
    const mutant = await loadMutant("exception-echoed", (source) =>
      source.replace(
        "  } catch {\n    return fallback;\n  }",
        "  } catch (error) {\n    return { ...fallback, error: String(error) };\n  }",
      ),
    );
    const { db } = await makeWorld();
    const { ctx } = makeCtx(db, {
      viewer: { isOwner: true },
      dbImpl() {
        throw new Error(SENTINEL_TEXT);
      },
    });
    const result = await mutant.Actions.addEntry.handler(ctx, {
      requestId: "mutant-error-add-1",
      category: "学习",
      startMs: T0,
      endMs: T1,
      note: "SYNTHETIC",
    });
    check("mutant exception-echoed flips sentinel absence", !noSentinels(result));
  }

  // Mutant 3: touch the DB before the guard. The response stays forbidden,
  // but the zero-DB check must flip.
  {
    const mutant = await loadMutant("guard-after-db", (source) =>
      mutateAddGuard(
        source,
        '        ctx.db();\n        if (!canMutate(ctx)) return { ok: false, error: "forbidden", entry: null };',
      ),
    );
    const { db } = await makeWorld();
    const { ctx, counts } = makeCtx(db, { viewer: { isOwner: false } });
    const result = await mutant.Actions.addEntry.handler(ctx, {
      requestId: "mutant-order-add-1",
      category: "学习",
      startMs: T0,
      endMs: T1,
      note: "SYNTHETIC",
    });
    check(
      "mutant guard-after-db flips zero-DB check",
      result.error === "forbidden" && counts.db === 1,
    );
  }
} finally {
  rmSync(mutantRoot, { recursive: true, force: true });
}

console.log(`validate-l0-access-errors: ${passed}/${passed + failed} passed, ${failed} failed`);
console.log("mutants executed: 3/3 (guard-removed, exception-echoed, guard-after-db)");
if (failures.length > 0) {
  for (const failure of failures) console.log(`  FAIL: ${failure}`);
  process.exit(1);
}
console.log("ALL CHECKS PASSED");
