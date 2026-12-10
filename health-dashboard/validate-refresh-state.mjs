// L1 / H0.4 synthetic integration validation.
//
// Run from the artifact root with:
//   bun validate-refresh-state.mjs
//
// This imports the REAL production Actions and runs them against a
// fresh in-memory SQLite database built from the real drizzle
// migrations. The only fakes are the daemon agent boundary
// (spawnTask/status) and viewers. Every snapshot below is invented
// synthetic data; no real health/training record, app.db, credential,
// or network source is read.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "./server/src/actions.ts";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const migrationFiles = readdirSync(new URL("./drizzle/", import.meta.url))
  .filter((name) => name.endsWith(".sql"))
  .sort();

function applyMigrations(sqlite, files = migrationFiles) {
  for (const file of files) {
    const sql = readFileSync(new URL(`./drizzle/${file}`, import.meta.url), "utf8");
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }
}

const owner = {
  source: "local",
  authenticated: true,
  spaceSlug: "space-4",
  userId: "synthetic-owner",
  ownerUserId: "synthetic-owner",
  isOwner: true,
};
const nonOwner = { ...owner, userId: "synthetic-non-owner", isOwner: false };

function makeHarness({ spawnQueues = {} } = {}) {
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite);
  const orm = drizzle(sqlite);
  const tasks = new Map();
  const spawns = [];
  const queues = {
    health: [...(spawnQueues.health ?? [])],
    strength: [...(spawnQueues.strength ?? [])],
  };
  const agent = {
    async spawnTask(message, options = {}) {
      const source = options.expectsAction === "saveHealthSnapshot" ? "health" : "strength";
      const attemptId = message.match(/refreshAttemptId exactly as "([^"]+)"/)?.[1] ?? null;
      const behavior = queues[source].shift() ?? "ok";
      const spawn = { source, attemptId, options, behavior, taskId: null };
      spawns.push(spawn);
      if (behavior === "fail") return { ok: false, error: "synthetic spawn failure" };
      if (behavior === "shared") {
        const error = new Error("synthetic shared capability refusal");
        error.code = "shared_artifact_vm_capability_unavailable";
        throw error;
      }
      const taskId = `synthetic-${source}-task-${spawns.length}`;
      spawn.taskId = taskId;
      tasks.set(taskId, {
        taskId,
        status: "running",
        returnContractStatus: "pending",
        expectedAction: options.expectsAction,
      });
      return { ok: true, taskId, agentId: `synthetic-agent-${spawns.length}`, messageId: `synthetic-message-${spawns.length}` };
    },
    async status(taskId) {
      return tasks.get(taskId) ?? { taskId, status: "not_found" };
    },
  };
  const baseCtx = {
    slug: "space-4",
    invocationId: "synthetic-invocation",
    spaceDir: "/synthetic/space-4",
    db: () => orm,
    viewer: owner,
    blobs: {},
    agent,
    inference: {},
    tool: {},
    emit() {},
    invalidateQueries() {},
  };
  return {
    sqlite,
    tasks,
    spawns,
    ctx: baseCtx,
    as(viewer) {
      return { ...baseCtx, viewer };
    },
    latestSpawn(source) {
      return [...spawns].reverse().find((spawn) => spawn.source === source && spawn.taskId);
    },
  };
}

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const dateOnly = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

function healthPayload({ updatedAt = iso(), dataDate = dateOnly(-1), steps = 4321 } = {}) {
  return {
    dataDate,
    updatedAt,
    timezone: "America/Los_Angeles",
    coverageIncomplete: false,
    steps: { value: steps, baseline: 4000, usualMin: 3000, usualMax: 5000, distanceKm: 3.2, flights: 4, basalKcal: 1500, status: "正常" },
    restingHr: { value: 60, baseline: 61, usualMin: 58, usualMax: 64, status: "正常" },
    hrv: { value: 50, baseline: 49, usualMin: 40, usualMax: 58, status: "正常" },
    respiratoryRate: { value: 14, status: "正常" },
    sleep: {
      bedtime: "23:00",
      wakeTime: "07:00",
      inBedHours: 7,
      coreHours: 4,
      deepHours: 1.5,
      remHours: 1.5,
      awakeMinutes: 20,
      quality: 80,
      efficiency: 87.5,
      awakenings: 1,
      status: "正常",
    },
    morningReference: null,
    strengthTraining: { updatedAt: null, displayUnit: "lb", workouts: [], weeklyTrend: [], note: "synthetic empty embedded strength" },
    workouts: { count7d: 0, baselinePerWeek: 0, note: "synthetic Apple Watch workout note" },
    trends: [{ date: dataDate, stepCount: steps, restingHrBpm: 60, hrvMs: 50 }],
    historyDaily: [{
      date: dataDate,
      steps,
      activeKcal: 300,
      exerciseMinutes: 20,
      restingHr: 60,
      hrvMs: 50,
      respiratoryRate: 14,
      weightKg: null,
      swimMeters: null,
      hrMax: 120,
    }],
    historyWorkouts: [],
    historySleeps: [],
  };
}

function strengthPayload({ updatedAt = iso(), date = dateOnly(-1), volume = 1234, id = "synthetic-workout-1" } = {}) {
  return {
    updatedAt,
    displayUnit: "lb",
    workouts: [{
      id,
      date,
      startedAt: `${date}T18:00:00.000Z`,
      completedAt: `${date}T19:00:00.000Z`,
      status: "completed",
      routine: "push",
      unit: "lb",
      durationMinutes: 60,
      completedSets: 3,
      totalSets: 3,
      totalVolume: volume,
      exercises: [],
    }],
    weeklyTrend: [],
    note: "synthetic strength snapshot",
  };
}

const diagnostics = (h) => Actions.getSyncDiagnostics.handler(h.ctx, {});
const dashboard = (h) => Actions.getDashboard.handler(h.ctx, {});
const saveHealth = (h, payload, attemptId, viewer = undefined) =>
  Actions.saveHealthSnapshot.handler(h.as(viewer), attemptId ? { ...payload, refreshAttemptId: attemptId } : payload);
const saveStrength = (h, payload, attemptId, viewer = undefined) =>
  Actions.saveStrengthTrainingSnapshot.handler(h.as(viewer), attemptId ? { ...payload, refreshAttemptId: attemptId } : payload);
const storedHealth = (h) => {
  const row = h.sqlite.query("SELECT payload FROM health_snapshot WHERE id = 1").get();
  return row ? JSON.parse(row.payload) : null;
};
const storedStrength = (h) => {
  const row = h.sqlite.query("SELECT payload FROM strength_training_snapshot WHERE id = 1").get();
  return row ? JSON.parse(row.payload) : null;
};

// ------------------------------------------------------------------
// Historical rows + additive migration: no invented state.
{
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, migrationFiles.filter((name) => !name.startsWith("0020_")));
  const now = Date.now();
  sqlite.query("INSERT INTO health_snapshot (id, payload, source_updated_at, created_at, updated_at) VALUES (1, ?, ?, ?, ?)")
    .run(JSON.stringify(healthPayload({ updatedAt: iso(-25 * 3_600_000) })), now - 25 * 3_600_000, now, now);
  applyMigrations(sqlite, migrationFiles.filter((name) => name.startsWith("0020_")));
  check("old database: additive 0020 keeps the historical snapshot and creates no refresh row",
    sqlite.query("SELECT COUNT(*) AS n FROM health_snapshot").get().n === 1
      && sqlite.query("SELECT COUNT(*) AS n FROM refresh_state").get().n === 0);
}
{
  const h = makeHarness();
  await saveHealth(h, healthPayload({ updatedAt: iso(-25 * 3_600_000), dataDate: dateOnly(-2) }));
  await saveStrength(h, strengthPayload({ updatedAt: iso(-25 * 3_600_000), date: dateOnly(-3) }));
  const result = await diagnostics(h);
  for (const source of ["health", "strength"]) {
    const row = result.dataStatus[source];
    check(`historical ${source}: idle with null task/attempt/success/result/error, never backfilled`,
      row.refresh.status === "idle"
        && row.refresh.taskId === null
        && row.refresh.lastAttemptAt === null
        && row.refresh.lastSuccessAt === null
        && row.refresh.result === null
        && row.refresh.error === null);
    check(`historical ${source}: data date remains snapshot-owned and >24h is explicitly stale`,
      row.dataDate !== null && row.stale === true && row.staleNote.includes("24 小时"));
  }
}

// ------------------------------------------------------------------
// Success for both sources, durable fields, and callback idempotency.
{
  const h = makeHarness();
  const started = await Actions.refreshHealthData.handler(h.ctx, {});
  check("success setup: both sources independently running with distinct recorded tasks",
    started.refresh.health.status === "running"
      && started.refresh.strength.status === "running"
      && started.refresh.health.taskId !== started.refresh.strength.taskId
      && h.spawns.length === 2);
  const healthSpawn = h.latestSpawn("health");
  const strengthSpawn = h.latestSpawn("strength");
  const healthSave = await saveHealth(h, healthPayload({ steps: 5001 }), healthSpawn.attemptId);
  const strengthSave = await saveStrength(h, strengthPayload({ volume: 2001 }), strengthSpawn.attemptId);
  const result = await diagnostics(h);
  check("success: tokenized callbacks apply through existing snapshot stores",
    healthSave.outcome === "applied" && strengthSave.outcome === "applied"
      && storedHealth(h).steps.value === 5001
      && storedStrength(h).workouts[0].totalVolume === 2001);
  check("success: each source saves status/task/attempt/success/result and clears error",
    ["health", "strength"].every((source) => {
      const refresh = result.dataStatus[source].refresh;
      return refresh.status === "success" && refresh.taskId && refresh.lastAttemptAt && refresh.lastSuccessAt
        && refresh.result === "已保存新快照" && refresh.error === null;
    }));
  const successAt = result.dataStatus.health.refresh.lastSuccessAt;
  const repeat = await saveHealth(h, healthPayload({ updatedAt: iso(60_000), steps: 9999 }), healthSpawn.attemptId);
  const afterRepeat = await diagnostics(h);
  check("idempotent callback: matching success repeat is duplicate and writes neither data nor a new success time",
    repeat.outcome === "duplicate"
      && storedHealth(h).steps.value === 5001
      && afterRepeat.dataStatus.health.refresh.lastSuccessAt === successAt);
}

// ------------------------------------------------------------------
// One source fails: partial success is named and old success retained.
{
  const h = makeHarness();
  await Actions.refreshHealthData.handler(h.ctx, {});
  await saveHealth(h, healthPayload({ updatedAt: iso(-2 * 3_600_000), steps: 4100 }), h.latestSpawn("health").attemptId);
  await saveStrength(h, strengthPayload({ updatedAt: iso(-2 * 3_600_000), volume: 1100 }), h.latestSpawn("strength").attemptId);
  const oldSuccess = Date.now() - 60 * 60_000;
  h.sqlite.query("UPDATE refresh_state SET last_success_at = ? WHERE source = 'strength'").run(oldSuccess);
  await Actions.refreshHealthData.handler(h.ctx, {});
  await saveHealth(h, healthPayload({ updatedAt: iso(), steps: 4200 }), h.latestSpawn("health").attemptId);
  const failedTask = h.latestSpawn("strength").taskId;
  h.tasks.set(failedTask, { taskId: failedTask, status: "failed", returnContractStatus: "pending" });
  const result = await dashboard(h);
  check("partial success: HealthKit success and training failure are separate states and overall wording",
    result.dataStatus.health.refresh.status === "success"
      && result.dataStatus.strength.refresh.status === "error"
      && result.dataStatus.overallLabel.includes("Apple 健康同步成功")
      && result.dataStatus.overallLabel.includes("训练记录同步失败"));
  check("partial success: failed training retains its last snapshot and lastSuccessAt",
    storedStrength(h).workouts[0].totalVolume === 1100
      && result.dataStatus.strength.refresh.lastSuccessAt === new Date(oldSuccess).toISOString()
      && result.snapshot.strengthTraining.workouts[0].totalVolume === 1100);
}

// ------------------------------------------------------------------
// All fail, spawn failure, unsatisfied contract, unconfirmed completion.
{
  const h = makeHarness();
  await saveHealth(h, healthPayload({ updatedAt: iso(-3 * 3_600_000), steps: 3000 }));
  await saveStrength(h, strengthPayload({ updatedAt: iso(-3 * 3_600_000), volume: 900 }));
  await Actions.refreshHealthData.handler(h.ctx, {});
  for (const spawn of h.spawns) h.tasks.set(spawn.taskId, { taskId: spawn.taskId, status: "failed" });
  const result = await diagnostics(h);
  check("all failure: both durable states error, both cached snapshots remain",
    result.dataStatus.health.refresh.status === "error"
      && result.dataStatus.strength.refresh.status === "error"
      && storedHealth(h).steps.value === 3000
      && storedStrength(h).workouts[0].totalVolume === 900);
}
{
  const h = makeHarness({ spawnQueues: { health: ["fail"], strength: ["ok"] } });
  const result = await Actions.refreshHealthData.handler(h.ctx, {});
  check("spawn partial failure: health error does not prevent strength running",
    result.refresh.health.status === "error" && result.refresh.strength.status === "running" && result.accepted === true);
}
{
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const taskId = h.latestSpawn("health").taskId;
  h.tasks.set(taskId, { taskId, status: "completed", returnContractStatus: "unsatisfied" });
  let result = await diagnostics(h);
  check("task ended without callback: contract error is retryable, not success",
    result.dataStatus.health.refresh.status === "error" && result.dataStatus.health.refresh.error.includes("没有回传"));
  await Actions.refreshHealth.handler(h.ctx, {});
  const secondTask = h.latestSpawn("health").taskId;
  h.tasks.set(secondTask, { taskId: secondTask, status: "completed", returnContractStatus: "satisfied" });
  result = await diagnostics(h);
  check("completed but state-unsettled: unconfirmed error, task completion alone never succeeds",
    result.dataStatus.health.refresh.status === "error" && result.dataStatus.health.refresh.error.includes("未确认"));
}
{
  const h = makeHarness({ spawnQueues: { health: ["shared"] } });
  const result = await Actions.refreshHealth.handler(h.ctx, {});
  check("shared capability refusal: durable retryable error names the local-dashboard limitation",
    result.refresh.health.status === "error" && result.refresh.health.error.includes("共享页面"));
}

// ------------------------------------------------------------------
// No callback/timeout, safe retry, and late old callback.
{
  const h = makeHarness();
  await saveHealth(h, healthPayload({ updatedAt: iso(-4 * 3_600_000), steps: 2500 }));
  await Actions.refreshHealth.handler(h.ctx, {});
  const oldSpawn = h.latestSpawn("health");
  h.tasks.delete(oldSpawn.taskId); // in-memory lookup now says not_found
  let result = await diagnostics(h);
  check("no callback before timeout: not_found stays running rather than guessing failure",
    result.dataStatus.health.refresh.status === "running");
  h.sqlite.query("UPDATE refresh_state SET last_attempt_at = ? WHERE source = 'health'")
    .run(Date.now() - 11 * 60_000);
  result = await diagnostics(h);
  check("no callback after server timeout: durable retryable timeout, cached data retained",
    result.dataStatus.health.refresh.status === "error"
      && result.dataStatus.health.refresh.error.includes("10 分钟")
      && storedHealth(h).steps.value === 2500);
  const retry = await Actions.refreshHealth.handler(h.ctx, {});
  const newSpawn = h.latestSpawn("health");
  check("timeout retry: a new attempt and task are claimed",
    retry.refresh.health.status === "running" && newSpawn.attemptId !== oldSpawn.attemptId && newSpawn.taskId !== oldSpawn.taskId);
  const lateDuringRetry = await saveHealth(h, healthPayload({ updatedAt: iso(120_000), steps: 8888 }), oldSpawn.attemptId);
  check("late old callback during retry: ignored whole, cannot write data or settle new attempt",
    lateDuringRetry.outcome === "ignored" && storedHealth(h).steps.value === 2500
      && (await diagnostics(h)).dataStatus.health.refresh.status === "running");
  await saveHealth(h, healthPayload({ updatedAt: iso(), steps: 2600 }), newSpawn.attemptId);
  const lateAfterSuccess = await saveHealth(h, healthPayload({ updatedAt: iso(180_000), steps: 9999 }), oldSpawn.attemptId);
  result = await diagnostics(h);
  check("late old callback after newer success: newer data and success state cannot be overwritten",
    lateAfterSuccess.outcome === "ignored" && storedHealth(h).steps.value === 2600
      && result.dataStatus.health.refresh.status === "success"
      && result.dataStatus.health.refresh.taskId === newSpawn.taskId);
}
{
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const spawn = h.latestSpawn("health");
  h.sqlite.query("UPDATE refresh_state SET last_attempt_at = ? WHERE source = 'health'")
    .run(Date.now() - 11 * 60_000);
  await diagnostics(h);
  const late = await saveHealth(h, healthPayload({ steps: 2700 }), spawn.attemptId);
  const result = await diagnostics(h);
  check("matching timeout callback before retry: real late completion may still succeed",
    late.outcome === "applied" && result.dataStatus.health.refresh.status === "success");
}

// ------------------------------------------------------------------
// Double click / concurrent reuse and automatic anti-spam.
{
  const h = makeHarness();
  const [first, second] = await Promise.all([
    Actions.refreshStrengthTraining.handler(h.ctx, {}),
    Actions.refreshStrengthTraining.handler(h.ctx, {}),
  ]);
  check("continuous double click: one spawn only and both callers reuse the same running task",
    h.spawns.filter((spawn) => spawn.source === "strength").length === 1
      && first.refresh.strength.taskId === second.refresh.strength.taskId
      && first.refresh.strength.status === "running"
      && second.refresh.strength.status === "running");
  const third = await Actions.refreshStrengthTraining.handler(h.ctx, {});
  check("later click while running: still reuses, never spawns a parallel source task",
    h.spawns.length === 1 && third.message.includes("已复用"));
}
{
  const h = makeHarness();
  await dashboard(h);
  check("automatic strength sync: first owner open records one running attempt",
    h.spawns.filter((spawn) => spawn.source === "strength").length === 1);
  await saveStrength(h, strengthPayload(), h.latestSpawn("strength").attemptId);
  await dashboard(h);
  check("automatic strength sync: terminal poll does not immediately spawn another task",
    h.spawns.filter((spawn) => spawn.source === "strength").length === 1);
  h.sqlite.query("UPDATE refresh_state SET last_attempt_at = ? WHERE source = 'strength'")
    .run(Date.now() - 3 * 60_000);
  await dashboard(h);
  check("automatic strength sync: a genuinely later open starts a new attempt",
    h.spawns.filter((spawn) => spawn.source === "strength").length === 2);
}

// ------------------------------------------------------------------
// Snapshot arbitration outcomes settle state without changing caliber.
{
  const h = makeHarness();
  const storedAt = iso(-60_000);
  const original = healthPayload({ updatedAt: storedAt, steps: 3200 });
  await saveHealth(h, original);
  await Actions.refreshHealth.handler(h.ctx, {});
  let save = await saveHealth(h, original, h.latestSpawn("health").attemptId);
  let result = await diagnostics(h);
  check("same-version identical callback: duplicate is a successful confirmed sync",
    save.outcome === "duplicate" && result.dataStatus.health.refresh.status === "success"
      && result.dataStatus.health.refresh.result.includes("同一版本"));
  await Actions.refreshHealth.handler(h.ctx, {});
  save = await saveHealth(h, healthPayload({ updatedAt: storedAt, steps: 3300 }), h.latestSpawn("health").attemptId);
  result = await diagnostics(h);
  check("same-version conflict: first snapshot wins and attempt is retryable error",
    save.outcome === "conflict" && storedHealth(h).steps.value === 3200
      && result.dataStatus.health.refresh.status === "error");
  await Actions.refreshHealth.handler(h.ctx, {});
  save = await saveHealth(h, healthPayload({ updatedAt: iso(-120_000), steps: 3400 }), h.latestSpawn("health").attemptId);
  result = await diagnostics(h);
  check("older snapshot version: atomic guard ignores it and state records stale callback error",
    save.outcome === "ignored" && storedHealth(h).steps.value === 3200
      && result.dataStatus.health.refresh.error.includes("版本较旧"));
}

// ------------------------------------------------------------------
// Three clocks + stale, permissions, and approved sync channel.
{
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const snapshotVersion = iso(-25 * 3_600_000);
  await saveHealth(h, healthPayload({ updatedAt: snapshotVersion, dataDate: dateOnly(-2) }), h.latestSpawn("health").attemptId);
  const row = (await diagnostics(h)).dataStatus.health;
  check("three clocks: data date, snapshot version, last success, and attempt are distinct fields",
    row.dataDate === dateOnly(-2)
      && row.updatedAt === snapshotVersion
      && row.refresh.lastSuccessAt !== snapshotVersion
      && row.refresh.lastAttemptAt !== snapshotVersion
      && row.stale === true);
}
{
  const h = makeHarness();
  const deniedDashboard = await Actions.getDashboard.handler(h.as(nonOwner), {});
  const deniedManual = await Actions.refreshHealth.handler(h.as(nonOwner), {});
  const deniedCallback = await saveHealth(h, healthPayload(), null, nonOwner);
  check("permissions: present non-owner gets no private data, manual sync, or callback write",
    deniedDashboard.forbidden === true && deniedDashboard.dataStatus === null
      && deniedManual.forbidden === true && deniedCallback.forbidden === true
      && h.spawns.length === 0 && storedHealth(h) === null);
  const scheduled = await Actions.refreshHealthData.handler(h.as(undefined), {});
  const callback = await saveHealth(h, healthPayload(), h.latestSpawn("health").attemptId, undefined);
  check("L0.1 approved channel: viewerless schedule entry and tokenized callback still work",
    scheduled.forbidden === false && callback.outcome === "applied");
}

// ------------------------------------------------------------------
// Client authority: real extracted helpers + wiring assertions.
{
  const client = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
  const extract = (name, nextName) => {
    const start = client.indexOf(`export function ${name}`);
    const end = nextName ? client.indexOf(`export function ${nextName}`, start) : client.indexOf("\nfunction ", start);
    if (start < 0 || end < 0) throw new Error(`cannot extract ${name}`);
    return client.slice(start, end).replace(/^export /, "");
  };
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const code = transpiler.transformSync(
    `${extract("persistentRefreshLine", "refreshPollingInterval")}\n${extract("refreshPollingInterval", null)}`,
  );
  const helpers = new Function(`${code}\nreturn { persistentRefreshLine, refreshPollingInterval };`)();
  const row = {
    dataDate: "2031-05-01",
    staleNote: "▲ 数据已超过 24 小时预期刷新周期",
    refresh: {
      status: "error",
      taskId: "synthetic-task",
      lastAttemptAt: "2031-05-03T10:00:00.000Z",
      lastSuccessAt: "2031-05-02T09:00:00.000Z",
      result: null,
      error: "合成失败，可重试",
    },
  };
  const line = helpers.persistentRefreshLine(row);
  check("client line: symbol + words, data date, last success, this attempt, stale, and error",
    line.includes("✕ 同步失败，可重试")
      && line.includes("数据日期 2031-05-01")
      && line.includes("最后成功同步")
      && line.includes("本次尝试")
      && line.includes("24 小时")
      && line.includes("合成失败"));
  check("client polling: running polls, every terminal/idle combination stops",
    helpers.refreshPollingInterval({ health: { refresh: { status: "running" } }, strength: { refresh: { status: "success" } } }) === 4000
      && helpers.refreshPollingInterval({ health: { refresh: { status: "success" } }, strength: { refresh: { status: "error" } } }) === false
      && helpers.refreshPollingInterval({ health: { refresh: { status: "idle" } }, strength: { refresh: { status: "idle" } } }) === false);
  check("client wiring: dashboard refetchInterval uses durable state; fixed task poller is gone",
    client.includes("refetchInterval: (query) => refreshPollingInterval(query.state.data?.dataStatus)")
      && !client.includes("function useTaskPolling")
      && !client.includes("5 * 60_000")
      && !client.includes("api.getRefreshStatus"));
  check("client buttons: health and strength running states are independent",
    client.includes('dataStatus?.health.refresh.status === "running"')
      && client.includes('dataStatus?.strength.refresh.status === "running"')
      && client.includes("healthSyncing={healthSyncing} strengthSyncing={strengthSyncing}"));
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
