'use strict';
// GitHub's MCP server as recorded (test/fixtures/mcp-results), and a small
// synthetic world in the same shapes for the cases one recorded failure cannot
// show: several failures, expired, truncated and unavailable logs, a token in
// a log.
const path = require('node:path');

const DIR = path.join(__dirname, 'fixtures', 'mcp-results');
const recorded = (name) => require(path.join(DIR, `${name}.json`)).result;
const text = (obj) => ({content: [{type: 'text', text: JSON.stringify(obj)}]});
const failure = (message) => ({isError: true, content: [{type: 'text', text: message}]});

// The recorded server: the last fifty runs of mchen6/countinghouse, one failed.
function recordedServer() {
  const seen = [];
  const serve = (tool, args) => {
    seen.push({tool, args});
    if (tool === 'actions_list' && args.method === 'list_workflow_runs') return recorded('list_workflow_runs');
    if (tool === 'actions_list' && args.method === 'list_workflow_jobs' && args.resource_id === '42775507169') return recorded('list_workflow_jobs');
    // (the recording's one failed run; any other run that did not pass, listed
    // for its failed jobs, had none)
    if (tool === 'actions_list' && args.method === 'list_workflow_jobs') return text({jobs: {total_count: 0, jobs: []}});
    if (tool === 'get_job_logs') return recorded(`get_job_logs-${args.job_id}`);
    if (tool === 'list_commits') return recorded('list_commits');
    throw new Error(`recorded server: no fixture for ${tool} ${JSON.stringify(args)}`);
  };
  serve.seen = seen;
  return serve;
}

// A runner log: one step that fails with `lines` before the exit line.
function runnerLog(step, lines, exitCode = 1) {
  const at = (i) => `2026-11-10T07:30:${String(i % 60).padStart(2, '0')}.0000000Z `;
  const body = [`##[group]Run actions/checkout@v4`, `Syncing repository`, `##[endgroup]`, `##[group]${step}`, `npm test`, `##[endgroup]`, ...lines, `##[error]Process completed with exit code ${exitCode}.`];
  return body.map((l, i) => at(i) + l).join('\n');
}

const sha = (n) => n.toString(16).padStart(40, '0');

// runs: [{id, conclusion, workflow?, workflowId? (a number), attempt?, branch?, event? (default push; null: none), at, sha?, jobs?: [{id, name, step, log: string | 'expired' | 'expired-client' | 'expired-url' (410) | 'gone' | 'gone-client' | 'gone-url' (404) | 'unavailable', truncate?}], passed?: [name],
//   earlier?: [{attempt, jobs?: [as jobs], passed?: [name]}] (what a listing filtered "all" shows of the attempts before)}]
// commits: {sha: login | null}
function world({runs, commits = {}}) {
  const template = recorded('list_workflow_runs');
  // (the recorded run's own attempt number is left out: listRuns hands one on, and a run says its own attempt or none)
  const {run_attempt: recordedAttempt, ...base} = JSON.parse(template.content[0].text).workflow_runs[0];
  // GitHub gives each workflow its own id, one for all of its runs: here by the workflow's name
  // (a run can say its own).
  const ids = new Map();
  const workflowId = (r) => r.workflowId ?? (ids.has(r.workflow || 'CI') ? ids : ids.set(r.workflow || 'CI', base.workflow_id + ids.size)).get(r.workflow || 'CI');
  const jobTemplate = JSON.parse(recorded('list_workflow_jobs').content[0].text).jobs.jobs[1];
  // (a job's own times when it gives them, startedAt and completedAt, as GitHub's started_at and completed_at)
  const timesOf = (j) => ({...(j.startedAt !== undefined ? {started_at: j.startedAt} : {}), ...(j.completedAt !== undefined ? {completed_at: j.completedAt} : {})});
  const seen = [];
  const byJob = new Map();
  for (const r of runs) for (const j of [...(r.jobs || []), ...(r.earlier || []).flatMap((e) => e.jobs || [])]) byJob.set(String(j.id), j);
  const serve = (tool, args) => {
    seen.push({tool, args});
    if (tool === 'actions_list' && args.method === 'list_workflow_runs') {
      // (a page as GitHub serves one: perPage runs from (page - 1) * perPage, the first page when none is named)
      const from = (Number.isInteger(args.page) ? args.page - 1 : 0) * args.perPage;
      const list = runs.slice(from, from + args.perPage).map((r) => ({...base, id: r.id, name: r.workflow || 'CI', workflow_id: workflowId(r), ...(r.attempt === null ? {} : {run_attempt: r.attempt === undefined ? 1 : r.attempt}), conclusion: r.conclusion, status: r.conclusion == null ? 'in_progress' : 'completed',
        ...(r.event === null ? {event: undefined} : {event: r.event === undefined ? 'push' : r.event}),
        head_branch: r.branch === undefined ? 'main' : r.branch, head_sha: r.sha || sha(r.id), created_at: r.at, html_url: `https://github.com/acme/widgets/actions/runs/${r.id}`}));
      return text({total_count: runs.length, workflow_runs: list});
    }
    if (tool === 'actions_list' && args.method === 'list_workflow_jobs') {
      const run = runs.find((r) => String(r.id) === args.resource_id);
      // (filtered "all": every attempt's jobs, each with its run_attempt -- the earlier attempts' as given, then the latest's)
      if (args.workflow_jobs_filter != null && args.workflow_jobs_filter.filter === 'all') {
        if (run.earlierUnavailable === true) return failure('failed to list workflow jobs: unexpected status code: 502 Bad Gateway');
        const at = (attempt, failed, passed) => [...failed.map((j) => ({...jobTemplate, id: j.id, run_id: run.id, name: j.name, conclusion: j.conclusion || 'failure', run_attempt: attempt,
          ...timesOf(j), steps: [{name: j.step, status: 'completed', conclusion: j.conclusion || 'failure', number: 1}]})), ...passed.map((name, n) => ({...jobTemplate, id: Number(`${run.id}${attempt}8${n}`),
          run_id: run.id, name, conclusion: 'success', run_attempt: attempt, steps: []}))];
        const jobs = [...(run.earlier || []).flatMap((e) => at(e.attempt, e.jobs || [], e.passed || [])), ...at(run.attempt || 1, run.jobs || [], run.passed || [])];
        return text({jobs: {total_count: jobs.length, jobs}});
      }
      // (each job at the run's own attempt, as GitHub's latest listing gives it; attempt: null, none given)
      const at = run.attempt === null ? {} : {run_attempt: run.attempt || 1};
      const jobs = (run.jobs || []).map((j) => ({...jobTemplate, id: j.id, run_id: run.id, ...at, name: j.name, conclusion: j.conclusion || 'failure', ...timesOf(j),
        // (a job's own steps when it gives them, [{name, conclusion}], as GitHub lists them: Set up job, post steps,
        // Complete job included)
        steps: Array.isArray(j.steps) ? j.steps.map((st, i) => ({status: 'completed', number: i + 1, ...st}))
          : [{name: 'Set up job', status: 'completed', conclusion: 'success', number: 1}, {name: j.step, status: 'completed', conclusion: j.conclusion || 'failure', number: 2}]}))
        // (a run's jobs that passed, by name, listed after its failed ones)
        .concat((run.passed || []).map((name, n) => ({...jobTemplate, id: Number(`${run.id}9${n}`), run_id: run.id, ...at, name, conclusion: 'success',
          steps: [{name: 'Set up job', status: 'completed', conclusion: 'success', number: 1}]})));
      return text({jobs: {total_count: jobs.length, jobs}});
    }
    if (tool === 'get_job_logs') {
      const job = byJob.get(String(args.job_id));
      if (job.log === 'expired') return failure(`failed to get job logs: failed to get job logs for job ${args.job_id}: unexpected status code: 410 Gone`);
      // (a 404 is an expiry too, for this call only; and GitHub's client's form of each, from the step before the download)
      if (job.log === 'gone') return failure(`failed to get job logs: failed to get job logs for job ${args.job_id}: unexpected status code: 404 Not Found`);
      if (job.log === 'gone-client') return failure(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/${args.job_id}/logs: 404 Not Found []`);
      if (job.log === 'expired-client') return failure(`failed to get job logs: GET https://github.invalid/repos/acme/widgets/actions/jobs/${args.job_id}/logs: 410 Gone []`);
      // (a status after a URL, no method before it: a lowercase reason, or none)
      if (job.log === 'expired-url') return failure(`failed to get job logs: https://github.invalid/repos/acme/widgets/actions/jobs/${args.job_id}/logs: 410 gone`);
      if (job.log === 'gone-url') return failure(`failed to get job logs: https://github.invalid/repos/acme/widgets/actions/jobs/${args.job_id}/logs: 404`);
      if (job.log === 'unavailable') return failure(`failed to get job logs: failed to get job logs for job ${args.job_id}: unexpected status code: 502 Bad Gateway`);
      const lines = job.log.split('\n').length;
      return text({job_id: args.job_id, logs_content: job.log, message: 'Job logs content retrieved successfully', original_length: lines + (job.truncate || 0)});
    }
    if (tool === 'list_commits') {
      const login = Object.prototype.hasOwnProperty.call(commits, args.sha) ? commits[args.sha] : 'octocat';
      return text([{sha: args.sha, html_url: '', commit: {}, author: login == null ? null : {login}, committer: null}]);
    }
    throw new Error(`world: unexpected ${tool}`);
  };
  serve.seen = seen;
  // (the runs served, so a test can set a run's attempt everywhere GitHub would say it)
  serve.runs = runs;
  serve.logsFetched = () => seen.filter((s) => s.tool === 'get_job_logs').length;
  return serve;
}

module.exports = {recordedServer, world, runnerLog, sha};
