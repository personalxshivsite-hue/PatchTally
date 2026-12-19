# Deterministic task routing

`patchtally route INPUT.json` selects a model and effort offline. Supply an explicit `taskClass` from the following list.

- `exploration`
- `routine`
- `implementation`
- `complex`
- `architecture`

The default mapping depends on the task class.

| Task class | Model | Effort |
| --- | --- | --- |
| `exploration` | `gpt-6-luna` | `high` |
| `routine` | `gpt-6-luna` | `high` |
| `implementation` | `gpt-6-sol` | `high` |
| `complex` | `gpt-6-astra` | `high` |
| `architecture` | `gpt-6-astra` | `xhigh` |

An optional `rules` object overrides defaults for exact task classes. All rules
are validated even if the current request will not select them. Models are
limited to `gpt-6-luna`, `gpt-6-sol`, and `gpt-6-astra`. Effort must be `high` or `xhigh`. Unsupported classes, keys, models, efforts and malformed inputs exit 2.

```sh
patchtally route examples/route.json
```

The [sample input](../examples/route.json) selects `{"model":"gpt-6-sol","effort":"high"}`. Routing makes no provider calls and cannot verify availability, quality or charges.
