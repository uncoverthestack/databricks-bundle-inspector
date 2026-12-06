/**
 * The names of the columns a query returns, read from its text (#572). An alert's condition
 * names one of them, and a name the query doesn't return fails the alert when it runs.
 *
 * Only a plain query is read: one statement, an optional WITH, then a SELECT whose every
 * column is named (`x AS total`, `x total`, `t.total`). Anything else gives undefined, and the
 * caller says nothing: `*`, a column left unnamed (`count(*)`, whose name Databricks makes up
 * from the expression), a set operation, pipe syntax, a placeholder, or a statement that isn't
 * a SELECT.
 */

import { tokenize, type Token } from "./pipelineSql.js";

/** Words that end a SELECT list. */
const LIST_END = new Set([
  "FROM", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT", "QUALIFY", "WINDOW", "CLUSTER",
  "DISTRIBUTE", "SORT", "LATERAL", "INTO", "OFFSET",
]);

/** A column's name can't be one of these: they end an expression, or join a set operation. */
const NOT_A_NAME = new Set([
  "END", "NULL", "TRUE", "FALSE", "AND", "OR", "NOT", "IS", "IN", "LIKE", "ILIKE", "RLIKE",
  "BETWEEN", "DIV", "CASE", "WHEN", "THEN", "ELSE", "DISTINCT", "ALL", "INTERVAL", "COLLATE", "AS",
  "OVER", "FILTER", "WITHIN", "ESCAPE", "UNION", "INTERSECT", "EXCEPT", "MINUS",
  "YEAR", "YEARS", "MONTH", "MONTHS", "WEEK", "WEEKS", "DAY", "DAYS", "HOUR", "HOURS",
  "MINUTE", "MINUTES", "SECOND", "SECONDS", "MILLISECOND", "MILLISECONDS", "MICROSECOND", "MICROSECONDS", "TO",
]);

const isPunct = (token: Token | undefined, text: string) => token?.kind === "punct" && token.text === text;
const isPipe = (tokens: Token[], index: number) => isPunct(tokens[index], "|") && isPunct(tokens[index + 1], ">");

/** The index after the bracket that `open` opens, or -1. */
function after(tokens: Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    if (isPunct(tokens[k], "(")) depth++;
    else if (isPunct(tokens[k], ")") && --depth === 0) return k + 1;
  }
  return -1;
}

/** Where the main query starts after `WITH a AS (…), b (x) AS (…)`, or -1. */
function skipWith(tokens: Token[]): number {
  let k = 1;
  if (tokens[k]?.upper === "RECURSIVE") k++;
  for (;;) {
    if (tokens[k]?.kind !== "word") return -1;
    k++;
    if (isPunct(tokens[k], "(")) k = after(tokens, k);
    if (k < 0 || tokens[k]?.upper !== "AS" || !isPunct(tokens[k + 1], "(")) return -1;
    k = after(tokens, k + 1);
    if (k < 0) return -1;
    if (!isPunct(tokens[k], ",")) return k;
    k++;
  }
}

/** The name one SELECT item gets, or undefined when it can't be told. */
function itemName(item: Token[]): string | undefined {
  const last = item.at(-1);
  if (!last || last.kind !== "word") return undefined;
  if (last.text.includes("${") || last.text.includes("{{")) return undefined;
  const bare = last.upper !== "";
  if (bare && /^[0-9]/.test(last.text)) return undefined;
  const before = item.at(-2);
  // After AS, any word is the name, keywords too: `ts AS day`.
  if (before?.upper === "AS") return last.parts && last.parts.length > 1 ? undefined : last.text;
  // Otherwise a quoted word is never a keyword, and a bare one must not be one.
  if (bare && NOT_A_NAME.has(last.upper)) return undefined;
  const name = last.parts?.at(-1) ?? last.text;
  // A lone word is a column, named by its last part (`t.total` is `total`).
  if (!before) return name;
  // `x total`: an implicit alias follows a value, a closing bracket or a string.
  if (before.kind === "string" || isPunct(before, ")") || (before.kind === "word" && !NOT_A_NAME.has(before.upper))) {
    return last.parts && last.parts.length > 1 ? undefined : last.text;
  }
  return undefined;
}

export function queryOutputColumns(sql: string): string[] | undefined {
  if (sql.includes("{{") || sql.includes("${")) return undefined;
  const statements = tokenize(sql);
  if (statements.length !== 1) return undefined;
  const tokens = statements[0]!;
  let k = 0;
  if (tokens[0]?.upper === "WITH") k = skipWith(tokens);
  if (k < 0 || tokens[k]?.upper !== "SELECT") return undefined;
  k++;
  if (tokens[k]?.upper === "ALL" || tokens[k]?.upper === "DISTINCT") k++;

  const items: Token[][] = [[]];
  let depth = 0;
  let end = tokens.length;
  for (let j = k; j < tokens.length; j++) {
    const token = tokens[j]!;
    if (isPunct(token, "(")) depth++;
    if (isPunct(token, ")")) depth--;
    if (depth === 0 && LIST_END.has(token.upper)) { end = j; break; }
    if (depth === 0 && isPunct(token, ",")) { items.push([]); continue; }
    items.at(-1)!.push(token);
  }
  // A set operation or pipe syntax after the list: not read.
  for (let j = end, d = 0; j < tokens.length; j++) {
    const token = tokens[j]!;
    if (isPunct(token, "(")) d++;
    if (isPunct(token, ")")) d--;
    if (d === 0 && (["UNION", "INTERSECT", "EXCEPT", "MINUS"].includes(token.upper) || isPipe(tokens, j))) return undefined;
  }
  if (items.some((item) => item.length === 0 || isPunct(item.at(-1), "*"))) return undefined;
  const names: string[] = [];
  for (const item of items) {
    if (item.some((token, idx) => isPipe(item, idx) || ["UNION", "INTERSECT", "EXCEPT", "MINUS"].includes(token.upper))) return undefined;
    const name = itemName(item);
    if (name === undefined) return undefined;
    names.push(name);
  }
  return names;
}
