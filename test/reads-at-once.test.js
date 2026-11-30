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
  // (call 1 caches the lists of runs 29 and 28; in call 2 run 28 has been re-run: its listing says attempt 2)
  const outputs = [];
  for (const listAtOnce of [1, 4]) {
    const dataRoot = tmp();
    fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
    await triage({repo: 'acme/widgets', window: 50, maxLogs: 2, ownerHint: false}, makeCtx(world({runs: runs()})), {dataRoot, listAtOnce});
    const gh = slow(world({runs: runs()}));
    const ctx = makeCtx(gh);
    const call = ctx.call;
    ctx.call = async(address, input) => {
      const o = await call(address, input);
      if (/githubService\.failedJobs$/.test(address) && input.runId === '28') o.output.attempt = 2;
      return o;
    };
    const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot, listAtOnce});
    assert.ok(gh.seen.some((x) => x.tool === 'actions_list' && x.args.method === 'list_workflow_jobs' && String(x.args.resource_id) === '28'), 'run 28 listed again');
    assert.ok(!gh.started.some(([tool, id]) => tool === 'get_job_logs' && id.startsWith('28')), `${listAtOnce}: ${JSON.stringify(gh.started)}`);
    assert.ok(output.failed_jobs.every((j) => j.history.notCompared >= 1), JSON.stringify(output.failed_jobs.map((j) => j.history)));
    outputs.push(output);
  }
  assert.deepStrictEqual(outputs[1], outputs[0]);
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

// (a GitHub stand-in whose log reads wait at a gate each, opened by the test)
function gated(gh) {
  const gates = new Map();
  const served = (tool, args) => {
    if (tool !== 'get_job_logs') return gh(tool, args);
    const id = String(args.job_id);
    served.started.push(id);
    return new Promise((resolve) => gates.set(id, () => resolve(served.answer(tool, args) || gh(tool, args))));
  };
  served.started = [];
  served.seen = gh.seen;
  served.answer = () => null;
  served.open = (id) => { const g = gates.get(id); gates.delete(id); g(); };
  served.waiting = () => [...gates.keys()];
  return served;
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
const until = async (ok) => { for (let i = 0; i < 2000 && !ok(); i++) await turn(); assert.ok(ok(), 'never came'); };

test('a rate limit answered ahead of its turn: no read starts after it, the ones under way finish', async () => {
  // (the triaged run with eight failed jobs: reads left after the three under way)
  const eight = runs();
  eight[0] = {...eight[0], jobs: Array.from({length: 8}, (_, n) => ({id: 300 + n, name: `job ${n}`, step: 'Run npm test', log: FAIL(n % 3)}))};
  const gh = gated(world({runs: eight}));
  const limited = '304';
  gh.answer = (tool, args) => (String(args.job_id) === limited ? gone(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/${limited}/logs: 429 Too Many Requests []`) : null);
  const ctx = makeCtx(gh);
  const done = triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-reads-'))});
  // (the first job, alone, then four of the triaged run's at once)
  await until(() => gh.waiting().includes('300'));
  gh.open('300');
  await until(() => gh.waiting().length === 4);
  assert.deepStrictEqual(gh.waiting().sort(), ['301', '302', '303', '304']);
  // (the last of them answers first, with the limit; then the others)
  gh.open(limited);
  for (let i = 0; i < 50; i++) await turn();
  const before = gh.started.length;
  for (const id of ['301', '302', '303']) { gh.open(id); for (let i = 0; i < 50; i++) await turn(); }
  // (any read started late is let through too, so the triage ends either way, and the count says it)
  let finished = false;
  done.then(() => { finished = true; }, () => { finished = true; });
  for (let i = 0; i < 2000 && !finished; i++) { for (const id of gh.waiting()) gh.open(id); await turn(); }
  await done;
  assert.strictEqual(gh.started.length, before, `started after the limit was known: ${gh.started.slice(before)}`);
});

test('no log is held once taken: what the triage awaits at its end is the calls\' settling, never their answers', async () => {
  const inFlight = [];
  await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true}, makeCtx(world({runs: runs()})), {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-reads-')), inFlight});
  assert.ok(inFlight.length > 3, String(inFlight.length));
  assert.deepStrictEqual(new Set(await Promise.all(inFlight)), new Set([undefined]));
});

test('the receipt counts every call made, each settled before it: both ways, a rate limit, a fault mid-batch and the 50 unavailable', async () => {
  const receiptCalls = (o) => Number(/in (\d+) calls to github/.exec(o.summary)[1]);
  const tooMany = (id) => gone(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/${id}/logs: 429 Too Many Requests []`);
  // (every log of runs 29 down to 20 unavailable: past the 50 the report takes)
  const many = Object.fromEntries(Array.from({length: 10}, (_, i) => 29 - i).flatMap((id) => NAMES.map((_, n) => [id * 10 + n, 'unavailable'])));
  for (const [label, logs, answer] of [['ordinary', {}, () => null], ['a rate limit', {}, (tool, args) => (tool === 'get_job_logs' && String(args.job_id) === '271' ? tooMany('271') : null)], ['the 50 unavailable', many, () => null]]) {
    for (const listAtOnce of [1, 4]) {
      const gh = slow(world({runs: runs(logs)}), {answer});
      const ctx = makeCtx(gh, {usage: true});
      const output = await go2(ctx, listAtOnce);
      assert.strictEqual(receiptCalls(output), ctx.remote.started, `${label}, ${listAtOnce}`);
      assert.strictEqual(ctx.remote.finished, ctx.remote.started, `${label}, ${listAtOnce}`);
    }
  }
  // (a fault in a read under way: the triage fails, and every call it started has settled)
  const gh = slow(world({runs: runs()}));
  const ctx = makeCtx(gh, {usage: true});
  const call = ctx.call;
  ctx.call = async(address, input) => {
    if (/githubService\.jobLog$/.test(address) && String(input.jobId) === '291') throw Object.assign(new Error('a fault'), {code: 'RUNTIME_BUSY'});
    return call(address, input);
  };
  await assert.rejects(go2(ctx, 4));
  assert.strictEqual(ctx.remote.finished, ctx.remote.started);
});
async function go2(ctx, listAtOnce) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-reads-'));
  fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
  return triage({repo: 'acme/widgets', window: 50, maxLogs: 50, ownerHint: true}, ctx, {dataRoot, listAtOnce});
}
