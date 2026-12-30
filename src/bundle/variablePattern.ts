/**
 * What can stand after `var.` in a `${var.*}` reference: a name with its fields, which can hold
 * another reference (`${var.catalog_${bundle.target}}`, `${var.settings.${bundle.target}.catalog}`).
 * The Databricks CLI fills in the inner one first, then the outer (checked with `bundle validate -t`
 * and a deploy, CLI v1.34.0, 2026-12-30, #1378). For use inside a regular expression.
 */
export const VARIABLE_NAME = String.raw`(?:[^{}]|\$\{[^{}]*\})+`;

/** Every `${var.<name>}` in a text, with the name as its first group. Escaped ones too. */
export const variablePattern = (): RegExp => new RegExp(String.raw`\$\{var\.(${VARIABLE_NAME})\}`, "g");

/** A text that is one `${var.<name>}` and nothing else, with the name as its first group. */
export const ONE_VARIABLE = new RegExp(String.raw`^\$\{var\.(${VARIABLE_NAME})\}$`);
