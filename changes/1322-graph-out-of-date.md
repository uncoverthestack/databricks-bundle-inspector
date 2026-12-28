Fixed

- **The graph says when it is out of date** ([#1322](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1322)). After a save that breaks the YAML, or once `databricks.yml` is gone, an open graph went on showing the bundle as it was before, without a word. A note above it now says so and why, and so does a copied review. It goes away with the next check that works.
