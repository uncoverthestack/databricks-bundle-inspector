export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** A close spelling for paths and workspace objects; parameter and task names use suggestName. */
export function closestName(name: string, candidates: string[]): string | undefined {
  const normalise = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");
  const n = normalise(name);
  const limit = Math.max(2, Math.floor(name.length / 3));
  let best: { candidate: string; distance: number; exact: number } | undefined;
  for (const candidate of candidates) {
    const c = normalise(candidate);
    // An empty name is contained in every name, so it is like none of them.
    if (!n || !c) continue;
    // Same name up to case and separators, or one extends the other (schema, schema_name).
    // Only when the shorter is at least half the longer: `load` is a part of
    // `load_orders_bronze`, not a likely spelling of it, and `id` of `customer_id`.
    const [shorter, longer] = n.length <= c.length ? [n, c] : [c, n];
    const extendsOther = longer.includes(shorter) && shorter.length * 2 >= longer.length;
    if (n !== c && !extendsOther && Math.abs(name.length - candidate.length) > limit) continue;
    // Computed once: the distance when nothing closer applies, and the tie-breaker (#858).
    const exact = editDistance(name, candidate);
    const distance = n === c ? 0 : extendsOther ? 1 : exact;
    if (distance > limit) continue;
    // A tie goes to the closer spelling, then the first alphabetically, so the order the
    // candidates come in (a real target sorts tasks) never changes the suggestion.
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && (exact < best.exact || (exact === best.exact && candidate < best.candidate)))
    ) {
      best = { candidate, distance, exact };
    }
  }
  return best?.candidate;
}
