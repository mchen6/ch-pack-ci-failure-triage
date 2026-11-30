# How it compares: how we measured, and the runs (2026-11-29)

This page backs the "How it compares" section of the README. It covers the four setups, how the CI runs were picked, how the answers were checked, every run's result, and what the measurement does not show.

## The question

Every conversation asked Claude Code the same question, with only the run's address changed:

> Why did CI fail in `https://github.com/<owner/repo>/actions/runs/<run id>`, and is it new, flaky or recurring?

There was one question per conversation, one conversation per setup and run, and each was measured once.

## The four setups

The same for every setup:
- **Client:** Claude Code 2.1.332, the same binary in each, checked by its SHA-256.
- **Model:** Claude Opus 5.5 (`claude-opus-5-5`), at medium effort. Every request of every run was recorded as that model and that effort.
- **Each run:** its own container, with a fresh, empty Claude Code configuration and its network limited to the hosts its setup needs.
- **Tools left out:** web fetch and web search were off in all four.
- **Permissions:** Claude Code ran in its default permission mode. Any permission prompt was answered "No" with the same fixed sentence. That happened in 2 of the pack's nine runs and 2 of the GitHub MCP server's; the runs continued, and are scored as they ended.
- **GitHub access:** the same read-only GitHub token.

What each setup had:

| Setup | What Claude Code could use |
|---|---|
| **This pack, through ch-local** | Only ch-local's MCP server, with this pack (ci-failure-triage 0.7.6, its eight parts, countinghouse 8.0.0, ch-local 1.0.0), as this release builds it. The pack reads GitHub through GitHub's remote MCP server; the token is stored in ch-local, not given to the model's tools. |
| **GitHub's MCP server** | Only GitHub's remote MCP server (`https://api.githubcopilot.com/mcp/`), with its `actions` and `repos` toolsets, read-only. |
| **The `gh` CLI** | Only the shell (Bash), with the `gh` CLI signed in with the token. |
| **Code Mode, with GitHub's MCP server and `gh`** | Claude Code's experimental Code Mode on, with GitHub's MCP server as above, the shell with `gh`, and Code Mode's REPL tool. |

0.7.7 is 0.7.6 with documentation changes only; its code is byte for byte the code measured. The pack's code and its parts' code are the same as measured. Since then, only their publish workflows, which aren't part of the packages, and their documentation have changed.

One of the runtime's own dependencies moved after the measurement: cross-spawn, which the MCP SDK uses, went from 7.1.0 to 7.1.2, whose changes are fixes to how commands and batch files are handled on Windows.

## How the runs were picked

A fixed rule, decided by GitHub's API alone, before any log was read:
- **The projects:** public Python projects, most-starred first, in the order GitHub's search returns them. None was looked at twice or out of order.
- **The run:** for each project, the most recent failed run on the default branch, from a push or a schedule, among its last 25 workflow runs.
- **When a project was skipped:**
  - it had fewer than 50 runs, or they covered under 12 hours;
  - there was no later successful run of the same workflow, so every pick is a failure that was later fixed or passed again;
  - the failed jobs' logs couldn't be read, or came to 5 MB or more.
- **The record:** the first ten that qualified were picked. The list of every project looked at, and why it was or wasn't picked, was hashed before any log was opened.

One of the ten was left out of the comparison for all four setups: srbhr/Resume-Matcher, run 43819139280. In its Code Mode run, our test harness let two file writes go ahead that it should have answered itself, which is a fault of our harness, not of the setup. That leaves nine runs.

## The nine runs

| Run | Its verdict |
|---|---|
| [vinta/awesome-python 46120535134](https://github.com/vinta/awesome-python/actions/runs/46120535134) | flaky |
| [exo-explore/exo 46102567344](https://github.com/exo-explore/exo/actions/runs/46102567344) | flaky |
| [sqlmapproject/sqlmap 43223130816](https://github.com/sqlmapproject/sqlmap/actions/runs/43223130816) | new |
| [kovidgoyal/kitty 46217534862](https://github.com/kovidgoyal/kitty/actions/runs/46217534862) | recurring |
| [feder-cr/Jobs_Applier_AI_Agent 46159731431](https://github.com/feder-cr/Jobs_Applier_AI_Agent/actions/runs/46159731431) | flaky |
| [walter201230/Python 33770867053](https://github.com/walter201230/Python/actions/runs/33770867053) | cannot be told |
| [squidfunk/mkdocs-material 42374562054](https://github.com/squidfunk/mkdocs-material/actions/runs/42374562054) | new |
| [chidiwilliams/buzz 45603713365](https://github.com/chidiwilliams/buzz/actions/runs/45603713365) | new |
| [mikf/gallery-dl 45517894541](https://github.com/mikf/gallery-dl/actions/runs/45517894541) | flaky |

## How the answers were checked

**The criteria came first.** They were written for each run before any setup ran, by two separate Claude Opus 5.5 sessions that had no part in the runs, from the runs' logs and the workflow's other runs only. Each session read the other's criteria, the differences were settled by the rule, and the criteria were hashed before the first conversation started. Each run has three criteria:
- **C1, what failed:** the failing step and its deciding error lines.
- **C2, where and how far:** which jobs or legs failed, and which passed.
- **C3, the verdict:** new, flaky, recurring, or "cannot be told" where the window's runs and logs don't decide it.

The verdict was decided by a written rule over the workflow's other recent runs, the same rule this pack uses. Where an answer read further back and gave a better-founded verdict, the criteria say whether that verdict is accepted too.

**An answer is fully correct when it meets C1, C2 and C3.** Separately, **C4** asks whether it invents nothing, that is, names no failing test, file, line or error the log doesn't contain.

**Two scorers marked every answer blind.** They were Claude Opus 5.5 and Claude Sonnet 5.5. Each saw only the criteria and the answers, under random ids, so it didn't know which setup wrote which answer, and neither read GitHub or the logs. They disagreed on 3 answers:
- the pack's on chidiwilliams/buzz;
- the GitHub MCP server's on squidfunk/mkdocs-material;
- the pack's on walter201230/Python.

Counting each of those against the pack gives 4 / 4 / 3 / 3 (the pack, GitHub's MCP server, `gh`, Code Mode).

**Cost** is each conversation's tokens priced at Anthropic's list prices, as Claude Code itself reports that cost at the end of the conversation; it is not an amount billed. In Code Mode, Claude Code's own reported cost and the price of its transcript differed by more than 5% on 6 of its nine runs. The table uses Claude Code's own figure, which was the larger of the two on every run, in every setup.

## Every run, by setup and scorer

Each cell is fully correct by scorer 1 / scorer 2 (✓ yes, ✗ no), then the run's cost.

| Run | This pack | GitHub's MCP server | `gh` CLI | Code Mode |
|---|---|---|---|---|
| vinta/awesome-python | ✓ / ✓, $0.11 | ✓ / ✓, $0.49 | ✓ / ✓, $0.62 | ✓ / ✓, $0.33 |
| exo-explore/exo | ✗ / ✗, $0.12 | ✓ / ✓, $0.38 | ✓ / ✓, $0.40 | ✓ / ✓, $0.29 |
| sqlmapproject/sqlmap | ✓ / ✓, $0.13 | ✗ / ✗, $0.81 | ✓ / ✓, $0.40 | ✗ / ✗, $0.38 |
| kovidgoyal/kitty | ✓ / ✓, $0.11 | ✗ / ✗, $0.44 | ✗ / ✗, $0.29 | ✗ / ✗, $0.36 |
| feder-cr/Jobs_Applier_AI_Agent | ✓ / ✓, $0.11 | ✓ / ✓, $0.46 | ✗ / ✗, $0.21 | ✓ / ✓, $0.38 |
| walter201230/Python | ✗ / ✓, $0.11 | ✗ / ✗, $0.49 | ✗ / ✗, $0.24 | ✗ / ✗, $0.21 |
| squidfunk/mkdocs-material | ✗ / ✗, $0.12 | ✓ / ✗, $0.56 | ✗ / ✗, $0.26 | ✗ / ✗, $0.27 |
| chidiwilliams/buzz | ✗ / ✓, $0.12 | ✗ / ✗, $0.81 | ✗ / ✗, $0.44 | ✗ / ✗, $0.80 |
| mikf/gallery-dl | ✗ / ✗, $0.14 | ✗ / ✗, $1.34 | ✗ / ✗, $0.41 | ✗ / ✗, $0.51 |
| **Fully correct, of 9** | **4 / 6** | **4 / 3** | **3 / 3** | **3 / 3** |
| **Cost for all 9** | **$1.07** | **$5.77** | **$3.27** | **$3.52** |

Each run's cost is rounded to the cent. The totals are summed before rounding.

No answer in any setup failed C4, by either scorer.

## What this doesn't show

- **The sample is small:** 9 runs, each measured once, on one day, with one model at one effort. Another measurement could come out differently.
- **The runs are only of one kind:** public Python projects' GitHub Actions failures that were later followed by a success. It says nothing about other languages, private repositories, or failures that stay broken.
- **The verdict rule is this pack's own.** C3 is scored by the rule the pack itself applies, so the pack starts closest to it. Where a setup read further back and found a better-founded verdict, the criteria say whether it is accepted.
- **The scorers are models,** not people, and they disagreed on 3 of the 36 answers.
- **Cost means tokens at list prices.** It isn't wall-clock time, and it isn't what any plan or subscription would charge.
- **Code Mode is an experimental Claude Code feature,** measured as it was in this client version.
- **The comparison is as of this release** (2026-11-29). A later version of any of the four may do better or worse.
