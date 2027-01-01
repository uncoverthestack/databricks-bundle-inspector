Added

- **An app's variable from a resource that isn't there** ([#1528](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1528)): with a misspelled `value_from`, or `valueFrom` in `app.yaml`, deploy passes and the app starts without the variable. The warning names the variable and suggests the right resource.
