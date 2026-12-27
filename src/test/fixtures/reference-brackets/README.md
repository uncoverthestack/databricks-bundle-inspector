# reference-brackets (#1296)

Bundle values in brackets the Databricks CLI doesn't fill in, such as `{{var.region}}`, and text that looks like it and is right. What a job gets then was tested live: see `src/test/liveRules/probes/bundle_reference_not_filled_in`. `referenceBrackets.test.ts` reads this bundle, which is never deployed.
