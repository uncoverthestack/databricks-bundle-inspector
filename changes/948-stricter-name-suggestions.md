Fixed

- **Spelling suggestions for parameter, widget, task and environment names are stricter** ([#948](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/948)). Suggestions allow one letter mistake and disappear for ambiguous names, very short names, digit-only differences, or an added or removed word. Widget parameters previously hidden by a rejected suggestion can now show an unused-parameter or case warning.
