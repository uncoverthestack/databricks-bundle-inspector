Fixed

- **A pipeline's details show the cluster size Databricks uses** ([#1126](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1126)). A pipeline cluster that sets both `num_workers` and `autoscale` showed both. Databricks keeps `autoscale` and drops the worker count, so only that is shown now.
