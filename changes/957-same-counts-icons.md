Fixed

- **The sidebar and the status bar agree on notes and errors** ([#957](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/957)). A bundle whose only findings are notes showed `none found` in the sidebar while the status bar said `1 note`: the sidebar's Problems row now says how many notes there are, and clicking it opens them. The status bar shows the error icon when at least one problem is an error, as VS Code's own counter does, and the warning icon when there are only warnings.
