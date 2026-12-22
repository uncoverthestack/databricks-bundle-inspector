Added

- **A warning when an if/else condition compares a list or dictionary** ([#922](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/922)). A condition compares only a number, text or true/false. When its `left` or `right` reads a task value set inside a for-each loop, which Databricks collects into a list, or one the task's code sets to a list or dictionary, the bundle deploys and the run may fail.
