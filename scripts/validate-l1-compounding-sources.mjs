// L1.1-L1.5 compounding source audit.
//
// The five compounding apps are owner-entered ledgers, not background
// refresh clients. This rerunnable check fails if a future change adds a
// managed cron, agent task, callback, polling loop, or direct HTTP client
// without first giving that source the persistent L1 refresh state. The
// reading app's three user-triggered, awaited inference calls (snippet
// suggestions, snippet question, screenshot OCR) are explicitly pinned:
// they return in the same action, have no task id or callback, and do not
// refresh a stored external snapshot.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const apps = [
  ["learning-compounding", "space-10", 10, 0],
  ["creation-compounding", "space-12", 8, 0],
  ["family-compounding", "space-13", 6, 0],
  ["time-compounding", "space-14", 5, 0],
  ["reading-compounding", "space-15", 30, 3],
];

const forbidden = [
  ["agent task spawn", /\bspawnTask\b|\bspawn_task\b|\bagentTask\b/],
  ["task id", /\btaskId\b/],
  ["callback", /callback/i],
  ["direct fetch", /\bfetch\s*\(/],
  ["HTTP client", /\b(?:axios|XMLHttpRequest|WebSocket|EventSource)\b/],
  ["polling interval", /\bsetInterval\s*\(|\brefetchInterval\b/],
  ["daemon access", /\bctx\.daemon\b|\bctx\.tasks\b|\bctx\.agent\b/],
];

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:ts|tsx|json)$/.test(name) ? [path] : [];
  });
}

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
}

for (const [app, slug, expectedActions, expectedInference] of apps) {
  const manifest = JSON.parse(readFileSync(join(app, "space.json"), "utf8"));
  check(`${app}: slug is ${slug}`, manifest.slug === slug);
  check(`${app}: no managed cron jobs`, Array.isArray(manifest.managedCronJobs) && manifest.managedCronJobs.length === 0);

  const files = sourceFiles(app);
  const text = files.map((file) => `\n/* ${file} */\n${readFileSync(file, "utf8")}`).join("\n");
  for (const [label, pattern] of forbidden) {
    check(`${app}: no ${label}`, !pattern.test(text));
  }

  const actions = readFileSync(join(app, "server/src/actions.ts"), "utf8");
  const actionNames = [...actions.matchAll(/^ {2}([A-Za-z][A-Za-z0-9]*):\s*[A-Za-z]+\(/gm)].map((m) => m[1]);
  check(`${app}: repository action count`, actionNames.length === expectedActions, `${actionNames.length}/${expectedActions}`);
  check(
    `${app}: no refresh/sync/callback action`,
    actionNames.every((name) => !/refresh|sync|callback/i.test(name)),
    actionNames.join(","),
  );

  const inferenceCalls = [...actions.matchAll(/await\s+ctx\.inference\.complete\s*\(/g)].length;
  check(`${app}: awaited inference call count`, inferenceCalls === expectedInference, `${inferenceCalls}/${expectedInference}`);
  check(
    `${app}: every inference call is awaited in its action`,
    [...actions.matchAll(/ctx\.inference\.complete\s*\(/g)].length === inferenceCalls,
  );
}

// Mutation controls: the patterns must actually catch the shapes they
// claim to exclude, rather than passing because a regex is inert.
const controls = [
  "await ctx.spawnTask({})",
  "const taskId = job.id",
  "saveCallback()",
  "await fetch(url)",
  "new WebSocket(url)",
  "setInterval(poll, 1000)",
  "ctx.daemon.start()",
];
controls.forEach((sample, index) => {
  check(`mutation control ${index + 1}: ${forbidden[index][0]} pattern flips`, forbidden[index][1].test(sample));
});

console.log(`\n${checks - failures} passed, ${failures} failed`);
if (failures) process.exit(1);
