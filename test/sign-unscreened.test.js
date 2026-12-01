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
const {ADDRESSES} = require('../lib/addresses');

const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const runOf = (id, m, lines) => ({id, conclusion: 'failure', at: at(m), jobs: [{id: id * 10, name: 'test (24)', step: 'Run npm test', log: runnerLog('Run npm test', lines)}]});
const fail = (detail) => ['FAIL docs/guide.md:339', detail, ''];
const home = (keyByte) => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
  fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, keyByte), {mode: 0o600});
  return dataRoot;
};
async function go(runs, dataRoot = home(7), {repo = 'acme/widgets', extract} = {}) {
  const ctx = makeCtx(world({runs}));
  if (extract != null) {
    const call = ctx.call;
    ctx.call = async (address, input) => {
      const r = await call(address, input);
      return address === ADDRESSES.extract && Array.isArray(input.steps) && input.steps.length > 0 ? extract(r, input) : r;
    };
  }
  const output = await triage({repo, window: 50, maxLogs: 20, ownerHint: true}, ctx, {dataRoot});
  return {output, dataRoot};
}
const cacheOf = (dataRoot, repo = 'acme__widgets') => fs.readFileSync(path.join(dataRoot, repo, 'fingerprints.json'), 'utf8');
const verdictOf = async (a, b) => (await go([runOf(30, 100, fail(a)), runOf(29, 99, fail(b))])).output.failed_jobs[0].history.verdict;

test('two failures that differ only in a name the screen withholds sign apart: new, not recurring; the name in neither the answer nor the cache', async () => {
  for (const [a, b, names] of [
    // (a module name the screen still withholds: three parts that don't read)
    ["  ModuleNotFoundError: No module named 'kqzxvbmw.kafkajs.pymysql'", "  ModuleNotFoundError: No module named 'hjtrlkq.kafkajs.pymysql'", ['kqzxvbmw', 'hjtrlkq']],
    ['  worker nqzvbx crashed', '  worker hjtrlk crashed', ['nqzvbx', 'hjtrlk']],
  ]) {
    const {output, dataRoot} = await go([runOf(30, 100, fail(a)), runOf(29, 99, fail(b))]);
    assert.strictEqual(output.failed_jobs[0].history.verdict, 'new', a);
    assert.ok(output.errors.some((e) => e.includes('<withheld>')), JSON.stringify(output.errors));
    for (const n of names) assert.ok(!JSON.stringify(output).includes(n) && !cacheOf(dataRoot).includes(n), n);
  }
});

// (error-patterns keeps a name it reads as one: a module a known message
// names, even with a part that doesn't read as a word, and an operating
// system's error code. The answer shows it, and two such failures sign
// apart)
for (const [a, b] of [
  ["  ModuleNotFoundError: No module named 'pymysql'", "  ModuleNotFoundError: No module named 'sqlalchemy'"],
  ["  Error: Cannot find module 'kqzxvbmw-client'", "  Error: Cannot find module 'hjtrlkqz-client'"],
  ["  Error: Cannot find module '@acme/kqzxvbmw-lib'", "  Error: Cannot find module '@acme/hjtrlkqz-lib'"],
  ['  npm error code ETXTBSY', '  npm error code EBADMSG'],
]) {
  test(`a name the screen reads is shown in the answer's errors, and two such failures sign apart: ${a.trim()}`, async () => {
    const {output} = await go([runOf(30, 100, fail(a)), runOf(29, 99, fail(b))]);
    assert.strictEqual(output.failed_jobs[0].history.verdict, 'new');
    assert.ok(output.errors.some((e) => e.includes(a.trim())), JSON.stringify(output.errors));
    assert.ok(!output.errors.some((e) => e.includes('<withheld>')), JSON.stringify(output.errors));
  });
}

test('a module name given as a relative path is withheld, never shown', async () => {
  const {output, dataRoot} = await go([runOf(30, 100, fail("  Error: Cannot find module './lib/kqzxvbmw-helper'")), runOf(29, 99, fail("  Error: Cannot find module './lib/hjtrlkq-helper'"))]);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'new');
  assert.ok(output.errors.some((e) => e.includes('<withheld>')), JSON.stringify(output.errors));
  for (const n of ['kqzxvbmw', 'hjtrlkq']) assert.ok(!JSON.stringify(output).includes(n) && !cacheOf(dataRoot).includes(n), n);
});

// A logger's record, read by the field error-patterns names: its message
// signed, never its time or pid
const rec = (o) => JSON.stringify({level: 50, ...o});

test('a logger\'s record signs its message: another time or pid reads recurring; a withheld word differing reads new; err.message too', async () => {
  const recVerdict = async (a, b) => (await go([runOf(30, 100, ['FAIL docs/guide.md:339', a, '']), runOf(29, 99, ['FAIL docs/guide.md:339', b, ''])])).output.failed_jobs[0].history.verdict;
  assert.strictEqual(await recVerdict(rec({time: 1700000000001, pid: 11, msg: 'worker crashed'}), rec({time: 1700000099999, pid: 42, msg: 'worker crashed'})), 'recurring');
  assert.strictEqual(await recVerdict(rec({time: 1, pid: 1, msg: 'worker nqzvbx crashed'}), rec({time: 2, pid: 2, msg: 'worker hjtrlk crashed'})), 'new');
  assert.strictEqual(await recVerdict(rec({time: 1, err: {message: 'Error: worker nqzvbx crashed'}}), rec({time: 2, err: {message: 'Error: worker nqzvbx crashed'}})), 'recurring');
  assert.strictEqual(await recVerdict(rec({time: 1, err: {message: 'Error: worker nqzvbx crashed'}}), rec({time: 2, err: {message: 'Error: worker hjtrlk crashed'}})), 'new');
});

test('a logger\'s record over 500 characters is signed as shown (the README\'s known limit): pinned as it is', async () => {
  const pad = 'p'.repeat(1000);
  const a = rec({time: 1, msg: 'Error: worker nqzvbx crashed', pad});
  const b = rec({time: 2, msg: 'Error: worker hjtrlk crashed', pad});
  const {output} = await go([runOf(30, 100, ['FAIL docs/guide.md:339', a, '']), runOf(29, 99, ['FAIL docs/guide.md:339', b, ''])]);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'recurring');
});

// An answer of error-patterns' with no source on a kept line, or one that
// doesn't resolve in what the pack handed it: never signed some other way --
// that log is refused, counted as not read (fail closed)
for (const [why, bad] of [
  ['no source', (l) => { delete l.source; }],
  ['a step out of range', (l) => { l.source = {step: 99}; }],
  ['an index out of range', (l) => { l.index = 9999; }],
  ['a record on a plain line', (l) => { l.source = {...l.source, record: 'msg'}; }],
  ['an unknown field', (l) => { l.source = {...l.source, record: 'time'}; }],
]) {
  test(`error-patterns' answer with ${why}: that log is refused and counted not read, never signed otherwise`, async () => {
    const line = '  could not connect to the queue';
    const extract = (r, input) => {
      if (!input.steps.some((s) => s.lines.some((l) => l.includes('older run')))) return r;
      const out = JSON.parse(JSON.stringify(r.output));
      for (const l of out.lines) bad(l);
      return {...r, output: out};
    };
    const {output} = await go([runOf(30, 100, fail(line)), runOf(29, 99, [...fail(line), 'older run'])], home(7), {extract});
    assert.ok(output.coverage.logsUnavailable.some((u) => u.runId === '29'), JSON.stringify(output.coverage));
  });
}

test('the signature is bound to the repository: the same failure in one home signs apart in two repositories', async () => {
  const runs = () => [runOf(30, 100, fail('  could not connect to the queue'))];
  const dataRoot = home(7);
  const one = (await go(runs(), dataRoot)).output.history.signature;
  const other = (await go(runs(), dataRoot, {repo: 'acme/gadgets'})).output.history.signature;
  assert.notStrictEqual(one, other);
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

test('an older entry\'s plain line hashes and signature leave the cache: a known line could be confirmed by them', async () => {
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
  const plainSignature = 'ab'.repeat(32);
  c.runs[`5/${jobKey.slice(3)}`] = {...c.runs[jobKey], algorithm: c.runs[jobKey].algorithm.replace(/\+src\d+/, ''), errorLineHashes: [plain], signature: plainSignature};
  fs.writeFileSync(file, JSON.stringify(c));
  await go([runOf(31, 101, fail(line)), ...runs()], dataRoot);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).runs['5'] != null, 'the older run is still kept');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(plain), 'a plain line hash left on disk');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(plainSignature), 'a plain signature left on disk');
});

test('the triaged run\'s own log with a line error-patterns can\'t place: the call is refused, PART_ANSWER_UNPLACED', async () => {
  const extract = (r) => ({...r, output: {...r.output, lines: r.output.lines.map((l) => ({...l, source: {step: 99}}))}});
  await assert.rejects(go([runOf(30, 100, fail('  could not connect to the queue'))], home(7), {extract}), (err) => err.code === 'PART_ANSWER_UNPLACED' && /reinstall the pack$/.test(err.message));
});

// Step names: error-patterns gives them screened, so two that differ only in a withheld value read alike; the pack
// signs its own, the names it handed in, at the positions error-patterns gives (failingStepSource, a line's
// source.step), as it signs a line's own text -- the signature, keyed (names.hash), the only place they reach.
// (a step header as the runner writes it -- the group line, the command echoed in cyan -- so ch-step-log-clean
// names the step by it)
const headerLog = (header, lines) => [`##[group]${header}`, `\x1b[36;1m${header.replace(/^Run /, '')}\x1b[0m`, '##[endgroup]', ...lines,
  '##[error]Process completed with exit code 1.'].map((l, i) => `2026-11-10T07:30:${String(i % 60).padStart(2, '0')}.0000000Z ${l}`).join('\n');
const stepRun = (id, m, stepName) => ({id, conclusion: 'failure', at: at(m), jobs: [{id: id * 10, name: 'deploy', step: stepName, log: headerLog(stepName, fail('  could not connect to the queue'))}]});
const mixed = (seed) => {
  const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const v = [...crypto.createHash('sha256').update(seed).digest()].slice(0, 24).map((b) => ALNUM[b % ALNUM.length]).join('');
  return `${v}Zq7`;
};

// (the jobs' signatures in the cache, by run)
const signaturesOf = (dataRoot) => Object.entries(JSON.parse(cacheOf(dataRoot)).runs).filter(([k]) => k.includes('/')).map(([k, e]) => [k.split('/')[0], e.signature]).sort();
test('two failures whose failing step names differ only in a value the screen withholds sign apart; the value never in the cache', async () => {
  const [a, b] = [mixed('step-a'), mixed('step-b')];
  const {output, dataRoot} = await go([stepRun(30, 100, `Run deploy --key ${a}`), stepRun(29, 99, `Run deploy --key ${b}`)]);
  const apart = signaturesOf(dataRoot);
  assert.strictEqual(apart.length, 2);
  assert.notStrictEqual(apart[0][1], apart[1][1], 'signed alike');
  for (const v of [a, b]) assert.ok(!cacheOf(dataRoot).includes(v), v);
  // (nowhere in the answer, its step names included)
  assert.ok(!JSON.stringify(output).includes(a), JSON.stringify(output).slice(0, 400));
  // (and one name alike, both times: signed alike)
  const again = await go([stepRun(30, 100, `Run deploy --key ${a}`), stepRun(29, 99, `Run deploy --key ${a}`)]);
  const alike = signaturesOf(again.dataRoot);
  assert.strictEqual(alike[0][1], alike[1][1]);
});

test('the signature\'s step names are the pack\'s own, at error-patterns\' positions: failingStep\'s and each line\'s', () => {
  const {forSign} = require('../lib/chain');
  const steps = [{name: 'Set up job', lines: ['ok']}, {name: 'Run deploy --key A1b2C3d4E5f6G7h8', lines: ['Error: x']}];
  const extracted = {failingStep: 'Run deploy --key <withheld>', failingStepSource: {step: 1}, truncated: false,
    lines: [{step: 'Run deploy --key <withheld>', index: 0, text: 'Error: x', kind: 'error', source: {step: 1}}]};
  const signed = forSign(extracted, steps);
  assert.strictEqual(signed.failingStep, 'Run deploy --key A1b2C3d4E5f6G7h8');
  assert.deepStrictEqual(signed.lines.map((l) => l.step), ['Run deploy --key A1b2C3d4E5f6G7h8']);
  assert.strictEqual(forSign({...extracted, failingStep: null, failingStepSource: null}, steps).failingStep, null);
});

test('error-patterns\' answer naming a failing step it gives no position for: that log is refused and counted not read', async () => {
  const extract = (r, input) => (!input.steps.some((st) => st.lines.some((l) => l.includes('older run'))) ? r
    : {...r, output: {...r.output, failingStepSource: null}});
  const {output} = await go([runOf(30, 100, fail('  could not connect')), runOf(29, 99, [...fail('  could not connect'), 'older run'])], home(7), {extract});
  assert.ok(output.coverage.logsUnavailable.some((u) => u.runId === '29'), JSON.stringify(output.coverage));
});

test('the triaged run\'s own log, its failing step given no position: the call is refused, PART_ANSWER_UNPLACED', async () => {
  const extract = (r) => ({...r, output: {...r.output, failingStepSource: null}});
  await assert.rejects(go([runOf(30, 100, fail('  could not connect to the queue'))], home(7), {extract}),
    (err) => err.code === 'PART_ANSWER_UNPLACED' && /a line or a failing step this pack can't place/.test(err.message) && /reinstall the pack$/.test(err.message));
});

// Two steps whose names screen alike are two steps: the first error, and the failing step's lines first, by
// error-patterns' position, never by the screened name
test('two steps whose names screen alike: the first error is the failing step\'s, by its position', () => {
  const {firstErrorOf} = require('../lib/chain');
  const S = 'Run deploy --key <withheld>';
  const lines = [{step: S, index: 0, text: 'Error: from the first deploy', kind: 'error', source: {step: 0}},
    {step: S, index: 0, text: 'Error: from the second deploy', kind: 'error', source: {step: 2}}];
  assert.strictEqual(firstErrorOf({failingStep: S, failingStepSource: {step: 2}, lines}), 'Error: from the second deploy');
  assert.strictEqual(firstErrorOf({failingStep: S, failingStepSource: {step: 0}, lines}), 'Error: from the first deploy');
});

// The answer's own step name (run.step, failed_jobs[].step): never a run step's command as GitHub names it. Read,
// it is error-patterns' screened name for the failed step; unread, a run step's label and a placeholder; a step
// given its own `name:` shows that name when its log isn't read. (The reviewer's repro.)
test('a value in a run step\'s command reaches no part of the answer, failed_jobs and run.step included: the log read (screened) or not (a placeholder)', async () => {
  const v = mixed('step-answer');
  const name = `Run deploy --key ${v}`;
  const read = (await go([stepRun(30, 100, name)])).output;
  assert.ok(!JSON.stringify(read).includes(v), JSON.stringify(read).slice(0, 600));
  assert.strictEqual(read.run.step, 'Run deploy --key <withheld>');
  assert.strictEqual(read.failed_jobs[0].step, 'Run deploy --key <withheld>');
  for (const log of ['expired', 'unavailable']) {
    const unread = {id: 29, conclusion: 'failure', at: at(99), jobs: [{id: 290, name: 'deploy', step: name, log}]};
    const {output} = await go([stepRun(30, 100, name), unread]);
    assert.ok(!JSON.stringify(output).includes(v), `${log}: ${JSON.stringify(output).slice(0, 600)}`);
  }
  // (the triaged job's own log unread: run.step and its job's step are the placeholder)
  const own = await go([{id: 30, conclusion: 'failure', at: at(100), jobs: [{id: 300, name: 'deploy', step: name, log: 'expired'}]}]);
  assert.ok(!JSON.stringify(own.output).includes(v), JSON.stringify(own.output).slice(0, 600));
  assert.deepStrictEqual([own.output.run.step, own.output.failed_jobs[0].step], ['Run (command not shown)', 'Run (command not shown)']);
});

// (a log of steps, in order: each a group header, a run step's command echoed in cyan; then a post step's cleanup)
const stepsLog = (steps) => steps.flatMap(([header, lines]) => [`##[group]${header}`, ...(header.startsWith('Run ') ? [`\x1b[36;1m${header.slice(4)}\x1b[0m`] : []), '##[endgroup]', ...lines])
  .concat('##[error]Process completed with exit code 1.', 'Post job cleanup.').map((l, i) => `2026-11-10T07:31:${String(i % 60).padStart(2, '0')}.0000000Z ${l}`).join('\n');
// (GitHub's steps as it lists them: Set up job, the job's, a post step, Complete job)
const listed = (...mine) => [{name: 'Set up job', conclusion: 'success'}, ...mine, {name: 'Post Run actions/checkout@v4', conclusion: 'success'}, {name: 'Complete job', conclusion: 'success'}];
const shownFor = async (job) => {
  const {output} = await go([{id: 30, conclusion: 'failure', at: at(100), jobs: [{id: 300, name: 'deploy', ...job}]}]);
  return [output.run.step, output.failed_jobs[0].step];
};
const QUEUE = fail('  could not connect to the queue');

test('a step given its own name: shown by that name when its log isn\'t read, or when error-patterns\' pick isn\'t GitHub\'s failed step; by error-patterns\' screened name when it is', async () => {
  assert.deepStrictEqual(await shownFor({step: 'Deploy to staging', log: 'expired'}), ['Deploy to staging', 'Deploy to staging']);
  // (GitHub's ran steps -- Set up job, the post step and Complete job aside -- against the log's command steps:
  // one each, so placed alike: confirmed)
  const one = {step: 'Deploy to staging', steps: listed({name: 'Deploy to staging', conclusion: 'failure'}), log: stepsLog([['Run ./deploy.sh staging', QUEUE]])};
  assert.deepStrictEqual(await shownFor(one), ['Run ./deploy.sh staging', 'Run ./deploy.sh staging']);
  // (two command steps in the log for GitHub's one: error-patterns guesses, unconfirmed: the name)
  const two = {step: 'Deploy to staging', steps: listed({name: 'Deploy to staging', conclusion: 'failure'}), log: stepsLog([['Run npm ci', ['npm ERR! warn']], ['Run ./deploy.sh staging', QUEUE]])};
  assert.deepStrictEqual(await shownFor(two), ['Deploy to staging', 'Deploy to staging']);
});

test('the second of two run steps of one name fails: placed by name, the j-th of it, and shown screened, its own lines first', async () => {
  const job = {step: 'Run npm test', steps: listed({name: 'Run npm test', conclusion: 'success'}, {name: 'Run npm test', conclusion: 'failure'}),
    log: stepsLog([['Run npm test', ['Error: an earlier, passing run said this']], ['Run npm test', QUEUE]])};
  const {output} = await go([{id: 30, conclusion: 'failure', at: at(100), jobs: [{id: 300, name: 'deploy', ...job}]}]);
  assert.deepStrictEqual([output.run.step, output.failed_jobs[0].step], ['Run npm test', 'Run npm test']);
  // (the failed step's own first error, never the passing one's)
  assert.strictEqual(output.failed_jobs[0].first_error, 'FAIL docs/guide.md:339');
});

test('a timed-out step, a later step failing: GitHub\'s failed step is the timed-out one, never the later one\'s screened name', async () => {
  const job = {step: 'Deploy', steps: listed({name: 'Deploy', conclusion: 'timed_out'}, {name: 'Upload logs', conclusion: 'failure'}),
    log: stepsLog([['Run ./deploy.sh', ['still waiting']], ['Run actions/upload-artifact@v4', QUEUE]])};
  assert.deepStrictEqual(await shownFor(job), ['Deploy', 'Deploy']);
});

test('an error-patterns older than rules 9 gives the header unscreened: never shown, the unread forms instead', async () => {
  const v = mixed('rules-8');
  const name = `Run deploy --key ${v}`;
  const extract = (r) => ({...r, output: {...r.output, rules: 8, failingStep: name, lines: r.output.lines.map((l) => ({...l, step: name}))}});
  const {output} = await go([{id: 30, conclusion: 'failure', at: at(100), jobs: [{id: 300, name: 'deploy', step: name, steps: listed({name, conclusion: 'failure'}), log: stepsLog([[name, QUEUE]])}]}], home(7), {extract});
  assert.deepStrictEqual([output.run.step, output.failed_jobs[0].step], ['Run (command not shown)', 'Run (command not shown)']);
});

test('a step GitHub marks timed out: never placed by error-patterns\' conclusions, so a run step shows the placeholder', async () => {
  const v = mixed('timed-out');
  const name = `Run deploy --key ${v}`;
  const job = {step: name, steps: listed({name, conclusion: 'timed_out'}), log: stepsLog([[name, QUEUE]])};
  const shown = await shownFor(job);
  assert.deepStrictEqual(shown, ['Run (command not shown)', 'Run (command not shown)']);
});

test('a run step whose command looks like an action\'s name, its ref not a version tag (a commit\'s 40 hex too): the placeholder', async () => {
  for (const name of ['Run tools/release@prod-token-abc', 'Run ./scripts/deploy.sh@prod', 'Run bin/push@main', `Run deploy/push@${'a1'.repeat(20)}`]) {
    assert.deepStrictEqual(await shownFor({step: name, log: 'expired'}), ['Run (command not shown)', 'Run (command not shown)'], name);
  }
  for (const name of ['Run actions/checkout@v4', 'Run actions/setup-node@v4.1.0', 'Run acme/tools/lint@v2']) {
    assert.deepStrictEqual(await shownFor({step: name, log: 'expired'}), [name, name], name);
  }
});

test('another failed job of the run whose log isn\'t read: a run step\'s command never shown', async () => {
  const v = mixed('second-job');
  const name = `Run deploy --key ${v}`;
  const r = {id: 30, conclusion: 'failure', at: at(100), jobs: [
    {id: 300, name: 'test', step: 'Run npm test', log: headerLog('Run npm test', fail('  could not connect to the queue'))},
    {id: 301, name: 'deploy', step: name, log: 'unavailable'}]};
  const {output} = await go([r]);
  assert.ok(!JSON.stringify(output).includes(v), JSON.stringify(output.failed_jobs));
  assert.strictEqual(output.failed_jobs.find((j) => j.job === 'deploy').step, 'Run (command not shown)');
});

