import { describe, test, expect, afterAll } from "@jest/globals";
import { mkdtemp, rm } from "node:fs/promises";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractBundleGraph, type ParsedBundleConfig } from "../../../bundle/graph/bundleGraph.js";
import { enrichGraphWithFileContent } from "../../../bundle/graph/enrichGraph.js";
import { tokenizeSql } from "../../../bundle/code/sqlTokenizer.js";
import {
  detectDynamicWidgetReadLineInFile,
  detectQualifiedNamesInFile,
  detectSecretInNotebook,
  detectWidgetsInFile,
  detectWidgetUsageInFile,
  getNotebookType,
  sqlAliasesByStatement,
} from "../../../bundle/taskFileDetections.js";

// Secret scope Detection & Retrieval

const tempFiles: string[] = [];

const SQL_PREVIEW_NOTE =
  "secret() and try_secret() are Databricks SQL preview features";

async function py(name: string, content: string): Promise<string> {
  const file = path.join(tmpdir(), `bdi-test-${name}.py`);
  await writeFile(file, content, "utf8");
  tempFiles.push(file);
  return file;
}

async function sql(name: string, content: string): Promise<string> {
  const file = path.join(tmpdir(), `bdi-test-${name}.sql`);
  await writeFile(file, content, "utf8");
  tempFiles.push(file);
  return file;
}

async function jupyterNotebook(
  name: string,
  cells: Array<string[]>,
): Promise<string> {
  const file = path.join(tmpdir(), `bdi-test-${name}.ipynb`);
  const notebook = {
    cells: cells.map((src) => ({ cell_type: "code", source: src })),
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5,
  };
  await writeFile(file, JSON.stringify(notebook), "utf8");
  tempFiles.push(file);
  return file;
}

afterAll(async () => {
  await Promise.all(tempFiles.map((f) => unlink(f).catch(() => {})));
});

describe("scope extraction", () => {
  test("keyword arg with double quotes", async () => {
    const file = await py(
      "kw-double",
      `dbutils.secrets.get(scope="dev-scope", key="k")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });

  test("keyword arg with single quotes", async () => {
    const file = await py(
      "kw-single",
      `dbutils.secrets.get(scope='dev-scope', key='k')`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });

  test("keyword arg with spaces around the = sign", async () => {
    const file = await py(
      "kw-spaces",
      `dbutils.secrets.get(scope = "dev-scope", key = "k")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });

  test("positional string literal", async () => {
    const file = await py("positional", `dbutils.secrets.get("dev-scope")`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });

  test("variable argument returns null scope", async () => {
    const file = await py("var-arg", `dbutils.secrets.get(scope_name)`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBeNull();
  });

  test("keyword variable argument returns null scope", async () => {
    const file = await py(
      "kw-var",
      `dbutils.secrets.get(scope=scope_name, key="k")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBeNull();
  });
});

describe("key extraction", () => {
  test("keyword args — both scope and key extracted", async () => {
    const file = await py(
      "key-kw",
      `dbutils.secrets.get(scope="dev-scope", key="my-key")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("positional args — both scope and key extracted", async () => {
    const file = await py(
      "key-positional",
      `dbutils.secrets.get("dev-scope", "my-key")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("only scope provided — key is null", async () => {
    const file = await py("key-missing", `dbutils.secrets.get("dev-scope")`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBeNull();
  });

  test("key is a variable — key is null", async () => {
    const file = await py(
      "key-var",
      `dbutils.secrets.get(scope="dev-scope", key=key_var)`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBeNull();
  });

  test("both args are variables — scope and key are null", async () => {
    const file = await py("key-both-var", `dbutils.secrets.get(s, k)`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBeNull();
    expect(result?.key).toBeNull();
  });
});

describe("getBytes variant", () => {
  test("detects dbutils.secrets.getBytes()", async () => {
    const file = await py(
      "get-bytes",
      `dbutils.secrets.getBytes(scope="my-scope", key="my-key")`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("my-scope");
    expect(results[0]?.key).toBe("my-key");
  });

  test("getBytes with positional args", async () => {
    const file = await py(
      "get-bytes-positional",
      `dbutils.secrets.getBytes("my-scope", "my-key")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("my-scope");
    expect(result?.key).toBe("my-key");
  });

  test("getBytes in comment is ignored", async () => {
    const file = await py(
      "get-bytes-comment",
      `# dbutils.secrets.getBytes("my-scope", "my-key")`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });
});

// `list` by a scope that doesn't exist fails the run like `get` (#236, CLI 1.23.0).
describe("list variant", () => {
  test("detects dbutils.secrets.list(scope=...) with no key", async () => {
    const file = await py("list-keyword", `names = dbutils.secrets.list(scope="my-scope")`);
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("my-scope");
    expect(results[0]?.key).toBeNull();
  });

  test("list with a positional scope", async () => {
    const file = await py("list-positional", `dbutils.secrets.list("my-scope")`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("my-scope");
    expect(result?.key).toBeNull();
  });

  test("list with the scope in a variable is found, scope unknown", async () => {
    const file = await py("list-dynamic", `scope = "s"\ndbutils.secrets.list(scope)`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBeNull();
  });

  test("list in a comment or string is ignored", async () => {
    const file = await py(
      "list-comment",
      `# dbutils.secrets.list("my-scope")\ntext = 'dbutils.secrets.list("my-scope")'`,
    );
    expect(await detectSecretInNotebook(file)).toHaveLength(0);
  });

  test("listScopes() is not a secret read", async () => {
    const file = await py("list-scopes", `dbutils.secrets.listScopes()`);
    expect(await detectSecretInNotebook(file)).toHaveLength(0);
  });

  test("list on an object that isn't dbutils is ignored", async () => {
    const file = await py("list-other", `settings.secrets.list("my-scope")`);
    expect(await detectSecretInNotebook(file)).toHaveLength(0);
  });
});

describe("detection metadata", () => {
  test("reports the correct 1-based line number", async () => {
    const file = await py(
      "line-num",
      `line_one = 1\nline_two = 2\nx = dbutils.secrets.get("dev-scope")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.line).toBe(3);
  });

  test("raw contains the full source line", async () => {
    const src = `x = dbutils.secrets.get(scope="dev-scope", key="k")`;
    const file = await py("raw-line", src);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.raw).toBe(src);
  });

  test("raw has no trailing \\r on CRLF files", async () => {
    const file = await py(
      "crlf",
      `line1\r\ndbutils.secrets.get("dev-scope")\r\nline3`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.raw).toBe(`dbutils.secrets.get("dev-scope")`);
  });
});

describe("multi-line calls", () => {
  test("implicit continuation — arg on next line", async () => {
    const file = await py(
      "multiline-implicit",
      `x = dbutils.secrets.get(\n  "dev-scope"\n)`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.line).toBe(1);
  });

  test("backslash continuation", async () => {
    const file = await py(
      "multiline-backslash",
      `x = dbutils.secrets.get(\\\n    "dev-scope"\n)`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });

  test("keyword arg spanning multiple lines", async () => {
    const file = await py(
      "multiline-kwarg",
      `x = dbutils.secrets.get(\n    scope="dev-scope",\n    key="k"\n)`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
  });
});

describe("f-string expressions", () => {
  test("detects widget get() inside an f-string expression", async () => {
    const file = await py(
      "fstr-widget",
      `query = f"SELECT {dbutils.widgets.get('env')} FROM table"`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("env");
    expect(results[0]?.method).toBe("get");
  });

  test("does not detect a plain string that documents the call", async () => {
    const file = await py(
      "fstr-plain",
      `x = "use dbutils.widgets.get('name') to read a widget"`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(0);
  });

  test("detects secret get() inside an f-string expression", async () => {
    const file = await py(
      "fstr-secret",
      `q = f"token={dbutils.secrets.get(scope='sc', key='k')}"`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("sc");
    expect(results[0]?.key).toBe("k");
  });

  test("multiple calls in one f-string are each detected", async () => {
    const file = await py(
      "fstr-multi",
      `q = f"SELECT {dbutils.widgets.get('db')}.{dbutils.widgets.get('tbl')}"`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(2);
    expect(results[0]?.name).toBe("db");
    expect(results[1]?.name).toBe("tbl");
  });

  test("escaped {{ }} braces are not treated as expression openers", async () => {
    const file = await py(
      "fstr-escaped",
      `s = f"literal {{braces}} then {dbutils.widgets.get('name')}"`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("name");
  });
});

describe("case sensitivity", () => {
  test("DBUTILS.SECRETS.GET in .py is not detected", async () => {
    const file = await py(
      "case-py",
      `x = DBUTILS.SECRETS.GET(scope="dev-scope", key="k")`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("SECRET() and TRY_SECRET() in uppercase SQL are detected (case-insensitive)", async () => {
    const file = await sql(
      "case-sql",
      [`SELECT SECRET('scope-a', 'k1'), TRY_SECRET('scope-b', 'k2')`].join(""),
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(2);
    expect(results[0]?.scope).toBe("scope-a");
    expect(results[1]?.scope).toBe("scope-b");
  });
});

describe("false positive suppression", () => {
  test("ignores calls on a # comment line", async () => {
    const file = await py("comment", `# dbutils.secrets.get("dev-scope")`);
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("ignores calls embedded inside a string literal", async () => {
    const file = await py(
      "in-string",
      `print("call dbutils.secrets.get('scope', 'key') to read secrets")`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("detects a real call that follows a closed string on the same line", async () => {
    const file = await py(
      "after-string",
      `x = "hello"; dbutils.secrets.get("dev-scope")`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("dev-scope");
  });
});

describe("multiple calls in one file", () => {
  test("returns one detection per call with correct scopes", async () => {
    const file = await py(
      "multi-call",
      [
        `a = dbutils.secrets.get(scope="scope-a", key="k")`,
        `b = dbutils.secrets.get(scope_var)`,
        `c = dbutils.secrets.get("scope-c")`,
      ].join("\n"),
    );
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(3);
    expect(results[0]?.scope).toBe("scope-a");
    expect(results[1]?.scope).toBeNull();
    expect(results[2]?.scope).toBe("scope-c");
  });
});

describe(".ipynb notebooks", () => {
  test("detects a secret in a single code cell", async () => {
    const file = await jupyterNotebook("basic", [
      [`dbutils.secrets.get(scope="nb-scope", key="k")\n`],
    ]);
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("nb-scope");
  });

  test("detects secrets across multiple cells", async () => {
    const file = await jupyterNotebook("multi-cell", [
      [`from pyspark.sql import SparkSession\n`],
      [`x = dbutils.secrets.get("cell-2-scope")\n`],
      [`y = dbutils.secrets.get(scope="cell-3-scope", key="k")\n`],
    ]);
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(2);
    expect(results[0]?.scope).toBe("cell-2-scope");
    expect(results[1]?.scope).toBe("cell-3-scope");
  });

  test("ignores commented-out calls inside a cell", async () => {
    const file = await jupyterNotebook("nb-comment", [
      [`# dbutils.secrets.get("scope")\n`, `real_code = 1\n`],
    ]);
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(0);
  });

  test("detects getBytes in a notebook cell with correct scope and key", async () => {
    const file = await jupyterNotebook("nb-get-bytes", [
      [`cert = dbutils.secrets.getBytes(scope="nb-scope", key="tls-cert")\n`],
    ]);
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("nb-scope");
    expect(results[0]?.key).toBe("tls-cert");
  });

  test("case-sensitive: DBUTILS.SECRETS.GET is not detected", async () => {
    const file = await jupyterNotebook("nb-case", [
      [`x = DBUTILS.SECRETS.GET(scope="nb-scope", key="k")\n`],
    ]);
    const results = await detectSecretInNotebook(file);

    expect(results).toHaveLength(0);
  });
});

describe("real fixture: secret-scope-example notebook.ipynb", () => {
  const fixturePath = path.join(
    __dirname,
    "../../fixtures/secret-scope-example/src/notebook.ipynb",
  );

  test("detects all four secret calls (three get + one getBytes)", async () => {
    const results = await detectSecretInNotebook(fixturePath);
    expect(results).toHaveLength(4);
  });

  test("all detections resolve to scope jdbc-test", async () => {
    const results = await detectSecretInNotebook(fixturePath);
    expect(results.every((r) => r.scope === "jdbc-test")).toBe(true);
  });

  test("getBytes call resolves key tls-cert", async () => {
    const results = await detectSecretInNotebook(fixturePath);
    const getBytesResult = results.find((r) => r.key === "tls-cert");
    expect(getBytesResult).toBeDefined();
    expect(getBytesResult?.scope).toBe("jdbc-test");
  });
});

describe(".sql files — secret()", () => {
  test("extracts scope and key from secret() with single quotes", async () => {
    const file = await sql(
      "secret-single",
      `SELECT secret('dev-scope', 'my-key')`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("extracts scope and key from secret() with double quotes", async () => {
    const file = await sql(
      "secret-double",
      `SELECT secret("dev-scope", "my-key")`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("extracts scope and key from try_secret()", async () => {
    const file = await sql(
      "try-secret",
      `SELECT try_secret('dev-scope', 'my-key')`,
    );
    const [result] = await detectSecretInNotebook(file);
    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("uses SQL scanner for extensionless SQL task files when hinted", async () => {
    const file = path.join(tmpdir(), "bdi-test-extensionless-sql");
    await writeFile(file, `SELECT secret('dev-scope', 'my-key')`, "utf8");
    tempFiles.push(file);

    const [result] = await detectSecretInNotebook(file, "sql");

    expect(result?.scope).toBe("dev-scope");
    expect(result?.key).toBe("my-key");
  });

  test("every SQL detection carries the preview note", async () => {
    const file = await sql(
      "preview-note",
      [
        `SELECT secret('scope-a', 'k1'),`,
        `       try_secret('scope-b', 'k2')`,
      ].join("\n"),
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.note === SQL_PREVIEW_NOTE)).toBe(true);
  });

  test("Python detections carry no note", async () => {
    const file = await py("no-note", `dbutils.secrets.get(scope="s", key="k")`);
    const [result] = await detectSecretInNotebook(file);
    expect(result?.note).toBeUndefined();
  });

  test("decodes doubled quotes and SQL backslash escapes in standard strings (#605)", async () => {
    const file = await sql(
      "secret-escapes",
      [
        `SELECT secret('it''s-scope', 'my''key'),`,
        `       secret("dbl""scope", "dbl""key"),`,
        `       secret('back\\'scope', 'slash\\\\key\\n\\r\\t\\"q'),`,
        `       secret('keep""dbl', "keep''sgl")`,
      ].join("\n"),
    );
    const results = await detectSecretInNotebook(file);
    expect(results.map((r) => [r.scope, r.key])).toEqual([
      ["it's-scope", "my'key"],
      ['dbl"scope', 'dbl"key'],
      ["back'scope", 'slash\\key\n\r\t"q'],
      ['keep""dbl', "keep''sgl"],
    ]);
  });

  test("leaves raw r'...' and dollar-quoted $$...$$ strings unescaped (#605)", async () => {
    const file = await sql(
      "secret-raw-dollar",
      [
        `SELECT secret(r'raw\\nscope', r"raw\\tkey"),`,
        `       secret($$dollar''\\nscope$$, $tag$tagged""\\tkey$tag$)`,
      ].join("\n"),
    );
    const results = await detectSecretInNotebook(file);
    expect(results.map((r) => [r.scope, r.key])).toEqual([
      ["raw\\nscope", "raw\\tkey"],
      ["dollar''\\nscope", 'tagged""\\tkey'],
    ]);
  });

  test("decodes escaped SQL getArgument widget names without breaking plain names", async () => {
    const file = await sql(
      "wgt-sql-getarg-escapes",
      `SELECT getArgument('my''widget'), getArgument("env"), getArgument(r'raw\\name')`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results.map((r) => [r.name, r.method])).toEqual([
      ["my'widget", "sqlGetArgument"],
      ["env", "sqlGetArgument"],
      ["raw\\name", "sqlGetArgument"],
    ]);
  });
});

describe(".sql files — false positive suppression", () => {
  test("ignores calls after a -- line comment", async () => {
    const file = await sql("sql-comment", `-- secret('dev-scope', 'my-key')`);
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("ignores calls inside a string literal", async () => {
    const file = await sql(
      "sql-in-string",
      `SELECT 'use secret(''scope'', ''key'') to read a value'`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("ignores calls inside an inline block comment", async () => {
    const file = await sql(
      "sql-block-comment",
      `SELECT /* secret('dev-scope', 'key') */ 1`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(0);
  });

  test("detects a call that follows a closed string on the same line", async () => {
    const file = await sql(
      "sql-after-string",
      `SELECT 'hello', secret('dev-scope', 'key')`,
    );
    const results = await detectSecretInNotebook(file);
    expect(results).toHaveLength(1);
    expect(results[0]?.scope).toBe("dev-scope");
  });
});

// WIDGET Detection + Retrieval

const WIDGET_DEPRECATED_NOTE =
  "dbutils.widgets.getArgument() is deprecated; use dbutils.widgets.get() instead";

describe("widgets — name extraction", () => {
  test("positional string literal double quotes", async () => {
    const file = await py("wgt-dbl", `dbutils.widgets.get("my-widget")`);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.name).toBe("my-widget");
    expect(result?.method).toBe("get");
  });

  test("positional string literal single quotes", async () => {
    const file = await py("wgt-sgl", `dbutils.widgets.get('my-widget')`);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.name).toBe("my-widget");
  });

  test("variable argument returns null name", async () => {
    const file = await py("wgt-var", `dbutils.widgets.get(widget_name)`);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.name).toBeNull();
    expect(result?.method).toBe("get");
  });
});

describe("widgets — detection metadata", () => {
  test("reports correct 1-based line number", async () => {
    const file = await py(
      "wgt-line",
      `line_one = 1\nx = dbutils.widgets.get("my-widget")`,
    );
    const [result] = await detectWidgetsInFile(file);
    expect(result?.line).toBe(2);
  });

  test("raw contains the full source line", async () => {
    const src = `x = dbutils.widgets.get("my-widget")`;
    const file = await py("wgt-raw", src);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.raw).toBe(src);
  });
});

describe("widgets — getArgument (deprecated)", () => {
  test("extracts widget name from first positional arg", async () => {
    const file = await py(
      "wgt-getarg",
      `dbutils.widgets.getArgument("env", "default")`,
    );
    const [result] = await detectWidgetsInFile(file);
    expect(result?.name).toBe("env");
    expect(result?.method).toBe("getArgument");
  });

  test("carries the deprecation note", async () => {
    const file = await py(
      "wgt-getarg-note",
      `dbutils.widgets.getArgument("env", "default")`,
    );
    const [result] = await detectWidgetsInFile(file);
    expect(result?.note).toBe(WIDGET_DEPRECATED_NOTE);
  });
});

describe("widgets — getAll", () => {
  test("name is null and method is getAll", async () => {
    const file = await py("wgt-getall", `params = dbutils.widgets.getAll()`);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.name).toBeNull();
    expect(result?.method).toBe("getAll");
  });

  test("carries no note", async () => {
    const file = await py("wgt-getall-note", `dbutils.widgets.getAll()`);
    const [result] = await detectWidgetsInFile(file);
    expect(result?.note).toBeUndefined();
  });
});

describe("widgets — false positive suppression", () => {
  test("ignores calls on a # comment line", async () => {
    const file = await py("wgt-comment", `# dbutils.widgets.get("my-widget")`);
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(0);
  });

  test("ignores calls inside a string literal", async () => {
    const file = await py(
      "wgt-in-string",
      `print("use dbutils.widgets.get('name') to read a widget")`,
    );
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(0);
  });

  test("DBUTILS.WIDGETS.GET in uppercase is not detected (case-sensitive)", async () => {
    const file = await py("wgt-case", `x = DBUTILS.WIDGETS.GET("my-widget")`);
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(0);
  });

});

// SQL widget syntax: https://docs.databricks.com/aws/en/notebooks/widgets
describe("widgets — SQL", () => {
  test("finds :name parameter markers, including inside IDENTIFIER()", async () => {
    const file = await sql(
      "wgt-sql-markers",
      "-- Databricks notebook source\nSELECT :my_widget;\nSHOW TABLES IN IDENTIFIER(:database);",
    );
    const results = await detectWidgetsInFile(file);
    expect(results.map((r) => [r.name, r.line, r.method])).toEqual([
      ["my_widget", 2, "sqlParameterMarker"],
      ["database", 3, "sqlParameterMarker"],
    ]);
  });

  test("ignores casts, JSON paths, strings and comments", async () => {
    const file = await sql(
      "wgt-sql-false-positives",
      [
        "SELECT amount::int, raw:owner, raw:store.bicycle",
        "FROM t WHERE ts = '12:30' AND note = \"a:b\"",
        "-- SELECT :commented",
        "/* :block_commented */",
      ].join("\n"),
    );
    expect(await detectWidgetsInFile(file)).toEqual([]);
  });

  // `date`, `order` and `from` are also SQL words that a parameter can follow.
  test("near miss (sql_parameter_not_set): a type's fields are not parameters (#1339), and what stands beside the type still is", async () => {
    const names = async (name: string, text: string) => (await detectWidgetsInFile(await sql(name, text))).map((r) => r.name);
    expect(await names("wgt-sql-type-fields", [
      "CREATE TABLE a (p STRUCT<id:INT, date:STRING, timestamp:TIMESTAMP, from:STRING>);",
      "SELECT CAST(x AS struct <order:BIGINT, items:ARRAY<STRUCT<default:INT>>, m:MAP<STRING, STRUCT<`a b`:INT, to:INT>>>)",
    ].join("\n"))).toEqual([]);
    expect(await names("wgt-sql-type-beside", "SELECT CAST(:a AS STRUCT<date:STRING>), b + :b, x < :c, map < :d WHERE e = :e")).toEqual(["a", "b", "c", "d", "e"]);
  });

  // On a serverless SQL warehouse, 2026-12-30 (#1382): with a column of that name, each of these
  // read the JSON field, and each statement in the next test stopped on a parameter with no value.
  test("near miss (sql_parameter_not_set): a JSON field of a column named like a keyword", async () => {
    const names = async (text: string) => (await detectWidgetsInFile(await sql("wgt-sql-keyword-column", text))).map((r) => r.name);
    for (const word of ["comment", "date", "location", "options", "timestamp", "timestamp_ntz"]) {
      const json = `${word}:city::string`;
      expect(await names([
        `SELECT ${json}, a, ${json} FROM t WHERE ${json} = 'oslo' AND ${json} = 'oslo' OR 'oslo' = ${json};`,
        `SELECT DISTINCT ${json}, upper(${json}), CASE WHEN ${json} = 'a' THEN ${json} ELSE ${json} END FROM t;`,
        `SELECT max(a) FROM t GROUP BY ${json};`,
      ].join("\n"))).toEqual([]);
    }
    expect(await names("SELECT e.location:city, e.date:day, c.s.t.from:x, e.order :y, e.limit:z, e.`x`.set:w FROM events e")).toEqual([]);
  });

  // The same warehouse and date, two runs each (#1399).
  test.each([
    ["after any word or sign in a query", [
      "SELECT a = 2 OR X:city = 'b', NOT X:city = 'b', b LIKE X:city, b BETWEEN X:city AND X:city, CASE X:city WHEN 'b' THEN 1 END FROM t;",
      "SELECT b || X:city, 'a' < X:city, 'a' <> X:city, b IN (X:city), 1 + X:city FROM t JOIN u ON X:city = k;",
      "SELECT max(a), X FROM t GROUP BY X HAVING X:city = 'b' QUALIFY X:city = 'b'",
    ]],
    ["in other statements", [
      "DELETE FROM t WHERE a = 1 OR X:city = 'b';",
      "UPDATE t SET a = 1 WHERE a = 1 OR X:city = 'b';",
      "MERGE INTO t USING u ON X:city = 'b' WHEN MATCHED THEN DELETE;",
      "INSERT INTO t SELECT 1 WHERE a = 1 OR X:city = 'b'",
    ]],
    ["in the query of a definition", [
      "CREATE TABLE a COMMENT 'x' AS SELECT 1 FROM t WHERE a = 1 OR X:city = 'b';",
      "CREATE VIEW b (c COMMENT 'x') AS (SELECT 1 FROM t WHERE a = 1 OR X:city = 'b');",
      "ALTER VIEW b AS SELECT 1 FROM t WHERE a = 1 OR X:city = 'b'",
    ]],
    ["in a definition, where a value starts", [
      "CREATE TABLE a (X STRING, c STRING GENERATED ALWAYS AS (X:city));",
      "CREATE FUNCTION f(X STRING) RETURNS STRING RETURN X:city",
    ]],
    ["after replace(), and in a block", ["BEGIN SELECT replace(b, 'o', 'a') = 'x' OR X:city = 'b' FROM t; END"]],
    ["below a definition without a semicolon", ["CREATE TABLE a (b INT)", "DELETE FROM t WHERE a = 1 OR X:city = 'b'"]],
  ])("near miss (sql_parameter_not_set): a JSON field of a column named like a keyword, %s", async (_, lines) => {
    for (const word of ["comment", "date", "location", "options", "timestamp", "timestamp_ntz"]) {
      const file = await sql("wgt-sql-keyword-anywhere", lines.join("\n").replace(/\bX\b/g, word));
      expect((await detectWidgetsInFile(file)).map((read) => read.name)).toEqual([]);
    }
  });

  test("the same words in a clause are still followed by a parameter", async () => {
    const names = async (text: string) => (await detectWidgetsInFile(await sql("wgt-sql-keyword-clause", text))).map((r) => r.name);
    expect(await names([
      "CREATE TABLE a (x INT, y ARRAY<INT> COMMENT :column_text) USING delta LOCATION :path;",
      "CREATE TABLE b (x INT) COMMENT:table_text;",
      "ALTER TABLE a SET LOCATION :new_path;",
      "REPLACE TABLE c COMMENT :replaced AS SELECT 1;",
      "CREATE VIEW d (x COMMENT :view_column) COMMENT :view_text AS WITH c AS (SELECT 1) SELECT * FROM c;",
      "ALTER TABLE a ALTER COLUMN x COMMENT :changed;",
      "BEGIN CREATE TABLE e COMMENT :in_block AS SELECT 1; END;",
      "CREATE FUNCTION f(x STRING) RETURNS STRING RETURN :returned;",
      "SELECT CASE WHEN :flag THEN :yes ELSE :no END, 1 IN(:one) FROM t WHERE x LIKE:pattern LIMIT:rows",
    ].join("\n"))).toEqual(["column_text", "path", "table_text", "new_path", "replaced", "view_column", "view_text", "changed", "in_block", "returned", "flag", "yes", "no", "one", "pattern", "rows"]);
  });

  test("finds legacy ${name} references, also inside strings", async () => {
    const file = await sql("wgt-sql-legacy", "SELECT * FROM ${db}.t WHERE d = '${run_date}'");
    const results = await detectWidgetsInFile(file);
    expect(results.map((r) => [r.name, r.method])).toEqual([
      ["db", "sqlLegacyReference"],
      ["run_date", "sqlLegacyReference"],
    ]);
  });
});

describe("detectWidgetUsageInFile — SQL", () => {
  test("reads CREATE WIDGET defaults and -- MAGIC %run", async () => {
    const file = await sql(
      "wgt-sql-usage",
      [
        "-- Databricks notebook source",
        "CREATE WIDGET TEXT catalog DEFAULT 'main';",
        "create widget dropdown `state` default 'CA' choices select * from (values ('CA'))",
        "-- COMMAND ----------",
        "-- MAGIC %run ./shared_widgets",
        "-- COMMAND ----------",
        "SELECT * FROM IDENTIFIER(:catalog || '.' || :schema)",
      ].join("\n"),
    );
    expect(await detectWidgetUsageInFile(file)).toEqual({
      reads: [
        { name: "catalog", line: 7, language: "sql" },
        { name: "schema", line: 7, language: "sql" },
      ],
      defaults: ["catalog", "state"],
      defaultLanguages: { catalog: ["sql"], state: ["sql"] },
      hasDynamicReads: false,
      hasDynamicCreates: false,
      hasUnresolvedRuns: true,
      runReadNames: [],
      importedReadNames: [],
      unsetRunReads: [],
      // ./shared_widgets doesn't exist, so it is watched for being created.
      runFiles: [path.join(path.dirname(file), "shared_widgets")],
    });
  });
});

describe("detectWidgetUsageInFile — multi-line CREATE WIDGET", () => {
  test("allows line breaks, tabs, extra spaces and comments inside the statement", async () => {
    const file = await sql(
      "wgt-sql-multiline",
      [
        "CREATE WIDGET ",
        'DROPDOWN state DEFAULT "CA" CHOICES SELECT * FROM (VALUES ("CA"), ("IL"), ("MI"), ("NY"), ("OR"), ("VA"))',
        "",
        "create\twidget   -- a comment",
        "  text",
        '    `region`   default "eu"',
      ].join("\n"),
    );
    expect((await detectWidgetUsageInFile(file)).defaults).toEqual(["state", "region"]);
  });
});

describe("detectWidgetUsageInFile — Python", () => {
  test("reads widget defaults, including the name= keyword", async () => {
    const file = await py(
      "wgt-py-usage",
      [
        "# Databricks notebook source",
        'dbutils.widgets.text("catalog", "main")',
        'dbutils.widgets.dropdown(name="env", defaultValue="dev", choices=["dev", "prod"])',
        'catalog = dbutils.widgets.get("catalog")',
        "value = dbutils.widgets.get(name_var)",
      ].join("\n"),
    );
    expect(await detectWidgetUsageInFile(file)).toEqual({
      reads: [{ name: "catalog", line: 4, language: "python" }],
      defaults: ["catalog", "env"],
      defaultLanguages: { catalog: ["python"], env: ["python"] },
      hasDynamicReads: true,
      hasDynamicCreates: false,
      hasUnresolvedRuns: false,
      runReadNames: [],
      importedReadNames: [],
      unsetRunReads: [],
      runFiles: [],
    });
  });
});

describe("widgets — multiple calls in one file", () => {
  test("returns one detection per call with correct names and methods", async () => {
    const file = await py(
      "wgt-multi",
      [
        `env = dbutils.widgets.get("environment")`,
        `region = dbutils.widgets.get(region_var)`,
        `legacy = dbutils.widgets.getArgument("old-param", "default")`,
        `all_params = dbutils.widgets.getAll()`,
      ].join("\n"),
    );
    const results = await detectWidgetsInFile(file);

    expect(results).toHaveLength(4);
    expect(results[0]?.name).toBe("environment");
    expect(results[0]?.method).toBe("get");
    expect(results[1]?.name).toBeNull();
    expect(results[1]?.method).toBe("get");
    expect(results[2]?.name).toBe("old-param");
    expect(results[2]?.method).toBe("getArgument");
    expect(results[3]?.name).toBeNull();
    expect(results[3]?.method).toBe("getAll");
  });
});

describe("widgets — .ipynb Jupyter notebooks", () => {
  test("detects get() in a single code cell", async () => {
    const file = await jupyterNotebook("wgt-nb-basic", [
      [`env = dbutils.widgets.get("nb-env")\n`],
    ]);
    const results = await detectWidgetsInFile(file);

    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("nb-env");
    expect(results[0]?.method).toBe("get");
  });

  test("detects calls across multiple cells in Jupyter notebook", async () => {
    const file = await jupyterNotebook("wgt-nb-multi", [
      [`env = dbutils.widgets.get("environment")\n`],
      [`region = dbutils.widgets.getArgument("region", "us-east-1")\n`],
    ]);
    const results = await detectWidgetsInFile(file);

    expect(results).toHaveLength(2);
    expect(results[0]?.name).toBe("environment");
    expect(results[1]?.name).toBe("region");
    expect(results[1]?.method).toBe("getArgument");
  });

  test("ignores commented-out calls inside a cell in a Jupyter notebook", async () => {
    const file = await jupyterNotebook("wgt-nb-comment", [
      [`# dbutils.widgets.get("env")\n`, `x = 1\n`],
    ]);
    const results = await detectWidgetsInFile(file);
    expect(results).toHaveLength(0);
  });
});

describe("real widgets: cell in a Jupyter notebook: notebook.ipynb", () => {
  const fixturePath = path.join(
    __dirname,
    "../../fixtures/secret-scope-example/src/notebook.ipynb",
  );

  test("detects all 4 widgets", async () => {
    const results = await detectWidgetsInFile(fixturePath);
    expect(results).toHaveLength(4);
  });

  test("all detections of defined widgets", async () => {
    const results = await detectWidgetsInFile(fixturePath);
    expect(results[0]?.name).toBe("table_name");
    expect(results[1]?.name).toBe("target_table_name");
    expect(results[2]?.name).toBe("filter_str");
    expect(results[3]?.name).toBe("sub_table_name");
  });
});

describe("notebook detection: Detects the kind of notebook", () => {
  const jupyterNotebookPath = path.join(
    __dirname,
    "../../fixtures/secret-scope-example/src/notebook.ipynb",
  );
  const sourceSqlNotebookPath = path.join(
    __dirname,
    "../../fixtures/secret-scope-example/src/source_notebook.sql",
  );

  test("Jupyter notebook", async () => {
    const inferredNotebookType = await getNotebookType(jupyterNotebookPath);
    expect(inferredNotebookType).toBe("JupyterNotebook");
  });

  test("Source SQL Format Notebook", async () => {
    const inferredNotebookType = await getNotebookType(sourceSqlNotebookPath);
    expect(inferredNotebookType).toBe("SQLSourceNotebook");
  });
});

describe("widget guards, dead branches, and dynamicWidgetReadLine (Items 3, 4, 8)", () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  test("skips widget reads, defaults, dynamic creates, and early creates inside if False:", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-dead-branch-"));
    dirs.push(dir);
    const childPath = path.join(dir, "child.py");
    const parentPath = path.join(dir, "parent.py");
    await writeFile(
      childPath,
      [
        "# Databricks notebook source",
        'dbutils.widgets.text("later", "x")',
        'v = dbutils.widgets.get("later")',
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      parentPath,
      [
        "# Databricks notebook source",
        "if False:",
        '    dead_read = dbutils.widgets.get("dead_widget")',
        '    dbutils.widgets.text("live_only_in_dead", "dev")',
        '    dbutils.widgets.text(dynamic_dead_name, "dev")',
        '    dbutils.widgets.text("later", "early")',
        '    dyn = dbutils.widgets.get(dead_var)',
        'live_read = dbutils.widgets.get("live_only_in_dead")',
        "# COMMAND ----------",
        "# MAGIC %run ./child",
        "# COMMAND ----------",
        'dbutils.widgets.text("live_only_in_dead", "after")',
      ].join("\n"),
      "utf8",
    );
    const detected = await detectWidgetsInFile(parentPath);
    expect(detected.map((d) => [d.name, d.line])).toEqual([["live_only_in_dead", 8]]);

    const usage = await detectWidgetUsageInFile(parentPath);
    expect(usage.reads).toEqual([
      { name: "live_only_in_dead", line: 8, language: "python", beforeCreate: true },
    ]);
    expect(usage.defaults).toEqual(["live_only_in_dead", "later"]);
    expect(usage.hasDynamicCreates).toBe(false);
    expect(usage.hasDynamicReads).toBe(false);
  });

  test("propagates guarded on WidgetDetection and WidgetUsage.reads and skips guarded %run child reads", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-guarded-run-"));
    dirs.push(dir);
    const childPath = path.join(dir, "child.py");
    const parentPath = path.join(dir, "parent.py");
    await writeFile(
      childPath,
      [
        "# Databricks notebook source",
        "try:",
        '    env = dbutils.widgets.get("env")',
        "except Exception:",
        '    env = "dev"',
        'if "region" in dbutils.widgets.getAll():',
        '    region = dbutils.widgets.get("region")',
        'unguarded = dbutils.widgets.get("required_param")',
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      parentPath,
      [
        "# Databricks notebook source",
        "# MAGIC %run ./child",
      ].join("\n"),
      "utf8",
    );

    const childDetections = await detectWidgetsInFile(childPath);
    expect(childDetections.map((d) => [d.name, d.method, d.guarded])).toEqual([
      ["env", "get", true],
      [null, "getAll", undefined],
      ["region", "get", true],
      ["required_param", "get", undefined],
    ]);

    const childUsage = await detectWidgetUsageInFile(childPath);
    expect(childUsage.hasDynamicReads).toBe(false);
    expect(childUsage.reads).toEqual([
      { name: "env", line: 3, language: "python", guarded: true },
      { name: "region", line: 7, language: "python", guarded: true },
      { name: "required_param", line: 8, language: "python" },
    ]);

    const parentUsage = await detectWidgetUsageInFile(parentPath);
    expect(parentUsage.runReadNames).toEqual(["env", "region", "required_param"]);
    expect(parentUsage.unsetRunReads).toEqual([
      { name: "required_param", line: 8, file: childPath, target: "./child" },
    ]);
  });

  test("computes dynamicWidgetReadLine for variable reads, passesWidgets, scala, and specific %run child", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-dyn-line-"));
    dirs.push(dir);

    const varReadFile = path.join(dir, "var_read.py");
    await writeFile(
      varReadFile,
      [
        "# Databricks notebook source",
        'if "env" in dbutils.widgets.getAll():',
        '    env = dbutils.widgets.get("env")',
        "x = dbutils.widgets.get(widget_name)",
      ].join("\n"),
      "utf8",
    );
    expect(await detectDynamicWidgetReadLineInFile(varReadFile)).toBe(4);

    const passFile = path.join(dir, "pass_widgets.py");
    await writeFile(
      passFile,
      [
        "# Databricks notebook source",
        "if False:",
        "    helper(dbutils.widgets)",
        "def load():",
        "    return helper(dbutils.widgets)",
      ].join("\n"),
      "utf8",
    );
    expect(await detectDynamicWidgetReadLineInFile(passFile)).toBe(5);

    const scalaFile = path.join(dir, "scala_pass.scala");
    await writeFile(
      scalaFile,
      [
        "// Databricks notebook source",
        "val x = 1",
        "helper(dbutils.widgets)",
      ].join("\n"),
      "utf8",
    );
    expect(await detectDynamicWidgetReadLineInFile(scalaFile)).toBe(3);

    const cleanChild = path.join(dir, "clean_child.py");
    const dynChild = path.join(dir, "dyn_child.py");
    const runParent = path.join(dir, "run_parent.py");
    await writeFile(cleanChild, '# Databricks notebook source\nx = dbutils.widgets.get("a")\n', "utf8");
    await writeFile(dynChild, "# Databricks notebook source\nall_w = dbutils.widgets.getAll()\n", "utf8");
    await writeFile(
      runParent,
      [
        "# Databricks notebook source",
        "# MAGIC %run ./clean_child",
        "# COMMAND ----------",
        "# MAGIC %run ./dyn_child",
      ].join("\n"),
      "utf8",
    );
    expect(await detectDynamicWidgetReadLineInFile(runParent)).toBe(4);

    const ipynbFile = path.join(dir, "nb.ipynb");
    const ipynbRaw = JSON.stringify(
      {
        cells: [
          { cell_type: "markdown", source: ["title\n"] },
          { cell_type: "code", source: ["x = 1\n", "helper(dbutils.widgets)\n"] },
        ],
        metadata: {},
        nbformat: 4,
      },
      null,
      2,
    );
    await writeFile(ipynbFile, ipynbRaw, "utf8");
    const expectedIpynbLine = ipynbRaw.split("\n").findIndex((l) => l.includes("helper(dbutils.widgets)")) + 1;
    expect(await detectDynamicWidgetReadLineInFile(ipynbFile)).toBe(expectedIpynbLine);

    const passFirstFile = path.join(dir, "pass_first.py");
    await writeFile(
      passFirstFile,
      [
        "# Databricks notebook source",
        "helper(dbutils.widgets)",
        "x = dbutils.widgets.get(widget_name)",
      ].join("\n"),
      "utf8",
    );
    expect(await detectDynamicWidgetReadLineInFile(passFirstFile)).toBe(2);

    const bundle: ParsedBundleConfig = {
      bundle: { name: "dyn_line" },
      resources: {
        jobs: {
          j: {
            name: "j",
            tasks: [
              { task_key: "t_var", notebook_task: { notebook_path: "./var_read.py" } },
              { task_key: "t_run", notebook_task: { notebook_path: "./run_parent.py" } },
              { task_key: "t_clean", notebook_task: { notebook_path: "./clean_child.py" } },
            ],
          },
        },
      },
    };
    const graph = await enrichGraphWithFileContent(await extractBundleGraph(bundle, dir));
    const nodeFor = (filePath: string) => graph.nodes.find((n) => n.id === `file:${filePath}`)?.codeFacts;
    expect(nodeFor(varReadFile)?.dynamicWidgetReadLine).toBe(4);
    expect(nodeFor(runParent)?.dynamicWidgetReadLine).toBe(4);
    expect(nodeFor(cleanChild)?.dynamicWidgetReadLine).toBeUndefined();
  });

  test("preserves cell execution order in minified single-line .ipynb notebooks (#861)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "dbi-minified-ipynb-"));
    dirs.push(dir);

    const writeIpynb = async (name: string, cells: Array<string[]>, minified: boolean) => {
      const file = path.join(dir, name);
      const nb = {
        cells: cells.map((source) => ({ cell_type: "code", source })),
        metadata: {},
        nbformat: 4,
        nbformat_minor: 5,
      };
      await writeFile(file, minified ? JSON.stringify(nb) : JSON.stringify(nb, null, 2), "utf8");
      return file;
    };

    // 1. %sql :env before Python dbutils.widgets.text("env", "dev")
    const sqlBeforePyCells = [
      ["%sql\n", "SELECT :env\n"],
      ['dbutils.widgets.text("env", "dev")\n'],
    ];
    const sqlBeforePyMin = await writeIpynb("sql-before-py-min.ipynb", sqlBeforePyCells, true);
    const sqlBeforePyFmt = await writeIpynb("sql-before-py-fmt.ipynb", sqlBeforePyCells, false);
    expect((await detectWidgetUsageInFile(sqlBeforePyMin)).reads).toEqual([
      { name: "env", line: 1, language: "sql", beforeCreate: true },
    ]);
    expect((await detectWidgetUsageInFile(sqlBeforePyFmt)).reads.map((r) => ({ ...r, line: 1 }))).toEqual(
      (await detectWidgetUsageInFile(sqlBeforePyMin)).reads,
    );

    // 2. Python dbutils.widgets.get("env") before %sql CREATE WIDGET TEXT env DEFAULT 'dev'
    const pyBeforeSqlCells = [
      ['v = dbutils.widgets.get("env")\n'],
      ["%sql\n", "CREATE WIDGET TEXT env DEFAULT 'dev'\n"],
    ];
    const pyBeforeSqlMin = await writeIpynb("py-before-sql-min.ipynb", pyBeforeSqlCells, true);
    expect((await detectWidgetUsageInFile(pyBeforeSqlMin)).reads).toEqual([
      { name: "env", line: 1, language: "python", beforeCreate: true },
    ]);

    // 3. Control: Python text("env", "dev") before %sql :env in minified .ipynb
    const pyCreateBeforeSqlMin = await writeIpynb(
      "py-create-before-sql-min.ipynb",
      [['dbutils.widgets.text("env", "dev")\n'], ["%sql\n", "SELECT :env\n"]],
      true,
    );
    expect((await detectWidgetUsageInFile(pyCreateBeforeSqlMin)).reads).toEqual([
      { name: "env", line: 1, language: "sql" },
    ]);

    // 4. Conditional vs unconditional read on the same JSON line in minified .ipynb (no collision)
    const condVsUncondMin = await writeIpynb(
      "cond-vs-uncond-min.ipynb",
      [
        ["if ready:\n", '    x = dbutils.widgets.get("env")\n'],
        ['y = dbutils.widgets.get("env")\n'],
        ['dbutils.widgets.text("env", "dev")\n'],
      ],
      true,
    );
    expect((await detectWidgetUsageInFile(condVsUncondMin)).reads).toEqual([
      { name: "env", line: 1, language: "python" },
      { name: "env", line: 1, language: "python", beforeCreate: true },
    ]);

    // 5. %run after %sql CREATE WIDGET vs before %sql CREATE WIDGET in minified .ipynb
    const child = path.join(dir, "child_sql_create.py");
    await writeFile(child, '# Databricks notebook source\nprint(dbutils.widgets.get("env"))\n', "utf8");
    const runBeforeSqlCreateMin = await writeIpynb(
      "run-before-sql-create-min.ipynb",
      [
        ["# title cell\n"],
        ["%run ./child_sql_create\n"],
        ["%sql\n", "CREATE WIDGET TEXT env DEFAULT 'dev'\n"],
      ],
      true,
    );
    expect((await detectWidgetUsageInFile(runBeforeSqlCreateMin)).unsetRunReads).toMatchObject([
      { name: "env", line: 2, target: "./child_sql_create" },
    ]);
  });
});

describe("qualified name filtering for URLs, paths, Python module calls, and SQL aliases (Item 2)", () => {
  test("does not scan Python strings, including table API arguments", async () => {
    const file = await py(
      "qn-urls-paths",
      [
        "# Databricks notebook source",
        'a = "sales.csv"',
        'b = "sales.parquet"',
        'c = "/data/sales.csv"',
        'd = "./sales.parquet"',
        'e = "https://docs.sales.com/v1"',
        'f = "s3://sales.bucket/prefix"',
        'g = "dbfs:/mnt/sales.dir"',
        'h = "abfss://c@sales.dfs.core.windows.net/path"',
        'i = "www.sales.com"',
        'j = "docs.sales.com:8080"',
        'k = "user@sales.com"',
        'keep_org = spark.table("sales.org")',
        'keep_net = spark.table("main.sales.net")',
        'keep_tbl = spark.table("main.sales.orders")',
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([]);
  });

  test("does not scan strings nested inside Python calls", async () => {
    const file = await py(
      "qn-py-calls",
      [
        "# Databricks notebook source",
        "import importlib, logging",
        'm = importlib.import_module("company.sales.utils")',
        'm2 = __import__("company.sales.utils")',
        'log = logging.getLogger("company.sales.utils")',
        'p1 = mock.patch("company.sales.utils.fn")',
        'p2 = mock.patch.object(mod, "company.sales.utils")',
        'fs = find_spec("company.sales.utils")',
        'ep = entry_points(group="company.sales.utils")',
        'p3 = patch("company.sales.utils.fn", new=spark.table("main.sales.orders"))',
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([]);
  });

  test("skips SQL table aliases and CTEs while still detecting table references", async () => {
    const file = await sql(
      "qn-sql-aliases",
      [
        "WITH sales AS (SELECT id, amount FROM main.other.orders)",
        "SELECT sales.amount FROM sales;",
        "SELECT sales.amount FROM main.sales.orders AS sales;",
        "SELECT sales.amount FROM main.other.orders sales WHERE sales.id > 0;",
        "SELECT sales.amount FROM main.other.orders AS sales, sales.orders;",
        "MERGE INTO main.other.orders AS sales USING main.other.src AS s ON sales.id = s.id WHEN MATCHED THEN UPDATE SET sales.amount = s.amount;",
        "UPDATE main.other.orders AS sales SET sales.amount = 1 WHERE sales.id = 2;",
        "DELETE FROM main.other.orders sales WHERE sales.id = 3;",
        "SELECT sub.amount FROM (SELECT amount FROM main.other.orders) AS sub;",
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([
      { parts: ["main", "other", "orders"], line: 1 },
      { parts: ["main", "sales", "orders"], line: 3 },
      { parts: ["main", "other", "orders"], line: 4 },
      { parts: ["main", "other", "orders"], line: 5 },
      { parts: ["sales", "orders"], line: 5 },
      { parts: ["main", "other", "orders"], line: 6 },
      { parts: ["main", "other", "src"], line: 6 },
      { parts: ["main", "other", "orders"], line: 7 },
      { parts: ["main", "other", "orders"], line: 8 },
      { parts: ["main", "other", "orders"], line: 9 },
    ]);
  });

  test("does not scan SQL inside Python strings", async () => {
    const file = await py(
      "qn-py-sql-multiline",
      [
        "# Databricks notebook source",
        'df = spark.sql("""',
        "  SELECT",
        "    -- sales.commented_col",
        "    sales.amount",
        "  FROM main.sales.orders AS sales",
        '""")',
        'note = "Download from https://docs.sales.com/v1 or read sales.csv from disk"',
        'cfg = "Loaded spark.sales.enabled from config"',
        'sql_spark = spark.sql("SELECT * FROM spark.sales.orders")',
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([]);
  });

  test("skips table.column when the table is named unaliased after FROM or JOIN (#999)", async () => {
    const file = await sql(
      "qn-sql-unaliased-table",
      [
        "SELECT sales.region, sum(sales.amount) FROM finance_catalog.reporting.sales GROUP BY sales.region;",
        "SELECT a.id FROM finance_catalog.reporting.orders a JOIN finance_catalog.reporting.sales ON sales.id = a.id;",
        "SELECT sales.region FROM finance_catalog.reporting.orders;",
        "SELECT sales.orders.id FROM finance_catalog.reporting.sales;",
        "SELECT sales.id FROM main.sales.sales;",
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([
      { parts: ["finance_catalog", "reporting", "sales"], line: 1 },
      { parts: ["finance_catalog", "reporting", "orders"], line: 2 },
      { parts: ["finance_catalog", "reporting", "sales"], line: 2 },
      // Control: `sales` is not a table in this statement.
      { parts: ["sales", "region"], line: 3 },
      { parts: ["finance_catalog", "reporting", "orders"], line: 3 },
      // Three-part names are judged as before.
      { parts: ["sales", "orders", "id"], line: 4 },
      { parts: ["finance_catalog", "reporting", "sales"], line: 4 },
      // The table itself, in the bundle's schema, is still found.
      { parts: ["main", "sales", "sales"], line: 5 },
    ]);
  });

  test("still finds schema.function() next to an unaliased table of that name (#999)", async () => {
    const file = await sql(
      "qn-sql-unaliased-table-function",
      [
        "SELECT sales.fn(id) FROM main.reporting.sales;",
        "SELECT * FROM main.reporting.sales WHERE sales.is_ok (id);",
      ].join("\n"),
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([
      { parts: ["sales", "fn"], line: 1 },
      { parts: ["main", "reporting", "sales"], line: 1 },
      { parts: ["main", "reporting", "sales"], line: 2 },
      { parts: ["sales", "is_ok"], line: 2 },
    ]);
  });

  test("a subquery's alias does not count as the previous table's alias (#999)", async () => {
    const file = await sql(
      "qn-sql-unaliased-table-subquery",
      "SELECT * FROM main.reporting.sales JOIN (SELECT 1 AS id) x ON sales.id = x.id;",
    );
    const names = await detectQualifiedNamesInFile(file);
    expect(names).toEqual([{ parts: ["main", "reporting", "sales"], line: 1 }]);
  });

  test("sqlAliasesByStatement splits statements and extracts CTEs and aliases", () => {
    const tokens = tokenizeSql(
      [
        "WITH cte1 AS (SELECT 1), cte2 (c) AS (SELECT 2) SELECT cte1.a FROM main.t AS tbl JOIN other o ON tbl.id = o.id;",
        "SELECT CAST(x.y AS INT) FROM z AS alias2;",
      ].join("\n"),
    );
    const perStmt = sqlAliasesByStatement(tokens);
    expect(perStmt.map((s) => [...s].sort())).toEqual([
      ["cte1", "cte2", "o", "tbl"],
      ["alias2"],
    ]);
  });
});
