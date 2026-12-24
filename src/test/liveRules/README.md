# Live rule probes

Many checks rest on what Databricks did when a small bundle was deployed and run on one Databricks CLI version. Databricks changes some of these between releases. The probes re-run them, so a change shows up as a failing run instead of a wrong finding (#650).

Each folder in `probes/` is one rule: `rule.json` says which finding code it backs and what each step does, and `broken/` and `working/` are the bundles. The working bundle is the control: it must deploy and run.

`mistake` and `happens` in `rule.json` say in plain words what is wrong in `broken/` and what comes of it. [docs/tested-rules.md](../../../docs/tested-rules.md) lists them for everyone: after changing a probe, `npm run tested-rules:update` writes it again, and a unit test fails when it is out of date.

```sh
npm run live-rules -- --profile <profile>
npm run live-rules -- --profile <profile> --probe widget_removed_then_read --runs 1
npm run live-rules -- --profile <profile> --variant broken --show-output   # why each step failed
```

- It deploys real jobs and runs serverless variants, so it needs a sign-in and is never run in GitHub Actions.
- Each run uses its own bundle name, written as `__NAME__` in the probe's files. `__ID__` is the short random part of it, for a name with a length limit, such as an app's, or one that can't have hyphens, such as a table's. After each run it calls `bundle destroy`, deletes the run's `.bundle/<name>` folder and checks it is gone. Tables listed in `rule.json`'s `tables` (such as a pipeline's, which deleting the pipeline leaves behind) are dropped too. Anything it couldn't remove is listed and fails the run.
- `__WORKSPACE_ID__` becomes the ID of the profile's workspace, for a setting that must name it, such as `job_completion`. Never write a real one in a probe.
- `--record <directory>` saves full step output, deployed job settings and task run errors locally. These records can contain workspace identities and paths; keep them out of git.
- Silent-change probes may set `jobSettingsPresent` and `jobSettingsAbsent` to paths such as `trigger.periodic`. The runner reads the deployed job back and checks these even without `--record`; a successful manual run alone cannot confirm a scheduling change.
- `validateSays` is text `bundle validate` must print, for a mistake the Databricks CLI only warns about.
- `variables` holds values for the bundle's variables, passed as someone deploying it would, so they aren't in the bundle's files. For a secret, whose value the CLI refuses to read from the bundle.
- Probes where the run succeeds but a task is skipped may set `tasksSkipped` and `tasksRan` to task keys. The runner reads each task's result from the run and checks them (#918).
- Probes for a failure inside a for-each loop may set `forEachFailure` with the loop task key, the expected error message, and the number of successful iterations. The runner checks the nested runs for exactly one matching failure.
- The `environment_on_legacy_compute` probe has deployment-only classic variants. Run those with a classic-capable profile; its `working` serverless variant can run separately on a serverless profile. No classic cluster is started.
- Steps marked `unknown` are rules not confirmed yet: the run says what happened without failing. Once two runs agree, write the step in `rule.json`, `docs/checks.md` and `src/bundle/checkList.ts` (#648).
- Run it on release day with the newest Databricks CLI, and after a CLI release that mentions bundles.
- Every new check needs a probe before it ships: [Adding a check](../../../docs/adding-a-check.md).

## When a new CLI starts catching something

Each week, `.github/workflows/cli-now-catches.yml` runs `bundle validate` on every probe with two Databricks CLI versions: the one in `.github/databricks-cli-version`, which is the last one reviewed, and the newest release. If any bundle gets a different answer, it keeps one issue open that lists them. It needs no sign-in, because a pretend workspace on the runner answers the CLI, and it deploys nothing. So it can't see what changes at deploy or in a run: the live probes above are for that.

```sh
npm run live-rules:cli-changes -- --before <older databricks> --after <newer databricks>
```

After going through the list, set `.github/databricks-cli-version` to the newer version. If validate now does something else, update the probe's `rule.json` too: the comparison stops with an error when neither version does what `rule.json` says.
