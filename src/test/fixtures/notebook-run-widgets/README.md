# notebook-run-widgets

Fixture for a notebook started with `dbutils.notebook.run` that reads a widget the call doesn't pass (#936). One job per case; the code is in `src/<job>.py`.

| Job | Inspector |
|---|---|
| `missing` | `widget_not_set` for `x` |
| `no_arguments` | `widget_not_set` for `x` |
| `empty_arguments` | `widget_not_set` for `x` |
| `keyword_arguments` | `widget_not_set` for `x` |
| `letter_case` | `widget_not_set` for `x` |
| `task_parameter` | `widget_not_set` for `x` |
| `job_parameter` | `widget_not_set` for `x` |
| `caller_widget` | `widget_not_set` for `x` |
| `sql_child` | `widget_not_set` for `x` |
| `run_in_child` | `widget_not_set` for `x` |
| `read_before_create` | `widget_not_set` for `x` |
| `two_calls` | `widget_not_set` for `x` |
| `passed` | nothing |
| `passed_from_variable` | nothing |
| `default_in_child` | nothing |
| `guard_in_child` | nothing |
| `dynamic_create_in_child` | nothing |
| `caught` | nothing |
| `arguments_variable` | nothing |
| `arguments_spread` | nothing |
| `arguments_key_variable` | nothing |
| `arguments_splat` | nothing |
| `path_variable` | nothing |
| `never_runs` | nothing |
| `removed_same_cell` | `widget_not_set` for `x`, on the read |
| `all_removed_same_cell` | `widget_not_set` for `x`, on the read |
| `removed_earlier_cell` | nothing |
| `all_removed_earlier_cell` | nothing |
| `read_before_removed` | nothing |
| `removed_then_created` | nothing |
| `removed_then_dynamic_create` | nothing |
| `removed_maybe` | nothing |
| `other_removed` | nothing |
| `removed_guarded` | nothing |

What Databricks does is in the live probe `notebook_run_widget_not_passed` (src/test/liveRules/probes).

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
