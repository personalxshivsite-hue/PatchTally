# Check a signed billing export

Use `patchtally reconcile` for the [unsigned comparison](reconcile.md). Its
`complete` flag describes coverage. For a stricter check against an independently
trusted signer, run `patchtally verify-billing`.

## Try the synthetic fixture

From the repository root, with the Rust CLI on your path, run

```sh
d=examples/billing-synthetic
patchtally verify-billing "$d/calls.json" "$d/statement.json" \
  --signature "$d/signature.hex" --key "$d/key.hex"
```

The two invented requests total 170 USD micro-units ($0.000170). Expect
`signatureValid: true`, `verified: true`, and an empty `issues` array. This
fixture uses a throwaway signing key and demonstrates the file format only.
Never use the example public key to establish trust in production data.

## Establish trust before running

1. Obtain the billing signer's **raw Ed25519 public key** from an authenticated
   source independent of the statement. Pin it to the expected provider and
   account, and check rotation or revocation with the issuer. Supply a file
   containing its 32 bytes encoded as 64 hex digits.
2. Obtain the original export and its detached 64-byte Ed25519 signature
   (128 hex digits). The signature covers every byte of the UTF-8 JSON file,
   including whitespace and the final newline if present. Keep the original
   line endings and field order. Hex files may have surrounding whitespace.
3. Select a complete local record of the intended calls, including retries
   and failures. Compare only one provider, account and currency at a time.
   Use the same command with your three evidence files and pinned public key.
   Add `--out report.json` to save the aggregate report.

This offline command requires the signer to issue the schema below. Reformatting
a provider CSV, signing it yourself, or taking a key from the same untrusted
source cannot establish provider provenance. If the provider only supplies an
unsigned export, use the unsigned comparison and retain the source separately.

## File format

The editing runner can write a local `calls.json` when billing is configured.
That runner expects one request receipt per trial and uses USD. Keep missing
receipts visible. If an agent makes several requests in a trial, capture a
separate complete per-request log for verification. Combining charges under a
single request ID would lose the one-to-one mapping.

The local file has exactly these fields.

```json
{
  "version": 1,
  "provider": "synthetic-provider",
  "account": "example-only",
  "currency": "USD",
  "calls": [
    {
      "requestId": "synthetic-001",
      "inputTokens": 80,
      "outputTokens": 10,
      "estimatedCostMicros": 120
    }
  ]
}
```

The signed statement has the same shape, replacing `estimatedCostMicros` with
`costMicros` in every call. Both sides must use the same token accounting
convention. Each amount is an integer count of millionths of the named currency
from zero through 1,000,000,000,000,000. Counts are nonnegative JSON integers
up to 9,007,199,254,740,991. Zero is a known value. Use explicit `null` for
unknown per-call fields and retain the row. Unknown values prevent verification.

Provider, account and request IDs are case-sensitive ASCII strings of 1–64
characters. Start with a letter or digit, then use letters, digits, underscores,
hyphens or dots. Consecutive or trailing dots are invalid. Currency uses three
uppercase ASCII letters. Each file can contain up to 10,000 calls. Extra or
omitted fields are invalid. Keep these files private because they contain
account and request identifiers.

## Read the result

Require a successful command and a top-level **`verified: true`**. Invalid
signatures, malformed keys or invalid schemas raise an error. A valid signature
alone only authenticates the supplied bytes under the supplied key.

Verification requires the scopes to agree and each request ID to occur exactly
once on both sides. Both sets must be nonempty. For each ID, input tokens,
output tokens and cost must all match exactly. Any unknown, duplicate,
conflict, unmatched ID, unsafe aggregate or discrepancy prevents verification.
There is no rounding tolerance or cancellation between requests.

The aggregate report omits identifiers. `reconciliation` contains the unsigned
comparison, including its [issue codes](reconcile.md). Scope mismatches or
missing IDs leave it null to avoid comparing unrelated or partial records.
`differingUsageIds` counts mismatches among known pairs and is null when a join
is ambiguous. Check the top-level `issues` for scope, missing ID, unknown usage,
`usage_mismatch` and `cost_mismatch` failures as well.

A match establishes agreement for the supplied records under the selected key.
It cannot detect an omitted call absent from both files, prove the local log
was unmodified, establish freshness, or certify payment, taxes, discounts,
subscription allocation or an entire account balance. Retain the original
evidence, record the trusted key's provenance and check coverage separately.
