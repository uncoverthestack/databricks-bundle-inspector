Fixed

- **A broken Jupyter notebook is listed once** ([#1330](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1330)). One with a merge conflict in it was reported as "may not be a notebook" and again as a source file that couldn't be checked. Only the first is shown now. A `.ipynb` file that can't be opened is reported as that, not as an invalid notebook.
