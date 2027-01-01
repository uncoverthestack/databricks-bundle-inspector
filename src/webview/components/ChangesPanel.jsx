// @ts-check
import { useState } from "react";
import { causeWords, changedFiles, checksOf, countEdits, filesNamed, foldAlike, foldWhere, joinedWords, linesOf, onlyWords, resourceLines, sharedFiles, variableWords } from "../../bundle/diff/words/bundleChanges";
import { beforeDeploy, moreWords } from "../../bundle/diff/words/changeLines";
import { KIND_WORDS, plural, sentenceOf } from "../../bundle/diff/words/changeWords";
import { aheadWords, checkedOut, comparedName } from "../../shared/comparedWith";
import { taskWords } from "../lib/overviewView";
import { useKeptFocus } from "../hooks/useKeptFocus";
import { Branches, BranchName, GO, LastBranchName } from "./BranchNames";
import { Before, FileTag, LineCount, MoreButton, OldNew, OpenDiff } from "./ChangeBits";
import SidePanel from "./SidePanel";

/** @typedef {import("../../bundle/diff/words/bundleChanges").PlacedChange} PlacedChange */
/** @typedef {import("../../bundle/diff/words/bundleChanges").ToldChange} ToldChange */
/** @typedef {import("../../bundle/diff/words/bundleSettings").PlacedSetting} PlacedSetting */
/** @typedef {import("../../bundle/diff/words/changeWords").ChangeKind} ChangeKind */
/** @typedef {import("../../bundle/diff/words/bundleChanges").MoreInTarget} MoreInTarget */
/** @typedef {import("../../bundle/diff/words/bundleChanges").Reached} Reached */
/** @typedef {import("../../bundle/diff/bundleDiff").DiffLocation} DiffLocation */
/** @typedef {(location: DiffLocation) => void} OpenLocation */
/** @typedef {{ has: (id: string) => boolean, set: (id: string, open: boolean) => void }} OpenLists The long lists shown in full, by name, kept while a box is looked at. */

const HEADING = "text-[10px] font-semibold uppercase tracking-[0.16em] text-muted";
const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const LINK = `max-w-full self-start break-all text-left text-[11px] text-link hover:text-link-active ${FOCUS}`;
// It names targets, which can be many: it wraps, and never makes the panel scroll sideways.
const PILL = "ml-auto max-w-full shrink-0 rounded-lg border border-line-strong px-1.5 text-[10px] text-fg-soft";

const CARD = "flex gap-1.5 rounded-md border border-line bg-widget px-2 py-1.5";
const WARNING = "border-l-2 border-l-warning";
/** From here on, the rest of a list is behind a link: written out, they fill screen after screen. */
const MOST_WRITTEN_OUT = 10;

/** @param {{ location: DiffLocation | undefined, onOpen: OpenLocation }} props */
function LineLink({ location, onOpen }) {
  if (!location) return null;
  return (
    <button type="button" className={LINK} title={location.file} data-change-line={location.version} onClick={() => onOpen(location)}>
      {location.file.split("/").pop()}:{location.line}
      {location.version === "old" && " in the old version"}
    </button>
  );
}

/** @param {{ change: ToldChange }} props */
function Text({ change }) {
  return (
    <span className="font-mono text-xs wrap-anywhere">
      {change.hidden ? <span className="font-sans text-muted">Value hidden: it is a secret</span> : <OldNew before={change.before} after={change.after} />}
    </span>
  );
}

/** The old and new text, when the sentence itself doesn't hold them. */
/** @param {{ change: ToldChange }} props */
function Values({ change }) {
  if (change.files) return <LineCount lines={linesOf(change.files)} />;
  return sentenceOf(change).holdsValue ? null : <Text change={change} />;
}

/** What changed and how, such as "parameter country changed". */
/** @param {{ change: ToldChange }} props */
function Words({ change }) {
  const { lead, name, holdsValue, tail } = sentenceOf(change);
  return (
    <>
      {lead}
      {lead && " "}
      {holdsValue ? <Text change={change} /> : <span className="font-medium text-fg">{name}</span>}
      {tail && ` ${tail}`}
    </>
  );
}

/** @param {string} words */
const asTitle = (words) => words.charAt(0).toUpperCase() + words.slice(1);

/** The lines that were edited: the setting's own, unless only its variables were, and theirs. */
/** @param {ToldChange} change */
const editedLines = ({ location, variables = [], onlyVariables }) => [...(onlyVariables ? [] : [location]), ...variables.map((variable) => variable.location)];

/** @param {{ change: ToldChange, allTargets: number }} props */
function Only({ change, allTargets }) {
  const words = onlyWords(change, allTargets);
  return words ? <span className={PILL} data-only-in>{words}</span> : null;
}

/**
 * One change in full, in the look of a problem in the details: words, old and new, the line, and
 * what to do about it.
 * @param {{
 *   change: PlacedChange,
 *   allTargets: number,
 *   onOpenLocation: OpenLocation,
 *   place?: { kind: string, name: string } | undefined,
 *   onPick?: (() => void) | undefined,
 *   onOpenPlace?: (() => void) | undefined,
 *   onOpenDiff?: ((file: string) => void) | undefined,
 * }} props `place` is said in front: the task or cluster it is in, or the resource.
 */
export function ChangeCard({ change, allTargets, onOpenLocation, place, onPick, onOpenPlace, onOpenDiff }) {
  const { check } = change;
  const head = (
    <>
      <span className="text-xs text-fg">
        {place && (
          <>
            <span className="text-fg-soft">{place.kind} </span>
            {onOpenPlace ? (
              <button type="button" title={`Show ${place.name} in its job`} onClick={onOpenPlace} className={`font-semibold text-link hover:text-link-active ${FOCUS}`}>
                {place.name}
              </button>
            ) : (
              <span className="font-semibold">{place.name}</span>
            )}
            {": "}
          </>
        )}
        <Words change={change} />
      </span>
      <Only change={change} allTargets={allTargets} />
    </>
  );
  // The line to write is the same wherever the old name still is, so it is said once.
  const code = [...new Set((check?.places ?? []).flatMap((item) => (item.code === undefined ? [] : [item.code])))];
  return (
    <div className={`${CARD} ${check ? WARNING : ""}`} data-change-card={change.id}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
        {onPick ? (
          <button type="button" onClick={onPick} className={`flex flex-wrap items-baseline gap-x-2 rounded text-left hover:text-link-active ${FOCUS}`}>
            {head}
          </button>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-2">{head}</div>
        )}
        <Values change={change} />
        {change.variables && <div className="text-[11px] text-fg-soft">From the {variableWords(change.variables)}</div>}
        {!change.variables && change.follows && <div className="text-[11px] text-fg-soft">From {causeWords(change)}</div>}
        {change.note && <div className="text-[11px] text-fg-soft">{change.note}</div>}
        {check && <div className="mt-0.5 text-[11px] leading-snug text-fg-soft">{check.text}</div>}
        {/* In VS Code's own colours for code, which has a background of its own. */}
        {code.map((line) => (
          <code key={line} className="font-mono text-[11px]">{line}</code>
        ))}
        {check?.places.map((item, index) => <LineLink key={index} location={item.location} onOpen={onOpenLocation} />)}
        {onOpenDiff && change.files && (change.files.length === 1 ? <OpenDiff {.../** @type {{ file: string, change: string }} */ (change.files[0])} onOpen={onOpenDiff} /> : <FileLinks files={change.files.map(({ file, ...changed }) => ({ name: file, ...changed }))} onOpenDiff={onOpenDiff} />)}
        {!check?.places.length && editedLines(change).map((location, index) => <LineLink key={index} location={location} onOpen={onOpenLocation} />)}
      </div>
    </div>
  );
}

/** What the changes reach past the direct links. Connected, never "will break". */
/** @param {{ reach: readonly Reached[], onSelect?: ((box: string) => void) | undefined }} props */
export function FurtherAlong({ reach, onSelect }) {
  if (reach.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-further-along>
      <div className={HEADING} title="Connected to this change through other resources">Further along</div>
      {reach.map(({ box, label, kind, tasks }) => (
        <button
          key={box}
          type="button"
          disabled={!onSelect}
          onClick={() => onSelect?.(box)}
          className={`flex min-w-0 items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-xs text-fg enabled:hover:bg-hover ${FOCUS}`}
        >
          <span className="min-w-0 max-w-[65%] shrink-0 truncate font-medium" title={label}>{label}</span>
          <span className="min-w-0 flex-1 truncate text-muted" title={tasks.join(", ")}>
            {tasks.length > 0 ? taskWords(tasks) : kind}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The changes of the selected box or task, above what its details always show.
 * @param {{
 *   changes: readonly PlacedChange[],
 *   selected: string,
 *   allTargets: number,
 *   onOpenLocation: OpenLocation,
 *   onOpenDiff: (file: string) => void,
 *   onOpenTask?: ((taskId: string) => void) | undefined,
 *   children?: import("react").ReactNode,
 * }} props `selected` is the box or task itself: it isn't named again on each card.
 */
export function ChangeSection({ changes, selected, allTargets, onOpenLocation, onOpenDiff, onOpenTask, children }) {
  if (changes.length === 0) return null;
  /** @param {PlacedChange} change */
  const placeOf = (change) => {
    // An old name left on this box: the change itself is on the resource that got the new one.
    if (change.box !== selected && change.owner !== selected && change.taskId !== selected) return { kind: change.ownerKind, name: change.ownerKey };
    // Nor is the selected cluster or task named on its own cards.
    return change.where === "" || change.taskId === selected || (change.box === selected && change.owner !== selected) ? undefined : { kind: change.whereKind, name: change.where };
  };
  return (
    <div className="flex flex-col gap-1.5" data-change-section>
      <div className={HEADING}>What changed</div>
      {changes.map((change) => {
        const { taskId } = change;
        return (
          <ChangeCard
            key={change.id}
            change={change}
            place={placeOf(change)}
            allTargets={allTargets}
            onOpenLocation={onOpenLocation}
            onOpenDiff={onOpenDiff}
            onOpenPlace={onOpenTask && taskId && taskId !== selected && change.owner === selected && !change.whole ? () => onOpenTask(taskId) : undefined}
          />
        );
      })}
      {children}
    </div>
  );
}

/** The Uses row's own look: one chip per kind of change in view. Nothing to choose with a single kind. */
/** @param {{ changes: readonly PlacedChange[], settings: readonly PlacedSetting[], kind: ChangeKind | "all", onKind: (kind: ChangeKind | "all") => void }} props */
export function KindRow({ changes, settings, kind, onKind }) {
  const kinds = /** @type {ChangeKind[]} */ (Object.keys(KIND_WORDS)).flatMap((id) => {
    const count = id === "settings" ? countEdits([], settings) : countEdits(changes.filter((change) => change.layer === id));
    return count > 0 ? [{ id, name: KIND_WORDS[id], count }] : [];
  });
  if (kinds.length < 2) return null;
  return (
    <div role="group" aria-label="Kind of change" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
      <span className="text-[11px] text-muted">Changes</span>
      {[{ id: /** @type {const} */ ("all"), name: "All kinds", count: countEdits(changes, settings) }, ...kinds].map(({ id, name, count }) => (
        <button
          key={id}
          type="button"
          aria-pressed={kind === id}
          data-change-kind={id}
          onClick={() => onKind(id)}
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs text-fg transition-colors hover:bg-hover ${FOCUS} ${kind === id ? "border-accent bg-hover" : "border-line-strong"}`}
        >
          {name}
          <span className="text-muted">{count}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Changes a job's graph has no place for, such as its schedule: they are on the job's box.
 * @param {{ count: number, onShow: () => void }} props
 */
export function OnTheJob({ count, onShow }) {
  if (count === 0) return null;
  return (
    <div data-on-the-job className="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-line px-4 py-2 text-xs text-fg-soft">
      <span>{plural(count, "change")} on the job itself, not on a task</span>
      <button type="button" className={GO} onClick={onShow}>
        {count === 1 ? "Show it" : "Show them"} ›
      </button>
    </div>
  );
}

/**
 * What other targets have and this view does not, so nobody takes one view for everything.
 * @param {{ more: readonly MoreInTarget[], where?: string, onTarget: (target: string) => void, row?: boolean, isAhead?: boolean | undefined }} props `isAhead`: these are another branch's.
 */
export function MoreIn({ more, where = "", onTarget, row = false, isAhead = false }) {
  const [open, setOpen] = useState(false);
  if (more.length === 0) return null;
  return (
    <div
      data-more-in
      className={row ? "flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line px-4 py-2" : "flex flex-col gap-1 rounded-md border border-line bg-widget px-2 py-1.5"}
    >
      {(open ? more : more.slice(0, 3)).map(({ target, changes, settings, isRenamed }) => {
        const checks = checksOf(changes).length;
        return (
          <span key={target} className="flex flex-wrap items-center gap-x-2 text-xs text-fg-soft">
            <span className="min-w-0 wrap-anywhere">
              <span className="font-semibold text-fg">{target}</span> has {moreWords({ changes, settings }, where, isAhead)}
              {checks > 0 && countEdits(changes, settings) > 0 && `, ${checks} to check ${beforeDeploy(isAhead)}`}
            </span>
            {!isRenamed && (
              <button type="button" data-go-to-target={target} className={`ml-auto ${GO}`} onClick={() => onTarget(target)}>
                Show in {target} ›
              </button>
            )}
          </span>
        );
      })}
      {more.length > 3 && <MoreButton open={open} count={more.length - 3} noun={more.length === 4 ? "target" : "targets"} sayNoun={!open} onOpen={setOpen} />}
    </div>
  );
}

/** One edit that shows in many resources: said once, with the resources behind it. */
/** @param {{ fold: import("../../bundle/diff/words/bundleChanges").Fold, boxLabel: (box: string) => string, onPick: (change: PlacedChange) => void, allTargets: number }} props */
function FoldedChange({ fold, boxLabel, onPick, allTargets }) {
  const [open, setOpen] = useState(false);
  const { list, boxes } = fold;
  const where = foldWhere(fold);
  const first = /** @type {PlacedChange} */ (list[0]);
  return (
    <div className="flex flex-col gap-1 rounded-md px-1.5 py-1" data-change-fold={boxes.length}>
      <span className="text-xs font-medium text-fg wrap-anywhere">{`${plural(boxes.length, first.ownerKind)}, same change${where && ` in ${where}`}`}</span>
      <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <span className="text-fg-soft"><Words change={first} /></span>
        <Values change={first} />
        <Only change={first} allTargets={allTargets} />
      </span>
      <span className="flex flex-wrap gap-x-3">
        {(open ? boxes : boxes.slice(0, 3)).map((box) => {
          const change = list.find(({ owner }) => owner === box) ?? first;
          return (
            <button key={box} type="button" className={LINK} onClick={() => onPick(change)}>
              {boxLabel(box)}
            </button>
          );
        })}
      </span>
      {boxes.length > 3 && <MoreButton open={open} count={boxes.length - 3} noun="resources" onOpen={setOpen} />}
    </div>
  );
}

/** One change to the bundle's own settings: it has no box, so its line and what uses it are here. */
/** @param {{ setting: PlacedSetting, allTargets: number, onPickBox: (box: string) => void, onOpenLocation: OpenLocation }} props */
function SettingRow({ setting, allTargets, onPickBox, onOpenLocation }) {
  const [open, setOpen] = useState(false);
  const { usedBy, note, onlyVariables, variables = [] } = setting;
  return (
    <div className="flex flex-col gap-0.5 px-1.5 py-1 wrap-anywhere" data-bundle-setting={`${setting.kind} ${setting.name}`.trim()}>
      <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
        <span className="text-fg-soft"><Words change={setting} /></span>
        <Values change={setting} />
        <Only change={setting} allTargets={allTargets} />
      </span>
      {onlyVariables && <span className="text-[11px] text-muted">From the {variableWords(variables)}</span>}
      {note && <span className="text-[11px] text-fg-soft">{note}</span>}
      {editedLines(setting).map((location, index) => <LineLink key={index} location={location} onOpen={onOpenLocation} />)}
      {usedBy.length > 0 && (
        <span className="flex flex-wrap items-baseline gap-x-3 text-[11px] text-fg-soft" data-used-by={usedBy.length}>
          Used by {plural(usedBy.length, "resource")}
          {(open ? usedBy : usedBy.slice(0, 3)).map(({ box, label }) => (
            <button key={box} type="button" className={LINK} onClick={() => onPickBox(box)}>{label}</button>
          ))}
          {usedBy.length > 3 && <MoreButton open={open} count={usedBy.length - 3} noun="resources" onOpen={setOpen} />}
        </span>
      )}
    </div>
  );
}

/** @param {{ settings: readonly PlacedSetting[], openLists: OpenLists } & Omit<Parameters<typeof SettingRow>[0], "setting">} props */
function BundleSettings({ settings, openLists, ...row }) {
  if (settings.length === 0) return null;
  const open = openLists.has("settings");
  return (
    <div className="flex flex-col" data-bundle-settings={settings.length}>
      <span className="px-1.5 text-xs font-medium text-fg">{KIND_WORDS.settings}</span>
      {(open ? settings : settings.slice(0, MOST_WRITTEN_OUT)).map((setting, index) => <SettingRow key={`${setting.place} ${index}`} setting={setting} {...row} />)}
      {settings.length > MOST_WRITTEN_OUT && (
        <div className="flex px-1.5 py-1">
          <MoreButton data-more-settings open={open} count={settings.length - MOST_WRITTEN_OUT} noun="settings" onOpen={(next) => openLists.set("settings", next)} />
        </div>
      )}
    </div>
  );
}

/** One warning for all that one edited variable, or one changed resource, does to several others, with each of them by name. */
/** @param {{ check: import("../../bundle/diff/words/bundleChanges").JoinedCheck, boxLabel: (box: string) => string, openLists: OpenLists, onPick: (change: PlacedChange) => void, onOpenLocation: OpenLocation, allTargets: number }} props */
function JoinedCard({ check, boxLabel, openLists, onPick, onOpenLocation, allTargets }) {
  const { id, list, boxes, cause, variables, isAlike, kinds } = check;
  const first = /** @type {PlacedChange} */ (list[0]);
  return (
    <div className={`${CARD} ${WARNING}`} data-joined-check={boxes.length}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-xs font-semibold text-fg">{asTitle(cause)}</span>
          <Only change={first} allTargets={allTargets} />
        </div>
        {isAlike.values ? <Text change={first} /> : isAlike.words && !sentenceOf(first).holdsValue && <span className="text-xs text-fg-soft"><Words change={first} /></span>}
        <div className="mt-0.5 text-[11px] leading-snug text-fg-soft">{joinedWords(check)}</div>
        {variables.map(({ name, location }) => <LineLink key={name} location={location} onOpen={onOpenLocation} />)}
        {kinds.map(({ kind, resources }) => {
          const name = `${id} ${kind}`;
          const open = openLists.has(name);
          const words = plural(2, kind).slice(2);
          return (
            <div key={kind} className="mt-1 flex flex-col gap-0.5" data-joined-kind={kind}>
              {kinds.length > 1 && <span className="text-[11px] text-muted">{asTitle(resources.length === 1 ? kind : words)}</span>}
              <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                {(open ? resources : resources.slice(0, MOST_WRITTEN_OUT)).map((change) => (
                  <button key={change.owner} type="button" className={LINK} data-changed-resource={change.owner} onClick={() => onPick({ ...change, box: change.owner })}>
                    {boxLabel(change.owner)}
                  </button>
                ))}
              </span>
              {resources.length > MOST_WRITTEN_OUT && (
                <MoreButton data-more-names={kind} open={open} count={resources.length - MOST_WRITTEN_OUT} noun={words} onOpen={(next) => openLists.set(name, next)} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const MAX_FILES = 5;

/** Every file with a change in view, once: how to see the changes as they are written. */
/** @param {{ changes: readonly PlacedChange[], settings: readonly PlacedSetting[], bundleFiles: readonly import("../../bundle/diff/bundleDiff").NewOrGoneFile[] | undefined, others: readonly import("../../bundle/diff/bundleDiff").ChangedFile[], onOpenDiff: (file: string) => void }} props */
function ChangedFiles({ changes, settings, bundleFiles, others, onOpenDiff }) {
  const [open, setOpen] = useState(false);
  /** @type {{ file: string, count?: number, lines?: import("../../bundle/diff/bundleDiff").ChangedFile["lines"], change?: string }[]} */
  const files = [...changedFiles(changes, settings, bundleFiles), ...filesNamed(changes), ...others];
  if (files.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-changed-files={files.length}>
      <div className={HEADING}>Changed files</div>
      {(open ? files : files.slice(0, MAX_FILES)).map(({ file, count, change, lines }) => (
        <div key={file} className="flex items-center gap-2">
          <div className="min-w-0 flex-1 text-xs text-fg wrap-anywhere">
            {file}
            <div className="text-[11px] text-muted"><FileTag change={change} />{lines && " "}<LineCount lines={lines} />{count !== undefined && change === undefined && plural(count, "change")}</div>
          </div>
          <OpenDiff file={file} change={change} onOpen={onOpenDiff} />
        </div>
      ))}
      {files.length > MAX_FILES && <MoreButton open={open} count={files.length - MAX_FILES} noun="files" onOpen={setOpen} />}
    </div>
  );
}

/** Each resource on one line. */
/** @param {{ changes: readonly PlacedChange[], boxLabel: (box: string) => string, openLists: OpenLists, onPick: (change: PlacedChange) => void }} props */
function ShortList({ changes, boxLabel, openLists, onPick }) {
  const lines = resourceLines(changes);
  const open = openLists.has("resources");
  return (
    <div className="flex flex-col" data-short-list={lines.length}>
      {(open ? lines : lines.slice(0, MOST_WRITTEN_OUT)).map(({ owner, kind, words, first }) => (
        <button
          key={owner}
          type="button"
          data-changed-resource={owner}
          title={`Show what changed in ${boxLabel(owner)}`}
          onClick={() => onPick(first)}
          className={`flex w-full items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-hover ${FOCUS}`}
        >
          <span className="min-w-0 max-w-[55%] shrink-0 truncate font-medium text-fg">{boxLabel(owner)}</span>
          <span className="shrink-0 text-muted">{kind}</span>
          <span className="min-w-0 flex-1 truncate text-right text-fg-soft">{words}</span>
          <span aria-hidden="true" className="shrink-0 text-muted">›</span>
        </button>
      ))}
      {lines.length > MOST_WRITTEN_OUT && (
        <div className="flex px-1.5 py-1">
          <MoreButton data-more-lines open={open} count={lines.length - MOST_WRITTEN_OUT} noun="resources" onOpen={(next) => openLists.set("resources", next)} />
        </div>
      )}
    </div>
  );
}

/** Files by name, each leading to its diff. */
/** @param {{ files: import("../../bundle/diff/words/compareWords").NotComparedNote["files"], onOpenDiff: (file: string) => void }} props */
function FileLinks({ files, onOpenDiff }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {(open ? files : files.slice(0, MAX_FILES)).map(({ name, change, lines }) => (
        <button key={name} type="button" className={LINK} title={`Open what changed in ${name}`} data-changed-file={change} onClick={() => onOpenDiff(name)}>
          {change === "removed" ? <Before>{name}</Before> : name}
          {change === "added" && <span className="text-added"> + new</span>}
          {lines && " "}
          <LineCount lines={lines} />
        </button>
      ))}
      {files.length > MAX_FILES && <MoreButton open={open} count={files.length - MAX_FILES} noun="files" onOpen={setOpen} />}
    </>
  );
}

/** @param {{ notes: readonly import("../../bundle/diff/words/compareWords").NotComparedNote[], onOpenLocation: OpenLocation, onOpenDiff: (file: string) => void }} props */
function NotCompared({ notes, onOpenLocation, onOpenDiff }) {
  if (notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-not-compared>
      <div className={HEADING}>Not compared</div>
      {notes.map(({ text, files, location }, index) => (
        <div key={index} className="flex flex-col gap-0.5 wrap-anywhere">
          <div className="text-xs text-fg-soft">{text}</div>
          <FileLinks files={files} onOpenDiff={onOpenDiff} />
          <LineLink location={location} onOpen={onOpenLocation} />
        </div>
      ))}
    </div>
  );
}

/** What the picked branch has and this tab doesn't show, and how to see it. @param {{ comparedWith: import("../../shared/changesMessages").ComparedWith, cameBack: { current: boolean }, onShow: () => void }} props `cameBack`: the user was just there. */
function IsAhead({ comparedWith, cameBack, onShow }) {
  const show = useKeptFocus(cameBack);
  const other = comparedName(comparedWith);
  const words = aheadWords(comparedWith);
  if (other === undefined || words === undefined) return null;
  return (
    <div data-is-ahead className="mt-1 wrap-anywhere">
      <BranchName {...other} /> {words}
      <button ref={show} type="button" data-show-ahead className={`block ${GO}`} onClick={onShow}>
        Show what's ahead ›
      </button>
    </div>
  );
}

/**
 * What the side panel shows while no box is selected: which target this is, then every change.
 * @param {{
 *   bundle: string,
 *   comparedWith: import("../../shared/changesMessages").ComparedWith,
 *   comparing: boolean,
 *   cameBack: { current: boolean },
 *   changes: readonly PlacedChange[],
 *   settings: readonly PlacedSetting[],
 *   total: number,
 *   noChanges: string,
 *   target: string | null,
 *   targets: readonly string[],
 *   more: readonly MoreInTarget[],
 *   notes: readonly import("../../bundle/diff/words/compareWords").NotComparedNote[],
 *   bundleFiles?: readonly import("../../bundle/diff/bundleDiff").NewOrGoneFile[] | undefined,
 *   otherFiles: readonly import("../../bundle/diff/bundleDiff").ChangedFile[],
 *   boxLabel: (box: string) => string,
 *   onPick: (change: PlacedChange) => void,
 *   onPickBox: (box: string) => void,
 *   onTarget: (target: string) => void,
 *   onOpenLocation: OpenLocation,
 *   onOpenDiff: (file: string) => void,
 *   openLists: OpenLists,
 *   onSwitchBranch: () => void,
 *   onPickBranch: () => void,
 *   onShowAhead: () => void,
 * }} props `cameBack`: the user was just looking at what is ahead on the other branch. `changes` and `settings` are those of the kind in view, of `total`. `bundleFiles` are the bundle's own that are new or gone. `otherFiles` came or went with the setting that names them. `comparing`: a newer comparison is on its way.
 */
export function ChangesPanel({ bundle, comparedWith, comparing, cameBack, changes, settings, total, noChanges, target, targets, more, notes, bundleFiles, otherFiles, boxLabel, onPick, onPickBox, onTarget, onOpenLocation, onOpenDiff, openLists, onSwitchBranch, onPickBranch, onShowAhead }) {
  const count = countEdits(changes, settings);
  const shared = sharedFiles(changes);
  const allTargets = targets.length;
  const others = targets.filter((name) => name !== target);
  const checks = checksOf(changes);
  const isAhead = comparedWith.showsAhead === true;
  // What has no changes, when there is another branch that may have some.
  const without = isAhead ? comparedName(comparedWith) : comparedWith.commitsAhead ? checkedOut(comparedWith) : undefined;
  const { folds, rest } = foldAlike(changes);
  const owners = [...new Set(rest.map(({ owner }) => owner))];
  return (
    <SidePanel
      aria-label={`Changes in ${bundle}`}
      data-changes-panel
      className="gap-3 overflow-y-auto p-4"
    >
      <div>
        <div className="text-[11px] text-muted">{isAhead ? "Ahead in" : "Changes in"}</div>
        <div className="truncate text-base font-semibold text-fg" title={bundle}>{bundle}</div>
      </div>
      <div className="text-xs leading-5 text-fg-soft">
        <div data-target-now={target ?? ""}>
          <span className="font-semibold text-fg">{target === null ? "Structural preview" : `Target: ${target}`}</span>
          {target === null && " · no target applied"}
        </div>
        <Branches comparedWith={comparedWith} onSwitch={onSwitchBranch} onPick={onPickBranch} />
        <div role="status">
          <span data-change-total={total} className="font-semibold text-fg">
            {total > 0 ? `${count === total ? plural(total, "change") : `${count} of ${plural(total, "change")}`}${isAhead ? " ahead" : ""}.` : without ? <>{noChanges} on <LastBranchName {...without} /></> : `${noChanges}.`}
          </span>
          {comparing && <span className="text-[11px] text-muted"> Comparing again…</span>}
        </div>
        {shared && <div data-shared-files={shared.names.length} className="text-[11px] text-muted" title={shared.names.join("\n")}>{shared.words}</div>}
        <IsAhead comparedWith={comparedWith} cameBack={cameBack} onShow={onShowAhead} />
      </div>
      <MoreIn more={more} onTarget={onTarget} isAhead={isAhead} />
      {more.length === 0 && others.length > 0 && (
        <div className="text-[11px] text-muted">
          {others.length > 3 ? "No other target has more changes." : `${others.join(" and ")} ${others.length === 1 ? "has" : "have"} no other changes.`}
        </div>
      )}
      <ChangedFiles changes={changes} settings={settings} bundleFiles={bundleFiles} others={otherFiles} onOpenDiff={onOpenDiff} />
      {checks.length > 0 && (
        <div className="flex flex-col gap-1.5" data-check-before-deploy>
          <div className={HEADING}>Check {beforeDeploy(isAhead)}</div>
          {checks.map((change) =>
            "kinds" in change ? (
              <JoinedCard key={change.id} check={change} boxLabel={boxLabel} openLists={openLists} onPick={onPick} onOpenLocation={onOpenLocation} allTargets={allTargets} />
            ) : (
              <ChangeCard
                key={change.id}
                change={change}
                allTargets={allTargets}
                place={change.whole && change.taskId === undefined ? undefined : { kind: change.ownerKind, name: boxLabel(change.owner) }}
                onOpenLocation={onOpenLocation}
                onPick={() => onPick(change)}
              />
            ),
          )}
        </div>
      )}
      {(settings.length > 0 || folds.length > 0 || owners.length > 0) && (
        <div className="flex flex-col gap-2" data-other-changes>
          <div className={HEADING}>{checks.length > 0 ? "Other changes" : count === total ? "All changes" : "Changes"}</div>
          <BundleSettings settings={settings} openLists={openLists} allTargets={allTargets} onPickBox={onPickBox} onOpenLocation={onOpenLocation} />
          {folds.map((fold) => (
            <FoldedChange key={fold.list[0]?.id} fold={fold} boxLabel={boxLabel} onPick={onPick} allTargets={allTargets} />
          ))}
          {owners.length > MOST_WRITTEN_OUT && <ShortList changes={rest} boxLabel={boxLabel} openLists={openLists} onPick={onPick} />}
          {owners.length <= MOST_WRITTEN_OUT && owners.map((owner) => {
            const list = rest.filter((change) => change.owner === owner);
            const first = /** @type {PlacedChange} */ (list[0]);
            // A resource that came or went is named in its own sentence.
            const isWhole = list.length === 1 && first.whole && first.taskId === undefined;
            return (
              <button key={owner} type="button" data-changed-resource={owner} onClick={() => onPick({ ...first, box: owner })} className={`flex flex-col gap-1 rounded-md px-1.5 py-1 text-left hover:bg-hover ${FOCUS}`}>
                {!isWhole && (
                  <span className="flex w-full items-baseline gap-2 text-xs font-medium text-fg wrap-anywhere">
                    {boxLabel(owner)}
                    <span className="font-normal text-muted">{first.ownerKind}</span>
                  </span>
                )}
                {list.map((change) => (
                  <span key={change.id} className="flex w-full flex-wrap items-baseline gap-x-2 text-xs">
                    <span className="text-fg-soft wrap-anywhere">
                      {change.where && (
                        <>
                          {change.whereKind} <span className="font-medium text-fg">{change.where}</span>:{" "}
                        </>
                      )}
                      <Words change={change} />
                    </span>
                    <Values change={change} />
                    <Only change={change} allTargets={allTargets} />
                    {change.note && <span className="w-full text-[11px] text-muted">{change.note}</span>}
                  </span>
                ))}
              </button>
            );
          })}
        </div>
      )}
      <NotCompared notes={notes} onOpenLocation={onOpenLocation} onOpenDiff={onOpenDiff} />
    </SidePanel>
  );
}
