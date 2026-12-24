Added

- **The Data flow page points out a misspelled table name** ([#1240](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1240)). When a pipeline reads `orders_claen` and creates `orders_clean`, the box for the first now asks "did you mean orders_clean?". Validate and deploy accept such a name; the run then fails, or reads an old table that still has it. It works for SQL and Python, and stays quiet when some of the pipeline's tables can't be known.
