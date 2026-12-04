# Run Job parameter references

The 32 cases mirror `scripts/probe-run-job-parameters.cases.json` and the live results in
`scripts/probe-run-job-parameters.recorded.json` (Free Edition, CLI v1.30.0, 2026-12-04,
two runs each). `unknown_reference` additionally repeats the same source name to test
deduplication. The `runtime_added_*` cases deliberately omit declarations: live runs
supplied the parameters through `run-now`, so their findings must remain informational.

`validated-bundle.json` is recorded through the Databricks CLI. No sign-in is needed
to regenerate its structural configuration with the fixture update command.
