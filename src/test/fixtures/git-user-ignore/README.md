# Files skipped by the global git ignore file (issue 747)

The Databricks CLI skips files matched by the global git ignore file (`core.excludesfile`, or `$XDG_CONFIG_HOME/git/ignore`, usually `~/.config/git/ignore`), even outside a git repository, and by `.git/info/exclude` inside one. `sync.include` brings them back.

Checked on 2026-11-29, Databricks CLI v1.28.0, with `databricks bundle sync --dry-run`, two runs each and a control run with neither file. `bundle deploy` uploads with the same file list (`GetSyncOptions`).

`gitUserIgnoreFiles.test.ts` writes a global ignore file with `global_skip.py`, `global_back.py` and `dlt/` into a scratch home folder, then reads `validated-bundle.json`:

| Reference | Case | Reported |
|---|---|---|
| task `global_skip` | in the global file | yes |
| task `global_back` | in the global file, and in `sync.include` | no |
| task `keep` | in no ignore file | no |
| pipeline glob `./src/dlt/**` | its folder is in the global file | yes |

`.git/info/exclude` can't be committed, so its cases are in the same test file with scratch folders.

Recorded with `npm run fixtures:update:validated-bundle -- --fixture src/test/fixtures/git-user-ignore`.
