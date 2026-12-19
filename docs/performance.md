# Measuring rollout inspection

The default Node inspector streams Codex JSONL. The optional Rust executable reads the same input and emits the same aggregate schema. The earlier 0.1.0-rc.3 CLI read the whole file and refused inputs over 64 MiB.

## Observations on one Linux host

The benchmark generates one synthetic session with repeated cumulative usage reports. Every measured invocation produced the same parsed JSON for its input size. The runner also checked the number of usage events, the final cumulative total and the completeness flag. No model was called.

| Usage records and raw samples | Size | Repeats | Earlier Node | Streaming Node | Standalone Rust | Node with Rust |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [180,000](measurements/180k.json) | 36.7 MiB | 5 | 568 ms | 419 ms | 241 ms | 339 ms |
| [1,000,000](measurements/1m.json) | 207.0 MiB | 5 | Over limit | 2.121 s | 1.351 s | 1.375 s |
| [5,000,000](measurements/5m.json) | 1.03 GiB | 3 | Over limit | 8.970 s | 6.248 s | 5.873 s |

These are median elapsed times from process launch through exit, with a rotating start order. The larger runs omit the older CLI because of its documented input cap. The wrapper runs the same Rust binary as the standalone command, plus a Node parent. The wrapper's lower median in the largest case illustrates noise in three samples. It provides no evidence of a wrapper speed advantage.

| Usage records | Earlier Node | Streaming Node | Standalone Rust |
| --- | ---: | ---: | ---: |
| 180,000 | 138.1 MiB | 46.3 MiB | 11.8 MiB |
| 1,000,000 | Over limit | 46.3 MiB | 11.8 MiB |
| 5,000,000 | Over limit | 46.3 MiB | 11.8 MiB |

Memory figures are medians of Linux `wait4` peak RSS readings. The launcher can impose a measurement floor, particularly for the small native process. These figures include process overhead. The wrapper starts a child process, so the script omits its combined memory figure. Large individual JSON objects and last-usage-only logs with many distinct turn IDs have different memory requirements.

## Reproduce

The measurements used Linux x86-64, an AMD EPYC 9V74 virtual CPU, Node 24.22.3, Rust 1.100.1 with the release profile and Python 3.12.14. The temporary file was generated immediately before inspection. File generation and compilation were excluded. No cache flush or CPU pinning was performed. The benchmark uses a shared host and small repeat counts. Results can vary with machine, OS, background load and log shape.

From a trusted checkout on Linux with Node, Python 3 and Rust installed, run the following commands. The largest case requires over 1 GiB of free temporary storage.

```sh
npm ci --ignore-scripts
npm run test:native
python3 scripts/bench-inspect.py --rows 180000 --repeats 5
python3 scripts/bench-inspect.py --rows 1000000 --repeats 5
python3 scripts/bench-inspect.py --rows 5000000 --repeats 3
```

To include the previous implementation, build commit `80d2b0342fe024a274125fa0cf5ed3e47e0ce2e4` in a separate checkout and add `--baseline ../older-checkout/dist/src/cli.js` to the 180,000-row command. The runner executes the supplied JavaScript file. Use only trusted code.

The measurements describe local inspection of synthetic cumulative records. They say nothing about provider latency, token pricing, editing quality, or Windows performance. For supported record types and parser limits, see [Codex rollout accounting](codex.md).
