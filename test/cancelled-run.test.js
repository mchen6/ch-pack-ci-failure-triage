'use strict';
require('./tmp-dirs');
// A run GitHub ends `cancelled` -- by a person, by a later push (cancel-in-progress), or at a job's timeout-minutes,
// which GitHub says alike -- is no failure, and the pack doesn't judge which it was: it gives the evidence (each job
// that ran a step, how long it ran, the step it was cancelled in, its last line before the cancel), in fields marked
// as data, and its own sentence says where. Nothing is signed or cached as a failure.
// The recorded run: ch-local 46714454094, attempt 1 -- its upgrade-chain (windows-latest, 24) job ran 60 min 13 s
// and was cancelled at its timeout-minutes, 60, in step "Upgrade chain test (offline)". Its log here is synthetic,
// in the recorded step layout; the short twin is the same job ended 10 minutes in, as a person's cancel would.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
// (every answer checked against the declared output schema)
const Ajv2020 = require('ajv/dist/2020');
const validate = new Ajv2020({allowUnionTypes: true, strict: false}).compile(require('../schema.json').triageService.ci_failure_triage.output);
async function go(runs, input = {}, dataRoot = tmp()) {
  const ctx = makeCtx(world({runs}));
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, ctx, {dataRoot});
  assert.ok(validate(output), JSON.stringify(validate.errors));
  return {output, dataRoot};
}

const CHECKOUT = 'Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262';
const SETUP_NODE = 'Run actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020';
// (GitHub's steps for the job, as recorded: the cancelled one and the post steps after it)
const STEPS = [['Set up job', 'success'], [CHECKOUT, 'success'], [CHECKOUT, 'success'], [SETUP_NODE, 'success'],
  ['Pack countinghouse master', 'success'], ["Install ch-local's dependencies (as a release build does)", 'success'],
  ["Prime the chain's npm cache (online)", 'success'], ['Upgrade chain test (offline)', 'cancelled'],
  [`Post ${SETUP_NODE}`, 'skipped'], [`Post ${CHECKOUT}`, 'success'], [`Post ${CHECKOUT}`, 'success'], ['Complete job', 'success']]
  .map(([name, conclusion]) => ({name, conclusion}));
const LAST = '✔ default on: a 1.0 home that turned them off keeps off on this tree, and is told nothing (221546.9ms)';
// (the log, in the recorded layout: each command step's header, the cancelled step's last test lines, the cancel)
const LOG = [[CHECKOUT, ['Syncing repository']], [CHECKOUT, ['Syncing repository']], [SETUP_NODE, ['Found in cache']],
  ['Run npm pack ../countinghouse', ['countinghouse-8.0.0.tgz']], ['Run npm ci --omit=dev', ['added 212 packages']],
  ['Run node test/upgrade-chain-prime.js', ['primed 14 tarballs']],
  ['Run node --test test/upgrade-chain.test.js', ['✔ manual refusal leaves the home untouched: another repository ID (89058.9ms)', LAST,
    '##[error]The operation was canceled.']]]
  .flatMap(([header, lines]) => [`##[group]${header}`, `\x1b[36;1m${header.slice(4)}\x1b[0m`, '##[endgroup]', ...lines])
  .concat('Post job cleanup.', 'Cleaning up orphan processes')
  .map((l, i) => `2026-12-01T19:25:${String(i % 60).padStart(2, '0')}.0000000Z ${l}`).join('\n');
const JOB = 'upgrade-chain (windows-latest, 24)';
const PASSED = ['test (ubuntu-latest, 22)', 'test (ubuntu-latest, 24)', 'test (macos-latest, 24)', 'test (windows-latest, 24)'];
const cancelledJob = (completedAt, extra = {}) => ({id: 142882581785, name: JOB, conclusion: 'cancelled', step: 'Upgrade chain test (offline)',
  startedAt: '2026-12-01T18:25:00Z', completedAt, steps: STEPS, log: LOG, ...extra});
const recorded = (id, m, completedAt, extra = {}) => ({id, conclusion: 'cancelled', at: at(m), passed: PASSED, jobs: [cancelledJob(completedAt)], ...extra});

const EVIDENCE = {job: JOB, ran_seconds: 3613, step: 'Run node --test test/upgrade-chain.test.js', last_line: LAST};

for (const [what, completedAt, ranSeconds, said] of [
  ['at its timeout (the recorded run)', '2026-12-01T19:25:13Z', 3613, '60 min 13 s'],
  ['ten minutes in (its short twin)', '2026-12-01T18:35:00Z', 600, '10 min']]) {
  test(`a cancelled run named by run_id, its job cancelled ${what}: the evidence, no verdict, never "did not fail"`, async () => {
    const {output, dataRoot} = await go([recorded(46714454094, 100, completedAt)], {runId: '46714454094'});
    assert.strictEqual(output.status, 'run-cancelled', JSON.stringify(output));
    assert.deepStrictEqual(output.run, {id: '46714454094', conclusion: 'cancelled'});
    assert.deepStrictEqual(output.cancelled_jobs, [{...EVIDENCE, ran_seconds: ranSeconds}]);
    assert.ok(output.summary.startsWith(`The run was cancelled, not failed: 1 job ran ${said} before it was cancelled (its name, the step it was in and its last line are in cancelled_jobs). GitHub doesn't say why; a job that reaches its time limit is cancelled this way.`), output.summary);
    assert.ok(!/did not fail/.test(output.summary), output.summary);
    // (the pack's own sentence quotes none of the job's, the step's or the log's text)
    for (const text of [JOB, 'Upgrade chain', LAST.slice(2, 30)]) assert.ok(!output.summary.includes(text), text);
    // (nothing signed or cached as a failure)
    const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
    assert.ok(!fs.existsSync(file) || !Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).runs).some((k) => k.startsWith('46714454094')), 'cached');
  });
}

test('a cancelled job that never ran a step is no evidence: a run with none such reads as it did before', async () => {
  const unstarted = {...cancelledJob(null), startedAt: null, steps: STEPS.map((st) => ({...st, conclusion: st.name === 'Set up job' ? null : 'skipped'}))};
  const {output} = await go([{...recorded(46714454094, 100, null), jobs: [unstarted]}], {runId: '46714454094'});
  assert.strictEqual(output.status, 'run-not-failed', JSON.stringify(output));
});

test('the latest failed run triaged, a later cancelled run on its branch beside it (cancelled_since); another branch\'s, or one that ran nothing, not', async () => {
  const failed = {id: 900, conclusion: 'failure', at: at(50), branch: 'main', jobs: [{id: 9001, name: 'test (24)', step: 'Run npm test', log: LOG.replace('##[error]The operation was canceled.', '  Error: boom')}]};
  const later = recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'});
  const other = recorded(902, 70, '2026-12-01T19:25:13Z', {branch: 'feature', jobs: [{...cancelledJob('2026-12-01T19:25:13Z'), id: 9021}]});
  const empty = {...recorded(903, 80, null, {branch: 'main'}), jobs: [{...cancelledJob(null), id: 9031, startedAt: null, steps: STEPS.map((st) => ({...st, conclusion: 'skipped'}))}]};
  const {output} = await go([empty, other, later, failed]);
  assert.strictEqual(output.run.id, '900');
  assert.deepStrictEqual(output.cancelled_since, [{run_id: '901', cancelled_jobs: [{...EVIDENCE, job: JOB}]}]);
  assert.ok(/Since this run, 1 later run on its branch was cancelled, its longest job after 60 min 13 s \(in cancelled_since\)\./.test(output.summary), output.summary);
});

test('no failed run in the window: the newest cancelled run a push started gives its evidence', async () => {
  const pr = recorded(905, 90, '2026-12-01T19:25:13Z', {event: 'pull_request', jobs: [{...cancelledJob('2026-12-01T19:25:13Z'), id: 9051}]});
  const push = recorded(904, 60, '2026-12-01T19:25:13Z');
  const {output} = await go([pr, push]);
  assert.strictEqual(output.status, 'run-cancelled', JSON.stringify(output));
  assert.strictEqual(output.run.id, '904');
  assert.deepStrictEqual(output.cancelled_jobs, [EVIDENCE]);
});
