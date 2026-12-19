# Benchmark examples

`examples/demo.json` is the constructed E03 counterexample. It has ten paired
tasks. The baseline costs $10 per task and accepts nine. The candidate costs $2
for five tasks, $20 for five tasks, and accepts five. The candidate looks 80%
cheaper if you calculate only the five tasks both policies accepted, while total
assigned cost rises from $100 to $110 and acceptance falls from 9/10 to 5/10.
The values are synthetic and illustrate selection bias. Draw no conclusions about
real model performance or expected savings. Costs use integer USD micros
($10 = 10,000,000 micros). Tokens and review time are `null` because this
constructed example does not measure them.

Run the example offline from the checkout with the release binary on PATH.

```sh
patchtally demo
patchtally compare examples/demo.json --format html --out selection-bias.html
patchtally analyze --demo
```

The last command shows a separate synthetic timing example. For live work, choose [fixed tracing questions](agents.md) or [graded repository edits](edit.md). Review the [comparison method](method.md) and [billing evidence](billing.md) before interpreting cost differences.

The historical Retry-After example in commit `73517cb` used three assertions for numeric seconds, an HTTP date and a negative value. Its synthetic study had unknown cost, token and review-time fields.
