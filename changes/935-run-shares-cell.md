Added

- **An error when anything sits below `%run` in the same cell** ([#935](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/935)). The bundle deploys, and the run may fail with "Failed to parse %run command", even for a comment or a second `%run`. When code or a comment is above the `%run` instead, the cell runs but widgets created by that notebook are lost, so reading one in a later cell now gets a warning. In a Jupyter notebook the `%run` doesn't happen at all there, and the same warning says so for its widgets.
