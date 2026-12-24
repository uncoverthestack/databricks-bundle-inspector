import { describe, expect, test } from "@jest/globals";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isNotChecked } from "../../../bundle/notCheckedFindings.js";

/**
 * Every fix text says what to do before it says why (#1189). The editor shows it after "Fix:", and
 * the Problems panel cuts a long line at its edge, so a text that opens with the reason reads
 * "Fix: Deploy fails with ..." and the part that helps is cut off.
 *
 * The texts are read from the source, so a new check is covered without a fixture of its own.
 */

const bundleRoot = path.resolve(__dirname, "../../../bundle");

/** The words a fix can open with. Add one only when it tells the reader to do something. */
const ACTIONS = new Set([
  "Add", "Build", "Change", "Check", "Convert", "Create", "Define", "Enable", "Ensure", "Give", "Join", "Keep", "Make",
  "Move", "Narrow", "Pass", "Pick", "Point", "Put", "Raise", "Read", "Remove", "Rename", "Rewrite", "Save", "Set",
  "Start", "Update", "Use", "Write",
]);

/** The fixed part of a fix, without the names filled into it. */
const LONGEST = 300;

interface FixText {
  at: string;
  text: string;
}

const unwrap = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) ? unwrap(node.expression) : node;

/** The fix texts one source file writes, and what it gives as a fix that this reader can't follow. */
function fixTexts(name: string, source: string): { texts: FixText[]; unread: string[] } {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const texts: FixText[] = [];
  const unread: string[] = [];
  const values = new Map<string, ts.Expression[]>();
  const returns = new Map<string, ts.Expression[]>();
  const add = (map: Map<string, ts.Expression[]>, key: string, value: ts.Expression) => map.set(key, [...(map.get(key) ?? []), value]);
  const collect = (node: ts.Node, inFunction?: string): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) add(values, node.name.text, node.initializer);
    if (ts.isPropertyAssignment(node) && node.name.getText() === "rule") add(values, "rule", node.initializer);
    // `problem(what, rule)`: a helper that takes the text as its second argument.
    if (ts.isCallExpression(node) && node.expression.getText() === "problem" && node.arguments[1]) add(values, "rule", node.arguments[1]);
    const within = ts.isFunctionDeclaration(node) && node.name ? node.name.text : ts.isArrowFunction(node) ? undefined : inFunction;
    if (within && ts.isReturnStatement(node) && node.expression) add(returns, within, node.expression);
    ts.forEachChild(node, (child) => collect(child, within));
  };
  collect(file);

  const at = (node: ts.Node) => `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const read = (written: ts.Expression, rest = ""): void => {
    const node = unwrap(written);
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].forEach((side) => read(side, rest));
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return read(node.left, rest);
      return [node.left, node.right].forEach((side) => read(side, rest));
    }
    if (ts.isStringLiteralLike(node)) return void texts.push({ at: at(node), text: node.text + rest });
    if (ts.isTemplateExpression(node)) {
      const fixed = node.templateSpans.map((span) => span.literal.text).join("…");
      if (node.head.text !== "") return void texts.push({ at: at(node), text: `${node.head.text}…${fixed}${rest}` });
      return read(node.templateSpans[0]!.expression, fixed + rest);
    }
    if (ts.isIdentifier(node)) {
      if (node.text === "undefined") return;
      const known = values.get(node.text);
      if (known) return known.forEach((value) => read(value, rest));
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const known = returns.get(node.expression.text);
      if (known) return known.forEach((value) => read(value, rest));
      // `withVisibleDirectionControls(issue.fixHint)`: the same text, made safe to show.
      if (node.arguments.length === 1) return read(node.arguments[0]!, rest);
    }
    if (ts.isPropertyAccessExpression(node)) {
      // Another finding's own fix: read where that one is written.
      if (node.name.text === "fixHint") return;
      if (node.name.text === "rule") return void values.get("rule")?.forEach((value) => read(value, rest));
    }
    unread.push(`${at(node)}: ${node.getText()}`);
  };

  const visit = (node: ts.Node): void => {
    if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && node.name.getText() === "fixHint" && node.initializer) {
      const own = (property: string) => {
        const found = ts.isObjectLiteralExpression(node.parent)
          ? node.parent.properties.find((other) => other.name?.getText() === property)
          : undefined;
        return found && ts.isPropertyAssignment(found) ? unwrap(found.initializer) : undefined;
      };
      const [kind, title] = [own("kind"), own("title")];
      // What wasn't checked is not in the Problems panel, and there may be nothing to do about it.
      const notChecked = (kind && ts.isStringLiteralLike(kind) && isNotChecked({ kind: kind.text })) ||
        (title && ts.isStringLiteralLike(title) && title.text.startsWith("Not checked:"));
      if (!notChecked && node.initializer.getText() !== "GENERIC_FIX_HINT") read(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { texts, unread };
}

const sources = readdirSync(bundleRoot, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => path.join(entry.parentPath, entry.name));
const found = sources.map((file) => fixTexts(path.relative(bundleRoot, file).split(path.sep).join("/"), readFileSync(file, "utf8")));
const texts = found.flatMap((each) => each.texts);
const opensWithAction = ({ text }: FixText) => ACTIONS.has(/^[A-Za-z]+/.exec(text)?.[0] ?? "");

describe("how to fix a finding (#1189)", () => {
  test("every fix text in the checks is read", () => {
    expect(found.flatMap((each) => each.unread)).toEqual([]);
    expect(texts.length).toBeGreaterThan(180);
  });

  test("each opens with what to do", () => {
    expect(texts.filter((fix) => !opensWithAction(fix)).map(({ at, text }) => `${at}: ${text}`)).toEqual([]);
  });

  test("none is so long that the editor's box turns into a page", () => {
    expect(texts.filter(({ text }) => text.length > LONGEST).map(({ at, text }) => `${at}: ${text.length}`)).toEqual([]);
  });

  test("a text that opens with the reason is caught, wherever it is written", () => {
    const bad = (source: string) => fixTexts("new.ts", source).texts.filter((fix) => !opensWithAction(fix)).length;
    expect(bad('const f = { kind: "missing_file", fixHint: `Deploy fails with "${error}". Remove it.` };')).toBe(1);
    expect(bad('const why = "The CLI stops."; const f = { fixHint: ok ? "Remove it." : `${why} Remove it.` };')).toBe(1);
    expect(bad('function advice() { return "A name needs quotes."; } const f = { fixHint: advice() };')).toBe(1);
    expect(bad('const f = { kind: "path_not_checked", fixHint: "The structural preview leaves it." };')).toBe(0);
    expect(fixTexts("new.ts", "const f = { fixHint: somewhere.text };").unread).toEqual(["new.ts:1: somewhere.text"]);
  });
});
