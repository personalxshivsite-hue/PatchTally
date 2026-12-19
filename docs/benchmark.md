# Benchmark examples

`examples/demo.json` is the constructed E03 counterexample. It has ten paired
tasks: the baseline costs $10 per task and accepts nine; the candidate costs $2
for five tasks, $20 for five tasks, and accepts five. The candidate looks 80%
cheaper if you calculate only the five tasks both policies accepted, while total
assigned cost rises from $100 to $110 and acceptance falls from 9/10 to 5/10.
The values are synthetic and illustrate selection bias; they are not measured
model performance or expected savings. Costs use integer USD micros
($10 = 10,000,000 micros). Tokens and review time are `null` because this
constructed example does not measure them.

`examples/benchmark.mjs` runs three deterministic checks against a small
Retry-After parser example: numeric seconds, an HTTP date, and a negative value.
The baseline and candidate statuses come from actual Node.js assertions in the
script. It emits a `Study`-shaped JSON document to stdout:

```sh
node examples/benchmark.mjs
```

This checks sample implementations only. The study is marked synthetic, and
cost, token, and review-time fields are `null`; it says nothing about a model,
provider bill, or real-world coding-agent success rate.
