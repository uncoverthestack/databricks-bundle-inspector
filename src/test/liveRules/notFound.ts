/**
 * Failed on a workspace, and the inspector doesn't say so, by probe and variant. Without a target
 * (`preview`) and with one. A new line here needs a reason a user would accept. Checked by
 * liveTestedBundles.integration.test.ts, and shown in docs/tested-rules.md.
 */
export const NOT_FOUND: Record<"preview" | "target", Record<string, string>> = {
  preview: {
    "environments_from_variable/broken": "says it isn't checked: the environments are in a variable",
    "multiple_task_types/broken": "the second type is only in the target",
    "pipeline_setting_not_set/broken_in_called_function": "the setting is read in a helper function: which functions call each other isn't followed",
    "resource_reference_not_found/broken_from_variable": "the reference is in a variable's value: checked once a target is picked",
    "run_target_outside_bundle/broken": "says it isn't followed: the notebook is outside the bundle, and one that ran looks the same",
    "run_text_above_loses_widgets/broken_ipynb_variable": "a Python variable, not a widget: the inspector doesn't check those",
    "unresolved_variable/broken": "a variable without a value: one can be given when deploying",
    "widget_dynamic_create/broken": "says it isn't checked: the names of its widgets are only known when it runs",
  },
  target: {
    "pipeline_setting_not_set/broken_in_called_function": "as in the preview",
    "run_target_outside_bundle/broken": "as in the preview",
    "run_text_above_loses_widgets/broken_ipynb_variable": "as in the preview",
    "widget_dynamic_create/broken": "as in the preview",
  },
};
