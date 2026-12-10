Changed

- **An if/else task has its own True and False exits in the job graph** ([#977](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/977)). Each branch line starts at its exit, in place of the labels on the lines. A False line is now solid like any other. A dashed red line from a crossed ring means its outcome is wrong or missing, and it is labelled, for example `Invalid: "False"` or `No outcome`.
- **The operator's name is on its own line in an if/else task's details** ([#977](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/977)), below the comparison.
