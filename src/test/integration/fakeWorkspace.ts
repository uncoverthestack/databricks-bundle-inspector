import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** A pretend workspace on this computer: enough for the CLI to sign in and resolve a target, with nothing in it but the SQL warehouses named. */
export interface FakeWorkspace {
  host: string;
  close: () => Promise<void>;
}

export async function startFakeWorkspace(warehouses: readonly string[] = []): Promise<FakeWorkspace> {
  const server: Server = createServer((request, response) => {
    const url = request.url?.split("?")[0] ?? "";
    const known: Record<string, unknown> = {
      "/scim/v2/Me": { id: "1", userName: "tester@example.com", active: true },
      "/workspace/get-status": { object_type: "DIRECTORY", path: "/Workspace/x", object_id: 1 },
      "/workspace/mkdirs": {},
      ...(warehouses.length > 0 ? { "/sql/warehouses": { warehouses: warehouses.map((name, index) => ({ id: `warehouse${index}`, name })) } } : {}),
    };
    const body = Object.entries(known).find(([end]) => url.endsWith(end))?.[1];
    response.writeHead(body ? 200 : 404, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body ?? { error_code: "RESOURCE_DOES_NOT_EXIST", message: "not here" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
