/** Settings whose names people choose themselves, and what one of them is called. A test reads the CLI's schema and fails when one is missing. */
export const OWN_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    parameter: "base_parameters job_parameters named_parameters notebook_base_parameters notebook_params parameters python_named_params sql_params",
    tag: "custom_tags tags",
    "environment variable": "environment_vars spark_env_vars variables",
    "Spark setting": "spark_conf",
    "Postgres setting": "pg_settings",
    property: "properties table_properties",
    option: "client_config configs format_options options",
    configuration: "configuration",
    filter: "filters",
  }).flatMap(([word, settings]) => settings.split(" ").map((setting) => [setting, word])),
);

/** How a change that only came with the bundle's own name is told from one that came with a variable. No reference to a variable can have this name. */
export const BUNDLE_NAME = "bundle.name";
