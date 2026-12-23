import { ChevronDown, ChevronRight } from "lucide-react";

/**
 * "Show 4 more" and its way back. A size up from the rows around it, with an arrow, so it
 * isn't read as one more line of text (issue 1155).
 */
export default function MoreToggle({ open, onToggle, children, className = "", ...rest }) {
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={`flex items-center gap-1 text-left text-[13px] font-medium text-link outline-none hover:text-link-active focus-visible:ring-2 focus-visible:ring-accent ${className}`}
      {...rest}
    >
      <Arrow size={14} aria-hidden="true" className="shrink-0" />
      {children}
    </button>
  );
}
