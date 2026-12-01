'use strict';
// A fake ctx for the scenario: ctx.call('<part>/<service>.<action>', input) runs
// the part's real handler from its tarball (test/fixtures/parts) and resolves
// with what the handler returns ({output}), as the runtime's ctx.call does
// without {detail}. The access module's own ctx.call('remote:github/<tool>')
// is answered by `github(tool, args)`. Every address called is recorded.
const path = require('node:path');
const {CountinghouseError} = require('countinghouse/lib/countinghouse-error');

const PARTS = path.join(__dirname, '..', 'node_modules', '@countinghouse');
// (as the runtime's ctx.error makes it: its kind ('caller'), when given, kept)
const error = (code, message, details, opts) => CountinghouseError.moduleOwn(code, message, details, null, opts);

// Every hop's input is held to the called part's own declared input
// (schema.json in the part's pinned tarball), as the runtime holds it: one
// that fails is answered INPUT_DATA_VALIDATION_FAIL and the part never runs.
// Each failure is also recorded, and a file whose code made one fails at its
// end, even where the pack caught the refusal: an input a part doesn't accept
// would refuse every such call in production.
// (the runtime's own validator, lib/validator.js's createSchemaValidator: its
// options, formats and base64 check; an action that declares no input is not
// checked, as the runtime does not check it, service.js validateActionCall)
const ajv = require('countinghouse/lib/validator').createSchemaValidator();
const validators = new Map();
function inputValidator(part, service, action) {
  const key = `${part}/${service}.${action}`;
  if (!validators.has(key)) {
    const schema = require(path.join(PARTS, part, 'schema.json'));
    const declared = schema[service] && schema[service][action] && schema[service][action].input;
    validators.set(key, declared == null ? null : ajv.compile(declared));
  }
  return validators.get(key);
}
// (a hop's input crosses as v8-serialized bytes, lib/hop-input.js: the part is
// checked and run on that copy, never the pack's own object)
const v8 = require('node:v8');
const crossed = (input) => v8.deserialize(v8.serialize(input));
const violations = [];
const hopViolations = () => violations;
require('node:test').after(() => {
  if (violations.length > 0) {
    throw new Error(`hop inputs a part's declared input refuses: ${violations.map((v) => `${v.address}: ${v.errors}`).join('; ')}`);
  }
});

// settings: the module's effective settings for the call (ctx.settings, frozen
// as the runtime gives them); settingRequired answers the runtime's claim.
// validateHops: false runs a part's handler on any input, for a test of the
// part's own refusals (which the runtime's input check would otherwise answer first)
// usage: true gives the ctx a usage() as the runtime meters a call: the remote
// calls finished so far, started and settled, in its sentence
function makeCtx(github, {settings = {}, validateHops = true, usage = false} = {}) {
  const calls = [];
  const remote = {started: 0, finished: 0};
  const partCtx = {
    error,
    call: async (address, args) => {
      const m = /^remote:github\/(.+)$/.exec(address);
      if (m == null) throw new Error(`fake ctx: a part called ${address}`);
      // (as the runtime refuses it: a tool the part's remote doesn't declare is never called)
      const declared = require('@countinghouse/ch-access-github/package.json').countinghouse.remotes[0].tools;
      if (!declared.includes(m[1])) throw Object.assign(new Error(`fake ctx: ${m[1]} is not a tool the remote declares`), {code: 'REMOTE_TOOL_UNDECLARED'});
      remote.started += 1;
      try { return await github(m[1], args); } finally { remote.finished += 1; }
    }
  };
  return {
    calls,
    remote,
    ...(usage ? {usage: async () => ({calls: remote.finished, sentence: `read 0 B in ${remote.finished} calls to github`})} : {}),
    error,
    settings: Object.freeze({__proto__: null, ...settings}),
    // as the runtime answers it (lib/handler-ctx.js: SETTING_REQUIRED, the
    // name as its message), and only as the main thread accepts the claim:
    // the setting declared by this module and unset in this call's values;
    // any other claim is a module fault
    settingRequired: (name) => {
      const declared = require('../package.json').countinghouse.settings || {};
      if (!Object.prototype.hasOwnProperty.call(declared, name) || settings[name] != null) {
        return Object.assign(new Error(`a SETTING_REQUIRED claim for ${name}, which is not declared or is set`), {code: 'DEVICE_INVOKE_EXCEPTION'});
      }
      return Object.assign(new CountinghouseError('SETTING_REQUIRED'), {message: name});
    },
    call: async (address, input) => {
      calls.push(address);
      const m = /^(ch-[a-z-]+)\/(\w+)\.(\w+)$/.exec(address);
      if (m == null) throw new Error(`fake ctx: not an address: ${address}`);
      if (validateHops) input = crossed(input);
      const valid = validateHops ? inputValidator(m[1], m[2], m[3]) : null;
      if (valid != null && !valid(input)) {
        // (each error with what it names: an extra property, a missing one, a type)
        const errors = valid.errors.map((e) => `${e.instancePath || '/'} ${e.message}${e.params && e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}${e.params && e.params.missingProperty ? ` (${e.params.missingProperty})` : ''}`).join(', ');
        violations.push({address, errors});
        throw Object.assign(new CountinghouseError('INPUT_DATA_VALIDATION_FAIL'), {message: `${address}: ${errors}`});
      }
      const handler = require(path.join(PARTS, m[1], 'handlers', m[2], `${m[3]}.js`));
      return handler(input, partCtx);
    }
  };
}

module.exports = {makeCtx, hopViolations};
