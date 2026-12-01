'use strict';
require('./tmp-dirs');
// What is signed is the unscreened text the pack handed error-patterns, by
// each kept line's source, never the screened text the answer shows: two
// failures that differ only in a withheld name sign apart, and the same
// failure with a generated path signs alike, as before the screen. The
// signature shown, and the line hashes kept, are keyed with the pack's own
// per-home key, so neither can be used to test a guess at a withheld value.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const runOf = (id, m, lines) => ({id, conclusion: 'failure', at: at(m), jobs: [{id: id * 10, name: 'test (24)', step: 'Run npm test', log: runnerLog('Run npm test', lines)}]});
const fail = (detail) => ['FAIL docs/guide.md:339', detail, ''];
const home = (keyByte) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
  fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, keyByte), {mode: 0o600});
  return dataRoot;
};
async function go(runs, dataRoot = home(7)) {
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true}, makeCtx(world({runs})), {dataRoot});
  return {output, dataRoot};
}
const verdictOf = async (a, b) => (await go([runOf(30, 100, fail(a)), runOf(29, 99, fail(b))])).output.failed_jobs[0].history.verdict;

test('two failures that differ only in a name the screen withholds sign apart: new, not recurring', async () => {
  for (const [a, b] of [
    ["  ModuleNotFoundError: No module named 'pymysql'", "  ModuleNotFoundError: No module named 'sqlalchemy'"],
    ['  worker nqzvbx crashed', '  worker hjtrlk crashed'],
    ['  npm error code ETXTBSY', '  npm error code EBADMSG'],
  ]) assert.strictEqual(await verdictOf(a, b), 'new', a);
});

test('the same failure with a generated temporary directory signs alike: recurring', async () => {
  assert.strictEqual(await verdictOf('  could not write /tmp/tmpjg271vyh/out.json', '  could not write /tmp/tmpab12cd3e/out.json'), 'recurring');
});

test('the signature shown is keyed per home: the same failure signs alike in one home, apart in two', async () => {
  const runs = () => [runOf(30, 100, fail('  could not connect to the queue'))];
  const one = (await go(runs(), home(7))).output.history.signature;
  const again = (await go(runs(), home(7))).output.history.signature;
  const other = (await go(runs(), home(9))).output.history.signature;
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.strictEqual(one, again);
  assert.notStrictEqual(one, other);
});

test('no plain hash of an unscreened line is kept: the cache\'s line hashes are keyed too', async () => {
  const line = '  could not connect to the queue';
  const {dataRoot} = await go([runOf(30, 100, fail(line))]);
  const kept = fs.readFileSync(path.join(dataRoot, 'acme__widgets', 'fingerprints.json'), 'utf8');
  for (const t of [line, line.trim(), 'FAIL docs/guide.md:339']) {
    assert.ok(!kept.includes(crypto.createHash('sha256').update(t).digest('hex')), t);
  }
});

test('an older entry\'s plain line hashes leave the cache: never read, and a known line could be confirmed by them', async () => {
  const line = '  could not connect to the queue';
  const dataRoot = home(7);
  const runs = () => [runOf(30, 100, fail(line)), runOf(29, 99, fail(line))];
  await go(runs(), dataRoot);
  const file = path.join(dataRoot, 'acme__widgets', 'fingerprints.json');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  const plain = crypto.createHash('sha256').update(line).digest('hex');
  // (an older run, never listed again, so never read again: its entries as an
  // older pack wrote them)
  const jobKey = Object.keys(c.runs).find((k) => k.startsWith('29/'));
  c.runs['5'] = {...c.runs['29']};
  c.runs[`5/${jobKey.slice(3)}`] = {...c.runs[jobKey], algorithm: c.runs[jobKey].algorithm.replace(/\+src\d+/, ''), errorLineHashes: [plain]};
  fs.writeFileSync(file, JSON.stringify(c));
  await go([runOf(31, 101, fail(line)), ...runs()], dataRoot);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).runs['5'] != null, 'the older run is still kept');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(plain), 'a plain line hash left on disk');
});
