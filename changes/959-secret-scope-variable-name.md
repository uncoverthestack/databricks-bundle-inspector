Fixed

- **A secret scope named by a variable is matched by its value** ([#959](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/959)). In the preview, code that reads the scope by its real name no longer gets a false warning or a second box on the overview, and the "Did you mean" suggestion names the value, not `${var...}`.
