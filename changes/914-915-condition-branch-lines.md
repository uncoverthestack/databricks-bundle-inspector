Fixed

- **A task that waits on both branches of an if/else condition shows both** ([#914](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/914)). Before, the graph showed only the first branch. Now the line is labelled `True / False`.
- **A wrongly spelled branch outcome no longer looks valid in the graph** ([#915](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/915)). An outcome such as `False`, ` false ` or spaces alone is now shown as written, in quotes, and not as a normal False branch. Issues already reported it.
