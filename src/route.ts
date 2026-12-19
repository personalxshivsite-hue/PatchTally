export const TASK_CLASSES = [
  "exploration",
  "routine",
  "implementation",
  "complex",
  "architecture",
] as const;

export type TaskClass = (typeof TASK_CLASSES)[number];
export type CodexModel = "gpt-6-luna" | "gpt-6-sol" | "gpt-6-astra";
export type ReasoningEffort = "high" | "xhigh";

export interface RouteChoice {
  model: CodexModel;
  effort: ReasoningEffort;
}

export interface RouteInput {
  taskClass: TaskClass;
  rules?: Partial<Record<TaskClass, RouteChoice>>;
}

const MODELS = new Set<CodexModel>(["gpt-6-luna", "gpt-6-sol", "gpt-6-astra"]);
const EFFORTS = new Set<ReasoningEffort>(["high", "xhigh"]);

const DEFAULTS: Record<TaskClass, RouteChoice> = {
  exploration: { model: "gpt-6-luna", effort: "high" },
  routine: { model: "gpt-6-luna", effort: "high" },
  implementation: { model: "gpt-6-sol", effort: "high" },
  complex: { model: "gpt-6-astra", effort: "high" },
  architecture: { model: "gpt-6-astra", effort: "xhigh" },
};

/**
 * Copy a plain data object while rejecting unknown keys and accessors.
 * Routing input is configuration, so getters, class instances and prototypes
 * are deliberately not evaluated or accepted.
 */
function readRecord(
  value: unknown,
  label: string,
  allowedKeys: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }

  const copied: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowedKeys.includes(key)) {
      throw new TypeError(`${label} contains an unsupported key`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError(`${label} must contain data properties only`);
    }
    copied[key] = descriptor.value;
  }
  return copied;
}

function isTaskClass(value: string): value is TaskClass {
  return (TASK_CLASSES as readonly string[]).includes(value);
}

function readChoice(value: unknown, label: string): RouteChoice {
  const choice = readRecord(value, label, ["model", "effort"]);
  if (
    typeof choice.model !== "string" ||
    !MODELS.has(choice.model as CodexModel)
  ) {
    throw new TypeError(`${label}.model is not allowlisted`);
  }
  if (
    typeof choice.effort !== "string" ||
    !EFFORTS.has(choice.effort as ReasoningEffort)
  ) {
    throw new TypeError(`${label}.effort is not allowlisted`);
  }
  return {
    model: choice.model as CodexModel,
    effort: choice.effort as ReasoningEffort,
  };
}

/** Deterministically route an explicitly classified task; reject unknown input. */
export function route(input: unknown): { model: string; effort: string } {
  const record = readRecord(input, "input", ["taskClass", "rules"]);
  if (typeof record.taskClass !== "string" || !isTaskClass(record.taskClass)) {
    throw new TypeError("input.taskClass is not supported");
  }
  const taskClass = record.taskClass;
  let rules: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  if (record.rules !== undefined) {
    rules = readRecord(record.rules, "input.rules", TASK_CLASSES);
  }

  const checkedRules: Partial<Record<TaskClass, RouteChoice>> = {};
  for (const key of Object.keys(rules)) {
    if (!isTaskClass(key)) {
      // `readRecord` already rejects these; keep this guard for type safety.
      throw new TypeError("input.rules contains an unsupported task class");
    }
    checkedRules[key] = readChoice(rules[key], `input.rules.${key}`);
  }

  const selected = checkedRules[taskClass] ?? DEFAULTS[taskClass];
  return { model: selected.model, effort: selected.effort };
}
