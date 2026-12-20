import { describe, expect, test } from "@jest/globals";
import { jobTriggerWords, scopeBackendWords } from "../../../bundle/jobTrigger.js";

const short = (job: Parameters<typeof jobTriggerWords>[0]) => jobTriggerWords(job)?.short;

describe("jobTriggerWords (#733)", () => {
  test("a schedule: words on the box, time zone and cron in the details", () => {
    expect(jobTriggerWords({ schedule: { quartz_cron_expression: "0 0 * * * ?", timezone_id: "UTC" } })).toEqual({
      label: "Schedule",
      short: "Every hour",
      full: "Every hour (UTC)",
      detail: ["0 0 * * * ?"],
    });
    expect(short({ schedule: { quartz_cron_expression: "0 0 2 * * ?" } })).toBe("Every day at 02:00");
    expect(short({ schedule: { quartz_cron_expression: "0 0 9 ? * MON-FRI" } })).toBe("Every weekday (Mon–Fri) at 09:00");
  });

  test("a schedule the words can't say says Scheduled; one too long for the box keeps its first part", () => {
    expect(jobTriggerWords({ schedule: { quartz_cron_expression: "0 0 9 1,L * ?", timezone_id: "Europe/Amsterdam" } })).toEqual({
      label: "Schedule",
      short: "Scheduled",
      full: "Cron schedule (Europe/Amsterdam)",
      detail: ["0 0 9 1,L * ?"],
    });
    expect(short({ schedule: { quartz_cron_expression: "${var.cron}" } })).toBe("Scheduled");
    // The details keep the whole sentence (#541).
    const long = jobTriggerWords({ schedule: { quartz_cron_expression: "0 0 0/4 ? * MON,WED,FRI" } });
    expect([long?.short, long?.full]).toEqual(["Every 4 hours", "Every 4 hours, on Monday, Wednesday, Friday"]);
    const docs = jobTriggerWords({ schedule: { quartz_cron_expression: "44 19 */1 * * ?", timezone_id: "Europe/Amsterdam" } });
    expect([docs?.short, docs?.full]).toEqual(["Every hour", "Every hour at 19 minutes 44 seconds past (Europe/Amsterdam)"]);
  });

  test("continuous, also when empty", () => {
    expect(jobTriggerWords({ continuous: {} })).toEqual({ label: "Trigger", short: "Continuous", full: "Runs continuously" });
    expect(short({ continuous: { pause_status: "UNPAUSED" } })).toBe("Continuous");
  });

  test("only the exact PAUSED value adds a pause label", () => {
    expect(short({ continuous: { pause_status: "PAUSED" } })).toBe("Continuous · Paused");
    expect(jobTriggerWords({ schedule: { quartz_cron_expression: "0 0 2 * * ?", pause_status: "PAUSED" } })?.full).toBe("Every day at 02:00 (paused)");
    expect(short({ trigger: { file_arrival: { url: "/Volumes/a/b/c/" }, pause_status: "PAUSED" } })).toBe("On file arrival · Paused");
  });

  test.each(["paused", "Paused", "UNPAUSED", undefined])("does not show a pause label for %s", (pause_status) => {
    const schedule = { quartz_cron_expression: "0 0 2 * * ?", ...(pause_status === undefined ? {} : { pause_status }) };
    expect(jobTriggerWords({ schedule })).toMatchObject({ short: "Every day at 02:00", full: "Every day at 02:00" });
  });

  test("triggers never put tables or paths on the box", () => {
    const tables = jobTriggerWords({ trigger: { table_update: { table_names: ["main.sales.orders", "main.sales.customers", "main.sales.returns"] } } });
    expect(tables).toEqual({
      label: "Trigger",
      short: "On table update",
      full: "When 3 tables are updated",
      detail: ["main.sales.orders", "main.sales.customers", "main.sales.returns"],
    });
    expect(jobTriggerWords({ trigger: { table: { table_names: ["main.a.b"] } } })?.full).toBe("When 1 table is updated");
    expect(jobTriggerWords({ trigger: { file_arrival: { url: "/Volumes/main/raw/landing/" } } })).toEqual({
      label: "Trigger",
      short: "On file arrival",
      full: "When new files arrive",
      detail: ["/Volumes/main/raw/landing/"],
    });
    expect(short({ trigger: { periodic: { interval: 4, unit: "HOURS" } } })).toBe("Every 4 hours");
    expect(short({ trigger: { periodic: { interval: 1, unit: "DAYS" } } })).toBe("Every day");
  });

  test("near miss: nothing set, an empty schedule, or a trigger with no kind gives nothing", () => {
    expect(jobTriggerWords({})).toBeUndefined();
    expect(jobTriggerWords({ schedule: {} })).toBeUndefined();
    expect(jobTriggerWords({ schedule: { quartz_cron_expression: "  " } })).toBeUndefined();
    expect(jobTriggerWords({ trigger: { pause_status: "PAUSED" } })).toBeUndefined();
    expect(jobTriggerWords({ continuous: "yes" })).toBeUndefined();
  });
});

describe("scopeBackendWords (#571)", () => {
  test("Databricks, none or a variable shows nothing; another value shows as written, in quotes", () => {
    expect(scopeBackendWords({ backend_type: "DATABRICKS" })).toBeUndefined();
    expect(scopeBackendWords({})).toBeUndefined();
    expect(scopeBackendWords({ backend_type: "${var.backend}" })).toBeUndefined();
    expect(scopeBackendWords({ backend_type: "AZURE_KEYVAULT" })).toEqual({ label: "Stored in", short: "Azure Key Vault", full: "Azure Key Vault" });
    expect(scopeBackendWords({ backend_type: "NEW_STORE" })?.short).toBe('"NEW_STORE"');
    // Near miss: the CLI matches enum values exactly, so other cases are not given a name.
    expect(scopeBackendWords({ backend_type: "azure_keyvault" })?.short).toBe('"azure_keyvault"');
    expect(scopeBackendWords({ backend_type: "databricks" })?.short).toBe('"databricks"');
    // The quotes keep an invalid value written as our own name apart from the valid one.
    expect(scopeBackendWords({ backend_type: "Azure Key Vault" })?.short).toBe('"Azure Key Vault"');
    // Spaces at either end are kept, so the invalid value doesn't look like the valid one.
    expect(scopeBackendWords({ backend_type: " AZURE_KEYVAULT" })?.short).toBe('" AZURE_KEYVAULT"');
    expect(scopeBackendWords({ backend_type: "DATABRICKS " })?.short).toBe('"DATABRICKS "');
    expect(scopeBackendWords({ backend_type: "   " })?.short).toBe('"   "');
    expect(scopeBackendWords({ backend_type: "" })).toBeUndefined();
    // Names that every object has are shown as written, not looked up (a crash for __proto__).
    for (const value of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(scopeBackendWords({ backend_type: value })).toEqual({ label: "Stored in", short: `"${value}"`, full: `"${value}"` });
    }
  });
});
