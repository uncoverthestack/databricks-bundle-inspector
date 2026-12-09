/**
 * The target dropdown while a target waits for a sign-in (#969).
 *
 * A target the CLI could not check shows the structural preview, so the dropdown reads
 * "structural preview" and a banner says what to do. A dropdown sends nothing when you pick
 * the entry it already shows, so picking the preview could not clear that banner. While a
 * target waits, the dropdown shows an inert first entry naming it, and the preview is then
 * a real choice. The graph never claims to be on the target.
 */

/** The dropdown value of the inert entry. No target or the preview can have this name. */
export const WAITING_VALUE = "\u0000waiting";

interface WaitingState {
  inspectedTargetMode: string | null | undefined;
  requestedTarget: string | null | undefined;
  /** The sign-in banner, when signing in can fix the fallback. */
  signIn: { target: string } | null | undefined;
  /** The CLI's message for a target that fell back. */
  fallbackMessage: string | null | undefined;
  /** Several profiles match: its own note explains and offers the fix. */
  profileChoice: unknown;
}

/** The text of the inert entry, or null when no target is waiting. */
export function waitingTargetLabel(state: WaitingState): string | null {
  if (state.inspectedTargetMode !== "probe") return null;
  // The same cases that show the sign-in banner or the "Couldn't check" note.
  if (state.signIn) return `${state.signIn.target} · needs sign-in`;
  if (state.requestedTarget && state.fallbackMessage && !state.profileChoice) {
    return `${state.requestedTarget} · couldn't check`;
  }
  return null;
}
