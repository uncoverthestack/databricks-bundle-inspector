# Remaining audit leads (#871)

`validated-bundle.json` is the structural output of Databricks CLI v1.30.0, recorded from this fixture's `databricks.yml`. Notebook paths and environment dependency paths retain the shape the CLI emits. This is a regression fixture; do not deploy it as one job collection.

The small deployment bundles are in `src/test/liveRules/probes/`. Each confirmed paired variant was tested twice on 2026-12-06. DEFAULT supplied serverless runs; classic-ireland-test supplied deployment-only classic controls. No classic cluster was started. Temporary jobs, workspace folders and probe tables were removed.

| Lead | Observed behavior | Fix |
| --- | --- | --- |
| `%run` widgets | Caller-created widgets, task base parameters and explicit arguments reach the child. A child with no widget source fails. | Suppress inheritance false alarms, retain creation order and removal checks. |
| Condition task state/error references | Unknown task fails deploy; existing task references deploy and run. `result_state` returns lowercase `success`. | Located `unknown_task_reference` check for condition operands. |
| `ELSEIF :flag` | Missing binding fails run with `UNBOUND_SQL_PARAMETER`; a supplied parameter succeeds. | Recognize `ELSEIF` as an expression boundary. |
| `VERSION AS OF :v` | Missing binding fails with `UNBOUND_SQL_PARAMETER`; bound and literal controls succeed. The dedicated probe supplies an unrelated parameter to exercise the binding path. | Recognize this clause specifically; `of:field` remains JSON extraction. |
| `.gitignore src/*` plus `!src/nb.py` | Deploy succeeds but prunes the directory; the run cannot find its notebook. Narrow file-glob control succeeds. | Match the CLI parser and ancestor pruning. |
| `.gitignore config/local` | Also skips `jobs/config/local/nb.py`. A different folder name and a leading-slash pattern are near misses. | Match the CLI parser's unanchored middle slashes. |
| Ignored `-r ./requirements.txt` | Deploy succeeds; installation fails because the file was not uploaded. Uploaded empty requirements control succeeds. | Check this local requirements form for sync exclusion. Other pip flags and transitive requirements are outside this fix. |
| Environment plus classic cluster | Runtime 15.4 plus an environment fails deploy. Without the environment, classic deployment succeeds; serverless environment runs succeed. | Warn only on explicitly configured classic runtimes below 19. Existing/unknown/newer compute stays quiet because classic Environments mode can support environments. |
| Multiple trigger types | Both deploy and manual runs succeed. `jobs get` shows periodic kept and file_arrival dropped. | Warn about the silent drop; live runner asserts deployed settings. |
| Hyphenated task reference | Bare task key fails deploy; backticked task key resolves its value. A quoted reference with a missing value key fails run. | Condition quoting check and quoted task-value recognition. |

Initial discovery failures are not used as evidence for a different failure: a nonexistent existing cluster masked the environment check, DEFAULT rejected both classic configurations at its workspace gate, and time-travel table setup initially timed out or encountered an already-created table after a retry. The revised setup uses `CREATE TABLE IF NOT EXISTS`; its results are kept separate. With no widgets at all the missing time-travel marker also exposed a serverless parser error or timeout. Those outcomes were not counted; the confirmed probe supplies an unrelated parameter and records the actual unbound-marker error twice. The first uppercase `SUCCESS` condition control took the false branch and was repeated with lowercase `success`.

`scripts/probe-audit-leads.mjs --out <scratch-folder>` generates discovery bundles with **unknown** outcomes. It does not deploy them or assert that every failure confirms a bug. The permanent probes record the confirmed outcomes and failure text. `npm run live-rules -- --record <ignored-directory> ...` saves full errors, job readback and task outputs locally; those raw records contain workspace paths and identities and are not committed.
