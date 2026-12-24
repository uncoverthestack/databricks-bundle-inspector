import { useCallback, useMemo, useRef, useState } from "react";
import ProfileChoiceBanner from "./components/ProfileChoiceBanner";
import AppHeader from "./components/AppHeader";
import BundleOverview from "./components/BundleOverview";
import JobGraph from "./components/JobGraph";
import TaskDetails from "./components/TaskDetails";
import HeaderChipPanel from "./components/HeaderChipPanel";
import PipelineDataFlow from "./components/PipelineDataFlow";
import LakebaseBranches from "./components/LakebaseBranches";
import { buildLakebaseProjects } from "../bundle/lakebaseBranches";
import UsesRow from "./components/UsesRow";
import { resolveExpressionForPreview } from "../bundle/targetResolution";
import { OVERVIEW_VALUE, parseSelectionValue, resolveSelection, selectionValue } from "./lib/jobSelection";
import { buildDisplayNodes, buildDisplayVariants } from "./lib/displayNodes";
import { buildDisplayEdges } from "./lib/displayEdges";
import {
  buildPipelineView,
  hasDataFlowPage,
  pipelineKeysOf,
  pipelinePanel,
  pipelineReviewSummary,
} from "./lib/pipelineView";
import { splitNotes } from "./lib/issueSeverity";
import { signsInAsLine } from "./lib/signsInAs";
import { targetOnlyJobNotes } from "./lib/targetOnlyJobNotes";
import { isNotChecked } from "../bundle/notCheckedFindings";
import { buildNotCheckedItems, taskNotChecked } from "./lib/notCheckedItems";
import { buildBundleOverview } from "../bundle/bundleOverview";
import { typeWords } from "./lib/overviewView";
import { resourceSelectionProperties } from "./lib/resourceTelemetry";
import { buildJobUses } from "../bundle/jobUses";
import { buildBundleReviewSummary } from "../bundle/bundleReviewSummary";
import { notCheckedIn } from "../bundle/notChecked";
import { buildParameterFlowsForJob } from "../bundle/parameterFlows";
import { buildIssueItems } from "./lib/issueItems";
import { buildSearchItems, buildStatPanelItems, displayResolvedValue } from "./lib/headerItems";
import { buildDagFlow } from "./lib/dagFlow";
import { missingJobsReason } from "./lib/missingJobsReason";
import { problemTone } from "./lib/taskProblems";
import { waitingTargetLabel } from "./lib/waitingTarget";
import { UI_COLOR } from "./lib/vscodeTheme";

// ── App ───────────────────────────────────────────────────────

const BANNER_BUTTON =
  "rounded-md border border-accent/60 px-2 py-0.5 font-medium text-fg hover:bg-accent/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const BANNER_LINK =
  "underline decoration-dotted underline-offset-2 text-fg-soft hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/** The name the sign-in will use, and why, on its own line under the banner's first state. */
function SignsInAs({ target, signsInAs, onChooseProfile }) {
  const { lead, profile, rest, change } = signsInAsLine(target, signsInAs);
  return (
    <span data-signs-in-as={signsInAs.source} className="basis-full text-fg-soft">
      {lead} <code className="text-fg">{profile}</code>
      {rest}
      {change && onChooseProfile && (
        <>
          {" "}
          <button type="button" onClick={onChooseProfile} className={BANNER_LINK}>
            Change
          </button>
        </>
      )}
    </span>
  );
}

/**
 * The banner for a target that fell back for want of a sign-in. One state at a time, each
 * replacing the one before: needs sign-in, press Enter in the terminal, sign-in saved,
 * checking. The graph below stays usable throughout: it shows the structural preview.
 */
function SignInBanner({ signIn, fallbackMessage, onOpenTerminal, onCheckAgain, onOpenGuide, onChooseProfile }) {
  const { target, stage, blockedReason, signsInAs } = signIn;
  const warning = stage === "needed";
  const guide = (
    <button type="button" onClick={onOpenGuide} className={BANNER_LINK}>
      What does this do?
    </button>
  );
  let content;
  if (blockedReason) {
    // Once the reason is fixed (a profile or the config file), checking again plans again.
    content = (
      <>
        <span>Couldn't check {target}: you need to sign in, and {blockedReason}.</span>
        <button type="button" onClick={onCheckAgain} className={BANNER_BUTTON}>
          Check {target} again
        </button>
        {guide}
      </>
    );
  } else if (stage === "needed") {
    content = (
      <>
        <span>Couldn't check {target}. Sign in to try again.</span>
        <button type="button" onClick={onOpenTerminal} className={BANNER_BUTTON}>
          Open Sign-in Terminal
        </button>
        <button type="button" onClick={onCheckAgain} className={BANNER_BUTTON}>
          Check {target} again
        </button>
        {guide}
        {signsInAs && <SignsInAs target={target} signsInAs={signsInAs} onChooseProfile={onChooseProfile} />}
      </>
    );
  } else if (stage === "terminal") {
    content = (
      <>
        <span>Press Enter in the terminal to start sign-in.</span>
        <button type="button" onClick={onCheckAgain} className={BANNER_BUTTON}>
          Check {target} again
        </button>
        {guide}
      </>
    );
  } else if (stage === "updated") {
    content = (
      <>
        <span>The Databricks CLI saved a sign-in.</span>
        <button type="button" onClick={onCheckAgain} className={BANNER_BUTTON}>
          Check {target} again
        </button>
      </>
    );
  } else {
    content = <span>Checking {target}…</span>;
  }
  return (
    <div
      role="status"
      data-sign-in-stage={blockedReason ? "blocked" : stage}
      title={fallbackMessage ? `Databricks CLI: ${fallbackMessage}` : undefined}
      className={`flex shrink-0 flex-wrap items-center gap-3 border-b px-4 py-2 text-xs text-fg ${
        warning || blockedReason ? "border-warning/40 bg-warning/10" : "border-accent/40 bg-accent/10"
      }`}
    >
      {content}
    </div>
  );
}

/** One empty list for every render, so nothing that reads it works again. */
const NO_FINDINGS = /** @type {import("../bundle/issues").InspectorIssue[]} */ ([]);

/**
 * The whole panel. Props come from Bootstrap.jsx, which checks each message field first.
 * This file isn't type-checked yet (issue 697); the type here is what callers are checked against.
 *
 * @param {{
 *   parsedBundle: import("../bundle/graph/bundleGraph").ParsedBundleConfig,
 *   bundleRoot: string | undefined,
 *   resolutionBundle: import("../bundle/graph/bundleGraph").ParsedBundleConfig,
 *   graph: import("../bundle/graph/bundleGraph").BundleGraph | null,
 *   validationIssues?: import("../bundle/validateBundle").ValidationIssue[],
 *   inspectorIssues?: import("../bundle/issues").InspectorIssue[],
 *   ignoredIssues?: import("../bundle/issues").InspectorIssue[],
 *   inspectedTarget: string | null,
 *   inspectedTargetMode: string | null,
 *   requestedTarget: string | null,
 *   targetOptions?: string[],
 *   targetFallbackMessage: string | null,
 *   targetFallbackReason: string | null,
 *   profileChoice: { host: string, names: string[] } | null,
 *   onChooseProfile: () => void,
 *   signIn: { target: string, stage: string, blockedReason: string | null, signsInAs: { profile: string, source: string } | null } | null,
 *   onOpenSignInTerminal: (target: string) => void,
 *   onCheckTargetAgain: (target: string) => void,
 *   onOpenSignInGuide: () => void,
 *   focusIssuesNonce: number | null,
 *   focusList?: "notChecked" | null,
 *   initialResource: import("../bundle/resourceFiles").GraphResource | undefined,
 *   onSelectTarget: (target: string | null | undefined) => void,
 *   onOpenFile: (filePath: string, line?: number | null, column?: number | null, resourceType?: string) => void,
 *   onCopyReviewSummary: (markdown: string) => void,
 *   onCopyReviewReport: (jobKey: string) => void,
 *   onTelemetry: (event: string, properties?: Record<string, unknown>) => void,
 *   onCloseThanks?: (() => void) | undefined,
 * }} props
 */
export default function App({
  parsedBundle,
  bundleRoot,
  resolutionBundle,
  graph,
  validationIssues = [],
  inspectorIssues: allFindings = [],
  ignoredIssues = NO_FINDINGS,
  inspectedTarget,
  inspectedTargetMode,
  requestedTarget,
  targetOptions: providedTargetOptions = [],
  targetFallbackMessage,
  targetFallbackReason,
  profileChoice,
  onChooseProfile,
  signIn,
  onOpenSignInTerminal,
  onCheckTargetAgain,
  onOpenSignInGuide,
  focusIssuesNonce,
  focusList,
  initialResource,
  onSelectTarget,
  onOpenFile,
  onCopyReviewSummary,
  onCopyReviewReport,
  onTelemetry,
  // Set while the year-end thank-you card shows (issue 1132).
  onCloseThanks,
}) {
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [userSelection, setUserSelection] = useState(undefined);
  const [searchValue, setSearchValue] = useState("");
  const [focusRequest, setFocusRequest] = useState(null);
  // What the inspector couldn't check is not a problem in the bundle (issue 979): every count,
  // box and list below reads `inspectorIssues`, which leaves it out.
  const inspectorIssues = useMemo(() => allFindings.filter((issue) => !isNotChecked(issue)), [allFindings]);
  const [activeHeaderPanel, setActiveHeaderPanel] = useState(() =>
    focusIssuesNonce ? (focusList === "notChecked" ? "notChecked" : "issues") : null,
  );
  const [graphMode, setGraphMode] = useState(() =>
    focusIssuesNonce && focusList !== "notChecked" ? "issues" : "all",
  );

  // Stable across renders: the graph hands its click handler to every task box, and a new
  // function would redraw them all (issue 500).
  const selectTaskNode = useCallback((nodeId) => {
    // The Issues list sits above the task details, so picking a task closes it.
    setActiveHeaderPanel(null);
    setSelectedNodeId(nodeId);
    setFocusRequest({ nodeId, nonce: Date.now() });
  }, []);

  const clearSelectedTask = useCallback(() => {
    setSelectedNodeId(null);
    setFocusRequest(null);
  }, []);

  // The clicked box's own `selected`, which is what the graph shows, decides select or clear.
  const handleNodeClick = useCallback(
    (_, node) => (node.selected ? clearSelectedTask() : selectTaskNode(node.id)),
    [clearSelectedTask, selectTaskNode],
  );

  const jobsByKey = useMemo(
    () => parsedBundle?.resources?.jobs ?? parsedBundle?.resources?.job ?? {},
    [parsedBundle],
  );
  const jobKeys = useMemo(() => Object.keys(jobsByKey), [jobsByKey]);
  const pipelineKeys = useMemo(() => pipelineKeysOf(parsedBundle), [parsedBundle]);

  const effectiveTargetName =
    inspectedTargetMode === "target"
      ? inspectedTarget || parsedBundle?.bundle?.target || requestedTarget
      : null;
  const effectiveResolutionBundle = resolutionBundle ?? parsedBundle;
  const resolveName = useCallback(
    (value) => displayResolvedValue(value, effectiveResolutionBundle, effectiveTargetName),
    [effectiveResolutionBundle, effectiveTargetName],
  );
  // With no target, a value no target deploys stays as written (resolveExpressionForPreview).
  const resolveLakebase = useCallback(
    (value) => resolveExpressionForPreview(value, effectiveResolutionBundle, effectiveTargetName),
    [effectiveResolutionBundle, effectiveTargetName],
  );
  // Every pipeline's details for the overview's side panel, by box id (issue 436).
  const pipelineModels = useMemo(() => {
    const models = new Map();
    if (!graph) return models;
    for (const key of pipelineKeys) {
      const view = buildPipelineView(graph, parsedBundle, key, inspectorIssues);
      if (view) models.set(view.id, { view, panel: pipelinePanel(view, resolveName) });
    }
    return models;
  }, [graph, parsedBundle, pipelineKeys, inspectorIssues, resolveName]);
  // Only a pipeline with SQL sources has a page of its own: its data flow.
  const dataFlowKeys = useMemo(
    () => pipelineKeys.filter((key) => hasDataFlowPage(pipelineModels.get(`resources.pipelines.${key}`)?.view)),
    [pipelineKeys, pipelineModels],
  );
  // Every Lakebase project's branches (issue 543), by key: each project opens a page of its own.
  const lakebaseProjects = useMemo(() => {
    const projects = new Map();
    if (!graph) return projects;
    for (const project of buildLakebaseProjects(graph.nodes, graph.edges, resolveLakebase)) projects.set(project.key, project);
    return projects;
  }, [graph, resolveLakebase]);
  const projectKeys = useMemo(() => [...lakebaseProjects.keys()], [lakebaseProjects]);
  const [selectedBranchId, setSelectedBranchId] = useState(null);

  const selection = useMemo(
    () =>
      resolveSelection(
        jobKeys,
        dataFlowKeys,
        userSelection,
        // A cursor in a pipeline selects its box on the overview instead (issue 436).
        initialResource?.group === "jobs" ? initialResource : undefined,
        projectKeys,
      ),
    [jobKeys, dataFlowKeys, userSelection, initialResource, projectKeys],
  );
  // Empty while a pipeline is shown, so everything about tasks stands aside.
  const selectedJobKey = selection?.group === "jobs" ? selection.key : "";
  const selectedPipelineKey = selection?.group === "pipelines" ? selection.key : undefined;
  const lakebaseProject = selection?.group === "postgres_projects" ? lakebaseProjects.get(selection.key) : undefined;

  const targetOptions = useMemo(
    () =>
      providedTargetOptions.length > 0
        ? providedTargetOptions
        : Object.keys(parsedBundle?.targets ?? {}),
    [providedTargetOptions, parsedBundle],
  );
  const targetLabel =
    inspectedTargetMode === "probe"
      ? "structural preview"
      : inspectedTarget || parsedBundle?.bundle?.target || "target";
  const targetTitle =
    inspectedTargetMode === "probe"
      ? targetFallbackMessage
        ? `Could not inspect the requested target. Showing structural preview. ${targetFallbackMessage}`
        : "Inspected as a structural preview. Use this as structural feedback, not a deploy-target guarantee."
      : `${
          inspectedTarget
            ? `Inspected target: ${inspectedTarget}.`
            : "No explicit Databricks target was reported by the bundle output."
        } The Problems panel and status bar show the structural preview.`;
  const jobOptions = useMemo(
    () =>
      jobKeys.map((key) => {
        const name = jobsByKey[key]?.name;
        const displayName =
          typeof name === "string" && name.trim()
            ? displayResolvedValue(
                name,
                effectiveResolutionBundle,
                effectiveTargetName,
              )
            : "";
        return {
          value: selectionValue({ group: "jobs", key }),
          key,
          label: displayName && displayName !== key ? `${key} (${displayName})` : key,
        };
      }),
    [jobKeys, jobsByKey, effectiveResolutionBundle, effectiveTargetName],
  );
  const pickerGroups = useMemo(() => {
    // A pipeline's details are on the overview; the picker lists the data flow pages.
    const pipelineOptions = dataFlowKeys.map((key) => ({
      value: selectionValue({ group: "pipelines", key }),
      key,
      label: `${key} · data flow`,
    }));
    const projectOptions = projectKeys.map((key) => ({
      value: selectionValue({ group: "postgres_projects", key }),
      key,
      label: `${key} · branches`,
    }));
    return [
      ...(jobOptions.length > 0 ? [{ label: "Jobs", options: jobOptions }] : []),
      ...(pipelineOptions.length > 0 ? [{ label: "Pipelines", options: pipelineOptions }] : []),
      ...(projectOptions.length > 0 ? [{ label: "Lakebase", options: projectOptions }] : []),
    ];
  }, [jobOptions, dataFlowKeys, projectKeys]);

  const pipelineView =
    selectedPipelineKey !== undefined ? pipelineModels.get(`resources.pipelines.${selectedPipelineKey}`)?.view : undefined;

  const { flowNodes, flowEdges, jobNode } = useMemo(
    () =>
      graph && selectedJobKey
        ? buildDagFlow(
            graph,
            selectedJobKey,
            effectiveResolutionBundle,
            effectiveTargetName,
            inspectorIssues,
          )
        : { flowNodes: [], flowEdges: [], jobNode: null },
    [graph, selectedJobKey, effectiveResolutionBundle, effectiveTargetName, inspectorIssues],
  );

  const searchItems = useMemo(
    () =>
      graph && jobNode
        ? buildSearchItems(
            graph,
            jobNode,
            effectiveResolutionBundle,
            effectiveTargetName,
            inspectorIssues,
          )
        : [],
    [graph, jobNode, effectiveResolutionBundle, effectiveTargetName, inspectorIssues],
  );

  // What wasn't checked, with a job only a target writes: that job is in no graph here, so
  // its note is in this list only, not the Problems panel or the bundle overview.
  const notCheckedFindings = useMemo(
    () => [...allFindings.filter((issue) => isNotChecked(issue)), ...targetOnlyJobNotes(graph?.targetOnlyJobs)],
    [allFindings, graph],
  );
  const targetPicked = inspectedTargetMode === "target";
  const notCheckedItems = useMemo(
    () => (graph ? buildNotCheckedItems(graph, jobNode ?? null, notCheckedFindings, targetPicked) : []),
    [graph, jobNode, notCheckedFindings, targetPicked],
  );
  // What ignore comments hide in the job in view, or in the bundle (issue 760), by the same rule as Issues.
  const ignoredItems = useMemo(
    () =>
      graph && ignoredIssues.length > 0
        ? buildIssueItems(graph, jobNode ?? null, effectiveResolutionBundle, effectiveTargetName, [], ignoredIssues)
        : [],
    [graph, jobNode, effectiveResolutionBundle, effectiveTargetName, ignoredIssues],
  );
  // The copied review keeps every finding, as before: nothing goes silent there.
  const reviewIssueItems = useMemo(
    () =>
      graph
        ? buildIssueItems(
            graph,
            jobNode ?? null,
            effectiveResolutionBundle,
            effectiveTargetName,
            validationIssues,
            [...allFindings, ...targetOnlyJobNotes(graph.targetOnlyJobs)],
            { withBundleWide: true },
          )
        : [],
    [graph, jobNode, effectiveResolutionBundle, effectiveTargetName, validationIssues, allFindings],
  );

  const headerPanelItems = useMemo(
    () =>
      graph && jobNode
        ? buildStatPanelItems(
            graph,
            jobNode,
            effectiveResolutionBundle,
            effectiveTargetName,
            validationIssues,
            inspectorIssues,
          )
        : {
            tasks: [],
            files: [],
            pipelines: [],
            variables: [],
            secrets: [],
            compute: [],
            // A bundle without jobs (e.g. pipelines only) still has bundle-wide issues.
            issues: graph
              ? buildIssueItems(
                  graph,
                  null,
                  effectiveResolutionBundle,
                  effectiveTargetName,
                  validationIssues,
                  inspectorIssues,
                )
              : [],
          },
    [
      graph,
      jobNode,
      effectiveResolutionBundle,
      effectiveTargetName,
      validationIssues,
      inspectorIssues,
    ],
  );

  const activeHeaderPanelItems =
    activeHeaderPanel === "notChecked"
      ? notCheckedItems
      : activeHeaderPanel === "ignored"
        ? ignoredItems
        : activeHeaderPanel
          ? (headerPanelItems[activeHeaderPanel] ?? [])
          : [];
  const activeHeaderPanelTitle =
    {
      tasks: "Tasks",
      files: "Files",
      pipelines: "Pipelines",
      variables: "Variables",
      secrets: "Secret Scopes",
      compute: "Compute",
      issues: selectedJobKey ? "Issues in This Job" : "Bundle Issues",
      notChecked: "Not Checked",
      ignored: "Ignored",
    }[activeHeaderPanel] ?? "";
  // Issues are errors and warnings; notes are counted beside them, never as issues (issue 1008).
  const selectedJobFindings = splitNotes(headerPanelItems.issues ?? []);
  const selectedJobIssueCount = selectedJobFindings.issues.length;
  const selectedJobNoteCount = selectedJobFindings.notes.length;
  // With no problem in view, Issues has nothing to filter: it is dimmed and says why, and a
  // panel that opened on Issues (from the status bar) shows All instead. A save that adds a
  // problem makes Issues available again without switching to it (issue 390).
  const nothingToFilterNote =
    graph && selectedJobIssueCount + selectedJobNoteCount === 0
      ? selectedJobKey
        ? "No problems found in this job."
        : "No problems found in this bundle."
      : undefined;
  // Adjusted while rendering, as React advises for state that follows other state: the
  // guard makes it run once, and the panel never shows a frame in the empty Issues view.
  if (nothingToFilterNote && (graphMode === "issues" || activeHeaderPanel === "issues")) {
    if (graphMode === "issues") setGraphMode("all");
    if (activeHeaderPanel === "issues") setActiveHeaderPanel(null);
  }
  // The Not checked list closes when the job in view has nothing unchecked.
  if (graph && activeHeaderPanel === "notChecked" && notCheckedItems.length === 0) setActiveHeaderPanel(null);
  if (graph && activeHeaderPanel === "ignored" && ignoredItems.length === 0) setActiveHeaderPanel(null);
  const parameterFlowsForJob = useMemo(
    () => buildParameterFlowsForJob(graph, jobNode),
    [graph, jobNode],
  );
  // The Uses row: the warehouses, clusters and secret scopes the job's tasks use (issue 363).
  const jobUses = useMemo(
    () =>
      graph && jobNode && !pipelineView
        ? buildJobUses(graph, jobNode.id, (value) =>
            displayResolvedValue(value, effectiveResolutionBundle, effectiveTargetName),
          )
        : [],
    [graph, jobNode, pipelineView, effectiveResolutionBundle, effectiveTargetName],
  );
  const [usesHoverId, setUsesHoverId] = useState(null);
  // A kept chip belongs to the job it was clicked in, so another job starts with none.
  const [usesPin, setUsesPin] = useState({ job: "", id: null });
  const usesPinnedId = usesPin.job === selectedJobKey ? usesPin.id : null;
  const activeUses = jobUses.find((item) => item.id === (usesHoverId ?? usesPinnedId));
  const usesTaskIds = useMemo(
    () => (activeUses ? new Set(activeUses.taskIds) : null),
    [activeUses],
  );
  const issueTaskIds = useMemo(() => {
    const ids = new Set();
    for (const node of flowNodes) {
      if ((node.data?.issueCounts?.total ?? 0) > 0) {
        ids.add(node.id);
      }
    }
    for (const issue of inspectorIssues) {
      if (issue.taskId) ids.add(issue.taskId);
    }
    return ids;
  }, [flowNodes, inspectorIssues]);

  const focusedTaskIds = useMemo(() => {
    if (usesTaskIds) return usesTaskIds;
    if (graphMode !== "issues" || issueTaskIds.size === 0) return null;
    return issueTaskIds;
  }, [graphMode, issueTaskIds, usesTaskIds]);

  // Built once per job; each click picks from them, so boxes that did not change keep their
  // object and only those it changed are redrawn (issue 500).
  const displayVariants = useMemo(() => buildDisplayVariants(flowNodes), [flowNodes]);
  const displayFlowNodes = useMemo(
    () =>
      buildDisplayNodes(flowNodes, displayVariants, {
        selectedNodeId,
        focusedTaskIds,
        graphMode,
        issueTaskIds,
      }),
    [flowNodes, displayVariants, focusedTaskIds, selectedNodeId, graphMode, issueTaskIds],
  );

  // Grey at rest; the selected task's lines and lit lines in the focus colour (issue 554).
  const displayFlowEdges = useMemo(
    () => buildDisplayEdges(flowEdges, { selectedNodeId, focusedTaskIds, usesTaskIds }),
    [flowEdges, selectedNodeId, focusedTaskIds, usesTaskIds],
  );

  const nonJobResourceTypes = useMemo(() => {
    if (!graph || jobKeys.length > 0) return [];
    const seen = new Set();
    graph.nodes
      .filter((n) => n.nodeType === "resource")
      .forEach((n) => seen.add(n.resourceGroup));
    return [...seen];
  }, [graph, jobKeys]);
  // Jobs the preview can't show: defined in Python, or set only inside a target (issue 549).
  // A real target's output may not list the targets, so they come from the resolution bundle.
  const missingJobsLine = useMemo(
    () =>
      jobKeys.length > 0
        ? undefined
        : missingJobsReason(
            { python: parsedBundle?.python, targets: effectiveResolutionBundle?.targets },
            effectiveTargetName ?? undefined,
          ),
    [jobKeys, parsedBundle, effectiveResolutionBundle, effectiveTargetName],
  );

  // Every bundle opens on its overview: each resource it has, and what uses what.
  const bundleOverview = useMemo(() => {
    if (!graph) return null;
    const overview = buildBundleOverview(
      graph,
      inspectorIssues,
      (value) => displayResolvedValue(value, effectiveResolutionBundle, effectiveTargetName),
      resolveLakebase,
    );
    return overview.groups.length > 0 ? overview : null;
  }, [graph, inspectorIssues, effectiveResolutionBundle, effectiveTargetName, resolveLakebase]);
  // The box kept selected on the overview. It stays while a job or pipeline is open, so
  // going back shows the overview as it was left.
  const [overviewSelectedId, setOverviewSelectedId] = useState(() =>
    initialResource?.group === "pipelines" ? `resources.pipelines.${initialResource.key}` : null,
  );
  const overviewScroll = useRef(null);
  const [overviewOpenedGroups, setOverviewOpenedGroups] = useState(() => new Set());
  const atOverview = !selection && bundleOverview !== null;
  // On the overview, the header's search finds boxes instead of tasks.
  const overviewSearchItems = useMemo(
    () =>
      atOverview
        ? bundleOverview.groups.flatMap((group) =>
            group.items.map((item) => ({
              id: `overview:${item.id}`,
              overviewId: item.id,
              label: item.label,
              subtitle: typeWords(item),
              kind: item.kind,
              source: item.source,
              issueCount: item.problems.errors + item.problems.warnings,
              problemTone: problemTone(item.problems),
            })),
          )
        : [],
    [atOverview, bundleOverview],
  );

  if (!graph) {
    return (
      <div
        className="flex h-screen items-center justify-center text-sm text-fg-soft"
        style={{ backgroundColor: UI_COLOR.surface }}
      >
        Graph not available. Close this panel and use{" "}
        <span
          className="mx-1 rounded px-1.5 py-0.5 font-mono text-fg"
          style={{ backgroundColor: UI_COLOR.widget }}
        >
          Open Graph
        </span>{" "}
        again.
      </div>
    );
  }

  const rfStyle = {
    backgroundColor: UI_COLOR.surface,
    backgroundImage: `radial-gradient(circle at 1px 1px, color-mix(in srgb, ${UI_COLOR.fg} 6%, transparent) 1px, transparent 0)`,
    backgroundSize: "16px 16px",
  };

  function selectPanelItem(item) {
    if (item.kind !== "notChecked") onTelemetry?.("issue_item_selected");
    if (item.taskId) {
      // From the overview, a task's problem opens the task's job first.
      const jobId = graph.nodes.find((node) => node.id === item.taskId)?.parentId;
      const job = graph.nodes.find((node) => node.id === jobId);
      if (!selectedJobKey && job?.resourceKey) setUserSelection({ group: "jobs", key: job.resourceKey });
      selectTaskNode(item.taskId);
    }
    if (item.file && onOpenFile) {
      onOpenFile(item.file, item.line, item.column);
    }
    setActiveHeaderPanel(null);
  }

  function handleSearchSelect(item) {
    onTelemetry?.("search_result_selected");
    setSearchValue(item.label);
    if (item.overviewId) {
      handleOverviewSelect(item.overviewId);
      return;
    }
    selectTaskNode(item.taskId);
  }

  function handleOverviewSelect(id) {
    const item = bundleOverview?.groups.flatMap((group) => group.items).find((entry) => entry.id === id);
    const properties = resourceSelectionProperties(item, overviewSelectedId);
    if (properties) onTelemetry?.("resource_selected", properties);
    setOverviewSelectedId(id);
  }

  function handleSelectionChange(next) {
    if (!next) return;
    // The branches page has no event of its own yet, so it sends none.
    if (next.group !== "postgres_projects") onTelemetry?.(next.group === "pipelines" ? "pipeline_selected" : "job_selected");
    setUserSelection(next);
    setSelectedBranchId(null);
    setSelectedNodeId(null);
    setSearchValue("");
    setActiveHeaderPanel(null);
    setGraphMode("all");
  }

  /** A pipeline's details live on the overview: show it there, selected (issue 436). */
  function showPipelineOnOverview(key) {
    onTelemetry?.("pipeline_selected");
    handleOverviewSelect(`resources.pipelines.${key}`);
    showOverview();
  }

  function showOverview() {
    setUserSelection({ group: "overview" });
    setSelectedNodeId(null);
    setFocusRequest(null);
    setSearchValue("");
    setActiveHeaderPanel(null);
    setGraphMode("all");
  }

  /** Opens a job, a pipeline's data flow or a Lakebase project's branches from its box on the overview. */
  function openFromOverview(item) {
    if (item.resourceKey && item.kind === "postgres_projects" && lakebaseProjects.has(item.resourceKey)) {
      if (!overviewSelectedId) setOverviewSelectedId(item.id);
      handleSelectionChange({ group: "postgres_projects", key: item.resourceKey });
      return;
    }
    if (!item.resourceKey || (item.kind !== "job" && item.kind !== "pipeline")) return;
    if (item.kind === "pipeline" && !dataFlowKeys.includes(item.resourceKey)) return;
    if (item.kind === "job") {
      // A selected warehouse, cluster or secret scope the job uses stays lit in its Uses row.
      const kept = overviewSelectedId
        ? bundleOverview?.groups.flatMap((group) => group.items).find((entry) => entry.id === overviewSelectedId)
        : undefined;
      const usesIt =
        kept && bundleOverview.links.some((link) => link.from === item.id && link.to === kept.id && link.kind === "uses");
      if (usesIt) setUsesPin({ job: item.resourceKey, id: kept.usesId ?? kept.id });
    }
    // With nothing selected, the opened box is the one selected on the way back.
    if (!overviewSelectedId) handleOverviewSelect(item.id);
    handleSelectionChange({ group: item.kind === "job" ? "jobs" : "pipelines", key: item.resourceKey });
  }

  function handleGraphModeChange(value) {
    if (value !== graphMode) onTelemetry?.("graph_mode_changed", { mode: value });
    setGraphMode(value);
    // Issues pressed again while on Issues: open or close its list, as the list's x does.
    // The view stays on Issues either way.
    if (value === "issues" && graphMode === "issues") {
      setActiveHeaderPanel((panel) => (panel === "issues" ? null : "issues"));
      return;
    }
    setActiveHeaderPanel(value === "issues" ? "issues" : null);
  }

  function handleCopyReviewSummary() {
    if (atOverview) {
      onCopyReviewReport?.();
      return;
    }
    if (!onCopyReviewSummary) return;
    if (pipelineView) {
      onCopyReviewSummary(
        // The copied review keeps what wasn't checked on the pipeline, as before.
        pipelineReviewSummary(buildPipelineView(graph, parsedBundle, pipelineView.key, allFindings) ?? pipelineView, {
          bundleName: parsedBundle?.bundle?.name ?? "Unknown bundle",
          targetLabel,
          bundleRoot,
          ignoredCount: ignoredIssues.filter((issue) => issue.resourceId === pipelineView.id).length,
          resolveName: (value) => displayResolvedValue(value, effectiveResolutionBundle, effectiveTargetName),
        }),
      );
      return;
    }
    onCopyReviewSummary(
      buildBundleReviewSummary({
        parsedBundle,
        bundleRoot,
        graph,
        jobNode,
        targetLabel,
        headerPanelItems: { ...headerPanelItems, issues: reviewIssueItems },
        parameterFlows: parameterFlowsForJob,
        notChecked: graph ? notCheckedIn(graph) : [],
        ignoredCount: ignoredItems.length,
      }),
    );
  }

  return (
    // overflow-hidden: a floating panel taller than a short webview (the Problems panel
    // open below it) must not make the page scroll, which would push the header out of view.
    <div
      className="relative flex h-screen flex-col overflow-hidden"
      style={{ backgroundColor: UI_COLOR.surface }}
    >
      <AppHeader
        copyReviewTitle={atOverview ? "Copy the full bundle report as Markdown" : undefined}
        bundleName={parsedBundle?.bundle?.name}
        targetLabel={targetLabel}
        targetTitle={targetTitle}
        targetMode={inspectedTargetMode}
        targetOptions={targetOptions}
        // What is shown, not what was asked for: a target that fell back shows the preview.
        selectedTarget={inspectedTargetMode === "target" ? requestedTarget : undefined}
        waitingTarget={waitingTargetLabel({ inspectedTargetMode, requestedTarget, signIn, fallbackMessage: targetFallbackMessage, profileChoice })}
        onTargetChange={onSelectTarget}
        pickerGroups={pickerGroups}
        selectedValue={selection ? selectionValue(selection) : atOverview ? OVERVIEW_VALUE : ""}
        onPickerChange={(value) =>
          value === OVERVIEW_VALUE ? showOverview() : handleSelectionChange(parseSelectionValue(value))
        }
        overviewValue={bundleOverview ? OVERVIEW_VALUE : undefined}
        onBack={selection && bundleOverview ? showOverview : undefined}
        showTaskTools={!pipelineView && !lakebaseProject}
        searchPlaceholder={atOverview ? "Find a resource" : undefined}
        searchValue={searchValue}
        searchItems={atOverview ? overviewSearchItems : searchItems}
        onSearchChange={setSearchValue}
        onSearchSelect={handleSearchSelect}
        graphMode={graphMode}
        onGraphModeChange={handleGraphModeChange}
        issueCount={selectedJobIssueCount}
        noteCount={selectedJobNoteCount}
        nothingToFilterNote={nothingToFilterNote}
        notCheckedCount={notCheckedItems.length}
        notCheckedOpen={activeHeaderPanel === "notChecked"}
        onToggleNotChecked={() => setActiveHeaderPanel((panel) => (panel === "notChecked" ? null : "notChecked"))}
        ignoredCount={ignoredItems.length}
        ignoredOpen={activeHeaderPanel === "ignored"}
        onToggleIgnored={() => setActiveHeaderPanel((panel) => (panel === "ignored" ? null : "ignored"))}
        onCopyReviewSummary={
          onCopyReviewSummary && !lakebaseProject ? handleCopyReviewSummary : undefined
        }
        // The full report is for a job; a pipeline has the summary only, for now.
        onCopyReviewReport={
          onCopyReviewReport && !pipelineView && jobNode?.resourceKey
            ? () => onCopyReviewReport(jobNode.resourceKey)
            : undefined
        }
      />

      {/* With several matching profiles, the profile note below says why and offers the fix.
          A fallback signing in can fix gets the sign-in banner instead. */}
      {inspectedTargetMode === "probe" && requestedTarget && targetFallbackMessage && !profileChoice && !signIn && (
        <div
          role="status"
          title={`Databricks CLI: ${targetFallbackMessage}`}
          className="shrink-0 border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-fg"
        >
          Couldn't check {requestedTarget}
          {targetFallbackReason ? `: ${targetFallbackReason}` : ""}. Pick it again to try again.
        </div>
      )}

      {signIn && (
        <SignInBanner
          signIn={signIn}
          fallbackMessage={targetFallbackMessage}
          onOpenTerminal={() => onOpenSignInTerminal?.(signIn.target)}
          onCheckAgain={() => onCheckTargetAgain?.(signIn.target)}
          onOpenGuide={onOpenSignInGuide}
          onChooseProfile={onChooseProfile}
        />
      )}

      {profileChoice && <ProfileChoiceBanner names={profileChoice.names} onChooseProfile={onChooseProfile} />}

      {!pipelineView && !lakebaseProject && !atOverview && (
        <UsesRow
          items={jobUses}
          activeId={usesHoverId ?? usesPinnedId}
          pinnedId={usesPinnedId}
          onHover={setUsesHoverId}
          onTogglePin={(id) =>
            setUsesPin({ job: selectedJobKey, id: usesPinnedId === id ? null : id })
          }
        />
      )}

      {activeHeaderPanel && (
        <HeaderChipPanel
          title={activeHeaderPanelTitle}
          items={activeHeaderPanelItems}
          ignored={activeHeaderPanel === "ignored"}
          onClose={() => setActiveHeaderPanel(null)}
          onSelectItem={selectPanelItem}
        />
      )}

      {/* Canvas + Detail */}
      <div className="flex flex-1 overflow-hidden">
        <div className="relative flex-1 overflow-hidden">
          {lakebaseProject ? (
            // The branches page (issue 543): the project's facts are on the overview too.
            <div className="h-full" style={rfStyle}>
              <LakebaseBranches
                project={lakebaseProject}
                selectedBranchId={selectedBranchId}
                onSelectBranch={setSelectedBranchId}
                onOpenFile={onOpenFile}
                resolveName={resolveName}
              />
            </div>
          ) : pipelineView ? (
            // The data flow page (issue 436): the pipeline's details are on the overview.
            <div className="h-full overflow-auto p-6" style={rfStyle} data-data-flow-page={pipelineView.key}>
              <PipelineDataFlow flow={pipelineView.dataFlow} onOpenFile={onOpenFile} resolveName={resolveName} />
            </div>
          ) : atOverview ? (
            <BundleOverview
              overview={bundleOverview}
              background={rfStyle}
              selectedId={overviewSelectedId}
              onSelect={handleOverviewSelect}
              onOpen={openFromOverview}
              onOpenFile={onOpenFile}
              hasTarget={Boolean(effectiveTargetName)}
              find={searchValue}
              problemsOnly={graphMode === "issues"}
              onShowAll={() => handleGraphModeChange("all")}
              scrollMemoryRef={overviewScroll}
              openedGroups={overviewOpenedGroups}
              onOpenGroup={(id) => setOverviewOpenedGroups((current) => new Set(current).add(id))}
              pipelines={pipelineModels}
              resolveName={resolveName}
              onCloseThanks={onCloseThanks}
            />
          ) : flowNodes.length === 0 ? (
            <div
              className="flex h-full flex-col items-center justify-center gap-2 text-center"
              style={rfStyle}
            >
              <span className="text-sm text-muted">
                {jobNode
                  ? "This job has no tasks."
                  : jobKeys.length === 0
                    ? "No jobs or pipelines found in this bundle."
                    : "No tasks found for the selected job."}
              </span>
              {jobKeys.length === 0 && (nonJobResourceTypes.length > 0 || !missingJobsLine) && (
                <span className="text-xs text-muted">
                  {nonJobResourceTypes.length > 0
                    ? `Contains: ${nonJobResourceTypes.join(", ")}.`
                    : "The graph shows jobs and pipelines; this bundle defines neither."}
                </span>
              )}
              {missingJobsLine && (
                <span className="text-xs text-fg-soft" data-missing-jobs-reason>
                  {missingJobsLine}
                </span>
              )}
            </div>
          ) : (
            <JobGraph
              jobId={jobNode?.id ?? null}
              nodes={displayFlowNodes}
              edges={displayFlowEdges}
              flowNodes={flowNodes}
              hasSelection={Boolean(selectedNodeId)}
              focusRequest={focusRequest}
              onNodeClick={handleNodeClick}
              onPaneClick={clearSelectedTask}
              background={rfStyle}
            />
          )}
        </div>

        {selectedNodeId && !pipelineView && !lakebaseProject && (
          <TaskDetails
            nodeId={selectedNodeId}
            graph={graph}
            parsedBundle={effectiveResolutionBundle}
            targetName={effectiveTargetName}
            inspectorIssues={inspectorIssues}
            notChecked={taskNotChecked(selectedNodeId, notCheckedFindings, targetPicked)}
            onSelectTask={selectTaskNode}
            pipelineKeys={pipelineKeys}
            onSelectPipeline={bundleOverview ? showPipelineOnOverview : undefined}
            onClose={clearSelectedTask}
            onOpenFile={onOpenFile}
          />
        )}
      </div>

    </div>
  );
}
