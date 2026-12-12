// Synthetic self-test for audit-privacy-tree.mjs. Sensitive shapes are
// assembled at runtime so this tracked file contains none of them.
import {
  classify, commitIdentityEmailsFromLog, isTrackedDbOrEnv,
  readCommitIdentityEmails, scanText,
} from './audit-privacy-tree.mjs';

let passed = 0;
let failed = 0;
function check(name, ok) {
  if (ok) { passed++; } else { failed++; console.error(`FAIL ${name}`); }
}

const uuid = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
const commitEmail = ['committer', 'example.invalid'].join('@');
const otherEmail = ['someone', 'example.invalid'].join('@');
const homePath = ['', 'Users', 'synthetic-person', 'project', ''].join('/');
const privateKey = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
const ghToken = 'ghp_' + 'A'.repeat(36);
const deviceLiteral = 'deviceId: "' + 'synthetic-device' + '"';

check('build uuid classified by context',
  classify({ category: 'uuid', file: 'changes.md', value: uuid, context: `inspection ${uuid}`, commitEmail }) === 'platform_build_or_inspection');
check('validator uuid is test identifier',
  classify({ category: 'uuid', file: 'app/validate-x.mjs', value: uuid, context: uuid, commitEmail }) === 'test_identifier');
check('bare uuid stays unreviewed',
  classify({ category: 'uuid', file: 'app/DATA.md', value: uuid, context: uuid, commitEmail }) === 'unreviewed');
check('commit email allowed only as identity',
  classify({ category: 'email', file: 'changes.md', value: commitEmail, context: '', commitEmail }) === 'commit_identity');
check('other email unreviewed',
  classify({ category: 'email', file: 'changes.md', value: otherEmail, context: '', commitEmail }) === 'unreviewed');
const secondEmail = ['second', 'example.invalid'].join('@');
const identitySet = commitIdentityEmailsFromLog(
  `${commitEmail}\n${secondEmail}\n${commitEmail}\n\n  ${secondEmail}  \n`);
check('history identity log dedupes and drops blanks', identitySet.size === 2);
check('history identity set classifies either author',
  classify({ category: 'email', file: 'changes.md', value: secondEmail, context: '', commitEmail: identitySet }) === 'commit_identity');
check('email outside history identity set stays unreviewed',
  classify({ category: 'email', file: 'changes.md', value: otherEmail, context: '', commitEmail: identitySet }) === 'unreviewed');
check('empty identity set waves nothing through',
  classify({ category: 'email', file: 'changes.md', value: commitEmail, context: '', commitEmail: new Set() }) === 'unreviewed');
check('git failure yields empty identity set, not a pass',
  readCommitIdentityEmails(() => { throw new Error('synthetic'); }).size === 0);
check('identity reader asks git only for author and committer emails',
  (() => { let seen = null; readCommitIdentityEmails((...a) => { seen = a; return commitEmail; });
    return seen.join(' ') === 'log --format=%ae%n%ce'; })());
check('validator home path is sentinel',
  classify({ category: 'home_path', file: 'app/validate-x.mjs', value: homePath, context: '', commitEmail }) === 'test_sentinel_path');
check('non-validator home path needs owner decision',
  classify({ category: 'home_path', file: 'app/assets.json', value: homePath, context: '', commitEmail }) === 'local_absolute_path_needs_owner_decision');
check('app.db tracked suspect', isTrackedDbOrEnv('app/app.db'));
check('env tracked suspect', isTrackedDbOrEnv('app/.env.local'));
check('ordinary source not suspect', !isTrackedDbOrEnv('app/server/src/actions.ts'));

const findings = scanText('app/notes.md', [privateKey, ghToken, deviceLiteral, homePath].join('\n'), commitEmail);
check('hard shapes detected', findings.filter((f) => f.classification === 'hard_failure').length === 3);
check('local path detected', findings.some((f) => f.classification === 'local_absolute_path_needs_owner_decision'));
check('findings never carry values', findings.every((f) => !('value' in f) && !('context' in f)));
check('line numbers recorded', findings.every((f) => Number.isInteger(f.line) && f.line >= 1));
check('clean synthetic prose has no findings',
  scanText('app/README.md', 'Synthetic fixture: 3 sets, honest empty state.', commitEmail).length === 0);

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
