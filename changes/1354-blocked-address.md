Fixed

- **`check --target` says what to do when a target can't be checked** ([#1354](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1354)). An expired sign-in now prints the command to sign in again, and a missing one also what to set in CI. A workspace that blocks the machine's IP address exits with 3, as a setup problem: it was shown as a mistake in the bundle.
