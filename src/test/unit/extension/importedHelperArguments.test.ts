import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { detectWidgetUsageInFile } from "../../../bundle/taskFileDetections.js";

// #1083: an imported helper reads the widget its caller names, `dbutils.widgets.get(name)`.
// The name written out where the notebook calls it counts as a read; a name built at run time
// does not, so the unused-parameter note stays for it.
const HEADER = "# Databricks notebook source\n";
const SDK = "from databricks.sdk.runtime import dbutils\n";
const GET_WIDGET = `${SDK}
def get_widget(name, default=None):
    try:
        return dbutils.widgets.get(name)
    except Exception:
        return default
`;

describe("an imported helper that takes the widget name as an argument (#1083)", () => {
  let dir: string;
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "dbi-helper-args-")); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  async function reads(notebook: string, files: Record<string, string>): Promise<string[]> {
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await fs.writeFile(path.join(dir, name), text);
    }
    const file = path.join(dir, "main.py");
    await fs.writeFile(file, HEADER + notebook + "\n");
    return (await detectWidgetUsageInFile(file)).importedReadNames.sort();
  }

  test.each([
    ["by position", 'from widgets import get_widget\nenv = get_widget("env", "dev")', { "widgets.py": GET_WIDGET }, ["env"]],
    ["by keyword", 'from widgets import get_widget\nenv = get_widget(default="dev", name="env")', { "widgets.py": GET_WIDGET }, ["env"]],
    ["under another name", 'from widgets import get_widget as gw\nenv = gw("env")', { "widgets.py": GET_WIDGET }, ["env"]],
    ["through the module", 'import widgets\nenv = widgets.get_widget("env")', { "widgets.py": GET_WIDGET }, ["env"]],
    ["through an aliased module", 'import widgets as w\nenv = w.get_widget("env")', { "widgets.py": GET_WIDGET }, ["env"]],
    ["from a package", 'from pkg.widgets import get_widget\nenv = get_widget("env")', { "pkg/__init__.py": "", "pkg/widgets.py": GET_WIDGET }, ["env"]],
    ["through a dotted package path", 'import pkg.widgets\nenv = pkg.widgets.get_widget("env")', { "pkg/__init__.py": "", "pkg/widgets.py": GET_WIDGET }, ["env"]],
    ["several calls", 'from widgets import get_widget\nenv = get_widget("env")\nday = get_widget("day")', { "widgets.py": GET_WIDGET }, ["day", "env"]],
    ["called inside its own module", "import settings", { "settings.py": `${GET_WIDGET}\nENV = get_widget("env")\n` }, ["env"]],
    [
      "through DBUtils(spark), name second",
      'from widgets import get_widget\nenv = get_widget(spark, "env")',
      { "widgets.py": "from pyspark.dbutils import DBUtils\n\ndef get_widget(spark, name):\n    return DBUtils(spark).widgets.get(name)\n" },
      ["env"],
    ],
    ["keyword-only, passed by keyword", 'from widgets import get_widget\nenv = get_widget(name="env")', { "widgets.py": `${SDK}\ndef get_widget(*, name):\n    return dbutils.widgets.get(name)\n` }, ["env"]],
  ])("counts the name %s", async (_case, notebook, files, expected) => {
    expect(await reads(notebook, files)).toEqual(expected);
  });

  test.each([
    ["a name held in a variable", 'from widgets import get_widget\nkey = "env"\nenv = get_widget(key)', { "widgets.py": GET_WIDGET }],
    ["an f-string with a value in it", 'from widgets import get_widget\nenv = get_widget(f"{prefix}_env")', { "widgets.py": GET_WIDGET }],
    ["a helper whose module has no dbutils", 'from widgets import get_widget\nenv = get_widget("env")', { "widgets.py": "def get_widget(name):\n    return dbutils.widgets.get(name)\n" }],
    ["a helper that changes the name first", 'from widgets import get_widget\nenv = get_widget("env")', { "widgets.py": `${SDK}\ndef get_widget(name):\n    name = name.upper()\n    return dbutils.widgets.get(name)\n` }],
    ["a method, not a plain function", 'from widgets import W\nenv = W().get("env")', { "widgets.py": `${SDK}\nclass W:\n    def get(self, name):\n        return dbutils.widgets.get(name)\n` }],
    ["a keyword-only name passed by position", 'from widgets import get_widget\nenv = get_widget("env")', { "widgets.py": `${SDK}\ndef get_widget(*, name):\n    return dbutils.widgets.get(name)\n` }],
    ["a call under if False", 'from widgets import get_widget\nif False:\n    env = get_widget("env")', { "widgets.py": GET_WIDGET }],
    ["another function of the same module", 'from widgets import other\nenv = other("env")', { "widgets.py": `${GET_WIDGET}\ndef other(name):\n    return name\n` }],
    ["a module the import doesn't run", 'import flat.widgets\nenv = flat.widgets.get_widget("env")', { "flat.py": "", "flat/widgets.py": GET_WIDGET }],
  ])("does not count %s", async (_case, notebook, files) => {
    expect(await reads(notebook, files)).toEqual([]);
  });

  test("a helper that reads a written-out name still counts that name only", async () => {
    const literal = `${SDK}\ndef get_env(name="ignored"):\n    return dbutils.widgets.get("env")\n`;
    expect(await reads('from widgets import get_env\nenv = get_env("day")', { "widgets.py": literal })).toEqual(["env"]);
  });
});
