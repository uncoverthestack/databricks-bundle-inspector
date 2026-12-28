Fixed

- **A folder with more than 200 bundles no longer hides some of them** ([#1343](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1343)). The sidebar stopped at the first 200 bundles it came across, a different set each time, and didn't say so. It now starts with the 200 closest to the top of the folder, a line above the list says how many are shown (`Showing 200 of 3,190 bundles.`), and **Show 200 more** at the end lists the next ones without checking them.
