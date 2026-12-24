Fixed

- **One complete fix for a SQL parameter that isn't passed** ([#1211](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1211)). For `'{{run_date}}'` the fix line now also says to take it out of the quotes. Passing the value alone made the run fail, as Databricks adds quotes of its own.
