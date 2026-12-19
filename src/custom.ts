import type { Provider } from "./provider.js";

const MAX_COMMAND_LENGTH = 4_096;
const MAX_ARGUMENTS = 128;
const MAX_ARGUMENT_LENGTH = 8_192;
const SHELL_NAMES = new Set([
  "sh",
  "bash",
  "dash",
  "zsh",
  "fish",
  "ksh",
  "mksh",
  "csh",
  "tcsh",
  "ash",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

function invalid(message: string): never {
  throw new TypeError(message);
}

function readProfile(value: unknown): { command: string; args: string[] } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid("custom profile must be a plain object");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid("custom profile must be a plain object");
  }

  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== 2 ||
    keys.some(
      (key) => typeof key !== "string" || !["command", "args"].includes(key),
    )
  ) {
    return invalid("custom profile must contain exactly command and args");
  }
  for (const key of ["command", "args"]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`custom profile.${key} must be a data property`);
    }
  }

  const record = value as Record<string, unknown>;
  if (
    typeof record.command !== "string" ||
    record.command.length < 2 ||
    record.command.length > MAX_COMMAND_LENGTH ||
    record.command.includes("\0")
  ) {
    return invalid(
      `custom profile.command must be an absolute executable path up to ${MAX_COMMAND_LENGTH} characters`,
    );
  }

  const command = record.command;
  let segments: string[];
  if (command.startsWith("/")) {
    segments = command.slice(1).split("/");
  } else if (/^[A-Za-z]:[\\/]/.test(command)) {
    segments = command.slice(3).split(/[\\/]/);
  } else if (command.startsWith("\\\\")) {
    segments = command.slice(2).split(/[\\/]/);
    if (segments.length < 3)
      return invalid(
        "custom profile.command must name an executable in an absolute path",
      );
  } else {
    return invalid(
      "custom profile.command must be an absolute executable path",
    );
  }
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return invalid(
      "custom profile.command must be a normalized executable path",
    );
  }
  const executable = segments.at(-1)!.toLowerCase();
  if (
    SHELL_NAMES.has(executable) ||
    /\.(?:sh|bash|bat|cmd|ps1)$/.test(executable)
  ) {
    return invalid("custom profile.command cannot invoke a shell");
  }

  if (
    !Array.isArray(record.args) ||
    Object.getPrototypeOf(record.args) !== Array.prototype
  ) {
    return invalid(
      "custom profile.args must be a plain array of fixed strings",
    );
  }
  const args = record.args as unknown[];
  if (args.length > MAX_ARGUMENTS)
    return invalid(
      `custom profile.args may contain at most ${MAX_ARGUMENTS} arguments`,
    );
  const expectedKeys = new Set<string>([
    "length",
    ...Array.from({ length: args.length }, (_, index) => String(index)),
  ]);
  const argKeys = Reflect.ownKeys(args);
  if (
    argKeys.length !== expectedKeys.size ||
    argKeys.some((key) => !expectedKeys.has(String(key)))
  ) {
    return invalid(
      "custom profile.args must be dense and have no extra properties",
    );
  }

  const fixedArgs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(args, String(index));
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`custom profile.args[${index}] must be a data item`);
    }
    const arg = descriptor.value;
    if (
      typeof arg !== "string" ||
      arg.length > MAX_ARGUMENT_LENGTH ||
      arg.includes("\0")
    ) {
      return invalid(
        `custom profile.args[${index}] must be a string up to ${MAX_ARGUMENT_LENGTH} characters without NUL`,
      );
    }
    fixedArgs.push(arg);
  }

  return { command, args: fixedArgs };
}

/** Create a direct-exec provider with fixed arguments and prompt-only stdin. */
export function custom(value: unknown): Provider {
  const profile = readProfile(value);
  return {
    build(prompt: string): { command: string; args: string[]; stdin: string } {
      if (typeof prompt !== "string") return invalid("prompt must be a string");
      return {
        command: profile.command,
        args: [...profile.args],
        stdin: prompt,
      };
    },
    parse(stdout: string): { answer: string; tokens: null } {
      if (typeof stdout !== "string" || !stdout.trim())
        return invalid(
          "custom provider stdout must contain one plain-text answer",
        );
      return { answer: stdout.trim(), tokens: null };
    },
  };
}
