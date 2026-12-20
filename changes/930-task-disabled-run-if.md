Added

- **Task boxes show a disabled task and a `run_if` that isn't the default** ([#930](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/930)). A task with `disabled: true` has faint stripes and starts its second line with **DISABLED**. A non-default `run_if` is shown in words on the box, such as "Run if all done". Pointing at the box reveals the exact setting, `run_if: ALL_DONE`. A `run_if` value Databricks replaces at deploy is not shown.
