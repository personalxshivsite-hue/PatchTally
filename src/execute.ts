import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Invocation } from "./provider.js";

export function execute(call: Invocation) {
  const cwd = mkdtempSync(join(tmpdir(), "patchtally-"));
  try {
    const result = spawnSync(call.command, call.args, {
      cwd,
      input: call.stdin ?? "",
      encoding: "utf8",
      timeout: 90000,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
      windowsHide: true,
    });
    if (result.error || result.status !== 0)
      throw Error("CLI execution failed");
    return result.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function journal(file: string) {
  const fd = openSync(file, "wx", 0o600);
  return {
    record(event: object) {
      writeFileSync(fd, JSON.stringify(event) + "\n");
      fsyncSync(fd);
    },
    close() {
      closeSync(fd);
    },
  };
}
