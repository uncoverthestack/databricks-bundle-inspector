# include-double-star

Guards one fact the `include` checks rest on: in an `include` pattern, the Databricks CLI reads `**` as one folder level, the same as `*`. It expands patterns with Go's `filepath.Glob`, and a maintainer confirmed it stays that way in databricks/cli#4831.

`levels/**/*.yml` loads only `levels/one/loaded.job.yml`:

- `levels/top.job.yml`: no folder in between, so it isn't loaded.
- `levels/one/two/deep.job.yml`: two folders down, so it isn't loaded.

The CLI compatibility workflow runs this on Databricks CLI 0.299.2 and the latest, on every pull request and every Saturday. Same result on 0.299.2 and v1.33.0 (2026-12-23).

## If this fails

The CLI changed what an `include` pattern loads. Look for the change in its release notes, then:

| The CLI now... | Change here |
| --- | --- |
| Reads `**` as any depth | `src/bundle/goGlob.ts` follows it by CLI version, as older CLIs keep the one-level rule. Update `goGlob.test.ts` and the `include` section of `docs/checks.md` |
| Warns about a pattern that matches nothing | `include_matches_nothing` may repeat it: list the mistake once |
