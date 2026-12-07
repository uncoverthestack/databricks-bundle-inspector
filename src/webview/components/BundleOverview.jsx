// @ts-check
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import BundleSettingsPanel from "./BundleSettingsPanel";
import PipelineDetails from "./PipelineDetails";
import ProblemBadge from "./ProblemBadge";
import SettingsList from "./SettingsList";
import TypeDot from "./TypeDot";
import { problemTone, problemWords as wordsForProblems } from "../lib/taskProblems";
import {
  BUNDLE_BOX_ID,
  findMatches,
  foldedGroupIds,
  isBundleSelected,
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
  sourceSentence,
  typeWords,
} from "../lib/overviewView";
import { UI_COLOR } from "../lib/vscodeTheme";

/** @typedef {import("../../bundle/bundleOverview").OverviewItem} OverviewItem */
/** @typedef {import("../../bundle/bundleOverview").OverviewLink} OverviewLink */
/** @typedef {import("../../bundle/bundleOverview").BundleOverview} Overview */
/** @typedef {Map<string, { view: import("../lib/pipelineView").PipelineViewModel, panel: import("../lib/pipelineView").PipelinePanel }>} Pipelines */
/** @typedef {"selected" | "related" | "plain" | "dimmed"} RowState */
/** @typedef {(file: string, line?: number | null, column?: number | null, resourceType?: string) => void} OpenFile */

const COLUMNS = [
  { id: "workloads", title: "Workloads", empty: "Nothing in this bundle runs or shows data." },
  { id: "uses", title: "What they use", empty: "No compute, secrets or data in this bundle." },
];

/**
 * A job of this bundle has its own graph to open; a pipeline only its data flow, and only
 * when it has SQL sources to draw it from (issue 436).
 * @param {OverviewItem} item
 * @param {Pipelines | undefined} pipelines
 */
function opens(item, pipelines) {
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
 * }} props
 */
function OverviewRow({ item, note, state, onHover, onToggle, onOpen, register, pipelines }) {
  const problems = problemCount(item);
  const selected = state === "selected";
  const related = state === "related";
  // A box that isn't linked to the active one fades its frame and dot, never its text, so
  // it stays readable at 4.5:1 (issue 425); the themes suite measures it.
  const dimmed = state === "dimmed";
  const canOpen = Boolean(onOpen) && opens(item, pipelines);
  const row = (
    <button
      ref={(element) => register(item.id, element)}
      type="button"
      data-overview-item={item.id}
      data-dimmed={dimmed || undefined}
      aria-pressed={selected}
      title={[`${typeWords(item)} ${item.label}`, sourceSentence(item), problems ? problemWords(item) : ""]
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
      <span className={`max-w-[65%] shrink-0 truncate text-[13px] font-medium ${dimmed ? "text-muted" : "text-fg"}`}>{item.label}</span>
      <span className="min-w-0 flex-1 truncate text-right text-[11px] text-muted">{note}</span>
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
 * }} props
 */
function OverviewDetails({ overview, item, itemById, onSelect, onOpen, onOpenFile, onClose, pipelines, resolveName }) {
  const pipeline = item.kind === "pipeline" ? pipelines?.get(item.id) : undefined;
  const links = linksOf(overview, item.id);
  const uses = links.filter((link) => link.from === item.id);
  const usedBy = links.filter((link) => link.to === item.id);
  const fileName = item.file ? item.file.split(/[\\/]/).pop() : "";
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
                {link.taskNames.length > 0 ? link.taskNames.join(", ") : typeWords(other)}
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
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-muted">{typeWords(item)}</div>
          <div className="truncate text-base font-semibold text-fg" title={item.label}>
            {item.label}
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
      {!pipeline && <div className="text-xs leading-5 text-fg-soft">{sourceSentence(item)}</div>}
      {onOpen && !pipeline && opens(item, pipelines) && (
        <button
          type="button"
          data-overview-details-open
          onClick={() => onOpen(item)}
          className="self-start rounded-md border border-line bg-widget px-2.5 py-1 text-xs font-medium text-fg hover:border-line-strong hover:bg-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Open {openWords(item)}
        </button>
      )}
      {item.file && (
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
        <div className="text-xs text-fg-soft">{problemWords(item)}. The Problems panel lists them.</div>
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
      {item.settings && <SettingsList settings={item.settings} onOpenFile={(file, line) => file && onOpenFile?.(file, line, undefined, item.kind)} />}
      {pipeline && (
        <PipelineDetails
          view={pipeline.view}
          panel={pipeline.panel}
          onSelectItem={onSelect}
          onOpenFile={onOpenFile}
          onOpenDataFlow={() => onOpen?.(item)}
          resolveName={resolveName}
        />
      )}
      {linkList("Uses", uses, "to")}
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
              <span className="min-w-0 flex-1 truncate text-muted">{secret.taskNames.length > 0 ? secret.taskNames.join(", ") : "secret scope"}</span>
            </div>
          ))}
        </div>
      )}
      {/* A pipeline says what runs it under Run by. */}
      {!pipeline && linkList("Used by", usedBy, "from")}
      {item.source === "bundle" && !item.hasChecks && (
        <div className="rounded-lg border border-dashed border-line px-3 py-2 text-xs leading-5 text-muted">
          Not checked yet. The inspector shows this resource but has no checks for its type.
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
 *   find?: string,
 *   problemsOnly?: boolean,
 *   onShowAll?: () => void,
 *   scrollMemoryRef?: { current: number | null },
 *   openedGroups?: Set<string>,
 *   onOpenGroup?: (id: string) => void,
 *   pipelines?: Pipelines,
 *   resolveName?: (value: string) => string,
 * }} props
 */
export default function BundleOverview({
  overview,
  background,
  selectedId,
  onSelect,
  onOpen,
  onOpenFile,
  hasTarget = false,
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
}) {
  const [hoverId, setHoverId] = useState(/** @type {string | null} */ (null));
  const setSelectedId = onSelect;
  const [localOpened, setLocalOpened] = useState(() => /** @type {Set<string>} */ (new Set()));
  const opened = useMemo(() => {
    const ids = new Set(openedGroups ?? localOpened);
    // A selected box never hides inside a folded group.
    const holding = groupOfSelected(overview, selectedId);
    if (holding) ids.add(holding);
    return ids;
  }, [openedGroups, localOpened, overview, selectedId]);
  const openGroup = (/** @type {string} */ id) => (onOpenGroup ? onOpenGroup(id) : setLocalOpened((current) => new Set(current).add(id)));
  /** @typedef {{ key: string, d: string, from: string, to: string, kind: OverviewLink["kind"] }} LinkPath */
  const [paths, setPaths] = useState(/** @type {LinkPath[]} */ ([]));
  const canvasRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const rowElements = useRef(/** @type {Map<string, HTMLElement>} */ (new Map()));

  const itemById = useMemo(
    () => new Map(overview.groups.flatMap((group) => group.items).map((item) => [item.id, item])),
    [overview],
  );
  const bundle = overview.bundle;
  const bundleSelected = Boolean(bundle) && isBundleSelected(selectedId);
  const selected = selectedId && !bundleSelected ? itemById.get(selectedId) : undefined;
  const bundleProblems = bundle ? bundle.problems.errors + bundle.problems.warnings : 0;
  const showBundleBox = Boolean(bundle) && (!problemsOnly || bundleProblems > 0 || bundleSelected);
  const matches = useMemo(() => findMatches(overview, find), [overview, find]);
  const foundLit = useMemo(() => (matches ? litByFind(overview, matches) : null), [overview, matches]);
  // Issues keeps the selected box too, so picking a search result never selects a hidden box.
  const kept = useMemo(() => {
    if (!problemsOnly) return null;
    const ids = problemContext(overview);
    if (selected) ids.add(selected.id);
    return ids;
  }, [overview, problemsOnly, selected]);
  const hiddenCount = kept ? overview.groups.reduce((sum, group) => sum + group.items.filter((item) => !kept.has(item.id)).length, 0) : 0;
  const baseFolded = useMemo(() => foldedGroupIds(overview), [overview]);
  // A folded group with a match, or with a box kept by Issues, opens.
  const folded = useMemo(() => {
    const keep = foundLit ?? kept;
    if (!keep) return baseFolded;
    return new Set(
      [...baseFolded].filter((id) => !overview.groups.find((group) => group.id === id)?.items.some((item) => keep.has(item.id))),
    );
  }, [baseFolded, foundLit, kept, overview]);
  // The boxes on screen: not filtered out by Issues, and not inside a group still folded.
  const shownIds = useMemo(() => {
    /** @type {Set<string>} */
    const ids = new Set();
    if (showBundleBox) ids.add(BUNDLE_BOX_ID);
    for (const group of overview.groups) {
      if (folded.has(group.id) && !opened.has(group.id)) continue;
      for (const item of group.items) if (!kept || kept.has(item.id)) ids.add(item.id);
    }
    return ids;
  }, [showBundleBox, overview, folded, opened, kept]);
  // A box can leave the screen while pointed at or focused (a save removed it, Issues
  // filtered it out); it then gets no blur. Clear it, or returning later would re-light it.
  if (hoverId && !shownIds.has(hoverId)) setHoverId(null);
  const hovered = hoverId && shownIds.has(hoverId) ? hoverId : null;
  const resourceHovered = hovered && hovered !== BUNDLE_BOX_ID ? hovered : null;
  const activeId = hovered ?? (bundleSelected ? BUNDLE_BOX_ID : selected ? selected.id : null);
  const resourceActiveId = activeId && activeId !== BUNDLE_BOX_ID ? activeId : null;
  const lit = useMemo(() => (resourceActiveId ? linkedIds(overview, resourceActiveId) : /** @type {Set<string>} */ (new Set())), [overview, resourceActiveId]);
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
      let d;
      if (Math.abs(from.left - to.left) < 1) {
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
      next.push({ key: `${link.from}->${link.to}`, d, from: link.from, to: link.to, kind: link.kind });
    }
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
    // While a search is typed it decides what is lit; pointing at a box still lights its links.
    if (foundLit && !resourceHovered) return foundLit.has(item.id) ? "plain" : "dimmed";
    if (!resourceActiveId) return "plain";
    if (item.id === resourceActiveId || lit.has(item.id)) return "related";
    return "dimmed";
  };
  const bundleDimmed =
    !bundleSelected &&
    hovered !== BUNDLE_BOX_ID &&
    (foundLit && !hovered ? !foundLit.has(BUNDLE_BOX_ID) : resourceActiveId !== null);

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
        className="min-h-0 flex-1 overflow-auto"
      >
        <div ref={canvasRef} data-overview-canvas className="relative grid grid-cols-1 gap-x-28 gap-y-8 px-4 py-6 @3xl:grid-cols-2 @3xl:px-10">
          <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
            <defs>
              <marker id="overview-runs" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" />
              </marker>
            </defs>
            {paths.map((path) => {
              const active =
                resourceActiveId !== null
                  ? path.from === resourceActiveId || path.to === resourceActiveId
                  : matches !== null && (matches.has(path.from) || matches.has(path.to));
              if (!allLines && !active) return null;
              return (
                <path
                  key={path.key}
                  d={path.d}
                  fill="none"
                  data-overview-link={path.key}
                  stroke={active ? UI_COLOR.accent : UI_COLOR.boxLine}
                  strokeWidth={active ? 1.75 : 1.25}
                  opacity={(resourceActiveId !== null || matches) && !active ? 0.3 : 1}
                  markerEnd={path.kind === "runs" ? "url(#overview-runs)" : undefined}
                />
              );
            })}
          </svg>
          {showBundleBox && bundle && (
            <div className="col-span-full min-w-0">
              <button
                ref={(el) => register(BUNDLE_BOX_ID, el)}
                type="button"
                data-overview-bundle={BUNDLE_BOX_ID}
                data-dimmed={bundleDimmed || undefined}
                aria-pressed={bundleSelected}
                title={[`Bundle ${bundle.label}`, bundleProblems > 0 ? wordsForProblems(bundle.problems) : ""].filter(Boolean).join("\n")}
                onMouseEnter={() => setHoverId(BUNDLE_BOX_ID)}
                onMouseLeave={() => setHoverId(null)}
                onFocus={() => setHoverId(BUNDLE_BOX_ID)}
                onBlur={() => setHoverId(null)}
                onClick={() => toggle(BUNDLE_BOX_ID)}
                style={{
                  borderColor:
                    bundle.problems.errors > 0
                      ? UI_COLOR.error
                      : bundleSelected
                        ? UI_COLOR.accent
                        : bundleDimmed
                          ? `color-mix(in srgb, ${UI_COLOR.boxLine} 45%, transparent)`
                          : UI_COLOR.boxLine,
                  backgroundColor: bundleSelected
                    ? `color-mix(in srgb, ${UI_COLOR.accent} 10%, ${UI_COLOR.widget})`
                    : UI_COLOR.widget,
                }}
                className="relative z-10 flex h-10 w-full items-center gap-2.5 rounded-xl border border-solid px-3 text-left transition-colors hover:border-fg-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className={`flex shrink-0 ${bundleDimmed ? "opacity-45" : ""}`}>
                  <TypeDot kind="bundle" />
                </span>
                <span className={`min-w-0 max-w-[65%] shrink-0 truncate text-[13px] font-medium ${bundleDimmed ? "text-muted" : "text-fg"}`}>
                  {bundle.label}
                </span>
                <span className="min-w-0 flex-1 truncate text-right text-[11px] text-muted">bundle</span>
                {bundleProblems > 0 && (
                  <ProblemBadge count={bundleProblems} tone={problemTone(bundle.problems)} title={wordsForProblems(bundle.problems)} />
                )}
              </button>
            </div>
          )}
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
                {column.id === "workloads" && kept && kept.size === 0 && (
                  <div data-overview-no-problems className="text-xs text-muted">{noBoxProblemsWords(overview)}</div>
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
                      {isUnchecked(overview, group) && <span className="text-muted"> · not checked yet</span>}
                    </h3>
                    {group.items.map((item) => (
                      <OverviewRow
                        key={item.id}
                        item={item}
                        note={itemNote(overview, item)}
                        state={stateOf(item)}
                        onHover={setHoverId}
                        onToggle={toggle}
                        onOpen={onOpen}
                        register={register}
                        pipelines={pipelines}
                      />
                    ))}
                  </div>
                ))}
                {column.id === "workloads" && hiddenCount > 0 && (
                  <button
                    type="button"
                    data-overview-show-all
                    onClick={onShowAll}
                    className="relative z-10 flex h-8 items-center gap-2 rounded-lg border border-line px-3 text-left text-xs text-muted hover:bg-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {hiddenCount} {hiddenCount === 1 ? "resource" : "resources"} with no problems
                    </span>
                    <span className="shrink-0">Show all ›</span>
                  </button>
                )}
                {closed.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-xs text-muted">Not checked yet</h3>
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
        </div>
      </div>
      {bundleSelected && bundle ? (
        <BundleSettingsPanel bundle={bundle} hasTarget={hasTarget} onOpenFile={onOpenFile} onClose={() => setSelectedId(null)} />
      ) : (
        selected && (
          <OverviewDetails
            overview={overview}
            item={selected}
            itemById={itemById}
            onSelect={setSelectedId}
            onOpen={onOpen}
            onOpenFile={onOpenFile}
            onClose={() => setSelectedId(null)}
            pipelines={pipelines}
            resolveName={resolveName}
          />
        )
      )}
    </div>
    </div>
  );
}
