// Local admission only. A trusted dispatcher must honor each single-use permit.
import { DatabaseSync } from "node:sqlite";
import { closeSync, openSync } from "node:fs";

function units(s: string) {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(s) || !Number.isSafeInteger(Number(s)))
    throw Error("Expected integer micro-USD");
  return Number(s);
}
export function ledger(args: string[]) {
  const [op, path, id, value] = args;
  const count = { init: 3, reserve: 4, settle: 4, status: 2 }[op];
  if (!path || args.length !== count) throw Error("Invalid ledger arguments");
  if (op === "init") {
    units(id);
    closeSync(openSync(path, "wx", 0o600));
  }
  if (count === 4 && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id))
    throw Error("Invalid dispatch ID");
  if (op !== "init") closeSync(openSync(path, "r+"));
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE",
    );
    if (op === "init") {
      db.exec(
        "CREATE TABLE limits(cap INTEGER NOT NULL) STRICT; CREATE TABLE holds(id TEXT PRIMARY KEY, bound INTEGER NOT NULL, actual INTEGER) STRICT",
      );
      db.prepare("INSERT INTO limits VALUES (?)").run(units(id));
    }
    const cap = BigInt(
      db.prepare("SELECT cap FROM limits").get()!.cap as number,
    );
    function snapshot() {
      const q = db.prepare(
        "SELECT coalesce(sum(actual),0) spent, coalesce(sum(CASE WHEN actual IS NULL THEN bound ELSE 0 END),0) pending, count(*) FILTER (WHERE actual>bound) breaches FROM holds",
      );
      q.setReadBigInts(true);
      return q.get() as Record<string, bigint>;
    }
    let permit = false;
    if (op === "reserve") {
      const amount = units(value);
      if (amount === 0) throw Error("A positive bound is required");
      const s = snapshot();
      if (!s.breaches && s.spent + s.pending + BigInt(amount) <= cap) {
        permit =
          db
            .prepare("INSERT OR IGNORE INTO holds(id,bound) VALUES (?,?)")
            .run(id, amount).changes === 1;
      }
    }
    if (op === "settle") {
      const actual = units(value);
      const row = db.prepare("SELECT actual FROM holds WHERE id=?").get(id);
      if (!row || (row.actual !== null && row.actual !== actual))
        throw Error("Unknown or conflicting settlement");
      db.prepare("UPDATE holds SET actual=? WHERE id=?").run(actual, id);
    }
    const s = snapshot();
    db.exec("COMMIT");
    return {
      permit,
      capMicros: String(cap),
      settledMicros: String(s.spent),
      pendingMicros: String(s.pending),
      frozen: s.breaches > 0n,
    };
  } finally {
    db.close();
  }
}
