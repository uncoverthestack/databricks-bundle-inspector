Added

- **Parameters that differ from a widget only in letter case** ([#769](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/769)). A task or job parameter `catalog` doesn't set the widget `CATALOG`: widget names are case sensitive, so the job runs with the widget's default and nothing fails. The new warning `parameter_name_case` names the widget. Before, it was a note saying the parameter may not be used.
