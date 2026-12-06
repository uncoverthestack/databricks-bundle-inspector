Fixed

- **Pipeline SQL now reads dotted names across whitespace, substitutes variables in `USE`, and keeps streaming edges** ([#593](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/593)). Qualified names such as `catalog .\n schema . table` are joined before statement splitting while leaving numeric literals like `1 . 2` separate, `USE CATALOG`/`USE SCHEMA`/`USE DATABASE` fill `${key}` settings from the pipeline configuration (resetting conservatively when unresolved), and duplicate data flow edges keep `streaming: true` when a later read is a stream.
