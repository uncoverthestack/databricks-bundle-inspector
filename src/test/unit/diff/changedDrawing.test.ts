import { describe, expect, test } from "@jest/globals";
import { lineWords, markWaits, nearestLine } from "../../../webview/lib/changedDrawing.js";
import { changedBundle } from "../../changedBundle.js";

const TARGETS = "targets: { dev: {} }\n";
const short = (id: string) => id.replace(/resources\.\w+\./g, "");

describe("the overview of both versions", () => {
  test("what is gone stays where it was, and each line says whether it is new, gone or on an old name", async () => {
    const old = `resources:
  schemas: { raw: { name: raw, catalog_name: main }, tmp: { name: tmp, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: raw }, copy: { catalog: main, schema: tmp } }
  jobs: { nightly: { tasks: [{ task_key: q, sql_task: { warehouse_id: abc123, query: { query_id: q } } }] } }
${TARGETS}`;
    const now = `resources:
  schemas: { raw: { name: landing, catalog_name: main }, kept: { name: kept, catalog_name: main } }
  pipelines: { clean: { catalog: main, schema: raw }, copy: { catalog: main, schema: "\${resources.schemas.kept.name}" } }
  jobs: { nightly: { tasks: [{ task_key: q, sql_task: { warehouse_id: def456, query: { query_id: q } } }] } }
${TARGETS}`;
    const { overview } = await changedBundle(old, now, { target: "dev" });
    expect([...overview.gone].map(short)).toEqual(["tmp"]);
    expect(Object.fromEntries([...overview.links].map(([key, state]) => [short(key), state]))).toEqual({
      "clean->raw": { state: "oldName", oldName: "raw" },
      "copy->kept": { state: "added" },
      "copy->tmp": { state: "removed" },
      "nightly->warehouse:abc123": { state: "removed" },
      "nightly->warehouse:def456": { state: "added" },
    });
    // The warehouse is only named here, so it is not the bundle's to remove.
    const items = overview.overview.groups.flatMap((group) => group.items);
    expect(items.map(({ label }) => label)).toEqual(expect.arrayContaining(["abc123", "def456", "tmp"]));
    expect(items.every(({ id }) => overview.notes.has(id))).toBe(true);
    expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
  });

  test("a place left on an old name is one line, and the schema it leads to now isn't called new", async () => {
    const volume = (key: string, schema: string) => `${key}: { name: ${key}, catalog_name: main, schema_name: ${schema} }`;
    const old = `resources: { schemas: { raw: { name: raw, catalog_name: main } }, volumes: { ${volume("a", "raw")}, ${volume("b", "raw")} } }\n${TARGETS}`;
    const now = `resources: { schemas: { raw: { name: landing, catalog_name: main } }, volumes: { ${volume("a", "raw")}, ${volume("b", "elsewhere")} } }\n${TARGETS}`;
    for (const target of [null, "dev"]) {
      const { overview } = await changedBundle(old, now, { target });
      expect(Object.fromEntries([...overview.links].map(([key, state]) => [short(key), state]))).toEqual({
        "a->raw": { state: "oldName", oldName: "raw" },
        "b->raw": { state: "removed" },
        "b->schema:main.elsewhere": { state: "added" },
      });
      expect(overview.overview.groups.flatMap(({ items }) => items.map(({ label }) => label))).toEqual(["raw", "a", "b", "main.elsewhere"]);
    }
  });

  test("a pipeline that took the new catalog but not the new name has the same yellow line, and no schema that isn't there", async () => {
    const version = (catalog: string, name: string) => `resources: { schemas: { raw: { name: ${name}, catalog_name: ${catalog} } }, pipelines: { clean: { catalog: ${catalog}, schema: raw } } }\n${TARGETS}`;
    const { overview } = await changedBundle(version("shop", "raw"), version("store", "landing"), { target: "dev" });
    expect(Object.fromEntries([...overview.links].map(([key, state]) => [short(key), state]))).toEqual({ "clean->raw": { state: "oldName", oldName: "raw" } });
    expect(overview.overview.groups.flatMap(({ items }) => items.map(({ label }) => label))).toEqual(["clean", "raw"]);
  });

  test("a line that comes from code is drawn and never marked", async () => {
    const bundle = (name: string) => `resources: { jobs: { nightly: { name: ${name}, tasks: [{ task_key: t, notebook_task: { notebook_path: t.py } }] } }, secret_scopes: { vault: { name: vault } } }\n${TARGETS}`;
    const { overview } = await changedBundle(bundle("a"), bundle("b"), { code: { "t.py": '# Databricks notebook source\ndbutils.secrets.get("vault", "k")\n' } });
    expect(overview.overview.links.map(({ from, to }) => short(`${from}->${to}`))).toContain("nightly->vault");
    expect([...overview.links]).toEqual([]);
  });

  test("a bundle with no change has no mark, whatever it has in it", async () => {
    const text = `resources:
  schemas: { s: { name: s, catalog_name: main } }
  jobs:
    a: { job_clusters: [{ job_cluster_key: c, new_cluster: { num_workers: 1 } }], tasks: [{ task_key: t, job_cluster_key: c }, { task_key: u, run_job_task: { job_id: "\${resources.jobs.b.id}" }, depends_on: [{ task_key: t }] }] }
    b: { tasks: [{ task_key: t, notebook_task: { notebook_path: n.py } }] }
${TARGETS}`;
    for (const target of [null, "dev"]) {
      const { overview, graph, changes } = await changedBundle(text, text, { target });
      expect([changes, [...overview.gone], [...overview.links], graph.lostWaits]).toEqual([[], [], [], []]);
      expect(graph.graph.edges.every(({ id }) => graph.stateOf(id) === undefined)).toBe(true);
    }
  });
});

describe("the job graph of both versions", () => {
  const job = (...tasks: string[]) => `resources: { jobs: { nightly: { tasks: [${tasks.join(", ")}] } } }\n${TARGETS}`;
  const task = (key: string, ...waits: string[]) => `{ task_key: ${key}, notebook_task: { notebook_path: ${key}.py }, depends_on: [${waits.map((wait) => `{ task_key: ${wait} }`).join(", ")}] }`;
  const id = (key: string) => `resources.jobs.nightly.tasks.${key}`;

  test("a removed task keeps its box and its lines; a removed wait between two others is drawn apart", async () => {
    const { graph } = await changedBundle(job(task("a"), task("b", "a"), task("c", "b", "a")), job(task("a"), task("c", "d"), task("d", "a")));
    expect(graph.graph.nodes.filter(({ nodeType }) => nodeType === "task").map(({ displayName }) => displayName)).toEqual(["a", "c", "d", "b"]);
    const lines = [...graph.graph.edges.filter(({ kind }) => kind === "depends_on"), ...graph.lostWaits].map((edge) => [edge.source, edge.target].map((end) => end.split(".").at(-1)).join(">") + ` ${graph.stateOf(edge.id)}`);
    expect(lines).toEqual(["d>c added", "a>d added", "a>b removed", "b>c removed", "a>c removed"]);
    expect(graph.lostWaits.map(({ source, target }) => [source, target])).toEqual([[id("a"), id("c")]]);
    // Its old files aren't on disk, so none is called missing.
    expect(graph.graph.nodes.find((node) => node.id === id("b"))?.taskData?.fileReferences).toEqual([]);
  });

  test("a wait for a task that is gone stays a line of today", async () => {
    const { graph } = await changedBundle(job(task("a"), task("b", "a")), job(task("b", "a")));
    const line = graph.graph.edges.find(({ kind }) => kind === "depends_on")!;
    expect([line.source, graph.stateOf(line.id), graph.lostWaits]).toEqual([id("a"), undefined, []]);
  });

  test("the lines of a new job aren't each marked as new, and a removed job is only on the overview", async () => {
    const other = `resources: { jobs: { nightly: { tasks: [${task("a")}] } } }\n${TARGETS}`;
    const both = `resources: { jobs: { nightly: { tasks: [${task("a")}] }, weekly: { tasks: [${task("x")}, ${task("y", "x")}] } } }\n${TARGETS}`;
    const added = await changedBundle(other, both);
    expect(added.graph.graph.edges.filter(({ kind }) => kind === "depends_on").map(({ id }) => added.graph.stateOf(id))).toEqual([undefined]);
    const removed = await changedBundle(both, other);
    expect(removed.graph.graph.nodes.some(({ id }) => id.startsWith("resources.jobs.weekly"))).toBe(false);
    expect([...removed.overview.gone]).toEqual(["resources.jobs.weekly"]);
  });

  test("marked lines keep their own label and get a sign, a colour and words", async () => {
    const { graph } = await changedBundle(job(task("a"), task("b")), job(task("a"), task("b", "a")));
    const [edge] = graph.graph.edges.filter(({ kind }) => kind === "depends_on");
    const flow = (label?: string) => markWaits([{ id: edge!.id, source: edge!.source, target: edge!.target, style: { strokeWidth: 2 }, ...(label ? { label } : {}) }, { id: "other" }], graph, new Set([id("a"), id("b")]));
    expect(flow()).toEqual([expect.objectContaining({ label: "+", data: { changed: "added" }, ariaLabel: "Added: task b waits for task a", style: { strokeWidth: 2, stroke: "var(--ui-added)" } }), { id: "other" }]);
    expect(flow("Invalid: x")[0]).toMatchObject({ label: "+ Invalid: x" });
  });
});

describe("pointing at a changed line", () => {
  // As drawn along the right edge of a column: 4 pixels apart at the middle, from one shared box.
  const near = { key: "exports->sales", d: "M400 148 C425.76 148 425.76 100 400 100" };
  const far = { key: "raw_files->sales", d: "M400 196 C431.52 196 431.52 100 400 100" };

  test("the nearest line answers, not the first one under the pointer", () => {
    for (const lines of [[near, far], [far, near]]) {
      expect(nearestLine(lines, 419.3, 124)?.key).toBe("exports->sales");
      expect(nearestLine(lines, 423.6, 148)?.key).toBe("raw_files->sales");
    }
  });

  test("nothing answers when the pointer is on no line", () => {
    expect(nearestLine([near, far], 300, 148)).toBeUndefined();
    expect(nearestLine([near], 419.3, 160)).toBeUndefined();
    expect(nearestLine([], 0, 0)).toBeUndefined();
  });

  test("a straight line is found all along it", () => {
    const line = { d: "M0 50 C56 50 56 50 112 50" };
    for (const x of [0, 30, 56, 90, 112]) expect(nearestLine([line], x, 55)).toBe(line);
    expect(nearestLine([line], 56, 59)).toBeUndefined();
  });

  test("a line on an old name says which name, and a long one is cut", () => {
    expect(lineWords({ state: "removed" })).toBe("Removed");
    expect(lineWords({ state: "added" })).toBe("Added");
    expect(lineWords({ state: "oldName", oldName: "sales" })).toBe("Still uses the old name sales");
    expect(lineWords({ state: "oldName", oldName: "a".repeat(40) })).toBe(`Still uses the old name ${"a".repeat(27)}…`);
  });
});
