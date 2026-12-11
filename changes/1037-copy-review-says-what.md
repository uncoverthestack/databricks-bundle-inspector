Fixed

- **Copy review says what is wrong, not only where** ([#1037](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1037)). A copied problem could read as a bare path, such as `notebooks/ingest`. Both the summary and the full report now write it as the Problems panel does: `File not found: notebooks/ingest`.
