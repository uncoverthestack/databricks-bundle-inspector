# Jobs that run a continuous pipeline (issue 540)

Each task runs one pipeline. `dev` is a development target, `staging` has no mode, `prod` changes two pipelines.

Live, Databricks CLI v1.33.0, serverless pipelines, 2026-12-23. `bundle validate` and `bundle deploy` passed for every case.

| Pipeline | Job | Result | Runs |
| --- | --- | --- | --- |
| `continuous: true` | Started by hand | Fails: "Pipeline update already in progress." | 5 |
| `continuous: true` | `continuous` | Starts again after each failure: 6 failed runs in under 2 minutes | 2 deploys |
| `continuous: true`, target with `mode: development` | Started by hand | Succeeds: the CLI deploys it with `continuous: false` | 4 |
| Triggered (control) | Started by hand | Succeeds | 3 |
| Triggered (control) | `continuous` | One run, still running | 1 |

What the CLI resolves `continuous: true` to, read with `bundle validate -t <target> -o json`:

| `presets.trigger_pause_status` | Mode | `continuous` |
| --- | --- | --- |
| Not set | None or `production` | `true` |
| Not set | `development`, on the target or under `bundle` | Not set |
| `PAUSED` on the bundle | None | Not set |
| `PAUSED` on the bundle, `UNPAUSED` on the target | None | `true` |
| `UNPAUSED` on the target | `development` | `true` |
