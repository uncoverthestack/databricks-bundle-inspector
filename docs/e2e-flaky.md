# Known flaky E2E tests

Read this when the E2E workflow is red. A failure listed here, with the same message, is
a known flake: rerun the failed jobs. Any other failure is real until shown otherwise.

To see what failed: `gh run view <run id> --log-failed | grep -A4 "failing"`.

## Flaky tests

| Suite | Test | Where | Message | Status |
| --- | --- | --- | --- | --- |
| graph colours follow the VS Code theme | `<theme>: switched with the graph open` | macOS | `text below WCAG AA`, one theme's text on the previous theme's box colour | Fixed (#665), 26 Nov 2026. Remove this row if it has not failed by 10 Dec. |
| linked issue codes survive repeated checks and quick fixes | applies and clears the include quick fix over five rounds with CRLF | macOS, Linux | `round 1: linked diagnostic should still offer include_matches_nothing` | Fixed ([#1024](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1024)), 24 Dec 2026: VS Code drops an answer when any extension adds a fix provider while it is asking, as its own do when a session starts; the test now asks again. Waiting for no check pending (#666) had not been enough. Seen 6, 25 (twice) and 26 Nov (twice), and 10 Dec. Remove this row if it has not failed by 14 Jan 2027. |
| include mistakes | reads a backslash in an include entry as the CLI does on this platform | Windows | `ENOTEMPTY, Directory not empty` | Fixed by #662 (26 Nov). Remove this row if it has not failed by 10 Dec. |
| resource file entry points across bundles and edits | removes and restores the entry point when include changes | Windows | `The expression evaluated to a falsy value`, on `resource_not_included` | Fixed (#1113), 22 Dec 2026: it looked for the warning while the check its save started was still running; it now waits for no check pending. Remove this row if it has not failed by 5 Jan. |
| picking a target in the graph | a missing sign-in offers the terminal, which gets the command typed and not run | macOS | `signsInAs` missing from the banner | Fixed ([#1225](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1225)), 24 Dec 2026: the test read the banner while a newer look at the sign-in profiles was still running; it now waits for the last one. Remove this row if it has not failed by 7 Jan 2027. |
| resource file entry points across bundles and edits | switches between bundles fifteen times and chooses the job under the cursor | Windows | `resource_alpha` instead of `resource_sales` | Fixed ([#1228](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1228)), 24 Dec 2026: a real bug and a test that started before the bundles were checked. Seen three times on 24 Dec. Remove this row if it has not failed by 7 Jan 2027. |
| bundle changes | a tag is picked as a branch is, shows what is ahead on it, and checked out itself trades places | Linux | `Timed out waiting for "Tag release-xxx… was not found."`, and the 7 tests after it fail too | Open ([#1429](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1429)), seen once, 30 Dec 2026. |
| bundle changes | the branch you are on opens VS Code's own list, and after a switch to the picked branch the two trade places | Windows | `Timed out waiting for compared with where your branch left trunk`, with the tab still saying `Comparing with…`, and the 6 tests after it fail too | Open ([#1439](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1439)), seen once, 30 Dec 2026: the machine was slow, and the test waits 20 seconds. |

## Red runs where no test failed

- **"Every group passed" is red, and a group shows as cancelled.** The merge queue
  cancelled the run, usually because an entry ahead of it failed or was removed. Nothing
  failed; the pull request goes back into the queue.
- **Checkout fails with `couldn't find remote ref refs/heads/gh-readonly-queue/...`.** The
  queue removed the entry while the run was starting. Nothing failed.

## Keeping this list

Add a row when a test fails in the merge queue on a pull request that could not have
caused it, and the same commit passes on a rerun. Open an issue for it and link it here.
Remove a row two weeks after its fix if it has not failed again.
