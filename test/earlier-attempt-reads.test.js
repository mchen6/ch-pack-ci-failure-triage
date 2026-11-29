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
  // (as in the batch, the picked run is itself at attempt 2, first triaged with no cache: still new)
  const real = await ask(world({runs: [{...picked, attempt: 2}, rerun(5, '2026-11-05T10:00:00Z', [{attempt: 1, passed: [JOB]}]), pass(4, '2026-11-04T10:00:00Z')]}), root());
  assert.deepStrictEqual([real.failed_jobs[0].history.verdict, real.failed_jobs[0].history.notCompared], ['new', 0]);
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
