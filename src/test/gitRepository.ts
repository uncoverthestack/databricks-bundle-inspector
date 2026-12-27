import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export type Files = Record<string, string | null>;

/** What the tests give git, in place of the settings of whoever runs them. */
let testSettings: Record<string, string> | undefined;

/** Points git at empty settings, so tests never use, or sign with, those of whoever runs them. `emptyFile` must exist. */
export function useEmptyGitSettings(emptyFile: string): void {
  testSettings = {
    GIT_CONFIG_GLOBAL: emptyFile,
    GIT_CONFIG_SYSTEM: emptyFile,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    GIT_EDITOR: "true",
  };
  Object.assign(process.env, testSettings);
}

/**
 * Only the tests' own `GIT_` variables. Git sets `GIT_DIR` while a hook runs, and the pre-push hook runs these
 * tests: passed on, it sends every command here to the repository being pushed instead of the test's own.
 */
function gitEnvironment(root: string): NodeJS.ProcessEnv {
  if (!testSettings) throw new Error("Call useEmptyGitSettings first");
  const others = Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_"));
  return { ...Object.fromEntries(others), ...testSettings, GIT_CEILING_DIRECTORIES: path.dirname(root) };
}

/** A repository made for a test. */
export class GitRepository {
  /** Whoever commits next, when it isn't the one who runs the tests. */
  committer: string | undefined;
  /** When the next commit or tag is made, when that isn't now. */
  date: string | undefined;

  constructor(readonly root: string) {}

  async git(...args: string[]): Promise<string> {
    const { failed, stdout, stderr } = await this.gitMayStop(...args);
    if (failed) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout.trim();
  }

  /** For a merge or rebase that stops on a conflict. */
  gitMayStop(...args: string[]): Promise<{ failed: boolean; stdout: string; stderr: string }> {
    const settings = ["-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false"];
    const env = { ...gitEnvironment(this.root), ...(this.committer !== undefined ? { GIT_COMMITTER_EMAIL: this.committer } : {}), ...(this.date !== undefined ? { GIT_COMMITTER_DATE: this.date } : {}) };
    return new Promise((resolve) => {
      execFile("git", [...settings, ...args], { cwd: this.root, env }, (error, stdout, stderr) => resolve({ failed: Boolean(error), stdout, stderr }));
    });
  }

  /** Writes files, or deletes those given as null. */
  async write(files: Files): Promise<void> {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(this.root, name);
      if (text === null) await rm(file);
      else {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text);
      }
    }
  }

  async commit(files: Files = {}, message = "c"): Promise<void> {
    await this.write(files);
    await this.git("add", "-A");
    await this.git("commit", "-qm", message, "--allow-empty");
  }

  get url(): string {
    return pathToFileURL(this.root).href;
  }

  /** A clone in the folder beside this one. */
  async clone(name: string, ...options: string[]): Promise<GitRepository> {
    const root = path.join(path.dirname(this.root), name);
    await this.git("clone", "-q", "-c", "core.autocrlf=false", ...options, this.url, root);
    return new GitRepository(root);
  }

  /** A new repository with these files on `main`. */
  static async create(root: string, files: Files): Promise<GitRepository> {
    await mkdir(root, { recursive: true });
    const repository = new GitRepository(root);
    await repository.git("init", "-q");
    await repository.commit(files);
    return repository;
  }
}
