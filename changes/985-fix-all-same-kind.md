Added

- **Fix the same mistake in every task at once** ([#985](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/985)). When a bundle has two or more findings of the same kind that each have a quick fix, the Quick Fix menu (the light bulb) also offers **Fix all N in this bundle**. It makes the same changes the single fixes would, and leaves out any line that changed since the check.
