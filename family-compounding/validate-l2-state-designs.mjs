// L2.4: 空态、加载、无权限、部分数据、错误和 stale 都有独立设计 —
// 陪伴复利 (space-13). Pure node, no node_modules: static wiring locks
// over the production sources, the real dashboardCorruption function
// extracted and run on synthetic payloads, and mutation controls that
// must flip their check red. No database, no action, no real data.
// Run: node validate-l2-state-designs.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const real = {
  app: readFileSync(join(root, "client/src/App.tsx"), "utf8"),
  actions: readFileSync(join(root, "server/src/actions.ts"), "utf8"),
  theme: readFileSync(join(root, "client/src/theme.css"), "utf8"),
  plan: readFileSync(join(root, "DATA-PLAN.md"), "utf8"),
};
const has = (s, ...p) => p.every((x) => s.includes(x));
const count = (s, re) => (s.match(re) ?? []).length;
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Run the production corruption predicate (types stripped) on synthetics.
function corruptionFn(app) {
  const a = app.indexOf("function isRealDateKey");
  const b = app.indexOf("// What is missing", a);
  if (a < 0 || b < 0) return null;
  const src = app.slice(a, b).replace(/: (string\[\]|string|boolean|number|Dashboard)/g, "");
  try {
    return new Function(`${src}; return dashboardCorruption;`)();
  } catch {
    return null;
  }
}
const base = {
  forbidden: false, failure: null, today: "2026-12-10", totalCount: 0,
  totalKnownMinutes: 0, unknownMinutesCount: 0, thisMonthCount: 0,
  thisMonth: "2026-12", futureRecordCount: 0, lastActivityDate: null,
  types: [], series: [], calendar: [], recentActivities: [],
};
const futureOnly = { ...base, futureRecordCount: 1,
  recentActivities: [{ id: 1, date: "2027-01-01", typeName: "x", minutes: null, note: null, source: null }] };
const good = { ...base, totalCount: 1, unknownMinutesCount: 1, thisMonthCount: 1,
  lastActivityDate: "2026-12-10",
  series: [{ weekStart: "2026-12-07", newCount: 1, cumulative: 1 }],
  calendar: [{ month: "2026-12", days: [{ date: "2026-12-10", count: 1 }] }],
  recentActivities: [{ id: 1, date: "2026-12-10", typeName: "x", minutes: null, note: null, source: null }] };

function checks({ app, actions, theme, plan }) {
  const server = [...actions.matchAll(/^ {2}(\w+): defineAction\(/gm)].map((m) => m[1]);
  const client = [...new Set([...app.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]))];
  const corrupt = corruptionFn(app);
  const retry = app.slice(app.indexOf("const retryButton"), app.indexOf("return (", app.indexOf("const retryButton")));
  return {
    "inventory: 1 read + 4 writes + 1 not-client, exactly 1 useQuery":
      eq(server, ["getDashboard", "addActivity", "deleteActivity", "addType", "deleteType", "recordFamilyActivityFromChat"]) &&
      eq(client, ["getDashboard", "addActivity", "deleteActivity", "addType", "deleteType"]) &&
      count(app, /useQuery\(\{/g) === 1 &&
      app.includes('queryKey: ["dashboard"], queryFn: () => api.getDashboard({})') &&
      !/\bfetch\s*\(/.test(app),
    "loading: named surfaces, unknown never 0 or fake empty, refetch keeps old":
      has(app, "◐ 加载中：正在打开账本…", "正在读取家庭活动的总览、每周积累、月历、最近记录和活动类型",
        "次数与时长都未知，不显示", "也不先当空账本", "dashboard.isPending",
        "◐ 加载中：正在重新读取账本", "下面仍是上次成功读取的内容"),
    "true empty: read-success, really none, next step (overview/chart/calendar/recent/types/form)":
      has(app, "data.totalCount === 0 && data.futureRecordCount === 0",
        "○ 空态（读取成功）：账本还是空的", "确实还没有任何已存记录，所以没有曲线",
        "确实还没有任何已存记录，月历因此全空", "确实还没有任何记录，这不是读取失败",
        "类型列表是空的，确实没有任何类型行", "类型列表确实是空的，没有可选类型") &&
      count(app, /下一步：/g) >= 4,
    "selection-empty separate: viewed month / this month, ledger not empty":
      has(app, 'symbol="◌" label="当前选择无符合项"', "monthTotal === 0 && data.totalCount > 0",
        "这是当前月份选择的结果，账本本身不空", "◌ 本月无符合项：这个月还没有新的记录（账本本身不空）"),
    "forbidden: independent, no leak, restricted controls absent, never old data":
      has(app, "⊘ 无权限：这本账只对所有者开放", "这不是空账本，也不是读取失败",
        "账本内容没有下发，记一条、删除和管理类型等受限控件未显示",
        "failureKind && !forbidden", "raw.forbidden") &&
      actions.includes("return ctx.viewer?.isOwner === true;") &&
      app.indexOf(") : forbidden ? (") < app.indexOf(") : shown ? ("),
    "partial: unknown minutes/future/types/truncation/source named, missing never 0":
      has(app, 'symbol="◑" label="部分数据"', "全部活动的总时长无法判断，未知不按 0 分钟算",
        "已计入记录为 0 条，但账本不空", "类型列表已删空——已存活动保留保存时的类型名快照",
        "列表本身不完整", "旧来源未记录，无法判断是手动还是聊天记录",
        "已有部分照常显示；缺失的是：", "月历留空不等于账本为空") &&
      !/0%/.test(app),
    "corrupt: own ✕ state, structural predicate, never empty":
      has(app, "function dashboardCorruption", "✕ 数据损坏/不可解析",
        "没有把这份内容当空账本或 0 显示", "累计次数与每周序列互相矛盾",
        "corruption.length > 0"),
    "corrupt behavior: empty/future-only/partial good; contradictions & bad dates red":
      !!corrupt &&
      corrupt(base).length === 0 && corrupt(futureOnly).length === 0 && corrupt(good).length === 0 &&
      corrupt({ ...good, series: [] }).length > 0 &&
      corrupt({ ...good, recentActivities: [] }).length > 0 &&
      corrupt({ ...good, lastActivityDate: "2026-02-30" }).length > 0 &&
      corrupt({ ...good, totalCount: -1 }).length > 0 &&
      corrupt({ ...good, thisMonth: "2026-11" }).length > 0,
    "error: transport vs internal specific, old data retained with real time":
      has(app, "⚠ 读取失败：下面保留上次成功读取的账本。", "请求没有成功返回（网络或服务中断）",
        "failure = internal，异常细节已整段丢弃", "const [lastGood, setLastGood]",
        "新增或删除是否已反映无法判断", "这次没有可保留的旧数据，所以不显示任何次数",
        "dashboard.isError", 'raw?.failure === "internal"'),
    "retry: read-only refetch of same query, no write mutation":
      retry.includes("void dashboard.refetch()") &&
      retry.includes("重新读取（只读，不写入）") &&
      !/\.mutate\(|api\.(add|delete|record)/.test(retry),
    "stale: no invented threshold, real dataUpdatedAt time only":
      has(app, "◷ 数据时间：上次成功读取", "dashboard.dataUpdatedAt", "formatReadTime(shown.at)",
        "本页没有既有新鲜度阈值，只显示真实时间，不判定过期", "账本今天") &&
      !/staleTime|refetchInterval|已过期|数据太旧/.test(app + actions),
    "symbols+words, controls >=44px":
      ["◐ 加载中", "○ 空态", "◌", "⊘ 无权限", "◑", "⚠ 读取失败", "✕ 数据损坏", "◷ 数据时间"]
        .every((x) => app.includes(x)) &&
      /button,\s*\ninput \{\s*\n\s*min-height: 44px;/.test(theme),
    "prior layers kept: L2.1 provenance, L2.2 focus, L2.3 mutation states":
      count(app, /来源、公式与缺失项/g) >= 1 &&
      has(app, "<OverviewProvenance data={data} />", "◐ 保存中（saving）", "✓ 已保存（saved）：",
        "原样重试这次保存（同请求键，不重复计数）") &&
      theme.includes(":focus-visible"),
    "presentation only: no new payload field or source in server":
      !/dataUpdatedAt|lastGood|corruption/.test(actions) &&
      actions.includes("const rows = allRows.filter((r) => r.date <= today);"),
    "DATA-PLAN: L2.4 scope, six states, limits":
      has(plan, "## L2.4 六类数据状态", "唯一读取路径", "数据表面 7 个",
        "没有既有新鲜度阈值", "未在真实数据上实机触发", "未触发任何真实 mutation"),
  };
}

let pass = 0, fail = 0;
for (const [name, ok] of Object.entries(checks(real))) {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}`); ok ? pass++ : fail++;
}
const mutations = [
  ["inventory: 1 read + 4 writes + 1 not-client, exactly 1 useQuery",
    { app: `${real.app}\napi.recordFamilyActivityFromChat({});` }],
  ["loading: named surfaces, unknown never 0 or fake empty, refetch keeps old",
    { app: real.app.replace("次数与时长都未知，不显示", "次数 0") }],
  ["true empty: read-success, really none, next step (overview/chart/calendar/recent/types/form)",
    { app: real.app.replace("data.totalCount === 0 && data.futureRecordCount === 0", "data.totalCount === 0") }],
  ["selection-empty separate: viewed month / this month, ledger not empty",
    { app: real.app.replace("这是当前月份选择的结果，账本本身不空", "还没有数据") }],
  ["forbidden: independent, no leak, restricted controls absent, never old data",
    { app: real.app.replace("failureKind && !forbidden", "failureKind") }],
  ["partial: unknown minutes/future/types/truncation/source named, missing never 0",
    { app: real.app.replace("全部活动的总时长无法判断，未知不按 0 分钟算", "总时长如上") }],
  ["corrupt: own ✕ state, structural predicate, never empty",
    { app: real.app.replaceAll("✕ 数据损坏/不可解析", "○ 空态") }],
  ["corrupt behavior: empty/future-only/partial good; contradictions & bad dates red",
    { app: real.app.replace('if ((data.totalCount === 0) !== (data.series.length === 0))', "if (false)") }],
  ["error: transport vs internal specific, old data retained with real time",
    { app: real.app.replace("⚠ 读取失败：下面保留上次成功读取的账本。", "⚠ 读取失败。") }],
  ["retry: read-only refetch of same query, no write mutation",
    { app: real.app.replace("onClick={() => void dashboard.refetch()}\n      disabled={dashboard.isFetching}\n      className=\"mt-3",
        "onClick={() => void api.addType({ name: 'x' })}\n      disabled={dashboard.isFetching}\n      className=\"mt-3") }],
  ["stale: no invented threshold, real dataUpdatedAt time only",
    { app: real.app.replace("本页没有既有新鲜度阈值，只显示真实时间，不判定过期", "数据已过期") }],
  ["symbols+words, controls >=44px",
    { theme: real.theme.replace("min-height: 44px;", "min-height: 32px;") }],
  ["DATA-PLAN: L2.4 scope, six states, limits",
    { plan: real.plan.replace("## L2.4 六类数据状态", "## removed") }],
];
for (const [name, patch] of mutations) {
  const changed = Object.entries(patch).some(([k, v]) => v !== real[k]);
  const flipped = changed && checks({ ...real, ...patch })[name] === false;
  console.log(`${flipped ? "PASS" : "FAIL"}: mutation flips: ${name}`);
  flipped ? pass++ : fail++;
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
