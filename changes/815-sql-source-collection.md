Changed

- Collect SQL parameter source facts (`:name` markers, `{{name}}` text parameters, and scan failures) in `src/bundle/analysis/collectSqlSources.ts` ahead of graph enrichment, and reuse pre-collected SQL facts in `enrichGraphWithFileContent` without re-reading files ([#815](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/815), [#817](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/817)).
