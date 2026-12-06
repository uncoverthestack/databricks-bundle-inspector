Fixed

- **Schema rename check ignores other catalogs, filenames, URLs, Python paths, and SQL aliases** ([#850](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/850)): `schema_renamed_in_target` no longer warns on table names in a different catalog (`archive.sales.orders` when the bundle defines `main.sales`), filenames (`"sales.csv"`), URLs (`"https://docs.sales.com/v1"`), Python module or SDK strings (`importlib.import_module("company.sales.utils")`, `"spark.sales.setting"`), or SQL column references using a table alias (`SELECT sales.amount ... AS sales`).
