# Databricks Bundle Inspector

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version/UncoverTheStack.databricks-bundle-inspector.svg?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector)
[![Open VSX](https://img.shields.io/open-vsx/v/UncoverTheStack/databricks-bundle-inspector?label=Open%20VSX)](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector)
[![npm](https://img.shields.io/npm/v/@uncoverthestack/databricks-bundle-inspector?label=npm)](https://www.npmjs.com/package/@uncoverthestack/databricks-bundle-inspector)

Find Databricks bundle problems before you deploy, including ones `databricks bundle validate` misses.

![A job file in VS Code. The parameter "rundate" is underlined in red, and a note says: may not exist, did you mean "run_date"? The fix is on the next line](docs/media/problem-with-fix.png)

*`validate` passes this file. The deploy then fails.*

A free, independent extension for VS Code, Cursor and Windsurf, not affiliated with Databricks, and a [command for CI](#in-a-terminal-or-ci). It checks your Declarative Automation Bundle (formerly Databricks Asset Bundle) when you open it, and again each time you save. These checks need no login.

**Install:** [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector) · [Open VSX](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector) for Cursor and Windsurf

**See it first:** [1-minute video](https://github.com/user-attachments/assets/1b79c3ab-05d5-419d-b700-f2c7c73320ae) · [example bundles to try it on](https://github.com/uncoverthestack/bundle-inspector-playground), also in your browser

[![It passed validate. Then it failed. Watch the 1-minute video](docs/media/intro.png)](https://github.com/user-attachments/assets/1b79c3ab-05d5-419d-b700-f2c7c73320ae)

## What you can do with it

### Fix a mistake everywhere it appears

![Three schema names are underlined in red. Choosing "Fix all 3 in this bundle" from the light bulb corrects them](docs/media/fix-all.gif)

Problems are listed in the Problems panel, and those with a known fix say it on the next line. Some, like this one, have a **Quick Fix** in the light bulb.

### See your whole bundle in one picture

![The bundle overview: a job, a pipeline and a dashboard on the left, linked to the warehouse, compute and schemas they use on the right](docs/media/bundle-overview.png)

Jobs, pipelines and dashboards on the left, and what they use on the right. Select one to see its settings and problems.

### Open a job to see its tasks and their problems

![The job graph of orders_daily: four tasks joined by arrows. One has a red border for an error, another a yellow border for a warning](docs/media/job-graph.png)

Red is an error, yellow a warning. Select a task for its problems, source file, parameters, compute, and the secrets and widgets its code uses.

### See what your branch changes before you deploy it

![Bundle Changes: a new alert in green, a removed alert in red marked "may be deleted", and a list of the changed files](docs/media/bundle-changes.png)

**Bundle Changes** compares your files with the branch you started from. It puts what the next deploy may delete or recreate in one list, to check first. [More about Bundle Changes](docs/usage.md#bundle-changes)

### Follow a pipeline's tables

![The data flow of a pipeline: files lead to raw tables, then clean tables, then views, each with a link to its line of code](docs/media/data-flow.png)

The **Data flow** page shows the tables and views a pipeline's SQL and Python create, and what each one reads.

It can also check the bundle for a real target, copy a review of a job for a pull request, and list every bundle in the folder in its own sidebar. [Everything it can do](docs/usage.md)

## Getting started

1. Install the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install), `v0.299.0` or newer.
2. Install the extension from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector) or [Open VSX](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector).
3. Open a folder that contains a `databricks.yml` or `databricks.yaml`. What it finds is in the **Problems** panel, with the count in the status bar.
4. For the pictures above, open the bundle file and click **Open Graph** (the cube and magnifier button) at the top right of the editor.

No bundle at hand? [Open the example bundles](https://github.com/uncoverthestack/bundle-inspector-playground).

[If the CLI can't be found, and setup in detail](docs/usage.md)

## What it catches

| The mistake | What happens |
|---|---|
| An `include` pattern has a typo in its folder | The deploy passes without the job |
| Two tasks have the same `task_key` | Only one task is deployed |
| `.gitignore` or `sync.exclude` skips a file a task needs | The run can't find the file |
| A notebook reads a widget the task doesn't pass | The run fails |
| A task reads a value from a task it doesn't wait for | The run may fail |
| Code names a secret scope by its key in the bundle | The run fails: the scope doesn't exist |

All of these pass `databricks bundle validate`. We made 160 mistakes on purpose and tested them on a real Databricks workspace: 139 got past `validate` without an error. [What each one does](docs/tested-rules.md)

It also finds mistakes `validate` stops, such as missing notebooks and undeclared variables, before you pick a target or sign in.

Checks on code read Python and SQL. When something can't be checked, it says **Not checked** and why. For a warning you accept, put [`# dabi-ignore`](docs/usage.md#ignoring-a-warning) on its line.

[Every check, and what code is read](docs/checks.md)

## In a terminal or CI

The same checks run from the command line, so a pull request can fail before anything is deployed. It needs the Databricks CLI too, and Node.js 22 or newer:

```sh
npx @uncoverthestack/databricks-bundle-inspector check
```

It checks every bundle under the folder and exits with `1` when it finds errors. `--format github` shows the findings as annotations in a pull request, and `--target` checks a real target. `changes` in place of `check` reports what a pull request changes in each bundle, for its reviewers. [Command-line tool](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/cli/README.md)

## Supported resources

[Jobs](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#jobs) and [pipelines](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#pipelines) have dedicated views and checks. [Secret scopes](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#secret_scopes) and [clusters](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#clusters) are used by some checks. Dashboards, alerts, apps, schemas, volumes and secrets have a setting or two checked, and Lakebase projects have a view of their branches. Other resource groups have no checks yet. See [Supported resources](docs/supported-resources.md) for the full list and limits.

## Safety

- It runs one program, the Databricks CLI you installed, to validate the bundle. To find it, Windows only, it may also read (never change) your stored `Path` with `reg.exe`. Nothing is deployed and your code is never run, including scripts and Python a bundle asks the CLI to run. That last part needs Databricks CLI v0.246.0 or newer: an older CLI runs them anyway.
- It writes nothing into your bundle folder, not even the `.databricks` folder the CLI creates for a real target.
- It stays off until you tell VS Code you trust the folder.
- The checks that run by themselves need no login. Picking a real target in the graph uses your active CLI profile, or the one set in `databricksBundleInspector.profile`, and may contact your workspace. With a login, the CLI's `validate` also creates the target's empty files folder in your workspace if it is missing; nothing is uploaded. A target that sets no `workspace.host` uses the workspace of your default profile. If the workspace doesn't answer within 15 seconds, the graph shows the structural preview instead and says why.

See the [security policy](SECURITY.md).

## Telemetry

The extension collects usage data, such as which features are used. Never file paths, names or contents. Nothing is sent until you have closed the notice about it, and then only from another VS Code window or after a restart.

To turn it off, use either setting:

- `databricksBundleInspector.telemetry.enabled`: set to `false`, for this extension only.
- `telemetry.telemetryLevel`: anything other than `all`, for VS Code and every extension that respects it.

[What is collected, and where it goes](docs/telemetry.md)

## Project status

Latest release: [0.14.0](https://github.com/uncoverthestack/databricks-bundle-inspector/releases/tag/v0.14.0). This README also describes changes on `main` that are awaiting release; see [Unreleased changes](CHANGELOG.md#unreleased).

Active development. Feedback, bug reports, and feature requests are welcome on the [issue tracker](https://github.com/uncoverthestack/databricks-bundle-inspector/issues). Pull requests from outside the project are not accepted; see [Contributing](CONTRIBUTING.md).

## License and trademarks

Apache-2.0. See [LICENSE](./LICENSE).

Databricks Bundle Inspector is an independent open source project from UncoverTheStack. Not affiliated with, endorsed by, or sponsored by Databricks. Databricks is a trademark of Databricks, Inc.
