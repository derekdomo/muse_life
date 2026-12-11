import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type ReportPayload = NonNullable<ApiResponse<typeof api, "getReport">["report"]>;
type Listing = ReportPayload["listings"][number];
type Decision = "favorite" | "excluded" | "viewed";
type RefreshState = ApiResponse<typeof api, "getReport">["refresh"];

type CityFilter = "全部" | "Santa Clara" | "Sunnyvale" | "Cupertino";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const compactMoney = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});

// HH1.1 default annual assumptions (mirror of the server defaults in
// server/src/decision.ts). Both are estimates, labelled as such.
const DEFAULT_TAX_RATE_PCT = 1.18;
const DEFAULT_INSURANCE_RATE_PCT = 0.2;
const DEFAULT_DOWN_PAYMENT_PCT = 30;

// Monthly cost estimate (HH1.1): the same formula the server
// documents — 30-year P&I amortization, tax/insurance as a yearly
// percentage of price spread over 12 months, HOA as recorded. An
// unknown HOA is never folded into the total as 0: the total stays
// null and the UI shows the subtotal with an explicit note.
function costBreakdown(price: number, downPaymentPct: number, annualRatePct: number, taxRatePct: number, insuranceRatePct: number, hoaMonthly: number | null) {
  const principal = price * (1 - downPaymentPct / 100);
  const monthlyRate = annualRatePct / 100 / 12;
  const months = 360;
  const factor = Math.pow(1 + monthlyRate, months);
  const principalInterest = monthlyRate === 0
    ? principal / months
    : (principal * monthlyRate * factor) / (factor - 1);
  const propertyTaxMonthly = (price * (taxRatePct / 100)) / 12;
  const insuranceMonthly = (price * (insuranceRatePct / 100)) / 12;
  const hoaKnown = typeof hoaMonthly === "number" && Number.isFinite(hoaMonthly);
  const subtotalExcludingHoa = principalInterest + propertyTaxMonthly + insuranceMonthly;
  return {
    principalInterest,
    propertyTaxMonthly,
    insuranceMonthly,
    hoaMonthly: hoaKnown ? hoaMonthly : null,
    hoaKnown,
    subtotalExcludingHoa,
    totalMonthly: hoaKnown ? subtotalExcludingHoa + (hoaMonthly as number) : null,
  };
}

type CostInputs = { downPayment: number; rate: number; taxRate: number; insuranceRate: number };

function formatAsOf(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(parsed);
}

function formatDateOnly(value: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(parsed);
}

// Status text for a previous-issue status value (HH1.3 change
// markers). Same symbol + text convention as the server labels.
const STATUS_TEXT: Record<string, string> = {
  active: "● 在售",
  contingent: "◐ 已有条件成交",
  pending: "◐ 待成交",
  unknown: "◐ 状态未确认",
  sold: "■ 已售出",
  off_market: "■ 已下架",
};

const DECISION_META: Record<Decision, { symbol: string; label: string; activeLabel: string }> = {
  favorite: { symbol: "★", label: "收藏", activeLabel: "已收藏" },
  excluded: { symbol: "✕", label: "排除", activeLabel: "已排除" },
  viewed: { symbol: "✓", label: "已看房", activeLabel: "已看房" },
};

// L2.3: per-listing save feedback for the decision mutation. The
// attempted choice is kept in this state through saving / saved /
// error, so a failure never silently drops what the owner picked —
// the error line names the retained choice and its retry button
// resubmits exactly that choice. Symbol + words, never colour alone.
// L2.4 state vocabulary — six states, six symbols, never one generic
// prompt and never colour alone: ◐ 加载中 / ○ 暂无数据·无符合项 /
// ⊘ 无权限 / ◑ 部分数据 / ✕ 读取失败 / ⚠ stale (the pre-existing
// 7-day rule only; surfaces without an existing threshold show their
// real date and claim no freshness verdict).
type DecisionSaveState = { phase: "saving" | "saved" | "error"; decision: Decision | null; errorText?: string; forbidden?: boolean };

function decisionChoiceText(decision: Decision | null) {
  return decision ? `${DECISION_META[decision].symbol} ${DECISION_META[decision].activeLabel}` : "清除标记";
}

// L2.1: weights mirror RUBRIC_WEIGHTS in server/src/rubric.ts (the
// validator cross-checks them); the client still never recomputes a
// score, it only shows the formula the server actually used.
const SUBSCORE_FIELDS = [
  ["hardCriteria", "硬条件", 20],
  ["environment", "环境", 20],
  ["school", "学校/私校", 20],
  ["ageCondition", "房龄/状态", 15],
  ["space", "空间", 10],
  ["priceComps", "价格/可比成交", 15],
] as const;

const RANKING_NOTE = "排名（派生值）：刷新落库时在售在前、降级在后，组内按总分降序，同分价格低者优先，再按回传顺序。";

function SubScoreDetail({ listing }: { listing: Listing }) {
  if (!listing.subScores) {
    return (
      <div className="subscore-block">
        <span>分项分（评估分）</span>
        <p>本房源尚无分项评分（缺失项：六项分项分全部未评分），总分 {listing.score} 分沿用报告回传的综合评估分，未按分项权重公式计算；评估分不是原始挂牌字段。</p>
        <p>{RANKING_NOTE}</p>
      </div>
    );
  }
  const missing = SUBSCORE_FIELDS.filter(([key]) => listing.subScores?.[key] === null || listing.subScores?.[key] === undefined).map(([, label]) => label);
  return (
    <div className="subscore-block">
      <span>分项分（评估分 · 总分 {listing.score} 分）</span>
      <ul className="subscore-list">
        {SUBSCORE_FIELDS.map(([key, label, weight]) => (
          <li key={key}>
            <span>{label}（权重 {weight}%）</span>
            <strong>{listing.subScores?.[key] ?? "未评分"}</strong>
          </li>
        ))}
      </ul>
      <p>来源与公式：分项分是研究任务给出的 0–100 评估分，不是原始挂牌字段；总分 = 四舍五入（Σ 已评分项 × 权重 ÷ Σ 已评分项权重），缺项未按 0 分计。</p>
      {listing.scoreComplete ? (
        <p>六项齐全，缺失项：无。</p>
      ) : (
        <p>分项不完整（已评 {listing.scorePresentCount}/6），缺失项：{missing.join("、") || "未知"}。</p>
      )}
      <p>{RANKING_NOTE}</p>
    </div>
  );
}

// L2.1: one provenance block per listing, inside the existing
// 「查看判断依据」 expander — which visible values are raw report
// fields, which are research conclusions or derived markers, where
// they came from, and what this listing is actually missing. Only
//口径 that exist in the code are stated; unrecorded provenance is
// said to be unrecorded, never invented.
// L2.4: the conclusion each missing field actually blocks — the
// partial-data line names only the ones this listing is missing,
// never the whole set.
const MISSING_BLOCKS: Record<string, string> = {
  "占地面积": "占地大小比较",
  "建造年份": "房龄",
  "挂牌天数": "挂牌多久",
  "单价": "报告单价",
  "HOA": "含 HOA 的月成本合计",
  "状态核验时间": "挂牌状态何时核验",
  "学校评分来源": "学校评分出处",
  "学校评分日期": "学校评分是否过期",
  "要确认事项": "报告点名的风险事项",
};

function ListingProvenance({ listing }: { listing: Listing }) {
  const missing: string[] = [];
  if (listing.lotSqft === null) missing.push("占地面积");
  if (listing.yearBuilt === null) missing.push("建造年份");
  if (listing.daysOnMarket === null) missing.push("挂牌天数");
  if (listing.pricePerSqft === null) missing.push("单价");
  if (listing.hoaMonthly === null) missing.push("HOA");
  if (listing.statusVerifiedAt === null) missing.push("状态核验时间");
  if (!listing.schoolSource) missing.push("学校评分来源");
  if (!listing.schoolAsOf) missing.push("学校评分日期");
  if (!listing.caution) missing.push("要确认事项");
  return (
    <div className="subscore-block">
      <span>来源、标签与缺失项</span>
      <p>原始字段：价格、卧卫、室内/占地面积、建造年份、单价、挂牌天数、HOA 与挂牌状态均按已发布报告的记录原样显示，房源链接见下方「查看 Redfin」；单价是报告字段，本页未用价格 ÷ 面积重算，挂牌天数也不按今天重算。「降价」只在报告的价格变化字段为负时显示其绝对值，不是与上期价格相减。</p>
      <p>研究结论：推荐理由、居住环境、学校、房屋状态与要确认事项是报告的研究文本，不是原始字段；除上面学校评分的来源与日期外，代码未记录逐段来源与日期。</p>
      <p>派生值：状态分级只把「在售」算可直接行动，已有条件成交/待成交/状态未确认降级展示，已售出/已下架由服务端过滤、不返回本页；价格/状态变化标记按规范化的地址 + 城市与上一期已发布报告匹配，仅数值不同才显示，无标记可能是未变或首次出现，代码不区分。收藏/排除/已看房是本人标记，不是研究结论。</p>
      {missing.length > 0 ? <p>◑ 部分数据：已有字段照常显示；下面点名的缺失字段没有按 0 或猜测填充，因此无法确认的只有：{missing.map((field) => MISSING_BLOCKS[field] ?? field).join("、")}。状态核验时间没有既定过期阈值，只如实显示核验时刻，不据此宣称 stale。</p> : null}
      <p>缺失项：{missing.length > 0 ? `${missing.join("、")}未记录（页面显示未知/未标注，不猜测填充）` : "上述可空字段均有记录"}。</p>
    </div>
  );
}

// L1.5: full instant for sync times (viewer-local), or an honest
// 未知 — a missing record is never backfilled from the report date.
function formatSyncTime(value: string | null) {
  if (!value) return "未知";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(parsed);
}

// L1.2/L1.5: the sync state line renders ONLY the server's persistent
// state (polled while running, stopping as soon as it is not) — no
// fixed-duration timer ever pretends a sync finished. Symbol + words,
// never colour alone. The three times stay distinct: report data
// date (in the intro line, or here when there is no report yet), last
// successful sync, and this/last attempt.
const SYNC_STATE_TEXT: Record<RefreshState["status"], string> = {
  idle: "○ 未在同步",
  running: "◐ 同步进行中",
  success: "✓ 同步成功",
  error: "⚠ 同步失败 · 可重试",
};

function SyncStatus({ refresh, dataDate }: { refresh: RefreshState; dataDate?: string }) {
  return (
    <div className="sync-status" aria-label="周研究同步状态">
      <p className="sync-state-line">
        <span className="sync-chip">{SYNC_STATE_TEXT[refresh.status]}</span>
        {refresh.message ? <span>{refresh.message}</span> : null}
      </p>
      <dl className="sync-times">
        {dataDate !== undefined ? <div><dt>报告数据日期</dt><dd>{dataDate}</dd></div> : null}
        <div><dt>最后成功同步</dt><dd>{formatSyncTime(refresh.lastSuccessAt)}</dd></div>
        <div>
          <dt>{refresh.status === "running" ? "本次尝试时间" : "上次尝试时间"}</dt>
          <dd>{formatSyncTime(refresh.lastAttemptAt)}</dd>
        </div>
      </dl>
      <p className="cost-note">来源：服务端持久同步记录；运行超过 2 小时仍未回传时，读取时映射为可重试失败。无记录的时间显示「未知」，不从报告日期推导。最后成功同步没有另设过期阈值，只显示真实时间。</p>
    </div>
  );
}

function StaleBadge() {
  return <span className="stale-badge">⚠ stale · 已超过 7 天</span>;
}

function CostBlock({ listing, costs }: { listing: Listing; costs: CostInputs }) {
  const cost = costBreakdown(listing.price, costs.downPayment, costs.rate, costs.taxRate, costs.insuranceRate, listing.hoaMonthly);
  const loan = listing.price * (1 - costs.downPayment / 100);
  return (
    <div className="cost-block" aria-label="月成本估算分项">
      <div className="cost-head">
        <span>月成本估算（分项）</span>
        <strong>
          {money.format(cost.totalMonthly ?? cost.subtotalExcludingHoa)}
          <small>/月</small>
        </strong>
      </div>
      <ul className="cost-list">
        <li><span>本金 + 利息</span><strong>{money.format(cost.principalInterest)}</strong></li>
        <li><span>地税（估算 · {costs.taxRate.toFixed(2)}%/年）</span><strong>{money.format(cost.propertyTaxMonthly)}</strong></li>
        <li><span>房屋保险（估算 · {costs.insuranceRate.toFixed(2)}%/年）</span><strong>{money.format(cost.insuranceMonthly)}</strong></li>
        <li>
          <span>HOA（原始字段）</span>
          {cost.hoaKnown ? <strong>{money.format(cost.hoaMonthly ?? 0)}</strong> : <strong className="cost-unknown">无 / 未知 · 未计入合计</strong>}
        </li>
      </ul>
      <p className="cost-note">公式（估算值）：贷款额 = 房价 ×（1 − 首付比例）；本金 + 利息按 30 年、360 期固定摊还（月利率 = 年利率 ÷ 12）；地税与保险 = 房价 × 各自年费率 ÷ 12；合计为各分项相加。房价与 HOA 是报告原始字段，年利率的来源与日期见上方筛选区。</p>
      {cost.totalMonthly === null ? <p className="cost-note">缺失项：HOA 无记录或未知，合计为不含 HOA 的小计，没有按 0 计入。</p> : null}
      <p className="cost-note cost-excludes">估算值 · 不含维修/装修</p>
      <p className="cost-note">贷款 {compactMoney.format(loan)} · {costs.downPayment}% 首付 · 利率 {costs.rate.toFixed(2)}%</p>
    </div>
  );
}

function ChecklistBlock({ listing }: { listing: Listing }) {
  return (
    <div className="checklist-block">
      <span>看房核对清单</span>
      <ul className="checklist-list">
        {listing.checklist.map((item) => (
          <li key={item.key}>
            <span className="checklist-label">
              {item.label}
              {item.state === "from-report"
                ? <em className="checklist-from">报告数据</em>
                : <em className="checklist-unverified">未核实</em>}
            </span>
            <p>{item.detail}</p>
          </li>
        ))}
      </ul>
      <p className="checklist-note">◑ 部分数据：标「未核实」的项目报告中没有数据，看房时请亲自确认，不要当作已确认的事实；采光与屋顶 / HVAC / 电气在报告里没有对应字段，恒为未核实。{listing.lotSqft === null || listing.hoaMonthly === null ? `缺失项：${[listing.lotSqft === null ? "占地面积" : null, listing.hoaMonthly === null ? "HOA" : null].filter(Boolean).join("、")}未记录。` : ""}</p>
    </div>
  );
}

function DecisionControls({ listing, pending, saveState, onDecision }: { listing: Listing; pending: boolean; saveState?: DecisionSaveState; onDecision: (listing: Listing, decision: Decision | null) => void }) {
  return (
    <>
    <div className="decision-row" role="group" aria-label={`标记 ${listing.address} 的状态（三选一）`}>
      {(Object.keys(DECISION_META) as Decision[]).map((key) => {
        const meta = DECISION_META[key];
        const active = listing.decision === key;
        return (
          <button
            key={key}
            className={active ? "decision-button active" : "decision-button"}
            aria-pressed={active}
            disabled={pending}
            onClick={() => onDecision(listing, active ? null : key)}
          >
            <span aria-hidden="true">{meta.symbol}</span> {active ? meta.activeLabel : meta.label}
          </button>
        );
      })}
      <span className="decision-hint">收藏 / 排除 / 已看房 三选一，再点一次可清除</span>
    </div>
    {saveState?.phase === "saving" ? (
      <p className="mutation-status" role="status">◐ 正在保存标记：{decisionChoiceText(saveState.decision)}…</p>
    ) : null}
    {saveState?.phase === "saved" ? (
      <p className="mutation-status" role="status">✓ 已保存标记：{decisionChoiceText(saveState.decision)}</p>
    ) : null}
    {saveState?.phase === "error" && saveState.forbidden ? (
      <p className="mutation-status mutation-error" role="alert">
        ⊘ 无权限：{saveState.errorText} 这不是保存失败或暂无数据；刚才选择的「{decisionChoiceText(saveState.decision)}」未写入，现有报告未改动。
      </p>
    ) : null}
    {saveState?.phase === "error" && !saveState.forbidden ? (
      <p className="mutation-status mutation-error" role="alert">
        ⚠ 标记保存失败：{saveState.errorText} 刚才选择的「{decisionChoiceText(saveState.decision)}」已保留在界面上，未写入。
        <button className="mutation-retry" disabled={pending} onClick={() => onDecision(listing, saveState.decision)} aria-label={`重试保存 ${listing.address} 的标记`}>重试保存</button>
      </p>
    ) : null}
    </>
  );
}

function ListingRow({
  listing, costs, degraded = false, isOwner, decisionPending, decisionSaveStates, onDecision, compareChecked, compareDisabled, onToggleCompare,
}: {
  listing: Listing;
  costs: CostInputs;
  degraded?: boolean;
  isOwner: boolean;
  decisionPending: boolean;
  decisionSaveStates: Record<string, DecisionSaveState>;
  onDecision: (listing: Listing, decision: Decision | null) => void;
  compareChecked: boolean;
  compareDisabled: boolean;
  onToggleCompare: (listing: Listing, checked: boolean) => void;
}) {
  const schoolDate = formatDateOnly(listing.schoolAsOf);
  return (
    <article className="listing-row">
      <div className="rank-block" aria-label={`推荐第 ${listing.rank} 名`}>
        <span className="rank-number">{String(listing.rank).padStart(2, "0")}</span>
        <span className="score">{listing.score} 分</span>
      </div>

      <div className="listing-main">
        <div className="listing-heading">
          <div>
            <p className="city-label">{listing.city}</p>
            <h3>{listing.address}</h3>
          </div>
          <div className="price-block">
            <strong>{compactMoney.format(listing.price)}</strong>
            {listing.priceChange !== null && listing.priceChange < 0 ? (
              <span className="price-cut">降价 {compactMoney.format(Math.abs(listing.priceChange))}</span>
            ) : null}
          </div>
        </div>

        <p className="status-line">
          <span className="status-chip">{listing.statusLabel}</span>
          <span className="status-verified">{listing.statusVerifiedLabel}</span>
          {degraded ? <span className="degraded-badge">降级展示 · 非可直接行动</span> : null}
          {listing.decision ? (
            <span className="decision-badge">{DECISION_META[listing.decision].symbol} {DECISION_META[listing.decision].activeLabel}</span>
          ) : null}
        </p>

        {listing.previousPrice !== null || listing.previousStatus !== null ? (
          <p className="change-line">
            {listing.previousPrice !== null ? (
              <span className="change-badge">价格变化：上期 {compactMoney.format(listing.previousPrice)} → 本期 {compactMoney.format(listing.price)}</span>
            ) : null}
            {listing.previousStatus !== null ? (
              <span className="change-badge">状态变化：上期 {STATUS_TEXT[listing.previousStatus] ?? listing.previousStatus} → 本期 {listing.statusLabel}</span>
            ) : null}
          </p>
        ) : null}

        <p className="verdict">{listing.verdict}</p>

        <dl className="fact-strip">
          <div><dt>户型</dt><dd>{listing.bedrooms} 房 · {listing.bathrooms} 卫</dd></div>
          <div><dt>室内</dt><dd>{listing.sqft.toLocaleString()} ft²</dd></div>
          <div><dt>建造</dt><dd>{listing.yearBuilt ?? "未标注"}</dd></div>
          <div><dt>单价</dt><dd>{listing.pricePerSqft ? `${money.format(listing.pricePerSqft)}/ft²` : "未标注"}</dd></div>
        </dl>

        <CostBlock listing={listing} costs={costs} />

        <details>
          <summary>查看判断依据</summary>
          <div className="detail-grid">
            <div><span>居住环境</span><p>{listing.environmentSummary}</p></div>
            <div>
              <span>学校</span>
              <p>{listing.schoolSummary}</p>
              <p className="source-line">
                学校评分来源：{listing.schoolSource ?? "来源未知"} · 日期：{schoolDate ?? "日期未知"}
                {listing.schoolFreshness === "stale" ? <> <StaleBadge /></> : null}
                {listing.schoolFreshness === "unknown" ? " · ◑ 部分数据：来源或日期缺失，无法判断是否过期" : null}
              </p>
            </div>
            <div><span>房屋状态</span><p>{listing.conditionSummary}</p></div>
            {listing.caution ? <div className="caution"><span>要确认</span><p>{listing.caution}</p></div> : null}
          </div>
          <SubScoreDetail listing={listing} />
          <ListingProvenance listing={listing} />
          <ChecklistBlock listing={listing} />
        </details>

        {isOwner ? (
          <DecisionControls listing={listing} pending={decisionPending} saveState={decisionSaveStates[listing.stableKey]} onDecision={onDecision} />
        ) : null}

        <div className="listing-footer">
          <span>{listing.daysOnMarket === null ? "挂牌天数未标注" : `挂牌 ${listing.daysOnMarket} 天`}{listing.hoaMonthly ? ` · HOA ${money.format(listing.hoaMonthly)}/月` : ""}</span>
          <span className="footer-actions">
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={compareChecked}
                disabled={!compareChecked && compareDisabled}
                onChange={(event) => onToggleCompare(listing, event.target.checked)}
                aria-label={`把 ${listing.address} 加入对比`}
              />
              加入对比
            </label>
            <a href={listing.url} target="_blank" rel="noreferrer">查看 Redfin <span aria-hidden="true">↗</span></a>
          </span>
        </div>
      </div>
    </article>
  );
}

// HH1.2 fixed comparison columns — the set and order are fixed by
// spec and not user-customizable. Missing values render "—".
// L2.1: each fixed column carries its label class and source/formula,
// rendered under the column heading — raw fields, research text,
// derived values and estimates never read as the same kind of number.
const COMPARE_COLUMNS = [
  { key: "price", label: "价格", provenance: "原始字段 · 已发布报告记录" },
  { key: "sqft", label: "居住面积", provenance: "原始字段 · 已发布报告记录" },
  { key: "lotSqft", label: "占地面积", provenance: "原始字段 · 未记录显示「—」" },
  { key: "age", label: "房龄", provenance: "派生值 · 当前年份 − 建造年份；建造年份未记录显示「—」" },
  { key: "school", label: "学校", provenance: "研究结论 · 每套附学校评分来源与日期，未记录即写未知" },
  { key: "environment", label: "道路/噪音", provenance: "研究结论 · 报告居住环境文本，逐段来源未记录" },
  { key: "status", label: "挂牌状态", provenance: "原始状态 + 派生分级 · 附状态核验时间，未记录即写未知" },
  { key: "risk", label: "风险", provenance: "研究结论 + 评估分 · 要确认事项与分项分摘要，缺项写未评分" },
  { key: "monthlyCost", label: "月成本", provenance: "估算值 · 与列表同一公式与假设，HOA 未知时为不含 HOA 的小计" },
] as const;

type CompareKey = (typeof COMPARE_COLUMNS)[number]["key"];

function compareCell(listing: Listing, key: CompareKey, costs: CostInputs, currentYear: number): string {
  switch (key) {
    case "price":
      return money.format(listing.price);
    case "sqft":
      return `${listing.sqft.toLocaleString()} ft²`;
    case "lotSqft":
      return listing.lotSqft ? `${listing.lotSqft.toLocaleString()} ft²` : "—";
    case "age":
      return listing.yearBuilt ? `${currentYear - listing.yearBuilt} 年（${listing.yearBuilt} 建）` : "—";
    case "school":
      return listing.schoolSummary
        ? `${listing.schoolSummary}（来源：${listing.schoolSource ?? "来源未知"} · 日期：${formatDateOnly(listing.schoolAsOf) ?? "日期未知"}${listing.schoolFreshness === "stale" ? " · ⚠ stale · 已超过 7 天" : ""}）`
        : "—";
    case "environment":
      return listing.environmentSummary || "—";
    case "status":
      return `${listing.statusTier === "degraded" ? `${listing.statusLabel}（降级展示）` : listing.statusLabel} · ${listing.statusVerifiedLabel}`;
    case "risk": {
      const parts: string[] = [];
      parts.push(listing.caution ?? "要确认事项未记录");
      if (listing.subScores) {
        const detail = SUBSCORE_FIELDS.map(([k, label]) => `${label} ${listing.subScores?.[k] ?? "未评分"}`).join(" · ");
        parts.push(`分项分（已评 ${listing.scorePresentCount}/6）：${detail}`);
      } else {
        parts.push(`综合分 ${listing.score} 分（无分项评分）`);
      }
      return parts.join("；") || "—";
    }
    case "monthlyCost": {
      const cost = costBreakdown(listing.price, costs.downPayment, costs.rate, costs.taxRate, costs.insuranceRate, listing.hoaMonthly);
      return cost.totalMonthly !== null
        ? `${money.format(cost.totalMonthly)}/月（估算，含 HOA）`
        : `${money.format(cost.subtotalExcludingHoa)}/月（估算，HOA 未知未计入）`;
    }
  }
}

function CompareSection({ listings, costs, onClose }: { listings: Listing[]; costs: CostInputs; onClose: () => void }) {
  const currentYear = new Date().getFullYear();
  return (
    <section className="compare-section" aria-labelledby="compare-heading">
      <div className="section-heading">
        <h2 id="compare-heading">对比 {listings.length} 套房源</h2>
        <button className="compare-close" onClick={onClose}>关闭对比</button>
      </div>
      <p className="compare-note">对比列固定：价格、居住面积、占地面积、房龄、学校、道路/噪音、挂牌状态、风险、月成本（与列表同一估算口径）。◑ 部分数据时缺失字段显示「—」，该列无法据此比较，不猜测填充、也不按 0 计。</p>
      <div className="compare-homes">
        {listings.map((listing) => (
          <div key={listing.stableKey} className="compare-home">
            <p className="city-label">{listing.city}</p>
            <strong>{listing.address}</strong>
            <span>{listing.statusLabel}</span>
          </div>
        ))}
      </div>
      {COMPARE_COLUMNS.map((col) => (
        <div key={col.key} className="compare-attr">
          <h3>{col.label}</h3>
          <p className="cost-note">{col.provenance}</p>
          <div className="compare-values" data-count={listings.length}>
            {listings.map((listing) => (
              <div key={listing.stableKey} className="compare-value">
                <span className="compare-addr">{listing.address}</span>
                <p>{compareCell(listing, col.key, costs, currentYear)}</p>
              </div>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [city, setCity] = useState<CityFilter>("全部");
  const [minSqft, setMinSqft] = useState(0);
  const [downPayment, setDownPayment] = useState(DEFAULT_DOWN_PAYMENT_PCT);
  const [rate, setRate] = useState(7.13);
  const [taxRate, setTaxRate] = useState(DEFAULT_TAX_RATE_PCT);
  const [insuranceRate, setInsuranceRate] = useState(DEFAULT_INSURANCE_RATE_PCT);
  const [showExcluded, setShowExcluded] = useState(false);
  const [compareKeys, setCompareKeys] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [decisionSaveStates, setDecisionSaveStates] = useState<Record<string, DecisionSaveState>>({});

  const reportQuery = useQuery({
    queryKey: ["property-report"],
    queryFn: () => api.getReport({}),
    refetchInterval: (query) => query.state.data?.refresh.status === "running" ? 5000 : false,
  });

  useEffect(() => {
    const sourceRate = reportQuery.data?.report?.mortgageRate;
    if (sourceRate) setRate(sourceRate);
  }, [reportQuery.data?.report?.mortgageRate]);

  const refresh = useMutation({
    mutationFn: () => api.refreshReport({}),
    onSuccess: async (result) => {
      // L1.2: running / success / failure are shown from the server's
      // persistent state after refetch, never from this response or a
      // timer. Only a forbidden click (which changes no state) needs
      // its own notice.
      setNotice(result.status === "forbidden"
        ? `⊘ 无权限：${result.message}。这不是读取失败，现有报告未改动。`
        : result.status === "error"
          ? "⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。"
          : null);
      await queryClient.invalidateQueries({ queryKey: ["property-report"] });
    },
    onError: () => setNotice("⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。"),
  });

  const decisionMutation = useMutation({
    mutationFn: (args: { stableKey: string; decision: Decision | null; address: string }) =>
      api.setListingDecision({ stableKey: args.stableKey, decision: args.decision }),
    onMutate: (args) => {
      setDecisionSaveStates((prev) => ({ ...prev, [args.stableKey]: { phase: "saving", decision: args.decision } }));
    },
    onSuccess: async (result, args) => {
      if (!result.ok) {
        const errorText = "只有报告所有者可以标记收藏 / 排除 / 已看房。";
        setDecisionSaveStates((prev) => ({ ...prev, [args.stableKey]: { phase: "error", decision: args.decision, errorText, forbidden: true } }));
        setNotice(`⊘ 无权限：${errorText} ${args.address} 的「${decisionChoiceText(args.decision)}」未写入，现有报告未改动。`);
      } else {
        setDecisionSaveStates((prev) => ({ ...prev, [args.stableKey]: { phase: "saved", decision: args.decision } }));
        // Also confirm at the top: an excluded listing leaves the
        // list by default, so its row alone could not show 已保存.
        setNotice(`✓ 已保存标记：${args.address} · ${decisionChoiceText(args.decision)}`);
      }
      await queryClient.invalidateQueries({ queryKey: ["property-report"] });
    },
    // L0.5: fixed category text only — the raw error is never shown.
    onError: (_error, args) => {
      setDecisionSaveStates((prev) => ({ ...prev, [args.stableKey]: { phase: "error", decision: args.decision, errorText: "标记没能保存，请稍后再试。" } }));
      setNotice(`⚠ 标记保存失败：${args.address} 的「${decisionChoiceText(args.decision)}」未写入，选择已保留，可点该房源下的「重试保存」。`);
    },
  });

  const report = reportQuery.data?.report ?? null;
  const isOwner = reportQuery.data?.viewerIsOwner ?? false;
  const costs: CostInputs = { downPayment, rate, taxRate, insuranceRate };

  const filtered = useMemo(() => {
    if (!report) return [];
    return report.listings.filter((item) => {
      const cityMatches = city === "全部" || item.city === city;
      const visibleByDecision = showExcluded || item.decision !== "excluded";
      return cityMatches && visibleByDecision && item.sqft >= minSqft;
    });
  }, [report, city, minSqft, showExcluded]);
  const filteredDegraded = useMemo(() => {
    if (!report) return [];
    return report.degradedListings.filter((item) => {
      const cityMatches = city === "全部" || item.city === city;
      const visibleByDecision = showExcluded || item.decision !== "excluded";
      return cityMatches && visibleByDecision && item.sqft >= minSqft;
    });
  }, [report, city, minSqft, showExcluded]);
  const excludedCount = useMemo(() => {
    if (!report) return 0;
    return [...report.listings, ...report.degradedListings].filter((item) => item.decision === "excluded").length;
  }, [report]);

  const compareListings = useMemo(() => {
    if (!report) return [];
    const all = [...report.listings, ...report.degradedListings];
    return compareKeys
      .map((key) => all.find((item) => item.stableKey === key))
      .filter((item): item is Listing => item !== undefined);
  }, [report, compareKeys]);

  const toggleCompare = (listing: Listing, checked: boolean) => {
    setCompareKeys((prev) => {
      if (checked) return prev.includes(listing.stableKey) || prev.length >= 4 ? prev : [...prev, listing.stableKey];
      return prev.filter((key) => key !== listing.stableKey);
    });
    if (!checked) setCompareOpen(false);
  };

  const handleDecision = (listing: Listing, decision: Decision | null) => {
    decisionMutation.mutate({ stableKey: listing.stableKey, decision, address: listing.address });
  };

  const rowProps = {
    costs,
    isOwner,
    decisionPending: decisionMutation.isPending,
    decisionSaveStates,
    onDecision: handleDecision,
    compareDisabled: compareKeys.length >= 4,
    onToggleCompare: toggleCompare,
  };

  // L2.4: a failed re-read never wipes data already on screen — the
  // old report stays visible under an explicit ✕ banner with a
  // read-only retry (refetch only; never a refresh mutation).
  const readErrorBanner = reportQuery.error && reportQuery.data ? (
    <p className="state-banner" role="alert">
      ✕ 读取失败：最新一次读取看房报告失败；下面仍是上次成功读到的旧数据{report ? `（报告数据日期：${formatAsOf(report.asOf)}）` : ""}，没有清空，也不是暂无数据。
      <button className="mutation-retry" disabled={reportQuery.isFetching} onClick={() => reportQuery.refetch()} aria-label="重新读取看房报告">{reportQuery.isFetching ? "◐ 正在重新读取…" : "重新读取"}</button>
    </p>
  ) : null;

  if (reportQuery.isPending) {
    return (
      <main className="loading-shell" role="status" aria-label="看房报告加载中">
        <div className="loading-mark" />
        <p><strong>◐ 加载中</strong></p>
        <p>正在加载看房报告：房源短名单、待成交 / 未确认房源、按揭利率与同步状态。加载完成前不显示空态或任何结论。</p>
      </main>
    );
  }

  if (reportQuery.error && !reportQuery.data) {
    return (
      <main className="empty-shell">
        <p className="state-label">✕ 读取失败</p>
        <h1>看房报告没能读到</h1>
        <p>房源、按揭利率与同步状态这次都没读到，本页也没有可显示的旧数据。这不是暂无数据，也不代表报告不存在。下面的按钮只重新读取，不会触发研究刷新或改动任何数据。</p>
        <button disabled={reportQuery.isFetching} onClick={() => reportQuery.refetch()}>{reportQuery.isFetching ? "◐ 正在重新读取…" : "重新读取"}</button>
      </main>
    );
  }

  if (!report) {
    return (
      <main className="empty-shell">
        <p className="state-label">○ 暂无数据</p>
        <h1>还没有已发布的看房报告</h1>
        <p>读取成功，但确实还没有一期报告——这不是读取失败。房源短名单、街道环境和利率核对并发布后会出现在这里。{isOwner ? "你可以点下面开始刷新。" : ""}</p>
        {readErrorBanner}
        {!isOwner ? <p className="state-banner">⊘ 无权限 · 只读查看：启动刷新仅报告所有者可操作；报告发布后你可以直接查看房源、利率与对比。</p> : null}
        {reportQuery.data ? <SyncStatus refresh={reportQuery.data.refresh} dataDate="暂无报告" /> : null}
        {notice ? <p className="notice" role="status">{notice}</p> : null}
        {isOwner ? <button disabled={refresh.isPending || reportQuery.data?.refresh.status === "running"} onClick={() => refresh.mutate()}>{refresh.isPending ? "◐ 正在启动刷新…" : reportQuery.data?.refresh.status === "running" ? "◐ 核对中…" : reportQuery.data?.refresh.status === "error" ? "重新刷新" : "开始刷新"}</button> : null}
      </main>
    );
  }

  const top = filtered[0];
  const topCost = top ? costBreakdown(top.price, downPayment, rate, taxRate, insuranceRate, top.hoaMonthly) : null;
  const refreshStatus = reportQuery.data?.refresh.status ?? "idle";
  const rateDate = formatDateOnly(report.rateAsOf);
  const rateModified = Math.abs(rate - report.mortgageRate) > 0.0001;

  return (
    <div className="app-shell">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main>
        <section className="report-intro">
          <div className="intro-line">
            <p className="as-of">
              报告数据日期：{formatAsOf(report.asOf)}
              {report.dataFreshness === "stale" ? <> <span className="stale-badge">⚠ stale · 数据已超过 7 天</span></> : null}
              {report.dataFreshness === "unknown" ? " · ◑ 部分数据：报告日期无效，无法判断是否过期" : null}
            </p>
            {isOwner ? <button
              className="refresh-button"
              onClick={() => refresh.mutate()}
              disabled={refresh.isPending || refreshStatus === "running"}
              aria-label="刷新看房报告"
            >
              {refresh.isPending ? "◐ 正在启动刷新…" : refreshStatus === "running" ? "◐ 核对中…" : refreshStatus === "error" ? "重新刷新" : "刷新报告"}
            </button> : <span className="state-label">⊘ 只读</span>}
          </div>
          <h1>先看这几套</h1>
          <p className="summary-copy">{report.summary}</p>
          <details>
            <summary>查看报告结论的来源与口径</summary>
            <div className="detail-grid">
              <div><span>研究结论</span><p>上面这段与每套的推荐理由是已发布报告的研究文本，不是原始挂牌字段；代码未记录逐句来源与日期（缺失项），学校评分与按揭利率的来源和日期另在各处标注，未记录时写未知。</p></div>
              <div><span>入选口径</span><p>研究任务按 Santa Clara、Sunnyvale、Cupertino 独栋、安静住宅街等条件筛选；代码落库时再校验：仅保留 Redfin 房源链接、价格 $2,000,000–$3,000,000、至少 3 卧，且城市只能是这三城。独栋与街道安静度是研究判断，代码没有对应字段可校验。</p></div>
              <div><span>日期与新鲜度（派生值）</span><p>报告数据日期、利率来源日期与学校评分日期共用同一口径：距现在严格超过 7 天标「⚠ stale」，恰好 7 天仍算新鲜；日期缺失或无效为未知，不当作新鲜。</p></div>
              <div><span>标签</span><p>全页按文字区分原始字段、研究结论、评估分、估算值与派生值，状态同时带符号与文字，不只靠颜色；每套的来源、公式与缺失项在它的「查看判断依据」里。</p></div>
            </div>
          </details>
          {notice ? <p className="notice" role="status">{notice}</p> : null}
          {readErrorBanner}
          {!isOwner ? <p className="state-banner">⊘ 无权限 · 只读查看：刷新报告与收藏 / 排除 / 已看房标记仅报告所有者可操作，所有者的本人标记不会显示给你；这不是暂无数据或读取失败，房源、利率、判断依据与对比都可正常查看。</p> : null}
          {reportQuery.data ? <SyncStatus refresh={reportQuery.data.refresh} /> : null}
        </section>

        {top ? (
          <section className="hero" aria-labelledby="top-pick-heading">
            <div className="hero-copy">
              <p className="hero-label">当前筛选首选（派生值）· {top.city}</p>
              <h2 id="top-pick-heading">{top.address}</h2>
              <p>{top.verdict}</p>
              <p>首选 = 当前城市、最低面积与已排除筛选之后，在售列表按报告排名的第一套；上面这句是研究结论，来源、公式与缺失项见下方这套房源的「查看判断依据」。</p>
              <a href={top.url} target="_blank" rel="noreferrer">查看房源 <span aria-hidden="true">↗</span></a>
            </div>
            <div className="hero-payment">
              <span>月成本估算 · 本金利息 + 地税 + 保险{topCost?.hoaKnown ? " + HOA" : ""}</span>
              <strong>{money.format(topCost?.totalMonthly ?? topCost?.subtotalExcludingHoa ?? 0)}</strong>
              <small>每月{topCost && !topCost.hoaKnown ? "（缺失项：HOA 未知，未计入）" : ""} · {downPayment}% 首付 · {rate.toFixed(2)}% · 估算值，公式同下方月成本分项，不含维修/装修</small>
            </div>
          </section>
        ) : (
          <section className="hero hero-empty" aria-labelledby="top-pick-heading">
            <div className="hero-copy">
              <p className="hero-label">○ 无符合项 · 筛选结果</p>
              <h2 id="top-pick-heading">这个筛选下没有在售房源</h2>
              {report.listings.length === 0 ? (
                <p>本期报告确实没有在售房源{report.degradedListings.length > 0 ? `（有 ${report.degradedListings.length} 套待成交 / 未确认，见下方）` : ""}，不是筛选造成的，也不是读取失败。等下一期报告发布后再看。</p>
              ) : (
                <p>报告本身有 {report.listings.length} 套在售、{report.degradedListings.length} 套待成交 / 未确认，只是当前城市、最低面积与已排除筛选下没有符合项——这不是读取失败。可以降低最低面积门槛、显示已排除房源，或切回全部城市再看看。</p>
              )}
            </div>
          </section>
        )}

        <section className="controls" aria-label="筛选与贷款假设">
          <div className="control-group cities">
            <span className="control-label">城市</span>
            <div className="chip-row" role="group" aria-label="按城市筛选">
              {(["全部", "Santa Clara", "Sunnyvale", "Cupertino"] as const).map((item) => (
                <button key={item} className={city === item ? "chip active" : "chip"} onClick={() => setCity(item)} aria-pressed={city === item}>{item}</button>
              ))}
            </div>
            {excludedCount > 0 ? (
              <label className="excluded-toggle">
                <input type="checkbox" checked={showExcluded} onChange={(event) => setShowExcluded(event.target.checked)} aria-label="显示已排除的房源" />
                显示已排除（{excludedCount} 套）
              </label>
            ) : null}
          </div>
          <div className="finance-controls">
            <label>
              <span>最低室内面积</span>
              <select value={minSqft} onChange={(event) => setMinSqft(Number(event.target.value))} aria-label="最低室内面积">
                <option value={0}>不设门槛</option>
                <option value={1500}>1,500 ft²</option>
                <option value={1800}>1,800 ft²</option>
                <option value={2000}>2,000 ft²</option>
              </select>
            </label>
            <label>
              <span>首付比例{downPayment !== DEFAULT_DOWN_PAYMENT_PCT ? "（已修改）" : "（默认）"}</span>
              <select value={downPayment} onChange={(event) => setDownPayment(Number(event.target.value))} aria-label="首付比例">
                <option value={20}>20%</option>
                <option value={30}>30%</option>
                <option value={40}>40%</option>
              </select>
            </label>
            <label>
              <span>年利率{rateModified ? "（已修改）" : "（报告值）"}</span>
              <div className="rate-input"><input type="number" min="0.1" max="20" step="0.05" value={rate} onChange={(event) => setRate(Number(event.target.value))} aria-label="年利率百分比" /><b>%</b></div>
            </label>
            <label>
              <span>地税年税率{taxRate !== DEFAULT_TAX_RATE_PCT ? "（已修改）" : "（默认）"}</span>
              <div className="rate-input"><input type="number" min="0" max="5" step="0.01" value={taxRate} onChange={(event) => setTaxRate(Number(event.target.value))} aria-label="地税年税率百分比（估算）" /><b>%</b></div>
            </label>
            <label>
              <span>保险年费率{insuranceRate !== DEFAULT_INSURANCE_RATE_PCT ? "（已修改）" : "（默认）"}</span>
              <div className="rate-input"><input type="number" min="0" max="5" step="0.01" value={insuranceRate} onChange={(event) => setInsuranceRate(Number(event.target.value))} aria-label="房屋保险年费率百分比（估算）" /><b>%</b></div>
            </label>
          </div>
          <p className="rate-source">
            {report.rateLabel}：<strong>{report.mortgageRate.toFixed(2)}%</strong> · 来源 <a href={report.rateUrl} target="_blank" rel="noreferrer">{report.rateSource}</a>
            {" "}· 来源日期：{rateDate ?? "日期未知"}
            {report.rateFreshness === "stale" ? <> <StaleBadge /></> : null}
            {report.rateFreshness === "unknown" ? " · ◑ 部分数据：来源日期缺失，无法判断是否过期，月成本仍按上面利率估算" : null}
          </p>
          <p className="assumption-note">
            月成本为估算值：本金 + 利息按 30 年、360 期固定摊还（贷款额 = 房价 ×（1 − 首付比例），月利率 = 年利率 ÷ 12）；地税默认按 Santa Clara 县约 1.18%/年 × 房价、保险默认约 0.20%/年 × 房价（均可在上方修改，标「默认」即未修改，改动后是本人假设、不是实际账单）；年利率标「报告值」时来源与日期见上一行，标「已修改」时是本人假设；HOA 是报告原始字段，无记录时标「无/未知」且不计入合计。新鲜度（派生值）：来源日期严格超过 7 天标 stale，缺失或无效为未知。估算不含维修/装修。这些假设只在本页即时计算、不保存到报告，重新打开页面后回到默认值/报告值。
          </p>
        </section>

        {compareKeys.length > 0 ? (
          <section className="compare-bar" aria-label="对比选择">
            <span>已选 {compareListings.length} 套对比（可选 2–4 套）{compareListings.length < 2 ? " · ○ 还差 1 套：再勾选至少 1 套才能对比" : ""}</span>
            <span className="compare-bar-actions">
              <button
                className="compare-open-button"
                disabled={compareListings.length < 2}
                onClick={() => setCompareOpen(true)}
                aria-label="查看所选房源对比"
              >
                查看对比
              </button>
              <button
                className="compare-clear-button"
                onClick={() => { setCompareKeys([]); setCompareOpen(false); }}
                aria-label="清除对比选择"
              >
                清除
              </button>
            </span>
          </section>
        ) : null}

        {compareOpen && compareListings.length >= 2 ? (
          <CompareSection listings={compareListings} costs={costs} onClose={() => setCompareOpen(false)} />
        ) : null}

        <section className="results" aria-labelledby="results-heading">
          <div className="section-heading">
            <h2 id="results-heading">{filtered.length} 套进入短名单</h2>
            <p>报告日期 {formatAsOf(report.asOf)} · 按综合推荐排序</p>
          </div>
          <p className="degraded-note">计数（派生值）：当前城市与最低面积筛选后的在售房源数；默认不含本人已排除（可打开上方开关），已售出/已下架由服务端过滤、不计入。排名与评估分公式见每套的「查看判断依据」。</p>
          {filtered.length > 0 ? (
            <div className="listing-list">
              {filtered.map((item) => (
                <ListingRow
                  key={item.id}
                  listing={item}
                  {...rowProps}
                  compareChecked={compareKeys.includes(item.stableKey)}
                />
              ))}
            </div>
          ) : (
            <div className="no-results">
              <p className="state-label">○ 无符合项</p>
              <h3>这个筛选下没有在售房源</h3>
              <p>{report.listings.length === 0 ? "本期报告确实没有在售房源（待成交 / 未确认房源见下方，如有）。" : `本期报告有 ${report.listings.length} 套在售，只是当前筛选下没有符合项。`}可以降低最低面积、显示已排除，或切回“全部”城市。</p>
              <button onClick={() => { setCity("全部"); setMinSqft(0); setShowExcluded(true); }}>清除筛选</button>
            </div>
          )}
        </section>

        {filteredDegraded.length > 0 ? (
          <section className="results degraded-section" aria-labelledby="degraded-heading">
            <div className="section-heading">
              <h2 id="degraded-heading">{filteredDegraded.length} 套待成交 / 未确认房源</h2>
              <p>降级展示</p>
            </div>
            <p className="degraded-note">以下房源为 ◐ 已有条件成交、◐ 待成交或 ◐ 状态未确认，非可直接行动：可能已有买家在推进，或状态尚未核实。它们不进入上面的推荐排名；如仍感兴趣，先向经纪确认最新状态。计数（派生值）与上面同一筛选口径，分级只按报告挂牌状态派生。</p>
            <div className="listing-list">
              {filteredDegraded.map((item) => (
                <ListingRow
                  key={item.id}
                  listing={item}
                  {...rowProps}
                  compareChecked={compareKeys.includes(item.stableKey)}
                  degraded
                />
              ))}
            </div>
          </section>
        ) : (
          <p className="degraded-note">○ 无符合项：当前筛选下没有待成交 / 未确认房源{report.degradedListings.length > 0 ? `（本期报告有 ${report.degradedListings.length} 套，调整城市、面积或已排除筛选后可见）` : "（本期报告确实没有这类房源）"}。</p>
        )}

        <footer>
          <p>月供为估算（含本金利息、地税与保险估算，HOA 按房源记录），不含维修/装修；地税与保险按上方假设费率计算，不是实际账单。挂牌状态与利率会变化，出价前请向贷款方和房产经纪再次确认。</p>
        </footer>
      </main>
    </div>
  );
}
