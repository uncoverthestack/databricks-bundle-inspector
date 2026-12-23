Fixed

- **A slow Databricks CLI is no longer reported as "not found"** ([#1075](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1075)). The inspector now waits up to 15 seconds for the CLI to start, up from 5. If it needs longer, the message says the CLI is slow to start and offers **Try Again**, instead of asking you to install it. A CLI that already worked is still used when it is slow once. `dabi check` says the same on the command line.
