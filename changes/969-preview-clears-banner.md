Fixed

- **Picking the structural preview clears a banner left by a failed target check** ([#969](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/969)). When a target needed a sign-in or could not be checked, the graph showed the preview and the dropdown read "structural preview", so picking the preview again did nothing and the banner stayed. While a target is waiting, the dropdown now has a greyed first entry naming it, such as "ambiguous · needs sign-in", and "structural preview" is a real choice that clears the banner.
