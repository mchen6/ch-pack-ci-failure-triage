'use strict';
require('./tmp-dirs');
// The runtime holds every hop's input to the called part's declared input
// (its schema.json, as the pinned tarball ships it) and answers one that fails
// it INPUT_DATA_VALIDATION_FAIL, without running the part. The test ctx does
// the same, so a field a part doesn't accept fails here, as it would in
// production, and never passes a test by running the part's handler anyway.
const test = require('node:test');
const assert = require('node:assert');
const {makeCtx, hopViolations} = require('./fake-ctx');

const unused = () => { throw new Error('no GitHub call expected'); };
const reportInput = () => ({run: {id: '9', url: 'https://github.com/acme/widgets/actions/runs/9', branch: 'main', commit: '0'.repeat(40), workflow: 'CI', job: 'test', step: 'Run npm test'},
  failedJobs: [], errors: [], history: null, ownerHint: null,
  coverage: {runsListed: 1, failedRuns: 1, logsFetched: 0, logsExpired: 0, logsTruncated: 0, logsUnavailable: [], cacheHits: 0, capHit: false, historyRebuilt: false}});

test('a hop input the part\'s schema refuses is answered INPUT_DATA_VALIDATION_FAIL, and the part never runs', async () => {
  const ctx = makeCtx(unused);
  const input = reportInput();
  input.coverage.runsLeftOut = 1;
  const before = hopViolations().length;
  try {
    await assert.rejects(ctx.call('ch-step-report/reportService.assemble', input), (err) => err.code === 'INPUT_DATA_VALIDATION_FAIL' && /runsLeftOut/.test(err.message));
    const seen = hopViolations().slice(before);
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].address, 'ch-step-report/reportService.assemble');
  } finally {
    hopViolations().length = before;   // (expected here: not a fault of this file)
  }
});

test('a hop input the part\'s schema accepts runs the part as before', async () => {
  const ctx = makeCtx(unused);
  const {output} = await ctx.call('ch-step-report/reportService.assemble', reportInput());
  assert.ok(output != null && typeof output.summary === 'string');
});

test('every pinned part declares an input for each action the pack calls', () => {
  const calls = require('../package.json').countinghouse.calls || [];
  const fs = require('node:fs'); const path = require('node:path');
  for (const address of calls) {
    const [part, rest] = address.split('/'); const [service, action] = rest.split('.');
    const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'node_modules', '@countinghouse', part, 'schema.json'), 'utf8'));
    assert.ok(schema[service] && schema[service][action] && schema[service][action].input, `${address}: no declared input`);
  }
});
