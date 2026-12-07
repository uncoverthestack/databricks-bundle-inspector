Fixed

- **A job opened from a resource file no longer opens the same job in the next bundle** ([#894](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/894)). If you opened a job from a YAML file that `include` loads, then opened another bundle with a job of the same key, the panel opened on that job instead of the overview. Going back to the first bundle from its bundle file also opens its overview now, not the job asked for earlier.
