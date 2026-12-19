import type { Attempt, Pair, Run, Study } from "./types.js";

const IDENTIFIER = /^[A-Za-z0-9](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-])*$/;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_TASKS = 1_000;
const MAX_ATTEMPTS_PER_RUN = 100;
const MAX_TOTAL_ATTEMPTS = 10_000;
const MAX_COST_MICROS = 1_000_000_000_000_000;
const MAX_REVIEW_SECONDS = 31_536_000;
export const MAX_TOKENS = 1_000_000_000_000;

type RecordValue = Record<string, unknown>;

function invalid(path: string, expected: string): never {
  throw new TypeError(`${path} must be ${expected}`);
}

function exactRecord(
  value: unknown,
  path: string,
  keys: readonly string[],
): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid(path, "an object");
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid(path, "a plain object");
  }

  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    return invalid(
      path,
      `an object with exactly these keys: ${keys.join(", ")}`,
    );
  }

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`${path}.${key}`, "an enumerable data property");
    }
  }

  return value as RecordValue;
}

function exactArray(
  value: unknown,
  path: string,
  maxLength: number,
): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return invalid(path, "an array");
  }
  if (value.length > maxLength) {
    return invalid(path, `an array with at most ${maxLength} items`);
  }

  const ownKeys = Reflect.ownKeys(value);
  const expectedArrayKeys = new Set<string>([
    "length",
    ...Array.from({ length: value.length }, (_, index) => String(index)),
  ]);
  if (
    ownKeys.length !== expectedArrayKeys.size ||
    ownKeys.some((key) => !expectedArrayKeys.has(String(key)))
  ) {
    return invalid(path, "a dense array without extra properties");
  }

  const items: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const key = String(index);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`${path}[${index}]`, "an array item");
    }
    items.push(descriptor.value);
  }
  return items;
}

function identifier(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    !IDENTIFIER.test(value)
  ) {
    return invalid(
      path,
      `a safe identifier of 1-${MAX_IDENTIFIER_LENGTH} ASCII characters`,
    );
  }
  return value;
}

function metric(value: unknown, path: string, max: number): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > max
  ) {
    return invalid(
      path,
      `null or a nonnegative safe integer no greater than ${max}`,
    );
  }
  return value;
}

function parseAttempt(value: unknown, path: string): Attempt {
  const record = exactRecord(value, path, [
    "costMicros",
    "reviewSeconds",
    "tokens",
  ]);
  return {
    costMicros: metric(
      record.costMicros,
      `${path}.costMicros`,
      MAX_COST_MICROS,
    ),
    reviewSeconds: metric(
      record.reviewSeconds,
      `${path}.reviewSeconds`,
      MAX_REVIEW_SECONDS,
    ),
    tokens: metric(record.tokens, `${path}.tokens`, MAX_TOKENS),
  };
}

function parseRun(
  value: unknown,
  path: string,
  attemptBudget: { total: number },
): Run {
  const record = exactRecord(value, path, ["status", "attempts"]);
  const status = record.status;
  if (
    status !== "accepted" &&
    status !== "failed" &&
    status !== "critical" &&
    status !== "incomplete"
  ) {
    return invalid(
      `${path}.status`,
      "accepted, failed, critical, or incomplete",
    );
  }

  const rawAttempts = exactArray(
    record.attempts,
    `${path}.attempts`,
    MAX_ATTEMPTS_PER_RUN,
  );
  if (status !== "incomplete" && rawAttempts.length === 0) {
    return invalid(`${path}.attempts`, "nonempty unless the run is incomplete");
  }
  attemptBudget.total += rawAttempts.length;
  if (attemptBudget.total > MAX_TOTAL_ATTEMPTS) {
    return invalid(
      "study.tasks",
      `no more than ${MAX_TOTAL_ATTEMPTS} attempts in total`,
    );
  }

  return {
    status,
    attempts: rawAttempts.map((attempt, index) =>
      parseAttempt(attempt, `${path}.attempts[${index}]`),
    ),
  };
}

function parsePair(
  value: unknown,
  index: number,
  budget: { total: number },
): Pair {
  const path = `study.tasks[${index}]`;
  const record = exactRecord(value, path, ["id", "baseline", "candidate"]);
  return {
    id: identifier(record.id, `${path}.id`),
    baseline: parseRun(record.baseline, `${path}.baseline`, budget),
    candidate: parseRun(record.candidate, `${path}.candidate`, budget),
  };
}

/** Validate an untrusted study and return a fresh, allowlisted copy. */
export function validate(value: unknown): Study {
  const hasBasis = value != null && Object.hasOwn(value, "costBasis");
  const record = exactRecord(value, "study", [
    ...(hasBasis ? ["costBasis"] : []),
    "version",
    "synthetic",
    "commit",
    "evaluator",
    "environment",
    "baseline",
    "candidate",
    "tasks",
  ]);

  if (record.version !== 1) return invalid("study.version", "the number 1");
  if (typeof record.synthetic !== "boolean")
    return invalid("study.synthetic", "a boolean");

  const basis = record.costBasis;
  if (hasBasis && basis !== "provider" && basis !== "estimate")
    return invalid("study.costBasis", "provider or estimate");
  if (record.baseline === record.candidate)
    return invalid("study.candidate", "distinct from baseline");
  const tasks = exactArray(record.tasks, "study.tasks", MAX_TASKS);
  if (tasks.length === 0) return invalid("study.tasks", "a nonempty array");

  const budget = { total: 0 };
  const pairs = tasks.map((task, index) => parsePair(task, index, budget));
  const ids = new Set<string>();
  for (const pair of pairs) {
    if (ids.has(pair.id))
      return invalid("study.tasks", "tasks with unique ids");
    ids.add(pair.id);
  }

  return {
    version: 1,
    synthetic: record.synthetic,
    ...(basis === "provider" || basis === "estimate"
      ? { costBasis: basis }
      : {}),
    commit: identifier(record.commit, "study.commit"),
    evaluator: identifier(record.evaluator, "study.evaluator"),
    environment: identifier(record.environment, "study.environment"),
    baseline: identifier(record.baseline, "study.baseline"),
    candidate: identifier(record.candidate, "study.candidate"),
    tasks: pairs,
  };
}
