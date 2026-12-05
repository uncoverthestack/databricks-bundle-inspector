Fixed

- **An empty job parameter default is shown as `""`, not as unknown** ([#591](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/591)). A task parameter that takes its value from a job parameter with `default: ""` now shows that value, in the task details and in the SQL preview.
