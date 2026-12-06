// Minimal vscode stub for unit tests. Add members as tests require them.
export const workspace = {
  textDocuments: [] as Array<{ uri: { scheme: string; fragment: string } }>,
  getWorkspaceFolder: () => undefined,
  findFiles: async () => [],
  getConfiguration: () => ({
    get: () => undefined,
    inspect: () => undefined,
    update: async () => {},
  }),
  onDidChangeConfiguration: () => ({ dispose: () => {} }),
};

export const Uri = {
  file: (p: string) => ({ fsPath: p, toString: () => `file://${p}` }),
  parse: (value: string) => ({ toString: () => value, ...(value.startsWith("file://") ? { fsPath: value.slice(7) } : {}) }),
  from: (parts: { scheme: string; path: string; query?: string; fragment?: string }) => ({ ...parts, toString: () => `${parts.scheme}:${parts.path}` }),
  joinPath: (...args: { fsPath: string }[]) => ({
    fsPath: args.map((a) => a.fsPath).join("/"),
  }),
};

export const RelativePattern = class {
  constructor(
    public base: string,
    public pattern: string,
  ) {}
};

export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

export const window = {
  onDidCloseTerminal: () => ({ dispose: () => {} }),
  showErrorMessage: () => {},
  showInformationMessage: () => {},
};

export enum ExtensionMode {
  Production = 1,
  Development = 2,
  Test = 3,
}

export const env = {
  appName: "Visual Studio Code",
  machineId: "test-machine-id",
  sessionId: "test-session-id",
  openExternal: async () => true,
  createTelemetryLogger: () => {
    throw new Error("replace env.createTelemetryLogger in the test");
  },
};

export class MarkdownString {
  value = "";
  isTrusted: boolean | { enabledCommands: string[] } = false;
  appendMarkdown(text: string): this {
    this.value += text;
    return this;
  }
}

export class Range {
  constructor(
    public startLine: number,
    public startCharacter: number,
    public endLine: number,
    public endCharacter: number,
  ) {}
}

export class Hover {
  constructor(
    public contents: MarkdownString,
    public range?: Range,
  ) {}
}

export const commands = {
  executeCommand: async (..._args: unknown[]): Promise<unknown> => undefined,
};

export class EventEmitter<T> {
  private readonly listeners = new Set<(e: T) => void>();
  readonly event = (listener: (e: T) => void) => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  fire(data: T): void {
    for (const listener of this.listeners) listener(data);
  }
  dispose(): void {
    this.listeners.clear();
  }
}
