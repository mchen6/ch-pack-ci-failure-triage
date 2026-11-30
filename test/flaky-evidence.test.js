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
const go = async(gh, input = {}) => {
  const output = await triage({repo: 'acme/widgets', window: 50, maxLogs: 20, ownerHint: false, ...input}, makeCtx(gh), {dataRoot: tmp()});
  assert.ok(validOutput(output), JSON.stringify(validOutput.errors));
  return output;
};
const S = 'c0ffee0000000000000000000000000000000000';

test('one flaky job on a commit that passed: its evidence, and the summary says the run that passed', async() => {
  const output = await go(world({runs: [run(3, 30, [job('lint', FMT)], {sha: S}), ok(2, 20, {sha: S})]}), {runId: '3'});
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'flaky');
  assert.deepStrictEqual(h.evidence, {rule: 'same-commit-passed', commit: S, passed: [{runId: '2', createdAt: at(20)}]});
  assert.ok(output.summary.includes('; flaky: the same commit (c0ffee0) passed in run 2 (2026-11-10), so the same code both passed and failed here'), output.summary);
});

test('one flaky job that alternated on a branch: the branch given back by name, and said', async() => {
  const fx = {branch: 'feature/x'};
  const output = await go(world({runs: [run(5, 50, [job('lint', FMT)], fx), ok(4, 40, fx), run(3, 30, [job('lint', FMT)], fx), ok(2, 20, fx), run(1, 10, [job('lint', FMT)], fx)]}), {runId: '5'});
  const h = output.failed_jobs[0].history;
  assert.strictEqual(h.verdict, 'flaky');
  assert.deepStrictEqual(h.evidence, {rule: 'alternated', branch: 'feature/x', times: 4});
  // (the branch, which a pull request names, stays in the evidence: never quoted in the summary)
  assert.ok(output.summary.includes('; flaky: this job switched between failing this way and passing 4 times on one branch (named in its evidence)'), output.summary);
  assert.ok(!output.summary.includes('feature/x'), output.summary);
});

test('several flaky jobs sharing the evidence: "N flaky (the same commit passed in run X)"', async() => {
  const output = await go(world({runs: [run(3, 30, [job('lint', FMT), job('fmt', FMT)], {sha: S}), ok(2, 20, {sha: S})]}), {runId: '3'});
  assert.ok(output.summary.includes('2 flaky (the same commit passed in run 2)'), output.summary);
  for (const j of output.failed_jobs) assert.strictEqual(j.history.evidence.rule, 'same-commit-passed');
});

test('the several-jobs forms: differing runs, mixed rules, never one job\'s run for all', () => {
  const coverage = {logsExpired: 0, logsTruncated: 0, logsUnavailable: [], capHit: false, historyRebuilt: false};
  const same = (runId, commit = S) => ({history: {verdict: 'flaky', why: null, evidence: {rule: 'same-commit-passed', commit, passed: [{runId, createdAt: at(1)}]}}});
  const alt = {history: {verdict: 'flaky', why: null, evidence: {rule: 'alternated', branch: 'b', times: 2}}};
  assert.ok(summaries.several([same('2'), same('7')], 10, coverage).includes("2 flaky (each passed on the same commit in another compared run; see each job's evidence)"));
  assert.ok(summaries.several([same('2'), alt], 10, coverage).includes("2 flaky (see each job's evidence)"));
  assert.ok(summaries.several([same('2'), same('2')], 10, coverage).includes('2 flaky (the same commit passed in run 2)'));
});

test('the one-job forms: its own re-run, and the short form where the full one won\'t fit', () => {
  const coverage = {logsExpired: 0, logsTruncated: 0, logsUnavailable: [], capHit: false, historyRebuilt: false};
  const own = {verdict: 'flaky', count: 1, runIds: ['9'], firstSeen: {runId: '9', commit: S, createdAt: at(9)}, lastSeen: {runId: '9', commit: S, createdAt: at(9)}, why: null,
    evidence: {rule: 'same-commit-passed', commit: S, passed: [{runId: '9', createdAt: at(9), rerun: true}]}};
  // (its own re-run only when the run that passed is the triaged one)
  assert.ok(summaries.flaky('s', own, 10, coverage, '9').includes('; flaky: this failure passed when its run was re-run, on the same commit'));
  const another = {...own, runIds: ['5', '9'], evidence: {rule: 'same-commit-passed', commit: S, passed: [{runId: '5', createdAt: at(5), rerun: true}]}};
  const said = summaries.flaky('s', another, 10, coverage, '9');
  assert.ok(!said.includes('this failure passed when its run was re-run'), said);
  // (a re-run entry's date is its failed first attempt's: not said)
  assert.ok(said.includes('; flaky: the same commit (c0ffee0) passed in run 5, so the same code both passed and failed here'), said);
  const big = {logsExpired: 5000, logsTruncated: 5000, logsUnavailable: Array.from({length: 50}, () => ({})), capHit: true, historyRebuilt: true};
  const other = {...own, evidence: {rule: 'same-commit-passed', commit: S, passed: [{runId: '2', createdAt: at(2)}, {runId: '4', createdAt: at(4)}]}};
  const s = summaries.flaky('s', other, 100, big, '9');
  assert.ok(s.length <= 520 && !s.includes('…'), s);
});

test('the schema ties evidence to the flaky verdict', () => {
  const items = require('../schema.json').triageService.ci_failure_triage.output.oneOf[0].properties.failed_jobs.anyOf.find((x) => x.type === 'array').items;
  const v = new Ajv2020({strict: false}).compile(items);
  const base = {job: 'j', step: null, first_error: null, history: {verdict: 'new', count: 1, runIds: ['1'], firstSeen: null, lastSeen: null, notCompared: 0, why: null}};
  assert.strictEqual(v({...base, history: {...base.history, evidence: {rule: 'alternated', branch: 'b', times: 2}}}), false, 'evidence on new');
  assert.strictEqual(v({...base, history: {...base.history, verdict: 'flaky', evidence: {rule: 'alternated', branch: 'b', times: 2}}}), true, JSON.stringify(v.errors));
});

test('the branch in the evidence is screened as every branch is: an address withheld, a branch redaction empties is none', async() => {
  const runsOn = (branch) => {
    const on = {branch};
    return [run(5, 50, [job('lint', FMT)], on), ok(4, 40, on), run(3, 30, [job('lint', FMT)], on), ok(2, 20, on), run(1, 10, [job('lint', FMT)], on)];
  };
  const addressed = await go(world({runs: runsOn('x/someone@example.invalid')}), {runId: '5'});
  assert.ok(!JSON.stringify(addressed.failed_jobs[0].history.evidence).includes('@example.invalid'), JSON.stringify(addressed.failed_jobs[0].history.evidence));
});
