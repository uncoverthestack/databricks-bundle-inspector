Fixed

- **A plain-text secret that every target replaces is now a note, not an error** ([#1530](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1530)). With no target picked, it said that validate and deploy may fail, which they don't: the Databricks CLI checks only the value a target ends up with. The note says that the text is still in the file.
