Fixed

- **Messages of several lines from the Databricks CLI keep their file and line** ([#1419](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1419)). The warning about a variable in the bundle's name, and the error for `run_as` with an app or a serving endpoint, had no place, and the first one stopped in the middle of a sentence.
