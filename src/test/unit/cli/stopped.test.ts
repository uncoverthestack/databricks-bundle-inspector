import { afterEach, beforeEach, expect, test } from "@jest/globals";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeWhenStopped, type StoppableProcess } from "../../../cli/stopped.js";

/** Stands in for this process, which a real signal would end. */
class FakeProcess extends EventEmitter implements StoppableProcess {
  pid = 42;
  platform: NodeJS.Platform = "linux";
  sent: Array<[number, string]> = [];
  kill(pid: number, signal: NodeJS.Signals): boolean {
    this.sent.push([pid, signal]);
    return true;
  }
  listening = () => this.eventNames().sort();
}

let folder: string;
beforeEach(() => { folder = mkdtempSync(path.join(os.tmpdir(), "dbi-stopped-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const copyOf = (name: string) => {
  const copy = path.join(folder, name);
  mkdirSync(path.join(copy, "old"), { recursive: true });
  writeFileSync(path.join(copy, "old", "databricks.yml"), "bundle: {}\n");
  return copy;
};

test.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("%s removes each copy, then ends the command as it would have (#1355)", (signal) => {
  const running = new FakeProcess();
  const { remember } = removeWhenStopped(running);
  const copies = [copyOf("a"), copyOf("b")];
  copies.forEach(remember);
  remember(path.join(folder, "gone already"));
  running.emit(signal, signal);
  expect(copies.filter((copy) => existsSync(copy))).toEqual([]);
  expect(running.sent).toEqual([[42, signal]]);
  // Nothing catches the signal the second time, so it does end the process.
  expect(running.listening()).toEqual([]);
});

test("once the command is done, it leaves signals and folders alone", () => {
  const running = new FakeProcess();
  const { remember, done } = removeWhenStopped(running);
  const copy = copyOf("a");
  remember(copy);
  done();
  running.emit("SIGINT", "SIGINT");
  expect(existsSync(copy)).toBe(true);
  expect(running.sent).toEqual([]);
});

test("Windows can't send SIGHUP on, so it isn't caught there", () => {
  const running = new FakeProcess();
  running.platform = "win32";
  removeWhenStopped(running);
  expect(running.listening()).toEqual(["SIGINT", "SIGTERM"]);
});
