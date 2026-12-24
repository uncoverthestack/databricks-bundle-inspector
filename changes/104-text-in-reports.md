Fixed

- **Text between dollar signs stays text in copied and Markdown reports** ([#104](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/104)). GitHub showed `$x^2$` as a formula, and `GH-12` or `team/repository#12` as a link to an issue. Values such as `${var.catalog}.${var.schema}` were never affected.
