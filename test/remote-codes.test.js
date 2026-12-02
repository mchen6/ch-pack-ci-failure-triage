'use strict';
require('./tmp-dirs');
// What the runtime answers a remote call with, read by its code: the remote's side -- the two codes that say an HTTP
// status (REMOTE_REQUEST_REFUSED, REMOTE_SERVER_FAILED) among them -- marks the log or the listing unavailable, and so
// does a REMOTE_* code this pack doesn't know, from a runtime that adds one later: a triage never fails whole for it.
// A credential refused, or a module's remote configuration at fault, still fails the call, by its code. Each row says
// the code that kept it unread.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const FAIL = runnerLog('Run npm test', ['✖ adds two numbers (1.1ms)', '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 1 !== 2']);
const failed = (id, m) => ({id, conclusion: 'failure', at: at(m), jobs: [{id: id * 10 + 1, name: 'test (24)', step: 'Run npm test', log: FAIL}]});
const Ajv2020 = require('ajv/dist/2020');
const validate = new Ajv2020({allowUnionTypes: true, strict: false}).compile(require('../schema.json').triageService.ci_failure_triage.output);
const coded = (code) => Object.assign(new Error(`refused: ${code}`), {code});
async function refusedAt(where, code) {
  const ctx = makeCtx(world({runs: [failed(9, 50), failed(8, 40)]}));
  const call = ctx.call;
  ctx.call = (a, input) => {
    if (where === 'log' && /githubService\.jobLog$/.test(a) && String(input.jobId) === '81') return Promise.reject(coded(code));
    if (where === 'listing' && /githubService\.failedJobs$/.test(a) && String(input.runId) === '8') return Promise.reject(coded(code));
    return call(a, input);
  };
  return triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
}

for (const code of ['REMOTE_REQUEST_REFUSED', 'REMOTE_SERVER_FAILED', 'REMOTE_SOMETHING_NEW']) {
  test(`${code} refusing a history log or a history listing: that one unavailable, said by its code; the triage answers`, async () => {
    for (const [where, job] of [['log', 'test (24)'], ['listing', '(jobs unavailable)']]) {
      const output = await refusedAt(where, code);
      assert.ok(validate(output), JSON.stringify(validate.errors));
      assert.strictEqual(output.run.id, '9', where);
      assert.deepStrictEqual(output.coverage.logsUnavailable, [{runId: '8', job, code}], where);
    }
  });
}

test('a credential refused, or a module\'s remote configuration at fault, still fails the call by its code', async () => {
  // (and the access module's own REMOTE_FAILED on a log, as before: known, read where it is)
  for (const code of ['REMOTE_AUTH_FAILED', 'REMOTE_CREDENTIAL_MISSING', 'REMOTE_FAILED']) {
    await assert.rejects(refusedAt('log', code), (e) => e.code === code, code);
  }
});

test('two rows of one run keep their own codes, each by its job', async () => {
  const two = {id: 8, conclusion: 'failure', at: at(40), jobs: [{id: 81, name: 'a', step: 'Run npm test', log: FAIL}, {id: 82, name: 'b', step: 'Run npm test', log: FAIL}]};
  const target = {id: 9, conclusion: 'failure', at: at(50), jobs: [{id: 91, name: 'a', step: 'Run npm test', log: FAIL}, {id: 92, name: 'b', step: 'Run npm test', log: FAIL}]};
  const ctx = makeCtx(world({runs: [target, two]}));
  const call = ctx.call;
  ctx.call = (a, input) => {
    if (/githubService\.jobLog$/.test(a) && String(input.jobId) === '81') return Promise.reject(coded('REMOTE_TIMEOUT'));
    if (/githubService\.jobLog$/.test(a) && String(input.jobId) === '82') return Promise.reject(coded('REMOTE_SOMETHING_NEW'));
    return call(a, input);
  };
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
  assert.ok(validate(output), JSON.stringify(validate.errors));
  const byJob = Object.fromEntries(output.coverage.logsUnavailable.map((u) => [u.job, u.code]));
  assert.deepStrictEqual(byJob, {a: 'REMOTE_TIMEOUT', b: 'REMOTE_SOMETHING_NEW'});
  // (a report that gives the rows back in another order: each still by its own job)
  const ctx2 = makeCtx(world({runs: [target, two]}));
  const call2 = ctx2.call;
  ctx2.call = async (a, input) => {
    if (/githubService\.jobLog$/.test(a) && String(input.jobId) === '81') throw coded('REMOTE_TIMEOUT');
    if (/githubService\.jobLog$/.test(a) && String(input.jobId) === '82') throw coded('REMOTE_SOMETHING_NEW');
    const r = await call2(a, input);
    if (/reportService\.assemble$/.test(a) && r != null && r.output != null && r.output.coverage != null) r.output.coverage.logsUnavailable = r.output.coverage.logsUnavailable.slice().reverse();
    return r;
  };
  const reordered = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx2, {dataRoot: tmp()});
  assert.deepStrictEqual(Object.fromEntries(reordered.coverage.logsUnavailable.map((u) => [u.job, u.code])), {a: 'REMOTE_TIMEOUT', b: 'REMOTE_SOMETHING_NEW'});
});

// (a cancelled run's evidence: its job's log, or its listing, refused by a code)
const STEPS = [{name: 'Set up job', conclusion: 'success'}, {name: 'Run npm test', conclusion: 'cancelled'}];
const cancelledRun = (id, m) => ({id, conclusion: 'cancelled', at: at(m), branch: 'main',
  jobs: [{id: id * 10 + 1, name: 'slow', conclusion: 'cancelled', step: 'Run npm test', startedAt: '2026-11-10T00:00:00Z', completedAt: '2026-11-10T01:00:00Z', steps: STEPS, log: FAIL}]});
test('a later cancelled run\'s log refused by a REMOTE_* code: its evidence without its line, the row by its code; the answer within its schema', async () => {
  const ctx = makeCtx(world({runs: [cancelledRun(10, 60), {...failed(9, 50), branch: 'main'}]}));
  const call = ctx.call;
  ctx.call = (a, input) => (/githubService\.jobLog$/.test(a) && String(input.jobId) === '101' ? Promise.reject(coded('REMOTE_SOMETHING_NEW')) : call(a, input));
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
  assert.ok(validate(output), JSON.stringify(validate.errors));
  assert.strictEqual(output.cancelled_since[0].cancelled_jobs[0].last_line, null);
  assert.deepStrictEqual(output.coverage.logsUnavailable.filter((u) => u.runId === '10'), [{runId: '10', job: 'slow', code: 'REMOTE_SOMETHING_NEW'}]);
});

test('no failed run, the cancelled run\'s listing refused by a REMOTE_* code: the row by its code, within the no-failed-run schema', async () => {
  const ctx = makeCtx(world({runs: [cancelledRun(10, 60)]}));
  const call = ctx.call;
  ctx.call = (a, input) => (/githubService\.failedJobs$/.test(a) && String(input.runId) === '10' ? Promise.reject(coded('REMOTE_SERVER_FAILED')) : call(a, input));
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
  assert.ok(validate(output), JSON.stringify(validate.errors));
  assert.strictEqual(output.status, 'no-failed-run');
  assert.deepStrictEqual(output.coverage.logsUnavailable, [{runId: '10', job: '(jobs unavailable)', code: 'REMOTE_SERVER_FAILED'}]);
});
