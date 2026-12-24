# Alert steps that name a file, and those that don't (#1175)

`validated-bundle.json` is the structural preview, which prints each path as written. `validated-bundle.dev.json` is `-t dev`, where the CLI prints the uploaded files' workspace paths. Both are from CLI v1.33.0. The dev one was recorded without the `missing` step, which `bundle validate` with a target stops on. It is trimmed, with the user replaced by `me`.
