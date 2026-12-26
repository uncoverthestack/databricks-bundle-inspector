// @ts-check
import { useEffect, useRef } from "react";

/**
 * For a button that takes the keyboard's place when it appears, because what had it is gone. It never
 * takes it from another tab, an editor, or anything still in use here.
 * @param {{ current: boolean }} [whenRef] Only when this is set, and then once.
 * @returns {import("react").RefObject<HTMLButtonElement | null>}
 */
export function useKeptFocus(whenRef) {
  const button = useRef(/** @type {HTMLButtonElement | null} */ (null));
  useEffect(() => {
    if (whenRef && !whenRef.current) return;
    if (whenRef) whenRef.current = false;
    const { activeElement } = document;
    if (document.hasFocus() && (activeElement === null || activeElement === document.body)) button.current?.focus({ preventScroll: true });
  }, [whenRef]);
  return button;
}
