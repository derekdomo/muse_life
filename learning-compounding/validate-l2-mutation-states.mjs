// L2.3 validation — every mutation shows saving / saved / error:
//   「所有 mutation 都展示 saving / saved / error，失败后保留用户输入
//     并可重试。」
//
// Static source analysis of client/src/App.tsx + server/src/actions.ts
// (no database, no real mutation is ever triggered, no personal data):
//   1. Inventory: the server exposes getDashboard (the only read) plus
//      nine writes, and the client calls every one of them — there is
//      no uncalled server write to declare not-applicable. A new
//      action or a new useMutation fails here until it is wired and
//      asserted below.
//   2. Per mutation (recordLearningInput, startAttempt, saveOutput,
//      markConverted, unmarkConverted, deleteInput, addSkill,
//      updateSkill, deleteSkill): onMutate raises ◐ saving; a thrown
//      error AND a business rejection (forbidden / ok !== true, plus
//      conflict / revoked / notFound where the server can say so) both
//      raise ⚠ error, never ✓; ✓ saved is set only on the confirmed
//      path; the exact failed variables are remembered and the retry
//      button resubmits them unchanged (a revoked conversion key is
//      the one documented exception: same payload, fresh key).
//   3. Failure preserves input: fields / drafts / editor / confirm
//      state are cleared only after the rejection branch has returned
//      and the failed variables were cleared on success.
//   4. Success survives the refetch: row writes that can unmount their
//      row (delete, status filter, closing editor) report to a parent
//      section notice; the saveOutput receipt phase is component
//      state the refetch does not reset. No optimistic writes, no raw
//      exception text — error copy is fixed Chinese.
//   5. Mutation controls: break one wire at a time in a copy of the
//      source and the matching check must flip to FAIL.
//
// Run with: bun validate-l2-mutation-states.mjs
import { readFileSync } from "node:fs";

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}

const app = readFileSync(new URL("./client/src/App.tsx", import.meta.url), "utf8");
const server = readFileSync(new URL("./server/src/actions.ts", import.meta.url), "utf8");

// One row per client mutation: where its three states and its retry
// must be wired. `success` is the confirmed-path marker (a saved
// notice, the parent-section onSaved, or the receipt doneText).
const MUTATIONS = [
  { action: "recordLearningInput", saving: "正在保存这条输入…", failed: "setFailedVars(vars)", retry: "add.mutate(failedVars)", success: 'state: "saved"' },
  { action: "startAttempt", saving: "正在记下这次尝试…", failed: "setFailedStart(vars)", retry: "start.mutate(failedStart)", success: 'state: "saved"' },
  { action: "saveOutput", saving: "正在保存产出…", failed: "setFailedSave(vars)", retry: "save.mutate(failedSave)", success: "setDoneText(" },
  { action: "markConverted", saving: "正在保存这次转化…", failed: "setFailedVars(vars)", retry: "mark.mutate(failedVars)", success: "onSaved(" },
  { action: "unmarkConverted", saving: "正在撤销这次转化…", failed: 'setFailedVars({ kind: "unmark", vars })', retry: "unmark.mutate(failedVars.vars)", success: "onSaved(" },
  { action: "deleteInput", saving: "正在删除这条…", failed: 'setFailedVars({ kind: "delete", vars })', retry: "del.mutate(failedVars.vars)", success: "onSaved(" },
  { action: "addSkill", saving: "正在添加技能…", failed: "setFailedAdd(vars)", retry: "addSkill.mutate(failedAdd)", success: 'state: "saved"' },
  { action: "updateSkill", saving: "正在保存技能修改…", failed: "setFailedUpdate(vars)", retry: "updateSkill.mutate(failedUpdate)", success: 'state: "saved"' },
  { action: "deleteSkill", saving: "正在删除技能…", failed: "setFailedDelete(vars)", retry: "deleteSkill.mutate(failedDelete)", success: 'state: "saved"' },
];

function runChecks(appSrc, serverSrc) {
  const out = {};
  const count = (s, needle) => s.split(needle).length - 1;

  // --- 1. Inventory, derived from the sources, not hand-listed only.
  const serverActions = [...serverSrc.matchAll(/^  (\w+): defineAction\(/gm)].map((m) => m[1]);
  const clientCalls = [...new Set([...appSrc.matchAll(/api\.(\w+)\(/g)].map((m) => m[1]))];
  const writes = serverActions.filter((a) => a !== "getDashboard");
  out["inventory: server = getDashboard read + exactly the nine asserted writes"] =
    serverActions.includes("getDashboard") &&
    writes.length === MUTATIONS.length &&
    MUTATIONS.every((m) => writes.includes(m.action));
  out["inventory: client calls every server action (none uncalled / n-a)"] =
    serverActions.every((a) => clientCalls.includes(a)) &&
    clientCalls.every((a) => serverActions.includes(a));
  out["inventory: exactly nine useMutation sites, one per write"] =
    count(appSrc, "useMutation({") === MUTATIONS.length;

  // The useMutation block that calls each action.
  const blocks = appSrc.split("useMutation({").slice(1).map((b) => b.slice(0, b.indexOf("\n  });")));
  const blockOf = (action) => blocks.find((b) => b.includes(`api.${action}(`)) ?? "";

  // --- 2/3. Per-mutation three states, rejection, retry, preservation.
  for (const m of MUTATIONS) {
    const b = blockOf(m.action);
    out[`${m.action}: ◐ saving on mutate, in words`] =
      b.includes("onMutate:") && b.includes(`state: "saving", text: "${m.saving}"`);
    out[`${m.action}: thrown error -> ⚠ error + failed vars kept`] =
      b.includes("onError: (_err, vars)") && b.includes('state: "error"') && b.includes(m.failed);
    out[`${m.action}: business rejection (forbidden / !ok) is failure, not success`] =
      b.includes("res.forbidden") && b.includes("!res.ok") &&
      // the success marker only appears after the rejection test
      b.indexOf(m.success) > b.indexOf("!res.ok") && b.indexOf(m.success) !== -1;
    out[`${m.action}: explicit retry resubmits the exact failed vars`] =
      appSrc.includes(m.retry) && b.includes(m.failed);
    out[`${m.action}: vars are the typed request, sent as given`] =
      b.includes(`ApiRequest<typeof api, "${m.action}">`);
  }

  // Conversion writes name every rejection the server can return.
  for (const action of ["saveOutput", "markConverted"]) {
    const b = blockOf(action);
    out[`${action}: conflict / revoked / notFound each a visible failure`] =
      b.includes('res.status === "conflict"') && b.includes('res.status === "revoked"') &&
      b.includes('res.status === "notFound"') && count(b, 'state: "error"') >= 3;
    out[`${action}: revoked retry = same payload under a fresh key, said in copy`] =
      b.includes("{ ...vars, requestId: fresh }") && b.includes("换一个新请求");
  }

  // Failure preserves input: every clear/close sits on the success
  // path, after the failed variables were dropped.
  const after = (b, first, second) =>
    b.indexOf(first) !== -1 && b.indexOf(second) > b.indexOf(first);
  out["preserve: quick-add fields cleared only on confirmed save"] =
    after(blockOf("recordLearningInput"), "setFailedVars(null)", 'setTopic("")') &&
    count(blockOf("recordLearningInput"), 'setTopic("")') === 1;
  out["preserve: saveOutput draft cleared only on confirmed save"] =
    after(blockOf("saveOutput"), "setFailedSave(null)", 'setNote("")');
  out["preserve: markConverted form closes only after reporting success"] =
    after(blockOf("markConverted"), "onSaved(", "onDone()");
  out["preserve: deleteInput failure keeps the confirm state"] =
    !blockOf("deleteInput").includes("setConfirmDelete(false)");
  out["preserve: addSkill fields cleared only on confirmed save"] =
    after(blockOf("addSkill"), "setFailedAdd(null)", 'setNewName("")');
  out["preserve: skill editor closes only on confirmed save"] =
    after(blockOf("updateSkill"), "setFailedUpdate(null)", "setEditingId(null)");
  out["preserve: skill delete confirm cleared only on confirmed delete"] =
    after(blockOf("deleteSkill"), "setFailedDelete(null)", "setConfirmDeleteId(null)");
  out["preserve: no rejection is invalidated away (refetch only on success)"] =
    MUTATIONS.every((m) => {
      const b = blockOf(m.action);
      const inv = Math.max(b.indexOf("invalidateQueries"), b.indexOf("invalidate();"));
      return inv === -1 || inv > b.indexOf("!res.ok");
    }) && count(appSrc, "invalidateQueries({ queryKey") <= 7;

  // --- 4. Shared status surface + success that survives refetch.
  out["surface: ◐/✓/⚠ symbol + text, alert/status roles, named retry"] =
    appSrc.includes("`◐ ${notice.text}`") && appSrc.includes("`✓ ${notice.text}`") &&
    appSrc.includes('role="alert"') && appSrc.includes("⚠ {notice.text}") &&
    appSrc.includes('role="status"') &&
    appSrc.includes("↻ 重试（原样重交刚才失败的内容）");
  out["surface: every pending button also says ◐ 正在… in words"] =
    count(appSrc, '"◐ 正在') >= 9;
  out["survives: ledger section holds row success (sticky, parent state)"] =
    appSrc.includes("const reportSaved = (text: string) => setSavedNotice") &&
    appSrc.includes("onSaved={reportSaved}") && count(appSrc, "sticky top-[68px]") === 2;
  out["survives: skill section holds update/delete notices above the list"] =
    appSrc.indexOf("notice={deleteNotice}") < appSrc.indexOf("{data.skills.map((skill)") &&
    appSrc.indexOf("notice={deleteNotice}") !== -1;
  out["survives: saveOutput receipt phase is not reset by the refetch"] =
    appSrc.includes('setPhase("done")') && appSrc.includes("✓ {doneText}") &&
    !/useEffect/.test(appSrc);
  out["honesty: no optimistic writes, no raw exception text"] =
    !appSrc.includes("setQueryData") && !/error\.message|_err\.message|String\(_err\)/.test(appSrc) &&
    appSrc.includes('setFailureNoticeText(() => "操作失败，请重试。")');

  return out;
}

const results = runChecks(app, server);
for (const [name, ok] of Object.entries(results)) check(name, ok);

// --- 5. Mutation controls: break one wire, the named check must flip.
function mutation(name, target, mutatedApp, mutatedServer = server) {
  const changed = mutatedApp !== app || mutatedServer !== server;
  const flipped = runChecks(mutatedApp, mutatedServer)[target] === false;
  check(`mutation: ${name}`, changed && flipped,
    changed ? (flipped ? "check flipped" : "check did NOT flip") : "mutation was a no-op");
}

mutation("deleteInput loses its saving state",
  "deleteInput: ◐ saving on mutate, in words",
  app.replace('onMutate: () => setNotice({ state: "saving", text: "正在删除这条…" }),', ""));
mutation("updateSkill rejection treated as success (ok test dropped)",
  "updateSkill: business rejection (forbidden / !ok) is failure, not success",
  app.replace("if (res.forbidden || !res.ok) {\n        setFailedUpdate(vars);",
    "if (res.forbidden) {\n        setFailedUpdate(vars);"));
mutation("recordLearningInput retry resubmits the form, not the failed vars",
  "recordLearningInput: explicit retry resubmits the exact failed vars",
  app.replace("add.mutate(failedVars)", "add.mutate({ topic: topic.trim() })"));
mutation("saveOutput conflict branch removed",
  "saveOutput: conflict / revoked / notFound each a visible failure",
  app.replace('if (res.status === "conflict") {', 'if (res.status === "error") {'));
mutation("quick-add clears the topic before the server confirms",
  "preserve: quick-add fields cleared only on confirmed save",
  app.replace('onMutate: () => setNotice({ state: "saving", text: "正在保存这条输入…" }),',
    'onMutate: () => { setTopic(""); setNotice({ state: "saving", text: "正在保存这条输入…" }); },'));
mutation("ledger success moved back into the unmounting row",
  "survives: ledger section holds row success (sticky, parent state)",
  app.replace("onSaved={reportSaved}", "onSaved={() => {}}"));
mutation("error symbol dropped, color left to speak alone",
  "surface: ◐/✓/⚠ symbol + text, alert/status roles, named retry",
  app.replace("⚠ {notice.text}", "{notice.text}"));
mutation("a tenth server write appears unwired",
  "inventory: server = getDashboard read + exactly the nine asserted writes",
  app, server.replace("} satisfies ActionsModule;",
    '  wipeLedger: defineAction({\n    description: "x",\n  }),\n} satisfies ActionsModule;'));
mutation("markConverted silently swallows a thrown error",
  "markConverted: thrown error -> ⚠ error + failed vars kept",
  app.replace(`    onError: (_err, vars) => {
      setFailedVars(vars);
      setNotice({ state: "error", text: "保存失败，草稿还在。用同一请求重试不会重复计数。" });
    },
  });
  const submitMark`, "  });\n  const submitMark"));

console.log(`\n${passed} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
