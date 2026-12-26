# Setup and usage in detail

[Back to the README](../README.md)

## Requirements

The inspector runs `databricks bundle validate`, so it needs the [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install) installed and on your `PATH`, or set with the `databricksBundleInspector.cliPath` VS Code setting. The legacy `databricks-cli` pip package is a different tool and doesn't work.

If the CLI can't be found, the inspector says why (not installed, a wrong `cliPath`, or the legacy package on your `PATH`) and links to the install steps for your OS. If it is there but takes more than 15 seconds to start, the inspector says that instead, and **Try Again** checks once more. **Locate CLI…** lets you pick the CLI file instead: it is checked, then saved as `databricksBundleInspector.cliPath`.

Tested with Databricks CLI `v0.299.0` and newer. With an older CLI the inspector still runs, but shows a warning, because results may be incomplete. A weekly check runs the inspector against the latest CLI release, so changes in its output are caught soon after they ship. The same weekly check compares the Databricks [pipeline SQL reference](https://docs.databricks.com/gcp/en/ldp/developer/sql-ref) with a saved copy, because the inspector reads pipeline SQL itself.

When `databricks` on VS Code's `PATH` doesn't work, the inspector also tries, in this order:

1. every other `databricks` on that `PATH`, for when the first one is something else, such as a legacy pip package older than 0.17.8 (from 0.17.8 the legacy package hands over to the Databricks CLI by itself when both are on the `PATH`);
2. on Windows, the `Path` Windows has stored for you and for the system, read with `reg.exe` (read only). An install adds its folder there, but VS Code only reads it when it starts;
3. the CLI the [Databricks extension](https://marketplace.visualstudio.com/items?itemName=databricks.databricks) ships, if you have it.

Each one is checked with `databricks --version` before it is used. So on Windows a WinGet install works without restarting VS Code. On macOS and Linux, restart VS Code if the install added a new folder to your `PATH` (for example a first-time Homebrew install). Setting `databricksBundleInspector.cliPath` to the CLI's full path always works without a restart.

## Usage

Open a folder containing a `databricks.yml` or `databricks.yaml` file. That is all it takes to get the checks: the extension starts by itself, checks the bundles in the folder, and lists what it finds in the **Problems** panel. It checks again each time you save. It opens no panel and shows no messages while doing so.

A folder with many bundles gets its first 10 checked on open (the ones closest to the top of the folder first). The others are checked when you save their `databricks.yml` or a file it includes. Bundles inside `node_modules`, `.git`, `.databricks`, `.venv`, `venv`, `site-packages`, `.tox` and `__pycache__` are skipped. A bundle made while the folder is open shows up on its own. On Linux, VS Code can miss a bundle file written the instant its folder is made (a `cp -r` of a bundle folder missed about 1 in 50 to 200 times in testing); **Check All Databricks Bundles Again** searches the open folders and finds it.

To see the graph:

1. Open the bundle file, or a resource file it loads through `include` (for example `resources/etl_job.yml`).
2. Click **Open Graph** (the cube and magnifier button in the editor title bar), or right-click and choose **Open Graph**. In the Explorer, right-click a `databricks.yml` or `databricks.yaml` file for the same, without opening it first. In the Command Palette it is **Databricks Bundle Inspector: Open Graph**.

The graph opens in a new editor panel, on the [bundle overview](#bundle-overview). From a resource file, it opens on the job your cursor is in, otherwise the file's first job. With the cursor in a pipeline, or in a file with only pipelines, it opens on the overview with that pipeline selected. A resource file gets the button once the bundle has been checked, which happens when the folder opens; a file `include` doesn't load gets none. It refreshes automatically when you save a file the bundle uses and keeps the job you selected.

A job's graph opens fitted to the panel, so every task is in view, and fits again when the panel changes size, such as when the task details close. It never zooms in past full size, or out so far that task names can't be read: a job too big for that opens at its first task, and the minimap in the corner shows the rest. Once you drag or zoom, the view stays where you put it until you click a task or open another job.

Drag the line between the drawing and the side panel to make the panel wider or narrower. In a narrow tab, where the panel is under the drawing, the same line makes it higher or lower. Your size is remembered for every bundle, and the [Bundle Changes](#bundle-changes) tab uses it too. The drawing always keeps some room, so in a small tab the panel may be smaller than you made it. Double-click the line for the normal size. With the keyboard, press Tab until the line is blue, then use the arrow keys.

In a job's graph, a task with an error has a red border, and one with only warnings an amber border. The badge on a task shows the icon of its worst problem, as in the Problems panel (a circled X for an error, a triangle for warnings), and counts all its problems, including a for-each task's inner task, so the tasks add up to the **Issues** count and the notes beside it. Point at it for the counts in words, such as *1 error, 2 warnings*. Boxes on the bundle overview and search results show the same badge.

A **note** is worth a look but often fine, so the graph never counts it as an issue. The header's **Issues** switch counts errors and warnings, with the number of notes beside it in blue. The Issues list puts notes after the issues, under their own **Notes** heading. A task's details show `1 note` as its own chip and list notes under **Notes**, apart from the **Issue Summary**. This matches the status bar and the sidebar (`1 problem, 12 notes`).

Lines between tasks are grey. An if/else task has a **True** and a **False** exit, and each branch line starts at its own. A line with a wrong or missing outcome is dashed and red, starts at a crossed ring, and a wrong one reads **Invalid**. Select a task and its own lines, in and out, turn blue.

The dropdown in the graph's header lists the bundle's **Jobs**, then the **Pipelines** that have a data flow page, then each **Lakebase** project's branches page.

#### Pipelines

Select a pipeline on the [bundle overview](#bundle-overview) to see its details in the side panel, all from its YAML:

- **Run by**: each job in this bundle with a `pipeline_task` that points at it, and the task, with how that job starts in the same few words as its box (`Every day`, `Continuous`); nothing when the job has no schedule or trigger. Click one to select that job. Jobs outside the bundle that run it aren't known.
- **Writes to**: the pipeline's `catalog` and `schema` (or the older `target`). Databricks puts tables there unless the code names another catalog or schema.
- **Settings**: **Serverless** when `serverless: true`; **Continuous** when `continuous: true` or a continuous job runs it, else **Starts when its job runs** when a job in this bundle runs it, else **Triggered**; and **Development mode** when `development: true`. **Channel** when the bundle sets it. A pipeline has no schedule of its own: the job that runs it decides when.
- **Code**: each entry in `libraries`, with its problem directly under it. A source with no problem is marked only when it is **No files** (a folder pattern that matches nothing) or **Not checked** (a workspace path, a variable, or a pattern the inspector doesn't read). Click a path to open the file, or its location to open the YAML line.
- **Uses**: the secret scopes found in its `.py`, `.sql` and `.ipynb` sources and cluster settings, and a schema it names with `${resources...}`.
- **Data flow**: for a pipeline with SQL or Python sources, how many tables and views they create and read from outside, and **Open data flow**. From Python it says it is **the best we can see from the code**.
- **Configuration**: how many keys the pipeline's `configuration` sets, on one line. Click it to see each key and value, resolved for the picked target; it stays open as you go from one pipeline to the next. Copy review leaves these values out.
- **Compute**: the clusters' worker and driver types and number of workers, the `edition`, and whether Photon is on. A `maintenance` or `updates` cluster's rows say so, as in **Maintenance workers**.
- **Alerts**: who is emailed when an update succeeds or fails, or a flow fails.
- **Runs as**: the user, service principal or group. This and each opened section name the YAML fields they come from, such as `clusters` or `run_as`; click one to open its line.
- **Also set**: every other field the bundle sets on the pipeline, such as `environment` or `permissions`, and `clusters` when they set more than Compute shows. `libraries` is there too when it has an entry **Code** can't show, such as a Maven package. Click one to open its line.

The **data flow** page is read from the pipeline's `.sql` files and its Python files and notebooks, without running them. Open it from **Data flow ›** on the pipeline's box, from its details, or from the dropdown. Each table, view and flow they create is a box, with a link to the line that creates it; each table it reads is a line into it. Tables and files from outside the pipeline are dashed, on the left of what they feed. When one of them is spelled almost like a table the pipeline creates, its box asks **did you mean orders_clean?**: `bundle validate` and `bundle deploy` accept a wrong name, and the run then fails, or quietly reads an old table that has that name (live, Databricks CLI v1.33.0, 2026-12-24). It asks only when the name points at the pipeline's own catalog and schema, every table the pipeline creates is known, and no other pipeline in the bundle creates a table with that name. It is a hint on this page, never a problem. A `${key}` in a name is filled from the pipeline's `configuration` when the bundle gives it. A name the inspector cannot read, such as one set by a setting the bundle does not give, is listed under **could not be read** with its file and line, and never guessed. Point at a box to light what it reads and what reads it. The syntax follows the Databricks [pipeline SQL reference](https://docs.databricks.com/gcp/en/ldp/developer/sql-ref) and [pipeline Python reference](https://docs.databricks.com/aws/en/ldp/developer/python-ref).

Python can name its tables while it runs, so from Python the page says at the top that it is the best we can see from the code, and that some tables or links may be missing:

- **Read:** names written out, a function's own name, constants, settings the pipeline's `configuration` gives, and text joined from those. Local modules the sources import are read too, and what a table reads is followed through the project's own functions.
- **name set at run time**: the name is shown as its code, such as `orders_{region}`, for a table created in a loop or by a function that is given the name. One box may be many tables, so it isn't in the count, which says **may create more**.
- **may read more**: the table's code calls something the bundle doesn't have, or reads a name that is only set at run time. Point at the box to see which.
- **could not be followed**: lines that may create tables out of sight, such as a package that isn't in the bundle or a `%run`, each with its file and line.

No check uses the tables this page reads from Python, so one it misses is never reported as a problem.

Source scans follow the bundle's upload rules: dot-prefixed SQL files and folders are read when they are uploaded, and files excluded by `.gitignore` or `sync.exclude` do not supply tables, reads or secrets. `sync.include` can restore a gitignored source; `sync.exclude` still wins. Upload filtering is not applied when `sync.paths` moves the sync root outside the bundle, which is not modelled. If a source folder cannot be read, an error names it and the data flow says it is incomplete. Missing-table checks wait until the source set can be read.

A job's graph doesn't show a pipeline's tables; its pipeline task's **Pipeline** row selects the pipeline on the overview.

#### Lakebase projects

A Lakebase project (`postgres_projects`) is one box on the [bundle overview](#bundle-overview), with how many branches it has. Its branches, endpoints, databases, roles, synced tables, catalogs, Data APIs and snapshot schedules are inside it, not boxes of their own, and a line to any of them, such as an app's database, goes to the project's box. A branch in a project the bundle doesn't define keeps its own box.

**Branches ›** on the box, its details, or the dropdown opens the project's **branches** page, read from the bundle's YAML only:

- Each branch sits under the branch it was made from (`source_branch`), with a line between them. A branch with no `source_branch` is made from the project's default branch.
- The project creates its first branch itself, named by `default_branch`, or `production` when that is left out. It shows as **Made with the project**, and holds anything the bundle puts on it by path, such as `${resources.postgres_projects.<key>.id}/branches/production`.
- A branch the bundle names but doesn't define is dashed, marked **Not in this bundle**.
- Each row says where the branch came from, with the LSN or time only when the bundle sets one, its databases and synced tables, and what in the bundle uses it. On the right: when it expires (`ttl` or `expire_time`), and **No read-write endpoint in this bundle** for a branch other than the default one with none.
- Below the tree: each snapshot schedule and the branch it's on, and each branch made from a snapshot (`source_snapshot`).

Select a branch to see its details on the right: its branch ID as resolved for the picked target (such as `dev-${workspace.current_user.short_name}`), what it was made from, when it expires, its compute endpoints with their size and suspend time, what it holds, its snapshot schedule, what uses it, and a link to the line that defines it. Up and down arrows move between branches. A path written with a `${resources...}` reference and one written as `projects/<id>/branches/<id>` are read the same way.

Above a job's graph, the **Uses** row lists the SQL warehouses, clusters and secret scopes the job's tasks use, each with how many tasks use it: `analytics · 2 tasks`. A solid chip is defined in the bundle (a `${resources...}` reference, a job cluster, a task's own `new_cluster` named by its task key (for a for-each task, its inner task's compute and key), a `secret_scopes` resource). A dashed one is named by a variable or an ID, is a secret scope the bundle doesn't define, or is **Serverless or inherited**, for tasks with no compute set. Secret scopes count both cluster settings and secrets read in a task's code. Each chip shows its type's icon, a key for a secret scope; **Serverless or inherited** shows a hollow dashed ring, since it isn't a cluster. When the code reads a secret without writing the scope's name, the chip says where the scope comes from: **From job parameter env_scope**, **From parameter env_scope** (a task parameter), or **Set at run time** when the code builds it. Two tasks share such a chip only when both read the same job parameter, since Databricks gives every task a job parameter's value, over a task parameter of the same name. Otherwise each task gets its own, because nobody knows whether two unknown scopes are the same. When the parameter has a value in the bundle, the chip is that scope, marked **by default**: a run can still pass another value. In the structural preview a variable is kept as written, so pick a target to see its value. The task's details list the same reads under its secret scopes, and the overview lists them in the job's details, never as a box. Point at a chip to light up the tasks that use it; click it to keep them lit, and click again to stop. Its tooltip lists those tasks. In the structural preview a variable shows as written, such as `${var.reporting_wh}`; pick a target to see its value.

**Copy review**, at the right of the graph's header, copies a Markdown review of the bundle, job or pipeline data flow the graph shows, for a pull request or a chat. For a job it's a menu, each item tagged **Markdown**:

- **Short summary**: the bundle, target and job, up to 12 problems, each labelled **Error** or **Warning** with errors first, up to 30 parameter flows, the schedule and file counts. For Slack, Teams or Jira, which don't draw diagrams.
- **Full report**: for GitHub or GitLab. A table with the bundle, target, job, how it starts, the Databricks CLI's version, the inspector's version and when it was checked; the error and warning counts; a picture of the job as a [Mermaid](https://mermaid.js.org) diagram, from how it starts to its last task, with tasks that have problems in red (error) or amber (warning), pipelines rounded, if/else conditions as diamonds and for-each loops as dashed boxes; the errors, then the warnings, with the task, file and line; tables of the tasks (problems first), the job parameters' names and the files; and what the report can't vouch for. Parameter values are left out: with a target picked, the Databricks CLI fills in a default, which can come from outside the repository, such as a `BUNDLE_VAR_` environment variable. A job with more than 50 tasks gets no picture, and its tables stop at 50 rows. The report stays under 60,000 characters, below GitHub's 65,536 for a comment: when it would be longer, it keeps the header, counts, errors and warnings first and says what it left out.

A pipeline's data flow page has the short summary only: its problems, the jobs that run it and its sources. With a development target, every copied review writes the name prefix the Databricks CLI adds, `[dev <user name>]`, as `[development]`, so a pasted review doesn't carry the user's name. All three reports print locations from the bundle folder (`resources/daily.yml:14`), so files with the same name stay distinct. A file outside that folder keeps its full path. Locations are plain text, without links tied to a particular Git host or commit.

On the **bundle overview**, Copy review copies the full bundle report directly. It includes the target and mode, CLI and inspector versions, check time, totals, and an inventory of every resource kind, variables and files with problems. Each inventory row names its problems; rows with no reported problems fold under `<details>`. Resources the inspector didn't check say **not checked yet**, and the report's last section names the resource types where only some settings are checked. Full error messages come before warnings, followed by what was not checked and a Mermaid diagram for bundles with at most 50 resources. Each job's task detail stays in that job's own report.

Variable values supplied outside the repository (for example `BUNDLE_VAR_` or `--var`), workspace hosts and user names are omitted from the bundle report, including where those values appear in resource names or messages. Preview values stay as written; a picked target uses the CLI's resolved values. The bundle report stays under 60,000 characters: it leaves out the diagram first, then folded rows, then problem details, and says what was left out. An exceptionally large inventory can also lose rows to fit.

### Bundle overview

Every bundle opens on the **bundle overview**: every resource in the bundle as a box, in two columns. Each box shows an icon for its type, in the type's colour, with the type in words beside it. **Serverless or inherited** compute shows a hollow dashed ring instead, since it isn't a cluster. **Workloads**, on the left, holds what runs or shows data, such as jobs, pipelines, dashboards and apps. **What they use**, on the right, holds compute, secrets and data.

A job box shows how many tasks it has and, in a few words, what starts it: `3 tasks · Every hour`, `Continuous`, `On table update` or `On file arrival`, with `· Paused` when it's paused. Select the box for the rest in its details: the time zone and cron of a schedule, or the tables or file path of a trigger. A schedule too long for the box keeps its first part, such as **Every hour**; one too unusual to say in words shows **Scheduled**. Alerts, quality monitors and data quality monitors show their schedule the same way: `alert · Every hour · Paused`, with the time zone and cron in their details. A job whose schedule or trigger has a `sql_condition` adds `· if SQL condition`, and its details say which query must return rows, or change value, before a run goes ahead. Synced tables show their sync mode (**Continuous**, **Triggered** or **Snapshot**), also on the Lakebase branches page. A materialization set shows each feature's schedule in its details, with the cron as written.

Select a job box to see its own settings in its details, each only when the bundle sets it: **Runs as**, **Job parameters** with their defaults, **Limits** (timeout and runs at once) and **On failure, tells** (emails and webhooks). A value written with a variable shows as written until a target is picked.

A job box has an **Open** link that goes to its graph, a pipeline with SQL or Python sources has **Data flow ›**, which opens its [data flow](#pipelines), and a Lakebase project has **Branches ›**, which opens its [branches](#lakebase-projects); double-click the box, or press Enter on it, to do the same. A pipeline's details are in the side panel when you select it. Inside a job, a data flow or a branches page, the arrow beside the bundle name goes back to the overview, with the box you left selected. The picker in the header lists **Bundle overview** above the jobs, pipeline data flows and Lakebase branches pages. A warehouse, cluster or secret scope selected on the overview stays lit in the Uses row of a job you open that uses it. On the overview, **Issues** lists every problem in the bundle; picking a task's problem opens its job.

A line joins two boxes where the bundle's own settings link them, such as a cluster whose settings read a secret scope, or a dashboard that names its SQL warehouse with `${resources.sql_warehouses.<key>.id}`. A warehouse that a dashboard, alert, Genie space or quality monitor names by an ID or variable, or a schema that a volume, registered model or Unity Catalog secret names by `catalog_name` and `schema_name`, is a dashed box, shared with any job that names the same warehouse. When the bundle defines that schema itself, the line goes to its box instead, and a pipeline whose `catalog` with `schema` (or `target`) names a bundle schema in plain text gets a line to it too, as the Databricks CLI deploys it into that schema. Names are compared with variables filled in, and must match exactly. An app's `resources` entry given by name, such as a serving endpoint, secret scope, database instance, volume or table, links to the bundle's own box when the name matches one, and to a dashed box when it doesn't. Entries given by an ID that only exists after deploy (a job, experiment or Genie space) draw no line. A line with an arrow goes to a job or pipeline that a job runs with a task, and to a job that starts when another one finishes (`job_completion`, in `trigger` or `triggers`), when its `job_id` is `${resources.jobs.<key>.id}`: the details then list it under **Starts** and **Starts after**. Lines come from the bundle's settings only: a table or job used inside a notebook or other code draws no line. A box with no lines may still be used. Point at a box to light up what it is linked to; click it to keep that lit and see its details, with a link to the line that defines it. Click it again, or press Esc, to clear.

The details of a compute box list its **Settings** in the labels Databricks shows on its own pages, only those the bundle sets, as resolved for the picked target:

- **SQL warehouse:** Name, Type (Serverless, Pro or Classic), Cluster size, Auto stop, Scaling (Min and Max clusters), Channel, and its Permissions.
- **Cluster**, **job cluster** and a **task's own cluster** (`new_cluster` on the task, one box per task, named by its task key): Name, Runtime, Worker type, Workers (a number, or a range with autoscaling; `autoscale` written as a variable shows as written until a target gives it a value), Access mode (Standard, Dedicated or Auto, with the value as written beside it; older modes as written), Auto termination, and a cluster's Permissions.
- **Serverless or inherited compute:** each job environment its tasks use (version, base environment, `pyproject.toml`, dependencies and which tasks), each job's performance target, and its notebook tasks with no environment in the job. Those say "Not set in the job. Databricks chooses the version." for a source notebook, and "The notebook may set its own." for an `.ipynb`, which can carry one.

**Also set** names every other field the bundle sets on it, such as `spark_conf (3)`, with how many entries a list or map has; click one to open the line it is written on. A cluster or warehouse named by an ID or a variable shows no settings: they are in the workspace, not the bundle. A value written with a variable the target doesn't resolve is shown as written, in grey.

The search box in the header says **Find a resource** on the overview: type part of a name or bundle key to light up the matching boxes and what they link to; the rest fade, and Esc clears it. Pick a result from its list to select that box. **Issues** keeps only the boxes with an error or warning, and what they link to, with one line to show the rest again. In every group, boxes with errors come first, then those with warnings. When nothing in view has a problem, **Issues** is dimmed and does nothing, on the overview and in a job; point at it, or reach it with Tab, to see "No problems found". Opening the graph from the status bar or **Open Bundle Issues** then shows **All**. A save that adds a problem makes **Issues** available again. Press **Issues** again, or the x on its list, to close the list; the view stays on Issues.

A group marked **not checked yet** holds resources the inspector shows but didn't check. For some types, such as dashboards and schemas, it checks a setting or two, and the details say which: "Only its file is checked." See [Supported resources](supported-resources.md). `databricks bundle validate` still checks their settings. A bundle with more than 15 boxes folds those groups to one line each, and draws lines only for the box you point at or select. In a narrow panel the two columns stack and no lines are drawn. The header gives up space in a fixed order: the search box shrinks to its icon (click it to type), then **Copy review** keeps only its icon, then the bundle name and the job picker shorten, and then the tools move to a second row. The target always shows in full.

## Bundle changes

The **Bundle Changes** tab shows what you changed in a bundle, on the same overview and job graph as **Open Graph**. Open it from the **Changes** row in the sidebar, or with **Open Bundle Changes** in the Command Palette. It never opens by itself, and nothing in it is counted in the Problems panel or the status bar.

It compares the files on your disk, saved but not necessarily committed, with where your branch started, and compares again when you save, commit or switch branches. It reads Git and runs the Databricks CLI signed out: it never fetches, never writes to the repository, and runs no code from the bundle.

- **What to compare with** is the first menu. It starts with the branch Git recorded yours was made from, whatever it is called. When Git has no record, it is `main`, or else `master`. When there is neither, or Git knows your branch started with work they don't have, the tab asks you to pick one of the branches you have. Your pick is remembered for that bundle, and stays when you switch branches: the tab always compares the branch you are on with the one you picked. When you switch to the picked branch itself, the two trade places: it is compared with the branch you came from. It shows what changed on your branch, as a pull request does. **vs last commit** shows only what you haven't committed. On a branch made from no other, such as `main` itself, it compares with that branch on the server, or with your last commit when there is no server. When your copy of the server's branch is behind, as in a fork you haven't synced, commits other people made that are already on your own `main` don't count as yours.
- **You are on** and **Compared with**, in the panel, name the two branches, and a click on either opens a list. The first is VS Code's own list of branches to switch to: VS Code does the switch, and asks you first when edits you haven't committed are in the way. The second lists the branches to compare with. Point at it to see which commit it is: where your branch left that one, or the last commit both have.
- **Show what's ahead** is there when the other branch has commits to this bundle's folder that yours doesn't. It shows what those commits change, in the same tab, without switching: your branch and your files stay as they are, and nothing is downloaded. A file you open from it is read-only, as that branch has it. A save doesn't change this view. **Back to your changes**, at the top, leads back, and so does switching to another branch.
- **Target** starts at the structural preview, as in the graph. The panel says which one you are looking at, and which other targets have more changes.
- **Marks on the drawing**: old and removed text is red and struck through, new text is green. Point at a changed line to see what happened to it: added, removed, or, in yellow, that a resource still uses the old name of one you renamed.
- **Variables**: an edited variable is one change, however many settings use it. A resource that changed only through a variable says so in grey, such as `via node_type`. **Changed**, at the top, shows the resources you edited, what they are linked to, and any with something to check before you deploy. When you edited only variables, it shows everything they changed.
- **Changed files**, at the top of the panel, lists each file with a change, and for code the lines that came and went, such as `+12 −3`. **Open diff** shows its old and new version side by side. With more than five files, the rest are behind a link. Click a box for the files of that resource alone.
- **Code** that changed is marked on every job, task, pipeline, dashboard, alert, Genie space and app with a setting that names it, also when the YAML is the same. A file counts as one change, however many tasks use it. The folder of an app or a dbt project, and a pipeline's `/**` folder, is one row with the changed files in it. When `.gitignore` or `sync` leaves a file out of the upload, the row says that a deploy may not upload it.
- **Check before you deploy**, below it, lists removed resources that a deploy may delete, settings that may make it delete and create a resource again, and names that something else in the bundle still uses in their old form. When `lifecycle.prevent_destroy` protects a resource that such a setting would recreate, it says that the deploy may stop. To go on, undo that setting, or remove the guard and let the resource be recreated: what is in it may be lost. The guard doesn't protect a resource that is taken out of the bundle together with it: the deploy deletes that one (Databricks CLI v1.33.0, 2026-12-24). A resource you didn't touch is there too when one of these settings takes its value from a resource that changed, such as a volume with `catalog_name: ${resources.schemas.raw.catalog_name}`: it says **From schema raw**, and isn't counted as a change. When you rename a catalog or schema, Databricks moves the schemas, volumes, registered models and Unity Catalog secrets in it along, so there is no warning for those. Older CLIs create them again, and then there is: before `v1.27.0`, and for registered models and secrets before `v1.29.0`. When one edited variable or one changed resource may make a deploy recreate several others, that is one warning with each of them by name.
- **Bundle settings** come first in the changes after that: everything outside the resources, such as a variable, a workspace folder, `run_as`, `permissions`, `sync`, or a target that is new or gone. Each has its old and new value and its line. A variable and the bundle's name also list the resources that use them. When a change to the bundle's name, `root_path` or `state_path` moves the folder where the Databricks CLI keeps its record of what it deployed, the row says that a deploy may create a second copy. A changed `include` list has no row: what it brings in or leaves out shows as resources.
- **Other changes** are those of each resource. With more than ten changed resources, each gets one line; click it to see its changes.
- Click a file and line to open it. A line that is gone opens in the old version, which is read-only. What changed inside a code file is only in its diff.
- **Copy changes** is a menu, and both texts are Markdown:
  - **Short summary**: what is in view now, so only the open job or the picked kind of change when there is one. It starts with what to check before you deploy, then has each change with its old and new value and its file and line. An old name that is still used comes with every resource that has it and what to write there. For Slack, Teams or Jira, which don't draw diagrams.
  - **Full report**: the whole bundle, whatever is in view, with a graph of the changed tasks of each job. It is what [the `changes` command](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/cli/README.md#what-a-pull-request-changes) writes. Paste it into GitHub or GitLab.

A bundle you moved to another folder on your branch isn't compared. The tab says where it may have moved from, so check for resources you removed: by default a deploy goes by the bundle's name, not its folder in the repository, and may delete them.

What couldn't be compared is listed at the end of the panel, such as resources defined in Python. Code files that changed and that no resource names, such as a module your notebooks import, are listed there too: the tab doesn't follow imports, so it can't say which task uses them. A job with a `git_source` runs the files in that repository, so changes to files here aren't marked on it. It needs Git and Databricks CLI `v1.26.0` or newer.

Git has no record of where a colleague's branch started when you only checked it out. If it was made from `develop` and there is also a `main`, pick `develop` in the first menu, or other people's work on `develop` shows as well.

The same comparison is also a report for reviewers of a pull request: [`databricks-bundle-inspector changes`](https://github.com/uncoverthestack/databricks-bundle-inspector/blob/main/cli/README.md#what-a-pull-request-changes).

## Sidebar

The **Databricks Bundle Inspector** icon in the Activity Bar (a cube with a magnifier) opens a sidebar with two sections.

**Bundles** lists every bundle in the open folders, named by its folder, with the same result as the status bar (`2 problems`, `1 problem, 12 notes`, `no problems`, `not checked yet`, or why the Databricks CLI can't be used). When two bundles have the same folder name, each also shows where it is, for example `teams/sales/analytics`. The bundle of the file you have open is selected, as the Explorer selects the open file. Hover a bundle for **Open Bundle File** (its `databricks.yml`) and **Check Again**; right-click it for **Open Graph** too, or for **Reveal in Explorer View**, which shows its `databricks.yml` among your files without opening it. **Check All Databricks Bundles Again**, at the top of the section, checks every bundle, one at a time.

Under each bundle (open already when the folder has only one):

- **Open Graph** shows what the last check covered (`3 jobs · 1 pipeline`), or the target picked in the graph. Click it to open the graph; a graph already open on that bundle comes to the front as it is, with its target. A target the CLI couldn't check shows as `<target> couldn't be checked`, and the graph shows the structural preview.
- **Changes**, for a bundle in a Git repository, opens the [Bundle Changes](#bundle-changes) tab. Beside it is what the bundle is compared with, such as `vs main` or `vs last commit`, or `pick a branch` when that isn't known. Hover it for a button that lists your branches, or right-click it for **Compare with Another Branch**.
- **Problems** shows how many problems the last check found, and that they come from the structural preview: your bundle with no target applied, checked without signing in (`2 · structural preview`). When it found none, it says how many resources and local files the bundle has (`none found · 19 resources, 90 files`). When the check found only notes, it says how many (`1 note · structural preview`) and lists those. Findings hidden by a [`# dabi-ignore` comment](#ignoring-a-warning) are added as a number (`none found, 2 ignored`). Click it to open the problem where it is, in your YAML or notebook, with its explanation below the line, as F8 does. With several, often in several files, it first lists them all under their file names, each with its task (`fanout_b · File not found: …`) and line: move through the list to see each one in the editor, and pick one to open it. The icons show the most severe problem: red when there is an error. Problems with no line in a file are listed too, and open the graph. A target can still have its own problems: pick it in the graph to check it.
- **Not checked** is shown only when the last check couldn't look at something, such as a path set by a variable. It is not a problem in the bundle, so it has no warning colour and is in no count. It says `Pick a target to check 2 more` when picking a target would check them, or `1 can't be checked here` when nothing can be done in the editor. Click it to see the list in the graph. See [Not checked](checks.md).
- **Target definitions** lists the targets the bundle's last check found, by name. Click one to open where it is defined, in the bundle file or a file its `include` loads. The one the graph uses says `graph in use`.

The Problems panel and the status bar always use the structural preview. VS Code keeps what you expanded and selected when the rows update.

**Settings** shows the Databricks CLI the checks use, its version and where it is from (`on PATH`, the `cliPath` setting, the Databricks extension, or on Windows the Path Windows has stored), with a warning when it is older than `v0.299.0`. Click it to see every Databricks CLI found, each with its version, where it is from and its file, the one in use ticked. Pick one to use it (it is saved to `databricksBundleInspector.cliPath` and every bundle is checked again), browse for one, or go back to the one on your PATH. Below it is the sign-in profile for targets (`CLI default` unless you chose one); click it to choose a profile from `~/.databrickscfg`. When no CLI can be used, a line above the bundles says so, and the CLI row also offers **Locate the Databricks CLI…** and the install guide.

The `...` menu of the Bundles section opens this guide or a new issue on GitHub. With no bundle in the open folders, the section says so and links here.

## Understanding and fixing problems

Click a finding's code in the **Problems** panel to open its explanation in [the checks guide](checks.md). Each code has its own example, severity, fix and limits. The graph's task details also list problems as **Error**, **Warning** or **Note**.

For a notebook path missing its extension, or a mistyped include pattern with a suggested replacement, open the affected YAML line and use the light bulb's **Quick Fix** menu. The fix edits that value; saving the file runs the checks again. It is only offered while the value still matches what was checked.

### Ignoring a warning

To hide a warning you have checked and accept, put `# dabi-ignore` on its line, or alone on the line above:

```yaml
- task_key: ingest
  notebook_task:
    # dabi-ignore  made at run time by the setup task
    notebook_path: ../src/generated.py
- task_key: report
  notebook_task:
    notebook_path: ../src/report.py  # bundle-inspector-ignore
```

```sql
-- dabi-ignore
SELECT * FROM sales WHERE region = :region
```

The light bulb writes it for you: **Ignore warnings on this line**. `# bundle-inspector-ignore` means the same. Text after it is a note for whoever reads the file next.

- **Where:** a bundle's YAML, Python files, SQL files (`--`) and notebooks, including `%sql` cells. In a Jupyter notebook, write it in the cell by hand.
- **What it covers:** every warning and error on that one line, and nothing else. Comment lines may sit between it and the line, a blank line may not.
- **Ignored is still counted:** **Ignored** in the graph lists them, the sidebar says `none found, 2 ignored`, and the command-line tool ends with `2 ignored`.
- **What it can't hide:** the Databricks CLI's own messages (`cli_diagnostic`), a file or check that couldn't be read (`file_scan_failed`, `inspector_check_failed`), what is listed under **Not checked**, and findings about no line in particular.
- **`%run` lines:** a comment above `%run` in its cell changes what the notebook does, so one there isn't used.
- **When it hides nothing** you get a warning, [`unused_ignore_comment`](checks.md#unused_ignore_comment), so old comments don't pile up.

## Targets

The graph starts as a **structural preview**: the CLI resolves the bundle with a made-up target, so it needs no login or network. To see a real target, pick it in the dropdown at the top of the graph. The CLI then resolves the bundle for that target, which uses your Databricks login and may contact the workspace.

When the CLI stops on an error after it has applied the target, for example a missing notebook or a variable with no value, the graph shows the target and lists the error with its issues. When it stops before that, for example because you are not logged in, the graph shows the structural preview instead, with a note giving the CLI's reason. Saving then refreshes the preview, and picking the target again retries it.

With a login, `bundle validate` also creates the target's files folder in your workspace if it is missing (by default `/Workspace/Users/<you>/.bundle/<bundle>/<target>/files`). The folder is empty: nothing is uploaded. The structural preview never contacts the workspace.

In the structural preview, a local file path containing a variable such as `${var.nb_dir}/load.py` is listed under **Not checked** in the graph, apart from Issues, and is not in the Problems panel: it is not a problem in the bundle. The inspector cannot read that file yet, so its file checks have not run. The graph's **TEMPLATE** label explains this too. Pick a target to let the CLI resolve the path; a target may need a Databricks login. If the path still contains a variable afterward, the note says it remains unchecked.

With a login, the CLI gives workspace paths instead of local ones (a notebook path becomes something like `/Workspace/Users/<you>/.bundle/<bundle>/<target>/files/src/load`). The inspector reads the local files those paths come from, so the checks that read your files (widgets, secrets, task values, notebook rules) run for the target as well. To know which local file each one is, it compares them with the paths as you wrote them in your YAML (with `${var...}` and `${bundle.target}` filled in from the CLI's values). This works whether files are uploaded from the bundle folder or, with `sync.paths` reaching outside it, from a parent. It needs at least one path written as a plain path or with a variable; if every path is written with `${workspace.file_path}`, nothing is mapped. A path that can't be matched to exactly one local file stays as the CLI gave it, and its checks are skipped for that target rather than run on a guess.

If the CLI stops partway through a target, for example on a variable with no value, it prints what it had resolved so far, and the graph shows that.

If several profiles in `~/.databrickscfg` point at the same workspace, the CLI refuses to choose one. With two or three matching profiles the graph then shows a button for each (**Use dev**, **Use dev-sp**); with more, a **Choose profile** button opens a list. Your choice is saved in your user settings (`databricksBundleInspector.profile`) and the target is checked again. To change it later, run **Choose Databricks Login Profile** from the Command Palette. The structural preview doesn't use a profile.

### Signing in for a target

When a target you picked can't be checked because you aren't signed in to its workspace, or your sign-in has expired, the graph says **Couldn't check dev. Sign in to try again.** and keeps showing the structural preview, which stays usable. A line under it says which profile the sign-in will use and why, before you click, for example *Signs in as `DEFAULT`: dev has no workspace address, so the Databricks CLI checks it with DEFAULT.* When the name is your Profile setting, **Change** next to it picks another and checks the target again. There's no such line when the name isn't known yet (you're asked for the workspace URL first) or the sign-in isn't offered. The same shows on the sidebar's **Open Graph** row, with a key icon.

1. **Open Sign-in Terminal** (or the key icon) opens a terminal named *Databricks sign-in* with the Databricks CLI's standard sign-in command typed in, the same command as in the Databricks docs: `databricks auth login --host "<workspace>" --profile "<name>"`. It isn't run: you read it and press Enter.
2. Your browser opens the Databricks sign-in page for that workspace. After you sign in, the CLI saves a profile with that name in `~/.databrickscfg` (or the file `DATABRICKS_CONFIG_FILE` names), keeps a copy of the old file next to it as `.bak` (a relative `DATABRICKS_CONFIG_FILE` is from the bundle's folder, as the checks run the CLI there), and keeps the sign-in itself on your computer (in the OS keychain from CLI 1.0).
3. The graph then says **The Databricks CLI saved a sign-in.** Click **Check dev again** to check the target with it. Nothing is checked by itself. It doesn't say which profile was signed in. Signing in again to a profile that was already there changes nothing the CLI lists, so the graph notices it from the terminal: when VS Code's shell integration reports that the command finished without an error. Without shell integration (for example in cmd.exe), click **Check dev again** once you've signed in.

**Check dev again** is on the banner at every step, for when you signed in another way: in your own terminal, with `az login`, or before clicking anything. Closing the *Databricks sign-in* terminal before the CLI saves a sign-in takes the graph back to **Couldn't check dev. Sign in to try again.**, as closing it ends the sign-in.

Which workspace and profile name it types:

- The workspace is the target's `workspace.host`, else the bundle's. When it uses a variable, or there is none, you are asked for the workspace URL. A target's variable is never swapped for the bundle's own host.
- The profile is the one the checks use (the `databricksBundleInspector.profile` setting, else `DATABRICKS_CONFIG_PROFILE` in VS Code's environment, else the target's `workspace.profile`, the order the CLI uses), a profile that already signs in through the browser for that workspace, or else a new name made from the workspace and a short random ending (for example `adb-1234-k7f2`). The ending keeps the name from landing on a profile with no workspace address, which the Databricks CLI doesn't list and signing in would replace. When neither the target nor the bundle has a `workspace.host` and nothing names a profile, it's `DEFAULT`: the CLI checks such a target with `DEFAULT` only, so a sign-in under another name wouldn't be used. A `DEFAULT` with a token, or for another workspace, isn't replaced; pick a profile in the Profile setting instead. When the profile the checks use is set with a variable, it types nothing, as only the CLI knows its value; set `databricksBundleInspector.profile` to sign in from the graph.
- It never types the name of a profile that signs in another way, for example with a token: signing in under that name would replace it. The graph says so instead, with **Check dev again** for once you've changed it. It also types nothing when the config file can't be written, or when the Databricks CLI can't read it, and says why.
- The extension never opens the config file, which holds tokens and secrets. It asks the Databricks CLI which profiles there are (`databricks auth profiles`). That list leaves out a profile with no workspace address, which signing in would replace, so a profile name the checks use that isn't on it is only offered while the config file is missing or empty. While the terminal is open it checks only when the file last changed, for up to 10 minutes.
- It runs the Databricks CLI the checks use. When `databricksBundleInspector.cliPath` names a file that isn't called `databricks`, its path is typed instead.

To undo a sign-in, run `databricks auth logout --profile <name> --delete`, which removes that profile only.

The Problems panel and the status bar always show the structural preview, so they never need a login, including when you save. A picked target changes the graph only.

The status bar item sums up the last checks:

- **One bundle in the folder:** the result, then how many resources the bundle defines, for example `Bundle: no problems · 19 resources`. That is every type of resource; a cluster or warehouse a job only points to isn't one. A resource written only under a target counts too, once however many targets write it, and the tooltip names it apart (`plus 3 only in prod`), as no target is applied and so it wasn't checked. The [supported resources](supported-resources.md) page says which types the inspector has checks for. The tooltip breaks it down, jobs and pipelines first (`19 resources: 12 jobs, 2 pipelines, 5 schemas. 90 local files.`). With more than 4 types it ends with how many resources are left (`and 8 more`).
- **Several bundles:** the whole folder, for example `3 bundles: 5 problems`, the same count as the Problems panel. A clean folder adds the resources of its checked bundles (`2 bundles: no problems · 34 resources`). The tooltip starts with those resources and how many are jobs (`34 resources, 20 of them jobs`), also when there are problems, then lists the first 3 bundles, those with problems first; **Show N more** opens the picker with every bundle and its result. A folder with many bundles only gets its first few checked when it opens; the others are never counted as clean (`3 of 12 bundles checked: no problems`).
- **The icon** shows the most severe finding, as the Problems panel does: an error icon when at least one problem is an error, a warning icon when there are only warnings, an info icon for notes only, and a tick for none.
- **What wasn't checked:** when picking a target would check more and there are no problems, the item adds it in plain text, for example `Bundle: no problems · 19 resources · Pick a target to check 2 more`. With problems, the item keeps to problems and notes, and the tooltip ends with it (`2 not checked: pick a target`). With nothing else found, clicking the item opens the graph's **Not checked** list.
- **While a check runs** longer than half a second, its icon turns. It stays still when `workbench.reduceMotion` is `on`.
- **When the Databricks CLI can't be used,** it says why, highlighted.

Nothing is written into your bundle folder. For a real target the CLI would normally create a `.databricks` folder there; the extension has it keep its working files in your system's temp folder instead.

## Commands

| Command ID | Title | When available |
| --- | --- | --- |
| `databricksBundleInspector.inspectBundle` | Open Graph | Active file is `databricks.yml` or `databricks.yaml`, or a file the bundle's `include` loads |
| `databricksBundleInspector.openChanges` | Open Bundle Changes | Command Palette; what changed in the bundle of the open file, or in the one you pick |
| `databricksBundleInspector.openBundleIssues` | Open Bundle Issues | Command Palette; focuses issues for the active inspector bundle |
| `databricksBundleInspector.chooseProfile` | Choose Databricks Login Profile | Command Palette; lists the profiles in `~/.databrickscfg` and saves the one used when you pick a target |
| `databricksBundleInspector.checkAllBundles` | Check All Databricks Bundles Again | Command Palette and the sidebar's Bundles section; checks every bundle in the open folders, one at a time |
| `databricksBundleInspector.locateCli` | Locate the Databricks CLI… | Command Palette and the sidebar; pick the CLI file, saved to `databricksBundleInspector.cliPath` |
| `databricksBundleInspector.openCliInstallGuide` | Open the Databricks CLI Install Guide | Command Palette and the sidebar; the install steps for your OS |
| `databricksBundleInspector.chooseCli` | Choose the Databricks CLI… | Command Palette and the sidebar's CLI row; every Databricks CLI found, with its version and where it is from |
| `databricksBundleInspector.openGuide` | Open the Databricks Bundle Inspector Guide | Command Palette and the sidebar's `...` menu; this page, for your version |
| `databricksBundleInspector.reportIssue` | Report a Databricks Bundle Inspector Issue | Command Palette and the sidebar's `...` menu; a new GitHub issue |

## How it works

The extension runs `databricks bundle validate --output json` to resolve your bundle for the selected target. It then checks the local paths, libraries and pipeline sources the resolved config points at, and scans task notebooks and files for secrets and widgets. Nothing is deployed and your code is never run. That includes code a bundle can ask the CLI to run while it loads: shell commands under `experimental.scripts`, and Python under the `python` section. The extension tells the CLI not to run them, which Databricks CLI v0.246.0 and newer obey. An older CLI runs them anyway. A bundle that uses them gets a warning saying so. For the `python` section, the warning says what that step would have done, from the fields the section sets: resources that only Python defines (`resources`) are not shown, and changes its `mutators` make to resources defined in YAML are not applied. A section with only `venv_path` adds and changes nothing. The Databricks CLI uses your active profile and may contact your workspace to resolve the bundle, so `validate` can make network calls, and for a real target with a login it creates the target's empty files folder there if it is missing. Because the extension runs the CLI on the files you open, it is disabled in VS Code's Restricted Mode until you trust the folder. The checks that run by themselves, on open and on save, use a made-up target, which needs no login. The results become Problems panel entries and an interactive graph of jobs, tasks and pipelines, rendered with React Flow.
