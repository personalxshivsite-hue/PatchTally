# Study format

PatchTally accepts a version 1 study as JSON. A study compares a baseline run and a candidate run for each task. The validator rejects unknown fields at every object level and returns a fresh copy containing only validated fields.

```json
{
  "version": 1,
  "synthetic": true,
  "commit": "a1b2c3d4",
  "evaluator": "patchtally-v1",
  "environment": "linux-node22",
  "baseline": "model-a",
  "candidate": "model-b",
  "tasks": [
    {
      "id": "task-001",
      "baseline": {
        "status": "accepted",
        "attempts": [
          { "costMicros": 1200, "reviewSeconds": 8, "tokens": 4200 }
        ]
      },
      "candidate": {
        "status": "incomplete",
        "attempts": []
      }
    }
  ]
}
```

## Fields

- `version` is the number `1`; `synthetic` is a boolean.
- `commit`, `evaluator`, `environment`, `baseline`, and `candidate` are safe identifiers. Task `id` values use the same format and must be unique within the study.
- An identifier is 1–64 ASCII characters: it starts with a letter or digit, then contains only letters, digits, `_`, `-`, and dot-separated nonempty segments. Spaces, slashes, backslashes, control characters, markup, and URLs are not allowed.
- Each task has exactly `id`, `baseline`, and `candidate`. Each run has exactly `status` and `attempts`.
- A run status is `accepted`, `failed`, `critical`, or `incomplete`. Runs must have at least one attempt unless status is `incomplete`.
- Each attempt has exactly `costMicros`, `reviewSeconds`, and `tokens`. Each value is either `null` (unknown) or a nonnegative safe integer. Cost is capped at 1,000,000,000,000,000 micro-units, review time at 31,536,000 seconds, and tokens at 1,000,000,000,000.

## Limits

- A study contains 1–1,000 tasks.
- A run contains at most 100 attempts; the whole study contains at most 10,000 attempts.
- Arrays must be dense and have no extra properties when passed as JavaScript values. Objects must be plain objects with exactly the documented enumerable data fields.

Keep identifiers short and non-sensitive. Do not put prompts, source code, file paths, repository URLs, credentials, or personal information in identifiers or attempt fields. The format deliberately has no free-text field.

Baseline and candidate identifiers must differ. An optional top-level `costBasis` field declares one common basis for every amount in both arms. Use `provider` only for reconciled USD charges or `estimate` for a consistent estimation method. Never mix estimates and provider charges, subscriptions or quota percentages. Keep the price source, dates and request mapping privately. An absent or estimated basis prevents a real study from receiving a review verdict. The declaration is caller supplied and cannot verify a billing source by itself.
