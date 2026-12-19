import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ledger } from "../src/ledger.js";
test("concurrent permits, restart, duplicate prevention, settlement and breach freeze", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pt-cap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "cap.db");
  assert.throws(() => ledger(["status", db]));
  ledger(["init", db, "100"]);
  assert.throws(() => ledger(["init", db, "200"]));
  const results = await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      try {
        return JSON.parse(
          (
            await promisify(execFile)(process.execPath, [
              "dist/src/cli.js",
              "ledger",
              "reserve",
              db,
              String(i),
              "15",
            ])
          ).stdout,
        ).permit;
      } catch (e: any) {
        assert.equal(e.code, 1);
        assert.equal(JSON.parse(e.stdout).permit, false);
        return false;
      }
    }),
  );
  assert.equal(results.filter(Boolean).length, 6);
  assert.equal(ledger(["status", db]).pendingMicros, "90");
  const id = String(results.indexOf(true));
  assert.equal(ledger(["reserve", db, id, "1"]).permit, false);
  assert.equal(ledger(["settle", db, id, "16"]).frozen, true);
  assert.equal(ledger(["settle", db, id, "16"]).settledMicros, "16");
  assert.throws(() => ledger(["settle", db, id, "0"]));
  assert.equal(ledger(["reserve", db, "new", "1"]).permit, false);
});
