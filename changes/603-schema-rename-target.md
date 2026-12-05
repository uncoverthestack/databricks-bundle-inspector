Fixed

- **The schema rename warning stays when you pick a target, and no longer mistakes a table for a schema** ([#603](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/603)). With a target, the finding shows the name that target creates, such as `dev_<you>_sales`. A table that shares a schema's name, as in `main.other.sales`, is no longer reported, and names written with Python escapes are now read. A parameter that already uses `${resources.schemas.<key>.name}` is no longer reported when the key is the schema's name.
