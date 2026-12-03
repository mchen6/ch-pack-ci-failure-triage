'use strict';
require('./tmp-dirs');
// The handler: input, the repository (input, then setting), and the declaration.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {makeCtx} = require('./fake-ctx');
const {world, runnerLog} = require('./github');
const triage = require('../handlers/triageService/ci_failure_triage');
const {resolveRepo, isRepo} = require('../lib/repo');

const ROOT = path.join(__dirname, '..');
// The handler caches under the module's /data; here, a temporary directory.
const os = require('node:os');
require('../lib/cache').config.root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-triage-data-'));
const pkg = require('../package.json');

// #413 rev 3 (P1, P3): the repository is the input's repo, else the module's
// own setting defaultRepo, else the setting is asked for: SETTING_REQUIRED.
// No path only pack 1 has: the launcher's device config is never read (P3).
test('the repository: input.repo, else the defaultRepo setting, else none', () => {
  assert.strictEqual(resolveRepo({repo: 'a/b'}, {defaultRepo: 'e/f'}), 'a/b');
  assert.strictEqual(resolveRepo({}, {defaultRepo: 'e/f'}), 'e/f');
  assert.strictEqual(resolveRepo({}, {}), null);
  assert.strictEqual(resolveRepo({}, {defaultRepo: 'not a repo'}), null);
});

// the runtime's `repo` format (countinghouse lib/module-settings.js), so the
// input and the setting accept the same repositories
test('a repository is GitHub\'s grammar, as the runtime\'s repo format checks it', () => {
  for (const ok of ['a/b', 'acme-co/widgets.js', 'A1/x_y-z', `${'a'.repeat(39)}/r`]) assert.ok(isRepo(ok), ok);
  for (const bad of ['a--b/c', 'ab-/c', '-ab/c', `${'a'.repeat(40)}/r`, 'a/.', 'a/..', 'a/b/c', 'a', '/b', 'a/', `a/${'r'.repeat(101)}`]) assert.ok(!isRepo(bad), bad);
});

const withConfig = async (config, f) => {
  const saved = global.DeviceConfig;
  try {
    if (config === undefined) delete global.DeviceConfig; else global.DeviceConfig = config;
    return await f();
  } finally {
    global.DeviceConfig = saved;
  }
};

test('with neither repo nor setting, the defaultRepo setting is asked for', async () => {
  await withConfig(undefined, () => assert.rejects(triage({}, makeCtx(() => { throw new Error('no call'); })),
    (err) => err.code === 'SETTING_REQUIRED' && err.message === 'defaultRepo'));
});

test('the defaultRepo setting is used when no repo is given, and a device config is not', async () => {
  await withConfig({defaultRepo: 'other/place'}, async () => {
    const gh = world({runs: [{id: 1, conclusion: 'success', at: '2026-11-10T00:00:00Z'}]});
    const {output} = await triage({}, makeCtx(gh, {settings: {defaultRepo: 'acme/widgets'}}));
    assert.strictEqual(output.status, 'no-failed-run');
    assert.strictEqual(gh.seen[0].args.owner, 'acme');
    assert.strictEqual(gh.seen[0].args.repo, 'widgets');
  });
});

test('a device config is never read: with neither repo nor setting, the setting is asked for (P3)', async () => {
  await withConfig({defaultRepo: 'acme/widgets'}, () => assert.rejects(triage({}, makeCtx(() => { throw new Error('no call'); })),
    (err) => err.code === 'SETTING_REQUIRED' && err.message === 'defaultRepo'));
});

test('the module declares defaultRepo, a repository, with no default and not required', () => {
  assert.deepStrictEqual(pkg.countinghouse.settings, {
    defaultRepo: {type: 'string', format: 'repo', title: 'Default repository', description: 'owner/name used when a call names no repository.'}
  });
});

test('the tool tells the agent to pass the repository of the project it works in', () => {
  const api = require('../api.json');
  const action = Object.values(api.device.serviceList)[0].actionList.find((a) => a.name === 'ci_failure_triage');
  assert.match(action.description, /Pass repo: 'owner\/name', the repository of the project you are working in/);
  // (G1, the feature audit) and what happens without it: the setting, then the runtime's refusal
  assert.match(action.description, /with none, the module's defaultRepo setting is used; with neither, the call fails and asks for that setting \(SETTING_REQUIRED\)/);
});

test('the handler validates its input', async () => {
  const ctx = makeCtx(() => { throw new Error('no call'); });
  const invalid = (err) => err.code === 'INPUT_REJECTED';
  // ('foo-/bar' and 'me/..' pass the schema's pattern but not GitHub's
  // grammar: INPUT_REJECTED, never SETTING_REQUIRED -- the medium on G1)
  for (const bad of [{repo: 'nope'}, {repo: 'foo-/bar'}, {repo: 'me/..'}, {repo: 'a/b', run_id: 0}, {repo: 'a/b', run_id: 1.5}, {repo: 'a/b', run_id: 'x'}, {repo: 'a/b', window: 0}, {repo: 'a/b', window: 301},
    {repo: 'a/b', max_logs: 0}, {repo: 'a/b', max_logs: 51}, {repo: 'a/b', owner_hint: 'no'}, {repo: 'a/b', extra: 1}]) {
    await assert.rejects(triage(bad, ctx), invalid, JSON.stringify(bad));
  }
});

// countinghouse's logger step 1 removed the DeviceError and CHError globals:
// a module's own failure is ctx.error with its own code.
test('no handler or lib file reaches for an error global the runtime no longer gives, or the launcher\'s device config (P3)', () => {
  const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  const files = ['handlers', 'lib'].flatMap((d) => walk(path.join(ROOT, d)));
  assert.ok(files.length > 0);
  // any mention in code (comments aside): new, a call, instanceof, globalThis
  const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const file of files) assert.ok(!/\b(DeviceError|CHError|DeviceConfig)\b/.test(code(fs.readFileSync(file, 'utf8'))), `${path.relative(ROOT, file)} uses a removed error global or the device config`);
});

// The parts as this pack's fixtures hold them answer a bad input with their
// own INPUT_REJECTED through ctx.error (a module's own error), never a
// ReferenceError for the removed DeviceError global (the parts' own PRs;
// refreshed fixtures). Each case breaks one check only.
test('each part refuses a bad input with its own INPUT_REJECTED', async () => {
  const {CountinghouseError} = require('countinghouse/lib/countinghouse-error');
  // (the parts' own check, so the runtime's input check, which would answer
  // these first, is off: test/hop-inputs.test.js covers that one)
  const ctx = makeCtx(() => { throw new Error('no call'); }, {validateHops: false});
  const bad = {
    'ch-step-log-clean/cleanService.clean': {text: 1},
    'ch-step-error-patterns/patternService.extract': {steps: 'x'},
    'ch-step-failure-signature/signatureService.sign': {lines: 'x'},
    'ch-step-dedupe/dedupeService.group': {runs: 'x', window: 5},
    'ch-step-owner-hint/ownerService.hint': {firstSeen: 'x'},
    'ch-step-redact/redactService.redact': {lines: 'x'},
    'ch-step-report/reportService.assemble': {},
    'ch-access-github/githubService.listRuns': {repo: 'nope', limit: 5}
  };
  for (const [address, input] of Object.entries(bad)) {
    await assert.rejects(ctx.call(address, input), (err) => err instanceof CountinghouseError && err.origin === 'module' && err.code === 'INPUT_REJECTED', address);
  }
});

test('a run_id not among the listed runs is RUN_NOT_FOUND', async () => {
  const gh = world({runs: [{id: 1, conclusion: 'failure', at: '2026-11-10T00:00:00Z', jobs: [{id: 10, name: 't', step: 'Run x', log: runnerLog('Run x', ['boom'])}]}]});
  await assert.rejects(triage({repo: 'acme/widgets', run_id: '999'}, makeCtx(gh)), (err) => err.code === 'RUN_NOT_FOUND');
});

// (a larger window may list more only where there is one, and the list filled this one)
test('RUN_NOT_FOUND names a larger window where one may list more', async () => {
  const runs = Array.from({length: 300}, (_, n) => ({id: n + 1, conclusion: 'success', at: `2026-11-10T${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00Z`, jobs: []}));
  const said = (input, listed) => triage({repo: 'acme/widgets', run_id: '999', ...input}, makeCtx(world({runs: runs.slice(0, listed)}))).then(() => null, (err) => err.message);
  const N = (n) => `RUN_NOT_FOUND: run 999 is not among the last ${n} runs of acme/widgets`;
  assert.strictEqual(await said({}, 300), `${N(100)}; a larger window (up to 300) may list more`);
  assert.strictEqual(await said({window: 3}, 300), `${N(3)}; a larger window (up to 300) may list more`);
  assert.strictEqual(await said({window: 300}, 300), N(300), 'no larger one');
  assert.strictEqual(await said({window: 250}, 300), `${N(250)}; a larger window (up to 300) may list more`);
  assert.strictEqual(await said({}, 99), N(99), 'fewer runs than the window');
});

test('the description says which runs run_id can name', () => {
  const {description} = require('../api.json').device.serviceList['urn:ch-packs:serviceID:triageService'].actionList[0];
  assert.ok(description.includes("pass run_id for one of the repository's last `window` runs (default 100, up to 300)."), description);
  assert.ok(!description.includes('pass run_id for another run'));
});

test('the scenario declares every address it calls, each an action of the part it names', async () => {
  assert.strictEqual(pkg.countinghouse.role, 'scenario');
  assert.ok(!('remotes' in pkg.countinghouse), 'the access module owns the GitHub remote');
  assert.ok(!('dependencies' in pkg), 'the launcher installs every part');
  const calls = pkg.countinghouse.calls;
  assert.strictEqual(calls.length, 11);
  for (const address of calls) {
    const [, part, service, action] = /^(ch-[a-z-]+)\/(\w+)\.(\w+)$/.exec(address);
    const api = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@countinghouse', part, 'api.json'), 'utf8'));
    const svc = Object.entries(api.device.serviceList).find(([urn]) => urn.endsWith(`:${service}`));
    assert.ok(svc, `${address}: no service ${service} in ${part}`);
    assert.ok(svc[1].actionList.some((a) => a.name === action), `${address}: no action ${action}`);
    assert.strictEqual(api.device.friendlyName, part);
  }
  // Every address the chain calls is declared.
  const gh = world({runs: [{id: 2, conclusion: 'failure', at: '2026-11-10T00:02:00Z', jobs: [{id: 20, name: 't', step: 'Run x', log: runnerLog('Run x', ['Error: boom'])}]},
    {id: 1, conclusion: 'failure', at: '2026-11-10T00:01:00Z', jobs: [{id: 10, name: 't', step: 'Run x', log: runnerLog('Run x', ['Error: boom'])}]}]});
  const ctx = makeCtx(gh);
  await triage({repo: 'acme/widgets'}, ctx);
  for (const address of new Set(ctx.calls)) assert.ok(calls.includes(address), `undeclared: ${address}`);
  assert.deepStrictEqual([...new Set(ctx.calls)].sort(), [...calls].sort(), 'and every declared address is used');
});

// (the reviewer's final pass on the packs, A12) run_id as a number, as a
// model often sends it, is taken as the same id
test('run_id given as a number is accepted', async () => {
  const ctx = makeCtx(world({runs: [{id: 7, conclusion: 'failure', at: '2026-11-10T07:00:00Z', jobs: [{id: 70, name: 'test', step: 'Run npm test', log: runnerLog('Run npm test', ['Error: boom'])}]}]}));
  ctx.settings = {defaultRepo: 'acme/widgets'};
  const {output} = await triage({run_id: 7}, ctx);
  assert.strictEqual(output.run.id, '7');
  for (const bad of [0, -1, 1.5, 2 ** 53]) await assert.rejects(triage({run_id: bad}, ctx), (e) => e.code === 'INPUT_REJECTED', String(bad));
});

// A refusal about the caller's input is kind 'caller' (the runtime counts it as the module's refusal, never as a
// failure): RUN_NOT_FOUND, INPUT_REJECTED, and a repository GitHub answers 404 for (REPO_NOT_FOUND). A server
// that fails otherwise is not the caller's: it passes on as it came.
test('each refusal about the caller\'s input is kind \'caller\'; a failing server is not', async () => {
  const one = [{id: 1, conclusion: 'failure', at: '2026-11-10T00:00:00Z', jobs: [{id: 10, name: 't', step: 'Run x', log: runnerLog('Run x', ['boom'])}]}];
  await assert.rejects(triage({repo: 'acme/widgets', run_id: '999'}, makeCtx(world({runs: one}))), (err) => err.code === 'RUN_NOT_FOUND' && err.kind === 'caller');
  await assert.rejects(triage({repo: 'acme/widgets', window: 0}, makeCtx(world({runs: one}))), (err) => err.code === 'INPUT_REJECTED' && err.kind === 'caller');
  const answering = (text) => {
    const gh = world({runs: one});
    const g = (tool, args) => (tool === 'actions_list' && args.method === 'list_workflow_runs' ? {isError: true, content: [{type: 'text', text}]} : gh(tool, args));
    g.seen = gh.seen;
    return g;
  };
  const notFound = (err) => err.code === 'REPO_NOT_FOUND' && /acme\/nope was not found on GitHub, or the token in use can't see it: check the name, and that the token's repository access includes it$/.test(err.message);
  // (both forms GitHub's 404 reaches the access part in)
  for (const text of ['failed to list workflow runs: GET https://github.invalid/repos/acme/nope/actions/runs: 404 Not Found []', 'failed to list workflow runs: unexpected status code: 404']) {
    await assert.rejects(triage({repo: 'acme/nope'}, makeCtx(answering(text))), (err) => notFound(err) && err.kind === 'caller', text);
  }
  // (the repository from the defaultRepo setting: the setting's to fix, counted as a failure)
  await assert.rejects(triage({}, makeCtx(answering('failed to list workflow runs: unexpected status code: 404'), {settings: {defaultRepo: 'acme/nope'}})),
    (err) => notFound(err) && err.kind !== 'caller');
  // (a 404 that is not the last status the text gives is no 404; anything else passes on as it came)
  const bad = 'failed to list workflow runs: GET https://github.invalid/repos/acme/widgets/actions/runs: 404 Not Found; then: 502 Bad Gateway []';
  await assert.rejects(triage({repo: 'acme/widgets'}, makeCtx(answering(bad))),
    (err) => err.code === 'REMOTE_FAILED' && err.kind !== 'caller' && err.details != null && err.details.serverText === bad);
});

// A repository's 404 is read from the access part's details.status, its one
// reading of GitHub's text (the pack keeps no copy): GitHub's client form too,
// whatever its message, empty or lowercase.
test('a 404 in any form the access part reads is REPO_NOT_FOUND: GitHub\'s client form, its message empty or lowercase', async () => {
  const one = [{id: 1, conclusion: 'failure', at: '2026-11-10T00:00:00Z', jobs: [{id: 10, name: 't', step: 'Run x', log: runnerLog('Run x', ['boom'])}]}];
  const answering = (text) => {
    const gh = world({runs: one});
    const g = (tool, args) => (tool === 'actions_list' && args.method === 'list_workflow_runs' ? {isError: true, content: [{type: 'text', text}]} : gh(tool, args));
    g.seen = gh.seen;
    return g;
  };
  for (const text of ['failed to list workflow runs: GET https://github.invalid/repos/acme/nope/actions/runs: 404  []',
    'failed to list workflow runs: GET https://github.invalid/repos/acme/nope/actions/runs: 404 not found []']) {
    await assert.rejects(triage({repo: 'acme/nope'}, makeCtx(answering(text))), (err) => err.code === 'REPO_NOT_FOUND' && err.kind === 'caller', text);
  }
});

test('a listing refused without details.status (an access part before it) passes on as it came, never REPO_NOT_FOUND', async () => {
  const {CountinghouseError} = require('countinghouse/lib/countinghouse-error');
  const text = 'failed to list workflow runs: GET https://github.invalid/repos/acme/nope/actions/runs: 404 Not Found []';
  const ctx = makeCtx(world({runs: []}));
  const call = ctx.call;
  ctx.call = async (address, input) => {
    if (address === 'ch-access-github/githubService.listRuns') throw CountinghouseError.moduleOwn('REMOTE_FAILED', 'GitHub\'s server could not list the runs of acme/nope', {serverText: text}, null);
    return call(address, input);
  };
  await assert.rejects(triage({repo: 'acme/nope'}, ctx), (err) => err.code === 'REMOTE_FAILED' && err.details != null && err.details.serverText === text);
});

// The window: default 100, at most 300, listed through ch-access-github's listRuns in pages of 100 (one call
// for up to 100, up to three for 300)
test('the window defaults to 100 and reaches 300 through listRuns', async () => {
  const runs = Array.from({length: 300}, (_, n) => ({id: n + 1, conclusion: 'success', at: `2026-11-10T${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00Z`, jobs: []}));
  const asked = [];
  const listing = (input) => {
    const ctx = makeCtx(world({runs}));
    const call = ctx.call;
    ctx.call = (address, args) => { if (/listRuns$/.test(address)) asked.push(args.limit); return call(address, args); };
    return triage({repo: 'acme/widgets', ...input}, ctx);
  };
  await listing({});
  await listing({window: 300});
  assert.deepStrictEqual(asked, [100, 300]);
  await assert.rejects(triage({repo: 'acme/widgets', window: 301}, makeCtx(world({runs}))), (err) => err.code === 'INPUT_REJECTED' && /from 1 to 300/.test(err.message));
});

// A window of 300 end to end, through every part the triage hops to (listRuns' pages, dedupe's group, report's
// assemble): a signed failed job, recurring over 250 runs of the 300, is answered -- each part refused a window
// past 100 before
test('a window of 300 with a signed failed job is triaged through every part, never refused', async () => {
  const at = (n) => `2026-11-10T${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00Z`;
  const runs = Array.from({length: 300}, (_, n) => ({id: 300 - n, at: at(299 - n),
    ...(n < 250 ? {conclusion: 'failure', jobs: [{id: 10000 + n, name: 't', step: 'Run x', log: runnerLog('Run x', ['boom'])}]} : {conclusion: 'success', jobs: []})}));
  const {output} = await triage({repo: 'acme/widgets', window: 300, max_logs: 50}, makeCtx(world({runs})));
  assert.strictEqual(output.run.id, '300');
  assert.match(output.summary, /in the last 300 counted runs/);
});
