import { isAtLeastVersion } from "../../databricksCli/parsing.js";
import { own } from "../ownKeys.js";
import type { BundleChange, DiffResource, DiffVersion, PathPart } from "./bundleDiff.js";
import { itemName, type SameValue, type ValueChange } from "./compareValues.js";
import { recreates, recreateWarning, whenRecreated } from "./deployWarnings.js";
import { RECREATE_SETTINGS } from "./recreateSettings.js";
import { isRecord, writtenOut, type Body, type ResolvedResources } from "./resolvedResources.js";

/**
 * What the next deploy may create again through another resource (#1232). A volume whose
 * `catalog_name` is `${resources.schemas.raw.catalog_name}` is written as it was, and still moves
 * when the schema does.
 *
 * Asked of `bundle plan` on a pretend workspace, on CLI v1.26.0 to v1.33.0 (2026-12-24), as
 * `recreatedByReference.integration.test.ts` does again.
 */

/**
 * Databricks moves what is in a catalog or schema along when that is renamed, so the CLI doesn't
 * create it again, from these releases on. Only these settings: a name that contains the schema's
 * is the resource's own.
 */
const MOVES_SINCE: Readonly<Record<string, string>> = {
  "schemas.catalog_name": "v1.27.0",
  "volumes.catalog_name": "v1.27.0",
  "volumes.schema_name": "v1.27.0",
  "registered_models.catalog_name": "v1.29.0",
  "registered_models.schema_name": "v1.29.0",
  "secrets.catalog_name": "v1.29.0",
  "secrets.schema_name": "v1.29.0",
};

/** What a deploy can rename in place. The ID is the full name, so that changes too. */
const RENAMED_IN_PLACE: ReadonlySet<string> = new Set(["catalogs", "schemas", "volumes", "registered_models"]);
/** The settings that make up that full name. */
const NAME_PARTS = ["catalog_name", "schema_name", "name"];

const REFERENCE = /(?<!\$)\$\{resources\.([^.[\]}]+)\.([^.[\]}]+)\.([^}]+)\}/g;

/** One `${resources.<type>.<key>.<field>}`. */
interface Reference {
  text: string;
  resource: DiffResource;
  field: string;
}

const referencesIn = (text: string): Reference[] => [...text.matchAll(REFERENCE)].map(([whole, type = "", key = "", field = ""]) => ({ text: whole, resource: { type, key }, field }));
/** The reference, when the text is that and nothing else. */
const onlyReference = (value: unknown): Reference | undefined => (typeof value === "string" ? referencesIn(value).find(({ text }) => text === value) : undefined);

/** A single text in a resource, with its place as the comparison writes it. */
interface WrittenText {
  text: string;
  path: PathPart[];
  setting: string;
}

function textsIn(value: unknown, path: PathPart[] = [], setting = ""): WrittenText[] {
  if (typeof value === "string") return [{ text: value, path, setting }];
  if (Array.isArray(value)) {
    const items = value.filter(isRecord);
    const field = items.length > 0 && items.length === value.length ? itemName(items, items) : undefined;
    return value.flatMap((item: unknown) => textsIn(item, field === undefined ? path : [...path, { key: field, value: (item as Body)[field] as string }], `${setting}.[]`));
  }
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => textsIn(item, [...path, key], setting === "" ? key : `${setting}.${key}`));
}

type Warning = NonNullable<BundleChange["warning"]>;

/** A setting written as it was, whose value changes with another resource. */
export interface FollowingChange {
  resource: DiffResource;
  path: PathPart[];
  /** Left out when only a deploy knows them, as for an ID. */
  before?: string;
  after?: string;
  /** The resource whose own change is behind it, and the setting of it when that is known. */
  follows: DiffResource;
  followedSetting?: string;
  warning: Warning;
}

export interface OwnChange {
  value: ValueChange;
  warning?: Warning;
}

export interface RecreationParts {
  old: ResolvedResources;
  new: ResolvedResources;
  target: string | undefined;
  cliVersion: string | undefined;
  /** What changed in the settings of a resource both versions have. */
  changesOf(resource: DiffResource): readonly ValueChange[];
  sameOf(type: string): SameValue;
}

/** The resource whose change gives a reference another value. */
type Behind = Pick<FollowingChange, "follows" | "followedSetting">;

export class Recreations {
  /** Those that follow, each after the ones it follows. */
  readonly following: FollowingChange[] = [];
  private readonly known = new Map<string, { own: OwnChange[]; isRecreated: boolean }>();
  private readonly behind = new Map<string, Behind | undefined>();

  constructor(private readonly parts: RecreationParts) {}

  /** The changes of a resource both versions have, each with what a deploy may do because of it. */
  ownChanges(resource: DiffResource): OwnChange[] {
    return this.look(resource).own;
  }

  private look(resource: DiffResource): { own: OwnChange[]; isRecreated: boolean } {
    const id = JSON.stringify([resource.type, resource.key]);
    const known = this.known.get(id);
    if (known) return known;
    const found: { own: OwnChange[]; isRecreated: boolean } = { own: [], isRecreated: false };
    // Before anything it refers to is looked at: resources that refer to each other end here.
    this.known.set(id, found);
    const [before, after] = [this.body(resource, "old"), this.body(resource, "new")];
    if (!before || !after) return found;
    const { cliVersion, changesOf, sameOf } = this.parts;
    found.own = changesOf(resource).map((value) => {
      const warning = this.movesAlong(resource, value, after) ? undefined : recreateWarning(resource.type, value, after, cliVersion, sameOf(resource.type));
      return { value, ...(warning ? { warning } : {}) };
    });
    const following = this.followingIn(resource, after, found.own);
    this.following.push(...following);
    found.isRecreated = following.length > 0 || found.own.some(({ warning }) => warning);
    return found;
  }

  private body({ type, key }: DiffResource, version: DiffVersion): Body | undefined {
    return this.parts[version].resources.get(type)?.get(key);
  }

  private inFull(text: unknown, version: DiffVersion): string {
    return writtenOut(text, "", "", this.parts[version], this.parts.target);
  }

  private followingIn(resource: DiffResource, body: Body, changed: readonly OwnChange[]): FollowingChange[] {
    // A job is only ever updated, and can have thousands of texts.
    if (!Object.hasOwn(RECREATE_SETTINGS, resource.type)) return [];
    const isChanged = (path: readonly PathPart[]) => changed.some(({ value }) => value.path.every((part, index) => JSON.stringify(part) === JSON.stringify(path[index])));
    return textsIn(body).flatMap(({ text, path, setting }): FollowingChange[] => {
      const references = referencesIn(text);
      if (references.length === 0 || !recreates(resource.type, setting, "changed", this.parts.cliVersion) || isChanged(path)) return [];
      const follows = references.map((reference) => this.changeBehind(reference)).find((found) => found !== undefined);
      if (!follows || this.movesAlong(resource, { change: "changed", setting, before: text, after: text }, body)) return [];
      const [before, after] = [this.inFull(text, "old"), this.inFull(text, "new")];
      return [{ resource, path, ...(before !== after ? { before, after } : {}), ...follows, warning: whenRecreated(body) }];
    });
  }

  /** The change that gives a reference another value: of the resource it names, or of one that takes it from in turn. */
  private changeBehind(reference: Reference): Behind | undefined {
    if (this.behind.has(reference.text)) return this.behind.get(reference.text);
    // Settings that refer to each other in a circle end here.
    this.behind.set(reference.text, undefined);
    const found = this.findChangeBehind(reference);
    this.behind.set(reference.text, found);
    return found;
  }

  private findChangeBehind(reference: Reference): Behind | undefined {
    const { resource, field } = reference;
    const [before, after] = [this.body(resource, "old"), this.body(resource, "new")];
    if (!before || !after) return undefined;
    const written = field.split(/\.|\[|\]/).filter((part) => part !== "").reduce<unknown>((value, part) => (Array.isArray(value) ? value[Number(part)] : isRecord(value) ? own(value, part) : undefined), after);
    if (written === undefined) {
      // Not in the bundle: an ID, or something else only Databricks knows. It is another one after the resource is created again.
      const isAnother = this.look(resource).isRecreated || (field === "id" && RENAMED_IN_PLACE.has(resource.type) && this.fullName(before, "old") !== this.fullName(after, "new"));
      return isAnother ? { follows: resource } : undefined;
    }
    const further = typeof written === "string" ? referencesIn(written).map((next) => this.changeBehind(next)).find((found) => found !== undefined) : undefined;
    if (further) return further;
    return this.inFull(reference.text, "old") !== this.inFull(reference.text, "new") ? { follows: resource, followedSetting: field } : undefined;
  }

  private fullName(body: Body, version: DiffVersion): string {
    return NAME_PARTS.flatMap((part) => (body[part] === undefined ? [] : [this.inFull(body[part], version)])).join(".");
  }

  /** Whether a catalog or schema of the bundle is renamed, and this setting only goes along with it. */
  private movesAlong({ type }: DiffResource, { change, setting, before, after }: Pick<ValueChange, "change" | "setting" | "before" | "after">, body: Body): boolean {
    const since = own(MOVES_SINCE, `${type}.${setting}`);
    const { cliVersion } = this.parts;
    if (since === undefined || change !== "changed" || (cliVersion !== undefined && isAtLeastVersion(cliVersion, since) === false)) return false;
    const parent = onlyReference(after) ?? this.namedInPlainText(setting, after, body);
    if (!parent || !RENAMED_IN_PLACE.has(parent.resource.type) || !NAME_PARTS.includes(parent.field)) return false;
    // It has to be in there already: one that comes from another schema is created again.
    if (this.inFull(before, "old") !== this.inFull(parent.text, "old")) return false;
    return !this.look(parent.resource).isRecreated;
  }

  /** The catalog or schema of the bundle a name in plain text is taken for, by the CLI's own rule: both names as they are written, and the first key. */
  private namedInPlainText(setting: string, name: unknown, body: Body): Reference | undefined {
    const type = setting === "schema_name" ? "schemas" : "catalogs";
    const isIt = (other: Body) => other.name === name && (type === "catalogs" || other.catalog_name === body.catalog_name);
    const [key] = [...(this.parts.new.resources.get(type) ?? [])].flatMap(([each, other]) => (isIt(other) ? [each] : [])).sort();
    return key === undefined ? undefined : { text: `\${resources.${type}.${key}.name}`, resource: { type, key }, field: "name" };
  }
}
