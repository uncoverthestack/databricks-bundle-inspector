Fixed

- **With a target, a wheel or JAR that is there is no longer reported as missing** ([#1464](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1464)). This happened when `sync.paths` reaches outside the bundle folder, such as `[".", "../common"]`, and when the task's `libraries` or the environment's `dependencies` come from a complex variable.
