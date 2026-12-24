Fixed

- **No warning about a removed widget that a helper or a query may create again** ([#936](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/936)). After `dbutils.widgets.removeAll()`, a call to a helper function that creates the widget, or `spark.sql("CREATE WIDGET ...")`, now counts as creating it, as `dbutils.widgets.text(...)` already did.
