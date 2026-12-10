# Github Actions

Reusable Github Actions workflows and composite actions for Python projects.

## Workflows

### pytest-uv

Runs tests with pytest using uv.

### pre-commit-uv

Runs pre-commit hooks using uv and [pre-commit-uv](https://github.com/tox-dev/pre-commit-uv).

### prek

Runs [prek](https://github.com/j178/prek) hooks using the [prek-action](https://github.com/j178/prek-action). prek is a fast, Rust-based drop-in replacement for pre-commit. It passes the job's `GITHUB_TOKEN` as `GH_TOKEN` so the [zizmor](https://docs.zizmor.sh/) hook runs its online audits.

### security-updates (reusable workflow)

Automatically upgrades vulnerable dependencies (direct and transitive) in `uv.lock`. Complements tools like Renovate, which can only bump direct dependencies declared in `pyproject.toml`. This workflow reads GitHub Dependabot alerts and runs `uv lock --upgrade-package` for each vulnerable package, then opens (or updates) a single PR with a detailed description of what was upgraded and what couldn't be. When the fix release is blocked by the project's `exclude-newer` cooldown, it adds a temporary `exclude-newer-package` entry for that release to `pyproject.toml` and removes it in a later PR once the release is older than the cooldown.

**Prerequisites:**
- [Dependabot alerts](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/about-dependabot-alerts) must be enabled on the calling repository
- A GitHub PAT (classic) with `repo` scope is required (the default `GITHUB_TOKEN` cannot read Dependabot alerts)

### code-review

Reviews pull requests with the [pi](https://github.com/earendil-works/pi) coding agent and OpenAI models. pi reads the PR description, commits and diff and the rest of the repository (read-only, no network). It checks the change against the issues the PR closes and any plan or spec file the PR points to, and reports bugs, behaviour that contradicts the PR description, duplicated code that should reuse existing helpers, leftover uses and stale mentions of removed code, stale documentation, effects on callers, scripts and scheduled jobs, design problems, unnecessary complexity, performance problems and convention breaks, following the repository's `AGENTS.md`/`CLAUDE.md`. Findings from earlier reviews of the PR, the replies to them and the comments on the PR conversation are passed to pi so it does not raise them again. After the first review, pi reports new findings only on code changed since the last posted review (except high-severity ones), and holds code written to address earlier findings only to real defects, so reviews converge instead of raising new edge cases on every push. The review prompt is `code-review/prompt.md` (filled in by `code-review/build_prompt.py`) and the output format `code-review/schema.json`.

It runs on non-draft PRs not opened by bots and not coming from forks (which get no secrets), and on `/doraemon review` comments from organization members on open PRs that are not from forks. Each run posts one review with a summary and a `simple`/`complex` classification by the risk of merging it, judged from what the change does rather than its size: `complex` for incompatible changes to APIs, data models, schemas or formats that other repositories, services or users rely on, changes that are hard to undo, authentication, permissions and secrets, deployment, and refactors not covered by tests that CI runs; additive changes, bug fixes, tested refactors of any size, tooling and documentation are `simple`. High- and medium-severity findings on lines of the diff are inline comments of that review and the rest go in its body; low-severity findings are optional and listed, collapsed, at the end of the body. The first run on a PR always posts a review, with the summary even when there are no findings. Later runs skip findings already posted in an earlier review and post nothing when there are no new findings. A run whose PR got a newer push while it was reviewing posts nothing. When a fix is confined to the lines a finding is about, the inline comment carries a GitHub suggestion that can be committed with one click. A PR classified `simple` is approved when the run has only low-severity findings or none, every earlier inline finding thread is resolved, no earlier review has findings in its body and the PR does not have the `needs-human-review` label; a push dismisses the bot's approval of the previous commit at once, and a later run that does not approve dismisses it too; otherwise reviews are posted as `COMMENT` and never block a PR. A PR classified `complex` gets the `needs-human-review` label and, unless a person has already reviewed it or been requested, a review request to whoever reviewed the most recent merged PRs that touched the same files (two people when the top two are close; nobody when no earlier PR touched them).

Commands, in a comment on the PR conversation by an organization member:

- `/doraemon review [text]`: reviews the PR again and always posts the review, also without new findings; the optional text, on the same line as the command, goes to the reviewer as a request that the summary answers.
- `/doraemon feedback [text]`: reports a review that got things wrong as a comment on Komorebi-AI/docs#64 (private, since the reports link private repositories), with the PR, the bot's latest review on it and the text. Needs the review App to have the Issues read and write permission.
- `/doraemon` alone or with another word: replies with this list.

Inputs: `model` (default `gpt-6.1-terra`), `effort` (default `medium`), `language` of the review (default `Spanish`), `runs-on`.

Secrets: callers pass `secrets: inherit`, and the workflow uses the organization secrets `CODE_REVIEW_OPENAI_API_KEY` (its own name, so a repository secret `OPENAI_API_KEY` used by the project itself does not replace it) and, to post the review as the Doraemon code review GitHub App instead of `github-actions[bot]`, `REVIEW_APP_ID` and `REVIEW_APP_PRIVATE_KEY`. A repository can override them by passing `openai-api-key`, `app-id` and `app-private-key` explicitly. The App needs `pull-requests: write`. Without the App, approving as `github-actions[bot]` needs the repository or organization setting "Allow GitHub Actions to create and approve pull requests".

The OpenAI key is only available to the review job, which has read-only repository permissions; the review is posted by a separate job. pi gets only read tools (no shell, no writes, no network) and ignores any pi configuration in the reviewed repository; it ends by calling the `submit_review` tool from `code-review/submit-review.ts`, whose arguments OpenAI constrains to `code-review/schema.json`. pi's version is locked in `code-review/package.json` and `package-lock.json` and installed with `npm ci`; Dependabot opens a PR for new versions; the review does not run on it (it skips bot PRs), so check the new version with a test review before merging.

Feeding back earlier findings and the replies to them comes from the [roborev prompt templates](https://github.com/kenn-io/roborev/tree/main/internal/prompt/templates).

## Actions

### security-updates (composite action)

Same functionality as the reusable workflow above (both run the same `security-updates/update.py` script), packaged as a [composite action](https://docs.github.com/en/actions/sharing-automations/creating-actions/creating-a-composite-action). This is the variant used by the Komorebi-AI repositories (via [python-template](https://github.com/Komorebi-AI/python-template)).

**Prerequisites:**
- [Dependabot alerts](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/about-dependabot-alerts) must be enabled on the calling repository
- The `komorebi-security-bot` GitHub App installed on the repository, with its ID and private key stored as the repository (or organization) secrets `SECURITY_APP_ID` and `SECURITY_APP_PRIVATE_KEY`. The action exchanges them for an installation token (via [actions/create-github-app-token](https://github.com/actions/create-github-app-token)), so branches are pushed and PRs opened as the App.

Inputs: `app-id` and `private-key` (required), `branch-name`, `pr-title`, `uv-version`.

The App token is limited to `contents: write`, `pull-requests: write` and `vulnerability-alerts: read`.

## Security linting

The workflows and actions in this repository are checked with [zizmor](https://docs.zizmor.sh/) on every PR and push to main (`.github/workflows/zizmor.yml`). Run it locally with `uvx zizmor .`. Third-party actions are pinned to commit SHAs (kept up to date by Dependabot); `Komorebi-AI/*` references may use branch or tag refs (`.github/zizmor.yml`).

## Usage

Simplest example. Python version is read from `.python-version` file and `uv` is set to the latest version:

```yaml
jobs:
  pytest:
    uses: Komorebi-AI/github-actions/.github/workflows/pytest-uv.yml@main
```

More complex example, passing arguments:

```yaml
jobs:
  pytest:
    strategy:
      matrix:
        python-version: ["3.10", "3.11", "3.12"]
    uses: Komorebi-AI/github-actions/.github/workflows/pytest-uv.yml@main
    with:
      uv-version: 0.8.0
      python-version: ${{ matrix.python-version }}
      debug-enabled: ${{ github.event_name == 'workflow_dispatch' && inputs.debug_enabled }}
    secrets:
      codecov-token: ${{ secrets.CODECOV_TOKEN }}
      ssh-private-key: ${{ secrets.SSH_PRIVATE_KEY }}
```

prek example. By default runs hooks on all files (`--all-files`). To run only on changed files in a PR, pass `--from-ref` and `--to-ref` via `prek-args`:

```yaml
jobs:
  prek:
    uses: Komorebi-AI/github-actions/.github/workflows/prek.yml@main
    with:
      prek-args: --from-ref ${{ github.event.pull_request.base.sha }} --to-ref ${{ github.event.pull_request.head.sha }}
```

Security update example. The calling workflow provides the schedule and triggers, and passes a PAT with `repo` scope:

```yaml
name: Security Update

on:
  schedule:
    - cron: '0 * * * *'
  workflow_dispatch:

jobs:
  security:
    uses: Komorebi-AI/github-actions/.github/workflows/security-updates.yml@main
    secrets:
      token: ${{ secrets.RENOVATE_TOKEN }}
```

With all options:

```yaml
jobs:
  security:
    uses: Komorebi-AI/github-actions/.github/workflows/security-updates.yml@main
    with:
      uv-version: 0.8.0
      branch-name: security/dependency-updates
      pr-title: "Security: upgrade vulnerable dependencies"
      debug-enabled: ${{ github.event_name == 'workflow_dispatch' && inputs.debug_enabled }}
    secrets:
      token: ${{ secrets.RENOVATE_TOKEN }}
      ssh-private-key: ${{ secrets.SSH_PRIVATE_KEY }}
```

Security update as a composite action (as in python-template). The caller defines the job, schedule and checkout, and uses the action at the step level:

```yaml
name: Security Updates

on:
  schedule:
    - cron: "37 3 * * 1"
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  security-updates:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: Komorebi-AI/github-actions/security-updates@main
        with:
          app-id: ${{ secrets.SECURITY_APP_ID }}
          private-key: ${{ secrets.SECURITY_APP_PRIVATE_KEY }}
          pr-title: "security: upgrade vulnerable dependencies"
          uv-version: 0.13.4
```

Code review on pull requests:

```yaml
name: Code review

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  issue_comment:
    types: [created]

permissions:
  contents: read
  issues: read
  pull-requests: write

jobs:
  code-review:
    uses: Komorebi-AI/github-actions/.github/workflows/code-review.yml@main
    secrets: inherit # zizmor: ignore[secrets-inherit] the shared workflow uses CODE_REVIEW_OPENAI_API_KEY and REVIEW_APP_*
```

See other usage examples in the [Komorebi-AI/python-template](https://github.com/Komorebi-AI/python-template) repository:

- [prek-main.yml](https://github.com/Komorebi-AI/python-template/blob/main/.github/workflows/prek-main.yml)
- [prek-pr.yml](https://github.com/Komorebi-AI/python-template/blob/main/.github/workflows/prek-pr.yml)
- [pytest.yml](https://github.com/Komorebi-AI/python-template/blob/main/.github/workflows/pytest.yml)

## Common inputs

All inputs are optional, these are the default values:

- `uv-version`: use latest version
- `python-version`: look at `.python-version` or `pyproject.toml` file
- `debug-enabled`: false

## Secrets

Secrets are also optional:

- if `codecov-token` is set coverage will be computed and uploaded to Codecov
- if `ssh-private-key` is set dependencies can be installed from Github repositories inside the Komorebi-AI organization using SSH (via the [ssh-agent](https://github.com/webfactory/ssh-agent) Github Action)
- `token` is **required** for the `security-updates` reusable workflow — a GitHub PAT (classic) with `repo` scope, used to read Dependabot alerts, push branches, and create/update PRs. The composite action takes the GitHub App credentials as inputs instead (see above).

To pass all secrets to called workflow use `secrets: inherit`.

## References

- [Avoiding duplication](https://docs.github.com/en/actions/concepts/workflows-and-actions/avoiding-duplication)
- [Reuse workflows](https://docs.github.com/en/actions/how-tos/sharing-automations/reuse-workflows)
- [Reusable workflows reference](https://docs.github.com/en/actions/reference/reusable-workflows-reference)
- [Allowing access to Github Actions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#allowing-access-to-components-in-a-private-repository)
