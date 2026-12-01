'use strict';
require('./tmp-dirs');
// lib/cache.js: hashes only, and a cache that can't be read or written costs
// fetches, never the answer (the third medium on pack 1's round).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {readCache, writeCache} = require('../lib/cache');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
const fileOf = (root) => path.join(root, 'acme__widgets', 'fingerprints.json');
const seed = (root, runs) => { fs.mkdirSync(path.dirname(fileOf(root)), {recursive: true}); fs.writeFileSync(fileOf(root), JSON.stringify({version: 3, runs})); };

// No step's name is kept, nor a plain digest of one (a name can hold its command, and a token in it, which a plain
// SHA-256 could be searched for): an older pack's step -- raw, or hashed -- is dropped in memory by a read, and
// on disk through writeCache's merge-and-read-back, never by a read; nothing reads it, so an old cache reads on.
test('an older pack\'s step, raw or a plain digest, is dropped through writeCache\'s merge, never by a read; another writer\'s entries survive', () => {
  const root = tmp();
  const digest = require('crypto').createHash('sha256').update('Run deploy --key k9').digest('hex');
  seed(root, {1: {jobId: 1, signature: 'a'.repeat(64), step: 'Run git push secret', commit: 'c', createdAt: 't'},
    2: {jobId: 2, signature: 'b'.repeat(64), step: digest, commit: 'c', createdAt: 't'}});
  const c = readCache('acme/widgets', root);
  assert.deepStrictEqual(['1', '2'].map((k) => 'step' in c.runs[k]), [false, false], 'dropped in memory');
  assert.deepStrictEqual(['1', '2'].map((k) => c.runs[k].signature), ['a'.repeat(64), 'b'.repeat(64)], 'the rest read on');
  assert.ok(fs.readFileSync(fileOf(root), 'utf8').includes('Run git push secret'), 'a read writes nothing');
  writeCache('acme/widgets', {3: {jobId: 3, signature: 'c'.repeat(64), commit: 'd', createdAt: 'u'}}, root);
  const after = fs.readFileSync(fileOf(root), 'utf8');
  assert.deepStrictEqual(Object.keys(JSON.parse(after).runs).sort(), ['1', '2', '3']);
  assert.ok(!after.includes('Run git push secret') && !after.includes(digest) && !after.includes('"step"'), after);
  // and a scrub alone: written with no fresh entries, merged and read back
  seed(root, {4: {jobId: 4, signature: 'a'.repeat(64), step: 'Run raw', commit: 'c', createdAt: 't'}});
  assert.strictEqual(writeCache('acme/widgets', {}, root, {scrub: true}), true);
  assert.ok(!fs.readFileSync(fileOf(root), 'utf8').includes('"step"'));
});

test('a cache write whose cleanup fails costs nothing: no throw', () => {
  const root = tmp();
  seed(root, {});
  const {writeFileSync, rmSync} = fs;
  fs.writeFileSync = () => { throw Object.assign(new Error('read-only'), {code: 'EROFS'}); };
  fs.rmSync = () => { throw Object.assign(new Error('denied'), {code: 'EACCES'}); };
  try {
    assert.strictEqual(writeCache('acme/widgets', {1: {jobId: 1}}, root), false);
    assert.strictEqual(writeCache('acme/widgets', {}, root, {scrub: true}), false);
  } finally {
    fs.writeFileSync = writeFileSync;
    fs.rmSync = rmSync;
  }
});

// (the fourth and fifth mediums) a cache that can't be read just now is
// never written over; one that can't be parsed, or is another version's,
// is moved aside and a fresh one started (never caching off for good)
test('a cache that cannot be read now is left alone; one that cannot be parsed is moved aside and started afresh', () => {
  for (const make of [(root) => fs.writeFileSync(fileOf(root), '{not json'), (root) => fs.writeFileSync(fileOf(root), JSON.stringify({version: 99, runs: {1: {jobId: 1}}}))]) {
    const root = tmp();
    seed(root, {});
    make(root);
    const before = fs.readFileSync(fileOf(root), 'utf8');
    assert.strictEqual(writeCache('acme/widgets', {9: {jobId: 9}}, root), true);
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(fileOf(root), 'utf8')).runs), ['9']);
    const aside = fs.readdirSync(path.dirname(fileOf(root))).filter((n) => n.startsWith('fingerprints.json.unreadable-'));
    assert.strictEqual(aside.length, 1, 'moved aside');
    assert.strictEqual(fs.readFileSync(path.join(path.dirname(fileOf(root)), aside[0]), 'utf8'), before);
  }
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    const root = tmp();
    seed(root, {1: {jobId: 1}});
    fs.chmodSync(fileOf(root), 0);
    try {
      assert.strictEqual(writeCache('acme/widgets', {9: {jobId: 9}}, root), false);
    } finally { fs.chmodSync(fileOf(root), 0o600); }
    assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(fileOf(root), 'utf8')).runs), ['1'], 'left as it was');
  }
});

// (the fifth medium) the pack's key: made atomically, read only as this
// user's own owner-only 32-byte file, never a link; anything else, and no
// key at all, gives a key of this process's own, never a plain hash
const crypto = require('node:crypto');
const {keyedHash, keyId} = require('../lib/cache');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('hex');
test('the pack key is made once and read back; a link, a loose file or a short one is never used', () => {
  const root = tmp();
  const first = keyedHash('x', root);
  const key = fs.readFileSync(path.join(root, '.pack-key'));
  assert.strictEqual(key.length, 32);
  assert.strictEqual(first, hmac(key, 'x'));
  if (process.platform === 'win32') return;
  const theirs = crypto.randomBytes(32);
  for (const plant of [(file) => { fs.writeFileSync(`${file}.target`, theirs); fs.symlinkSync(`${file}.target`, file); },
    (file) => { fs.writeFileSync(file, theirs); fs.chmodSync(file, 0o644); }, (file) => fs.writeFileSync(file, theirs.subarray(0, 7), {mode: 0o600})]) {
    const r = tmp();
    plant(path.join(r, '.pack-key'));
    const got = keyedHash('x', r);
    assert.ok(typeof got === 'string' && /^[0-9a-f]{64}$/.test(got));
    assert.notStrictEqual(got, hmac(theirs, 'x'), 'a planted key was used');
    assert.notStrictEqual(got, crypto.createHash('sha256').update('x').digest('hex'), 'a plain hash');
    assert.notStrictEqual(keyId(r), keyId(root));
  }
});

// (the reviewer's high on #18, M3) no makeable key costs no waiting: the
// process's own key at once, never a pause per hash
const {testHooks} = require('../lib/cache');
test('with no key to be had, keyed hashes do not wait; a transient open error is retried by the next hash', () => {
  if (process.platform === 'win32' || process.getuid() === 0) return;
  let pauses = 0;
  testHooks.pause = () => { pauses += 1; };
  try {
    const root = tmp();
    fs.chmodSync(root, 0o500);
    try {
      for (let i = 0; i < 100; i++) keyedHash(`b${i}`, root);
      assert.strictEqual(pauses, 0, 'no pause when no key can be made');
      assert.strictEqual(keyedHash('x', root), keyedHash('x', root), 'one key for the process');
    } finally { fs.chmodSync(root, 0o700); }
    // a key file that can't be opened just now (EACCES), then can: the real key
    const later = tmp();
    const real = crypto.randomBytes(32);
    fs.writeFileSync(path.join(later, '.pack-key'), real, {mode: 0o600});
    fs.chmodSync(path.join(later, '.pack-key'), 0);
    const before = keyedHash('y', later);
    fs.chmodSync(path.join(later, '.pack-key'), 0o600);
    assert.notStrictEqual(before, hmac(real, 'y'));
    assert.strictEqual(keyedHash('y', later), hmac(real, 'y'), 'the real key once it can be read');
    // the race: another launcher links the key first; this one pauses and reads it
    const raced = tmp();
    const theirs = crypto.randomBytes(32);
    testHooks.beforeLink = (file) => { fs.writeFileSync(file, theirs, {mode: 0o600}); };
    assert.strictEqual(keyedHash('z', raced), hmac(theirs, 'z'), 'the winner\'s key');
    assert.ok(pauses >= 1, 'the race paused');
  } finally {
    testHooks.pause = null;
    testHooks.beforeLink = null;
  }
});

// (the medium on the final-pass PR) a no-jobs entry is exactly {noJobs,
// conclusion, commit, createdAt}: mixed with a signed entry's fields, dropped
test('a no-jobs entry mixed with a signed or expired entry\'s fields is dropped', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-cache-nj-'));
  const base = {commit: 'a'.repeat(40), createdAt: '2026-11-10T00:00:00Z'};
  const runs = {1: {noJobs: true, conclusion: 'failure', ...base}, 2: {noJobs: true, conclusion: 'failure', signature: 'b'.repeat(64), ...base},
    3: {noJobs: true, conclusion: 'failure', expired: true, jobId: 3, ...base}, 4: {noJobs: true, ...base}};
  fs.mkdirSync(path.join(root, 'acme__widgets'), {recursive: true});
  fs.writeFileSync(path.join(root, 'acme__widgets', 'fingerprints.json'), JSON.stringify({version: readCache('acme/widgets', fs.mkdtempSync(path.join(os.tmpdir(), 'ch-cache-v-'))).version, runs}), {mode: 0o600});
  assert.deepStrictEqual(Object.keys(readCache('acme/widgets', root).runs), ['1']);
});

test('a job\'s entry with a run list\'s field is dropped on read', () => {
  const root = tmp();
  const signed = {jobId: 1, signature: 'a'.repeat(64), algorithm: null, step: null, commit: 'c', createdAt: 't', errorLineHashes: []};
  seed(root, {'1/1': signed, '1/2': {...signed, lost: true}, '1/3': {...signed, notFailed: true}, '1/4': {...signed, earlier: []}, '1/5': {...signed, unsigned: true}});
  assert.deepStrictEqual(Object.keys(readCache('acme/widgets', root).runs), ['1/1']);
});

// A run's list is written beside what another launcher, or a call whose first
// read failed, knew the run failed before: never over it.
test('a run\'s list written over another: the jobs it failed before stay', () => {
  const list = (pairs, extra = {}) => ({failedJobs: pairs, keyId: '0'.repeat(8), conclusion: 'failure', commit: 'c', createdAt: 't', ...extra});
  const A = ['a'.repeat(64), '1'];
  const B = ['b'.repeat(64), '2'];
  const after = (before, entry) => { const root = tmp(); seed(root, {1: before}); assert.strictEqual(writeCache('acme/widgets', {1: entry}, root), true); return readCache('acme/widgets', root).runs[1]; };
  assert.deepStrictEqual(after(list([A]), list([B])), list([B, A], {earlier: ['1']}));
  assert.deepStrictEqual(after(list([A]), list([A, B])), list([A, B]), 'the same attempt');
  assert.deepStrictEqual(after(list([B, A], {earlier: ['1']}), list([B])), list([B, A], {earlier: ['1']}));
  assert.deepStrictEqual(after(list([A]), list([B], {keyId: '1'.repeat(8)})), list([B], {keyId: '1'.repeat(8), lost: true}), 'another key');
  assert.deepStrictEqual(after(list([A]), list([A], {keyId: '1'.repeat(8)})), list([A], {keyId: '1'.repeat(8)}), 'another key, the same jobs');
  assert.deepStrictEqual(after(list([A]), list([B], {conclusion: 'success', notFailed: true})), list([A]), 'a success never over a failure');
  assert.deepStrictEqual(after(list([A], {notFailed: true, conclusion: 'success'}), list([B])), list([B]), 'a success\'s list is no failure');
  assert.deepStrictEqual(after(list([A]), {noJobs: true, conclusion: 'startup_failure', commit: 'c', createdAt: 't'}), list([A], {conclusion: 'startup_failure', earlier: ['1']}));
});

// (two writers of one process in one millisecond, as two threads can be)
test('a cache write\'s temp file is its own', () => {
  const root = tmp();
  const {writeFileSync} = fs;
  const now = Date.now;
  const temps = [];
  fs.writeFileSync = (file, ...rest) => { if (String(file).endsWith('.tmp')) temps.push(String(file)); return writeFileSync(file, ...rest); };
  Date.now = () => 1;
  try {
    for (let n = 1; n <= 2; n++) assert.strictEqual(writeCache('acme/widgets', {[n]: {jobId: n, signature: 'a'.repeat(64), commit: 'c', createdAt: 't'}}, root), true);
  } finally {
    fs.writeFileSync = writeFileSync;
    Date.now = now;
  }
  assert.strictEqual(new Set(temps).size, 2, temps.join());
});

// The cache is pruned on write to the newest runs any window can list
// (lib/window.js, newest first by GitHub's listing), ranked by run id (ids
// grow): a run older than that many newer runs is not listed again. A run
// written now, or listed now, is kept however old.
test('a write keeps the newest runs by id, with their jobs, and those listed or written now; an older one goes', () => {
  const {KEEP_RUNS} = require('../lib/cache');
  const root = tmp();
  const runs = {};
  for (let i = 1; i <= KEEP_RUNS + 5; i++) {
    // (a time that misleads: the newest by id is dated first, and one entry has none)
    const createdAt = i === KEEP_RUNS + 5 ? undefined : new Date(Date.UTC(2026, 0, 1) + (KEEP_RUNS + 5 - i) * 60000).toISOString();
    runs[i] = {failedJobs: [['a'.repeat(64), String(i * 10)]], keyId: 'abcdef01', conclusion: 'failure', commit: 'c', ...(createdAt ? {createdAt} : {createdAt: 'not a time'})};
    runs[`${i}/${i * 10}`] = {jobId: i * 10, signature: 'b'.repeat(64), algorithm: 'x', step: null, commit: 'c', ...(createdAt ? {createdAt} : {})};
  }
  seed(root, runs);
  const entry = {failedJobs: [], keyId: 'abcdef01', conclusion: 'success', commit: 'c', createdAt: '2026-01-01T00:00:00Z'};
  // (every entry well formed: the read keeps them all, so only the prune decides)
  assert.strictEqual(Object.keys(readCache('acme/widgets', root).runs).length, 2 * (KEEP_RUNS + 5));
  // (a new run, an old one written now, and run 2 still listed)
  assert.strictEqual(writeCache('acme/widgets', {[KEEP_RUNS + 6]: entry, 0: entry}, root, {listed: ['2', String(KEEP_RUNS + 6)]}), true);
  const after = JSON.parse(fs.readFileSync(fileOf(root), 'utf8')).runs;
  const runIds = [...new Set(Object.keys(after).map((k) => k.split('/')[0]))].map(Number).sort((a, b) => a - b);
  const kept = [0, 2, ...Array.from({length: KEEP_RUNS}, (_, i) => i + 7)];
  assert.deepStrictEqual(runIds, kept);
  for (const i of kept.filter((i) => i >= 2 && i <= KEEP_RUNS + 5)) assert.ok(after[`${i}/${i * 10}`] != null, `run ${i}'s job was dropped`);
  for (const i of [1, 3, 4, 5, 6]) assert.ok(after[i] == null && after[`${i}/${i * 10}`] == null, `run ${i} was kept`);
  // (a run id is ranked by its number, never by its text: 10 is newer than 9)
  assert.ok(after[KEEP_RUNS + 5] != null, 'the newest run, whose entries carry no readable time, was dropped');
});

test('the cache keeps as many runs as the largest window lists, which the schema bounds', () => {
  const {MAX_WINDOW} = require('../lib/window');
  assert.strictEqual(require('../lib/cache').KEEP_RUNS, MAX_WINDOW);
  assert.strictEqual(require('../lib/chain').MAX_WINDOW, MAX_WINDOW);
  // (the input's window field, by its path)
  const schema = require('../schema.json');
  assert.strictEqual(schema.triageService.ci_failure_triage.input.properties.window.maximum, MAX_WINDOW);
});
