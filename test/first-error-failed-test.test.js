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
const L = (text, kind, extra = {}) => ({step: S, index: 0, text, kind, ...extra});
const noise = [L('ERROR:root:Sample server failed to start. Error: example failure', 'error'), L('Traceback (most recent call last):', 'stack')];

test('the line naming the failed test is the first error, when error-patterns marks one', () => {
  const lines = [...noise, L('E       AssertionError: assert False', 'assert'),
    L('FAILED tests/tray_test.py::test_restore - AssertionError: assert False', 'assert', {failedTest: true}), L('##[error]Process completed with exit code 2.', 'exit')];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), 'FAILED tests/tray_test.py::test_restore - AssertionError: assert False');
});

test('a name with no message of its own is paired with the error after it, as node --test\'s ✖ is', () => {
  const lines = [...noise, L('--- FAIL: TestRestore (0.01s)', 'error', {failedTest: true}), L('    tray_test.go:42: got true, want false', 'assert')];
  assert.strictEqual(firstErrorOf({failingStep: S, lines}), '--- FAIL: TestRestore (0.01s) -- tray_test.go:42: got true, want false');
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
