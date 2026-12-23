Fixed

- **A resource key with a dot is listed once, and says what your Databricks CLI does with it** ([#577](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/577)). Databricks CLI 1.33.0 now stops on such a key in `bundle validate`, where older versions crash during deploy. With a target picked, the inspector no longer shows its own error next to the CLI's.
