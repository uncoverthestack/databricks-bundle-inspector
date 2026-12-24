/** Lists of plain values whose order says nothing, such as whom to email. In any other, such as a program's arguments, it can. */
export const UNORDERED = new Set(
  `alerts columns_to_sync dependencies destination_ids destination_user_ids email_addresses email_recipients exclude_columns excluded_table_full_names exclusions
include_columns on_duration_warning_threshold_exceeded on_failure on_maintenance_complete on_maintenance_start on_start on_streaming_backlog_exceeded on_success
on_update_failure on_update_success privileges ssh_public_keys synonyms table_names user_api_scopes`.split(/\s+/),
);

/** Whether two lists have the same plain values, each as often, in a setting where the order says nothing. */
export function isOnlyReordered(before: readonly unknown[], after: readonly unknown[], setting: string, textOf: (value: unknown, version: "old" | "new") => string): boolean {
  if (before.length !== after.length || !UNORDERED.has(setting.split(".").at(-1)!)) return false;
  if ([...before, ...after].some((item) => typeof item === "object")) return false;
  const now = after.map((item) => textOf(item, "new")).sort();
  return before.map((item) => textOf(item, "old")).sort().every((text, index) => text === now[index]);
}
