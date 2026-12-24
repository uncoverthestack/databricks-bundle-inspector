# Paths written in a subfolder, with a target picked (#1184)

A dashboard, an alert, an app and an alert step in `resources/all.yml`, each naming a file or folder in `src/` that exists.

`validated-bundle.json` is the structural preview, which prints each path as written. `validated-bundle.dev.json` is `-t dev`: the same CLI counts `file_path` from the bundle folder. Both are from CLI v1.33.0. The dev one is trimmed, with the user replaced by `me`.
