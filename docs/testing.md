# Which tests to run

There are many test commands. Most of them CI runs for you. This page says which ones to run yourself, and when.

## Before every pull request

```sh
npm run verify
```

This runs the unit tests, the semantic graph test, the type check, lint and the changelog check, in under a minute. It needs no Databricks CLI and no sign-in. If it passes, the rest of CI usually does too.

If `verify` fails on a file that isn't in the repository, such as something in a git-ignored folder, that's a bug in the tooling: report it.

## Stress test notebook execution order

`npm run test:widget-order` generates three pairs of bundles. One moves a widget's
creation across its first read, one moves the `%run` cell that creates it, and in the third
a `%run` notebook reads before it creates, with and without the caller creating it first.
The inspector should flag only the variants whose read comes before any creation. It exits
nonzero if it disagrees. It is not part of `npm run verify`.

Add `-- --profile <free-edition-profile>` to deploy and run each variant twice on
serverless first. The runner cleans up its jobs and files. Recorded on Free Edition with
Databricks CLI v1.30.0, December 5, 2026. The same variants gave the same results on classic
compute, Databricks CLI v1.33.0, December 24, 2026, two runs each.

## Measure speed on a large bundle

`npm run perf` generates a bundle of about 700 tasks, with pipelines, variables, target
sections (parsed, not checked: no target is picked),
for-each, run-job and condition tasks and notebooks that use each other, and checks it in 5
new processes, twice in each. It reports the first and the repeat check, with the Databricks CLI's time apart from
the inspector's, and the inspector's peak memory. It needs the `databricks` CLI and no
sign-in, and it is not part of `npm run verify` or CI.

The run stops when the generated bundle doesn't give the findings it expects. CI checks that
on a small one (`perfBundle.integration.test.ts`), without measuring time.

To compare a change, save the numbers before it and compare after it, on the same machine:

```sh
npm run perf -- --out ../perf-before.json
npm run perf -- --compare ../perf-before.json
```

Times vary between runs, so measure each side more than once, alternating, before reading a
difference as real. How much they vary depends on the machine: on one Windows machine,
identical code differed by up to 15% in the inspector's time and 41% in the CLI's. The first
check's CLI time includes finding and verifying the CLI.
`--jobs` and `--tasks` change the size, and `--bundle <folder>` measures your own bundle.
`--record <version>` adds a row to [performance.md](performance.md): do that at each
release.

To run it on the GitHub machines (Windows, Linux, macOS), use Run workflow on the
"Speed test" workflow in the Actions tab. The table goes to each run's summary. GitHub's
machines vary a lot from run to run. With identical code, the first check took 1.6 to 3.2
seconds on Windows, 1.6 to 2.5 on Linux and 1.9 to 3.0 on macOS. Part of that is the chip
GitHub gives you (the older AMD EPYC 7763 was the slowest on Windows and Linux, and each run
prints its chip); part is other work on the same host, since the macOS chip never changed and
its times still varied. So use these runs to catch big jumps (about 2 times slower), not
differences of 10 to 20%. For small differences, compare old and new code on one machine
with `--compare`.

It measures the check itself, not VS Code or the graph on screen.

## What CI runs for you

You don't need to run these locally unless one fails on your pull request.

| Check on the pull request | What it runs | When |
| --- | --- | --- |
| **CI**: Build, Test, Lint, Audit | Unit tests with coverage floors, semantic test, lint, webview type check, changelog check, build | Every pull request |
| **CI**: Test (Windows) | Unit tests on Windows | Every pull request |
| **CI**: CLI package | Builds and packs the command-line tool on each OS | Every pull request (Windows and Linux only for now) and every push to `main` |
| **Databricks CLI compatibility** | The suites under "Through a real Databricks CLI" below, on Databricks CLI 0.299.2 and one newer release: the one [databricks-cli-facts.txt](databricks-cli-facts.txt) was made from on a pull request (**CLI recorded**), the latest in the daily run (**CLI latest**) | Every pull request, the merge queue, daily |
| **Findings on real bundles** | The inspector before and after your change on about 870 real bundles | Pull requests that change the checks or the command-line tool |
| **E2E** | Every VS Code end-to-end suite on Windows, Linux and macOS | The merge queue (Windows and Linux only for now) and releases (on a pull request only its summary job runs) |
| **Databricks Runtime dates** | Runtime and serverless environment end-of-support dates against the Databricks docs | Pull requests that touch them, weekly |

None of them signs in to a Databricks workspace.

## Stress test task values

`npm run test:task-value-execution` starts with a producer that sets a task value and a
consumer that asserts it. The second bundle puts the same setter inside `if False`,
keeping the dependency and consumer unchanged. The inspector should stay quiet on the
first and report `task_value_key_not_set` on the second.

Add `-- --profile <free-edition-profile>` to validate, deploy and run each variant twice
on serverless first. The runner cleans up its jobs and files. On Free Edition with CLI
v1.30.0 (December 5, 2026), the working variant passed and the other failed at run time.

## When you changed something, also run

| You changed | Run |
| --- | --- |
| Anything | `npm run verify` |
| How the inspector reads Databricks CLI output | `npm run test:semantic:cli` (needs the `databricks` CLI on your PATH) |
| Variables or targets | `npm run test:variables:cli` |
| Comparing two versions of a bundle (`src/bundle/diff/`) | `npm run test:semantic:cli` and `npm run test:schema-coverage` |
| What a deploy does with a setting, or the lists behind the delete and recreate warnings (`recreateSettings.ts`, `deployWarnings.ts`) | `npm run test:cli-facts`, see [below](#what-a-deploy-does-with-every-setting) |
| Notebook detection | `npm run test:notebook-rule:cli` |
| Panel, graph or overview (`src/webview/`) | The matching E2E suite, see [Running end-to-end tests](e2e-tests.md) |
| A check | Follow [Adding a check](adding-a-check.md): live probe with `npm run live-rules`, near-miss test, corpus check |
| The command-line tool (`src/cli/`) | `npm run build:cli`, then `node cli/dist/cli.cjs check <folder>`, or `changes <folder>` |
| A recorded fixture's bundle | `npm run fixtures:update:validated-bundle -- --fixture <folder>` |

## What a deploy does with every setting

[databricks-cli-facts.txt](databricks-cli-facts.txt) records what the Databricks CLI does when a resource leaves the bundle, and when each setting of each resource type is changed, added or removed: update the resource, or delete it and create it again. The Bundle Changes tab warns from these answers.

`npm run test:cli-facts` asks the installed CLI again, for every type and setting in `databricks bundle schema`, and fails with the lines that differ. It takes about a minute and needs no sign-in: the CLI talks to a pretend workspace on your computer. The CLI workflow runs it on the latest release every day, and keeps one issue open with the lines that changed. On a pull request the whole workflow runs on the release the record names, so a new CLI release never fails somebody's pull request. Updating the record moves pull requests to the new release.

Before a release, run it once more, in case a CLI came out since: `gh workflow run cli-compat.yml`, or `npm run test:cli-facts` with the latest CLI on your PATH.

When a new release differs:

1. Run `npm run cli-facts:update` with that release on your PATH, and read the diff.
2. Run `npm run test:unit`. `cliFacts.test.ts` names each setting whose warning no longer agrees.
3. Change the list. When the answer differs between releases the diff supports (v1.26.0 and later), name the release in `deployWarnings.ts`, as for `schemas.name`.

A line that says "not tested" means the pretend workspace couldn't tell. The tab gives no warning for it.

## Stress test SQL file parameters

`npm run test:sql-parameters` covers `{{name}}` parameters in SQL file tasks. Each case
in `scripts/stress-sql-parameters.cases.json` has three queries: a valid literal query
(the control), the same query with `{{name}}`, and the inspector's suggested fix. Without
a profile, it compares the inspector with the recorded live results. The control and the
fix should stay quiet. The `{{name}}` query should warn when it broke, stay quiet when it
ran, and say "Not checked" when the case says the inspector can't tell.
Add `-- --profile <free-edition-profile>` to run every case first. This runs one job
with a task for each query on the `Serverless Starter Warehouse` (`--warehouse` to
change it), twice (`--runs`). Each task's run output gives the exact error or the result
rows. A `{{name}}` query that runs but returns other rows than its control counts as
broken. A fix that fails or returns other rows marks the case invalid. Add `--record` to
save the results when every run agrees. Add new variations without `recorded` first:
they fail as `UNRECORDED` until a live run records them. Run with a profile before each
release. Recorded on Free Edition with CLI v1.30.0, December 4, 2026.
Live runs also compare each query Databricks ran with what a hover preview would show:
every passed `{{name}}` replaced by its value in quotes. Cases marked `previewOnly` check
only that. They cover escaping, job parameters over task parameters, and values only
known at run time. Those come from setup tasks (a notebook that sets task values, a SQL
task whose first row is read) or for-each loops, where every item's query is compared.
A case that `bundle deploy` rejects is saved with its error and marked `skipLive`.
A known gap, a query that fails but that the check does not claim to read, has
`"inspector": "quiet"` and a `knownGap` note. It is listed as `KNOWN MISS` and counted
apart from passes. If the check starts reporting it, the run fails until the marks are removed.
Cases named `target_*` change the run's target: a task parameter, the file, a task only
the target has, a job parameter default and a variable. The preview must use the values
the CLI merges for that target. They also cover a `null` from the target, a target task key
that differs only in letter case (both tasks run), for-each inputs, a variable built from
another, and a variable set by `BUNDLE_VAR_` when deploying (`deployEnv` in the cases file) or with `--var` (`deployVars`). With `--var`,
`BUNDLE_VAR_` and the target all setting one variable, `--var` wins; without `--var`,
`BUNDLE_VAR_` wins over the target.

It exits nonzero when the inspector disagrees. It runs separately
from `npm run verify` so known misses can be reproduced without blocking unrelated work.

## Probe Run Job parameter passing

```sh
node scripts/probe-run-job-parameters.mjs --profile <free-edition-profile> --output /tmp/run-job-parameters.json
```

The [case matrix](../scripts/probe-run-job-parameters.cases.json) covers 32 cases, each
run twice. Every case has its own caller job, so a task's `INTERNAL_ERROR` cannot stop
another case from running. Two shared children report their actual widgets without
assertions: one declares job parameters, and the other has only notebook base parameters.
Loop cases inspect both iterations and each triggered child's output, not just the
outer loop's status. Runs are sequential within a matrix to keep workspace load small.

The command validates and deploys the matrix, checks the original controls, checks that
repeats agree, and compares every observed result with the [recorded evidence](../scripts/probe-run-job-parameters.recorded.json).
It saves full configuration and run evidence incrementally when `--output` is supplied.
It destroys the jobs and workspace folder and verifies each is absent. Serverless
PERFORMANCE_OPTIMIZED keeps the interactive probes from waiting minutes per child.

Use `--case <id>` (repeatable) to select cases and `--runs` to change the repeat count.
To refresh the full baseline, use `--record` with at least two repeats. To record an
exploratory subset without replacing the full baseline, also supply `--record-file /tmp/subset.json`.
Read the received widgets and errors before accepting a changed baseline.

Confirmed on Free Edition with the latest CLI v1.30.0, December 4, 2026. Validation and
deployment passed. The original 29 cases and three added runtime-injection cases were
deployed in separate bundles; the latter included an additional repeated control.
A separate four-case replay passed in baseline-comparison mode. Across these runs there
were 70 caller runs, 85 Run Job calls and 52 successful child runs. All 43 temporary jobs
and all three workspace folders were independently confirmed absent after cleanup.

| Case | Runtime behavior |
| --- | --- |
| Correct source reference, including spaced and bracketed forms | Resolves the parent's value. Embedded references resolve within the surrounding text. |
| Unknown passed key, including different letter case | Reaches the child as an extra parameter; the intended parameter keeps its default. |
| Unknown source reference, including embedded, spaced, bracketed and differently cased names | Fails the caller task when the name is missing at execution time. |
| Name defined only by the child | Cannot resolve as a parent reference; the caller fails. |
| Empty parent parameter | Passes an empty string. |
| `{{not_a_reference}}` | Passes literal text. |
| `{{job.parameter.typo}}` | Fails with `Unexpected error while resolving references`. Reported as `run_job_parameter_singular`. |
| Parent parameter overridden at run time | Uses the override. |
| Undeclared parent parameter added at run time | Resolves successfully, both directly and inside a loop. |
| No child job parameters declared | Extra keys still reach notebook widgets; its notebook base parameters remain. |
| Parent and Run Job task both set `env` | The parent's job parameter wins over the explicit task value. |
| Loop input references | Resolve each item's value independently. |

Parent job parameters also reach the child automatically. An undeclared destination
key is valid, and an undeclared source name can be supplied at run time. Neither is
sufficient evidence for an unconditional error. A missing source at execution time is
a confirmed runtime failure. The inspector reports undeclared source names as
`run_job_parameter_not_declared` information, explaining that runtime callers may supply them.
Before this check was added, the structural preview reported no parameter-reference finding.
The recorded inspector observation describes that earlier version; the unit fixture now checks
that missing declarations are informational and valid declared names stay quiet.

These tests cover notebook children, direct calls and two-item sequential loops.
They do not establish behavior for legacy parameter fields, non-notebook children,
recursive calls, nesting limits, or cross-workspace IDs.

## Variations at release

`npm run test:variations -- --profile <free-edition-profile>` generates variations of a test
bundle and runs them live, so blind spots show up that no saved case covers. For SQL file
tasks it moves a `{{name}}` parameter around: a table name in a subquery, a CTE, a JOIN, a
function, `EXISTS` or `UNION`, written as one part or two, with spaced dots, spaced braces,
backticks or a line break; and a value in `WHERE`, `IN`, a function, `CASE` or a CTE. Each
variation has a literal control query on the same warehouse, and runs twice through the SQL
sweep's runner. It reads `system.information_schema.tables`, which every Unity Catalog
workspace has.

A fixed seed (today's date by default, `--seed` to repeat one) picks 30 of them (`--count`);
`--all` runs every one, for a baseline. `--list` prints them and runs nothing. The report
lists only where the inspector disagrees with what Databricks did. A disagreement worth
keeping becomes a saved case, with its `recorded` result, in
`scripts/stress-sql-parameters.cases.json`.

Run it before a release, not on every change: it deploys and runs real jobs. Variations
live in `scripts/variations/`, one file per task type. SQL is the only type so far.

## Stress test sync rules

`npm run test:sync-rules` compares the inspector with the Databricks CLI's upload plan.
It moves one ignore pattern between Git ignore sources, then tests `sync.include` and
`sync.exclude`. The CLI uses a local test server and `bundle sync --dry-run`; the command
needs Git and the Databricks CLI on PATH and uses no real workspace.

## Tests that need a sign-in

CI never signs in, so these only run when you set a profile from your `~/.databrickscfg`. Run them before a release and after changing anything about real targets or sign-in.

```sh
INSPECTOR_TEST_PROFILE=<profile> npm run test:semantic:cli
INSPECTOR_TEST_PROFILE=<profile> npm run test:variables:cli
npm run test:e2e:targets -- --profile <profile>
```

Without a profile, these tests are skipped, not failed. They don't deploy anything, but the Databricks CLI creates empty folders under `.bundle` in your workspace home: `real-paths`, `shadow`, `varpath`, `targets-e2e` and `dbi-variables-it`. Delete them afterwards.

## Every command

### Build

| Command | What it does |
| --- | --- |
| `npm run build` | Extension and webview into `dist/` |
| `npm run build:ext` | Extension only (`compile` is the same) |
| `npm run build:webview` | Webview only |
| `npm run build:cli` | Command-line tool into `cli/dist/` |
| `npm run build:e2e`, `build:corpus` | The E2E and corpus runners into `out/` (the commands that use them build them first) |
| `npm run watch:esbuild`, `watch:tsc`, `watch-tests` | Rebuild or type check on every save |
| `npm run package:vsix` | Packages `dist/` as a `.vsix`. It doesn't build first: run `npm run build` before |
| `npm run pack:cli` | Both npm packages of the command-line tool, as `.tgz` |

### Check

| Command | What it does |
| --- | --- |
| `npm run verify` | Everything to run before a pull request |
| `npm run test` | Unit tests and the semantic test |
| `npm run test:unit` | Unit tests |
| `npm run test:unit:coverage` | Unit tests with the coverage floors CI checks |
| `npm run test:semantic` | The semantic graph test, on recorded CLI output |
| `npm run typecheck`, `typecheck:webview` | Type check of `src/`, and of the webview |
| `npm run lint` | ESLint on `src/` |
| `npm run changelog:check` | Checks the files in `changes/` |

### Through a real Databricks CLI

| Command | What it does |
| --- | --- |
| `npm run test:semantic:cli` | Fixtures through the CLI on your PATH, plus the sign-in tests when a profile is set |
| `npm run test:semantic:cli:matrix` | The same on several CLI versions. Install them first with `npm run cli:install-matrix` |
| `npm run test:variables:cli` | Variable values per target, against a fake workspace (or yours, with a profile) |
| `npm run test:notebook-rule:cli` | Which files the CLI treats as notebooks |
| `npm run test:schema-coverage` | Every resource and task type in the CLI's schema is known to the inspector. For every setting in the schema, the bundle diff finds a change to it and applies a target's override as the CLI does |
| `npm run test:recorded-fixtures:cli` | Recorded fixture output still matches the CLI |
| `npm run test:runtime-dates` | Runtime and serverless environment dates against the docs (reads the network) |
| `npm run check:pipeline-sql-reference` | Pipeline SQL reference list against the docs. `update:pipeline-sql-reference` rewrites it |
| `npm run live-rules -- --profile <p> --probe <code>` | Deploys and runs a check's probe bundles. See the [probes README](../src/test/liveRules/README.md) |
| `npm run test:variations -- --profile <p>` | Generated variations, run live before a release. See [Variations at release](#variations-at-release) |

### VS Code end to end

`npm run test:e2e` and the 20 `test:e2e:*` commands each open VS Code on one suite. See [Running end-to-end tests](e2e-tests.md).

### Release and repairs

| Command | What it does |
| --- | --- |
| `npm run changelog:release` | Moves `changes/*.md` into the changelog, for a release |
| `npm run changelog:preview` | Shows the next release's notes |
| `npm run deps:repair-native` | Reinstalls a platform package that `npm ci` skipped |
| `npm run fixtures:update:validated-bundle` | Records a fixture's CLI output again |

## The Jest configs

Each `npm run` above picks its config. You only need these to run a single file, for example `npx jest --config jest.semantic-cli.config.cjs <file>`.

| Config | Used by |
| --- | --- |
| `jest.config.cjs` | `test:unit`, `test:semantic` |
| `jest.coverage.config.cjs` | `test:unit:coverage` |
| `jest.semantic-cli.config.cjs` | `test:semantic:cli`, `test:semantic:cli:matrix` |
| `jest.variables-cli.config.cjs` | `test:variables:cli` |
| `jest.notebook-rule.config.cjs` | `test:notebook-rule:cli` |
| `jest.schema-coverage.config.cjs` | `test:schema-coverage` |
| `jest.recorded-fixtures.config.cjs` | `test:recorded-fixtures:cli` |
| `jest.runtime-dates.config.cjs` | `test:runtime-dates` |
