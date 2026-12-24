Added

- **A schema that keeps its secrets in an outside secret store says so on the bundle overview** ([#1097](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1097)). With `secret_storage.storage_type: STORAGE_TYPE_EXTERNAL`, its box reads `schema · outside secret store`, and its details have a **Secrets** line with the connection's name. Other schemas look as before.
