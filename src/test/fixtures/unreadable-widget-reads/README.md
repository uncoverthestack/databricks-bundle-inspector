# unreadable-widget-reads

Fixture for a widget read whose own call doesn't parse (#1020). One job per case; each task passes `table_name`, which no notebook reads.

| Job | Notebook | Inspector |
|---|---|---|
| `issue_case` | `dbutils.widgets.get("catalog_name)`, quote never closed | `parameters_not_checked`: line 3 can't be read |
| `run_child` | `%run ./child`; the child has `get("a)` | `parameters_not_checked`: line 3 of child.py can't be read |
| `runtime_name` | `get(n)` | `parameters_not_checked`: names only known at runtime (unchanged) |
| `error_elsewhere` | `get("catalog_name"))`, extra `)` after the read | `widget_not_set` and `unused_parameter` (unchanged) |

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
