Fixed

- **A widget read that doesn't parse is no longer called a read by a runtime name** ([#1020](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1020)). A read such as `dbutils.widgets.get("catalog_name)`, with the quote never closed, made the task say its notebook reads widgets by names only known at runtime, with nothing to do. The **Not checked** note now names the line that can't be read, with the step **Fix this line to check it**. Reads that parse are checked as before.
