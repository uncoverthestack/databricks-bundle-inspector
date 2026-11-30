Fixed

- **A usage event sent twice is stored once** ([#755](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/755)). When VS Code reopened two windows, both sent the events waiting on your machine, and a reply that came after the 5 second wait made the extension send them again a minute later. Each event now carries a random event ID, kept through every resend, so the second copy is dropped. Events saved by an older version get one from their content, so two windows agree on it. Nothing else about what is sent changes.
