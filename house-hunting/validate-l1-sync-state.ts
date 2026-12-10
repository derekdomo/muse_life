// L1.1–L1.5 validation for space-2 (南湾看房周报): persistent sync
// state for the app's SINGLE external source (the weekly research
// task). Single-source reading of L1.4 "partial success": there are no
// sibling sources to succeed independently, so the corresponding
// guarantee is that a failed / timed-out attempt keeps the last
// successful value — the published report and lastSuccessAt — intact
// and visible, with the failure shown alongside, never blanking or
// rolling back the page.
//
// Drives the REAL handlers from server/src/actions.ts against isolated
// in-memory SQLite built from the app's own drizzle migrations. Only
// boundaries are faked (viewer / invocation channel / spawnTask);
// stored rows are aged directly to simulate a timeout. No real
// database, no real refresh, synthetic fixtures only. Then re-executes
// four mutants of the real source and requires each to flip a check.
//
// Run: bun validate-l1-sync-state.ts
// (repo copy: HOUSE_APP_DIR=/path/to/app bun validate-l1-sync-state.ts)
import { Database } from "bun:sqlite";
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const APP_DIR = process.env.HOUSE_APP_DIR ?? new URL(".", import.meta.url).pathname;
const appRequire = createRequire(join(APP_DIR, "package.json"));
const { drizzle } = appRequire("drizzle-orm/bun-sqlite");
const schema = await import(join(APP_DIR, "server/src/schema.ts"));

function migrationFiles(): string[] {
  return readdirSync(join(APP_DIR, "drizzle")).filter((f) => f.endsWith(".sql")).sort();
}
function applyMigration(sqlite: any, file: string) {
  for (const stmt of readFileSync(join(APP_DIR, "drizzle", file), "utf8").split("--> statement-breakpoint")) {
    if (stmt.trim()) sqlite.exec(stmt);
  }
}
function freshDb(upto?: number) {
  const sqlite = new Database(":memory:");
  const files = migrationFiles();
  for (const f of upto == null ? files : files.slice(0, upto)) applyMigration(sqlite, f);
  return { sqlite, db: drizzle(sqlite, { schema }) as any };
}
const stateRow = (sqlite: any) => sqlite.query("SELECT * FROM refresh_state WHERE id = 1").get();
const reportCount = (sqlite: any) => sqlite.query("SELECT COUNT(*) AS c FROM reports").get().c;

function makeCtx(db: any, opts: any = {}) {
  return {
    slug: "space-2", invocationId: opts.invocationId ?? "browser-harness", spaceDir: APP_DIR,
    viewer: opts.viewer, db: () => db, invalidateQueries: () => {},
    agent: { spawnTask: opts.spawnTask ?? (async () => ({ ok: true, taskId: "task-harness" })) },
  } as any;
}
const owner = (db: any, extra?: any) => makeCtx(db, { viewer: { isOwner: true }, ...extra });
const nonowner = (db: any) => makeCtx(db, { viewer: { isOwner: false } });
const task = (db: any) => makeCtx(db, { invocationId: "space-task-return-harness" });
const scheduler = (db: any, extra?: any) => makeCtx(db, { invocationId: "space-action-harness", ...extra });

let tick = 0;
const freshAsOf = () => new Date(Date.now() + ++tick * 3_600_000).toISOString();
const listing = (n: number) => ({
  rank: n, score: 90, address: `${100 + n} Synthetic Test St`, city: "Sunnyvale",
  url: `https://www.redfin.com/CA/Sunnyvale/${100 + n}-Synthetic-Test-St-94086/home/${900000 + n}`,
  price: 2_500_000, bedrooms: 4, bathrooms: 3, sqft: 2000, lotSqft: 6000, yearBuilt: 1970,
  daysOnMarket: 5, pricePerSqft: 1250, priceChange: null, hoaMonthly: 0, status: "active",
  schoolSummary: "synthetic schools", environmentSummary: "synthetic quiet street",
  conditionSummary: "synthetic condition", verdict: "synthetic verdict", caution: null,
});
const successPayload = (generation: string, asOf: string, listings?: any[]) => ({
  success: true as const, generation, asOf, mortgageRate: 7.0, rateLabel: "synthetic rate",
  rateSource: "synthetic source", rateUrl: "https://example.com/rates",
  summary: "synthetic summary for harness", listings: listings ?? [listing(1), listing(2), listing(3)],
});

async function behaviour(A: any): Promise<string[]> {
  const bad: string[] = [];
  const check = (name: string, cond: boolean) => { if (!cond) bad.push(name); };

  // Drive one full successful sync; returns the settled row + asOf.
  async function syncSuccess(sqlite: any, db: any, ctxExtra?: any) {
    await A.refreshReport.handler(owner(db, ctxExtra), {});
    const gen = stateRow(sqlite).generation;
    const asOf = freshAsOf();
    const res = await A.ingestResearch.handler(task(db), successPayload(gen, asOf));
    return { gen, asOf, res, row: stateRow(sqlite) };
  }

  // --- 1. legacy row: additive migration, null times, no fabrication
  {
    const files = migrationFiles();
    const { sqlite, db } = freshDb(files.length - 1); // everything before 0006
    sqlite.exec(`INSERT INTO reports (published, as_of, mortgage_rate, rate_label, rate_source, rate_url, summary, created_at)
      VALUES (1, '2026-10-11T12:00:00-07:00', 7.05, 'legacy label', 'legacy source', 'https://example.com/old', 'legacy summary', ${Date.now()})`);
    const rid = sqlite.query("SELECT MAX(id) AS id FROM reports").get().id;
    sqlite.exec(`INSERT INTO listings (report_id, rank, score, address, city, url, price, bedrooms, bathrooms, sqft, status, school_summary, environment_summary, condition_summary, verdict)
      VALUES (${rid}, 1, 80, '1 Legacy Way', 'Sunnyvale', 'https://www.redfin.com/CA/Sunnyvale/1-Legacy-Way/home/1', 2400000, 4, 3, 1900, 'active', 's', 'e', 'c', 'v')`);
    sqlite.exec(`INSERT INTO refresh_state (id, status, task_id, message, updated_at, published_report_id)
      VALUES (1, 'idle', NULL, NULL, ${Date.now()}, ${rid})`);
    applyMigration(sqlite, files[files.length - 1]!);
    const r = await A.getReport.handler(nonowner(db), {});
    check("legacy: report intact after migration", r.report?.id === rid && r.report.listings.length === 1);
    check("legacy: attempt/success honestly null (not from asOf/updatedAt)",
      r.refresh.lastAttemptAt === null && r.refresh.lastSuccessAt === null && r.refresh.status === "idle");
    check("legacy: >7d data reads stale", r.report.dataFreshness === "stale");
    sqlite.exec(`UPDATE reports SET as_of = 'not-a-date' WHERE id = ${rid}`);
    const r2 = await A.getReport.handler(nonowner(db), {});
    check("freshness: unparseable data date is unknown", r2.report.dataFreshness === "unknown");
  }

  // --- 2. lifecycle: attempt stamped, double-click reuses, success
  {
    const { sqlite, db } = freshDb();
    await A.initializeReport.handler(owner(db), {});
    let r = await A.getReport.handler(owner(db), {});
    check("seed is not a sync: idle, null times",
      r.refresh.status === "idle" && r.refresh.lastAttemptAt === null && r.refresh.lastSuccessAt === null);

    let spawns = 0;
    const spawnTask = async () => { spawns += 1; return { ok: true, taskId: `task-${spawns}` }; };
    const before = Date.now();
    const started = await A.refreshReport.handler(owner(db, { spawnTask }), {});
    const after = Date.now();
    const row1 = stateRow(sqlite);
    check("start: running + attempt stamped in-window + no success yet",
      started.status === "started" && row1.status === "running" &&
      row1.last_attempt_at >= before && row1.last_attempt_at <= after && row1.last_success_at === null);

    const again = await A.refreshReport.handler(owner(db, { spawnTask }), {});
    check("double-click: already_running, one spawn, attempt/generation unchanged",
      again.status === "already_running" && spawns === 1 &&
      stateRow(sqlite).last_attempt_at === row1.last_attempt_at &&
      stateRow(sqlite).generation === row1.generation);

    r = await A.getReport.handler(nonowner(db), {});
    check("non-owner: running visible, taskId null, attempt shown",
      r.refresh.status === "running" && r.refresh.taskId === null && r.refresh.lastAttemptAt !== null);
    r = await A.getReport.handler(owner(db), {});
    check("owner: taskId visible", r.refresh.taskId === "task-1");

    const gen = row1.generation;
    const asOf = freshAsOf();
    const pubBefore = Date.now();
    const res = await A.ingestResearch.handler(task(db), successPayload(gen, asOf));
    const row2 = stateRow(sqlite);
    check("publish: success status + lastSuccessAt stamped + attempt kept",
      res.status === "saved" && row2.status === "success" &&
      row2.last_success_at >= pubBefore && row2.last_success_at <= Date.now() &&
      row2.last_attempt_at === row1.last_attempt_at && row2.task_id === null);
    r = await A.getReport.handler(nonowner(db), {});
    check("publish: page state success, fresh data, concise result",
      r.refresh.status === "success" && r.report.asOf === asOf && r.report.dataFreshness === "fresh" &&
      r.refresh.message === "已更新 3 套房源" && r.refresh.lastSuccessAt !== null);

    // Duplicate + late callbacks move neither data nor times.
    const settled = { ...row2 };
    const dup = await A.ingestResearch.handler(task(db), successPayload(gen, freshAsOf()));
    const lateFail = await A.ingestResearch.handler(task(db), { success: false, error: "late", generation: gen });
    const foreign = await A.ingestResearch.handler(task(db), successPayload("gen-OLD", freshAsOf()));
    const row3 = stateRow(sqlite);
    check("duplicate/late/foreign callbacks ignored, row byte-identical",
      dup.saved === 0 && lateFail.saved === 0 && foreign.saved === 0 &&
      JSON.stringify(row3) === JSON.stringify(settled) && reportCount(sqlite) === 2);
  }

  // --- 3. failure keeps last success + published report; retry works
  {
    const { sqlite, db } = freshDb();
    await A.initializeReport.handler(owner(db), {});
    const ok = await syncSuccess(sqlite, db);
    check("setup success", ok.row.status === "success" && ok.row.last_success_at !== null);

    await A.refreshReport.handler(owner(db), {});
    const running = stateRow(sqlite);
    check("next attempt: attempt moves, last success preserved while running",
      running.status === "running" && running.last_attempt_at >= ok.row.last_attempt_at &&
      running.last_success_at === ok.row.last_success_at);
    const fail = await A.ingestResearch.handler(task(db),
      { success: false, error: "RAW-SENTINEL /home/example/x", generation: running.generation });
    const row = stateRow(sqlite);
    const r = await A.getReport.handler(nonowner(db), {});
    check("failure: retryable error, fixed message, old report + success time kept",
      fail.status === "error" && row.status === "error" &&
      row.last_success_at === ok.row.last_success_at && row.last_attempt_at === running.last_attempt_at &&
      row.published_report_id === ok.row.published_report_id && r.report.asOf === ok.asOf &&
      r.refresh.message === "研究刷新未完成，保留上一期报告" && !JSON.stringify(r.refresh).includes("SENTINEL"));

    // Retry after failure; an insufficient result also keeps the old.
    const retry = await A.refreshReport.handler(scheduler(db), {});
    check("retry via scheduler channel starts", retry.status === "started" && stateRow(sqlite).status === "running");
    const gen2 = stateRow(sqlite).generation;
    const thin = await A.ingestResearch.handler(task(db), successPayload(gen2, freshAsOf(), [listing(1), listing(2)]));
    check("insufficient result: error, last success + report kept",
      thin.status === "error" && stateRow(sqlite).status === "error" &&
      stateRow(sqlite).last_success_at === ok.row.last_success_at &&
      (await A.getReport.handler(nonowner(db), {})).report.asOf === ok.asOf);

    // Spawn failure: attempt recorded, error, success kept.
    const beforeSpawn = Date.now();
    const spawnFail = await A.refreshReport.handler(owner(db, {
      spawnTask: async () => { throw new Error("RAW-SENTINEL"); },
    }), {});
    const rowS = stateRow(sqlite);
    check("spawn failure: error + attempt stamped + last success kept + no raw text",
      spawnFail.status === "error" && rowS.status === "error" &&
      rowS.last_attempt_at >= beforeSpawn && rowS.last_success_at === ok.row.last_success_at &&
      !JSON.stringify(rowS).includes("SENTINEL"));

    // Non-owner cannot start (and stamps nothing).
    const denied = await A.refreshReport.handler(nonowner(db), {});
    check("non-owner refresh forbidden, row unchanged",
      denied.status === "forbidden" && JSON.stringify(stateRow(sqlite)) === JSON.stringify(rowS));
  }

  // --- 4. timeout (no callback): retryable error, safe retry, old
  //        generation's late callback cannot overwrite
  {
    const { sqlite, db } = freshDb();
    await A.initializeReport.handler(owner(db), {});
    const ok = await syncSuccess(sqlite, db);
    await A.refreshReport.handler(owner(db), {});
    const hung = stateRow(sqlite);
    sqlite.exec(`UPDATE refresh_state SET updated_at = ${Date.now() - 3 * 3600_000} WHERE id = 1`);
    const r = await A.getReport.handler(nonowner(db), {});
    check("timeout: presented retryable error, attempt + last success + report kept",
      r.refresh.status === "error" && r.refresh.message === "上次刷新未完成，可以重新刷新" &&
      r.refresh.lastAttemptAt === new Date(hung.last_attempt_at).toISOString() &&
      r.refresh.lastSuccessAt === new Date(ok.row.last_success_at).toISOString() &&
      r.report.asOf === ok.asOf);

    let spawns = 0;
    const retry = await A.refreshReport.handler(owner(db, {
      spawnTask: async () => { spawns += 1; return { ok: true, taskId: "task-retry" }; },
    }), {});
    const row = stateRow(sqlite);
    check("timeout retry: new generation starts once, attempt restamped",
      retry.status === "started" && spawns === 1 && row.status === "running" &&
      row.generation !== hung.generation && row.last_attempt_at >= hung.last_attempt_at &&
      row.last_success_at === ok.row.last_success_at);

    const lateOld = await A.ingestResearch.handler(task(db), successPayload(hung.generation, freshAsOf()));
    const lateOldFail = await A.ingestResearch.handler(task(db), { success: false, error: "old", generation: hung.generation });
    check("old generation late success+failure ignored, running retry untouched",
      lateOld.saved === 0 && lateOldFail.saved === 0 &&
      JSON.stringify(stateRow(sqlite)) === JSON.stringify(row));

    const asOf2 = freshAsOf();
    const done = await A.ingestResearch.handler(task(db), successPayload(row.generation, asOf2));
    check("retry publishes: success, success time advances",
      done.status === "saved" && stateRow(sqlite).status === "success" &&
      stateRow(sqlite).last_success_at >= ok.row.last_success_at &&
      (await A.getReport.handler(nonowner(db), {})).report.asOf === asOf2);
  }

  // --- 5. concurrent double-click: exactly one task
  {
    const { sqlite, db } = freshDb();
    await A.initializeReport.handler(owner(db), {});
    let spawns = 0;
    const spawnTask = async () => {
      spawns += 1;
      await new Promise((res) => setTimeout(res, 25));
      return { ok: true, taskId: `task-${spawns}` };
    };
    const [a, b] = await Promise.all([
      A.refreshReport.handler(owner(db, { spawnTask }), {}),
      A.refreshReport.handler(owner(db, { spawnTask }), {}),
    ]);
    check("concurrent double-click: one spawn, one started + one already_running",
      spawns === 1 && [a.status, b.status].sort().join(",") === "already_running,started" &&
      stateRow(sqlite).status === "running");
  }
  return bad;
}

// --- source / client / migration checks -------------------------------
function sourceChecks(): string[] {
  const bad: string[] = [];
  const check = (name: string, cond: boolean) => { if (!cond) bad.push(name); };
  const client = readFileSync(join(APP_DIR, "client/src/App.tsx"), "utf8");
  const files = migrationFiles();
  const mig = readFileSync(join(APP_DIR, "drizzle", files[files.length - 1]!), "utf8");
  check("migration 0006 purely additive",
    files[files.length - 1]!.startsWith("0006_") &&
    mig.includes("ADD COLUMN last_attempt_at INTEGER") && mig.includes("ADD COLUMN last_success_at INTEGER") &&
    !/\b(DROP|DELETE|UPDATE|INSERT)\b/.test(mig));
  check("client polls persistent state only while running",
    client.includes('query.state.data?.refresh.status === "running" ? 5000 : false'));
  check("client has no fixed-duration completion timer",
    !/setTimeout|setInterval/.test(client));
  check("client shows the three distinct times in Chinese",
    client.includes("报告数据日期") && client.includes("最后成功同步") &&
    client.includes("本次尝试时间") && client.includes("上次尝试时间"));
  check("client state is symbol + words, all four states",
    ["○ 未在同步", "◐ 同步进行中", "✓ 同步成功", "⚠ 同步失败 · 可重试"].every((t) => client.includes(t)));
  check("client stale badge for >7d data + honest unknown",
    client.includes("⚠ stale · 数据已超过 7 天") && client.includes('dataFreshness === "unknown"') &&
    client.includes('return "未知"'));
  return bad;
}

const real = await import(join(APP_DIR, "server/src/actions.ts"));
const failures = [...await behaviour(real.Actions), ...sourceChecks()];

const MUTANTS: Array<[string, string, string]> = [
  ["publish-without-success-time",
    'settleClaimed("success", `已更新 ${clean.length} 套房源`, candidateId, new Date())',
    'settleClaimed("success", `已更新 ${clean.length} 套房源`, candidateId)'],
  ["start-clears-last-success",
    "        lastAttemptAt: attemptAt,",
    "        lastAttemptAt: attemptAt,\n        lastSuccessAt: null,"],
  ["timeout-stays-running",
    'stale ? ("error" as const)',
    'stale ? ("running" as const)'],
  ["legacy-success-fabricated-from-updatedAt",
    "lastSuccessAt: isoOrNull(state?.lastSuccessAt),",
    "lastSuccessAt: (state?.lastSuccessAt ?? state?.updatedAt)?.toISOString() ?? null,"],
];
let flipped = 0;
for (const [name, from, to] of MUTANTS) {
  const dir = join(APP_DIR, `.validate-l1-tmp-${name}`);
  try {
    cpSync(join(APP_DIR, "server/src"), dir, { recursive: true });
    const p = join(dir, "actions.ts");
    const src = readFileSync(p, "utf8");
    if (!src.includes(from)) { failures.push(`mutant ${name}: anchor missing`); continue; }
    writeFileSync(p, src.replace(from, to));
    const mod = await import(p);
    const bad = await behaviour(mod.Actions);
    if (bad.length > 0) { flipped += 1; console.log(`mutant ${name}: flipped (${bad[0]})`); }
    else failures.push(`mutant ${name}: did NOT flip`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (failures.length) {
  console.error(`FAIL (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`PASS validate-l1-sync-state: legacy nulls, attempt/success stamping, double-click + concurrent reuse, duplicate/late callbacks, failure/spawn-failure/timeout keep last success, safe retry, stale/unknown data, client persistent-state checks, ${flipped}/4 mutants flipped`);
