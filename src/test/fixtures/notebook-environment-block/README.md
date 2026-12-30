# notebook-environment-block

Fixture for the environment Databricks saves in a serverless notebook, as a `# /// script` block between its header and first cell (#1371). Job `serverless` runs `main.py` as it is; job `warehouse` runs it on a SQL warehouse.

notebookEnvironmentBlock.test.ts reads the recorded jobs and writes its own `main.py` for each case.

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
