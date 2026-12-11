# Copy review Markdown

For the copied reviews (issue 1040): a job whose cron runs in `America/New_York` (an underscore in the time zone), a pipeline whose source file is missing, and two resource groups the bundle report has no heading for (`registered_models`, one resource, and `quality_monitors`, two).

`validated-bundle.json` is the structural preview. `validated-bundle.dev.json` is `-t dev` (`mode: development`), from CLI v1.31.0 run against a local stand-in for the workspace that answers as the made-up user `jane.doe@example.com`, so the CLI names the job `[dev jane_doe] Daily` and the pipeline `[dev jane_doe] Silver`. The CLI exits 1 for the missing source and still prints the whole bundle.
