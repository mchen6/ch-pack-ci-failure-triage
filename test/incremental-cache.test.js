'use strict';
require('./tmp-dirs');
// What is settled is written as a call goes (at most every flushEvery ms,
// 15 s by default): a call the runtime cuts at its request time limit leaves
// what it read cached, and the next is warm. Each entry is written once in a
// call, never changed; the entries later knowledge decides (expired logs,
// earlier attempts, the no-jobs records the confirm vouches for) are written
// at the end only. A call quicker than the interval writes once, as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {CountinghouseError} = require('countinghouse/lib/countinghouse-error');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-incr-'));
  // (one key for every run, so two caches can be compared)
  fs.writeFileSync(path.join(d, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
  return d;
};
const cacheFile = (root) => path.join(root, 'acme__widgets', 'fingerprints.json');
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const sha = (n) => `${String(n).padStart(2, '0')}${'c0ffee'.repeat(6)}ab`.slice(0, 40);
const FAIL = (n) => runnerLog('Run npm test', [`✖ adds two numbers (${n}.1ms)`, `  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: ${n} !== ${n + 1}`]);
const NAMES = ['test (20)', 'test (22)'];
const runs = (logs = {}, extra = []) => [...Array.from({length: 10}, (_, i) => {
  const id = 30 - i;
  return {id, conclusion: 'failure', at: at(100 - i), sha: sha(i), jobs: NAMES.map((name, n) => ({id: id * 10 + n, name, step: 'Run npm test', log: logs[id * 10 + n] || FAIL((i + n) % 3)}))};
}), ...extra, {id: 18, conclusion: 'success', at: at(80)}];

// every write of the cache file, its content just after the rename
function watchingWrites(t) {
  const real = fs.renameSync;
  const writes = [];
  t.mock.method(fs, 'renameSync', (from, to) => {
    real(from, to);
    if (String(to).endsWith('fingerprints.json')) writes.push(JSON.parse(fs.readFileSync(to, 'utf8')));
  });
  return writes;
}
const go = (gh, dataRoot, options = {}, input = {}) => triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, makeCtx(gh), {dataRoot, ...options});
const logsRead = (gh) => gh.seen.filter((s) => s.tool === 'get_job_logs').length;
// (what is about reading, not about the failure: how much was read this time)
const judged = (o) => ({...o, summary: o.summary.replace(/ Receipt: .*$/, ''), coverage: {...o.coverage, cacheHits: 0, logsFetched: 0}});
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

test('a call cut mid-history leaves what it read cached; the next is warm and judges as an uncut one', async () => {
  // (the 6th log read fails with a runtime fault: the call fails, as one cut at its time limit does)
  const cutAt = 6;
  const root = tmp();
  const gh1 = world({runs: runs()});
  const ctx = makeCtx(gh1);
  const call = ctx.call;
  let reads = 0;
  ctx.call = async(address, input) => {
    if (/githubService\.jobLog$/.test(address) && ++reads === cutAt) throw new CountinghouseError('RUNTIME_BUSY');
    return call(address, input);
  };
  await assert.rejects(triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: root, flushEvery: 0, listAtOnce: 1}));
  const kept = JSON.parse(fs.readFileSync(cacheFile(root), 'utf8'));
  assert.ok(Object.keys(kept.runs).some((id) => /\//.test(id) && kept.runs[id].signature != null), 'some logs were kept');
  // (the retry, warm, against an uncut cold call)
  const gh2 = world({runs: runs()});
  const warm = await go(gh2, root, {listAtOnce: 1});
  const cold = await go(world({runs: runs()}), tmp(), {listAtOnce: 1});
  const coldGh = world({runs: runs()});
  const coldRoot = tmp();
  const cold2 = await go(coldGh, coldRoot, {listAtOnce: 1});
  assert.deepStrictEqual(judged(warm), judged(cold));
  assert.deepStrictEqual(judged(cold2), judged(cold));
  assert.ok(logsRead(gh2) < logsRead(coldGh), `${logsRead(gh2)} logs read warm, ${logsRead(coldGh)} cold`);
  assert.deepStrictEqual(sorted(JSON.parse(fs.readFileSync(cacheFile(root), 'utf8')).runs), sorted(JSON.parse(fs.readFileSync(cacheFile(coldRoot), 'utf8')).runs));
});

test('a call quicker than the interval writes the cache once, as before', async (t) => {
  const writes = watchingWrites(t);
  // (on a clock that never moves: a stalled runner can't make it two)
  await go(world({runs: runs()}), tmp(), {now: () => 0});
  assert.strictEqual(writes.length, 1);
});

test('mid-call writes come at most once a flushEvery, on the call\'s clock', async (t) => {
  // (a clock moved 4 s by each GitHub call: writes only at least 15 s apart, the first 15 s after the call began)
  let clock = 1000;
  const gh = world({runs: runs()});
  const ticking = (tool, args) => { clock += 4000; return gh(tool, args); };
  ticking.seen = gh.seen;
  const real = fs.renameSync;
  const at = [];
  t.mock.method(fs, 'renameSync', (from, to) => { real(from, to); if (String(to).endsWith('fingerprints.json')) at.push(clock); });
  await go(ticking, tmp(), {now: () => clock, listAtOnce: 1});
  const mid = at.slice(0, -1);
  assert.ok(mid.length >= 2, `${mid.length} mid-call writes`);
  assert.ok(mid[0] - 1000 >= 15000, String(mid[0]));
  for (let i = 1; i < mid.length; i++) assert.ok(mid[i] - mid[i - 1] >= 15000, `${mid[i - 1]} then ${mid[i]}`);
});

test('the triaged run, re-run, is in no write but the last', async (t) => {
  const writes = watchingWrites(t);
  const rerun = runs();
  rerun[0] = {...rerun[0], attempt: 2};
  await go(world({runs: rerun}), tmp(), {flushEvery: 0});
  assert.ok(writes.length > 2, String(writes.length));
  for (const w of writes.slice(0, -1)) assert.strictEqual(w.runs['30'], undefined, 'the triaged run written mid-call');
  assert.ok(writes[writes.length - 1].runs['30'] != null);
});

test('with mid-call writes, the answer and the final cache are those of one write at the end', async (t) => {
  // (a no-jobs run with no attempt number among them: its record merged once, never twice)
  const extra = [{id: 16, conclusion: 'failure', at: at(86), jobs: [], attempt: null}];
  const once = tmp();
  const a = await go(world({runs: runs({}, extra)}), once, {flushEvery: 1e9});
  const writes = watchingWrites(t);
  const often = tmp();
  const b = await go(world({runs: runs({}, extra)}), often, {flushEvery: 0});
  assert.ok(writes.length > 2, String(writes.length));
  assert.deepStrictEqual(b, a);
  assert.deepStrictEqual(sorted(JSON.parse(fs.readFileSync(cacheFile(often), 'utf8'))), sorted(JSON.parse(fs.readFileSync(cacheFile(once), 'utf8'))));
});

test('a mid-call write that fails never changes the answer', async (t) => {
  const a = await go(world({runs: runs()}), tmp(), {flushEvery: 1e9});
  const real = fs.renameSync;
  let n = 0;
  // (every write but the last refused)
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (String(to).endsWith('fingerprints.json') && ++n < 4) throw Object.assign(new Error('refused'), {code: 'EACCES'});
    return real(from, to);
  });
  const b = await go(world({runs: runs()}), tmp(), {flushEvery: 0});
  assert.ok(n >= 4, String(n));
  assert.deepStrictEqual(b, a);
});

test('mid-call writes never carry what later knowledge decides: expired logs, the confirm\'s no-jobs records', async (t) => {
  // (two expired logs; run 15 and 14 list no job: held for the one confirm)
  const logs = {281: 'expired', 270: 'expired'};
  const extra = [{id: 15, conclusion: 'failure', at: at(85), jobs: []}, {id: 14, conclusion: 'cancelled', at: at(84), jobs: []}];
  const writes = watchingWrites(t);
  // (how many writes were made when the confirming listRuns answered: none before it may carry runs 15 and 14)
  const gh = world({runs: runs(logs, extra)});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  let listings = 0;
  let beforeConfirm = null;
  ctx.call = async(address, input) => {
    if (/githubService\.listRuns$/.test(address) && ++listings === 2) beforeConfirm = writes.length;
    return call(address, input);
  };
  await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp(), flushEvery: 0});
  assert.ok(beforeConfirm != null && beforeConfirm >= 1, String(beforeConfirm));
  assert.ok(writes.length > 2, String(writes.length));
  for (const w of writes.slice(0, beforeConfirm)) for (const id of ['15', '14']) assert.strictEqual(w.runs[id], undefined, `${id} written before its confirm`);
  for (const w of writes.slice(0, -1)) for (const [id, e] of Object.entries(w.runs)) assert.notStrictEqual(e.expired, true, `${id} expired, mid-call`);
  const last = writes[writes.length - 1].runs;
  assert.ok(Object.values(last).some((e) => e.expired === true), 'expired logs written at the end');
  assert.strictEqual(last['15'].noJobs, true);
});

test('a run whose listing is found re-run by the confirm never reaches the file, mid-call or at the end', async (t) => {
  const extra = [{id: 15, conclusion: 'failure', at: at(85), jobs: []}];
  const gh = world({runs: runs({}, extra)});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  let listings = 0;
  ctx.call = async(address, input) => {
    const o = await call(address, input);
    // (the confirming listRuns: run 15 re-run meanwhile)
    if (/githubService\.listRuns$/.test(address) && ++listings === 2) for (const r of o.output.runs) if (r.runId === '15') { r.attempt = 2; r.conclusion = null; }
    return o;
  };
  const writes = watchingWrites(t);
  await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp(), flushEvery: 0});
  assert.strictEqual(listings, 2);
  assert.ok(writes.length > 1, String(writes.length));
  for (const w of writes) assert.strictEqual(w.runs['15'], undefined);
});

test('an entry is written once in a call: a second write to it is a fault; a deletion on purpose, then a write, is allowed', () => {
  const {writeOnce} = require('../lib/chain');
  const fresh = writeOnce();
  fresh['27'] = {a: 1};
  assert.throws(() => { fresh['27'] = {a: 2}; }, /written twice in one call/);
  assert.deepStrictEqual(fresh['27'], {a: 1});
  delete fresh['27'];
  fresh['27'] = {a: 3};
  assert.deepStrictEqual(fresh['27'], {a: 3});
});

test('a run listRuns gives twice is one run: the triage answers', async () => {
  const gh = world({runs: runs()});
  const ctx = makeCtx(gh);
  const call = ctx.call;
  ctx.call = async(address, input) => {
    const o = await call(address, input);
    if (/githubService\.listRuns$/.test(address)) o.output.runs = [...o.output.runs, o.output.runs[3]];
    return o;
  };
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false}, ctx, {dataRoot: tmp(), flushEvery: 0});
  assert.ok(Array.isArray(output.failed_jobs), JSON.stringify(output).slice(0, 300));
});
