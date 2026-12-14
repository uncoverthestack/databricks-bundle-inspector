Added

- **The preview flags an if/else condition with a wrong or missing op, or no left or right** ([#916](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/916)). The Databricks CLI only warns about these on a real target, so before you signed in they went unseen. An op other than the six Databricks accepts fails deploy. A missing side deploys, then compares against an empty value.
