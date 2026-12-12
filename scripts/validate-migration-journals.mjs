// Synthetic self-test for audit-migration-journals.mjs. No real data.
import { auditMigrationJournals } from './audit-migration-journals.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed += 1; } else { failed += 1; console.log(`FAIL: ${name}`); }
}

const entry = (idx, tag, when) => ({
  idx, version: '6', when, tag, breakpoints: true,
});
const goodApp = () => ({
  app: 'synthetic-app',
  sqlTags: ['0002_second', '0001_initial'],
  journal: {
    version: '7',
    dialect: 'sqlite',
    entries: [entry(0, '0001_initial', 1000), entry(1, '0002_second', 2000)],
  },
  journalError: null,
});
const mutated = (fn) => {
  const app = goodApp();
  fn(app);
  return auditMigrationJournals([app]).failures;
};

check('good synthetic case passes all checks',
  auditMigrationJournals([goodApp()]).failures.length === 0);
check('good synthetic case check count',
  auditMigrationJournals([goodApp()]).checks.length === 8);
check('empty app list fails',
  auditMigrationJournals([]).failures.includes('apps_discovered'));
check('orphan SQL file not in journal fails',
  mutated((a) => { a.sqlTags.push('0002_old_copy'); })
    .includes('synthetic-app:tags_match_sql_in_order'));
check('journal entry without SQL file fails',
  mutated((a) => { a.sqlTags = ['0001_initial']; })
    .includes('synthetic-app:tags_match_sql_in_order'));
check('reordered journal entries fail',
  mutated((a) => { a.journal.entries.reverse(); })
    .includes('synthetic-app:tags_match_sql_in_order'));
check('idx gap fails',
  mutated((a) => { a.journal.entries[1].idx = 2; })
    .includes('synthetic-app:idx_contiguous_from_zero'));
check('tag prefix not matching idx fails',
  mutated((a) => {
    a.journal.entries[1].tag = '0003_second';
    a.sqlTags = ['0001_initial', '0003_second'];
  }).includes('synthetic-app:tag_prefixes_match_idx'));
check('duplicate tag fails',
  mutated((a) => {
    a.journal.entries[1].tag = '0001_initial';
    a.sqlTags = ['0001_initial', '0001_initial'];
  }).includes('synthetic-app:unique_tags_and_idx'));
check('invalid entry field fails',
  mutated((a) => { a.journal.entries[0].when = 'soon'; })
    .includes('synthetic-app:entry_fields_valid'));
check('backwards timestamp fails',
  mutated((a) => { a.journal.entries[1].when = 500; })
    .includes('synthetic-app:timestamps_non_decreasing'));
check('missing journal fails',
  mutated((a) => { a.journal = null; })
    .includes('synthetic-app:journal_valid'));
check('empty journal fails',
  mutated((a) => { a.journal.entries = []; })
    .includes('synthetic-app:journal_valid'));

console.log(`validate-migration-journals: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
