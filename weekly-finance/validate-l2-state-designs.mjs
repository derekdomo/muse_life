// L2.4 static/synthetic audit only: never calls an action, refresh,
// sync, Plaid, database, or network endpoint. Node built-ins only, so
// it also runs in the repository tree without node_modules.
import { readFileSync, readdirSync } from "node:fs";

const root = new URL(".", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const clientFiles = readdirSync(new URL("client/src/", root))
  .filter((f) => /\.(tsx?|css)$/.test(f)).sort();
const base = {
  app: read("client/src/App.tsx"),
  trading: read("client/src/TradingTab.tsx"),
  options: read("client/src/OptionsTab.tsx"),
  state: read("client/src/DataState.tsx"),
  provenance: read("client/src/Provenance.tsx"),
  theme: read("client/src/theme.css"),
  server: read("server/src/actions.ts"),
  allClient: clientFiles.map((f) => read(`client/src/${f}`)).join("\n"),
};

export const READ_PATHS = [
  "getDashboard", "getRefreshObservations",
  "getTradingIngestObservations", "probeTradingFetch",
];
export const USER_MUTATIONS = ["deleteCategoryRule", "refreshFinanceData", "saveCategoryRule"];
export const NOT_CLIENT_CALLED = [
  "appendTradingJournal", "finalizeTradingDataPush", "getTradingSummary",
  "ingestArchDailyIncome", "ingestArchDailyInvest", "ingestArchDailySpend",
  "ingestArchNetWorth", "ingestFinanceData", "ingestTradingDataFromDisk",
  "ingestTradingDataFromUrl", "saveTradingData", "stageTradingDataChunk",
];
// Known divergence, named rather than hidden: live space-3 has these
// five server actions; muse_life weekly-finance does not yet.
export const LIVE_ONLY_SERVER_ACTIONS = [
  "finalizeTradingDataPush", "getTradingIngestObservations",
  "ingestTradingDataFromDisk", "probeTradingFetch", "stageTradingDataChunk",
];
export const SURFACES = [
  "刷新状态带", "来源台账", "刷新观测", "总览新鲜度", "双净值", "行动条",
  "顶部摘要", "提醒", "总资产结论", "本月指标", "FIRE摘要", "净值日序列",
  "回报口径", "日花销摘要", "FIRE进度", "FIRE假设", "目标试算", "日历",
  "合成预览", "现金范围", "资产支出分布", "投资收益核对", "持仓",
  "口径来源", "走势", "月度记录", "新架构账户", "账户明细", "周期支出",
  "现金流预测", "待复核队列", "交易总览", "重要日子", "已实现日历",
  "累计曲线", "每日已实现", "市值曲线", "标的排名", "已平仓", "交易持仓",
  "交易未平仓期权", "流水", "交易同步", "交易观测探测", "期权行动条",
  "期权未平仓", "Campaign", "ACB", "时间线", "IV-RV", "波动率", "GEX",
  "集中度", "双口径", "管理节点",
];
const FULL = [...READ_PATHS, ...USER_MUTATIONS, ...NOT_CLIENT_CALLED];
const REPO = FULL.filter((a) => !LIVE_ONLY_SERVER_ACTIONS.includes(a));
const sorted = (a) => [...new Set(a)].sort();
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const parseServer = (s) => [...s.matchAll(/^  ([A-Za-z][A-Za-z0-9]*): defineAction\(\{/gm)].map((m) => m[1]);
const exact = (a, b) => a.length === b.length && same(a, b);

function audit(s) {
  const failures = [];
  const check = (name, ok) => { if (!ok) failures.push(name); };
  const serverActions = parseServer(s.server);
  const clientCalls = [...s.allClient.matchAll(/\bapi\.([A-Za-z][A-Za-z0-9]*)\s*\(/g)].map((m) => m[1]);
  check("dual-tree server inventory exact live 19 or repo 14",
    exact(serverActions, FULL) || exact(serverActions, REPO));
  check("dual-tree partition 19=14+named5",
    FULL.length === 19 && REPO.length === 14 && LIVE_ONLY_SERVER_ACTIONS.length === 5 &&
    exact([...REPO, ...LIVE_ONLY_SERVER_ACTIONS], FULL));
  check("client calls exact reads+user mutations", same(clientCalls, [...READ_PATHS, ...USER_MUTATIONS]));
  check("action sets disjoint 4/3/12",
    READ_PATHS.length === 4 && USER_MUTATIONS.length === 3 && NOT_CLIENT_CALLED.length === 12 &&
    new Set(FULL).size === 19);
  check("surface inventory 55 unique", SURFACES.length === 55 && new Set(SURFACES).size === 55);
  for (const [kind, symbol, label] of [
    ["loading", "◐", "加载中"], ["empty", "○", "确实没有数据"],
    ["filtered", "◇", "当前筛选无符合项"], ["forbidden", "⊘", "无权限"],
    ["partial", "◑", "部分数据"], ["error", "⚠", "读取失败"],
    ["stale", "▲", "数据过期"], ["corrupt", "✕", "数据损坏或不可解析"],
  ]) check(`design ${kind}`, s.state.includes(`${kind}: { symbol: "${symbol}", label: "${label}" }`));
  check("symbol+label+detail and 44px retry",
    s.state.includes("{design.symbol}") && s.state.includes("{design.label}") &&
    s.theme.includes(".data-state__retry { min-height:44px;"));
  check("state borders not colour only",
    s.theme.includes("border-style:dotted") && s.theme.includes("border-style:dashed") &&
    s.theme.includes("border-style:double"));

  const appNeedles = [
    ["dashboard query", 'queryFn: () => api.getDashboard({})'],
    ["refresh obs query", 'queryFn: () => api.getRefreshObservations({})'],
    ["trading obs query", 'queryFn: () => api.getTradingIngestObservations({})'],
    ["loading named", "正在读取财务快照、刷新状态与附属视图；尚未知道是否有已存数据，不先显示空态、0"],
    ["loading no fake pill", '"◐ 加载中：正在读取财务快照"'],
    ["true empty", "看板读取成功，服务端确实还没有已保存的财务快照"],
    ["forbidden", "受限数据和控件均未渲染。请换所有者账号"],
    ["corrupt distinct", "服务端确认已保存的财务快照损坏或不可解析；这不是还没有数据"],
    ["refresh error distinct", "看板查询已成功，但最近一次刷新未成功且没有可展示的成功快照；这不是真空态"],
    ["read error no old", "getDashboard 查询未成功，且本页没有旧数据可保留；这不是空态"],
    ["read error keeps old", "本次财务看板重新读取失败；下方保留本页上次成功读取的数据与时间"],
    ["dashboard read-only retry", "onRetry={() => void dashboard.refetch()}"],
    ["obs loading", "正在读取刷新观测记录；尚未知道是否有记录"],
    ["obs forbidden", "刷新观测仅所有者可查看；未展示受限记录或相关控件"],
    ["obs error old", "本次刷新观测重新读取失败；下方保留上次成功读取的记录"],
    ["obs empty", "刷新观测读取成功，但确实没有观测记录"],
    ["ledger fallback partial", "服务端来源台账字段未取得；下方只显示既有客户端回退行"],
    ["distribution partial", "缺失项不按 0 或 0% 显示，资产结构占比因此无法判断"],
    ["distribution summary partial", "占比无法判断（不按 0%）"],
    ["trends partial", "这些月份的支出与结余无法判断，图表保留断点、不按 0"],
    ["monthly empty", "月度记录读取成功，但确实没有 Firance 月度快照"],
    ["invest perf partial", "整个期间收益因此无法判断，不跨缺口补 0"],
    ["fire partial", "FIRE 目标、进度与年限因此无法判断"],
    ["fire progress null", "进度字段缺失；进度环无法判断，不按 0%"],
    ["fire trajectory no zero", "prior.every((item) => item.totalSpend != null)"],
    ["cash empty", "最新快照确实没有余额账户"],
    ["holdings empty", "本次已存快照确实没有可展示的持仓行"],
    ["holdings filtered", "这只是当前搜索结果，分母与占比口径不变"],
    ["arch partial named", "总额为部分合计，缺失金额无法判断、不按 0"],
    ["arch null unknown", "响应未记录是尚未写入、旧数据层不可用还是已存行不可解析"],
    ["daily strip partial", "近 7 天花销无法判断，不按 0"],
    ["calendar selected no zero", "不把无记录月份合计成 0，可切换月份"],
    ["calendar dataset partial", "本月合计、日均与最高单日无法判断，不按 0"],
    ["overview upgrade partial", "数据新鲜度、双净值、行动条与 TWR/MWR 因此无法判断"],
    ["action empty", "行动条读取成功，但当前确实没有符合既有事实条件的事项"],
    ["dual partial", "缺失结论无法判断，不按 0"],
    ["returns partial", "对应回报与占比无法判断，不按 0 或 0%"],
    ["loans missing", "◑ 部分数据：贷款缺失，不按 0"],
    ["recurring empty", "周期支出读取成功，但确实没有证据充足的识别结果"],
    ["forecast partial", "未来 90 天余额与低点无法判断"],
    ["forecast filtered", "当前选择的未来 {rangeDays} 天没有预计落点"],
    ["tx null partial", "待复核笔数与分类规则无法判断，不按 0 笔"],
    ["tx empty", "待复核队列读取成功，当前确实没有待复核交易"],
    ["accounts empty", "已存快照确实没有账户行"],
    ["no current partial", "月度快照为空；总览、FIRE 与明细结论无法判断"],
    ["stale snapshot threshold", "if (ageDays > 7)"],
    ["stale snapshot date", "上次成功快照的数据日期为 ${asOfDayText}，距今 ${ageDays} 天"],
    ["stale bank rule", "余额月份早于来源月份 ${sourceMonthKey}"],
    ["real attempt times", "最近一次尝试开始"],
    ["progress read-only", "只读检查：只重新读取状态，不启动更新、不生成新代次"],
  ];
  for (const [name, needle] of appNeedles) check(name, s.app.includes(needle));
  check("missing deposits/loans/progress not zero-filled",
    !s.app.includes("live.deposits ?? 0") && !s.app.includes("live.loans ?? 0") &&
    !s.app.includes("data.live.loans ?? 0") && !s.app.includes("fire.progress ?? 0"));
  check("error branch does not replace old response",
    s.app.includes(") : dashboard.isError && !response ? (") &&
    s.app.includes("response && dashboard.isError ? <DataState"));
  check("guest controls gated",
    s.app.includes("{!guestDenied ? (") && s.app.includes('enabled: dashboard.data?.access === "owner"'));

  const tradingNeedles = [
    ["probe read path", "api.probeTradingFetch({ url })"],
    ["field corrupt", "该表面无法安全判断，不冒充还没有数据，也不按 0"],
    ["numeric invalid retained", 'unusableFields[key] = v == null ? "缺失" : "不是有限数字"'],
    ["array invalid retained", 'unusableFields[key] = v == null ? "缺失" : "不是数组"'],
    ["stat invalid", "必要数字字段缺失或不可解析"],
    ["no invented freshness", "此处没有既有新鲜度阈值，只显示真实时间"],
    ["events filtered", "筛选后没有未来事项"],
    ["calendar month filtered", "不把无记录月份合计成 0，可切换月份"],
    ["curve partial", "少于绘线所需的 2 天；趋势无法判断，不补点"],
    ["equity partial", "走势与回撤区间无法判断，不补点"],
    ["rank filtered", "没有可排名的已平仓交易；全部范围仍可查看"],
    ["journal filtered", "当前账户与类型筛选没有符合项"],
    ["journal empty", "交易流水读取成功，但确实没有流水行"],
    ["obs loading", "正在读取交易推送观测；尚未知道是否有记录"],
    ["obs forbidden", "交易推送观测与抓取探测仅所有者可使用；受限记录和控件未渲染"],
    ["obs error old", "本次交易推送观测重新读取失败；下方保留上次成功读取的诊断"],
    ["obs retry read-only", "重试只重新读取同一查询，不推送、不抓取、不写入"],
    ["attempts unknown", "响应未区分确实尚无记录、旧数据层不可用或观测读取未成功"],
    ["dataset null unknown", "响应未记录是尚未首次写入、已存文档损坏或不可解析、还是旧数据层不可用"],
    ["corrupt top", "受影响结论无法判断，不按空数组或 0 解读"],
  ];
  for (const [name, needle] of tradingNeedles) check(name, s.trading.includes(needle));

  const optionNeedles = [
    ["options action empty", "期权行动条读取成功，但当前确实没有"],
    ["options open empty", "未平仓期权读取成功，但确实没有合约行"],
    ["greeks partial", "组合 Greeks 合计无法判断，不按 0"],
    ["campaign partial", "当前没有链不能证明历史上没有策略链"],
    ["acb partial", "接货批与有效成本无法判断，不冒充没有接货"],
    ["timeline partial", "不能据此判断期间一定没有财报"],
    ["gex stale existing", "判定沿用服务端既有 GEX stale 标记"],
    ["gex unverified", "新鲜度证据不足，不新发明过期结论"],
    ["concentration partial", "占比与上限余量无法判断，不编造分母、不按 0%"],
    ["management empty", "管理节点读取成功，但确实没有未平仓空头仓位行"],
    ["options null unknown", "响应未记录是交易集尚未写入、已存文档损坏或不可解析、还是旧数据层不可用"],
  ];
  for (const [name, needle] of optionNeedles) check(name, s.options.includes(needle));
  check("provenance no stale zero claims",
    !s.provenance.includes("条形按 0") && !s.provenance.includes("贷款缺失按 0") &&
    !s.provenance.includes("轨迹缺支出月在均值中按 0"));
  check("no DataState retry mutation",
    ![...s.allClient.matchAll(/<DataState[^>]*onRetry=\{([^}]*)\}/g)]
      .some((m) => /mutate|refreshFinanceData|saveCategoryRule|deleteCategoryRule/.test(m[1])));
  return failures;
}

let passed = 0, failed = 0;
const report = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); ok ? passed++ : failed++; };
const failures = audit(base);
report(`production audit (${failures.length ? failures.join("; ") : "all checks"})`, failures.length === 0);

const baseActions = parseServer(base.server);
const fullServer = [base.server, ...LIVE_ONLY_SERVER_ACTIONS
  .filter((a) => !baseActions.includes(a)).map((a) => `  ${a}: defineAction({`)].join("\n");
const mutations = [
  ["new client call", { allClient: `${base.allClient}\napi.saveTradingData({})` }],
  ["new server action", { server: `${base.server}\n  surpriseRead: defineAction({` }],
  ["unnamed action removed", { server: fullServer.replace(/^  getDashboard: defineAction\(\{.*$/m, "") }],
  ["loading symbol removed", { state: base.state.replace('symbol: "◐"', 'symbol: ""') }],
  ["retry becomes refresh mutation", { app: base.app.replace("onRetry={() => void dashboard.refetch()}", "onRetry={() => refresh.mutate(\"top\")}"),
    allClient: base.allClient.replace("onRetry={() => void dashboard.refetch()}", "onRetry={() => refresh.mutate(\"top\")}") }],
  ["old data replaced by error", { app: base.app.replace(") : dashboard.isError && !response ? (", ") : dashboard.isError ? (") }],
  ["missing loans zero", { app: `${base.app}\nconst bad = data.live.loans ?? 0;` }],
  ["corrupt called empty", { app: base.app.replace("服务端确认已保存的财务快照损坏或不可解析；这不是还没有数据", "还没有数据") }],
  ["trading invalid field dropped", { trading: base.trading.replace('"不是有限数字"', '"0"') }],
  ["gex stale threshold invented", { options: base.options.replace("判定沿用服务端既有 GEX stale 标记", "客户端按三天判定") }],
  ["filtered merged into empty", { trading: base.trading.replace("当前账户与类型筛选没有符合项", "没有流水") }],
  ["44px retry shrunk", { theme: base.theme.replace(".data-state__retry { min-height:44px;", ".data-state__retry { min-height:32px;") }],
];
for (const [name, patch] of mutations) report(`mutation goes red: ${name}`, audit({ ...base, ...patch }).length > 0);
console.log(`validate-l2-state-designs: ${passed} passed, ${failed} failed; reads=${READ_PATHS.length} mutations=${USER_MUTATIONS.length} not-client=${NOT_CLIENT_CALLED.length} surfaces=${SURFACES.length}`);
if (failed) process.exit(1);
