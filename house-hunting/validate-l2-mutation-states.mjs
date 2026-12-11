// L2.3 validation for space-2 (南湾看房周报): every client-initiated
// mutation shows visible saving / saved / error text (symbol + words,
// never colour/disabled alone), a failure keeps the user's choice on
// screen, and an explicit retry path resubmits it.
// Run: bun validate-l2-mutation-states.mjs
// Static checks over the REAL production client source — no database,
// no refresh, no mutation of real data — then mutants of the real
// source that must each flip at least one check.
//
// Audited client surface (locked below): exactly two useMutation
// calls — setListingDecision (owner 收藏/排除/已看房) and
// refreshReport (start only; its persistent running/success/error
// state machine is L1's and is checked, not rebuilt). getReport is
// the only query. Editable loan assumptions, city/size filters,
// compare selection and 显示已排除 are local state with no save
// action; initializeReport / ingestResearch are never called by the
// client.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const clientFiles = readdirSync(join(ROOT, "client/src"))
  .filter((f) => /\.(ts|tsx)$/.test(f));
const sources = {
  app: read("client/src/App.tsx"),
  css: read("client/src/theme.css"),
  others: clientFiles.filter((f) => f !== "App.tsx")
    .map((f) => read(`client/src/${f}`)).join("\n"),
};

function runChecks({ app, css, others }) {
  const failures = [];
  const check = (name, cond) => { if (!cond) failures.push(name); };
  const client = app + "\n" + others;

  // 1. Complete mutation inventory: no unaudited write can sneak in.
  const apiCalls = [...client.matchAll(/\bapi\.(\w+)\(/g)].map((m) => m[1]);
  check(`client api calls are exactly getReport/refreshReport/setListingDecision (found ${[...new Set(apiCalls)].join(",")})`,
    JSON.stringify([...new Set(apiCalls)].sort()) ===
    JSON.stringify(["getReport", "refreshReport", "setListingDecision"]));
  check("exactly two useMutation calls in the client",
    (client.match(/useMutation\(\{/g) ?? []).length === 2);
  check("no raw fetch/XHR write path in the client",
    !/\bfetch\(|XMLHttpRequest|sendBeacon/.test(client));

  // 2. setListingDecision — saving: onMutate records the attempted
  //    choice per listing and the row renders ◐ text, not just
  //    disabled buttons.
  check("decision onMutate stores saving phase with the attempted choice",
    /onMutate: \(args\) => \{\s*setDecisionSaveStates\(\(prev\) => \(\{ \.\.\.prev, \[args\.stableKey\]: \{ phase: "saving", decision: args\.decision \} \}\)\);/.test(app));
  check("row shows ◐ 正在保存标记 text naming the choice",
    app.includes('◐ 正在保存标记：{decisionChoiceText(saveState.decision)}'));
  check("save state is keyed to the row's stableKey",
    app.includes("saveState={decisionSaveStates[listing.stableKey]}"));

  // 3. setListingDecision — saved: only on an ok result, row text
  //    plus a top confirmation (an excluded row leaves the list).
  check("decision success stores saved phase only in the ok branch",
    /\} else \{\s*setDecisionSaveStates\(\(prev\) => \(\{ \.\.\.prev, \[args\.stableKey\]: \{ phase: "saved", decision: args\.decision \} \}\)\);/.test(app));
  check("row shows ✓ 已保存标记 text naming the choice",
    app.includes('✓ 已保存标记：{decisionChoiceText(saveState.decision)}'));
  check("top notice also confirms ✓ 已保存标记 with address",
    app.includes("✓ 已保存标记：${args.address}"));

  // 4. setListingDecision — error (transport AND forbidden): fixed
  //    Chinese category text, the attempted choice retained in state
  //    and named on screen, retry resubmits exactly that choice.
  check("transport error keeps args.decision in the error state",
    /onError: \(_error, args\) => \{\s*setDecisionSaveStates\(\(prev\) => \(\{ \.\.\.prev, \[args\.stableKey\]: \{ phase: "error", decision: args\.decision, errorText: "标记没能保存，请稍后再试。" \} \}\)\);/.test(app));
  // L2.4 maintenance: forbidden now carries its own ⊘ flag/copy
  // instead of reading as a generic save failure; the choice is
  // still retained in the same per-listing state.
  check("forbidden result also lands in the retained error state",
    app.includes('phase: "error", decision: args.decision, errorText, forbidden: true }') &&
    app.includes("只有报告所有者可以标记收藏 / 排除 / 已看房。"));
  check("error line names the failure and the retained choice",
    app.includes("⚠ 标记保存失败：{saveState.errorText} 刚才选择的「{decisionChoiceText(saveState.decision)}」已保留在界面上，未写入。"));
  check("error line is role=alert text",
    /className="mutation-status mutation-error" role="alert"/.test(app));
  check("重试保存 button resubmits the retained choice",
    app.includes("onClick={() => onDecision(listing, saveState.decision)}") &&
    app.includes(">重试保存</button>"));
  check("retry button is a 44px underlined target, not colour-only",
    /\.mutation-retry \{[^}]*min-height: 44px[^}]*text-decoration: underline/.test(css));
  check("clearing a mark is named too (清除标记)",
    app.includes(': "清除标记"'));

  // 5. refreshReport — start feedback here, persistent state from L1.
  check("both refresh buttons show ◐ 正在启动刷新… while pending",
    (app.match(/refresh\.isPending \? "◐ 正在启动刷新…"/g) ?? []).length === 2);
  check("refresh transport error is fixed ⚠ text with an explicit retry",
    app.includes('onError: () => setNotice("⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。")'));
  check("refresh error-status result gets the same retry text",
    (app.match(/⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。/g) ?? []).length === 2);
  check("forbidden refresh is named as ⊘ 无权限, not a failure (L2.4)",
    app.includes("⊘ 无权限：${result.message}。这不是读取失败，现有报告未改动。"));
  for (const text of ["◐ 同步进行中", "✓ 同步成功", "⚠ 同步失败 · 可重试", "○ 未在同步"]) {
    check(`L1 persistent sync text intact: ${text}`, app.includes(text));
  }
  check("error state relabels the refresh control 重新刷新 (both surfaces)",
    (app.match(/=== "error" \? "重新刷新"/g) ?? []).length === 2);
  check("running still polls the server state, no fake timer",
    app.includes('refresh.status === "running" ? 5000 : false') &&
    !/setTimeout|setInterval/.test(app));

  // 6. Local-only controls stay honest: assumptions are page-local
  //    and the page says they are not saved.
  check("assumptions labelled not saved",
    app.includes("这些假设只在本页即时计算、不保存到报告"));
  check("assumption setters are plain local state",
    /const \[rate, setRate\] = useState/.test(app) &&
    /const \[taxRate, setTaxRate\] = useState/.test(app));

  // 7. L0.5: no raw upstream error, JSON, path or console in the UI.
  check("client never renders a raw error message/stack",
    !/error\.(message|stack)|\.stack\b/.test(client));
  check("client has no JSON.stringify or console output",
    !/JSON\.stringify|console\./.test(client));
  check("client error copy carries no local path",
    !/\/home\/|\/Users\//.test(client));

  return failures;
}

const real = runChecks(sources);
console.log(`real source: ${real.length === 0 ? "all checks pass" : "FAILURES:\n  - " + real.join("\n  - ")}`);

// Mutants of the real source — each must flip at least one check.
const mutants = [
  ["M1 drop the saving text (disabled buttons only)", "app",
    (s) => s.replace(/◐ 正在保存标记：\{decisionChoiceText\(saveState\.decision\)\}…/, "")],
  ["M2 drop the row saved confirmation", "app",
    (s) => s.replace("✓ 已保存标记：{decisionChoiceText(saveState.decision)}", "")],
  ["M3 failure forgets the attempted choice", "app",
    (s) => s.replace('phase: "error", decision: args.decision, errorText: "标记没能保存，请稍后再试。"',
      'phase: "error", decision: null, errorText: "标记没能保存，请稍后再试。"')],
  ["M4 retry resubmits a clear instead of the retained choice", "app",
    (s) => s.replace("onClick={() => onDecision(listing, saveState.decision)}",
      "onClick={() => onDecision(listing, null)}")],
  ["M5 refresh pending back to a silent disabled button", "app",
    (s) => s.replace(/refresh\.isPending \? "◐ 正在启动刷新…" : refreshStatus/, "refreshStatus")],
  ["M6 raw error message leaks into the notice", "app",
    (s) => s.replace('onError: () => setNotice("⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。")',
      "onError: (error) => setNotice(error.message)")],
  ["M7 unaudited client write appears", "app",
    (s) => s + "\nconst sneaky = () => api.initializeReport({});\n"],
  ["M8 assumptions silently claim to persist", "app",
    (s) => s.replace("这些假设只在本页即时计算、不保存到报告", "这些假设会保存")],
];
let mutantFailures = 0;
for (const [name, key, mutate] of mutants) {
  const mutated = mutate(sources[key]);
  if (mutated === sources[key]) {
    console.log(`${name}: MUTATION DID NOT APPLY`);
    mutantFailures += 1;
    continue;
  }
  const failures = runChecks({ ...sources, [key]: mutated });
  const flipped = failures.filter((f) => !real.includes(f));
  console.log(`${name}: ${flipped.length ? `flipped ${flipped.length} check(s) — ${flipped[0]}` : "DID NOT FLIP"}`);
  if (!flipped.length) mutantFailures += 1;
}

if (real.length || mutantFailures) {
  console.log(`\nL2.3 VALIDATION FAILED (${real.length} real, ${mutantFailures} mutant)`);
  process.exit(1);
}
console.log(`\nL2.3 VALIDATION PASSED (${mutants.length} mutants flipped)`);
