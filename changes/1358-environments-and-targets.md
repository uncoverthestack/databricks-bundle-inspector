Fixed

- **The error about both `environments` and `targets` is on its line** ([#1358](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1358)). The Databricks CLI writes the file and line inside the sentence, so the error had no place in the editor, in the JSON report or in a pull request.
