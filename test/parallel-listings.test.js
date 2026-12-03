'use strict';
require('./tmp-dirs');
// The window's other runs are listed for their failed jobs a few at a time
// (at most four calls at once), each batch within what is left of the
// budget, and accounted in run order once it settles: the same runs listed,
// the same calls, the same cache and verdicts as one at a time. A refusal
// GitHub gives for a rate limit (ch-access-github's details.rateLimited) stops
// every further GitHub call of the triage, as GitHub asks: the runs left are
// not compared (capHit), so no verdict can come of them. Only the access
// module's own codes, and the remote not answering, count a run as not
// compared; anything the runtime refuses fails the triage, named.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {CountinghouseError} = require('countinghouse/lib/countinghouse-error');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const run = (id, conclusion, m, extra = {}) => ({id, conclusion, at: at(m), ...extra});
const job = (id, log, extra = {}) => ({id, name: 'test (24)', step: 'Run npm test', log, ...extra});
const FAIL = (n) => runnerLog('Run npm test', [`✖ adds two numbers (${n}.1ms)`, `  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: ${n} !== ${n + 1}`, '      at TestContext.<anonymous> (/home/runner/work/w/w/test/add.test.js:7:10)']);
const refused = (text) => ({isError: true, content: [{type: 'text', text}]});
const TOO_MANY = (id) => `failed to list workflow jobs: GET https://github.invalid/repos/acme/widgets/actions/runs/${id}/jobs: 429 Too Many Requests []`;
const BAD_GATEWAY = (id) => `failed to list workflow jobs: GET https://github.invalid/repos/acme/widgets/actions/runs/${id}/jobs: 502 Bad Gateway []`;

// runs 30 (the triaged one) down to 19, each failed with one job of the same
// name; a success at the end
const runs = () => [...Array.from({length: 12}, (_, i) => run(30 - i, 'failure', 100 - i, {jobs: [job(300 - i * 10, FAIL(i % 3))]})), run(18, 'success', 80)];

// the world, its job listings answered after a delay, counted while in flight;
// answer(runId) may replace a listing's answer
function slow(gh, {answer = () => null, ms = 15} = {}) {
  let now = 0;
  const served = async (tool, args) => {
    if (tool === 'actions_list' && args.method === 'list_workflow_jobs') {
      now += 1;
      served.max = Math.max(served.max, now);
      served.order.push(args.resource_id);
      await new Promise((resolve) => setTimeout(resolve, ms));
      now -= 1;
      const own = answer(args.resource_id);
      if (own != null) { gh.seen.push({tool, args}); return own; }
    }
    return gh(tool, args);
  };
  served.max = 0;
  served.order = [];
  served.seen = gh.seen;
  return served;
}

async function go(github, input, {listAtOnce, wrap} = {}) {
  const ctx = makeCtx(github);
  if (wrap != null) { const call = ctx.call; ctx.call = (address, args) => wrap(address, args, call); }
  const dataRoot = tmp();
  // (one key for every run, so two caches can be compared byte for byte)
  fs.writeFileSync(path.join(dataRoot, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600});
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true, ...input}, ctx, {dataRoot, ...(listAtOnce == null ? {} : {listAtOnce})});
  return {output, ctx, dataRoot};
}
const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir, {recursive: true}).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
const callsOf = (seen) => seen.map((s) => JSON.stringify([s.tool, s.args])).sort();

test('the window\'s other runs are listed at most four at once', async () => {
  const gh = slow(world({runs: runs()}));
  await go(gh, {});
  assert.strictEqual(gh.order.length, 12, 'the triaged run and the eleven others, each listed once');
  assert.strictEqual(gh.max, 4);
});

test('a few at a time gives what one at a time gives: the same calls, cache and verdicts, failures and the budget included', async () => {
  for (const [maxLogs, failing] of [[20, []], [20, ['26', '23']], [6, ['29', '25', '24']], [3, ['29', '28', '27', '26']], [5, ['22', '21', '20', '19']]]) {
    const answer = (id) => (failing.includes(id) ? refused(BAD_GATEWAY(id)) : null);
    const one = slow(world({runs: runs()}), {answer});
    const few = slow(world({runs: runs()}), {answer});
    const a = await go(one, {maxLogs}, {listAtOnce: 1});
    const b = await go(few, {maxLogs});
    const label = JSON.stringify({maxLogs, failing});
    assert.strictEqual(one.max, 1, label);
    assert.deepStrictEqual(b.output, a.output, label);
    assert.deepStrictEqual(callsOf(few.seen), callsOf(one.seen), label);
    assert.deepStrictEqual(filesOf(b.dataRoot), filesOf(a.dataRoot), label);
  }
});

test('a listing refused for a rate limit stops every further GitHub call: the calls under way finish, the runs left are not compared', async () => {
  const gh = slow(world({runs: runs(), commits: {}}), {answer: (id) => (id === '26' ? refused(TOO_MANY(id)) : null)});
  const {output} = await go(gh, {});
  // the triaged run's listing, then the batch that met the limit (29-26); none after it
  assert.deepStrictEqual(gh.order, ['30', '29', '28', '27', '26']);
  const after = gh.seen.slice(gh.seen.findIndex((s) => s.args.resource_id === '26') + 1);
  assert.deepStrictEqual(after.filter((s) => s.tool !== 'actions_list' || s.args.method !== 'list_workflow_jobs').map((s) => s.tool), [], 'no log, no commit read after it');
  assert.strictEqual(output.coverage.capHit, true);
  assert.deepStrictEqual(output.coverage.logsUnavailable, [{runId: '26', job: '(jobs unavailable)', code: 'REMOTE_FAILED'}]);
  assert.strictEqual(output.failed_jobs[0].history.verdict, 'unknown');
  assert.strictEqual(output.owner_hint, null, 'no commit asked for');
});

// (a rate limit wins over GitHub's status in the access part's reading: a 5xx
// whose text names one is a rate limit, details.rateLimited, and stops the calls)
test('a listing refused with a 502 that names a rate limit stops every further GitHub call too', async () => {
  const limited502 = (id) => `failed to list workflow jobs: GET https://github.invalid/repos/acme/widgets/actions/runs/${id}/jobs: 502 Bad Gateway: API rate limit exceeded []`;
  const gh = slow(world({runs: runs(), commits: {}}), {answer: (id) => (id === '26' ? refused(limited502(id)) : null)});
  const {output} = await go(gh, {});
  assert.deepStrictEqual(gh.order, ['30', '29', '28', '27', '26']);
  const after = gh.seen.slice(gh.seen.findIndex((s) => s.args.resource_id === '26') + 1);
  assert.deepStrictEqual(after.filter((s) => s.tool !== 'actions_list' || s.args.method !== 'list_workflow_jobs').map((s) => s.tool), [], 'no log, no commit read after it');
  assert.strictEqual(output.coverage.capHit, true);
});

test('a history log refused for a rate limit stops every further GitHub call too', async () => {
  const gh = world({runs: runs()});
  const limited = async (tool, args) => (tool === 'get_job_logs' && String(args.job_id) === '280'
    ? (gh.seen.push({tool, args}), refused(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/280/logs: 429 Too Many Requests []`))
    : gh(tool, args));
  limited.seen = gh.seen;
  // (one at a time, nothing after it; a few at a time, only the log reads
  // started with it, at most three, finish)
  for (const listAtOnce of [1, 4]) {
    gh.seen.length = 0;
    const {output} = await go(limited, {}, {listAtOnce});
    const i = gh.seen.findIndex((s) => s.tool === 'get_job_logs' && String(s.args.job_id) === '280');
    assert.ok(i > 0);
    const after = gh.seen.slice(i + 1).map((s) => s.tool);
    if (listAtOnce === 1) assert.deepStrictEqual(after, [], 'nothing asked of GitHub after it');
    else assert.ok(after.length <= 3 && after.every((t) => t === 'get_job_logs'), JSON.stringify(after));
    assert.strictEqual(output.coverage.capHit, true);
    // what was read stands (run 29 failed the same way: the signature has no
    // numbers), and every run left counts as not compared: never "new"
    const h = output.failed_jobs[0].history;
    assert.deepStrictEqual([h.verdict, h.count, h.notCompared], ['recurring', 2, 10], String(listAtOnce));
  }
});

test('a listing the remote does not answer (REMOTE_TIMEOUT, REMOTE_UNREACHABLE) counts its run as not compared, as GitHub\'s refusal does', async () => {
  for (const code of ['REMOTE_TIMEOUT', 'REMOTE_UNREACHABLE']) {
    const gh = world({runs: runs()});
    const wrap = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '27' ? Promise.reject(new CountinghouseError(code)) : call(address, args));
    const {output} = await go(gh, {}, {wrap});
    assert.deepStrictEqual(output.coverage.logsUnavailable, [{runId: '27', job: '(jobs unavailable)', code}], code);
  }
});

test('anything the runtime refuses of a listing or a history log fails the triage, named, never "not compared"', async () => {
  // (UPSTREAM_ERROR: no code the access module raises -- older tests faked a
  // failed listing with it; it is a fault, never "not compared")
  for (const [code, where] of [['VALIDATION_TIMEOUT', 'failedJobs'], ['RUNTIME_BUSY', 'failedJobs'], ['UPSTREAM_ERROR', 'failedJobs'], ['DEVICE_INVOKE_EXCEPTION', 'failedJobs'], ['VALIDATION_TIMEOUT', 'jobLog'], ['RUNTIME_BUSY', 'jobLog'], ['DEVICE_INVOKE_EXCEPTION', 'jobLog']]) {
    const gh = world({runs: runs()});
    const wrap = (address, args, call) => {
      if (where === 'failedJobs' && address.endsWith('githubService.failedJobs') && args.runId === '27') return Promise.reject(new CountinghouseError(code));
      if (where === 'jobLog' && address.endsWith('githubService.jobLog') && args.jobId === '280') return Promise.reject(new CountinghouseError(code));
      return call(address, args);
    };
    await assert.rejects(go(gh, {}, {wrap}), (err) => err.code === code, `${code} on ${where}`);
  }
});

test('the summary says a limit was reached, whichever stopped the reading: logs, listings, the 50 unavailable, a rate limit', async () => {
  const LINE = '; a limit was reached, so some logs or job lists were not read';
  const many = (n) => [...Array.from({length: n}, (_, i) => run(200 - i, 'failure', 300 - i, {jobs: [job(2000 - i * 10, FAIL(i % 3))]})), run(18, 'success', 80)];
  const cases = [
    ['max_logs, logs', world({runs: runs()}), {maxLogs: 2}],
    ['max_logs, listings', world({runs: many(30)}), {maxLogs: 5}],
    ['the 50 unavailable', slow(world({runs: many(60)}), {ms: 1, answer: (id) => (id !== '200' ? refused(BAD_GATEWAY(id)) : null)}), {window: 100, maxLogs: 50}],
    ['a rate limit', slow(world({runs: runs()}), {ms: 1, answer: (id) => (id === '26' ? refused(TOO_MANY(id)) : null)}), {}]
  ];
  for (const [cause, gh, input] of cases) {
    const {output} = await go(gh, input);
    assert.strictEqual(output.coverage.capHit, true, cause);
    assert.ok(output.summary.includes(LINE), `${cause}: ${output.summary}`);
  }
  const {output} = await go(world({runs: runs()}), {});
  assert.strictEqual(output.coverage.capHit, false);
  assert.ok(!output.summary.includes('a limit was reached'), output.summary);
});

test('every refusal from GitHub\'s side counts as not compared: a run of too many jobs, an answer over the remote bound or not MCP', async () => {
  for (const [code, where] of [['JOBS_INCOMPLETE', 'failedJobs'], ['REMOTE_RESULT_TOO_LARGE', 'failedJobs'], ['REMOTE_PROTOCOL', 'failedJobs'], ['REMOTE_RESULT_TOO_LARGE', 'jobLog'], ['REMOTE_PROTOCOL', 'jobLog']]) {
    const gh = world({runs: runs()});
    const wrap = (address, args, call) => {
      if (where === 'failedJobs' && address.endsWith('githubService.failedJobs') && args.runId === '27') return Promise.reject(new CountinghouseError(code));
      if (where === 'jobLog' && address.endsWith('githubService.jobLog') && args.jobId === '280') return Promise.reject(new CountinghouseError(code));
      return call(address, args);
    };
    const {output} = await go(gh, {}, {wrap});
    assert.deepStrictEqual(output.coverage.logsUnavailable, [where === 'failedJobs' ? {runId: '27', job: '(jobs unavailable)', code} : {runId: '28', job: 'test (24)', code}], `${code} on ${where}`);
  }
});

test('after a rate limit in a batch, what the rest of that batch met is never a fault: those calls would not have been made one at a time', async () => {
  const gh = world({runs: runs()});
  const limited = slow(gh, {answer: (id) => (id === '27' ? refused(TOO_MANY(id)) : null)});
  const wrap = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '26' ? Promise.reject(new CountinghouseError('VALIDATION_TIMEOUT')) : call(address, args));
  const {output} = await go(limited, {}, {wrap});
  assert.strictEqual(output.coverage.capHit, true);
  assert.ok(output.coverage.logsUnavailable.some((u) => u.runId === '27'), JSON.stringify(output.coverage.logsUnavailable));
});

test('a rate limit met reading the owner hint\'s commits gives the hint\'s stated absence, and says no limit of the logs and lists', async () => {
  const gh = world({runs: [run(30, 'failure', 100, {jobs: [job(300, FAIL(1))]}), run(29, 'failure', 99, {jobs: [job(290, FAIL(1))]})]});
  const limited = async (tool, args) => (tool === 'list_commits' ? (gh.seen.push({tool, args}), refused('failed to list commits: GET https://github.invalid/repos/acme/widgets/commits: 429 Too Many Requests []')) : gh(tool, args));
  limited.seen = gh.seen;
  // (one at a time, one commit asked for and none after the limit; a few at a
  // time, the same answer, with at most three more already under way)
  for (const listAtOnce of [1, 4]) {
    gh.seen.length = 0;
    const {output} = await go(limited, {}, {listAtOnce});
    const asked = gh.seen.filter((s) => s.tool === 'list_commits').length;
    // (a few at a time: the two commits started together, before the limit answered -- never one after it)
    if (listAtOnce === 1) assert.strictEqual(asked, 1, 'one commit asked for, none after the limit');
    else assert.strictEqual(asked, 2, String(asked));
    assert.deepStrictEqual(output.owner_hint, {logins: [], why: ["No owner hint: GitHub answered reading a commit's author with a rate limit, so the hint would be incomplete."]});
    assert.strictEqual(output.coverage.capHit, false);
    assert.ok(!output.summary.includes('a limit was reached'), output.summary);
  }
});

test('a commit read the runtime refuses is said in owner_hint, never a silent gap; the access module\'s own refusals keep the best effort', async () => {
  const two = () => world({runs: [run(30, 'failure', 100, {jobs: [job(300, FAIL(1))]}), run(29, 'failure', 99, {jobs: [job(290, FAIL(1))]})]});
  const counting = (fail) => {
    const n = {reads: 0, hints: 0};
    const wrap = (address, args, call) => {
      if (address.endsWith('githubService.runCommits')) { n.reads += 1; return Promise.reject(fail()); }
      if (address.endsWith('ownerService.hint')) n.hints += 1;
      return call(address, args);
    };
    return {n, wrap};
  };
  for (const code of ['VALIDATION_TIMEOUT', 'RUNTIME_BUSY']) {
    // (one at a time: no read after it; a few at a time, the same answer, and at
    // most three more reads, all started before it was known)
    for (const listAtOnce of [1, 4]) {
      const {n, wrap} = counting(() => new CountinghouseError(code));
      const {output} = await go(two(), {}, {wrap, listAtOnce});
      assert.deepStrictEqual(output.owner_hint, {logins: [], why: [`No owner hint: reading a commit's author was refused by the runtime (${code}), so the hint would be incomplete.`]}, code);
      if (listAtOnce === 1) assert.deepStrictEqual(n, {reads: 1, hints: 0}, `${code}: no read after it, and no hint asked for`);
      else assert.deepStrictEqual(n, {reads: 2, hints: 0}, `${code}: the two commits started together, none after it`);
    }
  }
  // (the access module's own: a commit not there, or one it refuses as
  // input, is no login, as before; the other commits are still read)
  for (const code of ['COMMIT_NOT_FOUND', 'INPUT_REJECTED']) {
    const {n, wrap} = counting(() => Object.assign(new CountinghouseError(code), {details: {}}));
    const {output} = await go(two(), {}, {wrap});
    assert.deepStrictEqual(output.owner_hint, {logins: [], why: []}, code);
    assert.deepStrictEqual(n, {reads: 2, hints: 1}, code);
  }
  // (an error with no code is the chain's own fault, never a refusal: it fails the call)
  const {wrap} = counting(() => new TypeError('a fault of the chain'));
  await assert.rejects(go(two(), {}, {wrap}), (err) => err instanceof TypeError);
});

// (error-patterns 0.3.1 and failure-signature 0.2.2 through the whole chain)
const runOf = (id, m, lines) => run(id, 'failure', m, {jobs: [job(id * 10, runnerLog('Run npm test', lines))]});

test('node\'s far comparison is shown among the values, and a secret on either side of it comes out redacted', async () => {
  // (a GitHub token's shape, built here: never written whole in this file)
  const token = ['gh', 'p_', 'Zq7'.repeat(12)].join('');
  const message = Array.from({length: 40}, (_, i) => `  diagnosis line ${i}: the daemon was running`);
  const lines = ['✖ the shared runtime (44394.95ms)', '  AssertionError [ERR_ASSERTION]: FAIL a loosening is refused', ...message, '', `  '${token}' !== ''`, '', '      at TestContext.<anonymous> (/home/runner/work/x/test/acceptance.test.js:452:10)'];
  const {output} = await go(world({runs: [runOf(30, 100, lines)]}), {});
  const text = JSON.stringify(output);
  assert.ok(!text.includes(token), 'the token never reaches the answer');
  assert.ok(output.errors.some((e) => typeof e === 'string' && e.includes('<githubToken>') && e.includes('!==')), JSON.stringify(output.errors).slice(0, 800));
});

test('a FAIL\'s message that differs only in what changes per run keeps a failure recurring; a random word or temp name does not (known limits)', async () => {
  const fail = (detail) => ['FAIL docs/guide.md:339', detail, ''];
  for (const [a, b] of [['  timeout after 30s', '  timeout after 31.2s'], ['  connection refused 127.0.0.1:43121', '  connection refused 127.0.0.1:51877'],
    ['  request 7f3a9c2e failed', '  request a81b4d07 failed']]) {
    const {output} = await go(world({runs: [runOf(30, 100, fail(a)), runOf(29, 99, fail(b))]}), {});
    assert.strictEqual(output.failed_jobs[0].history.verdict, 'recurring', a);
  }
  // (a word with no vowel: the screen withholds it in what is shown, but the
  // pack signs the unscreened text, so two failures that differ only in one
  // are two failures -- new, as before the screen; test/sign-unscreened.test.js)
  const plain = await go(world({runs: [runOf(30, 100, fail('  worker nqzvbx crashed')), runOf(29, 99, fail('  worker hjtrlk crashed'))]}), {});
  assert.strictEqual(plain.output.failed_jobs[0].history.verdict, 'new');
  // (the known limits, shared with every error line: a random word, and a
  // generated temp file's name)
  for (const [a, b] of [['  worker banoki crashed', '  worker tilemu crashed'], ['  could not run /tmp/tmpjg271vyh.py', '  could not run /tmp/tmpab12cd3e.py']]) {
    const {output} = await go(world({runs: [runOf(30, 100, fail(a)), runOf(29, 99, fail(b))]}), {});
    assert.strictEqual(output.failed_jobs[0].history.verdict, 'new', a);
  }
});


test('an answer that is no MCP answer (REMOTE_PROTOCOL, what a 429 at the transport becomes) stops the GitHub calls as a rate limit does', async () => {
  const gh = slow(world({runs: runs()}), {ms: 1});
  const wrap = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '28' ? Promise.reject(new CountinghouseError('REMOTE_PROTOCOL')) : call(address, args));
  const {output} = await go(gh, {}, {wrap});
  assert.deepStrictEqual(gh.order, ['30', '29', '27', '26'], 'the batch under way (29-26) and nothing after it');
  assert.strictEqual(output.coverage.capHit, true);
  assert.ok(output.coverage.logsUnavailable.some((u) => u.runId === '28'));
  assert.strictEqual(gh.seen.filter((s) => s.tool === 'get_job_logs').length, 1, 'only the triaged job\'s own log');
});

test('an older run\'s answer the runtime refuses as output (shape, size) counts it as not compared; a crash of the hop still fails named', async () => {
  for (const [code, where] of [['OUTPUT_DATA_VALIDATION_FAIL', 'failedJobs'], ['OUTPUT_TOO_LARGE', 'failedJobs'], ['OUTPUT_DATA_VALIDATION_FAIL', 'jobLog'], ['OUTPUT_TOO_LARGE', 'jobLog']]) {
    const wrap = (address, args, call) => {
      if (where === 'failedJobs' && address.endsWith('githubService.failedJobs') && args.runId === '27') return Promise.reject(new CountinghouseError(code));
      if (where === 'jobLog' && address.endsWith('githubService.jobLog') && args.jobId === '280') return Promise.reject(new CountinghouseError(code));
      return call(address, args);
    };
    const {output} = await go(world({runs: runs()}), {}, {wrap});
    assert.deepStrictEqual(output.coverage.logsUnavailable, [where === 'failedJobs' ? {runId: '27', job: '(jobs unavailable)', code} : {runId: '28', job: 'test (24)', code}], `${code} on ${where}`);
  }
});

test('after a rate limit, an error with no code is still the chain\'s fault; a runtime refusal before the limit in the same batch still fails named', async () => {
  const limit27 = () => slow(world({runs: runs()}), {ms: 1, answer: (id) => (id === '27' ? refused(TOO_MANY(id)) : null)});
  const after = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '26' ? Promise.reject(new TypeError('a fault of the chain')) : call(address, args));
  await assert.rejects(go(limit27(), {}, {wrap: after}), (err) => err instanceof TypeError);
  const before = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '28' ? Promise.reject(new CountinghouseError('VALIDATION_TIMEOUT')) : call(address, args));
  await assert.rejects(go(limit27(), {}, {wrap: before}), (err) => err.code === 'VALIDATION_TIMEOUT');
  // (and a runtime refusal after the limit in the batch: its run is not compared, the verdict stands)
  const later = (address, args, call) => (address.endsWith('githubService.failedJobs') && args.runId === '26' ? Promise.reject(new CountinghouseError('VALIDATION_TIMEOUT')) : call(address, args));
  const {output} = await go(limit27(), {}, {wrap: later});
  assert.deepStrictEqual(output.coverage.logsUnavailable.map((u) => u.runId), ['27', '26']);
  assert.notStrictEqual(output.failed_jobs[0].history.verdict, 'new');
});

test('a module\'s own refusal of a commit read, whatever its code, keeps the best effort; only the runtime\'s is stated', async () => {
  const two = () => world({runs: [run(30, 'failure', 100, {jobs: [job(300, FAIL(1))]}), run(29, 'failure', 99, {jobs: [job(290, FAIL(1))]})]});
  const wrap = (address, args, call) => (address.endsWith('githubService.runCommits') ? Promise.reject(CountinghouseError.module('SOMETHING_NEW', 'a code this pack does not know', {})) : call(address, args));
  const {output} = await go(two(), {}, {wrap});
  assert.deepStrictEqual(output.owner_hint, {logins: [], why: []});
});

test('a few at a time equals one at a time on a warm cache and with several failed jobs', async () => {
  const several = () => [...Array.from({length: 10}, (_, i) => run(40 - i, 'failure', 200 - i, {jobs: [job(4000 - i * 10, FAIL(i % 2)), job(4001 - i * 10, FAIL(9), {name: 'lint'})]})), run(18, 'success', 80)];
  for (const make of [runs, several]) {
    const root = (dir) => { fs.writeFileSync(path.join(dir, '.pack-key'), Buffer.alloc(32, 7), {mode: 0o600}); return dir; };
    const warmA = root(tmp()); const warmB = root(tmp());
    // (warm both caches with a first triage of an older window)
    for (const dir of [warmA, warmB]) await triage({repo: 'acme/widgets', window: 6, maxLogs: 20, ownerHint: true}, makeCtx(world({runs: make().slice(4)})), {dataRoot: dir, listAtOnce: 1});
    const one = slow(world({runs: make()}), {ms: 1}); const few = slow(world({runs: make()}), {ms: 1});
    const a = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true}, makeCtx(one), {dataRoot: warmA, listAtOnce: 1});
    const b = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: true}, makeCtx(few), {dataRoot: warmB});
    assert.deepStrictEqual(b, a);
    assert.deepStrictEqual(callsOf(few.seen), callsOf(one.seen));
    assert.deepStrictEqual(filesOf(warmB), filesOf(warmA));
  }
});
