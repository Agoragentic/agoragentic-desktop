"""Bounded local process monitor for the Obscura benchmark.

The command is passed as a JSON argv array. No shell is ever used. This file
deliberately reports no command paths, arguments, temporary paths or output
content in the saved report. Child output is returned over a private pipe.
"""
import argparse
import json
import subprocess
import sys
import threading
import time

try:
    import psutil
except ImportError as exc:  # pragma: no cover - environment setup failure
    raise SystemExit("benchmark monitor requires psutil") from exc


def descendants(process):
    try:
        return [process, *process.children(recursive=True)]
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return [process]


def run(argv, timeout):
    started = time.perf_counter()
    child = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             stdin=subprocess.DEVNULL, shell=False, text=True)
    root = psutil.Process(child.pid)
    samples = []
    used = {}
    stop = threading.Event()

    def sample():
        while not stop.is_set():
            rss = 0
            for item in descendants(root):
                try:
                    rss += item.memory_info().rss
                    times = item.cpu_times()
                    used[item.pid] = times.user + times.system
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
            samples.append(rss)
            stop.wait(0.012)

    thread = threading.Thread(target=sample, daemon=True)
    thread.start()
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        for item in reversed(descendants(root)):
            try:
                item.kill()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
        stdout, stderr = child.communicate()
    finally:
        stop.set()
        thread.join(timeout=1)
    elapsed = (time.perf_counter() - started) * 1000
    return {
        "exitCode": child.returncode,
        "timedOut": timed_out,
        "elapsedMs": round(elapsed, 3),
        "peakRssBytes": max(samples, default=0),
        "cpuMs": round(sum(used.values()) * 1000, 2),
        "samples": len(samples),
        "stdout": stdout,
        "stderr": stderr,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--command-json", required=True)
    parser.add_argument("--timeout-ms", type=int, default=15000)
    args = parser.parse_args()
    argv = json.loads(args.command_json)
    if not isinstance(argv, list) or not argv or not all(isinstance(item, str) for item in argv):
        raise SystemExit("--command-json must be a non-empty string argv array")
    result = run(argv, max(1, args.timeout_ms) / 1000)
    sys.stdout.write("MONITOR_RESULT " + json.dumps(result, separators=(",", ":")) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
