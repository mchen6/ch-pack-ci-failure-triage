'use strict';
require('./tmp-dirs');
// npm run validate checks every part the pack pins as a tarball with the
// runtime's own validator, not the pack alone: a part schema the runtime
// refuses (a pattern that can backtrack, for one) passes every in-process
// test and then loads in no runtime.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {pinnedParts, validateTarball} = require('../scripts/validate');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ch-validate-parts-'));

test('the parts are the devDependencies pinned as tarballs, each one on disk', () => {
  const pkg = require('../package.json');
  const parts = pinnedParts();
  const tarballs = Object.values(pkg.devDependencies).filter((s) => /^file:.+\.tgz$/.test(s));
  assert.ok(tarballs.length > 0);
  assert.strictEqual(parts.length, tarballs.length);
  for (const [name, tarball] of parts) {
    assert.ok(name.startsWith('@countinghouse/'), name);
    assert.ok(fs.existsSync(tarball), tarball);
  }
  // (a dependency named by version or by a directory is no tarball)
  assert.deepStrictEqual(pinnedParts({devDependencies: {a: '^1.0.0', b: 'file:../b', c: 'file:c-1.0.0.tgz'}}, '/r'), [['c', path.resolve('/r', 'c-1.0.0.tgz')]]);
});

test('every part pinned today passes the runtime\'s validator', () => {
  const dir = tmp();
  for (const [name, tarball] of pinnedParts()) assert.strictEqual(validateTarball(tarball, dir, {stdio: 'pipe'}), 0, name);
});

test('a part whose schema holds a pattern that can backtrack is refused', () => {
  const dir = tmp();
  const [, tarball] = pinnedParts().find(([name]) => name === '@countinghouse/ch-access-github');
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  assert.strictEqual(spawnSync('tar', ['-xzf', tarball, '-C', src]).status, 0);
  const file = path.join(src, 'package', 'schema.json');
  const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
  // (the form ch-access-github's event field first had: a repetition inside a repeated group)
  schema.githubService.listRuns.output.properties.runs.items.properties.workflow.pattern = '^[a-z]+(_[a-z]+)*$';
  fs.writeFileSync(file, JSON.stringify(schema, null, 2));
  const bad = path.join(dir, 'bad.tgz');
  assert.strictEqual(spawnSync('tar', ['-czf', bad, '-C', src, 'package']).status, 0);
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  assert.notStrictEqual(validateTarball(bad, out, {stdio: 'pipe'}), 0);
});
