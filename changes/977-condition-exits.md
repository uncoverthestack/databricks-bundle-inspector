Changed

- **An if/else task has its own True and False exits in the job graph** ([#977](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/977)). Each branch line starts at its exit, in place of the labels on the lines. A False line is now solid like any other. A dashed red line from a crossed ring means its outcome is wrong or missing, and it is labelled, for example `Invalid: "False"` or `No outcome`.
- **An if/else task's details list its operator in its own row** ([#977](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/977)), under the comparison. The graph box shows the comparison alone.
- **An if/else task's direct dependents are listed by branch** ([#977](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/977)), under **If True** and **If False**, with wrong or missing outcomes in red.
