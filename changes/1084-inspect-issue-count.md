Fixed

- **Usage data counts only errors and warnings when a bundle is checked** ([#1084](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1084)). The count sent with each check also included notes and what the inspector couldn't check, unlike the count sent at start. Both now count what the Problems panel shows. Nothing new is sent.
