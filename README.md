# Databricks Bundle Inspector

[![VS Code Marketplace](https://vsmarketplacebadges.dev/version/UncoverTheStack.databricks-bundle-inspector.svg?label=VS%20Code%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector)
[![Open VSX](https://img.shields.io/open-vsx/v/UncoverTheStack/databricks-bundle-inspector?label=Open%20VSX)](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector)
[![npm](https://img.shields.io/npm/v/@uncoverthestack/databricks-bundle-inspector?label=npm)](https://www.npmjs.com/package/@uncoverthestack/databricks-bundle-inspector)

Find Databricks bundle problems before you deploy, including ones `databricks bundle validate` misses. See them in your code, at the exact line, and explore how your jobs and tasks connect.

Databricks Bundle Inspector is an independent open source project, not made by Databricks.

It checks your Declarative Automation Bundle (formerly Databricks Asset Bundle) for missing files, broken task dependencies, notebook parameters a task doesn't pass, and more. Findings go to the Problems panel. The graph shows each job's tasks and how they depend on each other. Select a pipeline on the bundle overview to see what runs it and its sources; one with SQL sources also has a data flow of its tables.

Available on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=UncoverTheStack.databricks-bundle-inspector) and on [Open VSX](https://open-vsx.org/extension/UncoverTheStack/databricks-bundle-inspector) for Cursor and Windsurf.

[![It passed validate. Then it failed. Watch the 1-minute video](docs/media/intro.png)](https://github.com/user-attachments/assets/1b79c3ab-05d5-419d-b700-f2c7c73320ae)

[Watch the 1-minute video](https://github.com/user-attachments/assets/1b79c3ab-05d5-419d-b700-f2c7c73320ae): problems that pass `validate`, how to fix them, and what your branch changes.

## What it catches

Problems that get past `databricks bundle validate`. Most fail when you deploy or run the job. Some fail nothing: a job is left out, or runs with the wrong value.

- **Files that won't be deployed**, because `.gitignore`, your global git ignore file or `sync.exclude` skips them.
- **`include` mistakes**: a pattern with a typo, or a resource file no pattern covers.
- **Missing libraries**: a local wheel or JAR that isn't there.
- **Widgets** a notebook reads that the task doesn't pass.
- **Task values** read from a task that isn't upstream, or that never sets them.
- **Secret scopes** named by their resource key instead of their name.

We made 144 mistakes on purpose and tested them on a real Databricks workspace: 124 got past `validate` without an error. [What each one does](docs/tested-rules.md)

Problems `validate` stops too, once it checks a target. The inspector shows them before that, with no sign-in:

- **Missing notebooks and files** that tasks and pipelines point at.
- **Notebook and file mix-ups**: a path without its extension, or a notebook where a file is expected.
- **Unresolved variables**: a name the bundle doesn't declare.

Where it can, it suggests the fix: "Did you mean `resources/*.yml`?" For a notebook path missing its extension or a mistyped include pattern, use the light bulb to apply a suggested **Quick Fix**. Every problem with a known fix says it on the line below, both when you point at the underlined text and in the Problems panel. Click a finding's code there to read more about it. For a warning you have checked and accept, put [`# dabi-ignore`](docs/usage.md#ignoring-a-warning) on its line.

The inspector also reports **Not checked** when a variable prevents it from checking a local file, and copied reviews list the code it couldn't read, such as notebooks in the workspace. Checks on code read Python and SQL. Scala and R files are read for `dbutils` calls only.

[Every check, and what code is read](docs/checks.md)

## What it shows

- **Job graph**: tasks and what they depend on, with pan, zoom and search.
- **Task details**: type, source file, parameters, compute, linked pipelines and problems labelled **Error**, **Warning** or **Note**.
- **Pipelines**: select a pipeline on the bundle overview to see the jobs in the bundle that run it, its default catalog and schema, its settings, and each source in `libraries` with its problems, all from the YAML. A pipeline with SQL or Python sources has a **Data flow** page of the tables and views they create.
- **Secrets and widgets** found in each task's code.
- **Targets**: pick a target in the graph to see its variables and issues resolved for it. The Problems panel keeps showing the structural preview, which needs no login.
- **Review report**: copy a short summary for chat, or a full report for a pull request with a picture of the job's tasks, its errors and warnings, and tables of tasks, parameters and files.
- **Sidebar**: the Databricks Bundle Inspector icon in the Activity Bar lists every bundle in the folder with its result, the targets each can be checked against, and the Databricks CLI and sign-in profile the checks use.

## Supported resources

[Jobs](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#jobs) and [pipelines](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#pipelines) have dedicated views and checks. [Secret scopes](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#secret_scopes) and [clusters](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#clusters) are used by some checks. Dashboards, alerts, apps, schemas, volumes and secrets have a setting or two checked, and other resource groups have no checks yet. See [Supported resources](docs/supported-resources.md) for the full list and limits.

## Getting started

1. Install the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install), `v0.299.0` or newer.
2. Open a folder that contains a `databricks.yml` or `databricks.yaml`. The extension checks the bundle by itself, lists what it finds in the **Problems** panel, shows the count in the status bar, and checks again every time you save.
3. For the graph, open the bundle file or a resource file it loads through `include`, then click **Open Graph** (the cube and magnifier button) in the editor title bar. From a resource file, the graph opens on the job under your cursor, or the file's first job.

If the CLI can't be found, Open Graph says why and links to the install steps for your OS. Besides your `PATH`, the inspector looks for the CLI the Databricks extension ships and, on Windows, in the `Path` Windows has stored, so a WinGet install works without a restart. Otherwise restart VS Code so it sees the new `PATH`, or click **Locate CLI…** and pick the CLI file.

[Setup and usage in detail](docs/usage.md)

## In a terminal or CI

The same checks run from the command line, so a pull request can fail before anything is deployed. It needs the Databricks CLI too, and Node.js 22 or newer:

```sh
npx @uncoverthestack/databricks-bundle-inspector check
```

It checks every bundle under the folder and exits with `1` when it finds errors. `--format github` shows the findings as annotations in a pull request, and `--target` checks a real target. `changes` in place of `check` reports what a pull request changes in each bundle, for its reviewers. [Command-line tool](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/cli/README.md)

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

Active development. Feedback, bug reports, and feature requests are welcome on the [issue tracker](https://github.com/uncoverthestack/databricks-bundle-inspector/issues). To work on the code, see [Which tests to run](docs/testing.md).

## License

Apache-2.0. See [LICENSE](./LICENSE).
