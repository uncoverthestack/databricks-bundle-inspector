/**
 * The year-end thank-you card on the bundle overview (#1132). It shows until it is closed,
 * and never after January 10, 2027, so a version nobody updates doesn't keep an old greeting.
 * Can be deleted once that date has passed.
 */

/** Where VS Code's global state keeps that the card was closed: once, for every bundle. */
export const THANKS_CLOSED_KEY = "thanks2026.closed";

/** Midnight after January 10, 2027, on the user's clock. */
const ENDS = new Date(2027, 0, 11);

export function showsYearEndThanks(closed: boolean, now: Date): boolean {
  return !closed && now.getTime() < ENDS.getTime();
}
