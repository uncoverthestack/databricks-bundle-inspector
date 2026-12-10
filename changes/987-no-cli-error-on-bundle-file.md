Fixed

- **A missing Databricks CLI no longer puts an error on `databricks.yml`** ([#987](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/987)). When the Databricks CLI could not be found or run, each bundle's `databricks.yml` got an error on line 1, so the file tab and the Explorer turned red though nothing was wrong with the file. The status bar and the sidebar still say what is missing and what to do.
