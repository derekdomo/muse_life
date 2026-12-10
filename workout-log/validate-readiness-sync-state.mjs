// L1.1–L1.5 validation — persistent sync state for space-6's ONE
// external source （健康看板 readiness advice). Run with:
//   bun validate-readiness-sync-state.mjs
// REAL handlers (server/src/actions.ts) over a real drizzle db on an
// in-memory libsql database migrated with the real drizzle/*.sql
// sequence. Only the boundaries are faked: the daemon spawn
// (ctx.agent.spawnTask), the viewer, and the clock (Date.now).
// No real sync, health read or stored record is ever touched.
//
// Single-source "partial success" (L1.4): this app has one external
// source, so the split is advice vs training body — a failed advice
// sync leaves workouts/plan/sets wholly working and untouched, and
// the advice section keeps the last successful advice + its success
// instant under a failed-attempt label. Asserted below.
//
// Coverage: legacy cache with no sync evidence (nulls, stale),
// success, sequential + concurrent double click reuse, idempotent
// re-delivery, source failure / no advice / invalid callback /
// spawn failure (all preserve last success), 10-minute timeout +
// late callback, old/missing attempt callbacks, source-version
// guard, same-version duplicate confirmation, non-owner zero
// writes + task_id privacy, advice never touches plan/training,
// client polling/labels, and three mutation flips.
import { readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClient } = require('@libsql/client');
const { drizzle } = require('drizzle-orm/libsql');
const schema = await import('./server/src/schema.ts');
const { Actions } = await import('./server/src/actions.ts');

let passed = 0, failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++; else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}

const MIGRATIONS = readdirSync(new URL('./drizzle', import.meta.url)).filter(f => f.endsWith('.sql')).sort();
check('migrations contiguous incl 0017 state table',
  MIGRATIONS.length === 17 && MIGRATIONS[16].startsWith('0017_')
  && MIGRATIONS.every((f, i) => f.startsWith(`${String(i + 1).padStart(4, '0')}_`)));
const mig17 = readFileSync(new URL(`./drizzle/${MIGRATIONS[16]}`, import.meta.url), 'utf8');
check('0017 is additive only (one CREATE TABLE, no drop/alter/backfill)',
  /CREATE TABLE IF NOT EXISTS readiness_tip_sync_state/.test(mig17)
  && !/DROP|ALTER|INSERT|UPDATE|DELETE/i.test(mig17));

let nowMs = Date.parse('2026-12-10T16:00:00.000Z');
Date.now = () => nowMs;
const iso = ms => new Date(ms).toISOString();
const MIN = 60_000, HOUR = 60 * MIN;

const advice = (score = 8.5, date = '2026-12-10') => ({
  tier: 'normal', label: '正常计划', symbol: '✓', level: 3, headline: '按计划训练即可。',
  status: '准备就绪', score, confidence: '高', signalCount: 5,
  reasons: [`准备度分数 ${score}/10`], missingSignals: [], date,
});

async function fresh() {
  const client = createClient({ url: ':memory:' });
  for (const file of MIGRATIONS) {
    const content = readFileSync(new URL(`./drizzle/${file}`, import.meta.url), 'utf8');
    for (const chunk of content.split('--> statement-breakpoint')) {
      if (chunk.trim()) await client.execute(chunk.trim());
    }
  }
  const db = drizzle(client, { schema });
  const spawns = [];
  let spawnMode = 'ok';
  const make = viewer => ({
    db: () => db, viewer, invalidateQueries: () => {},
    agent: { spawnTask: async (prompt, opts) => {
      spawns.push({ prompt, opts });
      if (spawnMode === 'fail') return { ok: false };
      if (spawnMode === 'throw') throw new Error('raw daemon secret detail');
      return { ok: true, taskId: `task-${spawns.length}` };
    } },
  });
  const V = isOwner => ({ source: 'local', authenticated: true, spaceSlug: 'space-6', userId: isOwner ? 'o' : 'g', ownerUserId: 'o', isOwner });
  return {
    client, spawns, setSpawn: m => { spawnMode = m; },
    owner: () => make(V(true)), guest: () => make(V(false)), anon: () => make(undefined),
    attemptOf: i => spawns[i].prompt.match(/attempt_id exactly as this string: (\S+) —/)[1],
  };
}
const dash = (A, ctx) => A.getDashboard.handler(ctx, { recent_limit: 8 });
const stateRow = async c => (await c.execute('SELECT * FROM readiness_tip_sync_state')).rows[0] ?? null;
const cacheRow = async c => (await c.execute('SELECT * FROM readiness_tip_snapshot')).rows[0] ?? null;
const bodyCounts = async c => JSON.stringify((await c.execute(
  `SELECT (SELECT COUNT(*) FROM workouts),(SELECT COUNT(*) FROM workout_sets),
          (SELECT COUNT(*) FROM plan_exercises),(SELECT COUNT(*) FROM plan_schedule),
          (SELECT COUNT(*) FROM plan_daily_items)`)).rows[0]);

// --- 1. legacy cache: no evidence, honest nulls, stale ---
{
  const f = await fresh();
  const src = nowMs - 25 * HOUR;
  await f.client.execute({ sql: 'INSERT INTO readiness_tip_snapshot VALUES (1,?,?,?,?)',
    args: [JSON.stringify(advice(7, '2026-12-09')), src, src, nowMs] });
  const d = await dash(Actions, f.owner());
  check('legacy: tip still shown with its real data date', d.readiness_tip.advice_date === '2026-12-09' && d.readiness_tip.score === 7);
  check('legacy: idle, attempt/success null (not derived from date/updated_at)',
    d.readiness_sync.status === 'idle' && d.readiness_sync.last_attempt_at === null && d.readiness_sync.last_success_at === null && d.readiness_sync.task_id === null);
  check('legacy: yesterday data date is stale', d.readiness_sync.stale === true);
  check('legacy: read created no state row', (await stateRow(f.client)) === null);
}

// --- 2. success, double click reuse, privacy, idempotency ---
async function successFlow(A) {
  const f = await fresh();
  const t0 = nowMs;
  const r1 = await A.refreshReadinessTip.handler(f.owner(), {});
  const r2 = await A.refreshReadinessTip.handler(f.owner(), {});
  const dRun = await dash(A, f.owner());
  const dAnon = await dash(A, f.anon());
  const dGuest = await dash(A, f.guest());
  const attempt = f.attemptOf(0);
  const bodyBefore = await bodyCounts(f.client);
  nowMs += 2 * MIN;
  const src = t0 + 30_000;
  const cb = await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(8.5), source_updated_at: iso(src), attempt_id: attempt });
  const d = await dash(A, f.owner());
  nowMs += 5 * MIN;
  const again = await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(8.5), source_updated_at: iso(src), attempt_id: attempt });
  const d2 = await dash(A, f.owner());
  return { f, t0, r1, r2, dRun, dAnon, dGuest, attempt, bodyBefore, src, cb, d, again, d2 };
}
{
  const x = await successFlow(Actions);
  check('double click: one spawn, same task reused', x.f.spawns.length === 1 && x.r1.task_id === 'task-1' && x.r2.task_id === 'task-1' && x.r2.accepted);
  check('running: persistent status/attempt time, success still null',
    x.dRun.readiness_sync.status === 'running' && x.dRun.readiness_sync.last_attempt_at === iso(x.t0) && x.dRun.readiness_sync.last_success_at === null);
  check('privacy: viewer-less dashboard gets state but task_id null', x.dAnon.readiness_sync.status === 'running' && x.dAnon.readiness_sync.task_id === null);
  check('privacy: present non-owner dashboard forbidden, no state', x.dGuest.forbidden === true && x.dGuest.readiness_sync === undefined);
  check('spawn prompt binds attempt + expects save action',
    x.f.spawns[0].opts.expectsAction === 'saveReadinessTip' && x.f.spawns[0].prompt.includes(x.attempt));
  check('success: applied, success instant = callback, attempt kept',
    x.cb.outcome === 'applied' && x.d.readiness_sync.status === 'success'
    && x.d.readiness_sync.last_success_at === iso(x.t0 + 2 * MIN) && x.d.readiness_sync.last_attempt_at === iso(x.t0)
    && x.d.readiness_tip.advice_date === '2026-12-10' && x.d.readiness_sync.stale === false);
  check('idempotent re-delivery: duplicate, success time unmoved',
    x.again.outcome === 'duplicate' && x.d2.readiness_sync.last_success_at === iso(x.t0 + 2 * MIN));
  check('advice never touches workouts/sets/plan', (await bodyCounts(x.f.client)) === x.bodyBefore);
}
// concurrent double click
{
  const f = await fresh();
  const [a, b] = await Promise.all([
    Actions.refreshReadinessTip.handler(f.owner(), {}),
    Actions.refreshReadinessTip.handler(f.owner(), {}),
  ]);
  check('concurrent double click: exactly one spawn, both accepted',
    f.spawns.length === 1 && a.accepted && b.accepted, `spawns=${f.spawns.length}`);
}

// --- 3. failures preserve last success (single-source partial success) ---
async function seededSuccess(A) {
  const f = await fresh();
  const t0 = nowMs;
  await A.refreshReadinessTip.handler(f.owner(), {});
  nowMs += MIN;
  await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(8.5), source_updated_at: iso(t0 + 1000), attempt_id: f.attemptOf(0) });
  return { f, successAt: iso(t0 + MIN), src: t0 + 1000, cache: JSON.stringify(await cacheRow(f.client)) };
}
{
  const { f, successAt, cache } = await seededSuccess(Actions);
  const preserved = async label => {
    const d = await dash(Actions, f.owner());
    check(`${label}: error, last advice + success time preserved, body readable`,
      d.readiness_sync.status === 'error' && d.readiness_sync.last_success_at === successAt
      && d.readiness_tip.score === 8.5 && d.forbidden === false
      && JSON.stringify(await cacheRow(f.client)) === cache && !!d.readiness_sync.error);
    return d;
  };
  nowMs += HOUR;
  await Actions.refreshReadinessTip.handler(f.owner(), {});
  await Actions.saveReadinessTip.handler(f.anon(), { advice: null, source_updated_at: iso(nowMs), attempt_id: f.attemptOf(1), failure_reason: 'source_unavailable' });
  await preserved('source failure');
  nowMs += HOUR;
  await Actions.refreshReadinessTip.handler(f.owner(), {});
  await Actions.saveReadinessTip.handler(f.anon(), { advice: null, source_updated_at: iso(nowMs), attempt_id: f.attemptOf(2) });
  await preserved('no advice this read');
  nowMs += HOUR;
  await Actions.refreshReadinessTip.handler(f.owner(), {});
  const bad = { ...advice(9), tier: 'recovery' };
  const badRes = await Actions.saveReadinessTip.handler(f.anon(), { advice: bad, source_updated_at: iso(nowMs), attempt_id: f.attemptOf(3) });
  check('invalid callback rejected', badRes.ok === false);
  await preserved('invalid callback');
  nowMs += HOUR;
  f.setSpawn('throw');
  const r = await Actions.refreshReadinessTip.handler(f.owner(), {});
  f.setSpawn('ok');
  const d = await preserved('spawn failure');
  check('spawn failure: not accepted, no raw exception leaked',
    r.accepted === false && !JSON.stringify(d.readiness_sync).includes('secret'));
  // retry after error succeeds with a fresh attempt
  nowMs += HOUR;
  await Actions.refreshReadinessTip.handler(f.owner(), {});
  const cb = await Actions.saveReadinessTip.handler(f.anon(),
    { advice: advice(9), source_updated_at: iso(nowMs), attempt_id: f.attemptOf(f.spawns.length - 1) });
  check('retry after failures applies newer advice', cb.outcome === 'applied' && (await dash(Actions, f.owner())).readiness_tip.score === 9);
}

// --- 4. timeout + late callback; 5. attempt binding + version guard ---
async function timeoutFlow(A) {
  const { f, successAt, cache } = await seededSuccess(A);
  nowMs += HOUR;
  await A.refreshReadinessTip.handler(f.owner(), {});
  const attempt = f.attemptOf(1);
  nowMs += 10 * MIN;
  const d = await dash(A, f.owner());
  const late = await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(3), source_updated_at: iso(nowMs), attempt_id: attempt });
  return { f, successAt, cache, d, late };
}
{
  const x = await timeoutFlow(Actions);
  check('timeout: 10min no callback -> retryable error, success preserved',
    x.d.readiness_sync.status === 'error' && x.d.readiness_sync.error.includes('10 分钟') && x.d.readiness_sync.last_success_at === x.successAt);
  check('late callback after timeout: ignored, cache unmoved',
    x.late.outcome === 'ignored' && JSON.stringify(await cacheRow(x.f.client)) === x.cache);
  const r = await Actions.refreshReadinessTip.handler(x.f.owner(), {});
  check('timeout is safely retryable (new spawn)', r.accepted && x.f.spawns.length === 3);
}
async function bindingFlow(A) {
  const { f, successAt, src, cache } = await seededSuccess(A);
  const oldAttempt = f.attemptOf(0);
  nowMs += HOUR;
  await A.refreshReadinessTip.handler(f.owner(), {});
  const cur = f.attemptOf(1);
  const before = JSON.stringify(await stateRow(f.client));
  const oldCb = await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(2), source_updated_at: iso(nowMs + HOUR), attempt_id: oldAttempt });
  const noId = await A.saveReadinessTip.handler(f.anon(),
    { advice: advice(2), source_updated_at: iso(nowMs + HOUR) });
  return { f, successAt, src, cache, cur, before, oldCb, noId };
}
{
  const x = await bindingFlow(Actions);
  check('old attempt late callback: ignored even with newer source, zero writes',
    x.oldCb.outcome === 'ignored' && JSON.stringify(await stateRow(x.f.client)) === x.before
    && JSON.stringify(await cacheRow(x.f.client)) === x.cache);
  check('missing attempt_id (pre-L1): ignored, current attempt unsettled',
    x.noId.outcome === 'ignored' && (await stateRow(x.f.client)).status === 'running');
  // current attempt but older source version: guard holds
  const older = await Actions.saveReadinessTip.handler(x.f.anon(),
    { advice: advice(2), source_updated_at: iso(x.src - 1000), attempt_id: x.cur });
  const d = await dash(Actions, x.f.owner());
  check('version guard: older read not applied, error, success preserved',
    older.outcome === 'ignored' && d.readiness_sync.status === 'error'
    && d.readiness_sync.last_success_at === x.successAt && d.readiness_tip.score === 8.5);
  // same-version identical re-read: duplicate confirmation succeeds
  nowMs += HOUR;
  await Actions.refreshReadinessTip.handler(x.f.owner(), {});
  const dup = await Actions.saveReadinessTip.handler(x.f.anon(),
    { advice: advice(8.5), source_updated_at: iso(x.src), attempt_id: x.f.attemptOf(2) });
  const d2 = await dash(Actions, x.f.owner());
  check('same-version duplicate: success, success time moves, cache same',
    dup.outcome === 'duplicate' && d2.readiness_sync.status === 'success'
    && d2.readiness_sync.last_success_at === iso(nowMs) && JSON.stringify(await cacheRow(x.f.client)) === x.cache);
}

// --- 5b. stale is the DATA date, not the sync instant ---
{
  const f = await fresh();
  await Actions.refreshReadinessTip.handler(f.owner(), {});
  await Actions.saveReadinessTip.handler(f.anon(),
    { advice: advice(6, '2026-12-07'), source_updated_at: iso(nowMs), attempt_id: f.attemptOf(0) });
  const d = await dash(Actions, f.owner());
  check('old data just synced: still stale, success time is now',
    d.readiness_sync.stale === true && d.readiness_sync.status === 'success' && d.readiness_tip.advice_date === '2026-12-07');
  const f2 = await fresh();
  await Actions.refreshReadinessTip.handler(f2.owner(), {});
  const noDate = advice(6); delete noDate.date;
  await Actions.saveReadinessTip.handler(f2.anon(),
    { advice: noDate, source_updated_at: iso(nowMs), attempt_id: f2.attemptOf(0) });
  const d2 = await dash(Actions, f2.owner());
  check('missing data date: unknown, not stale-by-sync-time',
    d2.readiness_tip.advice_date === null && d2.readiness_sync.stale === false);
}

// --- 6. forbidden zero writes ---
{
  const f = await fresh();
  const r = await Actions.refreshReadinessTip.handler(f.guest(), {});
  const s = await Actions.saveReadinessTip.handler(f.guest(), { advice: advice(), source_updated_at: iso(nowMs), attempt_id: 'x' });
  check('non-owner refresh/save forbidden, zero rows written',
    r.forbidden && s.outcome === 'forbidden' && (await stateRow(f.client)) === null && (await cacheRow(f.client)) === null && f.spawns.length === 0);
}

// --- 7. client: persistent-state polling + three times + symbols ---
{
  const client = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
  check('client: no fixed 20s fake-completion timer', !client.includes('20000'));
  check('client: polls only while stored state is running',
    client.includes('readiness_sync?.status === "running" ? 3000 : false'));
  check('client: data date / last success / attempt shown apart, unknown honest',
    ['数据日期：', '最后成功同步：', '本次尝试时间', '上次尝试时间', '"未知"'].every(t => client.includes(t)));
  check('client: symbol+text states and 24h stale line',
    ['⟳ 同步状态', '✓ 同步状态', '✕ 同步状态', '⚠ 这条建议的数据已超过 24 小时'].every(t => client.includes(t)));
}

// --- 8. mutation flips (real mutated handler copies) ---
{
  const srcText = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
  const mutants = [
    ['attempt binding removed', 'state.attemptId !== args.attempt_id', 'false',
      async A => { const x = await bindingFlow(A); return JSON.stringify(await stateRow(x.f.client)) !== x.before || JSON.stringify(await cacheRow(x.f.client)) !== x.cache; }],
    ['timeout effectively disabled', 'READINESS_SYNC_TIMEOUT_MS = 10 * 60_000', 'READINESS_SYNC_TIMEOUT_MS = 999999 * 60_000',
      async A => (await timeoutFlow(A)).d.readiness_sync.status === 'running'],
    ['failure clears last success', '...(settle.status === "success" ? { lastSuccessAt: new Date(settle.nowMs) } : {})',
      'lastSuccessAt: settle.status === "success" ? new Date(settle.nowMs) : null',
      async A => {
        const { f } = await seededSuccess(A);
        nowMs += HOUR;
        await A.refreshReadinessTip.handler(f.owner(), {});
        await A.saveReadinessTip.handler(f.anon(), { advice: null, source_updated_at: iso(nowMs), attempt_id: f.attemptOf(1), failure_reason: 'source_unavailable' });
        return (await dash(A, f.owner())).readiness_sync.last_success_at === null;
      }],
  ];
  for (const [i, [name, from, to, flips]] of mutants.entries()) {
    check(`mutant anchor present: ${name}`, srcText.includes(from));
    const path = new URL(`./server/src/.mutant-readiness-sync-${i}.ts`, import.meta.url);
    writeFileSync(path, srcText.replace(from, to));
    try {
      const M = await import(path.href);
      check(`mutation flips invariant: ${name}`, await flips(M.Actions));
    } finally { rmSync(path, { force: true }); }
  }
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
