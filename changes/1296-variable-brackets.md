Added

- **A warning when a bundle variable is in the wrong brackets** ([#1296](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1296)). A bundle fills in only `${var.region}`. Written as `{{var.region}}`, `${{ var.region }}` or `${ var.region }`, it passes `bundle validate` and `bundle deploy`, and the job gets that text instead of the value. The quick fix writes it the right way. It also covers `bundle.target` and `bundle.name`. Values that Databricks fills in itself, such as `{{job.parameters.region}}`, get no warning.
