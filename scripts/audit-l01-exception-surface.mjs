// L0.1 permission exception-surface audit (nine apps).
//
// Read-only source-shape gate over the repository copies of all nine
// apps' server/src/actions.ts. It pins the complete action inventory
// and the gate class of every action, so a new action, a removed
// action, or a strict-owner action quietly moving to a no-viewer
// sync / scheduled / callback channel fails loudly instead of
// expanding the exception surface unnoticed. It also pins the exact
// guard definitions: isOwner is ctx.viewer?.isOwner === true, a sync
// channel admits only a missing viewer or the owner, the house
// channels require a missing viewer plus their daemon channel prefix,
// and the time ledger's canMutate refuses non-owners before anything
// else. The five compounding apps carry no no-viewer channel at all.
//
// This records the surface as it stands; it does not adjudicate which
// later delivery approved each channel, is not owner runtime
// evidence, invokes no action, and reads no stored data.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED = {
  'house-hunting': {
    getReport: 'public-owner-fields',
    setListingDecision: 'strict',
    initializeReport: 'strict',
    refreshReport: 'scheduled',
    ingestResearch: 'callback',
  },
  'weekly-finance': {
    getDashboard: 'strict',
    refreshFinanceData: 'strict',
    ingestFinanceData: 'strict',
    getRefreshObservations: 'strict',
    ingestArchNetWorth: 'sync',
    ingestArchDailySpend: 'sync',
    ingestArchDailyIncome: 'sync',
    ingestArchDailyInvest: 'sync',
    saveTradingData: 'sync',
    appendTradingJournal: 'sync',
    getTradingSummary: 'sync',
    ingestTradingDataFromUrl: 'sync',
    saveCategoryRule: 'strict',
    deleteCategoryRule: 'strict',
  },
  'health-dashboard': {
    getDashboard: 'strict',
    getGameState: 'strict',
    allocateAttribute: 'strict',
    buyEquipment: 'strict',
    equipItem: 'strict',
    unequipItem: 'strict',
    getRewards: 'delegate-strict',
    getRewardsSnapshot: 'delegate-strict',
    saveReward: 'delegate-strict',
    setRewardGoal: 'delegate-strict',
    redeemReward: 'delegate-strict',
    getRedemptionReceipt: 'delegate-strict',
    initializeSnapshot: 'strict',
    saveMorningCheckin: 'strict',
    saveStatusPeriod: 'strict',
    deleteStatusPeriod: 'strict',
    saveWeekFocusFeedback: 'strict',
    saveHealthSnapshot: 'sync',
    saveStrengthTrainingSnapshot: 'sync',
    refreshHealth: 'strict',
    refreshStrengthTraining: 'strict',
    getRefreshStatus: 'strict',
    logSyncEvent: 'strict',
    getSyncDiagnostics: 'strict',
    refreshHealthData: 'sync',
  },
  'workout-log': {
    getDashboard: 'sync',
    saveReadinessTip: 'sync',
    refreshReadinessTip: 'sync',
    startWorkout: 'strict',
    updateSet: 'strict',
    addSet: 'strict',
    completeWorkout: 'strict',
    discardWorkout: 'strict',
    getPlan: 'strict',
    updatePlan: 'strict',
    updateScheduleMode: 'strict',
    completeRotationStep: 'strict',
    resolvePlanConflict: 'strict',
    saveBodyMeasurement: 'strict',
    toggleDailyItem: 'strict',
  },
  'learning-compounding': {
    getDashboard: 'strict',
    addSkill: 'strict',
    updateSkill: 'strict',
    deleteSkill: 'strict',
    recordLearningInput: 'strict',
    markConverted: 'strict',
    unmarkConverted: 'strict',
    startAttempt: 'strict',
    saveOutput: 'strict',
    deleteInput: 'strict',
  },
  'creation-compounding': {
    getDashboard: 'strict',
    addProject: 'strict',
    updateProject: 'strict',
    deleteProject: 'strict',
    setStage: 'strict',
    clearStage: 'strict',
    addProgress: 'strict',
    deleteProgress: 'strict',
  },
  'family-compounding': {
    getDashboard: 'strict',
    addActivity: 'strict',
    recordFamilyActivityFromChat: 'strict',
    deleteActivity: 'strict',
    addType: 'strict',
    deleteType: 'strict',
  },
  'time-compounding': {
    getDashboard: 'strict',
    addEntry: 'owner-mutation',
    updateEntry: 'owner-mutation',
    deleteEntry: 'owner-mutation',
    setPriorities: 'owner-mutation',
  },
  'reading-compounding': {
    getDashboard: 'strict',
    getLibrary: 'strict',
    addBook: 'strict',
    updateBook: 'strict',
    deleteBook: 'strict',
    logReading: 'strict',
    deleteReadingSession: 'strict',
    beginImport: 'strict',
    uploadImportFile: 'strict',
    saveImportChapters: 'strict',
    finishImport: 'strict',
    getChapter: 'strict',
    getBookLiveVersion: 'strict',
    savePosition: 'strict',
    createSnippet: 'strict',
    createSnippetDraft: 'strict',
    confirmSnippetDraft: 'strict',
    updateSnippetReflection: 'strict',
    setSnippetInternalized: 'strict',
    deleteSnippet: 'strict',
    setSnippetTags: 'strict',
    suggestSnippetMeta: 'strict',
    askSnippetQuestion: 'strict',
    ocrExtract: 'strict',
    createCard: 'strict',
    recordKnowledgeCardFromChat: 'strict',
    updateCard: 'strict',
    deleteCard: 'strict',
    setCardTags: 'strict',
    recordCardReuse: 'strict',
  },
};

const SYNC_RETURNS = [
  'return ctx.viewer == null || ctx.viewer.isOwner === true;',
  'return ctx.viewer === undefined || ctx.viewer === null || ctx.viewer.isOwner === true;',
];

export function parseActions(text) {
  const matches = [...text.matchAll(/^  ([A-Za-z_$][\w$]*): defineAction\(/gm)];
  return matches.map((m, i) => ({
    name: m[1],
    segment: text.slice(m.index, i + 1 < matches.length ? matches[i + 1].index : text.length),
  }));
}

export function classify(segment, fullText) {
  const sync = segment.includes('if (!isOwnerOrSyncChannel(ctx))');
  const scheduled = segment.includes('!isScheduledPlatformCall(ctx)');
  const callback = segment.includes('!isTaskReturnCallback(ctx)');
  const strict = segment.includes('if (!isOwner(ctx))');
  const mutation = segment.includes('if (!canMutate(ctx))');
  const delegate = segment.match(/handler: ([A-Za-z_$][\w$]*)/);
  if (sync && !scheduled && !callback) return 'sync';
  if (scheduled && !sync && !callback) return 'scheduled';
  if (callback && !sync && !scheduled) return 'callback';
  if (mutation) return 'owner-mutation';
  if (delegate && !strict) {
    const at = fullText.search(new RegExp(`(?:async )?function ${delegate[1]}\\b`));
    const rest = at >= 0 ? fullText.slice(at) : '';
    const end = rest.search(/\n(?:async function|function|export)\b/);
    const helper = end >= 0 ? rest.slice(0, end) : rest;
    if (at >= 0 && helper.includes('if (!isOwner(ctx))')) {
      return 'delegate-strict';
    }
    return 'delegate-unguarded';
  }
  if (strict) return 'strict';
  if (segment.includes('const owner = isOwner(ctx);') && segment.includes('if (owner)')) {
    return 'public-owner-fields';
  }
  return 'unguarded';
}

export function auditExceptionSurface(sources, expected = EXPECTED) {
  const checks = [];
  const failures = [];
  const inventory = {};
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };

  for (const [app, want] of Object.entries(expected)) {
    const text = sources[app] || '';
    const actions = parseActions(text);
    const got = Object.fromEntries(actions.map((a) => [a.name, classify(a.segment, text)]));
    inventory[app] = got;
    const namesOk = JSON.stringify(Object.keys(got).sort())
      === JSON.stringify(Object.keys(want).sort());
    record(`${app}_inventory`, namesOk,
      `${actions.length} actions, exact name set ${namesOk ? 'matches' : 'DIFFERS'}`);
    const wrong = Object.keys(want).filter((n) => got[n] !== want[n]);
    record(`${app}_gate_classes`, wrong.length === 0,
      wrong.length === 0
        ? 'every action keeps its pinned gate class'
        : `class drift: ${wrong.map((n) => `${n}=${got[n]}!=${want[n]}`).join(', ')}`);
    record(`${app}_isowner_definition`,
      text.includes('return ctx.viewer?.isOwner === true;'),
      'isOwner requires ctx.viewer?.isOwner === true');
    const classes = new Set(Object.values(want));
    if (classes.has('sync')) {
      record(`${app}_sync_definition`,
        SYNC_RETURNS.some((r) => text.includes(r)),
        'sync channel admits only a missing viewer or the owner');
    }
    if (classes.has('scheduled') || classes.has('callback')) {
      record(`${app}_channel_definitions`,
        text.includes('return !ctx.viewer && ctx.invocationId.startsWith("space-action-");')
          && text.includes('return !ctx.viewer && ctx.invocationId.startsWith("space-task-return-");'),
        'house channels require a missing viewer plus their daemon prefix');
    }
    if (classes.has('owner-mutation')) {
      record(`${app}_canmutate_definition`,
        /function canMutate\(ctx[^{]*\{\s*if \(!isOwner\(ctx\)\) return false;/.test(text),
        'canMutate refuses non-owners before any other check');
    }
  }

  const total = Object.values(inventory).reduce((n, a) => n + Object.keys(a).length, 0);
  const wantTotal = Object.values(expected).reduce((n, a) => n + Object.keys(a).length, 0);
  record('total_actions', total === wantTotal, `${total} actions across ${Object.keys(expected).length} apps`);
  const exceptions = {};
  for (const [app, got] of Object.entries(inventory)) {
    exceptions[app] = Object.entries(got)
      .filter(([, c]) => ['sync', 'scheduled', 'callback'].includes(c))
      .map(([n, c]) => `${n}:${c}`);
  }
  return { checks, failures, inventory, exceptions };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const sources = Object.fromEntries(Object.keys(EXPECTED).map((app) => [
    app, readFileSync(`${app}/server/src/actions.ts`, 'utf8'),
  ]));
  const result = auditExceptionSurface(sources);
  const evidence = {
    item: 'L0.1',
    scope: 'nine-app permission exception surface (source-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    files: Object.keys(EXPECTED).map((app) => `${app}/server/src/actions.ts`),
    checks: result.checks,
    failures: result.failures,
    exceptions: result.exceptions,
    inventory: result.inventory,
    limitations: [
      'Source-shape gate over the repository copies; not owner runtime evidence and no action was invoked.',
      'Records the current surface without adjudicating which later delivery approved each channel.',
      'A gate hidden behind a renamed helper, or an action defined outside actions.ts, needs the token list extended.',
      'Does not verify the live artifact copies or stored data.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-l01-exception-surface: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
