import { describe, expect, test } from "@jest/globals";
import { jobTriggerWords, schemaSecretWords, scopeBackendWords } from "../../../bundle/jobTrigger.js";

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

describe("jobTriggerWords: every way a job starts (#261)", () => {
  test("table update says any or all tables, and its wait times", () => {
    const tables = ["main.a.one", "main.a.two"];
    expect(jobTriggerWords({ trigger: { table_update: { table_names: tables, condition: "ALL_UPDATED" } } })?.full).toBe("When all 2 tables are updated");
    expect(jobTriggerWords({ trigger: { table_update: { table_names: tables, condition: "ANY_UPDATED" } } })?.full).toBe("When any of 2 tables is updated");
    // No condition, or one Databricks doesn't list: the words don't guess.
    for (const condition of ["SOME", "all_updated", " ALL_UPDATED"]) {
      expect(jobTriggerWords({ trigger: { table_update: { table_names: tables, condition } } })?.full).toBe("When 2 tables are updated");
    }
    expect(
      jobTriggerWords({ trigger: { table_update: { table_names: ["main.a.one"], wait_after_last_change_seconds: 120, min_time_between_triggers_seconds: 3600 } } })?.detail,
    ).toEqual(["main.a.one", "Waits until no table updates for 2 minutes", "At least 1 hour between trigger firings"]);
  });

  test("file arrival wait times; a zero or text wait adds nothing", () => {
    expect(jobTriggerWords({ trigger: { file_arrival: { url: "/Volumes/a/b/c/", wait_after_last_change_seconds: 90 } } })?.detail).toEqual([
      "/Volumes/a/b/c/",
      "Waits until no file activity for 90 seconds",
    ]);
    expect(jobTriggerWords({ trigger: { file_arrival: { url: "/Volumes/a/b/c/", wait_after_last_change_seconds: 0, min_time_between_triggers_seconds: "${var.gap}" } } })?.detail).toEqual([
      "/Volumes/a/b/c/",
    ]);
  });

  test("a model trigger names the model and what it waits for", () => {
    expect(jobTriggerWords({ trigger: { model: { securable_name: "main.ml.churn", condition: "MODEL_ALIAS_SET", aliases: ["champion"] }, pause_status: "PAUSED" } })).toEqual({
      label: "Trigger",
      short: "On model update · Paused",
      full: "When an alias is set on a model version (paused)",
      detail: ["main.ml.churn", "Aliases: champion"],
    });
    expect(jobTriggerWords({ trigger: { model: { securable_name: "main.ml.churn", condition: "MODEL_VERSION_READY" } } })?.full).toBe("When a model version is ready");
    for (const condition of ["OTHER", "model_created", " MODEL_CREATED", "__proto__"]) {
      expect(jobTriggerWords({ trigger: { model: { condition } } })?.full).toBe("When a model changes");
    }
  });

  test("a job completion trigger: SUCCESS when unset, as the CLI schema says", () => {
    expect(jobTriggerWords({ trigger: { job_completion: { jobs: [{ job_id: "123" }] } } })).toEqual({
      label: "Trigger",
      short: "After other jobs",
      full: "When 1 other job succeeds",
      detail: ["Job 123"],
    });
    expect(jobTriggerWords({ trigger: { job_completion: { jobs: [{ job_id: "1" }, { job_id: "2" }], if_status: "DONE" } } })?.full).toBe("When all 2 other jobs finish");
    expect(jobTriggerWords({ trigger: { job_completion: { jobs: [{ job_id: "1" }], if_status: "FAILED" } } })?.full).toBe("When 1 other job fails");
  });

  test("a triggers list with one entry reads as that trigger", () => {
    expect(jobTriggerWords({ triggers: [{ periodic: { interval: 2, unit: "DAYS" }, pause_status: "PAUSED" }] })).toEqual({
      label: "Trigger",
      short: "Every 2 days · Paused",
      full: "Every 2 days (paused)",
    });
    expect(jobTriggerWords({ triggers: [{ schedule: { quartz_cron_expression: "0 0 * * * ?" } }] })?.short).toBe("Every hour");
    expect(jobTriggerWords({ triggers: [{ continuous: {} }] })?.short).toBe("Continuous");
  });

  test("several triggers: a count on the box, each one in the details", () => {
    expect(
      jobTriggerWords({
        triggers: [
          { periodic: { interval: 1, unit: "HOURS" }, pause_status: "PAUSED" },
          { file_arrival: { url: "/Volumes/a/b/c/" }, sql_condition: { sql_query_id: "q1" }, pause_status: "PAUSED" },
        ],
      }),
    ).toEqual({
      label: "Trigger",
      short: "2 triggers · Paused",
      full: "All 2 triggers are paused",
      detail: ["Every hour (paused)", "When new files arrive (paused) · /Volumes/a/b/c/ · Runs only when query q1 returns rows"],
    });
  });

  test("list details keep the settings of each trigger together", () => {
    const words = jobTriggerWords({
      triggers: [
        { file_arrival: { url: "/Volumes/a/b/first/", wait_after_last_change_seconds: 120 } },
        { file_arrival: { url: "/Volumes/a/b/second/" }, sql_condition: { sql_query_id: "query", warehouse_id: "warehouse" } },
        { table_update: { table_names: ["main.a.one", "main.a.two"], condition: "ALL_UPDATED", min_time_between_triggers_seconds: 3600 } },
        { model: { securable_name: "main.ml.churn", aliases: ["champion"], condition: "MODEL_ALIAS_SET" } },
        { job_completion: { jobs: [{ job_id: "123", workspace_id: "456" }], if_status: "FAILED" } },
      ],
    });
    expect(words?.short).toBe("5 triggers");
    expect(words?.detail).toEqual([
      "When new files arrive · /Volumes/a/b/first/ · Waits until no file activity for 2 minutes",
      "When new files arrive · /Volumes/a/b/second/ · Runs only when query query returns rows · On warehouse warehouse",
      "When all 2 tables are updated · main.a.one · main.a.two · At least 1 hour between trigger firings",
      "When an alias is set on a model version · main.ml.churn · Aliases: champion",
      "When 1 other job fails · Job 123 (workspace 456)",
    ]);
  });

  test("preserves the count and position of unresolved entries", () => {
    const words = jobTriggerWords({ triggers: [{ periodic: { interval: 1, unit: "DAYS" } }, { unknown_kind: {} }, "${var.other_trigger}"] });
    expect(words?.short).toBe("3 triggers");
    expect(words?.detail).toEqual(["Every day", "Trigger 2: details unavailable", "Trigger 3: details unavailable"]);
    expect(jobTriggerWords({ triggers: ["${var.other_trigger}"] })).toEqual({
      label: "Trigger", short: "1 trigger", full: "1 trigger configured", detail: ["Trigger 1: details unavailable"],
    });
    expect(jobTriggerWords({ triggers: [{ periodic: { interval: "${var.interval}", unit: "DAYS" } }] })?.full)
      .toBe("Periodic trigger (interval or unit unavailable)");
    for (const unit of ["${var.unit}", "days", " DAYS", "SECONDS"]) {
      expect(jobTriggerWords({ triggers: [{ periodic: { interval: 1, unit } }] })?.full)
        .toBe("Periodic trigger (interval or unit unavailable)");
    }
    expect(jobTriggerWords({ triggers: "${var.triggers}" })?.short).toBe("Triggers unresolved");
    expect(jobTriggerWords({ triggers: [] })).toBeUndefined();
  });

  test("job completion with an explicit unresolved status does not assume SUCCESS", () => {
    expect(jobTriggerWords({ trigger: { job_completion: { if_status: "${var.status}", jobs: [{ job_id: "123" }] } } })?.full)
      .toBe("When 1 other job completes with the configured status");
    for (const if_status of ["UNKNOWN", "success", " SUCCESS", "__proto__"]) {
      expect(jobTriggerWords({ trigger: { job_completion: { if_status, jobs: [{ job_id: "123" }, { job_id: "456" }] } } })?.full)
        .toBe("When all 2 other jobs complete with the configured status");
    }
  });

  test("unresolved legacy and nested trigger settings do not look like a manual job", () => {
    expect(jobTriggerWords({ schedule: "${var.schedule}" })?.short).toBe("Schedule unresolved");
    expect(jobTriggerWords({ continuous: "${var.continuous}" })?.short).toBe("Continuous setting unresolved");
    expect(jobTriggerWords({ trigger: "${var.trigger}" })?.short).toBe("Trigger unresolved");
    expect(jobTriggerWords({ triggers: [{ file_arrival: "${var.arrival}", pause_status: "PAUSED" }] })?.short).toBe("Trigger unresolved · Paused");
  });

  test("the legacy fields still win over triggers", () => {
    expect(jobTriggerWords({ continuous: {}, triggers: [{ periodic: { interval: 1, unit: "DAYS" } }] })?.short).toBe("Continuous");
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

describe("schemaSecretWords (#1097)", () => {
  const words = (secret_storage: unknown) => schemaSecretWords({ secret_storage });

  test("an outside store says so, with the connection when its name is known", () => {
    const outside = { label: "Secrets", short: "outside secret store", full: "Kept in an outside secret store" };
    expect(words({ storage_type: "STORAGE_TYPE_EXTERNAL", connection_name: "prod_secrets" })).toEqual({ ...outside, detail: ["Connection: prod_secrets"] });
    expect(words({ storage_type: "STORAGE_TYPE_EXTERNAL" })).toEqual(outside);
    expect(words({ storage_type: "STORAGE_TYPE_EXTERNAL", connection_name: "${var.connection}" })).toEqual(outside);
  });

  test("near miss: Databricks' own storage, no setting, a variable, or a value the CLI doesn't have says nothing", () => {
    expect(schemaSecretWords({})).toBeUndefined();
    for (const storage of [
      undefined,
      null,
      "${var.storage}",
      [],
      {},
      { connection_name: "prod_secrets" },
      { storage_type: "STORAGE_TYPE_MANAGED" },
      { storage_type: "${var.type}" },
      { storage_type: "storage_type_external" },
      { storage_type: "EXTERNAL" },
      { storage_type: 1 },
    ]) {
      expect(words(storage)).toBeUndefined();
    }
  });
});
