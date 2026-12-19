import type { Provider } from "./provider.js";
import { tasks } from "./grade.js";
import { codexCall, parseCodex } from "./live.js";
import { grok } from "./providers/grok.js";
import { claude, gemini } from "./providers/google.js";
import { opencode, qwen } from "./providers/open.js";
import { copilot, cursor } from "./providers/editor.js";
import { aider, ollama, localModel } from "./providers/local.js";

export const providers: Record<string, Provider> = {
  codex: { build: codexCall, parse: parseCodex },
  grok,
  claude,
  gemini,
  opencode,
  qwen,
  copilot,
  cursor,
  aider,
  ollama,
};

// Both live dispatch and offline analysis derive labels from validated requests.
// The offline reader never loads a custom profile or builds an invocation.
export function lineup(names: unknown[], maxCalls: unknown) {
  if (
    names.length < 2 ||
    names.length > 12 ||
    maxCalls !== names.length * tasks.length
  )
    throw Error(
      "Select 2–12 agents and explicitly authorize exactly " +
        names.length * tasks.length +
        " calls",
    );
  const seen = new Set<string>();
  return names.map((requested, i) => {
    if (typeof requested !== "string" || seen.has(requested))
      throw Error("Invalid or duplicate agent or model");
    const [key, model, ...rest] = requested.split("=");
    if (
      rest.length ||
      (model !== undefined &&
        !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,126}$/.test(model))
    )
      throw Error("Invalid agent or model");
    if (key === "custom" && model !== undefined)
      throw Error("Set the custom model in its argument list");
    if (key !== "custom" && !Object.hasOwn(providers, key))
      throw Error("Unknown agent. See --help");
    if (key === "aider" || key === "ollama") localModel(model, key);
    seen.add(requested);
    return { key, model, label: key + "-" + (i + 1), requested };
  });
}
