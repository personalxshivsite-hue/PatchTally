# Bounded dispatch planning

`budget(input)` is a pure planning helper. It greedily selects in-order items that fit a caller-supplied micro-USD cap, based only on explicit per-item hard upper bounds. It does not dispatch work, estimate cost, or enforce provider charges. The caller must enforce each supplied upper bound at runtime.

Input has exactly these fields:

- `capMicros`: required nonnegative safe integer, the total permitted cost in integer micro-USD units.
- `settledMicros`: known actual charges already settled, or `null` when unknown.
- `pendingMicros`: known reserved upper bounds for all work already dispatched but not yet settled, or `null` when unknown.
- `items`: up to 10,000 ordered entries, each with a unique safe `id` and `upperBoundMicros`. A `null` upper bound means the item cannot be safely dispatched.

The planner reserves `settledMicros + pendingMicros` first. It then walks items in input order. An item is selected only when its entire hard upper bound fits in the remaining cap. Items that do not fit are held, and later smaller items may still fit. This is conservative best-effort packing, not an optimal knapsack solution.

The result includes `dispatch` with selected IDs and bounds, `held` with a reason for each unselected ID, the sum already committed, planned cost, projected total upper bound, remaining cap, and a status:

- `ready`: existing commitments are known and within cap. Some items may still be held.
- `blocked`: settled or pending cost is unknown. No item is selected.
- `over_cap`: known existing commitments already exceed the cap. No item is selected.

When existing commitments are unknown, `remainingMicros` and projected `upperBoundMicros` are `null`; the planner never treats unknown as zero. When commitments already exceed the cap, no new work is selected and `remainingMicros` is `null`. An item with an unknown bound is held even if other known items can be planned. Identifiers are limited to 1–64 safe ASCII characters (letters/digits, `_`, `-`, and nonempty dot-separated segments). Input objects must have exactly the documented fields. Cost values must be integer numbers, not decimal strings or fractional USD values.

## Example

```sh
node --input-type=module -e 'import { budget } from "./dist/src/budget.js"; import fs from "node:fs"; console.log(budget(JSON.parse(fs.readFileSync("examples/budget.json", "utf8"))))'
```

The example starts with 35,000,000 micro-USD already committed from settled and pending work. It plans the first 30,000,000 item, holds an item that no longer fits, skips an unknown bound, then plans a smaller item. The resulting projected upper bound remains below the 100,000,000 micro-USD cap.

## Atomic local reservations

Use Node 22.13 or later with built-in SQLite. Keep the database on trusted local storage in a private directory. A successful reserve grants one permission to a cooperating dispatcher. Only dispatch on exit 0 **and** a parsed permit of true. Use a unique ID per external attempt.

```sh
node dist/src/cli.js ledger init account.sqlite 1000000
node dist/src/cli.js ledger reserve account.sqlite request-1 300000
node dist/src/cli.js ledger status account.sqlite
node dist/src/cli.js ledger settle account.sqlite request-1 250000
```

All amounts are integer USD micros. The first command creates a new local budget of one dollar. Each reservation locks for a transaction, checks settled and pending exposure, and commits before granting permission. Duplicate IDs cannot dispatch twice. Pending holds persist across cancellation or process failure. Settle only with a trusted final charge. A charge above its bound freezes future grants. A repeated identical settlement is safe. Conflicting settlements require manual reconciliation.

This is a local admission mechanism. It cannot enforce provider billing or prevent external calls. A true bound is required. Codex CLI turns have no verified upper dollar bound here, so the benchmark separately limits invocation count and does not draw against this ledger. Never release a reservation solely because a timeout elapsed.
