import { useMemo, useState } from "react";
import { Info } from "lucide-react";
import SeverityIcon from "./SeverityIcon";
import { resolveVariableForTarget } from "../../bundle/targetResolution";
import { kindMeta } from "../lib/kindMeta";
import TypeDot from "./TypeDot";
import { runtimeSecretLabel, taskRuntimeSecrets } from "../../bundle/runtimeSecrets";
import { taskPipelineKey } from "../lib/pipelineView";
import { issueAndNoteWords, orderBySeverity, severityMeta, splitNotes } from "../lib/issueSeverity";
import { hasTextSelection } from "../lib/textSelection";
import { buildParameterFlowsForTask, buildParameterLinkageMaps, getPrimaryFileNode, parameterLinkageForName } from "../../bundle/parameterFlows";
import { variableSourceLocation } from "../lib/variableSource";
import { basename, buildTaskAdjacency, collectReachable, formatSourceLocation, getFileStatus, getTaskPath, summarizeTaskIssues } from "../lib/taskIssues";
import { displayResolvedValue, variableResolutionLabel } from "../lib/headerItems";
import { branchGroups, isRejectedDependency, splitOperator } from "../lib/branchGroups";
import { compactTaskName, dependencyOutcomeLabel, dependencyOutcomeTone } from "../lib/dagFlow";
import { UI_COLOR } from "../lib/vscodeTheme";

// ── Detail panel helpers ──────────────────────────────────────

function edgeKindLabel(kind) {
  return (
    {
      contains: "CONTAINS",
      depends_on: "DEPENDS",
      references: "USES",
      uses: "USES",
      lookup: "LOOKUP",
    }[kind] ?? kind.toUpperCase()
  );
}

function TaskPill({ task, outcome, onSelectTask }) {
  const outcomeLabel =
    typeof outcome === "string" && outcome.length > 0
      ? dependencyOutcomeLabel({ data: { outcome } })
      : null;
  const outcomeTone = dependencyOutcomeTone();

  return (
    <button
      type="button"
      onClick={() => onSelectTask?.(task.id)}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-widget px-2 py-0.5 text-[11px] text-link outline-none hover:bg-hover focus:ring-1 focus:ring-accent"
      title={task.displayName}
    >
      <span className="truncate">{compactTaskName(task.displayName)}</span>
      {outcomeLabel && (
        <span
          className="shrink-0 rounded border px-1 text-[9px] font-bold leading-4"
          style={{
            borderColor: outcomeTone.labelBorder,
            backgroundColor: outcomeTone.labelBg,
            color: outcomeTone.labelColor,
          }}
        >
          {outcomeLabel}
        </span>
      )}
    </button>
  );
}

function ConfigRow({ label, value, title, detail, tone = "default", onClick, children }) {
  const [detailOpen, setDetailOpen] = useState(false);
  if (!value && !children) return null;
  const clickable = Boolean(onClick);
  const valueClass =
    tone === "danger"
      ? "text-error"
      : clickable
        ? "text-link underline underline-offset-2 decoration-link/40 group-hover:text-link-active"
        : "text-fg";
  return (
    <div
      className="border-b border-line-soft py-2.5 last:border-0"
    >
      <div
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        onClick={onClick}
        onKeyDown={clickable ? (e) => e.key === "Enter" && onClick() : undefined}
        className={[
          "group flex items-start gap-4",
          clickable
            ? "cursor-pointer rounded-lg px-2 -mx-2 outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-accent"
            : "",
        ].join(" ")}
      >
        <span className="w-24 shrink-0 pt-0.5 text-xs text-muted">
          {label}
        </span>
        {children ? (
          <div className="min-w-0 flex-1">{children}</div>
        ) : (
          <span
            title={title}
            className={[
              "min-w-0 flex-1 [overflow-wrap:anywhere] text-xs leading-relaxed",
              valueClass,
            ].join(" ")}
          >
            {value}
            {clickable && <span className="ml-1 text-[10px] no-underline">↗</span>}
          </span>
        )}
        {detail && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setDetailOpen((o) => !o); }}
            className="shrink-0 rounded p-0.5 text-muted transition hover:bg-hover hover:text-fg-soft"
            title="Show description"
          >
            <Info size={12} />
          </button>
        )}
      </div>
      {detail && detailOpen && (
        <p className="mt-1.5 rounded-lg bg-widget px-3 py-2 text-[11px] leading-relaxed text-fg-soft">
          {detail}
        </p>
      )}
    </div>
  );
}

/** An empty value is written as `""`, so it doesn't read as nothing. */
function shownValue(value) {
  return value === "" ? '""' : value;
}

function parameterLinkageLabel(linkage) {
  if (!linkage) return null;
  // Issue 537: a job parameter with the same name wins over the task's value.
  if (linkage.ignoredByJob) return "JOB PARAM WINS";
  if (linkage.kind === "job_override") return "JOB PARAM LINK";
  if (linkage.kind === "task") return "TASK DEFAULT";
  if (linkage.kind === "job") return "JOB DEFAULT";
  return null;
}

function parameterLinkageDetail(linkage) {
  if (!linkage) return null;
  if (linkage.ignoredByJob) {
    return linkage.jobParameterDefault !== undefined
      ? `A job parameter with the same name wins, so this value isn't used; job default is ${shownValue(linkage.jobParameterDefault)}`
      : "A job parameter with the same name wins, so this value isn't used";
  }
  if (linkage.kind === "job_override") {
    return linkage.jobParameterDefault !== undefined
      ? `Task value references a job parameter; job default is ${shownValue(linkage.jobParameterDefault)}`
      : "Task value references a job parameter";
  }
  if (linkage.kind === "task") return "Inferred from task base_parameters";
  if (linkage.kind === "job") return "Inferred from job parameter default";
  return null;
}

function widgetLinkageLabel(linkage) {
  if (!linkage) return null;
  if (linkage.ignoredByJob) return "SUPPLIED BY JOB";
  if (linkage.kind === "job_override") return "SUPPLIED VIA JOB";
  if (linkage.kind === "task") return "SUPPLIED BY TASK";
  if (linkage.kind === "job") return "SUPPLIED BY JOB";
  return null;
}

function widgetLinkageDetail(name, linkage) {
  if (!linkage) return null;
  if (linkage.ignoredByJob) {
    return `Notebook widget "${name}" gets the job parameter's value; the task's own value isn't used`;
  }
  if (linkage.kind === "job_override") {
    return `Notebook widget "${name}" is supplied by a task parameter that links to a job parameter`;
  }
  if (linkage.kind === "task") {
    return `Notebook widget "${name}" is supplied by this task`;
  }
  if (linkage.kind === "job") {
    return `Notebook widget "${name}" is supplied by the job default`;
  }
  return null;
}

function parameterUsageLabel(fileReferenceType) {
  if (fileReferenceType === "sql") return "USED IN SQL";
  if (fileReferenceType === "notebook" || fileReferenceType === "python_script") {
    return "USED IN NOTEBOOK";
  }
  return "USED IN FILE";
}

function ParameterBadge({ label, tone = "source" }) {
  if (!label) return null;
  const className =
    tone === "usage"
      ? "border-ok/40 bg-ok/10 text-ok"
      : "border-accent/40 bg-accent/10 text-link-active";
  return (
    <span
      className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold tracking-wider ${className}`}
    >
      {label}
    </span>
  );
}

function ParameterRow({
  name,
  value,
  title,
  linkage,
  usageLabel,
  compactLinkage = false,
  onOpenParameterSource,
}) {
  if (!value) return null;
  const linkageLabel = compactLinkage ? null : parameterLinkageLabel(linkage);
  const linkageDetail = compactLinkage ? null : parameterLinkageDetail(linkage);
  const clickable = Boolean(onOpenParameterSource);
  return (
    <div
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={onOpenParameterSource}
      onKeyDown={
        clickable
          ? (event) => event.key === "Enter" && onOpenParameterSource()
          : undefined
      }
      className={[
        "border-b border-line-soft py-3 last:border-0",
        clickable
          ? "cursor-pointer rounded-lg px-2 -mx-2 outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-accent"
          : "",
      ].join(" ")}
    >
      <div className="mb-1.5 flex items-center gap-2 text-xs text-muted">
        <span>{name}</span>
        <ParameterBadge label={linkageLabel} />
        <ParameterBadge label={usageLabel} tone="usage" />
      </div>
      <div
        title={title}
        className="[overflow-wrap:anywhere] text-xs leading-relaxed text-fg"
      >
        {value}
        {clickable && <span className="ml-1 text-[10px] no-underline">↗</span>}
      </div>
      {linkageDetail && (
        <div className="mt-1 text-[11px] leading-relaxed text-muted">
          {linkageDetail}
        </div>
      )}
    </div>
  );
}

function getFileTargetLabel(ref) {
  const labels = {
    notebook: "Notebook",
    sql: "SQL file",
    python_script: "Python file",
    dbt_project: "dbt project",
    directory: "Directory",
    python_wheel: "Wheel",
    jar: "JAR",
  };
  return labels[ref?.referenceType] ?? "File";
}

function getTaskSubtitleLabel(node) {
  const taskType = node.taskData?.taskType;
  if (taskType === "python_wheel") return "Package";
  if (taskType === "spark_jar") return "Main class";
  if (taskType === "pipeline") return "Pipeline";
  if (taskType === "run_job") return "Job";
  if (taskType === "condition") return "Condition";
  if (taskType === "for_each") return "Inputs";
  if (taskType === "dashboard") return "Dashboard";
  if (taskType === "dbt") return "Commands";
  if (taskType === "dbt_cloud") return "dbt Cloud job";
  if (taskType === "spark_submit") return "Parameters";
  if (taskType === "alert") return "Alert";
  if (taskType === "power_bi") return "Connection";
  if (taskType === "ai_runtime") return "Code source";
  if (taskType === "gen_ai_compute") return "Training script";
  if (taskType === "python_operator") return "Main";
  if (taskType === "ai_function") return "Function";
  if (taskType === "unknown") return "Task type";
  return "Target";
}

function getTaskTargetRows(node, primaryFileRef, primaryFileStatus) {
  const rows = [];
  const subtitle = node.subtitle;
  const fileBackedSubtitle =
    primaryFileRef && subtitle && subtitle === primaryFileRef.path;

  if (primaryFileRef) {
    const fileValue = basename(primaryFileRef.path) || primaryFileRef.path;
    const fileStatusSuffix =
      primaryFileStatus?.key && primaryFileStatus.key !== "found"
        ? ` · ${primaryFileStatus.label.toLowerCase()}`
        : "";
    rows.push({
      key: "file-target",
      label: getFileTargetLabel(primaryFileRef),
      value: `${fileValue}${fileStatusSuffix}`,
      title: primaryFileRef.path,
      tone: primaryFileStatus?.key === "missing" ? "danger" : "default",
      resolvedPath:
        primaryFileStatus?.key === "found" ? primaryFileRef.resolvedPath : null,
    });
  }

  if (subtitle && !fileBackedSubtitle) {
    // A condition's subtitle ends with its operator in words, which gets a row of its own.
    const { comparison: value, operator } =
      node.taskData?.taskType === "condition" ? splitOperator(subtitle, node.data?.condition_task?.op) : { comparison: subtitle, operator: undefined };
    rows.push({
      key: "task-target",
      label: getTaskSubtitleLabel(node),
      value,
      title: value,
      tone: "default",
      resolvedPath: null,
    });
    if (operator) {
      rows.push({
        key: "condition-operator",
        label: "Operator",
        value: operator,
        title: operator,
        tone: "default",
        resolvedPath: null,
      });
    }
  }

  return rows;
}

function canOpenLinkageSource(sourceFile, linkage) {
  return Boolean(
    sourceFile &&
      linkage &&
      typeof linkage.sourceLine === "number" &&
      linkage.sourceLine > 0,
  );
}

function RefItem({
  name,
  detail,
  kind,
  edgeKind,
  resolvedPath,
  missing,
  status,
  line,
  badge,
  badgeTitle,
  onBadgeClick,
  onOpenFile,
}) {
  const { color } = kindMeta(kind);
  const clickable = Boolean(resolvedPath && onOpenFile && !missing);
  const dotColor = status?.color ?? (missing ? UI_COLOR.error : color);
  return (
    <div
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? () => onOpenFile(resolvedPath, line) : undefined}
      onKeyDown={
        clickable
          ? (e) => e.key === "Enter" && onOpenFile(resolvedPath, line)
          : undefined
      }
      className={[
        "flex items-center justify-between border-b border-line-soft px-3 py-2 last:border-0",
        clickable ? "cursor-pointer hover:bg-hover" : "",
      ].join(" ")}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* A type's icon (issue 546); a missing or flagged row keeps a dot in its problem colour. */}
        {!missing && !status ? (
          <TypeDot kind={kind} />
        ) : (
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: dotColor }}
          />
        )}
        <span className="min-w-0">
          <span
            title={
              missing
                ? `File not found: ${resolvedPath ?? detail ?? name}`
                : detail
            }
            className={[
              "block truncate text-xs",
              missing
                ? "text-error"
                : clickable
                  ? "text-link underline underline-offset-2 decoration-link/40"
                  : "text-fg",
            ].join(" ")}
          >
            {name}
            {missing && <span className="ml-1 text-[10px]">⚠</span>}
            {clickable && (
              <span className="ml-1 text-[10px] no-underline">↗</span>
            )}
            {badge && (
              <button
                type="button"
                title={badgeTitle}
                onClick={
                  onBadgeClick
                    ? (event) => {
                        event.stopPropagation();
                        onBadgeClick();
                      }
                    : undefined
                }
                className={[
                  "ml-1.5 rounded border border-accent/40 bg-accent/10 px-1 py-0.5 text-[9px] font-semibold tracking-wider text-link-active",
                  onBadgeClick
                    ? "cursor-pointer hover:border-accent/70 hover:bg-accent/20"
                    : "",
                ].join(" ")}
              >
                {badge}
              </button>
            )}
          </span>
          {detail && detail !== name && (
            <span className="mt-0.5 block truncate text-[11px] text-muted">
              {detail}
            </span>
          )}
        </span>
      </div>
      <span
        title={line ? undefined : status?.title}
        className="ml-3 shrink-0 text-[10px] font-semibold tracking-widest text-muted"
      >
        {line ? `L${line}` : (status?.label ?? edgeKind)}
      </span>
    </div>
  );
}

function RefSection({ title, items, onOpenFile }) {
  if (!items?.length) return null;
  return (
    <section>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        {title} · {items.length}
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        {items.map((item, i) => (
          <RefItem key={i} {...item} onOpenFile={onOpenFile} />
        ))}
      </div>
    </section>
  );
}

const ISSUE_SUMMARY_LIMIT = 4;

function IssueSummarySection({ items, onOpenFile, title = "Issue Summary", noun = "issues" }) {
  const itemsKey = items?.map((item) => item.id).join("|") ?? "";
  const [expandedKey, setExpandedKey] = useState(null);
  const expanded = expandedKey === itemsKey;

  if (!items?.length) return null;
  const ordered = orderBySeverity(items);
  const visibleItems = expanded ? ordered : ordered.slice(0, ISSUE_SUMMARY_LIMIT);
  const hiddenCount = ordered.length - ISSUE_SUMMARY_LIMIT;
  return (
    <section>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        {title} · {items.length}
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        {visibleItems.map((item) => {
          const clickable = Boolean(item.file && onOpenFile);
          const severity = severityMeta(item.severity);
          return (
            <div
              key={item.id}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              onClick={
                clickable
                  ? () => {
                      if (hasTextSelection()) return;
                      onOpenFile(item.file, item.line, item.column);
                    }
                  : undefined
              }
              onKeyDown={
                clickable
                  ? (event) =>
                      event.key === "Enter" &&
                      onOpenFile(item.file, item.line, item.column)
                  : undefined
              }
              className={[
                "flex items-start gap-2 border-b border-line px-3 py-2.5 last:border-0",
                clickable
                  ? "cursor-pointer outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-accent"
                  : "",
              ].join(" ")}
            >
              <SeverityIcon
                severity={item.severity}
                className={`mt-0.5 shrink-0 ${severity.colorClass}`}
              />
              <div className="min-w-0 flex-1">
                <div className={`text-[10px] font-semibold uppercase tracking-[0.12em] ${severity.colorClass}`}>
                  {severity.label}
                </div>
                <div className="mt-0.5 break-words text-xs font-medium text-fg">
                  {item.title}
                </div>
                {item.detail && (
                  <div className="mt-0.5 break-words text-[11px] text-fg-soft">
                    {item.detail}
                  </div>
                )}
                {item.fixHint && (
                  <div className="mt-1 whitespace-pre-line text-[11px] leading-snug text-fg-soft">
                    {item.fixHint}
                  </div>
                )}
              </div>
              {item.location && (
                <span
                  title={item.location}
                  className="ml-2 max-w-28 shrink-0 truncate text-[10px] font-semibold text-fg-soft"
                >
                  {/* Every row is usually in the same file, so the line is what tells them apart. */}
                  {item.line ? `Ln ${item.line}` : item.location}
                  {clickable && <span className="ml-1">↗</span>}
                </span>
              )}
            </div>
          );
        })}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setExpandedKey(expanded ? null : itemsKey)}
            className="w-full px-3 py-2 text-left text-[11px] font-medium text-link outline-none hover:bg-hover hover:text-link-active focus:bg-hover focus:ring-1 focus:ring-accent"
          >
            {expanded ? "Show fewer" : `Show all ${items.length} ${noun}`}
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * What the inspector couldn't check on this task (issue 979). Apart from the Issue Summary and
 * grey, with no severity: it is about the inspector, not a fault in the task. Each row names
 * what wasn't checked, so a task that was read never looks skipped as a whole.
 */
function NotCheckedSection({ items, onOpenFile }) {
  if (!items?.length) return null;
  return (
    <section data-not-checked>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        Not Checked · {items.length}
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        {items.map((item) => {
          const clickable = Boolean(item.file && onOpenFile);
          const open = () => onOpenFile(item.file, item.line, item.column);
          return (
            <div
              key={item.id}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              onClick={clickable ? () => !hasTextSelection() && open() : undefined}
              onKeyDown={clickable ? (event) => event.key === "Enter" && open() : undefined}
              className={[
                "flex items-start gap-2 border-b border-line px-3 py-2.5 last:border-0",
                clickable
                  ? "cursor-pointer outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-accent"
                  : "",
              ].join(" ")}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                  {item.subject}
                </div>
                <div className="mt-0.5 break-words text-xs font-medium text-fg">{item.title}</div>
                {item.fixHint && (
                  <div className="mt-1 whitespace-pre-line text-[11px] leading-snug text-fg-soft">
                    {item.fixHint}
                  </div>
                )}
                {item.step && (
                  <div className="mt-1 text-[11px] font-medium text-fg-soft" data-not-checked-step>
                    {item.step}
                  </div>
                )}
              </div>
              {item.location && (
                <span
                  title={item.location}
                  className="ml-2 max-w-28 shrink-0 truncate text-[10px] font-semibold text-fg-soft"
                >
                  {item.line ? `Ln ${item.line}` : item.location}
                  {clickable && <span className="ml-1">↗</span>}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function parameterFlowSegmentDisplay(segment) {
  if (segment.label === "JOB") return "Job default";
  if (segment.label === "TASK") return "Task value";
  if (segment.label === "NOTEBOOK") return "Notebook widget";
  if (segment.label === "SQL") return "SQL parameter";
  return "File usage";
}

function ParameterFlowSection({ flows, onOpenFile }) {
  const flowKey = flows?.map((flow) => flow.id).join("|") ?? "";
  const defaultExpanded = (flows?.length ?? 0) <= 3;
  const [expandedState, setExpandedState] = useState({
    flowKey,
    expanded: defaultExpanded,
  });
  const expanded =
    expandedState.flowKey === flowKey
      ? expandedState.expanded
      : defaultExpanded;

  if (!flows?.length) return null;
  const importantFlows = flows.filter((flow) =>
    flow.segments.some((segment) => segment.label === "TASK"),
  );
  const visibleFlows = expanded
    ? flows
    : importantFlows.length > 0
      ? importantFlows.slice(0, 3)
      : [];
  const hiddenCount = flows.length - visibleFlows.length;
  const canToggle = flows.length > visibleFlows.length || expanded;

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
          Parameter Links · {flows.length}
        </div>
        {canToggle && (
          <button
            type="button"
            onClick={() =>
              setExpandedState({
                flowKey,
                expanded: !expanded,
              })
            }
            className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-link outline-none hover:bg-hover focus:ring-1 focus:ring-accent"
          >
            {expanded ? "Hide" : "Show"}
          </button>
        )}
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        {!expanded && visibleFlows.length === 0 && (
          <div className="px-3 py-2.5 text-[11px] leading-relaxed text-muted">
            {flows.length} detected link{flows.length === 1 ? "" : "s"} between
            bundle parameters and notebook or SQL inputs.
          </div>
        )}
        {visibleFlows.map((flow) => (
          <div key={flow.id} className="border-b border-line-soft px-3 py-2.5 last:border-0">
            <div className="mb-1.5 truncate text-xs font-medium text-fg-soft">
              {flow.name}
            </div>
            <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
              {flow.segments.map((segment, index) => {
                const clickable = Boolean(segment.file && onOpenFile);
                return (
                  <span
                    key={`${flow.id}:${segment.label}:${index}`}
                    className="inline-flex items-center gap-1"
                  >
                    {index > 0 && (
                      <span className="text-muted">-&gt;</span>
                    )}
                    <button
                      type="button"
                      disabled={!clickable}
                      onClick={
                        clickable
                          ? () =>
                              onOpenFile(
                                segment.file,
                                segment.line,
                                segment.column,
                              )
                          : undefined
                      }
                      title={
                        segment.file
                          ? formatSourceLocation(segment.file, segment.line)
                          : undefined
                      }
                      className={[
                        "rounded-sm text-[11px] outline-none",
                        clickable
                          ? "text-link underline decoration-link/40 underline-offset-2 hover:text-link-active focus:ring-1 focus:ring-accent"
                          : "text-muted",
                      ].join(" ")}
                    >
                      {parameterFlowSegmentDisplay(segment)}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
        ))}
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() =>
              setExpandedState({
                flowKey,
                expanded: true,
              })
            }
            className="w-full px-3 py-2 text-left text-[11px] text-muted outline-none hover:bg-hover hover:text-fg-soft focus:ring-1 focus:ring-accent"
          >
            Show {hiddenCount} more link{hiddenCount === 1 ? "" : "s"}
          </button>
        )}
      </div>
    </section>
  );
}

function ComputeSection({ items }) {
  if (!items?.length) return null;
  return (
    <section>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        Compute
      </div>
      <div className="rounded-xl border border-line px-3">
        {items.map((item, i) => (
          <div
            key={i}
            className="flex items-baseline gap-3 border-b border-line-soft py-2 last:border-0"
          >
            <span className="w-20 shrink-0 text-xs text-muted">
              Runs on
            </span>
            <span className="min-w-0 text-xs text-fg">
              <span title={item.expression} className="block break-all">
                {item.name}
              </span>
              {item.expression && item.expression !== item.name && (
                <span className="mt-0.5 block break-all text-[11px] text-muted">
                  {item.expression}
                </span>
              )}
              {item.details?.length > 0 && (
                <div className="mt-2 grid gap-1.5">
                  {item.details.map((detail) => (
                    <div
                      key={`${detail.label}:${detail.value}`}
                      className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2 text-[11px]"
                    >
                      <span className="text-muted">{detail.label}</span>
                      <span
                        title={detail.expression}
                        className="[overflow-wrap:anywhere] text-fg-soft"
                      >
                        {detail.value}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function VariablesSection({ items, onOpenFile, targetName }) {
  if (!items?.length) return null;
  return (
    <section>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        Variables · {items.length}
      </div>
      <div className="overflow-hidden rounded-xl border border-line">
        {items.map((item, i) => {
          const color = item.unresolved
            ? UI_COLOR.error
            : kindMeta("variable").color;
          const { location } = item;
          const clickable = Boolean(location && onOpenFile);
          const open = () => onOpenFile(location.file, location.line, location.column);
          return (
            <div
              key={i}
              role={clickable ? "button" : undefined}
              tabIndex={clickable ? 0 : undefined}
              title={
                !clickable
                  ? undefined
                  : item.source === "outside_files"
                    ? `Open where ${item.name} is defined. In this target its value is set outside the bundle files, by a BUNDLE_VAR_${item.name} environment variable or .databricks/bundle/${targetName}/variable-overrides.json.`
                    : `Open where ${item.name} is set`
              }
              onClick={
                clickable
                  ? () => {
                      if (hasTextSelection()) return;
                      open();
                    }
                  : undefined
              }
              onKeyDown={
                clickable ? (event) => event.key === "Enter" && open() : undefined
              }
              className={[
                "border-b border-line-soft px-3 py-2 last:border-0",
                clickable
                  ? "cursor-pointer outline-none hover:bg-hover focus:bg-hover focus:ring-1 focus:ring-accent"
                  : "",
              ].join(" ")}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  <span
                    className={[
                      "truncate text-xs font-medium",
                      item.unresolved ? "text-error" : "text-fg",
                    ].join(" ")}
                  >
                    {item.name}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] font-semibold tracking-widest text-muted">
                  {variableResolutionLabel(item)}
                  {clickable && <span className="ml-1">↗</span>}
                </span>
              </div>
              {item.value && (
                <p
                  title={item.expression}
                  className="mt-0.5 truncate pl-4 text-[11px] text-muted"
                >
                  {item.value}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function TaskImpactSection({
  upstreamCount,
  downstreamCount,
  dependents,
  comparison,
  onSelectTask,
}) {
  return (
    <section>
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
        Impact
      </div>
      <div className="grid grid-cols-2 overflow-hidden rounded-xl border border-line">
        <div className="border-r border-line-soft px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-muted">
            Upstream
          </div>
          <div className="mt-1 text-lg font-semibold text-fg">
            {upstreamCount}
          </div>
        </div>
        <div className="px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-[0.16em] text-muted">
            Downstream
          </div>
          <div className="mt-1 text-lg font-semibold text-fg">
            {downstreamCount}
          </div>
        </div>
      </div>
      {dependents.length > 0 && (
        <div className="mt-2 space-y-2">
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
              Direct Dependents
            </div>
            {comparison === null ? (
              <div className="flex flex-wrap gap-1.5">
                {dependents.map((item) => (
                  <TaskPill key={item.edge.id} task={item.task} outcome={item.outcome} onSelectTask={onSelectTask} />
                ))}
              </div>
            ) : (
              <div className="space-y-2 rounded-xl border border-line px-3 py-2.5">
                {comparison && <div className="text-xs text-fg [overflow-wrap:anywhere]">{comparison}</div>}
                {branchGroups(dependents).map((group) => (
                  <div
                    key={group.title}
                    data-branch-group={group.title}
                    className={`border-l-2 pl-2.5 ${group.broken ? "border-dashed border-error" : "border-line"}`}
                  >
                    <div className={`mb-1 text-[11px] font-semibold ${group.broken ? "text-error" : "text-fg"}`}>
                      {group.title}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {group.items.map((item) => (
                        <TaskPill
                          key={item.edge.id}
                          task={item.task}
                          // The heading says True, False or none; another value is shown as written.
                          outcome={group.title.endsWith("outcome") ? item.outcome : undefined}
                          onSelectTask={onSelectTask}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function Breadcrumb({ items }) {
  if (!items.length) return null;
  return (
    <div className="mt-2 flex min-w-0 items-center gap-1 text-[11px] text-muted">
      {items.map((item, index) => (
        <span
          key={`${item}-${index}`}
          className="flex min-w-0 items-center gap-1"
        >
          {index > 0 && <span className="shrink-0 text-muted">/</span>}
          <span className="max-w-32 truncate" title={item}>
            {item}
          </span>
        </span>
      ))}
    </div>
  );
}

/** Chip colours per severity, for the task's most serious issue. */
const ISSUE_CHIP_CLASS = {
  error: "border-error/40 bg-error/10 text-error",
  warning: "border-warning/40 bg-warning/10 text-warning",
  info: "border-info/40 bg-info/10 text-info",
};
const PLAIN_CHIP_CLASS = "border-line bg-widget text-fg-soft";

function TaskStatusChips({ node, issueItems, computeItems, fileItems, showsIssues }) {
  // Counts the same lists as the Issue Summary and Notes, so they never disagree. A note is
  // not an issue (issue 1008): it has its own chip, in the note colour.
  const { issues, notes } = splitNotes(issueItems);
  const worst = orderBySeverity(issues)[0]?.severity;
  const chips = [
    node.taskTypeLabel && { label: node.taskTypeLabel, className: PLAIN_CHIP_CLASS },
    issues.length > 0 && {
      label: issueAndNoteWords(issues.length, 0),
      className: ISSUE_CHIP_CLASS[worst] ?? ISSUE_CHIP_CLASS.warning,
    },
    notes.length > 0 && { label: issueAndNoteWords(0, notes.length), className: ISSUE_CHIP_CLASS.info },
    showsIssues && issueItems.length === 0 && { label: "No issues", className: PLAIN_CHIP_CLASS },
    computeItems[0]?.name && { label: computeItems[0].name, className: PLAIN_CHIP_CLASS },
    fileItems.length > 0 && {
      label: `${fileItems.length} file${fileItems.length === 1 ? "" : "s"}`,
      className: PLAIN_CHIP_CLASS,
    },
  ].filter(Boolean);

  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <span
          key={chip.label}
          className={`rounded-md border px-2 py-0.5 text-[11px] ${chip.className}`}
        >
          {chip.label}
        </span>
      ))}
    </div>
  );
}

function taskArtifactLabels(taskType) {
  if (taskType === "notebook") {
    return {
      secrets: "Notebook Secret Scopes",
      widgets: "Notebook Parameters",
    };
  }
  if (taskType === "sql") {
    return {
      secrets: "SQL Secret Scopes",
      widgets: "SQL Parameters",
    };
  }
  return {
    secrets: "Detected Secret Scopes",
    widgets: "Detected Parameters",
  };
}

/**
 * The panel beside the job graph: everything the bundle says about the selected task.
 * This file isn't type-checked yet (issue 697); the type here is what callers are checked against.
 *
 * @param {{
 *   nodeId: string,
 *   graph: import("../../bundle/graph/bundleGraph").BundleGraph,
 *   parsedBundle: import("../../bundle/graph/bundleGraph").ParsedBundleConfig,
 *   targetName: string | null,
 *   inspectorIssues: import("../../bundle/issues").InspectorIssue[],
 *   notChecked?: ReturnType<typeof import("../lib/notCheckedItems").taskNotChecked>,
 *   onSelectTask: (taskId: string) => void,
 *   pipelineKeys?: string[],
 *   onSelectPipeline?: ((key: string) => void) | undefined,
 *   onClose: () => void,
 *   onOpenFile: (file: string, line?: number | null, column?: number | null) => void,
 *   changes?: import("react").ReactNode,
 * }} props
 */
export default function TaskDetails({
  nodeId,
  graph,
  parsedBundle,
  targetName,
  inspectorIssues,
  notChecked = [],
  onSelectTask,
  pipelineKeys = [],
  onSelectPipeline,
  onClose,
  onOpenFile,
  // What changed in the task, on the Bundle Changes tab (issue 1145), which shows no issues.
  changes,
}) {
  const nodeById = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n])),
    [graph],
  );

  const node = nodeById.get(nodeId);
  if (!node || node.nodeType !== "task") return null;

  const parentJob = nodeById.get(node.parentId);
  const issueSummaryItems = summarizeTaskIssues(
    node,
    parsedBundle,
    targetName,
    inspectorIssues,
  );
  const breadcrumbItems = getTaskPath(node, parentJob);
  const sourceFile = node.taskData?.sourceFile;
  const artifactLabels = taskArtifactLabels(node.taskData?.taskType);

  // Tasks this task depends on (prereqs shown in the config row)
  const dependencyItems = graph.edges
    .filter((e) => e.kind === "depends_on" && e.target === nodeId)
    .map((edge) => ({
      edge,
      task: nodeById.get(edge.source),
      outcome: edge.data?.outcome,
    }))
    .filter((item) => item.task?.nodeType === "task");
  const dependentItems = graph.edges
    .filter((e) => e.kind === "depends_on" && e.source === nodeId)
    .map((edge) => ({
      edge,
      task: nodeById.get(edge.target),
      outcome: edge.data?.outcome,
      broken: isRejectedDependency(inspectorIssues, edge),
    }))
    .filter((item) => item.task?.nodeType === "task");
  const currentJobTaskIds = new Set(
    graph.nodes
      .filter(
        (item) => item.nodeType === "task" && item.parentId === node.parentId,
      )
      .map((item) => item.id),
  );
  const taskAdjacency = buildTaskAdjacency(graph.edges, currentJobTaskIds);
  const upstreamImpactCount = collectReachable(
    nodeId,
    taskAdjacency.upstream,
  ).size;
  const downstreamImpactCount = collectReachable(
    nodeId,
    taskAdjacency.downstream,
  ).size;

  // Primary run file (first "references" edge to a file node)
  const primaryFileNode = getPrimaryFileNode(graph, nodeById, nodeId);
  const primaryFileRef = (node.taskData?.fileReferences ?? [])[0];
  const primaryFileStatus = primaryFileRef
    ? getFileStatus(primaryFileRef)
    : undefined;
  // A pipeline task of this bundle's own pipeline can open the pipeline view.
  const runsPipelineKey = (() => {
    const key = taskPipelineKey(node.data);
    return key && pipelineKeys.includes(key) ? key : undefined;
  })();
  const linkedPipelineKey = onSelectPipeline ? runsPipelineKey : undefined;
  // A loop's own row shows its inputs, so the pipeline it runs gets a row of its own.
  const loopPipelineKey = node.data?.pipeline_task ? undefined : linkedPipelineKey;
  const targetPipelineKey = loopPipelineKey ? undefined : linkedPipelineKey;
  const targetRows = getTaskTargetRows(node, primaryFileRef, primaryFileStatus)
    .map((row) => ({
      ...row,
      value: displayResolvedValue(row.value, parsedBundle, targetName),
      title:
        row.title && row.title !== row.value && row.value?.includes?.("${")
          ? `${row.value} → ${displayResolvedValue(row.value, parsedBundle, targetName)}`
          : row.title,
    }));
  const { taskParams, jobParams } = buildParameterLinkageMaps(node);

  // Compute nodes (cluster / warehouse)
  const computeItems = graph.edges
    .filter((e) => e.source === nodeId && e.kind === "uses")
    .map((e) => nodeById.get(e.target))
    .filter(
      (n) => n && (n.nodeType === "cluster" || n.nodeType === "warehouse"),
    )
    .map((n) => ({
      name: displayResolvedValue(
        n.data?.expression ?? n.displayName,
        parsedBundle,
        targetName,
      ),
      expression: n.data?.expression,
      details: Array.isArray(n.data?.details)
        ? n.data.details.map((detail) => ({
            ...detail,
            value: displayResolvedValue(
              detail.expression ?? detail.value,
              parsedBundle,
              targetName,
            ),
          }))
        : [],
      kind: n.kind,
      serverless: Boolean(n.data?.serverless),
    }));

  const fileItems = (node.taskData?.fileReferences ?? []).map((ref) => {
    const status = getFileStatus(ref);
    const resolvedPath =
      status.key === "found" || status.key === "missing"
        ? ref.resolvedPath
        : undefined;
    return {
      name: basename(ref.path) || ref.path,
      detail: ref.source ? `${ref.source} · ${ref.path}` : ref.path,
      kind: "file",
      edgeKind: ref.referenceType,
      resolvedPath,
      missing: status.key === "missing",
      status,
    };
  });

  const variableItems = [
    ...new Map(
      (node.taskData?.variableReferences ?? []).map((ref) => {
        const resolution = resolveVariableForTarget(
          parsedBundle,
          ref.variableName,
          targetName,
        );
        return [
          ref.variableName,
          {
            name: ref.variableName,
            expression: ref.expression,
            value: resolution.value,
            source: resolution.source,
            unresolved: resolution.status === "unresolved",
            // The line the badge names: a target's override only when the CLI used it.
            location: variableSourceLocation(
              graph.variableSources,
              ref.variableName,
              resolution.source === "target_override" ? targetName : null,
            ),
          },
        ];
      }),
    ).values(),
  ];

  // Secrets discovered in the task's referenced file — clickable, jumps to detected line
  const fileSecretItems = primaryFileNode
    ? graph.edges
        .filter(
          (e) => e.source === primaryFileNode.id && e.kind === "references",
        )
        .map((e) => {
          const n = nodeById.get(e.target);
          if (!n || n.nodeType !== "secret_scope") return null;
          return {
            name: n.displayName,
            kind: "secret_scope",
            // The file that reads it, which may be a %run notebook (issue 605).
            resolvedPath: e.data?.file ?? primaryFileNode.data?.resolvedPath ?? null,
            line: e.data?.line ?? null,
          };
        })
        .filter(Boolean)
        // One row per scope: the task's own read, linked first, else the first %run notebook's.
        .filter((item, index, all) => all.findIndex((other) => other.name === item.name) === index)
    : [];
  // Secrets in the task's cluster config ({{secrets/scope/key}}): jumps to the YAML line
  const configSecretItems = graph.edges
    .filter((e) => e.source === nodeId && e.kind === "references")
    .map((e) => {
      const n = nodeById.get(e.target);
      if (!n || n.nodeType !== "secret_scope") return null;
      return {
        name: n.displayName,
        kind: "secret_scope",
        resolvedPath: e.data?.file ?? null,
        line: e.data?.line ?? null,
      };
    })
    .filter(Boolean);
  // Secrets the code reads without naming the scope (issue 535): the scope a parameter gives by
  // default, or a row saying it is set at run time, so the task never looks like it reads none.
  const runtimeSecretItems = taskRuntimeSecrets(graph, nodeId, (value) =>
    displayResolvedValue(value, parsedBundle, targetName),
  ).map((read) => ({
    name: read.scope ?? runtimeSecretLabel(read),
    kind: "secret_scope",
    detail: read.scope
      ? `By default, from the ${read.parameter} parameter. A run can pass another value.`
      : read.parameter
        ? `Set when the job runs, from the ${read.parameter} parameter`
        : "Set when the job runs: the code doesn't name the scope",
    resolvedPath: read.file ?? null,
    line: read.line,
  }));
  const secretItems = [...fileSecretItems, ...configSecretItems, ...runtimeSecretItems];

  // Parameters/widgets discovered in the task's referenced file — clickable, jumps to detected line
  const widgetItems = primaryFileNode
    ? graph.edges
        .filter((e) => e.source === primaryFileNode.id && e.kind === "uses")
        .map((e) => {
          const n = nodeById.get(e.target);
          if (!n || n.nodeType !== "widget") return null;
          const linkage = parameterLinkageForName(
            n.displayName,
            taskParams,
            jobParams,
          );
          const linkageLabel = widgetLinkageLabel(linkage);
          const linkageDetail = widgetLinkageDetail(n.displayName, linkage);
          const canOpenBundleSource = canOpenLinkageSource(sourceFile, linkage);
          return {
            name: n.displayName,
            kind: "widget",
            detail: linkageDetail ?? undefined,
            badge: linkageLabel,
            badgeTitle: canOpenBundleSource
              ? "Open matching bundle parameter"
              : undefined,
            onBadgeClick:
              canOpenBundleSource && onOpenFile
                ? () =>
                    onOpenFile(
                      linkage.sourceFile ?? sourceFile,
                      linkage.sourceLine,
                      linkage.sourceColumn,
                    )
                : undefined,
            resolvedPath: primaryFileNode.data?.resolvedPath ?? null,
            line: e.data?.line ?? null,
          };
        })
        .filter(Boolean)
    : [];
  const detectedWidgetNames = new Set(widgetItems.map((item) => item.name));
  const detectedParameterUsageLabel =
    detectedWidgetNames.size > 0 && primaryFileRef
      ? parameterUsageLabel(primaryFileRef.referenceType)
      : null;
  const parameterFlows = buildParameterFlowsForTask(graph, nodeById, node);

  // REFERENCES: only explicit references (no depends_on, no compute, no variables)
  const references = graph.edges
    .filter(
      (e) =>
        e.source === nodeId && e.kind !== "depends_on" && e.kind !== "uses",
    )
    .map((e) => {
      const tgt = nodeById.get(e.target);
      if (!tgt) return null;
      const isFile = tgt.nodeType === "file";
      if (isFile) return null;
      const resolvedPath = isFile ? (tgt.data?.resolvedPath ?? null) : null;
      const exists = isFile ? Boolean(tgt.data?.exists ?? true) : true;
      return {
        name: tgt.displayName,
        kind: tgt.kind,
        edgeKind: edgeKindLabel(e.kind),
        resolvedPath: exists && resolvedPath ? resolvedPath : null,
        missing: isFile && resolvedPath !== null && !exists,
      };
    })
    .filter(Boolean);

  return (
    <aside
      className="flex w-[400px] shrink-0 flex-col overflow-hidden border-l border-line"
      style={{ backgroundColor: UI_COLOR.panel }}
    >
      {/* Header */}
      <div className="flex items-start justify-between border-b border-line px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
            Task
          </div>
          <div className="truncate text-[17px] font-semibold leading-tight text-fg">
            {node.displayName}
          </div>
          <Breadcrumb items={breadcrumbItems} />
          <TaskStatusChips
            node={node}
            issueItems={issueSummaryItems}
            computeItems={computeItems}
            fileItems={fileItems}
            showsIssues={changes === undefined}
          />
        </div>
        <button
          onClick={onClose}
          className="mt-0.5 flex h-7 w-7 items-center justify-center rounded-full text-xs text-muted transition hover:bg-hover hover:text-fg-soft"
        >
          ✕
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-5 overflow-auto p-5">
        {changes}
        {/* Errors and warnings, then notes under their own heading: a note is not an issue (issue 1008). */}
        <IssueSummarySection items={splitNotes(issueSummaryItems).issues} onOpenFile={onOpenFile} />
        <IssueSummarySection
          items={splitNotes(issueSummaryItems).notes}
          onOpenFile={onOpenFile}
          title="Notes"
          noun="notes"
        />
        <NotCheckedSection items={notChecked} onOpenFile={onOpenFile} />

        {/* Task Configuration */}
        <section>
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
            Task Configuration
          </div>
          <div className="rounded-xl border border-line px-3">
            <ConfigRow
              label="Parent job"
              value={displayResolvedValue(
                parentJob?.displayName,
                parsedBundle,
                targetName,
              )}
              title={parentJob?.displayName}
            />
            <ConfigRow label="Kind" value={node.taskTypeLabel} />
            <ConfigRow
              label="Source"
              value={sourceFile ? basename(sourceFile) : undefined}
              title={sourceFile}
              onClick={
                sourceFile && onOpenFile
                  ? () =>
                      onOpenFile(
                        sourceFile,
                        node.taskData?.sourceLine,
                        node.taskData?.sourceColumn,
                      )
                  : undefined
              }
            />
            {targetRows.map((row) => (
              <ConfigRow
                key={row.key}
                label={row.label}
                // The pipeline's key, not its `${resources.pipelines.<key>.id}` reference.
                value={row.key === "task-target" && targetPipelineKey ? targetPipelineKey : row.value}
                title={
                  row.key === "task-target" && targetPipelineKey
                    ? `${row.title}. Click to show the pipeline.`
                    : row.title
                }
                tone={row.tone}
                onClick={
                  row.key === "task-target" && targetPipelineKey
                    ? () => onSelectPipeline(targetPipelineKey)
                    : row.resolvedPath && onOpenFile
                      ? () => onOpenFile(row.resolvedPath)
                      : undefined
                }
              />
            ))}
            {loopPipelineKey && (
              <ConfigRow
                label="Pipeline"
                value={loopPipelineKey}
                title="Run inside the loop. Click to show the pipeline."
                onClick={() => onSelectPipeline(loopPipelineKey)}
              />
            )}
            {dependencyItems.length > 0 && (
              <ConfigRow label="Depends on">
                <div className="flex flex-wrap gap-1.5">
                  {dependencyItems.map((dependency) => (
                    <TaskPill
                      key={dependency.task.id}
                      task={dependency.task}
                      outcome={dependency.outcome}
                      onSelectTask={onSelectTask}
                    />
                  ))}
                </div>
              </ConfigRow>
            )}
          </div>
        </section>

        <RefSection
          title="File References"
          items={fileItems}
          onOpenFile={onOpenFile}
        />

        <TaskImpactSection
          upstreamCount={upstreamImpactCount}
          downstreamCount={downstreamImpactCount}
          dependents={dependentItems}
          // Set for an If/else task only, which lists its dependents by branch.
          comparison={
            node.taskData?.taskType === "condition"
              ? (targetRows.find((row) => row.key === "task-target")?.value ?? "")
              : null
          }
          onSelectTask={onSelectTask}
        />

        <ParameterFlowSection
          flows={parameterFlows}
          onOpenFile={onOpenFile}
        />

        {/* Parameters */}
        {node.parameters?.length ? (
          <section>
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted">
              Parameters
            </div>
            <div className="rounded-xl border border-line px-3">
              {node.parameters.map((p, i) => (
                (() => {
                  const linkage = parameterLinkageForName(
                    p.name,
                    taskParams,
                    jobParams,
                  );
                  const displayValue = displayResolvedValue(
                    p.expression ?? p.value,
                    parsedBundle,
                    targetName,
                  );
                  const value =
                    linkage?.kind === "job_override" &&
                    linkage.effectiveValue !== undefined
                      ? `${displayValue} -> ${shownValue(linkage.effectiveValue)}`
                      : displayValue;
                  const titleParts = [
                    p.expression ? `${p.expression} -> ${p.value}` : p.value,
                    parameterLinkageDetail(linkage),
                  ].filter(Boolean);
                  const canOpenParameterSource = canOpenLinkageSource(
                    sourceFile,
                    linkage,
                  );
                  return (
                    <ParameterRow
                      key={i}
                      name={p.name}
                      value={value}
                      title={titleParts.join(" | ")}
                      linkage={linkage}
                      usageLabel={
                        detectedWidgetNames.has(p.name)
                          ? detectedParameterUsageLabel
                          : null
                      }
                      compactLinkage={
                        parameterFlows.length > 0 &&
                        detectedWidgetNames.has(p.name)
                      }
                      onOpenParameterSource={
                        canOpenParameterSource && onOpenFile
                          ? () =>
                              onOpenFile(
                                linkage.sourceFile ?? sourceFile,
                                linkage.sourceLine,
                                linkage.sourceColumn,
                              )
                          : undefined
                      }
                    />
                  );
                })()
              ))}
            </div>
          </section>
        ) : null}

        <ComputeSection items={computeItems} />
        <VariablesSection items={variableItems} onOpenFile={onOpenFile} targetName={targetName} />
        <RefSection
          title={artifactLabels.secrets}
          items={secretItems}
          onOpenFile={onOpenFile}
        />
        <RefSection
          title={artifactLabels.widgets}
          items={widgetItems}
          onOpenFile={onOpenFile}
        />
        <RefSection
          title="References"
          items={references}
          onOpenFile={onOpenFile}
        />
      </div>
    </aside>
  );
}
