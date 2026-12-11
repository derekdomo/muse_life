#!/usr/bin/env node
// validate-l2-state-designs.mjs — muse_life L2.4 slice for 时间复利.
// 「空态、加载、无权限、部分数据、错误和 stale 都有独立设计，不复用模糊的
// 通用提示。」
//
// Static evidence over the real sources (client/src/App.tsx +
// server/src/actions.ts). Node-only, no node_modules, no data read or
// written, no action invoked. It:
//   * inventories every server action and client api.* call and locks the
//     sets — client read-only (getDashboard, the ONE read path), user
//     writes (addEntry / updateEntry / deleteEntry / setPriorities),
//     client-never-calls (none) — so a new action/call fails here until
//     classified and given states;
//   * asserts the six states are separately wired and worded (symbol +
//     Chinese label + specific explanation, never color alone):
//     1 loading names what is being read, unknown never 0, no fake empty;
//     2 true-empty says the read succeeded and names the next step, split
//       from filter-empty, uncovered （已过去、没记下） and not-yet
//       （还没发生）;
//     3 forbidden is its own ⊘ state, zero data, no restricted controls,
//       retained data dropped;
//     4 partial shows what exists and names each missing piece and which
//       conclusions cannot be drawn; missing never 0/0%; damaged data
//       (incomplete payload, unreadable priorities settings, unknown
//       category) never poses as "no data yet";
//     5 read failure is split from empty; the last good dashboard for the
//       same query key is kept and labeled; retry is the same read query
//       only (dashboard.refetch), never a write mutation;
//     6 stale: no freshness threshold exists in code (locked absent), so
//       only real times are shown (read time, week window, cutoff), no
//       invented freshness verdict;
//   * asserts the new state controls are >=44px (min-h-11);
//   * runs mutation controls: breaking each rule in a mutated copy must
//     flip the corresponding check to false.
//
// Coverage boundary: no real mutation or write was triggered (forbidden by
// the slice) and failure/forbidden/damaged branches were not driven live;
// rendering is locked statically.
// Usage: node validate-l2-state-designs.mjs — exit 0 = all checks passed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const actionsSource = readFileSync(join(here, "server/src/actions.ts"), "utf8");

const READ_ONLY = ["getDashboard"];
const WRITES = ["addEntry", "updateEntry", "deleteEntry", "setPriorities"];
const NOT_CALLED = []; // no init / callback / scheduled action exists

function checks(app, actions) {
  const r = {};
  const count = (re, s = app) => (s.match(re) ?? []).length;
  const sameSet = (a, b) =>
    a.length === b.length && [...a].sort().join() === [...b].sort().join();
  const slice = (from, to, s = app) => {
    const a = s.indexOf(from);
    const b = to ? s.indexOf(to, a) : s.length;
    return a < 0 ? "" : s.slice(a, b < 0 ? s.length : b);
  };

  // --- inventory: read paths and action sets, locked
  const serverActions = [
    ...actions.matchAll(/^  (\w+): defineAction\(\{/gm),
  ].map((m) => m[1]);
  const clientCalls = [
    ...new Set([...app.matchAll(/api\.(\w+)/g)].map((m) => m[1])),
  ];
  r["inventory: actions = 1 read-only + 4 writes + 0 not-called"] =
    sameSet(serverActions, [...READ_ONLY, ...WRITES, ...NOT_CALLED]);
  r["inventory: client calls cover every action, not-called set empty"] =
    sameSet(clientCalls, [...READ_ONLY, ...WRITES]) &&
    serverActions.filter((a) => !clientCalls.includes(a)).length === 0;
  r["inventory: exactly one read path (one useQuery -> getDashboard)"] =
    count(/useQuery\(\{/g) === 1 &&
    app.includes("api.getDashboard(detailWeekMs ? { weekStartMs: detailWeekMs } : {})");
  r["inventory: no other read channel (fetch/XHR/localStorage)"] =
    !/\bfetch\(|XMLHttpRequest|localStorage|sessionStorage/.test(app);
  r["inventory: retry sites are exactly 3 dashboard.refetch, no write"] =
    count(/onClick=\{\(\) => dashboard\.refetch\(\)\}/g) === 3 &&
    count(/dashboard\.refetch\(\)/g) ===
      count(/onClick=\{\(\) => dashboard\.refetch\(\)\}/g) +
        count(/Retry is dashboard\.refetch\(\)/g);

  // --- 1 loading: names what is read, unknown is not 0, no fake empty
  const loading = slice("if (dashboard.isPending)", "if ((readFailed");
  r["loading: ◐ label names records/summary/priorities/12 weeks"] =
    loading.includes("◐ </span>加载中：正在读取") &&
    loading.includes("的时间记录与覆盖汇总、自述重点、最近 12 周积累…") &&
    loading.includes('role="status"');
  r["loading: target week named (selected week vs 本周）"] =
    loading.includes("`${fmtDate(detailWeekMs)}起那一周`") &&
    loading.includes(': "本周"}');
  r["loading: unknown never 0, no fake empty ledger"] =
    loading.includes("未知不写成 0，也不先闪一个空账本") &&
    !loading.includes("还没有时间记录");
  r["loading: in-flight re-read labeled, old data named as previous"] =
    app.includes(") : dashboard.isFetching ? (") &&
    app.includes("正在重新读取账本…下方仍是上一次读取的数据（读取于");

  // --- 2 true-empty vs filter-empty vs uncovered vs not-yet
  r["empty: week zero says read succeeded, not failure, not filter"] =
    app.includes("○ {isCurrentWeek") &&
    app.includes(
      "账本已读取成功，这一周确实还没有任何时间记录——不是读取失败，也不是筛选结果",
    ) &&
    app.includes("从补记第一段开始即可");
  r["empty: category shares empty, missing not 0h/0%"] =
    app.includes("本周无记录（账本读取成功）：分类占比：暂无可计算记录") &&
    app.includes("缺失不显示为 0 小时或");
  r["empty: priorities empty says settings truly empty + next step"] =
    app.includes("还没有选自述重点（账本读取成功，重点设置确实为空）") &&
    app.includes("选我的重点");
  r["empty: cumulative empty not shown as 0"] =
    app.includes("账本里还没有任何记录（读取成功，确实为空）") &&
    app.includes("都无从计算，不显示为") &&
    app.includes("data.weeksWithRecords === 0 ? (");
  r["empty: chart window-empty split from ledger-empty"] =
    app.includes("周都没有记录，所以这段没有曲线可画") &&
    app.includes("这不是账本为空") &&
    app.includes("还没有积累曲线（账本读取成功，确实还没有任何记录）");
  r["filter-empty: ⊙ own state, names counts, not an empty week"] =
    app.includes("categoryFilter && shownEntries.length === 0") &&
    app.includes("⊙ </span>筛选无符合项") &&
    app.includes("这是当前筛选的结果，不是这一周没有记录") &&
    app.includes("回到全部");
  r["uncovered/not-yet: distinct labels, never one generic 没有"] =
    app.includes("未覆盖（已过去、没记下）") &&
    app.includes("本周尚未到来（还没发生）") &&
    app.includes("不算未记录") &&
    app.includes("—（本周尚未开始）");

  // --- 3 forbidden: own state, zero data, controls not rendered
  const forbidden = slice("if (data.forbidden) {", "if (!detail || !summary");
  r["forbidden: ⊘ own branch on data.forbidden only"] =
    app.includes("if (data.forbidden) {") &&
    !app.includes("data.forbidden || !detail") &&
    forbidden.includes("⊘ </span>无权限：");
  r["forbidden: not empty, not failure; no data, no controls"] =
    forbidden.includes("这不是空账本，也不是读取失败") &&
    forbidden.includes("记录与修改的控件也不会出现") &&
    !forbidden.includes("<button") &&
    !forbidden.includes("detail.entries");
  r["forbidden: retained data dropped on permission loss"] =
    app.includes("if (freshData?.forbidden) {") &&
    app.includes("lastGoodRef.current = null;");
  r["forbidden: server owner-only zero-data unchanged"] =
    actions.includes("ctx.viewer?.isOwner === true") &&
    actions.includes('emptyDashboard("forbidden")');

  // --- 4 partial + damaged
  r["partial: names uncovered hours and missing categories"] =
    app.includes("已过去的时间还有 ${fmtHours(detail.uncoveredElapsedMinutes)} 未覆盖；") &&
    app.includes("本周无记录的分类：${missingCategories.join(\"、\")}（缺失不显示为 0 小时或 0%）；");
  r["partial: names what cannot be judged, no forced conclusion"] =
    app.includes("未覆盖时段实际做了什么、整周的真实占比都无法判断") &&
    app.includes("不硬凑结论");
  r["partial: full-coverage missing categories worded as truly none"] =
    app.includes("以下分类这一周确实没有记录：") &&
    app.includes('covState === "full"');
  r["partial: unknown-category records named, not dropped"] =
    app.includes("const unknownCategoryEntries = detail.entries.filter(") &&
    app.includes("笔记录的分类无法识别（不在固定八类里），它们计入覆盖与占比分母，但没有单独的分类行");
  r["partial: chart missing weeks named, total line gaps instead of zero"] =
    app.includes("部分数据：最近 {weeks.length} 周里有") &&
    app.includes("已记录覆盖: w.hasRecords") &&
    app.includes(
      "? Math.round((w.coverageMinutes / 60) * 10) / 10\n            : null,",
    ) &&
    count(/connectNulls=\{false\}/g) === 2 &&
    app.includes("这些周粗线与分类线都不给数据点、线在此断开，不落到 0") &&
    app.includes("缺口里的情况无法判断") &&
    app.includes("missingWeeks.map((w) => `${labelToShort(w.startLabel)}起`)");
  r["partial: priority without records is 尚无记录， never 0"] =
    app.includes('p.minutes > 0 ? fmtHours(p.minutes) : "尚无记录"') &&
    app.includes("本周尚无记录");
  const incomplete = slice(
    "if (!detail || !summary || data.weeks.length === 0)",
    "const nowMs = data.nowMs;",
  );
  r["damaged: ✕ incomplete payload own state, not empty, not 0"] =
    incomplete.includes("✕ </span>数据不完整：") &&
    incomplete.includes("这不是「还没有记录」，也不能当作 0 或空账本显示") &&
    incomplete.includes("dashboard.refetch()");
  r["damaged: server flags unreadable priorities (additive field)"] =
    actions.includes("prioritiesUnreadable: z.boolean()") &&
    actions.includes("prioritiesUnreadable = priorities.length !== parsed.length;") &&
    count(/prioritiesUnreadable = true;/g, actions) === 2 &&
    actions.includes("prioritiesUnreadable: false,");
  r["damaged: unreadable priorities never poses as not-chosen"] =
    app.includes("✕ </span>") &&
    app.includes("重点设置无法解析") &&
    app.includes("这不是「还没有选重点」") &&
    app.includes("data.prioritiesUnreadable && data.priorities.length > 0") &&
    app.includes("重点设置里有无法识别的内容，下方只显示读得出的重点");

  // --- 5 read failure: split from empty, old data kept, read-only retry
  const failure = slice("if ((readFailed && !retainedData) || !data)", "if (data.forbidden)");
  r["failure: ⚠ specific copy, not 没有记录， no 0, no empty ledger"] =
    /⚠ <\/span>账本暂时打不开/.test(failure) &&
    failure.includes("读取失败：") &&
    failure.includes("这不是「没有记录」") &&
    failure.includes("所以这里不显示 0，也不显示空账本");
  r["failure: transport vs server unavailable named separately"] =
    app.includes('dashboard.error != null || freshData?.error === "unavailable"') &&
    failure.includes("服务端返回账本暂时不可用") &&
    failure.includes("这次读取请求没有成功");
  r["failure: last good kept only for the same query key"] =
    app.includes("lastGoodRef.current?.key === dashboardKey") &&
    app.includes("const data = retainedData ?? freshData;") &&
    app.includes("d.detail != null &&");
  r["failure: retained banner labels real read time, no ledger change"] =
    app.includes("⚠ </span>重新读取失败，下方保留的是上次成功读取的数据") &&
    app.includes("这份数据读取于 {fmtDateTime(retainedData.nowMs)}（洛杉矶时间），不保证是账本此刻的状态") &&
    app.includes("这次失败没有改动账本里的任何记录");
  r["failure: every retry labeled read-only, pending relabels ◐"] =
    count(/重新读取账本（只读，不会写入）/g) === 3 &&
    count(/"◐ 正在重新读取…"/g) === 3;
  r["failure: retry buttons never call a write mutation"] =
    !/refetch\(\)[^}]*mutate/.test(app) &&
    count(/mutationFn: api\.(\w+)/g) === 4;

  // --- 6 stale: no threshold in code, real times only
  r["stale: no freshness threshold invented (none in code)"] =
    !/staleTime|refetchInterval|FRESH|STALE_/.test(app) &&
    !/staleTime|refetchInterval/.test(actions);
  r["stale: real read time shown, no freshness verdict"] =
    app.includes("本页数据读取于 {fmtDateTime(nowMs)}（洛杉矶时间）。代码里没有新鲜度阈值，这里只标明真实读取时刻，不判定新旧、不过期作废。");
  r["stale: week window + cutoff still real server times"] =
    app.includes("截至 {fmtDate(nowMs)}") &&
    actions.includes("const nowMs = Date.now();") &&
    app.includes("洛杉矶时间（America/Los_Angeles）· 周一到周日");

  // --- shared constraints
  r["controls: 3 new state buttons >=44px (min-h-11)"] =
    count(/min-h-11/g) === 3;
  r["states: distinct symbols ◐ ○ ⊙ ⊘ ◐部分 ⚠ ✕ with Chinese labels"] =
    ["◐ ", "○ ", "⊙ ", "⊘ ", "⚠ ", "✕ "].every((s) => app.includes(s)) &&
    ["加载中：", "筛选无符合项", "无权限：", "部分数据", "读取失败", "数据不完整："].every(
      (s) => app.includes(s),
    );
  r["kept: L2.1 provenance 13 sites, L2.3 mutation states intact"] =
    count(/<Provenance surface=/g) === 13 &&
    count(/"◐ 保存中…"/g) === 2 &&
    app.includes('"已保存：已记下这一笔。"');
  r["kept: formulas untouched (union, overlap, tolerance)"] =
    actions.includes("const coverage = unionMinutes(clipped)") &&
    actions.includes("overlapMinutes: Math.max(0, categorySum - coverage)") &&
    app.includes("uncoveredElapsedMinutes <= 1 / 60");

  return r;
}

const base = checks(appSource, actionsSource);
let passed = 0;
const failures = [];
for (const [name, ok] of Object.entries(base)) {
  if (ok) passed++;
  else failures.push(name);
}

// Mutation controls: each mutated source must flip its named check to false.
const mutants = [
  {
    name: "new unclassified read action",
    app: appSource,
    actions: `${actionsSource}\n  getStats: defineAction({\n`,
    flips: "inventory: actions = 1 read-only + 4 writes + 0 not-called",
  },
  {
    name: "loading copy genericized",
    app: appSource.replace("的时间记录与覆盖汇总、自述重点、最近 12 周积累…", "…"),
    actions: actionsSource,
    flips: "loading: ◐ label names records/summary/priorities/12 weeks",
  },
  {
    name: "true-empty loses read-succeeded wording",
    app: appSource.replace(
      "账本已读取成功，这一周确实还没有任何时间记录——不是读取失败，也不是筛选结果。",
      "",
    ),
    actions: actionsSource,
    flips: "empty: week zero says read succeeded, not failure, not filter",
  },
  {
    name: "filter-empty branch removed",
    app: appSource.replace(
      "categoryFilter && shownEntries.length === 0",
      "false",
    ),
    actions: actionsSource,
    flips: "filter-empty: ⊙ own state, names counts, not an empty week",
  },
  {
    name: "forbidden re-merged with missing detail",
    app: appSource.replace(
      "if (data.forbidden) {",
      "if (data.forbidden || !detail) {",
    ),
    actions: actionsSource,
    flips: "forbidden: ⊘ own branch on data.forbidden only",
  },
  {
    name: "retained data kept across permission loss",
    app: appSource.replace("lastGoodRef.current = null;", ""),
    actions: actionsSource,
    flips: "forbidden: retained data dropped on permission loss",
  },
  {
    name: "partial conclusions forced",
    app: appSource.replace(
      "未覆盖时段实际做了什么、整周的真实占比都无法判断——上方占比只按已记录时间算，不硬凑结论。",
      "上方占比只按已记录时间算。",
    ),
    actions: actionsSource,
    flips: "partial: names what cannot be judged, no forced conclusion",
  },
  {
    name: "no-record chart week plotted as zero again",
    app: appSource.replace(
      "? Math.round((w.coverageMinutes / 60) * 10) / 10\n            : null,",
      "? Math.round((w.coverageMinutes / 60) * 10) / 10\n            : 0,",
    ),
    actions: actionsSource,
    flips: "partial: chart missing weeks named, total line gaps instead of zero",
  },
  {
    name: "damaged priorities flag dropped server-side",
    app: appSource,
    actions: actionsSource.replaceAll("prioritiesUnreadable = true;", ""),
    flips: "damaged: server flags unreadable priorities (additive field)",
  },
  {
    name: "old data substituted across weeks",
    app: appSource.replace(
      "lastGoodRef.current?.key === dashboardKey",
      "lastGoodRef.current != null",
    ),
    actions: actionsSource,
    flips: "failure: last good kept only for the same query key",
  },
  {
    name: "retry becomes a write",
    app: appSource.replace(
      "onClick={() => dashboard.refetch()}",
      "onClick={() => prioritiesMutation.mutate({ priorities: [] })}",
    ),
    actions: actionsSource,
    flips: "inventory: retry sites are exactly 3 dashboard.refetch, no write",
  },
  {
    name: "freshness threshold invented",
    app: appSource.replace(
      'queryKey: ["dashboard", detailWeekMs ?? "current"],',
      'queryKey: ["dashboard", detailWeekMs ?? "current"], staleTime: 60_000,',
    ),
    actions: actionsSource,
    flips: "stale: no freshness threshold invented (none in code)",
  },
  {
    name: "state buttons shrunk below 44px",
    app: appSource.replaceAll("min-h-11 ", ""),
    actions: actionsSource,
    flips: "controls: 3 new state buttons >=44px (min-h-11)",
  },
];

let mutantsRun = 0;
for (const m of mutants) {
  mutantsRun++;
  if (m.app === appSource && m.actions === actionsSource) {
    failures.push(`mutant did not change source: ${m.name}`);
    continue;
  }
  if (checks(m.app, m.actions)[m.flips] !== false) {
    failures.push(`mutant did not flip: ${m.name} -> ${m.flips}`);
  } else {
    passed++;
  }
}

const total = Object.keys(base).length + mutants.length;
console.log(
  `inventory: read-only=${READ_ONLY.join(",")} writes=${WRITES.join(",")} not-called=none`,
);
console.log(
  `validate-l2-state-designs: ${passed}/${total} passed, ${failures.length} failed`,
);
console.log(`mutants executed: ${mutantsRun}/${mutants.length}`);
for (const f of failures) console.log(`  FAIL: ${f}`);
if (failures.length > 0) process.exit(1);
console.log("ALL CHECKS PASSED");
