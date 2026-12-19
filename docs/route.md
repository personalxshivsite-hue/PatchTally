# Deterministic task routing

`src/route.ts` exports `route(input: unknown)`, a local deterministic policy
lookup. It does not inspect prompts or infer task classes. The caller must pass
an explicit `taskClass` from this fixed set:

- `exploration`
- `routine`
- `implementation`
- `complex`
- `architecture`

The default mapping is:

| Task class | Model | Effort |
| --- | --- | --- |
| `exploration` | `gpt-6-luna` | `high` |
| `routine` | `gpt-6-luna` | `high` |
| `implementation` | `gpt-6-sol` | `high` |
| `complex` | `gpt-6-astra` | `high` |
| `architecture` | `gpt-6-astra` | `xhigh` |

An optional `rules` object overrides defaults for exact task classes. All rules
are validated even if the current request will not select them. Models are
limited to `gpt-6-luna`, `gpt-6-sol`, and `gpt-6-astra`; efforts are limited to
`high` and `xhigh`. Unknown classes, keys, models, efforts, arrays, class
instances, and accessor properties throw a `TypeError` rather than falling
back to a default.

```ts
import { route } from "../src/route.js";

route({ taskClass: "architecture" });
// { model: "gpt-6-astra", effort: "xhigh" }
```

See [`examples/route.json`](../examples/route.json) for an override example.
This module only selects a configured pair; it does not call Codex, verify the
host's model availability, or make quality or cost claims.
