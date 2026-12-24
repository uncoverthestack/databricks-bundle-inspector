// @ts-check
import { signsInAsLine } from "../lib/signsInAs";

/** @typedef {import("../../shared/webviewMessages").SignInBanner} SignIn */

const BANNER_BUTTON =
  "rounded-md border border-accent/60 px-2 py-0.5 font-medium text-fg hover:bg-accent/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";
const BANNER_LINK =
  "underline decoration-dotted underline-offset-2 text-fg-soft hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/** The name the sign-in will use, and why, on its own line under the banner's first state. */
/**
 * @param {{
 *   target: string,
 *   signsInAs: NonNullable<SignIn["signsInAs"]>,
 *   onChooseProfile?: (() => void) | undefined,
 * }} props
 */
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
 *
 * @param {{
 *   signIn: SignIn,
 *   fallbackMessage?: string | null | undefined,
 *   onOpenTerminal: () => void,
 *   onCheckAgain: () => void,
 *   onOpenGuide: () => void,
 *   onChooseProfile?: (() => void) | undefined,
 * }} props
 */
export default function SignInBanner({ signIn, fallbackMessage, onOpenTerminal, onCheckAgain, onOpenGuide, onChooseProfile }) {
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
