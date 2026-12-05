/** The numbers of a speed measurement (#823), and how two measurements differ. */

export interface Sample {
  /** `databricks bundle validate`, which is not the inspector's own time. */
  firstCliMs: number;
  /** The inspector's own work after the CLI answered. */
  firstInspectorMs: number;
  repeatCliMs: number;
  repeatInspectorMs: number;
  /** Peak memory of the inspector's process; the CLI runs in its own. */
  peakMemoryMb: number;
}

export interface Measurement {
  /** What was measured: two measurements compare only when this is the same. */
  bundle: string;
  cliVersion: string;
  machine: string;
  runs: number;
  tasks: number;
  findings: number;
  median: Sample;
}

const LABELS: Record<keyof Sample, [string, string]> = {
  firstCliMs: ["First check: Databricks CLI", "ms"],
  firstInspectorMs: ["First check: inspector", "ms"],
  repeatCliMs: ["Repeat check: Databricks CLI", "ms"],
  repeatInspectorMs: ["Repeat check: inspector", "ms"],
  peakMemoryMb: ["Peak memory: inspector", "MB"],
};

export function median(samples: Sample[]): Sample {
  const of = (key: keyof Sample) => {
    const sorted = samples.map((sample) => sample[key]).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return Math.round(sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2);
  };
  return Object.fromEntries((Object.keys(LABELS) as Array<keyof Sample>).map((key) => [key, of(key)])) as unknown as Sample;
}

export function report(now: Measurement, before?: Measurement): string {
  const lines = [`${now.bundle}: ${now.tasks} tasks, ${now.findings} findings, median of ${now.runs} runs. CLI ${now.cliVersion}, ${now.machine}.`];
  if (before) {
    if (before.bundle !== now.bundle) throw new Error(`Can't compare: measured "${before.bundle}" before and "${now.bundle}" now.`);
    for (const key of ["cliVersion", "machine", "findings"] as const) {
      if (before[key] !== now[key]) lines.push(`Note: ${key} differs: ${before[key]} before, ${now[key]} now.`);
    }
  }
  for (const [key, [label, unit]] of Object.entries(LABELS) as Array<[keyof Sample, [string, string]]>) {
    const value = now.median[key];
    const old = before?.median[key];
    const change = old ? ` (before ${old} ${unit}, ${value >= old ? "+" : ""}${Math.round(((value - old) / old) * 100)}%)` : "";
    lines.push(`  ${label.padEnd(30)} ${value} ${unit}${change}`);
  }
  return `${lines.join("\n")}\n`;
}
