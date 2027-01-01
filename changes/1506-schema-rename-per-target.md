Fixed

- **The renamed schema warning names only the targets it is true for** ([#1506](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1506)). With no target picked, a target that already passes `${resources.schemas.<key>.name}` isn't named any more. Nor is one where `name_prefix: ${var.prefix}` is empty, except in development mode, where the Databricks CLI then adds `dev_<you>_`.
