// Only an explicit --engine rust can start our locally built executable.
// Never search PATH or invoke a shell for this optional backend.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { CodexInspection } from "./codex.js";

export function inspectNative(path: string): CodexInspection {
  const exe = fileURLToPath(
    new URL(
      "../../native/target/release/patchtally-native" +
        (process.platform === "win32" ? ".exe" : ""),
      import.meta.url,
    ),
  );
  const result = spawnSync(exe, ["inspect", path], {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
    throw Error(
      "Rust inspector missing. Run npm run build:native in the PatchTally checkout.",
    );
  if (result.error || result.status !== 0) {
    const reason = result.stderr?.trim();
    if (/^PatchTally: [a-zA-Z0-9 -]{1,100}$/.test(reason))
      throw Error(reason.slice("PatchTally: ".length));
    throw Error("Rust inspection failed");
  }
  try {
    const report = JSON.parse(result.stdout);
    if (report?.format !== "codex-rollout-jsonl") throw Error();
    return report;
  } catch {
    throw Error("Invalid Rust inspection result");
  }
}
