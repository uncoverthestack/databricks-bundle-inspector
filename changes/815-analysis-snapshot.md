Changed

- Establish shared finding, file-fact and analysis snapshot contracts outside the graph builder, and evaluate SQL parameter checks through that boundary ([#815](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/815)). Existing inspection entry points and finding output remain compatible. Other rule families still use the legacy graph during the incremental migration.
