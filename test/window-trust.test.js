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
  assert.notStrictEqual(output.history.verdict, 'flaky', output.summary);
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

test('every other event, and a run with none, is left out: pull_request_target, workflow_run, dynamic, an unknown name, no event', async () => {
  for (const event of ['pull_request_target', 'workflow_run', 'dynamic', 'issue_comment', null]) {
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
