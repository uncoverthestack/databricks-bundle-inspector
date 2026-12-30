Fixed

- **No "Unresolved variable" for a variable picked by target** ([#1378](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1378)). `${var.catalog_${bundle.target}}` and `${var.settings.${bundle.target}.catalog}` were reported as errors with no target picked. The Databricks CLI fills in the inner part first, and the inspector now reads them the same way.
