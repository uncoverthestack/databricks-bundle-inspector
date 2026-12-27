# alert-empty-result

Alerts whose query may return nothing (#1250). Those named `ok_...` get no finding in the structural preview. What a deploy does with each value is in the live-tested bundles, `src/test/liveRules/probes/alert_empty_result_unknown`, and in `docs/checks.md`. This bundle is only read, never deployed.

`validated-bundle.json` is the structural preview. `validated-bundle.prod.json` is `-t prod` from CLI v1.33.0, trimmed, with the user left out and `not_known` set to `OK`. It lacks `ok_file_missing` and `ok_file_not_json`, whose files make `validate` stop when a target is picked.
