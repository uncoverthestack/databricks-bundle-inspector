Changed

- **A clean result says what was checked** ([#981](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/981)). When a check finds nothing, the sidebar's Problems row now reads `none found · 21 tasks, 19 files`, and with several bundles the status bar adds the tasks checked across them (`2 bundles: no problems · 34 tasks`), as it already did with one bundle. That the result comes from the structural preview is still in the row's tooltip.
