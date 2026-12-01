'use strict';
require('./tmp-dirs');
// A job's first error names the failed test when error-patterns marks the line
// naming it (failedTest, its rules 6): the pack's first_error was the job's
// first error line in log order, which in a suite whose passing tests log
// errors on purpose is one of those.
const test = require('node:test');
const assert = require('node:assert');
const {firstErrorOf} = require('../lib/chain');

const S = 'Run make test';
let at = 0;
const L = (text, kind, extra = {}) => ({step: S, index: at++, text, kind, ...extra});
const noise = [L('ERROR:root:Sample server failed to start. Error: example failure', 'error'), L('Traceback (most recent call last):', 'stack')];

test('the line naming the failed test is the first error, when error-patterns marks one', () => {
  const lines = [...noise, L('E       AssertionError: assert False', 'assert'),
    L('FAILED tests/tray_test.py::test_restore - AssertionError: assert False', 'assert', {failedTest: true}), L('##[error]Process completed with exit code 2.', 'exit')];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), 'FAILED tests/tray_test.py::test_restore - AssertionError: assert False');
});

test('a name with no message of its own is paired with the error just after it in the log, as node --test\'s failure mark is', () => {
  const lines = [...noise, L('--- FAIL: TestRestore (0.01s)', 'error', {failedTest: true}), L('    tray_test.go:42: got true, want false', 'assert')];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), '--- FAIL: TestRestore (0.01s) -- tray_test.go:42: got true, want false');
});

test('a summary line with its own message is never paired: a parameter with a space, a tag before it', () => {
  for (const text of ['FAILED tests/t.py::test_a[hello world] - assert 0', '[gw0] FAILED tests/t.py::test_b - assert 0', 'pkg:test: FAILED tests/t.py::test_c - assert 0']) {
    const lines = [L(text, 'assert', {failedTest: true}), L('make: *** [Makefile:3: test] Error 1', 'error')];
    assert.strictEqual(firstErrorOf({failingStep: S, lines}), text);
  }
});

test('an error far from the name in the log (another test\'s, a teardown\'s) is not paired with it', () => {
  const name = L('  \u25cf suite \u203a restores tray', 'error', {failedTest: true});
  at += 40;
  const lines = [name, L('Error: connect ECONNREFUSED 127.0.0.1:6379', 'error')];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), '\u25cf suite \u203a restores tray');
});

test('a long name is cut so the error after it still fits the first error\'s 500 characters', () => {
  const lines = [L(`--- FAIL: TestX/${'case_'.repeat(96)} (0.00s)`, 'error', {failedTest: true}), L('    tray_test.go:42: got true, want false', 'assert')];
  const first = firstErrorOf({failingStep: S, lines});
  assert.ok(first.length <= 500, String(first.length));
  assert.ok(first.endsWith(' -- tray_test.go:42: got true, want false'), first.slice(-60));
});

test('with no failing step known, a marked line is not taken over the first error: it may be a step that did not fail the job', () => {
  const lines = [{step: 'Run build', index: 0, text: 'Error: build broke', kind: 'error'},
    {step: 'Run flaky', index: 0, text: 'FAILED tests/flaky.py::test_x - assert 0', kind: 'assert', failedTest: true}];
  assert.strictEqual(firstErrorOf({failingStep: null, lines}), 'Error: build broke');
});

test('the failing step\'s marked line: another step\'s is not taken first', () => {
  const lines = [{step: 'Run lint', index: 0, text: 'FAILED tests/old.py::test_old - assert 0', kind: 'assert', failedTest: true}, ...noise,
    L('FAILED tests/tray_test.py::test_restore - assert 0', 'assert', {failedTest: true})];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), 'FAILED tests/tray_test.py::test_restore - assert 0');
});

test('with no marked line (error-patterns before rules 6), the first error as before; mocha\'s failure still first', () => {
  assert.strictEqual(firstErrorOf({failingStep: S, lines: noise}), 'ERROR:root:Sample server failed to start. Error: example failure');
  const mocha = [L('  1) suite: does a thing:', 'error', {failure: 1}), L('     TypeError: x is null', 'error', {failure: 1}),
    L('FAILED tests/x.py::test_y - assert 0', 'assert', {failedTest: true})];
  assert.strictEqual(firstErrorOf({failingStep: S, lines: mocha}), '1) suite: does a thing: -- TypeError: x is null');
});

test('a long name and a long error together never pass the 500 characters; a cut never splits a character', () => {
  const lines = [L(`--- FAIL: TestX/${'n'.repeat(300)} (0.00s)`, 'error', {failedTest: true}), L(`    x_test.go:9: ${'e'.repeat(450)}`, 'assert')];
  const first = firstErrorOf({failingStep: S, lines});
  assert.ok(first.length <= 500, String(first.length));
  const astral = [L(`--- FAIL: Test${'\ud83d\ude00'.repeat(300)} (0.00s)`, 'error', {failedTest: true}), L('    x_test.go:9: got 1', 'assert')];
  const cut = firstErrorOf({failingStep: S, lines: astral});
  assert.ok(cut.length <= 500 && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(cut), cut.slice(0, 40));
});

// (end to end, through the real parts: error-patterns 0.4.0 marks the line, the job's first_error is it)
test('through the chain: a job whose passing tests log errors on purpose is named by its failed test', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const {makeCtx} = require('./fake-ctx');
  const {world, runnerLog} = require('./github');
  const {triage} = require('../lib/chain');
  const noise = Array.from({length: 60}, (v, n) => [`ERROR:root:Sample server failed to start. Error: example failure ${n}`, 'Traceback (most recent call last):',
    `  File "/work/sample/server.py", line ${10 + n}, in start`, `RuntimeError: example failure ${n}`]).flat();
  const failed = 'FAILED tests/widgets/tray_test.py::test_restore_ignores_state_while_hidden - AssertionError: assert False';
  const log = runnerLog('Run make test', [...noise, '=========================== short test summary info ============================', failed]);
  const at = (m) => `2026-11-10T00:${String(m).padStart(2, '0')}:00Z`;
  const gh = world({runs: [{id: 2, conclusion: 'failure', at: at(20), branch: 'b', jobs: [{id: 20, name: 'test', step: 'Test', log}]}, {id: 1, conclusion: 'success', at: at(10), branch: 'b'}]});
  const output = await triage({repo: 'acme/widgets', runId: '2', window: 50, maxLogs: 20, ownerHint: false}, makeCtx(gh), {dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ch-fe-'))});
  assert.strictEqual(output.failed_jobs[0].first_error, failed);
});

// (the /code-review medium on the pack PR that took error-patterns' rules 7)
test('a cut never splits a withheld mark: it stops before the mark', () => {
  const name = '--- FAIL: TestRestore (0.01s)';
  // (the error is cut at 500 - name - ' -- ', less one for the '…': the mark
  // starts four characters before that point)
  const before = `got ${'a'.repeat(500 - name.length - 4 - 1 - 4 - 4)}`;
  const lines = [L(name, 'error', {failedTest: true}), L(`${before}<withheld> and more after it`, 'assert')];
  const out = firstErrorOf({failingStep: S, lines});
  assert.ok(out.length <= 500, String(out.length));
  assert.ok(out.endsWith(`${before}…`), out.slice(-30));
});

// (the reviewer's (c) on the pack PR that took rules 7) every way first_error
// is made is cut to its bound here, a mark kept whole -- the screen's, or a
// redaction's tag -- so ch-step-redact's own cut at 500 never splits one
const ELLIPSIS = String.fromCharCode(0x2026);
const noSplitMark = (out, mark) => {
  const body = out.endsWith(ELLIPSIS) ? out.slice(0, -1) : out;
  for (let k = 1; k < mark.length; k++) assert.ok(!body.endsWith(mark.slice(0, k)), `${mark}: ${JSON.stringify(out.slice(-24))}`);
};
test('every first error is within its bound and never splits a mark: mocha\'s pair, node\'s, a repeated line', () => {
  for (const mark of ['<withheld>', '<value line withheld>', '<githubToken>']) {
    // (each mark starts a few characters before the 500 bound, once joined)
    const title = `  1) suite ${'t'.repeat(100)}`;
    const pad = (used) => 'e'.repeat(500 - used - 4);
    const mochaError = `  Error: ${pad(title.trim().length + ' -- '.length + 'Error: '.length)}${mark} and more`;
    const mocha = [L(title, 'error', {failure: 1}), L(mochaError, 'error', {failure: 1})];
    const nodeTitle = `${String.fromCharCode(0x2716)} ${'n'.repeat(100)}`;
    const nodeLines = [L(nodeTitle, 'error'), L(`  Error: ${pad(nodeTitle.length + ' -- '.length + 'Error: '.length)}${mark} and more`, 'error')];
    const repeated = [L(`Error: ${'r'.repeat(500 - 'Error: '.length - 4)}${mark} tail`, 'error', {repeats: 3})];
    for (const lines of [mocha, nodeLines, repeated]) {
      const out = firstErrorOf({failingStep: S, lines});
      assert.ok(out.length <= 500, `${out.length}: ${out.slice(-40)}`);
      noSplitMark(out, mark);
    }
  }
});

test('a long test title never pushes its error out: mocha\'s and node\'s pairs keep the error, the title cut first', () => {
  const title = `  1) suite ${'t'.repeat(600)}`;
  const mocha = [L(title, 'error', {failure: 1}), L('  Error: the actual failure', 'error', {failure: 1})];
  assert.ok(firstErrorOf({failingStep: S, lines: mocha}).endsWith(' -- Error: the actual failure'));
  const nodeLines = [L(`${String.fromCharCode(0x2716)} ${'n'.repeat(600)}`, 'error'), L('  Error: the actual failure', 'error')];
  assert.ok(firstErrorOf({failingStep: S, lines: nodeLines}).endsWith(' -- Error: the actual failure'));
});

test('after ch-step-redact\'s pass: cut again, and a tag its plain cut split taken off before the ellipsis', () => {
  const {settleFirstError} = require('../lib/chain');
  assert.strictEqual(settleFirstError('Error: short'), 'Error: short');
  const grown = `Error: ${'x'.repeat(490)}<githubToken> more`;
  assert.strictEqual(settleFirstError(grown), `Error: ${'x'.repeat(490)}${ELLIPSIS}`);
  const split = `Error: ${'x'.repeat(488)}<githu${ELLIPSIS}`;
  assert.strictEqual(settleFirstError(split), `Error: ${'x'.repeat(488)}${ELLIPSIS}`);
});
