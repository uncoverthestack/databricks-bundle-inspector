import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ReactFlow,
  Background,
  ControlButton,
  Controls,
  MiniMap,
  useNodesStore,
  useReactFlow,
  useViewportStore,
} from "@xyflow/react";
import { LocateFixed } from "lucide-react";
import { openingViewport } from "../lib/graphFit";
import { GoneBackEdge } from "./ChangedLines";
import TaskNode from "./TaskNode";
import { CHANGED_WORD } from "../lib/changedDrawing";
import { kindMeta } from "../lib/kindMeta";
import { NODE_H, NODE_W } from "../lib/dagFlow";
import { UI_COLOR, colorModeForThemeKind, currentThemeKind } from "../lib/vscodeTheme";
import "@xyflow/react/dist/style.css";

const nodeTypes = { task: TaskNode };
// Only on the Bundle Changes tab (issue 1145): a wait that was removed.
const edgeTypes = { goneBack: GoneBackEdge };

function RecenterJobControl() {
  const { fitView } = useReactFlow();

  function recenterJob() {
    // React Flow 13 reads a bare number as pixels. 9.7% on each side is the space the
    // old `padding: 0.24` left: 0.24 / (2 × 1.24) of the panel.
    void fitView({ padding: "9.7%", duration: 350 });
  }

  return (
    <ControlButton
      onClick={recenterJob}
      title="Recenter job graph"
      aria-label="Recenter job graph"
    >
      <LocateFixed size={14} strokeWidth={2.2} />
    </ControlButton>
  );
}

function FocusViewportSync({ focusRequest, flowNodes, userLeftRef }) {
  const { setCenter } = useReactFlow();
  // Opening the task details narrows the graph after the click, so the task is centred
  // again once the graph has its new size (issue 952).
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const centred = useRef(null);

  useEffect(() => {
    if (!focusRequest) return;
    // Once the user has moved the graph since, a new size of the details panel leaves it there (issue 1271).
    if (centred.current !== focusRequest) userLeftRef.current = false;
    else if (userLeftRef.current) return;
    centred.current = focusRequest;
    const node = flowNodes.find((item) => item.id === focusRequest.nodeId);
    if (!node) return;
    void setCenter(node.position.x + NODE_W / 2, node.position.y + NODE_H / 2, {
      zoom: 1,
      duration: 350,
    });
  }, [focusRequest, flowNodes, setCenter, width, height, userLeftRef]);

  return null;
}

/**
 * Fits a job to the panel when it opens (issue 552), and again when the panel's size changes,
 * such as the task details closing. Never while a task is selected (selecting one centres it)
 * or once the user has dragged or zoomed: their view stays theirs until another job opens.
 */
// Every box has its size. Read from React Flow's own node store: useNodesInitialized only
// updates when the app applies React Flow's size changes, which this graph doesn't.
const allBoxesMeasured = (state) =>
  state.nodeLookup.size > 0 && [...state.nodeLookup.values()].every((node) => node.measured?.width > 0 && node.measured?.height > 0);

function FitJobOnOpen({ jobKey, hasSelection, userMovedRef }) {
  const { getNodes, getNodesBounds, setViewport } = useReactFlow();
  const measured = useNodesStore(allBoxesMeasured);
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const fittedJob = useRef(null);

  useEffect(() => {
    if (!measured || !width || !height) return;
    const opening = fittedJob.current !== jobKey;
    if (!opening && (hasSelection || userMovedRef.current)) return;
    const nodes = getNodes();
    if (nodes.length === 0) return;
    fittedJob.current = jobKey;
    if (opening) userMovedRef.current = false;
    void setViewport(openingViewport(getNodesBounds(nodes), width, height), { duration: opening ? 0 : 200 });
  }, [measured, width, height, jobKey, hasSelection, userMovedRef, getNodes, getNodesBounds, setViewport]);

  return null;
}

function subscribeToThemeKind(onChange) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-vscode-theme-kind"] });
  return () => observer.disconnect();
}

/** React Flow's colour mode, kept in step with the VS Code theme while the graph is open. */
function useVscodeColorMode() {
  return colorModeForThemeKind(useSyncExternalStore(subscribeToThemeKind, currentThemeKind));
}

const withWord = (edge) => ({
  ...edge,
  label: CHANGED_WORD[edge.data.changed],
  labelStyle: { ...edge.labelStyle, fontSize: 11, fontWeight: 600 },
  labelBgPadding: [8, 3],
});

/**
 * One job's tasks and the lines between them. `nodes` and `edges` are as shown now (selected,
 * dimmed, lit); `flowNodes` are the same boxes at rest, for their positions.
 */
export default function JobGraph({ jobId, nodes, edges, flowNodes, hasSelection, focusRequest, onNodeClick, onPaneClick, background }) {
  const colorMode = useVscodeColorMode();
  // Set when the user drags or zooms the job graph, so it is never refitted under them (issue 552).
  const graphMovedByUser = useRef(false);
  // The same since a task was last centred.
  const leftFocusedTask = useRef(false);
  const userMovedGraph = () => {
    graphMovedByUser.current = true;
    leftFocusedTask.current = true;
  };
  // A new or removed line's sign opens into a word while the pointer is on the line.
  const hasChanged = edges.some((edge) => edge.data?.changed);
  const [pointedLine, setPointedLine] = useState(null);
  const shownEdges = useMemo(
    () => (pointedLine === null ? edges : edges.map((edge) => (edge.id === pointedLine && edge.data?.changed ? withWord(edge) : edge))),
    [edges, pointedLine],
  );
  return (
    <ReactFlow
      nodes={nodes}
      edges={shownEdges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onEdgeMouseEnter={hasChanged ? (_event, edge) => setPointedLine(edge.id) : undefined}
      onEdgeMouseLeave={hasChanged ? () => setPointedLine(null) : undefined}
      // VS Code's theme, not the operating system's: React Flow 13 follows the system unless forced.
      forceColorMode={colorMode}
      // React Flow 13 draws a selected line above the boxes by default; keep lines under them.
      elevateEdgesOnSelect={false}
      className="bundle-flow"
      onNodeClick={onNodeClick}
      onPaneClick={onPaneClick}
      nodesDraggable={false}
      nodesConnectable={false}
      edgesReconnectable={false}
      defaultViewport={{ x: 0, y: 0, zoom: 1 }}
      // A move with an event is the user's (drag, wheel, pinch); ours have none.
      onMoveStart={(event) => {
        if (event) userMovedGraph();
      }}
      // Dragging the minimap moves the view with no event either.
      onPointerDownCapture={(event) => {
        if (event.target.closest?.(".react-flow__minimap")) userMovedGraph();
      }}
      proOptions={{ hideAttribution: true }}
      style={background}
    >
      <FitJobOnOpen
        jobKey={jobId}
        hasSelection={hasSelection}
        userMovedRef={graphMovedByUser}
      />
      <FocusViewportSync
        focusRequest={focusRequest}
        flowNodes={flowNodes}
        userLeftRef={leftFocusedTask}
      />
      <Background color="transparent" bgColor={UI_COLOR.surface} gap={16} />
      <Controls
        position="bottom-left"
        showFitView={false}
        showInteractive={false}
        onZoomIn={userMovedGraph}
        onZoomOut={userMovedGraph}
      >
        <RecenterJobControl />
      </Controls>
      <MiniMap
        position="bottom-right"
        className="shadow-lg"
        style={{
          backgroundColor: UI_COLOR.widget,
          border: `1px solid ${UI_COLOR.line}`,
          borderRadius: 8,
          boxShadow: `0 10px 30px ${UI_COLOR.shadow}`,
        }}
        bgColor={UI_COLOR.widget}
        maskColor={`color-mix(in srgb, ${UI_COLOR.muted} 22%, transparent)`}
        nodeBorderRadius={4}
        nodeStrokeWidth={2}
        nodeStrokeColor={(node) =>
          node.data?.problemTone === "error"
            ? UI_COLOR.error
            : node.data?.problemTone === "warning"
              ? UI_COLOR.warning
              : kindMeta(node.data?.kind).color
        }
        nodeColor={(node) =>
          node.data?.problemTone === "error"
            ? UI_COLOR.error
            : node.data?.problemTone === "warning"
              ? UI_COLOR.warning
              : kindMeta(node.data?.kind).color
        }
        pannable
        zoomable
      />
    </ReactFlow>
  );
}
