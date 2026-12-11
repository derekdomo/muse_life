// L2.3: every user mutation shows saving / saved / error in symbol +
// words next to the operation; failures (thrown AND business
// refusals) keep the user's input and offer an explicit as-is retry,
// or state the exception when as-is retry cannot work. Static wiring
// locks only — no real mutation is ever triggered here.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const real = {
  app: readFileSync(join(root, "client/src/App.tsx"), "utf8"),
  actions: readFileSync(join(root, "server/src/actions.ts"), "utf8"),
  saveOutcome: readFileSync(join(root, "client/src/saveOutcome.ts"), "utf8"),
  plan: readFileSync(join(root, "DATA-PLAN.md"), "utf8"),
};

const WRITE = ["addActivity", "deleteActivity", "addType", "deleteType"];
const READ = ["getDashboard"];
const NOT_CLIENT = ["recordFamilyActivityFromChat"];
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const has = (s, ...parts) => parts.every((p) => s.includes(p));

function checks({ app, actions, saveOutcome, plan }) {
  const server = [...actions.matchAll(/^ {2}(\w+): defineAction\(/gm)].map((m) => m[1]);
  const client = [...new Set([...app.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]))];
  return {
    "inventory: server action set locked (4 write + 1 read + 1 not-client)":
      eq(server, [...WRITE, ...READ, ...NOT_CLIENT]),
    "inventory: client api.* set = writes + read, chat entry never called":
      eq(client, [...WRITE, ...READ]) && !app.includes("api.recordFamilyActivityFromChat"),
    "inventory: exactly 4 useMutation sites, each with onError":
      (app.match(/useMutation\(\{/g) ?? []).length === 4 &&
      (app.match(/onError:/g) ?? []).length === 4,

    "addActivity: ◐ pending + ✓ saved + ⚠ error in words":
      has(app, "◐ 保存中（saving）", "✓ 已保存（saved）：", "⚠ 未保存（error）：{error}"),
    "addActivity: deleted terminal refusal is ⚠, never ✓":
      app.includes('outcomeKind === "deleted" ? "⚠ 未保存（error）：" : "✓ 已保存（saved）："') &&
      app.includes("原请求键不能复活已删记录"),
    "addActivity: state machine untouched (decideSaveOutcome drives form)":
      has(app, "decideSaveOutcome(kind, draftMatchesSnapshot(variables.submittedSnapshot))",
        'decideSaveOutcome("networkError", false)') &&
      has(saveOutcome, '"conflict"', '"deleted"', '"future"', '"forbidden"', '"invalid"', '"internal"'),
    "addActivity: transient failure stores exact vars, as-is retry same key":
      has(app, 'kind === "internal" || kind === "networkError" ? vars : null',
        "add.mutate(failedSave)", "原样重试这次保存（同请求键，不重复计数）"),
    "addActivity: exceptions worded (future/invalid fix date, forbidden identity, conflict as-new)":
      has(app, "原样重试仍会被拒绝：改好日期", "原样重试不会改变权限：请以所有者身份",
        "作为新的一条保存"),
    "addActivity: unsaved draft is local-only, stated":
      app.includes("未点保存前，草稿只留在这次打开的页面里"),

    "deleteActivity: ◐ pending in row, ⚠ failure branches":
      has(app, "◐ 删除中（saving）", "⚠ 删除失败：{deleteFailed.text}",
        "当前身份无权删除", "服务端说这条已不存在，原样重试不成立"),
    "deleteActivity: ok!==true never success; success lifted to parent":
      has(app, "if (res.ok) {", "onDeleted();",
        "✓ 已删除（saved）：{deletedMsg}",
        'onDeleted={() => setDeletedMsg(') &&
      app.indexOf("✓ 已删除（saved）：{deletedMsg}") < app.indexOf("<RecentProvenance"),
    "deleteActivity: as-is retry same id / stale re-read":
      has(app, "原样重试删除这条", "onClick={() => del.mutate(row.id)}", "重新读取账本"),

    "addType: ◐/✓/⚠, input kept, exact-name retry":
      has(app, "◐ 添加类型中（saving）", "已保存（saved）：类型已添加。",
        "添加失败（error）", "setFailedAddName(name)",
        "addType.mutate(failedAddName)", "原样重试添加这个类型") &&
      // input cleared only on ok branch
      (app.match(/setNewName\(""\)/g) ?? []).length === 1,
    "deleteType: ◐ in row, ✓ manager-level, ⚠ branches":
      has(app, "◐ 删除类型中（saving）", "deleteType.variables === t.id",
        "已删除（saved）：类型已从列表删除", "服务端说这个类型已不存在，原样重试不成立"),
    "deleteType: as-is retry same id / stale re-read":
      has(app, "setFailedDeleteId(id)", "原样重试删除这个类型", "deleteStaleId === t.id"),
    "types: ✓/⚠ symbol from ok flag, local input stated":
      has(app, '{msg.ok ? "✓ " : "⚠ "}', "未点「添加类型」前，输入只留在这次打开的页面里"),
    "network ambiguity stated, never guessed":
      has(app, "请求没有返回，是否删掉无法确认", "请求没有返回，输入已保留"),
    "read: dashboard loading/error/forbidden surfaces intact":
      has(app, "正在打开账本…", "⚠ 账本暂时打不开。", "这本账只对所有者开放"),
    "DATA-PLAN: L2.3 inventory, rules, exceptions, limits":
      has(plan, "## L2.3 mutation 三态", "用户写操作 4 个", "只读 1 个",
        "客户端不调用 1 个", "未实机触发真实保存/删除路径"),
  };
}

let pass = 0, fail = 0;
const base = checks(real);
for (const [name, ok] of Object.entries(base)) {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}`);
  ok ? pass++ : fail++;
}

// Mutation tests: each patch must flip its named check red.
const mutations = [
  ["inventory: server action set locked (4 write + 1 read + 1 not-client)",
    { actions: `${real.actions}\n  sneakyWrite: defineAction({` }],
  ["inventory: client api.* set = writes + read, chat entry never called",
    { app: `${real.app}\napi.recordFamilyActivityFromChat({});` }],
  ["inventory: exactly 4 useMutation sites, each with onError",
    { app: real.app.replace("onError: (_err, id) => {", "onSettled: (_err, id) => {") }],
  ["addActivity: ◐ pending + ✓ saved + ⚠ error in words",
    { app: real.app.replace("◐ 保存中（saving）", "保存中") }],
  ["addActivity: deleted terminal refusal is ⚠, never ✓",
    { app: real.app.replace('outcomeKind === "deleted" ? "⚠ 未保存（error）："', 'outcomeKind === "deleted" ? "✓ 已保存（saved）："') }],
  ["addActivity: transient failure stores exact vars, as-is retry same key",
    { app: real.app.replace("add.mutate(failedSave)", "submitDraft()") }],
  ["addActivity: exceptions worded (future/invalid fix date, forbidden identity, conflict as-new)",
    { app: real.app.replace("原样重试仍会被拒绝：改好日期", "请重试") }],
  ["deleteActivity: ok!==true never success; success lifted to parent",
    { app: real.app.replace("onDeleted();", "") }],
  ["deleteActivity: as-is retry same id / stale re-read",
    { app: real.app.replace("原样重试删除这条", "关闭") }],
  ["addType: ◐/✓/⚠, input kept, exact-name retry",
    { app: real.app.replace("setFailedAddName(name);", 'setNewName("");') }],
  ["deleteType: ◐ in row, ✓ manager-level, ⚠ branches",
    { app: real.app.replace("◐ 删除类型中（saving）", "删除中") }],
  ["deleteType: as-is retry same id / stale re-read",
    { app: real.app.replaceAll("setFailedDeleteId(id)", "setFailedDeleteId(null)") }],
  ["DATA-PLAN: L2.3 inventory, rules, exceptions, limits",
    { plan: real.plan.replace("## L2.3 mutation 三态", "## removed") }],
];
for (const [name, patch] of mutations) {
  const changed = Object.entries(patch).some(([k, v]) => v !== real[k]);
  const flipped = changed && checks({ ...real, ...patch })[name] === false;
  console.log(`${flipped ? "PASS" : "FAIL"}: mutation flips: ${name}`);
  flipped ? pass++ : fail++;
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
