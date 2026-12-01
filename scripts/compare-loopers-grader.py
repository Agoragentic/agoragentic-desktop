"""Check the desktop criterion against a locally pinned upstream Loopers checkout."""
import json
from pathlib import Path
import random
import runpy
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
checkout = Path(sys.argv[1]).resolve()
commit = subprocess.check_output(["git", "-C", checkout, "rev-parse", "HEAD"], text=True).strip()
if commit != "765453d13878804c49876a656f39b57a4384dca4":
    raise SystemExit("Use the reference commit documented in the Desktop release.")
grade = runpy.run_path(str(checkout / "rse_looper" / "grader.py"))["detect_repetition"]
rng = random.Random(8)
phrase = "review the current evidence before confirming the owner".split()
samples = ["", "short", " ".join(phrase * 4), " ".join(phrase * 5)]
for separator in (" ", "\t", "\n", "\u0085", "\u001c", "\ufeff"):
    samples.append(separator.join(phrase * 6))
for i in range(152):
    words = [str(rng.randrange(60)) for _ in range(rng.randrange(1, 100))]
    if i % 17 == 0:
        words.extend(phrase * 5)
    samples.append(" ".join(words))
script = """const {repeatsPassage}=require('./src/skill-output-quality.cjs');
const items=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
process.stdout.write(JSON.stringify(items.map(repeatsPassage)));"""
actual = json.loads(subprocess.check_output(["node", "-e", script], cwd=root,
                                            input=json.dumps(samples), text=True))
expected = [grade(item) for item in samples]
if expected != actual:
    raise SystemExit("A desktop result differs from the reference.")
print(json.dumps(dict(upstreamCommit=commit, samples=len(samples), matches=len(actual),
                      repetitionFlags=sum(expected), modelTraining=False), indent=2))
