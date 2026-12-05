/**
 * Variations of a SQL file task's `{{name}}` parameters for the release-only sweep (#802).
 * Each variation is a case for scripts/stress-sql-parameters.mjs: a literal control query and
 * the same query with one part passed as a parameter. Templates say where the part sits; moves
 * say how it is written. Every query reads system.information_schema.tables, which every
 * Unity Catalog workspace has, and returns one boolean, so the control's rows are stable.
 */

const NAME = { catalog: "system", schema: "information_schema", table: "tables" };

/** Where a table name sits. `§` is the table name, as written by a move. */
const NAME_TEMPLATES = {
  from: "SELECT count(*) > 0 AS ok FROM §;",
  from_newline: "SELECT count(*) > 0 AS ok\nFROM\n  §;",
  subquery: "SELECT count(*) > 0 AS ok FROM (SELECT * FROM §) t;",
  cte: "WITH x AS (SELECT * FROM §) SELECT count(*) > 0 AS ok FROM x;",
  scalar_subquery: "SELECT (SELECT count(*) FROM §) > 0 AS ok;",
  in_function: "SELECT coalesce((SELECT count(*) FROM §), 0) > 0 AS ok;",
  join: "SELECT count(*) > 0 AS ok FROM § a JOIN system.information_schema.schemata b ON a.table_schema = b.schema_name;",
  exists: "SELECT EXISTS (SELECT 1 FROM §) AS ok;",
  union: "SELECT count(*) > 0 AS ok FROM (SELECT table_name FROM § UNION ALL SELECT 'x') t;",
};

/** How the name is written: which part is the parameter, and the spacing around it. */
const NAME_MOVES = {
  catalog: (p) => `${p("catalog")}.${NAME.schema}.${NAME.table}`,
  schema: (p) => `${NAME.catalog}.${p("schema")}.${NAME.table}`,
  table: (p) => `${NAME.catalog}.${NAME.schema}.${p("table")}`,
  catalog_and_schema: (p) => `${p("catalog")}.${p("schema")}.${NAME.table}`,
  spaced_dots: (p) => `${p("catalog")} . ${NAME.schema} . ${NAME.table}`,
  spaced_braces: (p) => `${p("catalog", " ")}.${NAME.schema}.${NAME.table}`,
  backticks: (p) => `\`${p("catalog")}\`.${NAME.schema}.${NAME.table}`,
  newline_after_dot: (p) => `${p("catalog")}.\n  ${NAME.schema}.${NAME.table}`,
};

/** Where a value sits. `§` is the value, as written by a move. */
const VALUE_TEMPLATES = {
  where_equals: "SELECT count(*) > 0 AS ok FROM system.information_schema.tables WHERE table_catalog = §;",
  where_in: "SELECT count(*) > 0 AS ok FROM system.information_schema.tables WHERE table_catalog IN (§, 'x');",
  in_function: "SELECT count(*) > 0 AS ok FROM system.information_schema.tables WHERE lower(table_catalog) = lower(§);",
  select_list: "SELECT § = 'system' AS ok;",
  case_when: "SELECT CASE WHEN § = 'system' THEN true ELSE false END AS ok;",
  cte: "WITH v AS (SELECT § AS c) SELECT count(*) > 0 AS ok FROM system.information_schema.tables, v WHERE table_catalog = v.c;",
};

const VALUE_MOVES = {
  plain: (p) => p("catalog"),
  spaced_braces: (p) => p("catalog", " "),
  parentheses: (p) => `(${p("catalog")})`,
};

/** Every variation: the literal control and the `{{name}}` variant, as a case. */
export function sqlVariations() {
  const cases = [];
  const literal = (part) => (part === "catalog" ? NAME.catalog : NAME[part]);
  for (const [role, templates, moves, quote] of [
    ["name", NAME_TEMPLATES, NAME_MOVES, false],
    ["value", VALUE_TEMPLATES, VALUE_MOVES, true],
  ]) {
    for (const [where, template] of Object.entries(templates)) {
      for (const [how, move] of Object.entries(moves)) {
        const used = new Set();
        const variant = move((part, pad = "") => (used.add(part), `{{${pad}${part}${pad}}}`));
        const control = move((part) => (quote ? `'${literal(part)}'` : literal(part)));
        cases.push({
          name: `variation_${role}_${where}__${how}`,
          note: `Generated (#802): a ${role} ${where.replaceAll("_", " ")}, written ${how.replaceAll("_", " ")}.`,
          parameters: Object.fromEntries([...used].map((part) => [part, literal(part)])),
          control: template.replace("§", control),
          variant: template.replace("§", variant),
        });
      }
    }
  }
  return cases;
}
