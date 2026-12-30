Fixed

- **A sign-in that doesn't work is no longer listed as a problem in the bundle** ([#1377](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1377)). With `--target`, a sign-in method that lacks something or is refused, two methods at once, or a sign-in file that can't be read gave an error in the bundle and exit code 1. The command line now says that the sign-in didn't work, and what the Databricks CLI said, and exits with 3, as it does for a missing one.
