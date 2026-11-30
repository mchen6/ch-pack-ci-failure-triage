'use strict';
// Validates the module as users get it: the packed tarball, extracted into a
// temporary directory and checked by countinghouse-validate (the runtime's own
// check, from the pinned devDependency). The repository itself cannot be
// validated in place: its node_modules holds the runtime's dependencies, and
// the validator rightly refuses native code inside a module directory.
//
// Then every part the pack pins as a tarball (a dependency of any kind of the
// form file:<path>.tgz or .tar.gz) is checked the same way: the runtime loads
// each part as a module of its own and refuses one it would refuse here, so a
// part the pack's tests run in-process can still be one no runtime loads. Each
// part refused is named; the exit code is the first non-zero one.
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
// (written at once: a child spawned right after with the same stdout would
// otherwise print before a write still queued on a pipe)
const say = (fd, text) => fs.writeSync(fd, text);
const KINDS = ['dependencies', 'devDependencies', 'optionalDependencies'];

// The tarballs the pack pins: [name, absolute path], in package.json's order.
function pinnedParts(pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), from = root) {
  return KINDS.flatMap((kind) => Object.entries(pkg[kind] || {}))
    .filter(([, spec]) => typeof spec === 'string' && /^file:.+\.(tgz|tar\.gz)$/.test(spec))
    .map(([name, spec]) => [name, path.resolve(from, spec.slice('file:'.length))]);
}

// One tarball, extracted into its own directory under `tmp` and validated:
// {status, output}, the validator's exit code (2 when it could not be run)
// and, with stdio 'pipe', what it wrote.
function validateTarball(tarball, tmp, {stdio = 'inherit'} = {}) {
  const failed = (why) => { say(2, `${why}\n`); return {status: 2, output: why}; };
  const into = fs.mkdtempSync(path.join(tmp, 'x-'));
  const extracted = spawnSync('tar', ['-xzf', tarball, '-C', into], {encoding: 'utf8'});
  if (extracted.status !== 0) return failed(`cannot extract ${tarball}: ${extracted.error ? extracted.error.message : (extracted.stderr || '').trim()}`);
  let validator;
  try { validator = require.resolve('countinghouse/bin/countinghouse-validate.js', {paths: [root]}); } catch (err) {
    return failed(`cannot find countinghouse-validate (is countinghouse installed?): ${err.message}`);
  }
  const result = spawnSync(process.execPath, [validator, path.join(into, 'package')], {stdio, encoding: 'utf8'});
  if (result.error != null || result.status == null) {
    return failed(`the validator did not run to its end for ${tarball}: ${result.error ? result.error.message : `signal ${result.signal}`}`);
  }
  return {status: result.status, output: stdio === 'pipe' ? `${result.stdout || ''}${result.stderr || ''}` : ''};
}

function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-validate-'));
  // The exit code is set, never process.exit()ed, so the finally below always
  // removes the temporary directory (process.exit inside try skips finally).
  try {
    const packed = spawnSync(process.execPath, [npmCli(), 'pack', '--json', '--pack-destination', tmp], {cwd: root, encoding: 'utf8'});
    if (packed.status !== 0) { say(2, packed.stderr || 'npm pack failed\n'); process.exitCode = 2; return; }
    let filename;
    try { filename = JSON.parse(packed.stdout)[0].filename; } catch (err) {
      say(2, `npm pack --json printed no list of what it packed: ${err.message}\n`);
      process.exitCode = 2;
      return;
    }
    let code = validateTarball(path.join(tmp, filename), tmp).status;
    const refused = [];
    for (const [name, tarball] of pinnedParts()) {
      say(1, `\npart ${name} (${path.relative(root, tarball)}):\n`);
      const status = fs.existsSync(tarball) ? validateTarball(tarball, tmp).status : (say(2, `missing: ${tarball}\n`), 2);
      if (status !== 0) { refused.push(name); if (code === 0) code = status; }
    }
    if (refused.length > 0) say(2, `\nparts refused: ${refused.join(', ')}\n`);
    process.exitCode = code;
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

// (required by its test without running)
if (require.main === module) main();

module.exports = {pinnedParts, validateTarball};
