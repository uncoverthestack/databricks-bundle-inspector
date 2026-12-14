# run-job-widgets

`widget_not_set` on jobs that Run Job tasks call (#943). `child` is passed `env` by `parent` and `region` by a for-each task in `second`; nobody passes `unpassed`. `declares` declares job parameters, so `notebook_params` sent to it do not count.
