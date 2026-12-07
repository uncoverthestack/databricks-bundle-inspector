/**
 * Results remembered by a key that holds the text they were worked out from, so changed
 * text is always worked out again (#858). Kept small: the repeats come from the checks of
 * one file, which run together, and only a few files are checked at a time
 * (FILE_FACT_SCAN_LIMIT in collectFileFacts). The least recently used result goes first, so a file
 * that many notebooks `%run` stays. Callers must not change a result: others share it.
 */
export function textMemo<T>(size: number): (key: string, compute: () => T) => T {
  const results = new Map<string, T>();
  return (key, compute) => {
    if (results.has(key)) {
      const known = results.get(key)!;
      results.delete(key);
      results.set(key, known);
      return known;
    }
    const result = compute();
    results.set(key, result);
    if (results.size > size) results.delete(results.keys().next().value!);
    return result;
  };
}
