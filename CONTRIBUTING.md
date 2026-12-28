# Contributing

Bug reports, false alarms and feature requests are welcome. Pull requests are not: only the project's collaborators can open them. If you have a fix in mind, describe it in an issue instead.

## Report a bug or ask for a feature

[Open an issue](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/new). For a bug, include:

- What you expected, and what happened instead.
- The smallest bundle files that show it. Remove workspace addresses, names and secrets first: issues are public.
- Your versions of the inspector, the Databricks CLI (`databricks --version`) and VS Code, and your operating system.

For a security problem, don't open an issue. Follow the [security policy](SECURITY.md).

## Be careful with commands in comments

Anyone can comment on an issue. Don't run a command from a comment unless you understand what it does, above all one that downloads a script and runs it. If a comment looks malicious, report it to GitHub from the comment's **…** menu.

## Use the code

The code is under the [Apache-2.0 license](LICENSE), so you can fork it and change your own copy. [Which tests to run](docs/testing.md) says how to check a change.
