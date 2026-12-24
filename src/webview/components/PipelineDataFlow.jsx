// @ts-check
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BEST_VIEW, READS_AT_RUN_TIME, dataFlowColumnHeadings, dataFlowColumns, dataFlowLanguages, dataFlowSummary } from "../../bundle/pipelineDataFlow";
import { UI_COLOR } from "../lib/vscodeTheme";
import MoreToggle from "./MoreToggle";

/** @type {Record<import("../../bundle/pipelineDataFlow").DataFlowNodeKind, string>} */
const KIND_WORDS = {
  streaming_table: "streaming table",
  materialized_view: "materialized view",
  view: "view",
  table: "table",
  flow_target: "written by a flow",
  sink: "sink · written outside this pipeline",
  router: "auto router",
  outside: "outside this pipeline",
  files: "files · outside this pipeline",
};
const UNREAD_SHOWN = 5;

const baseName = (/** @type {string} */ file) => file.split(/[\\/]/).pop() ?? file;

/** What a box says when its Python may read more than the lines into it show (issue 437). */
const mayReadMoreWords = (/** @type {string} */ reason, /** @type {boolean} */ hasReads) =>
  hasReads ? "may read more" : reason.startsWith(READS_AT_RUN_TIME) ? "reads tables set at run time" : "may read tables not shown";

/**
 * A pipeline's data flow from its SQL (issue 398) and Python (issue 437): what it reads from outside,
 * the tables and views it creates, and the lines between them. Nothing is guessed: names the
 * inspector could not read are listed with their file and line, a Python name that is set at run
 * time is shown as its code, and a data flow from Python says it is the best the code shows.
 *
 * @param {{
 *   flow: import("../../bundle/pipelineDataFlow").PipelineDataFlow | undefined,
 *   onOpenFile?: (file: string, line?: number) => void,
 *   resolveName?: (value: string) => string,
 * }} props
 */
export default function PipelineDataFlow({ flow, onOpenFile, resolveName }) {
  const [pointedId, setActiveId] = useState(/** @type {string | null} */ (null));
  /** @typedef {{ key: string, d: string, from: string, to: string, streaming: boolean | undefined }} LinePath */
  const [paths, setPaths] = useState(/** @type {LinePath[]} */ ([]));
  const [lineWidth, setLineWidth] = useState(0);
  // Boxes cut off at the right edge. A narrow panel scrolls the flow sideways, and macOS
  // hides the scrollbar until you scroll, so a fade and a count say there is more (issue 550).
  const [hiddenRight, setHiddenRight] = useState(0);
  const [allUnread, setAllUnread] = useState(false);
  const canvasRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const rowRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const boxes = useRef(/** @type {Map<string, HTMLElement>} */ (new Map()));
  const columns = useMemo(() => (flow ? dataFlowColumns(flow) : []), [flow]);
  const headings = useMemo(() => dataFlowColumnHeadings(columns), [columns]);
  // A box can go away while pointed at or focused (a save removed the table); it gets no
  // blur then, so ignore an id the flow no longer has, or every other box would fade.
  const activeId = pointedId && flow?.nodes.some((node) => node.id === pointedId) ? pointedId : null;
  const name = (/** @type {string} */ value) => (resolveName ? resolveName(value) : value);
  const unreadInto = useMemo(() => {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const item of flow?.unread ?? []) if (item.target) counts.set(item.target, (counts.get(item.target) ?? 0) + 1);
    return counts;
  }, [flow]);

  const linked = useMemo(() => {
    if (!activeId || !flow) return null;
    const ids = new Set([activeId]);
    for (const edge of flow.edges) {
      if (edge.from === activeId) ids.add(edge.to);
      if (edge.to === activeId) ids.add(edge.from);
    }
    return ids;
  }, [activeId, flow]);

  const register = useCallback((/** @type {string} */ id, /** @type {HTMLElement | null} */ element) => {
    if (element) boxes.current.set(id, element);
    else boxes.current.delete(id);
  }, []);

  const countHidden = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const edge = canvas.getBoundingClientRect().left + canvas.clientLeft + canvas.clientWidth;
    let count = 0;
    for (const box of boxes.current.values()) if (box.getBoundingClientRect().right > edge + 1) count += 1;
    setHiddenRight(count);
  }, []);

  const measure = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !flow) return;
    const origin = canvas.getBoundingClientRect();
    /** @type {LinePath[]} */
    const next = [];
    for (const edge of flow.edges) {
      const from = boxes.current.get(edge.from)?.getBoundingClientRect();
      const to = boxes.current.get(edge.to)?.getBoundingClientRect();
      if (!from || !to) continue;
      const x1 = from.right - origin.left + canvas.scrollLeft;
      const y1 = from.top + from.height / 2 - origin.top;
      const x2 = to.left - origin.left + canvas.scrollLeft;
      const y2 = to.top + to.height / 2 - origin.top;
      const middle = (x1 + x2) / 2;
      const above = from.top - origin.top - 6;
      // Left to right; a read from a later column bends back around.
      // A self-read must bend above its box; a flat curve would be hidden behind it.
      const d = edge.from === edge.to
        ? `M${x1} ${y1} C${x1 + 24} ${y1} ${x1 + 24} ${above} ${middle} ${above} S${x2 - 24} ${y2} ${x2} ${y2}`
        : x2 > x1 + 8
        ? `M${x1} ${y1} C${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`
        : `M${x1} ${y1} C${x1 + 40} ${y1} ${x2 - 40} ${y2} ${x2} ${y2}`;
      next.push({ key: `${edge.from}->${edge.to}:${edge.flow ?? ""}`, d, from: edge.from, to: edge.to, streaming: edge.streaming });
    }
    setPaths(next);
    // The boxes' own width plus the canvas padding: the canvas's scroll width would include
    // the line layer itself, and never shrink after a refresh with fewer boxes.
    setLineWidth(rowRef.current ? rowRef.current.offsetWidth + 32 : 0);
    countHidden();
  }, [flow, countHidden]);

  useLayoutEffect(() => {
    measure();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    if (rowRef.current) observer.observe(rowRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const read = useMemo(() => new Set(flow?.edges.map((edge) => edge.to)), [flow]);

  if (!flow) return null;
  const languages = dataFlowLanguages(flow);
  const unreadWords = flow.pythonFiles
    ? `${flow.unread.length} ${flow.unread.length === 1 ? "place" : "places"} in the code could not be followed`
    : `${flow.unread.length} ${flow.unread.length === 1 ? "name" : "names"} could not be read`;

  return (
    <section className="flex flex-col gap-2" aria-label="Data flow" data-pipeline-data-flow>
      <h3 className="m-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-fg-soft">Data flow · from {languages}</h3>
      {Boolean(flow.pythonFiles) && (
        <p className="m-0 rounded-xl border border-dashed border-line px-3 py-2 text-xs text-fg-soft" role="note" data-data-flow-best-view>
          <span className="font-medium text-fg">{BEST_VIEW[0]}</span> {BEST_VIEW[1]}
        </p>
      )}
      {flow.incomplete && (
        <p className="m-0 rounded-xl border border-dashed border-line px-3 py-2 text-xs text-fg-soft" role="status" data-data-flow-incomplete>
          Some sources could not be checked. This data flow is incomplete.
        </p>
      )}
      {flow.nodes.length === 0 ? (
        <p className="m-0 text-xs text-fg-soft">
          {flow.incomplete
            ? "The inspector could not build a complete data flow from the available sources."
            : flow.sqlFiles === 0 && !flow.pythonFiles
            ? "The data flow reads SQL and Python sources, and this pipeline has none."
            : `No tables or views found in this pipeline's ${languages}.`}
        </p>
      ) : (
        <>
          {/* Outside the box below: the "more" fade fills that box from top to bottom. */}
          <p className="m-0 text-xs text-fg-soft" data-data-flow-summary>{dataFlowSummary(flow, columns)}</p>
          <div className="relative">
            <div
              ref={canvasRef}
              data-data-flow-canvas
              className="relative overflow-x-auto rounded-xl border border-line p-4"
              onMouseLeave={() => setActiveId(null)}
              onScroll={countHidden}
            >
              <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-full" style={{ width: lineWidth || "100%" }}>
                {paths.map((path) => {
                  const lit = linked && linked.has(path.from) && linked.has(path.to) && (path.from === activeId || path.to === activeId);
                  return (
                    <path
                      key={path.key}
                      d={path.d}
                      fill="none"
                      data-data-flow-link={path.key}
                      stroke={lit ? UI_COLOR.accent : UI_COLOR.boxLine}
                      strokeWidth={lit ? 1.75 : 1.25}
                      opacity={linked && !lit ? 0.3 : 1}
                    />
                  );
                })}
              </svg>
              <div ref={rowRef} className="relative flex w-max items-start gap-12">
                {columns.map((column, index) => (
                  // A column grows to fit its names, up to a limit, before cutting them short.
                  <div key={index} className="flex w-max min-w-56 max-w-[22rem] shrink-0 flex-col gap-3">
                    <span className="text-[11px] font-medium text-fg-soft" data-data-flow-heading>{headings[index]}</span>
                    {column.map((node) => {
                      const outside = node.kind === "outside" || node.kind === "files";
                      const faded = linked && !linked.has(node.id);
                      return (
                        <div
                          key={node.id}
                          ref={(element) => register(node.id, element)}
                          data-data-flow-node={node.id}
                          data-data-flow-kind={node.kind}
                          tabIndex={0}
                          onMouseEnter={() => setActiveId(node.id)}
                          onFocus={() => setActiveId(node.id)}
                          onBlur={() => setActiveId(null)}
                          title={[
                            name(node.name),
                            KIND_WORDS[node.kind],
                            node.maybeSameAs ? `May be the same as ${node.maybeSameAs}.` : "",
                            node.mayMean ? `This pipeline creates ${name(node.mayMean)}, which is spelled almost the same. Did you mean that one?` : "",
                            node.nameAtRunTime ? "Its name is set at run time, so this is its code. It may be more than one table." : "",
                            node.mayReadMore ? `May read more: ${node.mayReadMore}.` : "",
                          ].filter(Boolean).join("\n")}
                          className={`flex min-h-12 flex-col justify-center gap-0.5 rounded-xl border px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-accent ${outside ? "border-dashed" : "border-solid"}`}
                          style={{
                            borderColor: activeId === node.id ? UI_COLOR.accent : UI_COLOR.boxLine,
                            backgroundColor: UI_COLOR.widget,
                            opacity: faded ? 0.45 : 1,
                          }}
                        >
                          {/* No type code: Databricks says "materialized view" and "streaming table",
                              never MV or ST, so the kind is written out on the line below. */}
                          <span className="min-w-0 truncate text-[13px] font-medium text-fg">{name(node.name)}</span>
                          {/* The kind has its own line, so a long file link can never squeeze it out. */}
                          <span className="truncate text-[11px] text-muted" data-data-flow-kind-words>
                            {node.maybeSameAs ? `may be the same as ${node.maybeSameAs}` : node.mayMean ? `did you mean ${name(node.mayMean)}?` : KIND_WORDS[node.kind]}
                            {node.pipelineOnly ? " · this pipeline only" : ""}
                            {node.nameAtRunTime ? " · name set at run time" : ""}
                          </span>
                          {node.mayReadMore && (
                            <span className="text-[11px] text-muted" data-data-flow-may-read-more>
                              {mayReadMoreWords(node.mayReadMore, read.has(node.id))}
                            </span>
                          )}
                          {node.line > 0 && (
                            <button
                              type="button"
                              data-data-flow-open={node.id}
                              onClick={() => onOpenFile?.(node.file, node.line)}
                              title={`Open ${node.file} on line ${node.line}`}
                              className="flex max-w-full self-start text-left text-[11px] text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            >
                              <span className="min-w-0 truncate">{baseName(node.file)}</span>
                              <span className="shrink-0 whitespace-pre" data-data-flow-line>{` · line ${node.line}`}</span>
                            </button>
                          )}
                          {(unreadInto.get(node.id) ?? 0) > 0 && (
                            <span className="text-[11px] text-muted" data-data-flow-unread-into>
                              {unreadInto.get(node.id)} {unreadInto.get(node.id) === 1 ? "read" : "reads"} could not be read
                            </span>
                          )}
                          {node.definedAgain && (
                            <span className="text-[11px] text-muted">
                              also created in {baseName(node.definedAgain.file)}:{node.definedAgain.line}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
            {hiddenRight > 0 && (
              <>
                <div
                  aria-hidden="true"
                  data-data-flow-fade
                  className="pointer-events-none absolute bottom-px right-px top-px w-16 rounded-r-xl"
                  style={{ backgroundImage: `linear-gradient(to right, transparent, ${UI_COLOR.surface})` }}
                />
                <span
                  aria-hidden="true"
                  data-data-flow-more={hiddenRight}
                  className="pointer-events-none absolute bottom-0 right-4 translate-y-1/2 rounded-full border border-line bg-widget px-2 text-[11px] text-fg-soft"
                >
                  {hiddenRight} more →
                </span>
              </>
            )}
          </div>
        </>
      )}
      {flow.unread.length > 0 && (
        <div data-data-flow-unread className="flex flex-col gap-1 rounded-xl border border-dashed border-line px-3 py-2 text-xs text-fg-soft">
          <span className="font-medium text-fg">
            {unreadWords}
          </span>
          {(allUnread ? flow.unread : flow.unread.slice(0, UNREAD_SHOWN)).map((item) => (
            <button
              key={`${item.file}:${item.line}:${item.reason}`}
              type="button"
              onClick={() => onOpenFile?.(item.file, item.line)}
              className="flex w-full min-w-0 gap-2 text-left hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="min-w-0 max-w-[60%] shrink-0 truncate text-link" title={`${item.file}:${item.line}`}>
                {baseName(item.file)}:{item.line}
              </span>
              <span className="min-w-0 truncate">{item.reason}</span>
            </button>
          ))}
          {flow.unread.length > UNREAD_SHOWN && (
            <MoreToggle open={allUnread} onToggle={() => setAllUnread((all) => !all)} className="self-start">
              {allUnread ? "Show fewer" : `Show ${flow.unread.length - UNREAD_SHOWN} more`}
            </MoreToggle>
          )}
        </div>
      )}
      {flow.notRead.length > 0 && (
        <p className="m-0 text-[11px] text-muted" data-data-flow-not-read>
          Shows {languages} only: {flow.notRead.length} {flow.notRead.length === 1 ? "notebook is" : "notebooks are"} not read yet.
        </p>
      )}
    </section>
  );
}
