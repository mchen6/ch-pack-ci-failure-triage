'use strict';
// Validates the module as users get it: the packed tarball, extracted into a
// temporary directory and checked by countinghouse-validate (the runtime's own
// check, from the pinned devDependency). The repository itself cannot be
// validated in place: its node_modules holds the runtime's dependencies, and
// the validator rightly refuses native code inside a module directory.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

// npm as `node npm-cli.js`: no shell on any system (Windows refuses to spawn
// npm.cmd without one).
function npmCli() {
  const fromNpm = process.env.npm_execpath;
  if (fromNpm && /npm-cli\.js$/.test(fromNpm) && fs.existsSync(fromNpm)) return fromNpm;
  const bin = path.dirname(process.execPath);
  const candidates = [
    path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error(`cannot find npm beside ${process.execPath}`);
  return found;
}

const root = path.join(__dirname, '..');

// Then every part the pack pins as a tarball (a devDependency of the form
// file:<path>.tgz) is checked the same way: the runtime loads each part as a
// module of its own and refuses one it would refuse here, so a part the
// pack's tests run in-process can still be one no runtime loads. Each part
// refused is named; the exit code is the first non-zero one.

// The tarballs the pack pins: [name, absolute path], in package.json's order.
function pinnedParts(pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), from = root) {
  return Object.entries(pkg.devDependencies || {})
    .filter(([, spec]) => typeof spec === 'string' && /^file:.+\.tgz$/.test(spec))
    .map(([name, spec]) => [name, path.resolve(from, spec.slice('file:'.length))]);
}

// One tarball, extracted into its own directory under `tmp` and validated:
// the validator's exit code (2 when it could not be run).
function validateTarball(tarball, tmp, {stdio = 'inherit'} = {}) {
  const into = fs.mkdtempSync(path.join(tmp, 'x-'));
  const extracted = spawnSync('tar', ['-xzf', tarball, '-C', into], {encoding: 'utf8'});
  if (extracted.status !== 0) { process.stderr.write(extracted.stderr || `cannot extract ${tarball}\n`); return 2; }
  const validator = require.resolve('countinghouse/bin/countinghouse-validate.js', {paths: [root]});
  const result = spawnSync(process.execPath, [validator, path.join(into, 'package')], {stdio});
  return result.status == null ? 2 : result.status;
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-validate-'));
  // The exit code is set, never process.exit()ed, so the finally below always
  // removes the temporary directory (process.exit inside try skips finally).
  try {
    const packed = spawnSync(process.execPath, [npmCli(), 'pack', '--json', '--pack-destination', tmp], {cwd: root, encoding: 'utf8'});
    if (packed.status !== 0) { process.stderr.write(packed.stderr); process.exitCode = 2; return; }
    let code = validateTarball(path.join(tmp, JSON.parse(packed.stdout)[0].filename), tmp);
    const refused = [];
    for (const [name, tarball] of pinnedParts()) {
      process.stdout.write(`\npart ${name} (${path.relative(root, tarball)}):\n`);
      const status = fs.existsSync(tarball) ? validateTarball(tarball, tmp) : (process.stderr.write(`missing: ${tarball}\n`), 2);
      if (status !== 0) { refused.push(name); if (code === 0) code = status; }
    }
    if (refused.length > 0) process.stderr.write(`\nparts refused: ${refused.join(', ')}\n`);
    process.exitCode = code;
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

// (required by its test without running)
if (require.main === module) main();

module.exports = {pinnedParts, validateTarball};
