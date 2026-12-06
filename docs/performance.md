# Performance

How long a check of the large generated bundle takes, recorded over time. See
[Measure speed on a large bundle](testing.md#measure-speed-on-a-large-bundle) for how to run it.

- The times are the middle of several runs. "Inspector" leaves out the Databricks CLI's own time.
- It is the check with no target: no sign-in, and not VS Code or drawing the graph.
- Compare rows only when the bundle and platform match. Different computers give different times.

## Records

Add a row at each release with `npm run perf -- --record <version>`.

| Date | Version | Bundle | CLI | Platform | First: inspector | Repeat: inspector | First: CLI | Peak memory |
|---|---|---|---|---|---|---|---|---|
| 2026-12-05 | 0.10.0 | 20 jobs x 30 tasks | v1.30.0 | darwin arm64 | 1177 ms | 1026 ms | 114 ms | 169 MB |
| 2026-12-05 | main after 0.10.0 | 20 jobs x 30 tasks | v1.30.0 | darwin arm64 | 1194 ms | 1068 ms | 112 ms | 148 MB |

Both rows are the middle of three measurements, run alternately. The 0.10.0 row was measured
afterwards, running today's generated bundle through that release's checks. It lacks one
check the bundle exercises (`run_job_parameter_not_declared`), so it reports 105 findings
where later code reports 109. The first check ranged from 1122 to 1214 ms on 0.10.0 and 1189
to 1399 ms after it. The ranges overlap, so these runs don't show a clear difference.
