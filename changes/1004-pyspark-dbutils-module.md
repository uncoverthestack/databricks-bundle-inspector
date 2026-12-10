Fixed

- **Helper modules that read a widget through `DBUtils(spark)`** ([#1004](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1004)). A parameter read in an imported module through `dbutils = DBUtils(spark)`, after `from pyspark.dbutils import DBUtils`, now counts as read, so it no longer gets the `unused_parameter` note. A run on serverless confirmed the module reads the task's parameter. A bare `dbutils` in the module is still not counted, as it fails the run.
