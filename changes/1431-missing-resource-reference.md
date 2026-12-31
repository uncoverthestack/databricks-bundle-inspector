Added

- **A reference to a resource the bundle doesn't have gets an error** ([#1431](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1431)). `bundle validate` passes `${resources.pipelines.sale.id}` when the pipeline's key is `sales`, then `bundle deploy` stops. The finding names the likely key, and the targets that lack the resource when others have it. A target that replaces the value, also in its own version of a task, parameter or cluster, isn't reported ([#1453](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1453)).
