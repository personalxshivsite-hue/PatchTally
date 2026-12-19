const MAX_ITEMS = 10_000;
const MAX_ID_LENGTH = 64;
const SAFE_ID = /^[A-Za-z0-9](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-])*$/;

export interface BudgetItem {
  id: string;
  upperBoundMicros: number;
}

export interface HeldBudgetItem {
  id: string;
  reason:
    | "missing_upper_bound"
    | "cap_exceeded"
    | "unknown_commitments"
    | "commitments_over_cap";
}

export interface BudgetPlan {
  status: "ready" | "blocked" | "over_cap";
  capMicros: number;
  settledMicros: number | null;
  pendingMicros: number | null;
  committedMicros: number | null;
  plannedMicros: number;
  upperBoundMicros: number | null;
  remainingMicros: number | null;
  dispatch: BudgetItem[];
  held: HeldBudgetItem[];
}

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
  if (prototype !== Object.prototype && prototype !== null)
    return invalid(path, "a plain object");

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

function exactArray(value: unknown, path: string): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return invalid(path, "an array");
  }
  if (value.length > MAX_ITEMS)
    return invalid(path, `an array with at most ${MAX_ITEMS} items`);

  const expectedKeys = new Set<string>([
    "length",
    ...Array.from({ length: value.length }, (_, index) => String(index)),
  ]);
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== expectedKeys.size ||
    ownKeys.some((key) => !expectedKeys.has(String(key)))
  ) {
    return invalid(path, "a dense array without extra properties");
  }

  const result: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`${path}[${index}]`, "an array item");
    }
    result.push(descriptor.value);
  }
  return result;
}

function integer(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return invalid(path, "a nonnegative safe integer number of micro-USD");
  }
  return value;
}

function commitment(value: unknown, path: string): number | null {
  return value === null ? null : integer(value, path);
}

function identifier(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_ID_LENGTH ||
    !SAFE_ID.test(value)
  ) {
    return invalid(
      path,
      `a safe identifier of 1-${MAX_ID_LENGTH} ASCII characters`,
    );
  }
  return value;
}

/**
 * Plan a batch of dispatches using only caller-supplied hard upper bounds.
 * Unknown existing commitments block the whole batch; unknown item bounds hold that item.
 */
export function budget(input: unknown): BudgetPlan {
  const record = exactRecord(input, "budget", [
    "capMicros",
    "settledMicros",
    "pendingMicros",
    "items",
  ]);
  const capMicros = integer(record.capMicros, "budget.capMicros");
  const settledMicros = commitment(
    record.settledMicros,
    "budget.settledMicros",
  );
  const pendingMicros = commitment(
    record.pendingMicros,
    "budget.pendingMicros",
  );
  const rawItems = exactArray(record.items, "budget.items");
  const items = rawItems.map((value, index) => {
    const path = `budget.items[${index}]`;
    const item = exactRecord(value, path, ["id", "upperBoundMicros"]);
    return {
      id: identifier(item.id, `${path}.id`),
      upperBoundMicros:
        item.upperBoundMicros === null
          ? null
          : integer(item.upperBoundMicros, `${path}.upperBoundMicros`),
    };
  });

  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id))
      return invalid("budget.items", "items with unique ids");
    ids.add(item.id);
  }

  const emptyPlan = (
    status: BudgetPlan["status"],
    committedMicros: number | null,
    reason: HeldBudgetItem["reason"],
  ): BudgetPlan => ({
    status,
    capMicros,
    settledMicros,
    pendingMicros,
    committedMicros,
    plannedMicros: 0,
    upperBoundMicros: committedMicros,
    remainingMicros: null,
    dispatch: [],
    held: items.map(({ id }) => ({ id, reason })),
  });

  if (settledMicros === null || pendingMicros === null) {
    return emptyPlan("blocked", null, "unknown_commitments");
  }

  // Subtraction avoids overflowing while still proving whether known commitments fit.
  if (settledMicros > capMicros || pendingMicros > capMicros - settledMicros) {
    const total = settledMicros + pendingMicros;
    return emptyPlan(
      "over_cap",
      Number.isSafeInteger(total) ? total : null,
      "commitments_over_cap",
    );
  }
  const committedMicros = settledMicros + pendingMicros;
  let remainingMicros = capMicros - committedMicros;
  const dispatch: BudgetItem[] = [];
  const held: HeldBudgetItem[] = [];
  let plannedMicros = 0;

  for (const item of items) {
    if (item.upperBoundMicros === null) {
      held.push({ id: item.id, reason: "missing_upper_bound" });
    } else if (item.upperBoundMicros <= remainingMicros) {
      dispatch.push({ id: item.id, upperBoundMicros: item.upperBoundMicros });
      remainingMicros -= item.upperBoundMicros;
      plannedMicros += item.upperBoundMicros;
    } else {
      held.push({ id: item.id, reason: "cap_exceeded" });
    }
  }

  return {
    status: "ready",
    capMicros,
    settledMicros,
    pendingMicros,
    committedMicros,
    plannedMicros,
    upperBoundMicros: capMicros - remainingMicros,
    remainingMicros,
    dispatch,
    held,
  };
}
