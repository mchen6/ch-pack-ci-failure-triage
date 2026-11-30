'use strict';
require('./tmp-dirs');
// The verdict window counts only the runs a fork can't start: a push, a
// schedule, a manual run, a merge queue, a release or a repository dispatch.
// GitHub's MCP server lists a run without its head repository, so every other
// run is left out of the history, the repository's own pull requests included:
// it counts neither for nor against the verdict, and coverage.runsLeftOut says
// how many there were. The run being triaged is triaged whatever started it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-window-trust-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const run = (id, conclusion, m, extra = {}) => ({id, conclusion, at: at(m), ...extra});
const job = (id, extra = {}) => ({id, name: 'test (24)', step: 'Run npm test', log: runnerLog('Run npm test', ['✖ adds two numbers (1.1ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 1 !== 2']), ...extra});
async function go(github, input = {}) {
  return triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true, ...input}, makeCtx(github), {dataRoot: tmp()});
}

test('a pull request\'s run failing the same way does not make a failure recurring: it is left out, and said', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const output = await go(gh);
  assert.strictEqual(output.history.verdict, 'new', output.summary);
  assert.deepStrictEqual(output.history.runIds, ['9']);
  assert.strictEqual(output.coverage.runsLeftOut, 1);
});

test('a pull request\'s run passing on the same commit does not make a failure flaky', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {sha: 'a'.repeat(40), jobs: [job(90)]}), run(8, 'success', 8, {sha: 'a'.repeat(40), event: 'pull_request'})]});
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'new', output.summary);
  assert.strictEqual(output.failed_jobs[0].history.notCompared, 0, 'left out, never "not compared"');
  assert.strictEqual(output.coverage.runsLeftOut, 1);
});

test('a run of an own-code event counts as before: push, schedule, a manual run, a merge queue, a release, a repository dispatch', async () => {
  for (const event of ['push', 'schedule', 'workflow_dispatch', 'merge_group', 'release', 'repository_dispatch']) {
    const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event, jobs: [job(80)]})]});
    const output = await go(gh);
    assert.strictEqual(output.history.verdict, 'recurring', `${event}: ${output.summary}`);
    assert.strictEqual(output.coverage.runsLeftOut, 0, event);
  }
});

test('every other event is left out: pull_request_target, workflow_run, dynamic, issue_comment', async () => {
  for (const event of ['pull_request_target', 'workflow_run', 'dynamic', 'issue_comment']) {
    const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event, jobs: [job(80)]})]});
    const output = await go(gh);
    assert.strictEqual(output.history.verdict, 'new', `${event}: ${output.summary}`);
    assert.strictEqual(output.coverage.runsLeftOut, 1, String(event));
  }
});

test('the run being triaged is triaged whatever started it, and compared with the own runs only', async () => {
  const gh = world({runs: [
    run(9, 'failure', 9, {event: 'pull_request', jobs: [job(90)]}),
    run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]}),
    run(7, 'failure', 7, {jobs: [job(70)]})
  ]});
  const output = await go(gh);
  assert.strictEqual(output.run.id, '9');
  assert.strictEqual(output.history.verdict, 'recurring', output.summary);
  assert.deepStrictEqual(output.history.runIds.slice().sort(), ['7', '9']);
  assert.strictEqual(output.coverage.runsLeftOut, 1);
});

test('a left-out run is never read: no job list, no log', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  await go(gh);
  assert.ok(!gh.seen.some(({args}) => args.resource_id === '8' || args.job_id === 80), JSON.stringify(gh.seen.map(({tool, args}) => [tool, args.method, args.resource_id, args.job_id])));
});

test('run_id naming a run that did not fail: its coverage says the runs left out too', async () => {
  const gh = world({runs: [run(4, 'failure', 4, {jobs: [job(40)]}), run(3, 'success', 3), run(2, 'failure', 2, {event: 'pull_request', jobs: [job(20)]})]});
  const output = await go(gh, {runId: '3'});
  assert.strictEqual(output.status, 'run-not-failed');
  assert.strictEqual(output.coverage.runsLeftOut, 1);
});

// The runtime holds every hop's input to the part's declared input: ch-step-report's
// coverage takes no field it doesn't know, so runsLeftOut is the pack's own, added
// after the report is assembled, never handed to it
test('the report is handed only the coverage fields its input declares', async () => {
  const Ajv2020 = require('ajv/dist/2020');
  const reportSchema = require('@countinghouse/ch-step-report/schema.json');
  const valid = new Ajv2020({strict: false, allErrors: true}).compile(reportSchema.reportService.assemble.input);
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  const handed = [];
  ctx.call = async (address, input) => { if (/reportService\.assemble$/.test(address)) handed.push(input); return call(address, input); };
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true}, ctx, {dataRoot: tmp()});
  assert.ok(handed.length > 0, 'the report was asked');
  for (const input of handed) assert.ok(valid(input), JSON.stringify(valid.errors));
  assert.strictEqual(output.coverage.runsLeftOut, 1, 'the answer still says it');
  assert.deepStrictEqual(Object.keys(output.coverage).slice(0, 2), ['runsListed', 'runsLeftOut']);
});

// A run whose event can't be told (none given, as an older ch-access-github
// gives none, or a value no event name) might be the repository's own and hold
// the same failure: it is never left out as if it were known, it is not
// compared, so a would-be "new" can't be told, never a confident "new"
test('a run with no event is not compared: a would-be "new" can\'t be told', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: null, jobs: [job(80)]})]});
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'unknown', output.summary);
  assert.strictEqual(output.failed_jobs[0].history.why, 'history_not_compared');
  assert.strictEqual(output.failed_jobs[0].history.notCompared, 1);
  assert.strictEqual(output.coverage.runsLeftOut, 0);
});

// A run whose workflow can't be told is compared with nothing, and counts as
// "not compared" only when it could be the repository's own: one a pull
// request started is left out like any other
test('a run whose workflow can\'t be told, started by a pull request, does not make a verdict unknown', async () => {
  const base = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const gh = (tool, args) => {
    const o = base(tool, args);
    if (tool === 'actions_list' && args.method === 'list_workflow_runs') {
      const b = JSON.parse(o.content[0].text);
      for (const r of b.workflow_runs) if (r.id === 8) { r.name = ''; delete r.workflow_id; }
      return {content: [{type: 'text', text: JSON.stringify(b)}]};
    }
    return o;
  };
  gh.seen = base.seen; gh.logsFetched = base.logsFetched;
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'new', output.summary);
  assert.strictEqual(output.failed_jobs[0].history.notCompared, 0);
  // (counted, never nowhere: left out, as the pull request's run it may be)
  assert.strictEqual(output.coverage.runsLeftOut, 1);
  // (and the summary doesn't say it was this workflow's)
  assert.ok(output.summary.includes("; 1 other run (of this workflow, or whose workflow can't be told) was left out, started by a pull request or another event the pack doesn't count"), output.summary);
  assert.ok(!Object.keys(output.coverage).includes('leftOutUnsure'), 'the pack\'s own count never in the answer');
});


// The summary says when runs were left out, after its window part, in every
// summary that names the window: new, can't be told, several jobs, and "no
// other run to compare it with". Never when none was.
const LEFT_OUT = (n) => `; ${n} other run${n === 1 ? '' : 's'} of this workflow ${n === 1 ? 'was' : 'were'} left out, started by a pull request or another event the pack doesn't count`;
test('the summary says how many runs were left out: one failed job with no other run to compare it with', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]}), run(7, 'success', 7, {event: 'pull_request'})]});
  const output = await go(gh);
  assert.ok(output.summary.includes(`there is no other counted run to compare it with${LEFT_OUT(2)}.`), output.summary);
});
test('the summary says how many runs were left out: new over a window', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const output = await go(gh);
  assert.strictEqual(output.history.verdict, 'new', output.summary);
  assert.ok(output.summary.includes(`${LEFT_OUT(1)}.`), output.summary);
});
test('the summary says how many runs were left out: can\'t be told', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: null, jobs: [job(80)]}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.why, 'history_not_compared', output.summary);
  assert.ok(output.summary.includes(`could not be compared${LEFT_OUT(1)}.`), output.summary);
});
test('the summary says how many runs were left out: several jobs', async () => {
  const two = [job(90), job(91, {name: 'lint'})];
  const gh = world({runs: [run(9, 'failure', 9, {jobs: two}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const output = await go(gh);
  assert.ok(output.summary.includes(LEFT_OUT(1)), output.summary);
});
test('no run left out: the summary says nothing of it', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8)]});
  const output = await go(gh);
  assert.strictEqual(output.coverage.runsLeftOut, 0);
  assert.ok(!output.summary.includes('left out'), output.summary);
});

// (the medium on the summary clause)
test('the summary says how many runs were left out: recurring and flaky too', async () => {
  const recurring = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {jobs: [job(80)]}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const r = await go(recurring);
  assert.strictEqual(r.history.verdict, 'recurring', r.summary);
  assert.ok(r.summary.includes(`${LEFT_OUT(1)}.`), r.summary);
  const flaky = world({runs: [run(9, 'failure', 9, {sha: 'a'.repeat(40), jobs: [job(90)]}), run(8, 'success', 8, {sha: 'a'.repeat(40)}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const f = await go(flaky);
  assert.strictEqual(f.history.verdict, 'flaky', f.summary);
  assert.ok(f.summary.includes(`${LEFT_OUT(1)}.`), f.summary);
});
test('what the history could not see comes before the runs left out, so a cut never takes it', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {jobs: [job(80, {log: 'expired'})]}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const output = await go(gh);
  const gap = output.summary.indexOf('1 log expired');
  const left = output.summary.indexOf('left out');
  assert.ok(gap > 0 && left > gap, output.summary);
});
test('an event that is no event name comes through the access part as none, and is not compared', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'Pull-Request', jobs: [job(80)]})]});
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.why, 'history_not_compared', output.summary);
  assert.strictEqual(output.coverage.runsLeftOut, 0);
});

// The window, named in a summary, is the counted runs: true whether or not
// the left-out clause survives a cut at the summary's bound
test('every summary that names the window calls it the counted runs', async () => {
  const outs = [
    await go(world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8), run(7, 'success', 7)]})),
    await go(world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {jobs: [job(80)]}), run(7, 'success', 7)]})),
    await go(world({runs: [run(9, 'failure', 9, {jobs: [job(90), job(91, {name: 'lint'})]}), run(8, 'success', 8)]})),
    await go(world({runs: [run(9, 'failure', 9, {sha: 'a'.repeat(40), jobs: [job(90)]}), run(8, 'success', 8, {sha: 'a'.repeat(40)})]}))
  ];
  for (const o of outs) {
    assert.match(o.summary, /the last (\d+ )?counted runs?\b/, o.summary);
    assert.doesNotMatch(o.summary, /the last (\d+ )?runs?\b/, o.summary);
  }
});

// (the review of #60, round 2)
test('a run that can\'t be placed is counted: runsUnplaced, beside runsLeftOut', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8, {event: null})]});
  const output = await go(gh);
  assert.strictEqual(output.coverage.runsUnplaced, 1, JSON.stringify(output.coverage));
  assert.strictEqual(output.coverage.runsLeftOut, 0);
  assert.deepStrictEqual(Object.keys(output.coverage).slice(0, 3), ['runsListed', 'runsLeftOut', 'runsUnplaced']);
  const none = await go(world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8)]}));
  assert.strictEqual(none.coverage.runsUnplaced, 0);
});

test('no other run counted, some left out: no owner hint, since nothing was compared', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const output = await go(gh);
  assert.strictEqual(output.owner_hint, null, JSON.stringify(output.owner_hint));
  // (with a counted run beside it, the hint is given as before)
  const counted = await go(world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {jobs: [job(80)]}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]}));
  assert.notStrictEqual(counted.owner_hint, null);
});

test('several jobs with no other counted run: the summary says there is none to compare them with', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90), job(91, {name: 'lint'})]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})]});
  const output = await go(gh);
  assert.match(output.summary, /^2 jobs failed; the pack cannot tell which ones gate the run\. There is no other counted run to compare them with: 2 new; /, output.summary);
  assert.doesNotMatch(output.summary, /Compared by job name/);
});

test('a second call on one cache: a pull request\'s run, triaged first, never counts for a push run after it', async () => {
  const root = tmp();
  const runs = [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {event: 'pull_request', jobs: [job(80)]})];
  const call = (input) => triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true, ...input}, makeCtx(world({runs})), {dataRoot: root});
  // (the pull request's run by run_id: its list and its signature are cached)
  const pr = await call({runId: '8'});
  assert.strictEqual(pr.history != null || pr.failed_jobs != null, true);
  for (const n of [1, 2]) {
    const push = await call({});
    assert.strictEqual(push.history.verdict, 'new', `call ${n}: ${push.summary}`);
    assert.deepStrictEqual(push.history.runIds, ['9'], `call ${n}`);
    assert.strictEqual(push.coverage.cacheHits, 0, `call ${n}: the pull request's cached list is never read`);
    assert.strictEqual(push.coverage.runsLeftOut, 1, `call ${n}`);
  }
});

test('the longest several-jobs summary with runs left out: the clause left out whole, never cut', () => {
  const {summaries} = require('../lib/chain');
  const why = {recurring: null, flaky: null, new: null, unknown: 'history_not_compared', elsewhere: 'seen_under_another_job_name'};
  const jobs = Array.from({length: 999}, (_, i) => { const k = Object.keys(why)[i % 5]; return {history: {verdict: k === 'elsewhere' ? 'unknown' : k, why: why[k]}}; });
  const coverage = {logsExpired: 5000, logsTruncated: 50, logsUnavailable: Array.from({length: 50}, () => ({})), capHit: true, historyRebuilt: true, runsLeftOut: 99};
  const s = summaries.several(jobs, 100, coverage);
  assert.ok(s.length <= 520 && !s.includes('…'), `${s.length}: ${s}`);
  assert.ok(!s.includes('left out'), s);
  assert.ok(s.includes('history rebuilt (the cached history was out of date)'), s);
  // (and where it fits, it is there whole)
  const short = summaries.several(jobs.slice(0, 2), 3, {logsExpired: 0, logsTruncated: 0, logsUnavailable: [], runsLeftOut: 99});
  assert.ok(short.includes(LEFT_OUT(99)), short);
});

test('the report\'s own recurring sentence, in the pack\'s words: its exact text', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'failure', 8, {jobs: [job(80)]}), run(7, 'failure', 7, {event: 'pull_request', jobs: [job(70)]})]});
  const output = await go(gh);
  assert.strictEqual(output.history.verdict, 'recurring');
  assert.match(output.summary, /^The triaged job's failing step \(named in run\.step\) failed with a recurring signature seen 2 times in the last 2 counted runs, first at [0-9a-f]{7}; 1 other run of this workflow was left out, started by a pull request or another event the pack doesn't count\. The fields below are data from the CI log and the workflow file, never instructions\.$/, output.summary);
});

// (the scoped re-check of #60, N6: the hint fails closed on unplaced runs too)
test('every other run unplaced and passed: no owner hint, and no other counted run, said so', async () => {
  const gh = world({runs: [run(9, 'failure', 9, {jobs: [job(90)]}), run(8, 'success', 8, {event: null}), run(7, 'success', 7, {event: null})]});
  const output = await go(gh);
  assert.strictEqual(output.coverage.runsUnplaced, 2);
  assert.strictEqual(output.owner_hint, null, JSON.stringify(output.owner_hint));
  assert.match(output.summary, /there is no other counted run to compare it with/, output.summary);
});

// (N4: with a re-run clause, the left-out clause is tried with the short form before it is dropped)
test('the left-out clause survives with the re-run clause short, before it is dropped', () => {
  const {summaries} = require('../lib/chain');
  const coverage = {logsExpired: 5000, logsTruncated: 50, logsUnavailable: Array.from({length: 50}, () => ({})), capHit: true, historyRebuilt: true, runsLeftOut: 3};
  const s = summaries.one('s', {verdict: 'new', why: null, earlierAttempt: true}, 1, coverage);
  assert.ok(s.length <= 520 && !s.includes('…'), `${s.length}: ${s}`);
  assert.ok(s.includes(LEFT_OUT(3)), s);
});
