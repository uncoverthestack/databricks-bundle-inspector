# Supported resources

The inspector has views or checks for the bundle resource groups below, and for [Lakebase](#lakebase). It has no checks yet for any other resource group; `databricks bundle validate` still checks its settings. The inspector's own checks are described in [Every check](checks.md).

For bundle syntax and configuration examples, see the official [Databricks bundle resource reference](https://docs.databricks.com/aws/en/dev-tools/bundles/resources) and [bundle configuration reference](https://docs.databricks.com/aws/en/dev-tools/bundles/settings). Each resource group in the table links to its Databricks reference. Those pages describe what Databricks can deploy; the table describes what this inspector checks and displays.

| Resource group (Databricks reference) | Status | What the inspector does |
| --- | --- | --- |
| [`jobs`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#jobs) | View and checks | Job and task graph, task details, dependency and duplicate-key checks, local file and library checks, and code checks for widgets, task values and secrets. |
| [`pipelines`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#pipelines) | View and checks | A box on the bundle overview with its details in the side panel, links to jobs that run the pipeline, local library and source checks, and secret references in supported source code and cluster settings. Pipelines without a job are included. Its data flow, on its own page, is read from its SQL and Python sources: the tables and views they create and what each one reads. From Python it is the best the code shows, and says so. |
| [`secret_scopes`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#secret_scopes) | Some checks | Matches secret references against bundle scope names and reports code that uses a resource key instead of its scope name. No view of its own. |
| [`clusters`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#clusters) | Some checks | Links secret references in a cluster's settings to the tasks that use that cluster. No view of its own. |
| [`dashboards`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#dashboards) | Some checks | Checks that the file in `file_path` exists. |
| [`alerts`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#alerts) | Some checks | Checks that the file in `file_path` exists, that the condition names columns the query returns, and that `empty_result_state` isn't `UNKNOWN`, which deploy refuses. |
| [`apps`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#apps) | Some checks | Checks that the folder in `source_code_path` exists, and that Databricks accepts the name. |
| [`schemas`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#schemas) | Some checks | Checks that Databricks accepts the name. |
| [`volumes`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#volumes) | Some checks | Checks that Databricks accepts the name. |
| [`secrets`](https://docs.databricks.com/aws/en/dev-tools/bundles/resources#secrets) | Some checks | Checks that the value comes from a variable with no default. |
| Every other resource group | No checks yet | No view or checks, apart from [Lakebase](#lakebase). They are listed under [Not supported yet](#not-supported-yet). When a bundle has no jobs and no pipelines, the panel shows the [bundle overview](usage.md#bundle-overview), where each of these resources is a box marked "not checked yet". |

On the bundle overview, the details of a resource in the last six say what was checked, such as "Only its file is checked." A setting the inspector couldn't judge, such as a path from a variable in the structural preview, isn't named there.

The dropdown in the graph's header lists jobs, pipelines with a data flow page, and Lakebase projects.

Checks on source code read Python and SQL, including supported notebook formats. Scala and R files are read for `dbutils` calls only. Bundle-wide checks, such as include patterns and unresolved variables, are documented in [Every check](checks.md).

## Lakebase

A Lakebase project has a [branches page](usage.md#lakebase-projects), read from the bundle's YAML. Only endpoints have a check of their own. `databricks bundle validate` still checks the settings of the others.

| Resource group | In the CLI since | What the inspector shows |
| --- | --- | --- |
| `postgres_projects` | v0.299.0 or earlier | A box on the overview with how many branches it has, and its branches page. |
| `postgres_branches` | v0.299.0 or earlier | The branch it was made from, when it expires, what is on it and what uses it. |
| `postgres_endpoints` | v0.299.0 or earlier | Its size and suspend time, with its branch. [`read_write_endpoint_exists`](checks.md#read_write_endpoint_exists) checks for a second read-write endpoint on a new branch, which deploy refuses. |
| `postgres_databases` | v1.4.0 | Listed with its branch. |
| `postgres_roles` | v1.4.0 | Listed with its branch. |
| `postgres_synced_tables` | v1.0.0 | Listed with its branch. |
| `postgres_catalogs` | v1.0.0 | Listed with its branch. |
| `postgres_data_apis` | v1.25.0 | Listed with its branch. |
| `postgres_snapshot_schedules` | v1.16.0 | Listed below the branches, with the branch it is on. |

The older `database_instances`, `database_catalogs` and `synced_database_tables` have no view or checks.

## Not supported yet

These resource groups are in the bundle schema of the latest Databricks CLI, but the inspector has no view or checks for them. `databricks bundle validate` still checks their settings. The second column is the first CLI release whose bundle schema has the group, counting from v0.299.0, the oldest CLI the inspector supports.

| Resource group | In the CLI since |
| --- | --- |
| `zero_ops_agents` | v1.33.0 |
| `genie_agents` | v1.29.0 |
| `feature_specs` | v1.26.0 |
| `data_quality_monitors` | v1.24.0 |
| `materialization_sets` | v1.24.0 |
| `features` | v1.22.0 |
| `mcp_services` | v1.17.0 |
| `model_provider_services` | v1.17.0 |
| `model_services` | v1.17.0 |
| `cluster_policies` | v1.14.0 |
| `instance_pools` | v1.9.0 |
| `job_runs` | v1.7.0 |
| `genie_spaces` | v1.3.0 |
| `vector_search_indexes` | v1.1.0 |
| `catalogs` | v0.299.0 or earlier |
| `database_catalogs` | v0.299.0 or earlier |
| `database_instances` | v0.299.0 or earlier |
| `experiments` | v0.299.0 or earlier |
| `external_locations` | v0.299.0 or earlier |
| `model_serving_endpoints` | v0.299.0 or earlier |
| `models` | v0.299.0 or earlier |
| `quality_monitors` | v0.299.0 or earlier |
| `registered_models` | v0.299.0 or earlier |
| `sql_warehouses` | v0.299.0 or earlier |
| `synced_database_tables` | v0.299.0 or earlier |
| `vector_search_endpoints` | v0.299.0 or earlier |

A test reads this list: when a new CLI release adds a resource group that is in no table on this page, the test fails until the group is added here. A group moves to the first table once the inspector has a view or checks for it.

The inspector tells the Databricks CLI not to run bundle Python or scripts, so resources defined only by bundle Python are not shown. See [How it works](usage.md#how-it-works) for what the CLI does when the inspector runs it, and [Setup and usage](usage.md) for the views.
