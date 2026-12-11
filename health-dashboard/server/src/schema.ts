import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const healthSnapshot = sqliteTable("health_snapshot", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const strengthTrainingSnapshot = sqliteTable("strength_training_snapshot", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const morningCheckin = sqliteTable("morning_checkin", {
  date: text("date").primaryKey(),
  feeling: integer("feeling").notNull(),
  // H4.1 behavior tags (additive, migration 0018): the day's optional
  // behaviour tags as a JSON array of preset tag strings (e.g.
  // ["饮酒","晚睡"]), written through the SAME saveMorningCheckin path
  // and owner gate as `feeling` — no new write channel, no L0.1
  // expansion. Nullable because rows saved before this column existed
  // carry no tags; a null (or empty) value reads as "no tags selected",
  // never as an error, and old rows are never rewritten or recomputed.
  behaviorTags: text("behavior_tags"),
  // Persistent monotonic input revision (H-ARCHIVE-SAFE-001 follow-up):
  // incremented atomically inside the saveMorningCheckin upsert itself
  // (first insert = 1, conflict update = COALESCE(revision, 0) + 1), so
  // two successful saves within the same millisecond still get distinct,
  // ordered versions — updated_at cannot provide that. Nullable because
  // rows saved before this column existed carry no revision; a null (or
  // legacy 0) revision is treated as the OLDEST input version by the
  // readiness archive arbitration.
  revision: integer("revision"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Readiness score archive (H-LOAD-001, owner-approved 2026-10-18): one row
// per readiness date, written whenever getDashboard computes that date's
// readiness. Scores are archived exactly as computed at the time — history
// is never backfilled or recomputed, so dates before this table existed
// simply have no row and render as gaps. `score` is null when the day's
// readiness was 数据不足. `snapshotVersion` records the health snapshot
// version (its payload updatedAt, the read-start instant) the score was
// computed from.
export const readinessHistory = sqliteTable("readiness_history", {
  date: text("date").primaryKey(),
  score: real("score"),
  components: text("components").notNull(),
  confidence: text("confidence", { enum: ["高", "中", "低"] }).notNull(),
  snapshotVersion: text("snapshot_version"),
  // Morning check-in input version, TEXT form (H-ARCHIVE-SAFE-001 race
  // fix): the morning_checkin.updated_at (ISO instant) of the check-in
  // row the score was computed from, bound at read time. Kept for
  // compatibility, but arbitration NO LONGER judges freshness from it:
  // two saves in the same millisecond share an updated_at while their
  // feelings differ, so the text version cannot order them. Freshness is
  // judged by `checkinRevision` below.
  checkinVersion: text("checkin_version"),
  // Morning check-in input version, NUMERIC form (H-ARCHIVE-SAFE-001
  // follow-up): the morning_checkin.revision bound at the same read as
  // the feeling. The archive arbitration compares this integer: at equal
  // health snapshot version an incoming write is accepted only when its
  // checkin_revision is not older than the stored one; an incoming null
  // never overwrites a stored non-null; a stored null (every row archived
  // before this column existed, including rows that carry only the legacy
  // text checkin_version) counts as the OLDEST and stays overwritable —
  // legacy rows are never deleted or recomputed.
  checkinRevision: integer("checkin_revision"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// LIFE-C1 人生游戏 (CWEB-MVP-001·S1/S2) game-side state. These two tables
// hold ONLY game state and settlement metadata — never health raw values.
// The ledger records, per settled day, category, and detail, the XP and
// gold awarded, the rule version that produced it, and a source reference
// (the source calendar date plus the source snapshot's updatedAt) so every
// award stays explainable without duplicating the health record it was
// derived from. The (local_date, category, detail) primary key is the
// idempotency identity: owner + LA local date + category + detail settles
// at most once, enforced by the database itself (inserts use ON CONFLICT
// DO NOTHING). `detail` is "" for the base categories; for daily_task rows
// it is the task id (3 tasks share one date and category). S2 (migration
// 0010) rebuilt this table with the detail/gold columns; S1 rows were
// copied across with detail "" and gold 0 — their gold was folded into
// the one-time initial gold balance (= cumulative XP at first S2 read),
// never minted twice.
// game_state additionally carries the S2 character system: gold balance,
// the four attribute allocations (attrs_json), attribute points ever
// earned, and owned/equipped equipment (equipment_json) — all game
// state, stored as one row.
export const gameState = sqliteTable("game_state", {
  id: integer("id").primaryKey(),
  totalXp: integer("total_xp").notNull().default(0),
  settledThroughDate: text("settled_through_date"),
  gold: integer("gold").notNull().default(0),
  goldInitialized: integer("gold_initialized").notNull().default(0),
  attrsJson: text("attrs_json"),
  attrPointsEarned: integer("attr_points_earned").notNull().default(0),
  equipmentJson: text("equipment_json"),
  // Persistent write revision (CWEB-PROFILE-SAFE-001): incremented inside
  // the profile write statement itself, and every profile write is
  // conditional on the revision the writer read (compare-and-swap), so a
  // stale snapshot can never overwrite a newer profile. Nullable because
  // rows written before this column existed carry no revision; a null
  // revision is read as 0 (the oldest version).
  revision: integer("revision"),
  // Gold reconciliation watermark (CWEB-SETTLE-001): the game_settlements
  // gold SUM that the stored `gold` balance already accounts for, written
  // in the SAME statement as the balance itself. Settlement derives the
  // balance as stored balance + (current ledger gold SUM − watermark),
  // so ledger rows booked by an attempt whose profile save failed are
  // credited exactly once by the next settlement instead of leaking, and
  // rows already reflected in the balance are never minted twice.
  // Nullable because rows written before this column existed have no
  // watermark; the first settlement afterwards adopts a baseline (see
  // settleGame) instead of re-minting history.
  goldLedgerSum: integer("gold_ledger_sum"),
  // Immutable baseline-adoption boundary (CWEB-SETTLE-001 follow-up,
  // migration 0012): for a legacy row whose goldLedgerSum is still null,
  // the first settlement adopts as its baseline the gold of ledger rows
  // booked at or before this instant. The value is the row's updated_at
  // captured by the 0012 backfill (the profile's last successful save at
  // migration time) and is NEVER written by saveGameProfile or any
  // profile mutation — purchases, allocations and equips advance
  // updated_at but cannot move this boundary, so a ledger row stranded
  // by a failed settlement save (booked after the boundary) can no
  // longer be adopted as already-accounted by a later profile write;
  // the next settlement credits it exactly once. Once the watermark
  // turns non-null the boundary is never consulted again. Rollback:
  // dropping this column restores the 0011 shape; every other column
  // and row is untouched.
  goldAdoptionBoundary: integer("gold_adoption_boundary", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const gameSettlements = sqliteTable("game_settlements", {
  localDate: text("local_date").notNull(),
  // reward_redeem (S3): a redemption books its gold flow into this same
  // ledger with xp 0 and NEGATIVE gold (detail = the reward id), so the
  // balance/watermark reconciliation in settleGame accounts for spent
  // gold exactly like earned gold. The category is a plain text column
  // in SQLite (no CHECK constraint in any migration); the enum here is
  // the type-level contract.
  category: text("category", { enum: ["steps", "sleep", "strength", "quest_steps", "daily_task", "reward_redeem"] }).notNull(),
  detail: text("detail").notNull().default(""),
  xp: integer("xp").notNull(),
  gold: integer("gold").notNull().default(0),
  ruleVersion: integer("rule_version").notNull(),
  sourceDate: text("source_date").notNull(),
  sourceUpdatedAt: text("source_updated_at"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.localDate, table.category, table.detail] }),
]);

// LIFE-C1 人生游戏 S3 (CWEB-MVP-001·S3) personal rewards: the owner's
// own reward list (name + gold price) and the redemption receipts
// issued against it. Additive only (migration 0013) — no existing table
// or row is touched. A reward carries a `revision` that increments on
// every save of its name/price, so a redemption preview can pin exactly
// the version the owner saw. A redemption receipt is an immutable
// snapshot: the reward name/price/revision at redemption time, the
// balance version the preview pinned, the gold actually spent, the
// saved balance right after, and the LA local date — later price edits
// or late source revisions never rewrite it. `request_id` is UNIQUE:
// it is the idempotency identity of one redemption intent, so a retry
// with the same id resolves to the original receipt instead of charging
// twice. The gold itself moves through the EXISTING ledger/balance
// caliber (a reward_redeem row in game_settlements plus the profile
// CAS write) — these tables hold no balance of their own.
export const gameRewards = sqliteTable("game_rewards", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  revision: integer("revision").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const gameRewardRedemptions = sqliteTable("game_reward_redemptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  requestId: text("request_id").notNull().unique(),
  rewardId: integer("reward_id").notNull(),
  rewardName: text("reward_name").notNull(),
  rewardPrice: integer("reward_price").notNull(),
  rewardRevision: integer("reward_revision").notNull(),
  balanceVersion: integer("balance_version").notNull(),
  goldSpent: integer("gold_spent").notNull(),
  balanceAfter: integer("balance_after").notNull(),
  localDate: text("local_date").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  // Per-request completion proof (CWEB-REDEEM-SAFE-001 follow-up,
  // migration 0015): the gold-ledger watermark the atomic redemption
  // batch produced for THIS request, written by the receipt insert
  // inside that same batch — so the value exists only when the
  // deduction, the watermark advance, and the ledger flow committed
  // with the receipt. Receipts issued before this column existed (or
  // by any half-completed legacy write) carry NULL: they cannot be
  // proven complete per-request — not from the current balance and
  // not from any per-day ledger aggregate, since reward_redeem flows
  // accumulate per (date, reward) — and every surface (lookup, list,
  // replay, UI) must present them as 未核实, never as a completed
  // redemption. The column is only ever written at issuance; legacy
  // rows are never backfilled, re-based, or deleted.
  completionProof: integer("completion_proof"),
});

// LIFE-C1 S3 余项 (CWEB-MVP-001·S3): the owner's single "next reward"
// preference — one row (id = 1) naming the rewardId the owner explicitly
// chose as their next goal. Additive only (migration 0014). It is a
// display preference, never an economic input: it does not affect
// prices, balances, settlement, or redemption, and it is never
// auto-populated (no default reward is invented when no row exists).
// Deleting or renaming the target reward never rewrites receipts; the
// goal simply reads against the reward's current row.
export const gameRewardGoal = sqliteTable("game_reward_goal", {
  id: integer("id").primaryKey(),
  rewardId: integer("reward_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// H3.5 周复盘「下周重点」反馈 (additive, migration 0016): the owner's
// applicability opinion on ONE derived focus, keyed by the focus
// identity the server computes itself — `${window_start}|${window_end}|
// ${snapshot_version}` — so a feedback row belongs to exactly one
// review window of exactly one health snapshot version; a new window
// or a new snapshot never inherits an old row's feedback. focus_text
// and basis_text are save-time snapshots of the derived wording (the
// basis is a text summary of already-derived facts: confidence,
// coverage status, first insight label). rule_version is the fixed
// WEEK_FOCUS_RULE_VERSION constant. feedback is only ever 「有帮助」 or
// 「不适用」. revision starts at 1 and advances atomically inside the
// upsert statement when the owner changes their choice; re-submitting
// the same choice is idempotent and does not advance it. This table
// holds NO health values — only the focus wording the owner already
// saw and their opinion of it.
export const weekFocusFeedback = sqliteTable("week_focus_feedback", {
  focusKey: text("focus_key").primaryKey(),
  windowStart: text("window_start").notNull(),
  windowEnd: text("window_end").notNull(),
  focusText: text("focus_text").notNull(),
  basisText: text("basis_text").notNull(),
  ruleVersion: integer("rule_version").notNull(),
  snapshotVersion: text("snapshot_version").notNull(),
  feedback: text("feedback", { enum: ["有帮助", "不适用"] }).notNull(),
  revision: integer("revision").notNull(),
  // Save arbitration identity (H3.5 follow-up, migration 0017,
  // additive + nullable): the client operation id of the user intent
  // that produced the currently stored feedback. Written in the SAME
  // conditional statement that arbitrates on `revision`, so a retry of
  // an intent whose response was lost can be recognised from the row
  // itself and answered idempotently without a second write. Rows
  // saved before this column existed carry null and stay fully
  // readable — a null never matches a real operation id, so legacy
  // rows simply arbitrate on revision alone until their next save.
  lastOperationId: text("last_operation_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// H4.4 状态模式 (additive, migration 0019): the owner's declared
// status periods — 生病 / 受伤 / 旅行 with an inclusive start and end
// date (YYYY-MM-DD, America/Los_Angeles calendar semantics like every
// other date in this artifact). This table holds ONLY the owner's
// declaration; every effect (readiness suppression, baseline
// exclusion, conclusion gaps, trend marks) is derived from these rows
// by the pure module server/src/status-mode.ts at read time. No health
// values are stored here, no score is ever written back, and no
// recovery-progress rule reads this table — a period suppresses and
// marks, it never judges recovery. The table starts empty and stays
// empty until the owner sets a period: databases created before this
// feature simply have no rows, which every consumer reads as "no
// status mode", so nothing about pre-H4.4 behaviour changes.
export const statusPeriod = sqliteTable("status_period", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mode: text("mode", { enum: ["生病", "受伤", "旅行"] }).notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// L1 / H0.4 unified refresh state (additive, migration 0020): one
// durable row per external source (HealthKit and 训练记录), created
// only when that source is actually attempted after this table
// existed. A missing row therefore means "no per-source refresh has
// been recorded" and reads as idle with null task/attempt/success
// fields; historical snapshots are never backfilled with an invented
// attempt, success time, task id, or success status. `attemptId` is
// the unguessable identity minted before a task is spawned and
// carried back by its save callback, so a late callback can be told
// apart from the current attempt without trusting callback order.
// It is server-internal and is never returned to the client. The
// snapshot tables remain the only holders of source data and keep
// their existing atomic version arbitration; this table records
// refresh lifecycle metadata only.
export const refreshState = sqliteTable("refresh_state", {
  source: text("source", { enum: ["health", "strength"] }).primaryKey(),
  status: text("status", { enum: ["idle", "running", "success", "error"] }).notNull(),
  taskId: text("task_id"),
  attemptId: text("attempt_id"),
  lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
  lastSuccessAt: integer("last_success_at", { mode: "timestamp_ms" }),
  result: text("result"),
  error: text("error"),
  // Machine-readable reason for the current error (timeout is the
  // one error a matching late callback may still complete; a failed
  // task, an unsatisfied contract, a conflict, or a stale callback
  // is terminal for that attempt). Null outside error.
  errorCode: text("error_code", { enum: ["spawn_failed", "task_failed", "contract_unsatisfied", "timeout", "stale_callback", "conflict", "unconfirmed"] }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const syncLog = sqliteTable("sync_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source", { enum: ["health", "strength", "system"] }).notNull(),
  status: text("status", { enum: ["saved", "failed", "diagnosed"] }).notNull(),
  itemCount: integer("item_count").notNull(),
  note: text("note").notNull(),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

// H-FRESH-001 measurement baseline (additive, migration 0021):
// attempt-linked refresh lifecycle metadata recorded only from this
// migration forward. Rows carry server-observed clocks, a fixed event
// and callback-outcome vocabulary, and—for callbacks whose validated
// payload actually carries them—the source read-start version and
// top-level data date. They never carry health/training values,
// counts, payloads, free text, upstream JSON, device/workout ids,
// prompts, task ids, or error messages. attempt_id is server-internal
// join identity and is never returned by diagnostics. Historical
// refresh_state/sync_log rows are never backfilled into this table.
export const refreshTelemetryEvents = sqliteTable("refresh_telemetry_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  source: text("source", { enum: ["health", "strength"] }).notNull(),
  attemptId: text("attempt_id").notNull(),
  event: text("event", { enum: ["claimed", "reused", "task_attached", "spawn_failed", "callback_settled", "callback_duplicate", "callback_ignored", "task_failed", "contract_unsatisfied", "unconfirmed", "timeout"] }).notNull(),
  outcome: text("outcome", { enum: ["applied", "duplicate", "conflict", "ignored"] }),
  occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull(),
  sourceReadStartedAt: integer("source_read_started_at", { mode: "timestamp_ms" }),
  dataDate: text("data_date"),
});
