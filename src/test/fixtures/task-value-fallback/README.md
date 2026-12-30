# task-value-fallback

Fixture for a task value read inside `try`/`except` (#1372). Task `report` reads values that `ingest` sets, or that a for-each task `loop` around the same notebook sets. In job `waits` it depends on both; in `does_not_wait` on neither.

taskValueFallback.test.ts reads the recorded jobs and writes its own `report.py` for each case.

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
