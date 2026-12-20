import { describe, expect, test } from "@jest/globals";
import { jobTriggerWords } from "../../../bundle/jobTrigger.js";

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
    expect(jobTriggerWords({ trigger: { table_update: { table_names: tables, condition: "SOME" } } })?.full).toBe("When 2 tables are updated");
    expect(
      jobTriggerWords({ trigger: { table_update: { table_names: ["main.a.one"], wait_after_last_change_seconds: 120, min_time_between_triggers_seconds: 3600 } } })?.detail,
    ).toEqual(["main.a.one", "Waits until no table updates for 2 minutes", "At least 1 hour between runs"]);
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
    expect(jobTriggerWords({ trigger: { model: { condition: "OTHER" } } })?.full).toBe("When a model changes");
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
      full: "Runs on any of 2 triggers",
      detail: ["Every hour (paused)", "When new files arrive (paused), if its SQL condition is met"],
    });
  });

  test("near miss: an entry the words can't read is counted, not dropped; a list in a variable says nothing", () => {
    const words = jobTriggerWords({ triggers: [{ periodic: { interval: 1, unit: "DAYS" } }, { unknown_kind: {} }] });
    expect(words?.short).toBe("2 triggers");
    expect(words?.detail).toEqual(["Every day", "1 more not shown"]);
    expect(jobTriggerWords({ triggers: "${var.triggers}" })).toBeUndefined();
    expect(jobTriggerWords({ triggers: [] })).toBeUndefined();
  });

  test("the legacy fields still win over triggers", () => {
    expect(jobTriggerWords({ continuous: {}, triggers: [{ periodic: { interval: 1, unit: "DAYS" } }] })?.short).toBe("Continuous");
  });
});
