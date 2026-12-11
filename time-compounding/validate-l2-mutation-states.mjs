#!/usr/bin/env bun
// validate-l2-mutation-states.mjs — muse_life L2.3 slice for 时间复利.
// 「所有 mutation 都展示 saving / saved / error，失败后保留用户输入并可重试」
//
// Static evidence over the real sources (client/src/App.tsx +
// server/src/actions.ts). No data is read or written and no real mutation
// is ever triggered; the wiring lives in one client component, so this
// validator:
//   * inventories every server action and every client api.* call and locks
//     the three sets — user writes (addEntry / updateEntry / deleteEntry /
//     setPriorities), read-only (getDashboard), client-never-calls (none:
//     no init/callback/scheduled action exists) — so a new action or call
//     fails here until it is classified and given states;
//   * asserts each user write shows ◐ pending / ✓ saved / ⚠ failed in words
//     next to its control, that thrown errors AND business rejections
//     (ok !== true: forbidden / conflict / stale_conflict / deleted /
//     not_found / future_interval / invalid_range / unavailable) are
//     failures, that inputs survive failure, that exact retries resend the
//     snapshotted parameters (same requestId where the ledger needs it),
//     that terminal rejections say a retry cannot succeed and name the
//     next step, and that delete success lives at section level so row or
//     list unmount cannot lose it;
//   * runs mutation controls: breaking each rule in a mutated copy of the
//     source must flip the corresponding check to false.
//
// Coverage boundary: no real save/delete was triggered (forbidden by the
// slice); pending/saved/error rendering is locked statically, not driven
// against live data.
// Usage: bun validate-l2-mutation-states.mjs — exit 0 = all checks passed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const actionsSource = readFileSync(join(here, "server/src/actions.ts"), "utf8");

const WRITES = ["addEntry", "updateEntry", "deleteEntry", "setPriorities"];
const READ_ONLY = ["getDashboard"];
const NOT_APPLICABLE = []; // no init / callback / scheduled action exists

function checks(app, actions) {
  const r = {};
  const count = (re, s = app) => (s.match(re) ?? []).length;
  const sameSet = (a, b) =>
    a.length === b.length && [...a].sort().join() === [...b].sort().join();
  const slice = (from, to) => {
    const a = app.indexOf(from);
    const b = to ? app.indexOf(to, a) : app.length;
    return a < 0 ? "" : app.slice(a, b < 0 ? app.length : b);
  };

  // --- inventory: server actions, client calls, three locked sets
  const serverActions = [
    ...actions.matchAll(/^  (\w+): defineAction\(\{/gm),
  ].map((m) => m[1]);
  const clientCalls = [...new Set([...app.matchAll(/api\.(\w+)/g)].map((m) => m[1]))];
  r["inventory: server actions = 4 writes + 1 read-only + 0 not-applicable"] =
    sameSet(serverActions, [...WRITES, ...READ_ONLY, ...NOT_APPLICABLE]);
  r["inventory: client api.* calls cover every action, nothing unclassified"] =
    sameSet(clientCalls, [...WRITES, ...READ_ONLY]);
  r["inventory: client-never-calls set is empty"] =
    serverActions.filter((a) => !clientCalls.includes(a)).length === 0 &&
    NOT_APPLICABLE.length === 0;
  const mutationFns = [...app.matchAll(/mutationFn: api\.(\w+)/g)].map((m) => m[1]);
  r["inventory: exactly 4 useMutation, one per write"] =
    count(/useMutation\(\{/g) === 4 && sameSet(mutationFns, WRITES);
  r["inventory: getDashboard is the only query, never a mutation"] =
    count(/useQuery\(\{/g) === 1 &&
    app.includes("api.getDashboard(") &&
    !mutationFns.includes("getDashboard");
  r["inventory: every mutation has a fixed-copy onError (thrown = failure)"] =
    count(/onError: \(\) =>/g) === 4;
  r["inventory: no other write channel (fetch/XHR/sendBeacon/localStorage)"] =
    !/\bfetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage/.test(app);

  // --- shared three-state rendering: symbol + words, never color alone
  r["states: MutationNotice ⚠ alert for error, ✓ status for success"] =
    app.includes('notice.kind === "error" ? "⚠ " : "✓ "') &&
    app.includes('role={notice.kind === "error" ? "alert" : "status"}');
  r["states: ◐ pending labels (form save, delete, priorities save)"] =
    count(/"◐ 保存中…"/g) === 2 && app.includes('"◐ 删除中…"');
  r["states: pending disables its own button (no double submit)"] =
    count(/disabled=\{addMutation\.isPending \|\| updateMutation\.isPending\}/g) === 2 &&
    app.includes("disabled={deleteMutation.isPending}") &&
    count(/disabled=\{prioritiesMutation\.isPending\}/g) === 2;
  r["states: business rejection branched on res.ok at all 3 call sites"] =
    count(/if \(res\.ok\) \{/g) === 3;
  r["states: saved copy says 已保存 for add/update, delete, priorities"] =
    app.includes('"已保存：已记下这一笔。"') &&
    app.includes('"已保存：修改已保存。"') &&
    app.includes('"已保存：已删除这一笔。"') &&
    app.includes('"已保存：本周重点已保存。"');

  // --- addEntry / updateEntry (one form, one submit path)
  const submit = slice("async function submitDraft", "async function confirmDelete");
  r["form: add and update both go through submitDraft with requestId"] =
    submit.includes("addMutation.mutateAsync({ requestId: submitted.requestId") &&
    submit.includes("updateMutation.mutateAsync({") &&
    submit.includes("baseVersion: submitted.baseVersion ?? undefined");
  r["form: thrown error keeps draft, snapshots exact failed draft"] =
    submit.includes("} catch {") &&
    submit.includes('setFormFailureKind("retry")') &&
    submit.includes("setFailedDraft(submitted)") &&
    !slice("} catch {", "if (res.ok)").includes("setDraft(null)");
  r["form: rejection never clears the draft"] =
    !submit.slice(submit.indexOf("} else {", submit.indexOf("if (res.ok)"))).includes(
      "setDraft(null)",
    );
  r["form: every server error category classified"] =
    [
      '"stale_conflict"',
      '"conflict"',
      '"deleted"',
      '"not_found"',
      '"invalid_range"',
      '"future_interval"',
      '"forbidden"',
    ].every((c) => submit.includes(c)) &&
    submit.includes("unavailable or an unknown category");
  r["form: stale_conflict = explicit confirm, stored row shown, no blind retry"] =
    submit.includes('setFormFailureKind("confirm")') &&
    submit.includes("setConflictEntry(res.entry)") &&
    app.includes("当前存行（已保存的版本）");
  r["form: conflict swaps fresh key, then exact retry of that draft"] =
    submit.includes("const fresh = { ...submitted, requestId: newRequestId() }") &&
    submit.includes("setFailedDraft(fresh)");
  r["form: retry button only while draft is the failed snapshot, resends it"] =
    app.includes('formFailureKind === "retry" && failedDraft === draft') &&
    app.includes("void submitDraft(failedDraft)") &&
    app.includes("重试保存（按刚才失败的内容原样重发）");
  r["form: terminal deleted/not_found say retry cannot succeed + next step"] =
    count(/原样重试也不会成功/g) === 2 &&
    submit.includes('setFormFailureKind("terminal")') &&
    app.includes("改为新的一笔（保留草稿内容）") &&
    app.includes("entryId: null,\n                      baseVersion: null,");
  r["form: validation/forbidden = edit first, no retry snapshot"] =
    submit.includes('setFormFailureKind("edit")') &&
    app.includes("草稿已保留，补全后再保存");
  r["form: ⚠ alert next to the form fields"] =
    /role="alert"[^>]*>\s*<span aria-hidden="true">⚠ <\/span>\s*\{formError\}/.test(app);
  r["form: saved state at section level, survives form unmount"] =
    app.indexOf("{entryStatus ? <MutationNotice") >
      app.indexOf('surface="记录表单校验与冲突判定"') &&
    app.indexOf("{entryStatus ? <MutationNotice") <
      app.indexOf("{detail.entries.length > 0 ? (");
  r["form: unsaved draft named local-only"] =
    app.includes("草稿只存在本页，点「保存记录」并看到「✓ 已保存」前不会入库");

  // --- deleteEntry
  const del = slice("async function confirmDelete", "function scrollToId");
  r["delete: confirmation carries one requestId, retry resends it exactly"] =
    app.includes("setDeleteConfirm({ id: e.id, requestId: newRequestId() })") &&
    del.includes("requestId: deleteConfirm.requestId") &&
    !del.includes("newRequestId()");
  r["delete: thrown error = row ⚠ + retryable, confirmation stays open"] =
    app.includes("这一笔可能还没有删除，可以原样重试（同一提交键，不会重复处理）") &&
    del.includes("return; // row error + retry were set");
  r["delete: non-terminal rejection keeps confirmation, names retryability"] =
    del.includes("setDeleteRowError({") &&
    del.includes('retryable: res.error !== "forbidden" && res.error !== "conflict"') &&
    app.includes("重试删除（原样重发）");
  r["delete: terminal deleted/not_found at section level, no retry offered"] =
    del.includes('res.error === "deleted" || res.error === "not_found"') &&
    app.includes("不用再重试，列表已刷新") &&
    count(/不用再重试，列表已刷新/g) === 2;
  r["delete: success at section level before the list (row/list unmount-safe)"] =
    app.indexOf("{deleteStatus ? <MutationNotice") > 0 &&
    app.indexOf("{deleteStatus ? <MutationNotice") <
      app.indexOf("{detail.entries.length > 0 ? (") &&
    del.includes('setDeleteStatus({ kind: "success"');
  r["delete: delete wording, not draft wording, for every rejection"] =
    ["forbidden:", "conflict:", "deleted:", "not_found:", "unavailable:"].every(
      (k) => slice("const DELETE_ERROR_TEXT", "};").includes(k),
    );

  // --- setPriorities
  const prio = slice("async function savePriorities", "if (dashboard.isPending)");
  r["priorities: thrown + rejection keep selection, snapshot exact failure"] =
    prio.includes("setFailedPriorities(submitted)") &&
    !prio.slice(prio.indexOf("} else {")).includes("setPriorityDraft(null)") &&
    app.includes("重点选择已保留，可以原样重试");
  r["priorities: forbidden offers no retry (upsert retry otherwise safe)"] =
    prio.includes('if (res.error !== "forbidden") setFailedPriorities(submitted)');
  r["priorities: retry only while selection is the failed snapshot"] =
    app.includes("failedPriorities !== null && failedPriorities === priorityDraft") &&
    app.includes("void savePriorities(failedPriorities)") &&
    app.includes("重试保存重点（按刚才失败的选择原样重发）");
  r["priorities: status inside its own section, before the checkboxes"] =
    app.indexOf("{priorityStatus ? <MutationNotice") >
      app.indexOf('aria-label="自述重点与实际记录对照"') &&
    app.indexOf("{priorityStatus ? <MutationNotice") <
      app.indexOf("<fieldset");
  r["priorities: unsaved checks named local-only"] =
    app.includes("勾选只存在本页，点「保存重点」并看到「✓ 已保存」前不会保存");

  // --- local-only view state is not dressed as saved data
  r["local: filter/week/expand are plain useState, filter says 过滤中 only"] =
    app.includes("const [categoryFilter, setCategoryFilter] = useState") &&
    app.includes("过滤中：只显示") &&
    !app.includes("过滤已保存");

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
    name: "new unclassified server action",
    app: appSource,
    actions: `${actionsSource}\n  wipeLedger: defineAction({\n`,
    flips: "inventory: server actions = 4 writes + 1 read-only + 0 not-applicable",
  },
  {
    name: "pending symbol dropped from save buttons",
    app: appSource.replaceAll('"◐ 保存中…"', '"保存中…"'),
    actions: actionsSource,
    flips: "states: ◐ pending labels (form save, delete, priorities save)",
  },
  {
    name: "business rejection treated as success in the form",
    app: appSource.replace("if (res.ok) {", "if (true) {"),
    actions: actionsSource,
    flips: "states: business rejection branched on res.ok at all 3 call sites",
  },
  {
    name: "failed draft snapshot dropped",
    app: appSource.replaceAll("setFailedDraft(submitted)", "setFailedDraft(null)"),
    actions: actionsSource,
    flips: "form: thrown error keeps draft, snapshots exact failed draft",
  },
  {
    name: "retry no longer bound to the failed snapshot",
    app: appSource.replace("failedDraft === draft", "failedDraft !== null"),
    actions: actionsSource,
    flips: "form: retry button only while draft is the failed snapshot, resends it",
  },
  {
    name: "terminal next step removed",
    app: appSource.replace("改为新的一笔（保留草稿内容）", "关闭"),
    actions: actionsSource,
    flips: "form: terminal deleted/not_found say retry cannot succeed + next step",
  },
  {
    name: "delete retry mints a fresh requestId",
    app: appSource.replace(
      "requestId: deleteConfirm.requestId",
      "requestId: newRequestId()",
    ),
    actions: actionsSource,
    flips: "delete: confirmation carries one requestId, retry resends it exactly",
  },
  {
    name: "delete success moved inside the list",
    app: appSource
      .replace("{deleteStatus ? <MutationNotice notice={deleteStatus} /> : null}\n", "")
      .replace(
        "{detail.entries.length > 0 ? (",
        "{detail.entries.length > 0 ? (<>{deleteStatus ? <MutationNotice notice={deleteStatus} /> : null}",
      ),
    actions: actionsSource,
    flips: "delete: success at section level before the list (row/list unmount-safe)",
  },
  {
    name: "priorities forbidden becomes retryable",
    app: appSource.replace(
      'if (res.error !== "forbidden") setFailedPriorities(submitted)',
      "setFailedPriorities(submitted)",
    ),
    actions: actionsSource,
    flips: "priorities: forbidden offers no retry (upsert retry otherwise safe)",
  },
  {
    name: "saved wording dropped",
    app: appSource.replaceAll("已保存：", ""),
    actions: actionsSource,
    flips: "states: saved copy says 已保存 for add/update, delete, priorities",
  },
];

let mutantsRun = 0;
for (const m of mutants) {
  const r = checks(m.app, m.actions);
  mutantsRun++;
  if (r[m.flips] !== false) {
    failures.push(`mutant did not flip: ${m.name} -> ${m.flips}`);
  } else {
    passed++;
  }
}

const total = Object.keys(base).length + mutants.length;
console.log(
  `inventory: writes=${WRITES.join(",")} read-only=${READ_ONLY.join(",")} not-applicable=none`,
);
console.log(`validate-l2-mutation-states: ${passed}/${total} passed, ${failures.length} failed`);
console.log(`mutants executed: ${mutantsRun}/${mutants.length}`);
for (const f of failures) console.log(`  FAIL: ${f}`);
if (failures.length > 0) process.exit(1);
console.log("ALL CHECKS PASSED");
