# Bounded dispatch planning

`patchtally budget INPUT.json` plans a batch offline. It greedily selects in-order items that fit a caller-supplied micro-USD cap, based only on explicit per-item hard upper bounds. It does not dispatch work, estimate cost, or enforce provider charges. The caller must enforce each supplied upper bound at runtime.

The input requires all four fields.

- `capMicros` is a required nonnegative safe integer, the total permitted cost in integer micro-USD units.
- `settledMicros` records known actual charges already settled, or `null` when unknown.
- `pendingMicros` records known reserved upper bounds for all work already dispatched but not yet settled, or `null` when unknown.
- `items` contains up to 10,000 ordered entries, each with a unique safe `id` and `upperBoundMicros`. A `null` upper bound means the item cannot be safely dispatched.

The planner reserves `settledMicros + pendingMicros` first. It then walks items in input order. An item is selected only when its entire hard upper bound fits in the remaining cap. Items that do not fit are held, and later smaller items may still fit. Selection depends on input order.

The result includes `dispatch` with selected IDs and bounds, `held` with a reason for each unselected ID, the sum already committed, planned cost, projected total upper bound, remaining cap, and one of three statuses.

- `ready` means existing commitments are known and within cap. Some items may still be held.
- `blocked` means settled or pending cost is unknown. No item is selected.
- `over_cap` means known existing commitments already exceed the cap. No item is selected.

When existing commitments are unknown, `remainingMicros` and projected `upperBoundMicros` are `null`. When commitments already exceed the cap, no new work is selected and `remainingMicros` is `null`. An item with an unknown bound is held even if other known items can be planned. Identifiers are limited to 1–64 safe ASCII characters (letters/digits, `_`, `-`, and nonempty dot-separated segments). Input objects must have exactly the documented fields. Use JSON integers from 0 through 9,007,199,254,740,991 for known amounts. The planner reports an over-cap total above this range as `null`.

## Example

```sh
patchtally budget examples/budget.json
```

The example starts with 35,000,000 micro-USD already committed from settled and pending work. It plans the first 30,000,000 item, holds an item that no longer fits, skips an unknown bound, then plans a smaller item. The resulting projected upper bound remains below the 100,000,000 micro-USD cap.

## Atomic local reservations

The Rust executable bundles SQLite. Keep the database on trusted local storage in a private directory. A successful reserve grants one permission to a cooperating dispatcher. Only dispatch on exit 0 **and** a parsed permit of true. Use a unique ID per external attempt.

```sh
patchtally ledger init account.sqlite 1000000
patchtally ledger reserve account.sqlite request-1 300000
patchtally ledger status account.sqlite
patchtally ledger settle account.sqlite request-1 250000
```

All amounts are integer USD micros. The first command creates a new local budget of one dollar. Each reservation locks for a transaction, checks settled and pending exposure, and commits before granting permission. Duplicate IDs cannot dispatch twice. Pending holds persist across cancellation or process failure. Settle only with a trusted final charge. A charge above its bound freezes future grants. A repeated identical settlement is safe. Conflicting settlements require manual reconciliation.

This is a local admission mechanism. It cannot enforce provider billing or prevent external calls. A true bound is required. Codex CLI turns have no verified upper dollar bound here, so the benchmark separately limits invocation count and does not draw against this ledger. Never release a reservation solely because a timeout elapsed. See [billing evidence](billing.md) for independent charge verification.
