# Running end-to-end tests

These commands work in PowerShell, Command Prompt, and POSIX shells. Each builds
the extension and opens a separate VS Code instance for its suite.

When the E2E workflow is red, check [Known flaky E2E tests](e2e-flaky.md) first.

| Suite | Command |
| --- | --- |
| Missing CLI | `npm run test:e2e` |
| Missing CLI, with pauses | `npm run test:e2e:watch` |
| Include mistakes | `npm run test:e2e:include` |
| Include mistakes, with pauses | `npm run test:e2e:include:watch` |
| Issue codes | `npm run test:e2e:issue-codes` |
| Resource files | `npm run test:e2e:resource-files` |
| Rendered graph refresh | `npm run test:e2e:graph-refresh` |
| Overlapping inspections (Linux/macOS) | `npm run test:e2e:inspection-races` |
| Automatic checks | `npm run test:e2e:always-on` |
| Automatic checks, with pauses | `npm run test:e2e:always-on:watch` |
| Saved files | `npm run test:e2e:saved-file` |
| Saved files, alternate folder case | `npm run test:e2e:saved-file:other-case` |
| Targets | `npm run test:e2e:targets` |
| Targets, with pauses | `npm run test:e2e:targets:watch` |
| Sidebar | `npm run test:e2e:sidebar` |
| Workspace changes | `npm run test:e2e:workspace-changes` |
| Themes | `npm run test:e2e:themes` |
| Bundle overview | `npm run test:e2e:overview` |
| Pipeline data flow | `npm run test:e2e:pipeline-flow` |
| Lakebase branches | `npm run test:e2e:lakebase-branches` |
| Bundle changes | `npm run test:e2e:bundle-changes` |
| Secrets with a run-time scope | `npm run test:e2e:runtime-secrets` |

Which test to run when, and what CI runs for you: [Which tests to run](testing.md).

The alternate folder case test skips on case-sensitive file systems. Suites that
use the CLI require it on PATH; see each fixture's README for prerequisites.

The overlapping-inspections suite uses a shell wrapper around the real CLI to
control when checks finish. It covers switching bundles, switching jobs in one
bundle, switching during a save refresh, and closing a graph during an inspection.
It restores its settings and files, and is skipped on Windows because the wrapper
requires `/bin/sh`.

A test that reads the panel's layout (columns, lines, what fits) must set the panel's
size itself with `panelSizer` from `src/test/e2e/suite/browser.ts`, and never rely on the
window VS Code opens. The CI machines' windows are small enough to stack the bundle
overview's columns, so a test that passes in a wide local window can fail there. The
overview suite runs at `STANDARD_PANEL` and each test that needs another size goes back to
it. Before queueing a change to such a test, run the E2E workflow on the branch
(Actions, E2E, Run workflow).

For target tests that need a login, pass a profile from your Databricks config:

```sh
npm run test:e2e:targets -- --profile DEFAULT
```

Extra arguments after `--` reach the runner through the named scripts. Supported
options are `--suite`, `--fixture` (relative to the repository root),
`--folder-case other`, `--pause-ms` (a non-negative integer), and `--profile`.
Quote values containing spaces. Arguments override the corresponding legacy
variables: `E2E_SUITE`, `E2E_FIXTURE`, `E2E_FOLDER_CASE`, `E2E_PAUSE_MS`, and
`INSPECTOR_TEST_PROFILE`. Without a suite, the runner uses `cliNotFound`; an
unknown suite fails and lists the valid names.

The variables test checks that the graph shows, for each target, the value the
CLI deploys. It runs against a fake workspace on 127.0.0.1 unless a profile is
set, so CI never contacts a real one:

```sh
npm run test:variables:cli                                  # fake workspace
INSPECTOR_TEST_PROFILE=DEFAULT npm run test:variables:cli   # your workspace
```

With a profile it validates four targets, one at a time, and leaves an empty
`.bundle/dbi-variables-it/<target>/files` folder for each. Set
`INSPECTOR_TEST_WAREHOUSE` to the name or ID of a SQL warehouse to include the lookup.
See `src/test/fixtures/variables/README.md`.
