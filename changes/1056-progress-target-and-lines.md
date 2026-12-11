Fixed

- **Usage data no longer counts a target switch or a moved line as a fixed problem** ([#1056](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1056)). The daily `bundle_progress` event, sent only with telemetry on, compares two checks of a bundle. Checks on different targets are no longer compared. Findings in SQL files and notebooks (quoted or misplaced SQL parameters, warehouse cells, secret scope names) stay the same finding when lines above them change.
