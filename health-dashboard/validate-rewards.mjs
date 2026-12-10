// CWEB-MVP-001·S3 personal rewards validation, extended by
// CWEB-REDEEM-SAFE-001 (atomic redemption adjudication) and the S3
// 余项 (next-reward goal + balance three-state), and by the
// REDEEM-SAFE follow-up (per-request completion proof, whole-scope
// pin verification, reconciliation-gated redemption, truly
// read-only snapshot, journal rebuildability). Runs the REAL
// production handler cores (handleGetRewards /
// handleSaveReward / handleRedeemReward / handleGetRedemptionReceipt
// / handleSetRewardGoal
// and their callees — settleGame, saveGameProfile, loadGameStateRow,
// the ledger writers) extracted verbatim from server/src/actions.ts,
// against a real in-memory SQLite database built by applying this
// artifact's own migrations in order, with the production schema
// evaluated from server/src/schema.ts. Covers the S3 acceptance
// matrix: owner gate matrix (owner / guest / no viewer — the L0.1
// sync-channel exception must NOT open rewards), reward create/edit
// with revision increments, insufficient-funds zero-write rejection,
// stale price / stale reward revision / stale balance version
// rejections (zero writes), a successful atomic redemption (deduct +
// watermark + ledger flow + receipt snapshot in one batch), replay
// with the same requestId + same content returning the original
// receipt without a second charge, same-key different-content
// conflict, price edits never rewriting an old receipt, a second
// same-day redemption accumulating into one ledger flow row, missing
// sources keeping list + receipts readable, and a late source revision
// neither deleting the receipt nor re-pricing it (and never posing
// the redemption day as settled-through). The REDEEM-SAFE extension
// adds: failure injection at the batch and at each inner write point
// (only the fully old state or the same-key-recoverable committed
// state survives), a lost response after the commit landed, different-
// key concurrency (at most one success, exact balance), same-key
// concurrency (exactly one charge, one receipt), price AND balance
// changes landing after the final pre-read (old confirmation
// rejected, fresh preview charges the new values exactly), the
// receipt proving the actual deduction/watermark/flow, preservation
// of a seeded legacy half-completed state (never silently rewritten),
// and the goal matrix (gates, persistence across reopen, failed save
// keeps the previous goal, rename/reprice reads current values while
// old receipts keep snapshots, goal readable with sources missing).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const serverSrc = readFileSync(new URL('./server/src/actions.ts', import.meta.url), 'utf8');
const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');
const schemaSrc = readFileSync(new URL('./server/src/schema.ts', import.meta.url), 'utf8');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}
function matchDelim(s, start, open, close) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) { depth--; if (depth === 0) return i; }
  }
  throw new Error('unbalanced delimiters');
}
function extractConst(source, name) {
  const idx = source.search(new RegExp(`const ${name}(?![A-Za-z0-9_])`));
  if (idx < 0) throw new Error(`const ${name} not found`);
  let depth = 0;
  for (let i = idx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ';' && depth === 0) return source.slice(idx, i + 1);
  }
  throw new Error(`const ${name} unterminated`);
}
function findBodyStart(source, closeParen) {
  let angle = 0, paren = 0, bracket = 0;
  for (let i = closeParen + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '=' && source[i + 1] === '>') { i++; continue; }
    if (ch === '<') angle++;
    else if (ch === '>') angle--;
    else if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '{' && angle === 0 && paren === 0 && bracket === 0) {
      let prev = i - 1;
      while (prev > closeParen && /\s/.test(source[prev])) prev--;
      if (source[prev] === ':') { i = matchDelim(source, i, '{', '}'); continue; }
      return i;
    }
  }
  throw new Error('handler body not found');
}
function extractHandlerFunction(source, name) {
  const match = new RegExp(`(async )?function ${name}\\(`).exec(source);
  if (!match) throw new Error(`handler function ${name} not found`);
  const openParen = source.indexOf('(', match.index);
  const closeParen = matchDelim(source, openParen, '(', ')');
  const bodyStart = findBodyStart(source, closeParen);
  const bodyEnd = matchDelim(source, bodyStart, '{', '}');
  return source.slice(match.index, bodyEnd + 1);
}

// ------------------------------------------------------------ source checks
check('source: schema carries the rewards + redemptions tables',
  schemaSrc.includes('export const gameRewards = sqliteTable("game_rewards"')
  && schemaSrc.includes('export const gameRewardRedemptions = sqliteTable("game_reward_redemptions"')
  && schemaSrc.includes('requestId: text("request_id").notNull().unique()'));
check('source: schema carries the additive next-reward goal preference (rewardId only)',
  schemaSrc.includes('export const gameRewardGoal = sqliteTable("game_reward_goal"'));
check('source: ledger category enum includes reward_redeem',
  schemaSrc.includes('"reward_redeem"') && serverSrc.includes('const gameCategorySchema = z.enum(["steps", "sleep", "strength", "quest_steps", "daily_task", "reward_redeem"])'));
const migration0013 = './drizzle/0013_add_game_rewards_and_redemptions.sql';
check('source: migration 0013 creates both tables and the unique request_id index',
  existsSync(new URL(migration0013, import.meta.url))
  && readFileSync(new URL(migration0013, import.meta.url), 'utf8').includes('CREATE TABLE `game_rewards`')
  && readFileSync(new URL(migration0013, import.meta.url), 'utf8').includes('CREATE TABLE `game_reward_redemptions`')
  && readFileSync(new URL(migration0013, import.meta.url), 'utf8').includes('CREATE UNIQUE INDEX `game_reward_redemptions_request_id_unique`'));
const migration0014 = './drizzle/0014_add_game_reward_goal.sql';
check('source: migration 0014 additively creates the goal table (no existing table touched)',
  existsSync(new URL(migration0014, import.meta.url))
  && readFileSync(new URL(migration0014, import.meta.url), 'utf8').includes('CREATE TABLE `game_reward_goal`')
  && !/ALTER TABLE|DROP TABLE|DELETE FROM/.test(readFileSync(new URL(migration0014, import.meta.url), 'utf8')));
check('source: redemption books its flow into the shared ledger (reward_redeem, detail = reward id, negative gold)',
  serverSrc.includes("'reward_redeem'") && serverSrc.includes('${String(freshReward.id)}') && serverSrc.includes('${-args.price}'));
check('source: settled-through MAX excludes reward_redeem rows',
  serverSrc.includes("<> 'reward_redeem' THEN"));
check('source: redeem handler checks the replay before any write and pins before settling',
  serverSrc.indexOf('const existing = await loadRedemptionByRequestId(ctx, args.requestId);') > 0
  && serverSrc.indexOf('const existing = await loadRedemptionByRequestId(ctx, args.requestId);') < serverSrc.indexOf('// (2) Pre-validation against stored state')
  && serverSrc.indexOf('// (2) Pre-validation against stored state') < serverSrc.indexOf('// (4) The redemption itself, as ONE atomic batch'));
check('source: the redemption commit is a single atomic batch (guarded receipt insert + chained CAS deduction + changes()-gated ledger flow)',
  serverSrc.includes('db.batch([receiptInsert, casDeduction, ledgerInsert])')
  && serverSrc.includes('const receiptInsert = db.insert(schema.gameRewardRedemptions).select(sql`')
  && serverSrc.includes('const ledgerInsert = db.insert(schema.gameSettlements).select(sql`')
  && serverSrc.includes('COALESCE(${schema.gameState.revision}, 0) = ${readRevision}')
  && serverSrc.includes('EXISTS (SELECT 1 FROM ${schema.gameRewards}')
  && serverSrc.includes('EXISTS (SELECT 1 FROM ${schema.gameRewardRedemptions} WHERE ${schema.gameRewardRedemptions.requestId} = ${args.requestId})')
  && serverSrc.includes('(SELECT changes()) > 0'));
check('source: the redeem handler never writes a receipt ahead of the deduction and never floors the balance',
  !extractHandlerFunction(serverSrc, 'handleRedeemReward').includes('onConflictDoNothing().returning({ id: schema.gameRewardRedemptions.id })')
  && !extractHandlerFunction(serverSrc, 'handleRedeemReward').includes('Math.max(0'));
check('source: reward actions are wired with the strict owner gate only (no sync-channel exception)',
  serverSrc.includes('handler: handleGetRewards') && serverSrc.includes('handler: handleRedeemReward')
  && serverSrc.includes('handler: handleSetRewardGoal')
  && !/handle(Redeem|Save)Reward[\s\S]{0,200}isOwnerOrSyncChannel/.test(serverSrc)
  && !/handleSetRewardGoal[\s\S]{0,200}isOwnerOrSyncChannel/.test(serverSrc));
check('source: client states the receipt-only proof and the no-purchase line',
  clientSrc.includes('兑换只记个人回执，不代购、不下单') && clientSrc.includes('只证明金币已兑换，不证明现实奖励已经享用'));
check('source: client carries the unconfirmed-result state resolved by the same requestId',
  clientSrc.includes('兑换结果未确认') && clientSrc.includes('用同一请求重试兑换') && clientSrc.includes('api.getRedemptionReceipt'));
check('source: client treats typed busy as unconfirmed (identity kept), never as a plain rejection',
  clientSrc.includes('result.status === "busy"') && clientSrc.includes('setStage({ kind: "unconfirmed", draft, lookupNote: result.message })'));
check('source: client persists the pending redemption identity across reopens and never re-keys it',
  clientSrc.includes('PENDING_REDEMPTION_KEY') && clientSrc.includes('loadPendingRedemption') && clientSrc.includes('storePendingRedemption(draft)') && clientSrc.includes('继续确认'));
check('source: a not-found lookup says 未确认 and never claims the gold did not move',
  clientSrc.includes('结果仍未确认') && !clientSrc.includes('它没有入账'));
check('source: client shows the shortfall as text, never color alone',
  clientSrc.includes('还差 ${numberLabel(shortfall)} 金币'));
check('source: client keeps the three balance states distinct (还差 N / 可兑换 / 余额暂不可核实) and pauses writes when unverified',
  clientSrc.includes('余额暂不可核实') && clientSrc.includes('✓ 可兑换') && clientSrc.includes('暂时不能发起兑换')
  && clientSrc.includes('const balanceVerified = !!data && data.ok'));
check('source: client offers 设为下一奖励 per reward, the character-screen goal strip, and the receipt goal choices',
  clientSrc.includes('设为下一奖励') && clientSrc.includes('选一项你想先实现的奖励')
  && clientSrc.includes('<NextRewardGoal />') && clientSrc.includes('查看奖励')
  && clientSrc.includes('保留该目标') && clientSrc.includes('选择下一项')
  && clientSrc.includes('api.setRewardGoal'));

// ------------------------------------------ REDEEM-SAFE follow-up checks
const migration0015 = './drizzle/0015_add_redemption_completion_proof.sql';
check('source: migration 0015 additively adds the per-request completion proof column (no existing table rebuilt)',
  existsSync(new URL(migration0015, import.meta.url))
  && readFileSync(new URL(migration0015, import.meta.url), 'utf8').includes('ALTER TABLE `game_reward_redemptions` ADD `completion_proof` integer')
  && !/DROP TABLE|DELETE FROM/.test(readFileSync(new URL(migration0015, import.meta.url), 'utf8')));
check('source: schema carries the completion proof and the receipt maps it to a verification state (never inferred)',
  schemaSrc.includes('completionProof: integer("completion_proof")')
  && serverSrc.includes('verification: row.completionProof !== null ? "verified" : "unverified"')
  && serverSrc.includes('status: "unverified"'));
check('source: the atomic batch receipt insert records the completion proof (the watermark the batch itself produces)',
  serverSrc.includes('${nowMs}, ${watermarkAfter}'));
check('source: the read-only snapshot handler performs no settlement, no profile save, no batch, and no task spawn',
  (() => {
    const body = extractHandlerFunction(serverSrc, 'handleGetRewardsSnapshot');
    return !body.includes('settleGame') && !body.includes('saveGameProfile')
      && !body.includes('spawnTask') && !body.includes('.batch(') && !body.includes('db.update') && !body.includes('db.insert');
  })());
check('source: the snapshot action is wired separately from the settle-on-read getRewards',
  serverSrc.includes('handler: handleGetRewardsSnapshot') && serverSrc.includes('getRewardsSnapshot: defineAction({'));
check('source: redeem revalidates the pin after the ledger SUM read and gates on settle failure / post-settle reconciliation',
  serverSrc.includes('const pinCheck = await loadGameStateRow(ctx);')
  && serverSrc.includes('pinCheck.revision !== pin.revision')
  && serverSrc.includes('return redemptionBusyResult(')
  && serverSrc.includes('afterSettle.profile.goldLedgerSum !== settledLedgerGoldSum')
  && serverSrc.indexOf('const pinCheck = await loadGameStateRow(ctx);') > serverSrc.indexOf('const storedLedgerTotals = await db.select(')
  && serverSrc.indexOf('const pinCheck = await loadGameStateRow(ctx);') < serverSrc.indexOf('// (4) The redemption itself, as ONE atomic batch'));
check('source: the commit loop base starts at the commit base (pin advanced only by own settle), not at null',
  serverSrc.includes('let lastAttemptRead: { revision: number; gold: number; goldLedgerSum: number | null } = { revision: commitBase.revision, gold: commitBase.gold, goldLedgerSum: commitBase.goldLedgerSum };')
  && serverSrc.includes('row.revision !== lastAttemptRead.revision'));
check('source: client 只读重查 goes through the genuinely read-only snapshot action (both buttons)',
  clientSrc.includes('api.getRewardsSnapshot({})')
  && (clientSrc.match(/recheckStoredRewards\(queryClient\)/g) ?? []).length >= 2);
check('source: client openPreview routes a pending intent back into its unconfirmed flow before any fresh read or new key',
  (() => {
    const start = clientSrc.indexOf('const openPreview = async');
    const slice = clientSrc.slice(start, start + 3400);
    return slice.includes('loadPendingRedemption()') && slice.includes('kind: "unconfirmed", draft: pending')
      && slice.indexOf('loadPendingRedemption()') < slice.indexOf('newRewardRequestId()');
  })());
check('source: client submit never overwrites a different pending recovery identity',
  clientSrc.includes('if (!existing || existing.requestId === draft.requestId) storePendingRedemption(draft);'));
check('source: client labels receipt verification as text (✓ 已完成 / ▲ 未核实), never color alone',
  clientSrc.includes('"✓ 已完成" : "▲ 未核实（无逐笔完成证明）"')
  && clientSrc.includes('未核实 · 历史回执')
  && clientSrc.includes('result.status === "unverified"'));

// --------------------------------- REDEEM-SAFE P0-1/P0-2 + S3 recovery checks
check('source: settleGame returns the state its own CAS save committed (revision/balance/watermark + the SUM it reconciled against)',
  serverSrc.includes('committedRevision: row.revision + 1')
  && serverSrc.includes('committedGold: profile.gold')
  && serverSrc.includes('committedGoldLedgerSum: profile.goldLedgerSum')
  && serverSrc.includes('committedLedgerGoldSum: ledgerGoldSum'));
check('source: redeem commitBase is built ONLY from the settlement return value — the afterSettle re-read never feeds it',
  serverSrc.includes('commitBase = { revision: settled.committedRevision, gold: settled.committedGold, goldLedgerSum: settled.committedGoldLedgerSum };')
  && !extractHandlerFunction(serverSrc, 'handleRedeemReward').includes('commitBase = { revision: afterSettle.revision'));
check('source: every terminal rejection in redeem passes the durable receipt arbitration first (resolveCommittedReceipt)',
  (() => {
    const body = extractHandlerFunction(serverSrc, 'handleRedeemReward');
    return (body.match(/const resolved = await resolveCommittedReceipt\(ctx, args\);/g) ?? []).length >= 6
      && body.includes('if (resolved) return resolved;');
  })());
check('source: client clearPending is compare-by-requestId (redeem and lookup callbacks clear only their own intent)',
  clientSrc.includes('const clearPending = (requestId: string) => {')
  && clientSrc.includes('if (existing && existing.requestId === requestId) storePendingRedemption(null);')
  && clientSrc.includes('clearPending(draft.requestId);')
  && clientSrc.includes('clearPending(requestId);'));
check('source: client re-checks the pending identity at send time and never sends over a different stored intent',
  clientSrc.includes('class PendingBlockedError extends Error')
  && clientSrc.includes('if (existing && existing.requestId !== draft.requestId) throw new PendingBlockedError(existing);')
  && clientSrc.includes('error instanceof PendingBlockedError'));
check('source: character screen renders the pending strip (original name + fixed price + 未确认 text) above the goal, with a same-key 继续确认 route into the panel',
  clientSrc.includes('先确认这笔兑换')
  && clientSrc.includes('pendingIntent.name')
  && clientSrc.includes('结果未确认')
  && (clientSrc.match(/OPEN_PENDING_REDEMPTION_EVENT/g) ?? []).length >= 3
  && clientSrc.includes('window.dispatchEvent(new Event(OPEN_PENDING_REDEMPTION_EVENT))')
  && clientSrc.includes('window.addEventListener(OPEN_PENDING_REDEMPTION_EVENT, openPending)'));
check('source: settleGame carries the optional pin guard and verifies the chain head on every attempt read (first read and CAS retries alike)',
  serverSrc.includes('todayLA: string, pinGuard?: { revision: number; gold: number; goldLedgerSum: number | null }')
  && serverSrc.includes('let chainHead: { revision: number; gold: number; goldLedgerSum: number | null } | null = pinGuard ?? null;')
  && serverSrc.includes('if (chainHead !== null && (row.revision !== chainHead.revision || row.profile.gold !== chainHead.gold || row.profile.goldLedgerSum !== chainHead.goldLedgerSum))')
  && serverSrc.includes('throw settlementPinMovedError();')
  && serverSrc.includes('if (chainHead !== null) chainHead = { revision: row.revision + 1, gold: profile.gold, goldLedgerSum: profile.goldLedgerSum };'));
check('source: only the redeem settle is pin-bound — unguarded read settles (getRewards / getGameState) keep the absorbing CAS retry',
  serverSrc.includes('settled = await settleGame(ctx, health, strength, todayLA, pin);')
  && serverSrc.includes('await settleGame(ctx, health, strength, laTodayString());')
  && (serverSrc.match(/await settleGame\(ctx, health, strength, todayLA\)/g) ?? []).length >= 1);
check('source: a pin-moved settle abort is arbitrated against the durable receipt, then answered stale — never busy-swallowed, never charged',
  extractHandlerFunction(serverSrc, 'handleRedeemReward').includes('if (isSettlementPinMovedError(error))')
  && serverSrc.includes('error.name = "SettlementPinMovedError"'));
check('source: client storePendingRedemption dispatches the same-page changed event and the pending strip subscribes to it alongside cross-tab storage',
  clientSrc.includes('const PENDING_REDEMPTION_CHANGED_EVENT = "space4:pending-redemption-changed";')
  && clientSrc.includes('globalThis.dispatchEvent(new Event(PENDING_REDEMPTION_CHANGED_EVENT))')
  && clientSrc.includes('window.addEventListener(PENDING_REDEMPTION_CHANGED_EVENT, sync)')
  && clientSrc.includes('window.removeEventListener(PENDING_REDEMPTION_CHANGED_EVENT, sync)')
  && clientSrc.includes('window.addEventListener("storage", sync)'));
check('source: receipt 选择下一项 scrolls to the reward list and focuses the goal pick, keeping the saved goal',
  clientSrc.includes('const chooseNextGoal = () => {')
  && clientSrc.includes('onClick={chooseNextGoal}')
  && clientSrc.includes('id="game-rewards-list"')
  && clientSrc.includes('data-goal-pick="true"')
  && clientSrc.includes("button[data-goal-pick='true']"));

// ------------------------------------------------------------ harness
async function loadHarnessDeps() {
  try {
    return {
      orm: await import('drizzle-orm'),
      libsql: await import('drizzle-orm/libsql'),
      client: await import('@libsql/client'),
      core: await import('drizzle-orm/sqlite-core'),
      zod: await import('zod'),
    };
  } catch { /* fall back to the artifact install anchored at package.json */ }
  const artifactPkg = new URL('./package.json', import.meta.url);
  const { createRequire } = await import('node:module');
  const req = createRequire(artifactPkg);
  return { orm: req('drizzle-orm'), libsql: req('drizzle-orm/libsql'), client: req('@libsql/client'), core: req('drizzle-orm/sqlite-core'), zod: req('zod') };
}

async function buildHarness() {
  const deps = await loadHarnessDeps();
  const { eq, and, sql, desc, asc, lte } = deps.orm;
  const { drizzle } = deps.libsql;
  const { createClient } = deps.client;
  const core = deps.core;
  const z = deps.zod.z;
  const schemaCode = schemaSrc.replace(/^import[^;]+;/m, '').replace(/export const /g, 'const ');
  const schema = new Function('sqliteTable', 'integer', 'text', 'real', 'primaryKey',
    `${stripTypeScriptTypes(schemaCode)}\nreturn { healthSnapshot, strengthTrainingSnapshot, morningCheckin, readinessHistory, gameState, gameSettlements, gameRewards, gameRewardRedemptions, gameRewardGoal, syncLog };`)
    (core.sqliteTable, core.integer, core.text, core.real, core.primaryKey);
  const constNames = [
    'statusSchema', 'trendPointSchema', 'dailySchema', 'swimLapSchema', 'swimDetailSchema', 'workoutSchema', 'sleepHistorySchema',
    'strengthSetSchema', 'strengthExerciseSchema', 'strengthWorkoutSchema', 'strengthWeekSchema',
    'strengthTrainingSchema', 'fieldCoverageEntrySchema', 'fieldCoverageSchema', 'snapshotSchema', 'EMPTY_STRENGTH',
    'GAME_RULE_VERSION', 'GAME_XP_PER_LEVEL', 'GAME_POINTS_PER_LEVEL',
    'GAME_QUEST_TARGET_STEPS', 'GAME_QUEST_REWARD_XP', 'GAME_STRENGTH_SESSION_XP',
    'GAME_ATTR_XP_PCT_PER_POINT', 'GAME_ATTR_DOMAIN_CAP_PCT',
    'GAME_ATTRIBUTES', 'GAME_ATTRIBUTE_DOMAIN', 'GAME_EQUIPMENT', 'GAME_EQUIPMENT_BY_ID',
    'GAME_DAILY_TASKS', 'PROFILE_CAS_ATTEMPTS', 'SETTLE_PIN_MOVED_MESSAGE',
  ];
  const fnNames = [
    'isOwner', 'laTodayString', 'shiftDate', 'clamp', 'round', 'totalSleepHours', 'timeInBedHours',
    'normalizeStrengthSeries', 'normalizeHistorySeries', 'normalizeSleepSnapshot', 'derivedCoverageIncomplete', 'normalizeCoverageSnapshot', 'fieldCoverageStatus', 'fieldCoverageGated', 'normalizeStoredSnapshot', 'normalizeStoredStrength',
    'loadHealthSnapshot', 'loadStrengthSnapshot', 'effectiveStrength',
    'defaultGameProfile', 'parseGameProfile', 'loadGameStateRow', 'saveGameProfile',
    'allocatedPoints', 'unspentPoints', 'attrBonusPct', 'equippedDefs', 'equipBonusPct', 'boostedXp',
    'stepsXpFor', 'sleepXpFor', 'sleepStartOrderKey', 'selectMainSleep',
    'compareSourceVersions', 'sourceVersionSqlBefore', 'planLedgerAction', 'buildGamePlan',
    'bookLedgerRow', 'settleLedgerRow', 'evaluateDailyTasks', 'settleGame',
    'settlementPinMovedError', 'isSettlementPinMovedError', 'updateGameProfile', 'applyPurchase',
    'rewardItemFromRow', 'rewardReceiptFromRow', 'loadRedemptionByRequestId', 'loadRewardGoalId', 'sameRedemptionContent',
    'unverifiedReceiptResult', 'redemptionBusyResult', 'resolveCommittedReceipt',
    'handleGetRewards', 'handleGetRewardsSnapshot', 'handleSaveReward', 'handleRedeemReward', 'handleGetRedemptionReceipt', 'handleSetRewardGoal',
  ];
  const code = [
    ...constNames.map((n) => extractConst(serverSrc, n)),
    ...fnNames.map((n) => extractHandlerFunction(serverSrc, n)),
  ].join('\n');
  const fns = new Function('schema', 'eq', 'and', 'sql', 'desc', 'asc', 'lte', 'z',
    `${stripTypeScriptTypes(code)}\nreturn { handleGetRewards, handleGetRewardsSnapshot, handleSaveReward, handleRedeemReward, handleGetRedemptionReceipt, handleSetRewardGoal, settleGame, loadHealthSnapshot, loadGameStateRow, updateGameProfile, applyPurchase, GAME_EQUIPMENT_BY_ID };`)
    (schema, eq, and, sql, desc, asc, lte, z);
  const migrationFiles = readdirSync(new URL('./drizzle/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
  async function dbFromFiles(files) {
    const client = createClient({ url: ':memory:' });
    for (const file of files) {
      await client.executeMultiple(readFileSync(new URL(`./drizzle/${file}`, import.meta.url), 'utf8'));
    }
    return { client, db: drizzle(client) };
  }
  async function makeDb() {
    return dbFromFiles(migrationFiles);
  }
  return { ...fns, schema, makeDb, dbFromFiles, migrationFiles };
}

function laTodayString(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

let H = null;
let harnessError = null;
try {
  H = await buildHarness();
} catch (error) {
  harnessError = error;
}
check('harness: production reward handlers extracted and bound to a migration-built in-memory store',
  H !== null, harnessError ? String(harnessError?.message ?? harnessError) : '');

if (H) {
  const OWNER = { isOwner: true };
  const GUEST = { isOwner: false };
  const ctxFor = (db, viewer) => ({ viewer, db: () => db, invalidateQueries: () => {} });
  const TODAY = laTodayString();
  async function scenario(name, fn) {
    try { await fn(); }
    catch (error) { check(`scenario ${name}: runs to completion`, false, error instanceof Error ? error.message : String(error)); }
  }
  async function rawState(db) {
    const gs = await db.select().from(H.schema.gameState);
    const redemptions = await db.select().from(H.schema.gameRewardRedemptions);
    const ledger = await db.select().from(H.schema.gameSettlements);
    const redeemRows = ledger.filter((row) => row.category === 'reward_redeem');
    return {
      gold: gs[0]?.gold ?? null,
      revision: gs[0]?.revision ?? null,
      goldLedgerSum: gs[0]?.goldLedgerSum ?? null,
      redemptionCount: redemptions.length,
      redeemGoldSum: redeemRows.reduce((sum, row) => sum + row.gold, 0),
      redeemRowCount: redeemRows.length,
    };
  }
  async function seedFundedProfile(client, gold = 1000) {
    const now = Date.now();
    await client.execute({
      sql: 'INSERT INTO game_state (id, total_xp, settled_through_date, gold, gold_initialized, attrs_json, attr_points_earned, equipment_json, revision, gold_ledger_sum, created_at, updated_at) VALUES (1, 0, NULL, ?, 1, ?, 0, ?, 1, 0, ?, ?)',
      args: [gold, JSON.stringify({ strength: 0, endurance: 0, spirit: 0, stamina: 0 }), JSON.stringify({ owned: [], equipped: { weapon: null, armor: null, accessory: null } }), now, now],
    });
  }

  // ---------------------------------------------------------- gate matrix
  await scenario('owner gate matrix', async () => {
    const { db } = await H.makeDb();
    const guest = ctxFor(db, GUEST);
    const anon = ctxFor(db, undefined);
    const listGuest = await H.handleGetRewards(guest);
    check('gate: guest getRewards is forbidden with zero data',
      listGuest.forbidden === true && listGuest.rewards.length === 0 && listGuest.receipts.length === 0 && listGuest.balance === 0);
    const listAnon = await H.handleGetRewards(anon);
    check('gate: no-viewer getRewards is forbidden (no sync-channel exception for rewards)',
      listAnon.forbidden === true && listAnon.rewards.length === 0);
    const saveGuest = await H.handleSaveReward(guest, { id: null, name: 'x', price: 10 });
    const saveAnon = await H.handleSaveReward(anon, { id: null, name: 'x', price: 10 });
    check('gate: guest/no-viewer saveReward forbidden, nothing written',
      saveGuest.forbidden === true && saveAnon.forbidden === true
      && (await db.select().from(H.schema.gameRewards)).length === 0);
    const redeemGuest = await H.handleRedeemReward(guest, { requestId: 'gate-req-0001', rewardId: 1, rewardRevision: 1, price: 10, expectedBalanceVersion: 0 });
    const lookupGuest = await H.handleGetRedemptionReceipt(guest, { requestId: 'gate-req-0001' });
    const state = await rawState(db);
    check('gate: guest redeemReward forbidden and zero writes anywhere (no profile row, no receipt, no ledger flow)',
      redeemGuest.forbidden === true && redeemGuest.status === 'forbidden'
      && lookupGuest.forbidden === true && lookupGuest.found === false
      && state.redemptionCount === 0 && state.redeemRowCount === 0 && state.gold === null);
  });

  // ---------------------------------------------------------- main flow
  await scenario('reward CRUD, redemption, idempotency', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);

    const created = await H.handleSaveReward(owner, { id: null, name: ' 电影票 ', price: 300 });
    check('create: trims the name, starts at revision 1',
      created.ok === true && created.reward?.name === '电影票' && created.reward?.price === 300 && created.reward?.revision === 1);
    const rewardId = created.reward.id;
    const edited1 = await H.handleSaveReward(owner, { id: rewardId, name: '电影票（两张）', price: 450 });
    const edited2 = await H.handleSaveReward(owner, { id: rewardId, name: '电影票（两张）', price: 500 });
    check('edit: every save increments the revision (1 -> 2 -> 3) and stores the latest price',
      edited1.reward?.revision === 2 && edited1.reward?.price === 450
      && edited2.reward?.revision === 3 && edited2.reward?.price === 500 && edited2.reward?.name === '电影票（两张）');
    const blank = await H.handleSaveReward(owner, { id: null, name: '   ', price: 10 });
    const ghost = await H.handleSaveReward(owner, { id: 999, name: '不存在', price: 10 });
    check('create/edit guards: blank name and unknown id are typed non-ok with no row written',
      blank.ok === false && ghost.ok === false && (await db.select().from(H.schema.gameRewards)).length === 1);

    await seedFundedProfile(client, 1000);
    const list = await H.handleGetRewards(owner);
    const V = list.balanceVersion;
    check('list: saved balance and version come from the settled profile; missing source is stated, list still readable',
      list.forbidden === false && list.balance === 1000 && list.healthState === 'missing'
      && list.rewards.length === 1 && list.rewards[0]?.price === 500 && list.rewards[0]?.revision === 3);

    const pricey = await H.handleSaveReward(owner, { id: null, name: '贵重奖励', price: 2000 });
    const beforeIns = await rawState(db);
    const insufficient = await H.handleRedeemReward(owner, { requestId: 'req-insufficient-1', rewardId: pricey.reward.id, rewardRevision: 1, price: 2000, expectedBalanceVersion: V });
    const afterIns = await rawState(db);
    check('insufficient: typed rejection, zero writes (gold, revision, watermark, receipts, ledger all identical)',
      insufficient.status === 'insufficient_funds' && insufficient.receipt === null
      && JSON.stringify(beforeIns) === JSON.stringify(afterIns));

    const beforeStale = await rawState(db);
    const stalePrice = await H.handleRedeemReward(owner, { requestId: 'req-stale-price-1', rewardId, rewardRevision: 3, price: 450, expectedBalanceVersion: V });
    const staleRevision = await H.handleRedeemReward(owner, { requestId: 'req-stale-rev-001', rewardId, rewardRevision: 2, price: 500, expectedBalanceVersion: V });
    const staleVersion = await H.handleRedeemReward(owner, { requestId: 'req-stale-ver-001', rewardId, rewardRevision: 3, price: 500, expectedBalanceVersion: V + 99 });
    const afterStale = await rawState(db);
    check('stale: preview-then-edit price, old revision, and wrong balance version all reject as stale with zero writes',
      stalePrice.status === 'stale' && staleRevision.status === 'stale' && staleVersion.status === 'stale'
      && JSON.stringify(beforeStale) === JSON.stringify(afterStale));

    const REQ1 = 'req-redeem-main-01';
    const redeemed = await H.handleRedeemReward(owner, { requestId: REQ1, rewardId, rewardRevision: 3, price: 500, expectedBalanceVersion: V });
    check('redeem: success returns a real receipt with the snapshot (name/price/spent/balance-after/pinned version)',
      redeemed.status === 'redeemed' && redeemed.receipt !== null
      && redeemed.receipt.rewardName === '电影票（两张）' && redeemed.receipt.price === 500
      && redeemed.receipt.goldSpent === 500 && redeemed.receipt.balanceAfter === 500
      && redeemed.receipt.balanceVersion === V && redeemed.receipt.localDate === TODAY
      && redeemed.balance === 500);
    const storedProof = await client.execute({ sql: 'SELECT completion_proof FROM game_reward_redemptions WHERE request_id = ?', args: [REQ1] });
    check('proof: the batch recorded a per-request completion proof (the watermark it produced, -500) and the receipt reads verified',
      Number(storedProof.rows[0]?.completion_proof) === -500 && redeemed.receipt.verification === 'verified');
    const afterRedeem = await rawState(db);
    check('redeem: profile gold and watermark both drop by the price; one reward_redeem ledger flow of -500 (xp 0)',
      afterRedeem.gold === 500 && afterRedeem.goldLedgerSum === -500
      && afterRedeem.redeemGoldSum === -500 && afterRedeem.redeemRowCount === 1 && afterRedeem.redemptionCount === 1);
    const settledAgain = await H.settleGame(owner, null, null, TODAY);
    check('redeem: a later settlement does not re-credit or re-charge the spent gold (balance stays 500)',
      settledAgain.profile.gold === 500 && settledAgain.profile.goldLedgerSum === -500);

    const beforeReplay = await rawState(db);
    const replay = await H.handleRedeemReward(owner, { requestId: REQ1, rewardId, rewardRevision: 3, price: 500, expectedBalanceVersion: V });
    const afterReplay = await rawState(db);
    check('replay: same requestId + same content returns the original receipt (already_resolved), no second charge, zero writes',
      replay.status === 'already_resolved' && replay.receipt?.id === redeemed.receipt.id
      && replay.receipt?.verification === 'verified'
      && JSON.stringify(beforeReplay) === JSON.stringify(afterReplay));
    const conflictPrice = await H.handleRedeemReward(owner, { requestId: REQ1, rewardId, rewardRevision: 3, price: 501, expectedBalanceVersion: V });
    const conflictVersion = await H.handleRedeemReward(owner, { requestId: REQ1, rewardId, rewardRevision: 3, price: 500, expectedBalanceVersion: V + 1 });
    const afterConflict = await rawState(db);
    check('conflict: same requestId with different price or balance version is rejected, zero writes',
      conflictPrice.status === 'request_conflict' && conflictVersion.status === 'request_conflict'
      && JSON.stringify(beforeReplay) === JSON.stringify(afterConflict));

    const repriced = await H.handleSaveReward(owner, { id: rewardId, name: '电影票（改价版）', price: 200 });
    check('edit after redeem: the reward moves to revision 4 at the new price',
      repriced.ok === true && repriced.reward?.revision === 4 && repriced.reward?.price === 200);
    const oldReceipt = await H.handleGetRedemptionReceipt(owner, { requestId: REQ1 });
    check('receipt snapshot: the price edit never rewrites the issued receipt (name/price/spent/balance-after frozen)',
      oldReceipt.found === true && oldReceipt.receipt?.rewardName === '电影票（两张）'
      && oldReceipt.receipt?.price === 500 && oldReceipt.receipt?.goldSpent === 500 && oldReceipt.receipt?.balanceAfter === 500);
    const missingLookup = await H.handleGetRedemptionReceipt(owner, { requestId: 'req-never-existed' });
    check('lookup: an unknown requestId reports found=false (the unconfirmed-state resolution path)',
      missingLookup.forbidden === false && missingLookup.found === false && missingLookup.receipt === null);

    const list2 = await H.handleGetRewards(owner);
    const second = await H.handleRedeemReward(owner, { requestId: 'req-redeem-main-02', rewardId, rewardRevision: 4, price: 200, expectedBalanceVersion: list2.balanceVersion });
    const afterSecond = await rawState(db);
    check('second redemption: same reward again the same day accumulates into ONE ledger flow row (-700 total), balance 300',
      second.status === 'redeemed' && second.receipt?.balanceAfter === 300
      && afterSecond.gold === 300 && afterSecond.redeemGoldSum === -700 && afterSecond.redeemRowCount === 1
      && afterSecond.redemptionCount === 2);
    const finalList = await H.handleGetRewards(owner);
    check('list after redemptions: rewards and BOTH receipts remain readable with the settled balance (source still missing)',
      finalList.balance === 300 && finalList.receipts.length === 2 && finalList.rewards.length === 2
      && finalList.receipts[0]?.id === second.receipt.id && finalList.healthState === 'missing');
    check('list: batch-issued receipts read verified per-request in the list as well',
      finalList.receipts.every((receipt) => receipt.verification === 'verified'));
  });

  // ---------------------------------------------------------- source revision
  await scenario('late source revision keeps receipts intact', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    const makeSnapshot = (updatedAt, steps) => ({
      dataDate: '2026-10-01', updatedAt, timezone: 'America/Los_Angeles', coverageIncomplete: false,
      steps: { value: steps, baseline: 8000, usualMin: 5000, usualMax: 11000, distanceKm: 8, flights: 2, basalKcal: 1600, status: '正常' },
      restingHr: { value: 60, baseline: 60, usualMin: 55, usualMax: 65, status: '正常' },
      hrv: { value: 40, baseline: 40, usualMin: 30, usualMax: 50, status: '正常' },
      respiratoryRate: { value: 14, status: '正常' },
      sleep: { bedtime: '23:00', wakeTime: '07:00', inBedHours: 8, coreHours: 5, deepHours: 1.5, remHours: 1.5, awakeMinutes: 10, quality: 85, efficiency: 95, awakenings: 1, status: '正常' },
      morningReference: { date: '2026-10-02', hrvMs: 40, avgHrBpm: 60 },
      strengthTraining: { updatedAt: null, displayUnit: 'lb', workouts: [], weeklyTrend: [], note: '无' },
      workouts: { count7d: 0, baselinePerWeek: 2, note: '无' },
      trends: [{ date: '2026-10-01', stepCount: steps, restingHrBpm: 60, hrvMs: 40 }],
      historyDaily: [{ date: '2026-10-01', steps, activeKcal: 300, exerciseMinutes: 30, restingHr: 60, hrvMs: 40, respiratoryRate: 14, weightKg: 80, swimMeters: null, hrMax: 120 }],
      historyWorkouts: [],
      historySleeps: [{ date: '2026-10-02', start: '23:00', end: '07:00', totalHours: 8, coreHours: 5, deepHours: 1.5, remHours: 1.5, awakeMinutes: 10, quality: 85, awakenings: 1, efficiency: 95 }],
    });
    const seedSnapshot = async (snap) => {
      await client.execute({ sql: 'DELETE FROM health_snapshot', args: [] });
      await client.execute({
        sql: 'INSERT INTO health_snapshot (id, payload, source_updated_at, created_at, updated_at) VALUES (1, ?, ?, ?, ?)',
        args: [JSON.stringify(snap), Date.parse(snap.updatedAt), Date.now(), Date.now()],
      });
    };
    await seedSnapshot(makeSnapshot('2026-10-02T01:00:00.000Z', 20000));
    const funded = await H.handleGetRewards(owner);
    const G0 = funded.balance;
    check('funding: settlement over the seeded snapshot mints the saved balance (steps 20 + quest 10 + sleep 10 = 40)',
      funded.healthState === 'ok' && G0 === 40, `balance=${G0}`);
    const created = await H.handleSaveReward(owner, { id: null, name: '庆祝餐', price: 10 });
    const redeemed = await H.handleRedeemReward(owner, { requestId: 'req-revision-001', rewardId: created.reward.id, rewardRevision: 1, price: 10, expectedBalanceVersion: funded.balanceVersion });
    check('redeem before revision: succeeds against the settled balance',
      redeemed.status === 'redeemed' && redeemed.receipt?.balanceAfter === G0 - 10, `status=${redeemed.status}`);

    await seedSnapshot(makeSnapshot('2026-10-03T01:00:00.000Z', 3000));
    const revised = await H.handleGetRewards(owner);
    check('source revision: steps 20000 -> 3000 revises XP by -17 and the balance follows (40 - 10 - 17 = 13)',
      revised.balance === G0 - 27, `balance=${revised.balance}`);
    const receiptAfter = await H.handleGetRedemptionReceipt(owner, { requestId: 'req-revision-001' });
    check('source revision: the receipt is neither deleted nor re-priced (still 10 spent, balance-after frozen at issue time)',
      receiptAfter.found === true && receiptAfter.receipt?.goldSpent === 10 && receiptAfter.receipt?.balanceAfter === G0 - 10);
    const healthLoad = await H.loadHealthSnapshot(owner);
    const settled = await H.settleGame(owner, healthLoad.snapshot, null, TODAY);
    check('source revision: settled-through stays at the last settled source day, never the redemption day',
      settled.settledThroughDate === '2026-10-02', `through=${settled.settledThroughDate}`);
  });

  // -------------------------------------------- atomic commit (REDEEM-SAFE-001)
  function wrapDb(db, overrides) {
    return new Proxy(db, {
      get(t, p) {
        if (Object.prototype.hasOwnProperty.call(overrides, p)) return overrides[p];
        const v = t[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  }

  // Thenable gates for deterministic race injection: wrap a drizzle
  // builder/query chain so `cb` runs exactly once — gateBefore:
  // before the terminal query executes; gateAfter: after it
  // resolves. Chained builder calls (.set/.where/.from/.limit/…)
  // are re-wrapped so the gate survives to the awaited terminal.
  function gateWrap(q, cb, when) {
    let fired = false;
    const fire = async () => { if (!fired) { fired = true; await cb(); } };
    const wrap = (target) => new Proxy(target, {
      get(t, p) {
        if (p === 'then') {
          return (resolve, reject) => {
            void (async () => {
              if (when === 'before') { await fire(); return t; }
              const result = await t;
              await fire();
              return result;
            })().then(resolve, reject);
          };
        }
        const v = t[p];
        if (typeof v === 'function') {
          return (...args) => {
            const r = v.apply(t, args);
            return r && typeof r === 'object' && typeof r.then === 'function' ? wrap(r) : r;
          };
        }
        return v;
      },
    });
    return wrap(q);
  }
  const gateBefore = (q, cb) => gateWrap(q, cb, 'before');
  const gateAfter = (q, cb) => gateWrap(q, cb, 'after');

  await scenario('atomic commit: failure injection at the batch write point', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '原子测试', price: 60 });
    const list = await H.handleGetRewards(owner);
    const args = { requestId: 'req-atomic-fail-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    const failingDb = wrapDb(db, { batch: async () => { throw new Error('injected batch failure'); } });
    const failed = await H.handleRedeemReward(ctxFor(failingDb, OWNER), args);
    const stateAfterFail = await rawState(db);
    check('atomic: an injected batch failure returns busy (unconfirmed) and leaves the fully old state — no receipt, no flow, no deduction',
      failed.status === 'busy' && failed.receipt === null
      && stateAfterFail.gold === 100 && stateAfterFail.goldLedgerSum === 0
      && stateAfterFail.redemptionCount === 0 && stateAfterFail.redeemRowCount === 0, `status=${failed.status}`);
    const retry = await H.handleRedeemReward(owner, args);
    const state = await rawState(db);
    check('atomic: the same requestId retry after the failed commit succeeds exactly once',
      retry.status === 'redeemed' && state.gold === 40 && state.redemptionCount === 1 && state.redeemGoldSum === -60);
    check('atomic: the issued receipt proves the actual commit (balanceAfter == stored gold, watermark == ledger redeem sum, goldSpent == -flow)',
      retry.receipt !== null && retry.receipt.balanceAfter === state.gold
      && state.goldLedgerSum === state.redeemGoldSum && retry.receipt.goldSpent === -state.redeemGoldSum);
  });

  await scenario('atomic commit: failure injection at each inner write point rolls back everything', async () => {
    for (const [table, bak] of [['game_settlements', 'game_settlements_sab'], ['game_reward_redemptions', 'game_reward_redemptions_sab']]) {
      const { client, db } = await H.makeDb();
      const owner = ctxFor(db, OWNER);
      await seedFundedProfile(client, 100);
      const reward = await H.handleSaveReward(owner, { id: null, name: '写点注入', price: 60 });
      const list = await H.handleGetRewards(owner);
      const sabotageDb = wrapDb(db, {
        batch: async (stmts) => {
          await client.execute(`ALTER TABLE ${table} RENAME TO ${bak}`);
          try { return await db.batch(stmts); }
          finally { await client.execute(`ALTER TABLE ${bak} RENAME TO ${table}`); }
        },
      });
      const res = await H.handleRedeemReward(ctxFor(sabotageDb, OWNER), { requestId: `req-sabotage-${table}`, rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion });
      const state = await rawState(db);
      check(`atomic: breaking ${table} mid-commit leaves the fully old state (busy, gold 100, watermark 0, zero receipts, zero flows)`,
        res.status === 'busy' && state.gold === 100 && state.goldLedgerSum === 0
        && state.redemptionCount === 0 && state.redeemRowCount === 0, `status=${res.status}`);
    }
  });

  await scenario('atomic commit: response lost after the commit landed', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '丢响应', price: 60 });
    const list = await H.handleGetRewards(owner);
    const args = { requestId: 'req-lost-response', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    let committed = false;
    let dropReads = true;
    const lossyDb = wrapDb(db, {
      batch: async (stmts) => { const result = await db.batch(stmts); committed = true; return result; },
      select: (...a) => { if (committed && dropReads) throw new Error('response lost in transit'); return db.select(...a); },
    });
    const lost = await H.handleRedeemReward(ctxFor(lossyDb, OWNER), args);
    check('lost response: the handler reports busy (unconfirmed), never a false typed rejection',
      lost.status === 'busy' && lost.receipt === null, `status=${lost.status}`);
    dropReads = false;
    const stateAfterLoss = await rawState(db);
    const lookup = await H.handleGetRedemptionReceipt(owner, { requestId: 'req-lost-response' });
    const retry = await H.handleRedeemReward(owner, args);
    const state = await rawState(db);
    check('lost response: the commit had in fact landed once (gold 40, one -60 flow); lookup finds the receipt and the same-key retry returns it with no second charge',
      stateAfterLoss.gold === 40 && stateAfterLoss.redeemGoldSum === -60
      && lookup.found === true && retry.status === 'already_resolved'
      && retry.receipt?.id === lookup.receipt?.id
      && state.gold === 40 && state.redemptionCount === 1 && state.redeemGoldSum === -60);
  });

  await scenario('atomic commit: concurrent different keys cannot overdraw', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '并发奖励', price: 60 });
    const list = await H.handleGetRewards(owner);
    const base = { rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    const [r1, r2] = await Promise.all([
      H.handleRedeemReward(owner, { ...base, requestId: 'req-race-key-a01' }),
      H.handleRedeemReward(owner, { ...base, requestId: 'req-race-key-b01' }),
    ]);
    const statuses = [r1.status, r2.status];
    const state = await rawState(db);
    check('race different keys: exactly one success and one typed rejection; one receipt; gold exactly 40 (winner state), ledger -60, watermark -60 — no overdraft, no floor',
      statuses.filter((s) => s === 'redeemed').length === 1
      && statuses.every((s) => s === 'redeemed' || s === 'stale' || s === 'insufficient_funds' || s === 'busy')
      && state.redemptionCount === 1 && state.gold === 40 && state.redeemGoldSum === -60 && state.goldLedgerSum === -60,
      `statuses=${statuses.join(',')}`);
  });

  await scenario('atomic commit: concurrent same key charges exactly once', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '同键并发', price: 60 });
    const list = await H.handleGetRewards(owner);
    const args = { requestId: 'req-race-same-key', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    const [s1, s2] = await Promise.all([
      H.handleRedeemReward(owner, args),
      H.handleRedeemReward(owner, args),
    ]);
    const state = await rawState(db);
    check('race same key: both submits resolve to the SAME single receipt; exactly one deduction (gold 40, one -60 flow)',
      s1.receipt !== null && s2.receipt !== null && s1.receipt.id === s2.receipt.id
      && [s1.status, s2.status].every((s) => s === 'redeemed' || s === 'already_resolved')
      && state.redemptionCount === 1 && state.gold === 40 && state.redeemGoldSum === -60,
      `statuses=${s1.status},${s2.status}`);
  });

  await scenario('atomic commit: price change after the final pre-read rejects the old confirmation', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '改价测试', price: 60 });
    const list = await H.handleGetRewards(owner);
    let armed = true;
    const raceDb = wrapDb(db, {
      batch: async (stmts) => {
        if (armed) {
          armed = false;
          await client.execute({ sql: 'UPDATE game_rewards SET price = 70, revision = revision + 1 WHERE id = ?', args: [reward.reward.id] });
        }
        return db.batch(stmts);
      },
    });
    const res = await H.handleRedeemReward(ctxFor(raceDb, OWNER), { requestId: 'req-race-price-01', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion });
    const state = await rawState(db);
    check('race price change: the in-batch pin guard rejects the old confirmation as stale with zero redemption writes (charged at neither 60 nor 70)',
      res.status === 'stale' && state.gold === 100 && state.redemptionCount === 0 && state.redeemGoldSum === 0, `status=${res.status}`);
    const list2 = await H.handleGetRewards(owner);
    const ok = await H.handleRedeemReward(owner, { requestId: 'req-race-price-02', rewardId: reward.reward.id, rewardRevision: 2, price: 70, expectedBalanceVersion: list2.balanceVersion });
    const state2 = await rawState(db);
    check('race price change: a fresh preview at the new price redeems at exactly 70',
      ok.status === 'redeemed' && ok.receipt?.price === 70 && state2.gold === 30 && state2.redeemGoldSum === -70);
  });

  await scenario('atomic commit: balance change after the final pre-read rejects the old confirmation', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '改余额测试', price: 60 });
    const list = await H.handleGetRewards(owner);
    let armed = true;
    const raceDb = wrapDb(db, {
      batch: async (stmts) => {
        if (armed) {
          armed = false;
          // A competing redemption (different key) commits first.
          await H.handleRedeemReward(owner, { requestId: 'req-race-balance-0', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion });
        }
        return db.batch(stmts);
      },
    });
    const res = await H.handleRedeemReward(ctxFor(raceDb, OWNER), { requestId: 'req-race-balance-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion });
    const state = await rawState(db);
    check('race balance change: the moved balance rejects the old confirmation (stale or insufficient) with zero writes by the loser — only the winner receipt exists, gold exactly 40',
      (res.status === 'stale' || res.status === 'insufficient_funds') && res.receipt === null
      && state.redemptionCount === 1 && state.gold === 40 && state.redeemGoldSum === -60, `status=${res.status}`);
  });

  await scenario('legacy half-completed state is preserved and classified unverified, never certified', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '旧回执', price: 60 });
    // A pre-fix half-completed state, seeded directly: a receipt
    // claiming 60 spent / 40 after, but no ledger flow and no
    // deduction ever landed — and no completion proof exists.
    await client.execute({
      sql: 'INSERT INTO game_reward_redemptions (request_id, reward_id, reward_name, reward_price, reward_revision, balance_version, gold_spent, balance_after, local_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: ['req-legacy-half-1', reward.reward.id, '旧回执', 60, 1, 1, 60, 40, TODAY, Date.now()],
    });
    const list = await H.handleGetRewards(owner);
    check('legacy: the stored receipt stays listed as UNVERIFIED and the balance is NOT silently re-based to match it',
      list.receipts.length === 1 && list.balance === 100 && list.receipts[0]?.verification === 'unverified');
    const lookup = await H.handleGetRedemptionReceipt(owner, { requestId: 'req-legacy-half-1' });
    check('legacy: lookup finds the receipt but marks it unverified — found is not proof of completion',
      lookup.found === true && lookup.receipt?.verification === 'unverified' && lookup.receipt?.goldSpent === 60);
    const beforeRetry = await rawState(db);
    const retry = await H.handleRedeemReward(owner, { requestId: 'req-legacy-half-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: 1 });
    const state = await rawState(db);
    check('legacy: a same-key retry classifies it unverified (NOT already_resolved) — no retroactive deduction, no deletion, no compensating flow, zero writes',
      retry.status === 'unverified' && retry.receipt?.verification === 'unverified' && retry.receipt?.goldSpent === 60
      && state.gold === 100 && state.redemptionCount === 1 && state.redeemRowCount === 0
      && JSON.stringify(beforeRetry) === JSON.stringify(state), `status=${retry.status}`);
    const storedRow = await client.execute({ sql: 'SELECT completion_proof, balance_after, gold_spent FROM game_reward_redemptions WHERE request_id = ?', args: ['req-legacy-half-1'] });
    check('legacy: the stored row itself is untouched (proof still NULL, snapshot amounts unchanged)',
      storedRow.rows.length === 1 && storedRow.rows[0]?.completion_proof === null
      && Number(storedRow.rows[0]?.balance_after) === 40 && Number(storedRow.rows[0]?.gold_spent) === 60);
  });

  // ---------------------------------------------------------- next-reward goal
  await scenario('next-reward goal preference', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    const guest = ctxFor(db, GUEST);
    await seedFundedProfile(client, 500);
    const setGuest = await H.handleSetRewardGoal(guest, { rewardId: 1 });
    const setAnon = await H.handleSetRewardGoal(ctxFor(db, undefined), { rewardId: 1 });
    check('goal gate: guest/no-viewer setRewardGoal forbidden, nothing written',
      setGuest.forbidden === true && setAnon.forbidden === true
      && (await db.select().from(H.schema.gameRewardGoal)).length === 0);
    const initial = await H.handleGetRewards(owner);
    check('goal: no preference saved -> goalRewardId null (no default reward invented)',
      initial.goalRewardId === null);
    const a = await H.handleSaveReward(owner, { id: null, name: '目标甲', price: 100 });
    const b = await H.handleSaveReward(owner, { id: null, name: '目标乙', price: 200 });
    const setA = await H.handleSetRewardGoal(owner, { rewardId: a.reward.id });
    const listA = await H.handleGetRewards(owner);
    check('goal: setting a goal persists and reads back identically on the next open',
      setA.ok === true && setA.goalRewardId === a.reward.id && listA.goalRewardId === a.reward.id);
    const setB = await H.handleSetRewardGoal(owner, { rewardId: b.reward.id });
    const failed = await H.handleSetRewardGoal(owner, { rewardId: 999 });
    const listB = await H.handleGetRewards(owner);
    check('goal: switching works; a failed save (unknown reward) keeps and reports the previous goal',
      setB.ok === true && failed.ok === false && failed.goalRewardId === b.reward.id && listB.goalRewardId === b.reward.id);
    const list2 = await H.handleGetRewards(owner);
    const redeemed = await H.handleRedeemReward(owner, { requestId: 'req-goal-keep-01', rewardId: a.reward.id, rewardRevision: 1, price: 100, expectedBalanceVersion: list2.balanceVersion });
    await H.handleSaveReward(owner, { id: b.reward.id, name: '目标乙（改名）', price: 260 });
    const list3 = await H.handleGetRewards(owner);
    const goalNow = list3.rewards.find((r) => r.id === list3.goalRewardId);
    check('goal: redeeming another reward and renaming/repricing the goal keep the goal; it reads the CURRENT name/price while the old receipt keeps its snapshot',
      redeemed.status === 'redeemed' && list3.goalRewardId === b.reward.id
      && goalNow?.name === '目标乙（改名）' && goalNow?.price === 260
      && list3.receipts[0]?.rewardName === '目标甲' && list3.receipts[0]?.price === 100);
    check('goal: the goal stays readable with the health source missing (list shows goal + rewards, healthState missing)',
      list3.healthState === 'missing' && list3.goalRewardId === b.reward.id && list3.rewards.length === 2);
  });

  // ------------------------------------------ pin scope (follow-up #2)
  await scenario('pin scope: a balance change landing at the ledger SUM pause rejects the old confirmation', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '暂停点改余额', price: 60 });
    const list = await H.handleGetRewards(owner);
    const V = list.balanceVersion;
    check('pin race setup: preview pinned at the settled balance (100) and its version',
      list.balance === 100, `V=${V}`);
    let armed = true;
    // The handler's pause point: its pre-commit ledger SUM read.
    // When that read returns, a competing raw write lands
    // (gold 100 -> 80, revision V -> V+1, watermark untouched) —
    // exactly the follow-up counterexample — before the handler's
    // first commit-loop iteration.
    const pauseDb = wrapDb(db, {
      select: (...a) => {
        const fields = a[0];
        if (armed && fields && typeof fields === 'object' && 'goldTotal' in fields && !('total' in fields) && !('xpTotal' in fields)) {
          return {
            from: () => ({
              then: (resolve) => {
                void (async () => {
                  armed = false;
                  await client.execute({ sql: 'UPDATE game_state SET gold = 80, revision = revision + 1 WHERE id = 1', args: [] });
                  resolve([{ goldTotal: 0 }]);
                })();
              },
            }),
          };
        }
        return db.select(...a);
      },
    });
    const res = await H.handleRedeemReward(ctxFor(pauseDb, OWNER), { requestId: 'req-pin-race-001', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: V });
    const state = await rawState(db);
    check('pin race: the moved balance version/balance rejects the old confirmation as stale with ZERO redemption writes (the competing write itself is untouched)',
      res.status === 'stale' && res.receipt === null
      && state.gold === 80 && state.revision === V + 1 && state.goldLedgerSum === 0
      && state.redemptionCount === 0 && state.redeemRowCount === 0, `status=${res.status}`);
    const list2 = await H.handleGetRewards(owner);
    const fresh = await H.handleRedeemReward(owner, { requestId: 'req-pin-race-002', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list2.balanceVersion });
    const state2 = await rawState(db);
    check('pin race: a fresh preview against the moved balance redeems exactly from it (80 - 60 = 20, verified proof)',
      fresh.status === 'redeemed' && fresh.receipt?.balanceAfter === 20 && fresh.receipt?.verification === 'verified'
      && state2.gold === 20 && state2.redeemGoldSum === -60);
  });

  await scenario('pin scope: own settlement advancing the revision does not stale the same intent', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    // Stranded gold: the ledger holds +50 the balance never received
    // (watermark 0, balance 100). The preview (getRewards settles on
    // read) shows the reconciled 150 at its version; the redeem then
    // races a state where the watermark once again lags — simulated
    // by re-stranding after the preview — and its OWN settlement
    // inside the redeem advances the revision before the commit
    // loop. The commit must still land on the first attempt.
    await seedFundedProfile(client, 100);
    await client.execute({
      sql: 'INSERT INTO game_settlements (local_date, category, detail, xp, gold, rule_version, source_date, source_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
      args: [TODAY, 'steps', '', 50, 50, 2, TODAY, Date.now()],
    });
    const reward = await H.handleSaveReward(owner, { id: null, name: '自家结算', price: 60 });
    const list = await H.handleGetRewards(owner);
    check('own-settle setup: the settling preview shows the reconciled balance (100 + 50 = 150)',
      list.balance === 150, `balance=${list.balance}`);
    // Re-strand: a further +50 books to the ledger after the preview
    // (a concurrent settlement's row whose profile save the preview
    // did not include), so the redeem's own settle must run and will
    // advance the revision past the pinned version before the loop.
    await client.execute({
      sql: 'UPDATE game_settlements SET gold = 100, xp = 100 WHERE local_date = ? AND category = ?',
      args: [TODAY, 'steps'],
    });
    const res = await H.handleRedeemReward(owner, { requestId: 'req-own-settle-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion });
    const state = await rawState(db);
    check('own-settle: the redemption still commits (own settle is entitled to advance the base) — balance 200 - 60 = 140, watermark reconciled, verified receipt',
      res.status === 'redeemed' && res.receipt?.balanceAfter === 140 && res.receipt?.verification === 'verified'
      && state.gold === 140 && state.goldLedgerSum === 40 && state.redeemGoldSum === -60, `status=${res.status}`);
  });

  // ----------------------- P0-1: the settle window must not absorb external writes
  // Shared setup: balance 100 / watermark 0, a +50 ledger row the
  // preview settles (balance 150, watermark 50), then a further +50
  // re-strands (ledger SUM 100 against watermark 50) so the redeem's
  // OWN settlement must run and advance the revision before commit.
  async function settleWindowSetup() {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    await client.execute({
      sql: 'INSERT INTO game_settlements (local_date, category, detail, xp, gold, rule_version, source_date, source_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
      args: [TODAY, 'steps', '', 50, 50, 2, TODAY, Date.now()],
    });
    const reward = await H.handleSaveReward(owner, { id: null, name: '结算窗口', price: 60 });
    const list = await H.handleGetRewards(owner);
    await client.execute({
      sql: 'UPDATE game_settlements SET gold = 100, xp = 100 WHERE local_date = ? AND category = ?',
      args: [TODAY, 'steps'],
    });
    return { client, db, owner, reward, pinnedVersion: list.balanceVersion, pinnedBalance: list.balance };
  }

  await scenario('P0-1: an external write landing AFTER the settle save (before its result is used) is stale, never absorbed', async () => {
    const { client, db, owner, reward, pinnedVersion, pinnedBalance } = await settleWindowSetup();
    check('P0-1 after-save setup: the preview settled to 150 and the redeem will need its own settle (watermark lags the ledger)',
      pinnedBalance === 150, `balance=${pinnedBalance}`);
    // The handler's own settle is the only game_state UPDATE in this
    // call: gate AFTER it resolves — the exact P0-1 window (settle
    // saved, handler has not yet consumed the result) — and land an
    // external write there: gold −20, revision +1, watermark
    // untouched. The old code re-read this state as its commit base
    // and charged over it.
    let fired = false;
    const windowDb = wrapDb(db, {
      update: (table) => {
        const builder = db.update(table);
        if (table !== H.schema.gameState) return builder;
        return gateAfter(builder, async () => {
          if (fired) return;
          fired = true;
          await client.execute({ sql: 'UPDATE game_state SET gold = gold - 20, revision = revision + 1 WHERE id = 1', args: [] });
        });
      },
    });
    const res = await H.handleRedeemReward(ctxFor(windowDb, OWNER), { requestId: 'req-p01-after-01', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: pinnedVersion });
    const state = await rawState(db);
    check('P0-1 after-save: the old confirmation is rejected as stale with ZERO redemption writes — the settle result (200) and the external write (−20) both stand exactly as they landed',
      res.status === 'stale' && res.receipt === null
      && state.gold === 180 && state.revision === pinnedVersion + 2 && state.goldLedgerSum === 100
      && state.redemptionCount === 0 && state.redeemRowCount === 0 && state.redeemGoldSum === 0, `status=${res.status} gold=${state.gold} rev=${state.revision}`);
    const list2 = await H.handleGetRewards(owner);
    const fresh = await H.handleRedeemReward(owner, { requestId: 'req-p01-after-02', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list2.balanceVersion });
    const state2 = await rawState(db);
    check('P0-1 after-save: a fresh preview against the real stored balance (180) redeems exactly from it (180 − 60 = 120, verified)',
      list2.balance === 180 && fresh.status === 'redeemed' && fresh.receipt?.balanceAfter === 120 && fresh.receipt?.verification === 'verified'
      && state2.gold === 120 && state2.redeemGoldSum === -60);
  });

  await scenario('P0-1: an external write landing BEFORE the settle CAS aborts the pin-bound settle — the old confirmation is stale, never absorbed by the CAS retry', async () => {
    const { client, db, owner, reward, pinnedVersion } = await settleWindowSetup();
    // Gate BEFORE the settle's profile UPDATE executes: the
    // external write (gold −20, revision +1) lands first, the
    // settle's CAS (pinned to its pre-write read revision) misses,
    // and the retry re-read shows a state that is NOT the chain
    // head — the pin-bound settle must abort rather than reconcile
    // on top of the winner and let the old confirmation charge
    // over a balance version the owner never confirmed. (This is
    // the original contract assertion; the earlier shape of this
    // case asserted the absorption as success, which is exactly
    // the pre-settlement-baseline defect.)
    let fired = false;
    const windowDb = wrapDb(db, {
      update: (table) => {
        const builder = db.update(table);
        if (table !== H.schema.gameState) return builder;
        return gateBefore(builder, async () => {
          if (fired) return;
          fired = true;
          await client.execute({ sql: 'UPDATE game_state SET gold = gold - 20, revision = revision + 1 WHERE id = 1', args: [] });
        });
      },
    });
    const res = await H.handleRedeemReward(ctxFor(windowDb, OWNER), { requestId: 'req-p01-before-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: pinnedVersion });
    const state = await rawState(db);
    check('P0-1 before-CAS: the old confirmation is rejected as stale with ZERO redemption writes — the external write stands exactly as it landed (gold 130, watermark still unreconciled at 50, no receipt, no flow)',
      res.status === 'stale' && res.receipt === null
      && state.gold === 130 && state.revision === pinnedVersion + 1 && state.goldLedgerSum === 50
      && state.redemptionCount === 0 && state.redeemRowCount === 0 && state.redeemGoldSum === 0, `status=${res.status} gold=${state.gold}`);
    const list2 = await H.handleGetRewards(owner);
    const fresh = await H.handleRedeemReward(owner, { requestId: 'req-p01-before-2', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list2.balanceVersion });
    const state2 = await rawState(db);
    check('P0-1 before-CAS: a plain read still settles the unguarded way (130 + 50 = 180) and a fresh preview redeems exactly from it (180 − 60 = 120, verified)',
      list2.balance === 180 && fresh.status === 'redeemed' && fresh.receipt?.balanceAfter === 120 && fresh.receipt?.verification === 'verified'
      && state2.gold === 120 && state2.redeemGoldSum === -60);
  });

  // ------------- pre-settlement baseline: the PM reproduction (real purchase)
  // Synthetic archive exactly as independently reproduced: profile
  // gold 1000 / watermark 0 / revision 1; the ledger holds a +50
  // steps row; a reward priced 60 is saved and the confirmation
  // version is taken from a real getRewards (balance 1050 at its
  // revision); the ledger row is then raised to 100 so the redeem
  // needs its own settlement. A REAL equipment purchase
  // (iron_sword, 300 — the production applyPurchase through the
  // production CAS mutation loop) lands inside the settle, and the
  // old confirmation must NOT charge over the moved balance.
  async function pmReproSetup() {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 1000);
    await client.execute({
      sql: 'INSERT INTO game_settlements (local_date, category, detail, xp, gold, rule_version, source_date, source_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
      args: [TODAY, 'steps', '', 50, 50, 2, TODAY, Date.now()],
    });
    const reward = await H.handleSaveReward(owner, { id: null, name: 'PM复现奖励', price: 60 });
    const list = await H.handleGetRewards(owner);
    await client.execute({
      sql: 'UPDATE game_settlements SET gold = 100, xp = 100 WHERE local_date = ? AND category = ?',
      args: [TODAY, 'steps'],
    });
    const buyIronSword = async () => {
      const def = H.GAME_EQUIPMENT_BY_ID.get('iron_sword');
      const bought = await H.updateGameProfile(owner, (profile) => H.applyPurchase(profile, def));
      if (!bought.ok) throw new Error(`iron_sword purchase failed: ${bought.message}`);
    };
    return { client, db, owner, reward, pinnedVersion: list.balanceVersion, pinnedBalance: list.balance, buyIronSword };
  }

  await scenario('pre-settle baseline: a real iron_sword purchase landing before the settle first CAS save aborts the redemption as stale', async () => {
    const { db, owner, reward, pinnedVersion, pinnedBalance, buyIronSword } = await pmReproSetup();
    check('PM repro setup: the confirmation pinned the settled balance 1050 (1000 + 50) and the redeem will need its own settle (ledger now 100)',
      pinnedBalance === 1050, `balance=${pinnedBalance} V=${pinnedVersion}`);
    // The purchase lands in front of the settle's first profile
    // UPDATE: the settle's CAS misses, and its retry re-read shows
    // the purchase's state (gold 750, revision +1, sword owned) —
    // a state the pin-bound chain cannot prove is its own.
    let fired = false;
    const windowDb = wrapDb(db, {
      update: (table) => {
        const builder = db.update(table);
        if (table !== H.schema.gameState) return builder;
        return gateBefore(builder, async () => {
          if (fired) return;
          fired = true;
          await buyIronSword();
        });
      },
    });
    const res = await H.handleRedeemReward(ctxFor(windowDb, OWNER), { requestId: 'req-pm-repro-cas1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: pinnedVersion });
    const state = await rawState(db);
    const profileRow = await H.loadGameStateRow(owner);
    check('PM repro before-CAS: the old confirmation returns stale with ZERO redemption writes — the purchase stands exactly (gold 750, sword owned), the settle did NOT reconcile or endorse it (watermark still 50)',
      res.status === 'stale' && res.receipt === null
      && state.gold === 750 && state.revision === pinnedVersion + 1 && state.goldLedgerSum === 50
      && profileRow.profile.owned.includes('iron_sword')
      && state.redemptionCount === 0 && state.redeemRowCount === 0 && state.redeemGoldSum === 0, `status=${res.status} gold=${state.gold}`);
    const list2 = await H.handleGetRewards(owner);
    const fresh = await H.handleRedeemReward(owner, { requestId: 'req-pm-repro-cas2', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list2.balanceVersion });
    const state2 = await rawState(db);
    check('PM repro before-CAS: a fresh preview settles the unguarded way (750 + 50 = 800) and redeems normally from it (800 − 60 = 740, verified, exactly one receipt)',
      list2.balance === 800 && fresh.status === 'redeemed' && fresh.receipt?.balanceAfter === 740 && fresh.receipt?.verification === 'verified'
      && state2.gold === 740 && state2.redemptionCount === 1 && state2.redeemGoldSum === -60);
  });

  await scenario('pre-settle baseline: a real iron_sword purchase landing before the settle first read aborts the redemption as stale', async () => {
    const { db, owner, reward, pinnedVersion, buyIronSword } = await pmReproSetup();
    // Count the handler's game_state reads: (1) the step-(2) stored
    // read and (2) the pin revalidation read both pass BEFORE the
    // settle; the settle's own first read is (3). Gate exactly
    // that read: the purchase lands after every pre-settle check
    // has passed but before the settle reads the profile — the
    // chain-head verification on the settle's first read is what
    // must catch it.
    let gameStateReads = 0;
    let fired = false;
    const windowDb = wrapDb(db, {
      select: (...a) => {
        const builder = db.select(...a);
        return new Proxy(builder, {
          get(t, p) {
            if (p === 'from') {
              return (table) => {
                const q = t.from(table);
                if (table === H.schema.gameState) {
                  gameStateReads++;
                  if (gameStateReads === 3 && !fired) {
                    return gateBefore(q, async () => {
                      fired = true;
                      await buyIronSword();
                    });
                  }
                }
                return q;
              };
            }
            const v = t[p];
            return typeof v === 'function' ? v.bind(t) : v;
          },
        });
      },
    });
    const res = await H.handleRedeemReward(ctxFor(windowDb, OWNER), { requestId: 'req-pm-repro-read1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: pinnedVersion });
    const state = await rawState(db);
    const profileRow = await H.loadGameStateRow(owner);
    check('PM repro before-first-read: the settle first read off the chain head aborts as stale with ZERO redemption writes — the purchase stands exactly (gold 750, sword owned, watermark still 50)',
      fired === true && res.status === 'stale' && res.receipt === null
      && state.gold === 750 && state.revision === pinnedVersion + 1 && state.goldLedgerSum === 50
      && profileRow.profile.owned.includes('iron_sword')
      && state.redemptionCount === 0 && state.redeemRowCount === 0 && state.redeemGoldSum === 0, `status=${res.status} gold=${state.gold} reads=${gameStateReads}`);
    const list2 = await H.handleGetRewards(owner);
    const fresh = await H.handleRedeemReward(owner, { requestId: 'req-pm-repro-read2', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list2.balanceVersion });
    check('PM repro before-first-read: a fresh preview against the real balance (800) redeems normally (740, verified)',
      list2.balance === 800 && fresh.status === 'redeemed' && fresh.receipt?.balanceAfter === 740 && fresh.receipt?.verification === 'verified');
  });

  // ----------------------- P0-2(a): rejection vs same-key success arbitration
  await scenario('P0-2: a same-key commit landing at the ledger SUM pause resolves the in-flight handler — never a terminal stale', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '同键仲裁甲', price: 60 });
    const list = await H.handleGetRewards(owner);
    const args = { requestId: 'req-p02-sum-pause', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    let winner = null;
    let armed = true;
    // Handler A pauses at its pre-commit ledger SUM read; while it
    // is paused, handler B (same requestId, same content) submits
    // and fully commits. A's pinCheck then reads the moved profile
    // — without arbitration A returns stale with no receipt and the
    // client would terminally clear a completed intent.
    const pauseDb = wrapDb(db, {
      select: (...a) => {
        const fields = a[0];
        if (armed && fields && typeof fields === 'object' && 'goldTotal' in fields && !('total' in fields) && !('xpTotal' in fields)) {
          return {
            from: (table) => ({
              then: (resolve, reject) => {
                void (async () => {
                  armed = false;
                  winner = await H.handleRedeemReward(owner, args);
                  resolve(await db.select(...a).from(table));
                })().catch(reject);
              },
            }),
          };
        }
        return db.select(...a);
      },
    });
    const res = await H.handleRedeemReward(ctxFor(pauseDb, OWNER), args);
    const state = await rawState(db);
    check('P0-2 SUM pause: B redeemed; A returns already_resolved with B verified receipt (NOT stale, receipt present) and the key was charged exactly once',
      winner?.status === 'redeemed' && res.status === 'already_resolved'
      && res.receipt !== null && res.receipt.id === winner.receipt.id && res.receipt.verification === 'verified'
      && state.gold === 40 && state.redemptionCount === 1 && state.redeemGoldSum === -60, `A=${res.status} B=${winner?.status}`);
    const replay = await H.handleRedeemReward(owner, args);
    check('P0-2 SUM pause: the arbitration is durable — a later replay of the same key returns the same original receipt, still exactly one charge',
      replay.status === 'already_resolved' && replay.receipt?.id === winner.receipt.id
      && (await rawState(db)).redemptionCount === 1);
  });

  await scenario('P0-2: a same-key commit landing before the pre-validation profile read resolves the in-flight handler at step (2)', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    const reward = await H.handleSaveReward(owner, { id: null, name: '同键仲裁乙', price: 60 });
    const list = await H.handleGetRewards(owner);
    const args = { requestId: 'req-p02-step2-01', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: list.balanceVersion };
    let winner = null;
    let fired = false;
    // Gate the FIRST gameState read of A's redeem (its step-(2)
    // stored profile read): B commits in full before that read
    // executes, so A reads the post-commit profile — version
    // advanced past the pin, gold already spent. Without the final
    // arbitration A returns stale/insufficient with no receipt.
    const stepDb = wrapDb(db, {
      select: (...a) => {
        const builder = db.select(...a);
        if (a[0] !== undefined) return builder;
        return new Proxy(builder, {
          get(t, p) {
            if (p === 'from') {
              return (table) => {
                const q = t.from(table);
                if (!fired && table === H.schema.gameState) {
                  return gateBefore(q, async () => {
                    fired = true;
                    winner = await H.handleRedeemReward(owner, args);
                  });
                }
                return q;
              };
            }
            const v = t[p];
            return typeof v === 'function' ? v.bind(t) : v;
          },
        });
      },
    });
    const res = await H.handleRedeemReward(ctxFor(stepDb, OWNER), args);
    const state = await rawState(db);
    check('P0-2 step-2: B redeemed; A classifies from the durable receipt (already_resolved, same receipt id) instead of a terminal stale — exactly one charge under the key',
      winner?.status === 'redeemed' && res.status === 'already_resolved'
      && res.receipt !== null && res.receipt.id === winner.receipt.id
      && state.gold === 40 && state.redemptionCount === 1 && state.redeemGoldSum === -60, `A=${res.status} B=${winner?.status}`);
  });

  // --------------------------------- reconciliation gate (follow-up #3)
  await scenario('reconciliation gate: a failed settlement means zero new spending', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    await seedFundedProfile(client, 100);
    // The ledger already spent 60 (a reward_redeem flow) that the
    // profile never absorbed: watermark 0, gold still shows 100 —
    // the true available balance is 40.
    const reward = await H.handleSaveReward(owner, { id: null, name: '对账门', price: 60 });
    await client.execute({
      sql: 'INSERT INTO game_settlements (local_date, category, detail, xp, gold, rule_version, source_date, source_updated_at, created_at) VALUES (?, ?, ?, 0, -60, 2, ?, NULL, ?)',
      args: [TODAY, 'reward_redeem', String(reward.reward.id), TODAY, Date.now()],
    });
    const list = await H.handleGetRewards(owner);
    // Disarm the settle inside getRewards above: it reconciled
    // already, so re-strand the profile by hand to the counterexample
    // state (gold 100 / watermark 0 against a -60 ledger).
    await client.execute({ sql: 'UPDATE game_state SET gold = 100, gold_ledger_sum = 0 WHERE id = 1', args: [] });
    const pinned = await client.execute({ sql: 'SELECT revision FROM game_state WHERE id = 1', args: [] });
    const V = Number(pinned.rows[0]?.revision);
    let armed = true;
    // Inject the settlement profile-save failure: the game_state
    // UPDATE matches nothing, so settlement can never persist.
    const failSaveDb = wrapDb(db, {
      update: (table) => {
        if (armed && table === H.schema.gameState) {
          return { set: () => ({ where: () => ({ returning: async () => [] }) }) };
        }
        return db.update(table);
      },
    });
    const res = await H.handleRedeemReward(ctxFor(failSaveDb, OWNER), { requestId: 'req-recon-gate-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: V });
    const state = await rawState(db);
    check('recon gate: settle failure inside redeem returns busy with ZERO redemption writes (no second -60, gold/watermark untouched, no receipt)',
      res.status === 'busy' && res.receipt === null
      && state.gold === 100 && state.goldLedgerSum === 0 && state.revision === V
      && state.redemptionCount === 0 && state.redeemGoldSum === -60, `status=${res.status}`);
    const listFail = await H.handleGetRewards(ctxFor(failSaveDb, OWNER));
    check('recon gate: getRewards under the same failure reports ok:false (unverifiable), never a spendable balance',
      listFail.ok === false);
    armed = false;
    const listOk = await H.handleGetRewards(owner);
    check('recon gate: once the save works again, settlement reconciles to the true balance (100 - 60 = 40)',
      listOk.ok === true && listOk.balance === 40, `balance=${listOk.balance}`);
    const retry = await H.handleRedeemReward(owner, { requestId: 'req-recon-gate-1', rewardId: reward.reward.id, rewardRevision: 1, price: 60, expectedBalanceVersion: listOk.balanceVersion });
    const state2 = await rawState(db);
    check('recon gate: the same requestId now meets the true balance and is refused as insufficient — never floored, never negative',
      retry.status === 'insufficient_funds' && state2.gold === 40 && state2.redemptionCount === 0 && state2.redeemGoldSum === -60, `status=${retry.status}`);
    void list;
  });

  // --------------------------------- read-only snapshot (follow-up #5)
  await scenario('read-only snapshot: zero writes, goal and tri-state preserved', async () => {
    const { client, db } = await H.makeDb();
    const owner = ctxFor(db, OWNER);
    const guest = ctxFor(db, GUEST);
    await seedFundedProfile(client, 500);
    const reward = await H.handleSaveReward(owner, { id: null, name: '只读目标', price: 200 });
    await H.handleSetRewardGoal(owner, { rewardId: reward.reward.id });
    let writes = 0;
    const countingDb = wrapDb(db, {
      batch: async (...a) => { writes++; return db.batch(...a); },
      update: (...a) => { writes++; return db.update(...a); },
      insert: (...a) => { writes++; return db.insert(...a); },
      delete: (...a) => { writes++; return db.delete(...a); },
    });
    const countingOwner = ctxFor(countingDb, OWNER);
    const before = await rawState(db);
    const goalBefore = await db.select().from(H.schema.gameRewardGoal);
    // The counting ctx carries NO agent at all: any spawn attempt
    // would throw, so a clean return also proves no task is spawned.
    const snap1 = await H.handleGetRewardsSnapshot(countingOwner);
    const snap2 = await H.handleGetRewardsSnapshot(countingOwner);
    const after = await rawState(db);
    const goalAfter = await db.select().from(H.schema.gameRewardGoal);
    check('snapshot: two read-only rechecks write NOTHING (profile/ledger/receipt/goal all identical, revision unmoved)',
      writes === 0 && JSON.stringify(before) === JSON.stringify(after)
      && JSON.stringify(goalBefore) === JSON.stringify(goalAfter));
    check('snapshot: reconciled stored state reads ok:true with the stored balance, version, goal, list, and receipts',
      snap1.readOnly === true && snap1.reconciled === true && snap1.ok === true
      && snap1.balance === 500 && snap1.balanceVersion === before.revision
      && snap1.goalRewardId === reward.reward.id && snap1.rewards.length === 1 && snap2.ok === true);
    const snapGuest = await H.handleGetRewardsSnapshot(ctxFor(countingDb, GUEST));
    check('snapshot: guest is forbidden with zero data (strict owner gate, no sync-channel exception)',
      snapGuest.forbidden === true && snapGuest.rewards.length === 0 && snapGuest.goalRewardId === null && writes === 0);
    await client.execute({ sql: 'UPDATE game_state SET gold_ledger_sum = -60 WHERE id = 1', args: [] });
    const snapUnrec = await H.handleGetRewardsSnapshot(countingOwner);
    check('snapshot: an unreconciled stored state reads ok:false (unknown) — yet the stored balance, goal, and list are NOT lost',
      snapUnrec.ok === false && snapUnrec.reconciled === false && snapUnrec.balance === 500
      && snapUnrec.goalRewardId === reward.reward.id && snapUnrec.rewards.length === 1 && writes === 0);
    const { client: client2, db: db2 } = await H.makeDb();
    await seedFundedProfile(client2, 0);
    const snapZero = await H.handleGetRewardsSnapshot(ctxFor(db2, OWNER));
    const { db: db3 } = await H.makeDb();
    const snapUnknown = await H.handleGetRewardsSnapshot(ctxFor(db3, OWNER));
    check('snapshot: tri-state is honest — a reconciled stored 0 is a true zero (ok:true), an uninitialized store is unknown (ok:false), never a fake zero',
      snapZero.ok === true && snapZero.balance === 0 && snapUnknown.ok === false && snapUnknown.balance === 0);
  });

  // --------------------------------- journal rebuildability (follow-up #6)
  await scenario('journal: from-scratch rebuild in journal order + legacy upgrade path', async () => {
    const journal = JSON.parse(readFileSync(new URL('./drizzle/meta/_journal.json', import.meta.url), 'utf8'));
    const entryTags = journal.entries.map((entry) => entry.tag);
    const fileTags = H.migrationFiles.map((file) => file.replace(/\.sql$/, ''));
    check('journal: every migration file is registered in the journal (0014 goal + 0015 proof included) and vice versa',
      JSON.stringify([...entryTags].sort()) === JSON.stringify([...fileTags].sort())
      && entryTags.includes('0014_add_game_reward_goal') && entryTags.includes('0015_add_redemption_completion_proof'),
      `entries=${entryTags.length} files=${fileTags.length}`);
    const orderedFiles = [...journal.entries].sort((a, b) => a.idx - b.idx).map((entry) => `${entry.tag}.sql`);
    const { client, db } = await H.dbFromFiles(orderedFiles);
    const owner = ctxFor(db, OWNER);
    const tables = await client.execute({ sql: "SELECT name FROM sqlite_master WHERE type = 'table'", args: [] });
    const tableNames = tables.rows.map((row) => row.name);
    check('journal: a from-scratch build in journal order contains the full schema (goal table + proof column included)',
      tableNames.includes('game_reward_goal') && tableNames.includes('game_reward_redemptions')
      && Number((await client.execute({ sql: "SELECT COUNT(*) AS n FROM pragma_table_info('game_reward_redemptions') WHERE name = 'completion_proof'", args: [] })).rows[0]?.n) === 1);
    const list = await H.handleGetRewards(owner);
    const created = await H.handleSaveReward(owner, { id: null, name: '重建库奖励', price: 10 });
    const set = await H.handleSetRewardGoal(owner, { rewardId: created.reward?.id ?? 0 });
    const list2 = await H.handleGetRewards(owner);
    check('journal: getRewards / setRewardGoal / getRewards(goal) all work on the journal-rebuilt store',
      list.forbidden === false && set.ok === true && list2.goalRewardId === created.reward?.id);
    // Upgrade path: a store built only through 0013 keeps its rows
    // when 0014 + 0015 are applied on top.
    const upTo = (n) => H.migrationFiles.filter((file) => Number.parseInt(file.slice(0, 4), 10) <= n);
    const up = await H.dbFromFiles(upTo(13));
    const upOwner = ctxFor(up.db, OWNER);
    await seedFundedProfile(up.client, 100);
    const upReward = await H.handleSaveReward(upOwner, { id: null, name: '升级前奖励', price: 60 });
    await up.client.execute({
      sql: 'INSERT INTO game_reward_redemptions (request_id, reward_id, reward_name, reward_price, reward_revision, balance_version, gold_spent, balance_after, local_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: ['req-pre-upgrade-1', upReward.reward.id, '升级前奖励', 60, 1, 1, 60, 40, TODAY, Date.now()],
    });
    for (const file of H.migrationFiles.filter((f) => Number.parseInt(f.slice(0, 4), 10) > 13)) {
      await up.client.executeMultiple(readFileSync(new URL(`./drizzle/${file}`, import.meta.url), 'utf8'));
    }
    const upList = await H.handleGetRewards(upOwner);
    const upState = await rawState(up.db);
    check('upgrade: applying 0014+0015 over a 0013 store preserves every legacy row (receipt reads unverified, profile gold untouched)',
      upList.receipts.length === 1 && upList.receipts[0]?.verification === 'unverified'
      && upState.gold === 100 && upState.redemptionCount === 1 && upList.rewards.length === 1);
  });
}

console.log(`\nvalidate-rewards: ${passed} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
