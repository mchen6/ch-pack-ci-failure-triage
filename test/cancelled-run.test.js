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

// (the review's findings on the first round, each pinned)
const withCall = (runs, wrap) => { const ctx = makeCtx(world({runs})); const call = ctx.call; ctx.call = (a, input) => wrap(a, input, call); return ctx; };
async function goCtx(ctx, input = {}) {
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, ctx, {dataRoot: tmp()});
  assert.ok(validate(output), JSON.stringify(validate.errors));
  return output;
}
const failedRun = (id, m, extra = {}) => ({id, conclusion: 'failure', at: at(m), branch: 'main', jobs: [{id: id * 10 + 1, name: 'test (24)', step: 'Run npm test', log: LOG.replace('##[error]The operation was canceled.', '  Error: boom')}], ...extra});
// (GitHub's own refusals, as its MCP server gives them: the access part reads a rate limit from them)
const refused = (text) => ({isError: true, content: [{type: 'text', text}]});
const TOO_MANY = (what) => `failed to get ${what}: GET https://github.invalid/repos/acme/widgets/actions: 429 Too Many Requests []`;
async function goGithub(runs, answer, input = {}) {
  const gh = world({runs});
  const served = async (tool, args) => { const own = answer(tool, args); return own != null ? own : gh(tool, args); };
  Object.assign(served, gh);
  return goCtx(makeCtx(served), input);
}
const listingOf = (a, input, runId) => /githubService\.failedJobs$/.test(a) && String(input.runId) === runId;

test('no failed run, a push run of the cancelled one\'s workflow and branch succeeding after it: that success is the answer, never the superseded run', async () => {
  const {output} = await go([{id: 905, conclusion: 'success', at: at(90)}, recorded(904, 60, '2026-12-01T19:25:13Z')]);
  assert.strictEqual(output.status, 'no-failed-run', JSON.stringify(output));
  assert.strictEqual(output.lastSuccess.id, '905');
});

test('a pull request\'s cancelled run naming the triaged branch is never in cancelled_since (a fork can name its branch main)', async () => {
  const {output} = await go([recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main', event: 'pull_request'}), failedRun(900, 50)]);
  assert.strictEqual(output.run.id, '900');
  assert.strictEqual(output.cancelled_since, undefined);
});

test('cancelled_since keeps to max_logs: no log read past it -- the job given from the history\'s listing, its line unread -- said as a limit reached, in the summary too', async () => {
  const {output} = await go([recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'}), failedRun(900, 50)], {maxLogs: 1});
  assert.strictEqual(output.run.id, '900');
  assert.strictEqual(output.coverage.logsFetched, 1);
  assert.strictEqual(output.coverage.capHit, true);
  assert.deepStrictEqual(output.cancelled_since, [{run_id: '901', cancelled_jobs: [{job: JOB, ran_seconds: 3613, step: 'Upgrade chain test (offline)', last_line: null}]}]);
  // (the report's summary made from the coverage these reads changed)
  const {output: whole} = await go([recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'}), failedRun(900, 50)], {maxLogs: 2});
  assert.strictEqual(whole.coverage.capHit, false);
  assert.ok(output.summary.includes('a limit was reached, so some logs or job lists were not read'), output.summary);
  assert.ok(!whole.summary.includes('a limit was reached'), whole.summary);
});

test('a rate limit while reading cancelled_since keeps the triage: no more asked, said as a limit reached', async () => {
  const runs = [recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'}), failedRun(900, 50)];
  // (the cancelled job's log refused for a rate limit -- GitHub's 429 as the access part reads it: the triage stands, the job given, its line unread)
  const output = await goGithub(runs, (tool, args) => (tool === 'get_job_logs' && String(args.job_id) === '142882581785' ? refused(TOO_MANY('logs')) : null));
  assert.strictEqual(output.run.id, '900');
  assert.ok(Array.isArray(output.failed_jobs) && output.failed_jobs.length === 1);
  assert.strictEqual(output.coverage.capHit, true);
  assert.deepStrictEqual(output.cancelled_since, [{run_id: '901', cancelled_jobs: [{job: JOB, ran_seconds: 3613, step: 'Upgrade chain test (offline)', last_line: null}]}]);
  // (the history's own listing of the cancelled run read again, never asked twice)
  const asked = [];
  await goGithub(runs, (tool, args) => { if (tool === 'actions_list' && args.method === 'list_workflow_jobs') asked.push(String(args.resource_id)); return null; });
  assert.strictEqual(asked.filter((id) => id === '901').length, 1, asked.join(', '));
});

test('with no failed run, the cancelled run\'s listing refused: the answer is as it was; a cancel stops the call', async () => {
  const runs = [recorded(904, 60, '2026-12-01T19:25:13Z')];
  for (const status of ['429 Too Many Requests', '502 Bad Gateway']) {
    const output = await goGithub(runs, (tool, args) => (tool === 'actions_list' && args.method === 'list_workflow_jobs' && String(args.resource_id) === '904'
      ? refused(`failed to list workflow jobs: GET https://github.invalid/repos/acme/widgets/actions/runs/904/jobs: ${status} []`) : null));
    assert.strictEqual(output.status, 'no-failed-run', JSON.stringify(output));
    // (and said: the coverage and the sentence agree)
    assert.ok(output.summary.includes(status.startsWith('429')
      ? "GitHub answered with a rate limit before a cancelled run's job list was read, so whether a job of it ran a step isn't known."
      : "A cancelled run's job list could not be read, so whether a job of it ran a step isn't known (coverage says which)."), output.summary);
    assert.strictEqual(output.coverage.capHit, status.startsWith('429'));
  }
  const cancel = Object.assign(new Error('cancelled'), {code: 'RUNTIME_CANCELLED'});
  await assert.rejects(goCtx(withCall(runs, (a, input, call) => { if (/githubService\.jobLog$/.test(a)) throw cancel; return call(a, input); })), (e) => e === cancel);
});

test('last_line is the cancelled step\'s own last line before the cancel, however many error lines came before it; a cut log is counted', async () => {
  const tail = '✔ the test it was in when the time ran out (1.0ms)';
  const many = Array.from({length: 60}, (_, i) => `Error: warmup ${i}`);
  const log = LOG.replace(`${LAST}\n`, `${LAST}\n`).split('\n').flatMap((l) => (l.endsWith('##[error]The operation was canceled.')
    ? [...many, tail].map((t) => `2026-12-01T19:25:00.0000000Z ${t}`).concat(l) : [l])).join('\n');
  const {output} = await go([{...recorded(46714454094, 100, '2026-12-01T19:25:13Z'), jobs: [cancelledJob('2026-12-01T19:25:13Z', {log, truncate: true})]}], {runId: '46714454094'});
  assert.strictEqual(output.status, 'run-cancelled', JSON.stringify(output));
  assert.strictEqual(output.cancelled_jobs[0].last_line, tail);
  assert.strictEqual(output.coverage.logsTruncated, 1);
});

// (the review's findings on the second round, each pinned)
test('last_line is cut at the runner\'s own last cancel line, not at a program\'s same words, and taken from the cancelled step, not an earlier failed one', async () => {
  const tail = '✔ the last test it ran (2.0ms)';
  const log = LOG.split('\n').flatMap((l) => (l.endsWith('##[error]The operation was canceled.')
    ? ['System.OperationCanceledException: The operation was canceled.', tail].map((t) => `2026-12-01T19:25:00.0000000Z ${t}`).concat(l) : [l])).join('\n');
  // (and a step before it GitHub concluded failure)
  const steps = STEPS.map((st) => (st.name === 'Pack countinghouse master' ? {...st, conclusion: 'failure'} : st));
  const {output} = await go([{...recorded(46714454094, 100, '2026-12-01T19:25:13Z'), jobs: [cancelledJob('2026-12-01T19:25:13Z', {log, steps})]}], {runId: '46714454094'});
  assert.deepStrictEqual(output.cancelled_jobs, [{...EVIDENCE, last_line: tail}]);
});

test('a refused listing of a later cancelled run is asked once and said once; a frozen refusal of its log is still a line unread', async () => {
  const runs = [recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'}), failedRun(900, 50)];
  const asked = [];
  const output = await goGithub(runs, (tool, args) => {
    if (tool !== 'actions_list' || args.method !== 'list_workflow_jobs' || String(args.resource_id) !== '901') return null;
    asked.push('901');
    return refused('failed to list workflow jobs: GET https://github.invalid/repos/acme/widgets/actions/runs/901/jobs: 502 Bad Gateway []');
  });
  assert.strictEqual(output.run.id, '900');
  assert.deepStrictEqual(asked, ['901']);
  assert.strictEqual(output.coverage.logsUnavailable.filter((u) => u.runId === '901').length, 1, JSON.stringify(output.coverage));
  assert.strictEqual(output.cancelled_since, undefined);
  const frozen = await goCtx(withCall(runs, (a, input, call) => {
    if (/githubService\.jobLog$/.test(a) && String(input.jobId) === '142882581785') throw Object.freeze(Object.assign(new Error('gone'), {code: 'LOG_UNAVAILABLE'}));
    return call(a, input);
  }));
  assert.deepStrictEqual(frozen.cancelled_since, [{run_id: '901', cancelled_jobs: [{job: JOB, ran_seconds: 3613, step: 'Upgrade chain test (offline)', last_line: null}]}]);
});

test('a later cancelled run whose listing is of another attempt (re-run since it was listed) is passed over, as the history passes it', async () => {
  const runs = [recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main', attempt: 1}), failedRun(900, 50)];
  const gh = world({runs});
  const served = async (tool, args) => {
    const answer = await gh(tool, args);
    if (tool !== 'actions_list' || args.method !== 'list_workflow_jobs' || String(args.resource_id) !== '901') return answer;
    const body = JSON.parse(answer.content[0].text);
    body.jobs.jobs = body.jobs.jobs.map((j) => ({...j, run_attempt: 2}));
    return {...answer, content: [{type: 'text', text: JSON.stringify(body)}]};
  };
  Object.assign(served, gh);
  const output = await goCtx(makeCtx(served));
  assert.strictEqual(output.run.id, '900');
  assert.strictEqual(output.cancelled_since, undefined);
});

test('a cancelled job\'s name past 200 characters, its log unavailable, keeps the answer within its schema', async () => {
  const long = `upgrade-chain ${'x'.repeat(240)}`;
  const runs = [recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main', jobs: [cancelledJob('2026-12-01T19:25:13Z', {name: long, log: 'unavailable'})]}), failedRun(900, 50)];
  const {output} = await go(runs);
  assert.strictEqual(output.run.id, '900');
  assert.ok(output.coverage.logsUnavailable.some((u) => u.runId === '901' && u.job.length <= 200), JSON.stringify(output.coverage.logsUnavailable));
  const {output: named} = await go([runs[0]], {runId: '901'});
  assert.strictEqual(named.status, 'run-cancelled');
  assert.ok(named.coverage.logsUnavailable.every((u) => u.job.length <= 200));
});

test('more jobs ran than are shown: the summary says how many, and that the ones shown ran longest; past GitHub\'s 20 listed, at least', async () => {
  const mins = [4, 12, 5, 4, 60, 3];
  const jobs = mins.map((m, i) => cancelledJob(`2026-12-01T${String(18 + Math.floor((25 + m) / 60)).padStart(2, '0')}:${String((25 + m) % 60).padStart(2, '0')}:00Z`, {id: 7000 + i, name: `shard ${i}`}));
  const {output} = await go([{...recorded(46714454094, 100, null), jobs}], {runId: '46714454094'});
  assert.deepStrictEqual(output.cancelled_jobs.map((e) => [e.job, e.ran_seconds]), [['shard 4', 3600], ['shard 1', 720], ['shard 2', 300]]);
  assert.ok(output.summary.startsWith("The run was cancelled, not failed: 6 of its jobs ran a step before they were cancelled; the 3 that ran longest, in cancelled_jobs, ran 60 min, 12 min and 5 min (their names, the steps they were in and their last lines are there). GitHub doesn't say why; a job that reaches its time limit is cancelled this way."), output.summary);
});

test('past the 20 cancelled jobs GitHub\'s listing gives the pack, the count is a lower bound: at least', async () => {
  const jobs = Array.from({length: 22}, (_, i) => cancelledJob('2026-12-01T18:35:00Z', {id: 7100 + i, name: `shard ${i}`}));
  const {output} = await go([{...recorded(46714454094, 100, null), jobs}], {runId: '46714454094'});
  assert.ok(output.summary.startsWith('The run was cancelled, not failed: at least 20 of its jobs ran a step before they were cancelled; of the first 20 GitHub lists, the 3 that ran longest, in cancelled_jobs, ran 10 min, 10 min and 10 min (their names, the steps they were in and their last lines are there).'), output.summary);
});

// (the review's findings on the third round, each pinned)
test('a read made ahead that the runtime refused, the triage going on past it, is no limit reached: cancelled_since is read, and no limit said', async () => {
  const {sha} = require('./github');
  const runs = [recorded(901, 60, '2026-12-01T19:25:13Z', {branch: 'main'}), failedRun(900, 50, {sha: sha(900)}), failedRun(899, 40, {sha: sha(899)})];
  const ctx = makeCtx(world({runs, commits: {[sha(900)]: 'octocat', [sha(899)]: 'octocat'}}));
  const call = ctx.call;
  let refusedRead = 0;
  ctx.call = (a, input) => {
    if (/githubService\.runCommits$/.test(a) && input.commit === sha(900)) { refusedRead++; return Promise.reject(Object.assign(new Error('busy'), {code: 'RUNTIME_BUSY'})); }
    return call(a, input);
  };
  const output = await goCtx(ctx, {ownerHint: true});
  assert.strictEqual(output.run.id, '900');
  assert.strictEqual(refusedRead, 1, 'the read made ahead was refused');
  assert.strictEqual(output.coverage.capHit, false, JSON.stringify(output.coverage));
  assert.ok(!output.summary.includes('a limit was reached'), output.summary);
  assert.strictEqual(output.cancelled_since.length, 1);
});

test('a shown job GitHub gave no times for: no order claimed', async () => {
  const jobs = [12, 4, null, null, 3].map((m, i) => cancelledJob(m == null ? null : `2026-12-01T18:${String(25 + m).padStart(2, '0')}:00Z`, {id: 7200 + i, name: `shard ${i}`}));
  const {output} = await go([{...recorded(46714454094, 100, null), jobs}], {runId: '46714454094'});
  assert.deepStrictEqual(output.cancelled_jobs.map((e) => e.ran_seconds), [720, 240, 180]);
  const untimed = [12, null, null, null].map((m, i) => cancelledJob(m == null ? null : `2026-12-01T18:${String(25 + m).padStart(2, '0')}:00Z`, {id: 7300 + i, name: `shard ${i}`}));
  const {output: some} = await go([{...recorded(46714454094, 100, null), jobs: untimed}], {runId: '46714454094'});
  assert.ok(some.summary.startsWith('The run was cancelled, not failed: 4 of its jobs ran a step before they were cancelled; the 3 in cancelled_jobs ran 12 min, an unknown time and an unknown time (their names,'), some.summary);
});

test('a cancelled job\'s name cut for the answer never splits a character', async () => {
  const long = `${'x'.repeat(198)}\u{1F600}${'y'.repeat(20)}`;
  const {output} = await go([{...recorded(46714454094, 100, null), jobs: [cancelledJob('2026-12-01T18:35:00Z', {name: long, log: 'unavailable'})]}], {runId: '46714454094'});
  const [u] = output.coverage.logsUnavailable;
  assert.ok(u.job.endsWith('\u{1F600}…') && Array.from(u.job).length === 200, JSON.stringify(u.job.slice(-4)));
});

// A cancelled job's log past retention (410) is remembered as the history's
// is: the next call doesn't fetch it again, and still counts it expired. A
// 404 is remembered for a day, as the history's is.
async function twice(runs, input, jobId, clocks = []) {
  const dataRoot = tmp();
  const calls = [];
  for (let call = 0; call < 2; call++) {
    const gh = world({runs});
    const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, makeCtx(gh), {dataRoot, ...(clocks[call] != null ? {now: () => clocks[call]} : {})});
    assert.ok(validate(output), JSON.stringify(validate.errors));
    calls.push({output, dataRoot, fetched: gh.seen.filter((x) => x.tool === 'get_job_logs' && String(x.args.job_id) === String(jobId)).length});
  }
  return calls;
}
const expiredRun = (id, m, log, extra = {}) => recorded(id, m, '2026-12-01T19:25:13Z', {jobs: [cancelledJob('2026-12-01T19:25:13Z', {id: Number(`${id}1`), log})], ...extra});

for (const [what, runs, input, jobId] of [
  ['no failed run in the window', [expiredRun(904, 60, 'expired')], {}, 9041],
  ['the cancelled run named', [expiredRun(904, 60, 'expired-client')], {runId: '904'}, 9041],
  ['cancelled_since', [expiredRun(901, 60, 'expired', {branch: 'main'}),
    {id: 900, conclusion: 'failure', at: at(50), branch: 'main', jobs: [{id: 9001, name: 'test (24)', step: 'Run npm test', log: LOG.replace('##[error]The operation was canceled.', '  Error: boom')}]}], {}, 9011]
]) {
  test(`a cancelled job's 410 log is remembered (${what}): the next call doesn't fetch it, and still counts it expired`, async () => {
    const [first, second] = await twice(runs, input, jobId);
    assert.strictEqual(first.fetched, 1);
    assert.strictEqual(first.output.coverage.logsExpired, 1);
    assert.strictEqual(second.fetched, 0, 'fetched again');
    assert.strictEqual(second.output.coverage.logsExpired, 1, 'still said');
    assert.strictEqual(second.output.coverage.cacheHits - first.output.coverage.cacheHits, 1, 'a cache hit');
  });
}

test('a cancelled job\'s 404 log is remembered for a day, then read again', async () => {
  const t0 = Date.parse('2026-12-01T12:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  const [first, soon] = await twice([expiredRun(904, 60, 'gone')], {}, 9041, [t0, t0 + day - 1]);
  assert.strictEqual(first.fetched, 1);
  assert.strictEqual(soon.fetched, 0, 'within the day');
  assert.strictEqual(soon.output.coverage.logsExpired, 1);
  const [, due] = await twice([expiredRun(904, 60, 'gone-client')], {}, 9041, [t0, t0 + day]);
  assert.strictEqual(due.fetched, 1, 'a day after');
  assert.strictEqual(due.output.coverage.logsExpired, 1);
  // (answered 404 again: when, moved on)
  const seen = JSON.parse(fs.readFileSync(path.join(due.dataRoot, 'acme__widgets', 'fingerprints.json'), 'utf8')).runs['904/9041'];
  assert.strictEqual(seen.seenAt, new Date(t0 + day).toISOString());
});

// (a cache it can't read or write costs a read next time, never the answer)
for (const [what, spoil] of [
  ['a cache file that is not JSON', (file) => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, '{not json'); }],
  ['a cache that can be neither moved aside nor written', (file) => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, '{not json'); fs.chmodSync(path.dirname(file), 0o555); }]
]) {
  // (a folder's mode is no bar on Windows, or to root)
  const bars = !what.includes('neither') || (process.platform !== 'win32' && process.getuid() !== 0);
  test(`a cancelled job's 410 with ${what}: the same answer, no throw`, {skip: !bars && 'a folder mode is no bar here'}, async () => {
    const runs = [expiredRun(904, 60, 'expired')];
    const clean = (await twice(runs, {}, 9041))[0].output;
    const dataRoot = tmp();
    const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
    spoil(file);
    try {
      const gh = world({runs});
      const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(gh), {dataRoot});
      assert.deepStrictEqual(output, clean);
      // (the spoiled file: set aside and started afresh, or, where it can't be, left as it was)
      if (what.includes('neither')) assert.strictEqual(fs.readFileSync(file, 'utf8'), '{not json');
      else assert.strictEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('fingerprints.json.unreadable-')).length, 1);
    } finally {
      fs.chmodSync(path.dirname(file), 0o755);
    }
  });
}

test('a cancelled run\'s answer says the history was rebuilt when its read of the cache set an older one aside', async () => {
  const dataRoot = tmp();
  const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({version: 1, runs: {}}));
  const gh = world({runs: [expiredRun(904, 60, 'expired')]});
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(gh), {dataRoot});
  assert.strictEqual(output.status, 'run-cancelled');
  assert.strictEqual(output.coverage.historyRebuilt, true);
});

test('a cancelled run none of whose jobs ran a step leaves the cache file as it was', async () => {
  const dataRoot = tmp();
  const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({version: 1, runs: {}}));
  const empty = {...recorded(904, 60, null), jobs: [{...cancelledJob(null), id: 9041, startedAt: null, steps: STEPS.map((st) => ({...st, conclusion: 'skipped'}))}]};
  await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(world({runs: [empty]})), {dataRoot});
  assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({version: 1, runs: {}}));
});

test('a cancelled job\'s 410 never replaces what the cache already holds for that job', async () => {
  const dataRoot = tmp();
  const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
  const held = {jobId: 9041, unsigned: true, commit: 'c'.repeat(40), createdAt: '2026-12-01T18:00:00Z'};
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({version: 3, runs: {'904/9041': held}}));
  const gh = world({runs: [expiredRun(904, 60, 'expired')]});
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(gh), {dataRoot});
  assert.strictEqual(output.coverage.logsExpired, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).runs['904/9041'], held);
});
