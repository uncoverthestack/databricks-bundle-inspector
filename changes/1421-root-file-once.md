Fixed

- **`include: "*.yml"` no longer lists findings twice** ([#1421](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1421)). The pattern matches `databricks.yml` too, so it was read a second time. The Databricks CLI skips it, and now so does the inspector.
