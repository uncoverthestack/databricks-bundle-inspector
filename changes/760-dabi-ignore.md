Added

- **Hide a warning you accept with `# dabi-ignore`** ([#760](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/760)). Put it on the warning's line or alone on the line above, in the bundle's YAML, Python, SQL (`-- dabi-ignore`) or a notebook, or let the light bulb write it: **Ignore warnings on this line**. The graph, the sidebar and the command-line tool still say how many are ignored, and `--show-ignored` lists them. A comment that no longer hides anything gets a warning. `# bundle-inspector-ignore` works too.
