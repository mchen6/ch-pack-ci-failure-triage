'use strict';
require('./tmp-dirs');
// A flaky verdict carries its evidence, so a reader can weigh it: each job's
// history has ch-step-dedupe's evidence (the run of the same commit that
// passed, or the branch where it alternated, its name given back), and the
// summary says it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Ajv2020 = require('ajv/dist/2020');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const {triage, summaries} = require('../lib/chain');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-flaky-'));
const at = (m) => `2026-11-10T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00Z`;
const run = (id, m, jobs, extra = {}) => ({id, conclusion: 'failure', at: at(m), branch: 'b', jobs, ...extra});
const ok = (id, m, extra = {}) => ({id, conclusion: 'success', at: at(m), branch: 'b', ...extra});
const FMT = runnerLog('Run cargo fmt', ['Diff in src/a.rs at line 3:', '##[error]formatting differs']);
let nextJob = 7000;
const job = (name, log) => ({id: nextJob++, name, step: 'Test', log});
const validOutput = new Ajv2020({strict: false, allErrors: true}).compile(require('../schema.json').triageService.ci_failure_triage.output);
const go = async(gh, input = {}, dataRoot = tmp()) => {
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, makeCtx(gh), {dataRoot});
  assert.ok(validOutput(output), JSON.stringify(validOutput.errors));
  return output;
};
const S = 'c0ffee0000000000000000000000000000000000';

test('one flaky job on a commit that passed: its evidence, and the summary says the run that passed', async() => {
  const output = await go(world({runs: [run(3, 30, [job('lint', FMT)], {sha: S}), ok(2, 20, {sha: S})]}), {runId: '3'});
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'flaky');
  assert.deepStrictEqual(h.evidence, {rule: 'same-commit-passed', commit: S, passed: [{runId: '2', createdAt: at(20)}]});
  assert.ok(output.summary.includes('; flaky: a run on the same commit (c0ffee0) passed (run 2, 2026-11-10), so the same code passed in one run and failed this way in another'), output.summary);
});

test('one flaky job that alternated on a branch: the branch given back by name, and said', async() => {
  const fx = {branch: 'feature/x'};
  const output = await go(world({runs: [run(5, 50, [job('lint', FMT)], fx), ok(4, 40, fx), run(3, 30, [job('lint', FMT)], fx), ok(2, 20, fx), run(1, 10, [job('lint', FMT)], fx)]}), {runId: '5'});
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'flaky');
  assert.deepStrictEqual(h.evidence, {rule: 'alternated', branch: 'feature/x', times: 4});
  // (the branch, which a pull request names, stays in the evidence: never quoted in the summary)
  assert.ok(output.summary.includes('; flaky: on one branch (named in its evidence) runs failing this way and passing runs alternated 4 times'), output.summary);
  assert.ok(!output.summary.includes('feature/x'), output.summary);
});

test('several flaky jobs sharing the evidence: "N flaky (the same commit passed in run X)"', async() => {
  const output = await go(world({runs: [run(3, 30, [job('lint', FMT), job('fmt', FMT)], {sha: S}), ok(2, 20, {sha: S})]}), {runId: '3'});
  assert.ok(output.summary.includes('2 flaky (a run on the same commit, c0ffee0, passed: run 2)'), output.summary);
  for (const j of output.failed_jobs) assert.strictEqual(j.history.evidence.rule, 'same-commit-passed');
});

test('the several-jobs forms: differing runs, mixed rules, never one job\'s run for all', () => {
  const coverage = {logsExpired: 0, logsTruncated: 0, logsUnavailable: [], capHit: false, historyRebuilt: false};
  const same = (runId, commit = S) => ({history: {verdict: 'flaky', why: null, evidence: {rule: 'same-commit-passed', commit, passed: [{runId, createdAt: at(1)}]}}});
  const alt = {history: {verdict: 'flaky', why: null, evidence: {rule: 'alternated', branch: 'b', times: 2}}};
  assert.ok(summaries.several([same('2'), same('7')], 10, coverage).includes("2 flaky (for each, a run on the commit it failed on passed; see each job's evidence)"));
  assert.ok(summaries.several([same('2'), alt], 10, coverage).includes("2 flaky (see each job's evidence)"));
  assert.ok(summaries.several([same('2'), same('2')], 10, coverage).includes('2 flaky (a run on the same commit, c0ffee0, passed: run 2)'));
});

test('the one-job forms: the short one where the full one won\'t fit, and a branch not known', () => {
  const big = {logsExpired: 5000, logsTruncated: 5000, logsUnavailable: Array.from({length: 50}, () => ({})), capHit: true, historyRebuilt: true};
  const long = '9'.repeat(11);
  const h = {verdict: 'flaky', count: 2, runIds: ['1', '9'], firstSeen: {runId: '1', commit: S, createdAt: at(1)}, lastSeen: {runId: '9', commit: S, createdAt: at(9)}, why: null,
    evidence: {rule: 'same-commit-passed', commit: S, passed: [{runId: long, createdAt: at(2)}]}};
  const s = summaries.flaky('s', h, 100, big);
  assert.ok(s.length <= 520 && !s.includes('\u2026'), s);
  assert.ok(s.includes(`; flaky: a run on the same commit (c0ffee0) passed (run ${long});`), s);
  const noBranch = {...h, evidence: {rule: 'alternated', branch: null, times: 3}};
  assert.ok(summaries.flaky('s', noBranch, 10, {logsExpired: 0, logsTruncated: 0, logsUnavailable: [], capHit: false, historyRebuilt: false}).includes('; flaky: on one branch runs failing this way and passing runs alternated 3 times.'));
});

test('the schema ties evidence to the flaky verdict', () => {
  const items = require('../schema.json').triageService.ci_failure_triage.output.oneOf[0].properties.failed_jobs.anyOf.find((x) => x.type === 'array').items;
  const v = new Ajv2020({strict: false}).compile(items);
  const base = {job: 'j', step: null, first_error: null, history: {verdict: 'new', count: 1, runIds: ['1'], firstSeen: null, lastSeen: null, notCompared: 0, why: null}};
  assert.strictEqual(v({...base, history: {...base.history, evidence: {rule: 'alternated', branch: 'b', times: 2}}}), false, 'evidence on new');
  assert.strictEqual(v({...base, history: {...base.history, verdict: 'flaky', evidence: {rule: 'alternated', branch: 'b', times: 2}}}), true, JSON.stringify(v.errors));
});

test('the branch in the evidence is screened as every branch is: an address withheld, one emptied is none, cut to 120', async() => {
  const {WITHHELD} = require('../lib/address');
  const runsOn = (branch) => {
    const on = {branch};
    return [run(5, 50, [job('lint', FMT)], on), ok(4, 40, on), run(3, 30, [job('lint', FMT)], on), ok(2, 20, on), run(1, 10, [job('lint', FMT)], on)];
  };
  // (a fullwidth at sign: redaction keeps it, the address screen does not)
  const addressed = await go(world({runs: runsOn('x/bob\uff20corp.example')}), {runId: '5'});
  assert.strictEqual(addressed.failed_jobs[0].history.evidence.branch, WITHHELD);
  const cut = await go(world({runs: runsOn(`feature/${'x'.repeat(300)}`)}), {runId: '5'});
  assert.ok(cut.failed_jobs[0].history.evidence.branch.length <= 120, String(cut.failed_jobs[0].history.evidence.branch.length));
  // (no branch at all: none)
  const none = await go(world({runs: runsOn('')}), {runId: '5'});
  assert.strictEqual(none.failed_jobs[0].history.evidence.branch, null);
  assert.ok(none.summary.includes('; flaky: on one branch runs failing this way and passing runs alternated'), none.summary);
});

test('a run that passed on its re-run, end to end over two calls: marked rerun, and its date not said', async() => {
  const dataRoot = tmp();
  // (call 1: run 5 on S fails lint; cached)
  await go(world({runs: [run(5, 50, [job('lint', FMT)], {sha: S}), ok(1, 10)]}), {runId: '5'}, dataRoot);
  // (call 2: run 5 passed at attempt 2; run 8 on S fails lint the same way)
  const output = await go(world({runs: [run(8, 80, [job('lint', FMT)], {sha: S}), ok(5, 50, {sha: S, attempt: 2}), ok(1, 10)]}), {runId: '8'}, dataRoot);
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'flaky', JSON.stringify(h));
  assert.deepStrictEqual(h.evidence.passed[0], {runId: '5', createdAt: at(50), rerun: true});
  assert.ok(output.summary.includes('; flaky: a run on the same commit (c0ffee0) passed (run 5), so the same code passed in one run and failed this way in another'), output.summary);
});

test('a pass at a later attempt with no rerun mark: no date; at attempt 1, the date kept', async() => {
  const later = await go(world({runs: [run(3, 30, [job('lint', FMT)], {sha: S}), ok(2, 20, {sha: S, attempt: 2})]}), {runId: '3'});
  assert.ok(later.summary.includes('; flaky: a run on the same commit (c0ffee0) passed (run 2), so the same code'), later.summary);
  const first = await go(world({runs: [run(3, 30, [job('lint', FMT)], {sha: S}), ok(2, 20, {sha: S, attempt: 1})]}), {runId: '3'});
  assert.ok(first.summary.includes('passed (run 2, 2026-11-10), so the same code'), first.summary);
});
