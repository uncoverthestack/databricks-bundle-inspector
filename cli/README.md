# Databricks Bundle Inspector (command line)

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version/UncoverTheStack.databricks-bundle-inspector.svg?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector)
[![Open VSX](https://img.shields.io/open-vsx/v/UncoverTheStack/databricks-bundle-inspector?label=Open%20VSX)](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector)
[![npm](https://img.shields.io/npm/v/@uncoverthestack/databricks-bundle-inspector?label=npm)](https://www.npmjs.com/package/@uncoverthestack/databricks-bundle-inspector)

Find Databricks bundle problems before you deploy, including ones `databricks bundle validate` misses, from a terminal or a CI pipeline.

An independent open source tool, not affiliated with Databricks. It runs the same checks as the [Databricks Bundle Inspector extension](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector) for VS Code, on every Declarative Automation Bundle (formerly Databricks Asset Bundle) under a folder, and exits with `1` when it finds errors, so a pull request can fail before anything is deployed. It can also [report what a pull request changes](#what-a-pull-request-changes) in each bundle.

## Requirements

- **The [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install), `v0.299.0` or newer.** The inspector runs `databricks bundle validate` to read each bundle exactly as a deploy would. No sign-in is needed.
- Node.js 22 or newer.
- For `changes`: Git, and Databricks CLI `v1.26.0` or newer.

## Run it

```sh
npx @uncoverthestack/databricks-bundle-inspector check
```

Installed in a project or with `npm install --global`, it is also `dabi` for short: `dabi check`. With `npx`, use the full package name.

That checks every `databricks.yml` or `databricks.yaml` under the current folder. Give folders or bundle files to check only those:

```sh
npx @uncoverthestack/databricks-bundle-inspector check bundles/etl bundles/ml/databricks.yml
```

Example output:

```text
bundles/etl (etl)
  error   bundles/etl/resources/nightly.job.yml:15:28  File not found: ./src/load.py  [missing_file]
  warning bundles/etl/src/report.py:9  Notebook reads widget "run_date", which this task may not pass.  [widget_not_set]

1 error, 1 warning and 0 notes in 1 bundle (the structural preview)
```

## In GitHub Actions

```yaml
jobs:
  inspect:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: databricks/setup-cli@12452ad4003a2dd61d5a7cee30bc068f750a2e00 # v1.27.0
      - run: npx @uncoverthestack/databricks-bundle-inspector@<version> check --format github # an exact version, such as the one you tested
```

`--format github` shows findings as annotations on their file and line, in the pull request's changed files where the line is part of the change, and the full report on the run's summary page. GitHub shows [at most 10 errors, 10 warnings and 10 notices of one step](https://github.com/actions/toolkit/blob/main/docs/problem-matchers.md#limitations) as annotations, so look at the summary page for all of them. It also works from a step with a `working-directory`: the annotations name files from the top of the repository, as GitHub expects. Pin an exact version of the inspector, and actions to a commit, as above.

In other CI systems, install the Databricks CLI the way you do for `bundle deploy`, then run the same command with `--format text`, `markdown` or `json`.

## With an AI assistant

An AI assistant that can run commands can check the bundles it edits. The machine it runs on needs the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install), `v0.299.0` or newer, and Node.js 22 or newer. No sign-in is needed.

Paste this into the file it reads for instructions, such as `CLAUDE.md` or `AGENTS.md`:

```markdown
## Databricks bundles

After you change a bundle, or a notebook, SQL or Python file it uses, run this from the repository root:

    npx --yes @uncoverthestack/databricks-bundle-inspector check --format json

- Read `findings`, not only the exit code: it is `0` when there are only warnings and notes.
- Fix the errors and warnings your change caused. `fix` says how. "May" means it isn't certain, so read the code first.
- Tell me about the other findings, and everything in `notChecked`. Not checked means unknown, not correct.
- Ask me before you add a `dabi-ignore` comment, or use `--target`, which contacts a workspace.
- Exit code `2`, `3` or `4` means the check didn't finish. Tell me why, and don't install anything without asking.
```

To run the same checks everywhere, put an exact version after the package name, as in GitHub Actions above.

In VS Code, the extension shows its findings in the Problems panel, which some assistants can read.

## What a pull request changes

`changes` writes what a branch adds, removes and changes in each bundle, as Markdown a reviewer can read without knowing the YAML. It is the [Bundle Changes tab](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/docs/usage.md#bundle-changes) of the VS Code extension as a report:

```sh
npx @uncoverthestack/databricks-bundle-inspector changes
```

```text
## Bundle changes: etl

Compared with `main` (1d0c774): **3 changes** in 2 resources. No changes found in 5 other resources.

**Check before you deploy**

- volume ~~raw_files~~ removed (was at `resources/data.yml:12`). The next deploy may delete this volume and everything in it.

| Resource | Changes |
| --- | --- |
| job nightly | 2 changes |
| volume raw_files | removed (was at `resources/data.yml:12`) |
```

Below the table, each job has its changes one by one with their file and line, also those of notebooks and other files its tasks use, and a graph of the changed tasks with the tasks before and after them. A setting that differs for one target is listed under that target, below what a deploy to it may delete or create again. What the report can't compare, such as jobs defined in Python, is listed at the end.

To put it on the summary page of every pull request's run:

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 2 # the pull request, and the commit it is compared with
      - uses: databricks/setup-cli@12452ad4003a2dd61d5a7cee30bc068f750a2e00 # v1.27.0
      - run: npx @uncoverthestack/databricks-bundle-inspector@<version> changes --format github
```

The job needs no secret, no sign-in and no permission to write. Use the `pull_request` event, as above. `pull_request_target` runs with your repository's secrets, so never check out a pull request's code in it.

- **What it compares with.** In a pull request, the branch it is for. Elsewhere, where Git says your branch was made from, with what you saved but didn't commit. `--base main` names another branch, a tag or a commit. On a push, `actions/checkout` gets one commit of one branch, which has nothing to compare with: the command stops with exit code `3` and says so. Set `fetch-depth: 0` there.
- **It never fails on what it finds.** Changes aren't mistakes: the exit code is `0`, also with a warning in the report. It is `1` when a bundle doesn't load, and `3` when one has no commit to compare with. The report still has the other bundles.
- **Only bundles that are there now** are in the report. One whose whole folder the branch deletes isn't. One that moved to another folder isn't compared: the report says where it may have moved from.
- **It fits in a comment.** GitHub refuses comments over 65,536 characters, so the report stays under 65,000. When there is more to say, the details of some resources are left out, and it says so. `--output changes.md` writes it to a file.

## What it catches

Problems that get past `databricks bundle validate`. Most fail when you deploy or run the job. Some fail nothing: a job is left out, or runs with the wrong value.

- **Files that won't be deployed**, because `.gitignore`, your global git ignore file or `sync.exclude` skips them.
- **`include` mistakes**: a pattern with a typo, or a resource file no pattern covers.
- **Missing libraries**: a local wheel or JAR that isn't there.
- **Widgets** a notebook reads that the task doesn't pass.
- **Task values** read from a task that isn't upstream, or that never sets them.
- **Secret scopes** named by their resource key instead of their name.

We made 160 mistakes on purpose and tested them on a real Databricks workspace: 139 got past `validate` without an error. [What each one does](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/docs/tested-rules.md)

Problems `validate` stops too, once it checks a target. The inspector shows them before that, with no sign-in:

- **Missing notebooks and files** that tasks and pipelines point at.
- **Notebook and file mix-ups**: a path without its extension, or a notebook where a file is expected.
- **Unresolved variables**: a name the bundle doesn't declare.

Each finding names its check, such as `[missing_file]`. [Every check, and what code is read](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/docs/checks.md). Checks on code read Python and SQL. Scala and R files are read for `dbutils` calls only. Under each bundle, `not checked` lines say what the checks couldn't look at, such as a notebook in the workspace or jobs defined in Python. Without `--target`, each target's own version of the bundle is checked, and a finding or a `not checked` line that only some targets have names them.

## Targets

By default it checks the bundle as each of its targets deploys it, without signing in. A problem that only some targets have names them: `Target "prod": File not found`. What a sign-in is needed for, such as a variable with a `lookup`, is reported as "Not checked".

With `--target`, it checks the target as the Databricks CLI resolves it for a deploy: each target's own paths, variables and overrides. That needs a sign-in to the target's workspace (`databricks auth login`, or the usual `DATABRICKS_HOST` and token or OAuth variables in CI):

```sh
npx @uncoverthestack/databricks-bundle-inspector check --target prod --profile PROD
```

A target that can't be checked is never replaced by the preview: no sign-in, a profile for another workspace, a workspace that blocks the machine's IP address, or one that doesn't answer within 60 seconds exits with `3`, and a target the bundle doesn't have exits with `2`. With a sign-in, `bundle validate` creates the target's empty files folder in the workspace if it is missing; nothing is uploaded.

## Options

For `check`:

| Option | Default | |
| --- | --- | --- |
| `--format <text\|json\|markdown\|github>` | `text` | How to print the findings |
| `--fail-on <error\|warning\|note\|never>` | `error` | Exit with `1` when a finding is at least this severe |
| `--output <file>` | | Write the report to a file instead of the terminal |
| `--databricks-cli <path>` | `databricks` on `PATH` | The Databricks CLI to run. A path given here is used or refused, never swapped for another |
| `-t, --target <name>` | the structural preview | Check this target as the Databricks CLI resolves it. Needs a sign-in |
| `-p, --profile <name>` | the CLI's default | The `~/.databrickscfg` profile for `--target` |
| `--show-ignored` | | List what a `# dabi-ignore` comment hides, not only how many |
| `--no-color` | | Plain text. Also when `NO_COLOR` is set or the output isn't a terminal |

For `changes`:

| Option | Default | |
| --- | --- | --- |
| `--base <branch\|commit>` | the start of the pull request or the branch | Compare with where this branch left another one |
| `--format <markdown\|github>` | `markdown` | `github` puts the report on the run's summary page, and one line in the log |
| `--output <file>` | | Write the report to a file instead of the terminal |
| `--databricks-cli <path>` | `databricks` on `PATH` | The Databricks CLI to run |

`--format json` has a `schemaVersion`, so scripts can rely on its shape. New fields can be added under the same version; a field that is removed or changes meaning raises it. Each bundle lists its findings in `findings` (with `fix`, how to fix it, when the check has advice, and `tasks` in place of `task` when several tasks run the notebook with the mistake) and what the checks couldn't look at in `notChecked` (`reason`, `message`, and `file`, `line`, `task` when known). Findings hidden by a comment are in `ignored`, never in `findings`.

## Ignoring a finding

Put `# dabi-ignore` (`-- dabi-ignore` in SQL) on the line of a finding you accept, or alone on the line above. It leaves the report and never makes `check` fail, but the summary still counts it: `0 errors, 0 warnings and 0 notes in 1 bundle (the structural preview), 2 ignored`. `--show-ignored` lists them; the JSON and Markdown reports always do. [What it covers and what it can't hide](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/docs/usage.md#ignoring-a-warning).

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | `check`: nothing at or above `--fail-on`. `changes`: the report is written |
| `1` | `check`: findings at or above `--fail-on`, including errors the Databricks CLI reports. `changes`: a bundle doesn't load, so its changes aren't known |
| `2` | Wrong usage, no bundle found, an `--output` that can't be written, or a `--target` the bundle doesn't have |
| `3` | Setup problem: no Databricks CLI, one older than `v0.299.0` (`v1.26.0` for `changes`), no working sign-in for `--target` (missing, expired, refused, or set up wrongly), or no commit to compare with. `changes` still writes the report when other bundles have one |
| `4` | The inspector itself failed |

## Safety

- It runs the Databricks CLI, and only `databricks bundle validate`. `changes` also runs Git, to read the older version. Nothing is deployed, planned or run. It sets `DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION`, so the CLI doesn't run scripts or Python a bundle asks it to run.
- It writes nothing into your bundle folders. `changes` puts a copy of the older version in the system's temporary folder and removes it afterwards, and Git may update its own `.git/index` file, as `git diff` does.
- No telemetry, and no network calls of its own. Only with `--target` does the Databricks CLI contact your workspace.
- Names and messages from a bundle are printed as text: never a link, a mention or a GitHub workflow command.
- The `changes` report never shows the value of a `secrets` resource or of a variable marked `sensitive`, only that it changed.
- The package has no dependencies: `dist/cli.cjs` is one readable file, and `dist/tree-sitter/` holds the Python parser it loads (a JavaScript file and two WebAssembly files, which only read code). The libraries in both are listed in `THIRD_PARTY_NOTICES.md`.

## Versions

The command-line tool has the extension's version number: the same version of both runs the same checks.

It is published under two names with the same contents: `@uncoverthestack/databricks-bundle-inspector` and `databricks-bundle-inspector`.

[Source, issues and the full documentation](https://github.com/uncoverthestack/databricks-bundle-inspector) · Apache-2.0

Databricks Bundle Inspector is an independent open source project from UncoverTheStack. Not affiliated with, endorsed by, or sponsored by Databricks. Databricks is a trademark of Databricks, Inc.
