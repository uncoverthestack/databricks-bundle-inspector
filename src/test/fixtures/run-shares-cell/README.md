# run-shares-cell

Fixture for a `%run` in a cell with other code (#935). One job per case, with its code in `src/<job>`; `helper` creates widget `w` and a variable. The expected findings are in `src/test/unit/extension/runSharesCell.test.ts`, and what Databricks does is in the live probe `run_shares_cell` (src/test/liveRules/probes).

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
