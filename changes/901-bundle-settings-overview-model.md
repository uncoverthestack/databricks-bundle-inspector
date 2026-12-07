Added

- **Bundle-level settings in the overview model, Full review reports, and CLI JSON output** ([#901](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/901)). CLI `--format json` output (`bundles[].settings`) and Full bundle review reports now include top-level bundle settings (`presets`, `run_as`, `permissions`, `artifacts`, `python`, and `bundle.cluster_id`) alongside `BundleOverview.bundle`.
