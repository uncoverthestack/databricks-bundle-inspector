/**
 * docs/tested-rules.md: every live rule probe as a row people can check for themselves. Written
 * from the probes by `npm run tested-rules:update`; testedRules.test.ts fails when they differ.
 */
import { CHECKS, type CheckStops } from "../../bundle/checkList.js";
import { NOT_FOUND } from "./notFound.js";
import { STEPS, type Probe } from "./probes.js";

type Stage = Extract<CheckStops, "silent" | "run" | "deploy" | "validate">;

/**
 * Where the mistake shows. A silent mistake's bundle may check for it and fail its own run, so
 * the check list decides those.
 */
export function stageOf(probe: Probe): Stage {
  if (CHECKS[probe.check as keyof typeof CHECKS].stops === "silent") return "silent";
  return STEPS.find((step) => probe.variants.broken![step] === "fail") ?? "silent";
}

const SECTIONS: { stage: Stage; summary: string; title: string; intro: string }[] = [
  {
    stage: "silent",
    summary: "Nothing fails, but it does something else",
    title: "Nothing fails, but it does something else",
    intro: "The bundle deploys without an error. To make the mistake visible, some of these test bundles look for it and fail their own run on purpose.",
  },
  { stage: "run", summary: "The deploy works, then the run fails", title: "The run fails", intro: "The bundle deploys. The job, pipeline or script fails once it runs." },
  { stage: "deploy", summary: "The deploy fails", title: "The deploy fails", intro: "`validate` passes, then Databricks or the Databricks CLI refuses the bundle." },
  {
    stage: "validate",
    summary: "`validate` stops it",
    title: "`validate` stops it",
    intro: "The Databricks CLI reports these itself when it validates a target. The inspector shows most of them before you pick one.",
  },
];

const heading = (title: string, count: number) => `${title} (${count})`;
/** GitHub's anchor for a heading. */
const anchor = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");

export function testedRulesPage(probes: readonly Probe[], newestCli: string): string {
  const order = Object.keys(CHECKS);
  const sections = SECTIONS.map((section) => ({
    ...section,
    probes: probes
      .filter((probe) => stageOf(probe) === section.stage)
      .sort((a, b) => order.indexOf(a.check) - order.indexOf(b.check) || (a.id < b.id ? -1 : 1)),
  }));
  const pastValidate = probes.filter((probe) => stageOf(probe) !== "validate").length;
  const older = probes.filter((probe) => probe.tested.cli !== newestCli).length;
  const variants = probes.flatMap((probe) => Object.keys(probe.variants));
  const broken = variants.filter((variant) => variant.startsWith("broken")).length;

  // Rows whose own bundle the inspector misses: always, or only until a target is picked.
  const missed = (mode: keyof typeof NOT_FOUND) => probes.filter((probe) => `${probe.id}/broken` in NOT_FOUND[mode]);
  const never = missed("target");
  const otherForms = Object.keys(NOT_FOUND.target).length - never.length;
  const needTarget = missed("preview").filter((probe) => !never.includes(probe));
  const list = (rows: Probe[]) => rows.map((probe) => `[${probe.mistake}](checks.md#${probe.check})`).join("; ");

  const row = (probe: Probe) => {
    const folder = `../src/test/liveRules/probes/${probe.id}`;
    const classic = probe.variants.classic_control ? `, [working on classic](${folder}/classic_control)` : "";
    return `| [${probe.mistake}](checks.md#${probe.check}) | ${probe.happens} | v${probe.tested.cli}<br>${probe.tested.date} | [broken](${folder}/broken), [working](${folder}/working)${classic} |`;
  };

  return [
    "<!-- Written by `npm run tested-rules:update` from src/test/liveRules/probes. Edit the probes, not this page. -->",
    "",
    "# What Databricks bundles do with a mistake in them",
    "",
    "[Back to the README](../README.md)",
    "",
    `\`databricks bundle validate\` can pass a bundle that then fails, or quietly does something else. This page lists **${probes.length} mistakes we made on purpose**, then deployed or ran on a real Databricks workspace to see what happens. **${pastValidate} of them get past \`validate\`.**`,
    "",
    "| What happens | Mistakes |",
    "| --- | --- |",
    ...sections.map((section) => `| [${section.summary}](#${anchor(heading(section.title, section.probes.length))}) | ${section.probes.length} |`),
    "",
    "UncoverTheStack ran these tests for [Databricks Bundle Inspector](../README.md), which warns about nearly all of them before you deploy ([the exceptions](#what-this-doesnt-show)). It is an independent project, not made by Databricks.",
    "",
    "## How each one was tested",
    "",
    "1. **Two small bundles.** One has the mistake. The other is as close to it as possible, without the mistake.",
    "2. **Both go to a real workspace** with `databricks bundle validate`, `deploy` and `run`, as far as each one gets.",
    "3. **The working one has to deploy and run.** Otherwise the failure could have another cause.",
    "4. **The error has to be the expected one**, so a failure for another reason doesn't count.",
    "5. **Each bundle runs at least twice**, under a new name each time. A run that got no compute doesn't count, for or against.",
    "",
    `Some mistakes have more than one form, so there are ${broken} bundles with a mistake and ${variants.length - broken} without. All of them are in this repository: the last column links to a pair.`,
    "",
    "To run one on a test workspace of your own, which deploys it, runs it and removes it again:",
    "",
    "```sh",
    "npm run live-rules -- --profile <profile> --probe duplicate_task_key",
    "```",
    "",
    "## What this doesn't show",
    "",
    "- **Your bundle.** These are small bundles with one mistake each, not large projects.",
    "- **Every kind of compute.** Most ran on serverless compute, few on classic. The records don't compare clouds or regions.",
    `- **Today's behaviour.** Databricks changes. ${older === 0 ? `All rows were tested on Databricks CLI v${newestCli}` : `${probes.length - older} rows were tested on Databricks CLI v${newestCli}, the other ${older} on another version`}, on the dates shown. Each week \`validate\` is repeated for all of them with the newest version, but not the deploy or the run.`,
    `- **That the inspector finds them all.** It says it can't check ${never.length} of them: ${list(never)}. It misses ${otherForms} more of the ${broken} bundles, another form of a mistake it does find. It finds ${needTarget.length} only once you pick a target: ${list(needTarget)}.`,
    "- **That `validate` was silent.** Getting past it means it reported no error. It prints a warning for a few of these.",
    "",
    "**Is a row wrong, or does your workspace do something else?** [Open an issue](https://github.com/uncoverthestack/databricks-bundle-inspector/issues/new) with your Databricks CLI version. We will test it again and correct the row.",
    ...sections.flatMap((section) => [
      "",
      `## ${heading(section.title, section.probes.length)}`,
      "",
      section.intro,
      "",
      "| Mistake | What happens | Tested on | Bundles |",
      "| --- | --- | --- | --- |",
      ...section.probes.map(row),
    ]),
    "",
  ].join("\n");
}
