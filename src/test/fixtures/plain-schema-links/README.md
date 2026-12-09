# plain-schema-links (#961)

A pipeline and volumes that name a bundle schema in plain text, some with `${var.catalog}`.

`validated-bundle.json` is the structural preview from Databricks CLI v1.30.0. With a real target (`bundle validate -t dev`, two runs, 2026-12-09) the CLI rewrote `pipelines.p.schema`, `pipelines.legacy.target` and `volumes.raw.schema_name` into `${resources.schemas.<key>.name}`, and left `pipelines.outside`, `pipelines.other_case` and `volumes.other_catalog` as written.
