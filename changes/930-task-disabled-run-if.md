Added

- **Task boxes show a disabled task and a `run_if` that isn't the default** ([#930](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/930)). A task with `disabled: true` has its name struck through and a grey `DISABLED` tag. A `run_if` other than `ALL_SUCCESS` shows as a grey tag with its value, such as `ALL_DONE`. A `run_if` value Databricks replaces at deploy shows no tag.
