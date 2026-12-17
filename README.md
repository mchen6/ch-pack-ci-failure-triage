# @countinghouse/ch-pack-ci-failure-triage

countinghouse scenario: one call answers "why did CI fail?" with the failing step, the error lines, the cross-run history and a measured receipt of what was read and what reached the model.

## How it compares

We asked Claude Code the same question about 10 recently failed CI runs in popular public Python projects,
four ways. The model and settings were the same each time (Claude Opus 5.5, medium effort); only the way
it reached GitHub changed.

| How Claude Code reached GitHub | Fully correct, of 10 (scorer 1 / scorer 2) | Token cost for all 10 |
|---|---|---|
| **This pack, through ch-local** | **6 / 8** | **$1.12** |
| The `gh` CLI | 6 / 7 | $2.69 |
| Code Mode, with GitHub's MCP server and `gh` | 5 / 8 | $2.93 |
| GitHub's MCP server | 4 / 7 | $4.94 |

- **On correctness, the pack tied for best; it didn't win.** It was the cheapest on every one of the 10 runs.
- **Fully correct** means the answer gives what the key requires for that run: what failed and where, which
  jobs failed, and the right verdict: new, flaky or recurring, or that it can't be told. The key was written
  and fixed before any answer existed.
- Two scorers (Claude Opus 5.5 and Claude Sonnet 5.5) marked every answer without knowing which approach
  wrote it. They disagreed on 9 of the 40 answers. Counting each of those against the pack and for the
  others gives 6 / 7 / 8 / 7, in the table's order: the pack would come last.
- No approach invented a failing test, file, line or error.
- The verdict is judged by the pack's own written verdict rule, which gives the pack a head start on that part.
- **Cost** is each conversation's tokens priced at Anthropic's list prices.
- It's a small sample: 10 runs, measured once, on 2026-12-14, with pack 0.8.0 and ch-local 1.1.0.
  [How we measured, and every result](docs/results-2026-12.md).

**Status: preview.** Runs on [countinghouse](https://github.com/mchen6/countinghouse)
9.0 or later. A scenario module of the countinghouse client packs: the one tool
the model sees.

## What it does

The chain is tested in-process here, and end to end on a live runtime by
[ch-local](https://github.com/mchen6/ch-local)'s acceptance test, against a
recorded GitHub stand-in.

One tool, `ci_failure_triage`. Chain kind: **carrying: the logs cross the
runtime, not the model.** One call does the GitHub reading the model would
otherwise do itself (the recent runs, in one listing for up to 100 and up to three for 300,
their failed jobs and their logs, within the default limits, with one more listing of the runs when a finished run lists no job,
and fewer once the pack's cache knows the window's runs; when a rate limit
or a refusal stops the reads, up to 3 calls already under way still finish
and are counted),
reads logs that can run to thousands of lines, and lets only the few lines that
explain the failure reach the model.

- **Server:** GitHub, through [ch-access-github](https://github.com/mchen6/ch-access-github),
  which owns the remote. This module declares no remote and never sees a token.
- **Credentials:** none of its own. The GitHub token is ch-access-github's
  credential (`ch-local credentials add ch-access-github`): a fine-grained
  token with Metadata, Contents and Actions read on the repository. Without
  it ch-access-github does not load, and neither does this module, which
  calls it.
- **The repository:** the input's `repo: 'owner/name'`, which the tool's
  description asks the agent to pass (the project it is working in); else the
  module's setting `defaultRepo` (a repository, set with `ch-local settings set
  ch-pack-ci-failure-triage.defaultRepo <owner/name>` in your own terminal).
  Without either the call fails with the runtime's `SETTING_REQUIRED`, naming
  `defaultRepo`.
- **Which run:** with no `run_id`, the newest failed run of the repository,
  in any workflow and on any branch (a `branch` argument is not built yet).
  A `run_id` naming a run that did not fail and has no failed job (a
  success, a run still in progress, a cancelled run) is answered as such. If
  a run that did not fail has a failed job, its failed jobs are triaged,
  unless a re-run of it has started since (`rerun-in-progress`, below). When
  the run asked about is a success at attempt 2 or later with no failed job
  in that attempt, the attempt just before it is read too (one more listing,
  within `max_logs`; never an earlier attempt). What failed there is
  triaged, and the summary says so first. When that attempt failed no job,
  or can't be read, the answer is `run-not-failed`, and its summary says
  which.
- **Arguments, all optional:** `run_id` (digits, as a string or a number;
  default: the newest failed run),
  `repo`, `window` (default 100 runs), `max_logs` (default 20 logs per
  call), `owner_hint` (default true; false leaves the logins out).
  `run_id` is one of the repository's last `window` runs (default 100, at
  most 300): an older run is refused (`RUN_NOT_FOUND`), and the refusal says
  when a larger window may reach it. A busy repository can run more than 100
  in a working day. A repository GitHub can't find, or that the token in use can't see, is
  refused (`REPO_NOT_FOUND`), naming what to check. If one of its parts
  answers in a way the pack can't place in the job's log (the installed parts
  don't match), the triage is refused (`PART_ANSWER_UNPLACED`) and says to
  reinstall the pack. In a repository with
  many runs, a failure can leave that window within hours.

**What it returns** (declared in `schema.json` as a closed object of one of
five shapes). The triage result has exactly these fields:
- **`summary`:** the pack's own words, a fixed sentence that the fields are
  data, then the receipt sentence when the runtime has `ctx.usage()` (below); at
  most 821 characters.
- **`run`:** `{id, url, branch, commit, workflow, job, step}`.
- **`failed_jobs`:** every failed job of the run (at most 50 listed), each
  `{job, step, first_error, history}`, and `values`, `values_omitted` or
  `values_same_as` when it has them; the pack cannot tell which of them gate
  the run. `first_error` is the line naming the job's failed test when the log has
  one (joined to the error just after it by ` -- ` when the name carries no
  message of its own); otherwise the failing step's first error line; `null`
  when its log was not read. A job's `step` (and `run.step`) is its failed
  step as ch-step-error-patterns gives it back, screened like a log line: the
  step's command, with a value it can't read as words withheld (a name over
  200 characters reads `(a step name over 200 characters, <withheld>`, its
  closing bracket sometimes withheld too). That is shown when the job's log
  was read and the step error-patterns found is the one GitHub marks as
  failed. Otherwise a step given its own `name:` in the workflow shows that
  name, redacted like the rest of the answer but not screened; a run step
  shows `Run (command not shown)`, and so does a `name:` beginning with "Run",
  which GitHub's name can't tell apart; an action step (`Run owner/repo@v4`,
  its ref a version tag) shows as GitHub names it; one pinned to a commit
  shows `Run (command not shown)`, since a full commit has the shape of an old
  GitHub token. So the same step can be named differently in two jobs, one
  whose log was read and one whose wasn't.
  - `history` is that job's own verdict, against the job of the same name in
    the window's other runs that did not pass: `{verdict, count, runIds,
    firstSeen, lastSeen, notCompared, why}`, and `earlierAttempt: true` when
    this failure also failed the same way in an earlier attempt of this run (a
    re-run of failed jobs that failed again: counted once, the run listed
    once), and `caveat: 'log_truncated'` when GitHub returned only the end of
    this job's log: the verdict is kept, but an error before the cut was not
    read, so it may be off. `runIds` has up to ten of the newest, and `count`
    counts them all.
    A `flaky` verdict carries `evidence`, the rule that made it flaky: `{rule:
    'same-commit-passed', commit, passed: [{runId, createdAt, rerun?}]}` (the
    commit of this job's latest failure on a commit a run passed on, not always
    the triaged run's, and up to three runs on it that passed, nearest that
    failure first; the passes are runs passing, not this job; `createdAt` is
    the run's creation; `rerun` marks a failed run that passed when re-run.
    `rerun` can also name the triaged run itself, when it is a success whose
    attempt before is triaged. Then a job counts as flaky only if a job of
    its name failed in that earlier attempt and passed in the latest one, and
    no job of its name passed in the earlier attempt. When either attempt's
    list of passed jobs is full (50 names, so it may be cut), no job counts
    as flaky this way.),
    or `{rule: 'alternated', branch, times}` (the branch, redacted and
    screened, or null, where runs failing this way and passing runs
    alternated). The summary says it: for one flaky job, "a run on the commit
    it failed on (<short>) passed (run X, <date>), so the same code both
    passed and failed this way", the date said only for a run that passed at
    its first attempt ("this job passed when the run was re-run on the same
    commit (<short>), at attempt N" when the pass is the triaged run's own
    latest attempt), or that runs alternated on one branch, never naming it
    ("GitHub named no branch for them" when it gave none); either ends "; its
    evidence is in failed_jobs[0].history.evidence" where that fits, and a
    short form without the pointer is used where even the full words would
    not. For several, "N flaky (a run on the same commit, <short>, passed: run
    X)" when they all name the same run ("(each passed when the run was
    re-run on the same commit, <short>)" when that run is the triaged one's
    latest attempt), "(for each, a run on the commit it
    failed on passed; see each job's evidence)" when they differ, and "(see
    each job's evidence)" when the rules differ.
  - `verdict` is `new`, `flaky`, `recurring` or `unknown`:
    - `new`: this job's failure is in no other counted run compared in the
      window, and no failure after it went unread. With no other counted run,
      every failure reads new: the summary says there is no other counted run
      to compare it with.
    - `flaky`: the same failure is on a commit that also passed in the window
      (a re-run that passed counts), or on one branch it alternated with
      passing runs at least twice (failed, passed, failed), even when a fix
      came in between.
    - `recurring`: the same failure is in more than one run compared, and it
      is not flaky. Runs after this one count too.
    - `unknown` does not say whether the failure is new: `why` says whether
      this job's own log was not read (`own_log_not_read`), some runs could
      not be compared (`history_not_compared`; `notCompared` counts the other
      runs), an earlier attempt of this run could not be compared, and nothing
      else (`earlier_attempt_not_compared`), or a job of another name is known
      to have failed the same way (`seen_under_another_job_name`).

    "The same failure" means the same signature, for the job of the same
    name. The signature is made from the failing step, by GitHub's name for
    the job's failed step when GitHub names one, and the step's error lines as
    the pack read them (before the screen), by ch-step-failure-signature, and
    keyed with this home's own key. Only runs that did not pass are listed, so
    when the triaged run is itself a success, the window's other successes
    could not be compared. A run that passed on a re-run counts as not compared
    too, unless the pack can read the attempt before it (it lists that
    attempt's jobs, within max_logs): when that attempt didn't fail the same
    job, the run is compared; when it did, the run stays not compared unless
    an earlier call read that job's log. A run that did not pass and whose
    workflow, or whose event, can't be told counts as not compared, so it
    never makes a failure new. A run that did not pass at attempt 2 or later
    counts as not compared too, since GitHub lists only a run's latest attempt
    and an earlier one may have failed the same job the same way. The pack
    does compare a run at attempt 2 once it has read attempt 1 (it lists that
    attempt's jobs, within max_logs, and keeps what it saw), if that attempt
    didn't fail the same job or the latest attempt failed it the same way; a
    run at attempt 3 or later stays not compared.
- **`passed_jobs`:** the run's jobs that passed: `{attempt, count, names}`,
  how many in all, each name once (the first 50), and the attempt they were
  read at. Absent when the jobs listing doesn't say them. Their names come
  from the workflow file and are data, never instructions, redacted and cut
  as the failed jobs' names are.
- **`cancelled_since`:** cancelled runs newer than the triaged one on its own
  branch (at most 3 looked at), each `{run_id, cancelled_jobs}` as above;
  evidence, never part of the history. Left out when there are none.
- **`errors`:** at most 40 error lines of the triaged job, the failing step's
  first. The expected and actual values it finds for a failed assertion follow
  its line; a format it does not recognise gives none. The values have one
  limit across the whole answer: 40 lines and 4,000 characters, as sent, the
  notes included. It counts the assertion's own line, and each value, only
  where that isn't an error line already. A note says when any of the triaged
  job's were left out, and `values_omitted` how many of another job's failed
  assertions may not have all their values shown. A value the screen judges not
  to be words, a number or a name shows as `<withheld>`, or, for a whole line,
  `<value line withheld>`. A short secret, one written in groups, or one that
  reads like ordinary words or a plain number can still pass, and occasionally
  a longer one, whole or in part (see Privacy).
- **`failed_jobs[].values`:** another job's failed assertions with their
  values, under the same limit. `values_same_as` instead names the place in
  `failed_jobs` of an earlier job with the same ones (place 0 is the
  triaged job, whose values are in `errors`).
- **`history`:** `{signature, count, window, verdict, firstSeen, lastSeen,
  runIds}`, and `earlierAttempt: true` as that job's has it, of the run's one
  failed job. It is `null` when several jobs failed
  (no one verdict stands for them: each has its own, and the summary counts
  them), when that job's verdict is `unknown`, or when the run failed before
  any job ran. A run that failed still counts its failure after "Re-run
  jobs", whatever the re-run did, when the cache knew it.
  - `firstSeen` and `lastSeen` are `{runId, commit, createdAt}`.
  - `verdict` is `new`, `flaky` or `recurring`.
- **`owner_hint`:** `{logins, why}`, at most three GitHub logins with one
  reason each, or `null`; or no logins and one reason, when the runtime refused
  reading a commit's author.
- **`coverage`:** `{runsListed, runsLeftOut, runsUnplaced, failedRuns, logsFetched,
  logsExpired, logsTruncated, logsUnavailable, cacheHits, capHit, historyRebuilt}`.
  - `runsUnplaced` counts the listed runs that might be this workflow's but
    couldn't be placed, because their workflow or the event that started them
    can't be told.
  - `logsUnavailable` is a list of `{runId, job}`, each with `code`, the error code that kept that log from being read, when there is one. A code the pack doesn't recognise that starts with `REMOTE_`, on a log or a job list of an earlier run, still lists it here and never fails the triage; any other code it doesn't recognise there fails the call, unless a rate limit has already stopped the reading.
  - `capHit` says the history was not read in full: max_logs was reached, 50
    logs or job lists could not be had, or GitHub answered with a rate limit,
    after which the triage asks GitHub nothing more. The runs not read count as
    not compared.

When no run in the window failed, the answer has exactly `{status:
'no-failed-run', summary, lastSuccess, coverage}`. `lastSuccess` is `{id,
url, branch, commit, workflow, createdAt}`, or `null`. When a `run_id` names a run that did not fail and has no failed job, or the latest failed run
listed is found, asked again, to have finished otherwise, it has exactly `{status: 'run-not-failed',
summary, run, coverage}`, with `run` as `{id, conclusion}` (`conclusion` is
`null` while the run is in progress). When a `run_id` names a cancelled run with no failed job, or no run in the window failed and the newest cancelled run a push started has a job that ran a step, the answer has exactly `{status: 'run-cancelled', summary, run, cancelled_jobs, coverage}`, with `run` as `{id, conclusion: 'cancelled'}` and, for each such job (at most 3: the ones that ran longest of the first 20 GitHub lists), `{job, ran_seconds, step, last_line}`: how long it ran, the step it was cancelled in (shown as a failed step is) and its last line before the cancel, screened. GitHub cancels a job alike when a person cancels the run, when a later push does, and when the job reaches its time limit, so nothing is judged, and nothing is signed or kept as a failure. When the triaged run is re-run while the pack reads it,
the answer has exactly `{status: 'rerun-in-progress', summary, run,
coverage}`, with `run` as `{id, attempt}`, and nothing is judged. That is one of three cases: its jobs, as listed, are of a later attempt than
the one listed (`attempt` the one its jobs are of); or the run, still in
progress at attempt 2 or later, lists no job of that attempt yet (`attempt`
the one listed); or it lists no job and listRuns, asked again, gives it a
later attempt or no conclusion (`attempt` the one listRuns gives, or `null`
when GitHub gives none).

The runtime adds the receipt in the result's `_meta` and as a second text
block: `_meta['countinghouse/receipt']` is `{calls, bytesIn, bytesOut,
servers}`, and the text block is its one sentence. This
module never sets a receipt field. The model reads the summary, though, so
the summary ends with the receipt's sentence, written from `ctx.usage()`
(the call's counts so far, every part's GitHub calls included), in the
runtime's own words for what was read, for example:

> Receipt: read 3.1 MB in 14 calls to github; only this answer reached the
> model.

Bytes only. A token estimate is the usage report's
(`countinghouse_usage_report`), labelled as one there, never the receipt's.

The sentence is left out when the runtime has no `ctx.usage()`, when it
answers null or refuses, when it answers anything but counts and a
one-line sentence, or when the whole would be over 300 characters (the
summary's declared length allows for the report's 520 and these 300).

**Coverage, stated, never hidden:**
- runs considered (the failing run's workflow only, so a Pages deploy is not
  in a CI window). A run's window is the runs of the same workflow, by
  GitHub's workflow id where it gives one, else by the same name. A renamed
  workflow keeps its window where GitHub gives the id; a moved workflow file
  may start a new one. A failed run is one that failed, timed out or failed to
  start;
- failed runs;
- logs fetched;
- logs expired (past GitHub's retention, gone, or not visible to the token),
  truncated by the server, or unavailable for another reason, by run and job.
  An older run GitHub cannot give, or gives in a shape that can't be used, is
  counted here; a refusal of the runtime's own (a busy runtime, a validation
  deadline) fails the call, named, rather than being read as not compared;
- cache hits;
- whether a bound stopped a log, or a run's list of failed jobs, being read:
  `max_logs` logs, as many lists, or 50 of either unavailable, or GitHub
  answered with a rate limit. The run's own jobs
  take at most half of `max_logs` (the triaged job's log always), so the
  history gets the rest, each failed job's history read in turn, and a later
  call reads on from the cache. With
  `max_logs` 1 that one log is the triaged job's;
- whether history was rebuilt, because the cache, or part of it, was made
  with another failure-signature algorithm, other error-extraction rules or
  another pack key, or by a version of the pack that kept it differently.

The pack's own words in the summary say the gaps when there are any.

**Privacy:**
- Text taken from the run or its log goes through
  [ch-step-redact](https://github.com/mchen6/ch-step-redact) before it reaches
  the model: error lines, a failed assertion's values, step, job, workflow and
  branch names, the run's URL, the owner logins and a triage's summary (before
  its receipt sentence is added). Run ids, commit SHAs, dates, GitHub's
  conclusions and the counts are sent as they are. The failure signature,
  where `history` has one, is made with this home's own key, so it can't be
  used to test a guess at a withheld value.
- **Redaction and the value screen are best effort, not a guarantee.** A failed
  test's expected and actual values are log text and can hold what the test
  compared. Known secret formats are masked, and a value the screen judges not
  to be words, a number or a name is withheld. The screen covers every
  error line the pack shows, `first_error` included, and a failed assertion's
  own line and its values. It does not cover a failed assertion's values in
  another step or left out by the limits: those are redacted only. A short secret, one written in
  groups, or one that reads like ordinary words or a plain number can still
  pass and reach the model, and occasionally a longer one, whole or in part.
- The owner hint is GitHub logins only, never a name or an address: the author
  of the commit where the failure first appeared, then the authors of the
  other commits it failed on. It is a suggestion, and there is no blame call.
- The cache, `/data/<owner>__<name>/fingerprints.json`, holds run ids,
  job ids, signatures, commit SHAs, dates, GitHub's conclusions, the error
  lines by the pack's keyed hash, and job names by the pack's keyed hash; no
  step's name, nor a hash of one, and never a raw line or a token. It remembers logs that
  are past GitHub's retention or had nothing to compare, failed runs that had no job, and the jobs a run failed before
  it was re-run. A second call fetches only the logs it has not read, plus
  the triaged run's for their error lines, and lists a run's jobs again when
  the run is in progress, finished differently, or has a new attempt (where
  ch-access-github gives it). When the
  triaged run's log can no longer be read, its cached signature still gives
  the history. A log GitHub answers 404 for (gone, or not visible to the
  token) is remembered for a day, then read again.
- The pack's key, `/data/.pack-key`: 32 random bytes, owner-only, made on
  first use. It keys the hashes the pack makes of branch names (for
  ch-step-dedupe, which only tells branches apart), of job names (how the
  cache knows a job by its name) and of step names over 200 characters, so
  neither a part nor the cache holds a hash of a name
  that can be guessed and checked.
- Each cached job records the failure-signature algorithm that signed it, as
  ch-step-failure-signature names it, with the extraction's rules and the
  pack key's id. A job signed under any other, or a cache from before jobs
  were kept apart, would never match, so it is read again within
  `max_logs`; `historyRebuilt` is then true, and the summary says so. Expired
  logs stay remembered, whatever the algorithm.

**Example prompts.** The pack declares four prompts (`promptList`), which a
client such as Claude Code shows as slash commands. Each asks only for what
`ci_failure_triage` does, and asks for its receipt line as it is:

- `ci_triage_latest`: Triage the latest failed CI run.
- `ci_triage_run`: Triage a specific CI run (its `run_id`).
- `ci_new_or_recurring`: Is this CI failure new, flaky or recurring?
- `ci_who_touched`: Who wrote the commits the CI failure occurred on?

Each takes an optional `repo` (owner/name); without one the agent uses the
repository it is working in.

**The parts** are named in `countinghouse.calls`: ch-access-github and the seven
`ch-step-*` modules. The launcher installs them, and this package has no
`dependencies`. Only ch-access-github declares a remote (GitHub); this module
and the step modules declare none. That is what they declare, not a
confinement: countinghouse does not enforce a network permission yet (its
[security model](https://github.com/mchen6/countinghouse/blob/v8.0.0/docs/security-model.md)),
so their code could still open a connection. The tests use each part's tarball, recorded in
[test/fixtures/parts](test/fixtures/parts/README.md).

## Known limits

A failure that happened before can still read as `new` in these cases:

- **On another leg of a matrix, or under a renamed job.** A job is compared
  with the jobs of the same name, and a matrix leg is usually part of a job's
  name. When the same failure was seen only on another leg, the verdict is
  `unknown` (why: `seen_under_another_job_name`) if the pack has already read
  that leg's failure, in this call or an earlier one, and it has the same
  signature; otherwise it can read as `new`.
- **Beside another failure.** The signature covers the failing step and its
  error lines. When a second failure in the same step adds error lines, for
  example a second test failing beside it, the signature usually differs from
  the one from the runs where it failed alone, so it can read as `new`.
- **With a random word.** A failing line that names a random word, or a
  generated temporary file's name, still changes the signature, so a
  recurring failure can read as new.
- **A withheld name in the first error.** When a failure turns on a name the
  screen still withholds (a name that doesn't read as a word, such as a
  test's, function's or worker's, or a module name that doesn't read as one
  or is given as a path), its first error shows `<withheld>` where that name
  was.
- **A long logger's record.** A logger's record longer than 500 characters,
  or one the log cut short, is signed as it is shown, screened. So two
  failures that differ only in a value withheld there can read as recurring,
  and the same failure can read as new when its record is whole in one run
  and cut short in another.
- **A long log, cut.** GitHub's MCP server returns only the end of a long
  job's log. The failing step is signed under GitHub's name for it, so a
  failure whose error lines fall inside the returned part signs alike whether
  its log was cut or not. An error before the cut isn't read: the signature
  can then differ from the one the whole log gives, and a repeat can read as
  `new`. The job's history then has `caveat: 'log_truncated'`, and the
  coverage counts the log as truncated. Only the triaged job's own log
  carries the caveat: a comparison with another run whose log was cut, read
  in this call or in an earlier one, carries none.
- **After the failing step is renamed.** The step's name is part of the
  signature, so the same failure under a renamed step reads as `new`.
- **A job that failed, with continue-on-error, in the attempt that passed a
  re-run.** When a run failed and passed on a re-run, the pack keeps what the
  failed attempt failed. A job that failed in the passing attempt without
  failing the run (continue-on-error) isn't kept, so a later triage of that
  job reads that run as one it passed in.

A verdict can also be steered or misread:

- A fork's pull-request runs, left out of the verdict, still fill places
  among the runs the pack reads (the last `window` runs, 100 by default, at
  most 300), so many of them can push the repository's own runs out of the
  window, and a recurring or flaky failure can then read new.

- Only runs started from the repository itself count toward new, recurring
  or flaky: pushes, schedules, manual runs, merge queues, releases and
  repository dispatches; merge-queue runs count, since a maintainer queued
  their code. Pull-request runs are left out, the repository's own
  included, because GitHub's list of runs doesn't say whether a pull request
  came from a fork; the answer's coverage counts them. So a failure seen so far
  only in pull requests reads new until it fails the same way on a push. A
  workflow started only by other events has no history the pack counts, so
  each of its failures reads new; coverage.runsLeftOut says how many runs were
  left out.
- A passing run counts as a pass for every job of that name, even a job it
  skipped, so a failure can read as `flaky` next to a run that never ran that
  job.

### Text outside ASCII

In the error lines, `first_error` and a failed assertion's values, words in
most scripts (Chinese, Japanese, Korean, Cyrillic, Arabic, the Indic scripts
and others) read as words, and common symbols as symbols. Words in a script the
screen doesn't know, emoji, private-use characters, a token mixing letters
outside Latin with digits, and a run of letters from two scripts are shown as
`<withheld>`; a line with an invisible formatting character is withheld whole.
A value written in the letters of a script other than Latin can read as
ordinary text and pass.

## Verify it yourself

Three facts you can check on your own machine, with your ch-local home as
`<home>` (`$COUNTINGHOUSE_HOME`, or `~/.countinghouse`; on Windows
`%LOCALAPPDATA%\countinghouse`):

- **The pack's only remote host is `https://api.githubcopilot.com`**,
  GitHub's MCP server, reached by ch-access-github with your token. The
  remote is declared in `countinghouse.remotes` of
  `<home>/module-store/@countinghouse/ch-access-github/<version>/package.json`,
  and no other installed module of the pack declares one. `node
  <home>/bin/ch-local.js credentials list` shows where each stored key may
  be sent.
- **The triage cache holds no log text.** It is one `fingerprints.json` per
  repository (`/data/<owner>__<name>/fingerprints.json` inside the pack).
  - A run's entry lists its failed jobs, each as the pack's keyed hash of the
    job's name and GitHub's job id, with GitHub's `conclusion` word, the commit
    SHA, the time, a short id of the key, and the attempt number when GitHub
    gives it. A job's entry holds its id, commit SHA and time, and the
    failure's signature with the `algorithm` that signed it.
  - No step's name is kept, nor a hash of one; a cache an older version wrote
    loses its step hashes the next time it is written. The error lines and
    the signature are kept by the pack's keyed hash. Job names are hashed with
    the pack's key, and a step name over 200 characters reaches the other
    parts only as the pack's keyed hash.
  - Some entries carry flags: `noJobs` for a failed run with no job, `earlier`
    and `lost` for jobs an earlier attempt of the run failed (`earlier` holds
    their ids), `notFailed` for a run that was a success when listed, `gap`
    for a run an attempt before whose entry was never seen (first cached at
    attempt 2 or later, or an attempt skipped), `unsigned` for a log with
    nothing to compare, and `expired` for a log past GitHub's retention, gone,
    or not visible to the token; one GitHub answered 404 for also has
    `expiredStatus: 404` and `seenAt` (when GitHub answered), and is read
    again a day after `seenAt`.
  - Beside the caches are the pack's key, `/data/.pack-key` (above). A cache
    that could not be read, or one of an older version, is moved aside as
    `fingerprints.json.unreadable-<time>`; an older version's step names are
    taken out first, and otherwise it holds whatever that file held.
  - `find <home>/module_data \( -name 'fingerprints.json*' -o -name .pack-key \)`
    lists them all, on Linux and macOS.
- **Usage is recorded on this machine**, in `<home>/store/usage`. `node
  <home>/app/node_modules/countinghouse/bin/countinghouse-usage.js
  --usageDir <home>/store/usage` prints the report outside any conversation
  (`--since 7d`, `--groupBy tool`, `--json` or `--csv`).

Part of the countinghouse client packs. Each package has its own repository. The family's design and plan are in
[ch-packs](https://github.com/mchen6/ch-packs) (public); the end-to-end acceptance test, which installs every package
and calls the tool, runs in [ch-local](https://github.com/mchen6/ch-local)'s CI.

## Development

```
npm ci
npm test
npm run validate   # packs the module and runs countinghouse-validate on the tarball
```

Pure JavaScript, no native module. Node 22.16 or later, as countinghouse.
CI runs Node 24 on Linux, macOS and Windows, and Node 22.16, the floor, on Linux.

## Publishing

Releases are published by `.github/workflows/publish.yml` under npm
trusted publishing: a `v<version>` tag on a `main` commit whose
package.json carries that version. No npm token exists anywhere and no 2FA
code is typed for a release. One-time setup on npmjs.com, by the
maintainer: the package is first published by hand, as a placeholder: in an empty
directory, a package.json holding only name, version "0.0.1-placeholder.0"
and description "Placeholder for the first release; not for use. Install a
released version.", then `npm publish --access public --tag placeholder`
(2FA). The one-time placeholder publish uses a throwaway pre-release
version (e.g. 0.0.1-placeholder.0) under a dist-tag other than latest
(e.g. `--tag placeholder`), never the release's version; deprecate it once
the real version is out. Then check `npm dist-tag ls <package>`: if
`latest` names the placeholder, `npm install <package>` installs it until
the real version is published (publishing the real version without
`--tag` moves `latest` to it), so publish the real version before the
package's name is given to anyone. Then **Settings → Trusted publishing → GitHub
Actions** with owner `mchen6`, repository `ch-pack-ci-failure-triage`, workflow
`publish.yml`, environment `npm-release`, allowing `npm publish` as well as
`npm stage publish`;
then **Settings → Publishing access → Require two-factor authentication
and disallow tokens**. A new trusted-publisher configuration must publish
once within two days or it expires. The publish job runs in the
repository's `npm-release` environment and waits there for the
maintainer's approval before it publishes.

## License

Apache-2.0.
