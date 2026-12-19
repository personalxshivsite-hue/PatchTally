"""Linux end-to-end inspect benchmark. Run after building both release targets."""

import argparse
import json
import os
from pathlib import Path
import statistics
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]


def generate(path, rows):
    with path.open("wb") as stream:
        stream.write(b'{"type":"session_meta","payload":{"id":"synthetic"}}\n')
        for i in range(rows):
            stream.write(
                b'{"type":"event_msg","payload":{"type":"token_count","info":'
                b'{"total_token_usage":{"input_tokens":%d,"cached_input_tokens":%d,'
                b'"output_tokens":%d,"reasoning_output_tokens":%d,"total_tokens":%d}}}}\n'
                % (10 * i, 4 * i, 2 * i, i, 12 * i)
            )


def measure(command, path, wrapped=False):
    # A file avoids pipe backpressure while wait4 collects this child's RSS.
    with tempfile.TemporaryFile() as output:
        args = command + ["inspect", str(path)]
        if wrapped:
            args.extend(["--engine", "rust"])
        actions = [(os.POSIX_SPAWN_DUP2, output.fileno(), 1)]
        start = time.perf_counter_ns()
        pid = os.posix_spawnp(args[0], args, os.environ, file_actions=actions)
        _, status, usage = os.wait4(pid, 0)
        elapsed = time.perf_counter_ns() - start
        if status:
            raise RuntimeError(f"{command} failed with wait status {status}")
        output.seek(0)
        report = json.load(output)
    sample = {"elapsed_ms": elapsed / 1e6}
    # The Node wrapper starts a second process. wait4 does not give us the
    # combined simultaneous peak, so publish elapsed time only for that path.
    if not wrapped:
        sample["peak_rss_kib"] = usage.ru_maxrss
    return report, sample


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=int, default=180000)
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--baseline", type=Path, help="Earlier dist/src/cli.js")
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("Linux is required for wait4 peak RSS in KiB")
    if not 1 <= args.rows <= 5000000 or not 1 <= args.repeats <= 100:
        parser.error("Use 1–5000000 rows and 1–100 repeats")

    engines = {
        "node": ["node", str(ROOT / "dist/src/cli.js")],
        "rust": [str(ROOT / "native/target/release/patchtally-native")],
        "node_rust": ["node", str(ROOT / "dist/src/cli.js")],
    }
    if args.baseline:
        engines["baseline"] = ["node", str(args.baseline.resolve())]
    for command in engines.values():
        if not Path(command[-1]).is_file():
            parser.error(f"Missing executable or script {command[-1]}")

    samples = {name: [] for name in engines}
    expected = None
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "session.jsonl"
        generate(path, args.rows)
        size = path.stat().st_size
        for index in range(args.repeats):
            # Vary which engine runs first to reduce ordering effects.
            names = list(engines)
            offset = index % len(names)
            for name in names[offset:] + names[:offset]:
                report, sample = measure(engines[name], path, name == "node_rust")
                # Canonical JSON also distinguishes booleans from integer counters.
                canonical = json.dumps(report, sort_keys=True, allow_nan=False)
                if expected is None:
                    if not report["complete"] or report["tokenCountEvents"] != args.rows:
                        raise ValueError("Unexpected synthetic inspection result")
                    if report["tokens"]["totalTokens"] != 12 * (args.rows - 1):
                        raise ValueError("Synthetic cumulative total is incorrect")
                    expected = canonical
                elif canonical != expected:
                    raise ValueError(f"{name} output mismatch on round {index + 1}")
                samples[name].append(sample)

    results = {}
    for name, runs in samples.items():
        results[name] = {
            "median": {key: statistics.median(run[key] for run in runs) for key in runs[0]},
            "samples": runs,
        }
    print(json.dumps({
        "rows": args.rows, "bytes": size, "repeats": args.repeats,
        "outputs_equal": True, "results": results,
    }, indent=2))


if __name__ == "__main__":
    main()
