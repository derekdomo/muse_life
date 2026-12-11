// AUDIT-12 direct production-handler evidence for the 18 health-dashboard
// actions that previously lacked an explicitly named handler call outside
// validate-l0-access-logs.mjs.
//
// Run from the artifact root: bun validate-audit12-health-handlers.mjs
//
// Safety boundary: every fixture below is invented synthetic state in a
// fresh in-memory SQLite database built from this artifact's migrations.
// The ctx database is a recording proxy over that in-memory database; the
// agent spawn/status boundary and global fetch are replaced before any
// handler runs. This file never opens app.db, reads personal/health data,
// or triggers a real sync, refresh, ingest, network request, or deletion.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { drizzle } from "drizzle-orm/bun-sqlite";

const { Actions } = await import(
  process.env.AUDIT12_ACTIONS_PATH ?? "./server/src/actions.ts"
);

let passed = 0;
let failures = 0;
function check(name, ok, detail = undefined) {
  if (ok) passed++;
  else failures++;
  const suffix = !ok && detail !== undefined ? ` :: ${JSON.stringify(detail)}` : "";
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${suffix}`);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}
const same = (actual, expected) =>
  JSON.stringify(canonical(actual)) === JSON.stringify(canonical(expected));

const FIXED_MS = Date.UTC(2099, 0, 1, 12, 0, 0);
const owner = {
  source: "local",
  authenticated: true,
  spaceSlug: "space-4",
  userId: "synthetic-audit12-owner",
  ownerUserId: "synthetic-audit12-owner",
  isOwner: true,
};
const nonOwner = {
  ...owner,
  userId: "synthetic-audit12-non-owner",
  isOwner: false,
};

let fetchCalls = 0;
let spawnCalls = 0;
globalThis.fetch = async () => {
  fetchCalls++;
  throw new Error("synthetic validator forbids network access");
};

const TRACKED_DB_METHODS = new Set([
  "select", "insert", "update", "delete", "batch", "run", "all", "get",
]);

function harness(options = {}) {
  const sqlite = new Database(":memory:");
  const migrationDir = new URL("./drizzle/", import.meta.url);
  for (const file of readdirSync(migrationDir).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = readFileSync(new URL(file, migrationDir), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }

  const calls = {
    db: 0,
    select: 0,
    insert: 0,
    update: 0,
    delete: 0,
    batch: 0,
    run: 0,
    all: 0,
    get: 0,
    spawn: [],
    status: [],
    invalidate: [],
  };
  const failMethods = new Set(options.failMethods ?? []);
  const orm = drizzle(sqlite);
  const recordingDb = new Proxy(orm, {
    get(target, property) {
      // The production runtime exposes db.batch, while Drizzle's
      // bun-sqlite driver does not. The in-memory double supplies that
      // boundary as one SQLite transaction over the real Drizzle query
      // objects the handler built, preserving atomicity, statement
      // order, SQLite changes(), and the runtime's rowsAffected shape.
      if (property === "batch") {
        return async (statements) => {
          calls.batch++;
          if (failMethods.has("batch")) throw new Error("synthetic batch failure");
          sqlite.exec("BEGIN IMMEDIATE");
          try {
            const results = statements.map((statement) => {
              const result = statement.run();
              return { ...result, rowsAffected: result.changes };
            });
            sqlite.exec("COMMIT");
            return results;
          } catch (error) {
            sqlite.exec("ROLLBACK");
            throw error;
          }
        };
      }
      const value = Reflect.get(target, property, target);
      if (typeof property === "string" && TRACKED_DB_METHODS.has(property) && typeof value === "function") {
        return (...args) => {
          calls[property]++;
          if (failMethods.has(property)) {
            throw new Error(`synthetic ${property} failure`);
          }
          return value.apply(target, args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const statusDouble = options.status ?? (async () => ({
    status: "unknown",
    returnContractStatus: "pending",
  }));
  const base = {
    slug: "space-4",
    invocationId: "synthetic-audit12",
    spaceDir: "/synthetic-audit12",
    viewer: owner,
    db: () => {
      calls.db++;
      if (options.dbThrows) throw new Error("synthetic database boundary failure");
      return recordingDb;
    },
    blobs: {},
    inference: {},
    tool: {},
    emit() {},
    agent: {
      spawnTask: async (...args) => {
        spawnCalls++;
        calls.spawn.push(args);
        return { ok: false };
      },
      status: async (taskId) => {
        calls.status.push(taskId);
        return statusDouble(taskId);
      },
    },
    invalidateQueries: (keys) => {
      calls.invalidate.push(structuredClone(keys));
    },
  };

  return {
    sqlite,
    calls,
    ctx: base,
    as: (viewer) => ({ ...base, viewer }),
    resetCalls() {
      for (const key of ["db", "select", "insert", "update", "delete", "batch", "run", "all", "get"]) {
        calls[key] = 0;
      }
      calls.spawn.length = 0;
      calls.status.length = 0;
      calls.invalidate.length = 0;
    },
  };
}

const writeCalls = (h) => h.calls.insert + h.calls.update + h.calls.delete + h.calls.batch + h.calls.run;
const noBoundaryCalls = (h) =>
  h.calls.db === 0 && h.calls.spawn.length === 0 && h.calls.status.length === 0 && h.calls.invalidate.length === 0;
const all = (h, sql, ...params) => h.sqlite.query(sql).all(...params);
const one = (h, sql, ...params) => h.sqlite.query(sql).get(...params) ?? null;
const count = (h, table) => one(h, `SELECT COUNT(*) AS n FROM ${table}`).n;
const tableState = (h, table, orderBy = "rowid") => all(h, `SELECT * FROM ${table} ORDER BY ${orderBy}`);

function seedGame(h, overrides = {}) {
  const row = {
    totalXp: 0,
    settledThroughDate: null,
    gold: 0,
    goldInitialized: 1,
    attrsJson: JSON.stringify({ strength: 0, endurance: 0, spirit: 0, stamina: 0 }),
    attrPointsEarned: 0,
    equipmentJson: JSON.stringify({
      owned: [],
      equipped: { weapon: null, armor: null, accessory: null },
    }),
    revision: 4,
    goldLedgerSum: 0,
    ...overrides,
  };
  h.sqlite.query(`
    INSERT INTO game_state (
      id, total_xp, settled_through_date, gold, gold_initialized, attrs_json,
      attr_points_earned, equipment_json, revision, gold_ledger_sum,
      gold_adoption_boundary, created_at, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `).run(
    row.totalXp, row.settledThroughDate, row.gold, row.goldInitialized,
    row.attrsJson, row.attrPointsEarned, row.equipmentJson, row.revision,
    row.goldLedgerSum, FIXED_MS, FIXED_MS,
  );
  return row;
}

function seedLedger(h, {
  localDate = "2099-01-01",
  category = "steps",
  detail = "",
  xp = 0,
  gold = 0,
  sourceDate = localDate,
} = {}) {
  h.sqlite.query(`
    INSERT INTO game_settlements (
      local_date, category, detail, xp, gold, rule_version, source_date,
      source_updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, 2, ?, NULL, ?)
  `).run(localDate, category, detail, xp, gold, sourceDate, FIXED_MS);
}

function seedReward(h, { id = 1, name = "Synthetic reward", price = 125, revision = 1 } = {}) {
  h.sqlite.query(`
    INSERT INTO game_rewards (id, name, price, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, name, price, revision, FIXED_MS, FIXED_MS);
}

function seedReceipt(h, overrides = {}) {
  const row = {
    requestId: "synthetic-receipt-1",
    rewardId: 1,
    rewardName: "Synthetic reward",
    rewardPrice: 25,
    rewardRevision: 1,
    balanceVersion: 3,
    goldSpent: 25,
    balanceAfter: 500,
    localDate: "2099-01-02",
    completionProof: -25,
    ...overrides,
  };
  h.sqlite.query(`
    INSERT INTO game_reward_redemptions (
      request_id, reward_id, reward_name, reward_price, reward_revision,
      balance_version, gold_spent, balance_after, local_date, created_at,
      completion_proof
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.requestId, row.rewardId, row.rewardName, row.rewardPrice,
    row.rewardRevision, row.balanceVersion, row.goldSpent, row.balanceAfter,
    row.localDate, FIXED_MS, row.completionProof,
  );
  return row;
}

function seedRewardWorld(h) {
  seedGame(h, { gold: 500, revision: 4, goldLedgerSum: -25 });
  seedLedger(h, {
    localDate: "2099-01-02",
    category: "reward_redeem",
    detail: "1",
    xp: 0,
    gold: -25,
  });
  seedReward(h, { id: 1, name: "Synthetic reward", price: 25, revision: 1 });
  seedReceipt(h);
  h.sqlite.query(`
    INSERT INTO game_reward_goal (id, reward_id, created_at, updated_at)
    VALUES (1, 1, ?, ?)
  `).run(FIXED_MS, FIXED_MS);
}

// ---------------------------------------------------------------------------
// getGameState
// ---------------------------------------------------------------------------
{
  const h = harness();
  seedGame(h, {
    totalXp: 250,
    settledThroughDate: "2099-01-01",
    gold: 500,
    attrsJson: JSON.stringify({ strength: 2, endurance: 1, spirit: 0, stamina: 0 }),
    attrPointsEarned: 6,
    equipmentJson: JSON.stringify({
      owned: ["iron_sword"],
      equipped: { weapon: "iron_sword", armor: null, accessory: null },
    }),
  });
  seedLedger(h, { xp: 250, gold: 0 });
  h.resetCalls();
  const result = await Actions.getGameState.handler(h.ctx, {});
  const iron = result.equipment.find((item) => item.id === "iron_sword");
  const strengthBonus = result.domainBonuses.find((item) => item.domain === "strength");
  check(
    "getGameState synthetic success: missing sources settle stored ledger/profile exactly, one profile update, no spawn",
    result.forbidden === false && result.ok === true && result.healthState === "missing"
      && result.totalXp === 250 && result.level === 3 && result.xpIntoLevel === 50
      && result.xpToNextLevel === 50 && result.settledThroughDate === "2099-01-01"
      && result.gold === 500 && result.unspentPoints === 3 && result.attrPointsEarned === 6
      && same(result.attributes, { strength: 2, endurance: 1, spirit: 0, stamina: 0 })
      && iron?.owned === true && iron?.equipped === true
      && same(strengthBonus, { domain: "strength", attrPct: 4, equipPct: 10 })
      && result.dailyTasks.every((task) => task.state === "missing")
      && result.quest.state === "missing" && result.settlements.length === 1
      && one(h, "SELECT revision FROM game_state WHERE id = 1").revision === 5
      && h.calls.update === 1 && h.calls.insert === 0 && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.getGameState.handler(h.as(nonOwner), {});
  check(
    "getGameState non-owner guard: forbidden empty game and zero db/agent/invalidate calls",
    forbidden.forbidden === true && forbidden.ok === false && forbidden.totalXp === 0
      && forbidden.gold === 0 && forbidden.settlements.length === 0 && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  h.sqlite.query(`
    INSERT INTO health_snapshot (id, payload, source_updated_at, created_at, updated_at)
    VALUES (1, '{synthetic-corrupt', ?, ?, ?)
  `).run(FIXED_MS, FIXED_MS, FIXED_MS);
  seedGame(h, {
    gold: 123,
    revision: 2,
    attrsJson: "{synthetic-corrupt",
    equipmentJson: "synthetic-not-json",
  });
  const result = await Actions.getGameState.handler(h.ctx, {});
  check(
    "getGameState corrupt-state path: corrupt health is named, corrupt profile JSON falls back to empty attrs/equipment without losing gold",
    result.ok === true && result.healthState === "corrupt" && result.gold === 123
      && same(result.attributes, { strength: 0, endurance: 0, spirit: 0, stamina: 0 })
      && result.equipment.every((item) => !item.owned && !item.equipped)
      && h.calls.spawn.length === 0,
    result,
  );
}
{
  const h = harness({ dbThrows: true });
  const result = await Actions.getGameState.handler(h.ctx, {});
  check(
    "getGameState failure isolation: synthetic db boundary failure returns ok=false empty state instead of throwing",
    result.forbidden === false && result.ok === false && result.healthState === "missing"
      && result.gold === 0 && h.calls.db === 1 && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// allocateAttribute / buyEquipment / equipItem / unequipItem
// ---------------------------------------------------------------------------
{
  const h = harness();
  seedGame(h, {
    attrsJson: JSON.stringify({ strength: 1, endurance: 0, spirit: 0, stamina: 0 }),
    attrPointsEarned: 5,
  });
  const result = await Actions.allocateAttribute.handler(h.ctx, { attribute: "endurance", count: 2 });
  let row = one(h, "SELECT attrs_json, revision FROM game_state WHERE id = 1");
  check(
    "allocateAttribute synthetic success: two points move once, revision advances once, game invalidated",
    result.ok === true && result.forbidden === false && result.message.includes("剩余 2 点")
      && same(JSON.parse(row.attrs_json), { strength: 1, endurance: 2, spirit: 0, stamina: 0 })
      && row.revision === 5 && h.calls.update === 1 && same(h.calls.invalidate, [["game"]]),
    { result, row, calls: h.calls },
  );

  const before = tableState(h, "game_state");
  h.resetCalls();
  const rejected = await Actions.allocateAttribute.handler(h.ctx, { attribute: "spirit", count: 3 });
  check(
    "allocateAttribute insufficient-points guard: typed rejection, zero writes, no revision advance",
    rejected.ok === false && rejected.message === "未分配点数不足" && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before) && h.calls.invalidate.length === 0,
    { rejected, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.allocateAttribute.handler(h.as(nonOwner), { attribute: "spirit", count: 1 });
  check(
    "allocateAttribute non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedGame(h, { gold: 400 });
  const result = await Actions.buyEquipment.handler(h.ctx, { itemId: "leather_armor" });
  let row = one(h, "SELECT gold, equipment_json, revision FROM game_state WHERE id = 1");
  check(
    "buyEquipment synthetic success: 250 gold deducted and ownership stored in one update",
    result.ok === true && row.gold === 150 && row.revision === 5
      && same(JSON.parse(row.equipment_json).owned, ["leather_armor"])
      && h.calls.update === 1 && same(h.calls.invalidate, [["game"]]),
    { result, row, calls: h.calls },
  );

  const before = tableState(h, "game_state");
  h.resetCalls();
  const duplicate = await Actions.buyEquipment.handler(h.ctx, { itemId: "leather_armor" });
  check(
    "buyEquipment already-owned guard: no second charge and zero writes",
    duplicate.ok === false && duplicate.message.includes("已经拥有") && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { duplicate, calls: h.calls },
  );

  h.resetCalls();
  const insufficient = await Actions.buyEquipment.handler(h.ctx, { itemId: "iron_sword" });
  check(
    "buyEquipment insufficient-gold guard: balance/ownership unchanged and zero writes",
    insufficient.ok === false && insufficient.message === "金币不足，未购买" && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { insufficient, calls: h.calls },
  );

  h.resetCalls();
  const taskOnly = await Actions.buyEquipment.handler(h.ctx, { itemId: "dawn_charm" });
  check(
    "buyEquipment task-only guard: rejected before database access",
    taskOnly.ok === false && taskOnly.message.includes("不能购买") && noBoundaryCalls(h),
    { taskOnly, calls: h.calls },
  );

  h.resetCalls();
  const unknown = await Actions.buyEquipment.handler(h.ctx, { itemId: "synthetic-unknown-item" });
  check(
    "buyEquipment unknown-item guard: rejected before database access",
    unknown.ok === false && unknown.message === "没有这件装备" && noBoundaryCalls(h),
    { unknown, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.buyEquipment.handler(h.as(nonOwner), { itemId: "iron_sword" });
  check(
    "buyEquipment non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedGame(h, {
    equipmentJson: JSON.stringify({
      owned: ["iron_sword", "swift_blade"],
      equipped: { weapon: "iron_sword", armor: null, accessory: null },
    }),
  });
  const result = await Actions.equipItem.handler(h.ctx, { itemId: "swift_blade" });
  let row = one(h, "SELECT equipment_json, revision FROM game_state WHERE id = 1");
  check(
    "equipItem synthetic success: owned item replaces the one weapon slot in one update",
    result.ok === true && JSON.parse(row.equipment_json).equipped.weapon === "swift_blade"
      && row.revision === 5 && h.calls.update === 1 && same(h.calls.invalidate, [["game"]]),
    { result, row, calls: h.calls },
  );

  const before = tableState(h, "game_state");
  h.resetCalls();
  const unowned = await Actions.equipItem.handler(h.ctx, { itemId: "oak_staff" });
  check(
    "equipItem unowned guard: typed rejection, zero writes, slot unchanged",
    unowned.ok === false && unowned.message.includes("尚未拥有") && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { unowned, calls: h.calls },
  );

  h.resetCalls();
  const unknown = await Actions.equipItem.handler(h.ctx, { itemId: "synthetic-unknown-item" });
  check(
    "equipItem unknown-item guard: rejected before database access",
    unknown.ok === false && unknown.message === "没有这件装备" && noBoundaryCalls(h),
    { unknown, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.equipItem.handler(h.as(nonOwner), { itemId: "swift_blade" });
  check(
    "equipItem non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedGame(h, {
    equipmentJson: JSON.stringify({
      owned: ["iron_sword"],
      equipped: { weapon: "iron_sword", armor: null, accessory: null },
    }),
  });
  const result = await Actions.unequipItem.handler(h.ctx, { slot: "weapon" });
  let row = one(h, "SELECT equipment_json, revision FROM game_state WHERE id = 1");
  check(
    "unequipItem synthetic success: slot cleared, ownership retained, one update",
    result.ok === true && JSON.parse(row.equipment_json).equipped.weapon === null
      && same(JSON.parse(row.equipment_json).owned, ["iron_sword"])
      && row.revision === 5 && h.calls.update === 1 && same(h.calls.invalidate, [["game"]]),
    { result, row, calls: h.calls },
  );

  const before = tableState(h, "game_state");
  h.resetCalls();
  const empty = await Actions.unequipItem.handler(h.ctx, { slot: "weapon" });
  check(
    "unequipItem empty-slot guard: typed rejection, zero writes, no revision advance",
    empty.ok === false && empty.message.includes("本来就是空的") && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { empty, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.unequipItem.handler(h.as(nonOwner), { slot: "weapon" });
  check(
    "unequipItem non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// getRewards / getRewardsSnapshot / saveReward / setRewardGoal
// ---------------------------------------------------------------------------
{
  const h = harness();
  seedRewardWorld(h);
  const result = await Actions.getRewards.handler(h.ctx, {});
  check(
    "getRewards synthetic success: settlement advances profile once and returns reconciled balance, reward, goal, verified receipt",
    result.forbidden === false && result.ok === true && result.balance === 500
      && result.balanceVersion === 5 && result.healthState === "missing"
      && result.goalRewardId === 1 && result.rewards.length === 1
      && result.receipts.length === 1 && result.receipts[0].verification === "verified"
      && h.calls.update === 1 && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.getRewards.handler(h.as(nonOwner), {});
  check(
    "getRewards non-owner guard: forbidden empty response and zero boundary calls",
    forbidden.forbidden === true && forbidden.ok === false && forbidden.rewards.length === 0
      && forbidden.receipts.length === 0 && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness({ failMethods: ["update"] });
  seedRewardWorld(h);
  const before = tableState(h, "game_state");
  const result = await Actions.getRewards.handler(h.ctx, {});
  check(
    "getRewards settlement-failure path: ok=false, stored balance/list/receipt/goal remain readable and profile does not advance",
    result.forbidden === false && result.ok === false && result.balance === 500
      && result.balanceVersion === 4 && result.rewards.length === 1
      && result.receipts.length === 1 && result.goalRewardId === 1
      && h.calls.update === 1 && same(tableState(h, "game_state"), before)
      && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );
}
{
  const h = harness();
  seedRewardWorld(h);
  const before = {
    game: tableState(h, "game_state"),
    ledger: tableState(h, "game_settlements"),
    rewards: tableState(h, "game_rewards"),
    receipts: tableState(h, "game_reward_redemptions"),
    goal: tableState(h, "game_reward_goal"),
  };
  const result = await Actions.getRewardsSnapshot.handler(h.ctx, {});
  check(
    "getRewardsSnapshot reconciled success: readOnly verified stored state with zero write/spawn/invalidate calls",
    result.forbidden === false && result.ok === true && result.readOnly === true
      && result.reconciled === true && result.balance === 500 && result.balanceVersion === 4
      && result.goalRewardId === 1 && writeCalls(h) === 0 && h.calls.spawn.length === 0
      && h.calls.invalidate.length === 0
      && same(before, {
        game: tableState(h, "game_state"),
        ledger: tableState(h, "game_settlements"),
        rewards: tableState(h, "game_rewards"),
        receipts: tableState(h, "game_reward_redemptions"),
        goal: tableState(h, "game_reward_goal"),
      }),
    { result, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.getRewardsSnapshot.handler(h.as(nonOwner), {});
  check(
    "getRewardsSnapshot non-owner guard: forbidden readOnly empty response and zero boundary calls",
    forbidden.forbidden === true && forbidden.readOnly === true && forbidden.reconciled === false
      && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedRewardWorld(h);
  seedLedger(h, { localDate: "2099-01-03", category: "steps", xp: 10, gold: 25 });
  const before = tableState(h, "game_state");
  const result = await Actions.getRewardsSnapshot.handler(h.ctx, {});
  check(
    "getRewardsSnapshot unreconciled path: ok=false/reconciled=false, stored values exposed without settlement or writes",
    result.ok === false && result.reconciled === false && result.balance === 500
      && result.balanceVersion === 4 && result.rewards.length === 1 && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { result, calls: h.calls },
  );
}
{
  const h = harness();
  const created = await Actions.saveReward.handler(h.ctx, {
    id: null,
    name: "  Synthetic reward  ",
    price: 125,
  });
  check(
    "saveReward create success: name trimmed, revision 1, one insert, rewards invalidated",
    created.ok === true && same(created.reward, { id: 1, name: "Synthetic reward", price: 125, revision: 1 })
      && h.calls.insert === 1 && same(h.calls.invalidate, [["rewards"]]),
    { created, calls: h.calls },
  );

  h.resetCalls();
  const edited = await Actions.saveReward.handler(h.ctx, {
    id: 1,
    name: "Synthetic reward v2",
    price: 150,
  });
  check(
    "saveReward edit success: price/name replaced and revision advances exactly once",
    edited.ok === true && same(edited.reward, { id: 1, name: "Synthetic reward v2", price: 150, revision: 2 })
      && h.calls.update === 1 && same(h.calls.invalidate, [["rewards"]]),
    { edited, calls: h.calls },
  );

  const before = tableState(h, "game_rewards");
  h.resetCalls();
  const blank = await Actions.saveReward.handler(h.ctx, { id: null, name: "   ", price: 10 });
  check(
    "saveReward blank-name guard: rejected before database access",
    blank.ok === false && blank.reward === null && noBoundaryCalls(h)
      && same(tableState(h, "game_rewards"), before),
    { blank, calls: h.calls },
  );

  h.resetCalls();
  const missing = await Actions.saveReward.handler(h.ctx, { id: 999, name: "Synthetic missing", price: 10 });
  check(
    "saveReward missing-row guard: conditional update changes no row and does not invalidate",
    missing.ok === false && missing.reward === null && h.calls.update === 1
      && h.calls.invalidate.length === 0 && same(tableState(h, "game_rewards"), before),
    { missing, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.saveReward.handler(h.as(nonOwner), { id: null, name: "Synthetic", price: 10 });
  check(
    "saveReward non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedReward(h, { id: 1, name: "Synthetic one", price: 10 });
  seedReward(h, { id: 2, name: "Synthetic two", price: 20 });
  const first = await Actions.setRewardGoal.handler(h.ctx, { rewardId: 1 });
  h.resetCalls();
  const second = await Actions.setRewardGoal.handler(h.ctx, { rewardId: 2 });
  check(
    "setRewardGoal synthetic success: single goal row is created then replaced",
    first.ok === true && first.goalRewardId === 1 && second.ok === true && second.goalRewardId === 2
      && count(h, "game_reward_goal") === 1
      && one(h, "SELECT reward_id FROM game_reward_goal WHERE id = 1").reward_id === 2
      && h.calls.insert === 1 && same(h.calls.invalidate, [["rewards"]]),
    { first, second, calls: h.calls },
  );

  const before = tableState(h, "game_reward_goal");
  h.resetCalls();
  const missing = await Actions.setRewardGoal.handler(h.ctx, { rewardId: 999 });
  check(
    "setRewardGoal missing-reward guard: previous goal returned unchanged and zero writes",
    missing.ok === false && missing.goalRewardId === 2 && writeCalls(h) === 0
      && same(tableState(h, "game_reward_goal"), before) && h.calls.invalidate.length === 0,
    { missing, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.setRewardGoal.handler(h.as(nonOwner), { rewardId: 1 });
  check(
    "setRewardGoal non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// redeemReward / getRedemptionReceipt
// ---------------------------------------------------------------------------
{
  const h = harness();
  seedGame(h, { gold: 500, revision: 4, goldLedgerSum: 0 });
  seedReward(h, { id: 1, name: "Synthetic reward", price: 125, revision: 2 });
  const args = {
    requestId: "synthetic-redeem-1",
    rewardId: 1,
    rewardRevision: 2,
    price: 125,
    expectedBalanceVersion: 4,
  };
  const result = await Actions.redeemReward.handler(h.ctx, args);
  const profile = one(h, "SELECT gold, gold_ledger_sum, revision FROM game_state WHERE id = 1");
  const ledger = one(h, "SELECT local_date, category, detail, xp, gold FROM game_settlements");
  const receiptRow = one(h, "SELECT request_id, gold_spent, balance_after, completion_proof FROM game_reward_redemptions");
  check(
    "redeemReward synthetic success: one atomic batch deducts 125, advances watermark/revision, books ledger and verified receipt",
    result.forbidden === false && result.status === "redeemed" && result.balance === 375
      && result.balanceVersion === 5 && result.receipt?.verification === "verified"
      && result.receipt?.goldSpent === 125 && result.receipt?.balanceAfter === 375
      && same(profile, { gold: 375, gold_ledger_sum: -125, revision: 5 })
      && ledger.category === "reward_redeem" && ledger.detail === "1" && ledger.xp === 0 && ledger.gold === -125
      && ledger.local_date === result.receipt.localDate
      && same(receiptRow, {
        request_id: "synthetic-redeem-1",
        gold_spent: 125,
        balance_after: 375,
        completion_proof: -125,
      })
      && h.calls.batch === 1 && h.calls.insert === 2 && h.calls.update === 1
      && same(h.calls.invalidate, [["rewards"], ["game"]]),
    { result, profile, ledger, receiptRow, calls: h.calls },
  );

  const before = {
    game: tableState(h, "game_state"),
    ledger: tableState(h, "game_settlements"),
    receipts: tableState(h, "game_reward_redemptions"),
  };
  h.resetCalls();
  const replay = await Actions.redeemReward.handler(h.ctx, args);
  check(
    "redeemReward same-request replay: original verified receipt, zero writes, no second charge",
    replay.status === "already_resolved" && replay.receipt?.id === result.receipt.id
      && replay.balance === 375 && replay.balanceVersion === 5 && writeCalls(h) === 0
      && same(before, {
        game: tableState(h, "game_state"),
        ledger: tableState(h, "game_settlements"),
        receipts: tableState(h, "game_reward_redemptions"),
      }),
    { replay, calls: h.calls },
  );

  h.resetCalls();
  const conflict = await Actions.redeemReward.handler(h.ctx, { ...args, price: 126 });
  check(
    "redeemReward same-key different-content guard: request_conflict and zero writes",
    conflict.status === "request_conflict" && conflict.receipt === null && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before.game),
    { conflict, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.redeemReward.handler(h.as(nonOwner), {
    ...args,
    requestId: "synthetic-redeem-forbidden",
  });
  check(
    "redeemReward non-owner guard: forbidden before any boundary call",
    forbidden.forbidden === true && forbidden.status === "forbidden" && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  seedGame(h, { gold: 50, revision: 4, goldLedgerSum: 0 });
  seedReward(h, { id: 1, price: 125, revision: 2 });
  const before = tableState(h, "game_state");
  const insufficient = await Actions.redeemReward.handler(h.ctx, {
    requestId: "synthetic-redeem-insufficient",
    rewardId: 1,
    rewardRevision: 2,
    price: 125,
    expectedBalanceVersion: 4,
  });
  check(
    "redeemReward insufficient-funds guard: typed rejection, zero writes, no receipt/ledger row",
    insufficient.status === "insufficient_funds" && insufficient.balance === 50
      && writeCalls(h) === 0 && count(h, "game_reward_redemptions") === 0
      && count(h, "game_settlements") === 0 && same(tableState(h, "game_state"), before),
    { insufficient, calls: h.calls },
  );

  h.resetCalls();
  const staleReward = await Actions.redeemReward.handler(h.ctx, {
    requestId: "synthetic-redeem-stale-reward",
    rewardId: 1,
    rewardRevision: 1,
    price: 125,
    expectedBalanceVersion: 4,
  });
  check(
    "redeemReward stale reward-pin guard: typed stale and zero writes",
    staleReward.status === "stale" && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { staleReward, calls: h.calls },
  );

  h.resetCalls();
  const staleBalance = await Actions.redeemReward.handler(h.ctx, {
    requestId: "synthetic-redeem-stale-balance",
    rewardId: 1,
    rewardRevision: 2,
    price: 125,
    expectedBalanceVersion: 3,
  });
  check(
    "redeemReward stale balance-version guard: typed stale and zero writes",
    staleBalance.status === "stale" && staleBalance.balanceVersion === 4 && writeCalls(h) === 0
      && same(tableState(h, "game_state"), before),
    { staleBalance, calls: h.calls },
  );
}
{
  const h = harness();
  seedReward(h, { id: 1, price: 25 });
  seedReceipt(h);
  seedReceipt(h, {
    requestId: "synthetic-receipt-unverified",
    balanceAfter: 475,
    completionProof: null,
  });
  const verified = await Actions.getRedemptionReceipt.handler(h.ctx, { requestId: "synthetic-receipt-1" });
  check(
    "getRedemptionReceipt verified success: proof-bearing receipt returned read-only",
    verified.forbidden === false && verified.found === true
      && verified.receipt?.verification === "verified" && verified.receipt?.goldSpent === 25
      && writeCalls(h) === 0,
    { verified, calls: h.calls },
  );

  h.resetCalls();
  const unverified = await Actions.getRedemptionReceipt.handler(h.ctx, { requestId: "synthetic-receipt-unverified" });
  check(
    "getRedemptionReceipt legacy proof-less path: found but explicitly unverified, zero writes",
    unverified.found === true && unverified.receipt?.verification === "unverified"
      && writeCalls(h) === 0,
    { unverified, calls: h.calls },
  );

  h.resetCalls();
  const missing = await Actions.getRedemptionReceipt.handler(h.ctx, { requestId: "synthetic-receipt-missing" });
  check(
    "getRedemptionReceipt honest-empty path: found=false/null and zero writes",
    same(missing, { forbidden: false, found: false, receipt: null }) && writeCalls(h) === 0,
    { missing, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.getRedemptionReceipt.handler(h.as(nonOwner), { requestId: "synthetic-receipt-1" });
  check(
    "getRedemptionReceipt non-owner guard: forbidden before any boundary call",
    forbidden.forbidden === true && forbidden.found === false && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// initializeSnapshot / saveMorningCheckin
// ---------------------------------------------------------------------------
{
  const h = harness();
  const result = await Actions.initializeSnapshot.handler(h.ctx, {});
  check(
    "initializeSnapshot honest-empty success: ok without database access, seed rows, spawn, or invalidation",
    same(result, { ok: true, forbidden: false }) && noBoundaryCalls(h)
      && count(h, "health_snapshot") === 0 && count(h, "strength_training_snapshot") === 0,
    { result, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.initializeSnapshot.handler(h.as(nonOwner), {});
  check(
    "initializeSnapshot non-owner guard: forbidden and still zero boundary calls/rows",
    same(forbidden, { ok: false, forbidden: true }) && noBoundaryCalls(h)
      && count(h, "health_snapshot") === 0,
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  const created = await Actions.saveMorningCheckin.handler(h.ctx, {
    date: "2099-01-02",
    feeling: 7,
    tags: ["晚睡", "饮酒", "晚睡"],
  });
  let row = one(h, "SELECT date, feeling, behavior_tags, revision FROM morning_checkin");
  check(
    "saveMorningCheckin create success: canonical deduped synthetic tags, revision 1, one upsert",
    same(created, { ok: true, forbidden: false })
      && same(row, {
        date: "2099-01-02",
        feeling: 7,
        behavior_tags: JSON.stringify(["饮酒", "晚睡"]),
        revision: 1,
      })
      && h.calls.insert === 1 && same(h.calls.invalidate, [["dashboard"]]),
    { created, row, calls: h.calls },
  );

  h.resetCalls();
  const feelingOnly = await Actions.saveMorningCheckin.handler(h.ctx, {
    date: "2099-01-02",
    feeling: 10,
  });
  row = one(h, "SELECT feeling, behavior_tags, revision FROM morning_checkin");
  check(
    "saveMorningCheckin feeling-only update: stored tags preserved and revision advances to 2",
    feelingOnly.ok === true && row.feeling === 10
      && row.behavior_tags === JSON.stringify(["饮酒", "晚睡"]) && row.revision === 2
      && h.calls.insert === 1,
    { feelingOnly, row, calls: h.calls },
  );

  h.resetCalls();
  const cleared = await Actions.saveMorningCheckin.handler(h.ctx, {
    date: "2099-01-02",
    feeling: 1,
    tags: [],
  });
  row = one(h, "SELECT feeling, behavior_tags, revision FROM morning_checkin");
  check(
    "saveMorningCheckin explicit empty tags: tags cleared, boundary feeling stored, revision 3",
    cleared.ok === true && same(row, { feeling: 1, behavior_tags: "[]", revision: 3 }),
    { cleared, row, calls: h.calls },
  );

  const before = tableState(h, "morning_checkin", "date");
  h.resetCalls();
  const forbidden = await Actions.saveMorningCheckin.handler(h.as(nonOwner), {
    date: "2099-01-02",
    feeling: 5,
    tags: ["出差"],
  });
  check(
    "saveMorningCheckin non-owner guard: forbidden, zero boundary calls, revision does not advance",
    same(forbidden, { ok: false, forbidden: true }) && noBoundaryCalls(h)
      && same(tableState(h, "morning_checkin", "date"), before),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// saveStatusPeriod / deleteStatusPeriod
// ---------------------------------------------------------------------------
{
  const h = harness();
  const created = await Actions.saveStatusPeriod.handler(h.ctx, {
    id: null,
    mode: "旅行",
    startDate: "2099-02-01",
    endDate: "2099-02-03",
  });
  check(
    "saveStatusPeriod create success: synthetic inclusive period inserted once and dashboard invalidated",
    created.ok === true && created.periodId === 1 && h.calls.insert === 1
      && same(h.calls.invalidate, [["dashboard"]])
      && same(one(h, "SELECT mode, start_date, end_date FROM status_period WHERE id = 1"), {
        mode: "旅行",
        start_date: "2099-02-01",
        end_date: "2099-02-03",
      }),
    { created, calls: h.calls },
  );

  h.resetCalls();
  const updated = await Actions.saveStatusPeriod.handler(h.ctx, {
    id: 1,
    mode: "受伤",
    startDate: "2099-02-02",
    endDate: "2099-02-02",
  });
  check(
    "saveStatusPeriod update success: same row, one-day boundary accepted, one update",
    updated.ok === true && updated.periodId === 1 && h.calls.update === 1
      && same(one(h, "SELECT mode, start_date, end_date FROM status_period WHERE id = 1"), {
        mode: "受伤",
        start_date: "2099-02-02",
        end_date: "2099-02-02",
      }),
    { updated, calls: h.calls },
  );

  const before = tableState(h, "status_period");
  h.resetCalls();
  const impossible = await Actions.saveStatusPeriod.handler(h.ctx, {
    id: null,
    mode: "生病",
    startDate: "2099-02-30",
    endDate: "2099-03-01",
  });
  check(
    "saveStatusPeriod impossible-date guard: rejected before database access",
    impossible.ok === false && impossible.periodId === null && noBoundaryCalls(h)
      && same(tableState(h, "status_period"), before),
    { impossible, calls: h.calls },
  );

  h.resetCalls();
  const reversed = await Actions.saveStatusPeriod.handler(h.ctx, {
    id: null,
    mode: "生病",
    startDate: "2099-03-02",
    endDate: "2099-03-01",
  });
  check(
    "saveStatusPeriod reversed-range guard: rejected before database access",
    reversed.ok === false && reversed.periodId === null && noBoundaryCalls(h)
      && same(tableState(h, "status_period"), before),
    { reversed, calls: h.calls },
  );

  h.resetCalls();
  const missing = await Actions.saveStatusPeriod.handler(h.ctx, {
    id: 999,
    mode: "旅行",
    startDate: "2099-03-01",
    endDate: "2099-03-01",
  });
  check(
    "saveStatusPeriod missing-row guard: conditional update changes nothing and does not invalidate",
    missing.ok === false && missing.periodId === null && h.calls.update === 1
      && h.calls.invalidate.length === 0 && same(tableState(h, "status_period"), before),
    { missing, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.saveStatusPeriod.handler(h.as(nonOwner), {
    id: null,
    mode: "旅行",
    startDate: "2099-03-01",
    endDate: "2099-03-01",
  });
  check(
    "saveStatusPeriod non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness();
  for (const [id, mode] of [[1, "旅行"], [2, "受伤"]]) {
    h.sqlite.query(`
      INSERT INTO status_period (id, mode, start_date, end_date, created_at, updated_at)
      VALUES (?, ?, '2099-04-01', '2099-04-02', ?, ?)
    `).run(id, mode, FIXED_MS, FIXED_MS);
  }
  const result = await Actions.deleteStatusPeriod.handler(h.ctx, { id: 1 });
  check(
    "deleteStatusPeriod synthetic success: only named in-memory row deleted, sibling retained",
    result.ok === true && result.periodId === 1 && h.calls.delete === 1
      && same(all(h, "SELECT id FROM status_period ORDER BY id"), [{ id: 2 }])
      && same(h.calls.invalidate, [["dashboard"]]),
    { result, calls: h.calls },
  );

  const before = tableState(h, "status_period");
  h.resetCalls();
  const missing = await Actions.deleteStatusPeriod.handler(h.ctx, { id: 1 });
  check(
    "deleteStatusPeriod missing-row guard: typed failure, no row changes, no invalidation",
    missing.ok === false && missing.periodId === null && h.calls.delete === 1
      && h.calls.invalidate.length === 0 && same(tableState(h, "status_period"), before),
    { missing, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.deleteStatusPeriod.handler(h.as(nonOwner), { id: 2 });
  check(
    "deleteStatusPeriod non-owner guard: forbidden before any boundary call and row retained",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h)
      && same(tableState(h, "status_period"), before),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// saveWeekFocusFeedback
// ---------------------------------------------------------------------------
{
  const h = harness();
  const baseArgs = {
    windowStart: "2099-01-04",
    windowEnd: "2099-01-10",
    focusText: "Synthetic focus",
    basisText: "Synthetic basis",
    snapshotVersion: "synthetic-snapshot-v1",
    feedback: "有帮助",
    expectedRevision: 0,
    operationId: "synthetic-focus-op-1",
  };
  const created = await Actions.saveWeekFocusFeedback.handler(h.ctx, baseArgs);
  const expectedKey = "2099-01-04|2099-01-10|synthetic-snapshot-v1";
  check(
    "saveWeekFocusFeedback create success: server-computed key, rule 1, revision 1, one conditional upsert",
    created.ok === true && created.conflict === false && created.focusKey === expectedKey
      && created.feedback === "有帮助" && created.revision === 1 && h.calls.insert === 1
      && one(h, "SELECT rule_version FROM week_focus_feedback").rule_version === 1
      && same(h.calls.invalidate, [["dashboard"]]),
    { created, calls: h.calls },
  );

  let before = tableState(h, "week_focus_feedback", "focus_key");
  h.resetCalls();
  const replay = await Actions.saveWeekFocusFeedback.handler(h.ctx, baseArgs);
  check(
    "saveWeekFocusFeedback lost-response replay: same operation succeeds with byte-for-byte stored row and no revision advance",
    replay.ok === true && replay.revision === 1 && h.calls.insert === 1
      && same(tableState(h, "week_focus_feedback", "focus_key"), before),
    { replay, calls: h.calls },
  );

  h.resetCalls();
  const noop = await Actions.saveWeekFocusFeedback.handler(h.ctx, {
    ...baseArgs,
    expectedRevision: 1,
    operationId: "synthetic-focus-op-noop",
  });
  check(
    "saveWeekFocusFeedback same-choice no-op: success without changing operation id, timestamps, or revision",
    noop.ok === true && noop.conflict === false && noop.revision === 1
      && same(tableState(h, "week_focus_feedback", "focus_key"), before),
    { noop, calls: h.calls },
  );

  h.resetCalls();
  const changed = await Actions.saveWeekFocusFeedback.handler(h.ctx, {
    ...baseArgs,
    feedback: "不适用",
    expectedRevision: 1,
    operationId: "synthetic-focus-op-2",
  });
  check(
    "saveWeekFocusFeedback guarded change: expected revision 1 advances exactly to revision 2",
    changed.ok === true && changed.feedback === "不适用" && changed.revision === 2
      && one(h, "SELECT last_operation_id FROM week_focus_feedback").last_operation_id === "synthetic-focus-op-2",
    { changed, calls: h.calls },
  );

  before = tableState(h, "week_focus_feedback", "focus_key");
  h.resetCalls();
  const stale = await Actions.saveWeekFocusFeedback.handler(h.ctx, {
    ...baseArgs,
    feedback: "有帮助",
    expectedRevision: 1,
    operationId: "synthetic-focus-op-stale",
  });
  check(
    "saveWeekFocusFeedback stale-revision guard: conflict returns stored choice/revision and changes no row",
    stale.ok === false && stale.conflict === true && stale.feedback === "不适用"
      && stale.revision === 2 && h.calls.invalidate.length === 0
      && same(tableState(h, "week_focus_feedback", "focus_key"), before),
    { stale, calls: h.calls },
  );

  h.resetCalls();
  const invalid = await Actions.saveWeekFocusFeedback.handler(h.ctx, {
    ...baseArgs,
    windowStart: "2099-02-30",
    operationId: "synthetic-focus-op-invalid",
  });
  check(
    "saveWeekFocusFeedback impossible-window guard: rejected before database access",
    invalid.ok === false && invalid.conflict === false && invalid.focusKey === null
      && noBoundaryCalls(h),
    { invalid, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.saveWeekFocusFeedback.handler(h.as(nonOwner), baseArgs);
  check(
    "saveWeekFocusFeedback non-owner guard: forbidden before any boundary call",
    forbidden.ok === false && forbidden.forbidden === true && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}

// ---------------------------------------------------------------------------
// getRefreshStatus / logSyncEvent
// ---------------------------------------------------------------------------
{
  const h = harness({
    status: async () => ({ status: "completed", returnContractStatus: "satisfied" }),
  });
  const result = await Actions.getRefreshStatus.handler(h.ctx, { taskId: "synthetic-task-complete" });
  check(
    "getRefreshStatus synthetic success: exact task id passed to status double, satisfied contract, zero writes/spawns",
    same(result, { forbidden: false, status: "completed", contractSatisfied: true })
      && same(h.calls.status, ["synthetic-task-complete"]) && writeCalls(h) === 0
      && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );

  h.resetCalls();
  const forbidden = await Actions.getRefreshStatus.handler(h.as(nonOwner), { taskId: "synthetic-task-complete" });
  check(
    "getRefreshStatus non-owner guard: forbidden unknown before db or agent status",
    same(forbidden, { forbidden: true, status: "unknown", contractSatisfied: false })
      && noBoundaryCalls(h),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness({
    status: async () => { throw new Error("synthetic status boundary failure"); },
  });
  const result = await Actions.getRefreshStatus.handler(h.ctx, { taskId: "synthetic-task-unavailable" });
  check(
    "getRefreshStatus status-boundary failure: honest unknown/false, zero writes/spawns",
    same(result, { forbidden: false, status: "unknown", contractSatisfied: false })
      && same(h.calls.status, ["synthetic-task-unavailable"]) && writeCalls(h) === 0
      && h.calls.spawn.length === 0,
    { result, calls: h.calls },
  );
}
{
  const now = Date.now();
  const h = harness({
    status: async () => ({ status: "failed", returnContractStatus: "pending" }),
  });
  h.sqlite.query(`
    INSERT INTO refresh_state (
      source, status, task_id, attempt_id, last_attempt_at, last_success_at,
      result, error, error_code, created_at, updated_at
    ) VALUES ('health', 'running', 'synthetic-task-failed', 'synthetic-attempt-failed',
              ?, NULL, NULL, NULL, NULL, ?, ?)
  `).run(now, now, now);
  const result = await Actions.getRefreshStatus.handler(h.ctx, { taskId: "synthetic-task-failed" });
  const state = one(h, "SELECT status, error_code, attempt_id FROM refresh_state WHERE source = 'health'");
  const telemetry = all(h, "SELECT source, attempt_id, event, outcome FROM refresh_telemetry_events");
  const logs = all(h, "SELECT source, status, item_count, note FROM sync_log");
  check(
    "getRefreshStatus durable reconciliation: failed synthetic task transitions once, records telemetry/fixed log, then returns failed",
    same(result, { forbidden: false, status: "failed", contractSatisfied: false })
      && same(h.calls.status, ["synthetic-task-failed", "synthetic-task-failed"])
      && same(state, { status: "error", error_code: "task_failed", attempt_id: "synthetic-attempt-failed" })
      && same(telemetry, [{
        source: "health",
        attempt_id: "synthetic-attempt-failed",
        event: "task_failed",
        outcome: null,
      }])
      && logs.length === 1 && logs[0].item_count === 0
      && logs[0].note === "Apple 健康同步失败 · 同步任务失败，可重试；上次成功数据保持不变。"
      && h.calls.update === 1 && h.calls.insert === 2 && h.calls.spawn.length === 0
      && same(h.calls.invalidate, [["dashboard"]]),
    { result, state, telemetry, logs, calls: h.calls },
  );
}
{
  const h = harness();
  const sentinel = "SYNTHETIC-FREE-TEXT-MUST-NOT-PERSIST";
  const failed = await Actions.logSyncEvent.handler(h.ctx, {
    source: "health",
    status: "failed",
    note: sentinel,
  });
  let rows = all(h, "SELECT source, status, item_count, note, source_updated_at FROM sync_log ORDER BY id");
  check(
    "logSyncEvent failed success: fixed category text and zero count stored, caller free text discarded",
    same(failed, { ok: true, forbidden: false }) && h.calls.insert === 1
      && same(rows, [{
        source: "health",
        status: "failed",
        item_count: 0,
        note: "Apple 健康同步失败，可重试；上次成功数据保持不变。",
        source_updated_at: null,
      }])
      && !JSON.stringify(rows).includes(sentinel)
      && same(h.calls.invalidate, [["dashboard"]]),
    { failed, rows, calls: h.calls },
  );

  h.resetCalls();
  const diagnosed = await Actions.logSyncEvent.handler(h.ctx, {
    source: "system",
    status: "diagnosed",
    note: sentinel,
  });
  rows = all(h, "SELECT source, status, item_count, note FROM sync_log ORDER BY id");
  check(
    "logSyncEvent diagnosed success: second fixed-text row, still no caller free text",
    diagnosed.ok === true && rows.length === 2 && rows[1].note === "一键体检已完成"
      && rows[1].item_count === 0 && !JSON.stringify(rows).includes(sentinel),
    { diagnosed, rows, calls: h.calls },
  );

  const before = tableState(h, "sync_log");
  h.resetCalls();
  const forbidden = await Actions.logSyncEvent.handler(h.as(nonOwner), {
    source: "health",
    status: "failed",
    note: sentinel,
  });
  check(
    "logSyncEvent non-owner guard: forbidden before any boundary call and ledger unchanged",
    same(forbidden, { ok: false, forbidden: true }) && noBoundaryCalls(h)
      && same(tableState(h, "sync_log"), before),
    { forbidden, calls: h.calls },
  );
}
{
  const h = harness({ failMethods: ["insert"] });
  const result = await Actions.logSyncEvent.handler(h.ctx, {
    source: "strength",
    status: "failed",
    note: "Synthetic note",
  });
  check(
    "logSyncEvent ledger-write failure isolation: synthetic insert failure does not break handler or fabricate a row",
    same(result, { ok: true, forbidden: false }) && h.calls.insert === 1
      && count(h, "sync_log") === 0 && same(h.calls.invalidate, [["dashboard"]]),
    { result, calls: h.calls },
  );
}

check(
  "AUDIT-12 boundary totals: zero fetch calls and zero agent spawns across all direct handler cases",
  fetchCalls === 0 && spawnCalls === 0,
  { fetchCalls, spawnCalls },
);

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
