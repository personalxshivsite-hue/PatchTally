const IDENTIFIER = /^[A-Za-z0-9](?:[A-Za-z0-9_-]|\.[A-Za-z0-9_-])*$/;
const MAX_IDENTIFIER_LENGTH = 64;
const MAX_RECORDS_PER_SIDE = 10_000;
const MAX_COST_MICROS = 1_000_000_000_000_000;

type RecordValue = Record<string, unknown>;
type Issue =
  | "aggregate_overflow"
  | "local_conflicts"
  | "local_duplicates"
  | "no_records"
  | "provider_conflicts"
  | "provider_duplicates"
  | "unknown_local_estimates"
  | "unknown_provider_amounts"
  | "unmatched_local_ids"
  | "unmatched_provider_ids";

export interface Reconciliation {
  format: "patchtally-charge-reconciliation";
  providerRecords: number;
  localRecords: number;
  providerUniqueIds: number;
  localUniqueIds: number;
  providerDuplicates: number;
  localDuplicates: number;
  providerConflictIds: number;
  localConflictIds: number;
  conflictIds: number;
  commonIds: number;
  providerOnlyIds: number;
  localOnlyIds: number;
  comparableIds: number;
  unknownProviderAmounts: number;
  unknownLocalEstimates: number;
  differingIds: number;
  providerTotalMicros: number | null;
  localEstimateTotalMicros: number | null;
  comparableDifferenceMicros: number | null;
  complete: boolean;
  issues: Issue[];
}

interface ChargeRecord {
  id: string;
  amount: number | null;
}

interface IdState {
  values: Set<string>;
  amount: number | null;
}

const issueOrder: readonly Issue[] = [
  "aggregate_overflow",
  "local_conflicts",
  "local_duplicates",
  "no_records",
  "provider_conflicts",
  "provider_duplicates",
  "unknown_local_estimates",
  "unknown_provider_amounts",
  "unmatched_local_ids",
  "unmatched_provider_ids",
];

function invalid(path: string, expected: string): never {
  throw new TypeError(`${path} must be ${expected}`);
}

function exactRecord(
  value: unknown,
  path: string,
  keys: readonly string[],
): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid(path, "a plain object");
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

function exactArray(value: unknown, path: string): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return invalid(path, "an array");
  }
  if (value.length > MAX_RECORDS_PER_SIDE) {
    return invalid(path, `an array with at most ${MAX_RECORDS_PER_SIDE} items`);
  }
  const expected = new Set<string>([
    "length",
    ...Array.from({ length: value.length }, (_, index) => String(index)),
  ]);
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== expected.size ||
    ownKeys.some((key) => !expected.has(String(key)))
  ) {
    return invalid(path, "a dense array without extra properties");
  }

  const items: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return invalid(`${path}[${index}]`, "an array item");
    }
    items.push(descriptor.value);
  }
  return items;
}

function parseId(value: unknown, path: string): string {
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

function parseAmount(value: unknown, path: string): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_COST_MICROS
  ) {
    return invalid(
      path,
      `null or a nonnegative safe integer no greater than ${MAX_COST_MICROS}`,
    );
  }
  return value;
}

function parseRecords(
  value: unknown,
  path: string,
  amountKey: "costMicros" | "estimatedCostMicros",
): ChargeRecord[] {
  const items = exactArray(value, path);
  return items.map((item, index) => {
    const recordPath = `${path}[${index}]`;
    const record = exactRecord(item, recordPath, ["id", amountKey]);
    return {
      id: parseId(record.id, `${recordPath}.id`),
      amount: parseAmount(record[amountKey], `${recordPath}.${amountKey}`),
    };
  });
}

function valueKey(value: number | null): string {
  return value === null ? "null" : `n:${value}`;
}

function indexRecords(records: ChargeRecord[]): {
  byId: Map<string, IdState>;
  duplicates: number;
  conflictIds: number;
} {
  const byId = new Map<string, IdState>();
  let duplicates = 0;
  for (const record of records) {
    const key = valueKey(record.amount);
    const current = byId.get(record.id);
    if (!current) {
      byId.set(record.id, { values: new Set([key]), amount: record.amount });
    } else if (current.values.has(key)) {
      duplicates += 1;
    } else {
      current.values.add(key);
    }
  }
  let conflictIds = 0;
  for (const state of byId.values()) {
    if (state.values.size > 1) {
      conflictIds += 1;
      state.amount = null;
    }
  }
  return { byId, duplicates, conflictIds };
}

function sumUniqueValues(byId: Map<string, IdState>): {
  total: number | null;
  unknown: number;
  overflow: boolean;
} {
  let total = 0;
  let unknown = 0;
  let overflow = false;
  for (const state of byId.values()) {
    if (state.values.size !== 1 || state.amount === null) {
      unknown += 1;
      continue;
    }
    total += state.amount;
    if (!Number.isSafeInteger(total)) overflow = true;
  }
  return {
    total: unknown === 0 && !overflow ? total : null,
    unknown,
    overflow,
  };
}

/** Validate and reconcile provider charges against local estimates by ID. */
export function reconcile(input: unknown): Reconciliation {
  const root = exactRecord(input, "input", [
    "version",
    "providerCharges",
    "localEstimates",
  ]);
  if (root.version !== 1) return invalid("input.version", "the number 1");

  const providerRecords = parseRecords(
    root.providerCharges,
    "input.providerCharges",
    "costMicros",
  );
  const localRecords = parseRecords(
    root.localEstimates,
    "input.localEstimates",
    "estimatedCostMicros",
  );

  const provider = indexRecords(providerRecords);
  const local = indexRecords(localRecords);
  const providerTotal = sumUniqueValues(provider.byId);
  const localTotal = sumUniqueValues(local.byId);
  const ids = new Set([...provider.byId.keys(), ...local.byId.keys()]);

  let commonIds = 0;
  let providerOnlyIds = 0;
  let localOnlyIds = 0;
  let conflictIds = 0;
  let comparableIds = 0;
  let differingIds = 0;
  let comparableDifference = 0;
  let differenceOverflow = false;

  for (const id of ids) {
    const providerState = provider.byId.get(id);
    const localState = local.byId.get(id);
    const providerConflict =
      providerState?.values.size !== undefined && providerState.values.size > 1;
    const localConflict =
      localState?.values.size !== undefined && localState.values.size > 1;

    if (providerConflict || localConflict) conflictIds += 1;
    if (providerState && localState) {
      commonIds += 1;
      if (
        !providerConflict &&
        !localConflict &&
        providerState.amount !== null &&
        localState.amount !== null
      ) {
        comparableIds += 1;
        const difference = providerState.amount - localState.amount;
        comparableDifference += difference;
        if (!Number.isSafeInteger(comparableDifference))
          differenceOverflow = true;
        if (difference !== 0) differingIds += 1;
      }
    } else if (providerState) {
      providerOnlyIds += 1;
    } else {
      localOnlyIds += 1;
    }
  }

  const issues = new Set<Issue>();
  if (providerRecords.length + localRecords.length === 0)
    issues.add("no_records");
  if (provider.duplicates > 0) issues.add("provider_duplicates");
  if (local.duplicates > 0) issues.add("local_duplicates");
  if (provider.conflictIds > 0) issues.add("provider_conflicts");
  if (local.conflictIds > 0) issues.add("local_conflicts");
  if (providerTotal.unknown > 0) issues.add("unknown_provider_amounts");
  if (localTotal.unknown > 0) issues.add("unknown_local_estimates");
  if (providerOnlyIds > 0) issues.add("unmatched_provider_ids");
  if (localOnlyIds > 0) issues.add("unmatched_local_ids");
  if (providerTotal.overflow || localTotal.overflow || differenceOverflow) {
    issues.add("aggregate_overflow");
  }

  const complete =
    ids.size > 0 &&
    commonIds === ids.size &&
    conflictIds === 0 &&
    providerTotal.unknown === 0 &&
    localTotal.unknown === 0 &&
    !providerTotal.overflow &&
    !localTotal.overflow &&
    !differenceOverflow;

  return {
    format: "patchtally-charge-reconciliation",
    providerRecords: providerRecords.length,
    localRecords: localRecords.length,
    providerUniqueIds: provider.byId.size,
    localUniqueIds: local.byId.size,
    providerDuplicates: provider.duplicates,
    localDuplicates: local.duplicates,
    providerConflictIds: provider.conflictIds,
    localConflictIds: local.conflictIds,
    conflictIds,
    commonIds,
    providerOnlyIds,
    localOnlyIds,
    comparableIds,
    unknownProviderAmounts: providerTotal.unknown,
    unknownLocalEstimates: localTotal.unknown,
    differingIds,
    providerTotalMicros: providerTotal.total,
    localEstimateTotalMicros: localTotal.total,
    comparableDifferenceMicros:
      differenceOverflow || comparableIds === 0 ? null : comparableDifference,
    complete,
    issues: issueOrder.filter((issue) => issues.has(issue)),
  };
}
