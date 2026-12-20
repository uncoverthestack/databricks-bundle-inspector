Added

- **A resource key with `[` is an error, like a key with a dot** ([#1091](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1091)). A key such as `load[0]` now gets `The resource key "load[0]" has a "[", which deploy doesn't accept, so deploy may fail.` on its line, with `load_0` as the suggested name. `bundle validate` passes such a key and `bundle deploy` crashes before it creates any resource (checked live on Databricks CLI v1.32.0, twice).
