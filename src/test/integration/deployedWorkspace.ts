import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Body = Record<string, unknown>;

/**
 * A pretend workspace on this computer in which some resources are already deployed, so
 * `bundle plan` can compare a bundle with them. It answers for each with the settings it was
 * given, in the shape Databricks uses for its type. A deploy can store its files here, and a
 * resource it deletes is gone.
 */
export interface DeployedWorkspace {
  host: string;
  /** Puts a resource in the workspace, and gives the id the CLI's own record has for it. */
  add: (type: string, settings: Body) => string;
  /** What was asked to be written or deleted with this id in it, as `PATCH /api/...`. */
  writesTo: (id: string) => string[];
  close: () => Promise<void>;
}

/** Kept by the CLI itself, or asked for separately: not part of what Databricks answers for a resource. */
const NOT_IN_ANSWER = new Set(["permissions", "grants", "lifecycle", "file_path", "source_code_path"]);

function answerFor(type: string, number: string, settings: Body): Body {
  const id = `u${number}`;
  const own = Object.fromEntries(Object.entries(settings).filter(([name]) => !NOT_IN_ANSWER.has(name)));
  const plain = { ...own, id, name: own.name ?? "n" };
  if (type === "jobs") return { job_id: Number(number), settings: own };
  if (type === "job_runs") return { run_id: Number(number), job_id: 1, state: { life_cycle_state: "TERMINATED", result_state: "SUCCESS" } };
  if (type === "pipelines") return { pipeline_id: id, name: own.name, spec: { ...own, id }, state: "IDLE" };
  if (type === "experiments") return { experiment: { ...own, experiment_id: id } };
  if (type === "models") return { registered_model_databricks: { ...own, id, name: id }, registered_model: { ...own, name: id } };
  if (type.startsWith("postgres_")) return { ...own, name: id, spec: own, status: own };
  if (["mcp_services", "model_services", "model_provider_services"].includes(type)) return { ...own, name: `${type.replaceAll("_", "-")}/c.s.${id}` };
  if (type === "clusters") return { ...own, cluster_id: id, state: "RUNNING" };
  if (type === "sql_warehouses") return { ...own, id, state: "RUNNING" };
  return plain;
}

function idFor(type: string, number: string): string {
  if (type === "jobs" || type === "job_runs") return number;
  if (type === "data_quality_monitors") return `table,u${number}`;
  if (type === "postgres_snapshot_schedules") return `projects/p${number}/branches/b/snapshot-schedule`;
  return `u${number}`;
}

const FINISHED = { name: "operations/finished", done: true, response: { "@type": "any" } };
const NOT_FOUND = { error_code: "RESOURCE_DOES_NOT_EXIST", message: "not here" };

export const isDelete = (method: string, path: string) => method === "DELETE" || /\/(delete|permanent-delete|trash)$/.test(path);

/** The parts of an upload: a form with the file's path and its content. */
function formParts(type: string, body: Buffer): Record<string, Buffer> {
  const border = /boundary="?([^";]+)/.exec(type)?.[1];
  if (!border) return {};
  const text = body.toString("latin1");
  return Object.fromEntries(
    text.split(`--${border}`).flatMap((part) => {
      const name = /name="([^"]+)"/.exec(part)?.[1];
      const start = part.indexOf("\r\n\r\n");
      return name && start > 0 ? [[name, Buffer.from(part.slice(start + 4, -2), "latin1")]] : [];
    }),
  );
}

export async function startDeployedWorkspace(): Promise<DeployedWorkspace> {
  const deployed = new Map<string, { type: string; settings: Body }>();
  const gone = new Set<string>();
  const files = new Map<string, Buffer>();
  const writes: { number: string; request: string }[] = [];
  let next = 100_000;
  let installed: Body[] = [];

  const answer = (method: string, path: string, query: string, body: string): Body | undefined => {
    const number = `${path}?${query} ${body}`.match(/\d{6,}/g)?.find((found) => deployed.has(found));
    if (number && !path.includes("/permissions/") && !path.includes("workspace")) {
      if (method !== "GET") writes.push({ number, request: `${method} ${path}` });
      if (isDelete(method, path)) {
        gone.add(number);
        return {};
      }
      const { type, settings } = deployed.get(number)!;
      // Lakebase answers a change with an operation to wait for.
      if (method !== "GET" && type.startsWith("postgres_")) return FINISHED;
      return gone.has(number) ? undefined : answerFor(type, number, settings);
    }
    if (path.endsWith(FINISHED.name)) return FINISHED;
    if (path.includes("/permissions/")) return { object_id: "x", access_control_list: [] };
    if (path.endsWith("/scim/v2/Me")) return { id: "1", userName: "tester@example.com" };
    if (path.endsWith("/secrets/scopes/list")) {
      const scopes = [...deployed].filter(([, { type }]) => type === "secret_scopes");
      return { scopes: scopes.map(([id, { settings }]) => ({ name: `u${id}`, backend_type: settings.scope_backend_type ?? "DATABRICKS", keyvault_metadata: settings.backend_azure_keyvault })) };
    }
    // From v1.34.0 a deploy waits until a cluster it created is running, then for its libraries.
    if (/\/clusters\/(create|get)$/.test(path)) return { cluster_id: "c1", state: "RUNNING" };
    if (path.endsWith("/libraries/install")) {
      installed = (JSON.parse(body) as { libraries: Body[] }).libraries;
      return {};
    }
    if (path.endsWith("/libraries/cluster-status")) return { cluster_id: "c1", library_statuses: installed.map((library) => ({ library, status: "INSTALLED" })) };
    return { id: "id1", name: "n", state: "ACTIVE", done: true };
  };

  /** The files of a deploy. `undefined` when the request is about something else. */
  const fileAnswer = (method: string, path: string, query: URLSearchParams, type: string, body: Buffer): { status: number; body: Buffer | Body } | undefined => {
    const notFound = { status: 404, body: NOT_FOUND };
    if (path.includes(".well-known")) return notFound;
    if (/workspace\/import$|import-file\//.test(path) && method === "POST") {
      const form = formParts(type, body);
      const name = path.includes("import-file/") ? `/${decodeURIComponent(path.split("import-file/")[1]!).replace(/^\/+/, "")}` : (form.path?.toString() ?? query.get("path") ?? "");
      const overwrite = `${form.overwrite?.toString() ?? ""}${query.get("overwrite") ?? ""}`.toLowerCase().includes("true");
      if (files.has(name) && !overwrite) return { status: 400, body: { error_code: "RESOURCE_ALREADY_EXISTS", message: "exists" } };
      files.set(name, form.content ?? body);
      return { status: 200, body: {} };
    }
    const name = path.includes("/workspace-files/") ? `/${decodeURIComponent(path.split("/workspace-files/")[1]!)}` : (query.get("path") ?? "");
    if (/workspace\/export$|workspace-files\//.test(path)) return files.has(name) ? { status: 200, body: files.get(name)! } : notFound;
    if (path.endsWith("/workspace/delete")) {
      files.delete((JSON.parse(body.toString("utf-8")) as { path: string }).path);
      return { status: 200, body: {} };
    }
    if (path.endsWith("/workspace/get-status")) {
      if (files.has(name)) return { status: 200, body: { object_type: "FILE", path: name, object_id: 2 } };
      return /\.(json|tfstate|lock)$/.test(name) ? notFound : { status: 200, body: { object_type: "DIRECTORY", path: name, object_id: 1 } };
    }
    return undefined;
  };

  const server: Server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const [path = "", query = ""] = (request.url ?? "").split("?");
      const method = request.method ?? "GET";
      const sent = Buffer.concat(parts);
      const file = fileAnswer(method, path, new URLSearchParams(query), request.headers["content-type"] ?? "", sent);
      const body = file ? file.body : answer(method, path, query, sent.toString("utf-8"));
      const isFile = Buffer.isBuffer(body);
      response.writeHead(file?.status ?? (body ? 200 : 404), { "Content-Type": isFile ? "application/octet-stream" : "application/json" });
      response.end(isFile ? body : JSON.stringify(body ?? NOT_FOUND));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    add: (type, settings) => {
      const number = String(next++);
      deployed.set(number, { type, settings });
      return idFor(type, number);
    },
    writesTo: (id) => writes.filter(({ number }) => id.includes(number)).map(({ request }) => request),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
