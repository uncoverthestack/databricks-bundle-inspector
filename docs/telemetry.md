# Telemetry

[Back to the README](../README.md)

> **Anonymous usage counts. Never paths, names or file contents.** Nothing is sent until you have closed or answered the notice, and nothing from the VS Code window that shows it.

The extension collects usage data to learn which features are used and where people get stuck.

## Turn it off

Click **Turn Off** on the notice, or use either setting. The button sets the first one:

- `databricksBundleInspector.telemetry.enabled`: set to `false` to turn off telemetry for this extension only.
- `telemetry.telemetryLevel`: anything other than `all` turns off usage data for VS Code and every extension that respects it, including this one.

Turning it off also deletes any events still waiting to be sent and what is kept for the daily summary below, and stops the uninstall event.

## Never collected

- File paths or contents
- Bundle, job, task or target names
- Workspace hosts
- Search text
- Error messages

**What we hold about you:** usage events such as which features were used, counts as ranges, task types, and your extension, VS Code and operating system details, linked only by a pseudonymous install ID. Your code, file contents and paths, bundle, job and task names, workspace hosts and error messages are never sent. The full list is below.

## What is collected

| What | Details |
| --- | --- |
| **Start** | That the extension started in a VS Code window, with how many bundles the open folders hold as a range (for example "2-5"), whether one sits at the top of the folder, whether the Databricks CLI could be run, and how many problems the first check found as a range (never which ones). |
| **Features used** | Inspecting a bundle, switching jobs or targets, selecting resources in the overview (only their fixed type, such as warehouse, cluster or schema), opening files from the graph (with the resource type when opening an overview resource definition or its compute settings), whether the graph was opened from a resource file rather than `databricks.yml` (never which file), copying the review summary, applying a suggested fix and which kind of finding it fixed, never the paths or values. |
| **How a check turned out** | How an inspection turned out (for example "Databricks CLI not found"), how many errors and warnings it found as a range (never which ones), why a picked target couldn't be checked as one fixed word (for example `login_expired`, never the message), why the Databricks CLI couldn't be used, its major and minor version (for example `1.21`) and whether it is older than the oldest tested version. |
| **Signing in** | Whether the sign-in terminal was opened for a target and whether the Databricks CLI then saved that profile (never the profile, host or account). The full list is in the **Signing in** line just below. |
| **Sidebar** | Which rows and buttons are used, each at most once per window (for example "open graph" or "check again", never which bundle or target or how often), and whether the sidebar was showing. |
| **Size and kinds** | Coarse bundle size ranges (for example "6-20 tasks"), which Databricks task types appear (for example `notebook_task`), and which kinds of resources a bundle defines, each as one fixed word from a list (for example `schemas`, `apps` or `catalogs`, and `other` for anything not on the list) and at most once per window, never their names, paths or how many there are. |
| **Uninstall** | A one-time event when the extension is uninstalled. |

- **Environment:** extension and VS Code version, OS, OS version and CPU type (for example `darwin`, `25.0.0`, `arm64`), and remote type (for example WSL or SSH).
- **Signing in:** the extension never signs in for you, and never sends a profile name, workspace address, account, token or the Databricks CLI's error text. About signing in it sends only these, all listed in `telemetry.json`: that the sign-in terminal was opened and whether the Databricks CLI then saved the profile (`sign_in`); that the sidebar's key icon or **Sign-in profile** row was used (`open_sign_in_terminal`, `choose_profile`, each at most once per window); that a check ran after a sign-in (`sign_in_retry`); when a target you picked could not be checked, why, as one fixed word (`fallback_reason`, for example `not_logged_in`, `several_profiles` or `login_expired`); and whether the Databricks CLI reported that no login is set up (`auth_configured`).

## Daily summary

- **Daily summary of findings resolved:** once a day, for the previous day the extension checked bundles, whether findings were resolved, and how many findings were resolved and how many were new, as ranges (for example "2-5"). Every bundle is added into one event, so it never says which bundle, how many bundles, or which findings. The comparison is made on your machine, between the automatic checks of the same bundle on the same target, branch, extension version and Databricks CLI version. A finding that went away with its job, task or file is not counted as resolved, and a day whose checks failed or could not be compared says so instead of reporting zero.
- **Kept on your machine, never sent:** for that summary, each bundle's errors and warnings from its last check, its branch and the versions, all as one-way hashes salted with a random value created on your machine, in VS Code's storage for this extension. Bundles not checked for 90 days are dropped, and at most 20 are kept.

## How it works

- **When sending starts:** a notice tells you about telemetry the first time the extension starts with telemetry on. Nothing is sent until you have closed or answered that notice, and nothing from that VS Code window: events wait on your machine and are sent from another VS Code window (a new one, or one that was already open) or after VS Code restarts, so you have time to turn it off. If the notice never reaches you (for example with Do Not Disturb on), it is shown again next time and nothing is sent.
- **Identity:** a pseudonymous per-install ID, a one-way hash of VS Code's machine ID (never the ID itself). It names no one, but it links the events of one install. No VS Code session ID, no accounts, no IP address, no location. Each event also carries a random event ID, made when the event is, so an event sent twice (for example by two VS Code windows) is stored once. It links nothing beyond that one event.
- **Offline:** events wait on your machine (up to 500, for at most 14 days) and are sent when you are back online.
- **Where it goes:** events are sent to a small proxy run by this project ([telemetry-proxy/](../telemetry-proxy)). Anything not listed in `telemetry.json` is dropped twice: by the extension, before it leaves your machine, and again by the proxy, which forwards the rest to PostHog. The extension itself contains no analytics keys.

## Examples

<details>
<summary>See an example</summary>

Some of the fields sent when you inspect a bundle. The values are made up.

| Field | Example |
| --- | --- |
| Event | `inspect_bundle` |
| Install ID | `0123456789abcdef0123456789abcdef` |
| Outcome | `ok` |
| Tasks, as a range | `6-20` |
| Task types | `condition_task,notebook_task` |
| Extension and VS Code version | `0.10.0`, `1.107.0` |
| OS and CPU type | `darwin`, `arm64` |

</details>

**Deleting your data:** to ask us to delete the usage data from your install, or with any other question about it, email [privacy@uncoverthestack.com](mailto:privacy@uncoverthestack.com). We don't know who you are, so we will help you work out your install's ID first.

<details>
<summary>See an example of every event</summary>

The values are made up. The install ID, extension, VS Code and operating system details shown above are added to each event. These tables are checked against the code by a test, so they cannot drift.

<!-- event-examples -->
| Event | Sent when | Example values |
| --- | --- | --- |
| `extension_activated` | The extension starts in a window. | `{"bundle_count":"2-5","bundle_at_root":true,"cli_found":true,"cli_version":"1.21","issue_count":"6-20"}` |
| `inspect_bundle` | A bundle is inspected. | `{"trigger":"sidebar","from_resource_file":false,"outcome":"ok","cli_outdated":false,"cli_version":"1.21","duration_ms":4200,"target_mode":"probe","fell_back_to_probe":false,"auth_configured":true,"target_count":"2-5","job_count":"6-20","pipeline_count":"1","task_count":"21-50","task_kinds":"condition_task,notebook_task","issue_count":"2-5"}` |
| `bundle_refreshed_on_save` | A bundle file is saved and the graph refreshes. | `{"bundle_file":true}` |
| `file_opened` | A file is opened from the graph. | `{"file_kind":"py","resource_type":"job"}` |
| `review_summary_copied` | The review summary is copied. | `{"format":"summary"}` |
| `graph_mode_changed` | The graph switches between all and issues. | `{"mode":"issues"}` |
| `job_selected` | A job is selected. | `{}` |
| `pipeline_selected` | A pipeline is selected. | `{}` |
| `resource_selected` | A box in the overview is selected. | `{"resource_type":"warehouse"}` |
| `resource_in_bundle` | A kind of resource a bundle defines, once per kind per window. | `{"resource_type":"schemas"}` |
| `search_result_selected` | A search result is picked. | `{}` |
| `issue_item_selected` | An item in the issues panel is clicked. | `{}` |
| `quick_fix_applied` | A suggested fix is applied. | `{"kind":"missing_file"}` |
| `sidebar_opened` | The sidebar shows for the first time in a window. | `{"at_start":false}` |
| `sidebar_action` | A sidebar row or button is used, once per window. | `{"action":"open_graph"}` |
| `sign_in` | The sign-in terminal is opened or the profile is saved. | `{"step":"terminal_opened","from":"graph"}` |
| `bundle_progress` | Once a day, whether findings were resolved. | `{"comparison":"compared","resolved":"2-5","new":"1"}` |
| `extension_uninstalled` | The extension is uninstalled. | `{}` |
<!-- /event-examples -->

</details>

Every event and property is listed in [telemetry.json](../telemetry.json). To see events as they are sent, run **Developer: Set Log Level…** → **Trace**, then open the **Output** panel and pick the extension's telemetry channel.
