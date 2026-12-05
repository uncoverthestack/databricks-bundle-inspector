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
| 2026-12-05 | 0.10.0 | 20 jobs x 30 tasks | v1.30.0 | darwin arm64 | 1131 ms | 1001 ms | 111 ms | 169 MB |
| 2026-12-05 | main after 0.10.0 | 20 jobs x 30 tasks | v1.30.0 | darwin arm64 | 1210 ms | 1053 ms | 111 ms | 151 MB |

The 0.10.0 row was measured afterwards, running today's generated bundle through that
release's checks, as the middle of three measurements. It lacks one check the bundle
exercises (`run_job_parameter_not_declared`), so it reports 105 findings where later code
reports 109. Measured alternately three times, the first check took 1129 to 1138 ms on
0.10.0 and 1155 to 1210 ms after it: a few percent, not profiled.
