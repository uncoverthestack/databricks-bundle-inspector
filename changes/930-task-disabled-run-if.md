Added

- **Task boxes show a disabled task and a `run_if` that isn't the default** ([#930](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/930)). A task with `disabled: true` has faint stripes and starts its second line with **DISABLED**. Pointing at a box shows `disabled: true` and a `run_if` other than `ALL_SUCCESS`, such as `run_if: ALL_DONE`. A `run_if` value Databricks replaces at deploy is not shown.
