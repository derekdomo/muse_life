// H-FRESH-001 attempt-linked refresh telemetry validation.
//
// Run from the artifact root with:
//   bun validate-refresh-telemetry.mjs
//
// This imports the REAL production Actions and runs them against a
// fresh in-memory SQLite database built from the real drizzle
// migrations. The only fakes are the daemon agent boundary
// (spawnTask/status) and viewers. Every snapshot below is invented
// synthetic data; no real health/training record, app.db, credential,
// or network source is read.
import { Database } from "bun:sqlite";
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Actions } from "./server/src/actions.ts";
import { summarizeSourceTelemetry } from "./server/src/refresh-telemetry.ts";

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

const telemetry = async (h) => (await diagnostics(h)).dataStatus.telemetry;
const rows = (h) => h.sqlite.query("SELECT * FROM refresh_telemetry_events ORDER BY id").all();

// Additive migration / honest empty state.
{
  const sqlite = new Database(":memory:");
  applyMigrations(sqlite, migrationFiles.filter((n) => !n.startsWith("0021_")));
  const now = Date.now();
  sqlite.query("INSERT INTO refresh_state (source,status,task_id,attempt_id,last_attempt_at,last_success_at,result,error,error_code,created_at,updated_at) VALUES ('health','success','old-task','old-attempt',?,?,?,?,NULL,?,?)")
    .run(now - 1000, now, "已保存新快照", null, now, now);
  applyMigrations(sqlite, migrationFiles.filter((n) => n.startsWith("0021_")));
  check("migration 0021 additive: historical refresh_state kept, zero telemetry backfilled",
    sqlite.query("SELECT COUNT(*) n FROM refresh_state").get().n === 1
    && sqlite.query("SELECT COUNT(*) n FROM refresh_telemetry_events").get().n === 0);
}
{
  const h = makeHarness(); const t = await telemetry(h);
  check("empty: 0 attempts/samples, durations unknown (null), upstream/client unknown",
    t.available && t.health.attemptCount === 0 && t.health.completedSampleCount === 0
    && t.health.durations.claimToCallback.latestMs === null
    && t.health.observationStart === null
    && t.health.upstreamLatency === "未知（无上游采集/上传时钟）"
    && t.clientDisplay.includes("未记录（未知"));
}

// Claim -> attach -> reuse -> applied -> duplicate -> old attempt.
{
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const first = h.latestSpawn("health");
  await Actions.refreshHealth.handler(h.ctx, {});
  check("in-flight repeat: counted as reuse without a second spawn", h.spawns.length === 1);
  const payload = healthPayload({ updatedAt: iso(-5000), steps: 5001 });
  const save = await saveHealth(h, payload, first.attemptId);
  let t = await telemetry(h);
  check("claim→attach→applied: one attempt, one reuse, one completed sample, all four intervals measurable",
    save.outcome === "applied" && t.health.attemptCount === 1 && t.health.reuseCount === 1
    && t.health.completedSampleCount === 1
    && Object.values(t.health.durations).every((d) => d.sampleCount === 1 && d.latestMs !== null && d.latestMs >= 0)
    && t.health.observationStart && t.health.observationEnd);
  const settled = rows(h).find((r) => r.event === "callback_settled");
  check("callback metadata: validated read-start + top-level data date retained, no task/value columns",
    settled.source_read_started_at === Date.parse(payload.updatedAt)
    && settled.data_date === payload.dataDate
    && !("task_id" in settled) && !JSON.stringify(rows(h)).includes("5001"));
  const wire = JSON.stringify(t);
  check("diagnostic response privacy: no attempt/task ids, data date, or personal value",
    !wire.includes(first.attemptId) && !wire.includes(first.taskId)
    && !wire.includes(payload.dataDate) && !wire.includes("5001") && !wire.includes("attemptId") && !wire.includes("taskId"));
  const dup = await saveHealth(h, healthPayload({ updatedAt: iso(60000), steps: 9999 }), first.attemptId);
  t = await telemetry(h);
  check("matching duplicate callback: counted once, no new attempt/sample, stored data unchanged",
    dup.outcome === "duplicate" && t.health.duplicateCallbackCount === 1
    && t.health.attemptCount === 1 && t.health.completedSampleCount === 1 && storedHealth(h).steps.value === 5001);
  await Actions.refreshHealth.handler(h.ctx, {});
  const old = await saveHealth(h, healthPayload({ updatedAt: iso(120000), steps: 8888 }), first.attemptId);
  t = await telemetry(h);
  check("old-attempt callback: safely identified ignored event, newer attempt separate, data unchanged",
    old.outcome === "ignored" && t.health.ignoredCallbackCount === 1
    && t.health.attemptCount === 2 && storedHealth(h).steps.value === 5001);
}

// Persist duplicate / conflict / stale ignored through real arbitration.
{
  const h = makeHarness(); const at = iso(-60000); const original = healthPayload({ updatedAt: at, steps: 3200 });
  await saveHealth(h, original);
  check("legacy/no-attempt callback: no fabricated attempt", rows(h).length === 0);
  await Actions.refreshHealth.handler(h.ctx, {});
  check("persist duplicate outcome", (await saveHealth(h, original, h.latestSpawn("health").attemptId)).outcome === "duplicate");
  await Actions.refreshHealth.handler(h.ctx, {});
  check("persist conflict outcome", (await saveHealth(h, healthPayload({ updatedAt: at, steps: 3300 }), h.latestSpawn("health").attemptId)).outcome === "conflict");
  await Actions.refreshHealth.handler(h.ctx, {});
  check("persist stale/ignored outcome", (await saveHealth(h, healthPayload({ updatedAt: iso(-120000), steps: 3400 }), h.latestSpawn("health").attemptId)).outcome === "ignored");
  const t = await telemetry(h);
  check("arbitration telemetry: 3 attempts/samples, conflict+stale failures named",
    t.health.attemptCount === 3 && t.health.completedSampleCount === 3
    && t.health.failures.callbackConflict === 1 && t.health.failures.callbackIgnored === 1 && t.health.failureCount === 2);
}

// Spawn failure, task lifecycle failures, timeout + matching late callback.
{
  const h = makeHarness({ spawnQueues: { health: ["fail"] } });
  await Actions.refreshHealth.handler(h.ctx, {});
  const t = await telemetry(h);
  check("spawn failure: attempt + spawn_failed, no completed sample",
    t.health.attemptCount === 1 && t.health.failures.spawnFailed === 1 && t.health.completedSampleCount === 0);
}
for (const [name, status, contract, key] of [
  ["task failed", "failed", "pending", "taskFailed"],
  ["contract unsatisfied", "completed", "unsatisfied", "contractUnsatisfied"],
  ["unconfirmed", "completed", "satisfied", "unconfirmed"],
]) {
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const taskId = h.latestSpawn("health").taskId;
  h.tasks.set(taskId, { taskId, status, returnContractStatus: contract });
  const t = await telemetry(h);
  check(`${name}: fixed failure event counted`, t.health.failures[key] === 1 && t.health.failureCount === 1);
}
{
  const h = makeHarness();
  await Actions.refreshHealth.handler(h.ctx, {});
  const spawn = h.latestSpawn("health");
  h.sqlite.query("UPDATE refresh_state SET last_attempt_at=? WHERE source='health'").run(Date.now() - 11 * 60000);
  let t = await telemetry(h);
  check("timeout: counted separately from failures", t.health.timeoutCount === 1 && t.health.failureCount === 0);
  const late = await saveHealth(h, healthPayload({ steps: 6100 }), spawn.attemptId);
  t = await telemetry(h);
  check("matching late callback after timeout: applies and completes same attempt",
    late.outcome === "applied" && t.health.attemptCount === 1 && t.health.completedSampleCount === 1 && t.health.timeoutCount === 1);
}

// Strength null version, per-source separation, arbitrary id.
{
  const h = makeHarness();
  await Actions.refreshHealthData.handler(h.ctx, {});
  await saveHealth(h, healthPayload({ steps: 7001 }), h.latestSpawn("health").attemptId);
  await saveStrength(h, strengthPayload({ updatedAt: null, volume: 2222 }), h.latestSpawn("strength").attemptId);
  const t = await telemetry(h);
  const strengthSettled = rows(h).find((r) => r.source === "strength" && r.event === "callback_settled");
  check("per-source separation + strength null version stays null/unknown",
    t.health.attemptCount === 1 && t.strength.attemptCount === 1
    && t.health.durations.readStartToCallback.sampleCount === 1
    && t.strength.durations.readStartToCallback.sampleCount === 0
    && t.strength.durations.readStartToCallback.latestMs === null
    && strengthSettled.source_read_started_at === null && strengthSettled.data_date === null);
  const before = rows(h).length;
  await saveHealth(h, healthPayload(), "123e4567-e89b-12d3-a456-426614174000");
  check("arbitrary ignored id: not safely identifiable, nothing recorded", rows(h).length === before);
}

// Authorization boundaries and telemetry failure isolation.
{
  const h = makeHarness();
  const denied = [
    await Actions.getDashboard.handler(h.as(nonOwner), {}),
    await Actions.getSyncDiagnostics.handler(h.as(nonOwner), {}),
    await Actions.refreshHealth.handler(h.as(nonOwner), {}),
    await saveHealth(h, healthPayload(), null, nonOwner),
    await Actions.getDashboard.handler(h.as(undefined), {}),
    await Actions.getSyncDiagnostics.handler(h.as(undefined), {}),
  ];
  check("non-owner + no-viewer human reads refused before telemetry/spawn/data",
    denied.every((r) => r.forbidden === true) && denied[0].dataStatus === null && denied[1].dataStatus === null
    && h.spawns.length === 0 && rows(h).length === 0 && storedHealth(h) === null);
}
{
  const h = makeHarness();
  h.sqlite.exec("DROP TABLE refresh_telemetry_events");
  const started = await Actions.refreshHealth.handler(h.ctx, {});
  const save = await saveHealth(h, healthPayload({ steps: 7100 }), h.latestSpawn("health").attemptId);
  const t = await telemetry(h);
  check("telemetry write/read failure: sync + persistence + settlement still succeed, summary unavailable not empty-zero",
    started.accepted && save.outcome === "applied" && storedHealth(h).steps.value === 7100
    && h.sqlite.query("SELECT status FROM refresh_state WHERE source='health'").get().status === "success"
    && t.available === false);
}

// Pure derivation: thresholds and unknown clocks.
const base = Date.parse("2031-01-01T00:00:00.000Z");
const mk = (source, attemptId, event, offset, extra = {}) => ({
  source, attemptId, event, outcome: extra.outcome ?? null,
  occurredAt: new Date(base + offset),
  sourceReadStartedAt: extra.read === undefined ? null : new Date(base + extra.read),
  dataDate: null,
});
const sampleRows = (n) => Array.from({ length: n }, (_, i) => [
  mk("health", `a${i}`, "claimed", i * 100000),
  mk("health", `a${i}`, "task_attached", i * 100000 + 100),
  mk("health", `a${i}`, "callback_settled", i * 100000 + (i + 1) * 1000, { outcome: "applied", read: i * 100000 + 200 }),
]).flat();
for (const [n, median, p90] of [[0, null, null], [4, null, null], [5, 3000, null], [9, 5000, null], [10, 5500, 9000]]) {
  const s = summarizeSourceTelemetry("health", sampleRows(n));
  check(`threshold n=${n}: median ${median}, p90 ${p90}, no extrapolation below 5/10`,
    s.completedSampleCount === n && s.durations.claimToCallback.medianMs === median && s.durations.claimToCallback.p90Ms === p90);
}
{
  const s = summarizeSourceTelemetry("health", [
    mk("health", "neg", "claimed", 5000),
    mk("health", "neg", "callback_settled", 1000, { outcome: "applied", read: 9000 }),
    mk("health", "missing", "claimed", 0),
    mk("health", "unlinked", "callback_settled", 1000, { outcome: "applied", read: 0 }),
    mk("health", "reuse-only", "reused", 1000),
    mk("strength", "other", "claimed", 0),
  ]);
  check("missing/negative/unlinked clocks: unknown, never zero; unlinked/reuse-only/other-source excluded",
    s.attemptCount === 2 && s.completedSampleCount === 0 && s.reuseCount === 0
    && Object.values(s.durations).every((d) => d.sampleCount === 0 && d.latestMs === null));
}

// UI wiring/privacy (new block only; first-screen freshness untouched).
{
  const client = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
  const block = client.slice(client.indexOf("type SourceTelemetry"), client.indexOf("function DataStatusPanel"));
  check("UI: details block has symbols+text+numbers, empty/样本不足/unknown, no ids or personal fields",
    block.includes("尚无新遥测样本") && block.includes("样本不足") && block.includes("未知")
    && block.includes("✕ 失败") && block.includes("▲ 超时")
    && !block.includes("attemptId") && !block.includes("taskId") && !block.includes("dataDate") && !block.includes("steps"));
  check("UI: telemetry inside data-status details; first-screen persistent freshness still present",
    client.includes("<RefreshTelemetryDetails telemetry={dataStatus.telemetry} />")
    && client.includes("persistentRefreshLine(dataStatus.health)")
    && client.includes("persistentRefreshLine(dataStatus.strength)"));
}

// Real mutation controls: mutate production derivation source, import
// each mutant, and prove the corresponding assertion would flip.
{
  const source = readFileSync(new URL("./server/src/refresh-telemetry.ts", import.meta.url), "utf8");
  const mutations = [
    ["reuse-as-attempt", 'rows.some((r) => r.event === "claimed")', 'rows.some((r) => r.event === "claimed" || r.event === "reused")',
      (fn) => fn("health", [mk("health", "x", "reused", 0)]).attemptCount === 1],
    ["missing-as-zero", "if (start === null || start === undefined || end === null || end === undefined) return null;",
      "if (start === null || start === undefined || end === null || end === undefined) return { end: end ?? 0, ms: 0 };",
      (fn) => fn("health", [mk("health", "x", "claimed", 0)]).durations.claimToCallback.latestMs === 0],
    ["median-threshold-4", "TELEMETRY_MEDIAN_MIN_SAMPLES = 5", "TELEMETRY_MEDIAN_MIN_SAMPLES = 4",
      (fn) => fn("health", sampleRows(4)).durations.claimToCallback.medianMs !== null],
  ];
  for (const [name, from, to, flips] of mutations) {
    const path = new URL(`./server/src/.telemetry-mutant-${name}.ts`, import.meta.url);
    try {
      if (!source.includes(from)) throw new Error(`mutation anchor missing: ${name}`);
      writeFileSync(path, source.replace(from, to));
      const mutant = await import(`${path.href}?m=${name}`);
      check(`mutation control ${name}: mutant flips the production assertion`, flips(mutant.summarizeSourceTelemetry));
    } finally {
      try { unlinkSync(path); } catch {}
    }
  }
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
