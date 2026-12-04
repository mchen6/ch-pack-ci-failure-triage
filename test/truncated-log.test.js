'use strict';
require('./tmp-dirs');
// A job log GitHub's MCP server cut to its tail: the failing step's header is
// above the cut, so ch-step-log-clean puts the step's lines under "(top)" and
// ch-step-error-patterns names that its failing step. One failure, read whole
// in one run and cut in another, is still one failure.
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
const stamp = (i) => `2026-11-10T07:30:${String(i % 60).padStart(2, '0')}.0000000Z `;

// GitHub's steps for the job: a step given its own `name:`, whose log header
// is its script's first line, as GitHub's runner writes it.
const STEPS = [
  {name: 'Set up job', conclusion: 'success'},
  {name: 'Run actions/checkout@v4', conclusion: 'success'},
  {name: 'Run functional tests', conclusion: 'failure'},
  {name: 'Post Run actions/checkout@v4', conclusion: 'success'},
  {name: 'Complete job', conclusion: 'success'}
];
const PASSING = 60;
// The step's own output: passing lines, then the failure (its numbers differ
// from run to run, as a duration does), then the exit line.
const stepBody = (n) => [
  ...Array.from({length: PASSING}, (_, i) => `ok ${i + 1} - case ${i + 1}`),
  `not ok ${PASSING + 1} - adds two numbers (${n}.1ms)`,
  `  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: ${n} !== ${n + 1}`,
  '      at TestContext.<anonymous> (/home/runner/work/w/w/test/add.test.js:7:10)',
  '##[error]Process completed with exit code 1.'
];
// (each header holds its command echoed in cyan, as the runner writes it;
// checkout prints an error line of its own, which a cut takes away)
const CYAN = '\u001b[36;1m';
const fullLog = (n) => ['##[group]Run actions/checkout@v4', '##[endgroup]', 'Syncing repository', 'Error: a retried fetch', '##[group]Run set +e', `${CYAN}set +e\u001b[0m`, `${CYAN}npm run functional\u001b[0m`, '##[endgroup]', ...stepBody(n)];
// (GitHub's MCP server's tail: the last `keep` lines, original_length the whole log's)
const served = (lines, keep) => {
  const tail = lines.slice(-keep);
  return {log: tail.map((l, i) => stamp(i) + l).join('\n'), truncate: lines.length - tail.length};
};
// How much of the log GitHub's MCP server gives back: all of it; a tail cut
// inside the failing step (its header lost); a tail cut inside checkout's
// output, the failing step's header kept but checkout's lost, so the log's
// steps no longer line up with the jobs API's.
const CUTS = {whole: (lines) => lines.length, 'inside the step': () => PASSING / 2, 'above the step': (lines) => lines.length - 2};
const job = (id, n, cut) => {
  const lines = fullLog(n);
  return {id, name: 'functional (24)', step: 'Run functional tests', steps: STEPS, ...served(lines, CUTS[cut](lines))};
};
const run = (id, conclusion, m, extra = {}) => ({id, conclusion, at: at(m), ...extra});

async function go(github) {
  const ctx = makeCtx(github);
  return triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
}

for (const cut of ['inside the step', 'above the step']) {
  for (const latestCut of [false, true]) {
    test(`one failure read whole and cut ${cut} (${latestCut ? 'the latest' : 'the one before'} cut): one signature, a repeat`, async () => {
      const gh = world({runs: [
        run(3, 'failure', 3, {jobs: [job(30, 3, latestCut ? cut : 'whole')]}),
        run(2, 'failure', 2, {jobs: [job(20, 2, latestCut ? 'whole' : cut)]}),
        run(1, 'success', 1)
      ]});
      const output = await go(gh);
      assert.strictEqual(output.coverage.logsTruncated, 1, 'one log was cut');
      assert.strictEqual(output.coverage.logsFetched, 2);
      assert.ok(output.history != null, 'the run has a history');
      assert.strictEqual(output.history.count, 2, 'both runs are the one failure');
      assert.strictEqual(output.history.verdict, 'recurring');
      // (the triaged job's own log cut: its verdict is kept, and said to be read from a cut log)
      const job0 = output.failed_jobs[0].history;
      assert.strictEqual(job0.verdict, 'recurring');
      if (latestCut) assert.strictEqual(job0.caveat, 'log_truncated');
      else assert.ok(!('caveat' in job0), 'no caveat when its own log was read whole');
    });
  }
}

test('a failure whose log was cut, seen nowhere else: new, with the caveat', async () => {
  const gh = world({runs: [run(3, 'failure', 3, {jobs: [job(30, 3, 'inside the step')]}), run(2, 'success', 2)]});
  const output = await go(gh);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'new');
  assert.strictEqual(output.failed_jobs[0].history.caveat, 'log_truncated');
});

test('two failures of one step, one read whole and one cut: two signatures', async () => {
  const other = (id, cut) => {
    const lines = fullLog(2).map((l) => l.replace('AssertionError [ERR_ASSERTION]: Expected values to be strictly equal', 'TypeError: Cannot read properties of undefined'));
    return {id, name: 'functional (24)', step: 'Run functional tests', steps: STEPS, ...served(lines, CUTS[cut](lines))};
  };
  const gh = world({runs: [run(3, 'failure', 3, {jobs: [job(30, 3, 'whole')]}), run(2, 'failure', 2, {jobs: [other(20, 'inside the step')]}), run(1, 'success', 1)]});
  const output = await go(gh);
  assert.strictEqual(output.history.count, 1);
  assert.strictEqual(output.history.verdict, 'new');
});

// (the Known limit: every error line of the step is above the cut, only
// passing lines and the exit line below it)
test("a log cut below every error line of its failing step: signed, kept, with the caveat; not the whole log's signature", async () => {
  // (an error, then the rest of the step's output, then its exit line)
  const late = (n) => [...fullLog(n).slice(0, -stepBody(n).length), `Error: connect ECONNREFUSED 127.0.0.1:${5400 + n}`, '    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1607:16)',
    ...Array.from({length: PASSING}, (_, i) => `step ${i + 1} of the teardown done`), '##[error]Process completed with exit code 1.'];
  const cutLate = (id, n, cut) => {
    const lines = late(n);
    return {id, name: 'functional (24)', step: 'Run functional tests', steps: STEPS, ...served(lines, cut ? PASSING / 2 : lines.length)};
  };
  const gh = world({runs: [run(3, 'failure', 3, {jobs: [cutLate(30, 3, true)]}), run(2, 'failure', 2, {jobs: [cutLate(20, 2, false)]}), run(1, 'success', 1)]});
  const output = await go(gh);
  assert.strictEqual(output.coverage.logsTruncated, 1);
  assert.ok(output.history != null && /^[0-9a-f]{64}$/.test(output.history.signature), 'the cut log is signed');
  assert.ok(!output.errors.some((e) => /ECONNREFUSED/.test(e)), 'nothing above the cut is read');
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'new', 'the whole log signs over the error lines, the cut one without them');
  assert.strictEqual(h.caveat, 'log_truncated');
});

// (a later step that failed too: error-patterns, unable to line a cut log
// up with GitHub's steps, names the step of the last exit line, the later
// one; that step is not GitHub's failed step, so it is never signed under
// GitHub's name for it)
test("a cut log whose failing step error-patterns finds is not GitHub's failed one: signed under the log's name, never GitHub's", async () => {
  const steps = [...STEPS.slice(0, 3), {name: 'Upload report', conclusion: 'failure'}, ...STEPS.slice(3)];
  const lines = [...fullLog(3), '##[group]Run upload-report', `${CYAN}upload-report\u001b[0m`, '##[endgroup]', 'Error: no files found', '##[error]Process completed with exit code 1.'];
  const gh = world({runs: [run(3, 'failure', 3, {jobs: [{id: 30, name: 'functional (24)', step: 'Run functional tests', steps, ...served(lines, PASSING / 2)}]}), run(2, 'success', 2)]});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  const signed = [];
  ctx.call = async (address, input) => {
    if (/signatureService\.sign$/.test(address) && input.lines.length > 0) signed.push(input);
    return call.call(ctx, address, input);
  };
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
  assert.strictEqual(output.coverage.logsTruncated, 1);
  assert.strictEqual(signed.length, 1);
  assert.strictEqual(signed[0].failingStep, 'Run upload-report');
  assert.ok(signed[0].lines.some((l) => l.step === 'Run upload-report' && /no files found/.test(l.text)));
});

// (the tail ends with checkout's post step and the job's end: log-clean
// opens a post step at its "Post job cleanup." line and names it so, which
// isLogCommandStep leaves out, as the jobs API's "Post …" steps are left out:
// the two lists count the same steps)
test("a cut log ending in a post step and the job's end: the failing step is signed under GitHub's name, with its own lines", async () => {
  const tailed = (n) => [...fullLog(n), 'Post job cleanup.', '[command]/usr/bin/git version', 'git version 2.47.1', 'Cleaning up orphan processes'];
  for (const cut of [false, true]) {
    const lines = tailed(3);
    const gh = world({runs: [run(3, 'failure', 3, {jobs: [{id: 30, name: 'functional (24)', step: 'Run functional tests', steps: STEPS, ...served(lines, cut ? PASSING / 2 : lines.length)}]}), run(2, 'success', 2)]});
    const ctx = makeCtx(gh);
    const call = ctx.call;
    const signed = [];
    ctx.call = async (address, input) => {
      if (/signatureService\.sign$/.test(address) && input.lines.length > 0) signed.push(input);
      return call.call(ctx, address, input);
    };
    const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp()});
    assert.strictEqual(output.coverage.logsTruncated, cut ? 1 : 0);
    assert.strictEqual(signed.length, 1);
    assert.strictEqual(signed[0].failingStep, 'Run functional tests', cut ? 'cut' : 'whole');
    assert.ok(signed[0].lines.length > 0 && signed[0].lines.every((l) => l.step === 'Run functional tests'));
    assert.ok(signed[0].lines.some((l) => /AssertionError/.test(l.text)), "the step's own error lines");
    assert.ok(!signed[0].lines.some((l) => /orphan|git version/.test(l.text)), "no post step's line");
  }
});

// What moves for a log read whole: a step with no `name:` of its own is
// "Run <command>" in its log and in the jobs API alike, so its signature is
// the one it was; a step given its own `name:` signs under that name now.
test("a log read whole: an unnamed step signs as before, a named one under GitHub's name", async () => {
  const {makeCtx: ctxOf} = require('./fake-ctx');
  const ctx = ctxOf(world({runs: []}));
  const sign = async (input) => (await ctx.call('ch-step-failure-signature/signatureService.sign', input)).output.signature;
  const steps = [{name: 'Run actions/checkout@v4', lines: []}, {name: 'Run npm test', lines: ['ok 1', 'Error: boom', '##[error]Process completed with exit code 1.']}];
  const extracted = {failingStep: 'Run npm test', failingStepSource: {step: 1}, truncated: false,
    lines: [{step: 'Run npm test', index: 1, text: 'Error: boom', kind: 'error', source: {step: 1}}, {step: 'Run npm test', index: 2, text: '##[error]Process completed with exit code 1.', kind: 'exit', source: {step: 1}}]};
  const {forSign} = require('../lib/chain');
  const before = await sign({failingStep: 'Run npm test', truncated: false, lines: extracted.lines.map(({source, ...l}) => l)});
  const unnamed = [{name: 'Set up job', conclusion: 'success'}, {name: 'Run actions/checkout@v4', conclusion: 'success'}, {name: 'Run npm test', conclusion: 'failure'}, {name: 'Complete job', conclusion: 'success'}];
  assert.strictEqual(await sign(forSign(extracted, steps, unnamed)), before);
  const named = unnamed.map((c) => (c.name === 'Run npm test' ? {...c, name: 'Unit tests'} : c));
  const signed = forSign(extracted, steps, named);
  assert.strictEqual(signed.failingStep, 'Unit tests');
  assert.notStrictEqual(await sign(signed), before);
  // (GitHub names no failed step, or it failed in Set up job: the log's name, as before)
  for (const none of [unnamed.map((c) => ({...c, conclusion: 'success'})), [{name: 'Set up job', conclusion: 'failure'}]]) {
    assert.strictEqual(await sign(forSign(extracted, steps, none)), before);
  }
});
