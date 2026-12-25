// @ts-check
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import BundleSettingsPanel, { BundleProblemIcon } from "./BundleSettingsPanel";
import { Before, ChangeBadge, ChangeTag, MarkedName, OldNew } from "./ChangeBits";
import { LineSign, LineWord } from "./ChangedLines";
import PipelineDetails from "./PipelineDetails";
import ProblemBadge from "./ProblemBadge";
import SeverityIcon from "./SeverityIcon";
import SettingsList from "./SettingsList";
import TypeDot from "./TypeDot";
import { problemTone, problemWords as wordsForProblems } from "../lib/taskProblems";
import { CHANGED_COLOR, linkKey, nearestLine } from "../lib/changedDrawing";
import {
  contextOf,
  findMatches,
  checkedSentence,
  foldedGroupIds,
  isUnchecked,
  itemNote,
  linkedIds,
  groupOfSelected,
  linksOf,
  litByFind,
  namedOutside,
  noBoxProblemsWords,
  problemContext,
  problemsFirst,
  showsAllLines,
  goneSentence,
  sourceSentence,
  uncheckedSentence,
  taskWords,
  typeWords,
} from "../lib/overviewView";
import { hasTextSelection } from "../lib/textSelection";
import { UI_COLOR } from "../lib/vscodeTheme";
import MoreToggle from "./MoreToggle";

/**
 * The overview's bare background: the scroll area, the grid, a column, or the space inside a
 * group between its boxes. Not a box, a heading, a button, a note or any other text.
 */
const BACKGROUND = "[data-overview-scroller], [data-overview-canvas], section, [data-overview-group]";

/** @typedef {import("../../bundle/bundleOverview").OverviewItem} OverviewItem */
/** @typedef {import("../../bundle/bundleOverview").OverviewLink} OverviewLink */
/** @typedef {import("../../bundle/bundleOverview").BundleOverview} Overview */
/** @typedef {Map<string, { view: import("../lib/pipelineView").PipelineViewModel, panel: import("../lib/pipelineView").PipelinePanel }>} Pipelines */
/** @typedef {"selected" | "related" | "plain" | "dimmed"} RowState */
/** @typedef {import("../lib/changedDrawing").LinkChange} LinkChange */
/** @typedef {import("../../bundle/diff/words/bundleChanges").ChangeMark} ChangeMark */
/**
 * What changed, on the Bundle Changes tab (issue 1145). The inspector passes none of it, and then
 * nothing here is different.
 * @typedef {{
 *   boxes: ReadonlySet<string>,
 *   touched: ReadonlySet<string>,
 *   lit: ReadonlySet<string> | null,
 *   gone: ReadonlySet<string>,
 *   notes: ReadonlyMap<string, string>,
 *   links: ReadonlyMap<string, LinkChange>,
 *   markOf: (id: string) => ChangeMark | undefined,
 *   panel: import("react").ReactNode,
 *   detailsOf: (item: OverviewItem) => import("react").ReactNode,
 *   afterLinksOf: (item: OverviewItem) => import("react").ReactNode,
 * }} OverviewChanges `boxes` have a change in view; `touched` have any change, in view or not; `lit` are the ones to light when one kind of change is picked; `gone` are only in the old version.
 */
/** @typedef {(file: string, line?: number | null, column?: number | null, resourceType?: string) => void} OpenFile */

const COLUMNS = [
  { id: "workloads", title: "Workloads", empty: "Nothing in this bundle runs or shows data." },
  { id: "uses", title: "What they use", empty: "No compute, secrets or data in this bundle." },
];

/** What a line says about its change, beside the name in a box's details. */
/** @param {{ change: LinkChange | undefined }} props */
function LinkChangeWords({ change }) {
  if (!change) return null;
  if (change.state === "oldName") return <span className="text-warning"> · still uses {change.oldName}</span>;
  return change.state === "removed" ? <span className="text-gone"> · link removed</span> : <span className="text-added"> · + new link</span>;
}

/**
 * A job of this bundle has its own graph to open; a pipeline only its data flow, and only
 * when it has SQL or Python sources to draw it from (issue 436).
 * @param {OverviewItem} item
 * @param {Pipelines | undefined} pipelines
 * @param {OverviewChanges | undefined} changes only a job that is still here has a graph to show them on
 */
function opens(item, pipelines, changes) {
  if (changes) return item.kind === "job" && item.source === "bundle" && !changes.gone.has(item.id);
  if (item.source !== "bundle" || !item.resourceKey) return false;
  // A Lakebase project opens its branches (issue 543).
  if (item.kind === "job" || item.kind === "postgres_projects") return true;
  return item.kind === "pipeline" && Boolean(pipelines?.get(item.id)?.panel.dataFlow?.opens);
}

/**
 * What the box's link and the details' button open.
 * @param {OverviewItem} item
 */
function openWords(item) {
  if (item.kind === "postgres_projects") return "branches";
  return item.kind === "pipeline" ? "data flow" : `${typeWords(item)} graph`;
}

/** The link on the box: `Open ›`, `Data flow ›`, `Branches ›`. */
/** @type {Record<string, string>} */
const LINK_WORDS = { pipeline: "Data flow ›", postgres_projects: "Branches ›" };
/** @type {Record<string, string>} */
const LINK_ROOM = { pipeline: "pr-[5.75rem]", postgres_projects: "pr-[5.5rem]" };

/** How many problems a box's details list before "and N more". */
const MAX_PROBLEMS_SHOWN = 3;

/** @param {OverviewItem} item */
function problemCount(item) {
  return item.problems.errors + item.problems.warnings;
}

/** @param {OverviewItem} item */
function problemWords(item) {
  return wordsForProblems(item.problems);
}

/**
 * One box: a resource, or something the bundle names from outside.
 * @param {{
 *   item: OverviewItem,
 *   note: string,
 *   state: RowState,
 *   onHover: (id: string | null) => void,
 *   onToggle: (id: string) => void,
 *   onOpen: (item: OverviewItem) => void,
 *   register: (id: string, element: HTMLElement | null) => void,
 *   pipelines: Pipelines | undefined,
 *   changes: OverviewChanges | undefined,
 *   tagOnLine: boolean,
 * }} props `tagOnLine`: a line drawn from this box says it uses an old name, so the box doesn't.
 */
function OverviewRow({ item, note, state, onHover, onToggle, onOpen, register, pipelines, changes, tagOnLine }) {
  const mark = changes?.markOf(item.id);
  const tag = mark?.tagIsOnLine && tagOnLine ? undefined : mark?.tag;
  const problems = problemCount(item);
  const selected = state === "selected";
  const related = state === "related";
  // A box that isn't linked to the active one fades its frame and dot, never its text, so
  // it stays readable at 4.5:1 (issue 425); the themes suite measures it.
  const dimmed = state === "dimmed";
  const canOpen = Boolean(onOpen) && opens(item, pipelines, changes);
  const row = (
    <button
      ref={(element) => register(item.id, element)}
      type="button"
      data-overview-item={item.id}
      data-dimmed={dimmed || undefined}
      aria-pressed={selected}
      title={[`${typeWords(item)} ${item.label}`, mark?.gone ? goneSentence(item, changes?.gone ?? new Set()) : sourceSentence(item), problems ? problemWords(item) : ""]
        .filter(Boolean)
        .join("\n")}
      onMouseEnter={() => onHover(item.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(item.id)}
      onBlur={() => onHover(null)}
      onClick={() => onToggle(item.id)}
      onDoubleClick={canOpen ? () => onOpen(item) : undefined}
      onKeyDown={
        canOpen
          ? (event) => {
              // Enter opens the job, the pipeline's data flow or the project's branches. Space selects it, as on every box.
              if (event.key !== "Enter") return;
              event.preventDefault();
              onOpen(item);
            }
          : undefined
      }
      style={{
        borderColor: item.problems.errors
          ? UI_COLOR.error
          : selected
            ? UI_COLOR.accent
            : related
              ? // Full strength: a paler blue falls under 3:1 against the canvas in most themes.
                UI_COLOR.accent
              : dimmed
                ? `color-mix(in srgb, ${UI_COLOR.boxLine} 45%, transparent)`
                : UI_COLOR.boxLine,
        backgroundColor: selected
          ? `color-mix(in srgb, ${UI_COLOR.accent} 10%, ${UI_COLOR.widget})`
          : UI_COLOR.widget,
      }}
      className={`relative z-10 flex h-10 w-full items-center gap-2.5 rounded-xl border pl-3 text-left transition-colors hover:border-fg-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        canOpen ? (LINK_ROOM[item.kind] ?? "pr-[4.25rem]") : "pr-3"
      } ${namedOutside(item) ? "border-dashed" : "border-solid"}`}
    >
      <span className={`flex shrink-0 ${dimmed ? "opacity-45" : ""}`}>
        <TypeDot kind={item.kind} ring={item.source === "default"} />
      </span>
      {/* Shortened when the marks after it need the room, so they never run past the box's edge. */}
      <span className={`min-w-0 max-w-[65%] truncate text-[13px] font-medium ${dimmed ? "text-muted" : "text-fg"}`}>
        <MarkedName name={item.label} mark={mark} />
      </span>
      {/* With under 2rem left, the words wrap to a second line that is cut off: "j…" says nothing. */}
      <span className="flex h-4 min-w-0 flex-1 flex-wrap overflow-hidden text-right text-[11px] leading-4 text-muted">
        <span className="h-4 w-0" aria-hidden="true" />
        <span data-box-note className="min-w-8 flex-1 truncate">
          {note}
          {mark?.rename && (
            <>
              {" · "}
              <OldNew {...mark.rename} />
            </>
          )}
        </span>
      </span>
      <ChangeTag words={tag} />
      <ChangeBadge mark={mark} />
      {problems > 0 && <ProblemBadge count={problems} tone={problemTone(item.problems)} title={problemWords(item)} />}
    </button>
  );
  if (!canOpen) return row;
  // The Open link sits on the box, not in it: a button cannot hold another button.
  return (
    <div className="relative">
      {row}
      <button
        type="button"
        data-overview-open={item.id}
        aria-label={
          item.kind === "pipeline"
            ? `Open the data flow of pipeline ${item.label}`
            : item.kind === "postgres_projects"
              ? `Open the branches of Postgres project ${item.label}`
              : `Open ${typeWords(item)} ${item.label}`
        }
        title={
          item.kind === "pipeline"
            ? "Open the pipeline's data flow"
            : item.kind === "postgres_projects"
              ? "Open the project's branches"
              : `Open the ${typeWords(item)}'s graph`
        }
        onClick={() => onOpen(item)}
        onMouseEnter={() => onHover(item.id)}
        onMouseLeave={() => onHover(null)}
        className="absolute right-2 top-1/2 z-20 -translate-y-1/2 rounded-md px-1.5 py-1 text-[11px] text-link hover:bg-hover hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {LINK_WORDS[item.kind] ?? "Open ›"}
      </button>
    </div>
  );
}

/** What the selected box is, where it is defined, and what it is linked to. */
/**
 * @param {{
 *   overview: Overview,
 *   item: OverviewItem,
 *   itemById: Map<string, OverviewItem>,
 *   onSelect: (id: string | null) => void,
 *   onOpen: (item: OverviewItem) => void,
 *   onOpenFile?: OpenFile | undefined,
 *   onClose: () => void,
 *   pipelines: Pipelines | undefined,
 *   resolveName?: ((value: string) => string) | undefined,
 *   openSections: Set<string>,
 *   onToggleSection: (title: string) => void,
 *   changes: OverviewChanges | undefined,
 * }} props
 */
function OverviewDetails({ overview, item, itemById, onSelect, onOpen, onOpenFile, onClose, pipelines, resolveName, openSections, onToggleSection, changes }) {
  const gone = changes?.gone.has(item.id) ?? false;
  // The bundle's settings card shows while no box is selected (issue 903); this goes back to it.
  const bundle = overview.bundle;
  const pipeline = item.kind === "pipeline" ? pipelines?.get(item.id) : undefined;
  const links = linksOf(overview, item.id);
  // A job that starts when this one finishes doesn't use it, so it has a list of its own (issue 1215).
  const uses = links.filter((link) => link.from === item.id && link.kind !== "starts");
  const usedBy = links.filter((link) => link.to === item.id && link.kind !== "starts");
  const starts = links.filter((link) => link.from === item.id && link.kind === "starts");
  const startsAfter = links.filter((link) => link.to === item.id && link.kind === "starts");
  const fileName = item.file ? item.file.split(/[\\/]/).pop() : "";
  // Past the first few, the rest open here (issue 1050): the Issues list folds alike problems,
  // so sending people there hid them again. A new box starts folded: the parent keys this by id.
  const [allProblems, setAllProblems] = useState(false);
  const problemList = item.problemList ?? [];
  const foldedProblems = Math.max(0, problemList.length - MAX_PROBLEMS_SHOWN);
  const shownProblems = allProblems ? problemList : problemList.slice(0, MAX_PROBLEMS_SHOWN);
  const linkList = (/** @type {string} */ title, /** @type {OverviewLink[]} */ list, /** @type {"from" | "to"} */ otherEnd) =>
    list.length > 0 && (
      <div className="flex flex-col gap-1.5">
        <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{title}</div>
        {list.map((link) => {
          const other = itemById.get(link[otherEnd]);
          if (!other) return null;
          return (
            <button
              key={`${link.from}->${link.to}`}
              type="button"
              onClick={() => onSelect(other.id)}
              title={other.label}
              className="flex min-w-0 max-w-full items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-xs text-fg hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {/* A long name is cut short and never widens the details; the title has it in full. */}
              <span className="min-w-0 max-w-[65%] shrink-0 truncate font-medium">{other.label}</span>
              <span className="min-w-0 flex-1 truncate text-muted">
                {link.taskNames.length > 0 ? taskWords(link.taskNames) : typeWords(other)}
                <LinkChangeWords change={changes?.links.get(linkKey(link))} />
              </span>
            </button>
          );
        })}
      </div>
    );
  return (
    <aside
      aria-label={`${typeWords(item)} ${item.label}`}
      data-overview-details={item.id}
      className="flex max-h-[45%] min-h-0 shrink-0 flex-col gap-3 overflow-y-auto border-t border-line bg-panel p-4 @5xl:max-h-none @5xl:w-80 @5xl:border-l @5xl:border-t-0"
    >
      {bundle && (
        <button
          type="button"
          data-overview-back-to-bundle
          onClick={onClose}
          title={changes ? "Back to all changes" : `Back to ${bundle.label} bundle settings`}
          className="flex min-w-0 max-w-full items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-sm font-semibold text-link hover:bg-hover hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span aria-hidden="true">‹</span>
          <span className="min-w-0 truncate">{bundle.label}</span>
          <BundleProblemIcon problems={bundle.problems} />
        </button>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-muted">{typeWords(item)}</div>
          <div className="truncate text-base font-semibold text-fg" title={item.label}>
            {gone ? <Before>{item.label}</Before> : item.label}
          </div>
          {pipeline?.panel.name && (
            <div className="truncate text-[11px] text-muted" title={pipeline.panel.name} data-pipeline-name>
              {pipeline.panel.name}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="rounded-md px-1.5 text-sm text-muted hover:bg-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          ×
        </button>
      </div>
      {!pipeline && <div className="text-xs leading-5 text-fg-soft">{gone && changes ? goneSentence(item, changes.gone) : `${sourceSentence(item)} ${changes ? "" : checkedSentence(item)}`.trim()}</div>}
      {onOpen && !pipeline && opens(item, pipelines, changes) && (
        <button
          type="button"
          data-overview-details-open
          onClick={() => onOpen(item)}
          className="self-start rounded-md border border-line bg-widget px-2.5 py-1 text-xs font-medium text-fg hover:border-line-strong hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Open {openWords(item)}
        </button>
      )}
      {changes?.detailsOf(item)}
      {/* A removed box's file is of the old version: each change links to its line there. */}
      {item.file && !gone && (
        <button
          type="button"
          onClick={() => item.file && onOpenFile?.(item.file, item.line, undefined, item.kind)}
          data-overview-open-file
          className="max-w-full self-start break-all text-left text-xs text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {fileName}
          {item.line ? `:${item.line}` : ""}
        </button>
      )}
      {problemCount(item) > 0 && !pipeline && (
        // Each problem with its fix (issue 1048), so nobody has to find it in the Problems panel.
        <div className="flex flex-col gap-1.5" data-overview-problems>
          <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{problemWords(item)}</div>
          {shownProblems.map((problem, index) => (
            <div key={index} className="flex gap-1.5 rounded-md border border-line bg-widget px-2 py-1.5" data-overview-problem={problem.severity}>
              <SeverityIcon severity={problem.severity} className="mt-0.5 shrink-0" style={{ color: problem.severity === "error" ? UI_COLOR.error : UI_COLOR.warning }} />
              {/* Task keys and paths can be one long word: they wrap, so the details never scroll sideways. */}
              <div className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                <div className="text-xs text-fg">
                  {problem.taskName && <span className="font-semibold">{problem.taskName}: </span>}
                  {problem.title}
                </div>
                {problem.fixHint && <div className="whitespace-pre-line text-[11px] leading-snug text-fg-soft">{problem.fixHint}</div>}
                {problem.file && (
                  <button
                    type="button"
                    onClick={() => problem.file && onOpenFile?.(problem.file, problem.line, problem.column)}
                    className="max-w-full self-start break-all text-left text-[11px] text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {problem.file.split(/[\\/]/).pop()}
                    {problem.line ? `:${problem.line}` : ""}
                  </button>
                )}
              </div>
            </div>
          ))}
          {foldedProblems > 0 && (
            <MoreToggle data-overview-more-problems open={allProblems} onToggle={() => setAllProblems((open) => !open)} className="self-start">
              {allProblems ? "Show fewer" : `Show ${foldedProblems} more`}
            </MoreToggle>
          )}
        </div>
      )}
      {item.trigger && (
        // A job's schedule or trigger in full (issue 733): the box shows only a few words.
        <div className="flex flex-col gap-1" data-overview-trigger>
          <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{item.trigger.label}</div>
          <div className="text-xs text-fg">{item.trigger.full}</div>
          {item.trigger.detail?.map((line) => (
            <div key={line} className="break-all font-mono text-[11px] text-muted">
              {line}
            </div>
          ))}
          {item.trigger.condition?.map((line, index) => (
            // A job's SQL condition (issue 737): the run goes ahead only when it is met.
            <div key={line} data-overview-condition className={index === 0 ? "text-xs text-fg" : "break-all text-[11px] text-muted"}>
              {line}
            </div>
          ))}
        </div>
      )}
      {!pipeline && item.settings && <SettingsList settings={item.settings} onOpenFile={(file, line) => file && onOpenFile?.(file, line, undefined, item.kind)} />}
      {pipeline && (
        <PipelineDetails
          view={pipeline.view}
          panel={pipeline.panel}
          onSelectItem={onSelect}
          onOpenFile={onOpenFile}
          onOpenDataFlow={() => onOpen?.(item)}
          resolveName={resolveName}
          settings={item.settings}
          openSections={openSections}
          onToggleSection={onToggleSection}
        >
          {linkList("Uses", uses, "to")}
        </PipelineDetails>
      )}
      {!pipeline && linkList("Uses", uses, "to")}
      {!pipeline && item.runtimeSecrets && item.runtimeSecrets.length > 0 && (
        // Secrets whose scope is set at run time (issue 535): listed, never joined into one box.
        <div className="flex flex-col gap-1.5" data-overview-runtime-secrets>
          {uses.length === 0 && <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">Uses</div>}
          {item.runtimeSecrets.map((secret, index) => (
            <div
              key={`${secret.label}-${index}`}
              title="The code doesn't name the secret scope, so it is set when the job runs"
              className="flex min-w-0 max-w-full items-center gap-2 px-1.5 py-1 text-xs"
            >
              <TypeDot kind="secret_scope" />
              <span className="min-w-0 max-w-[65%] shrink-0 truncate text-fg-soft">{secret.label}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{secret.taskNames.length > 0 ? taskWords(secret.taskNames) : "secret scope"}</span>
            </div>
          ))}
        </div>
      )}
      {linkList("Starts after", startsAfter, "from")}
      {linkList("Starts", starts, "to")}
      {/* A pipeline says what runs it under Run by. */}
      {!pipeline && linkList("Used by", usedBy, "from")}
      {changes?.afterLinksOf(item)}
      {!changes && item.source === "bundle" && !item.hasChecks && (
        <div className="rounded-lg border border-dashed border-line px-3 py-2 text-xs leading-5 text-muted">
          {uncheckedSentence(item)}
        </div>
      )}
    </aside>
  );
}

/**
 * The bundle overview: every resource as a box in two columns, with the links between
 * them. Pointing at a box, or focusing it, lights up what it is linked to; clicking keeps
 * it lit and shows its details. In a narrow panel the columns stack and no lines are drawn.
 */
/**
 * @param {{
 *   overview: Overview,
 *   background?: import("react").CSSProperties,
 *   selectedId: string | null | undefined,
 *   onSelect: (id: string | null) => void,
 *   onOpen: (item: OverviewItem) => void,
 *   onOpenFile?: OpenFile | undefined,
 *   hasTarget?: boolean | undefined,
 *   bundleFileLabel?: string | undefined,
 *   find?: string,
 *   problemsOnly?: boolean,
 *   onShowAll?: () => void,
 *   scrollMemoryRef?: { current: number | null },
 *   openedGroups?: Set<string>,
 *   onOpenGroup?: (id: string) => void,
 *   pipelines?: Pipelines,
 *   resolveName?: (value: string) => string,
 *   onCloseThanks?: (() => void) | undefined,
 *   changes?: OverviewChanges | undefined,
 * }} props
 */
export default function BundleOverview({
  overview,
  background,
  selectedId,
  onSelect,
  onOpen,
  onOpenFile,
  // A target is picked, so the bundle settings card shows that target's values.
  hasTarget = false,
  bundleFileLabel,
  // Typed in the header's search box: matching boxes stay lit, the rest fade.
  find = "",
  // The header's Issues switch: only boxes with a problem, and what they link to.
  problemsOnly = false,
  onShowAll,
  // Holds how far the overview was scrolled, kept by the panel while a job or pipeline is open.
  // `null` until the overview has been scrolled at all; 0 is the top, a real place.
  scrollMemoryRef,
  // The folded groups the user opened, kept by the panel for the same reason.
  openedGroups,
  onOpenGroup,
  // A pipeline's details and side panel model, by box id (issue 436).
  pipelines,
  resolveName,
  onCloseThanks,
  changes,
}) {
  const [hoverId, setHoverId] = useState(/** @type {string | null} */ (null));
  const setSelectedId = onSelect;
  // The opened sections of the bundle card and of pipelines' details, kept here so they stay
  // open from one box to the next.
  const [openSections, setOpenSections] = useState(() => /** @type {Set<string>} */ (new Set()));
  const toggleSection = (/** @type {string} */ title) =>
    setOpenSections((current) => {
      const next = new Set(current);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });
  const [localOpened, setLocalOpened] = useState(() => /** @type {Set<string>} */ (new Set()));
  const opened = useMemo(() => {
    const ids = new Set(openedGroups ?? localOpened);
    // A selected box never hides inside a folded group.
    const holding = groupOfSelected(overview, selectedId);
    if (holding) ids.add(holding);
    return ids;
  }, [openedGroups, localOpened, overview, selectedId]);
  const openGroup = (/** @type {string} */ id) => (onOpenGroup ? onOpenGroup(id) : setLocalOpened((current) => new Set(current).add(id)));
  /** @typedef {{ key: string, d: string, from: string, to: string, kind: OverviewLink["kind"], isInColumn: boolean }} LinkPath */
  const [paths, setPaths] = useState(/** @type {LinkPath[]} */ ([]));
  const [canvasWidth, setCanvasWidth] = useState(0);
  // The changed line under the pointer, on the Bundle Changes tab.
  const [pointedKey, setPointedKey] = useState(/** @type {string | null} */ (null));
  const canvasRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const rowElements = useRef(/** @type {Map<string, HTMLElement>} */ (new Map()));

  const itemById = useMemo(
    () => new Map(overview.groups.flatMap((group) => group.items).map((item) => [item.id, item])),
    [overview],
  );
  const selected = selectedId ? itemById.get(selectedId) : undefined;
  const matches = useMemo(() => findMatches(overview, find), [overview, find]);
  const foundLit = useMemo(() => (matches ? litByFind(overview, matches) : (changes?.lit ?? null)), [overview, matches, changes]);
  // Issues keeps the selected box too, so picking a search result never selects a hidden box.
  const kept = useMemo(() => {
    if (!problemsOnly) return null;
    const ids = changes ? contextOf(overview, changes.boxes) : problemContext(overview);
    // With no box to filter to, hiding the rest would leave an empty overview (issue 1138).
    if (ids.size === 0) return null;
    if (selected) ids.add(selected.id);
    return ids;
  }, [overview, problemsOnly, selected, changes]);
  const hiddenIds = kept ? overview.groups.flatMap((group) => group.items.filter((item) => !kept.has(item.id)).map(({ id }) => id)) : [];
  /** Whether one of these changed too, just not in what is picked: then the rest are never said to have no changes. */
  const anyTouched = (/** @type {string[]} */ ids) => ids.some((id) => changes?.touched.has(id));
  const baseFolded = useMemo(() => foldedGroupIds(overview), [overview]);
  // A folded group with a match, with a box kept by Issues, or with a changed box, opens.
  const folded = useMemo(() => {
    const keep = foundLit ?? kept ?? changes?.touched;
    if (!keep) return baseFolded;
    return new Set(
      [...baseFolded].filter((id) => !overview.groups.find((group) => group.id === id)?.items.some((item) => keep.has(item.id))),
    );
  }, [baseFolded, foundLit, kept, overview, changes]);
  // The boxes on screen: not filtered out by Issues, and not inside a group still folded.
  const shownIds = useMemo(() => {
    /** @type {Set<string>} */
    const ids = new Set();
    for (const group of overview.groups) {
      if (folded.has(group.id) && !opened.has(group.id)) continue;
      for (const item of group.items) if (!kept || kept.has(item.id)) ids.add(item.id);
    }
    return ids;
  }, [overview, folded, opened, kept]);
  // A box can leave the screen while pointed at or focused (a save removed it, Issues
  // filtered it out); it then gets no blur. Ignore it, or every other box would fade.
  const hovered = hoverId && shownIds.has(hoverId) ? hoverId : null;
  const activeId = hovered ?? (selected ? selected.id : null);
  const lit = useMemo(() => (activeId ? linkedIds(overview, activeId) : /** @type {Set<string>} */ (new Set())), [overview, activeId]);
  const allLines = showsAllLines(overview);

  const register = useCallback((/** @type {string} */ id, /** @type {HTMLElement | null} */ element) => {
    if (element) rowElements.current.set(id, element);
    else rowElements.current.delete(id);
  }, []);

  const measure = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const origin = canvas.getBoundingClientRect();
    /** @type {LinkPath[]} */
    const next = [];
    // Stacked columns (a narrow panel) get no lines at all, not even within one column:
    // the boxes' notes and details say what they are linked to.
    const [left, right] = [...canvas.querySelectorAll(":scope > section")].map((column) => column.getBoundingClientRect());
    const stacked = Boolean(left && right && right.top >= left.bottom);
    for (const link of stacked ? [] : overview.links) {
      const from = rowElements.current.get(link.from)?.getBoundingClientRect();
      const to = rowElements.current.get(link.to)?.getBoundingClientRect();
      if (!from || !to) continue;
      const y1 = from.top + from.height / 2 - origin.top;
      const y2 = to.top + to.height / 2 - origin.top;
      const isInColumn = Math.abs(from.left - to.left) < 1;
      let d;
      if (isInColumn) {
        // Same column. Stacked columns share one left edge too, and get no lines.
        if (itemById.get(link.from)?.column !== itemById.get(link.to)?.column) continue;
        const leftColumn = itemById.get(link.from)?.column === "workloads";
        const x = (leftColumn ? from.left : from.right) - origin.left;
        // Longer lines bend further out, so lines sharing a box nest instead of piling up
        // (issue 423 follow-up). Capped at 48: the curve's peak, three quarters of it, stays in
        // the canvas's 40px side padding.
        const offset = Math.min(48, 20 + Math.abs(y2 - y1) * 0.12);
        const bend = x + (leftColumn ? -offset : offset);
        d = `M${x} ${y1} C${bend} ${y1} ${bend} ${y2} ${x} ${y2}`;
      } else {
        const leftToRight = from.left < to.left;
        const x1 = (leftToRight ? from.right : from.left) - origin.left;
        const x2 = (leftToRight ? to.left : to.right) - origin.left;
        const middle = (x1 + x2) / 2;
        d = `M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`;
      }
      next.push({ key: linkKey(link), d, from: link.from, to: link.to, kind: link.kind, isInColumn });
    }
    setCanvasWidth(origin.width);
    setPaths((previous) =>
      previous.length === next.length && previous.every((path, index) => path.d === next[index]?.d && path.key === next[index]?.key)
        ? previous
        : next,
    );
  }, [overview, itemById]);

  useLayoutEffect(() => {
    measure();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [measure, opened, find, problemsOnly]);

  /** @type {(item: OverviewItem) => RowState} */
  const stateOf = (item) => {
    if (selected?.id === item.id) return "selected";
    // The two boxes of the line under the pointer.
    if (item.id === pointed?.from || item.id === pointed?.to) return "related";
    // While a search is typed it decides what is lit; pointing at a box still lights its links.
    if (foundLit && !hovered) return foundLit.has(item.id) ? "plain" : "dimmed";
    if (!activeId) return "plain";
    if (item.id === activeId || lit.has(item.id)) return "related";
    return "dimmed";
  };

  const isActive = (/** @type {LinkPath} */ path) =>
    activeId !== null ? path.from === activeId || path.to === activeId : matches !== null && (matches.has(path.from) || matches.has(path.to));
  const isFaded = (/** @type {LinkPath} */ path, /** @type {boolean} */ active) => {
    if (activeId !== null || matches) return !active;
    // One kind of change is picked: only the lines between its boxes stay lit.
    return Boolean(changes?.lit) && !(changes?.boxes.has(path.from) && changes.boxes.has(path.to));
  };

  // A faded line doesn't answer the pointer: the lit ones are what the user is looking at.
  const canPoint = (/** @type {LinkPath} */ path) => Boolean(changes?.links.has(path.key)) && !isFaded(path, isActive(path));
  const pointed = paths.find((path) => path.key === pointedKey && canPoint(path));
  const pointAt = (/** @type {import("react").MouseEvent} */ event) => {
    const target = /** @type {Element} */ (event.target);
    const { left, top } = event.currentTarget.getBoundingClientRect();
    const onSign = target.closest("[data-line]")?.getAttribute("data-line");
    const line = target.closest("[data-overview-item]")
      ? undefined
      : (paths.find((path) => path.key === onSign && canPoint(path)) ?? nearestLine(paths.filter(canPoint), event.clientX - left, event.clientY - top));
    setPointedKey(line?.key ?? null);
  };

  const toggle = (/** @type {string} */ id) => setSelectedId(selectedId === id ? null : id);

  const scrollerRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  // A box selected after the overview appears (from search, or from the details' links)
  // comes into view; a box already in view does not move.
  const firstSelection = useRef(true);
  useLayoutEffect(() => {
    if (firstSelection.current) {
      firstSelection.current = false;
      return;
    }
    if (selectedId) rowElements.current.get(selectedId)?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  // Back from a job or pipeline: where it was scrolled to, else the selected box in view.
  useLayoutEffect(() => {
    const saved = scrollMemoryRef?.current;
    if (typeof saved === "number" && scrollerRef.current) scrollerRef.current.scrollTop = saved;
    else if (selectedId) rowElements.current.get(selectedId)?.scrollIntoView?.({ block: "nearest" });
    // Only when the overview appears, not on every selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // The container query reads this wrapper's width, so the layout inside can change with
    // it; a container query never styles the container itself (issue 395).
    <div className="@container h-full" style={background}>
    <div
      className="flex h-full flex-col @5xl:flex-row"
      onKeyDown={(event) => {
        if (event.key === "Escape" && selectedId) {
          event.stopPropagation();
          setSelectedId(null);
        }
      }}
    >
      <div
        ref={scrollerRef}
        data-overview-scroller
        onScroll={(event) => {
          if (scrollMemoryRef) scrollMemoryRef.current = event.currentTarget.scrollTop;
        }}
        // A click on the bare background goes back to the bundle settings card, as a click on
        // the job graph's background clears its task (issue 903). Esc does the same by keyboard.
        onClick={(event) => {
          const target = /** @type {Element} */ (event.target);
          if (selectedId && target.matches?.(BACKGROUND) && !hasTextSelection()) setSelectedId(null);
        }}
        className="min-h-0 flex-1 overflow-auto"
      >
        <div
          ref={canvasRef}
          data-overview-canvas
          {...(changes ? { onMouseMove: pointAt, onMouseLeave: () => setPointedKey(null) } : {})}
          className="relative grid grid-cols-1 gap-x-28 gap-y-8 px-4 py-6 @3xl:grid-cols-2 @3xl:px-10"
        >
          <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
            <defs>
              <marker id="overview-runs" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" />
              </marker>
            </defs>
            {paths.map((path) => {
              const active = isActive(path);
              // A new or removed line always shows, in its own colour.
              const change = changes?.links.get(path.key);
              if (!allLines && !active && !change) return null;
              return (
                <path
                  key={path.key}
                  d={path.d}
                  fill="none"
                  data-overview-link={path.key}
                  stroke={change ? (change.state === "oldName" ? UI_COLOR.warning : CHANGED_COLOR[change.state]) : active ? UI_COLOR.accent : UI_COLOR.boxLine}
                  strokeWidth={active || change ? 1.75 : 1.25}
                  strokeDasharray={change?.state === "removed" ? "4 3" : undefined}
                  opacity={isFaded(path, active) ? 0.3 : 1}
                  markerEnd={path.kind === "uses" ? undefined : "url(#overview-runs)"}
                />
              );
            })}
            {/* In a pass of its own, so no line is drawn over a sign. */}
            {changes && paths.map((path) => {
              const change = changes.links.get(path.key);
              return change && <LineSign key={path.key} d={path.d} line={path.key} change={change} faded={isFaded(path, isActive(path))} right={canvasWidth} hasRoom={!path.isInColumn} />;
            })}
          </svg>
          {COLUMNS.map((column) => {
            const groups = overview.groups
              .filter((group) => group.column === column.id)
              .map((group) => ({
                ...group,
                items: problemsFirst(kept ? group.items.filter((item) => kept.has(item.id)) : group.items),
              }))
              .filter((group) => group.items.length > 0);
            const open = groups.filter((group) => !folded.has(group.id) || opened.has(group.id));
            const closed = groups.filter((group) => folded.has(group.id) && !opened.has(group.id));
            return (
              <section key={column.id} aria-label={column.title} className="flex min-w-0 flex-col gap-4">
                <h2 className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{column.title}</h2>
                {groups.length === 0 && !kept && <div className="text-xs text-muted">{column.empty}</div>}
                {column.id === "workloads" && problemsOnly && !kept && (
                  <div data-overview-no-problems className="text-xs text-muted">{changes ? "No changes in view." : noBoxProblemsWords(overview)}</div>
                )}
                {open.map((group) => (
                  <div
                    key={group.id}
                    data-overview-group={group.id}
                    data-unchecked={isUnchecked(overview, group) || undefined}
                    className="flex flex-col gap-2"
                  >
                    <h3 className="text-xs text-fg-soft">
                      {group.name}
                      {!changes && isUnchecked(overview, group) && <span className="text-muted"> · not checked yet</span>}
                    </h3>
                    {group.items.map((item) => (
                      <OverviewRow
                        key={item.id}
                        item={item}
                        note={changes?.notes.get(item.id) ?? itemNote(overview, item)}
                        state={stateOf(item)}
                        onHover={setHoverId}
                        onToggle={toggle}
                        onOpen={onOpen}
                        register={register}
                        pipelines={pipelines}
                        changes={changes}
                        tagOnLine={paths.some(({ key, from, isInColumn }) => from === item.id && !isInColumn && changes?.links.get(key)?.state === "oldName")}
                      />
                    ))}
                  </div>
                ))}
                {column.id === "workloads" && hiddenIds.length > 0 && (
                  <button
                    type="button"
                    data-overview-show-all
                    onClick={onShowAll}
                    className="relative z-10 flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-left text-xs text-muted hover:bg-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {hiddenIds.length} {anyTouched(hiddenIds) ? "other " : ""}
                      {hiddenIds.length === 1 ? "resource" : "resources"}
                      {anyTouched(hiddenIds) ? "" : ` with no ${changes ? "changes" : "problems"}`}
                    </span>
                    <span className="shrink-0">Show all ›</span>
                  </button>
                )}
                {closed.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-xs text-muted">{!changes ? "Not checked yet" : anyTouched(closed.flatMap(({ items }) => items.map(({ id }) => id))) ? "Other resources" : "Without changes"}</h3>
                    {closed.map((group) => (
                      <button
                        key={group.id}
                        type="button"
                        aria-expanded={false}
                        onClick={() => openGroup(group.id)}
                        className="relative z-10 flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-left text-xs text-fg hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <span className="min-w-0 flex-1 truncate">{group.name}</span>
                        <span className="shrink-0 text-muted">
                          {group.items.length} {group.items.length === 1 ? "resource" : "resources"} ›
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
          {changes && (
            // Over the boxes, which would cover the start of a word beside them.
            <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 h-full w-full">
              {pointed && changes.links.has(pointed.key) && (
                <LineWord d={pointed.d} change={/** @type {import("../lib/changedDrawing").LinkChange} */ (changes.links.get(pointed.key))} right={canvasWidth} isInColumn={pointed.isInColumn} />
              )}
            </svg>
          )}
        </div>
      </div>
      {!selected && changes?.panel}
      {!selected && !changes && overview.bundle && (
        <BundleSettingsPanel
          bundle={overview.bundle}
          hasTarget={hasTarget}
          fileLabel={bundleFileLabel}
          onOpenFile={onOpenFile}
          openSections={openSections}
          onToggleSection={toggleSection}
          onCloseThanks={onCloseThanks}
        />
      )}
      {selected && (
        <OverviewDetails
          key={selected.id}
          overview={overview}
          item={selected}
          itemById={itemById}
          onSelect={setSelectedId}
          onOpen={onOpen}
          onOpenFile={onOpenFile}
          onClose={() => setSelectedId(null)}
          pipelines={pipelines}
          resolveName={resolveName}
          openSections={openSections}
          onToggleSection={toggleSection}
          changes={changes}
        />
      )}
    </div>
    </div>
  );
}
