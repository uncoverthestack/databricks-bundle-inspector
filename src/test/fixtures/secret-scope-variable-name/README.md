# secret-scope-variable-name (#959)

Four bundles whose secret scope `app` is named `${var.scope_name}`; `src/nb.py` reads one scope.

| Folder | `scope_name` | Code reads |
| --- | --- | --- |
| app | default `app` | `"app"` |
| real | default `real-scope` | `"real-scope"` |
| realkey | default `real-scope` | `"app"` (the key) |
| unset | no default | `"app"` |

`validated-bundle.json` in each is the structural preview from Databricks CLI v1.30.0, which keeps `name` as written.
