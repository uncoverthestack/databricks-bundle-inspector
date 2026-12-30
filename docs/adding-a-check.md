# Adding a check

[Back to the list of checks](checks.md)

The inspector is worth using only if its findings are right. Each check rests on what Databricks really does, so a new check, or a new case of an existing one, ships only once it meets the bar below.

## What to work on first

Rank new checks and changes by one question: **does it stop a wasted job run?**

The Databricks CLI never reads notebook or SQL code, and `bundle validate` and `bundle deploy` pass many mistakes that only fail once the job runs. Each of those costs a deploy and a job run to find, often hours later. The inspector is the only thing that catches them before then.

| Stops | Meaning | Priority |
|---|---|---|
| `run` | validate and deploy pass, the run fails | First |
| `silent` | it deploys and runs, but does something other than what is written | First |
| `deploy` | validate passes, deploy fails | Lower: deploy already says so, just later |
| `validate` | the CLI's own validate stops, with a real target | Lower: shown before a target is picked |
| `advice`, `coverage`, `cli` | nothing fails | Lowest, apart from security (for example a runtime past end of support) |

## Keep it bounded

The inspector is not a Python linter or parser. It answers questions about the bundle, and reads code only for what a bundle question needs, such as which file a notebook imports.

Before you add or widen a check, ask: **can the answer come from a closed set, or from a plain yes or no?**

| | Example | What to do |
|---|---|---|
| Bounded | Is this file deployed? Is this task key in the job? Is this value one Databricks accepts? | Check it |
| No end in sight | Where else could this module come from? What does this code do? | Leave it out, or say what is known in a note |

Two signs that a check has no end: it keeps a list that must grow to stay right, and each fix adds another special case. Stop there and go back to the bounded question. Imports of local files are the example ([#1435](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1435)). "Is the file deployed?" is bounded. "Can the run get the module another way?" took lists of packages, cluster settings and harmless code, and was still wrong three times. Now the note gives the first answer and leaves the second to the reader.

When a check does need a list, a missing entry must lead to silence or a note, never to a wrong warning.

**Don't follow Python to a value.** A check reads what is written out, such as `spark.conf.get("region")`. When the name is in a variable, or the answer depends on what a function does or who calls it, the check says nothing or gives a note ([#1446](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1446)). The Data flow page does follow a pipeline's code as far as it can, but it is a view and never gives a warning. A few older checks still follow a little, such as a widget value stored in a variable. Don't add to them.

## When a check misses or misfires

The inspector warns about common mistakes. It does not judge whether code is valid. Ask in order:

1. **Is it a false alarm?** Fix it, or narrow the rule.
2. **Is it something the docs already say we catch?** Fix it, if the fix is small.
3. **Is it a new way of writing it that we never claimed?** Record it as a known gap in the check's limits (and as `knownGap` in a stress test's cases), and act only when a real bundle needs it.

## When a check cannot finish

Keep incomplete work separate from an empty set of findings. The upload checks return an
`AnalysisResult` containing both their result and their limitations; `issues.ts` turns those
limitations into located `check_incomplete` notes for the editor, CLI and reports. A file
limit or unreadable folder must not establish that all files are uploaded or supported.

The SQL parameter rule family consumes an explicit context of file facts and effective
parameters. Keep recognition shared with the preview, and keep SQL interpretation in the
rule family. New consumers of effective values should use `effectiveParameters` rather
than deciding job-versus-task precedence again. This is an incremental boundary, not a
requirement to build a general rule registry. Shared analysis contracts and the SQL task/file snapshot live in `src/bundle/analysis/`; the dependency test rejects graph, extension and webview imports even through type-only dependencies. See [analysis boundaries](analysis-boundaries.md) for the remaining migration.

## The bar

All four are needed before a check ships. A unit test (`checkList.test.ts`, "the bar every check meets") fails for any code that misses 1, 3 or 4.

1. **Its failing step is confirmed live.** Add a probe in `src/test/liveRules/probes/<code>/`: a `broken` bundle with the mistake and a `working` one, as close as possible, that deploys and runs. Run it at least twice on a test workspace with the newest Databricks CLI (`npm run live-rules -- --profile <profile> --probe <code>`, see the [probes README](../src/test/liveRules/README.md)). Only then write the steps in `rule.json`: the step the broken bundle fails at must be the one the check list names. Say what the mistake is and what happens in `mistake` and `happens`, then run `npm run tested-rules:update`, which adds it to [the tested rules](tested-rules.md). From then on, `liveTestedBundles.integration.test.ts` runs the inspector on both, with and without a target: an error on the working bundle fails it, and so does a broken bundle without the finding, unless it is listed there with the reason. Checks where nothing fails (`advice`, `coverage`, `cli`) need no probe.
2. **No new false alarms on real bundles.** The **Findings on real bundles** pull request check runs the inspector before and after the change on about 870 real bundles. Read every finding it adds. Add the `corpus-change-expected` label only once each new finding is a real problem; a single false alarm means the check is changed first.
3. **A near miss that must stay quiet.** A case as close to the mistake as you can make it that is right: `outcome: "true"` beside `"True"`, 5,000 characters beside 5,001, a table the pipeline does create. It stops a check from growing to catch correct bundles. The working bundle of a probe is one. A check without a probe has a pair in `src/test/nearMisses.ts`, the mistake and the near miss, which `nearMisses.integration.test.ts` runs with the real Databricks CLI. More cases go in unit tests titled `near miss (<code>): ...`.
4. **An entry in the check list.** The code in `src/bundle/checkList.ts` with its family and the step it stops, and a section in [docs/checks.md](checks.md) saying what fails and how it was confirmed (CLI version and date).

**The fix says what to do first, then why.** The editor shows a finding's `fixHint` after "Fix:" and the Problems panel cuts a long line at its edge, so "Remove all but one of them. Deploy fails with ..." helps where "Deploy fails with ... Remove all but one of them." doesn't. `fixHints.test.ts` reads every fix text from the source and fails for one that doesn't open with an action or is over 300 characters. The longer story goes in [docs/checks.md](checks.md).

Unit tests read a fixture's recorded CLI output (`validated-bundle.json`, made with `npm run fixtures:update:validated-bundle -- --fixture <folder>`) rather than a config built by hand: the CLI reshapes YAML before the inspector sees it, and a hand-built config can take a shape it never produces. `handBuiltConfigs.test.ts` counts the hand-built configs left and fails if the number goes up.

A new case of an existing check (another field, another kind of file) meets the same bar for that case: a probe variant or a note of how it was confirmed live, the corpus check, and a near-miss case.
