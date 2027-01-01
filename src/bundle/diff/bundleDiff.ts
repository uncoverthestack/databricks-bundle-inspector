import { z } from "zod";
import { LAYERS } from "./layers.js";

/**
 * What changed in a bundle between two versions of its files (#102): facts only. Colours, layout,
 * shortened values and wording belong to the views that show it. Read by the VS Code view, the
 * report (#104) and the changed-files mapping (#103), so a change to a field's name or meaning
 * raises the version; a new optional field doesn't.
 */
export const BUNDLE_DIFF_SCHEMA_VERSION = 1;

/** `old` is where the branch started, `new` is what is on disk now. */
const VersionSchema = z.enum(["old", "new"]);

const LocationSchema = z.strictObject({
  version: VersionSchema,
  /** From the bundle folder, with `/`. */
  file: z.string(),
  line: z.int().positive(),
  column: z.int().positive(),
});

const ResourceSchema = z.strictObject({ type: z.string(), key: z.string() });

/** A setting's name, or a list item by the field that names it: `{ key: "task_key", value: "load" }`. */
const PathPartSchema = z.union([z.string(), z.strictObject({ key: z.string(), value: z.string() })]);

/** The part of a job a change belongs to, so a view can show it on the task graph. */
const JobPartSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("task"), task: z.string() }),
  /** `to` depends on `from`. */
  z.strictObject({ kind: z.literal("edge"), from: z.string(), to: z.string() }),
  z.strictObject({ kind: z.literal("shared"), list: z.enum(["job_clusters", "environments"]), name: z.string().optional() }),
  z.strictObject({ kind: z.literal("job") }),
]);

/** A resource, or the task or shared compute of a job that a wire starts or ends at. */
const WireEndSchema = z.strictObject({
  type: z.string(),
  key: z.string(),
  part: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("task"), task: z.string() }),
      z.strictObject({ kind: z.literal("shared"), list: z.enum(["job_clusters", "environments"]), name: z.string() }),
    ])
    .optional(),
});

/** One connection, in the direction a change travels: to what uses the thing, or to the task after it. */
const WireSchema = z.strictObject({
  from: WireEndSchema,
  to: WireEndSchema,
  kind: z.enum(["uses", "runsAfter"]),
  /**
   * The targets that have it in each version, and neither key when that version doesn't have it.
   * Empty in the structural preview.
   */
  old: z.array(z.string()).optional(),
  new: z.array(z.string()).optional(),
});

/** A variable, or `BUNDLE_NAME` for the bundle's own name, and where it is set. */
const VariableEditSchema = z.strictObject({ name: z.string(), location: LocationSchema.optional() });

/** One setting that is not what it was, of a resource or of the bundle itself. */
const EditSchema = z.strictObject({
  change: z.enum(["added", "removed", "changed"]),
  /** A name with a secret in it has a stand-in there, the same one everywhere (`SecretNames`). */
  path: z.array(PathPartSchema),
  /**
   * The values with variables filled in; a file path is from the bundle folder. For an item of a
   * list whose items have no name (`libraries`), the item. Never set for a whole resource.
   */
  before: z.json().optional(),
  after: z.json().optional(),
  /** `before` or `after` is one item of a list whose items have no name, and `path` is the list's. */
  listItem: z.literal(true).optional(),
  /** A secret's value, or a value that contains one: `before` and `after` are left out. */
  valueHidden: z.literal(true).optional(),
  /** The targets this holds for. Empty in the structural preview. */
  targets: z.array(z.string()),
  /** Where it is written: in the new version, or in the old one for something removed. */
  location: LocationSchema.optional(),
  /** The variables it uses whose value changed, and where each is set. */
  variables: z.array(VariableEditSchema).optional(),
  /** With `variables`: the setting itself is written as it was, so only they changed it. */
  onlyVariables: z.literal(true).optional(),
  /** The targets, among `targets`, where the same change is written somewhere else than `location`, or set by other variables. */
  writtenAt: z
    .array(
      z.strictObject({
        targets: z.array(z.string()),
        location: LocationSchema.optional(),
        variables: z.array(VariableEditSchema).optional(),
        onlyVariables: z.literal(true).optional(),
      }),
    )
    .optional(),
});

/** Why a deploy leaves a file out: the rule that does it. */
const NotUploadedSchema = z.enum(["gitignore", "syncExclude", "syncPaths", "link", "never"]);

/**
 * The files a setting names that have other content now (#103), while the setting may be the same.
 * Only names: what is in a file is never here.
 */
const ContentSchema = z.strictObject({
  /** As the setting has it, from the bundle folder: a file, a folder with a `/` at the end, or a pattern. */
  named: z.string(),
  /** Those that changed. What happened to each is in the comparison's `files`. */
  files: z.array(z.string()).min(1),
  /** Those a deploy may not upload, by the rules of the version on disk. */
  notUploaded: z.array(z.strictObject({ file: z.string(), by: NotUploadedSchema })).optional(),
});

const ChangeSchema = EditSchema.extend({
  /** The path is empty when the whole resource was added or removed. */
  resource: ResourceSchema,
  /** What kind of change it is, never how serious: that is `warning` and `oldNameIn`. */
  layer: z.enum(LAYERS),
  /**
   * A whole resource that is gone, and the one new resource of its type with the very same
   * settings: each names the other's key. A fact only, never "renamed": to a deploy they are two.
   */
  sameSettingsAs: z.string().optional(),
  jobPart: JobPartSchema.optional(),
  /** Set when it is the files that changed: `path` is the setting that names them, and there is no `before` or `after`. */
  content: ContentSchema.optional(),
  /**
   * All say "may": the diff doesn't know what is deployed. `mayStopDeploy` is a change that recreates
   * a resource `prevent_destroy` protects.
   */
  warning: z.enum(["mayBeDeleted", "mayBeRecreated", "mayStopDeploy"]).optional(),
  /** What happens to the tables or files in it when the deploy does what `warning` says, where that is known. */
  contents: z.enum(["lost", "restorable"]).optional(),
  /**
   * The setting is written as it was, and takes its value from this resource, which changed. Only
   * told when a deploy may create the resource again because of it: `warning` is always there too.
   */
  follows: ResourceSchema.optional(),
  /** After a rename or removal: the settings that named this resource in plain text, and still have the old name. */
  oldNameIn: z
    .array(z.strictObject({ resource: ResourceSchema, path: z.array(PathPartSchema), location: LocationSchema.optional() }))
    .optional(),
});

/**
 * A change to the bundle's own settings (#1136): everything outside `resources`. The path starts
 * with the section, such as `workspace`, `root_path`. A variable's value is under `default`, also
 * when it is a `lookup` or a target sets it, and as it is written. A target that only one version
 * has is `targets` and its name, with no values. The `include` list is never here: what it does
 * shows in the resources.
 */
const BundleSettingChangeSchema = EditSchema.extend({
  /** For a variable's value and the bundle's name: the resources that use it now, directly or through another variable. */
  usedBy: z.array(ResourceSchema).optional(),
  /**
   * It moves the folder where the CLI keeps its record of what it deployed. A deploy that finds no
   * record creates everything again, unless this machine still has one (tested on CLI v1.33.0).
   */
  movesRecord: z.literal(true).optional(),
});

const ChangedFileSchema = z.strictObject({
  /** From the bundle folder, with `/`. */
  file: z.string(),
  change: z.enum(["added", "removed", "changed"]),
  /** Left out for a file that isn't text, is too large, or that Git stores in another form. */
  lines: z.strictObject({ added: z.int().nonnegative(), removed: z.int().nonnegative() }).optional(),
});

const NewOrGoneFileSchema = z.strictObject({ file: z.string(), change: z.enum(["added", "removed"]) });

const FileReasonSchema = z.enum([
  "ignoredByGit",
  "notOnDisk",
  "inSubmodule",
  "gitFilter",
  "notDownloaded",
  "outsideRepository",
  "tooLarge",
  "brokenLink",
]);

/** What the comparison could not look at. Never the same as "no change". */
const NotAnalyzedSchema = z.discriminatedUnion("code", [
  /** The CLI left a setting out: a name it doesn't know, or the wrong kind of value. Its own words. */
  z.strictObject({
    code: z.literal("cliWarning"),
    message: z.string(),
    location: LocationSchema.optional(),
    versions: z.array(VersionSchema),
  }),
  /** The bundle's Python code isn't run, so what it defines or changes isn't seen. */
  z.strictObject({ code: z.literal("pythonCode"), changedFiles: z.array(z.string()), versions: z.array(VersionSchema) }),
  /**
   * Code files in the bundle folder that changed and that no resource names. Code that runs may
   * still load them: imports aren't followed. Files the `python` section names are in `pythonCode`.
   */
  z.strictObject({ code: z.literal("codeFiles"), files: z.array(ChangedFileSchema) }),
  /** Jobs that run files from a Git repository, not the ones here. Only when a code file changed that no resource names. */
  z.strictObject({ code: z.literal("gitSource"), resources: z.array(ResourceSchema) }),
  /** A bundle file git can't give both versions of, left out of both, or a link a resource names that leads out of reach. */
  z.strictObject({ code: z.literal("file"), file: z.string(), reason: FileReasonSchema }),
  /** A secret whose value is only known when the bundle is deployed. */
  z.strictObject({ code: z.literal("secretValue"), resource: ResourceSchema }),
  /** A value the workspace fills in, such as a `lookup` or the current user. */
  z.strictObject({ code: z.literal("needsSignIn"), reference: z.string(), resources: z.array(ResourceSchema) }),
  /** Renamed or removed resources that code can use by name: notebooks and other files aren't searched for the old name. */
  z.strictObject({ code: z.literal("oldNameInCode"), resources: z.array(ResourceSchema) }),
]);

/** Why there is nothing to show. Never shown as "no changes". */
const CannotCompareSchema = z.discriminatedUnion("code", [
  z.strictObject({ code: z.literal("noCli"), message: z.string() }),
  z.strictObject({ code: z.literal("cliTooOld"), version: z.string().optional(), needed: z.string() }),
  z.strictObject({ code: z.literal("noGit"), message: z.string() }),
  z.strictObject({ code: z.literal("noCommits") }),
  /** No branch to compare with was found, or the one asked for doesn't exist. */
  z.strictObject({ code: z.literal("noBranch"), branch: z.string().optional(), lastCommit: z.string() }),
  /** The branch shares no commit with this one, as in a shallow clone. */
  z.strictObject({ code: z.literal("noCommonCommit"), branch: z.string(), lastCommit: z.string() }),
  /** `movedFrom`: bundle files the old version had that are gone now. This bundle may be one of them, in another folder. */
  z.strictObject({ code: z.literal("noBundle"), version: VersionSchema, movedFrom: z.array(z.string()).min(1).optional() }),
  z.strictObject({ code: z.literal("file"), file: z.string(), reason: FileReasonSchema }),
  /** The CLI can't load one version. Its own words. */
  z.strictObject({ code: z.literal("notLoaded"), version: VersionSchema, message: z.string(), location: LocationSchema.optional() }),
  /** A `preinit` script runs before the CLI reads the included files, and bundle code is never run. */
  z.strictObject({ code: z.literal("preinitScript"), version: VersionSchema }),
]);

export const BundleDiffSchema = z.discriminatedUnion("status", [
  z.strictObject({
    schemaVersion: z.literal(BUNDLE_DIFF_SCHEMA_VERSION),
    status: z.literal("compared"),
    /** The branch compared with, unless a commit was asked for, and the commit the old version is from. */
    base: z.strictObject({ branch: z.string().optional(), commit: z.string() }),
    /** The targets both versions have. */
    targets: z.array(z.string()),
    changes: z.array(ChangeSchema),
    settings: z.array(BundleSettingChangeSchema),
    /** Everything that is joined to something, changed or not. The views decide how much of it to show. */
    wires: z.array(WireSchema),
    /**
     * Every changed file a resource names, or named, once however many use it: those in a `content`,
     * and those that are new or gone together with the setting that names them.
     */
    files: z.array(ChangedFileSchema),
    /** The bundle's own files that are new or gone. Left out when there are none. */
    bundleFiles: z.array(NewOrGoneFileSchema).min(1).optional(),
    /**
     * The same with no target applied, as the inspector shows a bundle before a target is picked: a
     * comparison of its own, never mixed with the targets. A setting every target overrides can
     * change here and in no target. The only comparison when the two versions share no target.
     */
    preview: z.strictObject({ changes: z.array(ChangeSchema), settings: z.array(BundleSettingChangeSchema), wires: z.array(WireSchema) }),
    /**
     * What changed in targets that have another name now, which `targets` doesn't have, while the CLI's
     * record of what they deployed stays where it was: the next deploy to the new name changes what
     * the old one created. Each `targets` in here has new names. Left out when there are none.
     */
    renamedTargets: z.strictObject({ changes: z.array(ChangeSchema), settings: z.array(BundleSettingChangeSchema) }).optional(),
    notAnalyzed: z.array(NotAnalyzedSchema),
  }),
  z.strictObject({
    schemaVersion: z.literal(BUNDLE_DIFF_SCHEMA_VERSION),
    status: z.literal("cannotCompare"),
    reason: CannotCompareSchema,
  }),
]);

export type DiffVersion = z.infer<typeof VersionSchema>;
export type DiffLocation = z.infer<typeof LocationSchema>;
export type DiffResource = z.infer<typeof ResourceSchema>;
export type PathPart = z.infer<typeof PathPartSchema>;
export type JobPart = z.infer<typeof JobPartSchema>;
export type Edit = z.infer<typeof EditSchema>;
export type BundleChange = z.infer<typeof ChangeSchema>;
export type BundleSettingChange = z.infer<typeof BundleSettingChangeSchema>;
export type WireEnd = z.infer<typeof WireEndSchema>;
export type Wire = z.infer<typeof WireSchema>;
export type NotAnalyzed = z.infer<typeof NotAnalyzedSchema>;
export type ChangedFile = z.infer<typeof ChangedFileSchema>;
export type NewOrGoneFile = z.infer<typeof NewOrGoneFileSchema>;
export type FileReason = z.infer<typeof FileReasonSchema>;
export type CannotCompare = z.infer<typeof CannotCompareSchema>;
export type BundleDiff = z.infer<typeof BundleDiffSchema>;
