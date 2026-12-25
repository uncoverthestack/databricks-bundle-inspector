# task-values-in-imports

Fixture for task values that a file the task's code imports sets (#1263). Every job reads the value `rows`, and only `src/helper.py` sets it, so as it stands the inspector says nothing. One job per kind of task.

| Job | What sets the value | What reads it |
|---|---|---|
| `notebook` | a notebook that imports `helper` | the task after it |
| `jupyter` | a Jupyter notebook that imports `helper` | the task after it |
| `script` | a Python script that imports `helper` | the task after it |
| `own_value` | a notebook that imports `helper` | the same task |
| `loop` | the inner task of a for-each task | the task after the loop, by the inner task's key |
| `condition` | `helper`, and the notebook too, with a list | an if/else condition |

`taskValuesInImports.test.ts` copies this folder and changes the files in `src` for its other cases. What Databricks does is in the live probe `task_value_set_in_import` (src/test/liveRules/probes).

`validated-bundle.json` is the CLI's structural preview output, captured with no credentials (`DATABRICKS_CONFIG_FILE=/dev/null`).
