import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPipelineDataFlow, createdCount, dataFlowColumns, dataFlowLanguages, dataFlowSummary } from "../../../bundle/pipelineDataFlow.js";
import { readPipelinePython } from "../../../bundle/pipelinePython.js";
import { readPipelineSql } from "../../../bundle/pipelineSql.js";

// How a pipeline's Python names its tables and its inputs (#437), collected from public
// repositories and written small. What is asked of each: a table or an input is either named
// right, or shown as code, or the reader says there may be more. Never nothing at all.
let folder: string;
beforeAll(() => { folder = mkdtempSync(path.join(os.tmpdir(), "pipeline-python-")); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

interface Case {
  name: string;
  files: Record<string, string>;
  /** What the code really creates or reads. */
  real: string[];
  /** What the reader has to name. */
  known: string[];
  /** Says there may be more although every name is known: the file doesn't parse, or which function runs isn't known. */
  alsoSaysMore?: true;
}

let count = 0;
async function read(files: Record<string, string>, configuration: Record<string, string> = { env: "dev" }) {
  const root = path.join(folder, String(count++));
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const found = await readPipelinePython([path.join(root, "main.py")], configuration);
  const all = found.files.map((each) => each.result);
  return {
    root,
    modules: found.modules.map((file) => path.relative(root, file).split(path.sep).join("/")),
    datasets: all.flatMap((each) => each.datasets),
    reads: all.flatMap((each) => each.reads),
    flowTargets: all.flatMap((each) => each.flowTargets),
    unread: all.flatMap((each) => each.unread),
    mayCreateMore: all.some((each) => each.mayCreateMore),
  };
}

const CREATED: Case[] = [
  {
    name: "default name",
    files: {
      "main.py": "import dlt\n@dlt.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "default name, called",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.materialized_view()\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "literal name",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table(name='x.a', comment='c')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["x.a"],
    known: ["x.a"],
  },
  {
    name: "positional name",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndp.create_streaming_table('a')\n@dp.append_flow(target='a')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "constant",
    files: {
      "main.py": "from pyspark import pipelines as dp\nT='a'\n@dp.table(name=T)\ndef f():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "imported constant",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom names import T\n@dp.table(name=T)\ndef f():\n    return spark.range(1)\n",
      "names.py": "T='a'\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "module constant",
    files: {
      "main.py": "from pyspark import pipelines as dp\nimport names\n@dp.table(name=names.T)\ndef f():\n    return spark.range(1)\n",
      "names.py": "T='a'\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "constant set twice",
    files: {
      "main.py": "from pyspark import pipelines as dp\nT='a'\nT='b'\n@dp.table(name=T)\ndef f():\n    return spark.range(1)\n",
    },
    real: ["b"],
    known: [],
  },
  {
    name: "setting",
    files: {
      "main.py": "from pyspark import pipelines as dp\ns=spark.conf.get('env')\n@dp.table(name=f'{s}_a')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["dev_a"],
    known: ["dev_a"],
  },
  {
    name: "setting, not in the bundle",
    files: {
      "main.py": "from pyspark import pipelines as dp\ns=spark.conf.get('nope')\n@dp.table(name=f'{s}_a')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["?_a"],
    known: [],
  },
  {
    name: "loop",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfor t in ['a','b']:\n  @dp.table(name=t)\n  def f(t=t):\n    return spark.range(1)\n",
    },
    real: ["a", "b"],
    known: [],
  },
  {
    name: "loop, default name",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfor t in ['a','b']:\n  def f():\n    return spark.range(1)\n  dp.table(name=t)(f)\n",
    },
    real: ["a", "b"],
    known: [],
  },
  {
    name: "factory, same file",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef make(t):\n  @dp.table(name=t)\n  def f():\n    return spark.range(1)\nmake('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "factory, local module",
    files: {
      "main.py": "from h import make\nmake('a')\n",
      "h.py": "from pyspark import pipelines as dp\ndef make(t):\n  @dp.table(name=t)\n  def f():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "own decorator, same file",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef bronze(fn):\n  return dp.table(name='bronze_'+fn.__name__)(fn)\n@bronze\ndef a():\n    return spark.range(1)\n",
    },
    real: ["bronze_a"],
    known: [],
  },
  {
    name: "own decorator, local module",
    files: {
      "main.py": "from lib.deco import bronze\n@bronze\ndef a():\n    return spark.range(1)\n",
      "lib/deco.py": "from pyspark import pipelines as dp\ndef bronze(fn):\n  return dp.table(name='bronze_'+fn.__name__)(fn)\n",
    },
    real: ["bronze_a"],
    known: [],
  },
  {
    name: "own decorator, package",
    files: {
      "main.py": "from acme_pipelines import bronze\n@bronze\ndef a():\n    return spark.range(1)\n",
    },
    real: ["bronze_a"],
    known: [],
  },
  {
    name: "own decorator beside a normal table, package",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom acme_pipelines import bronze\n@dp.table\ndef b():\n    return spark.range(1)\n@bronze(cat='x')\ndef a():\n    return spark.range(1)\n",
    },
    real: ["b", "bronze_a"],
    known: ["b"],
  },
  {
    name: "class, local",
    files: {
      "main.py": "from h import P\nP(spark).run()\n",
      "h.py": "from pyspark import pipelines as dp\nclass P:\n  def __init__(self,s): self.s=s\n  def run(self):\n    dp.create_streaming_table(name=self.n)\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "class, package",
    files: {
      "main.py": "import acme.flow as fl\np=fl.P(spark)\np.run()\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "base class, package",
    files: {
      "main.py": "from acme import Base\nclass A(Base):\n  name='a'\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "module handed over",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom h import make\nmake(dp)\n",
      "h.py": "def make(d):\n  @d.table\n  def a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "module kept on self",
    files: {
      "main.py": "import dlt\nclass P:\n  def __init__(self): self.d=dlt\n  def run(self):\n    self.d.create_streaming_table('a')\nP().run()\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "getattr",
    files: {
      "main.py": "from pyspark import pipelines as dp\ngetattr(dp,'table')(name='a')(lambda: spark.range(1))\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "kept function",
    files: {
      "main.py": "from pyspark import pipelines as dp\nt=dp.table\n@t\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "partial",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom functools import partial\nt=partial(dp.table, comment='c')\n@t(name='a')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "exec",
    files: {
      "main.py": "from pyspark import pipelines as dp\nexec(open('x.py').read())\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "import by name",
    files: {
      "main.py": "import importlib\nfor m in ['a']: importlib.import_module('tables.'+m)\n",
      "tables/a.py": "from pyspark import pipelines as dp\n@dp.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "config loop",
    files: {
      "main.py": "from pyspark import pipelines as dp\nimport json\nfor c in json.load(open('t.json')):\n  dp.create_streaming_table(name=c['name'])\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "star import of dlt",
    files: {
      "main.py": "from dlt import *\n@table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "direct import",
    files: {
      "main.py": "from pyspark.pipelines import table as t\n@t(name='a')\ndef f():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "full module path",
    files: {
      "main.py": "import pyspark.pipelines\n@pyspark.pipelines.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "tables in an imported module",
    files: {
      "main.py": "import tables.orders\n",
      "tables/orders.py": "from pyspark import pipelines as dp\n@dp.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "relative import",
    files: {
      "main.py": "from pkg import go\n",
      "pkg/__init__.py": "from .t import go\n",
      "pkg/t.py": "from pyspark import pipelines as dp\n@dp.table\ndef a():\n    return spark.range(1)\ndef go(): pass\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "import path changed",
    files: {
      "main.py": "import sys\nsys.path.append('/Workspace/shared')\nfrom sharedlib import make\nmake('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "module passed on by a local file",
    files: {
      "main.py": "from common import dp\n@dp.table\ndef a():\n    return spark.range(1)\n",
      "common.py": "from pyspark import pipelines as dp\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "module passed on, star",
    files: {
      "main.py": "from common import *\n@dp.table\ndef a():\n    return spark.range(1)\n",
      "common.py": "from pyspark import pipelines as dp\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "module passed on by another name",
    files: {
      "main.py": "from common import pl\n@pl.table\ndef a():\n    return spark.range(1)\n",
      "common.py": "import dlt as pl\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "module as an attribute",
    files: {
      "main.py": "import common\n@common.dp.table\ndef a():\n    return spark.range(1)\n",
      "common.py": "from pyspark import pipelines as dp\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "own decorator passed on by a local file",
    files: {
      "main.py": "from common import bronze\n@bronze\ndef a():\n    return spark.range(1)\n",
      "common.py": "from acme import bronze\n",
    },
    real: ["bronze_a"],
    known: [],
  },
  {
    name: "package star import",
    files: {
      "main.py": "from acme import *\n@bronze\ndef a():\n    return spark.range(1)\n",
    },
    real: ["bronze_a"],
    known: [],
  },
  {
    name: "lambda table",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndp.table(name='a')(lambda: spark.range(1))\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "import guarded by try",
    files: {
      "main.py": "try:\n  import dlt\nexcept ImportError:\n  dlt=None\n@dlt.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "framework in the databricks namespace",
    files: {
      "main.py": "layer=spark.conf.get('layer','x')\nfrom databricks.labs.meta.flow import P\nP.go(spark, layer)\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "framework, imported whole",
    files: {
      "main.py": "import databricks.labs.meta as m\nm.go(spark)\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "framework, from the shared name",
    files: {
      "main.py": "from databricks import labs\nlabs.meta.go(spark)\n",
    },
    real: ["?"],
    known: [],
  },
  {
    name: "module by name",
    files: {
      "main.py": "d=__import__('dlt')\n@d.table\ndef a():\n    return spark.range(1)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "name in a dictionary",
    files: {
      "main.py": "from pyspark import pipelines as dp\nT={'a':'x'}\n@dp.table(name=T['a'])\ndef f():\n    return spark.range(1)\n",
    },
    real: ["x"],
    known: [],
  },
  {
    name: "name built with format",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table(name='{}_a'.format('x'))\ndef f():\n    return spark.range(1)\n",
    },
    real: ["x_a"],
    known: [],
  },
  {
    name: "arguments unpacked",
    files: {
      "main.py": "from pyspark import pipelines as dp\no={'name':'x'}\n@dp.table(**o)\ndef f():\n    return spark.range(1)\n",
    },
    real: ["x"],
    known: [],
  },
  {
    name: "commented out",
    files: {
      "main.py": "from pyspark import pipelines as dp\n# @dp.table\n# def a(): pass\n'''\n@dp.table\ndef b(): pass\n'''\n@dp.table\ndef c():\n    return spark.range(1)\n",
    },
    real: ["c"],
    known: ["c"],
  },
  {
    name: "broken file",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef a(:\n",
    },
    real: ["a"],
    known: ["a"],
    alsoSaysMore: true,
  },
];

const READ: Case[] = [
  {
    name: "direct",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.read.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "stream",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.readStream.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "short form",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "dlt.read",
    files: {
      "main.py": "import dlt\n@dlt.table\ndef t():\n  return dlt.read('a').join(dlt.read_stream('b'),'id')\n",
    },
    real: ["a", "b"],
    known: ["a", "b"],
  },
  {
    name: "with format",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.read.format('delta').option('x',1).table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "path",
    files: {
      "main.py": "from pyspark import pipelines as dp\nP='/Volumes/x'\n@dp.table\ndef t():\n  return spark.readStream.format('cloudFiles').load(P)\n",
    },
    real: ["/Volumes/x"],
    known: ["/Volumes/x"],
  },
  {
    name: "helper, same file",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef src():\n  return spark.read.table('a')\n@dp.table\ndef t():\n  return src()\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "helper, name passed in",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef src(n):\n  return spark.read.table(n)\n@dp.table\ndef t():\n  return src('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "helper, other file",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom h import src\n@dp.table\ndef t():\n  return src()\n",
      "h.py": "def src():\n  return spark.read.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "helper of a helper",
    files: {
      "main.py": "from pyspark import pipelines as dp\nimport h\n@dp.table\ndef t():\n  return h.src()\n",
      "h.py": "from g import deep\ndef src():\n  return deep()\n",
      "g.py": "def deep(s=None):\n  return spark.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "helper, package",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom acme import src\n@dp.table\ndef t():\n  return src('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "helper, package, star",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom acme import *\n@dp.table\ndef t():\n  return src('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "spark by another name",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom h import src\n@dp.table\ndef t():\n  return src(spark)\n",
      "h.py": "def src(s):\n  return s.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "session on self",
    files: {
      "main.py": "from pyspark import pipelines as dp\nclass R:\n  def get(self):\n    return self.spark.read.table('a')\nr=R()\n@dp.table\ndef t():\n  return r.get()\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "class in another file",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom h import R\n@dp.table\ndef t():\n  return R(spark).get('a')\n",
      "h.py": "class R:\n  def __init__(self,s): self.s=s\n  def get(self,n):\n    return self.s.read.table(n)\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "method calls method",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom h import R\nr=R(spark)\n@dp.table\ndef t():\n  return r.get()\n",
      "h.py": "class R:\n  def get(self):\n    return self._load()\n  def _load(self):\n    return self.s.read.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "reader kept",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  rd=spark.read\n  return rd.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "stream reader kept",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  rd=spark.readStream.format('cloudFiles')\n  return rd.load('/Volumes/x')\n",
    },
    real: ["/Volumes/x"],
    known: ["/Volumes/x"],
  },
  {
    name: "function kept",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  tb=spark.table\n  return tb('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "getattr",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return getattr(spark,'table')('a')\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "loop of tables",
    files: {
      "main.py": "from pyspark import pipelines as dp\nL=['a','b']\n@dp.table\ndef t():\n  from functools import reduce\n  return reduce(lambda x,y:x.union(y),[spark.table(n) for n in L])\n",
    },
    real: ["a", "b"],
    known: [],
  },
  {
    name: "table read at the top",
    files: {
      "main.py": "from pyspark import pipelines as dp\nref=spark.read.table('a')\n@dp.table\ndef t():\n  return ref.limit(1)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "SQL text",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.sql('SELECT * FROM a')\n",
    },
    real: ["SELECT * FROM a"],
    known: ["SELECT * FROM a"],
  },
  {
    name: "SQL text, built",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.sql(f'SELECT * FROM {x()}')\n",
    },
    real: ["SELECT * FROM ?"],
    known: [],
  },
  {
    name: "SQL text in a constant",
    files: {
      "main.py": "from pyspark import pipelines as dp\nQ='SELECT * FROM a'\n@dp.table\ndef t():\n  return spark.sql(Q)\n",
    },
    real: ["SELECT * FROM a"],
    known: ["SELECT * FROM a"],
  },
  {
    name: "DeltaTable",
    files: {
      "main.py": "from pyspark import pipelines as dp\nfrom delta.tables import DeltaTable\n@dp.table\ndef t():\n  return DeltaTable.forName(spark,'a').toDF()\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "function passed in",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef make(fn):\n  @dp.table(name='t')\n  def t():\n    return fn()\nmake(lambda: spark.table('a'))\n",
    },
    real: ["a"],
    known: [],
  },
  {
    name: "function in a dictionary",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef x(): return spark.table('a')\nF={'t':x}\n@dp.table\ndef t():\n  return F['t']()\n",
    },
    real: ["a"],
    known: ["a"],
    alsoSaysMore: true,
  },
  {
    name: "nested function",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  def inner():\n    return spark.table('a')\n  return inner()\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "lambda table",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndp.table(name='t')(lambda: spark.table('a'))\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "function wrapped later",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndef f(): return spark.table('a')\ndp.table(name='t')(f)\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "flow",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndp.create_streaming_table('t')\n@dp.append_flow(target='t')\ndef f():\n  return spark.readStream.table('a')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "cdc",
    files: {
      "main.py": "from pyspark import pipelines as dp\ndp.create_streaming_table('t')\ndp.create_auto_cdc_flow(target='t',source='a',keys=['id'],sequence_by='s')\n",
    },
    real: ["a"],
    known: ["a"],
  },
  {
    name: "jdbc",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.read.jdbc(url='u',table='a')\n",
    },
    real: ["jdbc"],
    known: ["jdbc"],
  },
  {
    name: "kafka",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.readStream.format('kafka').options(**o).load()\n",
    },
    real: ["kafka"],
    known: ["kafka"],
  },
  {
    name: "no input at all",
    files: {
      "main.py": "from pyspark import pipelines as dp\n@dp.table\ndef t():\n  return spark.range(5)\n",
    },
    real: [],
    known: [],
  },
];

describe("the tables a pipeline's Python creates", () => {
  test.each(CREATED)("$name", async ({ files, real, known, alsoSaysMore }) => {
    const found = await read(files);
    const names = found.datasets.filter((dataset) => !dataset.nameAtRunTime).map((dataset) => dataset.name);
    expect(real).toEqual(expect.arrayContaining(names));
    expect(names).toEqual(expect.arrayContaining(known));
    // Anything it couldn't name is said, and nothing is said when it named everything.
    expect(Boolean(found.mayCreateMore)).toBe(Boolean(alsoSaysMore) || !real.every((name) => names.includes(name)));
  });
});

describe("what a pipeline's Python table reads", () => {
  test.each(READ)("$name", async ({ files, real, known, alsoSaysMore }) => {
    const found = await read(files, {});
    const names = found.reads.filter((each) => !each.nameAtRunTime).map((each) => each.source.replace(/^files:/, ""));
    const inQuery = (text: string) => /FROM (\w+)$/.exec(text)?.[1] ?? text;
    expect(real.map(inQuery)).toEqual(expect.arrayContaining(names));
    expect(names).toEqual(expect.arrayContaining(known.map(inQuery)));
    const saysMore = found.reads.some((each) => each.nameAtRunTime) || [...found.datasets, ...found.flowTargets].some((each) => each.mayReadMore);
    expect(saysMore).toBe(Boolean(alsoSaysMore) || !real.map(inQuery).every((name) => names.includes(name)));
  });
});

const DP = "from pyspark import pipelines as dp\n";
const table = (body: string, name = "t") => `@dp.table\ndef ${name}():\n  return ${body}\n`;
const reads = (found: Awaited<ReturnType<typeof read>>) => found.reads.map((each) => `${each.target} < ${each.source}${each.nameAtRunTime ? " (run time)" : ""}`);

describe("names that are only set at run time", () => {
  test("are shown as the code that sets them, with the parts that are known", async () => {
    const found = await read({ "main.py": `${DP}REGION = region_of(1)
for region in REGIONS:
  dp.create_streaming_table(f"orders_{region}")
for entry in ENTRIES:
  dp.create_streaming_table(name=entry["target"])
dp.create_streaming_table("sales." + layer() + ".orders")
dp.create_streaming_table(name=f"{spark.conf.get('env')}_{spark.conf.get('nope', 'x')}")
` });
    expect(found.datasets.map((each) => [each.name, each.nameAtRunTime ?? false])).toEqual([
      ["orders_{region}", "part"],
      ['entry["target"]', "all"],
      ["sales.{layer()}.orders", "part"],
      ["dev_x", false],
    ]);
  });

  test("a name set again closer by is not the constant of the same name", async () => {
    const found = await read({ "main.py": `${DP}name = "orders"
def make(name):
  @dp.table(name=name)
  def f():
    return spark.range(1)
def again():
  name = "customers"
  dp.create_streaming_table(name)
class Settings:
  name = "not_this_one"
dp.create_streaming_table(name)
` });
    expect(found.datasets.map((each) => `${each.name}${each.nameAtRunTime ? " (run time)" : ""}`).sort()).toEqual(["customers", "name (run time)", "orders"]);
  });

  test("the same name in one function is the same table; in another it isn't", async () => {
    const found = await read({ "main.py": `${DP}def make(name):
  dp.create_streaming_table(name)
  @dp.append_flow(target=name)
  def f():
    return spark.readStream.table("raw")
def other(name):
  @dp.append_flow(target=name)
  def g():
    return spark.readStream.table("raw")
` });
    const [created] = found.datasets;
    const [same, different] = found.flowTargets;
    expect(created!.refs).toContain(same!.ref);
    expect(created!.refs).not.toContain(different!.ref);
  });

  test("a flow into a table whose name can't be followed is listed", async () => {
    const found = await read({ "main.py": `${DP}for t in TABLES:
  @dp.append_flow(target=t["name"].lower())
  def f():
    return spark.readStream.table("raw")
` });
    expect(found.flowTargets).toEqual([]);
    expect(found.unread).toEqual([{ line: 3, reason: 'a flow into a table named at run time: t["name"].lower()', text: 't["name"].lower()' }]);
  });
});

describe("what each function makes", () => {
  test("kinds", async () => {
    const found = await read({ "main.py": `import dlt
${DP}@dp.materialized_view
def mv():
  return spark.range(1)
@dp.temporary_view
def tv():
  return spark.range(1)
@dp.table(private=True)
def hidden():
  return spark.readStream.table("x")
@dlt.table(temporary=True)
def older():
  return dlt.read("mv")
dp.create_sink("events", "kafka", {})
dp.create_auto_router(name="split")
@dp.foreach_batch_sink(name="batches")
def write(df, batch_id):
  pass
dlt.create_target_table("oldest")
` });
    expect(found.datasets.map((each) => `${each.name}: ${each.kind}${each.pipelineOnly ? ", pipeline only" : ""}`).sort()).toEqual([
      "batches: sink",
      "events: sink",
      "hidden: streaming_table, pipeline only",
      "mv: materialized_view",
      "older: table, pipeline only",
      "oldest: streaming_table",
      "split: router",
      "tv: view, pipeline only",
    ]);
    expect(found.mayCreateMore).toBe(false);
  });

  test("a function given to the decorator itself", async () => {
    const found = await read({ "main.py": `${DP}def orders():
  return spark.table("raw")
dp.table(orders)
` });
    expect(found.datasets.map((each) => each.name)).toEqual(["orders"]);
    expect(reads(found)).toEqual(["orders < raw"]);
  });

  test("CDC, with a source by name, by function and from a snapshot function", async () => {
    const found = await read({ "main.py": `import dlt
dlt.create_streaming_table("a")
dlt.apply_changes(target="a", source="a_raw", keys=["id"], sequence_by="s")
dlt.create_streaming_table("b")
def versions(latest):
  return spark.read.table("b_raw"), 1
dlt.apply_changes_from_snapshot(target="b", source=versions, keys=["id"])
dlt.create_streaming_table("c")
dlt.apply_changes("c", pick(), ["id"], "s")
` });
    expect(reads(found)).toEqual(["a < a_raw", "b < b_raw"]);
    expect(found.flowTargets.map((each) => [each.name, each.mayReadMore])).toEqual([
      ["a", undefined], ["b", undefined], ["c", "reads a name set at run time: pick()"],
    ]);
  });

  test("LIVE. is the pipeline itself", async () => {
    const found = await read({ "main.py": `${DP}${table('spark.table("LIVE.orders")')}` });
    expect(reads(found)).toEqual(["t < orders"]);
  });
});

describe("what a table reads", () => {
  test.each([
    ["a comment", "/* daily */ SELECT * FROM a", ["a"]],
    ["a comment in a comment", "/* a /* b */ c */ SELECT * FROM a", ["a"]],
    ["line comments and brackets", "-- daily\\n  -- again\\n(SELECT * FROM a)", ["a"]],
    ["small letters", "with x as (select * from a) select * from x", ["a"]],
    ["another statement", "/* SELECT * FROM b */ DROP TABLE a", []],
    // Took minutes with one pattern for all of it: the time doubled with every pair.
    ["a long run of comment marks", `/*${"*//*".repeat(5_000)}`, []],
  ])("spark.sql with %s in front", async (_name, sql, reads) => {
    const found = await read({ "main.py": `${DP}@dp.table
def t():
  return spark.sql("${sql}")
` });
    expect(found.reads.map(({ source }) => source)).toEqual(reads);
    expect(found.datasets[0]!.mayReadMore).toEqual(reads.length > 0 ? undefined : "runs SQL that is set at run time or isn't a query");
  });

  test("spark.sql, through the SQL reader, with parts set at run time", async () => {
    const found = await read({ "main.py": `${DP}CATALOG = spark.conf.get("nope")
@dp.table
def t():
  return spark.sql(f"""
    -- FROM not_this_one
    WITH recent AS (SELECT * FROM {CATALOG}.sales.orders)
    SELECT * FROM recent JOIN STREAM(clicks) USING (id) JOIN {pick()} USING (id)
  """)
` });
    expect(reads(found).sort()).toEqual(["t < clicks", "t < {CATALOG}.sales.orders (run time)"].sort());
    expect(found.datasets[0]).toMatchObject({ kind: "streaming_table", mayReadMore: "reads a name set at run time: pick()" });
  });

  test("a temporary view the code makes for itself isn't an input", async () => {
    const found = await read({ "main.py": `${DP}@dp.table
def t():
  spark.table("orders").createOrReplaceTempView("recent")
  return spark.sql("SELECT * FROM recent")
` });
    expect(reads(found)).toEqual(["t < orders"]);
  });

  test("a function handed on by name", async () => {
    const found = await read({ "main.py": `${DP}import joins
from acme import mask
def add_customers(df):
  return df.join(spark.table("customers"), "id")
${table('spark.table("orders").transform(add_customers).transform(joins.add_products)')}${table('spark.table("orders").transform(mask)', "u")}`,
    "joins.py": 'def add_products(df):\n  return df.join(spark.table("products"), "id")\n' });
    expect(reads(found).sort()).toEqual(["t < customers", "t < orders", "t < products", "u < orders"]);
    expect(found.datasets.map((each) => each.mayReadMore)).toEqual([undefined, "calls acme, which isn't in the bundle"]);
  });

  test("a table read by a function at the top of the file", async () => {
    const found = await read({ "main.py": `${DP}def load():
  return spark.table("raw")
ref = load()
${table("ref.limit(1)")}` });
    expect(reads(found)).toEqual(["t < raw"]);
  });

  test("other packages' load, sql and table aren't Spark's", async () => {
    const found = await read({ "main.py": `${DP}import json, yaml
import pyspark.sql.functions as F
@dp.table
def t():
  settings = json.load(open("x")) or yaml.load("y")
  return spark.table("orders").withColumn("a", F.lit(1))
` });
    expect(reads(found)).toEqual(["t < orders"]);
    expect(found.datasets[0]!.mayReadMore).toBeUndefined();
  });

  test("a UDF, pyspark's functions by name and a function by another name", async () => {
    const found = await read({ "main.py": `${DP}import pyspark.sql.functions as F
def work(text):
  return text.unknown_method()
parse = F.udf(work, "string")
@F.udf("string")
def tidy(text):
  return text.unknown_method()
def raw():
  return spark.table("raw")
source = raw
@dp.table
def t():
  return source().withColumn("a", parse("b")).withColumn("c", getattr(F, "upper")("b")).withColumn("d", tidy("b")).mapInPandas(work, "a string")
` });
    expect(reads(found)).toEqual(["t < raw"]);
    expect(found.datasets[0]!.mayReadMore).toBeUndefined();
  });

  test("a pipeline function it doesn't know is said", async () => {
    const found = await read({ "main.py": `import dlt\n@dlt.table\ndef t():\n  return dlt.read_something("a")\n@dlt.table\ndef u():\n  return dlt.readStream("t")\n` });
    expect(found.datasets.map((each) => each.mayReadMore)).toEqual(["calls dlt.read_something, which can't be followed", undefined]);
    expect(reads(found)).toEqual(["u < t"]);
  });

  test("a read in another file keeps that file and line", async () => {
    const found = await read({ "main.py": `from lib.read import orders\n${DP}${table("orders()")}`, "lib/read.py": "\n\ndef orders():\n  return spark.table('raw')\n" });
    expect(found.reads).toEqual([expect.objectContaining({ source: "raw", line: 4, file: path.join(found.root, "lib", "read.py") })]);
    expect(found.modules).toEqual(["lib/read.py"]);
  });

  test("a package's code is said, once, with its name", async () => {
    const found = await read({ "main.py": `${DP}from acme.read import latest\n${table('latest("a").union(latest("b"))')}` });
    expect(found.datasets[0]!.mayReadMore).toBe("calls acme.read, which isn't in the bundle");
    // It fills a table that is on the page already, so it isn't listed as one more.
    expect(found.unread).toEqual([]);
  });
});

describe("one data flow from the files", () => {
  const flowOf = async (files: Record<string, string>, defaults: { catalog?: string; schema?: string } = {}, configuration = {}) => {
    const root = path.join(folder, String(count++));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    const found = await readPipelinePython(Object.keys(files).filter((name) => !name.includes("/")).map((name) => path.join(root, name)), configuration);
    const flow = buildPipelineDataFlow(found.files.map((each) => ({ ...each, python: true as const })), [], defaults);
    const name = new Map(flow.nodes.map((node) => [node.id, node.name]));
    return { ...flow, lines: flow.edges.map((edge) => `${name.get(edge.from)} -> ${name.get(edge.to)}`).sort() };
  };

  test("a read one typing mistake away from its own table, unless code may create that one (#1240)", async () => {
    const own = `${DP}@dp.table\ndef orders_clean():\n  return spark.range(1)\n`;
    const meant = async (text: string) => (await flowOf({ "main.py": own + text })).nodes.flatMap(({ name, mayMean }) => (mayMean ? [`${name} -> ${mayMean}`] : []));
    for (const reads of ['spark.read.table("orders_claen")', 'dp.read("orders_claen")', 'spark.read.table("LIVE.orders_claen")', 'spark.readStream.table("orders_claen")', 'spark.sql("SELECT * FROM orders_claen")']) {
      const report = `@dp.table\ndef report():\n  return ${reads}\n`;
      expect(await meant(report)).toEqual(["orders_claen -> orders_clean"]);
      expect(await meant(`${report}for t in tables():\n  @dp.table(name=t)\n  def each():\n    return spark.range(1)\n`)).toEqual([]);
      expect(await meant(`${report}import acme\nacme.build(spark)\n`)).toEqual([]);
    }
  });

  test("names made by a project function join, also from another file", async () => {
    const flow = await flowOf({
      "lib/names.py": "def silver(t):\n  return f'{spark.conf.get(\"c\")}.silver.{t}'\n",
      "a.py": `from lib.names import silver\n${DP}@dp.table(name=silver("orders"))\ndef orders():\n  return spark.table("raw")\n`,
      "b.py": `from lib.names import silver\n${DP}@dp.table\ndef report():\n  return spark.table(silver("orders"))\n@dp.table\ndef other():\n  return spark.table(silver("customers"))\n`,
    });
    expect(flow.lines).toEqual(["raw -> silver(\"orders\")", "silver(\"orders\") -> report"]);
    const node = (name: string) => flow.nodes.find((each) => each.name === name)!;
    expect(node("report").mayReadMore).toBeUndefined();
    expect(node("other").mayReadMore).toBe('reads a name set at run time: silver("customers")');
    expect(dataFlowSummary(flow, dataFlowColumns(flow))).toBe("2 tables and views, may create more · 1 outside source · 3 Python files · 2 steps");
  });

  test("a factory's create, flow and read of one name join; its box counts as no table", async () => {
    const flow = await flowOf({ "main.py": `${DP}def make(name):
  dp.create_streaming_table(name)
  @dp.append_flow(target=name)
  def fill():
    return spark.readStream.table(f"raw_{name}")
  @dp.materialized_view(name=f"{name}_daily")
  def daily():
    return spark.table(name)
for each in EACH:
  make(each)
` });
    expect(flow.lines).toEqual(["name -> {name}_daily", "raw_{name} -> name"]);
    expect(flow.nodes.map((node) => [node.name, node.nameAtRunTime])).toEqual([["{name}_daily", "part"], ["name", "all"], ["raw_{name}", "part"]]);
    expect(createdCount(flow)).toBe(0);
    expect(dataFlowSummary(flow, dataFlowColumns(flow))).toBe("tables and views named at run time · 1 outside source · 1 Python file · 2 steps");
  });

  test("the bundle's own variables are the same in the pipeline and in its code", async () => {
    const files = { "main.py": `${DP}C = spark.conf.get("catalog")\n${table("spark.range(1)", "orders")}${table('spark.table(f"{C}.sales.orders")', "report")}` };
    const catalog = "${var.catalog}";
    expect((await flowOf(files, { catalog, schema: "sales" }, { catalog })).lines).toEqual(["orders -> report"]);
    const other = await flowOf(files, { catalog: "main", schema: "sales" }, { catalog });
    expect(other.lines).toEqual(["${var.catalog}.sales.orders -> report"]);
    expect(other.nodes.at(-1)).toMatchObject({ kind: "outside", maybeSameAs: "orders" });
  });

  test("a name with an unknown part may be the pipeline's own table", async () => {
    const flow = await flowOf({ "main.py": `${DP}${table("spark.range(1)", "orders")}${table('spark.table(f"{pick()}.sales.orders")', "report")}` });
    expect(flow.nodes.at(-1)).toMatchObject({ name: "{pick()}.sales.orders", kind: "outside", nameAtRunTime: "part", maybeSameAs: "orders" });
  });

  test("a table that needs a flow says so when none was found; a sink isn't a table", async () => {
    const flow = await flowOf({ "main.py": `${DP}dp.create_streaming_table("a")
dp.create_streaming_table("b")
dp.create_sink("events", "kafka", {})
@dp.append_flow(target="b")
def fill():
  return spark.readStream.table("raw")
@dp.append_flow(target="events")
def send():
  return spark.readStream.table("b")
` });
    expect(flow.nodes.map((node) => [node.name, node.mayReadMore])).toEqual([["a", "no flow into it was found"], ["b", undefined], ["events", undefined], ["raw", undefined]]);
    expect(createdCount(flow)).toBe(2);
    expect(flow.mayCreateMore).toBeUndefined();
  });

  test("SQL and Python files of one pipeline join", async () => {
    const root = path.join(folder, String(count++));
    mkdirSync(root);
    writeFileSync(path.join(root, "a.py"), `${DP}${table('spark.table("orders")', "report")}`);
    const python = await readPipelinePython([path.join(root, "a.py")]);
    const flow = buildPipelineDataFlow([
      { file: "b.sql", result: readPipelineSql("CREATE MATERIALIZED VIEW orders AS SELECT * FROM raw") },
      ...python.files.map((each) => ({ ...each, python: true as const })),
    ], []);
    expect(flow.edges.map((edge) => `${edge.from} -> ${edge.to}`)).toEqual(["outside:raw -> dataset:orders", "dataset:orders -> dataset:report"]);
    expect([flow.sqlFiles, flow.pythonFiles, dataFlowLanguages(flow)]).toEqual([1, 1, "SQL and Python"]);
    expect(dataFlowSummary(flow, dataFlowColumns(flow))).toBe("2 tables and views · 1 outside source · 1 SQL file · 1 Python file · 2 steps");
  });
});

test("files that import each other, and a deep chain, end", async () => {
  const found = await read({
    "main.py": `import a\n${DP}${table("a.one()")}`,
    "a.py": "import b\nX = b.Y\ndef one():\n  return b.two()\n",
    "b.py": "import a\nY = a.X\ndef two():\n  return a.one()\n",
  });
  expect(found.modules).toEqual(["a.py", "b.py"]);
  expect(found.datasets).toHaveLength(1);
});

// The same files as a pipeline that Databricks validated without running it: its event log gave
// these tables, types and inputs (live, serverless, CLI v1.33.0, 2026-12-24).
test("draws the same graph as Databricks, but for the names set in a loop", async () => {
  const root = path.join(folder, String(count++));
  const files = {
    "main.py": `from pyspark import pipelines as dp
import pyspark.sql.functions as F
from lib.names import ORDERS, silver
from lib import read as helpers
from lib.read import Reader

LAYER = spark.conf.get("layer")

@dp.materialized_view(name=ORDERS)
def orders():
    return spark.range(5)

@dp.materialized_view
def customers():
    return spark.range(5)

@dp.table(name="events")
def events():
    return spark.readStream.format("rate").load().withColumnRenamed("value", "id")

@dp.materialized_view(name=f"{LAYER}_joined")
def joined():
    return spark.read.table(ORDERS).transform(helpers.add_customers)

@dp.materialized_view(name="from_sql")
def from_sql():
    return spark.sql(f"WITH o AS (SELECT id FROM {ORDERS}) SELECT o.id FROM o JOIN customers c ON o.id = c.id")

@dp.temporary_view(name="view")
def a_view():
    return spark.read.table("from_sql")

@dp.materialized_view(name=silver("report"))
def report():
    return spark.read.table("view")

@dp.materialized_view(name="last")
def last():
    return spark.read.table(silver("report"))

dp.create_streaming_table("all_events")

@dp.append_flow(target="all_events", name="flow")
def flow():
    return Reader(spark).events()

dp.create_streaming_table("current")
dp.create_auto_cdc_flow(target="current", source="events", keys=["id"], sequence_by="timestamp")

for region in ["eu", "us"]:
    @dp.materialized_view(name=f"by_{region}")
    def by_region():
        return spark.read.table(ORDERS)
`,
    "older.py": `import dlt
@dlt.table
def older():
    return dlt.read("orders")
@dlt.table(name="older_stream")
def s():
    return dlt.read_stream("events")
@dlt.view
def older_view():
    return spark.table("LIVE.older")
@dlt.table(temporary=True)
def older_hidden():
    return dlt.read("older_view")
`,
    "lib/names.py": `ORDERS = "orders"
def silver(name):
    return f"silver_{name}"
`,
    "lib/read.py": `from pyspark.sql import SparkSession
def customers():
    return SparkSession.getActiveSession().read.table("customers")
def add_customers(df):
    return df.join(customers(), "id")
class Reader:
    def __init__(self, spark):
        self.spark = spark
    def events(self):
        return self.spark.readStream.table("events")
`,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  const configuration = { layer: "silver" };
  const python = await readPipelinePython([path.join(root, "main.py"), path.join(root, "older.py")], configuration);
  const flow = buildPipelineDataFlow([
    ...python.files.map((each) => ({ ...each, python: true as const })),
    { file: "more.sql", result: readPipelineSql("CREATE OR REFRESH MATERIALIZED VIEW from_a_sql_file AS SELECT * FROM last;", configuration) },
  ], [], { catalog: "workspace", schema: "default" });
  const name = new Map(flow.nodes.map((node) => [node.id, node.name]));
  expect(flow.edges.map((edge) => `${name.get(edge.from)} -> ${name.get(edge.to)}`).sort()).toEqual([
    "customers -> from_sql",
    "customers -> silver_joined",
    "events -> all_events",
    "events -> current",
    "events -> older_stream",
    "from_sql -> view",
    "last -> from_a_sql_file",
    "older -> older_view",
    "older_view -> older_hidden",
    // Databricks: by_eu and by_us.
    "orders -> by_{region}",
    "orders -> from_sql",
    "orders -> older",
    "orders -> silver_joined",
    "rate -> events",
    // Databricks: silver_report.
    'silver("report") -> last',
    'view -> silver("report")',
  ]);
  const kinds = (kind: string) => flow.nodes.filter((node) => node.kind === kind).map((node) => node.name).sort();
  expect(kinds("streaming_table")).toEqual(["all_events", "current", "events", "older_stream"]);
  expect(kinds("view")).toEqual(["older_view", "view"]);
  // Databricks makes both materialized views; the code only says "table".
  expect(kinds("table")).toEqual(["older", "older_hidden"]);
  expect(flow.nodes.filter((node) => node.mayReadMore)).toEqual([]);
  expect(flow.unread).toEqual([]);
});

test("a name passed on through several files, and files that all import each other", async () => {
  const names = Array.from({ length: 24 }, (_, i) => `m${i}`);
  const found = await read({
    "main.py": `from m3 import dp\n${table('spark.table("raw")')}`,
    "m3.py": "from m2 import *\n", "m2.py": "from m1 import dp\n", "m1.py": DP,
    ...Object.fromEntries(names.slice(4).map((name) => [`${name}.py`, names.slice(4).map((other) => `import ${other}\n`).join("")])),
    "m0.py": "import m4\n",
  });
  expect(reads(found)).toEqual(["t < raw"]);
  const start = performance.now();
  await read({ "main.py": "import m4\n", ...Object.fromEntries(names.slice(4).map((name) => [`${name}.py`, `${names.slice(4).map((other) => `from ${other} import *\n`).join("")}\nmissing()\n`])) });
  expect(performance.now() - start).toBeLessThan(2_000);
});

test("a file nested too deep to follow is listed, and is no error", async () => {
  const failed: string[] = [];
  const { root } = await read({ "main.py": `${DP}${table(`spark.table("a")${".limit(1)".repeat(20_000)}`)}`, "other.py": DP + table('spark.table("b")', "u") });
  const found = await readPipelinePython(["main.py", "other.py"].map((name) => path.join(root, name)), {}, [], (file) => failed.push(file));
  expect(failed).toEqual([]);
  expect(found.files.map((each) => [path.basename(each.file), each.result.datasets.length, each.result.unread.map((item) => item.reason)])).toEqual(
    expect.arrayContaining([["main.py", 0, ["this file could not be followed"]], ["other.py", 1, []]]));
});

test("a notebook: its Python cells, with their own lines, and a %run is said", async () => {
  const found = await read({ "main.py": `# Databricks notebook source
# MAGIC %md
# MAGIC @dp.table

# COMMAND ----------
# MAGIC %run ./shared

# COMMAND ----------
from pyspark import pipelines as dp

@dp.table
def orders():
  return spark.table("raw")
` });
  expect(found.datasets).toEqual([expect.objectContaining({ name: "orders", line: 11 })]);
  expect(found.unread).toEqual([{ line: 6, reason: "runs another notebook with %run", text: "" }]);
});

test("a file that can't be read is told, and the others still are", async () => {
  const { root } = await read({ "main.py": DP + table("spark.range(1)") });
  const failed: string[] = [];
  const found = await readPipelinePython([path.join(root, "gone.py"), path.join(root, "main.py")], {}, [], (file) => failed.push(path.basename(file)));
  expect(failed).toEqual(["gone.py"]);
  expect(found.files.map((each) => path.basename(each.file))).toEqual(["main.py"]);
});
