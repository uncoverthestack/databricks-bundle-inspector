/**
 * Schedules `bundle deploy` refuses with "Invalid quartz_cron_expression", though `bundle validate`
 * passes (#1432): a job's `schedule`, a `schedule` in its `triggers` list, and an alert's. Checked
 * live, serverless, 2026-12-30: Databricks CLI v1.34.0, two runs per form, and the 5-part form on
 * v1.17.0 and v0.299.0.
 *
 * Two rules, and nothing else about the expression is judged:
 *
 * - It has 6 or 7 parts: seconds, minutes, hours, day of month, month, day of week, and a year or
 *   not. The usual cron has 5, with no seconds. How many spaces are between them doesn't matter.
 * - Exactly one of day of month and day of week is `?`.
 */
import type { SourceFile } from "./jobStructure.js";
import { deployedResources, entry, type Deployed, type RejectedSetting } from "./rejectedSettings.js";
import { keyLocator } from "./targetChecks.js";
import type { ParsedBundleConfig } from "./graph/bundleGraph.js";
import { joinPath, type Path } from "./settingVariables.js";
import { resolveExpressionForTarget } from "./targetResolution.js";

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
/** The parts both kinds of cron write the same way: `*`, `5`, `1-5`, `1,15` and `*` with a step. */
const SAME_IN_BOTH = /^(?:\*(?:\/\d+)?|\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/;
/** The lowest and highest number in the seconds, minutes, hours, day of month and month. A step is never higher either. */
const LIMITS = [[0, 59], [0, 59], [0, 23], [1, 31], [1, 12]] as const;

/** Whether Quartz has every number in these parts, given in its order: there is no hour 24, and no step of 60 minutes. */
const hasOnlyRealTimes = (parts: string[]) =>
  LIMITS.every(([lowest, highest], index) =>
    [...parts[index]!.matchAll(/(\/?)(\d+)/g)].every(([, step, number]) => Number(number) >= (step ? 1 : lowest) && Number(number) <= highest));

/**
 * Days of the week by name, or `*` for all of them. Numbers are read as the usual cron does, from
 * Sunday as 0, or 7: Quartz counts from 1. Quartz's week ends on Saturday, and its documentation
 * warns about ranges that go past the end, so those become a list: `5-7` is `FRI,SAT,SUN`.
 */
function weekdayNames(written: string): string | undefined {
  const all = new Set<string>();
  const items: string[] = [];
  for (const item of written.toUpperCase().split(",")) {
    const ends = item.split("-").map((day) => (/^[0-7]$/.test(day) ? Number(day) : WEEKDAYS.indexOf(day)));
    const [from, to = from] = ends as [number, number?];
    if (ends.length > 2 || ends.includes(-1)) return undefined;
    const days = Array.from({ length: (to < from ? to + 7 : to) - from + 1 }, (_, index) => WEEKDAYS[(from + index) % 7]!);
    days.forEach((day) => all.add(day));
    const isInOrder = days.length > 1 && !days.slice(1).includes("SUN");
    items.push(isInOrder ? `${days[0]}-${days.at(-1)}` : days.join(","));
  }
  return all.size === WEEKDAYS.length ? "*" : items.join(",");
}

/** The same times as Databricks takes them, when there is one way to write them. */
function corrected(parts: string[]): string | undefined {
  const isUsualCron = parts.length === 5;
  const quartz = isUsualCron ? ["0", ...parts] : parts;
  const [day, weekday] = [quartz[3]!, quartz[5]!];
  if (!hasOnlyRealTimes(quartz) || (isUsualCron && !parts.slice(0, 4).every((part) => SAME_IN_BOTH.test(part)))) return undefined;
  const withDays = (newDay: string, newWeekday: string) => quartz.map((part, index) => (index === 3 ? newDay : index === 5 ? newWeekday : part)).join(" ");
  if (day === "?" && weekday === "?") return withDays("*", "?");
  if (weekday === "*") return withDays(day, "?");
  // With the seconds there, a day's number may be counted as Quartz does or as other tools do.
  if (day !== "*" || (!isUsualCron && /\d/.test(weekday))) return undefined;
  const days = weekdayNames(weekday);
  return days && (days === "*" ? withDays("*", "?") : withDays("?", days));
}

/** What is wrong with a schedule, or nothing when these two rules hold. */
export function scheduleProblem(cron: string): { what: string; suggestion?: string } | undefined {
  // Text that isn't known before deploy.
  if (/[{}$]/.test(cron) || cron.trim() === "") return undefined;
  const parts = cron.trim().split(/\s+/);
  const hasRightLength = parts.length === 6 || parts.length === 7;
  const unset = hasRightLength ? [parts[3], parts[5]].filter((part) => part === "?").length : 0;
  if (hasRightLength && unset === 1) return undefined;
  const suggestion = hasRightLength || parts.length === 5 ? corrected(parts) : undefined;
  return {
    what: !hasRightLength ? `has ${parts.length} ${parts.length === 1 ? "part" : "parts"}, not 6 or 7`
      : unset === 0 ? 'has no "?" for the day of month or the day of week'
      : 'has "?" for both the day of month and the day of week',
    ...(suggestion ? { suggestion } : {}),
  };
}

/** The schedules one target deploys, with where each is written: in the target's own settings or not. */
function schedulesOf({ own, override }: Deployed, field: string): { path: Path; written: unknown; inOverride: boolean }[] {
  const inOverride = entry(entry(override, "schedule"), field);
  const listed = [own, override].flatMap((settings) => {
    const triggers = entry(settings, "triggers");
    // Databricks deploys a target's triggers next to the job's own.
    return Array.isArray(triggers)
      ? triggers.map((trigger, index) => ({ path: ["triggers", index, "schedule", field], written: entry(entry(trigger, "schedule"), field), inOverride: settings === override }))
      : [];
  });
  return [
    { path: ["schedule", field], written: inOverride ?? entry(entry(own, "schedule"), field), inOverride: (inOverride ?? undefined) !== undefined },
    ...listed,
  ];
}

const SCHEDULED = [
  { group: "jobs", what: "job", field: "quartz_cron_expression" },
  { group: "alerts", what: "alert", field: "quartz_cron_schedule" },
] as const;

/**
 * @param cliOutput What `bundle validate -o json` prints, before any path in it is changed.
 * @param activeTarget The target the CLI resolved, if any.
 */
export function findScheduleProblems(cliOutput: unknown, files: SourceFile[], activeTarget?: string | null): RejectedSetting[] {
  const { resolved, resourcesOf } = deployedResources(cliOutput, activeTarget);
  const locate = keyLocator(files);
  const valueAt = (path: Path) => files.map((file) => file.locations?.get(joinPath(path))).find((at) => at !== undefined);
  const findings: RejectedSetting[] = [];
  for (const { group, what, field } of SCHEDULED) {
    for (const { key, deployed } of resourcesOf(group)) {
      const mistakes = new Map<string, { path: Path; written: string; cron: string; target: string | undefined; inOverride: boolean; on: (string | undefined)[] }>();
      for (const at of deployed) {
        for (const { path, written, inOverride } of schedulesOf(at, field)) {
          if (typeof written !== "string") continue;
          const cron = resolveExpressionForTarget(written, cliOutput as ParsedBundleConfig, at.target).value;
          if (typeof cron !== "string" || !scheduleProblem(cron)) continue;
          const mistake = JSON.stringify([inOverride ? at.target : null, path, cron]);
          const same = mistakes.get(mistake);
          if (same) same.on.push(at.target);
          else mistakes.set(mistake, { path, written, cron, target: at.target, inOverride, on: [at.target] });
        }
      }
      for (const { path, written, cron, target, inOverride, on } of mistakes.values()) {
        const problem = scheduleProblem(cron)!;
        const suggestion = problem.suggestion;
        const where = resolved || on.length === deployed.length ? "" : ` on ${on.length === 1 ? "target" : "targets"} ${on.map((name) => `"${name}"`).join(", ")}`;
        const inTarget = inOverride ? target : resolved ? (activeTarget ?? undefined) : undefined;
        // A target's own first. Without a line of its own, such as one behind a merge, the setting it is in.
        const resource = ["resources", group, key];
        const places = [...(inTarget ? [["targets", inTarget, ...resource]] : []), resource];
        const location = places.map((place) => valueAt([...place, ...path])).find(Boolean) ??
          places.map((place) => locate([...place, String(path[0])])).find(Boolean) ?? locate(resource);
        const setting = joinPath(path);
        findings.push({
          kind: "invalid_schedule",
          resourceId: `resources.${group}.${key}`,
          field: inOverride || where ? `${setting}@${on.join(",")}` : setting,
          title: `Schedule "${cron}" of ${what} "${key}" ${problem.what}${where}, so deploy may fail.${suggestion ? ` Did you mean "${suggestion}"?` : ""}`,
          fixHint: suggestion
            ? `Write "${suggestion}" for the same times. Databricks uses Quartz cron: seconds first, and "?" for the day of month or the day of week. Deploy fails with "Invalid quartz_cron_expression".`
            : `Write it as Quartz cron, such as "0 0 8 * * ?" for 08:00 every day: seconds first, and "?" for the day of month or the day of week, exactly one of them. Give days of the week by name, such as MON-FRI: Quartz counts Sunday as 1. Deploy fails with "Invalid quartz_cron_expression".`,
          ...(suggestion && written === cron ? { rename: { from: written, to: suggestion } } : {}),
          ...(location ? { location } : {}),
        });
      }
    }
  }
  return findings;
}
