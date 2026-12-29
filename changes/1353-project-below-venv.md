Fixed

- **A project below a folder named `venv` or `node_modules` has all its bundles** ([#1353](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1353)). Installed folders are skipped while looking for bundles, but the folders above the project counted too: with the project in `~/venv/shop`, `check` left out the bundles below the top one without a word. Now only names inside the folder you open or check count.
