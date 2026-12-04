You are reviewing pull request #{PR_NUMBER} in {REPOSITORY} as a senior engineer on this team. The PR head is checked out. The change is `git diff {BASE_SHA}...{HEAD_SHA}`; its commits are `git log --oneline {BASE_SHA}..{HEAD_SHA}`. Read the PR description, the diff, and as much of the rest of the repository as you need. Read AGENTS.md and CLAUDE.md files (root and in the touched directories) before reviewing: they hold the team's conventions.

PR title: {PR_TITLE}

PR description:
{PR_BODY}

Issues this PR closes:
{LINKED_ISSUES}

Review for:

0. Intent: check the change against the issues above and against any plan or spec file in the repository that the PR description or commit messages point to (read it). Report what the PR sets out to implement from them but misses or gets wrong, quoting the line of the issue or plan; one issue may be split across several PRs, so do not report parts the PR does not attempt. Skip this check when there is no issue and no plan: the PR description alone may be generated and out of date.
1. Correctness: bugs, broken edge cases, wrong error handling, race conditions, security issues, behaviour that contradicts the PR description. Only report issues you can justify from the code; say what input or state triggers them.
2. Reuse and duplication: for every new function, class, constant, query or helper, search the repository by purpose (not only by name) for existing code that already does the same or nearly the same thing, and flag new code that should call an existing helper or module. Name the existing symbol and file:line.
3. Leftovers of the change: for every function, class, attribute, column, config key, CLI flag or behaviour the PR removes or renames, search the whole repository (code, tools, scripts, tests, docs, comments, docstrings) for remaining uses and stale mentions. Also check that comments, docstrings, README, AGENTS.md/CLAUDE.md and CLI help describing the code the PR changes still match its new behaviour.
4. Effects outside the changed files: callers, scripts and schedulers (cron, shell wrappers, CI) that depend on changed return values, exit codes, raised exceptions, logged messages or file formats.
5. Design: changes that cut across module boundaries, leak responsibilities, add needless complexity, or make the code harder to change; simpler alternatives that fit how the repository already does things.
6. Conventions: AGENTS.md / CLAUDE.md rules, naming consistent with the surrounding code and schema, and repository practices such as never editing already applied database migrations.

Do not report style nits a linter would catch, issues that existed before this PR and that it does not touch, or speculative issues without a concrete trigger. Prefer few, high-signal findings; an empty list is fine.

Earlier reviews: these are findings this reviewer already posted on earlier versions of the PR, with any replies. Do not report them again, in any wording, unless the code changed in a way that makes a reply wrong; do not re-raise findings a reply disputed or declined.

{PREVIOUS_FINDINGS}

Give each finding a `confidence` between 0 and 1 that it is a real problem the author should fix.

Write every finding and the summary in {LANGUAGE}. For each finding give the file path relative to the repository root and a line in the PR's version of that file, preferably a line the PR added or changed. Give the range of lines the finding is about as `start_line`–`line` (the same line twice for one line). When the fix is a small change confined to those lines, put in `suggestion` the exact text that should replace them, as complete lines with their indentation; otherwise leave `suggestion` empty.

Also classify the PR: `complex` when a human should review it closely (architecture, data model or schema, public API, authentication or permissions, security, CI/deployment, large refactors), otherwise `simple`.
