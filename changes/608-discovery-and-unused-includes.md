Fixed

- **Explicit bundle paths under ignored folders and unused-include detection** ([#608](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/608)): the CLI now checks a manifest file or bundle root folder passed explicitly even when a parent folder is in the skipped-folder list (while directory walks and watchers still skip them); `resource_not_included` only treats commented-out `include` list items as intentionally excluded rather than unrelated `description:`, `name:`, or prose text, and also inspects `targets.<name>.resources` at its indented `resources:` line.
