Added

- **Names and settings that pass `bundle validate` and then fail `bundle deploy` are now errors in the editor** ([#238](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/238)). An app name such as `my_app`, a schema or volume name with a space, a dot or a slash, a pipeline that sets both `schema` and `target`, and a serverless pipeline that also sets `clusters`. Each names the targets it holds for, and a name the file writes in full gets a quick fix.
