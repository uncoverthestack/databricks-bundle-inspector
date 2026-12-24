# Live rule probes

Many checks rest on what Databricks did when a small bundle was deployed and run on one Databricks CLI version. Databricks changes some of these between releases. The probes re-run them, so a change shows up as a failing run instead of a wrong finding (#650).

Each folder in `probes/` is one rule: `rule.json` says which finding code it backs and what each step does, and `broken/` and `working/` are the bundles. The working bundle is the control: it must deploy and run.

```sh
npm run live-rules -- --profile <profile>
npm run live-rules -- --profile <profile> --probe widget_removed_then_read --runs 1
npm run live-rules -- --profile <profile> --variant broken --show-output   # why each step failed
```

- It deploys real jobs and runs serverless variants, so it needs a sign-in and is never run in GitHub Actions.
- Each run uses its own bundle name, written as `__NAME__` in the probe's files. `__ID__` is the short random part of it, for a name with a length limit, such as an app's. After each run it calls `bundle destroy`, deletes the run's `.bundle/<name>` folder and checks it is gone. Tables listed in `rule.json`'s `tables` (a pipeline's, which deleting the pipeline leaves behind) are dropped too. Anything it couldn't remove is listed and fails the run.
- `--record <directory>` saves full step output, deployed job settings and task run errors locally. These records can contain workspace identities and paths; keep them out of git.
- Silent-change probes may set `jobSettingsPresent` and `jobSettingsAbsent` to paths such as `trigger.periodic`. The runner reads the deployed job back and checks these even without `--record`; a successful manual run alone cannot confirm a scheduling change.
- Probes where the run succeeds but a task is skipped may set `tasksSkipped` and `tasksRan` to task keys. The runner reads each task's result from the run and checks them (#918).
- Probes for a failure inside a for-each loop may set `forEachFailure` with the loop task key, the expected error message, and the number of successful iterations. The runner checks the nested runs for exactly one matching failure.
- The `environment_on_legacy_compute` probe has deployment-only classic variants. Run those with a classic-capable profile; its `working` serverless variant can run separately on a serverless profile. No classic cluster is started.
- Steps marked `unknown` are rules not confirmed yet: the run says what happened without failing. Once two runs agree, write the step in `rule.json`, `docs/checks.md` and `src/bundle/checkList.ts` (#648).
- Run it on release day with the newest Databricks CLI, and after a CLI release that mentions bundles.
- Every new check needs a probe before it ships: [Adding a check](../../../docs/adding-a-check.md).
