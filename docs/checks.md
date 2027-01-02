# What the inspector checks

[Back to the README](../README.md)

These are the problems the inspector reports. Each one is listed in the Problems panel at the file and line it comes from, and in the graph's issues list. The line under it, starting with **Fix:**, says what to change. Each has a code, shown next to it in the Problems panel; click the code to open its section here. For Jupyter notebooks, a finding points to the source string in the `.ipynb` JSON file; code split across strings points to the string containing the call.

Severities: an **error** is likely to fail `bundle deploy` or the job run, a **warning** may fail or behave differently from what you expect, and a **note** is worth a look but often fine.

**Not checked.** Six codes say what the inspector couldn't look at, not that something is wrong: `path_not_checked`, `environments_not_checked`, `parameters_not_checked`, `check_incomplete`, `unknown_task_type` and `job_only_in_target`. They are in no count of problems or notes and not in the Problems panel. The graph lists them under **Not checked**, apart from Issues, each with what you can do: **Pick a target**, **Fix this line** when a widget read's own code can't be read, or **Nothing to do** when only a run shows it or the inspector doesn't support it yet. A task's details name what wasn't checked (**Parameters not checked**, **File not checked**), so a task the inspector did read never looks skipped. The sidebar and the status bar say `Pick a target to check 2 more` when a target would check them. Copied reviews and the command-line tool list them as before.

Most findings are worded as "may": the inspector reads your local files, while the Databricks CLI and the workspace decide at deploy and run time.

Suggestions for parameter, widget, task and environment names ignore letter case, `_` and `-`, and allow one missing, extra, wrong or adjacent swapped letter. Names shorter than three characters after removing separators, digit-only differences (`step_1` / `step_2`), and whole words added or removed (`catalog` / `target_catalog`) get no suggestion. If more than one name qualifies, none is suggested. File, folder, table and column suggestions use their existing matching rules.

**Codes never change.** Once a code has shipped, it is not renamed or removed, so you can rely on it in notes, searches or scripts.

How a new check is confirmed before it ships: [Adding a check](adding-a-check.md). What Databricks did with each mistake on a real workspace: [the tested rules](tested-rules.md).

- [Files and paths](#files-and-paths): `missing_file`, `notebook_missing_extension`, `missing_pipeline_source`, `unsupported_pipeline_file`, `missing_library`, `not_a_notebook`, `file_is_a_notebook`, `notebook_byte_order_mark`, `path_is_a_folder`, `excluded_from_sync`, `path_not_checked`, `same_workspace_path`, `file_scan_failed`, `check_incomplete`
- [`include`](#include): `include_matches_nothing`, `resource_not_included`
- [Jobs](#jobs): `unknown_task_dependency`, `task_dependency_loop`, `duplicate_task_key`, `task_key_case_mismatch`, `duplicate_job_parameter`, `environment_version_missing`, `unknown_environment_key`, `unknown_environment_variables_key`, `duplicate_environment_key`, `environments_not_checked`, `project_environment_version_missing`, `project_environment_version_unsupported`, `project_environment_conflict`, `multiple_job_triggers`, `multiple_trigger_types`, `triggers_with_legacy_trigger`, `continuous_trigger_combined`, `too_many_triggers`, `trigger_time_too_short`, `unknown_task_reference`, `task_reference_needs_quotes`, `reference_needs_backticks`, `invalid_date_arithmetic`, `date_arithmetic_passed_as_text`, `environment_on_legacy_compute`, `environment_on_run_job_task`, `multiple_task_types`, `serverless_task_libraries`, `cluster_setting_dropped`, `invalid_job_parameter_name`, `invalid_task_key`, `task_without_type`, `task_reference_not_upstream`, `input_outside_for_each`, `input_key_not_in_loop_items`, `condition_task_in_for_each`, `for_each_task_in_for_each`, `run_job_unknown_job`, `condition_operand_not_number`, `condition_default_not_number`, `condition_op_invalid`, `condition_operand_missing`, `outcome_without_condition`, `invalid_outcome`, `outcome_missing`, `depends_on_both_outcomes`, `for_each_inputs_not_array`, `for_each_inputs_too_long`, `for_each_run_job_concurrency`, `unknown_job_parameter`, `run_job_parameter_not_declared`, `run_job_parameter_singular`, `run_job_parameter_reference_with_dot`, `run_job_notebook_params_reference`, `run_job_notebook_params_rejected`, `run_job_reference_singular_plural`, `reference_singular_plural`, `job_parameter_reference_with_dot`, `job_parameter_in_default`, `dollar_job_parameter_reference`, `pipeline_selection_not_found`, `continuous_pipeline_in_job`, `job_only_in_target`, `alert_column_not_found`, `alert_file_in_job`
- [Compute](#compute): `runtime_end_of_support`
- [Code in notebooks and files](#code-in-notebooks-and-files): `widget_not_set`, `unused_parameter`, `parameters_not_checked`, `parameter_name_case`, `sql_parameter_not_set`, `sql_parameter_quoted`, `sql_parameter_as_name`, `schema_renamed_in_target`, `task_value_unknown_task`, `task_value_not_upstream`, `task_value_from_other_branch`, `task_value_from_condition_task`, `task_value_from_run_job_task`, `task_value_from_disabled_task`, `task_value_key_not_set`, `task_value_not_primitive`, `secret_scope_name_mismatch`, `run_target_not_found`, `run_shares_cell`, `warehouse_notebook_not_sql`, `pipeline_setting_not_set`
- [Bundle configuration](#bundle-configuration): `missing_bundle_name`, `empty_bundle_name_in_root_path`, `wheel_artifact_without_build`, `unresolved_variable`, `variable_reference_loop`, `resource_key_has_dot`, `internal_resource_set`, `resource_not_defined`, `variable_in_auth_field`, `variable_in_bundle_name`, `bundle_reference_not_filled_in`, `resource_reference_not_found`, `invalid_engine`, `terraform_engine_removed`, `terraform_setting_has_no_effect`, `script_no_content`, `variable_in_script_content`, `script_env_reference_not_resolved`, `invalid_app_name`, `invalid_schema_name`, `invalid_volume_name`, `pipeline_schema_and_target`, `serverless_pipeline_clusters`, `serverless_pipeline_edition`, `invalid_schedule`, `read_write_endpoint_exists`, `unknown_served_entity`, `unknown_app_resource`, `alert_empty_result_unknown`, `secret_value_not_variable`, `secret_variable_has_default`, `cli_diagnostic`, `unknown_or_deprecated_field`, `unknown_task_type`, `git_source_not_recommended`, `unused_ignore_comment`, `inspector_check_failed`

## Files and paths

### `missing_file`

A task points at a local notebook or file that doesn't exist, including the inner task of a `for_each` task. Also a dashboard's or alert's `file_path`, or an app's `source_code_path`, that doesn't exist, or an app's `source_code_path` that is a file, not a folder (#960): `bundle validate` with a target stops on these too, with "failed to read serialized dashboard from file_path", "failed to read .dbalert.json file" or "stat src/no_app: no such file or directory" (checked live, Databricks CLI v1.30.0). And an alert step's `alert_task.workspace_path` written as a file in the bundle, such as `./sales.dbalert.json` (#573): `bundle validate` stops with "file sales.dbalert.json not found" (checked live, Databricks CLI v1.33.0). And the file or folder in any other setting that takes a path in the bundle (#1524): `libraries.requirements`, `-r` and `-e` in an environment's `dependencies`, `project_environment`, `environment_variables` `files`, `sql_condition.file.path`, an `ai_runtime_task`'s `command_path`, a pipeline's `root_path`, an app's `thumbnail_path`, a Genie space's `file_path` and a ZeroOps agent's `custom_instructions_path`. `bundle validate` with a target stops on each ("file gone.txt not found"; Databricks CLI v1.34.0, the first three kinds also by deploying, 2027-01-01). Each path is counted from the YAML file it is written in, with a target picked too (#1184). Workspace paths aren't checked for these. A path from a variable is checked with the value each target gives it (see [`path_not_checked`](#path_not_checked)).

- **Severity:** error; warning for a path from `${workspace.file_path}`.
- **When it fails:** `bundle validate` with a target stops: "notebook missing.py not found" (checked by deploying, Databricks CLI v1.28.0). A path wrong only in letter case gets further on macOS and Windows: see **Letter case**.
- **Example:** `notebook_path: ../src/etl.py`, with no `src/etl.py`.
- **Letter case:** the workspace is case sensitive, so `./Notebooks/Main.py` is not found when the file is `notebooks/main.py`, on every OS. On macOS and Windows, which ignore case, `bundle validate` and deploy pass, and the job fails with "Unable to access the notebook" (checked by deploying, Databricks CLI v1.27.0). Names above the bundle folder aren't compared.
- **Fix:** create the file, or correct the path. Paths are relative to the YAML file they are written in.
- **Did you mean:** when exactly one file in the bundle has the same path apart from letter case, it is named first. Otherwise, when exactly one file in the bundle has that name and is the kind the field takes, the message names it, written from the YAML file's folder: `File not found: ../notebooks/train.py. Did you mean "../src/train.py"?`. A notebook field only suggests notebooks (with the Databricks header, or Jupyter files); a Python, SQL or other file field only suggests files that aren't notebooks; files left out of the upload aren't suggested. With two or more candidates, none is named, nor in a bundle of more than 20,000 files, where the search stops early. The quick fix quotes the new path when YAML needs it to, for example for `team #2/train.py`.
- **Quick fix:** yes, from the light bulb: **Change to "../src/train.py"**, and **Open "../src/train.py" to the side** to look at it first, without leaving the YAML. Only offered while the file still holds that value, so a path from a variable gets none.
- **With a target picked:** when one path is wrong, the Databricks CLI leaves every path counted from the bundle folder. They are matched to the paths as written, so only the wrong one is reported, also for a path or `task_key` that uses a variable. The CLI's own message about that path is left out, as this finding has its line (#1420).
- **A path from `${workspace.file_path}`** (#1465), such as `${workspace.file_path}/src/etl`: that is the folder deploy uploads to, so with a target picked the file is looked for in the bundle. `bundle validate` and deploy don't check such a path. When no file would be uploaded there, the warning says so: `No file in the bundle is uploaded to ${workspace.file_path}/src/etl, so the run may fail.` This also covers a dbt project's folder and a `-r` requirements file in a job's environment: both deploy, and the run fails (#1520; deployed and run twice, Databricks CLI v1.34.0, serverless, 2027-01-01). No finding for a file that the build may write, a path that leaves the folder with `..`, or a name that two files share, such as `etl.py` and `etl.sql`.
- **Limits:** a path whose variable has no value in the bundle's files isn't checked with no target picked. Folders, dbt projects and the settings of #1524 get no suggestion. Two wildcards aren't looked for, as deploy accepts one that matches nothing: a pipeline's `testing.sources` and a job run's `on_file_change`, which the Databricks CLI warns about itself.

### `notebook_missing_extension`

A notebook path is written without its extension, and a notebook exists once the extension is added. The Databricks CLI needs the extension for local notebooks.

- **Severity:** error.
- **When it fails:** `bundle validate` with a target stops: `notebook "nb" not found. Did you mean "nb.py"?` (checked by deploying, Databricks CLI v1.28.0).
- **Example:** `notebook_path: ../src/etl`, with `src/etl.py` on disk.
- **Fix:** add the extension (`.py`, `.r`, `.scala`, `.sql` or `.ipynb`).
- **Quick fix:** yes, from the light bulb: `../src/etl` becomes `../src/etl.py`. It is only offered while the file still holds that value, so a path from a variable gets none.
- **Letter case:** the file is found whatever the letter case, and the suggestion uses the case on disk, as the workspace is case sensitive: `./Notebooks/Main` for `notebooks/main.py` suggests `./notebooks/main.py`, on every OS.

### `missing_pipeline_source`

A Lakeflow Spark Declarative Pipeline (formerly Delta Live Tables, DLT) lists a notebook or file in `libraries` that doesn't exist, or a `folder/**` glob with no files in it. `bundle validate` with a target stops at a missing file ("file dlt/order.sql not found"). It says nothing about a glob: the bundle deploys, and the pipeline fails when it runs, with `LIBRARY_FILE_NOT_FOUND` (Databricks CLI v1.33.0, 2026-12-24).

- **Severity:** error; warning for a path from `${workspace.file_path}`, as for [`missing_file`](#missing_file) (#1465).
- **Example:** `libraries: [{ glob: { include: ../src/dlt/** } }]` with an empty `src/dlt`.
- **Fix:** add the source files, or correct the path or glob.
- **Did you mean and quick fix:** as for [`missing_file`](#missing_file), for a notebook or file path. Not for a glob.
- **A wildcard in `file.path` or `notebook.path`:** the CLI puts every file it matches in its place, so `./transformations/*.py` deploys and runs (Databricks CLI v1.34.0, 2027-01-01). Here `**` is one folder level, like `*`. Only a pattern that matches nothing is reported.
- **Globs Databricks refuses:** the only wildcard `glob.include` takes is a trailing `/**`. A single `*` (`../src/dlt/*`, `../src/dlt/*.sql`, `../src/dlt/**/*.sql`) fails deploy with "Single asterisk glob pattern is not supported", and `*` or `?` anywhere else with "Special characters *?\ are reserved". `bundle validate` passes them (checked by deploying, Databricks CLI v1.27.0). The finding says `Did you mean "../src/dlt/**"?` when the wildcard is only in the last part of the path, with a quick fix.

### `unsupported_pipeline_file`

A pipeline glob (`folder/**`) takes every file deploy uploads under its folder, hidden files included, and the pipeline update fails on some of them, even next to valid sources: `[UNSUPPORTED_LIBRARY_FILE_TYPE] The file at .../src/dlt/.gitkeep does not have .py or .sql suffix`. `bundle validate` and deploy pass.

- **Severity:** error.
- **Which files:** checked by deploying and running, Databricks CLI v1.27.0, each next to a valid `.sql` file. `.py` and `.sql` are sources, and `.md`, `.txt`, `.csv`, `.json` and `.ipynb` were skipped. Every other type tested failed: no extension (`.gitkeep`, `.DS_Store`, `.env`, `.gitignore`, `Makefile`), `.yml`, `.yaml`, `.toml`, `.cfg`, `.ini`, `.lock`, `.whl`, `.png`, `.html`, `.sh`, `.java`, `.r` and `.scala`, so any type not in the first two lists gets the finding. A file in a subfolder counts too.
- **Example:** `include: ../src/dlt/**` with a `.gitkeep` or a `.DS_Store` in `src/dlt`: `Add "src/dlt/.gitkeep" to sync.exclude: deployed under "../src/dlt/**", it may fail the pipeline, which only takes .py and .sql files.`
- **Fix:** add the file to `sync.exclude` or `.gitignore`, or move it out of the folder. A file left out of the upload gets no finding.

### `missing_library`

A task installs a local wheel or JAR that isn't there, or a job environment lists a local file in `dependencies` that isn't there. `bundle validate` passes; deploy fails with "file doesn't exist" (checked by deploying, Databricks CLI v1.27.0).

- **Severity:** error.
- **Example:** `libraries: [{ whl: ../dist/app-0.1-py3-none-any.whl }]` with no such file, or `dependencies: [./dist/app-0.1-py3-none-any.whl]` in `resources/job.yml`, which is read as `resources/dist/...`: `Did you mean "../dist/app-0.1-py3-none-any.whl"?`
- **Globs:** deploy expands a `whl` or `jar` glob such as `../dist/*.whl`, in a task's libraries and in environment dependencies, and requires at least one match ("no files match pattern"). The finding says "no file matches" when there are none. Every match must be a regular file: a directory, even beside a valid file, fails upload and is reported as "not a regular file". An `egg` glob isn't expanded by the CLI.
- **Built at deploy:** deploy builds artifacts before it checks these files, so no finding is shown for a file deploy may build: in an artifact's `files` folder, in `<path>/dist` for a `whl` artifact, in `dist` when there are no `artifacts` and a `setup.py` in the bundle root, or anywhere when an `experimental.scripts` build hook (`preinit`, `prebuild`, `postbuild`) or an artifact with a `build` and no `files` is set.
- **A `pyproject.toml` project:** with no `artifacts` and no `setup.py`, deploy builds no wheel, so a missing `.whl` is reported, and the fix says why: build it before deploy (for example `uv build --wheel`), or add an `artifacts` entry with `build: uv build --wheel`. An artifact of type `whl` without `build` runs `setup.py bdist_wheel` (checked in the Databricks CLI's source, v1.28.0).
- **With a target picked:** the library is looked for where deploy looks for it (#1464). When `sync.paths` reaches outside the bundle folder, such as `[".", "../common"]`, that is counted from the folder above that holds them all. A library that a complex variable holds, as in `libraries: ${var.libs}`, is counted from the file that sets the variable. Deploy finds the same files (checked by deploying, Databricks CLI v0.299.0 and v1.34.0, 2027-01-01, two runs each).
- **Fix:** build the library, or correct the path. Paths are relative to the YAML file they are written in.
- **A package with a space around it**, such as `" pandas==2.0"`, is a file to the Databricks CLI before v1.32.0, and gets the error only there (#1236; checked by deploying to a pretend workspace, v1.31.0, v1.32.0 and v1.33.0, 2026-12-24).
- **Also looked for** (#1524): a local library in a pipeline's environment `dependencies`, also under `testing`, in the `libraries` of a cluster the bundle makes, and an `ai_runtime_task`'s `code_source_path`. The first was checked by deploying (Databricks CLI v1.34.0, 2027-01-01, two runs); deploy reads the others the same way (the CLI's source, v1.34.0).
- **Not here:** a file after `-r` or `-e` gets [`missing_file`](#missing_file).

### `not_a_notebook`

A notebook task, or a pipeline `notebook` library, points at a file that the CLI won't treat as a notebook, following the CLI's rules for a `.py`, `.sql`, `.scala` or `.r` file, which depend on the CLI version:

- **Databricks CLI v1.24.0 and later:** the first line must contain `Databricks notebook source`, within the first 200 bytes of the file.
- **Before v1.24.0:** the first line must be exactly the header for the file type, such as `# Databricks notebook source` for `.py`. An invisible byte order mark at the start of the file, or other text on that line, makes it a plain file.

The inspector uses the rules of the CLI that validated the bundle, and the newer ones when it can't read the version. A `.ipynb` file must be a Jupyter notebook as the CLI reads it: `cells` a list, `metadata` an object, and `nbformat` a whole number, 4 or more.

- **Severity:** error.
- **When it fails:** `bundle validate` with a target stops: "expected a notebook ... but got a file" (checked by deploying, Databricks CLI v1.28.0).
- **Example:** `notebook_path: ../src/query.sql`, where the file has no `-- Databricks notebook source` line.
- **Fix:** add the header line (the warning says which one), or run the file from a task that takes a file, such as `spark_python_task` or `sql_task`.

### `file_is_a_notebook`

A task that takes a plain file (`spark_python_task`, `sql_task`), or a pipeline `file` library, points at a notebook. The CLI treats a file whose first line is the notebook header as a notebook. From Databricks CLI v1.24.0, a first line that only contains `Databricks notebook source` is enough, so a file with a byte order mark or other text on that line is a notebook too (see [`not_a_notebook`](#not_a_notebook)).

- **Severity:** error.
- **When it fails:** `bundle validate` with a target stops: "expected a file ... but got a notebook" (checked by deploying, Databricks CLI v1.28.0).
- **Example:** `python_file: ../src/job.py`, where the first line is `# Databricks notebook source`.
- **Fix:** remove the header line, or run it from a notebook task or a pipeline `notebook` library.

### `notebook_byte_order_mark`

A notebook task, or a pipeline `notebook` library, points at a `.py` or `.sql` notebook that starts with an invisible byte order mark. Some editors add one when saving. From Databricks CLI v1.24.0 the file is still a notebook (see [`not_a_notebook`](#not_a_notebook)), so `bundle validate` and `bundle deploy` pass, and then the first cell fails when the job or pipeline runs.

- **Severity:** error.
- **Example:** a job runs `./etl.py`, saved with a byte order mark before `# Databricks notebook source`. The task fails with `SyntaxError: invalid non-printable character U+FEFF`; a SQL notebook fails with `PARSE_SYNTAX_ERROR`. Checked by job runs and pipeline updates on Databricks CLI v1.28.0 on 2026-11-25, two runs each, with a control without the mark.
- **Fix:** save the file as UTF-8 without BOM.
- **Limits:** a plain Python file with a byte order mark runs fine, so files run by `spark_python_task` get nothing. R and Scala notebooks, notebooks reached through a pipeline `glob`, `%run` targets and jobs with a `git_source` were not tested and get nothing. With CLIs before v1.24.0 the file is no notebook at all, which `not_a_notebook` reports.

### `path_is_a_folder`

A task path that takes a notebook or a file, or a pipeline `notebook` or `file` library, points at a folder. With a target, the CLI turns it down while reading the first line (Databricks CLI v1.27.0, `translate_paths.go`): `unable to determine if <path> is a notebook: ... is a directory`. The structural preview never gets that far, so `bundle validate` without a target passes.

- **Severity:** error.
- **Example:** `notebook_path: ./etl.py`, where `etl.py` is a folder.
- **Fix:** point it at a notebook or file inside the folder. A pipeline that should load a whole folder takes a `glob` library instead.

### `excluded_from_sync`

A task or pipeline points at a file that `bundle deploy` won't upload: it matches a `.gitignore` rule, a `sync.exclude` pattern, or sits in `.databricks` or `.git`, which are never synced. A `%run` or `dbutils.notebook.run` target gets it too.

Two ignore files that aren't committed count too: the global git ignore file (`core.excludesfile` in git config, or else `~/.config/git/ignore`), even when the bundle isn't in a git repository, and `.git/info/exclude` inside one. Checked with `bundle sync --dry-run` (Databricks CLI v1.28.0). They are on one computer only, so the warning says so: a deploy from another computer, or from CI, may upload the file.

The CLI's ignore parser differs from Git: `config/local` also matches a nested `jobs/config/local`, and `src/*` can prune `src/` before `!src/nb.py` is considered. These are checked with the CLI's pattern semantics. `sync.include` and `sync.exclude` are read the CLI's way too (#1369): `tests/*` also matches `src/tests/nb.py`, a leading slash doesn't tie a pattern to the bundle root, and letter case counts. Each file is matched on its own there, so `!/src` after `/*` does bring `src/nb.py` back. Checked with `bundle sync --dry-run` (Databricks CLI v0.299.0, v1.17.0 and v1.34.0), and by deploying and running twice (v1.34.0, serverless, 2026-12-30): with `tests/*` the task on `src/tests/nb.py` fails with "Unable to access the notebook", and with `/*` and `!/src` the task on `src/nb.py` runs. A local environment dependency `-r ./requirements.txt` gets this warning when its existing file is ignored: deploy succeeds, then environment installation fails because the requirements file was not uploaded. Confirmed with paired serverless runs on CLI v1.30.0, 2026-12-06, two per case, plus 15 local CLI dry-run comparisons. The check also follows the rewritten requirements path after a target is selected, using the same anchored upload root as notebook and file paths. Other pip flag forms and transitive requirements are not covered by this dependency check.

A symbolic link isn't uploaded either, whether it is the file or a folder above it: the Databricks CLI skips links, and `sync.include` doesn't bring them back. Checked by deploying a bundle (Databricks CLI v1.24.0): a task on a linked notebook, and a `%run` of one, deploy and then fail when the job runs, with "Unable to access the notebook" and "Notebook not found". A link above the bundle folder, or the bundle folder itself, is fine.

A file outside every `sync.paths` folder gets it too, when `sync.paths` names folders inside the bundle (such as `[src]`) and no `sync.include` pattern brings the file back. Deploy uploads only those folders and `sync.include`. A folder whose name YAML reads as a number or as `true` counts, as in `[src, 2024]` (Databricks CLI v1.34.0). Checked by deploying and running twice (Databricks CLI v1.30.0, serverless, 2026-12-06): `bundle validate` and `bundle deploy` pass, and the task on a notebook outside `sync.paths` fails with "Unable to access the notebook". A notebook inside `sync.paths`, and one outside it but matched by `sync.include`, ran. A second probe (same CLI, serverless, two runs, a control inside `sync.paths` for each) failed every case outside it: a `spark_python_task` file ("Cannot read the python file"), a `%run` notebook ("Notebook not found"), a `-r` requirements file ("Library installation failed") and a pipeline folder (`LIBRARY_FILE_NOT_FOUND`). A single file listed in `sync.paths` is uploaded, and the file next to it isn't. Seven `sync.include` patterns (`kept_a`, `kept_b/*.py`, `**/inc_c.py`, `kept_d/`, `kept_e/**`, `/kept_f/x.py`, `kept_g/*` with a file one folder down) were uploaded, as the inspector predicts. The warning suggests a `sync.include` pattern written from the bundle root, as `sync.include` reads it: `../helpers/helper_out` in `src/runner.py` becomes `helpers/helper_out.py` (checked with `bundle sync --dry-run`). The fix names where `sync.paths` is written. `sync.paths` is read from the YAML files, as written, not from `bundle validate`'s output, which writes the paths from a different folder when one of them is outside the bundle.

An empty list, `sync.paths: []`, deploys none of the bundle's files, except those `sync.include` names (#1405). Every file a task or pipeline uses then gets this warning, and it says to remove the empty list. Checked by deploying and running twice (Databricks CLI v1.34.0, serverless, 2026-12-30): `validate` and `deploy` pass, and the task fails with "Unable to access the notebook". `paths: [src]`, a blank `paths:`, and `paths: []` with the notebook in `sync.include` ran. The upload lists of 26 versions, v0.299.0 to v1.34.0, are empty for `[]` too. For a blank `paths:`, versions before v1.16.0 upload nothing either, which isn't reported.

A pipeline glob (`folder/**`) gets it too when every file in its folder is left out. Nothing is uploaded, so the folder isn't in the workspace, and the pipeline update fails with `LIBRARY_FILE_NOT_FOUND` (checked by deploying and running, Databricks CLI v1.27.0). One file uploaded is enough for no warning, hidden files included: deploy uploads a `.gitignore` or `.gitkeep` in the folder too.

A local module that code imports gets it as well (#480): `from helpers import clean` with `helpers.py` next to the notebook and in `sync.exclude`. `bundle validate` and `bundle deploy` pass, and the run fails with "No module named 'helpers'" (checked by deploying and running, Databricks CLI v1.33.0, serverless and classic compute, two runs per case). As the run may still get the module another way, such as from an installed package, this is a note on the import, not a warning. It covers:

- a job's notebook or Python file, a pipeline's Python sources, and the local modules they import in turn
- a module's own file, a module inside a package (`from lib import dates`), and a package none of whose files is uploaded
- the folders Python looks in: the notebook's or file's own folder, and for a pipeline also its `root_path`

A module that several files import is listed once in the Problems panel.

- **Severity:** warning; note for a module that code imports.
- **Example:** `notebook_path: ../scripts/report.py`, with `scripts/` in `.gitignore`. For a glob: `include: ../src/dlt/**` with `*.sql` in `.gitignore`, which says `Add "src/dlt/**" to sync.include`, a pattern written from the bundle root as `sync.include` reads it.
- **Fix:** add the file to `sync.include`, or remove the matching rule. The suggested `sync.include` pattern is the file's path from the bundle root, as `sync.include` reads it, whatever folder the reference is written in (#882). The warning names the rule: the `.gitignore` file, or the `sync.exclude` pattern as written with the YAML file and line that hold it (#867). When the same pattern is written in more than one place, the fix lists each, as removing one still leaves the file out (#869); different patterns that each match the file are not listed. When the files under a pipeline glob are left out by different `sync.exclude` patterns, none is named. For a symbolic link, point the path at the real file, or replace the link with a copy.
- **Imports it leaves alone:** one in a `try`, a branch or a function, as it may not run or its failure may be handled, and Python's own modules (`import secrets` next to a `secrets.py`). An import in a notebook loaded with `%run` isn't checked, and neither is classic compute's own search path, which wasn't tested.
- **Where else a module may come from isn't checked (#1435):** a package, the cluster, another job or code that runs first can all bring one, and that list has no end. So the note says only what is known, that the file isn't deployed and which rule leaves it out: `"src/helpers.py" isn't deployed: sync.exclude leaves it out. Unless something else brings it to the run, this import may fail.` There is nothing to do when the run gets the module another way, or for a local stand-in for a package Databricks has, such as a `dlt.py`.
- **Limits:** not checked when `sync.paths` reaches outside the bundle folder, which makes the Databricks CLI sync from a different root, or uses a variable the inspector can't resolve, and, with no target picked, when `sync.include` or `sync.exclude` uses a variable; a `check_incomplete` note says so. A target's `sync.paths` is added to the root's list, as the Databricks CLI does, so a root entry outside the bundle still counts when a target sets `["."]` (checked with `bundle validate`, Databricks CLI v1.30.0). The default, `sync.paths: ["."]`, and folders inside the bundle are checked.

### `path_not_checked`

A path uses a variable that the bundle's files give no value, so with no target picked it isn't known which file it is, and none of the checks that read the file ran: missing file, notebook rules, widgets, secrets, task values and files `bundle deploy` would skip. This note says so, so that "not checked" never looks like "no problems".

- **Severity:** note. Listed under **Not checked** in the graph, the sidebar and the status bar, apart from problems; it is not in VS Code's Problems panel.
- **Which settings:** every one that takes a path in the bundle (#1524), such as a wheel, a dashboard's `file_path` or an app's `source_code_path`. A dependency gets it only when it is surely a file, such as `./${var.wheel}`: `pandas==${var.version}` is a package.
- **Example:** `notebook_path: ${var.nb_dir}/load.py`, where `nb_dir` has no default and the target sets none.
- **Fix:** pick a target in the graph. The Databricks CLI then resolves the variable, with its value from the target, overrides or environment, and the file is checked. Nothing needs to change in the bundle.
- **Limits:** a variable set outside the files, by `BUNDLE_VAR_<name>` or `.databricks/bundle/<target>/variable-overrides.json`, isn't judged by the value in them: its path gets this note. One given with `--var` when deploying can't be seen, so the path is checked with the value in the files. A `lookup` is only known with a target picked. Remote paths (`/Workspace/...`, `dbfs:/`) and paths in a job with `git_source` get no note. With `workspace.sync_mode: immutable`, a target's paths point at the snapshot deploy will upload; they are read from the local files as for any other target.

### `same_workspace_path`

Two files `bundle deploy` uploads get the same workspace path, because a notebook loses its file extension when deployed: `src/dup.py` and `src/dup.sql` both become `src/dup`. `bundle validate` passes, and `bundle deploy` stops with "both src/dup.py and src/dup.sql point to the same remote file location src/dup". A notebook whose workspace path is also a folder, such as `src/foo.py` next to a folder `src/foo/`, stops the deploy with "type mismatch (asked: NOTEBOOK, actual: DIRECTORY)".

Checked by deploying one bundle per case (Databricks CLI v1.24.0). These fail: two notebooks with one name (`.py` and `.sql`, `.py` and `.ipynb`, also with an upper-case extension such as `.PY`), a notebook and a plain file with no extension (`foo.py` and `foo`), a notebook and a folder, and each of them with `sync_mode: immutable`. These deploy, and get no finding: a pair where `.gitignore` or `sync.exclude` leaves one file out, names that differ only in upper and lower case (`dup.py` and `Dup.sql`), and a plain `.py` file without the notebook header next to a notebook `.sql`.

- **Severity:** error.
- **Example:** `src/load.py` and `src/load.sql`, both starting with the Databricks notebook header.
- **Fix:** rename or remove one of the files, or leave one out of the deploy with `sync.exclude`.
- **Limits:** not checked when `sync.paths` reaches outside the bundle folder, as the inspector doesn't follow a different sync root (see [`excluded_from_sync`](#excluded_from_sync)). With `sync.paths` folders inside the bundle, only the files deploy uploads are compared. Folders the inspector never reads, such as `node_modules` and `.venv`, aren't checked.

### `file_scan_failed`

The inspector could not finish one or more checks on a local source file. This reports a gap in the inspection, not a mistake in the code.

- **Severity:** warning for a failed file check; error when a pipeline source folder cannot be listed, which blocks validation and deploy.
- **Example:** a notebook exists but its contents cannot be read because of file permissions. The warning names the checks that failed and belongs to its task. Pipeline source read failures are reported on the pipeline too.
- **Fix:** make the file or folder readable and check the bundle again. An unreadable pipeline folder marks the data flow incomplete and suppresses missing-table suggestions, because its tables are unknown. The error points at the pipeline YAML and names the folder. Findings from other checks do not cover the failed checks.
- **Limits:** the warning records the file and check names. It does not expose the exception's text, source contents or variable values.

### `check_incomplete`

A check stopped before it could examine all its inputs. This is a note about coverage, not a mistake in the bundle. Pipeline glob upload checks stop after 2,000 files and report folders they cannot read. They do not infer that all files are uploaded or supported from a partial listing. An import of a local module that isn't deployed gets this note when the run may get the module another way: see [`excluded_from_sync`](#excluded_from_sync). So does a task value that may be set in code the task imports: see [`task_value_key_not_set`](#task_value_key_not_set).

A missing file gets this note in place of `missing_file` or `missing_pipeline_source` when the bundle has a `preinit` script (`experimental.scripts`): the Databricks CLI runs it before it looks for files, so the script may write it, and the inspector never runs it. Checked with `bundle validate`, Databricks CLI v1.34.0, 2027-01-02: it passes when the script writes the file and stops without the script. A folder where a file should be is still reported.

A bundle with Python `mutators` gets one note per job in place of findings about names the job's YAML lacks, as a mutator can add them and the inspector never runs a bundle's Python, with or without a target. The note names the lines. It covers `sql_parameter_not_set`, `task_reference_not_upstream`, `task_value_not_upstream`, `task_value_unknown_task`, `unknown_environment_key`, `unknown_job_parameter`, `unknown_task_dependency`, `unknown_task_reference` and `widget_not_set`. Checked by deploying and running a job twice whose parameter, environment and task come from a mutator (Databricks CLI v1.34.0, serverless, 2026-12-30): it runs, and without the mutator deploy is refused.

- **Severity:** note. Listed under **Not checked** in the graph, the sidebar and the status bar, apart from problems; it is not in VS Code's Problems panel.
- **Fix:** narrow the pipeline glob or inspect its uploaded files separately. Make unreadable folders readable and check again.


## `include`

The CLI loads only `databricks.yml` and the files its `include` list selects, and says nothing about the rest, so a mistake here just gives the bundle fewer jobs than you expect.

### `include_matches_nothing`

An `include` pattern matches no files, and a likely fix exists: a misspelled folder, or `.yml` where the files end in `.yaml`.

- **Severity:** warning.
- **When it fails:** nothing fails. `bundle deploy` succeeds without the resources in the files the pattern meant, so those jobs are never created, and `bundle run` says `resource with key "<job>" not found` (checked by deploying, Databricks CLI v1.32.0).
- **Example:** `include: [resource/*.yml]`, with the files in `resources/`.
- **Fix:** correct the pattern.
- **Quick fix:** yes, from the light bulb: `resource/*.yml` becomes `resources/*.yml`.
- **Limits:** a pattern with no likely fix isn't reported, as it is often a template default, such as `resources/*.yml` in a bundle whose resources are written in Python.

### `resource_not_included`

A YAML file in the bundle defines resources, but no `include` entry loads it.

- **Severity:** warning.
- **When it fails:** nothing fails. `bundle deploy` succeeds without that file's resources, so its jobs are never created, and `bundle run` says `resource with key "<job>" not found` (checked by deploying, Databricks CLI v1.32.0).
- **Example:** `resources/jobs/nightly.yml` with `include: [resources/*.yml]`, as `*` doesn't go into subfolders.
- **Fix:** add a pattern that covers the file, such as `resources/**/*.yml`, or delete the file if it's unused.
- **Limits:** a file named in `databricks.yml`, even in a comment, is taken as left out on purpose.

## Jobs

`bundle validate` accepts these. The Databricks Jobs service rejects the dependency, environment and job setting mistakes at `bundle deploy`, except the project environment version checks, which deploy and fail when the job runs. The duplicates deploy, but as a different job from the one written. The job setting checks (`multiple_job_triggers` to `job_parameter_in_default`) were each deployed broken and working with Databricks CLI v1.28.0 on 2026-11-25, two runs each. Tasks that share a key are checked as the one task the CLI merges them into: the later task's settings win, and their lists, such as `depends_on`, are joined. A value from a variable that a `BUNDLE_VAR_` environment variable sets is not judged, as that value wins over the one in the files.

Only recognized Databricks resource groups count as resource definitions; Helm `resources.requests` and `resources.limits` do not. Only `include` entries in the root `databricks.yml` load configuration; an included file's own `include` field is ignored. Duplicate YAML keys use the last value, as the CLI does, and repeated aliases retain source indexing.

### `unknown_task_dependency`

A task's `depends_on` names a task key the job doesn't have.

- **Severity:** error.
- **Example:** `depends_on: [{task_key: laod}]` in a job whose task is `load`. Deploy fails with `Invalid dependency graph for task 'report', job specification does not contain task with key 'laod'`. Keys are case-sensitive: `depends_on: [{task_key: LOAD}]` fails the same way.
- **Fix:** use the `task_key` of a task in the same job. The finding suggests a close match, or names the other job when the key belongs to one: a task can only wait on tasks of its own job.
- **Limits:** checks the job as the CLI resolved it, so with a target picked, tasks the target adds count. A key written with `${var...}` is compared as its value; when a task key can't be resolved offline (for example `${resources...}`), the job's dependencies aren't judged.

### `task_dependency_loop`

Tasks depend on each other in a loop, or a task depends on itself, so none of them can start.

- **Severity:** error.
- **Example:** `x` depends on `y` and `y` on `x`. Deploy fails with `Invalid dependency graph, circular dependencies are not allowed`; a task that depends on itself fails with `task 'a' can not reference itself`.
- **Fix:** remove one of the `depends_on` entries that close the loop. The finding names every task in it and appears on each.
- **Limits:** none known.

### `duplicate_task_key`

One `tasks:` list has two tasks with the same `task_key`. The CLI merges them into one task, later settings overriding earlier ones, so fewer tasks run than are listed.

- **Severity:** warning.
- **Example:** two `- task_key: same` entries, the first with `timeout_seconds: 111`, the second with another notebook. The deployed job has one task `same`, with the timeout from the first and the notebook from the second.
- **Fix:** give each task its own key, or merge them by hand. The finding gives the line of the first.
- **Limits:** a target listing a job's task key again is how a target overrides that task, so only repeats within one list are reported. Keys are compared as the CLI reads them: exactly, so `load` and `Load` are two tasks (both deploy), a number as text (`1` and `"1"` are one task), and with `${var...}` resolved, since the CLI merges after resolving. A repeat inside a target's own list names that target.

### `task_key_case_mismatch`

A target's task has a `task_key` that matches one of the job's own task keys only when letter case is ignored, such as `Load` in a target and `load` in the job. Task keys are case sensitive, so the target adds a second task instead of changing the job's.

- **Severity:** warning.
- **Example:** the job has task `t` running `base.py`, and target `prod` lists `T` with `target.py`. `bundle validate` and `bundle deploy` pass, the job gets two tasks, and a run runs both.
- **Fix:** in the target, use the job's task key letter for letter.
- **Checked:** deployed and run with Databricks CLI v1.30.0, 2026-12-05, two runs each, with a control target that uses the same `t`: the control replaced the file and ran only `target.py`; with `T`, `base.py` ran too. A probe runs both.
- **Limits:** read from the files as written, so every target is checked without signing in. A key that differs in more than letter case is a new task on purpose and stays quiet. Job keys, job parameters and job cluster keys under a target that differ only in letter case weren't tested, so they get no finding.

### `duplicate_job_parameter`

A job declares the same parameter name twice. The CLI keeps one, with the later default.

- **Severity:** warning.
- **Example:** `parameters: [{name: env, default: "1"}, {name: env, default: "2"}]` deploys one parameter `env` with default `"2"`.
- **Fix:** remove one of them.
- **Limits:** as for `duplicate_task_key`, a target declaring a job's parameter again is an override, not reported.

### `environment_version_missing`

A job environment (`environments[].spec`) sets none of `environment_version`, `client`, `base_environment` or `project_environment`, for example only `dependencies`, an empty `spec`, or no `spec` at all.

- **Severity:** error.
- **Example:** `environments: [{environment_key: e, spec: {dependencies: [simplejson]}}]`. Deploy fails with `Either base environment, version, or project_environment must be provided for environment 'e'`, after the bundle's files are uploaded.
- **Fix:** set `environment_version` (for example `"5"`), `base_environment` or `project_environment` in the spec.
- **Limits:** checks the job as the CLI resolved it, so a target's settings count. A value from a variable counts as set. When the whole `spec` is a variable (`spec: ${var.env_spec}`) and no target is picked, its version isn't known, and `environments_not_checked` says so (#1370). Tested 2026-11-12 on Databricks CLI v1.26.0: `client` (the older field) deploys and runs. A CLI older than v1.20.0 doesn't know `project_environment` and drops it with an "unknown field" warning; the environment is then not reported here, since the YAML does set a version.

### `unknown_environment_key`

A task's `environment_key` names an environment the job doesn't have.

- **Severity:** error.
- **Example:** `environment_key: defualt` in a job whose environment is `default`. Deploy fails with `Job environment 'defualt' used by task script is not defined in field 'environments'`.
- **Fix:** use the `environment_key` of one of the job's environments. The finding suggests a close match.
- **Limits:** a for-each task's inner task is checked too. When an environment key can't be resolved offline, or the job's whole `environments` list is a variable with no value in the files, the job's tasks aren't judged with no target picked, and `environments_not_checked` says so. Pick a target to check them.

### `unknown_environment_variables_key`

A task's `environment_variables_key` names an entry the job's `environment_variables` don't have (#1525). `bundle validate` passes; `bundle deploy` is refused.

- **Severity:** error.
- **Example:** `environment_variables_key: shred` in a job whose entry is `shared`: `Environment variables "shred" may not exist. Did you mean "shared"?` Deploy fails with "Task 't' sets environment_variables_key 'shred', but no entry with that key is defined in the job's 'environment_variables'".
- **Fix:** use the key of one of the job's entries, or add one.
- **Checked:** by deploying with Databricks CLI v1.34.0 (serverless, 2027-01-01, two runs each), on a task and on a for-each task's inner task.
- **Limits:** no finding for a key that differs only in letter case, which wasn't tested. When a key uses a variable that has no value in the files, `check_incomplete` says so.

### `duplicate_environment_key`

A job has the same `environment_key` twice: in one list, or in the job's `environments` and again in a target's (#1403).

- **Severity:** error. `bundle validate` passes, also with a target; `bundle deploy` fails: "Duplicate job environment keys: default found, each job environment key has to be unique."
- **Why it surprises:** the Databricks CLI merges a target's tasks and job clusters into the job's by their key. It adds a target's environments to the list instead, so a target can't change one.
- **Example:** the job has `environment_key: default` with version 4, and target `prod` lists `default` again with version 5.
- **Fix:** remove it from the target, and use a variable in the job's environment for what differs: `environment_version: ${var.env_version}`.
- **Checked:** Databricks CLI v1.34.0, serverless, 2026-12-30, two deploys of each. Refused: the same key with another version, with the same version, and twice in one list. Accepted: another key in the target, and `Default` beside `default`.
- **Every target is checked before you pick one.** With one picked, only that target is.
- **Limits:** an `environments` list that comes from a variable isn't read.

### `environments_not_checked`

A job's `environments` list is a variable, such as `environments: ${var.envs}`, or one of its environment keys is, the bundle's files give it no value, and no target is picked. The job's environments aren't known then, and `unknown_environment_key` didn't run on its tasks. This note says so, so that "not checked" never looks like "no problems".

An environment whose `spec` is a variable, such as `spec: ${var.env_spec}`, gets a note of its own: whether it has a version isn't known, so `environment_version_missing` didn't run on it (#1370). A job like this, with the version in the variable, deployed and ran twice (Databricks CLI v1.34.0, serverless, 2026-12-30).

- **Severity:** note. Listed under **Not checked** in the graph, the sidebar and the status bar, apart from problems; it is not in VS Code's Problems panel.
- **Example:** `Not checked: job "nightly"'s environments use a variable, so they aren't known yet. Pick a target in the graph to check it.` The command-line tool says "Use --target to check it." instead.
- **Fix:** pick a target in the graph. The Databricks CLI then fills in the variable and each task's `environment_key` is checked. Nothing needs to change in the bundle. Checked live on Databricks CLI v1.28.0: with a target, a misspelled key is found; a job like this with the right keys deploys and runs.
- **Limits:** the note about the list is only for a job where a task or a for-each task's inner task sets `environment_key`. A list or `spec` that is still a variable with a target picked gets no note.

### `project_environment_version_missing`

A job environment's `project_environment` names a `pyproject.toml` that has neither a nonempty `environment_version` nor a nonempty `base_environment` in `[tool.databricks.environment]`.

- **Severity:** error.
- **Example:** a `pyproject.toml` with only `[project]` and its `dependencies`. Validate and deploy pass; the job run fails with `pyproject.toml must specify environment_version or base_environment under [tool.databricks.environment]`.
- **Fix:** add the version to the file:

  ```toml
  [tool.databricks.environment]
  environment_version = "5"
  ```

- **Limits:** the local file is parsed as TOML. Headers, dotted keys, inline tables and quoted keys are supported. A value in another table, a comment or a multiline description does not count. An unresolved path, an unreadable file or TOML that cannot be parsed is not judged by this version check.
- **Upload:** an existing project file excluded by `.gitignore`, `sync.exclude` or the other upload rules gets [`excluded_from_sync`](#excluded_from_sync) at its YAML reference. `sync.include` can restore a gitignored file. As with other upload checks, sync roots outside the bundle are not modelled.

### `project_environment_version_unsupported`

A project environment's `pyproject.toml` sets an `environment_version` below 5 under `[tool.databricks.environment]`.

- **Severity:** error.
- **Example:** `environment_version = "4"`. Validate and deploy pass, but the run fails: `Project environment requires environment_version 5 or later` (live CLI v1.28.0, #604).
- **Fix:** set `environment_version = "5"` or later in that table, or use a `base_environment`.
- **Limits:** concrete integer versions are checked. A nonempty `base_environment` is accepted instead. This does not impose a minimum of 5 on inline job environments that do not use `project_environment`.

### `project_environment_conflict`

A job environment combines `project_environment` with other environment settings that deploy rejects.

- **Severity:** error.
- **Example:** `spec: { project_environment: ./pyproject.toml, environment_version: "5" }`. Validate accepts the combination; deploy rejects it. The same applies to `client`, `base_environment`, `image_uri`, nonempty `dependencies` or nonempty `java_dependencies` beside `project_environment`.
- **Fix:** keep `project_environment` as the only environment source in `spec`, with its version and dependencies in `pyproject.toml`. Or remove `project_environment` and configure the environment directly.
- **Limits:** empty dependency lists and empty scalar settings do not count. The finding points at `project_environment`; the file's contents are not checked for a version until the conflict is removed.

### `multiple_job_triggers`

A job sets more than one of `schedule`, `trigger` and `continuous`.

- **Severity:** error.
- **Example:** a job with a `schedule` and a `trigger.periodic`. Deploy fails with `Invalid trigger settings. One of 'schedule', 'trigger' or 'continuous' can be set.` An empty `schedule: {}` counts as set; `schedule:` with no value does not, and deploys.
- **Fix:** keep only one of them.
- **Limits:** checks the job as the CLI resolved it, so a trigger a target adds counts, and the finding points at it. A trigger from a variable the preview can't resolve is not counted.

### `multiple_trigger_types`

A job writes multiple types inside `trigger`, such as `periodic` and `file_arrival`, or `periodic` and `job_completion` (#1215).

- **Severity:** warning.
- **Example:** validate, deploy and a manual run succeed, but reading the deployed job back shows only `periodic`: the file arrival trigger was dropped.
- **With `job_completion`:** only that one is kept: beside `periodic`, `table_update` or `file_arrival`, the other was gone from the deployed job (Databricks CLI v1.33.0, 2026-12-24).
- **Fix:** to keep them all, give each its own entry in the `triggers` list (Beta): a job with one entry each for `periodic`, `file_arrival`, `table_update` and `job_completion` kept all four (deployed twice, Databricks CLI v1.33.0, 2026-12-24). Or keep one type inside `trigger`. This differs from setting both `schedule` and `trigger`, which deploy rejects.
- **Checked:** CLI v1.30.0, 2026-12-06, two paired deployments and runs; `jobs get` confirmed the silent drop. The live probe asserts the readback, rather than inferring scheduling behavior from a manual run.
- **Limits:** counts explicit `periodic`, `file_arrival`, `table_update` and `job_completion` maps. `model` (Private Preview) isn't counted, since it couldn't be tested. An unresolved variable is not counted.

### `triggers_with_legacy_trigger`

A job sets the `triggers` list and also one of `schedule`, `trigger` or `continuous`.

- **Severity:** error.
- **Example:** a `schedule` and a `triggers` list with a periodic trigger. Deploy fails with `The 'triggers' field cannot be set together with any of 'schedule', 'trigger', or 'continuous'.`
- **Fix:** convert the legacy settings to entries in the `triggers` list (put `pause_status` and `sql_condition` directly on the entry), or remove `triggers`.
- **Checked:** CLI v1.32.0, broken and working deployed twice each.
- **Limits:** a `triggers` list from a variable the preview can't resolve is not judged.

### `continuous_trigger_combined`

A `triggers` list has a `continuous` entry and other entries.

- **Severity:** error.
- **Example:** a continuous entry and a periodic entry. Deploy fails with `A continuous trigger cannot be combined with any other trigger in 'triggers'.`
- **Fix:** keep the continuous entry alone, or remove it.
- **Checked:** CLI v1.32.0, broken and working deployed twice each.
- **Limits:** an entry from a variable counts as an entry but is never read as continuous.

### `too_many_triggers`

A `triggers` list has more than 5 entries.

- **Severity:** error.
- **Example:** six periodic entries. Deploy fails with `A job cannot have more than 5 triggers.`
- **Fix:** remove entries until 5 are left.
- **Checked:** CLI v1.32.0, broken and working deployed twice each.
- **Limits:** a `triggers` list from a variable the preview can't resolve is not counted.

### `trigger_time_too_short`

A file arrival or table update trigger has a wait time from 1 to 59 seconds, or below 0 (#1402).

- **Severity:** error. `bundle validate` passes, also with a target; `bundle deploy` fails: "it must be greater than 60 seconds". 60 itself deploys, although the message says "greater than", and so does 0, for no wait.
- **Example:** `trigger: { table_update: { table_names: [main.sales.orders], min_time_between_triggers_seconds: 30 } }`.
- **Fix:** use at least 60 seconds, or remove the line for no wait.
- **Checked fields:** `min_time_between_triggers_seconds` and `wait_after_last_change_seconds`, in `file_arrival` and `table_update`, under `trigger` and in the `triggers` list.
- **Checked:** Databricks CLI v1.34.0, serverless, 2026-12-30, two deploys of each: 30, 59 and -5 refused; 60 and 0 accepted.
- **Limits:** `trigger.model` has the same fields, but is a private preview that couldn't be tested, so it isn't judged. Neither is a value from a variable that isn't known before deploy.

### `unknown_task_reference`

A task refers to a task that isn't in its job, such as `{{tasks.injest.run_id}}` or `{{tasks.injest.result_state}}`.

- **Severity:** error.
- **Example:** `{{tasks.injest.result_state}}` when the job has only `ingest`. Validate passes; deploy fails with `Invalid reference: 'tasks.injest.result_state'. Task 'injest' does not exist.` The finding suggests a close match.
- **Fix:** use a task key from this job.
- **Checked:** `result_state` and `error_code` in a condition on CLI v1.30.0, 2026-12-06; `run_id` in a condition and in a notebook's `base_parameters` on CLI v1.31.0, 2026-12-11 (#926). Twice each, with controls using the existing task that deploy and run. In an AI Function task on CLI v1.33.0, 2026-12-24, twice (#1214). The same fields as `unknown_job_parameter` are read, and any task field counts (`run_id`, `execution_count`, `notebook_path`, `output...`): #926 saw each of these fail deploy.
- **Task values:** `{{tasks.injest.values.ready}}` fails deploy the same way, plain and with the key in backticks (live, CLI v1.31.0, 2026-12-11, twice each, #926), also in a job with `git_source` (#926 on CLI v1.30.0). In code, a read of a missing task is `task_value_unknown_task`'s.
- **Limits:** a key with an unquoted hyphen is `reference_needs_backticks` or `task_reference_needs_quotes` instead. A task's `description` is not read.

### `task_reference_needs_quotes`

A condition operand or a loop's `inputs` references a name containing a hyphen without backticks.

- **Severity:** error.
- **Example:** `{{tasks.my-task.values.x}}` validates but fails deploy; ``{{tasks.`my-task`.values.x}}`` deploys and runs. In `for_each_task.inputs` deploy fails with `The JSON string in the inputs field should be an array of primitives or objects.`
- **Fix:** put backticks around the name inside the reference, as the finding shows.
- **Scope:** a task key, a task value key and a job parameter name.
- **Checked:** task keys in a condition on CLI v1.30.0, 2026-12-06; value keys and job parameters in a condition, and all three in a loop's inputs, on CLI v1.32.0, 2026-12-22 (#1124). Twice each, bare and quoted. Quoted value references also participate in missing-key checks: a missing key fails the run, with two paired controls.
- **Limits:** in other fields deploy passes: `reference_needs_backticks`.

### `reference_needs_backticks`

A `{{...}}` reference has a name with a hyphen and no backticks around it, so Databricks doesn't read it as a reference. Deploy passes, and the task gets the text itself instead of the value.

- **Severity:** warning. The run can finish as a success, with the wrong value.
- **Example:** `rows: "{{tasks.my-load.values.rows}}"`. The notebook receives `{{tasks.my-load.values.rows}}`. Nothing reports it: not validate, deploy or the run.
- **Fix:** put backticks around the name, as the finding shows: ``{{tasks.`my-load`.values.rows}}``. Databricks documents this under [dynamic value references](https://docs.databricks.com/aws/en/jobs/dynamic-value-references).
- **Scope:** task keys in `tasks.<key>.values.<key>`, `result_state`, `error_code`, `run_id`, `output.rows` and `output.table_name`; task value keys; `job.parameters.<name>`; and `input.<key>` inside a loop. Fields: `notebook_task.base_parameters`, `spark_python_task.parameters`, `python_wheel_task.parameters` and `named_parameters`, `sql_task.parameters`, `dbt_task.commands` and `run_job_task.job_parameters`, and `table_name`, `input_column` and `merge_key_columns` in an `ai_function_task`'s `delta_table`, also in a for-each task's inner task. Each reference is reported once per task.
- **Not reported:** a notebook, SQL or Run Job parameter with the same name as one of the job's parameters, because the job's value replaces it (live, two runs each). A wheel's named parameter is left alone in the same case, which wasn't tested.
- **Limits:** yes or no: a hyphen, and no backticks. Whether the name exists is not judged here; once it has backticks, the other checks read it. Other fields of a task (`output.first_row.<column>`) were not tested and are not reported. In a condition or a loop's inputs deploy fails: `task_reference_needs_quotes`.
- **Checked:** Free Edition, CLI v1.32.0, 2026-12-22, two runs each, next to the same references with backticks, which passed the value on (#1124). `output.table_name` on CLI v1.33.0, 2026-12-24, two runs each (#1214): a notebook gets the text and succeeds, and an AI Function task fails with "GetTable invalid full_name_arg".

### `invalid_date_arithmetic`

A reference shifts a date in a way Databricks refuses, such as `{{(job.start_time - 1day).iso_date}}`. The form it works out is `{{(job.start_time - 1.day).iso_date}}` (Beta): one `+` or `-`, a whole number and a unit in parentheses, then the part of the date to read.

- **Severity:** error.
- **Example:** `{{(job.start_time - 1.quarter).iso_date}}`. Validate passes; deploy fails with "'quarter' is not a supported unit; expected one of 'years', 'months', 'weeks', 'days', 'hours', 'minutes', or their singular forms."
- **What deploy refuses:** no unit (`1day`, `1`), a unit that isn't on that list, also in other letter case (`1.Day`), a number with a leading zero (`01.day`), a misspelled ending (`.isodate`), and shifting something other than a time, such as `job.parameters.day` or `job.start_time.iso_date`.
- **In a condition,** deploy also refuses every form in `date_arithmetic_passed_as_text`, with "'...' is unknown."
- **In `run_job_task.job_parameters`,** deploy passes, then the run fails with "Unexpected error while resolving references".
- **Fix:** the form in the finding. A job parameter can't be shifted: work that date out in the task's code.
- **Fields:** a job parameter's `default`, `notebook_task.base_parameters`, `condition_task.left` and `right`, `spark_python_task.parameters`, `python_wheel_task.parameters` and `named_parameters`, `sql_task.parameters`, `dbt_task.commands` and `run_job_task.job_parameters`, also in a for-each task's inner task. A reference inside a loop's `inputs` is `for_each_inputs_not_array`.
- **Checked:** Databricks CLI v1.33.0, 2026-12-24, twice each, on a serverless workspace. The right form was run beside them with every unit and ending below, and on a second workspace.
- **Limits:** reads `job.start_time`, `job.trigger.time` and `job.parameters.<name>` only. An ending we don't know gets a finding only when it is close to a known one: `iso_date`, `iso_datetime`, `year`, `month`, `day`, `hour`, `minute`, `second`, `iso_weekday`, `is_weekday`, `timestamp_ms`. Date arithmetic is a preview an admin can turn off. We can't see that setting, and a workspace with it off wasn't tested.

### `date_arithmetic_passed_as_text`

A reference shifts a date in a form Databricks doesn't read, such as `{{job.start_time - 1.day.iso_date}}`, so the task gets the text itself instead of a date.

- **Severity:** warning. The run can finish as a success, with the wrong value.
- **Example:** `day: "{{job.start_time - 1.day.iso_date}}"`. The notebook receives `{{job.start_time - 1.day.iso_date}}`. Nothing reports it: not validate, deploy or the run.
- **Fix:** put the shift in parentheses and the part to read after them, as the finding shows: `{{(job.start_time - 1.day).iso_date}}`.
- **Forms passed on as text:** no parentheses; nothing after them (`{{(job.start_time - 1.day)}}`); `iso_date` before the shift; `1 day`; no dot, a space or brackets before the ending; two shifts in one reference; `1.5.days`; `-1.day`; `*` or `/`; a number from another reference (`{{job.parameters.n}}.days`); and a shifted `job.parameters.<name>` outside parentheses or with nothing after them.
- **Not reported:** a parameter with the same name as one of the job's parameters, because the job's value replaces it.
- **Checked:** Databricks CLI v1.33.0, 2026-12-24, twice each: the notebook gave back what it got. In a job parameter's default, a Python script's parameter, a SQL parameter, a Run Job parameter and a loop's inner task too. A wheel's parameters and dbt commands were deployed, not run.
- **Limits:** the same references and fields as `invalid_date_arithmetic`. The number must be written as digits or come from another `{{...}}`.

### `environment_on_legacy_compute`

A task uses `environment_key` with explicitly configured classic compute on a runtime below 19.

- **Severity:** error.
- **Example:** an environment on a task with `new_cluster.spark_version: 15.4.x-scala2.12`. Validate passes; deploy rejects task environments on that compute.
- **Fix:** use serverless, or classic compute with Environments mode enabled. Otherwise remove `environment_key` and configure task libraries.
- **Checked:** CLI v1.30.0, 2026-12-06, two deployment-only tests on a classic-capable workspace. Removing the environment allowed deployment without starting a cluster; serverless controls deployed and ran twice on the serverless workspace.
- **Limits:** existing clusters, unresolved runtime versions and runtime 19 or later are left alone. [Classic Environments mode](https://docs.databricks.com/aws/en/compute/environments-mode) supports newer standard compute, so combining a cluster and an environment is not itself a mistake.

### `environment_on_run_job_task`

A Run Job task sets `environment_key`.

- **Severity:** error.
- **Example:** `environment_key: default` beside `run_job_task`. Validate passes, then deploy fails with `A task environment can only be provided for task call using serverless compute or classic compute with environments mode enabled. Otherwise, configure libraries using dependent_libraries.`
- **Fix:** remove `environment_key` from the task. Set the environment on the tasks of the job it runs.
- **Scope:** a Run Job task, and a for-each task's inner Run Job task.
- **Limits:** other task types were not tested and are not reported. An `environment_key` left as a variable is not judged. A task that also has another task type gets `multiple_task_types` instead.
- **Checked:** Free Edition, Databricks CLI v1.32.0, 2026-12-22, two deploys each, directly and in a loop. The same Run Job task without the key deployed and ran, beside a notebook task that keeps it.

### `multiple_task_types`

A task has more than one task type, such as `notebook_task` and `spark_python_task`. Usually a target sets a different type than the base task: a target's task settings are joined with the base task's by `task_key`, so the new type is added beside the old one rather than replacing it.

- **Severity:** error.
- **Example:** the base task has `spark_python_task`, and target `prod` gives the same `task_key` a `notebook_task`. `bundle validate` and `bundle deploy` pass, the job runs and succeeds, and Databricks runs the Python file: the target's notebook never runs. Every redeploy reports the job as changed.
- **Fix:** keep one task type. Set the type in each target, or remove one.
- **Checked:** deployed and read back with `databricks jobs get`, Databricks CLI v1.28.0, 2026-11-27, with a control target that only changes the notebook path. Databricks kept one type and dropped `notebook_task` beside each of `spark_python_task`, `sql_task`, `condition_task` and `run_job_task`, whichever side it was on. Two types written in one task with no target deploy the same way. A `notebook_task` beside a `for_each_task` on the same task deploys too, and only the `for_each_task` is kept. `spark_python_task` beside `sql_task` failed deploy instead, with `A task environment can only be provided for task a using serverless compute ...`.
- **Limits:** which type is kept was checked for the pairs above only, so the finding doesn't say which one runs. A for-each inner task is checked too.

### `serverless_task_libraries`

A task uses serverless compute but supplies task-level `libraries`. Validation passes, but deployment refuses these libraries with `Libraries field is not supported for serverless task`.

- **Severity:** error.
- **Fix:** remove task-level `libraries`; use a serverless environment for Python script or wheel dependencies, or configure the notebook environment for notebooks.
- **Limits:** checks explicit library lists on notebook, Python script, wheel and JAR tasks with no cluster setting, including for-each inner tasks. A variable library list or compute setting is not judged. In the structural preview, a task that every target puts on a cluster (`job_cluster_key`, `existing_cluster_id` or `new_cluster`) is not reported; when only some targets do, it is, as deploy may fail for the others.
- **Verification:** paired broken and working serverless probes with Databricks CLI v1.30.0; live results recorded in `serverless_task_libraries/rule.json`. Python script, wheel and JAR tasks with an `environment_key` and task `libraries` were each refused at deploy twice on 2026-12-06, and their controls without `libraries` deployed. Without any environment, the CLI's own validate on a real target already reports `Missing required cluster or environment settings` for those three types.

### `cluster_setting_dropped`

A job sets two cluster settings of which Databricks keeps one: a task with both `job_cluster_key` and its own `new_cluster`, or a task's cluster or a job cluster with both `num_workers` and `autoscale`.

- **Severity:** warning.
- **Example:** task `load` has `job_cluster_key: shared` and a `new_cluster`. `bundle validate` and `bundle deploy` pass, and the task runs on job cluster `shared`. A `new_cluster` with `num_workers: 2` and `autoscale` from 1 to 4 deploys as an autoscaling cluster; the worker count is dropped.
- **Fix:** remove one of the two settings.
- **Checked:** deployed and read back with `databricks jobs get`, Databricks CLI v1.28.0, 2026-11-29, two fresh deploys each, with a control task that sets only `new_cluster`, which Databricks stored as written. Databricks kept `job_cluster_key` beside `new_cluster`, and `autoscale` beside `num_workers`. A probe runs both, on a task's own cluster and on a job cluster, and reads from inside the cluster which setting it got. For comparison, `new_cluster: {}` and a `sql_task` with a `new_cluster` fail deploy, so they get no finding. Deployed and read back again twice with v1.33.0 on 2026-12-24: the same settings are kept.
- **Limits:** only settings written as maps count: `autoscale: ${var.scale}` in the structural preview could resolve to anything. `existing_cluster_id` beside `new_cluster`, both sizes on a `clusters` resource, and a for-each inner task weren't tested, so they get no finding. A pipeline's cluster keeps only `autoscale` too (v1.33.0, 2026-12-24); it gets no finding, and the pipeline's details show the size Databricks keeps.

### `invalid_job_parameter_name`

A job parameter's `name` has a character other than a letter, a digit, `-`, `_` or `.`.

- **Severity:** error.
- **Example:** `name: bad name`. Deploy fails with `The specified parameter name contains an invalid character, only alphanumeric, -, _ and . characters are permitted.` Letters are A to Z only: `café` fails too. A name starting with a dot, such as `.a`, deploys.
- **Fix:** rename the parameter, and the `{{job.parameters.…}}` references to it.
- **Limits:** a name from a variable is checked once it resolves.

### `invalid_task_key`

A `task_key` is empty, is longer than 100 characters, or has a character other than a letter, a digit, `-` or `_`.

- **Severity:** error.
- **Example:** `task_key: "load "`, with a trailing space. Deploy fails with `Task key 'load ' contains an invalid character. Only alphanumeric, - and _ characters are permitted.` Dots and accented letters (`café`) fail too; keys that differ only in letter case (`load`, `Load`) are two tasks and deploy. `task_key: ""` fails with `Missing required field: settings.tasks.task_key.` A 101-character key fails with `The provided task key (of 101 characters) exceeds the maximum allowed length of 100 characters.`; 100 characters deploys.
- **Fix:** rename the task, and the `depends_on` entries that name it.
- **Limits:** a for-each task's inner task is checked too. A key from a variable is checked once it resolves.

### `task_without_type`

A task has no task type: none of `notebook_task`, `sql_task`, `spark_python_task` and the rest has settings under it.

- **Severity:** error.
- **Example:** `notebook_path` indented one level too little, so it sits beside an empty `notebook_task:` in place of under it. `bundle validate` passes, with a warning about an unknown field at most. `bundle deploy` fails with `No task defined for load`. A task with only a `task_key` fails the same way. Checked live on Databricks CLI v1.31.0 (2026-12-10, two runs each); the same job with the path indented under `notebook_task` deploys and runs.
- **Fix:** give the task one task type, with its settings indented under it.
- **Limits:** a for-each task's inner task is not checked. A task type written with nothing under it (`run_job_task: {}`) counts as a type, and so does a `*_task` key the inspector does not know yet (see [`unknown_task_type`](#unknown_task_type)).

### `task_reference_not_upstream`

A task reads how another task ran, such as `{{tasks.ingest.result_state}}`, or the table an AI Function task wrote, `{{tasks.classify.output.table_name}}`, without running after it.

- **Severity:** error.
- **Example:** `load` reads `{{tasks.ingest.result_state}}` and has no `depends_on`. Validate passes; deploy fails with `Task 'ingest' must be a dependency of task 'load'.` A task reading its own state fails with `Reference can only be used in a task that depends on task 'load'.`
- **Fix:** add the task to `depends_on`. An indirect dependency is enough.
- **Checked:** CLI v1.31.0, 2026-12-11, twice each: `result_state` in `base_parameters`, a condition, loop inputs, Spark Python parameters and a loop's inner task; `error_code` and `run_id` in `base_parameters`. Direct and indirect dependencies, and an inner task whose loop depends on the task, deploy.
- **AI Function tasks (#1214):** `output.table_name` in an AI Function task's `delta_table` and in a notebook's `base_parameters`, and a task's own table, fail deploy with the same messages; a direct and an indirect dependency deploy (CLI v1.33.0, 2026-12-24, twice each).
- **Limits:** only `result_state`, `error_code`, `run_id`, and `output.table_name` of an AI Function task; task values are `task_value_not_upstream`'s. The same task fields as `unknown_job_parameter` are read. A reference to a loop's inner task, and an unquoted hyphenated key, get no finding.

### `input_outside_for_each`

`{{input}}` or `{{input.<key>}}` in a task that isn't a for-each task's inner task.

- **Severity:** error.
- **Example:** a notebook task with `base_parameters: { day: "{{input}}" }` and no loop around it. Deploy fails with `{{input}} or {{input.<key>}} references are only allowed in nested task of a For each task.`
- **Fix:** move the reference into the loop's inner task.
- **Checked:** CLI v1.31.0, 2026-12-11, twice each: `base_parameters`, a condition operand, loop `inputs` and Spark Python parameters fail; an inner task deploys.
- **Limits:** the same task fields as `unknown_job_parameter` are read. A Run Job task's `job_parameters` and a `description` deploy with it, so they get no finding.

### `input_key_not_in_loop_items`

A for-each task's inner task reads `{{input.<key>}}`, and a literal item of the loop has no such key.

- **Severity:** error.
- **Example:** `inputs: '[{"a": "1"}]'` with `base_parameters: { v: "{{input.b}}" }` in the inner task. Validate and deploy pass; each iteration fails at run time with `Invalid reference: 'input.b'. Key 'b' not found in the For each input. Available keys: [a].` The run summary says only `Some iterations failed`.
- **Fix:** add the key to every item, or read a key the items have.
- **Checked:** CLI v1.31.0, 2026-12-17, twice each: a missing key, a key whose letter case differs (`A` for `a`), a key missing from the last item only, and `spark_python_task` parameters fail at run; the same loop reading `{{input.a}}` deploys and runs.
- **Limits:** only `inputs` written out as a JSON list of objects, with no variable or `{{...}}` inside, and only `notebook_task.base_parameters` and `spark_python_task.parameters` in the inner task. Only `{{input.<key>}}` with no spaces and one plain key; `{{input.a.b}}` and a list of plain values get no finding.

### `condition_task_in_for_each`

An if/else task is a for-each task's inner task.

- **Severity:** error.
- **Example:** `for_each_task.task.condition_task`. Validate passes; deploy fails with `A task nested in a For each task cannot be an If/else condition task.`
- **Fix:** move the condition before or after the loop, or test inside the loop's notebook.
- **Checked:** CLI v1.31.0, 2026-12-11, two deploys.

### `for_each_task_in_for_each`

A for-each task's inner task is another for-each task (#1401).

- **Severity:** error. `bundle validate` passes, also with a target; `bundle deploy` fails: "A task nested in a For each task cannot be another For each task." (Databricks CLI v1.34.0, serverless, 2026-12-30, two deploys). The same loop with a notebook task inside deployed and ran.
- **Example:** `for_each_task: { inputs: '["uk", "de"]', task: { task_key: days, for_each_task: { inputs: '["mon", "tue"]', task: ... } } }`.
- **Fix:** use one loop with an item for every combination, such as `{"country": "uk", "day": "mon"}`, and read them with `{{input.country}}` and `{{input.day}}`.

### `run_job_unknown_job`

A Run Job task's `job_id` is a reference that isn't a job in the bundle.

- **Severity:** error.
- **Example:** `${resources.jobs.chld.id}` when the job is `child`. Validate passes; deploy fails with `${resources.jobs.chld.id} refers to resources.jobs.chld, which is not defined in the bundle configuration` (Databricks CLI v1.33.0, 2026-12-24; older versions: `no such node "resources.jobs.chld"`). A pipeline's ID or a job's `name` fails because it is not a number.
- **Fix:** write `${resources.jobs.<job key>.id}`.
- **Checked:** CLI v1.31.0, 2026-12-11, twice each: a missing job (also in a loop's inner task), `resources.job`, a pipeline and a job's `name` fail; `.id` and `.job_id` of a real job deploy.
- **Limits:** literal numeric IDs are not checked. Other resource types and job fields weren't tested and get no finding. A bundle that defines resources in Python, and in the structural preview a job only a target defines, are left alone.

### `condition_operand_not_number`

A greater or less than condition has a value written out that is not a number.

- **Severity:** error.
- **Example:** `op: GREATER_THAN` with `left: "1,000"`. Validate passes; deploy fails with `Numeric operand "left" is not a valid number. Actual value: 1,000`.
- **Fix:** write a number, or compare text with `EQUAL_TO` or `NOT_EQUAL`.
- **Checked:** CLI v1.31.0, 2026-12-11, twice each. Databricks reads numbers as Java does: `NaN`, `Infinity`, `.5`, `5.`, `5d`, `5f` and `0x1p3` deploy; `nan`, `inf`, `5L`, `0x10`, `1_000`, `1,000` and `true` fail.
- **Limits:** an empty value and a value holding a reference are not judged. A condition inside a loop is `condition_task_in_for_each`'s.

### `condition_default_not_number`

A greater or less than condition reads a job parameter whose default is not a number.

- **Severity:** warning.
- **Example:** `left: "{{job.parameters.limit}}"` and `limit` defaults to `abc`. Validate and deploy pass; a run with the default fails with `Numeric operand "left" is not a valid number. Actual value: abc`.
- **Fix:** give the parameter a number as its default.
- **Checked:** CLI v1.31.0, 2026-12-11, two runs each: `abc`, `1,000`, `1_000` and an empty default fail; `5` and `5d` run.
- **Limits:** an empty default is not reported, as a value is usually passed when the job runs. Only an operand that is one job parameter and nothing else is followed.

### `condition_op_invalid`

An if/else condition's `op` is missing or not one of the six Databricks accepts.

- **Severity:** error.
- **Example:** `op: EQUALS`, `op: equal_to` or `op: " EQUAL_TO "`. Deploy fails with `Missing required field: settings.tasks.task.condition_task.op`.
- **Fix:** use `EQUAL_TO`, `NOT_EQUAL`, `GREATER_THAN`, `GREATER_THAN_OR_EQUAL`, `LESS_THAN` or `LESS_THAN_OR_EQUAL`, in capitals with no spaces.
- **Checked:** CLI v1.31.0, 2026-12-14, two deploys each: those three and a missing `op` fail.
- **Limits:** structural preview only. On a real target the Databricks CLI's own warning shows instead. A job a target writes is left alone. A condition inside a loop is `condition_task_in_for_each`'s.

### `condition_operand_missing`

An if/else condition has no `left` or no `right`.

- **Severity:** warning.
- **Example:** `op: EQUAL_TO, left: a` with no `right`. Validate warns and deploy passes; the run compares against an empty value, so `a` equal to nothing takes the `false` branch.
- **Fix:** set the missing side to the value to compare.
- **Checked:** CLI v1.31.0, 2026-12-14, two runs each with no `left` and with no `right`.
- **Limits:** structural preview only, as for `condition_op_invalid`. An empty value written out (`right: ""`) is not reported.

### `outcome_without_condition`

A `depends_on` entry sets `outcome` on a task that is not an if/else condition task.

- **Severity:** error.
- **Example:** `depends_on: [{task_key: load, outcome: "true"}]` where `load` is a notebook task. Deploy fails with `The dependency on a non-if/else condition "load" specifies an outcome "true". Outcomes can only be specified for if/else condition dependencies.`
- **Fix:** remove the `outcome`, or depend on a `condition_task`.
- **Limits:** a dependency on a task the job doesn't have is `unknown_task_dependency` instead. An outcome from an unresolved variable is not judged.

### `invalid_outcome`

A dependency on an if/else condition task sets an `outcome` other than `"true"` or `"false"`.

- **Severity:** error.
- **Example:** `outcome: "True"`. Deploy fails with `The dependency on task "check" specifies invalid outcome "True". Valid values are "true" and "false"`. Unquoted `outcome: true` deploys: the CLI reads it as `"true"`.
- **Fix:** use `"true"` or `"false"`, in lower case.
- **Limits:** a task that depends on the same task twice has each entry checked, at its own line.

### `outcome_missing`

A dependency on an if/else condition task has no `outcome`.

- **Severity:** error.
- **Example:** `depends_on: [{task_key: gate}]` where `gate` is a condition task. Deploy fails with `The dependency on an if/else condition "gate" does not specify an outcome. Please add "outcome": "true" or "outcome": "false" to the dependency.` Confirmed by the probe, Free Edition, Databricks CLI v1.30.0, 2026-12-08, 2 runs.
- **Fix:** add `outcome: "true"` or `outcome: "false"`. To run the task either way, see `depends_on_both_outcomes`.

### `depends_on_both_outcomes`

A task depends on both the `"true"` and the `"false"` outcome of the same if/else condition task.

- **Severity:** warning.
- **What happens:** it deploys, and the task never runs. Each run takes one outcome, so Databricks skips the task with `Excluded because its conditional dependency on gate was not met`, and the run still succeeds. `run_if: ALL_DONE` doesn't change this. Confirmed by the probe, Free Edition, Databricks CLI v1.30.0, 2026-12-08, with the condition true and false.
- **Fix:** to run a task whichever way the condition goes, make it depend on a task from each branch, with `run_if: AT_LEAST_ONE_SUCCESS` (`NONE_FAILED` and `ALL_DONE` also run it). With the default `run_if` that task is skipped too. A dependency on the condition with no `outcome` fails deploy.
- **Limits:** only the condition's own outcomes are checked, not a task that waits on tasks from both branches with the default `run_if`.

### `for_each_inputs_not_array`

A `for_each_task`'s `inputs` is not a JSON array deploy accepts.

- **Severity:** error.
- **Example:** `inputs: '{"a": 1}'`. Deploy fails with `The JSON string in the inputs field should be an array of primitives or objects.` Deploy takes an array of plain values (strings, numbers, true or false, mixed freely) or an array of objects. Text that isn't JSON, a JSON object, a list inside the list (`[[1, 2]]`), a `null` item, and plain values mixed with objects (`["a", {"k": "v"}]`) all fail. `[]` deploys.
- **References inside a list:** `["{{job.parameters.items}}"]` fails deploy too, with or without a `null` item. Use one reference as the whole value, such as `inputs: "{{job.parameters.items}}"` or `inputs: "{{tasks.producer.values.items}}"`. References inside objects in the list fail too.
- **Fix:** write a JSON array of literal plain values or objects, or use a reference as the whole value.
- **Limits:** a whole-value dynamic reference or an unresolved bundle variable is filled in later and not judged.

### `for_each_inputs_too_long`

A `for_each_task`'s `inputs` is written in the bundle and is longer than 5,000 characters.

- **Severity:** error.
- **Example:** a JSON array of 5,001 characters. Deploy fails with `Invalid inputs: cannot exceed 5000 characters`. 5,000 characters deploys.
- **Fix:** make the list shorter.
- **Limits:** inputs that are not a JSON array are `for_each_inputs_not_array` instead. A whole-value dynamic reference or an unresolved bundle variable is filled in later and not judged.
- **Each item, not checked:** one item in the list may be at most 3,000 bytes, counted in UTF-8 (an accented letter is 2 bytes), and an object item roughly as its JSON text. A longer item deploys, and the run fails with `Max length of a For each input parameter exceeds the limit of 3000 bytes`, also when the list comes from `{{job.parameters.…}}` (Databricks CLI v1.28.0, 2026-11-26, two runs each, #678). No real bundle tested comes close, so the inspector doesn't report it.

### `for_each_run_job_concurrency`

A `for_each_task` runs a `run_job_task` pointing to a job in the bundle with `concurrency` higher than the child job's `max_concurrent_runs`, and the child job has `queue.enabled: false`.

- **Severity:** error.
- **Example:** a `for_each_task` with `concurrency: 2` calling `${resources.jobs.child.id}`, where `child` has `max_concurrent_runs: 1` (or omitted, since 1 is the default) and `queue.enabled: false`. Deploy passes, then the second concurrent call is skipped with `MAXIMUM_CONCURRENT_RUNS_REACHED` and the loop fails with `Some iterations failed`. With queueing enabled (the default), iterations wait their turn and succeed.
- **Fix:** lower `concurrency` to at most the child job's `max_concurrent_runs`, raise `max_concurrent_runs` on the child job, or enable queueing (`queue.enabled: true` or remove `queue.enabled: false`). If the child limit is `0`, raise it to at least `1`: zero skips all new runs, even with serial loop execution (including omitted `concurrency`, which defaults to `1`).
- **Input count:** a literal JSON array caps parallel calls at its number of items. An empty list makes no calls; a list with at most the child limit does not trigger this check, even with a higher configured `concurrency`.
- **Limits:** only checks a `run_job_task` inside a `for_each_task` whose `job_id` references a job in the bundle. Separate `run_job_task` tasks calling the same child job are not checked. Unresolved bundle variables in `concurrency` or `max_concurrent_runs` are not judged.

### `unknown_job_parameter`

A task refers to `{{job.parameters.<name>}}`, and its job has no parameter with that name.

- **Severity:** error.
- **Example:** `base_parameters: {env: "{{job.parameters.evn}}"}` in a job whose parameter is `env`. Deploy fails with `Reference 'job.parameters.evn' in task 'load' refers to an undefined job parameter 'evn'. Please add this parameter to your job before referencing it in your tasks.` Letter case counts: `{{job.parameters.Env}}` fails the same way. A job with no parameters at all fails too.
- **Fix:** use the name of one of the job's parameters, or add the parameter. The finding suggests a close match.
- **Checked fields:** `notebook_task.base_parameters`, `condition_task.left` and `right`, `spark_python_task.parameters`, `python_wheel_task.parameters` and `named_parameters`, `sql_task.parameters`, `dbt_task.commands` and `for_each_task.inputs`, also in a for-each task's inner task. Each was deployed with an unknown name on Databricks CLI v1.28.0 on 2026-11-25 and failed. Also `table_name`, `input_column` and `merge_key_columns` in an `ai_function_task`'s `delta_table` (CLI v1.33.0, 2026-12-24, twice each, #1214). Its other settings, such as `instructions`, labels, `schema` and `output`, deploy with any name. Spaces inside the braces (`{{ job.parameters.x }}`), brackets (`{{job.parameters.[x]}}`), backticks (``{{job.parameters.`x`}}``, live on CLI v1.31.0, #926) and a reference inside other text count. A dotted name in backticks wasn't tested and gets no finding.
- **Limits:** a task's `description` deploys with any name, so it is not checked; nor are fields not tested. The job is checked as the CLI resolved it, so a parameter a target adds counts. When a parameter name can't be resolved offline, the job's references aren't judged. The older `${job.parameters.<name>}` form is not this check.
- **Run Job tasks:** source references in `run_job_task.job_parameters` are informational instead: see `run_job_parameter_not_declared`. Callers can supply undeclared names at runtime.

### `run_job_parameter_not_declared`

A value in `run_job_task.job_parameters` refers to a source parameter not declared on the calling job.

- **Severity:** info. The parameter may be supplied at runtime; this is not a definite failure.
- **Example:** `env: "{{job.parameters.typo}}"` when the calling job has no declared parameter named `typo`. If it is still missing when the task runs, reference resolution fails. A caller supplying `typo` through `run-now` makes the same reference succeed.
- **Fix:** check the spelling, declare the parameter, or ensure the caller supplies it when starting the job. A close declared name is suggested when available.
- **Scope:** direct Run Job tasks and a for-each task's inner Run Job task; spaced, bracketed and embedded source references count. Names are checked against the calling job, including parameters resolved for a selected target. Each missing name is reported once per task. If declared names cannot be resolved offline, the finding is withheld.
- **Limits:** extra destination keys are valid. One that the called job doesn't use gets a note, [`unused_parameter`](#unused_parameter). Runtime-supplied names can still produce this informational finding, because the inspector does not know the eventual invocation parameters. Other namespaces and malformed references are outside this check; `{{job.parameter.<name>}}`, without the s, is `run_job_parameter_singular`.
- **Checked:** Free Edition, CLI v1.30.0, 2026-12-04, twice per case. Validate and deploy accepted missing sources; runs failed without the value and succeeded when it was supplied at runtime, also inside loops. This check is classified as advice because the missing declaration alone does not establish a failure. See [the live matrix and evidence](testing.md#probe-run-job-parameter-passing).

### `run_job_parameter_singular`

A value in `run_job_task.job_parameters` refers to `{{job.parameter.<name>}}`, with `parameter` where `parameters` belongs.

- **Severity:** error.
- **Example:** `env: "{{job.parameter.source}}"`. Validate and deploy pass, then the task fails with `Unexpected error while resolving references`, even when the calling job declares `source`.
- **Fix:** write `{{job.parameters.<name>}}`.
- **Scope:** the reference as the whole value or inside other text (`run-{{job.parameter.source}}`), in a direct Run Job task or a for-each task's inner Run Job task. Each value is reported once.
- **Limits:** only these forms failed live. A spaced (`{{ job.parameter.x }}`) or bracketed form was not tested and is not reported. In other task fields deploy fails instead: `reference_singular_plural`. Other unfamiliar brace text is not treated as a mistake: `{{not_a_reference}}` reaches the child job as literal text. Other malformed reference forms have not been tested.
- **Not reported:** a value whose name is also one of this job's parameters. The job parameter replaces it before the reference is read, and the run passes (probe `working_same_name`, Free Edition and a trial workspace, Databricks CLI v1.33.0, 2026-12-23).
- **Checked:** Free Edition, Databricks CLI v1.30.0, 2026-12-07, two runs each: an undeclared name, a declared name, inside other text and in a loop's inner task all failed at run time; the same job written with `{{job.parameters.source}}` ran, and the child job received the resolved value. First seen in the #788 live matrix (2026-12-04, two runs).

### `run_job_parameter_reference_with_dot`

A value in `run_job_task.job_parameters` has a dot in a `{{job.parameters.…}}` name, such as `{{job.parameters.a.b}}`.

- **Severity:** error.
- **Example:** `env: "{{job.parameters.a.b}}"`. Validate and deploy pass, then the task fails with `Unexpected error while resolving references`, even when the calling job declares a parameter named `a.b`.
- **Fix:** rename the parameter without a dot, for example `a_b`, and use that name in the reference.
- **Scope:** the reference as the whole value or inside other text, in a direct Run Job task or a for-each task's inner Run Job task. In other task fields the same reference fails at deploy and is `job_parameter_reference_with_dot`. A dotted name is not also reported as `run_job_parameter_not_declared`.
- **Limits:** only `{{job.parameters.a.b}}` with no spaces or brackets failed live. The spaced (`{{ job.parameters.a.b }}`) and bracketed (`{{job.parameters.[a.b]}}`) forms were not tested and are not reported here.
- **Not reported:** a value whose name is also one of this job's parameters. The job parameter replaces it before the reference is read, and the run passes (probe `working_same_name`, Free Edition and a trial workspace, Databricks CLI v1.33.0, 2026-12-23).
- **Checked:** Free Edition, Databricks CLI v1.30.0, 2026-12-08, two runs, and again with the live probe on CLI v1.31.0, 2026-12-10, two runs. A reference to a name without a dot resolved, and the child job received the parent's value.

### `run_job_reference_singular_plural`

A value in `run_job_task.job_parameters` has a reference with a singular where Databricks has a plural, or the other way round.

| Written | Should be |
| --- | --- |
| `{{tasks.load.value.rows}}` | `{{tasks.load.values.rows}}` |
| `{{task.load.values.rows}}` | `{{tasks.load.values.rows}}` |
| `{{job.trigger.types}}` | `{{job.trigger.type}}` |
| `{{tasks.q.output.row}}` | `{{tasks.q.output.rows}}` |

- **Severity:** error.
- **Example:** `rows: "{{tasks.load.value.rows}}"`. Validate and deploy pass, then the task fails with `Unexpected error while resolving references`. For `output.row` the message is `SQL File/ SQL Query tasks only support the 'output.rows', ...`.
- **Fix:** write the form the finding suggests.
- **Scope:** only the words in the table, in that place, as the whole value or inside other text, with or without spaces, in a direct Run Job task or a for-each task's inner one. Names you choose (task keys, value keys) are never judged: `{{tasks.load.values.value}}` is right. `{{job.parameter.x}}` is `run_job_parameter_singular`.
- **Limits:** other misspelled references, such as `{{job.start_time.isodate}}`, are not reported. `output.row` is reported only for a SQL task's output; other tasks were not tested. Names with a hyphen are not reported: Databricks doesn't read `{{tasks.my-load.value.rows}}` as a reference and passes it on as text (same runs). Names in backticks were not tested and are not reported.
- **Not reported:** a value whose name is also one of this job's parameters. The job parameter replaces it before the reference is read, and the run passes (probe `working_same_name`, Free Edition and a trial workspace, Databricks CLI v1.33.0, 2026-12-23).
- **Checked:** Free Edition, Databricks CLI v1.32.0, 2026-12-22, two runs each, next to the correct forms, which ran and passed the value on.

### `reference_singular_plural`

The same mistakes in another task field, and `{{job.parameter.x}}` where `{{job.parameters.x}}` belongs.

- **Severity:** error.
- **Example:** `base_parameters: { rows: "{{tasks.load.value.rows}}" }`. Validate passes; deploy fails with `Invalid reference: 'tasks.load.value.rows'. 'value' is unknown.`
- **Fix:** write the form the finding suggests.
- **Scope:** the same fields as `unknown_job_parameter`, also in a for-each task's inner task.
- **Limits:** as for `run_job_reference_singular_plural`. A reference to a task that isn't in the job is `unknown_task_reference` only.
- **A job parameter of the same name** changes nothing here: deploy rejects the reference before it could be replaced (Free Edition, Databricks CLI v1.33.0, 2026-12-23).
- **Checked:** Free Edition, Databricks CLI v1.32.0, 2026-12-22, two deploys each, next to the correct forms, which deployed and ran.

### `run_job_notebook_params_reference`

A value in a Run Job task's older `notebook_params` field has a dynamic reference, such as `{{job.parameters.env}}`.

- **Severity:** error.
- **Example:** `notebook_params: {env: "{{job.parameters.env}}"}`. Validate passes, then deploy fails with `References can only be used in job parameters.`, even when the reference is correct.
- **Fix:** move all of the task's `notebook_params` to `job_parameters`. A task can't use both.
- **Scope:** references that start with `job.`, `task.`, `tasks.` or `workspace.`, and `{{input}}`, alone or inside other text, in a direct Run Job task or a for-each task's inner one. Reported once per task.
- **Limits:** other text in braces, such as `{{not_a_reference}}`, deploys and is not reported. A misspelled reference (`{{job.nosuch}}`) fails deploy too, with `Invalid reference` instead. `{{ input }}` with a space before the closing braces was not tested and is not reported. Only `notebook_params` is checked: the other older fields (`jar_params`, `python_params`, `spark_submit_params`, `sql_params`) were not tested. When a target sets the task again, it is checked only once that target is picked.
- **Checked:** Free Edition, Databricks CLI v1.32.0, 2026-12-22, two deploys for each form. A plain value deployed and ran, and the child notebook read it.

### `run_job_notebook_params_rejected`

A Run Job task uses the older `notebook_params` field where Databricks refuses it when the job runs.

- **Severity:** error.
- **Example:** `notebook_params: {env: prod}` sent to a job that declares `parameters`. Validate and deploy pass, then the task fails with `Cannot use legacy parameters (notebook_params, ...) because the job has job parameters configured. Use the 'job_parameters' field instead.` With `job_parameters` on the same task, it fails with `job_parameters can not be used in combination with notebook_params.`
- **Fix:** use `job_parameters` only.
- **Scope:** a direct Run Job task or a for-each task's inner one. Reported once per task, and not beside `run_job_notebook_params_reference`, which fails first and has the same fix.
- **Limits:** the job it runs must be in the bundle for its parameters to be known. An empty `notebook_params` is accepted. Only `notebook_params` is checked: the other older fields were not tested. When a target sets the task again, it is checked only once that target is picked.
- **Checked:** Free Edition, Databricks CLI v1.32.0, 2026-12-22, two runs each. `notebook_params` sent to a job without parameters ran, and the child notebook read the value.

### `job_parameter_reference_with_dot`

A `{{job.parameters.…}}` reference has a dot after `parameters.`, such as `{{job.parameters.a.b}}`.

- **Severity:** error.
- **Example:** a job parameter named `a.b`, used as `{{job.parameters.a.b}}`. Deploy fails with `Invalid reference: 'job.parameters.a.b'. 'parameters' is unknown.`, even though the parameter exists, and also when written `{{job.parameters.[a.b]}}`. `{{job.parameters.env.x}}` fails the same way.
- **Fix:** rename the parameter without a dot, for example `a_b`, and use that name in the reference.
- **Limits:** the same fields as `unknown_job_parameter`.

### `job_parameter_in_default`

A job parameter's `default` refers to another job parameter.

- **Severity:** error.
- **Example:** `parameters: [{name: env, default: dev}, {name: copy, default: "{{job.parameters.env}}"}]`. Deploy fails with `Invalid reference in job parameter 'copy': 'job.parameters.env' is not allowed.`, even though `env` exists.
- **Fix:** write the value in the default, or pass it in the task instead. Other references, such as `{{job.id}}`, deploy in a default.

### `dollar_job_parameter_reference`

A job writes a value that Databricks fills in while the job runs as `${...}` instead of `{{...}}`: a job parameter (`${job.parameters.<name>}`), or anything else that starts with `job`, `tasks`, `task` or `input`, such as `${job.run_id}` or `${tasks.load.values.rows}`.

- **Severity:** error.
- **Example:** `base_parameters: {env: "${job.parameters.env}"}` in a job with an `env` parameter. `bundle validate` prints nothing, and deploy fails with `invalid dependency "${job.parameters.env}", no such node ""`. Older Databricks CLIs fail with `Reference to undeclared resource`.
- **Why:** `${...}` is filled in at deploy, and there the CLI knows only `bundle`, `workspace`, `var`, `variables`, `artifacts` and `resources`. It reads any other `${...}` as a link to another bundle resource.
- **Fix:** write `{{job.parameters.env}}`.
- **In a pipeline's `configuration`:** deploy fails the same way, but `{{job.run_id}}` is no fix there: it reaches the pipeline as that text. Write the value itself, or remove the setting (both checked by deploying and running, Databricks CLI v1.34.0, serverless, 2027-01-02, two runs each, [#1531](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1531)).
- **Limits:** jobs and a pipeline's `configuration` only; a `configuration` that is one whole variable isn't read. `$${job.run_id}` is text on purpose and gets nothing. Any other word the CLI doesn't know, such as `${PATH}`, fails deploy too and isn't reported.
- **How it was confirmed:** job parameters were deployed broken and working with Databricks CLI v1.28.0 (direct engine), v1.19.0 and v0.299.0 (Terraform engine) on 2026-11-29, two runs each. They failed in a task parameter, a task `description` and the job `description`, so every text value in a job is checked. `${job.run_id}`, `${tasks.load.values.rows}`, `${task.name}`, `${input}` and `${input.k}` failed the same way with v1.34.0 on 2027-01-01, two runs each, and with v0.299.0 ([#1497](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1497)).

### `pipeline_selection_not_found`

A pipeline task refreshes a table or flow its pipeline doesn't create.

- **Severity:** warning.
- **Example:** `refresh_selection: [orders_silvr]` in a task that runs a pipeline whose SQL creates `orders_silver`. `bundle validate` and `bundle deploy` accept it; the run fails with `INVALID_REFRESH_SELECTION.TABLE_NOT_FOUND` (or `FLOW_NOT_FOUND` for `refresh_flow_selection`). Letter case counts: `ORDERS_SILVER` fails the same way. Only the pipeline's own tables count: a table in the same schema made by another pipeline, or one this pipeline no longer defines but which is still in the catalog, fails too. Checked live with CLI v1.27.0 on 2026-11-24, two runs each. By default a production pipeline retries a failed update 5 times, about 11 minutes in that test, before the task fails; `pipelines.numUpdateRetryAttempts` in the pipeline's `configuration` changes that.
- **Fix:** use the name of a table or view the pipeline creates. For `refresh_flow_selection`, use the full `catalog.schema.flow` name, including for a table's own flow. A short flow name fails the run; a full name works (controlled workspace tests, CLI v1.28.0, 2026-11-25, issue #607). Named flows with no source table, such as `CREATE FLOW seed AS INSERT ONCE INTO t BY NAME SELECT 1 AS id`, count too. The finding suggests a close match when the namespace is known. Table selections (`refresh_selection` and `full_refresh_selection`) can use short names.
- **Checked fields:** `refresh_selection`, `full_refresh_selection` and `refresh_flow_selection`, also in a `for_each_task`'s inner task. Not `reset_checkpoint_selection` yet.
- **Limits:** checked only when the pipeline's data flow lists every name: every source is a local SQL file the inspector read, with no name it could not read. A pipeline with Python sources, a source it doesn't check, a selection written as a variable, or a full name when the pipeline's catalog or schema is a variable, is not judged. With no target picked, neither is a pipeline that every target adds `libraries` to: the CLI joins them to the bundle's (checked by deploying and running, Databricks CLI v1.34.0, 2027-01-01, two runs). Pick a target to check it with that target's files.

### `continuous_pipeline_in_job`

A job task runs a pipeline of the bundle that has `continuous: true`.

- **Severity:** warning.
- **When it fails:** the job run. `bundle validate` and `bundle deploy` pass. Deploy starts the pipeline, which keeps one update running, so the task can't start another: "Pipeline update already in progress." A job with its own `continuous` setting starts again after each failure and keeps failing.
- **Example:** `continuous: true` on pipeline `orders`, and a task with `pipeline_id: ${resources.pipelines.orders.id}`.
- **Fix:** remove `continuous: true` from the pipeline and let the job start it. To keep it running all the time, also make the job continuous. Or keep the pipeline continuous and remove the task.
- **Targets:** the Databricks CLI deploys a pipeline with `continuous: false` where `trigger_pause_status` is `PAUSED`, which `mode: development` makes the default. The structural preview follows each target's mode, presets and own `continuous` value, names the targets where the pipeline stays continuous, or the ones where it does not ("except in") when that is shorter and every target could be judged, and says nothing when there are none. With a target picked, the CLI's own result is used.
- **Checked:** by deploying and running, Databricks CLI v1.33.0, serverless pipelines, 2026-12-23. A job started by hand failed in 5 of 5 runs, and a continuous job kept failing in 2 of 2 deploys. The same jobs on a triggered pipeline ran, and so did the same bundle in development mode.
- **Limits:** only pipelines the task names with `${resources.pipelines.<key>.id}`; a fixed pipeline ID isn't in the bundle. A `continuous` value the files don't settle, such as a variable with no default, isn't judged. A continuous pipeline that someone stopped by hand may let the job start it. Not tested on classic compute.

### `job_only_in_target`

A job is written only under a target, such as `targets.prod.resources.jobs.nightly`, no target is picked, and the inspector couldn't work out what each target deploys, for example because a bundle file couldn't be read. None of the job checks ran on that job. This note says so, so that "not checked" never looks like "no problems". Normally there is no note: the job is checked as its target deploys it, though the graph only draws it once you pick the target.

- **Severity:** note, in the graph's **Not checked** list, the sidebar, the status bar and the command-line tool's output. It is not in VS Code's Problems panel, the YAML file or the review report.
- **Example:** `Job "nightly" is only in target "prod": pick prod to check it.` A job written under several targets gets one note naming them all. The command-line tool says "check it with --target prod." instead.
- **Fix:** pick the target in the graph, or pass `--target` to the command-line tool. The Databricks CLI then adds the job to the bundle and every check runs on it. Nothing needs to change in the bundle.
- **Limits:** a job also written in the bundle's own `resources` gets no note, as it is checked already.

Tasks added only by targets to a job that also exists in the preview get the same note in the same case.

### `alert_column_not_found`

An alert's condition names a column its query doesn't return.

- **Severity:** warning.
- **Example:** `query_text: select 2 as total` with `evaluation.source.name: value`. `bundle validate` and `bundle deploy` accept it. Run as a job's `alert_task`, the task fails after about a minute with `Incompatible type in alert evaluation OR the empty result state is set to ERROR`, which doesn't name the column. On its own schedule, the alert goes to state `ERROR` instead of firing. Checked live with CLI v1.28.0 on 2026-11-29, two runs each.
- **What counts:** letter case (`total` is not `Total`), and only the columns of the last `SELECT`: a column of a `WITH` query that the final `SELECT` renames fails. `t.total` is named `total`, and `2 total` is named `total`.
- **Fix:** use the name of a column the query returns, as it is written there. The finding suggests one when it can.
- **Checked fields:** `evaluation.source.name`, and `evaluation.threshold.column.name` when the threshold is another column.
- **Limits:** judged only when every column the query returns has a name the inspector reads. Not judged: `*`, a column left unnamed such as `count(*)` (Databricks names it `count(1)`), `UNION` and other set operations, pipe syntax, more than one statement, a query or name written with a variable, and alerts set by `file_path` (`.dbalert.json`).

### `alert_file_in_job`

A job's alert step names an alert file in the bundle, so the job may not find it.

- **Severity:** note.
- **When it fails:** the job run. `bundle validate` and `bundle deploy` pass, and the workspace shows the uploaded file as an alert. But the run fails with "Alert with id or folder node internal name '...' not found" until something has read that alert once. After that it runs, also when the file is changed and deployed again.
- **Example:** `alert_task.workspace_path: ./sales.dbalert.json`.
- **Fix:** define the alert in the bundle and use its ID. Both parts are needed: a step that still names the file fails even when the alert is defined.

  ```yaml
  resources:
    alerts:
      sales:
        display_name: Sales
        warehouse_id: ${var.warehouse}
        file_path: ./sales.dbalert.json
    jobs:
      nightly:
        tasks:
          - task_key: check_sales
            alert_task:
              alert_id: ${resources.alerts.sales.id}
              warehouse_id: ${var.warehouse}
  ```

- **Why a note:** the bundle doesn't say whether someone has already opened the alert in the workspace, and then the job runs.
- **Suggested name:** from the file's name. When another resource of the bundle already uses it, `_alert` is added, because the Databricks CLI wants each key used once.
- **Checked:** by deploying and running, Databricks CLI v1.33.0, serverless SQL warehouse, 2026-12-24, in two workspaces. Naming the file failed in 8 of 8 new deploys, and in 8 of 8 with the alert defined too. Using the ID ran in 8 of 8. Reading the alert with `databricks alerts-v2 get-alert` made the job run in 7 of 7. Not tested: whether opening it in the browser does the same.
- **Limits:** only a file in the bundle, and not in a job with a `git_source`. A path whose variable has no value in the files isn't judged with no target picked.

## Compute

### `runtime_end_of_support`

A cluster's `spark_version` is a Databricks Runtime near or past its end of support, or a job's environment uses a serverless environment version that is (#1345).

- **Severity:** note when end of support is within a month, warning once it has passed, or for 10.4 LTS and earlier, which Databricks lists as past end of life.
- **Example:** `spark_version: 13.3.x-scala2.12`. Databricks Runtime 13.3 LTS reached end of support on 2026-08-22. `bundle validate` and `bundle deploy` don't read the version, and the cluster still starts: a job cluster on 12.2 LTS, past end of support since 2026-03-01, ran in a live test with CLI v1.27.0 on 2026-11-23. Databricks no longer fixes the version, security included. At end of life Databricks removes a version and workloads on it fail; it has announced no end-of-life date for 10.5 or later.
- **Serverless example:** `environment_version: "1"`, supported until 2027-03-12. Databricks says existing jobs keep running after that date, without fixes, and that it can remove a version at any time after support ends, without notice; it aims for about six months later. Jobs on a removed version fail. This is from the [environment versions](https://docs.databricks.com/aws/en/release-notes/serverless/environment-version/) page, read 2026-12-29, not from a job run.
- **Targets (#1407):** with no target picked, a cluster is judged as each target deploys it. An old version that every target replaces isn't reported. One that only a target sets is, at the target's line, with the target's name: `Target "prod": Databricks Runtime 12.2 LTS may be past end of support`. A variable that holds the whole cluster (`new_cluster: ${var.my_cluster}`) is read too. Not for serverless environment versions: there, a version that comes only from a target needs the target picked.
- **Fix:** move to a supported long-term support (LTS) version, such as the newest one the finding names. For serverless, set a newer `environment_version` and test the job, as its Python and packages change with it.
- **Checked fields:** `spark_version` in `resources.clusters`, in a job's `job_clusters`, and in a task's `new_cluster`, also a `for_each_task`'s inner task. Photon, ML and GPU versions count as the version they are based on. For serverless, `environment_version` (or `client`, its older name) in a job's `environments`, when a task uses that environment. A value from a variable counts once it resolves.
- **Limits:** the dates come from the [Databricks Runtime release notes](https://docs.databricks.com/aws/en/release-notes/runtime/) and the [end-of-support list](https://docs.databricks.com/aws/en/release-notes/runtime/eos), read 2026-11-24, and from the environment versions page above. They ship with the extension. A weekly check compares them with those pages, so a new version or date reaches the next release; a newer version than your copy of the extension knows isn't judged. `existing_cluster_id`, a version set only by a cluster policy, and pipelines (which use `channel`) aren't checked. For serverless, neither is a version set by a `base_environment`, a `pyproject.toml` or a notebook's own environment, nor an environment whose key is written twice, which deploy refuses (`duplicate_environment_key`).

## Code in notebooks and files

These read the code tasks run. See [Code it reads](#code-it-reads) for which languages and calls are covered.

### `widget_not_set`

A notebook reads a widget that may have no value when it runs as a job: neither the task nor the job passes it, and it has no default. Also reported for a Python read that runs before the notebook creates the widget, by a line or a `%run` below it (job runs, serverless, CLI v1.30.0, 2026-12-05, and classic compute, CLI v1.33.0, 2026-12-24); reads inside a function, branch, loop or `try` aren't generally judged for order. Direct calls to a uniquely bound local widget-reading helper are ordered against widget removal. A creation in a later SQL or Python cell does not cover an earlier read. Also reported for a notebook run with `%run` that reads a widget the `%run` line doesn't pass. Reads by a name known only at runtime, such as `get(name)`, don't hide that notebook's reads by name (checked with job runs on Databricks CLI v1.28.0).

- **Severity:** warning.
- **Example:** `dbutils.widgets.get("run_date")`, with no `run_date` in `base_parameters` or the job's `parameters`. The run fails with "No input widget named run_date is defined". `getArgument("run_date")` and `dbutils.widgets.getArgument("run_date")` fail the same way.
- **Not reported:** `getArgument("run_date", "2024-01-01")`, in either spelling, which returns its second argument when the widget isn't set (checked with job runs on Databricks CLI v1.28.0). A default given by keyword is still reported, as only the positional form was checked. Also not reported for a Python read in a `try` that has an `except`, or in a `with contextlib.suppress(...)`: the author has a plan for a read that fails, and what the `except` catches or does isn't judged (#1454). So a read under an `except` that doesn't help isn't reported either, though the run fails: a missing widget raises `py4j.protocol.Py4JJavaError`, which `except AnalysisException` and `except ValueError` don't catch (job runs on serverless, CLI v1.30.0, 2026-12-06, and classic compute, CLI v1.33.0, 2026-12-24, two runs each). A `try` with only a `finally` is still reported. A read inside a function counts the same way when every use of that function in the same file is a call in such a spot (#1002); a function that is passed around, decorated, a method, `async`, a generator, or defined twice is not followed, and calls from a notebook that runs this one with `%run` are not seen. Also not reported for reads guarded by `if "<name>" in dbutils.widgets.getAll()` or `in dbutils.notebook.entry_point.getCurrentBindings()` (each also with `.keys()`; the latter live, serverless, CLI v1.31.0, 2026-12-11, twice, #1003), or code inside `if False:`. Membership evidence is invalidated by intervening dictionary mutations or widget removal and does not extend into a deferred function body.
- **Defaults:** only a widget created on `dbutils` (`dbutils.widgets.text("run_date", "")`, also through a variable or `self.dbutils`) or with `CREATE WIDGET` in SQL counts. Widgets created in one language's cell (such as Python) also count for reads in another language's cell (such as `%sql`) in the same notebook (checked with job runs on serverless and classic compute, CLI v1.30.0, 2026-12-06). One removed with `remove("run_date")` before it is read doesn't: the read fails with the same error (checked with job runs on Databricks CLI v1.28.0). `removeAll()` is treated the same way. Nothing is said when a call in between may create the widget again (#936): any function or method the notebook defines or imports, a `%run`, a query that creates a widget, and a query that isn't written out in the call, such as `spark.sql(q)`. The inspector doesn't follow what a function does or a variable holds (#1447). One function doesn't count: one that only reads widgets, as the read may be in it.
- **Not checked:** a notebook that creates a widget by a name that isn't a string literal, such as `dbutils.widgets.text(name, default)` in a helper function or a loop, in that notebook or one it runs with `%run`. That widget may be any of the ones it reads, so none is reported, and the file is listed as not checked (#767).
- **Fix:** pass it in the task's `base_parameters` or the job's `parameters`, or give the widget a default in the notebook. When the name is close to one that is passed, the warning suggests it.
- **Passed by a Run Job task (#943):** when a Run Job task in the bundle passes the name to this job, the warning says the widget may come only from that job and shows the line that gives it a default. The value is still missing when the job runs on its own. `job_parameters` count; `notebook_params` count only when the called job declares no parameters and the task sets no `job_parameters`, as the run fails otherwise (checked with job runs on Databricks CLI v1.30.0, 2026-12-08). The `%run` warning and a read before the widget is created keep their usual text.
- **Started with `dbutils.notebook.run` (#936):** also reported, on the call, when the task's notebook starts another notebook of the bundle that reads a widget the call's arguments don't pass, for example `dbutils.notebook.run("./child", 600, {"y": "1"})` where `child` reads `x`. The started notebook is a run of its own: the task's `base_parameters`, the job's `parameters` and the caller's widgets don't reach it. Only a path and a dictionary written out in the call are checked. Arguments built at run time (a variable, `**more`, a key from a variable), a call inside a `try` that has an `except`, and calls in notebooks loaded with `%run` are not. A widget the call does pass is reported too when the started notebook removes it (`remove` or `removeAll`) and then reads it in the same cell, on that read: the passed value is gone there. In a later cell it is back, so a read there isn't reported (Free Edition and a trial workspace, Databricks CLI v1.33.0, 2026-12-23). The calling task fails with "Workload failed, see run output for details", and the started notebook's own run has the reason: "No input widget named x is defined", or `UNBOUND_SQL_PARAMETER` for a SQL notebook. Confirmed by the probe, Free Edition, Databricks CLI v1.32.0, 2026-12-22, 2 runs or more each. The same on classic compute: a widget that isn't passed, one only the task or the caller has, and a call in a `try` (Databricks CLI v1.33.0, 2026-12-24, 2 runs each).

The `%run` child shares widgets already created by its caller and parameters passed to the task. Caller creations below the `%run` do not count. Confirmed with CLI v1.30.0 serverless runs, 2026-12-06, two runs each for caller-created widgets, task base parameters and explicit `%run` arguments. SQL markers after `ELSEIF` also count as reads; two missing-binding runs failed with `UNBOUND_SQL_PARAMETER`, and bound controls succeeded. `VERSION AS OF :v` is recognized as a clause, while `of:field` remains JSON extraction. In two paired serverless runs a missing `v` failed with `UNBOUND_SQL_PARAMETER`; bound and literal-version controls passed. These probes supplied an unrelated parameter to exercise binding, since an empty-widget variant exposed an unreliable serverless parser error or timeout.

### `unused_parameter`

A task passes a parameter that its notebook never reads as a widget. Often harmless, but it can be a typo or a leftover.

- **Severity:** note.
- **Example:** `base_parameters: { layer: raw }`, and the notebook reads no `layer` widget.
- **Fix:** read it in the notebook, or remove it from `base_parameters`.
- **Run Job tasks (#640):** also a key in `job_parameters` that the called job neither declares nor reads: `colour: red` when job `child` has `color`. Every run succeeds, and `color` keeps its default. Letter case counts: `Color` doesn't set `color` either (checked live on serverless, Databricks CLI v1.33.0, two runs each). A key the called job reads without declaring it does arrive, so it gets no note. Nothing is said unless every task of the called job is a notebook in the bundle whose widget reads are all known, and never for a job outside the bundle, a job with a `git_source`, or, in the structural preview, a job whose parameters or tasks a target changes.
- **Suggestions:** a parameter already offered by a missing-widget warning is not reported again here. When no unique spelling is close enough, the unused-parameter note stays visible.
- **Limits:** when the notebook reads widgets by names only known at runtime (a name from a variable, `dbutils.widgets.getAll()`, `dbutils.notebook.entry_point.getCurrentBindings()`, or `dbutils.widgets` passed to other code), the inspector reports [`parameters_not_checked`](#parameters_not_checked) instead.
- **Helper modules (#956):** a parameter read by literal name in a `.py` module the notebook imports counts as read. Imports are followed as a job run finds them (checked live on serverless, Databricks CLI v1.30.0): modules and packages in the notebook's own folder (`import settings`, `from pkg.settings import x`, `from pkg import settings`), relative imports inside a package, and what those modules import, five levels deep. The module's read counts only when it imports `dbutils` from `databricks.sdk.runtime`, or imports `DBUtils` from `pyspark.dbutils` and reads on a value made by `DBUtils(...)`, such as `dbutils = DBUtils(spark)` (#1004; checked live on serverless, Databricks CLI v1.31.0, 2026-12-10, two runs: the module read the task's parameter); a bare `dbutils` or `getArgument` fails the run with a NameError. Not followed, because the run fails: a relative import in the notebook itself, a package at the bundle root from a notebook in a subfolder, and a file with the Databricks notebook header. Installed packages and wheels aren't read.

### `parameters_not_checked`

A task passes parameters to a notebook, and the notebook reads widgets by names only known when it runs, such as `dbutils.widgets.get(name)`, `dbutils.widgets.getAll()`, `dbutils.notebook.entry_point.getCurrentBindings()` (which returns the task's and the job's parameters, as `getAll()` does: live, serverless, CLI v1.31.0, 2026-12-11, twice, #1003), or passing `dbutils.widgets` to other code. Because the inspector cannot match the task's parameters to runtime widget names, it reports this note instead of guessing that those parameters are unused.

- **Severity:** note. Listed under **Not checked** in the graph, the sidebar and the status bar, apart from problems; it is not in VS Code's Problems panel.
- **Example:** `base_parameters: { a: "1", c: "2" }` on a notebook that calls `dbutils.widgets.get(name)`: `Not checked whether the notebook uses "a", "c": it reads widgets by names only known at runtime.`
- **Fix:** check the notebook's runtime widget code by hand to confirm the parameters are used, or read the widgets by literal name. Nothing needs to change if the notebook uses them at runtime.
- **Limits:** parameters already matched by a literal widget read or default in the notebook are excluded from this note. When every task parameter is matched, no note is shown.
- **A pipeline that no job in the bundle runs (#1341):** its SQL reads `:region` and the pipeline's `parameters` don't have it. Whoever starts the pipeline may pass it, so the note says `Not checked whether ":region" gets a value: the bundle doesn't show what starts pipeline "orders".` Add it under the pipeline's `parameters` to give it a value on every run.
- **A widget read that can't be read (#1020):** when the code of a widget read itself doesn't parse, such as `dbutils.widgets.get("catalog_name)` with the quote never closed, the note says so and names the line: `Not checked whether the notebook uses "table_name": line 28 can't be read.` Its step is **Fix this line to check it**. The name in such a read is a guess, so it gets no missing-widget warning and doesn't count as reading a parameter. Only the read's own call is looked at: a Python error elsewhere on the line or in the notebook leaves the read checked as usual. A missing closing `)` hides the call itself, and the read is not seen.

### `parameter_name_case`

A task's `base_parameters` or the job's `parameters` has a name that matches a Python widget the notebook creates or reads apart from letter case: `catalog` for widget `CATALOG`. Widget names are case sensitive, so the parameter doesn't set the widget. The run uses the widget's default instead of the value passed, and nothing fails.

- **Severity:** warning.
- **When it goes wrong:** silently, at run time. Checked with job runs (2 each, Databricks CLI v1.30.0, 2026-12-03): `base_parameters: { catalog: prod }` and a job parameter `catalog` with default `prod` both left `dbutils.widgets.text("CATALOG", "dev")` at `dev`. Spelled `CATALOG`, both set it to `prod`.
- **Example:** `base_parameters: { catalog: prod }`, and the notebook has `dbutils.widgets.text("CATALOG", "dev")` and `dbutils.widgets.get("CATALOG")`.
- **Fix:** rename the parameter to the widget's name, or the widget to the parameter's.
- **Not reported:** when both spellings are passed, so the widget is set. When [`widget_not_set`](#widget_not_set) already suggests the parameter, the case warning is suppressed. Short or ambiguous names can receive both warnings because no suggestion is offered.
- **Limits:** only Python widgets are compared, as only those were checked live; SQL widgets (`CREATE WIDGET`, `:name`) aren't. Not reported when the notebook reads widgets by names only known at run time. A task parameter is shown at its line in the YAML, a job parameter at the widget's read in the notebook, once for each task that runs it.

### `sql_parameter_not_set`

A SQL file run by a SQL file task (`sql_task.file`) uses a parameter that neither the task's `sql_task.parameters` nor the job's `parameters` pass. `bundle validate` and `bundle deploy` succeed. What happens at run time depends on how the parameter is written:

- **`:name`** (a named parameter marker): the run fails with `UNBOUND_SQL_PARAMETER`.
- **`{{name}}` inside quotes**, such as `WHERE d = '{{run_date}}'`: the placeholder is left as written, so the query runs on the text `{{run_date}}`. It can succeed with wrong results and no error.
- **`{{name}}` outside quotes**, such as `FROM {{table_name}}`: the run fails with `PARSE_SYNTAX_ERROR`.

- **Severity:** warning.
- **Example:** `FROM IDENTIFIER(:catalog || '.sales.orders')`, or `WHERE d = '{{run_date}}'`, with no `catalog` or `run_date` in the task's `parameters` or the job's `parameters`.
- **Fix:** pass it in the task's `sql_task.parameters` or the job's `parameters`. Write a `{{name}}` outside quotes, as Databricks adds its own when it fills it in (see [`sql_parameter_quoted`](#sql_parameter_quoted)). When the name is close to one that is passed, the warning suggests it.
- **Limits:**
  - `:name`: only markers in code are read, not `::` casts, JSON paths (`raw:owner`), comments or strings. A JSON column named like a keyword is read as one too: `e.location:city` for any keyword, and without the dot, `comment`, `date`, `location`, `options`, `timestamp` and `timestamp_ntz` (checked on a serverless SQL warehouse, 2026-12-30). Only as a clause of `CREATE`, `ALTER` or `REPLACE TABLE`, as in `LOCATION :path` or `COMMENT :text`, is a parameter read after those six.
  - `{{name}}`: a plain name, which may use `-` and `.`, with or without spaces inside the braces (CLI v1.30.0, 2026-12-05, issue 831). A tab inside the braces, and comments, are not read. Hover a `{{name}}` to see the line as Databricks will run it.
  - Names are case sensitive: `:Catalog` and `{{Catalog}}` are not filled by `catalog`.
  - Legacy `${name}` text is not checked. A parameter the task passes but the file doesn't read is fine and not reported. SQL files from Git are not read.
  - Tested on a serverless SQL warehouse: `:name` with CLI v1.24.0 (2026-11-06); `{{name}}` with CLI v1.27.0 (2026-11-24, issue 484).

**In a pipeline (#1341):** the same mistake in a pipeline's SQL, when a job in the bundle runs the pipeline. `bundle validate` and `bundle deploy` pass, and the run fails with "Found the unbound parameter: region".

- **Example:** `WHERE region = :region` in a pipeline's SQL file, with no `region` in the pipeline's `parameters`, the job's `parameters` or the `parameters` of its pipeline task.
- **Fix:** add the name to one of those three. A value under the pipeline's `configuration` fills `${region}`, not `:region`. Letter case counts: `Region` doesn't fill `:region`.
- **Where it shows:** on the first line that reads the name, once per pipeline. When several jobs run the pipeline, one that doesn't pass the name is enough.
- **When no job in the bundle runs it:** whoever starts the pipeline can pass a value, which the files don't show. This is a note then ([`parameters_not_checked`](#parameters_not_checked)), not a warning.
- **Targets:** with no target picked, each target is checked with the names it gives.
- **Checked:** by deploying and running serverless pipelines, Databricks CLI v1.33.0 on 2026-12-28, two runs per case: SQL files and SQL notebooks, and a value from each of the three places.
- **Limits:** SQL in Jupyter notebooks and in Python isn't read. A name in another letter case on the job or its task wasn't tested and isn't reported. Classic compute wasn't tested. An older Databricks CLI doesn't know `parameters` on a pipeline and drops them. It says "unknown field: parameters", and nothing more is reported then.

### `sql_parameter_quoted`

A SQL file run by a SQL file task puts a `{{name}}` parameter that the task or job passes inside quotes, such as `WHERE region = '{{region}}'`. Databricks fills `{{name}}` in with the value already quoted, so the query becomes `WHERE region = ''emea''` and the run fails with `PARSE_SYNTAX_ERROR`. `bundle validate` and `bundle deploy` succeed.

- **Severity:** warning.
- **Example:** `SELECT '{{run_date}}'`, with `run_date` in the task's `sql_task.parameters`.
- **Fix:** write `{{region}}` without quotes: `WHERE region = {{region}}`.
- **Longer strings:** also reported when the parameter is part of the text, such as `LIKE '%{{name}}%'`: the run fails, and in double quotes it can run with the quotes in the result. Join it with `||` instead. Not reported when the value is empty, which runs.
- **Limits:** `$$` strings were not tested and are not reported. Tested on a serverless SQL warehouse, CLI v1.27.0 (2026-11-24, issue 484) and v1.30.0 (2026-12-05, issue 831).

### `sql_parameter_as_name`

A SQL file run by a SQL file task uses a `{{name}}` parameter where SQL needs a name: a catalog, schema or table. Databricks fills `{{name}}` in with the value in quotes, so `FROM {{catalog}}.sales.orders` becomes `FROM 'main'.sales.orders` and the run fails with `PARSE_SYNTAX_ERROR`, whether or not the parameter is passed. `bundle validate` and `bundle deploy` succeed.

- **Severity:** warning.
- **Reported:** `{{name}}` joined to a name by a dot, spaces or line breaks allowed (`{{catalog}}.sales.orders`, `main . {{schema}}.orders`), inside backticks (`` `{{catalog}}`.sales.orders `` fails with `TABLE_OR_VIEW_NOT_FOUND`, and ``USE CATALOG `{{catalog}}` `` with `` Catalog ''main'' was not found ``; `databricks bundle init default-sql` writes the second since CLI v1.13.0), right after `FROM`, `JOIN`, `INSERT INTO`, `INSERT INTO TABLE`, or `MERGE INTO` (`INSERT INTO {{tbl}}`, `MERGE INTO {{tbl}}`), and after `USE`, `USE SCHEMA` or `USE DATABASE`.
- **Not reported:** `USE CATALOG {{catalog}}` without backticks and `IDENTIFIER({{schema}})`, which take a quoted name and run. A value, such as `WHERE region = {{region}}`, `INSERT INTO workspace.s.t VALUES ({{val}})`, `EXTRACT(YEAR FROM {{day}})` or `a IS DISTINCT FROM {{value}}`.
- **Fix:** write the name with `IDENTIFIER()`: `FROM IDENTIFIER({{catalog}} || '.sales.orders')`, `INSERT INTO IDENTIFIER({{tbl}}) ...`, `MERGE INTO IDENTIFIER({{tbl}}) ...`, or `USE IDENTIFIER({{schema}})`.
- **Limits:** other statements that take a name, such as `CREATE SCHEMA {{schema}}` or `GRANT ... ON {{table}}`, were not tested and are not reported. Checked with job runs on a serverless SQL warehouse, Databricks CLI v1.28.0 (2026-11-26, issue 707) and v1.30.0 (2026-12-06 for `INSERT INTO {{tbl}}` and `MERGE INTO {{tbl}}`): every reported form failed and every form above that is not reported ran, 2 runs each.

### `schema_renamed_in_target`

Task code or a task's parameters write the name of a schema this bundle defines, and a target deploys that schema under another name. The CLI adds the target's name prefix to every bundle schema: development mode makes `sales` into `dev_<you>_sales`, and `presets.name_prefix` adds its own prefix. Only `${resources.schemas.<key>.name}` follows the rename, so a written name points at a schema that may not exist in that target: deploy succeeds and the run fails with `SCHEMA_NOT_FOUND`. Or it may be a different schema with the same name: when another target, such as production, has already deployed the unprefixed name, a development run reads and writes that schema instead of its own.

- **Severity:** warning.
- **Example:** `SELECT * FROM workspace.sales.orders` in a SQL file or `%sql` cell, or `base_parameters: { schema: sales.orders }`, with `resources.schemas.x.name: sales` and a `mode: development` target.
- **Fix:** pass `${resources.schemas.<key>.name}` to the task as a parameter and read it in the code, or use it in place of the written name in YAML.
- **Limits:**
  - With a target picked, the written names come from the structural preview, and the finding shows the name that target creates. It is reported when the target adds something in front of the written name; a target that sets another name for the schema is not reported.
  - In code, a name counts when it sits in the schema's place of a dotted name: the middle of `workspace.sales.orders` (when the catalog matches the schema's catalog or is unknown), the first of `sales.orders`, or the second of `workspace.sales` when `workspace` is the schema's catalog (or the catalog is a variable). Names are read in SQL files and SQL notebook cells (including `%sql`), with SQL table aliases and CTEs skipped. Comments don't count, and neither does a name on its own. Python strings are not checked, including `spark.table(...)` arguments and SQL passed to `spark.sql(...)`; no warning does not establish that Python schema references follow the rename. Widget, secret, task value, and notebook-run checks on `dbutils` calls still apply.
  - In YAML, task parameter values and job parameter defaults are read. Other places, such as a Python task's command-line `parameters`, are not. A dotted value such as `sales.orders` is always read. A bare value such as `sales` may be a label or a folder name, so it counts only when the task's SQL uses that parameter in a schema's place (#1000): `IDENTIFIER(:p || '.orders')`, `IDENTIFIER('main.' || :p || '.orders')` (also with `concat(...)` or `{{p}}`), `USE SCHEMA IDENTIFIER(:p)`, `USE IDENTIFIER(:p)`, `CREATE SCHEMA` or `DROP SCHEMA` with `IDENTIFIER(:p)`, or a legacy `${p}.orders`. A job parameter also counts when a task passes it on, as in `schema: "{{job.parameters.src}}"`. A bare value read only in Python, such as `spark.table(f"{schema}.orders")`, is not reported.
  - With no target picked, the finding names the targets that still have the written name. A target that gives the parameter another value, such as `${resources.schemas.<key>.name}`, isn't named, nor is one that gives the schema another name.
  - A prefix written as a variable, such as `name_prefix: ${var.prefix}`, is filled in for each target. An empty one renames nothing, except in development mode, where the CLI then uses `dev_<you>_`. When the files don't say what it comes to, that target isn't judged until you pick it.
  - Not reported when `experimental.skip_name_prefix_for_schema` is set, or when the schema's name is a variable.
- **Targets checked:** deployed and run on Databricks CLI v0.299.0 and v1.34.0, 2027-01-01, two runs each: a target's own parameter or variable with the reference runs, an empty prefix runs, and a set one, a user's short name or an empty one in development mode fails with `SCHEMA_NOT_FOUND`.

### `task_value_unknown_task`

`dbutils.jobs.taskValues.get(...)` or `{{tasks.<task>.values.<key>}}` reads from a task that isn't in the job. Databricks reports this as an error when the job runs. Written in a task field that `unknown_task_reference` reads, deploy fails instead, so that check reports it (#926).

- **Severity:** warning.
- **Example:** `taskValues.get(taskKey="ingets", key="rows")` in a job whose task is `ingest`.
- **Fix:** use the `task_key` of a task in the same job. When the name is close to one, the warning suggests it.
- **Git:** in a job with `git_source`, references written in the YAML are checked; the task's code comes from Git and is not read.
- **Not reported:** a Python read in a `try` that has an `except`, as for `task_value_key_not_set` (#1372).
- **Limits:** a `{{tasks...}}` in a task's `description` is not read: Databricks doesn't fill it in, and a task named there that doesn't exist deploys and runs (live, Databricks CLI v1.30.0, 2026-12-08).

### `task_value_not_upstream`

A task reads a value from a task that doesn't run before it, so the value may not be set yet. Without a `default`, the task then fails with `No task values with key "rows" were found`. On serverless, Databricks may run the failed task again by itself, and by then the value can be there, so the same job may pass one day and fail the next (Databricks CLI v1.33.0, 2026-12-24).

- **Severity:** warning.
- **Example:** `report` reads from `ingest`, and `ingest` is not in `report`'s `depends_on`, directly or through another task.
- **Fix:** add the task to `depends_on`.
- **For-each tasks:** a read by the inner task's key needs the for-each task in `depends_on`.

### `task_value_from_other_branch`

A `{{tasks.<task>.values.<key>}}` written in the YAML reads from a task that waits on one outcome of an if/else condition, while the reading task waits on the other outcome of the same condition. When the reading task runs, the other task was skipped and set no values.

- **Severity:** warning.
- **When it fails:** validate and deploy pass. With `run_if: ALL_DONE` the reading task fails: `Task value referenced by 'tasks.producer.values.ready' was not found`, and the run fails. Confirmed by the probe, Free Edition, Databricks CLI v1.30.0, 2026-12-08, 2 runs; with the producer on the same branch it runs.
- **Fix:** read the value from a task that runs on the same branch, or before the condition.
- **Limits:** only outcomes written directly in each task's `depends_on` are compared, not ones reached through other tasks. Reads in notebook or Python code are not checked.

### `task_value_from_condition_task`

A `{{tasks.<task>.values.<key>}}` written in the YAML reads from an if/else condition task. A condition task runs no code, so it sets no values.

- **Severity:** warning.
- **When it fails:** validate and deploy pass; the reading task fails when the job runs: `Failed to resolve references: Task value referenced by 'tasks.up.values.ready' was not found`. Confirmed by the probe, Free Edition, Databricks CLI v1.30.0, 2026-12-08, 2 runs.
- **Fix:** read the value from the task that sets it. A condition's `{{tasks.<task>.result_state}}` can still be read.
- **Limits:** reads in notebook or Python code (`dbutils.jobs.taskValues.get`) are not checked.

### `task_value_from_run_job_task`

A task reads a task value from a Run Job task, which has none (#1404). A value set inside the job it runs stays in that job.

- **Severity:** warning. `bundle validate` and `bundle deploy` pass, then the run fails: "Task value referenced by 'tasks.load.values.rows' was not found.", or in code `No task values with key "rows" were found`.
- **Example:** `rows: "{{tasks.load.values.rows}}"`, where `load` is a `run_job_task`. Also `dbutils.jobs.taskValues.get(taskKey="load", key="rows")`.
- **Fix:** save the value to a table or file in the job that `load` runs, and read it from there.
- **Not reported:** a read in code with a `default`, or in a `try` that has an `except`. With `default=` the read gave the default.
- **Checked:** Databricks CLI v1.34.0, serverless, 2026-12-30, two runs of each.
- **Limits:** a Run Job task inside a for-each task isn't checked.

### `task_value_from_disabled_task`

A `{{tasks.<task>.values.<key>}}` written in the YAML reads from a task with `disabled: true`. A disabled task is skipped and sets no values.

- **Severity:** warning.
- **When it fails:** validate and deploy pass. With `run_if: ALL_DONE`, the reading task fails: `Failed to resolve references: Task value referenced by 'tasks.producer.values.ready' was not found`, and the run fails. With the default `run_if`, Databricks disables the reading task and everything after it, and the run succeeds. Confirmed by the probe and by hand, Free Edition, Databricks CLI v1.30.0, 2026-12-08, 2 runs each. The [docs](https://docs.databricks.com/aws/en/jobs/disabled-tasks) say the same for an if/else condition.
- **Fix:** enable the task, or stop reading its value.
- **Limits:** reads in notebook or Python code (`dbutils.jobs.taskValues.get`) are not checked: they weren't tested live.

### `task_value_key_not_set`

A task reads a key that the other task's code never sets. Databricks reports a missing key as an error when the job runs. A Python setter inside a literal `if False` or `elif False` body does not count. Other conditions may run and are not evaluated.

- **Severity:** warning.
- **Example:** `get(taskKey="ingest", key="row_count")`, while `ingest` only sets `rows`.
- **Fix:** set the key in that task, or read the key it sets.
- **For-each tasks:** values set inside a for-each loop are read by the inner task's key, as a list with one item per iteration ([For each docs](https://docs.databricks.com/aws/en/jobs/tasks/for-each)). After a for-each task `loop` whose inner task `inner` sets `result`, `get(taskKey="loop", key="result")` fails the run with `No task values with key "result" were found`, and `get(taskKey="inner", key="result")` works. `{{tasks.loop.values.result}}` in the YAML fails the same run with `Task value referenced by 'tasks.loop.values.result' was not found`, and `{{tasks.inner.values.result}}` works (checked with job runs on Databricks CLI v1.28.0). A read by the loop's key is reported, with the inner task's key as the suggestion.
- **Own values:** a task reading its own key, `get(taskKey="<its own key>", key=...)`, fails the same way when its code never sets that key (checked with job runs on Databricks CLI v1.28.0).
- **Files the code imports (#1263):** a key set in a `.py` file of the bundle that the task's notebook or Python script imports counts as set (checked with job runs on serverless, Databricks CLI v1.33.0, 2026-12-25, two runs). So does a key set in a file which that file imports. When the inspector can't tell which keys such a file sets, it says so with a [`check_incomplete`](#check_incomplete) note instead of this warning: the file builds the key's name or hands `dbutils` to other code, or the code changes where Python looks for modules, such as `sys.path.append(...)`.
- **Read in a `try` (#1372):** not reported when the `try` has an `except`. `with contextlib.suppress(...)` counts too, and so does a function whose every use in the file is a call in such a spot. What the `except` catches or does isn't judged (#1454). A missing key and a task that isn't in the job both raise `ValueError` (job runs on serverless, Databricks CLI v1.34.0, 2026-12-30, two runs), so a read under `except KeyError` fails and isn't reported.
- **Limits:** only checked when all of that task's code was read, with no `%run` and no key known only at runtime. A read with a default is not reported. Reads inside a for-each task's own inner task are not checked. Installed packages and wheels are not read, so a key that only one of them sets is still reported. Values that an imported file reads are not checked.

### `task_value_not_primitive`

An if/else condition's `left` or `right` is a `{{tasks.<task>.values.<key>}}` that holds a list or dictionary. A condition compares only a number, text or true/false.

- **Severity:** warning.
- **When it fails:** validate and deploy pass; the condition fails when the job runs: `Failed to resolve references: The "left" operand of the if/else condition is a task value that is not primitive (numeric, string or boolean)`. Confirmed by the probe, Free Edition, Databricks CLI v1.32.0, 2026-12-22, 2 runs each for a loop of two items, a loop of one item, a dictionary and a list. A number, and text that holds JSON, ran.
- **Two cases:** a value set inside a for-each loop, which Databricks collects into a list with one item per iteration; and a value the task's code sets to a dictionary or list written in the call, such as `dbutils.jobs.taskValues.set(key="counts", value={"rows": 1})`.
- **Fix:** set the one value to compare under its own key, and read that. For a loop, add a task after it that reads the list and sets a single value.
- **Limits:** a value built any other way (a variable, a function call) is not checked, nor is a key also set to something else, nor a reference with text around it.

### `secret_scope_name_mismatch`

Code reads a secret using a secret scope's resource key from the bundle instead of the scope's name, which may fail at runtime.

- **Severity:** warning.
- **Example:** `dbutils.secrets.get(scope="app_secrets", ...)`, where `resources.secret_scopes.app_secrets` has `name: prod-app-secrets`.
- **Checked calls:** `dbutils.secrets.get`, `getBytes` and `list` in Python, the SDK's `secrets.get_secret`, `secret()` and `try_secret()` in SQL, and `{{secrets/<scope>/<key>}}` in cluster settings. Also a scope the code reads from a notebook parameter, by that parameter's value in the bundle: a job parameter's over the task's own.
- **Fix:** use the scope's `name`.
- **Limits:** a scope with that name that exists outside the bundle is fine.
- **Name from a variable:** a scope's `name: ${var.scope_name}` is compared by its value for the target shown, as Databricks knows the scope (#959). When the value can't be filled in (no default, a lookup, or a value set only at deploy), the warning isn't given for that scope. A read that is right for one target and wrong for another isn't flagged.

### `run_target_not_found`

A notebook task's notebook runs another notebook with `%run` or `dbutils.notebook.run`, and the path doesn't lead to a notebook the bundle deploys. `bundle validate` and deploy pass, and the job fails when it runs: `Notebook not found` for `%run`, `Unable to access the notebook` for `notebook.run`.

Checked by running a job on a serverless workspace (Databricks CLI v1.24.0), one task per case. A notebook runs with or without its extension in the path (`./helper` or `./helper.py`), from `./` or `../`, including a SQL or `.ipynb` notebook. These fail, and each gets this finding:

- nothing at the path (with a "Did you mean" when a notebook in that folder has a close name);
- a plain file without the Databricks notebook header, which deploys as a file;
- a folder;
- a path whose upper and lower case don't match the file's (`./Helper` for `helper.py`): the workspace tells them apart, even on a computer whose disk doesn't.

A notebook that exists but that `bundle deploy` doesn't upload, for example because `.gitignore` matches it, gets [`excluded_from_sync`](#excluded_from_sync) instead.

The `%run` lines of notebooks loaded with `%run` are checked too (#935), each from the folder of the notebook it is written in: `%run ./util` in `src/lib/helper.py` loads `src/lib/util.py`, not `src/util.py`. Checked by deploying and running (Free Edition, Databricks CLI v1.32.0, 2026-12-22, two runs each): a typo, a notebook present only in the first notebook's folder, a plain file, and a typo two notebooks down all failed with `Notebook not found`. The typo fails the same way on classic compute (Databricks CLI v1.33.0, 2026-12-24, two runs). The finding is on the line in the notebook that holds it.

- **Severity:** error.
- **Example:** `%run ./shared/helpers`, with no `shared/helpers.py` (or `.sql`, `.scala`, `.r`, `.ipynb`) next to the notebook.
- **Fix:** point it at a notebook in the bundle, with a relative path (`./name` or `../folder/name`).
- **Limits:** only paths written out as relative paths are checked, with or without quotes (`%run "./helper"`). Absolute workspace paths (`/Workspace/...`), bare names, and paths built at run time (`dbutils.notebook.run(name, ...)`, f-strings) aren't. Neither are relative paths that leave the bundle folder (`%run ../../../env_config` from `src/helper/`): they lead to a notebook in the workspace that the bundle doesn't deploy, which the local files can't show (#768). Such a `%run` is listed under "Not checked" as one the widget check couldn't follow, unless a notebook is at that path on this computer; a `dbutils.notebook.run` isn't listed. With `sync.paths` reaching above the bundle folder, a missing notebook in those synced folders isn't reported either. A `dbutils.notebook.run` inside a notebook loaded with `%run` isn't checked: which folder it starts from wasn't tested. Jobs with a `git_source` aren't checked.

### `run_shares_cell`

A cell starts with `%run` and has more text below it. Databricks reads the whole cell as the `%run` command, so even a comment or a second `%run` fails.

- **Severity:** error.
- **When it fails:** validate and deploy pass; the run fails with `Failed to parse %run command`. Confirmed by the probe, Free Edition, Databricks CLI v1.32.0, 2026-12-22, 2 runs each for code, a comment and a second `%run` below it, and for a Jupyter cell. The same on classic compute (Databricks CLI v1.33.0, 2026-12-24, 2 runs each).
- **Example:** `# MAGIC %run ./helper`, then `x = 1` on the next line, with no `# COMMAND ----------` between them.
- **Fix:** put the `%run` in a cell by itself.
- **Text above `%run`, even a comment:** the cell runs, so it gets no error. Widgets that notebook creates are lost, though: reading one in a later cell fails with "No input widget named w is defined". That read gets [`widget_not_set`](#widget_not_set), unless the task or job passes the widget. Confirmed by the probe `run_text_above_loses_widgets`, same CLI and date, 2 runs each, and on classic compute (Databricks CLI v1.33.0, 2026-12-24, 2 runs). When the task's notebook is a `.py` file, only a `.py` helper was tested, so others are not reported.
- **The notebook's saved environment (#1371):** Databricks saves it in a `.py` notebook as a `# /// script` block between the header and the first cell. It isn't part of that cell: a `%run` or `%sql` right below it works as it does without it, and code below that `%run` in the same cell fails (job runs on serverless, Databricks CLI v1.34.0, 2026-12-30, two runs each). Every check on notebook cells skips the block.
- **Text above `%run` in a Jupyter notebook:** the notebook it names never runs, and the task goes on without an error (`run_text_above_loses_widgets`, Free Edition and a trial workspace, Databricks CLI v1.33.0, 2026-12-23). A widget read that relied on it gets `widget_not_set`. Variables and functions it would have defined are missing too, which isn't reported. A blank line above `%run` changes nothing.
- **Limits:** Python notebooks only (`.py` and `.ipynb`). A line that starts with `$` is not reported, as `%run` takes `$name="value"`.

### `warehouse_notebook_not_sql`

A notebook task runs on a SQL warehouse (`warehouse_id`), and its notebook has a cell that isn't SQL.

- **Severity:** error.
- **Example:** a `.py` notebook with Python code and `notebook_task.warehouse_id`. Validate and deploy pass; the run fails with `Unsupported cell during execution. SQL warehouses only support executing SQL cells.`
- **Fix:** rewrite the cell in SQL, or remove `warehouse_id`.
- **Checked:** serverless SQL warehouse, CLI v1.31.0, 2026-12-11, two runs each. These fail: Python code, a cell holding only a comment or a string, `%python`, `%sh`, `%pip` (as `Workload failed`), a `%run` of a Python notebook, and `.ipynb`. These run: SQL, empty cells, titled `%sql` and `%md` cells, and (CLI v1.30.0, 2026-12-08) a Python notebook whose cells are all `%sql` or `%md`. So does one with a saved environment above its first `%sql` cell (CLI v1.34.0, 2026-12-30, #1371).
- **Limits:** one finding per task, on the first such cell. Scala and R cells are not checked, nor notebooks from Git.

### `pipeline_setting_not_set`

A pipeline's code reads a setting that its `configuration` doesn't have.

- **Severity:** warning.
- **What happens:** `bundle validate` and `bundle deploy` pass. In Python the run fails with `SQL_CONF_NOT_FOUND`. In SQL the setting becomes empty text, so the run can succeed with wrong data.
- **Example:** `spark.conf.get("source_table")` in Python, or `WHERE region = '${region}'` in SQL, in a pipeline whose `configuration` has neither. Letter case counts: `Region` doesn't set `region`.
- **Fix:** add the name under the pipeline's `configuration`, or give a Python read a default: `spark.conf.get("source_table", "orders")`. Bundle variables such as `${var.catalog}` are only filled in YAML files. To use one in SQL, add `catalog: ${var.catalog}` under `configuration` and read `${catalog}`.
- **Where it shows:** on the first line that reads the name, once per pipeline. A source used by several pipelines is checked for each.
- **`SET` in SQL:** `SET region = 'eu';` above the read in the same file doesn't fill `${region}` in a serverless pipeline, so that is reported too. A `SET` anywhere else, or on classic compute, wasn't tested, so its name is left out.
- **Checked:** by deploying and running serverless pipelines, Databricks CLI v1.32.0 on 2026-12-22 and v1.33.0 on 2026-12-24, at least two runs per case, each with a working control.
- **Python reads that count:** at the top of a file, or directly in a function that defines a table or view (`@dp.table`).
- **Not reported in Python:** a read with a default, in a `try`, a branch, a loop or a `with`, or in any other function, such as a helper that a table calls. The inspector doesn't follow which functions call each other, so it says nothing there, though the run may fail (#1446). A name built at run time.
- **Not reported in either language:** names Databricks sets itself, such as `pipelines.id` and anything under `spark.`. A name that any source of the pipeline, or a local module it imports, sets with `spark.conf.set`.
- **Not judged at all:** a pipeline with its own `clusters`, whose `spark_conf` may set names. One with a source the inspector can't read, such as a workspace path. One whose code sets a name built at run time. One whose `configuration` isn't fully written in the files. One whose code imports a package that neither the bundle nor Databricks compute has, as that package may set any name (#1395). One whose code uses `spark.conf` in any way other than calling it, such as `c = spark.conf`.
- **Targets:** with no target picked, each target is checked with the names it sets.
- **Limits:** `${name}` inside `spark.sql("...")` isn't read. A setting that a package on Databricks compute makes isn't seen. Classic compute wasn't tested.

## Bundle configuration

### `missing_bundle_name`

`databricks.yml` has no `bundle: name:`, so `bundle validate` with a target and `bundle deploy` fail. The Databricks CLI needs the name to make a target's deploy folder, `.bundle/<name>/<target>`, and stops with "bundle name not defined". An empty `databricks.yml` has the same problem.

- **Severity:** error.
- **Example:** a `databricks.yml` with `targets:` and `resources:`, but no `bundle:`.
- **Fix:** add a name, for example `bundle: name: my_bundle`.
- **Limits:** not reported for a target that sets its own `bundle: name:` or `workspace: root_path:`. The CLI deploys those and only warns that the name is not set. With a target selected, the CLI's own message is shown instead.

### `empty_bundle_name_in_root_path`

`workspace: root_path:` uses `${bundle.name}`, but the bundle has no name, or `name: ""`. The Databricks CLI makes that part of the path empty, so `.bundle/${bundle.name}/${bundle.target}` becomes `.bundle//dev`, which the workspace stores as `.bundle/dev`. Every bundle with no name and the same `root_path` deploys to that one folder. A deploy there can delete the resources another bundle deployed, and the CLI still reports success. With `name: ""` the CLI prints no warning at all.

- **Severity:** warning.
- **Example:** no `bundle: name:`, and `root_path: /Workspace/Users/${workspace.current_user.userName}/.bundle/${bundle.name}/${bundle.target}`.
- **Fix:** add a name, for example `bundle: name: my_bundle`.
- **Limits:** only `${bundle.name}` is checked, not other variables that may be empty. Bundles that share a folder for another reason, or that are deployed from other machines or CI, are not compared.

### `wheel_artifact_without_build`

A `whl` artifact in a project with `pyproject.toml` leaves both `build` and `files` empty. Databricks falls back to `python setup.py bdist_wheel`, and the project has no `setup.py`.

- **Severity:** error.
- **Fix:** add an explicit build command, such as `build: uv build --wheel`. For a wheel built before deploy, declare it with `files`.
- **Checked:** CLI v1.28.0, 2026-11-26, two runs each. The default build failed during deploy when Python could not open `setup.py`. The explicit `uv build --wheel` control deployed and ran.
- **Limits:** the inspector checks for the two files in the artifact's local build directory. It leaves unresolved paths and early build hooks alone. When targets differ, the preview names the targets it can confirm inherit the broken settings. Select an overriding target to check its effective settings.

### `unresolved_variable`

A `${var.*}` reference names a variable the bundle doesn't declare under `variables`, or a field its value doesn't have. Or a target's own `variables` sets a variable the bundle doesn't declare.

- **Severity:** error.
- **When it fails:** `bundle validate` with a target stops: "reference does not exist: ${var.name}". It names only the first one, and no line. For a target that sets an undeclared variable: "variable name is not defined but is assigned a value". Other targets still work, so this often shows first when production is deployed.
- **Where:** tasks, and every other setting the CLI fills variables in: other job settings, pipelines and other resources, `workspace`, `run_as`, `permissions`, `presets`, `artifacts`, `sync`, a script's `env`, and a variable's own default. What a target writes is read too.
- **Example:** `owner: ${var.ownr}` in a job's `tags`, with `owner` under `variables`. The fix suggests `${var.owner}`.
- **Fix:** declare the variable, or correct the name in the reference. When the variable is declared but its value uses one that has no value (`a` defaults to `${var.b}`), the finding names `b`.
- **Targets:** outside tasks, the finding names the targets it fails when that isn't all of them. A target that gives the same setting a plain value replaces the reference. A list item, an empty mapping or `null` doesn't.
- **Set by a target:** `warehous_id: abc` under a target's `variables`, with `warehouse_id` declared. The target stops even when nothing uses the variable, whatever its value, and also when the names differ only in letter case. A target can't declare a variable of its own. When a setting uses the undeclared variable too, it is listed there, with the targets that set it.
- **Through another variable:** with `cluster: ${var.small}`, a resource can use `${var.cluster.node_type_id}`, so that isn't listed. Inside another variable, or in a setting outside `resources` such as `workspace.root_path`, the Databricks CLI stops: "expected a map to index". That is listed (checked by deploying, Databricks CLI v0.299.0 and v1.34.0).
- **No name:** a bare `${var}` is listed too, as the Databricks CLI crashes on it. Write the variable's name, or `$${var}` to keep the text (Databricks CLI v1.15.0 or later).
- **Checked:** 49 bundles, each validated with two targets on Databricks CLI v0.299.0 and v1.34.0. The CLI compatibility workflow repeats them.
- **Limits:** variables that refer to each other in a loop get [`variable_reference_loop`](#variable_reference_loop) instead, not this finding too. A declared variable with no default and no value isn't reported in the structural preview. Once a target is picked, the Databricks CLI reports it itself: "no value assigned to required variable" (checked by deploying, Databricks CLI v1.28.0). Values from `BUNDLE_VAR_<name>`, `--var` or `.databricks/bundle/<target>/variable-overrides.json` aren't seen in the structural preview. A name that holds another reference, such as `${var.catalog_${bundle.target}}`, is filled in from the inside out, as the CLI does, so whether that variable exists is only judged with a target picked (checked by deploying, Databricks CLI v1.34.0). An item past the end of a list, such as `${var.regions[9]}`, is listed though validate passes: the CLI leaves the text as written.

### `variable_reference_loop`

Variable values refer to each other in a loop, or a variable refers to itself, so the Databricks CLI can never work out their values. It fails a target even when nothing uses the variables. The inspector follows each `${var.*}` in the defaults and in each target's overrides, field by field, as the CLI does: `a.x: ${var.b}` with `b: ${var.a.x}` is a loop, while `a.y: ${var.b}` with `b: ${var.a.x}` is not when `a.x` is a plain value.

- **Severity:** error. A warning when the loop passes through a whole complex value (`${var.a}` where `a` is a mapping or list): the CLI then stops after 11 rounds with `Variables references are too deep` instead of failing, and the `${var.*}` text may stay in what it deploys.
- **Example:** `catalog: ${var.env_catalog}` and `env_catalog: ${var.catalog}`. `bundle validate` and deploy fail with `cycle detected in field resolution: variables.catalog.default -> var.env_catalog -> var.catalog -> var.env_catalog` (CLI v1.24.0). The finding names every variable in the loop, appears at each one's value, and says which targets fail: a target's override can make a loop, or break one.
- **Fix:** give one of the variables in the loop a value that doesn't refer back.
- **Limits:** reported in the structural preview only; with a target picked, the CLI's own error shows. A `BUNDLE_VAR_<name>` environment variable, `--var` or `variable-overrides.json` can set one of the variables and break the loop, which the inspector doesn't see.

### `resource_key_has_dot`

A resource key has a dot or a `[` in it. From Databricks CLI v1.33.0, `bundle validate` and `bundle deploy` stop on it with a target. Before v1.33.0, `bundle validate` accepts it, and `bundle deploy` stops before it creates or updates any resource: not the dotted one, nor any other in the bundle. On a bundle deployed before, those versions upload the bundle's files first, so existing jobs run the new code with their old settings.

- **Severity:** error.
- **Example:** `resources: jobs: nightly.load:` or `resources: jobs: load[0]:`.
- **Fix:** use letters, digits, `_` or `-` in the key, such as `nightly_load`, and update any `${resources.jobs.nightly.load...}` references. For `load[0]`, the suggested name is `load_0`.
- **Checked:** by deploying, with a control key that deploys. Databricks CLI v0.299.2 and v1.17.0 with the Terraform engine stop with "Invalid resource name". The direct engine crashes on v0.299.2, v1.17.0 and v1.28.0, for a job, a pipeline and a schema key. On v1.28.0, adding a dotted key to a bundle deployed before: the files uploaded, the existing job kept its old name, and a run of it returned the new code (#577). On v1.32.0, twice each: dotted volume, secret scope and dashboard keys, and a job key `a[0]`, crash deploy after `Validation OK!`, and the control resource is not created (#1091). On v1.33.0, twice each: `validate -t` stops with `resource key "a.b" must not contain "." or "["` for a dotted key and for `a[0]` (databricks/cli#8109). The inspector lists the mistake once, in place of the CLI's own line.
- **Limits:** keys written through a YAML merge (`<<`) are found, but the finding goes on `databricks.yml`. A key with `*` is not this finding: from CLI v1.32.0 validate rejects it, and the inspector shows that error with a target.

### `internal_resource_set`

The bundle sets a resource group the Databricks CLI only writes for itself, such as `internal_immutable_snapshots`. `bundle validate` and deploy stop with "Internal resources cannot be set in bundle configuration".

- **Severity:** error.
- **Example:** `resources: internal_immutable_snapshots: { immutable: { bundle_id: 123 } }`.
- **Fix:** remove the group.
- **Limits:** Databricks CLI v1.16.0 and later. An older CLI doesn't know these groups: it warns "unknown field" and drops them. Like every check from here to `script_env_reference_not_resolved`, and the two on secrets after them, it comes from a check the CLI only runs once it has picked a target, so the structural preview, which validates with no real target, never sees the CLI's own message. With a target picked, the CLI's message shows instead.

### `resource_not_defined`

A resource key has nothing under it, so `bundle validate` and deploy stop with "job nightly is not defined" (or pipeline, and so on).

- **Severity:** error.
- **Example:** `resources: jobs: nightly:` with nothing after `nightly:`, often a half-written resource.
- **Fix:** add the resource's settings under the key, or remove the key.
- **Targets:** a target can supply the settings, so with no target picked the finding names the targets that don't, and there is none when they all do (checked by deploying, Databricks CLI v0.299.0 and v1.34.0, 2027-01-01).
- **Limits:** only resources the bundle itself defines; a target that overrides a resource with nothing is not checked.

### `variable_in_auth_field`

A workspace setting that configures sign-in, such as `workspace.host` or `workspace.profile`, uses `${...}`. The CLI reads these before it resolves variables, so it warns "Variable interpolation is not supported for fields that configure authentication", and then uses the text as written. For `host` that stops `bundle validate` and deploy, however you sign in: with a profile, "the host in the profile doesn't match the host configured in the bundle (${var.host})" (Databricks CLI v1.33.0, 2026-12-24).

- **Severity:** warning.
- **Example:** `workspace: host: ${var.host}`, in the bundle or in a target.
- **Fix:** write the value itself, or leave the field out and set its environment variable, such as `DATABRICKS_HOST`.
- **Limits:** the fields the CLI checks: `host`, `profile`, `auth_type`, `metadata_service_url`, `client_id`, `google_service_account`, the `azure_*` fields, `account_id` and `workspace_id`.

### `variable_in_bundle_name`

`bundle.name` uses `${...}`. The name is part of the folder each deploy keeps its state in, so a name that changes can deploy the same bundle twice, or leave resources behind on `bundle destroy`. The CLI warns "Please do not use variable interpolation in the name of your bundle".

- **Severity:** warning.
- **Example:** `bundle: name: ${var.name}`.
- **Fix:** write the name itself.

### `bundle_reference_not_filled_in`

A bundle variable, `bundle.target` or `bundle.name` is in brackets the Databricks CLI doesn't fill in. It fills in only `${var.region}`, with no space inside. `{{...}}` is for a job's own values, such as `{{job.parameters.region}}`.

- **Severity:** warning.
- **Example:** `base_parameters: { region: "{{var.region}}" }`. `bundle validate` and `bundle deploy` pass, and the notebook gets the text `{{var.region}}`. In a setting that needs a real value, such as a path or an ID, a later step may fail.
- **Fix:** write `${var.region}`. The quick fix does it for every one in the setting.
- **Written as:** `{{var.region}}`, `${{var.region}}` and `${var.region }`, each with or without spaces.
- **Where:** any setting the CLI fills variables in, also one a target writes, and a variable's own value.
- **Checked:** Databricks CLI v1.33.0, 2026-12-27, serverless, two runs each: five ways to write it wrong, for a variable and for `bundle.target`. Each time the notebook got the text as written. With `${var.region}` it got the value.
- **One finding per mistake:** when another finding already quotes the text, such as a file that isn't found or a schema name with a dot, that one gets this fix.
- **Limits:** only a variable the bundle declares, `bundle.target` and `bundle.name`. Other names may belong to a template of your own, and `{{workspace.id}}` is a value Databricks fills in. Not reported: a script's `content`, a variable's `description`, text escaped with a second `$`, and, with no target picked, a bundle with Python `mutators`, which can change settings before deploy.

### `resource_reference_not_found`

A setting refers to a resource the bundle doesn't have, such as `${resources.pipelines.sale.id}` when the pipeline's key is `sales` (#1431).

- **Severity:** error. `bundle validate` passes, also with a target; `bundle deploy` stops: "refers to resources.pipelines.sale, which is not defined in the bundle configuration".
- **Example:** `pipeline_task: { pipeline_id: ${resources.pipelines.sale.id} }`.
- **Fix:** correct the type or the key, or add the resource to the bundle, in a file `include` loads.
- **Did you mean:** a key of that type one letter off, or the type in the plural: `resources.pipelines` for `resources.pipeline`. The quick fix changes it.
- **Checked settings:** every setting of a resource: tasks, parameters, tags, descriptions, permissions, a volume's schema, an environment's dependencies. A value from a variable is checked once a target is picked, on the line that uses the variable.
- **Targets:** a resource that only another target has doesn't count. With no target picked, the finding names the targets it fails. A target that replaces the value isn't one of them, also in its own version of a task, job parameter, job or pipeline cluster, or app resource, which the CLI merges by name (#1453; checked for a task and a job parameter by deploying, Databricks CLI v0.299.0 and v1.34.0, 2027-01-01, two runs each).
- **Checked:** deploys on Databricks CLI v1.34.0, serverless, 2026-12-30, two runs each, and one each on v1.17.0 and v0.299.0, which word the error differently.
- **Limits:** only settings of resources are checked, not a target's own `cluster_id`. A Run Job task's `job_id` has its own finding, `run_job_unknown_job`. A bundle with Python that can add resources (`python:`) isn't checked, as the inspector never runs it. A setting that doesn't exist on a resource the bundle has, such as `${resources.jobs.nightly.idd}`, is left to `bundle validate`, which reports it from v1.33.0.

### `invalid_engine`

`bundle.engine` is set to something the CLI doesn't know, so `bundle validate` and deploy stop with `invalid value "drect" for bundle.engine`.

- **Severity:** error.
- **Example:** `bundle: engine: drect`.
- **Fix:** use `direct`, or leave `bundle.engine` out. Before Databricks CLI v1.20.0, `terraform` is valid too.

### `terraform_engine_removed`

`bundle.engine` is `terraform`, which Databricks CLI v1.20.0 removed. `bundle validate` and deploy stop with "the Terraform deployment engine has been removed in Databricks CLI v1.20.0".

- **Severity:** error.
- **Example:** `bundle: engine: terraform`, in the bundle or in a target.
- **Fix:** change it to `direct`, or leave `bundle.engine` out. A bundle deployed with Terraform may need migrating first; see the Databricks CLI release notes for v1.20.0.
- **Limits:** Databricks CLI v1.20.0 and later, and when the CLI's version can't be read. Older CLIs deploy with Terraform.

### `terraform_setting_has_no_effect`

`bundle.terraform` is set, which does nothing since Databricks CLI v1.20.0 removed the Terraform engine. The CLI warns "bundle.terraform is deprecated and has no effect".

- **Severity:** warning.
- **Example:** `bundle: terraform: { exec_path: /usr/local/bin/terraform }`.
- **Fix:** remove `bundle.terraform`.
- **Limits:** Databricks CLI v1.20.0 and later, and when the CLI's version can't be read.

### `script_no_content`

A script under `scripts:` has no `content`, so `bundle validate` and deploy stop with "Script hello has no content".

- **Severity:** error.
- **Example:** `scripts: hello: { content: "" }`.
- **Fix:** add the commands to run under `content:`, or remove the script.

### `variable_in_script_content`

A script's `content` uses `${...}`, which the CLI doesn't allow there, because the shell has its own `${...}`. `bundle validate` and deploy stop with "Found ${bundle.name} in script hello.content".

- **Severity:** error.
- **Example:** `scripts: hello: { content: echo ${bundle.name} }`.
- **Fix:** set the value under the script's `env:`, for example `env: { NAME: ${bundle.name} }`, and use `$NAME` in the content.
- **Limits:** from Databricks CLI v1.15.0, `$${...}` is an escaped literal and fine. An older CLI still reads `$${HOME}` as `${HOME}` and rejects it, and so does this check.

### `script_env_reference_not_resolved`

A script's `env:` uses a value the CLI hasn't worked out when scripts run, such as `${resources.jobs.nightly.id}`. Only `${bundle.*}`, `${workspace.*}` and `${var.*}` are. `bundle validate` and deploy stop with "cannot be used in scripts.hello.env.JOB_ID".

- **Severity:** error.
- **Example:** `env: { JOB_ID: ${resources.jobs.nightly.id} }`.
- **Fix:** use a `bundle`, `workspace` or `var` value, or read the ID in the script itself.
- **Limits:** Databricks CLI v1.8.0 and later. An older CLI doesn't know `env:` in a script: it warns "unknown field" and drops it.

### `invalid_app_name`

An app's `name` that Databricks doesn't accept. `bundle validate` passes, and `bundle deploy` fails with "App name must contain only lowercase letters, numbers, and dashes", "App name must be between 2 and 30 characters" or "App name must not start or end with a dash".

- **Severity:** error.
- **Example:** `name: my_app`, or a name longer than 30 characters.
- **Fix:** use 2 to 30 lowercase letters, numbers and dashes, with no dash at the start or end.
- **Quick fix:** yes, when the file writes the whole name: `my_app` becomes `my-app`. A name that is too long gets none, as cutting it would pick a name for you.
- **Wrong brackets:** only `${...}` is filled in here, so `{{var.shop}}` stays as text and the name is refused. When the bundle has that variable, the quick fix writes `${var.shop}`; `{{bundle.target}}` and `{{bundle.name}}` work the same way. Any other `{{...}}` gets no quick fix.
- **Targets:** the finding names the targets it holds for when that isn't all of them. When a variable gives each target a different wrong name, the finding lists them.
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: `My_App`, 31 characters, one character and a dash at the end all fail. A 30-character name that starts with a digit deploys.
- **Limits:** with a reference the files don't fill, such as `my_app-${workspace.current_user.short_name}`, only the text around it is checked, so a name that gets too long once it is filled in isn't reported until a target is picked. Whether the name is already taken isn't checked.

### `invalid_schema_name`

A schema's `name` with a space, a dot, a slash or a control character. `bundle validate` passes, and `bundle deploy` fails with "Valid names cannot contain spaces, periods, forward slashes, or control characters".

- **Severity:** error.
- **Example:** `name: main.sales`. The catalog goes in `catalog_name`, and `name` is only `sales`.
- **Fix:** write the schema's own name, with `_` for a space.
- **Quick fix:** yes, when the file writes the whole name: `main.sales` becomes `sales`. A variable in the wrong brackets, `{{var.sales}}`, becomes `${var.sales}`, as for [`invalid_app_name`](#invalid_app_name).
- **Targets:** as for [`invalid_app_name`](#invalid_app_name).
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: a space, a dot and a slash fail. Capitals and dashes deploy.
- **Limits:** only the characters the error names are checked. The catalog's name isn't. With a development target picked, the name shown starts with the prefix the CLI adds, such as `dev_ana_`.

### `invalid_volume_name`

A volume's `name` with a space, a dot, a slash or a control character. `bundle validate` passes, and `bundle deploy` fails with the same words as for a schema.

- **Severity:** error.
- **Example:** `name: raw files`.
- **Fix:** write the volume's own name, with `_` for a space. The catalog and schema go in `catalog_name` and `schema_name`.
- **Quick fix:** yes, when the file writes the whole name: `raw files` becomes `raw_files`. A variable in the wrong brackets, `{{var.raw}}`, becomes `${var.raw}`, as for [`invalid_app_name`](#invalid_app_name).
- **Targets:** as for [`invalid_app_name`](#invalid_app_name).
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: a space, a dot and a slash fail. Capitals, dashes, `@` and accents deploy.
- **Limits:** only the characters the error names are checked.

### `pipeline_schema_and_target`

A pipeline sets both `schema` and `target`. They are the new and the old name for the same setting, and Databricks takes only one, even when both have the same value. `bundle validate` passes, and `bundle deploy` fails with "only one of target or schema can be specified".

- **Severity:** error.
- **Example:** `schema: sales` and `target: sales` in one pipeline.
- **Fix:** keep `schema` and remove `target`.
- **Targets:** a bundle target that adds the second one is found too, and named.
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: different values and the same value both fail. `schema` alone, and `schema` with `target: ""`, deploy.
- **Limits:** not reported when either value comes from a variable the files give no value.

### `serverless_pipeline_clusters`

A pipeline has `serverless: true` and also sets `clusters`. `bundle validate` passes, and `bundle deploy` fails with "You cannot provide cluster settings when using serverless compute".

- **Severity:** error.
- **Example:** `clusters` in the pipeline, and `serverless: true` in one target.
- **Fix:** remove `clusters`: Databricks manages a serverless pipeline's compute. To use your own clusters, remove `serverless: true`.
- **Targets:** a target's `clusters` are added to the pipeline's own, so `clusters: []` in a target doesn't take them away. The finding names the targets it holds for.
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: a cluster with a size, a cluster with only a label, and `serverless: true` set in the target all fail. An empty `clusters: []`, and no `clusters`, deploy.
- **Limits:** not reported when `serverless` comes from a variable the files give no value.

### `serverless_pipeline_edition`

A pipeline has `serverless: true` and also sets `edition` to `PRO` or `CORE`. `bundle validate` passes, and `bundle deploy` fails with "You must use the Advanced edition when using serverless compute" (#1416).

- **Severity:** error.
- **Example:** `edition: PRO` in the pipeline, and `serverless: true` in one target.
- **Fix:** remove `edition`, or set it to `ADVANCED`. To keep the edition, remove `serverless: true`.
- **Targets:** what a target sets counts, and so do its variables. The finding names the targets it holds for when that isn't all of them.
- **Checked:** by deploying with Databricks CLI v1.34.0, two runs each: `PRO`, `CORE`, `pro` in lower case, and `serverless: true` set in the target all fail. `ADVANCED`, `advanced` and no `edition` deploy.
- **Limits:** not reported when `edition` or `serverless` comes from a variable the files give no value. A name that isn't an edition, such as `GOLD`, isn't reported either; deploy refuses it with the list of editions.

### `invalid_schedule`

A schedule isn't written the way Databricks takes it (#1432). Databricks uses Quartz cron, which starts with the seconds and has a `?` for the day that isn't set.

- **Severity:** error. `bundle validate` passes, also with a target; `bundle deploy` fails: "Invalid quartz_cron_expression".
- **Example:** `quartz_cron_expression: "0 8 * * *"`, the usual cron for 08:00 every day. Databricks takes `0 0 8 * * ?`.
- **The two rules:** 6 or 7 parts (seconds, minutes, hours, day of month, month, day of week, and a year or not), and `?` for exactly one of day of month and day of week. So `0 0 8 * * *` is refused too, and `0 0 8 1 * MON`.
- **Fix:** the finding gives the same times as Databricks takes them when there is one way to write them, with a quick fix. Days of the week are given by name, as the usual cron counts Sunday as 0 and Quartz as 1: `1-5` becomes `MON-FRI`.
- **Past the end of the week (#1438):** Quartz's week ends on Saturday, and its [documentation](https://www.quartz-scheduler.org/api/2.3.0/org/quartz/CronExpression.html) warns about ranges that go past the end. So `5-7` becomes the list `FRI,SAT,SUN`, and every day of the week, such as `0-7`, becomes `* * ?`.
- **When nothing is suggested (#1438):** a day of month and a day of the week together, days as numbers in a schedule that has the seconds (`0 0 8 * * 1-5` may mean Monday to Friday, and Quartz reads it as Sunday to Thursday), and a number or step Quartz doesn't have, such as hour `24` or `*/60` minutes.
- **Checked settings:** a job's `schedule`, each `schedule` in its `triggers` list, and an alert's `schedule`.
- **Checked:** Databricks CLI v1.34.0, serverless, 2026-12-30, two deploys of each form. The 5-part form also on v1.17.0 and v0.299.0. The forms the fix suggests deploy. Databricks also refused hour `24`, minute `60`, day `0` and `32`, month `13`, and the steps `*/60`, `*/24`, `*/32` and `*/13` (Jobs API, serverless, 2026-12-30).
- **Limits:** nothing else in the expression is checked, such as a day of the week `0`, which Databricks refuses as well. A schedule with a variable whose value isn't known isn't judged, nor one in a `.dbalert.json` file or on a quality monitor.

### `read_write_endpoint_exists`

A read-write endpoint in `postgres_endpoints` for a Lakebase branch this bundle creates. Every new branch comes with a read-write endpoint called `primary`, and so does the `production` branch of a new project. A branch can have only one, so `bundle validate` and `bundle plan` pass, and `bundle deploy` fails with "read_write endpoint already exists", after the project and its branches are created.

- **Severity:** warning. `replace_existing` only matters when the endpoint is first created, so a bundle that is already deployed can work without it. It would still fail on a new target.
- **Example:** `endpoint_id: main-rw` with `endpoint_type: ENDPOINT_TYPE_READ_WRITE`.
- **Fix:** set both `endpoint_id: primary` and `replace_existing: true`, to take over the endpoint that is there. One without the other fails too.
- **Targets:** what a target sets on the endpoint, its branch or its project counts, and so do its variables. The finding names the targets it holds for when that isn't all of them.
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: another ID, `primary` alone, `replace_existing: true` alone, another ID on `production`, and a second read-write endpoint on a branch all fail. Both settings together deploy, and so does a later change to that endpoint without `replace_existing`. Read-only endpoints deploy.
- **Limits:** only for a branch in this bundle, or `production` of a project in it, named with `${resources...}`. Not for a branch made from a snapshot, which wasn't tested, or a setting whose variable has no known value.

### `unknown_served_entity`

A route in a model serving endpoint's `traffic_config` names a served entity the endpoint doesn't have (#1525). `bundle validate` passes; `bundle deploy` is refused.

- **Severity:** error.
- **Example:** `served_entity_name: frist` where the entity's `name` is `first`: `Served entity "frist" may not exist. Did you mean "first"?` Deploy fails with "Traffic Config needs to include traffic for all served entities in the served entities list".
- **Fix:** use the `name` of one of the endpoint's `served_entities`.
- **Checked:** by deploying with Databricks CLI v1.34.0 (2027-01-01, two runs each), with `served_entity_name` and the older `served_model_name`.
- **Limits:** not checked when an entity has no `name`, as Databricks then gives it one. No finding for a name that differs only in letter case. An entity that no route names isn't reported.

### `unknown_app_resource`

An app's environment variable takes its value from a resource the app doesn't have (#1528): `value_from` under `config.env` in the bundle, or `valueFrom` in the app's `app.yaml`. `bundle validate`, `bundle deploy` and `bundle run` pass, and the app starts without the variable.

- **Severity:** warning. An app that needs the variable crashes at startup; another one runs with the wrong settings.
- **Example:** `value_from: my-warehous` in an app whose resource is `my-warehouse`: `App resource "my-warehous" may not exist, so WH may not be set. Did you mean "my-warehouse"?`
- **Fix:** use the `name` of one of the app's `resources`.
- **Checked:** by deploying and starting an app with Databricks CLI v1.34.0 (2027-01-01, two runs each), both ways of writing it.
- **Limits:** only when the bundle lists the app's `resources`; otherwise they can have been added in the workspace. When the bundle has a `config` for the app, `app.yaml` isn't read. No finding for a name that differs only in letter case, or while one of the names isn't known.

### `alert_empty_result_unknown`

An alert with `empty_result_state: UNKNOWN`, which says what the alert becomes when its query returns nothing. The bundle schema lists `UNKNOWN`, so `bundle validate` and `bundle plan` pass, and `bundle deploy` fails with "contains UNKNOWN in evaluation empty result state".

- **Severity:** warning. An alert that was deployed with `UNKNOWN` before Databricks refused it couldn't be tested, and may still work while nothing in it changes.
- **Example:** `empty_result_state: UNKNOWN` under the alert's `evaluation`, or `"empty_result_state": "UNKNOWN"` in the alert's `.dbalert.json` file.
- **Fix:** use `OK`, `TRIGGERED` or `ERROR`, whichever an empty result should mean for this alert. Without the setting, an empty result counts as `ERROR`. There is no quick fix, as only you know which one is right.
- **Alert files:** the finding is on the alert's `file_path` line and names the file to change.
- **Targets:** what a target sets on the alert counts, and so do its variables. The finding names the targets it holds for when that isn't all of them.
- **Checked:** by deploying with Databricks CLI v1.33.0, two runs each: `UNKNOWN` fails in the YAML and in an alert file, also when it changes an alert that was deployed with `OK`. `OK`, `TRIGGERED`, `ERROR`, an empty value and no value deploy. So does `unknown` in lowercase, which the CLI itself warns about.
- **Limits:** not for a setting whose variable has no known value. In the structural preview, also not for a target that names another alert file, an `evaluation` that is one variable, or a file over 1 MB.

### `secret_value_not_variable`

A secret under `resources: secrets:` has its value written in the file, a value that isn't text, or no value. The CLI only accepts a variable reference, so the secret is never stored in plain text, and stops with "Secret value must be a variable reference" or "Secret value must be a string".

- **Severity:** error. A note when every target sets a `value` of its own: the CLI checks only the value a target ends up with, so nothing fails, but the text is still in the file (checked by deploying, Databricks CLI v1.34.0, 2027-01-02, two runs, [#1530](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/1530)).
- **Example:** `value: my-api-key`, or no `value:` at all.
- **Fix:** use `value: ${var.my_secret}` with a variable that has no default, and pass it at deploy with `--var` or `BUNDLE_VAR_my_secret`.
- **Limits:** Databricks CLI v1.12.0 and later. An older CLI doesn't know secrets: it warns "unknown field" and drops them. The CLI hides secret values in its output, so the value is read from the YAML as written, in the bundle and in each target.

### `secret_variable_has_default`

A secret's value is a variable that has a value in the bundle, a `default` or a target's value. That value is in the file as plain text. For `${var.api_key}` the CLI stops with "Variable used for secret value must not have a default value". The full configuration references `${variables.api_key.default}` and `${variables.api_key.value}` can resolve to the same plaintext value without that CLI error (v1.28.0); the inspector reports them too. Secrets defined only under a target are checked as well.

- **Severity:** error.
- **Example:** `value: ${var.api_key}` with `variables: api_key: { default: my-api-key }`, or a target that sets `api_key`.
- **Fix:** remove the default and any target's value, and pass the variable at deploy with `--var` or `BUNDLE_VAR_api_key`.
- **Limits:** Databricks CLI v1.12.0 and later, as for `secret_value_not_variable`. A value the CLI obtained outside the bundle, without a default or target value in its files, is not reported as plaintext in the repository.

### `cli_diagnostic`

An error or warning from the Databricks CLI's own `bundle validate`, passed through as the CLI wrote it. One note says more than the CLI's own line: for a file named for one resource, such as `evidence.volume.yml`, it first says what the CLI found there, more than one volume or another type of resource. One is left out: from v1.20.0, the CLI warns when it is more than six months old itself, which isn't about the bundle. Of a message with several lines, the first sentence is shown. The rest is left out, because it can name who is signed in (#1419).

- **Severity:** as the CLI reports it.
- **Fix:** follow the CLI's message.

### `unknown_or_deprecated_field`

The CLI reports a field it doesn't know, or one that is deprecated, for your CLI version.

- **Severity:** as the CLI reports it, usually a warning.
- **Example:** a misspelled field such as `notebok_task`.
- **Fix:** remove or rename the field. A field from a newer CLI version may need a CLI update.

### `unknown_task_type`

A task type the inspector doesn't recognise. It does not mean the task is invalid: the graph shows it without type-specific details.

- **Severity:** note. Listed under **Not checked** in the graph, the sidebar and the status bar, apart from problems; it is not in VS Code's Problems panel.
- **Fix:** nothing needed. If it is a newer task type, the inspector may not support it yet.

### `git_source_not_recommended`

A task's `source` doesn't fit its job's `git_source`, so `bundle validate` passes and deploy refuses the task. Two cases:

- **`source: GIT` in a job with no `git_source`.** Deploy fails with "source is set to GIT but no git_source settings are provided". This often happens after removing `git_source` from a job. The path is still checked as a local file, as the CLI reads it.
- **`source: WORKSPACE` with a relative path in a job with `git_source`.** The CLI rewrites no task path in such a job, so `../src/etl.py` reaches Databricks as written. Deploy fails with "Only absolute paths are currently supported" (notebook and SQL file tasks) or "Relative paths are only supported when source is set to GIT" (Python file tasks), even when the file is on disk (checked by deploying, Databricks CLI v1.27.0). A path from a variable is left alone, as it may resolve to a `/Workspace` path.

- **Severity:** error.
- **Fix:** for `source: GIT`, keep the code in the bundle (omit `source`, or use `WORKSPACE`), or add `git_source` to the job. For `source: WORKSPACE`, use a path from `/Workspace`, or remove `source: WORKSPACE` to read the path from the job's Git repository.

### `unused_ignore_comment`

A `# dabi-ignore` or `# bundle-inspector-ignore` comment hides nothing: with no target picked, the line it covers has no warning. A target may still need the comment. See [Ignoring a warning](usage.md#ignoring-a-warning).

- **Severity:** note. Nothing fails.
- **Example:** `# dabi-ignore` above `notebook_path: ../src/etl.py`, after `src/etl.py` was added.
- **Fix:** pick each target and check again. If the line has no warning on any of them, remove the comment, or move it to the line with the warning or the line right above that one.
- **Why a note:** a target can change what a line gets in many ways, such as development mode, a preset or a variable (#1445). Only checking with that target shows it.
- **Limits:** not said with a target picked, in a bundle where a target sets its own `resources`, `sync` or `artifacts`, under `targets:`, on a line that uses a variable, in a file no task runs or one outside the bundle folder, or when part of a task that uses the file is under **Not checked**.

### `inspector_check_failed`

The inspector failed while building the bundle's findings. A failed check does not mean that the bundle is clean.

- **Severity:** error.
- **Example:** a checker throws after a previous check found problems. The Problems panel keeps those earlier findings with an **Out of date:** prefix and adds one error at the bundle file. Old quick fixes are removed.
- **Fix:** check the bundle again. A successful retry replaces the old findings. If the error persists, report it with the extension and CLI versions.
- **Limits:** results are published only for the newest requested check of each bundle. An older CLI or file scan cannot replace newer findings or revive a removed bundle. Failed checks are not recorded as complete findings for copied reviews or progress tracking.

## Code it reads

Checks on code (secrets, widgets, task values) read **Python and SQL**:

- `.py` and `.sql` files, Jupyter notebooks (`.ipynb`), and Databricks source-format notebooks.
- `%python` and `%sql` cells inside a notebook of the other language, each read in its own language. Code on the same line, `%sql SELECT :env`, is read too, as Databricks runs it (#1406; checked with job runs of `.py`, `.sql` and `.ipynb` notebooks, Databricks CLI v1.34.0, serverless, 2026-12-30, two runs each). Python that starts a block there, such as `%python try:`, is not.
- `dbutils` wherever it can be traced: `dbutils` itself (also as `self.dbutils`), a variable assigned from it, `DBUtils(spark)` or `get_dbutils(spark)`, imports under another name, and the Databricks SDK (`WorkspaceClient().dbutils`, `w.secrets.get_secret(...)`). Variables holding part of it are followed too, in the order the file assigns them: `w = dbutils.widgets`, `tv = dbutils.jobs.taskValues`, and a single method such as `read = dbutils.widgets.get`, then `read("run_date")`. A call on something that can't be traced, such as a function parameter named `d`, isn't counted; a widget read there makes the inspector say it couldn't check that notebook.
- Python is read with a full Python parser ([tree-sitter](https://tree-sitter.github.io/)), so strings, comments, f-strings and calls over several lines are read as Python reads them. A file with a syntax error is still read; calls in the broken part may be missed.

**Scala and R files are read for `dbutils` calls only**, written as they are in Python (`dbutils.widgets.get("x")`), and `%run` lines. Other code in them isn't read. `%scala` and `%r` cells inside a Python or SQL notebook are skipped. Markdown cells and other magic cells (`%md`, `%sh`) are not code and are skipped too. In a Python notebook, Python below `%pip` in the same cell is read, as it runs; a `%run` there isn't read (checked with job runs of `.py` and `.ipynb` notebooks, Databricks CLI v1.34.0, serverless, 2026-12-30).

**`%run` notebooks are read** for a task's widgets and secrets, up to five levels deep. A secret scope such a notebook doesn't name shows as set at run time, without the parameter it comes from. Task values in them aren't read.

**Modules a notebook or file imports aren't read.** With `from utils import get_password` in a notebook, a secret, widget or task value used only inside `utils.py` isn't checked, and isn't listed under **Not checked** below. Such a module gets `dbutils` by importing it (`from databricks.sdk.runtime import dbutils`) or from the notebook as an argument: used without either, the run fails with `NameError: name 'dbutils' is not defined` (checked with job runs on Databricks CLI v1.28.0).

**Not checked.** Copied reviews and the command-line tool list these, so "No issues" doesn't hide them:

- code outside the bundle (the workspace, a volume, DBFS or cloud storage) or in the job's Git repository;
- the code inside a Python wheel, a JAR, a `spark_submit` task or a dbt project;
- R and Scala files, read for `dbutils` calls only;
- a `%run` the widget check couldn't follow;
- widgets read by names set at run time.

A path set by a variable and a file that couldn't be read are findings already (`path_not_checked`, `file_scan_failed`), so they aren't listed again. A pipeline's copied review also lists the sources and code its data flow doesn't read, and says when it was read from Python, which is only the best the code shows.

## Inspection coverage notes

- With no target picked, every check runs on the bundle as each of its targets deploys it, with the target's own settings merged in and the variables the files give a value filled in, without signing in. A finding shows if at least one target has the problem. One that only some targets have starts with their names: `Target "prod": File not found`. So a mistake that only `prod` has is found, and a wrong value that every target replaces isn't reported.
  - If a target's version can't be worked out, for example because a file can't be read, the bundle is checked as it is written.
  - What only a sign-in tells, such as a `lookup` or your user name, isn't filled in. Pick a target to check what depends on it.
- Parameter lists and maps supplied by complex variables are resolved when their value is known. If parameter names depend on an unresolved value or target, parameter-read checks are listed as not checked; pick a target to check them.
- Sync patterns are joined to the folder of the YAML file defining them, as the CLI does once a target is picked. A `!` pattern in a file below the bundle root becomes, for example, `resources/!../src/a.py`, which no longer re-includes the file (checked with a deploy and a job run on CLI v1.30.0, 2026-12-06), so it is read that way. If target sections change sync settings, excluded files are listed as not checked in the preview; pick a target to check them.
- Passing `dbutils` or its task-values API to an external helper leaves the helper's task-value keys unknown; missing-key checks are listed as not checked rather than guessing that no key is set.
- A validation timeout is a setup failure in the CLI (exit 3), in both the structural preview and a real-target check. So is a sign-in that doesn't work, such as `github-oidc` in a workflow without `id-token: write`, or a token and a service principal both set: it says nothing about the bundle (checked with 14 sign-in methods, Databricks CLI v0.299.0 and v1.34.0, 2026-12-30). An official CLI development build reporting `v0.0.0-dev` is not rejected as an obsolete release.
