import { afterAll, describe, expect, test } from "@jest/globals";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pythonFacts } from "../../../bundle/code/pythonFacts.js";
import {
  detectRunTargetsInFile,
  detectSecretInNotebook,
  detectTaskValuesInFile,
  detectWidgetUsageInFile,
} from "../../../bundle/taskFileDetections.js";

const folders: string[] = [];

async function file(name: string, content: string): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "dbi-facts-"));
  folders.push(folder);
  const target = path.join(folder, name);
  await writeFile(target, content, "utf8");
  return target;
}

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("widget defaults come only from dbutils (#602)", () => {
  test("another object's widgets.text makes no default", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("fake.py", 'class Fake:\n    pass\nFake.widgets.text("needed", "")\nv = dbutils.widgets.get("needed")\n'),
    );
    expect(usage.defaults).toEqual([]);
    expect(usage.reads.map((read) => read.name)).toEqual(["needed"]);
  });

  test("control: dbutils.widgets.text makes a default", async () => {
    const usage = await detectWidgetUsageInFile(await file("real.py", 'dbutils.widgets.text("needed", "")\nv = dbutils.widgets.get("needed")\n'));
    expect(usage.defaults).toEqual(["needed"]);
  });

  test("a default through an alias, self.dbutils or a factory still counts", async () => {
    const usage = await detectWidgetUsageInFile(
      await file(
        "aliases.py",
        [
          "w = dbutils.widgets",
          'w.text("a", "")',
          'self.dbutils.widgets.dropdown("b", "x", ["x"])',
          'get_dbutils(spark).widgets.combobox("c", "x", ["x"])',
          "from pyspark.dbutils import DBUtils as D",
          'D(spark).widgets.multiselect("d", "x", ["x"])',
        ].join("\n"),
      ),
    );
    expect(usage.defaults).toEqual(["a", "b", "c", "d"]);
  });
});

describe("a removed widget (#602)", () => {
  test("text, remove, then get: no default", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("removed.py", 'dbutils.widgets.text("needed", "")\ndbutils.widgets.remove("needed")\nv = dbutils.widgets.get("needed")\n'),
    );
    expect(usage.defaults).toEqual([]);
  });

  test("removeAll removes every widget created before it", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("remove-all.py", 'dbutils.widgets.text("a", "")\ndbutils.widgets.removeAll()\nv = dbutils.widgets.get("a")\n'),
    );
    expect(usage.defaults).toEqual([]);
  });

  test("control: text, get, then remove keeps the default", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("read-first.py", 'dbutils.widgets.text("needed", "")\nv = dbutils.widgets.get("needed")\ndbutils.widgets.remove("needed")\n'),
    );
    expect(usage.defaults).toEqual(["needed"]);
  });

  test("control: created again after the remove keeps the default", async () => {
    const usage = await detectWidgetUsageInFile(
      await file(
        "recreated.py",
        'dbutils.widgets.text("needed", "")\ndbutils.widgets.remove("needed")\ndbutils.widgets.text("needed", "")\nv = dbutils.widgets.get("needed")\n',
      ),
    );
    expect(usage.defaults).toEqual(["needed", "needed"]);
  });
});

describe("a bound getter (#602)", () => {
  test("read = dbutils.widgets.get, then read('needed') is a named read", async () => {
    const usage = await detectWidgetUsageInFile(await file("bound.py", 'read_widget = dbutils.widgets.get\nv = read_widget("needed")\n'));
    expect(usage.reads).toEqual([{ name: "needed", line: 2, language: "python" }]);
  });

  test("a bound getter handed to other code makes reads dynamic", async () => {
    const usage = await detectWidgetUsageInFile(await file("bound-passed.py", "helper(dbutils.widgets.get)\n"));
    expect(usage.hasDynamicReads).toBe(true);
  });
});

describe("f-strings (#602)", () => {
  test("a # comment with } inside a multi-line f-string doesn't hide later reads", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("fstring.py", 'msg = f"""{\n  1  # a } comment\n}"""\nv = dbutils.widgets.get("needed")\n'),
    );
    expect(usage.reads.map((read) => read.name)).toEqual(["needed"]);
  });
});

describe("task values through an alias (#601)", () => {
  test("tv = dbutils.jobs.taskValues, then tv.get(...) is read", async () => {
    const usage = await detectTaskValuesInFile(
      await file("alias.py", 'tv = dbutils.jobs.taskValues\nx = tv.get(taskKey="missing", key="missing")\ntv.set(key="k", value=1)\n'),
    );
    expect(usage.gets).toEqual([{ taskKey: "missing", key: "missing", hasDefault: false, line: 2 }]);
    expect(usage.sets).toEqual([{ key: "k", line: 3 }]);
  });

  test("jobs = dbutils.jobs, then jobs.taskValues.get(...) is read", async () => {
    const usage = await detectTaskValuesInFile(await file("jobs.py", 'jobs = dbutils.jobs\nx = jobs.taskValues.get("t", "k", default=0)\n'));
    expect(usage.gets).toEqual([{ taskKey: "t", key: "k", hasDefault: true, line: 2 }]);
  });

  test("skips task value calls inside literal False bodies and keeps possible branches", async () => {
    const usage = await detectTaskValuesInFile(await file("branches.py", `tv = dbutils.jobs.taskValues
if (False):
    tv.set("dead", 1)
    tv.get("unused", "dead")
else:
    tv.set("else", 1)
if unknown:
    tv.set("possible", 1)
elif False:
    tv.set("dead_elif", 1)
`));
    expect(usage.sets).toEqual([{ key: "else", line: 6 }, { key: "possible", line: 8 }]);
    expect(usage.gets).toEqual([]);
  });

  test("control: an unknown object's taskValues.get is not a read", async () => {
    const usage = await detectTaskValuesInFile(await file("unknown.py", 'x = other.jobs.taskValues.get("t", "k")\n'));
    expect(usage.gets).toEqual([]);
  });
});

describe("names followed in order", () => {
  test("a module variable reassigned to something else stops being followed", async () => {
    const usage = await detectWidgetUsageInFile(
      await file("reassigned.py", 'w = dbutils.widgets\na = w.get("one")\nw = Fake()\nb = w.get("two")\n'),
    );
    // `w` is a Fake by then: its `get` is not a widget read.
    expect(usage.reads.map((read) => read.name)).toEqual(["one"]);
    expect(usage.hasDynamicReads).toBe(false);
  });

  test("dbutils reassigned from an SDK client is still dbutils", async () => {
    const secrets = await detectSecretInNotebook(
      await file("sdk.py", 'from databricks.sdk import WorkspaceClient\nw = WorkspaceClient()\ndbutils = w.dbutils\ndbutils.secrets.get("s", "k")\nw.secrets.get_secret("t", "k2")\n'),
    );
    expect(secrets.map((secret) => [secret.scope, secret.key])).toEqual([["s", "k"], ["t", "k2"]]);
  });

  test("a name imported as dbutils from elsewhere is not dbutils", async () => {
    const secrets = await detectSecretInNotebook(await file("shadow.py", 'from mylib import helper as dbutils\ndbutils.secrets.get("s", "k")\n'));
    expect(secrets).toEqual([]);
  });

  test("a helper's dbutils parameter is still dbutils", async () => {
    const secrets = await detectSecretInNotebook(await file("param.py", 'def read(dbutils):\n    return dbutils.secrets.get("s", "k")\n'));
    expect(secrets.map((secret) => secret.scope)).toEqual(["s"]);
  });
});

describe("secret scope from a widget (#535)", () => {
  test("a name assigned once from a widget read", async () => {
    const [secret] = await detectSecretInNotebook(
      await file("scope-param.py", 'scope = dbutils.widgets.get("scope")\ndbutils.secrets.get(scope, "k")\n'),
    );
    expect(secret).toMatchObject({ scope: null, scopeParameter: "scope" });
  });

  test("control: a name also bound in a loop has no parameter", async () => {
    const [secret] = await detectSecretInNotebook(
      await file("scope-loop.py", 'scope = dbutils.widgets.get("scope")\nfor scope in scopes:\n    dbutils.secrets.get(scope, "k")\n'),
    );
    expect(secret?.scopeParameter).toBeUndefined();
  });
});

describe("notebook runs", () => {
  test("dbutils.notebook.run through an alias", async () => {
    const runs = await detectRunTargetsInFile(await file("runs.py", 'nb = dbutils.notebook\nnb.run("./child", 60)\nother.notebook.run("./no", 60)\n'));
    expect(runs.map((run) => [run.kind, run.target, run.line])).toEqual([["notebook_run", "./child", 2]]);
  });
});

describe("Scala keeps the tokenizer", () => {
  test("a Scala file's dbutils reads are still found", async () => {
    const usage = await detectWidgetUsageInFile(await file("job.scala", 'val v = dbutils.widgets.get("needed")\n'));
    expect(usage.reads.map((read) => read.name)).toEqual(["needed"]);
  });
});

describe("pythonFacts", () => {
  test("empty text has no facts", async () => {
    expect(await pythonFacts("   \n")).toEqual({ calls: [], passesWidgets: false });
  });

  test("code with a syntax error still yields the calls in its valid parts", async () => {
    const facts = await pythonFacts('def broken(:\n    pass\nv = dbutils.widgets.get("a")\n');
    expect(facts.calls.map((call) => [call.module, call.method])).toContainEqual(["widgets", "get"]);
  });

  test("a call after *args has no known position for later arguments", async () => {
    const facts = await pythonFacts('dbutils.secrets.get(*parts)\n');
    expect(facts.calls[0]?.args).toEqual([{ value: null, isNone: false, splat: true }]);
  });
});

describe("if False: dead code (Item 4)", () => {
  test("marks all call modules inside if False / elif False with inFalseBranch and keeps live branches clean", async () => {
    const facts = await pythonFacts([
      "if False:",
      '    dbutils.widgets.get("dead_w")',
      '    dbutils.secrets.get("dead_s", "k")',
      '    dbutils.notebook.run("./dead_nb", 60)',
      '    dbutils.jobs.taskValues.set("dead_tv", 1)',
      "else:",
      '    dbutils.widgets.get("live_else")',
      "if unknown:",
      '    dbutils.widgets.get("live_if")',
      "elif (False):",
      '    dbutils.widgets.text("dead_elif", "x")',
      "",
    ].join("\n"));

    const byName = facts.calls.map((call) => ({
      module: call.module,
      method: call.method,
      firstArg: call.args[0]?.value,
      inFalseBranch: call.inFalseBranch,
    }));
    expect(byName).toEqual([
      { module: "widgets", method: "get", firstArg: "dead_w", inFalseBranch: true },
      { module: "secrets", method: "get", firstArg: "dead_s", inFalseBranch: true },
      { module: "notebook", method: "run", firstArg: "./dead_nb", inFalseBranch: true },
      { module: "jobs.taskValues", method: "set", firstArg: "dead_tv", inFalseBranch: true },
      { module: "widgets", method: "get", firstArg: "live_else", inFalseBranch: undefined },
      { module: "widgets", method: "get", firstArg: "live_if", inFalseBranch: undefined },
      { module: "widgets", method: "text", firstArg: "dead_elif", inFalseBranch: true },
    ]);
    expect("inFalseBranch" in facts.calls[4]!).toBe(false);
  });

  test("passesWidgets ignores expressions inside if False branches", async () => {
    const deadOnly = await pythonFacts("if False:\n    helper(dbutils.widgets)\n");
    expect(deadOnly.passesWidgets).toBe(false);
    expect(deadOnly.passesWidgetsOffset).toBeUndefined();

    const liveElse = await pythonFacts("if False:\n    pass\nelse:\n    helper(dbutils.widgets)\n");
    expect(liveElse.passesWidgets).toBe(true);
    expect(liveElse.passesWidgetsOffset).toBe("if False:\n    pass\nelse:\n    helper(".length);
  });
});

describe("try/except fallbacks and getAll() guards (Item 3)", () => {
  test("marks widget reads inside try/except fallbacks as guarded", async () => {
    const facts = await pythonFacts([
      "try:",
      '    env = dbutils.widgets.get("env")',
      '    region = getArgument("region")',
      "except Exception:",
      '    env = "dev"',
      "try:",
      '    mode = dbutils.widgets.get("mode")',
      "except ValueError:",
      "    raise",
      "except Exception:",
      "    pass",
      "",
    ].join("\n"));

    expect(facts.calls.map((c) => [c.method, c.args[0]?.value, c.guarded])).toEqual([
      ["get", "env", true],
      ["getArgument", "region", true],
      ["get", "mode", true],
    ]);
  });

  test("Py4J handlers catch a missing widget, alone, dotted or in a tuple; others don't", async () => {
    const guard = (header: string, body = '    v = "dev"') =>
      ["try:", '    v = dbutils.widgets.get("w")', header, body, ""].join("\n");
    const cases: Array<[string, boolean]> = [
      [guard("except Py4JJavaError:"), true],
      [guard("except Py4JError as err:"), true],
      [guard("except py4j.protocol.Py4JJavaError:"), true],
      [guard("except (Py4JJavaError, AnalysisException):"), true],
      [guard("except (\n    ValueError,\n    Py4JJavaError,\n) as err:"), true],
      [guard("except:"), true],
      [guard("except AnalysisException:"), false],
      [guard("except (AnalysisException,):"), false],
      [guard("except (ValueError, KeyError):"), false],
      [guard("except* Exception:"), false],
    ];
    for (const [source, guarded] of cases) {
      const [call] = (await pythonFacts(source)).calls;
      expect([source, call?.guarded === true]).toEqual([source, guarded]);
    }
  });

  test("a raise under a condition leaves a fallback; one that always runs doesn't", async () => {
    const handler = (...lines: string[]) =>
      ["try:", '    v = dbutils.widgets.get("w")', "except Exception as e:", ...lines.map((line) => `    ${line}`), ""].join("\n");
    const cases: Array<[string, boolean]> = [
      [handler('if "x" in str(e):', "    raise", 'v = "dev"'), true],
      [handler("if strict:", "    raise", "else:", '    v = "dev"'), true],
      [handler("if True:", "    raise"), false],
      [handler("if (True):", "    log(e)", "    raise"), false],
      [handler("if strict:", "    raise", "else:", "    raise ValueError()"), false],
      [handler("if a:", "    raise", "elif b:", '    v = "dev"', "else:", "    raise"), true],
      [handler("log(e)", "raise"), false],
    ];
    for (const [source, guarded] of cases) {
      const [call] = (await pythonFacts(source)).calls;
      expect([source, call?.guarded === true]).toEqual([source, guarded]);
    }
  });

  test("an Exception name the file binds itself is not the builtin", async () => {
    const facts = await pythonFacts([
      "class Exception(ValueError):",
      "    pass",
      "try:",
      '    v = dbutils.widgets.get("w")',
      "except Exception:",
      '    v = "dev"',
      "",
    ].join("\n"));
    expect(facts.calls.find((call) => call.method === "get")?.guarded).toBeUndefined();
  });

  test("controls: try/except ending in raise, try/finally, reads inside except, or deferred def are not guarded", async () => {
    const facts = await pythonFacts([
      "try:",
      '    a = dbutils.widgets.get("reraised")',
      "except Exception as err:",
      "    print(err)",
      "    raise",
      "try:",
      '    b = dbutils.widgets.get("finally_only")',
      "finally:",
      "    cleanup()",
      "try:",
      "    pass",
      "except Exception:",
      '    c = dbutils.widgets.get("in_except")',
      "try:",
      "    def f():",
      '        return dbutils.widgets.get("in_def")',
      "except Exception:",
      "    pass",
      "",
    ].join("\n"));

    for (const call of facts.calls) {
      expect(call.guarded).toBeUndefined();
      expect("guarded" in call).toBe(false);
    }
  });

  test("contextlib.suppress with a catching exception guards reads in its body (#1001)", async () => {
    const facts = await pythonFacts([
      "import contextlib",
      "import contextlib as cl",
      "from contextlib import suppress",
      "from contextlib import suppress as quiet",
      "with contextlib.suppress(Exception):",
      '    a = dbutils.widgets.get("plain")',
      "with cl.suppress(ValueError, Py4JJavaError):",
      '    b = dbutils.widgets.get("alias_tuple")',
      "with suppress(BaseException):",
      '    c = dbutils.widgets.get("from_import")',
      "with open('f') as f, quiet(Exception):",
      '    d = dbutils.widgets.get("second_item")',
      "with suppress(ValueError):",
      '    e = dbutils.widgets.get("wrong_type")',
      "with suppress():",
      '    f = dbutils.widgets.get("nothing")',
      "with contextlib.suppress(Exception):",
      "    pass",
      'g = dbutils.widgets.get("after")',
      "with contextlib.suppress(Exception):",
      "    def h():",
      '        return dbutils.widgets.get("in_def")',
      "",
    ].join("\n"));
    expect(facts.calls.map((c) => [c.args[0]?.value, c.guarded])).toEqual([
      ["plain", true],
      ["alias_tuple", true],
      ["from_import", true],
      ["second_item", true],
      ["wrong_type", undefined],
      ["nothing", undefined],
      ["after", undefined],
      ["in_def", undefined],
    ]);
  });

  test("suppress not imported from contextlib does not guard (#1001)", async () => {
    const facts = await pythonFacts([
      "from mylib import suppress",
      "with suppress(Exception):",
      '    a = dbutils.widgets.get("w")',
      "",
    ].join("\n"));
    expect(facts.calls[0]?.guarded).toBeUndefined();
  });

  test.each([
    ["a later import", "from contextlib import suppress\nfrom mylib import suppress\n"],
    ["a def", "from contextlib import suppress\ndef suppress(*errors):\n    return open('x')\n"],
    ["an import only inside a def", "def g():\n    from contextlib import suppress\nfrom mylib import suppress\n"],
  ])("suppress replaced by %s does not guard (#1001)", async (_label, head) => {
    const facts = await pythonFacts(`${head}with suppress(Exception):\n    a = dbutils.widgets.get("w")\n`);
    expect(facts.calls.find((c) => c.args[0]?.value === "w")?.guarded).toBeUndefined();
  });

  test("suppress with `as`, in brackets, or with a tuple of exceptions guards (#1001)", async () => {
    const facts = await pythonFacts([
      "import contextlib",
      "with contextlib.suppress(Exception) as s:",
      '    a = dbutils.widgets.get("as_target")',
      "with (contextlib.suppress(Exception)):",
      '    b = dbutils.widgets.get("brackets")',
      "with contextlib.suppress((ValueError, Exception)):",
      '    c = dbutils.widgets.get("tuple")',
      "with contextlib.suppress((ValueError, KeyError)):",
      '    d = dbutils.widgets.get("tuple_no_catch")',
      "",
    ].join("\n"));
    expect(facts.calls.map((c) => [c.args[0]?.value, c.guarded])).toEqual([
      ["as_target", true],
      ["brackets", true],
      ["tuple", true],
      ["tuple_no_catch", undefined],
    ]);
  });

  test("a read in a function is guarded when every call is in a guarded try (#1002)", async () => {
    const read = 'def read_limit():\n    return dbutils.widgets.get("w")\n';
    const guarded = async (code: string) => (await pythonFacts(code)).calls.find((c) => c.args[0]?.value === "w")?.guarded;
    // The issue's example, a chain of two functions, and a call under contextlib.suppress.
    expect(await guarded(`${read}try:\n    limit = read_limit()\nexcept Exception:\n    limit = "100"\n`)).toBe(true);
    expect(await guarded(`${read}def outer():\n    return read_limit()\ntry:\n    a = outer()\nexcept Exception:\n    pass\n`)).toBe(true);
    expect(await guarded(`import contextlib\n${read}with contextlib.suppress(Exception):\n    a = read_limit()\n`)).toBe(true);
  });

  test.each([
    ["one unguarded call", "try:\n    a = read_limit()\nexcept Exception:\n    pass\nb = read_limit()\n"],
    ["never called", ""],
    ["passed around", "try:\n    a = read_limit()\nexcept Exception:\n    pass\nhandlers = [read_limit]\n"],
    ["an except that doesn't catch it", "try:\n    a = read_limit()\nexcept ValueError:\n    pass\n"],
    ["a call in the except handler", "try:\n    x = 1\nexcept Exception:\n    a = read_limit()\n"],
    ["a call through an unguarded outer function", "def outer():\n    return read_limit()\na = outer()\n"],
    ["a name rebound later", "try:\n    a = read_limit()\nexcept Exception:\n    pass\nread_limit = None\n"],
  ])("a read in a function keeps the warning with %s (#1002)", async (_label, tail) => {
    const facts = await pythonFacts(`def read_limit():\n    return dbutils.widgets.get("w")\n${tail}`);
    expect(facts.calls.find((c) => c.args[0]?.value === "w")?.guarded).toBeUndefined();
  });

  test.each([
    ["async", 'async def read_limit():\n    return dbutils.widgets.get("w")\n'],
    ["a generator", 'def read_limit():\n    yield dbutils.widgets.get("w")\n'],
    ["decorated", 'import functools\n@functools.cache\ndef read_limit():\n    return dbutils.widgets.get("w")\n'],
  ])("a function that is %s is not followed (#1002)", async (_label, definition) => {
    const facts = await pythonFacts(`${definition}try:\n    a = read_limit()\nexcept Exception:\n    pass\n`);
    expect(facts.calls.find((c) => c.args[0]?.value === "w")?.guarded).toBeUndefined();
  });

  test("marks reads guarded by literal getAll() checks and tags direct getAll() with literalMembershipOnly", async () => {
    const facts = await pythonFacts([
      'if "env" in dbutils.widgets.getAll():',
      '    env = dbutils.widgets.get("env")',
      'if "region" in dbutils.widgets.getAll().keys():',
      '    region = dbutils.widgets.get("region")',
      "",
    ].join("\n"));

    expect(facts.calls.map((c) => [c.method, c.args[0]?.value ?? null, c.guarded, c.literalMembershipOnly])).toEqual([
      ["getAll", null, undefined, true],
      ["get", "env", true, undefined],
      ["getAll", null, undefined, true],
      ["get", "region", true, undefined],
    ]);
  });

  test("handles if/elif/else negated getAll() guards across alternatives", async () => {
    const facts = await pythonFacts([
      'if "env" not in dbutils.widgets.getAll():',
      '    env = "dev"',
      "elif flag:",
      '    env = "staging"',
      "else:",
      '    env = dbutils.widgets.get("env")',
      "if other:",
      "    pass",
      'elif "tier" not in dbutils.widgets.getAll():',
      '    tier = "free"',
      "else:",
      '    tier = dbutils.widgets.get("tier")',
      "if cond:",
      "    pass",
      'elif "mode" in dbutils.widgets.getAll():',
      '    mode = dbutils.widgets.get("mode")',
      "",
    ].join("\n"));

    const gets = facts.calls.filter((c) => c.method === "get");
    expect(gets.map((c) => [c.args[0]?.value, c.guarded])).toEqual([
      ["env", true],
      ["tier", true],
      ["mode", true],
    ]);
  });

  test("control: positive if guard does not guard elif or else, and other widget name does not guard", async () => {
    const facts = await pythonFacts([
      'if "env" in dbutils.widgets.getAll():',
      '    ok = dbutils.widgets.get("env")',
      "elif flag:",
      '    bad_elif = dbutils.widgets.get("env")',
      "else:",
      '    bad_else = dbutils.widgets.get("env")',
      'if "other" in dbutils.widgets.getAll():',
      '    wrong_name = dbutils.widgets.get("env")',
      "",
    ].join("\n"));

    const gets = facts.calls.filter((c) => c.method === "get");
    expect(gets.map((c) => c.guarded)).toEqual([true, undefined, undefined, undefined]);
  });

  test("handles compound boolean, not, ternary, and short-circuit getAll() guards", async () => {
    const facts = await pythonFacts([
      'if "a" in dbutils.widgets.getAll() and flag:',
      '    dbutils.widgets.get("a")',
      'if not ("b" not in dbutils.widgets.getAll()):',
      '    dbutils.widgets.get("b")',
      'if "c" not in dbutils.widgets.getAll() or not flag:',
      "    pass",
      "else:",
      '    dbutils.widgets.get("c")',
      'if "d" in dbutils.widgets.getAll() or flag:',
      '    dbutils.widgets.get("d")',
      'e = dbutils.widgets.get("e") if "e" in dbutils.widgets.getAll() else "x"',
      'f = "x" if "f" not in dbutils.widgets.getAll() else dbutils.widgets.get("f")',
      'g = "g" in dbutils.widgets.getAll() and dbutils.widgets.get("g")',
      'h = "h" not in dbutils.widgets.getAll() or dbutils.widgets.get("h")',
      "",
    ].join("\n"));

    const gets = facts.calls.filter((c) => c.method === "get");
    expect(gets.map((c) => [c.args[0]?.value, c.guarded])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", undefined],
      ["e", true],
      ["f", true],
      ["g", true],
      ["h", true],
    ]);
  });

  test("tracks variable-bound getAll() and clears on reassignment or parameter shadowing", async () => {
    const facts = await pythonFacts([
      "w = dbutils.widgets",
      "all_w = w.getAll()",
      'if "env" in all_w:',
      '    dbutils.widgets.get("env")',
      "keys = all_w.keys()",
      'if "region" in keys:',
      '    dbutils.widgets.get("region")',
      "all_w = {}",
      'if "after_reassign" in all_w:',
      '    dbutils.widgets.get("after_reassign")',
      "def helper(all_w):",
      '    if "param" in all_w:',
      '        return dbutils.widgets.get("param")',
      "if var_name in dbutils.widgets.getAll():",
      '    dbutils.widgets.get("dyn")',
      "",
    ].join("\n"));

    const getAlls = facts.calls.filter((c) => c.method === "getAll");
    expect(getAlls.map((c) => c.literalMembershipOnly)).toEqual([undefined, undefined]);

    const gets = facts.calls.filter((c) => c.method === "get");
    expect(gets.map((c) => [c.args[0]?.value, c.guarded])).toEqual([
      ["env", true],
      ["region", true],
      ["after_reassign", undefined],
      ["param", undefined],
      ["dyn", undefined],
    ]);
  });
});

describe("passesWidgetsOffset (Item 8)", () => {
  test("records the offset of the handed-on widgets expression and omits when false", async () => {
    const clean = await pythonFacts('x = dbutils.widgets.get("a")\n');
    expect(clean.passesWidgets).toBe(false);
    expect(clean.passesWidgetsOffset).toBeUndefined();
    expect("passesWidgetsOffset" in clean).toBe(false);

    const code = 'dbutils.widgets.text("a", "")\nload(widgets=dbutils.widgets)\n';
    const passed = await pythonFacts(code);
    expect(passed.passesWidgets).toBe(true);
    expect(passed.passesWidgetsOffset).toBe(code.indexOf("dbutils.widgets", code.indexOf("load")));

    const withDeadFirst = await pythonFacts("if False:\n    helper(dbutils.widgets)\ndef f():\n    return dbutils.widgets.get\n");
    expect(withDeadFirst.passesWidgets).toBe(true);
    expect(withDeadFirst.passesWidgetsOffset).toBe(
      "if False:\n    helper(dbutils.widgets)\ndef f():\n    return ".length,
    );
  });
});


describe("widget guard evidence", () => {
  test("dead or deferred dictionary mutation does not invalidate a live membership guard", async () => {
    const facts = await pythonFacts([
      "widgets = dbutils.widgets.getAll()",
      "if False:",
      '    widgets["env"] = "dev"',
      "def unused():",
      '    widgets["env"] = "dev"',
      'if "env" in widgets:',
      '    value = dbutils.widgets.get("env")',
    ].join("\n"));
    expect(facts.calls.find((call) => call.method === "get")?.guarded).toBe(true);
  });

  test("a shadowed Exception name is not proof of a broad fallback", async () => {
    const facts = await pythonFacts([
      "Exception = ValueError",
      "try:",
      '    value = dbutils.widgets.get("env")',
      "except Exception:",
      '    value = "dev"',
    ].join("\n"));
    expect(facts.calls.find((call) => call.method === "get")?.guarded).toBeUndefined();
  });
});
