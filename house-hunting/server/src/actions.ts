import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, isNull, lt, ne, or } from "drizzle-orm";
import * as schema from "./schema";
import {
  computeRubricScore,
  formatStatusVerifiedAt,
  isExcludedStatus,
  rankListings,
  statusLabel,
  statusTier,
  type SubScores,
} from "./rubric";
import {
  buildViewingChecklist,
  diffListingChanges,
  listingStableKey,
  sourceFreshness,
} from "./decision";

const citySchema = z.enum(["Santa Clara", "Sunnyvale", "Cupertino"]);
// HH0.4: sold / off_market join the original four statuses.
const statusSchema = z.enum(["active", "contingent", "pending", "unknown", "sold", "off_market"]);

const subScoreSchema = z.number().int().min(0).max(100).nullable();

// HH0.5: the research agent returns one sub-score object per listing.
// Every dimension is nullable — a dimension the agent could not assess
// stays null (never 0) and the rubric renormalizes over the rest.
const subScoresInputSchema = z.object({
  hardCriteria: subScoreSchema,
  environment: subScoreSchema,
  school: subScoreSchema,
  ageCondition: subScoreSchema,
  space: subScoreSchema,
  priceComps: subScoreSchema,
});

const listingInputSchema = z.object({
  rank: z.number().int().min(1).max(30),
  score: z.number().int().min(0).max(100),
  address: z.string().min(3).max(180),
  city: citySchema,
  url: z.string().url(),
  price: z.number().int().min(1_000_000).max(5_000_000),
  bedrooms: z.number().int().min(3).max(12),
  bathrooms: z.number().min(1).max(12),
  sqft: z.number().int().min(500).max(10_000),
  lotSqft: z.number().int().positive().nullable(),
  yearBuilt: z.number().int().min(1850).max(2035).nullable(),
  daysOnMarket: z.number().int().min(0).max(3650).nullable(),
  pricePerSqft: z.number().int().positive().nullable(),
  priceChange: z.number().int().nullable(),
  hoaMonthly: z.number().int().min(0).nullable(),
  status: statusSchema,
  // HH0.4: epoch ms when the agent last verified this listing's
  // status. Optional for legacy-shaped callbacks; absent stays null.
  statusVerifiedAt: z.number().int().positive().nullable().optional(),
  // HH0.5: rubric sub-scores. Optional for legacy-shaped callbacks;
  // when absent entirely the stored agent score remains authoritative.
  subScores: subScoresInputSchema.nullable().optional(),
  schoolSummary: z.string().min(2).max(500),
  // HH1.5: school-rating provenance. Optional for legacy-shaped
  // callbacks; absent stays null and the UI says 来源未知/日期未知.
  schoolSource: z.string().min(1).max(200).nullable().optional(),
  schoolAsOf: z.string().min(4).max(40).nullable().optional(),
  environmentSummary: z.string().min(2).max(500),
  conditionSummary: z.string().min(2).max(500),
  verdict: z.string().min(2).max(500),
  caution: z.string().max(500).nullable(),
});

const checklistItemSchema = z.object({
  key: z.enum(["noise", "road", "light", "renovation", "roofHvacElectrical", "lotHoa"]),
  label: z.string(),
  state: z.enum(["from-report", "unverified"]),
  detail: z.string(),
});

const listingOutputSchema = listingInputSchema.omit({ subScores: true, schoolSource: true, schoolAsOf: true }).extend({
  id: z.number(),
  // HH1.3: stable identity (normalized address + city) the UI uses
  // for comparison selection and owner-decision writes.
  stableKey: z.string(),
  // HH1.5 school-rating provenance, verbatim from storage (null =
  // honestly unknown) plus the server-computed freshness against the
  // 7-day stale threshold.
  schoolSource: z.string().nullable(),
  schoolAsOf: z.string().nullable(),
  schoolFreshness: z.enum(["fresh", "stale", "unknown"]),
  // HH1.3: previous issue's price / status when they changed versus
  // this issue; null when unchanged or first appearance.
  previousPrice: z.number().nullable(),
  previousStatus: z.string().nullable(),
  // HH1.3: the owner's decision for this listing, owner-only — always
  // null for non-owner readers (their decisions are private state).
  decision: z.enum(["favorite", "excluded", "viewed"]).nullable(),
  // HH1.4: the fixed viewing checklist, built server-side so the
  // report-vs-unverified posture is identical for every reader.
  checklist: z.array(checklistItemSchema),
  statusVerifiedAt: z.number().int().positive().nullable(),
  // Server-rendered status text (symbol + words, e.g. "● 在售") and
  // "状态核验于 MM-DD HH:mm" / "核验时间未知" verification text; the
  // client displays both verbatim.
  statusLabel: z.string(),
  statusVerifiedLabel: z.string(),
  // HH0.4 tier: actionable | degraded (excluded never leaves the server).
  statusTier: z.enum(["actionable", "degraded"]),
  // HH0.5: stored sub-scores verbatim (null = not assessed) plus the
  // rubric completeness of the stored total, so the client renders
  // without recomputing anything.
  subScores: subScoresInputSchema.nullable(),
  scoreComplete: z.boolean(),
  scorePresentCount: z.number().int().min(0).max(6),
});

const reportResponseSchema = z.object({
  // HH1.3: whether the current reader is the owner. Decision
  // controls render only for the owner; decision values themselves
  // are additionally withheld from non-owner responses.
  viewerIsOwner: z.boolean(),
  report: z.object({
    id: z.number(),
    asOf: z.string(),
    mortgageRate: z.number(),
    rateLabel: z.string(),
    rateSource: z.string(),
    rateUrl: z.string(),
    // HH1.5: the rate source's own date plus its freshness against
    // the 7-day stale threshold. rateAsOf null = 日期未知.
    rateAsOf: z.string().nullable(),
    rateFreshness: z.enum(["fresh", "stale", "unknown"]),
    // L1.5: freshness of the report data itself (asOf) against the
    // same 7-day threshold as the school/rate sources — a weekly
    // report older than its refresh cycle reads stale.
    dataFreshness: z.enum(["fresh", "stale", "unknown"]),
    summary: z.string(),
    createdAt: z.string(),
    // Actionable (active) listings only, in rank order.
    listings: z.array(listingOutputSchema),
    // HH0.4 degraded tier (contingent / pending / unknown), shown in
    // its own section as not directly actionable. sold / off_market
    // rows are filtered out server-side and never appear here.
    degradedListings: z.array(listingOutputSchema),
  }).nullable(),
  // L1.1: the single external source's persistent sync state.
  // lastAttemptAt / lastSuccessAt are ISO instants or null when no
  // such event was ever recorded (legacy rows included) — the client
  // shows 未知 rather than a fabricated time.
  refresh: z.object({
    status: z.enum(["idle", "running", "success", "error"]),
    taskId: z.string().nullable(),
    message: z.string().nullable(),
    updatedAt: z.string().nullable(),
    lastAttemptAt: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
  }),
});

const initialListings: Array<z.infer<typeof listingInputSchema>> = [
  {
    rank: 1, score: 94, address: "880 Lansdown Ct", city: "Sunnyvale", url: "https://www.redfin.com/CA/Sunnyvale/880-Lansdown-Ct-94087/home/1717735",
    price: 2898000, bedrooms: 4, bathrooms: 3, sqft: 2170, lotSqft: 6200, yearBuilt: 1964, daysOnMarket: 5, pricePerSqft: 1335, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Cumberland 10 / Sunnyvale Middle 9 / Homestead 10",
    environmentSummary: "安静 cul-de-sac，Redfin 噪音 9.8/10；距 CA-85 约 1 英里。",
    conditionSummary: "Split-level，一楼另有套房；太阳能与电池备份。",
    verdict: "学区、安静度与 4 房空间最均衡，本周综合首选。",
    caution: "曾短暂 contingent 后重新上市，建议问清原因。",
  },
  {
    rank: 2, score: 92, address: "835 Poplar Ave", city: "Sunnyvale", url: "https://www.redfin.com/CA/Sunnyvale/835-Poplar-Ave-94086/home/1488469",
    price: 2388000, bedrooms: 4, bathrooms: 2.5, sqft: 1934, lotSqft: 6050, yearBuilt: 1977, daysOnMarket: 4, pricePerSqft: 1235, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Ponderosa 9 / Peterson 9 / Wilcox 8",
    environmentSummary: "Ponderosa Park 内街，Redfin 噪音 9.8/10。",
    conditionSummary: "厨房、卫浴、地板与油漆均有更新，可直接入住。",
    verdict: "四房、翻新状态和单价组合最有性价比。",
    caution: "新挂牌且关注度高，优质房源可能走得快。",
  },
  {
    rank: 3, score: 90, address: "716 Fairlane Ave", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/716-Fairlane-Ave-95051/home/691720",
    price: 2199000, bedrooms: 3, bathrooms: 2, sqft: 2023, lotSqft: 6000, yearBuilt: 1959, daysOnMarket: 31, pricePerSqft: 1087, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Sutter 7 / Buchser 8 / Santa Clara High 8",
    environmentSummary: "Southwest Santa Clara 安静内街，噪音 9.7/10。",
    conditionSummary: "1959 年 ranch，面积在 Santa Clara 同价位中较充足。",
    verdict: "价格、面积、学校和街道环境最均衡的 Santa Clara 选择。",
    caution: "Redfin 估值高于挂牌约 $120K，可能有竞争。",
  },
  {
    rank: 4, score: 88, address: "2611 Monticello Way", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/2611-Monticello-Way-95051/home/1542894",
    price: 2488000, bedrooms: 4, bathrooms: 3, sqft: 1784, lotSqft: 6300, yearBuilt: 1960, daysOnMarket: 9, pricePerSqft: 1395, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Briarwood 6 / Cabrillo 7 / Wilcox 8；Stratford Pomeroy 约 0.5 英里",
    environmentSummary: "安静住宅街，距 Lawrence Expressway 数个街区。",
    conditionSummary: "四房三卫，家庭功能完整。",
    verdict: "四房需求和私校备选兼顾得较好。",
    caution: "小学评分一般，面积不算宽裕。",
  },
  {
    rank: 5, score: 86, address: "693 Windsor Ter", city: "Sunnyvale", url: "https://www.redfin.com/CA/Sunnyvale/693-Windsor-Ter-94087/home/1212887",
    price: 2488000, bedrooms: 3, bathrooms: 2.5, sqft: 1906, lotSqft: 3632, yearBuilt: 1995, daysOnMarket: 37, pricePerSqft: 1305, priceChange: -200000, hoaMonthly: 125, status: "active",
    schoolSummary: "Cumberland 10 / Sunnyvale Middle 9 / Fremont 9",
    environmentSummary: "Fairbrae 社区，非主干道正面，噪音 7.2/10。",
    conditionSummary: "1995 年建，是本轮较新的选择。",
    verdict: "新旧程度、学区与刚降价 $200K 的时点很有吸引力。",
    caution: "地块仅约 3,632 平方英尺，另有 $125/月 HOA。",
  },
  {
    rank: 6, score: 85, address: "10112 Adelheid Ct", city: "Cupertino", url: "https://www.redfin.com/CA/Cupertino/10112-Adelheid-Ct-95014/home/1214253",
    price: 2599888, bedrooms: 4, bathrooms: 2.5, sqft: 1995, lotSqft: 3780, yearBuilt: 1977, daysOnMarket: 26, pricePerSqft: 1303, priceChange: null, hoaMonthly: 550, status: "active",
    schoolSummary: "Stevens Creek 9 / Kennedy 9 / Monta Vista 10",
    environmentSummary: "Monta Vista North 安静 cul-de-sac，噪音 9.9/10。",
    conditionSummary: "Cupertino 同预算里难得接近 2,000 平方英尺的四房。",
    verdict: "Cupertino 四房里单价和空间最突出。",
    caution: "$550/月 HOA 偏高，需核实涵盖项目。",
  },
  {
    rank: 7, score: 82, address: "7536 Dumas Dr", city: "Cupertino", url: "https://www.redfin.com/CA/Cupertino/7536-Dumas-Dr-95014/home/784657",
    price: 2488000, bedrooms: 3, bathrooms: 2, sqft: 1265, lotSqft: 6050, yearBuilt: 1959, daysOnMarket: 4, pricePerSqft: 1967, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Lincoln 9 / Lawson 10 / Monta Vista 10",
    environmentSummary: "Jollyman Park 旁安静街道，噪音 9.8/10。",
    conditionSummary: "单层、更新过厨房；房屋面积较小。",
    verdict: "以较低总价进入 Cupertino 顶级学区，土地与学校是主要价值。",
    caution: "仅 1,265 平方英尺，可能低于你的空间预期。",
  },
  {
    rank: 8, score: 81, address: "2477 Amethyst Dr", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/2477-Amethyst-Dr-95051/home/673151",
    price: 2399000, bedrooms: 4, bathrooms: 3, sqft: 1696, lotSqft: 5400, yearBuilt: 1954, daysOnMarket: 25, pricePerSqft: 1415, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Bracher 6 / Cabrillo 7 / Wilcox 8",
    environmentSummary: "宝石街区安静内街，噪音 8.8/10。",
    conditionSummary: "四房三卫，布局实用但面积偏紧凑。",
    verdict: "安静街道上的四房，挂牌一段时间后有谈价空间。",
    caution: "学区和单位面积价格不如前几名。",
  },
  {
    rank: 9, score: 80, address: "3015 Machado Ave", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/3015-Machado-Ave-95051/home/677339",
    price: 2499000, bedrooms: 4, bathrooms: 3, sqft: 2019, lotSqft: 5500, yearBuilt: 1956, daysOnMarket: 73, pricePerSqft: 1238, priceChange: -140000, hoaMonthly: 0, status: "active",
    schoolSummary: "Briarwood 6 / Cabrillo 7 / Wilcox 8",
    environmentSummary: "住宅街但靠近 Wilcox 校园与球场，噪音 4.8/10。",
    conditionSummary: "厨卫更新，四房且超过 2,000 平方英尺。",
    verdict: "降价、久挂与面积带来最明显的议价机会。",
    caution: "学校活动噪音需要实地感受。",
  },
  {
    rank: 10, score: 78, address: "10815 E Estates Dr", city: "Cupertino", url: "https://www.redfin.com/CA/Cupertino/10815-E-Estates-Dr-95014/home/1493807",
    price: 2868000, bedrooms: 4, bathrooms: 2, sqft: 1617, lotSqft: 6510, yearBuilt: 1955, daysOnMarket: 19, pricePerSqft: 1774, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Eaton 9 / Lawson 10 / Cupertino High 10",
    environmentSummary: "South Blaney，噪音 7.1/10。",
    conditionSummary: "厨房、卫浴、油漆和木地板有更新。",
    verdict: "顶级学区里的更新四房，地块尚可。",
    caution: "房屋面积偏小且总价接近预算上沿。",
  },
  {
    rank: 11, score: 76, address: "267 Eureka Ct", city: "Sunnyvale", url: "https://www.redfin.com/CA/Sunnyvale/267-Eureka-Ct-94085/home/723571",
    price: 2595000, bedrooms: 4, bathrooms: 3, sqft: 2168, lotSqft: 6100, yearBuilt: 1954, daysOnMarket: 85, pricePerSqft: 1197, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Bishop 7 / Columbia 6 / Fremont 9",
    environmentSummary: "安静 cul-de-sac，噪音 9.8/10。",
    conditionSummary: "2020 年翻新，单层四房。",
    verdict: "面积与安静度好，但更像需要大幅议价的备选。",
    caution: "久挂且估值低于挂牌约 $108K；同街成交价也更低。",
  },
  {
    rank: 12, score: 73, address: "1893 Cook Ct", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/1893-Cook-CT-95050/home/201942856",
    price: 2598000, bedrooms: 4, bathrooms: 3.5, sqft: 2721, lotSqft: 3363, yearBuilt: 2026, daysOnMarket: 16, pricePerSqft: 955, priceChange: null, hoaMonthly: 245, status: "active",
    schoolSummary: "Westwood 6 / Buchser 8 / Santa Clara High 8；附近有 Stratford",
    environmentSummary: "Pruneridge 附近私密小区，但 Redfin 噪音仅 3.7/10。",
    conditionSummary: "2026 新建，含独立 ADU，面积最大且单价最低。",
    verdict: "若把房屋新旧和面积放在第一位，它很突出。",
    caution: "环境噪音与 $245/月 HOA 明显违背核心偏好。",
  },
  {
    rank: 13, score: 69, address: "3444 Kenyon Dr", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/3444-Kenyon-Dr-95051/home/1226043",
    price: 2295000, bedrooms: 3, bathrooms: 2, sqft: 1592, lotSqft: 7900, yearBuilt: 1961, daysOnMarket: 1, pricePerSqft: 1442, priceChange: null, hoaMonthly: 0, status: "active",
    schoolSummary: "Sutter 7 / Buchser 8 / Santa Clara High 8",
    environmentSummary: "安静住宅街，噪音 9.7/10。",
    conditionSummary: "厨房更新，地块大；室内面积有限。",
    verdict: "新挂牌、环境好，但单位面积价格偏高。",
    caution: "仅 1,592 平方英尺，需要确认空间是否够用。",
  },
  {
    rank: 14, score: 61, address: "2044 Finley Pl", city: "Santa Clara", url: "https://www.redfin.com/CA/Santa-Clara/2044-Finley-Pl-95050/home/1306917",
    price: 2988000, bedrooms: 4, bathrooms: 3, sqft: 2360, lotSqft: 3100, yearBuilt: 2000, daysOnMarket: 58, pricePerSqft: 1266, priceChange: null, hoaMonthly: 154, status: "active",
    schoolSummary: "Scott Lane 3 / Buchser 8 / Santa Clara High 8",
    environmentSummary: "安静 cul-de-sac，噪音 7.5/10。",
    conditionSummary: "2000 年建并翻新，面积充足。",
    verdict: "较新、安静、面积够，但综合性价比受学校和价格拖累。",
    caution: "小学 3/10，且接近预算上限；另有 $154/月 HOA。",
  },
];

// Authorization (L0.2 + trusted platform channels). Write/trigger actions
// admit exactly two kinds of caller, checked before any database write,
// task spawn, or state change:
//  1. The owner, identified by the runtime-verified viewer
//     (ctx.viewer?.isOwner === true). Browser calls always carry a viewer,
//     so a non-owner or anonymous browser call never qualifies.
//  2. A platform-originated invocation with NO viewer, identified by the
//     daemon-minted ctx.invocationId channel prefix. The invocation id is
//     assigned by the runtime per ingress channel; it is not an action
//     argument and cannot be set or forged by a client or by the page:
//       - "space-action-…" — the daemon's direct action-invocation channel,
//         which is how the scheduler's space_action execution invokes
//         refreshReport for the weekly refresh.
//       - "space-task-return-…" — a background task returning through its
//         declared expectsAction contract. The daemon only mints this id
//         after validating the call against the live task's expected return
//         (missing/stale/mismatched returns are rejected before the action
//         runs); this is how the research task calls ingestResearch.
// Direct tool/agent calls arrive on the "artifact-action-tool-…" channel
// and ordinary invocations carry other ids; neither is admitted here, so a
// viewer-less direct call stays forbidden with zero writes.
function isOwner(ctx: Ctx): boolean {
  return ctx.viewer?.isOwner === true;
}

function isScheduledPlatformCall(ctx: Ctx): boolean {
  return !ctx.viewer && ctx.invocationId.startsWith("space-action-");
}

function isTaskReturnCallback(ctx: Ctx): boolean {
  return !ctx.viewer && ctx.invocationId.startsWith("space-task-return-");
}

// HH0.2 stale recovery, mirroring the weekly-finance pattern: a refresh
// stuck in "running" for over 2 hours is treated as a dead refresh —
// getReport presents it as a retryable error and refreshReport may start
// over it instead of staying blocked forever. The stored row itself is
// never rewritten by this mapping (updatedAt keeps its original value).
export const staleRefreshThresholdMs = 2 * 60 * 60 * 1000;

export function isStaleRunningState(
  status: "idle" | "running" | "success" | "error" | null | undefined,
  updatedAt: Date | null | undefined,
  now: Date,
): boolean {
  if (status !== "running" || !updatedAt) return false;
  return now.getTime() - updatedAt.getTime() > staleRefreshThresholdMs;
}

// Ingest decision for a research callback, with generation binding
// (HH0.2). A callback may only settle the refresh generation it belongs
// to:
//  - A success whose asOf is the same as or older than the latest
//    published report never inserts, in ANY refresh state — inserting
//    it would make the visible report regress or duplicate the current
//    one. (The handler passes the published report's asOf as
//    latestReportAsOf.)
//  - While a refresh is running, a success whose asOf predates the moment
//    this refresh started (refreshUpdatedAt) provably belongs to the
//    previous generation's task: it is ignored and the running state is
//    left untouched.
//  - A failure may only settle a still-running refresh; a late failure
//    arriving after the state settled (idle/error/no row) is ignored.
// Semantics of "apply": for a running refresh, "apply" only means the
// callback is ELIGIBLE to enter the handler's atomic generation
// arbitration (the conditional refresh_state claim in ingestResearch).
// The arbitration result — not this function — decides whether the
// callback actually inserts a report or settles the state, so two
// concurrent callbacks of the same generation cannot both apply.
export function decideIngestCallback(input: {
  refreshStatus: "idle" | "running" | "success" | "error" | null | undefined;
  refreshUpdatedAt: Date | string | null | undefined;
  latestReportAsOf: string | null | undefined;
  incomingSuccess: boolean;
  incomingAsOf: string | null | undefined;
}): "apply" | "ignore" {
  const incomingMs = input.incomingAsOf != null ? Date.parse(input.incomingAsOf) : NaN;
  const latestMs = input.latestReportAsOf != null ? Date.parse(input.latestReportAsOf) : NaN;
  if (input.incomingSuccess) {
    // No regression or duplicate insert, whatever the refresh state.
    if (!Number.isNaN(incomingMs) && !Number.isNaN(latestMs) && incomingMs <= latestMs) {
      return "ignore";
    }
    if (input.refreshStatus === "running") {
      // A result stamped before this refresh started is the previous
      // generation's task returning late — ignore it, state untouched.
      const startedMs =
        input.refreshUpdatedAt instanceof Date
          ? input.refreshUpdatedAt.getTime()
          : input.refreshUpdatedAt != null
            ? Date.parse(input.refreshUpdatedAt)
            : NaN;
      if (!Number.isNaN(incomingMs) && !Number.isNaN(startedMs) && incomingMs < startedMs) {
        return "ignore";
      }
    }
    return "apply";
  }
  // Failure: eligible to settle only while a refresh is still running
  // (subject to winning the arbitration, per the note above); a failure
  // arriving after the state settled is a late return and is ignored.
  if (input.refreshStatus === "running") return "apply";
  return "ignore";
}

// Generation gate (HH0.2, PM generation contract). refreshReport mints
// a generation id when a refresh starts and stores it on refresh_state;
// the research task must echo it back in its ingestResearch callback,
// success and failure alike. A task-channel callback may settle its own
// generation exactly once, and only while that generation is still
// running and unsettled:
//  - While the stored generation is running, the callback must echo it
//    exactly: a missing or mismatched generation means the callback
//    belongs to an older (or foreign) task and must be ignored without
//    touching state — the pre-contract defect was an old generation's
//    failure callback, which carries no asOf to compare, settling the
//    new generation's running state.
//  - Once the stored generation has settled (success/idle/error), it can never
//    be settled or published again: same-generation and foreign-
//    generation success/failure callbacks alike are ignored, so a
//    settled generation's late success cannot publish a second time.
// Legacy state rows (generation null, written before this contract)
// keep the previous decide-only behaviour, and callbacks on any other
// channel are not gated here (the owner's explicit import path stays
// open; the claim arbitration below still binds it).
export function decideGenerationGate(input: {
  fromTaskChannel: boolean;
  refreshStatus: "idle" | "running" | "success" | "error" | null | undefined;
  storedGeneration: string | null | undefined;
  incomingGeneration: string | null | undefined;
}): "pass" | "ignore" {
  if (!input.fromTaskChannel) return "pass";
  if (input.storedGeneration == null) return "pass";
  if (input.refreshStatus !== "running") return "ignore";
  if (input.incomingGeneration == null) return "ignore";
  return input.incomingGeneration === input.storedGeneration ? "pass" : "ignore";
}

function newGenerationId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `gen-${Date.now().toString(36)}-${rand}`;
}

function newClaimToken(): string {
  const rand = Math.random().toString(36).slice(2, 12);
  return `claim-${Date.now().toString(36)}-${rand}`;
}

type RefreshStateRow = typeof schema.refreshState.$inferSelect;

// L0.5: refresh messages shown to any reader come only from this fixed
// set (plus the bounded "已更新 N 套房源" count this server itself
// writes). A research callback's free-text error is never stored or
// displayed, and a legacy row carrying unknown free text is mapped to
// a fixed category message on read — raw upstream text, exception
// messages, paths, and personal data cannot reach the UI through here.
export const RESEARCH_FAILURE_MESSAGE = "研究刷新未完成，保留上一期报告";
const FIXED_REFRESH_MESSAGES = new Set([
  "已载入 9 月 19 日快照",
  "正在核对房源、街道环境、学校与利率",
  "刷新任务未能启动，请稍后重试",
  "刷新结果不足 3 套已核实房源，保留上一期报告",
  "刷新结果存在重复房源，保留上一期报告",
  "报告保存失败，保留上一期报告",
  RESEARCH_FAILURE_MESSAGE,
]);
export function safeRefreshMessage(
  status: "idle" | "running" | "success" | "error" | null | undefined,
  message: string | null | undefined,
): string | null {
  if (message == null) return null;
  if (FIXED_REFRESH_MESSAGES.has(message) || /^已更新 \d{1,2} 套房源$/.test(message)) return message;
  return status === "error" ? "刷新未完成，请稍后重试" : null;
}

// The refresh block getReport returns: a stale "running" row is mapped to
// a retryable error; taskId stays owner-only as before.
// A recorded instant, or null when absent/invalid — never a throw
// or a fabricated time (L1.1).
function isoOrNull(value: Date | null | undefined): string | null {
  return value && Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

function presentRefreshState(state: RefreshStateRow | undefined, owner: boolean) {
  const stale = isStaleRunningState(state?.status, state?.updatedAt, new Date());
  return {
    status: stale ? ("error" as const) : (state?.status ?? "idle"),
    taskId: owner ? (state?.taskId ?? null) : null,
    message: stale ? "上次刷新未完成，可以重新刷新" : safeRefreshMessage(state?.status, state?.message),
    updatedAt: state?.updatedAt?.toISOString() ?? null,
    // L1.1/L1.4: recorded times verbatim, including through the
    // stale-running -> retryable-error mapping — a timed-out attempt
    // keeps its attempt time and the last success it never replaced.
    lastAttemptAt: isoOrNull(state?.lastAttemptAt),
    lastSuccessAt: isoOrNull(state?.lastSuccessAt),
  };
}

async function setRefreshState(
  ctx: Ctx,
  status: "idle" | "running" | "success" | "error",
  taskId: string | null,
  message: string | null,
  extra?: { generation?: string | null; claimedGeneration?: string | null; publishedReportId?: number | null; lastAttemptAt?: Date | null; lastSuccessAt?: Date | null },
  now: Date = new Date(),
) {
  const db = ctx.db<typeof schema>();
  const existing = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
  if (existing[0]) {
    await db
      .update(schema.refreshState)
      .set({ status, taskId, message, updatedAt: now, ...(extra ?? {}) })
      .where(eq(schema.refreshState.id, 1));
  } else {
    await db.insert(schema.refreshState).values({ id: 1, status, taskId, message, updatedAt: now, ...(extra ?? {}) });
  }
}

// HH0.2 late-spawn guard: refreshReport's post-spawn writes are a
// compare-and-swap on the generation this call minted — a single
// conditional UPDATE that lands only while the state row still holds
// this generation AND is still "running". While spawnTask was in
// flight the generation may already have been settled by its own
// callback, or superseded by a newer generation; in both cases the
// CAS matches zero rows and the late spawn result must not resurrect
// the settled generation or touch the newer one's row.
async function casSpawnTailState(
  ctx: Ctx,
  generation: string,
  status: "running" | "error",
  taskId: string | null,
  message: string | null,
): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .update(schema.refreshState)
    .set({ status, taskId, message, updatedAt: new Date() })
    .where(
      and(
        eq(schema.refreshState.id, 1),
        eq(schema.refreshState.generation, generation),
        eq(schema.refreshState.status, "running"),
      ),
    )
    .returning({ id: schema.refreshState.id });
  return rows.length === 1;
}

// When the post-spawn CAS misses, the refresh state belongs to someone
// else now; re-read it and report what is actually true instead of
// this call's intended outcome: a newer generation still running is
// "already_running", this generation already settled by its callback
// to idle is reported as completed (never as error/running), and a
// settled error is reported as error. (L1.1: a published callback
// settles to "success"; legacy rows may still read "idle".)
async function refreshOutcomeAfterCasMiss(
  ctx: Ctx,
  fallback: "started" | "error",
): Promise<{ ok: boolean; status: "started" | "already_running" | "error"; message: string }> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
  const cur = rows[0];
  if (cur?.status === "running") {
    return { ok: true, status: "already_running", message: "刷新已经在进行中" };
  }
  if (cur?.status === "success" || cur?.status === "idle") {
    return { ok: true, status: "started", message: "刷新已完成，报告已更新" };
  }
  if (cur?.status === "error") {
    return { ok: false, status: "error", message: safeRefreshMessage(cur.status, cur.message) ?? "刷新未完成，请稍后重试" };
  }
  return fallback === "started"
    ? { ok: true, status: "started", message: "已开始刷新，完成后会自动更新" }
    : { ok: false, status: "error", message: "刷新任务未能启动" };
}

type ReportRow = typeof schema.reports.$inferSelect;

// HH0.3: the visible report is a PUBLISHED report only — the one the
// publish pointer names (and which carries published=1), or otherwise
// the newest published report. There is deliberately no fallback to
// the newest row overall: an unpublished candidate (published=0) must
// never become visible, not mid-write, not after a failed write, and
// not after a newer generation supersedes it. When nothing has been
// published yet this returns undefined and getReport reports an honest
// empty state. Legacy rows are covered by the 0003 migration, which
// backfills published=1 and the pointer for pre-existing data.
async function loadPublishedReport(ctx: Ctx): Promise<ReportRow | undefined> {
  const db = ctx.db<typeof schema>();
  const stateRows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
  const pointer = stateRows[0]?.publishedReportId ?? null;
  if (pointer != null) {
    const byPointer = await db.select().from(schema.reports).where(eq(schema.reports.id, pointer)).limit(1);
    if (byPointer[0] && byPointer[0].published === 1) return byPointer[0];
  }
  const flagged = await db
    .select()
    .from(schema.reports)
    .where(eq(schema.reports.published, 1))
    .orderBy(desc(schema.reports.id))
    .limit(1);
  return flagged[0];
}

export const Actions = {
  getReport: defineAction({
    description: "Read the current published weekly South Bay home report: ranked actionable listings, the degraded (contingent/pending) section, rubric sub-scores, status verification times, viewing checklists, school/rate source dates with stale flags, previous-issue price/status change markers, the owner's listing decisions (owner readers only), and refresh state.",
    request: z.object({}),
    response: reportResponseSchema,
    async handler(ctx): Promise<z.infer<typeof reportResponseSchema>> {
      // Read policy (confirmed for L0.2): the report itself stays publicly
      // readable as currently designed — it contains only public listing
      // data and published rate sources, no owner-private fields. The one
      // internal identifier, the refresh taskId, is owner-private plumbing
      // and is withheld from non-owner and anonymous readers.
      const owner = isOwner(ctx);
      const db = ctx.db<typeof schema>();
      // HH0.3: only the published report is visible; an in-progress
      // candidate (written but not yet pointer-switched) never shows.
      const report = await loadPublishedReport(ctx);
      const stateRows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
      const state = stateRows[0];
      if (!report) {
        return {
          viewerIsOwner: owner,
          report: null,
          refresh: presentRefreshState(state, owner),
        };
      }
      const rows = await db.select().from(schema.listings).where(eq(schema.listings.reportId, report.id)).orderBy(schema.listings.rank);
      // HH1.3: owner decisions live outside the report (keyed by the
      // stable address+city identity) so they survive weekly
      // re-issues. They are the owner's private state: only an owner
      // reader's response carries them; everyone else gets null.
      const decisionByKey = new Map<string, "favorite" | "excluded" | "viewed">();
      if (owner) {
        const stateRowsAll = await db.select().from(schema.listingUserStates);
        for (const s of stateRowsAll) {
          if (s.decision) decisionByKey.set(s.stableKey, s.decision);
        }
      }
      const nowMs = Date.now();
      // HH0.4: sold / off_market rows stay in the database (history is
      // never deleted) but are filtered out HERE, at the getReport
      // layer, so the recommendation surface only ever carries
      // actionable and degraded listings. Filtering at read time —
      // rather than at ingest — keeps the ingest acceptance contract
      // (HH0.2/HH0.3) untouched and lets a later status correction
      // revive a row without re-research. See DATA-PLAN (HH0.4).
      const presentListing = (row: (typeof rows)[number]) => {
        const subScores: SubScores = {
          hardCriteria: row.scoreHardCriteria,
          environment: row.scoreEnvironment,
          school: row.scoreSchool,
          ageCondition: row.scoreAgeCondition,
          space: row.scoreSpace,
          priceComps: row.scorePriceComps,
        };
        const rubric = computeRubricScore(subScores);
        const hasSubScores = rubric.presentCount > 0;
        const stableKey = listingStableKey(row.address, row.city);
        return {
          id: row.id,
          stableKey,
          schoolSource: row.schoolSource,
          schoolAsOf: row.schoolAsOf,
          schoolFreshness: sourceFreshness(row.schoolAsOf, nowMs),
          previousPrice: row.prevPrice,
          previousStatus: row.prevStatus,
          decision: decisionByKey.get(stableKey) ?? null,
          checklist: buildViewingChecklist({
            environmentSummary: row.environmentSummary,
            conditionSummary: row.conditionSummary,
            lotSqft: row.lotSqft,
            hoaMonthly: row.hoaMonthly,
          }),
          rank: row.rank,
          score: row.score,
          address: row.address,
          city: row.city,
          url: row.url,
          price: row.price,
          bedrooms: row.bedrooms,
          bathrooms: row.bathrooms,
          sqft: row.sqft,
          lotSqft: row.lotSqft,
          yearBuilt: row.yearBuilt,
          daysOnMarket: row.daysOnMarket,
          pricePerSqft: row.pricePerSqft,
          priceChange: row.priceChange,
          hoaMonthly: row.hoaMonthly,
          status: row.status,
          statusVerifiedAt: row.statusVerifiedAt,
          statusLabel: statusLabel(row.status),
          statusVerifiedLabel: formatStatusVerifiedAt(row.statusVerifiedAt),
          statusTier: statusTier(row.status) === "actionable" ? ("actionable" as const) : ("degraded" as const),
          subScores: hasSubScores ? subScores : null,
          scoreComplete: rubric.complete,
          scorePresentCount: rubric.presentCount,
          schoolSummary: row.schoolSummary,
          environmentSummary: row.environmentSummary,
          conditionSummary: row.conditionSummary,
          verdict: row.verdict,
          caution: row.caution,
        };
      };
      const visibleRows = rows.filter((row) => !isExcludedStatus(row.status));
      return {
        viewerIsOwner: owner,
        report: {
          id: report.id,
          asOf: report.asOf,
          mortgageRate: report.mortgageRate,
          rateLabel: report.rateLabel,
          rateSource: report.rateSource,
          rateUrl: report.rateUrl,
          rateAsOf: report.rateAsOf,
          rateFreshness: sourceFreshness(report.rateAsOf, nowMs),
          dataFreshness: sourceFreshness(report.asOf, nowMs),
          summary: report.summary,
          createdAt: report.createdAt.toISOString(),
          listings: visibleRows.filter((row) => statusTier(row.status) === "actionable").map(presentListing),
          degradedListings: visibleRows.filter((row) => statusTier(row.status) === "degraded").map(presentListing),
        },
        refresh: presentRefreshState(state, owner),
      };
    },
  }),

  setListingDecision: defineAction({
    description: "Owner-only: set or clear the owner's favorite / excluded / viewed decision for one listing, keyed by its stable address+city identity so it survives weekly re-issues.",
    request: z.object({
      stableKey: z.string().min(3).max(240),
      decision: z.enum(["favorite", "excluded", "viewed"]).nullable(),
    }),
    response: z.object({
      ok: z.boolean(),
      status: z.enum(["saved", "forbidden"]),
      decision: z.enum(["favorite", "excluded", "viewed"]).nullable(),
    }),
    async handler(ctx, args) {
      // HH1.3 owner gate, checked BEFORE any write: a non-owner or
      // anonymous caller is forbidden and writes nothing. Decisions
      // are mutually exclusive — one stored state per listing.
      if (!isOwner(ctx)) {
        return { ok: false, status: "forbidden" as const, decision: null };
      }
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.listingUserStates)
        .where(eq(schema.listingUserStates.stableKey, args.stableKey))
        .limit(1);
      if (existing[0]) {
        await db
          .update(schema.listingUserStates)
          .set({ decision: args.decision, updatedAt: new Date() })
          .where(eq(schema.listingUserStates.stableKey, args.stableKey));
      } else {
        await db.insert(schema.listingUserStates).values({
          stableKey: args.stableKey,
          decision: args.decision,
          updatedAt: new Date(),
        });
      }
      ctx.invalidateQueries();
      return { ok: true, status: "saved" as const, decision: args.decision };
    },
  }),

  initializeReport: defineAction({
    description: "Owner-only one-time seeding of the initial September 19 snapshot report when the database is still empty.",
    request: z.object({}),
    // L0.3: additive typed status on every path; ok/created keep
    // their previous meaning for existing callers.
    response: z.object({
      ok: z.boolean(),
      created: z.boolean(),
      status: z.enum(["created", "already_initialized", "error", "forbidden"]),
    }),
    async handler(ctx) {
      // Owner gate before any database read or write.
      if (!isOwner(ctx)) return { ok: false, created: false, status: "forbidden" as const };
      const db = ctx.db<typeof schema>();
      const existing = await db.select({ id: schema.reports.id }).from(schema.reports).limit(1);
      if (existing[0]) return { ok: true, created: false, status: "already_initialized" as const };
      const inserted = await db.insert(schema.reports).values({
        published: 1,
        asOf: "2026-09-19T12:00:00-07:00",
        mortgageRate: 7.13,
        rateLabel: "30 年固定 jumbo 参考利率",
        rateSource: "Bankrate via WSJ Buy Side",
        rateUrl: "https://www.wsj.com/buyside/personal-finance/mortgage/mortgage-rates-today-9-16-2026",
        summary: "本周优先看 Sunnyvale 的空间与学区平衡，再比较 Santa Clara 的单位面积性价比；Cupertino 学区强，但同预算下房屋普遍更小。",
      }).returning({ id: schema.reports.id });
      const report = inserted[0];
      if (!report) return { ok: false, created: false, status: "error" as const };
      await db.insert(schema.listings).values(initialListings.map((item) => ({ ...item, reportId: report.id })));
      await setRefreshState(ctx, "idle", null, "已载入 9 月 19 日快照", { publishedReportId: report.id });
      ctx.invalidateQueries();
      return { ok: true, created: true, status: "created" as const };
    },
  }),

  refreshReport: defineAction({
    description: "Start a weekly refresh: spawns the research task that re-verifies listings, statuses, schools, and the mortgage rate, then calls back into ingestResearch.",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), status: z.enum(["started", "already_running", "error", "forbidden"]), message: z.string() }),
    async handler(ctx) {
      // Admit the owner, or the scheduler's platform invocation
      // (space_action execution arrives viewer-less on the daemon's
      // direct action channel). Any other caller is rejected before any
      // state write or task spawn.
      if (!isOwner(ctx) && !isScheduledPlatformCall(ctx)) {
        return { ok: false, status: "forbidden" as const, message: "仅报告所有者可以刷新" };
      }
      const db = ctx.db<typeof schema>();
      const stateRows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
      // A stale "running" row is a dead refresh: fall through and start
      // over it (the setRefreshState below overwrites the old row).
      const currentState = stateRows[0];
      if (currentState?.status === "running" && !isStaleRunningState(currentState.status, currentState.updatedAt, new Date())) {
        return { ok: true, status: "already_running" as const, message: "刷新已经在进行中" };
      }
      // HH0.2 generation contract: mint this refresh's generation id
      // BEFORE spawning the task and store it on the state row. The
      // task is instructed to echo it back verbatim in its callback;
      // ingestResearch ignores task-channel callbacks whose generation
      // is missing or belongs to another generation. Starting the new
      // generation also clears any claim marker a previous generation's
      // callback may have left, so a late winner of the old generation
      // can no longer settle or publish into this one.
      const generation = newGenerationId();
      // L1.1: this attempt's start instant, recorded in the same
      // write that starts the generation (updatedAt shares it).
      // lastSuccessAt is deliberately untouched: the previous
      // success stands until a new publish replaces it (L1.4).
      const attemptAt = new Date();
      // L1.3 atomic start: the generation starts in ONE conditional
      // UPDATE that lands only while no fresh refresh is running
      // (not running, or running past the stale threshold). A
      // concurrent double-click that read the same idle row matches
      // zero rows here and reuses the running task — it never spawns
      // a second one. With no state row yet, a conflict-free insert
      // plays the same role.
      const startValues = {
        status: "running" as const,
        taskId: null,
        message: "正在核对房源、街道环境、学校与利率",
        generation,
        claimedGeneration: null,
        lastAttemptAt: attemptAt,
        updatedAt: attemptAt,
      };
      const startedRows = await db
        .update(schema.refreshState)
        .set(startValues)
        .where(
          and(
            eq(schema.refreshState.id, 1),
            or(
              ne(schema.refreshState.status, "running"),
              lt(schema.refreshState.updatedAt, new Date(attemptAt.getTime() - staleRefreshThresholdMs)),
            ),
          ),
        )
        .returning({ id: schema.refreshState.id });
      if (startedRows.length !== 1) {
        const insertedRows = currentState
          ? []
          : await db
              .insert(schema.refreshState)
              .values({ id: 1, ...startValues })
              .onConflictDoNothing()
              .returning({ id: schema.refreshState.id });
        if (insertedRows.length !== 1) {
          return { ok: true, status: "already_running" as const, message: "刷新已经在进行中" };
        }
      }
      ctx.invalidateQueries();
      // L0.5 / shared pages: an unavailable agent backend (including
      // a shared copy, where agent calls never run) settles through
      // the same fixed error message below; the raw exception is
      // neither logged nor returned.
      const task = await ctx.agent.spawnTask(
        `为一个南湾每周看房报告做一次完整刷新。研究当前在售的 Santa Clara、Sunnyvale、Cupertino 独栋住宅，预算 $2,000,000–$3,000,000，至少 3 卧。核心排序维度：性价比、安静住宅环境（排除紧邻高速或主要干道）、房龄/翻新状态、室内面积、学校质量或靠谱私校距离。必须打开并核对每个保留房源的真实页面和地图/道路背景，优先 Redfin，保持每个公开 URL 原样。给出 8–15 套有理由的短名单并排序，不能编造缺失字段；已 pending/contingent 可保留但必须标注。另查找有日期的当前 30 年 jumbo 固定按揭利率（若无 jumbo，才使用 30 年固定全国平均，并写清标签和来源 URL）。为每套写简洁中文 schoolSummary、environmentSummary、conditionSummary、verdict、caution。每套必须给出 status（active / contingent / pending / unknown / sold / off_market 之一）和 statusVerifiedAt（你最后一次打开该房源页面确认其挂牌状态的时刻，Unix 毫秒时间戳；确实无法确认时给 null，不得编造）。每套必须给出 subScores 分项分（0–100 整数）：hardCriteria 硬条件（3+ 卧、独栋、预算内等硬性达标程度）、environment 环境（安静程度与道路远近）、school 学校/私校、ageCondition 房龄/状态、space 空间、priceComps 价格/可比成交性价比；某一项确实无法评估时该项给 null，不得用 0 冒充；score 字段给出你的综合参考分即可，最终总分由服务端按公开权重用分项分计算。asOf 使用带时区 ISO 时间。若研究无法完成，回传失败状态与中文错误说明。回传 ingestResearch 时必须原样带回本代标识：在回传参数中包含 generation 字段，值固定为 ${generation}（成功与失败两种回传都必须带；缺失或不一致的回传会被忽略）。另外，每套房源如能确认学校评分的来源，给出 schoolSource（来源名称，如评分机构或学校官网）与 schoolAsOf（该来源数据的日期，ISO 日期）；报告级给出 rateAsOf（所采用按揭利率来源的发布日期，ISO 日期）。确实无法确认时一律给 null，不得编造来源或日期。`,
        { expectsAction: "ingestResearch", dedupeKey: "weekly-south-bay-home-report" },
      ).catch(() => null);
      // HH0.2: both post-spawn writes go through the generation CAS.
      // The initial "running" write above stays unconditional (it IS
      // this generation's start), but by the time spawnTask returns
      // the state may no longer be this generation's to write: its
      // callback may already have settled it, or a newer generation
      // may have started over a stale row. A CAS miss writes nothing
      // and the response is derived from the re-read current state.
      if (!task || !task.ok) {
        const applied = await casSpawnTailState(ctx, generation, "error", null, "刷新任务未能启动，请稍后重试");
        ctx.invalidateQueries();
        if (applied) {
          return { ok: false, status: "error" as const, message: "刷新任务未能启动" };
        }
        return refreshOutcomeAfterCasMiss(ctx, "error");
      }
      const applied = await casSpawnTailState(ctx, generation, "running", task.taskId, "正在核对房源、街道环境、学校与利率");
      if (applied) {
        return { ok: true, status: "started" as const, message: "已开始刷新，完成后会自动更新" };
      }
      return refreshOutcomeAfterCasMiss(ctx, "started");
    },
  }),

  ingestResearch: defineAction({
    description: "Callback for the refresh research task: validates, rubric-scores, ranks, and atomically publishes a refreshed report, or settles the refresh to error on failure.",
    request: z.discriminatedUnion("success", [
      z.object({
        success: z.literal(false),
        error: z.string().min(1).max(500),
        // HH0.2 generation contract: the refresh generation this
        // callback belongs to, echoed verbatim from the task prompt.
        // Optional in the schema for legacy callers; task-channel
        // callbacks that omit or mismatch it are ignored by the gate.
        generation: z.string().min(1).max(128).optional(),
      }),
      z.object({
        success: z.literal(true),
        generation: z.string().min(1).max(128).optional(),
        asOf: z.string().min(10),
        mortgageRate: z.number().min(0.1).max(20),
        rateLabel: z.string().min(2).max(120),
        rateSource: z.string().min(2).max(120),
        rateUrl: z.string().url(),
        // HH1.5: the rate source's own date (ISO). Optional for
        // legacy-shaped callbacks; absent stays null (日期未知).
        rateAsOf: z.string().min(4).max(40).nullable().optional(),
        summary: z.string().min(10).max(1000),
        listings: z.array(listingInputSchema).min(3).max(20),
      }),
    ]),
    // L0.3: additive typed status on every path; ok/saved keep their
    // previous meaning for existing callers.
    response: z.object({
      ok: z.boolean(),
      saved: z.number(),
      status: z.enum(["saved", "ignored", "error", "forbidden"]),
    }),
    async handler(ctx, args) {
      // Ingest is a write path: reject before any state write or insert.
      // Admit the owner, or the research task's platform return callback:
      // a task spawned with expectsAction "ingestResearch" returns on the
      // daemon-validated "space-task-return-…" channel with no viewer.
      // Any other viewer-less or non-owner call is denied.
      if (!isOwner(ctx) && !isTaskReturnCallback(ctx)) return { ok: false, saved: 0, status: "forbidden" as const };
      // Generation binding + idempotency (HH0.2) and whole-issue atomic
      // visibility (HH0.3), in order:
      //  1. Generation gate: a task-channel callback may settle only
      //     its own still-running generation — while it runs the
      //     callback must echo the stored generation (a missing or
      //     mismatched generation is an old generation's late return;
      //     its failure callbacks carry no asOf, so decideIngestCallback
      //     alone cannot tell them apart), and once the generation has
      //     settled, same- and foreign-generation callbacks alike are
      //     ignored so it can never settle or publish twice — in both
      //     cases: ignore, state untouched.
      //  2. decideIngestCallback filters provably stale callbacks
      //     against the published report: a success no newer than it, a
      //     success stamped before this refresh started, any late
      //     failure after the state settled.
      //  3. Atomic claim arbitration: the callback stamps its own claim
      //     token into claimed_generation with a conditional UPDATE that
      //     matches only while the row is exactly what this call read
      //     (id, status, updatedAt, generation) AND still unclaimed.
      //     Exactly one callback per generation can hold the claim. A
      //     loser re-reads once: if the generation is already claimed,
      //     or the gate/decision no longer passes, it is ignored with
      //     saved=0 — there is no "still applicable, proceed directly"
      //     path around the claim.
      //  4. The claim holder writes the new report as an invisible
      //     candidate (published=0, all listings), then publishes with a
      //     single CAS on refresh_state — conditioned on its claim
      //     token, the generation, and status still "running" — that
      //     switches published_report_id and settles the state in the
      //     same write. Settling to error uses the same claim-bound CAS,
      //     so a loser or an old generation can neither publish nor
      //     settle the current generation.
      const db = ctx.db<typeof schema>();
      const fromTaskChannel = isTaskReturnCallback(ctx);
      const incomingGeneration = args.generation ?? null;
      const readIngestInputs = async () => {
        const stateRows = await db.select().from(schema.refreshState).where(eq(schema.refreshState.id, 1)).limit(1);
        const published = await loadPublishedReport(ctx);
        return { state: stateRows[0], latestAsOf: published?.asOf ?? null };
      };
      const gateFor = (state: RefreshStateRow | undefined) =>
        decideGenerationGate({
          fromTaskChannel,
          refreshStatus: state?.status,
          storedGeneration: state?.generation ?? null,
          incomingGeneration,
        });
      const decideFor = (state: RefreshStateRow | undefined, latestAsOf: string | null) =>
        decideIngestCallback({
          refreshStatus: state?.status,
          refreshUpdatedAt: state?.updatedAt ?? null,
          latestReportAsOf: latestAsOf,
          incomingSuccess: args.success,
          incomingAsOf: args.success ? args.asOf : null,
        });
      const ignoredResult = () => (args.success ? { ok: true, saved: 0, status: "ignored" as const } : { ok: false, saved: 0, status: "ignored" as const });

      const firstRead = await readIngestInputs();
      if (gateFor(firstRead.state) === "ignore" || decideFor(firstRead.state, firstRead.latestAsOf) === "ignore") {
        return ignoredResult();
      }
      // The claim token this call would stamp if it wins arbitration;
      // null while unclaimed (no state row: the pre-contract path, where
      // no generation exists to arbitrate).
      let claimToken: string | null = null;
      let claimSnapshot: RefreshStateRow | undefined;
      const tryClaim = async (snapshot: RefreshStateRow): Promise<boolean> => {
        const token = newClaimToken();
        const claimRows = await db
          .update(schema.refreshState)
          .set({ claimedGeneration: token, updatedAt: new Date() })
          .where(
            and(
              eq(schema.refreshState.id, 1),
              eq(schema.refreshState.status, snapshot.status),
              eq(schema.refreshState.updatedAt, snapshot.updatedAt),
              snapshot.generation == null
                ? isNull(schema.refreshState.generation)
                : eq(schema.refreshState.generation, snapshot.generation),
              isNull(schema.refreshState.claimedGeneration),
            ),
          )
          .returning({ id: schema.refreshState.id });
        if (claimRows.length !== 1) return false;
        claimToken = token;
        claimSnapshot = snapshot;
        return true;
      };
      if (firstRead.state) {
        const won = await tryClaim(firstRead.state);
        if (!won) {
          // Lost the claim: the row changed under us — a concurrent
          // callback claimed this generation, or a new generation
          // started. Re-read once and re-check the gate and decision;
          // an already-claimed generation is a hard stop, never a
          // proceed-anyway.
          const secondRead = await readIngestInputs();
          if (
            gateFor(secondRead.state) === "ignore" ||
            decideFor(secondRead.state, secondRead.latestAsOf) === "ignore"
          ) {
            return ignoredResult();
          }
          if (!secondRead.state) return ignoredResult();
          if (secondRead.state.claimedGeneration != null) return ignoredResult();
          const wonRetry = await tryClaim(secondRead.state);
          if (!wonRetry) return ignoredResult();
        }
      }
      // Claim-bound settle: the ONLY way a claimed callback may change
      // the refresh state. One conditional UPDATE that must still see
      // this call's claim token, the claimed generation, and (for a
      // running generation) the unsettled running status — so the
      // publish-pointer switch and the settle are the same write, and a
      // callback whose generation was superseded mid-save matches zero
      // rows and changes nothing.
      // L1.1: only the publish call passes lastSuccessAt, and it
      // rides the same conditional CAS that switches the pointer —
      // a superseded or duplicate callback matches zero rows and can
      // move neither the data nor the success time. Error settles
      // never touch lastSuccessAt (L1.4: failure keeps the last
      // success and the published report).
      const settleClaimed = async (
        status: "success" | "error",
        message: string | null,
        publishedReportId?: number,
        lastSuccessAt?: Date,
      ): Promise<boolean> => {
        if (claimToken == null || !claimSnapshot) {
          await setRefreshState(ctx, status, null, message, {
            ...(publishedReportId != null ? { publishedReportId } : {}),
            ...(lastSuccessAt != null ? { lastSuccessAt } : {}),
          });
          return true;
        }
        const rows = await db
          .update(schema.refreshState)
          .set({
            status,
            taskId: null,
            message,
            claimedGeneration: null,
            updatedAt: new Date(),
            ...(publishedReportId != null ? { publishedReportId } : {}),
            ...(lastSuccessAt != null ? { lastSuccessAt } : {}),
          })
          .where(
            and(
              eq(schema.refreshState.id, 1),
              eq(schema.refreshState.claimedGeneration, claimToken),
              claimSnapshot.generation == null
                ? isNull(schema.refreshState.generation)
                : eq(schema.refreshState.generation, claimSnapshot.generation),
              ...(claimSnapshot.status === "running" ? [eq(schema.refreshState.status, "running")] : []),
            ),
          )
          .returning({ id: schema.refreshState.id });
        return rows.length === 1;
      };
      if (!args.success) {
        // Failure settle is claim-bound: if this call's claim was
        // superseded (a new generation started), settleClaimed matches
        // zero rows and the new generation's running state is left
        // exactly as it is.
        // L0.5: args.error is free text from the research task; it
        // is deliberately discarded — only the fixed category
        // message is stored or shown.
        await settleClaimed("error", RESEARCH_FAILURE_MESSAGE);
        ctx.invalidateQueries();
        return { ok: false, saved: 0, status: "error" as const };
      }
      const clean = args.listings
        .filter((item) => item.url.startsWith("https://www.redfin.com/"))
        .filter((item) => item.price >= 2_000_000 && item.price <= 3_000_000 && item.bedrooms >= 3)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 20);
      if (clean.length < 3) {
        await settleClaimed("error", "刷新结果不足 3 套已核实房源，保留上一期报告");
        ctx.invalidateQueries();
        return { ok: false, saved: 0, status: "error" as const };
      }
      // HH0.3 pre-save integrity: a duplicated URL, or a duplicated
      // address after case/whitespace normalization, in the filtered
      // result means this round's data is untrustworthy — insert nothing
      // and keep the previous report.
      const seenUrls = new Set<string>();
      const seenAddresses = new Set<string>();
      let hasDuplicate = false;
      for (const item of clean) {
        const addressKey = item.address.trim().toLowerCase();
        if (seenUrls.has(item.url) || seenAddresses.has(addressKey)) {
          hasDuplicate = true;
          break;
        }
        seenUrls.add(item.url);
        seenAddresses.add(addressKey);
      }
      if (hasDuplicate) {
        await settleClaimed("error", "刷新结果存在重复房源，保留上一期报告");
        ctx.invalidateQueries();
        return { ok: false, saved: 0, status: "error" as const };
      }
      // HH0.3 candidate write: the report and ALL its listings are
      // written as an invisible candidate (published=0, pointer still
      // on the previous issue). getReport keeps returning the previous
      // published report — with its original date — until the publish
      // CAS below switches the pointer in the same write that settles
      // the state. A failure anywhere in this block leaves at most an
      // invisible candidate behind; the state settles to error and the
      // refresh can be retried.
      // HH1.3: snapshot the CURRENT published issue's listings by
      // stable key before the candidate is written, so each new row
      // can record its previous price / status when they changed.
      // Owner decisions need no copying: they live in
      // listing_user_states keyed by the same stable identity.
      const previousReport = await loadPublishedReport(ctx);
      const previousByKey = new Map<string, { price: number; status: string }>();
      if (previousReport) {
        const prevRows = await db.select().from(schema.listings).where(eq(schema.listings.reportId, previousReport.id));
        for (const r of prevRows) {
          previousByKey.set(listingStableKey(r.address, r.city), { price: r.price, status: r.status });
        }
      }
      let candidateId: number | null = null;
      try {
        const inserted = await db.insert(schema.reports).values({
          published: 0,
          asOf: args.asOf,
          mortgageRate: args.mortgageRate,
          rateLabel: args.rateLabel,
          rateSource: args.rateSource,
          rateUrl: args.rateUrl,
          rateAsOf: args.rateAsOf ?? null,
          summary: args.summary,
        }).returning({ id: schema.reports.id });
        const report = inserted[0];
        if (!report) {
          await settleClaimed("error", "报告保存失败，保留上一期报告");
          return { ok: false, saved: 0, status: "error" as const };
        }
        candidateId = report.id;
        // HH0.5: the stored total is computed from the sub-scores by
        // the rubric (weighted renormalized mean — see rubric.ts and
        // DATA-PLAN); the agent's own score is only a fallback for
        // listings that carry no sub-scores at all. rankListings
        // re-ranks by that total (actionable tier first, degraded
        // after, price as tie-break). HH0.4: sold / off_market rows
        // are still inserted — history is never deleted — with ranks
        // trailing the visible list; getReport filters them out of
        // the recommendation surface.
        type ScoredListing = (typeof clean)[number] & { rubricTotal: number | null };
        const scored: ScoredListing[] = clean.map((item) => ({
          ...item,
          rubricTotal: item.subScores ? computeRubricScore(item.subScores).total : null,
        }));
        const rankedVisible = rankListings(
          scored,
          (entry) => entry.rubricTotal,
          (entry) => entry.score,
        );
        const excludedEntries = scored.filter((entry) => isExcludedStatus(entry.status));
        const toInsertRow = (entry: ScoredListing, rank: number, score: number) => {
          // HH1.3: mark price / status changes against the previous
          // published issue (same stable key). Unchanged or
          // first-appearance listings store null — no marker shown.
          const change = diffListingChanges(
            previousByKey.get(listingStableKey(entry.address, entry.city)),
            entry,
          );
          return {
          rank,
          score,
          address: entry.address,
          city: entry.city,
          url: entry.url,
          price: entry.price,
          bedrooms: entry.bedrooms,
          bathrooms: entry.bathrooms,
          sqft: entry.sqft,
          lotSqft: entry.lotSqft,
          yearBuilt: entry.yearBuilt,
          daysOnMarket: entry.daysOnMarket,
          pricePerSqft: entry.pricePerSqft,
          priceChange: entry.priceChange,
          hoaMonthly: entry.hoaMonthly,
          status: entry.status,
          statusVerifiedAt: entry.statusVerifiedAt ?? null,
          schoolSource: entry.schoolSource ?? null,
          schoolAsOf: entry.schoolAsOf ?? null,
          prevPrice: change.previousPrice,
          prevStatus: change.previousStatus,
          scoreHardCriteria: entry.subScores?.hardCriteria ?? null,
          scoreEnvironment: entry.subScores?.environment ?? null,
          scoreSchool: entry.subScores?.school ?? null,
          scoreAgeCondition: entry.subScores?.ageCondition ?? null,
          scoreSpace: entry.subScores?.space ?? null,
          scorePriceComps: entry.subScores?.priceComps ?? null,
          schoolSummary: entry.schoolSummary,
          environmentSummary: entry.environmentSummary,
          conditionSummary: entry.conditionSummary,
          verdict: entry.verdict,
          caution: entry.caution,
          reportId: report.id,
          };
        };
        const rowsToInsert = [
          ...rankedVisible.map((entry) => toInsertRow(entry.item, entry.rank, entry.score)),
          ...excludedEntries.map((entry, index) =>
            toInsertRow(entry, rankedVisible.length + index + 1, entry.rubricTotal ?? entry.score),
          ),
        ];
        await db.insert(schema.listings).values(rowsToInsert);
      } catch {
        await settleClaimed("error", "报告保存失败，保留上一期报告");
        ctx.invalidateQueries();
        return { ok: false, saved: 0, status: "error" as const };
      }
      // Publish: one claim/generation/status-conditioned CAS switches
      // the pointer, settles to success, and stamps lastSuccessAt
      // atomically (L1.1). If it matches zero
      // rows, this generation was superseded while saving — the
      // candidate stays invisible, the new generation's state is not
      // settled, and this callback reports saved=0.
      const published = await settleClaimed("success", `已更新 ${clean.length} 套房源`, candidateId, new Date());
      if (!published) {
        return { ok: true, saved: 0, status: "ignored" as const };
      }
      await db.update(schema.reports).set({ published: 1 }).where(eq(schema.reports.id, candidateId));
      ctx.invalidateQueries();
      return { ok: true, saved: clean.length, status: "saved" as const };
    },
  }),
} satisfies ActionsModule;

export type Actions = typeof Actions;
