Fixed

- **A bundle is listed once when its repository has Git worktrees inside it** ([#1332](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1332)). Each worktree in a folder such as `.worktrees/` or `.claude/worktrees/` is a whole copy of the repository, so every bundle and its problems were listed again for each of them, in the editor and by `check`. To check a worktree's copy, open its folder, give it to `check`, or save its `databricks.yml`. A bundle that only the worktree has is still listed.
