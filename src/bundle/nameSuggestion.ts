const normalise = (name: string): string => name.toLowerCase().replace(/[_-]/g, "");

/** At most one insertion, deletion, substitution or adjacent transposition. */
function oneMistakeApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length !== b.length) {
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
    return shorter.slice(i) === longer.slice(i + 1);
  }
  if (i === a.length) return true;
  if (a.slice(i + 1) === b.slice(i + 1)) return true;
  return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

/** A separator-delimited word added to a name is intentional, even a single letter. */
function hasAddedWord(name: string, longer: string, shorter: string): boolean {
  // After the edit check only a single-character word could have been added.
  if (longer.length !== shorter.length + 1) return false;
  let prefix = 0;
  while (prefix < shorter.length && longer[prefix] === shorter[prefix]) prefix++;
  let suffix = shorter.length;
  while (suffix > 0 && longer[suffix] === shorter[suffix - 1]) suffix--;
  // Repeated letters can give several equivalent deletion positions.
  let offset = 0;
  for (const word of name.toLowerCase().split(/[_-]+/)) {
    if (word.length === 1 && offset >= suffix && offset <= prefix) return true;
    offset += word.length;
  }
  return false;
}

/** Suggest a unique likely typo of a parameter, widget, task or task-value key (#948). */
export function suggestName(name: string, candidates: readonly string[]): string | undefined {
  const n = normalise(name);
  if (n.length < 3) return undefined;
  let suggestion: string | undefined;
  for (const candidate of new Set(candidates)) {
    const c = normalise(candidate);
    if (c.length < 3 || !oneMistakeApart(n, c)) continue;
    if (n !== c) {
      if (n.replace(/\d/g, "") === c.replace(/\d/g, "")) continue;
      if (hasAddedWord(name, n, c) || hasAddedWord(candidate, c, n)) continue;
    }
    // Even an exact match after normalisation is ambiguous if another name qualifies.
    if (suggestion !== undefined) return undefined;
    suggestion = candidate;
  }
  return suggestion;
}
