# imported-widget-reads-cases (#956)

One task per way a notebook can import a helper that reads the `env` widget, each passing `env`.
`expected.txt` says, per task, whether the `unused_parameter` note goes (G) or stays (S).

What runs was checked live on serverless, Databricks CLI v1.30.0, 2026-12-09, two runs each, with
each notebook returning the helper's read through `dbutils.notebook.exit`:

- Read the parameter: a module or package in the notebook's folder (`import settings`, `as`,
  `import os, settings`, `*`, parentheses, inside a function, `pkg.settings`, `from pkg import
  settings`), a relative import inside a package, a helper of a helper, an import cycle, a
  `.ipynb` notebook, and `dbutils.widgets.getArgument` in a helper that imports `dbutils`.
- Failed the run: a relative import in the notebook ("attempted relative import with no known
  parent package"), a package at the bundle root from a notebook in a subfolder ("No module
  named 'lib'"), a file with the notebook header ("Importing notebooks directly is not
  supported"), a bare `getArgument` or bare `dbutils` in a helper (NameError).

`DBUtils` from `pyspark.dbutils` (#1004): the helper of `dbu_func` (`dbutils = DBUtils(spark)` in a
function, with a `try/except` fallback) was checked live on serverless, Databricks CLI v1.31.0,
2026-12-10, two runs, beside a `databricks.sdk.runtime` control: both returned the task's `env`, and
without the parameter the read raised `InputWidgetNotDefined`. Not run live: `dbu_module`,
`dbu_direct` (same call, other placement), `dbu_bare` (a bare `dbutils`, a NameError) and
`dbu_other` (`DBUtils` from another module).

Not run live: `dbutils_alias` (`import dbutils as du`), `docstring`, `dead_read` (`if False:`),
`helper_arg`, `other_name`, `installed`: their result follows from Python itself.
`helper_arg` (`f("env")` with `def f(name): return dbutils.widgets.get(name)`) reads the name the
notebook passes, so its note goes since #1083.
