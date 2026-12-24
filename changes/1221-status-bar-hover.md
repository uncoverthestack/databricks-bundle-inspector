Changed

- **With problems, the status bar keeps to problems and notes** ([#1221](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1221)). `Pick a target to check 17 more` made a long text longer, so it is now the last line when you point at the item (`17 not checked: pick a target`). With no problems it stays in the text. With several bundles, pointing at the item also says how many resources they have and how many are jobs, for example `1,240 resources, 310 of them jobs`. Before, that total was missing as soon as one bundle had a problem.
