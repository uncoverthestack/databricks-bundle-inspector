/** A bundle resource group's name in words, for the graph, the status bar and the sidebar. */

const WORD_CASE: Record<string, string> = {
  sql: "SQL",
  mcp: "MCP",
  postgres: "Postgres",
  genie: "Genie",
  api: "API",
  apis: "APIs",
};

const inWords = (name: string): string =>
  name
    .split("_")
    .map((word) => (Object.hasOwn(WORD_CASE, word) ? WORD_CASE[word] : word))
    .join(" ");

/** `registered_models` → `registered model`, `postgres_branches` → `Postgres branch`. */
export function resourceGroupWords(resourceGroup: string): string {
  const singular = resourceGroup
    .replace(/ies$/, "y")
    .replace(/(ch|sh|x)es$/, "$1")
    .replace(/s$/, "");
  return inWords(singular);
}

/** `1 SQL warehouse`, `3 Postgres branches`. The group's own name is already the plural. */
export function countOfGroup(count: number, resourceGroup: string): string {
  return `${count} ${count === 1 ? resourceGroupWords(resourceGroup) : inWords(resourceGroup)}`;
}
