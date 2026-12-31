# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately with GitHub's **Report a vulnerability** button on the
[Security tab](https://github.com/uncoverthestack/databricks-bundle-inspector/security/advisories/new).
Include what you found, how to reproduce it, and which version you used.

You can expect a first reply within a few days. Once a fix is released, the report is
credited unless you prefer to stay anonymous.

## Supported versions

Only the latest release on the VS Code Marketplace and Open VSX receives fixes.

## What the extension does and does not do

- It reads the files in the folder you open. It also reads files outside that folder that your
  bundle points to, such as a notebook in a shared `../common` folder, the local files such code
  imports or runs, and the `.gitignore` files above the bundle in the same Git repository.
- It runs the Databricks CLI you installed (`databricks bundle validate`), with fixed arguments.
- To find that CLI, it may also run `databricks --version` on each `databricks` file on your
  `PATH`, and on the one the Databricks extension ships. On Windows only, when the CLI isn't
  found, it runs `%SystemRoot%\System32\reg.exe query` to read (never change) your stored
  `Path`, so a CLI installed after VS Code started is found without a restart.
- For Bundle Changes it also runs Git, to read the older version of your bundle. Git downloads
  nothing, and starts no program that the repository's settings name. A copy of that version goes
  in the system temp folder and is removed afterwards.
- It does not run code from your bundle, such as notebooks or build commands. The Databricks
  CLI itself can run code while it loads a bundle (shell commands under `experimental.scripts`,
  Python under the `python` section), so the extension starts it with
  `DATABRICKS_BUNDLE_RESTRICTED_CODE_EXECUTION` set, which makes the CLI refuse. A test runs
  this against every supported CLI version. Versions 0.2.0 and older did not set it. CLI
  versions older than v0.246.0 don't know this variable and run that code anyway, so use a
  supported CLI (v0.299.0 or newer).
- It writes nothing into the folder you open. For a real target the CLI keeps working files in
  `<bundle>/.databricks`, so the extension sets `DATABRICKS_BUNDLE_TMP` to a folder in the
  system temp folder instead. A test checks that the bundle folder is unchanged after a check.
  Where other users share the temp folder (`/tmp` on Linux), that folder is created for your
  user only, and one another user made or a link is never used: a new private folder is.
  The one exception to writing nothing is Git's own `.git/index` file: for Bundle Changes, Git may
  update its list of unchanged files there, as it does when you run `git diff` yourself.
- Usage telemetry never includes paths, names or file contents, and can be turned off.
  See the [README](README.md#telemetry).

## Credential handling

Databricks Bundle Inspector leaves Databricks sign-in and credentials to the official Databricks CLI.

The extension:

- Does not open or parse the Databricks config file (`~/.databrickscfg`, or the file
  `DATABRICKS_CONFIG_FILE` names) or OAuth token caches to sign in or to find your profiles.
- Does not request, store or send Databricks access tokens, refresh tokens or client secrets.
- Finds your profiles with the CLI's `databricks auth profiles` command only, and keeps each
  profile's name, host and sign-in type. It never asks the CLI about a single profile, as that
  can make the CLI sign in with it. While the sign-in terminal is open it checks when that file
  last changed and how big it is, never what it holds, for up to 10 minutes.
- Never runs `databricks auth token`, `databricks auth env` or `databricks auth describe`.
- Signs in by typing `databricks auth login` into a terminal for you to run; it never runs it
  itself.
- Passes VS Code's environment to the Databricks CLI unchanged, so a sign-in set with variables
  such as `DATABRICKS_TOKEN` keeps working. It does not read those values, and the profile
  commands above get none of them.
- Reads your git config files only to find your global git ignore file, and keeps nothing else
  from them.
- Makes no network requests while showing the structural preview. Older Databricks CLI versions
  may contact a profile's workspace to read its public settings when the extension lists
  profiles; no credential is sent. When you check a real target, the Databricks CLI contacts
  that target's workspace.
- Does not include credentials in telemetry.

A test runs the Databricks CLI with made-up credentials and fails if the structural preview
makes a request, or if a credential appears in what the extension shows or in any request.

These choices limit how much the extension touches your credentials, but they are not a
sandbox. Like any VS Code extension, it runs with the permissions of the VS Code extension host.
