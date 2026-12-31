// @ts-check
import { useCallback, useMemo, useRef, useState } from "react";
import AppHeader from "./components/AppHeader";
import BundleOverview from "./components/BundleOverview";
import { AheadStrip } from "./components/BranchNames";
import { OpenDiff } from "./components/ChangeBits";
import { ChangesPanel, ChangeSection, FurtherAlong, KindRow, MoreIn, OnTheJob } from "./components/ChangesPanel";
import CompareMessage from "./components/CompareMessage";
import JobGraph from "./components/JobGraph";
import RemovedTask from "./components/RemovedTask";
import TaskDetails from "./components/TaskDetails";
import UsesRow from "./components/UsesRow";
import { buildJobUses } from "../bundle/jobUses";
import { oldVersionWords } from "../shared/comparedWith";
import { boxesOf, boxMark, boxOf, changedFiles, changesOn, countEdits, editedFirst, filesWithSetting, markOf, reachOf, tasksFirst } from "../bundle/diff/words/bundleChanges";
import { changesAsText } from "../bundle/diff/words/changesAsText";
import { markWaits } from "./lib/changedDrawing";
import { moreOfKind, ofKind, placeOnDrawing } from "./lib/changesView";
import { noChangesWords, notComparedNotes, outdatedWords } from "../bundle/diff/words/compareWords";
import { buildDagFlow } from "./lib/dagFlow";
import { buildDisplayEdges } from "./lib/displayEdges";
import { buildDisplayNodes, buildDisplayVariants } from "./lib/displayNodes";
import { buildSearchItems } from "./lib/headerItems";
import { OVERVIEW_VALUE, parseSelectionValue, selectionValue } from "./lib/jobSelection";
import { showsAllLines, typeWords } from "./lib/overviewView";
import { buildPipelineView, pipelineKeysOf, pipelinePanel } from "./lib/pipelineView";
import { UI_COLOR } from "./lib/vscodeTheme";

/** @typedef {import("../shared/changesMessages").ChangesRequest} ChangesRequest */
/** @typedef {import("../shared/changesMessages").CompareChoice} CompareChoice */
/** @typedef {import("../bundle/diff/bundleDiff").DiffLocation} DiffLocation */
/** @typedef {import("./lib/changesView").ComparedMessage} ComparedMessage */
/** @typedef {import("./lib/changesView").ChangesInTab} ChangesInTab */
/** @typedef {import("../bundle/diff/words/bundleChanges").PlacedChange} PlacedChange */
/** @typedef {import("../bundle/diff/words/changeWords").ChangeKind} ChangeKind */

const CANVAS = {
  backgroundColor: UI_COLOR.surface,
  backgroundImage: `radial-gradient(circle at 1px 1px, color-mix(in srgb, ${UI_COLOR.fg} 6%, transparent) 1px, transparent 0)`,
  backgroundSize: "16px 16px",
};

/**
 * The Bundle Changes tab (issue 1145): the inspector's own overview and job graph, with what
 * changed marked on them. It shows no problems, notes or checks, which stay on the inspector's tab.
 * @param {ChangesInTab & { post: (request: ChangesRequest) => void }} props
 */
export default function ChangesApp({ latest, view, post }) {
  // Back from what is ahead, the keyboard is on the link that led there.
  const cameBack = useRef(false);
  /** @param {CompareChoice} choice @param {string} [branch] */
  const onCompareWith = (choice, branch) => post({ type: "compareWith", choice, ...(branch !== undefined ? { branch } : {}) });
  const actions = {
    onCompareWith,
    onCompareAgain: () => post({ type: "compareAgain" }),
    onOpenLocation: (/** @type {DiffLocation} */ location) => post({ type: "openLocation", location }),
    onShowAhead: (/** @type {boolean} */ ahead) => post({ type: "showAhead", ahead }),
  };
  const isAhead = latest.comparedWith.showsAhead === true;
  const onBack = () => {
    cameBack.current = true;
    actions.onShowAhead(false);
  };
  // What is picked and opened in one is not in the other.
  if (view) return <Changes key={isAhead ? "ahead" : "own"} cameBack={cameBack} onBack={onBack} view={view} latest={latest} post={post} actions={actions} />;
  return (
    <div className="flex h-screen flex-col overflow-hidden" style={{ backgroundColor: UI_COLOR.surface }}>
      <AppHeader
        {...NO_PLACES}
        bundleName={latest.bundleName}
        changes={{ comparedWith: latest.comparedWith, onCompareWith }}
      />
      {isAhead && <AheadStrip comparedWith={latest.comparedWith} onBack={onBack} />}
      <CompareMessage message={latest} {...actions} />
    </div>
  );
}

const nothing = () => undefined;
/** @type {import("../bundle/diff/words/bundleSettings").PlacedSetting[]} */
const NO_SETTINGS = [];
/** @type {import("../bundle/diff/bundleDiff").ChangedFile[]} */
const NO_FILES = [];
/** The header while there is no bundle to pick anything in. */
/** @type {Omit<Parameters<typeof AppHeader>[0], "changes" | "bundleName">} */
const NO_PLACES = {
  targetLabel: "",
  targetMode: null,
  selectedTarget: undefined,
  onTargetChange: nothing,
  selectedValue: "",
  onPickerChange: nothing,
  showTaskTools: false,
  searchValue: "",
  searchItems: [],
  onSearchChange: nothing,
  onSearchSelect: nothing,
  graphMode: "all",
  onGraphModeChange: nothing,
};

/**
 * @param {{
 *   view: ComparedMessage,
 *   latest: ChangesInTab["latest"],
 *   cameBack: { current: boolean },
 *   onBack: () => void,
 *   post: (request: ChangesRequest) => void,
 *   actions: { onCompareWith: (choice: CompareChoice, branch?: string) => void, onCompareAgain: () => void, onOpenLocation: (location: DiffLocation) => void, onShowAhead: (ahead: boolean) => void },
 * }} props
 */
function Changes({ view, latest, cameBack, onBack, post, actions }) {
  const { diff, target, drawn, comparedWith, bundleName } = view;
  const { graph, config } = drawn.now;
  const { targets } = diff;
  const isAhead = comparedWith.showsAhead === true;
  const { all, settings, more, wires, changed, merged, resolveName } = useMemo(() => placeOnDrawing(view), [view]);
  const { overview, gone, notes, links } = changed;
  const itemById = useMemo(() => new Map(overview.groups.flatMap(({ items }) => items).map((item) => [item.id, item])), [overview]);

  const [pickedJob, setPickedJob] = useState("");
  const [selectedBox, setSelectedBox] = useState(/** @type {string | null} */ (null));
  const [pickedTask, setPickedTask] = useState(/** @type {string | null} */ (null));
  const [focusRequest, setFocusRequest] = useState(/** @type {{ nodeId: string, nonce: number } | null} */ (null));
  const [pickedKind, setPickedKind] = useState(/** @type {ChangeKind | "all"} */ ("all"));
  const [openedLists, setOpenedLists] = useState(() => /** @type {ReadonlySet<string>} */ (new Set()));
  const openLists = {
    has: (/** @type {string} */ id) => openedLists.has(id),
    set: (/** @type {string} */ id, /** @type {boolean} */ open) => setOpenedLists((current) => new Set(open ? [...current, id] : [...current].filter((one) => one !== id))),
  };
  const [searchValue, setSearchValue] = useState("");
  // A big bundle opens on what changed: most of its boxes are off the screen.
  const [pickedMode, setPickedMode] = useState(() => /** @type {"all" | "issues"} */ (showsAllLines(overview) ? "all" : "issues"));
  const [openedGroups, setOpenedGroups] = useState(() => /** @type {Set<string>} */ (new Set()));
  const overviewScroll = useRef(/** @type {number | null} */ (null));
  const [usesHoverId, setUsesHoverId] = useState(/** @type {string | null} */ (null));
  const [usesPin, setUsesPin] = useState(/** @type {{ job: string, id: string | null }} */ ({ job: "", id: null }));
  // The target asked for, until its drawing is here.
  const [asked, setAsked] = useState(/** @type {{ target: string | null, before: ComparedMessage } | null} */ (null));
  const waitingFor = asked?.before === view && latest === view ? asked : null;

  const jobs = useMemo(() => new Map(graph.nodes.flatMap((node) => (node.nodeType === "job" && node.resourceKey ? [[node.resourceKey, node]] : []))), [graph]);
  // A save or another target can take the open job, the task or the kind away.
  const jobKey = jobs.has(pickedJob) ? pickedJob : "";
  const jobId = jobKey ? boxOf({ type: "jobs", key: jobKey }) : "";
  const jobTasks = useMemo(() => new Map(merged.graph.nodes.filter((node) => node.nodeType === "task" && node.parentId === jobId).map((node) => [node.id, node])), [merged, jobId]);
  const selectedTask = pickedTask !== null && jobTasks.has(pickedTask) ? pickedTask : null;
  // Inside a job, the kinds and the counts are that job's own.
  const here = useMemo(() => (jobId ? all.filter(({ owner }) => owner === jobId) : all), [all, jobId]);
  // The bundle's own settings are in no job.
  const settingsHere = jobId ? NO_SETTINGS : settings;
  const kind = (pickedKind === "settings" ? settingsHere.length > 0 : here.some((change) => change.layer === pickedKind)) ? pickedKind : "all";
  const { changes: shown, settings: shownSettings } = useMemo(() => ofKind({ changes: here, settings: settingsHere }, kind), [here, settingsHere, kind]);
  const allOfKind = useMemo(() => ofKind({ changes: all, settings: NO_SETTINGS }, kind).changes, [all, kind]);
  const mode = shown.length > 0 ? pickedMode : "all";

  const selectTask = useCallback((/** @type {string} */ nodeId) => {
    setPickedTask(nodeId);
    setFocusRequest({ nodeId, nonce: Date.now() });
  }, []);
  const clearTask = useCallback(() => {
    setPickedTask(null);
    setFocusRequest(null);
  }, []);
  const handleNodeClick = useCallback(
    (/** @type {unknown} */ _event, /** @type {{ id: string, selected?: boolean }} */ node) => (node.selected ? clearTask() : selectTask(node.id)),
    [clearTask, selectTask],
  );

  function openPlace(/** @type {string} */ key) {
    setPickedJob(key);
    clearTask();
    setSearchValue("");
  }
  function openJob(/** @type {import("../bundle/bundleOverview").OverviewItem} */ item) {
    if (!item.resourceKey || !jobs.has(item.resourceKey)) return;
    const kept = selectedBox ? itemById.get(selectedBox) : undefined;
    // A selected warehouse, cluster or secret scope the job uses stays lit in its Uses row.
    if (kept && overview.links.some((link) => link.from === item.id && link.to === kept.id && link.kind === "uses")) {
      setUsesPin({ job: item.resourceKey, id: kept.usesId ?? kept.id });
    }
    if (!selectedBox) setSelectedBox(item.id);
    openPlace(item.resourceKey);
  }
  function goToTarget(/** @type {string | null} */ next) {
    setPickedKind("all");
    clearTask();
    setAsked({ target: next, before: view });
    post({ type: "selectTarget", target: next });
  }
  /** @type {(file: string, line?: number | null, column?: number | null) => void} */
  const openFile = (file, line, column) => post({ type: "openFile", path: file, line: line ?? undefined, column: column ?? undefined });
  const openDiff = (/** @type {string} */ file) => post({ type: "openDiff", file });

  // ── A job's graph ──
  const { flowNodes, flowEdges, jobNode } = useMemo(() => {
    if (!jobKey) return { flowNodes: [], flowEdges: [], jobNode: null };
    const flow = buildDagFlow(merged.graph, jobKey, config, target, []);
    return { ...flow, flowEdges: markWaits(flow.flowEdges, merged, new Set(flow.flowNodes.map(({ id }) => id))) };
  }, [merged, jobKey, config, target]);
  const markedNodes = useMemo(
    () => flowNodes.map((node) => ({ ...node, data: { .../** @type {object} */ (node.data), mark: markOf(all, shown.filter(({ taskId }) => taskId === node.id), node.id) } })),
    [flowNodes, all, shown],
  );
  const changedTasks = useMemo(() => tasksFirst(shown), [shown]);
  const jobUses = useMemo(() => (jobNode ? buildJobUses(graph, jobNode.id, resolveName) : []), [graph, jobNode, resolveName]);
  const usesPinnedId = usesPin.job === jobKey ? usesPin.id : null;
  const activeUses = jobUses.find(({ id }) => id === (usesHoverId ?? usesPinnedId));
  const usesTaskIds = useMemo(() => (activeUses ? new Set(activeUses.taskIds) : null), [activeUses]);
  const focusedTaskIds = usesTaskIds ?? ((mode === "issues" || kind !== "all") && changedTasks.size > 0 ? changedTasks : null);
  const variants = useMemo(() => buildDisplayVariants(markedNodes), [markedNodes]);
  const displayNodes = useMemo(
    () => buildDisplayNodes(markedNodes, variants, { selectedNodeId: selectedTask, focusedTaskIds, graphMode: mode, issueTaskIds: changedTasks }),
    [markedNodes, variants, selectedTask, focusedTaskIds, mode, changedTasks],
  );
  const displayEdges = useMemo(
    () => buildDisplayEdges(/** @type {import("./lib/displayEdges").FlowEdgeLike[]} */ (flowEdges), { selectedNodeId: selectedTask, focusedTaskIds, usesTaskIds }),
    [flowEdges, selectedTask, focusedTaskIds, usesTaskIds],
  );

  // ── The overview ──
  const pipelines = useMemo(
    () =>
      new Map(
        pipelineKeysOf(config).flatMap((key) => {
          const model = buildPipelineView(graph, config, key);
          if (!model) return [];
          // Its data flow is read from code, and the old code isn't read: there is nothing to compare.
          const { dataFlow: _dataFlow, ...panel } = pipelinePanel(model, resolveName);
          return [[model.id, { view: model, panel }]];
        }),
      ),
    [graph, config, resolveName],
  );
  const moreOn = (/** @type {string} */ id) =>
    more.map((item) => ({ ...item, changes: item.changes.filter(({ owner }) => owner === id), settings: NO_SETTINGS })).filter(({ changes }) => changes.length > 0);
  const boxLabel = (/** @type {string} */ id) => itemById.get(id)?.label ?? id.split(".").slice(2).join(".");
  const changedBoxes = useMemo(() => new Set(editedFirst(shown).flatMap(({ owner, box, check }) => [owner, box, ...(check?.places ?? []).map((place) => place.box)])), [shown]);
  const touchedBoxes = useMemo(() => boxesOf(all), [all]);

  /** @param {string} id */
  function boxDetails(id) {
    const { own, oldNames } = changesOn(shown, id);
    const files = changedFiles(own, [], diff.bundleFiles);
    return (
      <>
        {files.map(({ file, change }) => (
          <OpenDiff key={file} file={file} change={change} named={files.length > 1} onOpen={openDiff} />
        ))}
        <ChangeSection
          changes={[...own, ...oldNames]}
          selected={id}
          allTargets={targets.length}
          onOpenLocation={actions.onOpenLocation}
          onOpenDiff={openDiff}
          onOpenTask={(taskId) => {
            const item = itemById.get(id);
            if (!item) return;
            openJob(item);
            selectTask(taskId);
          }}
        />
        <MoreIn more={moreOn(id)} where=" here" onTarget={goToTarget} isAhead={isAhead} />
      </>
    );
  }
  /** What the box's changes are connected to, past the boxes its own lines already lead to. */
  /** @param {string} id */
  function boxReach(id) {
    const direct = new Set(overview.links.flatMap(({ from, to }) => (from === id ? [to] : to === id ? [from] : [])));
    const reach = reachOf(changesOn(shown, id).own, wires, target).filter(({ box }) => box !== id && !direct.has(box));
    return <FurtherAlong reach={reach} onSelect={setSelectedBox} />;
  }

  const noChanges = noChangesWords(diff.notAnalyzed, more.length > 0);
  const outdated = latest === view ? undefined : outdatedWords(latest);
  const jobMore = jobId ? moreOn(jobId) : [];
  // The bundle's own notes, not a job's: they say nothing about which resource they are about.
  const notCompared = jobId ? [] : notComparedNotes(diff.notAnalyzed, kind);
  const searchItems = jobNode
    ? buildSearchItems(merged.graph, jobNode, config, target, [])
    : [...itemById.values()].map((item) => ({
        id: `overview:${item.id}`,
        overviewId: item.id,
        label: item.label,
        subtitle: typeWords(item),
        kind: item.kind,
        source: item.source,
        issueCount: 0,
        problemTone: /** @type {const} */ ("none"),
      }));
  const jobOptions = [...jobs].map(([key, node]) => {
    const name = node.data?.name;
    const label = typeof name === "string" ? resolveName(name).trim() : "";
    return { value: selectionValue({ group: "jobs", key }), key, label: label && label !== key ? `${key} (${label})` : key };
  });
  const removedTask = selectedTask !== null && !graph.nodes.some(({ id }) => id === selectedTask) ? jobTasks.get(selectedTask) : undefined;
  const taskChanges = selectedTask !== null && (
    <>
      <ChangeSection changes={shown.filter(({ taskId }) => taskId === selectedTask)} selected={selectedTask} allTargets={targets.length} onOpenLocation={actions.onOpenLocation} onOpenDiff={openDiff} />
      <FurtherAlong reach={reachOf(shown.filter(({ taskId }) => taskId === selectedTask), wires, target, true)} />
    </>
  );

  return (
    <div className="relative flex h-screen flex-col overflow-hidden" style={{ backgroundColor: UI_COLOR.surface }} data-changes-tab={target ?? ""}>
      <AppHeader
        bundleName={bundleName}
        changes={{ comparedWith: latest.comparedWith, onCompareWith: actions.onCompareWith }}
        targetLabel={target ?? "structural preview"}
        targetTitle={target === null ? "No target is applied. Pick one to see what changes there." : `What changes in ${target}`}
        targetMode={target === null ? "probe" : "target"}
        targetOptions={targets}
        selectedTarget={target}
        waitingTarget={waitingFor ? (waitingFor.target === null ? "structural preview…" : `target: ${waitingFor.target}…`) : null}
        onTargetChange={(next) => goToTarget(next || null)}
        pickerGroups={jobOptions.length > 0 ? [{ label: "Jobs", options: jobOptions }] : []}
        selectedValue={jobKey ? selectionValue({ group: "jobs", key: jobKey }) : OVERVIEW_VALUE}
        onPickerChange={(value) => openPlace(parseSelectionValue(value)?.key ?? "")}
        overviewValue={OVERVIEW_VALUE}
        {...(jobKey ? { onBack: () => openPlace("") } : { searchPlaceholder: "Find a resource" })}
        searchValue={searchValue}
        searchItems={searchItems}
        onSearchChange={setSearchValue}
        onSearchSelect={(item) => {
          setSearchValue(item.label);
          if ("overviewId" in item && item.overviewId !== undefined) setSelectedBox(item.overviewId);
          else if (item.taskId !== undefined) selectTask(item.taskId);
        }}
        graphMode={mode}
        onGraphModeChange={setPickedMode}
        issueCount={shown.length > 0 ? countEdits(shown, shownSettings) : 0}
        {...(shown.length === 0 ? { nothingToFilterNote: jobKey ? "No changes in this job." : shownSettings.length > 0 ? "Only the bundle's own settings changed." : `${noChanges}.` } : {})}
        onCopyReviewSummary={() =>
          post({
            type: "copyChanges",
            markdown: changesAsText({
              bundleName: typeof config.bundle?.name === "string" && config.bundle.name !== "" ? config.bundle.name : bundleName,
              ...(isAhead && comparedWith.branch !== undefined ? { onBranch: comparedWith.branch } : {}),
              comparedWith: oldVersionWords(comparedWith),
              commit: diff.base.commit,
              target,
              allTargets: targets.length,
              ...(jobKey ? { job: jobKey } : {}),
              kind,
              changes: shown,
              settings: shownSettings,
              more: moreOfKind(jobId ? jobMore : more, kind),
              notes: notCompared,
              now: config,
              noChanges: jobKey ? "No changes in this job" : noChanges,
              ...(outdated !== undefined ? { outdated } : {}),
            }),
          })
        }
        onCopyReviewReport={() => post({ type: "copyReport" })}
      />
      {isAhead && <AheadStrip comparedWith={comparedWith} onBack={onBack} />}
      {latest !== view && <CompareMessage message={latest} asRow {...actions} />}
      <KindRow changes={here} settings={settingsHere} kind={kind} onKind={setPickedKind} />
      {jobKey && (
        <>
          <OnTheJob count={countEdits(shown.filter(({ taskId }) => taskId === undefined))} onShow={() => { setSelectedBox(jobId); openPlace(""); }} />
          <MoreIn row more={jobMore} where=" in this job" onTarget={goToTarget} isAhead={isAhead} />
          <UsesRow
            items={jobUses}
            activeId={usesHoverId ?? usesPinnedId}
            pinnedId={usesPinnedId}
            onHover={setUsesHoverId}
            onTogglePin={(id) => setUsesPin({ job: jobKey, id: usesPinnedId === id ? null : id })}
            markOf={(item) => markOf(all, allOfKind.filter((change) => change.box === item.id || change.owner === item.id), item.id)}
          />
        </>
      )}
      <div className="flex flex-1 overflow-hidden">
        <div className="relative flex-1 overflow-hidden">
          {!jobKey ? (
            <BundleOverview
              overview={overview}
              background={CANVAS}
              selectedId={selectedBox}
              onSelect={setSelectedBox}
              onOpen={openJob}
              onOpenFile={openFile}
              find={searchValue}
              problemsOnly={mode === "issues"}
              onShowAll={() => setPickedMode("all")}
              scrollMemoryRef={overviewScroll}
              openedGroups={openedGroups}
              onOpenGroup={(id) => setOpenedGroups((current) => new Set(current).add(id))}
              pipelines={pipelines}
              resolveName={resolveName}
              changes={{
                boxes: changedBoxes,
                touched: touchedBoxes,
                // A setting like the bundle's folder is on no box: nothing to light.
                lit: kind === "all" || changedBoxes.size === 0 ? null : changedBoxes,
                gone,
                notes,
                links,
                markOf: (id) => {
                  const mark = boxMark(all, shown, id);
                  return gone.has(id) ? { ...mark, gone: true } : mark;
                },
                detailsOf: ({ id }) => boxDetails(id),
                afterLinksOf: ({ id }) => boxReach(id),
                panel: (
                  <ChangesPanel
                    bundle={bundleName}
                    // The view is the last one drawn, which can be from before a switch.
                    comparedWith={{ ...comparedWith, current: latest.comparedWith.current, detached: latest.comparedWith.detached }}
                    comparing={latest.state === "comparing"}
                    cameBack={cameBack}
                    changes={shown}
                    settings={shownSettings}
                    total={countEdits(all, settings)}
                    noChanges={noChanges}
                    target={target}
                    targets={targets}
                    more={more}
                    notes={notCompared}
                    bundleFiles={diff.bundleFiles}
                    otherFiles={kind === "all" || kind === "code" ? filesWithSetting(diff) : NO_FILES}
                    boxLabel={boxLabel}
                    onPick={({ box }) => setSelectedBox(box)}
                    onPickBox={setSelectedBox}
                    onTarget={goToTarget}
                    onOpenLocation={actions.onOpenLocation}
                    onOpenDiff={openDiff}
                    openLists={openLists}
                    onSwitchBranch={() => post({ type: "switchBranch" })}
                    onPickBranch={() => actions.onCompareWith("branch")}
                    onShowAhead={() => actions.onShowAhead(true)}
                  />
                ),
              }}
            />
          ) : displayNodes.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted" style={CANVAS}>
              This job has no tasks.
            </div>
          ) : (
            <JobGraph
              jobId={jobId}
              nodes={displayNodes}
              edges={displayEdges}
              flowNodes={flowNodes}
              hasSelection={selectedTask !== null}
              focusRequest={focusRequest}
              onNodeClick={handleNodeClick}
              onPaneClick={clearTask}
              background={CANVAS}
            />
          )}
        </div>
        {removedTask ? (
          <RemovedTask name={removedTask.displayName} type={removedTask.taskTypeLabel} onClose={clearTask}>
            {taskChanges}
          </RemovedTask>
        ) : (
          selectedTask !== null && (
            <TaskDetails
              nodeId={selectedTask}
              graph={graph}
              parsedBundle={config}
              targetName={target}
              inspectorIssues={[]}
              onSelectTask={selectTask}
              pipelineKeys={pipelineKeysOf(config)}
              onSelectPipeline={(/** @type {string} */ key) => {
                setSelectedBox(boxOf({ type: "pipelines", key }));
                openPlace("");
              }}
              onClose={clearTask}
              onOpenFile={openFile}
              changes={taskChanges}
            />
          )
        )}
      </div>
    </div>
  );
}
