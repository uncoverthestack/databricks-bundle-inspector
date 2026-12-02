Changed

- **The schema renamed warning now says what the code reads** ([#758](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/758)). It used to say the schema "is renamed", which sounded like the name in the code changes. The code keeps reading the written name; only the schema the bundle creates gets the target's prefix. The warning now puts the two side by side, and the fix applies only if you meant the bundle's schema.
