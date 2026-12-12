// L0.4 tracked-tree privacy audit.
//
// Read-only. Scans every git-tracked text file for identifier / secret
// shapes and reports only category, path, line and classification.
// Matched values are never printed, returned, or written to evidence.
// This is a shape scanner, not a semantic review: it cannot prove that
// a number in prose is or is not a real health/financial value, and it
// does not inspect binary contents or historical file contents. The
// only history it reads is author/committer identity emails, so the
// commit-identity classification is the same in a clean CI checkout
// (no local git user.email) as on the implementer's machine.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PATTERNS = {
  uuid: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
  email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  private_key: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  github_token: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  sk_token: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g,
  aws_key: /\bAKIA[0-9A-Z]{16}\b/g,
  bearer: /\bbearer\s+[A-Za-z0-9._-]{20,}/gi,
  secret_assign: /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*["'][^"']{8,}["']/gi,
  ssn_like: /\b\d{3}-\d{2}-\d{4}\b/g,
  phone_us: /\b(?:\+1[-. ]?)?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g,
  home_path: /\/(?:home|Users)\/[^/\s"']+\//g,
  device_or_workout_id_literal:
    /\b(?:deviceId|device_id|workoutUuid|workout_uuid|healthKitUuid)\s*[:=]\s*["'][^"']+["']/g,
};

export const HARD_CATEGORIES = new Set([
  'private_key', 'github_token', 'sk_token', 'aws_key', 'bearer',
  'secret_assign', 'ssn_like', 'device_or_workout_id_literal',
  'tracked_db_or_env',
]);

export function isTrackedDbOrEnv(file) {
  return /(^|\/)(?:app\.db|[^/]+\.(?:db|sqlite|sqlite3)|\.env(?:\.[^/]+)?)$/.test(file);
}

// commitEmail may be one address (older callers and synthetic tests)
// or the set/array of identity addresses read from repository history.
export function isCommitIdentity(value, commitEmail) {
  if (!commitEmail) return false;
  if (commitEmail instanceof Set) return commitEmail.has(value);
  if (Array.isArray(commitEmail)) return commitEmail.includes(value);
  return value === commitEmail;
}

export function commitIdentityEmailsFromLog(text) {
  return new Set(text.split('\n').map((line) => line.trim()).filter(Boolean));
}

// Identity emails only -- no historical file contents. A repository
// with no commits (or a git failure) yields an empty set, so every
// email shape stays unreviewed rather than being waved through.
export function readCommitIdentityEmails(git) {
  try {
    return commitIdentityEmailsFromLog(git('log', '--format=%ae%n%ce'));
  } catch {
    return new Set();
  }
}

export function classify({ category, file, value, context, commitEmail }) {
  const isValidator = basename(file).startsWith('validate-');
  if (category === 'email') {
    return isCommitIdentity(value, commitEmail) ? 'commit_identity' : 'unreviewed';
  }
  if (category === 'uuid') {
    if (isValidator) return 'test_identifier';
    if (/inspection|build|构建/.test(context)) return 'platform_build_or_inspection';
    return 'unreviewed';
  }
  if (category === 'home_path') {
    return isValidator ? 'test_sentinel_path' : 'local_absolute_path_needs_owner_decision';
  }
  if (HARD_CATEGORIES.has(category)) return 'hard_failure';
  return 'unreviewed';
}

export function scanText(file, text, commitEmail) {
  const findings = [];
  for (const [category, pattern] of Object.entries(PATTERNS)) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const line = text.slice(0, match.index).split('\n').length;
      const context = text.slice(Math.max(0, match.index - 160), match.index + match[0].length + 160);
      findings.push({
        category,
        file,
        line,
        classification: classify({ category, file, value: match[0], context, commitEmail }),
      });
    }
  }
  return findings;
}

function main() {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args[outIndex + 1] : null;
  const reportOnly = args.includes('--report-only');
  const labelIndex = args.indexOf('--run-label');
  const runLabel = labelIndex >= 0 ? args[labelIndex + 1] : null;
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const head = git('rev-parse', 'HEAD').trim();
  const commitEmail = readCommitIdentityEmails(git);
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  const findings = [];
  let textFiles = 0;
  let binaryFiles = 0;
  for (const file of files) {
    if (isTrackedDbOrEnv(file)) {
      findings.push({ category: 'tracked_db_or_env', file, line: null, classification: 'hard_failure' });
    }
    const data = readFileSync(file);
    if (data.subarray(0, 8192).includes(0)) { binaryFiles++; continue; }
    textFiles++;
    findings.push(...scanText(file, data.toString('utf8'), commitEmail));
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || a.category.localeCompare(b.category));
  const countBy = (key) => findings.reduce((acc, f) => ((acc[f[key]] = (acc[f[key]] || 0) + 1), acc), {});
  const failures = findings.filter((f) => ['hard_failure', 'unreviewed'].includes(f.classification));
  const ownerDecision = findings.filter((f) => f.classification === 'local_absolute_path_needs_owner_decision');
  const evidence = {
    requirement: 'L0.4',
    runLabel,
    baselineHead: head,
    scope: 'git-tracked files at baseline; text decoded as UTF-8; binary contents and historical file contents not inspected; history author/committer identity emails read only to classify commit identity',
    valuesRecorded: false,
    trackedFiles: files.length,
    textFiles,
    binaryFiles,
    countsByCategory: countBy('category'),
    countsByClassification: countBy('classification'),
    failureCount: failures.length,
    ownerDecisionCount: ownerDecision.length,
    findings,
    limitations: [
      'Shape scanner only: prose numbers cannot be proven real or synthetic by shape.',
      'Binary files are counted, not content-inspected.',
      'Historical file contents are not scanned and history is not rewritten; only author/committer identity emails are read, so an author identity already in commit metadata classifies as commit_identity while any other email stays unreviewed.',
      'Build/inspection UUID classification uses nearby context words, not platform lookup.',
    ],
  };
  if (out) writeFileSync(out, JSON.stringify(evidence, null, 2) + '\n');
  console.log(
    `L0.4 privacy tree audit: ${files.length} tracked (${textFiles} text, ${binaryFiles} binary), ` +
    `${findings.length} shape findings, ${failures.length} failures, ${ownerDecision.length} owner-decision. Values not printed.`,
  );
  if (!reportOnly && (failures.length || ownerDecision.length)) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
