Fixed

- **No warning about a removed widget that a helper or a query may create again** ([#936](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/936)). After `dbutils.widgets.removeAll()`, a call to one of the notebook's own functions, `spark.sql("CREATE WIDGET ...")` or a query in a variable now counts as creating it, as `dbutils.widgets.text(...)` already did. The inspector doesn't work out what the function does ([#1447](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1447)).
