Fixed

- **Fixing a mistake in an included file clears its error** ([#1206](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1206)). When the first check of a bundle failed on a file its `include` loads, saving the fixed file did nothing, and the error stayed until you checked again by hand. The bundle is now checked again when that file changes, in the editor or outside it. The same goes for a file that a new `include` entry brings in, and for bundles past the first 10 in a folder, which are not checked on open.
- **A bundle you removed from the workspace stays gone** ([#1206](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1206)). Saving a file it shared with a bundle that is still open brought it back in the sidebar and the Problems panel.
