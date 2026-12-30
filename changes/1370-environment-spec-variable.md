Fixed

- **No false error when an environment's `spec` is a variable** ([#1370](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1370)). With `spec: ${var.env_spec}` and no target picked, the inspector said that the environment has no version, though the variable may set one. It now says under **Not checked** that the version isn't known yet. Pick a target to check it.
