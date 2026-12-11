// L2.3 validation — every client mutation shows saving / saved / error
// for 创造复利.
//
// L2.3: all mutations display visible text states (◐ saving, ✓ saved,
// ⚠ error — never colour alone); a failure keeps the user's input and
// selection and offers a retry that resubmits the exact failed
// variables; business rejections (ok !== true, forbidden, duplicate,
// project_deleted) are failures, never success; the saved confirmation
// is not wiped by the post-save refetch/remount.
//
// Inventory (audited 2026-12-10): the client calls 7 mutations —
// setStage, clearStage (StageRuler), updateProject, deleteProject
// (ProjectCard), addProgress (AddProgressForm), deleteProgress
// (EntryCard; also the duplicate-cleanup path, with clearStage),
// addProject (AddProjectForm). getDashboard is the only other server
// action and is read-only, so no server write entry is uncalled; the
// checker below re-derives that from server/src/actions.ts.
//
// Method: static audit of the shipped sources (resolved relative to
// this file, so it runs the same live and in the muse_life repo copy).
// A pure checker maps each property to a boolean per mutation slice;
// the real sources must pass all, and in-memory mutation controls that
// break a state, the retry, the rejection gate, input retention or the
// deletion banner must flip red. No database is opened, no mutation is
// triggered, no personal data is read. Limitation: proves source
// wiring, not a rendered browser walk; a forbidden addProgress also
// refetches into the whole-page permission notice, which replaces the
// inline error with an explicit permission state.
//
// Run with: bun validate-l2-mutation-states.mjs   (or node)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = readFileSync(join(here, "client/src/App.tsx"), "utf8");
const css = readFileSync(join(here, "client/src/theme.css"), "utf8");
const server = readFileSync(join(here, "server/src/actions.ts"), "utf8");

let passed = 0, failures = 0;
function check(name, ok, note = "") {
  if (ok) passed++; else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${note ? ` (${note})` : ""}`);
}
const slice = (src, from, to) => {
  const a = src.indexOf(from); if (a < 0) return "";
  const b = to ? src.indexOf(to, a + from.length) : -1;
  return b < 0 ? src.slice(a) : src.slice(a, b);
};

// Per-mutation contract. `block` bounds the useMutation definition;
// status-line wiring is checked in the owning component slice.
const MUTATIONS = [
  { name: "setStage", comp: ["function StageRuler", "function ProjectCard"],
    block: ["const setStage = useMutation", "const clearStage = useMutation"],
    pending: 'pendingText="◐ 正在保存阶段标记…"', saved: "setSetSaved(`✓ 已保存：",
    error: "onError: () => setSetErr(", retry: "setStage.mutate(setRetryVars)",
    capture: "setAttempt.current = vars", gate: "if (!res.forbidden && res.ok)",
    varsFn: "api.setStage(vars)" },
  { name: "clearStage", comp: ["function StageRuler", "function ProjectCard"],
    block: ["const clearStage = useMutation", "const setRetryVars"],
    pending: 'pendingText="◐ 正在撤销阶段标记…"', saved: "setClearSaved(`✓ 已保存：",
    error: "onError: () => setClearErr(", retry: "clearStage.mutate(clearRetryVars)",
    capture: "clearAttempt.current = vars", gate: "if (!res.forbidden && res.ok)",
    varsFn: "api.clearStage(vars)" },
  { name: "updateProject", comp: ["function ProjectCard", "function AddProgressForm"],
    block: ["const update = useMutation", "const del = useMutation"],
    pending: 'pendingText="◐ 正在保存项目修改…"', saved: 'setUpdateSaved("✓ 已保存：',
    error: "onError: () => setUpdateError(", retry: "update.mutate(updateRetryVars)",
    capture: "updateAttempt.current = vars", gate: "if (!res.forbidden && res.ok)",
    varsFn: "api.updateProject(vars)" },
  { name: "deleteProject", comp: ["function ProjectCard", "function AddProgressForm"],
    block: ["const del = useMutation", "const updateRetryVars"],
    pending: 'pendingText="◐ 正在删除项目…"', saved: 'setDeleteSaved("✓ 已删除这个项目。")',
    error: "onError: () => setDeleteError(", retry: "del.mutate(deleteRetryVars)",
    capture: "deleteAttempt.current = vars", gate: "if (res.ok && !res.forbidden)",
    varsFn: "api.deleteProject(vars)", banner: "announceSaved(`✓ 已删除项目" },
  { name: "addProgress", comp: ["function AddProgressForm", "function EntryCard"],
    block: ["const add = useMutation", "const submit"],
    pending: 'pendingText="◐ 正在保存产出…"', saved: 'setSaved("✓ 已记入账本。")',
    error: 'onError: () => setError("保存失败，请重试。")', retry: "add.mutate(retryVars)",
    capture: "attempt.current = vars", gate: "if (!res.ok)",
    varsFn: "api.addProgress(vars)" },
  { name: "deleteProgress", comp: ["function EntryCard", "function Ledger"],
    block: ["const del = useMutation", "const retryVars"],
    pending: 'pendingText="◐ 正在删除这条记录…"', saved: 'setDeleteSaved("✓ 已删除这条推进记录。")',
    error: "onError: () => setDeleteError(", retry: "del.mutate(retryVars)",
    capture: "attempt.current = vars", gate: "if (res.ok && !res.forbidden)",
    varsFn: "api.deleteProgress(vars)", banner: 'announceSaved("✓ 已删除一条推进记录。")' },
  { name: "addProject", comp: ["function AddProjectForm", "export function App"],
    block: ["const add = useMutation", "const submit"],
    pending: 'pendingText="◐ 正在保存项目…"', saved: "setSaved(`✓ 已保存：",
    error: 'onError: () => setError("保存失败，请重试。")', retry: "add.mutate(retryVars)",
    capture: "attempt.current = vars", gate: "} else if (res.ok) {",
    varsFn: "api.addProject(vars)" },
];

function evaluate(src, cssSrc, serverSrc) {
  const out = {};
  // Inventory: exactly the 7 audited mutations; every server action is
  // either the read-only getDashboard or one of them, and each is called.
  const actions = [...serverSrc.matchAll(/^  (\w+): defineAction\(/gm)].map((m) => m[1]);
  out.inventory =
    (src.match(/useMutation\(\{/g) ?? []).length === 7 &&
    actions.length === 8 && actions.includes("getDashboard") &&
    MUTATIONS.every((m) => actions.includes(m.name) && src.includes(`api.${m.name}(vars)`)) &&
    actions.filter((a) => a !== "getDashboard").length === MUTATIONS.length;
  // Shared line: symbol+text states, ⚠ via role=alert CSS, retry button.
  const line = slice(src, "function MutationStatusLine", "let savedNotice");
  out.statusLine =
    line.includes('role="status"') && line.includes('role="alert"') &&
    line.includes("onRetry") && line.includes("重试") &&
    /\[role="alert"\]::before\s*\{[^}]*content:\s*"⚠/.test(cssSrc) &&
    (src.match(/<MutationStatusLine/g) ?? []).length === 8; // addProgress renders in both branches
  // Banner survives refetch/remount until dismissed.
  out.banner =
    src.includes("useSyncExternalStore") && src.includes("savedBanner ?") &&
    src.includes("announceSaved(null)");
  for (const m of MUTATIONS) {
    const comp = slice(src, m.comp[0], m.comp[1]);
    const block = slice(comp, m.block[0], m.block[1]);
    out[`${m.name}_saving`] = comp.includes(m.pending) && /pending=\{\w+\.isPending\}/.test(comp);
    out[`${m.name}_saved`] = block.includes(m.saved) && (!m.banner || block.includes(m.banner));
    out[`${m.name}_error`] = block.includes(m.error);
    out[`${m.name}_retryExact`] =
      block.includes(m.capture) && block.includes(m.varsFn) && comp.includes(m.retry);
    out[`${m.name}_rejectionIsFailure`] = block.includes(m.gate) && block.includes("forbidden");
    // Saved is only set inside onSuccess (never optimistically in onMutate).
    const onMutate = slice(block, "onMutate:", "onSuccess:");
    out[`${m.name}_notOptimistic`] = onMutate.length > 0 && !onMutate.includes("✓");
  }
  // Input retention: form fields cleared only on the ok path (once each),
  // project selection never cleared, edit form closes only on ok.
  const ap = slice(src, "function AddProgressForm", "function EntryCard");
  const np = slice(src, "function AddProjectForm", "export function App");
  const pc = slice(src, "function ProjectCard", "function AddProgressForm");
  out.inputRetention =
    (ap.match(/setDescription\(""\)/g) ?? []).length === 1 &&
    ap.indexOf("if (!res.ok)") < ap.indexOf('setDescription("")') &&
    !ap.includes('onProjectChange("")') &&
    (np.match(/setName\(""\)/g) ?? []).length === 1 &&
    np.indexOf("} else if (res.ok) {") < np.indexOf('setName("")') &&
    pc.includes('setUpdateError(res.forbidden') &&
    !slice(pc, "const update = useMutation", "const del = useMutation").includes('setEditName("")');
  // addProgress business rejections each set an error, never saved.
  out.addProgressRejections =
    ap.includes("if (res.duplicate)") && ap.includes('res.code === "project_deleted"') &&
    ap.includes("这条成果已经记过一次") && ap.includes("填写内容已保留");
  return out;
}

const real = evaluate(app, css, server);
for (const [k, v] of Object.entries(real)) check(k, v);

// Mutation controls: each breakage must flip its property red.
const controls = [
  ["drop a saving text", app.replace('pendingText="◐ 正在保存项目…"', 'pendingText=""'), "addProject_saving"],
  ["drop a saved text", app.replace('setSaved("✓ 已记入账本。")', "setSaved(null)"), "addProgress_saved"],
  ["drop transport error", app.replace("onError: () => setSetErr(", "onError: () => void ("), "setStage_error"],
  ["retry resubmits nothing", app.replace("update.mutate(updateRetryVars)", "update.mutate()"), "updateProject_retryExact"],
  ["stop capturing vars", app.replace("clearAttempt.current = vars", "clearAttempt.current = null"), "clearStage_retryExact"],
  ["rejection treated as ok", app.replace("if (res.ok && !res.forbidden) {\n        setDeleteSaved(\"✓ 已删除这个项目。\");", "if (true) {\n        setDeleteSaved(\"✓ 已删除这个项目。\");"), "deleteProject_rejectionIsFailure"],
  ["optimistic saved", app.replace("      setSetSaved(null);", '      setSetSaved("✓ 已保存");'), "setStage_notOptimistic"],
  ["clear selection on failure", app.replace('setError("所选项目已被删除', 'onProjectChange(""); setError("所选项目已被删除'), "inputRetention"],
  ["drop deletion banner", app.replace('announceSaved("✓ 已删除一条推进记录。")', "void 0"), "deleteProgress_saved"],
  ["extra unaudited mutation", app + "\nconst x = useMutation({});\n", "inventory"],
];
for (const [name, broken, key] of controls) {
  check(`control: ${name} flips ${key}`, broken !== app && evaluate(broken, css, server)[key] === false);
}
check("control: drop ⚠ css flips statusLine",
  evaluate(app, css.replace('content: "⚠ "', 'content: ""'), server).statusLine === false);

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
