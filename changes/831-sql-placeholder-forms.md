Fixed

- **More `{{name}}` mistakes in SQL files are reported** ([#831](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/831)): spaces inside the braces, names with `-` or `.`, spaces around a dot next to the name, and a value inside a longer string such as `LIKE '%{{name}}%'`.
