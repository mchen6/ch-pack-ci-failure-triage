'use strict';
require('./tmp-dirs');
// passed_jobs: the run's jobs that passed, by name, so an answer can say which
// legs passed. From the scored batch's two runs, their jobs as its criteria
// name them: walter201230/Python 33770867053 (run (3.12) passed) and
// exo-explore/exo 46102567344 (the macos-26 and ubuntu-latest legs passed).
// The names reach the model as the failed jobs' names do: redacted with them,
// cut at 200, an address withheld.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const failedJob = (id, name) => ({id, name, step: 'Run tests', log: runnerLog('Run tests', ['AssertionError [ERR_ASSERTION]: expected 1 to equal 2'])});
const ask = (gh) => triage({repo: 'acme/widgets', runId: '7', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(gh), {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-passed-'))});
const runWith = (jobs, passed) => world({runs: [{id: 7, conclusion: 'failure', at: '2026-11-10T00:07:00Z', jobs, passed}]});

test('walter201230\'s shape: three legs failed, run (3.12) passed, and the answer says so', async () => {
  const out = await ask(runWith([failedJob(71, 'run (3.10)'), failedJob(72, 'run (3.11)'), failedJob(73, 'run (3.13)')], ['run (3.12)']));
  assert.deepStrictEqual(out.failed_jobs.map((j) => j.job), ['run (3.10)', 'run (3.11)', 'run (3.13)']);
  assert.deepStrictEqual([out.passed_jobs.count, out.passed_jobs.names], [1, ['run (3.12)']]);
  const keys = Object.keys(out);
  assert.strictEqual(keys[keys.indexOf('failed_jobs') + 1], 'passed_jobs');
});

test('exo\'s shape: the arm leg failed, the macos-26 and ubuntu-latest legs passed', async () => {
  const out = await ask(runWith([failedJob(71, 'Cluster scenarios (ubuntu-24.04-arm)')], ['Cluster scenarios (macos-26)', 'Cluster scenarios (ubuntu-latest)']));
  assert.deepStrictEqual([out.passed_jobs.count, out.passed_jobs.names], [2, ['Cluster scenarios (macos-26)', 'Cluster scenarios (ubuntu-latest)']]);
});

test('none passed: count 0; over 50: the first 50 named, all counted', async () => {
  const none = await ask(runWith([failedJob(71, 'test')], []));
  assert.deepStrictEqual([none.passed_jobs.count, none.passed_jobs.names], [0, []]);
  const many = await ask(runWith([failedJob(71, 'test')], Array.from({length: 60}, (_, i) => `leg ${i}`)));
  assert.deepStrictEqual([many.passed_jobs.count, many.passed_jobs.names.length, many.passed_jobs.names[49]], [60, 50, 'leg 49']);
});

test('a hostile passed name: a secret redacted, an address withheld, past 200 cut, control characters as a failed name keeps them', async () => {
  const token = `ghp_${'Zx9'.repeat(12)}`;
  const hostile = `\x1b[31mlint\x07 ${token} ${'y'.repeat(300)}`;
  const out = await ask(runWith([failedJob(71, hostile)], [hostile, `deploy as ops@corp.invalid`]));
  const [passedName, addressed] = out.passed_jobs.names;
  assert.ok(!passedName.includes(token), passedName);
  assert.ok([...passedName].length <= 200, passedName);
  assert.strictEqual(passedName, out.failed_jobs[0].job, 'the same text, the same treatment as a failed job\'s name');
  assert.ok(!addressed.includes('ops@corp.invalid'), addressed);
  // (a token across the 200 mark: redacted whole before the cut, never cut first and left half-known)
  const across = `${'y'.repeat(190)} ${token}`;
  const far = await ask(runWith([failedJob(71, 'test')], [across]));
  assert.ok(!far.passed_jobs.names[0].includes('ghp_'), far.passed_jobs.names[0]);
});

test('the answer with passed_jobs matches the declared output schema', async () => {
  const Ajv2020 = require('ajv/dist/2020');
  const validate = new Ajv2020({allowUnionTypes: true, strict: false}).compile(require('../schema.json').triageService.ci_failure_triage.output);
  const out = await ask(runWith([failedJob(71, 'run (3.10)')], ['run (3.12)']));
  assert.ok(validate(out), JSON.stringify(validate.errors));
});

// From /code-review medium on passed_jobs: a passed name that redaction leaves empty is dropped, never a refused answer.
test('a passed name redaction leaves empty is dropped; the answer and its count stand', async () => {
  const gh = runWith([failedJob(71, 'test')], ['GONE', 'lint']);
  const ctx = makeCtx(gh);
  const call = ctx.call;
  ctx.call = async (address, input) => {
    const o = await call(address, input);
    if (/^ch-step-redact\//.test(address)) o.output.lines = o.output.lines.map((l) => (l === 'GONE' ? '' : l));
    return o;
  };
  const out = await triage({repo: 'acme/widgets', runId: '7', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-passed-'))});
  assert.deepStrictEqual([out.passed_jobs.count, out.passed_jobs.names], [2, ['lint']]);
});

// From the review of passed-jobs across its three PRs.
test('a listing that says no passed (an older ch-access-github): no passed_jobs in the answer, which the schema allows', async () => {
  const gh = runWith([failedJob(71, 'test')], ['lint']);
  const ctx = makeCtx(gh);
  const call = ctx.call;
  ctx.call = async (address, input) => {
    const o = await call(address, input);
    if (/githubService\.failedJobs$/.test(address)) delete o.output.passed;
    return o;
  };
  const out = await triage({repo: 'acme/widgets', runId: '7', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-passed-'))});
  assert.ok(!('passed_jobs' in out), JSON.stringify(Object.keys(out)));
  const Ajv2020 = require('ajv/dist/2020');
  const validate = new Ajv2020({allowUnionTypes: true, strict: false}).compile(require('../schema.json').triageService.ci_failure_triage.output);
  assert.ok(validate(out), JSON.stringify(validate.errors));
});

test('a passed name that holds a key block among others never comes back as it was', async () => {
  // (built at run time: no key-shaped literal in the repository)
  const block = `${'-'.repeat(5)}${['BEGIN', 'PRIVATE', 'KEY'].join(' ')}${'-'.repeat(5)} ${'Q'.repeat(40)}`;
  const out = await ask(runWith([failedJob(71, 'test')], [block, 'lint']));
  assert.ok(out.passed_jobs.names.every((n) => !n.includes('Q'.repeat(40))), JSON.stringify(out.passed_jobs.names));
  assert.ok(out.passed_jobs.names.includes('lint'));
});
