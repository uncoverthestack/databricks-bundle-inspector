Fixed

- **Pipelines and volumes that name a bundle schema in plain text link to it on the overview** ([#961](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/961)). In the preview, a pipeline's `catalog` and `schema` (or `target`), and a volume's catalog and schema, are compared with variables filled in, as the Databricks CLI does, so they show a line to the bundle's schema instead of a dashed box or no line.
