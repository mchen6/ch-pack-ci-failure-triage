'use strict';
require('./tmp-dirs');
// Logs, and the owner hint's commits, are read a few at a time (at most four
// GitHub calls at once): only the calls are started ahead, and each answer is
// taken where a one-at-a-time triage would have made its call, so the answer,
// the calls made and the cache are those of one at a time. A call is never
// started once a stop is known; one under way when a rate limit answers
// finishes, its answer dropped: then only the receipt's count may differ, by
// at most three.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-reads-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const sha = (n) => `${String(n).padStart(2, '0')}${'c0ffee'.repeat(6)}ab`.slice(0, 40);
const FAIL = (n) => runnerLog('Run npm test', [`✖ adds two numbers (${n}.1ms)`, `  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: ${n} !== ${n + 1}`, '      at TestContext.<anonymous> (/home/runner/work/w/w/test/a.test.js:3:10)']);
const NAMES = ['test (20)', 'test (22)', 'test (24)', 'lint'];
// runs 30 (the triaged one) down to 19, each failed in the same four jobs, the
// lines varying; a success at the end. `logs` may set a job's log by id.
const runs = (logs = {}) => [...Array.from({length: 12}, (_, i) => {
  const id = 30 - i;
  const jobs = NAMES.map((name, n) => ({id: id * 10 + n, name, step: 'Run npm test', log: logs[id * 10 + n] || FAIL((i + n) % 3)}));
  return {id, conclusion: 'failure', at: at(100 - i), sha: sha(i), jobs};
}), {id: 18, conclusion: 'success', at: at(80)}];

// the world, its log and commit reads answered after a delay, counted while
// in flight; answer(tool, args) may replace an answer
function slow(gh, {answer = () => null, ms = 10} = {}) {
  const now = {get_job_logs: 0, list_commits: 0};
  const served = async (tool, args) => {
    if (tool in now) {
      now[tool] += 1;
      served.max[tool] = Math.max(served.max[tool], now[tool]);
      served.started.push([tool, String(args.job_id || args.sha || '')]);
      await new Promise((resolve) => setTimeout(resolve, ms));
      now[tool] -= 1;
      const own = answer(tool, args);
      if (own != null) { gh.seen.push({tool, args}); return own; }
    }
    return gh(tool, args);
  };
  served.max = {get_job_logs: 0, list_commits: 0};
  served.started = [];
  served.seen = gh.seen;
  return served;
}

async function go(github, input, {listAtOnce} = {}) {
  const ctx = makeCtx(github);
  const dataRoot = tmp();
  // (one key for every run, so two caches can be compared byte for byte)
  fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true, ...input}, ctx, {dataRoot, ...(listAtOnce == null ? {} : {listAtOnce})});
  return {output, dataRoot};
}
const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir, {recursive: true}).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
const callsOf = (seen) => seen.map((s) => JSON.stringify([s.tool, s.args])).sort();
const gone = (text) => ({isError: true, content: [{type: 'text', text}]});

// (one failed job a run, recurring on six commits: the owner hint reads them)
const oneJob = () => [...Array.from({length: 8}, (_, i) => ({id: 30 - i, conclusion: 'failure', at: at(100 - i), sha: sha(i),
  jobs: [{id: (30 - i) * 10, name: 'test (24)', step: 'Run npm test', log: FAIL(1)}]})), {id: 18, conclusion: 'success', at: at(80)}];

test('logs and the owner hint\'s commits are read at most four at once', async () => {
  const gh = slow(world({runs: runs()}));
  await go(gh, {});
  assert.strictEqual(gh.max.get_job_logs, 4);
  const hinted = slow(world({runs: oneJob()}));
  const {output} = await go(hinted, {});
  assert.ok(output.owner_hint != null, 'a hint was made');
  assert.ok(hinted.max.list_commits > 1 && hinted.max.list_commits <= 4, JSON.stringify(hinted.max));
  // (one job name: one queue, whose every turn is the last one's; its history still read a few at a time)
  assert.strictEqual(hinted.max.get_job_logs, 4, JSON.stringify(hinted.max));
  for (const w of [runs, oneJob]) {
    const one = slow(world({runs: w()}));
    await go(one, {}, {listAtOnce: 1});
    assert.ok(one.max.get_job_logs <= 1 && one.max.list_commits <= 1, JSON.stringify(one.max));
  }
});

test('the owner hint read a few at a time gives one at a time\'s answer, calls and cache', async () => {
  const one = slow(world({runs: oneJob()}));
  const few = slow(world({runs: oneJob()}));
  const a = await go(one, {}, {listAtOnce: 1});
  const b = await go(few, {});
  assert.deepStrictEqual(b.output, a.output);
  assert.deepStrictEqual(callsOf(few.seen), callsOf(one.seen));
  assert.deepStrictEqual(filesOf(b.dataRoot), filesOf(a.dataRoot));
});

test('a few at a time gives what one at a time gives: the same answer, calls and cache, the budget, expired and unavailable logs included', async () => {
  const worlds = [
    [{}, 20],
    [{}, 7],
    [{}, 2],
    [{301: 'expired', 290: 'unavailable', 282: 'expired', 263: 'unavailable'}, 20],
    [{291: 'unavailable', 292: 'unavailable', 293: 'unavailable', 280: 'expired'}, 6],
    [{302: 'unavailable', 303: 'expired'}, 4]
  ];
  for (const [logs, maxLogs] of worlds) {
    const one = slow(world({runs: runs(logs)}));
    const few = slow(world({runs: runs(logs)}));
    const a = await go(one, {maxLogs}, {listAtOnce: 1});
    const b = await go(few, {maxLogs});
    const label = JSON.stringify({logs, maxLogs});
    assert.deepStrictEqual(b.output, a.output, label);
    assert.deepStrictEqual(callsOf(few.seen), callsOf(one.seen), label);
    assert.deepStrictEqual(filesOf(b.dataRoot), filesOf(a.dataRoot), label);
  }
});

test('a rate limit mid-batch: the answer and cache are one at a time\'s; at most three more calls, none started after it is known', async () => {
  const strip = (o) => ({...o, summary: o.summary.replace(/ Receipt: .*$/, '')});
  for (const limitedJob of ['301', '290', '271', '250']) {
    const answer = (tool, args) => (tool === 'get_job_logs' && String(args.job_id) === limitedJob
      ? gone(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/${limitedJob}/logs: 429 Too Many Requests []`) : null);
    const one = slow(world({runs: runs()}), {answer});
    const few = slow(world({runs: runs()}), {answer});
    const a = await go(one, {}, {listAtOnce: 1});
    const b = await go(few, {});
    assert.deepStrictEqual(strip(b.output), strip(a.output), limitedJob);
    assert.deepStrictEqual(filesOf(b.dataRoot), filesOf(a.dataRoot), limitedJob);
    const logsOf = (gh) => gh.started.filter(([tool]) => tool === 'get_job_logs').map(([, id]) => id);
    const extra = logsOf(few).length - logsOf(one).length;
    assert.ok(extra >= 0 && extra <= 3, `${limitedJob}: ${extra} more`);
    // (every one-at-a-time read was made, in its order; the few more are those right after the limited one)
    assert.deepStrictEqual(logsOf(few).slice(0, logsOf(one).length).sort(), logsOf(one).slice().sort(), limitedJob);
    // (no commit read after the limit: the hint is never asked)
    assert.strictEqual(few.started.filter(([tool]) => tool === 'list_commits').length, 0, limitedJob);
  }
});

test('a run whose listing answers another attempt (a re-run) is not compared, and none of its jobs\' logs is started', async () => {
  // (call 1 caches the window's lists; in call 2 run 27 has been re-run: its listing says attempt 2)
  for (const listAtOnce of [1, 4]) {
    const dataRoot = tmp();
    fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
    await triage({repo: 'acme/widgets', window: 50, maxLogs: 2, ownerHint: false}, makeCtx(world({runs: runs()})), {dataRoot, listAtOnce});
    const gh = slow(world({runs: runs()}));
    const ctx = makeCtx(gh);
    const call = ctx.call;
    ctx.call = async(address, input) => {
      const o = await call(address, input);
      if (/githubService\.failedJobs$/.test(address) && input.runId === '27') o.output.attempt = 2;
      return o;
    };
    const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot, listAtOnce});
    assert.ok(!gh.started.some(([tool, id]) => tool === 'get_job_logs' && id.startsWith('27')), `${listAtOnce}: ${JSON.stringify(gh.started)}`);
    assert.ok(output.failed_jobs.every((j) => j.history.notCompared >= 1), JSON.stringify(output.failed_jobs.map((j) => j.history)));
  }
});

test('the calls started ahead are all settled before the triage answers, a rate limit included', async () => {
  let pending = 0;
  const gh = world({runs: runs()});
  const served = async (tool, args) => {
    if (tool !== 'get_job_logs') return gh(tool, args);
    pending += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    pending -= 1;
    return String(args.job_id) === '290' ? gone('failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/290/logs: 429 Too Many Requests []') : gh(tool, args);
  };
  served.seen = gh.seen;
  await go(served, {});
  assert.strictEqual(pending, 0, 'none left running');
});
