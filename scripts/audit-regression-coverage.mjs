#!/usr/bin/env node
// AUDIT-12 regression coverage reconciliation.
//
// The regression runner proves which validators passed. This companion
// gate proves what that evidence is attached to:
//   - the evidence manifest names exactly the validators now in the
//     four app directories, with no duplicates and no non-pass result;
//   - no app file changed after the evidence base commit and no app
//     file is dirty, so stale evidence cannot silently cover new code;
//   - every production action is named by its app's exact-inventory
//     identity validator, and that validator passed;
//   - the key formula families named in plans.md (mortgage, training
//     volume, lb/kg, sleep duration/efficiency, readiness, net worth,
//     FIRE) each map to passing validators carrying explicit markers.
//
// A validator merely mentioning an action is recorded as a signal, not
// upgraded into a business-coverage claim. Actions without a direct
// named handler call outside the identity validator are listed as a
// follow-up inventory; pure-function and source-wiring validators may
// still cover their logic, so that list is not called "untested".
// Synthetic/source evidence only: no app data is read and no sync,
// refresh, ingest, or mutation is triggered.
//
// Usage:
//   node scripts/audit-regression-coverage.mjs \
//     --evidence regression-evidence/<consolidated>.json \
//     --out regression-evidence/<coverage>.json \
//     --run-label "2026-12-11 04:55 PST (America/Los_Angeles)"
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverValidators } from './run-regression.mjs';

export { discoverValidators };

export const APPS = {
  'house-hunting': {
    identityValidator: 'validate-l0-access-errors.mjs',
    identityMarkers: ['action-set', 'Object.keys(A).sort()', 'Permission matrix'],
  },
  'weekly-finance': {
    identityValidator: 'validate-l0-access-errors.mjs',
    identityMarkers: ['EXPECTED_ACTIONS', 'Object.keys(Actions)', 'REAL repository handlers'],
  },
  'health-dashboard': {
    identityValidator: 'validate-l0-access-logs.mjs',
    identityMarkers: ['action inventory exact', 'args cover all', 'Object.keys(Actions)'],
  },
  'workout-log': {
    identityValidator: 'validate-l0-privacy.mjs',
    identityMarkers: ['ACTION_NAMES', 'JSON.stringify(Object.keys(Actions))', 'real-handler unauthorized matrix'],
  },
};

export const FORMULA_REQUIREMENTS = [
  {
    id: 'mortgage',
    label: 'Mortgage principal and interest / monthly cost',
    evidence: [{
      app: 'house-hunting',
      script: 'validate-house-hh1.mjs',
      markers: ['principalAndInterestMonthly', 'independent amortization', 'monthlyCostBreakdown'],
    }],
  },
  {
    id: 'training-volume',
    label: 'Training volume by source unit',
    evidence: [
      {
        app: 'workout-log',
        script: 'validate-week-current.mjs',
        markers: ['summarizeWeekSummaries', 'volume_lb', 'volume_kg'],
      },
      {
        app: 'health-dashboard',
        script: 'validate-week-coverage.mjs',
        markers: ['summarizeWeekSummaries', 'volume split by source unit', 'volume_kg === 100'],
      },
    ],
  },
  {
    id: 'lb-kg-conversion',
    label: 'lb/kg conversion before aggregation',
    evidence: [{
      app: 'health-dashboard',
      script: 'validate-units.mjs',
      markers: ['0.45359237', 'buildUnifiedTimeline', '145.4'],
    }],
  },
  {
    id: 'sleep-duration-efficiency',
    label: 'Sleep duration and efficiency',
    evidence: [{
      app: 'health-dashboard',
      script: 'validate-history-normalization.mjs',
      markers: ['efficiency = actual / in-bed', 'totalHours === 7.5', 'efficiency === 93.75'],
    }],
  },
  {
    id: 'readiness',
    label: 'Readiness credibility and missing-signal gates',
    evidence: [{
      app: 'health-dashboard',
      script: 'validate-readiness-credibility.mjs',
      markers: ['calculateReadiness', '60% gate', 'sleep-missing cap'],
    }],
  },
  {
    id: 'net-worth',
    label: 'Net worth and unknown-account handling',
    evidence: [
      {
        app: 'weekly-finance',
        script: 'validate-finance-arch.mjs',
        markers: ['summarizeNetWorth', 'unknown account not zero'],
      },
      {
        app: 'weekly-finance',
        script: 'validate-summary-cards.mjs',
        markers: ['netWorthSummaryCard'],
      },
    ],
  },
  {
    id: 'fire',
    label: 'FIRE estimate assumptions',
    evidence: [{
      app: 'weekly-finance',
      script: 'validate-fire-assumptions.mjs',
      markers: ['fireYearsEstimate', 'conservative', 'neutral'],
    }],
  },
];

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseActions(source) {
  return [...source.matchAll(/^  ([A-Za-z_$][\w$]*): defineAction\(/gm)].map((m) => m[1]);
}

export function mentionsAction(source, action) {
  return new RegExp(`\\b${escapeRegExp(action)}\\b`).test(source);
}

export function hasDirectNamedHandlerCall(source, action) {
  return new RegExp(`\\b(?:Actions|A)\\.${escapeRegExp(action)}\\.handler\\b`).test(source);
}

export function setDifference(left, right) {
  const rightSet = new Set(right);
  return [...new Set(left)].filter((item) => !rightSet.has(item)).sort();
}

function git(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return {
    ok: result.status === 0,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function readText(path) {
  return readFileSync(path, 'utf8');
}

export function buildCoverage({ root, evidencePath, runLabel }) {
  const failures = [];
  const evidence = JSON.parse(readText(join(root, evidencePath)));
  if (evidence.requirement !== 'AUDIT-12') failures.push('evidence requirement is not AUDIT-12');
  if (!evidence.baseHead) failures.push('evidence baseHead is missing');
  if (!Array.isArray(evidence.results)) failures.push('evidence results is not an array');

  const results = Array.isArray(evidence.results) ? evidence.results : [];
  const resultKeys = results.map((r) => `${r.app}/${r.script}`);
  const duplicateResults = resultKeys.filter((key, i) => resultKeys.indexOf(key) !== i);
  if (duplicateResults.length) failures.push(`duplicate evidence results: ${[...new Set(duplicateResults)].join(', ')}`);
  const resultByKey = new Map(results.map((r) => [`${r.app}/${r.script}`, r]));
  const nonPass = results.filter((r) => r.status !== 'pass' || r.exitCode !== 0)
    .map((r) => `${r.app}/${r.script}:${r.status}/${r.exitCode}`);
  if (nonPass.length) failures.push(`non-pass evidence results: ${nonPass.join(', ')}`);

  const head = git(root, ['rev-parse', 'HEAD']);
  if (!head.ok) failures.push('git HEAD could not be read');
  let changedSinceEvidence = [];
  if (evidence.baseHead) {
    const diff = git(root, ['diff', '--name-only', `${evidence.baseHead}..HEAD`]);
    if (!diff.ok) failures.push('evidence baseHead could not be diffed against HEAD');
    else changedSinceEvidence = diff.stdout.split('\n').filter(Boolean);
  }
  const status = git(root, ['status', '--porcelain']);
  if (!status.ok) failures.push('git status could not be read');
  const dirtyFiles = status.stdout.split('\n').filter(Boolean)
    .map((line) => line.slice(3).trim());
  const appNames = Object.keys(APPS);
  const changedAppFiles = changedSinceEvidence.filter((f) => appNames.some((app) => f.startsWith(`${app}/`)));
  const dirtyAppFiles = dirtyFiles.filter((f) => appNames.some((app) => f.startsWith(`${app}/`)));
  if (changedAppFiles.length) failures.push(`app files changed after evidence base: ${changedAppFiles.join(', ')}`);
  if (dirtyAppFiles.length) failures.push(`app files dirty during coverage audit: ${dirtyAppFiles.join(', ')}`);

  const apps = {};
  const currentValidatorKeys = [];
  const noDirectNamedHandlerOutsideIdentity = [];

  for (const [app, config] of Object.entries(APPS)) {
    const appDir = join(root, app);
    const validators = discoverValidators(appDir);
    currentValidatorKeys.push(...validators.map((script) => `${app}/${script}`));
    const validatorSources = new Map(validators.map((script) => [script, readText(join(appDir, script))]));
    const actionsSource = readText(join(appDir, 'server/src/actions.ts'));
    const actionNames = parseActions(actionsSource);
    if (!actionNames.length) failures.push(`${app}: no production actions parsed`);
    if (new Set(actionNames).size !== actionNames.length) failures.push(`${app}: duplicate production action names`);

    const identitySource = validatorSources.get(config.identityValidator) || '';
    const identityResult = resultByKey.get(`${app}/${config.identityValidator}`);
    if (!identitySource) failures.push(`${app}: identity validator missing`);
    if (!identityResult || identityResult.status !== 'pass') failures.push(`${app}: identity validator did not pass in evidence`);
    for (const marker of config.identityMarkers) {
      if (!identitySource.includes(marker)) failures.push(`${app}: identity marker missing: ${marker}`);
    }

    const actions = actionNames.map((name) => {
      if (!mentionsAction(identitySource, name)) failures.push(`${app}/${name}: absent from identity validator`);
      const namedValidators = validators.filter((script) => mentionsAction(validatorSources.get(script), name));
      const directHandlerValidators = validators
        .filter((script) => hasDirectNamedHandlerCall(validatorSources.get(script), name));
      const directHandlerOutsideIdentity = directHandlerValidators
        .filter((script) => script !== config.identityValidator);
      if (!directHandlerOutsideIdentity.length) noDirectNamedHandlerOutsideIdentity.push(`${app}/${name}`);
      return {
        name,
        identityValidator: config.identityValidator,
        directHandlerValidators,
        directHandlerOutsideIdentity,
        namedValidators,
      };
    });

    apps[app] = {
      validators: validators.length,
      actions: actions.length,
      identityValidator: config.identityValidator,
      identityEvidenceEnvironment: identityResult?.evidenceEnvironment ?? null,
      actionsWithDirectHandlerOutsideIdentity: actions
        .filter((a) => a.directHandlerOutsideIdentity.length).length,
      actionEvidence: actions,
    };
  }

  const missingFromEvidence = setDifference(currentValidatorKeys, resultKeys);
  const staleInEvidence = setDifference(resultKeys, currentValidatorKeys);
  if (missingFromEvidence.length) failures.push(`validators missing from evidence: ${missingFromEvidence.join(', ')}`);
  if (staleInEvidence.length) failures.push(`evidence validators no longer present: ${staleInEvidence.join(', ')}`);

  const formulaRequirements = FORMULA_REQUIREMENTS.map((requirement) => ({
    id: requirement.id,
    label: requirement.label,
    evidence: requirement.evidence.map(({ app, script, markers }) => {
      const path = join(root, app, script);
      const source = existsSync(path) ? readText(path) : '';
      const result = resultByKey.get(`${app}/${script}`);
      const markersPresent = markers.filter((marker) => source.includes(marker));
      if (!source) failures.push(`${requirement.id}: validator missing: ${app}/${script}`);
      if (!result || result.status !== 'pass' || result.exitCode !== 0) {
        failures.push(`${requirement.id}: validator did not pass: ${app}/${script}`);
      }
      for (const marker of markers) {
        if (!source.includes(marker)) failures.push(`${requirement.id}: marker missing in ${app}/${script}: ${marker}`);
      }
      return {
        app,
        script,
        status: result?.status ?? null,
        evidenceEnvironment: result?.evidenceEnvironment ?? null,
        summaryLine: result?.summaryLine ?? null,
        markersPresent,
      };
    }),
  }));

  const totals = {
    apps: appNames.length,
    validators: currentValidatorKeys.length,
    evidenceResults: results.length,
    actions: Object.values(apps).reduce((sum, app) => sum + app.actions, 0),
    identityValidatorsPassed: appNames.filter((app) => {
      const r = resultByKey.get(`${app}/${APPS[app].identityValidator}`);
      return r?.status === 'pass' && r?.exitCode === 0;
    }).length,
    formulaRequirements: formulaRequirements.length,
    actionsWithDirectHandlerOutsideIdentity: Object.values(apps)
      .reduce((sum, app) => sum + app.actionsWithDirectHandlerOutsideIdentity, 0),
    actionsWithoutDirectNamedHandlerOutsideIdentity: noDirectNamedHandlerOutsideIdentity.length,
    failures: failures.length,
  };

  return {
    failures,
    report: {
      requirement: 'AUDIT-12',
      generatedForRun: runLabel,
      gitHead: head.ok ? head.stdout.trim() : null,
      evidence: {
        path: evidencePath,
        baseHead: evidence.baseHead ?? null,
        totals: evidence.totals ?? null,
        changedSinceEvidence,
        changedAppFiles,
        dirtyAppFiles,
      },
      totals,
      apps,
      formulaRequirements,
      followUpInventory: {
        noDirectNamedHandlerOutsideIdentity,
        interpretation: 'No direct named Actions.<name>.handler or A.<name>.handler call was found outside the exact-inventory identity validator. This is not a claim that the action logic is untested: dynamic handler matrices, extracted production functions, and source-wiring validators may cover it.',
      },
      failures,
      limitations: [
        'Coverage is reconciled against the recorded cross-environment validator evidence, not a new same-instant run of every validator.',
        'Synthetic validators, extracted production functions, and source assertions are not PM acceptance or owner runtime evidence.',
        'Mentioning an action in a validator is recorded only as a signal and is never counted as business coverage.',
        'Validator discovery is shared with scripts/run-regression.mjs and includes top-level validate-*.mjs and validate-*.ts files; declaration files are not runnable validators.',
      ],
      safety: 'Read-only source and evidence reconciliation; no production code, formula, permission, schema, migration, sync chain, or stored data changed; no real sync, ingest, refresh, or mutation; no app.db, secret, or real personal data read or committed.',
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const root = resolve(opt('--root') || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const evidencePath = opt('--evidence');
  const runLabel = opt('--run-label');
  if (!evidencePath || !runLabel) {
    console.error('--evidence and --run-label are required');
    process.exit(2);
  }
  const { report, failures } = buildCoverage({ root, evidencePath, runLabel });
  const out = opt('--out');
  if (out) {
    const path = resolve(root, out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify({
    gitHead: report.gitHead,
    evidence: report.evidence,
    totals: report.totals,
    byApp: Object.fromEntries(Object.entries(report.apps).map(([app, value]) => [app, {
      validators: value.validators,
      actions: value.actions,
      actionsWithDirectHandlerOutsideIdentity: value.actionsWithDirectHandlerOutsideIdentity,
    }])),
    formulaRequirements: report.formulaRequirements.map((r) => r.id),
    noDirectNamedHandlerOutsideIdentity: report.followUpInventory.noDirectNamedHandlerOutsideIdentity,
    failures,
  }, null, 2));
  if (failures.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
