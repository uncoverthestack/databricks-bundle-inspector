import { profileButtons } from "../lib/profileButtons";

const BUTTON =
  "rounded-md border border-warning/60 px-2 py-0.5 font-medium text-fg hover:bg-warning/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent";

/**
 * Shown when several sign-in profiles match the target's workspace. Two or three get a
 * button each (issue 983); otherwise one button opens the picker.
 *
 * @param {{
 *   names: string[],
 *   onChooseProfile: (profile?: string) => void,
 * }} props
 */
export default function ProfileChoiceBanner({ names, onChooseProfile }) {
  const buttons = profileButtons(names);
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-fg"
    >
      <span>
        Several Databricks sign-in profiles match this workspace
        {!buttons && names.length > 0 ? ` (${names.join(", ")})` : ""}. Choose the one to use for this target.
      </span>
      {buttons ? (
        names.map((name) => (
          <button key={name} type="button" onClick={() => onChooseProfile(name)} className={BUTTON}>
            Use {name}
          </button>
        ))
      ) : (
        <button type="button" onClick={() => onChooseProfile()} className={BUTTON}>
          Choose profile
        </button>
      )}
    </div>
  );
}
