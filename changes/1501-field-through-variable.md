Fixed

- **No "Unresolved variable" for a field of a variable that is itself another variable** ([#1501](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1501)). With `cluster: ${var.small_cluster}`, a job can use `${var.cluster.node_type_id}`, and the Databricks CLI deploys it. Inside another variable or a setting such as `root_path` the CLI does stop, so that is still an error. Bundle Changes now follows these values too.
