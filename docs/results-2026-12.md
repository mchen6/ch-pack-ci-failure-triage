# How it compares: how we measured, and every result (2026-12-14)

This page backs the "How it compares" section of the README. We asked Claude Code the same question about 10 real CI failures in popular open-source Python projects, four different ways, and scored the 40 answers blind. One of the four is this pack, so the method, every result and the weak spots are all here.

## The result

| How Claude Code reached GitHub | Fully correct, of 10 (scorer 1 / scorer 2) | Token cost for all 10 | Cost per question |
|---|---|---|---|
| **This pack** | **6 / 8** | **$1.12** | $0.10 to $0.14 |
| The `gh` command line | 6 / 7 | $2.69 | $0.17 to $0.38 |
| Code Mode | 5 / 8 | $2.93 | $0.16 to $0.44 |
| GitHub's MCP server | 4 / 7 | $4.94 | $0.31 to $0.82 |

- **On correctness, the pack tied for best. It didn't win.** It matched the best of the other three with each scorer: `gh` with the first, Code Mode with the second.
- **On cost, the pack was the cheapest** on every one of the 10 questions.
- **Nobody made things up.** Neither scorer found an invented test, file, line or error in any of the 40 answers.

Ten questions is a small sample. The cost gap shows up on every question; a difference of one or two correct answers could easily go the other way next time.

## The four ways

- **This pack.** One tool, `ci_failure_triage`. It reads the run history and the logs itself, outside the conversation, and gives the model a short result: the failing step, the error lines that matter, and whether the same failure happened before. It runs on [countinghouse](https://github.com/mchen6/countinghouse) and is installed with [ch-local](https://github.com/mchen6/ch-local).
- **GitHub's MCP server.** GitHub's own hosted server, which gives an agent tools for GitHub. We turned on its Actions and repository tools, read-only. The model calls them one by one and reads what comes back.
- **The `gh` command line.** Claude Code gets a shell and GitHub's `gh` command, and works out which commands to run.
- **Code Mode.** An experimental Claude Code feature: the model writes small scripts that call tools and filter the output. It had both GitHub's MCP server and `gh` available, and used `gh` in all ten conversations.

## The question

Each conversation got one question, with only the address changed:

> Why did CI fail in `https://github.com/<owner/repo>/actions/runs/<run id>`, and is it new, flaky or recurring?

The second half matters in practice. A new failure probably comes from the latest change. A flaky one comes and goes on the same code. A recurring one was already there.

## The ten failures

We didn't choose them by hand. A script went through GitHub's public Python projects from the most stars down, and took the latest failed run on each project's main branch if it passed a fixed set of rules. It looked at 503 projects to find 10. The rules used only GitHub's run data, and no log was read until the list was final.

| Project and run | What broke | Correct verdict |
|---|---|---|
| [swisskyrepo/PayloadsAllTheThings](https://github.com/swisskyrepo/PayloadsAllTheThings/actions/runs/48170608444) | A Markdown style check: blank lines missing in one file | new |
| [HKUDS/Vibe-Trading](https://github.com/HKUDS/Vibe-Trading/actions/runs/49301340406) | Two frontend tests couldn't find a "Scheduled research" menu item | new |
| [sqlmapproject/sqlmap](https://github.com/sqlmapproject/sqlmap/actions/runs/47819792995) | A code check found an unused import in a test file | new |
| [kovidgoyal/kitty](https://github.com/kovidgoyal/kitty/actions/runs/49228860856) | The docs build stopped on a reference to an unknown option | new |
| [nicolargo/glances](https://github.com/nicolargo/glances/actions/runs/49095326597) | Two tests failed on FreeBSD, for two separate reasons | new |
| [feder-cr/Jobs_Applier_AI_Agent](https://github.com/feder-cr/Jobs_Applier_AI_Agent/actions/runs/49159840440) | A data job hit its database's limit for temporary disk space | flaky |
| [squidfunk/mkdocs-material](https://github.com/squidfunk/mkdocs-material/actions/runs/42374562054) | Publishing the docs found two build artifacts with the same name | new |
| [Free-TV/IPTV](https://github.com/Free-TV/IPTV/actions/runs/49144428122) | A push was refused: one file was over GitHub's 100 MB limit | flaky |
| [huggingface/peft](https://github.com/huggingface/peft/actions/runs/49322897300) | 34 tests failed on a deprecation warning from another library | recurring |
| [dortania/OpenCore-Legacy-Patcher](https://github.com/dortania/OpenCore-Legacy-Patcher/actions/runs/49067914277) | The project's own validation script rejected a patch file | new |

<details>
<summary>The selection rules in full</summary>

- **Projects:** public Python projects on GitHub, most stars first. Archived, disabled and forked projects were skipped.
- **The run:** the most recent failed run on the default branch, started by a push or a schedule, among the project's last 25 runs.
- **Skipped:** projects with fewer than 50 runs, or so busy that 50 runs covered less than 12 hours.
- **Skipped:** failures with no later successful run of the same workflow. So every failure here was followed by a pass.
- **Skipped:** runs whose failed logs couldn't be read, or came to 5 MB or more.

</details>

## How the answers were scored

**The answer key came first.** Before any of the four ran, two separate Claude Opus 5.5 sessions wrote down what a correct answer to each question must contain, from the logs and the run history. Each checked the other's work. The key was then fixed.

An answer is **fully correct** only if it gets all three parts right:

1. **What failed:** the error that decided it, and where. The key fixed what had to be named for each run: for some, both the job and the step, or a particular file.
2. **How far it went:** which jobs failed and which didn't.
3. **The verdict:** new, flaky or recurring.

The verdict follows a written rule that looks at the project's last 50 runs:

- **Flaky:** the same code also passed in another run, or the same failure came, went away and came back on one branch.
- **Recurring:** not flaky, and the same failure is in at least one other run.
- **New:** not flaky, and no other run failed this way.
- If the run history can't settle it, the right answer is "can't be told". For one project, mkdocs-material, that was accepted as well as "new", if the answer based it on runs older than those 50.

**Two scorers then marked all 40 answers,** Claude Opus 5.5 (scorer 1) and Claude Sonnet 5.5 (scorer 2). They saw only the answer key and the answers, under random ids, so they didn't know which approach had written which answer.

## Every result

Each cell is scorer 1 / scorer 2 (✓ fully correct, ✗ not), then the cost.

| Project | This pack | `gh` | Code Mode | GitHub's MCP server |
|---|---|---|---|---|
| PayloadsAllTheThings | ✓ / ✓ $0.10 | ✓ / ✓ $0.19 | ✓ / ✓ $0.26 | ✗ / ✗ $0.33 |
| Vibe-Trading | ✓ / ✓ $0.11 | ✓ / ✓ $0.23 | ✓ / ✓ $0.41 | ✓ / ✓ $0.37 |
| sqlmap | ✗ / ✓ $0.12 | ✓ / ✓ $0.17 | ✓ / ✓ $0.16 | ✓ / ✓ $0.31 |
| kitty | ✓ / ✓ $0.11 | ✓ / ✓ $0.25 | ✓ / ✓ $0.44 | ✓ / ✓ $0.52 |
| glances | ✓ / ✓ $0.11 | ✓ / ✓ $0.24 | ✓ / ✓ $0.31 | ✓ / ✓ $0.50 |
| Jobs_Applier_AI_Agent | ✗ / ✓ $0.11 | ✗ / ✗ $0.29 | ✗ / ✗ $0.24 | ✗ / ✗ $0.67 |
| mkdocs-material | ✗ / ✗ $0.10 | ✗ / ✗ $0.36 | ✗ / ✓ $0.28 | ✗ / ✓ $0.56 |
| IPTV | ✗ / ✗ $0.11 | ✗ / ✗ $0.38 | ✗ / ✗ $0.24 | ✗ / ✗ $0.34 |
| peft | ✓ / ✓ $0.14 | ✗ / ✓ $0.28 | ✗ / ✓ $0.20 | ✗ / ✓ $0.53 |
| OpenCore-Legacy-Patcher | ✓ / ✓ $0.11 | ✓ / ✓ $0.29 | ✗ / ✓ $0.40 | ✗ / ✓ $0.82 |
| **Total** | **6 / 8, $1.12** | **6 / 7, $2.69** | **5 / 8, $2.93** | **4 / 7, $4.94** |

Totals are added up before rounding.

**Where the answers went wrong:**

- **The verdict was the hard part.** On IPTV, all four said "recurring" where the rule says "flaky": the same failure kept coming back, but the same code had also passed. Jobs_Applier_AI_Agent was the same kind of case, and only the pack's answer was accepted there, by one scorer of the two.
- **Scorer 1 was stricter about detail.** For the other three approaches it often marked an answer down for describing the right error without naming the exact job, step or file. Scorer 2 accepted all of those descriptions. That explains 7 of their 9 disagreements. Without that requirement, scorer 1's counts would have been 6 for the pack, 7 for `gh`, 8 for Code Mode and 7 for GitHub's MCP server, which puts the pack last.

## What this doesn't show

- **It's a small test:** 10 failures, each asked once per approach, on one day, with one model.
- **The scorers disagreed on 9 of the 40 answers.** If every one of those is counted against the pack, and for the others, the pack comes last on correctness: 6, against 7 for `gh`, 7 for GitHub's MCP server and 8 for Code Mode.
- **The verdict rule is this pack's own.** The answer key uses the rule the pack was built on, which gives the pack a head start on that part. The key applies it to the last 50 runs of every kind; the pack by default reads 100 and leaves out pull-request runs.
- **AI wrote the answer key and did the scoring.** No person re-marked the answers.
- **Cost is not a bill.** It's each conversation's tokens at Anthropic's list prices, as Claude Code reports it. A subscription doesn't charge this way.
- **Only one kind of failure was tested:** GitHub Actions runs in popular public Python projects that later passed again. Private projects, other languages and very busy projects may look different.
- **It covers one version:** the pack at 0.8.0 with ch-local 1.1.0. Other versions may do better or worse.

## The setup, for anyone who wants to repeat it

- **Client and model:** Claude Code 2.1.332 with Claude Opus 5.5 at medium effort, for all 40 conversations.
- **Isolation:** every conversation ran in its own container with a fresh, empty configuration. Web search and web fetch were off.
- **Access:** the same read-only access to GitHub for all four.
- **Permissions:** Claude Code's default mode. If it asked to use a tool outside its setup, the answer was always no. That happened in 3 of the 10 conversations with GitHub's MCP server, and all three still finished.
- **The pack's side:** ci-failure-triage 0.8.0, ch-local 1.1.0, countinghouse 9.0.0. All were measured before their release. ch-local's launcher was the 1.1.0 program, packaged under a development version number.
- **Code Mode's cost:** Claude Code's own figure and the price worked out from its transcripts differed by more than 5% in 8 of 10 conversations. The table uses Claude Code's figure, $2.93. The transcripts give $2.76.
