# Requirements after selecting a target

CLI v1.30.0, DEFAULT, 2026-12-06. `bundle validate -t probe -o json` rewrites `-r ./requirements.txt` to `-r /Workspace/.../files/requirements.txt`. The existing requirements file is ignored, so deploying this configuration succeeds and environment installation fails (paired live probes in `gitignored_requirements`). The mapper must retain the flag while mapping its path to the same local file as the other anchored paths.

`resolved-target.json` is a live-target recording for unit tests, distinct from structural `validated-bundle.json` recordings that CI can regenerate without signing in. The recording replaces workspace identity, host, bundle name and temporary local root with synthetic values. No resources were deployed to obtain the recording; the temporary validation workspace folder was removed.
