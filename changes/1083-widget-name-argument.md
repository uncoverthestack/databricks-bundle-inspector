### Fixed

- A parameter is no longer reported as unused when the notebook passes its name to a helper function in an imported module that reads the widget by that name, such as `get_widget("env")` with `def get_widget(name): return dbutils.widgets.get(name)` (#1083).
