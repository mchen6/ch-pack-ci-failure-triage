'use strict';
require('./tmp-dirs');
// A re-run success in the window: GitHub lists a run's latest attempt only, so
// the attempt before it -- which may have failed the triaged job the same way
// -- is read from the listing filtered "all" (one listing of the window's
// max_logs pool), and its record kept. From the scored batch's
// squidfunk/mkdocs-material 42374562054: the one other run in its window
// that it could not compare, 39057409638, was re-run to attempt 2 (passed),
// and at attempt 1 "Build documentation" passed too: new. The twin, whose
// attempt 1 failed that job, stays unknown.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const JOB = 'Build documentation';
const STEP = 'Deploy to GitHub Pages';
const picked = {id: 9, conclusion: 'failure', at: '2026-11-07T12:54:54Z', jobs: [{id: 91, name: JOB, step: STEP,
  log: runnerLog(STEP, ['Error: Multiple artifacts named "github-pages" were unexpectedly found for this workflow run. Artifact count is 2.'])}]};
const pass = (id, at, extra = {}) => ({id, conclusion: 'success', at, ...extra});
const rerun = (id, at, earlier) => pass(id, at, {attempt: 2, passed: [JOB], earlier});
const allListings = (gh) => gh.seen.filter((s) => s.tool === 'actions_list' && s.args.workflow_jobs_filter != null);
const ask = (gh, dataRoot, maxLogs = 20) => triage({repo: 'acme/widgets', runId: '9', window: 50, maxLogs, ownerHint: false}, makeCtx(gh), {dataRoot});
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-earlier-'));

test('mkdocs-material\'s shape: the re-run success\'s attempt 1 passed the job, so the picked run\'s failure is new', async () => {
  const gh = world({runs: [picked, rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z'), pass(3, '2026-11-03T10:00:00Z')]});
  const out = await ask(gh, root());
  assert.deepStrictEqual([out.failed_jobs[0].history.verdict, out.failed_jobs[0].history.notCompared], ['new', 0]);
  assert.deepStrictEqual(allListings(gh).map((s) => [s.args.resource_id, s.args.workflow_jobs_filter.filter]), [['5', 'all']]);
});

// The triaged run's own attempt before, on a cold cache: read (one listing of the pool, and the log of a job of a triaged
// name failed there, one of the logs bound), so the answer stands on evidence -- new with earlierAttempt when it failed the same way, new
// when it failed another way or not at all, unknown when it can't be read. 42374562054 itself: attempt 2, whose attempt 1
// failed the same job with other lines ("No artifacts named ... were found").
const SAME = ['Error: Multiple artifacts named "github-pages" were unexpectedly found for this workflow run. Artifact count is 2.'];
const OTHER = ['Error: No artifacts named "github-pages" were found for this workflow run.'];
const pickedAt2 = (earlier, extra = {}) => ({...picked, attempt: 2, earlier, ...extra});
const failedAt1 = (lines) => [{attempt: 1, jobs: [{id: 81, name: JOB, step: STEP, log: runnerLog(STEP, lines)}]}];
const others = [rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')];
const h = (out) => out.failed_jobs[0].history;

test('the picked run at attempt 2, as 42374562054 was: attempt 1 failed the job another way, so new, on evidence', async () => {
  const gh = world({runs: [pickedAt2(failedAt1(OTHER)), ...others]});
  const out = await ask(gh, root());
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['new', 0]);
  assert.deepStrictEqual(allListings(gh).map((s) => s.args.resource_id).sort(), ['5', '9']);
  assert.ok(gh.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81), 'attempt 1\'s log read');
});

test('attempt 1 failed the job the same way: new, with earlierAttempt (the verdict counts runs); attempt 1 passed it: new', async () => {
  const same = await ask(world({runs: [pickedAt2(failedAt1(SAME)), ...others]}), root());
  assert.deepStrictEqual([h(same).verdict, h(same).earlierAttempt], ['new', true]);
  const passed = await ask(world({runs: [pickedAt2([{attempt: 1, passed: [JOB]}]), ...others]}), root());
  assert.deepStrictEqual([h(passed).verdict, h(passed).notCompared], ['new', 0]);
});

test('attempt 1 can\'t be read -- no job shown there, its listing unavailable, or no log left in the bound: unknown, never new', async () => {
  const none = await ask(world({runs: [pickedAt2([]), ...others]}), root());
  assert.deepStrictEqual([h(none).verdict, h(none).why], ['unknown', 'earlier_attempt_not_compared']);
  const down = await ask(world({runs: [pickedAt2(failedAt1(OTHER), {earlierUnavailable: true}), ...others]}), root());
  assert.deepStrictEqual([h(down).verdict, h(down).why], ['unknown', 'earlier_attempt_not_compared']);
  const bound = await ask(world({runs: [pickedAt2(failedAt1(OTHER)), ...others]}), root(), 1);
  assert.deepStrictEqual([h(bound).verdict, h(bound).why, bound.coverage.capHit], ['unknown', 'history_not_compared', true]);
  // (the bound alone, with no other run uncompared beside it: attempt 1's log not read is this run's earlier attempt
  // not compared; a second call with room reads it -- the Fable review of the earlier-attempt reads, 2)
  const dataRoot = root();
  const alone = () => [pickedAt2(failedAt1(OTHER)), pass(4, '2026-11-04T10:00:00Z')];
  const g1 = world({runs: alone()});
  const first = await ask(g1, dataRoot, 1);
  assert.deepStrictEqual([h(first).verdict, h(first).why, first.coverage.capHit], ['unknown', 'earlier_attempt_not_compared', true]);
  assert.ok(!g1.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81), 'attempt 1\'s log not read in the bound');
  const g2 = world({runs: alone()});
  const second = await ask(g2, dataRoot);
  assert.ok(g2.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81), 'read with room');
  assert.deepStrictEqual([h(second).verdict, h(second).notCompared], ['new', 0]);
});

test('what attempt 1 showed is kept: the next call lists and reads nothing of it again, and answers the same', async () => {
  const runs = [pickedAt2(failedAt1(SAME)), ...others];
  const dataRoot = root();
  await ask(world({runs}), dataRoot);
  const gh = world({runs});
  const again = await ask(gh, dataRoot);
  assert.deepStrictEqual([h(again).verdict, h(again).earlierAttempt, allListings(gh).length], ['new', true, 0]);
  assert.ok(!gh.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81));
});

test('the twin: attempt 1 failed the job (its log not read), so it stays unknown, and so does a listing that shows no job at attempt 1', async () => {
  const failedThere = [{attempt: 1, jobs: [{id: 51, name: JOB, step: STEP, log: runnerLog(STEP, ['Error: No artifacts named "github-pages" were found'])}]}];
  const twin = await ask(world({runs: [picked, rerun(5, '2026-11-05T10:00:00Z', failedThere), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([twin.failed_jobs[0].history.verdict, twin.failed_jobs[0].history.why], ['unknown', 'history_not_compared']);
  const empty = await ask(world({runs: [picked, rerun(5, '2026-11-05T10:00:00Z', []), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([empty.failed_jobs[0].history.verdict, empty.failed_jobs[0].history.notCompared], ['unknown', 1]);
});

test('the record is kept: the next call reads no listing of that attempt again, and still says new', async () => {
  const runs = [picked, rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')];
  const dataRoot = root();
  await ask(world({runs}), dataRoot);
  const gh = world({runs});
  const again = await ask(gh, dataRoot);
  assert.deepStrictEqual([again.failed_jobs[0].history.verdict, allListings(gh).length], ['new', 0]);
});

test('within the listings pool: max_logs 2 reads two re-run successes\' attempts, the third stays uncompared, and capHit says a bound stopped it', async () => {
  const earlier = [{attempt: 1, passed: [JOB]}];
  const gh = world({runs: [picked, rerun(5, '2026-11-05T10:00:00Z', earlier), rerun(4, '2026-11-04T10:00:00Z', earlier), rerun(3, '2026-11-03T10:00:00Z', earlier)]});
  const out = await ask(gh, root(), 2);
  assert.strictEqual(allListings(gh).length, 2);
  assert.deepStrictEqual([out.failed_jobs[0].history.verdict, out.failed_jobs[0].history.notCompared, out.coverage.capHit], ['unknown', 1, true]);
});

// From /code-review medium on the attempt reads.
test('an attempt read GitHub\'s side does not answer is reported as a listing is, and bounded with them', async () => {
  const out = await ask(world({runs: [picked, rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}], ), pass(4, '2026-11-04T10:00:00Z')].map((r) => (r.id === 5 ? {...r, earlierUnavailable: true} : r))}), root());
  assert.deepStrictEqual(out.coverage.logsUnavailable, [{runId: '5', job: '(jobs unavailable)', code: 'REMOTE_FAILED'}]);
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['unknown', 1]);
});

test('a record of an attempt that failed nothing keeps its attempt beside an older failure the cache knew, so it is not read again', async () => {
  const dataRoot = root();
  const failedBefore = {id: 5, conclusion: 'failure', attempt: 1, at: '2026-11-05T10:00:00Z', jobs: [{id: 51, name: JOB, step: STEP, log: runnerLog(STEP, OTHER)}]};
  await ask(world({runs: [picked, failedBefore, pass(4, '2026-11-04T10:00:00Z')]}), dataRoot);
  // (then attempt 2 passed it, and a full re-run, attempt 3, passed too)
  const later = {...rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, jobs: failedBefore.jobs}, {attempt: 2, passed: [JOB]}]), attempt: 3};
  const first = await ask(world({runs: [picked, later, pass(4, '2026-11-04T10:00:00Z')]}), dataRoot);
  assert.strictEqual(h(first).verdict, 'new');
  const gh = world({runs: [picked, later, pass(4, '2026-11-04T10:00:00Z')]});
  const again = await ask(gh, dataRoot);
  assert.deepStrictEqual([h(again).verdict, allListings(gh).length], ['new', 0]);
});

// The Reviewer and C's #52 rework (cache.js unseenBefore, `gap`): each case answers the same on a second identical call,
// and an attempt before the one read stays unvouched (a read of attempt 2 is no view of attempt 1): unknown.
test('each case, twice: same way new+earlierAttempt; another way new; passed new; unreadable unknown; a re-run at attempt 3 unknown', async () => {
  const twice = async (runs, want, what) => {
    const dataRoot = root();
    for (let call = 1; call <= 2; call++) {
      const out = h(await ask(world({runs}), dataRoot));
      assert.deepStrictEqual([out.verdict, out.earlierAttempt], want, `${what}, call ${call}: ${JSON.stringify(out)}`);
    }
  };
  await twice([pickedAt2(failedAt1(SAME)), ...others], ['new', true], 'the same way');
  await twice([pickedAt2(failedAt1(OTHER)), ...others], ['new', undefined], 'another way');
  await twice([pickedAt2([{attempt: 1, passed: [JOB]}]), ...others], ['new', undefined], 'passed');
  await twice([pickedAt2([]), ...others], ['unknown', undefined], 'unreadable');
  // (triaged at attempt 3: attempt 2 read, attempt 1 never seen)
  const at3 = {...picked, attempt: 3, earlier: [{attempt: 1, jobs: failedAt1(OTHER)[0].jobs}, {attempt: 2, passed: [JOB]}]};
  await twice([at3, ...others], ['unknown', undefined], 'attempt 3');
});

// From /code-review medium on the earlier-attempt reads.
// (a stale listing -- the cache has the run at a later attempt than GitHub lists now -- reads no attempt before, so
// the older list is never remembered over the newer record; it is not compared, as #52 says it)
test('a stale listing reads no attempt before and is not compared: the newer record kept', async () => {
  const dataRoot = root();
  const at1 = failedAt1(OTHER);
  const at3 = {...picked, attempt: 3, earlier: [...at1, {attempt: 2, jobs: [{id: 82, name: JOB, step: STEP, log: runnerLog(STEP, OTHER)}]}]};
  await ask(world({runs: [at3, ...others]}), dataRoot);
  const gh = world({runs: [pickedAt2(at1), ...others]});
  const stale = await ask(gh, dataRoot);
  assert.ok(!allListings(gh).some((s) => s.args.resource_id === '9'), 'no attempt of run 9 read');
  assert.deepStrictEqual([h(stale).verdict, h(stale).why], ['unknown', 'earlier_attempt_not_compared']);
});

// (a re-run whose attempt before the cache lists, from a call that triaged another run, but whose job of the triaged
// name was never read: that log is read, within max_logs, so the answer stands on evidence, not unknown at every call)
test('the attempt before listed in the cache with its job\'s log never read: the log is read, and the answer is on evidence', async () => {
  const dataRoot = root();
  const other = {id: 10, conclusion: 'failure', at: '2026-11-08T12:00:00Z', jobs: [{id: 101, name: 'lint', step: 'Lint', log: runnerLog('Lint', ['Error: lint failed'])}]};
  const nine = {id: 9, conclusion: 'failure', at: '2026-11-07T12:54:54Z', attempt: 1, jobs: [{id: 81, name: JOB, step: STEP, log: runnerLog(STEP, SAME)}]};
  await triage({repo: 'acme/widgets', runId: '10', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(world({runs: [other, nine, ...others]})), {dataRoot});
  const gh = world({runs: [other, pickedAt2(failedAt1(SAME)), ...others]});
  const out = await ask(gh, dataRoot);
  assert.ok(gh.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81), 'attempt 1\'s log read');
  assert.deepStrictEqual([h(out).verdict, h(out).earlierAttempt], ['new', true]);
});

// (a listing whose jobs show another attempt than listRuns said -- a re-run begun between the two calls -- reads no
// attempt before from listRuns' number -- the Fable review, 3; the triaged run so re-run answers rerun-in-progress,
// nothing judged, as the attempt race's rule has it)
test('listRuns says attempt 2, the jobs listing shows attempt 3: no attempt read, rerun-in-progress', async () => {
  const at3 = {...picked, attempt: 3, earlier: [...failedAt1(SAME), {attempt: 2, jobs: [{id: 82, name: JOB, step: STEP, log: runnerLog(STEP, SAME)}]}]};
  const gh = world({runs: [at3, ...others]});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  ctx.call = async (address, input) => {
    const o = await call(address, input);
    if (/githubService\.listRuns$/.test(address)) for (const r of o.output.runs) if (r.runId === '9') r.attempt = 2;
    return o;
  };
  const out = await triage({repo: 'acme/widgets', runId: '9', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: root()});
  assert.ok(!allListings(gh).some((s) => s.args.resource_id === '9'), 'no attempt of run 9 read');
  assert.deepStrictEqual([out.status, out.run], ['rerun-in-progress', {id: '9', attempt: 3}]);
});

// (an attempt before whose jobs can't tell it -- two jobs of the triaged name at attempt 1, one re-run at 2 --
// ch-access-github's ATTEMPT_NOT_SAID: not read, not compared, and the triage still answers -- the Fable review, 5)
test('the attempt before can\'t be told from its jobs (ATTEMPT_NOT_SAID): not compared, the triage answers', async () => {
  const at3 = {...picked, attempt: 3, earlier: [{attempt: 1, jobs: [{id: 81, name: JOB, step: STEP, log: runnerLog(STEP, SAME)}], passed: [JOB]},
    {attempt: 2, jobs: [{id: 82, name: JOB, step: STEP, log: runnerLog(STEP, SAME)}]}]};
  const out = await ask(world({runs: [at3, pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([h(out).verdict, h(out).why], ['unknown', 'earlier_attempt_not_compared']);
});

// (a cached earlier attempt's job signed under another algorithm is read again too, never unread at every call --
// the Fable review, 4)
test('the attempt before cached, its job signed under another algorithm: read again', async () => {
  const dataRoot = root();
  const runs = () => [pickedAt2(failedAt1(SAME)), pass(4, '2026-11-04T10:00:00Z')];
  await ask(world({runs: runs()}), dataRoot);
  const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(c.runs['9/81'] != null, 'premise: attempt 1\'s job cached');
  c.runs['9/81'].algorithm = 'an-older-algorithm';
  fs.writeFileSync(file, JSON.stringify(c));
  const gh = world({runs: runs()});
  const again = await ask(gh, dataRoot);
  assert.ok(gh.seen.some((s) => s.tool === 'get_job_logs' && s.args.job_id === 81), 'read again');
  assert.deepStrictEqual([h(again).verdict, h(again).earlierAttempt], ['new', true]);
});

// Another failed run at attempt 2 or later whose attempt before the cache never saw: GitHub lists its latest attempt
// only, so an earlier attempt that failed this job the same way is not known. It is not compared for the job, as the
// triaged run's own gap is read: never "new" on it. At attempt 1, compared as before.
// (a run that failed Lint at its latest attempt; given its attempts before, as GitHub's listing filtered "all" shows
// them: every job at every attempt -- the triaged job passed at the latest, Lint passed before it)
const lint = (id, attempt, earlier) => ({id, conclusion: 'failure', at: '2026-11-06T10:00:00Z', ...(attempt != null ? {attempt} : {}),
  ...(earlier != null ? {earlier: earlier.map((e) => ({...e, passed: [...(e.passed || []), 'Lint']})), passed: [JOB]} : {}),
  jobs: [{id: id * 10 + 1, name: 'Lint', step: 'Run lint', log: runnerLog('Run lint', ['Error: lint failed'])}]});
test('another failed run at attempt 2 whose attempt 1 can\'t be read: not compared for the job, so unknown, never new', async () => {
  let out = await ask(world({runs: [picked, lint(6, 2), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([h(out).verdict, h(out).why, h(out).notCompared], ['unknown', 'history_not_compared', 1]);
  // (at attempt 1: nothing before it, compared as before)
  out = await ask(world({runs: [picked, lint(6, 1), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['new', 0]);
});

test('another failed run at attempt 2: its attempt 1 read (one listing of the pool); passed the job there: compared, new -- and the record kept, the next call lists it no more', async () => {
  const dataRoot = root();
  const gh = world({runs: [picked, lint(6, 2, [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')]});
  let out = await ask(gh, dataRoot);
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['new', 0]);
  assert.deepStrictEqual(allListings(gh).map((s) => [s.args.resource_id, s.args.workflow_jobs_filter.filter]), [['6', 'all']]);
  const again = world({runs: [picked, lint(6, 2, [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')]});
  out = await ask(again, dataRoot);
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['new', 0]);
  assert.deepStrictEqual(allListings(again), [], 'not listed again');
});

test('another failed run at attempt 2 whose attempt 1 failed the job (its log not read): not compared, unknown', async () => {
  const out = await ask(world({runs: [picked, lint(6, 2, failedAt1(SAME)), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([h(out).verdict, h(out).why, h(out).notCompared], ['unknown', 'history_not_compared', 1]);
});

test('another failed run at attempt 2 that failed the job another way there, its attempt 1 not readable: not compared', async () => {
  const other = {id: 6, conclusion: 'failure', at: '2026-11-06T10:00:00Z', attempt: 2, jobs: [{id: 61, name: JOB, step: STEP, log: runnerLog(STEP, OTHER)}]};
  const out = await ask(world({runs: [picked, other, pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([h(out).verdict, h(out).why], ['unknown', 'history_not_compared']);
});

test('another failed run at attempt 3, its attempts before never seen: not compared, and no listing spent on it (one attempt\'s read can\'t say them all)', async () => {
  const gh = world({runs: [picked, lint(6, 3, [{attempt: 1, passed: [JOB]}, {attempt: 2, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')]});
  const out = await ask(gh, root());
  assert.deepStrictEqual([h(out).verdict, h(out).why, h(out).notCompared], ['unknown', 'history_not_compared', 1]);
  assert.deepStrictEqual(allListings(gh), [], 'no attempt read');
});

// An attempt read that can't vouch for the run is never spent: it would be spent again on every call, one listing
// filtered "all" each, for a record that still reads as an attempt unseen.
const listedRun = (gh, id) => allListings(gh).filter((s) => s.args.resource_id === id).length;
test('a re-run success at attempt 3, its attempts before never seen: not compared, and no listing spent on it, call after call', async () => {
  const dataRoot = root();
  const at3 = () => ({...rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}, {attempt: 2, passed: [JOB]}]), attempt: 3});
  for (let call = 1; call <= 2; call++) {
    const gh = world({runs: [picked, at3(), pass(4, '2026-11-04T10:00:00Z')]});
    const out = await ask(gh, dataRoot);
    assert.deepStrictEqual([h(out).verdict, h(out).why, h(out).notCompared], ['unknown', 'history_not_compared', 1], `call ${call}`);
    assert.strictEqual(listedRun(gh, '5'), 0, `call ${call}: no attempt of run 5 read`);
  }
});

test('the triaged run at attempt 2 with no signed job, its attempt 1 showing no job: read at most once, never on every call', async () => {
  const dataRoot = root();
  const unsigned = () => ({...picked, attempt: 2, earlier: [], jobs: [{...picked.jobs[0], log: 'expired'}]});
  let listings = 0;
  for (let call = 1; call <= 3; call++) {
    const gh = world({runs: [unsigned(), pass(4, '2026-11-04T10:00:00Z')]});
    const out = await ask(gh, dataRoot);
    assert.strictEqual(h(out).verdict, 'unknown', `call ${call}`);
    listings += listedRun(gh, '9');
  }
  assert.ok(listings <= 1, `attempt 1 of run 9 listed ${listings} times in three calls`);
});

test('a re-run success at attempt 2 whose record before carried the gap mark: attempt 1 read once clears it, the next call lists nothing', async () => {
  const dataRoot = root();
  // (first listed failed at attempt 2 with no failed job: a no-jobs record, its attempt 1 unseen)
  const noJobs = {id: 5, conclusion: 'failure', attempt: 2, at: '2026-11-05T10:00:00Z', jobs: []};
  await ask(world({runs: [picked, noJobs, pass(4, '2026-11-04T10:00:00Z')]}), dataRoot);
  const runs = () => [picked, rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')];
  const first = world({runs: runs()});
  assert.strictEqual(h(await ask(first, dataRoot)).verdict, 'new');
  assert.strictEqual(listedRun(first, '5'), 1, 'premise: attempt 1 read once');
  const gh = world({runs: runs()});
  const again = await ask(gh, dataRoot);
  assert.deepStrictEqual([h(again).verdict, listedRun(gh, '5')], ['new', 0]);
});
