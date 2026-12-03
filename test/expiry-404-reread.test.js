'use strict';
require('./tmp-dirs');
// A log GitHub answers 404 for (gone, or not visible to the token) is
// remembered for a day, then read again; a 410 (past retention) for good.
// The clock is the triage's own `now`, so no test sleeps.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');
const {readCache} = require('../lib/cache');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const run = (id, conclusion, m, extra = {}) => ({id, conclusion, at: at(m), ...extra});
const job = (id, log, extra = {}) => ({id, name: 'test (24)', step: 'Run npm test', log, ...extra});
const FAIL = (n) => runnerLog('Run npm test', [`✖ adds two numbers (${n}.1ms)`, `  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: ${n} !== ${n + 1}`]);
const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-01T12:00:00Z');
const cacheFile = (root) => path.join(root, 'acme__widgets', 'fingerprints.json');
const entries = (root) => JSON.parse(fs.readFileSync(cacheFile(root), 'utf8')).runs;

async function go(gh, dataRoot, clock, input = {}) {
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true, ...input}, makeCtx(gh), {dataRoot, now: () => clock});
  return output;
}
const history = (log) => [run(3, 'failure', 3, {jobs: [job(30, FAIL(1))]}), run(2, 'failure', 2, {jobs: [job(20, log)]})];
const fetchedOf = (gh, id) => gh.seen.filter((x) => x.tool === 'get_job_logs' && String(x.args.job_id) === String(id)).length;

test('a 404 is remembered with when GitHub answered it, and not read again within a day', async () => {
  const dataRoot = tmp();
  await go(world({runs: history('gone')}), dataRoot, T0);
  assert.deepStrictEqual(Object.values(entries(dataRoot)).filter((e) => e.expired === true),
    [{jobId: '20', expired: true, expiredStatus: 404, seenAt: new Date(T0).toISOString(), commit: entries(dataRoot)['2/20'].commit, createdAt: entries(dataRoot)['2/20'].createdAt}]);
  const gh = world({runs: history('gone')});
  const output = await go(gh, dataRoot, T0 + 24 * HOUR - 1);
  assert.strictEqual(fetchedOf(gh, 20), 0, 'read again within the day');
  assert.strictEqual(output.coverage.logsExpired, 1);
  assert.ok(output.coverage.cacheHits >= 1);
});

test('a day after GitHub answered 404, the log is read again; 404 again moves seenAt on', async () => {
  const dataRoot = tmp();
  await go(world({runs: history('gone')}), dataRoot, T0);
  const gh = world({runs: history('gone-client')});
  const output = await go(gh, dataRoot, T0 + 24 * HOUR);
  assert.strictEqual(fetchedOf(gh, 20), 1);
  assert.strictEqual(output.coverage.logsExpired, 1);
  assert.strictEqual(entries(dataRoot)['2/20'].seenAt, new Date(T0 + 24 * HOUR).toISOString());
});

test('a 404 read again as a 410 is remembered for good; as a log, it is signed', async () => {
  const goneRoot = tmp();
  await go(world({runs: history('gone')}), goneRoot, T0);
  await go(world({runs: history('expired')}), goneRoot, T0 + 25 * HOUR);
  const e = entries(goneRoot)['2/20'];
  assert.deepStrictEqual(Object.keys(e).sort(), ['commit', 'createdAt', 'expired', 'jobId']);
  const later = world({runs: history('expired')});
  await go(later, goneRoot, T0 + 1000 * HOUR);
  assert.strictEqual(fetchedOf(later, 20), 0, 'a 410 is never read again');

  const backRoot = tmp();
  await go(world({runs: history('gone')}), backRoot, T0);
  await go(world({runs: history(FAIL(2))}), backRoot, T0 + 25 * HOUR);
  assert.match(entries(backRoot)['2/20'].signature, /^[0-9a-f]{64}$/);
});

// (a 404 due again waits as a job already tried: one never read goes first)
test('a job never read is read before a 404 that is due again', async () => {
  const jobs = [job(91, FAIL(1), {name: 'a'}), job(92, 'gone', {name: 'b'}), job(93, FAIL(3), {name: 'c'})];
  const runs = [run(9, 'failure', 9, {jobs})];
  const dataRoot = tmp();
  const first = world({runs});
  await go(first, dataRoot, T0, {runId: '9', maxLogs: 4});
  assert.deepStrictEqual([fetchedOf(first, 92), fetchedOf(first, 93)], [1, 0], 'the first call reads b, not c');
  const second = world({runs});
  await go(second, dataRoot, T0 + 25 * HOUR, {runId: '9', maxLogs: 4});
  assert.deepStrictEqual([fetchedOf(second, 92), fetchedOf(second, 93)], [0, 1], 'c first');
});

test('the cache takes a 404 entry and an expiry before it whole, and refuses half of one', () => {
  const root = tmp();
  const base = {jobId: 1, expired: true, commit: 'c'.repeat(40), createdAt: '2026-12-01T10:00:00Z'};
  const seenAt = '2026-12-01T12:00:00Z';
  const runs = {
    '1/1': base,
    '1/2': {...base, jobId: 2, expiredStatus: 404, seenAt},
    '1/3': {...base, jobId: 3, expiredStatus: 404},
    '1/4': {...base, jobId: 4, seenAt},
    '1/5': {...base, jobId: 5, expiredStatus: 410, seenAt},
    '1/6': {...base, jobId: 6, expiredStatus: 404, seenAt: 5},
    '1/7': {...base, jobId: 7, expiredStatus: 404, seenAt: 'yesterday'},
    '1/8': {jobId: 8, unsigned: true, commit: base.commit, createdAt: base.createdAt, expiredStatus: 404, seenAt},
    '1/9': {...base, jobId: 9, expiredStatus: 404, seenAt, signature: 'a'.repeat(64)}
  };
  fs.mkdirSync(path.dirname(cacheFile(root)), {recursive: true});
  fs.writeFileSync(cacheFile(root), JSON.stringify({version: 3, runs}));
  assert.deepStrictEqual(Object.keys(readCache('acme/widgets', root).runs).sort(), ['1/1', '1/2']);
});

// (a clock that moved back: a 404 seen "in the future" is read again, the safe side)
test('a 404 seen later than now is read again', async () => {
  const dataRoot = tmp();
  await go(world({runs: history('gone')}), dataRoot, T0);
  const gh = world({runs: history('gone')});
  await go(gh, dataRoot, T0 - HOUR);
  assert.strictEqual(fetchedOf(gh, 20), 1);
});

// (an earlier attempt's job is never read again in the history: a 404 it
// was remembered by still counts expired after the day)
test('a re-run run\'s earlier-attempt job remembered as a 404 still counts expired after the day', async () => {
  const dataRoot = tmp();
  await go(world({runs: history('gone')}), dataRoot, T0);
  const rerun = [run(3, 'failure', 3, {jobs: [job(30, FAIL(1))]}),
    run(2, 'failure', 2, {attempt: 2, jobs: [job(22, FAIL(5))], earlier: [{attempt: 1, jobs: [job(20, 'gone')]}]})];
  const gh = world({runs: rerun});
  const output = await go(gh, dataRoot, T0 + 25 * HOUR);
  assert.strictEqual(fetchedOf(gh, 20), 0);
  assert.strictEqual(output.coverage.logsExpired, 1, 'still counted');
});

// (the triaged run's own jobs are read on every call: what it answers within
// the day doesn't rewrite the entry, and a 410 kept for good stays)
test('the triaged run\'s 404 within its day keeps its seenAt; a kept 410 is not turned into a 404', async () => {
  const target = (log) => [run(3, 'failure', 3, {jobs: [job(30, log)]}), run(2, 'failure', 2, {jobs: [job(20, FAIL(1))]})];
  const dayRoot = tmp();
  await go(world({runs: target('gone')}), dayRoot, T0);
  await go(world({runs: target('gone')}), dayRoot, T0 + HOUR);
  assert.strictEqual(entries(dayRoot)['3/30'].seenAt, new Date(T0).toISOString());
  await go(world({runs: target('gone')}), dayRoot, T0 + 25 * HOUR);
  assert.strictEqual(entries(dayRoot)['3/30'].seenAt, new Date(T0 + 25 * HOUR).toISOString(), 'past the day, moved on');

  const keptRoot = tmp();
  await go(world({runs: target('expired')}), keptRoot, T0);
  await go(world({runs: target('gone')}), keptRoot, T0 + HOUR);
  assert.deepStrictEqual(Object.keys(entries(keptRoot)['3/30']).sort(), ['commit', 'createdAt', 'expired', 'jobId']);
});
