// L0.4 health initialization boundary audit.
//
// Read-only. Pins the contract that production health initialization
// never seeds fixture data: initializeSnapshot is owner-gated and
// performs no database or network write, production code does not
// import validators or fixtures, and health migrations contain no
// literal INSERT ... VALUES rows (copy-style INSERT ... SELECT from
// existing tables is the only permitted insert shape). This is a
// source-shape gate, not owner runtime evidence and not a semantic
// privacy review of prose or stored data.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function extractActionBlock(text, name) {
  const start = text.indexOf(`${name}: defineAction({`);
  if (start < 0) return null;
  const end = text.indexOf('\n  }),', start);
  if (end < 0) return null;
  return text.slice(start, end);
}

const WRITE_TOKENS = [
  'ctx.db', '.insert(', '.update(', '.delete(', '.batch(',
  'fetch(', 'spawn',
];

const FIXTURE_IMPORT =
  /(?:from\s+|import\s*\(|require\s*\()\s*["'][^"']*(?:validate-|fixture)/;

export function auditHealthInit({ actionsText, productionFiles, migrations }) {
  const failures = [];
  const checks = [];
  const record = (id, ok, detail) => {
    checks.push({ id, ok, detail });
    if (!ok) failures.push(id);
  };

  const block = extractActionBlock(actionsText, 'initializeSnapshot');
  record('initialize_snapshot_present', block !== null,
    block ? 'initializeSnapshot action block found' : 'action block missing');
  if (block) {
    record('initialize_owner_gated', block.includes('if (!isOwner(ctx))'),
      'strict owner gate before any other handler work');
    const writes = WRITE_TOKENS.filter((t) => block.includes(t));
    record('initialize_zero_write', writes.length === 0,
      writes.length === 0
        ? 'no database, batch, fetch or spawn token in handler'
        : `write tokens present: ${writes.join(', ')}`);
    record('initialize_honest_empty_return',
      block.includes('return { ok: true, forbidden: false }'),
      'owner path returns success without creating a snapshot');
  }

  const fixtureImports = productionFiles
    .filter((f) => FIXTURE_IMPORT.test(f.text))
    .map((f) => f.file);
  record('production_no_fixture_imports', fixtureImports.length === 0,
    fixtureImports.length === 0
      ? `${productionFiles.length} production files import no validator or fixture`
      : `fixture imports in: ${fixtureImports.join(', ')}`);

  const insertStatements = [];
  for (const m of migrations) {
    for (const stmt of m.text.split(';')) {
      if (/insert\s+into/i.test(stmt)) {
        insertStatements.push({
          file: m.file,
          shape: /\bvalues\b/i.test(stmt)
            ? 'literal_values'
            : /\bselect\b/i.test(stmt) ? 'copy_select' : 'other',
        });
      }
    }
  }
  const badInserts = insertStatements.filter((s) => s.shape !== 'copy_select');
  record('migrations_no_literal_rows', badInserts.length === 0,
    badInserts.length === 0
      ? `${migrations.length} migrations; ${insertStatements.length} insert(s), all copy-style INSERT ... SELECT`
      : `non-copy inserts in: ${badInserts.map((s) => s.file).join(', ')}`);

  return { checks, failures, insertStatements };
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const tracked = execFileSync('git', ['ls-files', 'health-dashboard'], { encoding: 'utf8' })
    .split('\n').filter(Boolean);
  const productionFiles = tracked
    .filter((f) => /health-dashboard\/(server\/|client\/src\/)/.test(f)
      && /\.(ts|tsx)$/.test(f))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  const migrations = tracked
    .filter((f) => /health-dashboard\/drizzle\/[^/]+\.sql$/.test(f))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  const actionsText = readFileSync('health-dashboard/server/src/actions.ts', 'utf8');
  const result = auditHealthInit({ actionsText, productionFiles, migrations });
  const evidence = {
    item: 'L0.4',
    scope: 'health production initialization boundary (source-shape gate)',
    runLabel: value('--run-label'),
    baselineHead: head,
    productionFileCount: productionFiles.length,
    migrationCount: migrations.length,
    checks: result.checks,
    insertStatements: result.insertStatements,
    failures: result.failures,
    limitations: [
      'Source-shape gate over the repository copy; not owner runtime evidence.',
      'Does not inspect stored data, prose semantics, pixels, or git history.',
      'A write hidden behind a helper with a new name would need the token list extended.',
    ],
  };
  const out = value('--out');
  if (out) writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    `audit-l04-health-init: ${result.checks.filter((c) => c.ok).length}/${result.checks.length} checks passed, `
    + `${result.failures.length} failures, ${productionFiles.length} production files, `
    + `${migrations.length} migrations, ${result.insertStatements.length} copy-style insert(s)`,
  );
  if (result.failures.length > 0) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
