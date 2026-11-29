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
