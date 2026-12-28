# Misspelled variables outside tasks (issue 229)

Each `typo_*` and misspelled name is one mistake in a setting outside a job's tasks. `validated-bundle.json` is the structural preview of Databricks CLI v1.33.0.

| Reference | What the inspector does |
| --- | --- |
| `viewr`, `mail`, `cluster.node_type`, `clustr.node_type_id`, `${var}` | Listed at its line |
| `regon` | Listed with its task, as before |
| `ownr` | Listed for `dev` and `staging`: `prod` replaces the setting |
| `regins` | Listed once, for the two targets that set it: the bundle declares `regions` |
| `typo_in_prod_tag` | Listed for `prod`, where only that target writes it |
| `typo_in_prod` | Listed at the setting that uses `owner`, for `prod` |
| `only_here` | Listed at the setting that uses `passes_it_on`, not again at its default |
| `typo_in_default` | Listed at the default, as nothing uses the variable |
| `typo_in_anchor` | Listed once, for the two targets that use the alias |
| `regions[3]` | Listed: past the end of the list. The CLI passes and leaves the text as written |
| `no_default`, `kept_as_text`, `key_is_text`, `typo_in_profile` | Quiet: no value given yet, escaped, a key, and a sign-in setting with its own finding |

`settingVariablesCli.integration.test.ts` compares 30 smaller bundles with what `bundle validate -t` does.
