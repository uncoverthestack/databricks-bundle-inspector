import { beforeAll, describe, expect, test } from "@jest/globals";
import type { PathPart } from "../../bundle/diff/bundleDiff.js";
import { LAYER_OF_SETTING, layerOf, listedPath, type Layer } from "../../bundle/diff/layers.js";
import { BundleSchema, databricksCli, type SchemaSetting } from "./bundleSchemaSettings.js";
import { cliIsAtLeast } from "./cliVersion.js";

/** The layers of the bundle diff (#1142) on every setting of every resource type in the CLI's schema. */
const describeDiff = cliIsAtLeast(1, 26, 0) ? describe : describe.skip;

let settings: SchemaSetting[];
beforeAll(async () => {
  const schema = await BundleSchema.read();
  settings = schema.types().flatMap((type) => schema.settings(type));
});

const pathOf = ({ path }: SchemaSetting): PathPart[] => path.filter((part) => part !== "{k}").map((part) => (part === "[]" ? { key: "name", value: "x" } : part));
const inWords = ({ type, path }: SchemaSetting) => [type, ...path.filter((part) => part !== "[]" && part !== "{k}")].join(".");

/**
 * What Databricks' own name for a block says it is, the first that fits: a second opinion on the
 * list. Only names that leave no doubt are here.
 */
const SAYS: readonly (readonly [RegExp, Layer])[] = [
  [/Permission(Level)?$|^catalog\.Privilege|RunAs$|ExecutionIdentity$/, "access"],
  [/Notifications?$|NotificationSettings$|JobsHealth|^jobs\.Webhook$|Subscri(ption|ber)$|Tag(Pair)?$|\.Lifecycle|DependsOn$/, "other"],
  [/Schedule$|Trigger(Configuration)?$|^jobs\.(Continuous|QueueSettings)$|(Maintenance|Restart|OperationTime)Window$|PauseStatus$/, "schedule"],
  [/^compute\.|Clusters?(Autoscale)?$|^jobs\.(JobEnvironment|ComputeConfig|ComputeSpec)$|PipelinesEnvironment$|PipRequirements$/, "compute"],
  [/^jobs\.(TaskDependency|ConditionTask|RunIf)$/, "order"],
  // A `for_each_task` holds all the settings of the task it repeats.
  [/^jobs\.(?!ForEach)\w+Task$|\.Git(Source|Repository)$|^pipelines\.(Notebook|File)Library$|ParameterDefinition$/, "code"],
];

/** The settings the list puts in another layer than the block they are in, on purpose. */
const DECIDED: Readonly<Record<string, Layer>> = {
  // What a task runs on, inside the block that says what it runs.
  warehouse_id: "compute",
  dl_runtime_image: "compute",
  docker_image_url: "compute",
  priority_class: "compute",
  unity_catalog_image_path: "compute",
  // Who can use a cluster, and as whom it runs.
  data_security_mode: "access",
  google_service_account: "access",
  instance_profile_arn: "access",
  single_user_name: "access",
  ssh_public_keys: "access",
  // Names and tags are the same everywhere.
  branch: "names",
  cluster_name: "names",
  custom_tags: "other",
  // Who a SQL task's alert or dashboard is sent to, as in the other tasks.
  custom_subject: "other",
  pause_subscriptions: "other",
};

describeDiff(`the bundle diff's layers (${databricksCli})`, () => {
  test("every setting has a decision, and a block that is split names each of its settings", () => {
    const undecided = settings.filter((setting) => {
      const listed = LAYER_OF_SETTING[setting.type];
      const names = listedPath(setting.type, pathOf(setting));
      const found = names.map((_, index) => names.slice(0, names.length - index).join(".")).find((part) => listed?.has(part));
      return found === undefined || (found !== names.join(".") && [...listed!.keys()].some((other) => other.startsWith(`${found}.`)));
    });
    expect([...new Set(undecided.map(inWords))]).toEqual([]);
    expect(settings.length).toBeGreaterThan(2_000);
  });

  test("the list agrees with Databricks' own names for the blocks, or differs on purpose", () => {
    const differs = new Set<string>();
    let compared = 0;
    for (const setting of settings) {
      const block = setting.blocks.findLast((name) => SAYS.some(([pattern]) => pattern.test(name)));
      if (!block) continue;
      compared++;
      const [, says] = SAYS.find(([pattern]) => pattern.test(block))!;
      const layer = layerOf(setting.type, pathOf(setting));
      const last = inWords(setting).split(".").at(-1)!;
      if (layer !== says && layer !== DECIDED[last]) differs.add(`${inWords(setting)} is ${layer}, ${block} says ${says}`);
    }
    expect([...differs]).toEqual([]);
    expect(compared).toBeGreaterThan(800);
  });
});
