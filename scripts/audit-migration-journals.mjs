// AUDIT-12 migration / journal consistency audit.
//
// Read-only. Pins the repository invariant restored when the two
// orphan workout-log migration copies were removed on 2026-12-11:
// every app's tracked drizzle SQL files match its _journal.json
// entries exactly and in order, with contiguous indexes, matching
// numeric tag prefixes, no duplicates, valid entry fields, and
// non-decreasing journal timestamps. This is a repository-shape
// gate: it does not execute migrations, inspect any database, or
// prove that a live artifact copy matches the repository.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function auditMigrationJournals(apps) {
  const failures = [];
  const checks = [];
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };

  record('apps_discovered', apps.length > 0,
    apps.length > 0 ? `${apps.length} app(s) with migrations or a journal` : 'no apps discovered');

  for (const { app, sqlTags, journal, journalError } of apps) {
    const entries = journal && Array.isArray(journal.entries) ? journal.entries : null;
    record(`${app}:journal_valid`, entries !== null && entries.length > 0,
      entries !== null && entries.length > 0
        ? `journal parses with ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`
        : `journal missing, unparsable, or empty${journalError ? `: ${journalError}` : ''}`);
    if (!entries || entries.length === 0) continue;

    const tags = entries.map((e) => e?.tag);
    const sortedSql = [...sqlTags].sort();
    const tagsMatch = tags.length === sortedSql.length
      && tags.every((tag, i) => tag === sortedSql[i]);
    record(`${app}:tags_match_sql_in_order`, tagsMatch,
      tagsMatch
        ? `${tags.length} journal tag(s) match the tracked SQL files exactly and in order`
        : `journal tags [${tags.join(', ')}] != tracked SQL [${sortedSql.join(', ')}]`);

    record(`${app}:idx_contiguous_from_zero`,
      entries.every((e, i) => e?.idx === i),
      'journal idx values are 0..n-1 in entry order');

    record(`${app}:tag_prefixes_match_idx`,
      entries.every((e) => typeof e?.tag === 'string'
        && Number.isInteger(e?.idx)
        && e.tag.startsWith(`${String(e.idx + 1).padStart(4, '0')}_`)),
      'each tag numeric prefix is idx + 1, zero-padded to four digits');

    record(`${app}:unique_tags_and_idx`,
      new Set(tags).size === tags.length
        && new Set(entries.map((e) => e?.idx)).size === entries.length
        && new Set(sqlTags).size === sqlTags.length,
      'no duplicate journal tags, journal indexes, or SQL tags');

    record(`${app}:entry_fields_valid`,
      entries.every((e) => Number.isInteger(e?.idx)
        && typeof e?.tag === 'string' && e.tag.length > 5
        && typeof e?.version === 'string' && e.version.length > 0
        && Number.isFinite(e?.when) && e.when > 0
        && typeof e?.breakpoints === 'boolean'),
      'every entry has integer idx, tag, version, positive when, and boolean breakpoints');

    record(`${app}:timestamps_non_decreasing`,
      entries.every((e, i) => i === 0 || entries[i - 1]?.when <= e?.when),
      'journal when timestamps never go backwards');
  }

  return { checks, failures };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n').filter(Boolean);

  const byApp = new Map();
  const ensure = (app) => {
    if (!byApp.has(app)) byApp.set(app, { app, sqlTags: [], journal: null, journalError: null });
    return byApp.get(app);
  };
  for (const file of tracked) {
    const sql = file.match(/^([^/]+)\/drizzle\/([^/]+)\.sql$/);
    if (sql) ensure(sql[1]).sqlTags.push(sql[2]);
    const journal = file.match(/^([^/]+)\/drizzle\/meta\/_journal\.json$/);
    if (journal) {
      const entry = ensure(journal[1]);
      try {
        entry.journal = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        entry.journalError = error.message;
      }
    }
  }
  const apps = [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app));
  const result = auditMigrationJournals(apps);
  const evidence = {
    item: 'AUDIT-12',
    scope: 'migration SQL / drizzle journal consistency (repository-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    appCount: apps.length,
    migrationCount: apps.reduce((n, a) => n + a.sqlTags.length, 0),
    apps: apps.map((a) => ({
      app: a.app,
      sqlCount: a.sqlTags.length,
      journalEntryCount: Array.isArray(a.journal?.entries) ? a.journal.entries.length : null,
      firstTag: a.journal?.entries?.[0]?.tag ?? null,
      lastTag: a.journal?.entries?.at(-1)?.tag ?? null,
    })),
    checks: result.checks,
    failures: result.failures,
    limitations: [
      'Repository-shape gate over tracked files; migrations are not executed and no database is inspected.',
      'Does not prove a live artifact copy matches the repository, or that migration SQL semantics are correct.',
      'Not PM acceptance and not owner runtime evidence; git history is not inspected or rewritten.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-migration-journals: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${evidence.appCount} apps, ${evidence.migrationCount} migrations`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
