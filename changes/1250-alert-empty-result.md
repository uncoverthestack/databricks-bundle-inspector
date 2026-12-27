Added

- **An alert that deploy refuses for its empty result is now reported** ([#1250](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1250)). `empty_result_state: UNKNOWN` passes `validate`, and then the deploy fails. The finding says which values work, and also covers alerts kept in a `.dbalert.json` file.
