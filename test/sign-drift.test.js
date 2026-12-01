'use strict';
require('./tmp-dirs');
// The pack's signTextOf (lib/chain.js) is a copy of ch-step-error-patterns'
// own: the part sends a kept line's position only (and, for a logger's
// record, the field its message was read from), and the pack makes the
// unscreened text it signs from its own copy of the line. This holds the
// two to the same answer over one corpus, so a change to either fails here.
const test = require('node:test');
const assert = require('node:assert');
const {signTextOf: packs, MESSAGE_FIELDS} = require('../lib/chain');
const {signTextOf: parts} = require('@countinghouse/ch-step-error-patterns/lib/patterns');
const PART_FIELDS = require('@countinghouse/ch-step-error-patterns/schema.json').patternService.extract.output.properties.lines.items.properties.source.properties.record.enum;

const ch = (...codes) => String.fromCharCode(...codes);
const ELLIPSIS = ch(0x2026);
const EMOJI = ch(0xd83d, 0xde00);
const DECOMPOSED_E = `e${ch(0x301)}`;
const rec = (o) => JSON.stringify(o);
const FIELDS = [undefined, ...PART_FIELDS, 'time', 'level'];
const LINES = [
  // plain lines
  'Error: short',
  '',
  `Error: ${'word '.repeat(150)}end`,
  `${'a'.repeat(498)}bc`,
  `${'a'.repeat(497)}${EMOJI}tail`,
  `${'a'.repeat(498)}${EMOJI}`,
  `${'a'.repeat(498)}${EMOJI}tail`,
  'Error: two\r\nlines',
  `Error: bad body {"a":"${'x'.repeat(300)}"}`,
  `Error: x {"a":"${'b'.repeat(193)}${EMOJI}zz"}`,
  `Error: bad body {\\"a\\":\\"${'x'.repeat(300)}\\"}`,
  'Error: small {"a":"b"}',
  `Error: ${'z'.repeat(400)} {"a":"${'x'.repeat(300)}"}`,
  `Error: caf${DECOMPOSED_E} broke`,
  `Error: ${EMOJI} and caf${ch(0xe9)}`,
  'Error: say "hi" \\ back',
  // records
  rec({level: 50, time: 1, msg: 'Error: plain'}),
  rec({level: 50, time: 1, msg: 'Error: say "hi" \\ back'}),
  rec({level: 50, time: 1, msg: `Error: caf${DECOMPOSED_E}`}),
  '{"level": 50, "time": 1, "msg": "caf\\u00e9 failed"}',
  '{"level": 50, "time": 1, "msg": "cafe\\u0301 failed"}',
  '{"level": 50, "time": 1, "msg": "caf\\u00E9 \\/ failed \\u001B[0m"}',
  rec({level: 50, time: 1, e: {message: 'Error: boom\n    at x'}}),
  rec({level: 50, time: 1, e: 'Error: e as text'}),
  rec({level: 50, time: 1, err: 'Error: as text\nsecond'}),
  rec({level: 50, time: 1, err: {message: 'Error: err message'}}),
  rec({level: 50, time: 1, e: {type: 'Error'}, msg: 'from msg'}),
  rec({level: 50, time: 1, message: '\n\n  Error: after blanks'}),
  rec({level: 50, time: 1, msg: '   \r\n  Error: after a blank of spaces'}),
  rec({level: 50, time: 1, msg: 'Error: first\r\nsecond'}),
  `${ch(0xfeff)}${rec({level: 50, time: 1, msg: 'Error: after a BOM'})}`,
  `${ch(0xa0)}${rec({level: 50, time: 1, msg: 'Error: after an NBSP'})}`,
  rec({level: 50, time: 1, msg: `Error: ${'m'.repeat(600)}`}),
  rec({level: 50, time: 1, msg: `Error: body {"a":"${'x'.repeat(300)}"}`}),
  rec({level: 50, time: 1, msg: 'Error: shown one', pad: 'p'.repeat(600), err: {message: 'Error: other'}}),
  rec({level: 50, time: 1, msg: ['not', 'text']}),
  rec({level: 50, time: 1}),
  rec([1, 2]),
  `  ${rec({level: 50, time: 1, msg: 'Error: indented'})}  `,
  // a record cut short in the log, and lines that aren't records at all
  '{"level":50,"time":1,"msg":"Error: cut sho',
  'not json',
  'null',
];

test('the pack\'s signTextOf answers as error-patterns\' own, over the shared corpus and every field', () => {
  for (const line of LINES) {
    for (const field of FIELDS) assert.strictEqual(packs(line, field), parts(line, field), JSON.stringify([line.slice(0, 80), field]));
  }
});

test('the pack\'s message fields are the part\'s schema\'s, in order', () => {
  assert.deepStrictEqual(MESSAGE_FIELDS, PART_FIELDS);
});

test('the corpus reaches every branch: a record made, a record refused, NFC, a JSON cut, a line cut', () => {
  const answers = LINES.flatMap((line) => FIELDS.map((field) => [field, packs(line, field)]));
  assert.ok(answers.some(([, a]) => a === null), 'a record refused');
  assert.ok(answers.some(([f, a]) => f != null && a != null && !a.startsWith('{')), 'a record made');
  assert.ok(answers.some(([, a]) => a != null && a.includes(ch(0xe9)) && !a.includes(ch(0x301))), 'a decomposed character composed');
  assert.ok(answers.some(([, a]) => a != null && a.endsWith(ELLIPSIS) && a.length < 300), 'a JSON cut');
  assert.ok(answers.some(([, a]) => a != null && a.length >= 499 && a.endsWith(ELLIPSIS)), 'a line cut');
});

// The pack's failedFromConclusions (lib/chain.js, with API_SETUP and isLogCommandStep) is ch-step-error-patterns'
// own, word for word: the pack shows error-patterns' name for a failed step only where the two place it alike.
test('the pack\'s failedFromConclusions is error-patterns\' own, word for word', () => {
  const fs = require('node:fs');
  const of = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    const from = text.indexOf('const API_SETUP = ');
    const fn = text.indexOf('function failedFromConclusions(');
    const end = text.indexOf('\n}\n', fn);
    assert.ok(from >= 0 && fn > from && end > fn, file);
    const head = text.slice(from, text.indexOf('\n', text.indexOf('const isLogCommandStep = ', from)) + 1);
    return `${head}${text.slice(fn, end + 2)}`.replace(/\s+/g, ' ');
  };
  assert.strictEqual(of(require.resolve('../lib/chain')), of(require.resolve('@countinghouse/ch-step-error-patterns/lib/patterns')));
});
