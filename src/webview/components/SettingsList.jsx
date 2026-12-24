// @ts-check

/**
 * A compute box's or the bundle's settings (issues 417, 903): sections of label and value in Databricks' words,
 * then "Also set", the other fields the bundle sets, each opening the line it is on.
 * @param {{
 *   settings: import("../../bundle/computeSettings").ComputeSettings,
 *   onOpenFile?: ((file: string | undefined, line?: number) => void) | undefined,
 * }} props
 */
export default function SettingsList({ settings, onOpenFile }) {
  const heading = (/** @type {string} */ text) => <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">{text}</div>;
  return (
    <div data-overview-settings className="flex flex-col gap-3">
      {settings.sections.map((section) => (
        <div key={section.title} className="flex flex-col gap-1.5">
          {heading(section.title)}
          <SettingRows rows={section.rows} />
        </div>
      ))}
      {settings.alsoSet.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {heading("Also set")}
          <div className="flex flex-wrap gap-x-2.5 gap-y-1">
            {settings.alsoSet.map((field) => (
              <FieldLink key={field.field} field={field} file={settings.file} onOpenFile={onOpenFile} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A YAML field's name, opening the line it is on when that is known.
 * @param {{
 *   field: import("../../bundle/computeSettings").AlsoSetField,
 *   file?: string | undefined,
 *   onOpenFile?: ((file: string | undefined, line?: number) => void) | undefined,
 * }} props
 */
export function FieldLink({ field, file, onOpenFile }) {
  const text = `${field.field}${field.count !== undefined ? ` (${field.count})` : ""}`;
  return field.line && (field.file ?? file) ? (
    <button
      type="button"
      data-overview-also-set={field.field}
      title={`Open line ${field.line}`}
      onClick={() => onOpenFile?.(field.file ?? file, field.line)}
      className="font-mono text-[11px] text-link hover:text-link-active focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {text}
    </button>
  ) : (
    <span data-overview-also-set={field.field} className="font-mono text-[11px] text-fg-soft">
      {text}
    </span>
  );
}

/**
 * One section's rows: label and value, a `${...}` value in grey, a list one entry per line.
 * @param {{ rows: import("../../bundle/computeSettings").SettingRow[] }} props
 */
export function SettingRows({ rows }) {
  return (
    // A long label (a service principal's ID, an email) takes at most half the width and wraps,
    // so the value always keeps room.
    <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className="contents" data-yaml-path={row.yamlPath}>
          <dt className="min-w-0 text-muted wrap-anywhere">{row.label}</dt>
          <dd className={`min-w-0 wrap-anywhere ${row.expression ? "text-muted" : "text-fg"}`}>
            {row.lines ? (
              row.lines.map((line, lineIndex) => (
                <div key={`${line}-${lineIndex}`} className="break-all font-mono text-[11px]">
                  {line}
                </div>
              ))
            ) : (
              <>
                {row.value}
                {row.raw && <span className="ml-1.5 font-mono text-[10px] text-muted">{row.raw}</span>}
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
