'use strict';
require('./tmp-dirs');
// A triaged run that was re-run (attempt 2 or later): the pack never compares
// what its own attempt before failed, and one that failed the same way makes
// the failure recurring, not new. So a would-be "new" for it is "unknown"
// (history_not_compared), in the words the answer already has; a recurring
// or flaky verdict, or an "unknown" for another reason, stands. From the review of the attempt reads:
// squidfunk/mkdocs-material 42374562054 (attempt 2; attempt 1 failed the same
// job, its lines another way).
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
const picked = (extra = {}) => ({id: 9, conclusion: 'failure', at: '2026-11-07T12:54:54Z', jobs: [{id: 91, name: JOB, step: STEP,
  log: runnerLog(STEP, ['Error: Multiple artifacts named "github-pages" were unexpectedly found for this workflow run. Artifact count is 2.'])}], ...extra});
const pass = (id, at, extra = {}) => ({id, conclusion: 'success', at, ...extra});
const ask = (runs) => triage({repo: 'acme/widgets', runId: '9', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(world({runs})),
  {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-rerun-'))});
const h = (out) => out.failed_jobs[0].history;

test('a re-run triaged run, its attempt before unknown, is never new: unknown, and the summary says its history could not be compared', async () => {
  const out = await ask([picked({attempt: 2}), pass(4, '2026-11-04T10:00:00Z'), pass(3, '2026-11-03T10:00:00Z')]);
  assert.deepStrictEqual([h(out).verdict, h(out).why, h(out).notCompared], ['unknown', 'history_not_compared', 0]);
  assert.match(out.summary, /whether it is new could not be told: its history could not be compared/);
});

test('a triaged run at attempt 1, or with no attempt known, is new as before', async () => {
  for (const extra of [{attempt: 1}, {}]) {
    const out = await ask([picked(extra), pass(4, '2026-11-04T10:00:00Z')]);
    assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['new', 0], JSON.stringify(extra));
  }
});

test('a re-run beside an uncompared other run: unknown, and the summary\'s count of other runs stays true', async () => {
  // (another run re-run to a pass, its attempt before unread: one other run not compared)
  const out = await ask([picked({attempt: 2}), pass(5, '2026-11-05T10:00:00Z', {attempt: 2}), pass(4, '2026-11-04T10:00:00Z')]);
  assert.deepStrictEqual([h(out).verdict, h(out).notCompared], ['unknown', 1]);
  assert.match(out.summary, /whether it is new could not be told: 1 other run in the last 3 runs could not be compared/);
});

test('a recurring verdict for a re-run triaged run stands', async () => {
  const again = {id: 6, conclusion: 'failure', at: '2026-11-06T10:00:00Z', jobs: [{...picked().jobs[0], id: 61}]};
  const out = await ask([picked({attempt: 2}), again, pass(4, '2026-11-04T10:00:00Z')]);
  assert.deepStrictEqual([h(out).verdict, h(out).count], ['recurring', 2]);
});

// From /code-review medium on 0.7.8: only a plain "new" changes. What was already "unknown" for another reason keeps it.
const LINES = ['Error: Multiple artifacts named "github-pages" were unexpectedly found for this workflow run. Artifact count is 2.'];
const askIn = (runs, dataRoot, runId = '9') => triage({repo: 'acme/widgets', runId, window: 50, maxLogs: 20, ownerHint: false}, makeCtx(world({runs})), {dataRoot});
test('a re-run whose failure the call already knows under another job name keeps that reason and its summary', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-rerun-'));
  const other = {id: 6, conclusion: 'failure', at: '2026-11-06T10:00:00Z', jobs: [{id: 61, name: 'Build docs (renamed)', step: STEP, log: runnerLog(STEP, LINES)}]};
  await askIn([other, pass(4, '2026-11-04T10:00:00Z')], dataRoot, '6');
  const out = await askIn([picked({attempt: 2}), other, pass(4, '2026-11-04T10:00:00Z')], dataRoot);
  assert.deepStrictEqual([h(out).verdict, h(out).why], ['unknown', 'seen_under_another_job_name']);
  assert.match(out.summary, /a job of another name failed the same way in 1 of them, so it may be a repeat/);
});

test('a flaky verdict for a re-run triaged run stands', async () => {
  // (the same commit passed)
  const out = await ask([picked({attempt: 2, sha: 'a'.repeat(40)}), pass(8, '2026-11-08T10:00:00Z', {sha: 'a'.repeat(40)}), pass(4, '2026-11-04T10:00:00Z')]);
  assert.strictEqual(h(out).verdict, 'flaky');
});

test('the accepted cost: a re-run is unknown even when an earlier call triaged its attempt before (this code never compares it)', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-rerun-'));
  await askIn([picked({attempt: 1}), pass(4, '2026-11-04T10:00:00Z')], dataRoot);
  const otherWay = {...picked({attempt: 2}), jobs: [{id: 95, name: JOB, step: STEP, log: runnerLog(STEP, ['Error: No artifacts named "github-pages" were found'])}]};
  const out = await askIn([otherWay, pass(4, '2026-11-04T10:00:00Z')], dataRoot);
  assert.deepStrictEqual([h(out).verdict, h(out).why], ['unknown', 'history_not_compared']);
});
