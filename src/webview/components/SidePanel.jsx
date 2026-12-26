// @ts-check
import { useContext, useEffect, useRef, useState } from "react";
import { KeepPanelSize, keptPanelSize, showPanelSize, tryPanelSize } from "../lib/panelSize";

/** @typedef {import("../../shared/panelSize").PanelSize} PanelSize */

/** How far one press of an arrow key moves the edge, in pixels. */
const KEY_STEP = 20;

/** The keys that move the edge, and which way: a panel grows as its edge moves away from it. */
const KEYS = {
  width: { ArrowLeft: KEY_STEP, ArrowRight: -KEY_STEP },
  height: { ArrowUp: KEY_STEP, ArrowDown: -KEY_STEP },
};

const EDGE = {
  width: { label: "Panel width", lies: "vertical", box: "w-0 cursor-ew-resize", grip: "inset-y-0 -left-[3px] w-[7px]", line: "inset-y-0 -left-px w-[3px]" },
  height: { label: "Panel height", lies: "horizontal", box: "h-0 cursor-ns-resize", grip: "inset-x-0 -top-[3px] h-[7px]", line: "inset-x-0 -top-px h-[3px]" },
};

/**
 * The line between the drawing and its panel, to drag as the edge of VS Code's own side bar. It
 * takes no room of its own. CSS alone knows how big the panel may get, so what is kept is the size
 * the panel then has, not where the pointer went.
 * @param {{ side: "width" | "height", panel: import("react").RefObject<HTMLElement | null>, className: string }} props
 */
function PanelEdge({ side, panel, className }) {
  const keep = useContext(KeepPanelSize);
  const drag = useRef(/** @type {{ from: number, size: number } | null} */ (null));
  // Of the drawing and the panel together, in percent: what a screen reader says.
  const [share, setShare] = useState(0);
  const { label, lies, box, grip, line } = EDGE[side];

  const sizeNow = () => Math.round(panel.current?.getBoundingClientRect()[side] ?? 0);
  const measure = () => {
    const whole = panel.current?.parentElement?.getBoundingClientRect()[side];
    if (whole) setShare(Math.round((sizeNow() / whole) * 100));
  };
  useEffect(measure, []); // eslint-disable-line react-hooks/exhaustive-deps

  const keepSize = (/** @type {PanelSize} */ size) => {
    showPanelSize(size);
    keep(size);
    measure();
  };
  /** Keeps what the panel has now. An edge that didn't move leaves a size alone that has no room here. */
  const settle = (/** @type {number} */ before) => {
    if (!panel.current) return;
    const size = sizeNow();
    tryPanelSize(panel.current, side, undefined);
    if (size !== before) keepSize({ ...keptPanelSize(), [side]: size });
  };
  const stop = () => {
    if (!drag.current) return;
    const { size } = drag.current;
    drag.current = null;
    settle(size);
  };

  const at = (/** @type {import("react").PointerEvent} */ event) => (side === "width" ? event.clientX : event.clientY);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={/** @type {"vertical" | "horizontal"} */ (lies)}
      aria-valuenow={share}
      data-panel-edge={side}
      // Over the drawing's boxes and lines (z-20), under the lists that open over the tab (z-30).
      className={`group relative z-[25] shrink-0 touch-none select-none focus:outline-none ${box} ${className}`}
      // Neither selects text nor takes the focus from the box it is on.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { from: at(event), size: sizeNow() };
      }}
      onPointerMove={(event) => {
        if (!drag.current || !panel.current) return;
        // Let go where the tab couldn't see it, such as over a menu.
        if ((event.buttons & 1) === 0) stop();
        else tryPanelSize(panel.current, side, drag.current.size + drag.current.from - at(event));
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => {
        const { [side]: picked, ...others } = keptPanelSize();
        if (picked !== undefined) keepSize(others);
      }}
      onFocus={measure}
      onKeyDown={(event) => {
        const step = /** @type {Record<string, number>} */ (KEYS[side])[event.key];
        if (step === undefined || !panel.current) return;
        event.preventDefault();
        event.stopPropagation();
        const before = sizeNow();
        tryPanelSize(panel.current, side, before + step);
        settle(before);
      }}
    >
      <span aria-hidden="true" className={`absolute ${grip}`} />
      {/* After a moment, as VS Code's own: passing over the edge doesn't flash it. */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute transition-colors duration-100 group-hover:bg-sash group-hover:delay-200 group-focus-visible:bg-sash group-active:bg-sash group-active:delay-0 ${line}`}
      />
    </div>
  );
}

/** Beside the drawing from this width of the tab on, and under it below that. `always` is beside it. */
const PLACE = {
  always: { panel: "border-l panel-beside", folded: "", width: "", height: undefined },
  "3xl": { panel: "border-t panel-under @3xl:border-l @3xl:border-t-0 @3xl:panel-beside", folded: "border-t @3xl:border-l @3xl:border-t-0 @3xl:panel-beside", width: "hidden @3xl:block", height: "@3xl:hidden" },
  "5xl": { panel: "border-t panel-under @5xl:border-l @5xl:border-t-0 @5xl:panel-beside", folded: "border-t @5xl:border-l @5xl:border-t-0 @5xl:panel-beside", width: "hidden @5xl:block", height: "@5xl:hidden" },
};

/**
 * The panel beside a drawing, or under it in a narrow tab, with an edge to drag (issue 1271). Its
 * parent is a flex box with only the drawing and the panel in it. `folded`: under the drawing it is
 * a line to open, as high as that line.
 * @param {{ beside?: keyof typeof PLACE, folded?: boolean, className?: string } & import("react").ComponentProps<"aside"> & { [data: `data-${string}`]: unknown }} props
 */
export default function SidePanel({ beside = "5xl", folded = false, className = "", children, ...aside }) {
  const panel = useRef(/** @type {HTMLElement | null} */ (null));
  const place = PLACE[beside];
  return (
    <>
      <PanelEdge side="width" panel={panel} className={place.width} />
      {place.height !== undefined && !folded && <PanelEdge side="height" panel={panel} className={place.height} />}
      <aside {...aside} ref={panel} className={`flex min-h-0 shrink-0 flex-col border-line bg-panel ${folded ? place.folded : place.panel} ${className}`}>
        {children}
      </aside>
    </>
  );
}
