Fixed

- **A sign-in that is set up wrongly is no longer listed as a problem in the bundle** ([#1377](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1377)). With `--target`, a sign-in method that lacks something, two methods at once, or a sign-in file that can't be read gave an error in the bundle and exit code 1. The command line now says what is wrong with the sign-in and exits with 3, as it does for a missing one.
