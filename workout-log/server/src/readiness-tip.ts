// W4.2 恢复提示 (recovery tip) — read-only consumption of the health
// dashboard's (space-4) H2.1 readiness advice on the workout-log
// start page. This module is PURE: no imports, no I/O, no clock —
// every input arrives as an argument, so validation scripts can
// load it verbatim and run it over synthetic fixtures.
//
// SOURCE CONTRACT (never recomputed here): the advice itself is
// produced ONLY by space-4's pure buildReadinessAdvice
// (health-dashboard/server/src/readiness-advice.ts) and carried by
// space-4 getDashboard's additive `readinessAdvice` field. The tier
// meta below (label / symbol / numeric level / headline per tier)
// and the status → tier map are that module's H2.1 contract,
// mirrored verbatim so this side can VALIDATE a received advice
// against the contract it claims to follow — validation is not a
// second computation: this module never sees a readiness score's
// components, never recomputes readiness, and never re-tiers a day
// from a score. A received advice whose tier, label, symbol, level
// or status disagrees with the contract is rejected as unusable
// and the tip falls back to an honest 数据不足 — the received
// values are never "corrected" into a different tier.
//
// READ-ONLY RED LINE: a tip is display only. It carries no weight,
// no sets, no reps, no exercise and no completion state, and
// canReadinessTipModifyPlan is false for every input — the W3.2
// progression engine, the startWorkout prefill and every plan row
// are untouched by anything in this module.
//
// HONEST ABSENCE: no advice (nothing synced yet, the source read
// failed, or space-4 itself had no usable readiness) and an
// insufficient advice both surface as the insufficient tier with
// score / confidence / signalCount left NULL — never filled with
// 0 — and every missing signal named, never silently dropped.

export const READINESS_TIP_VERSION = 1;

// The tip never modifies training state. Exported as a constant so
// validation (and any future caller) can assert the boundary
// instead of trusting a comment.
export const READINESS_TIP_READ_ONLY = true;

export const READINESS_TIP_TIERS = ["normal", "reduced", "recovery", "insufficient"] as const;

export type ReadinessTipTier = (typeof READINESS_TIP_TIERS)[number];

export interface ReadinessTipTierMeta {
  label: string;
  symbol: string;
  level: number;
  headline: string;
}

// H2.1 meta, verbatim from space-4's READINESS_ADVICE_META: symbol
// + label + level are always rendered together (the owner's
// colour-vision rule — meaning never rides on colour alone), and
// the headline is the tier's single non-medical sentence, free of
// any weight / set / rep prescription.
export const READINESS_TIP_META: Record<ReadinessTipTier, ReadinessTipTierMeta> = {
  normal: { label: "正常计划", symbol: "✓", level: 3, headline: "按计划训练即可。" },
  reduced: { label: "降强度", symbol: "▼", level: 2, headline: "降低强度或缩短时长。" },
  recovery: { label: "恢复日", symbol: "○", level: 1, headline: "安排恢复日或休息。" },
  insufficient: { label: "数据不足", symbol: "—", level: 0, headline: "先补齐数据再定计划。" },
};

// H2.1 status → tier map, verbatim from space-4's
// READINESS_STATUS_TO_ADVICE_TIER. 状态期 (H4.4 suppression) is
// deliberately ABSENT: a status day carries no advice at all, so a
// received "advice" claiming that status fails validation here.
export const READINESS_STATUS_TO_TIP_TIER: Record<string, ReadinessTipTier> = {
  "准备就绪": "normal",
  "全力以赴": "normal",
  "量力而行": "reduced",
  "恢复": "recovery",
  "数据不足": "insufficient",
};

export type ReadinessTipStatus = "恢复" | "量力而行" | "准备就绪" | "全力以赴" | "数据不足";
export type ReadinessTipConfidence = "高" | "中" | "低";

// The structural shape of one H2.1 advice as space-4's
// getDashboard returns it (readinessAdviceSchema there), plus the
// two provenance fields the sync channel stamps alongside it: the
// readiness date the advice belongs to and the instant the source
// read began (the version the save arbitration orders by). Both
// provenance fields are optional on input — an advice without them
// is still displayable, it just carries null provenance.
export interface ReadinessAdviceInput {
  tier: string;
  label: string;
  symbol: string;
  level: number;
  headline: string;
  status: string;
  score: number | null;
  confidence: string;
  signalCount: number;
  reasons: string[];
  missingSignals: string[];
  date?: string | null;
  sourceUpdatedAt?: string | null;
}

// The start page's read-only tip. Every field is a pass-through of
// the validated advice (or an honest null); `trigger` is the ONE
// trigger sentence the start page leads with — the advice's first
// recorded reason, verbatim. `readOnly` is always true and the
// shape deliberately has no field a training decision could read.
export interface ReadinessTip {
  tier: ReadinessTipTier;
  label: string;
  symbol: string;
  level: number;
  headline: string;
  status: ReadinessTipStatus;
  score: number | null;
  confidence: ReadinessTipConfidence | null;
  signalCount: number | null;
  trigger: string;
  reasons: string[];
  missingSignals: string[];
  adviceDate: string | null;
  sourceUpdatedAt: string | null;
  readOnly: true;
  tipVersion: number;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

// Validate one received advice against the H2.1 contract. Returns
// a human-readable error string, or null when the advice is a
// faithful H2.1 output this page may display. Anything malformed —
// an unknown tier, a tier/status mismatch, meta that disagrees
// with the contract, an out-of-range score, an insufficient advice
// carrying a score (H2.1 never produces one: insufficient means no
// score was produced) — is rejected whole; nothing is clamped,
// coerced or partially trusted.
export function validateReadinessAdvice(input: unknown): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return "建议不是对象";
  }
  const advice = input as Record<string, unknown>;
  const tier = advice.tier;
  if (typeof tier !== "string" || !(READINESS_TIP_TIERS as readonly string[]).includes(tier)) {
    return "建议档位未知";
  }
  const meta = READINESS_TIP_META[tier as ReadinessTipTier];
  if (advice.label !== meta.label) return "建议标签与档位不一致";
  if (advice.symbol !== meta.symbol) return "建议符号与档位不一致";
  if (advice.level !== meta.level) return "建议档次与档位不一致";
  if (advice.headline !== meta.headline) return "建议标题与档位不一致";
  const status = advice.status;
  if (typeof status !== "string" || READINESS_STATUS_TO_TIP_TIER[status] !== tier) {
    return "建议状态与档位不一致";
  }
  const score = advice.score;
  if (score !== null && (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 10)) {
    return "准备度分数不合法";
  }
  if (tier === "insufficient" && score !== null) return "数据不足档位不应带有分数";
  if (tier !== "insufficient" && score === null) return "非数据不足档位缺少分数";
  if (advice.confidence !== "高" && advice.confidence !== "中" && advice.confidence !== "低") {
    return "建议置信度不合法";
  }
  const signalCount = advice.signalCount;
  if (typeof signalCount !== "number" || !Number.isInteger(signalCount) || signalCount < 0) {
    return "建议信号数不合法";
  }
  if (!isStringArray(advice.reasons) || advice.reasons.length === 0 || !advice.reasons.every(isNonEmptyString)) {
    return "建议缺少触发依据";
  }
  if (!isStringArray(advice.missingSignals) || !advice.missingSignals.every(isNonEmptyString)) {
    return "建议缺失信号不合法";
  }
  if (advice.date != null && (typeof advice.date !== "string" || !DATE_PATTERN.test(advice.date))) {
    return "建议日期不合法";
  }
  if (
    advice.sourceUpdatedAt != null
    && (typeof advice.sourceUpdatedAt !== "string" || Number.isNaN(Date.parse(advice.sourceUpdatedAt)))
  ) {
    return "建议来源时间不合法";
  }
  return null;
}

// The honest no-advice tip: the insufficient tier with every
// measured field left null (never 0-filled) and the absence itself
// named as the missing signal. `note` says WHY there is no usable
// advice (never synced / source had none / received copy failed
// validation) and becomes the trigger line, so the page always
// explains itself in one sentence.
function insufficientTip(note: string, missingSignals: string[]): ReadinessTip {
  const meta = READINESS_TIP_META.insufficient;
  return {
    tier: "insufficient",
    label: meta.label,
    symbol: meta.symbol,
    level: meta.level,
    headline: meta.headline,
    status: "数据不足",
    score: null,
    confidence: null,
    signalCount: null,
    trigger: note,
    reasons: [note],
    missingSignals,
    adviceDate: null,
    sourceUpdatedAt: null,
    readOnly: true,
    tipVersion: READINESS_TIP_VERSION,
  };
}

// Build the start page's recovery tip from one received H2.1
// advice (or its absence). Pure pass-through with validation: a
// valid advice is displayed exactly as space-4 produced it — tier,
// status, score, confidence, signal count, reasons and missing
// signals are the source's own values, and the trigger is its
// first reason verbatim. The input object is never mutated.
export function buildReadinessTip(input: ReadinessAdviceInput | null | undefined): ReadinessTip {
  if (input == null) {
    return insufficientTip("尚无可用的准备度建议：健康看板的今日建议还没有同步到这里。", [
      "健康看板今日准备度建议：尚未同步",
    ]);
  }
  const error = validateReadinessAdvice(input);
  if (error !== null) {
    return insufficientTip(`收到的准备度建议无法采用（${error}），按数据不足显示。`, [
      "健康看板今日准备度建议：内容未通过 H2.1 契约校验",
    ]);
  }
  const advice = input;
  const firstReason = advice.reasons[0] ?? advice.headline;
  return {
    tier: advice.tier as ReadinessTipTier,
    label: advice.label,
    symbol: advice.symbol,
    level: advice.level,
    headline: advice.headline,
    status: advice.status as ReadinessTipStatus,
    score: advice.score,
    confidence: advice.confidence as ReadinessTipConfidence,
    signalCount: advice.signalCount,
    trigger: firstReason,
    reasons: [...advice.reasons],
    missingSignals: [...advice.missingSignals],
    adviceDate: advice.date ?? null,
    sourceUpdatedAt: advice.sourceUpdatedAt ?? null,
    readOnly: true,
    tipVersion: READINESS_TIP_VERSION,
  };
}

// Save arbitration for the one-row advice cache, mirroring the
// health dashboard's snapshot rule: versions are ordered by the
// instant the SOURCE READ began (stamped by the sync task before
// it read space-4), never by when the callback lands — so a read
// that started earlier can never overwrite a newer cached advice
// even when it finishes later. A no-advice read (payload null:
// space-4 had no usable readiness, or its read failed) NEVER
// overwrites the last good cache — it is "ignored", exactly as
// space-4 refuses to replace its last good strength snapshot on a
// failed read. An equal version with the identical payload is a
// "duplicate"; with a different payload it is a "conflict" (the
// first writer at that version stands). Pure and clock-free: the
// caller supplies both versions as millisecond instants.
export type ReadinessTipSaveOutcome = "applied" | "duplicate" | "conflict" | "ignored";

export function decideReadinessTipSave(input: {
  storedSourceUpdatedAtMs: number | null;
  storedPayload: string | null;
  incomingSourceUpdatedAtMs: number;
  incomingPayload: string | null;
}): ReadinessTipSaveOutcome {
  if (input.incomingPayload === null) return "ignored";
  if (input.storedSourceUpdatedAtMs === null || input.storedPayload === null) return "applied";
  if (input.incomingSourceUpdatedAtMs < input.storedSourceUpdatedAtMs) return "ignored";
  if (input.incomingSourceUpdatedAtMs === input.storedSourceUpdatedAtMs) {
    return input.incomingPayload === input.storedPayload ? "duplicate" : "conflict";
  }
  return "applied";
}

// The read-only boundary as an executable fact: NO tip — of any
// tier, valid or fallback — may ever modify a plan, a prefill
// weight, a set count or a completion state. Callers that want to
// honour the tip must do so by the user reading it and deciding
// themselves; this function exists so the boundary is asserted by
// validation rather than merely documented.
export function canReadinessTipModifyPlan(_tip: ReadinessTip | null | undefined): boolean {
  return false;
}
