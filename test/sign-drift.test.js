'use strict';
require('./tmp-dirs');
// The pack's signTextOf (lib/chain.js) is a copy of ch-step-error-patterns'
// own: the part sends a kept line's position only, and the pack makes the
// unscreened text it signs from its own copy of the line. This holds the two
// to the same answer over one corpus, so a change to either fails here.
const test = require('node:test');
const assert = require('node:assert');
const {signTextOf: packs} = require('../lib/chain');
const {signTextOf: parts} = require('@countinghouse/ch-step-error-patterns/lib/patterns');

const emoji = String.fromCodePoint(0x1f600);
const rec = (o) => JSON.stringify(o);
const CORPUS = [
  // plain lines
  ['Error: short', false],
  ['', false],
  [`Error: ${'word '.repeat(150)}end`, false],
  [`${'a'.repeat(498)}bc`, false],
  [`${'a'.repeat(497)}${emoji}tail`, false],
  [`${'a'.repeat(498)}${emoji}`, false],
  [`Error: bad body {"a":"${'x'.repeat(300)}"}`, false],
  [`Error: bad body {\\"a\\":\\"${'x'.repeat(300)}\\"}`, false],
  [`Error: small {"a":"b"}`, false],
  [`Error: ${'z'.repeat(400)} {"a":"${'x'.repeat(300)}"}`, false],
  ['Error: café broke', false],
  [`Error: ${emoji} and café`, false],
  ['Error: say "hi" \\ back', false],
  // records
  [rec({level: 50, time: 1, msg: 'Error: plain'}), true],
  [rec({level: 50, time: 1, msg: 'Error: say "hi" \\ back'}), true],
  ['{"level": 50, "time": 1, "msg": "caf\\u00e9 failed"}', true],
  ['{"level": 50, "time": 1, "msg": "caf\\u00E9 \\/ failed \\u001B[0m"}', true],
  [rec({level: 50, time: 1, e: {message: 'Error: boom\n    at x'}}), true],
  [rec({level: 50, time: 1, err: 'Error: as text\nsecond'}), true],
  [rec({level: 50, time: 1, e: {type: 'Error'}, msg: 'from msg'}), true],
  [rec({level: 50, time: 1, message: '\n\n  Error: after blanks'}), true],
  [rec({level: 50, time: 1, msg: `Error: ${'m'.repeat(600)}`}), true],
  [rec({level: 50, time: 1, msg: `Error: body {"a":"${'x'.repeat(300)}"}`}), true],
  [rec({level: 50, time: 1, msg: 'Error: café'}), true],
  [rec({level: 50, time: 1}), true],
  [rec([1, 2]), true],
  ['  ' + rec({level: 50, time: 1, msg: 'Error: indented'}) + '  ', true],
  // a record cut short in the log, and lines that aren't records at all
  ['{"level":50,"time":1,"msg":"Error: cut sho', true],
  ['not json', true],
  ['null', true],
];

test('the pack\'s signTextOf answers as error-patterns\' own, over the shared corpus', () => {
  for (const [line, record] of CORPUS) {
    assert.strictEqual(packs(line, record), parts(line, record), JSON.stringify([line.slice(0, 80), record]));
  }
});

test('the corpus reaches every branch: a record made, a record refused, a JSON cut, a line cut', () => {
  const answers = CORPUS.map(([line, record]) => packs(line, record));
  assert.ok(answers.some((a) => a === null), 'a record refused');
  assert.ok(answers.some((a, i) => CORPUS[i][1] && a != null && !a.startsWith('{')), 'a record made');
  assert.ok(answers.some((a) => a != null && a.endsWith('…') && a.length < 300), 'a JSON cut');
  assert.ok(answers.some((a) => a != null && a.length >= 499 && a.endsWith('…')), 'a line cut');
});
