# Foreground impact comparison

`scripts/compare-foreground-impact.cjs` is a small offline analyzer for paired
foreground samples. It compares each packaged scenario with avatars disabled and
enabled:

- `baseline`
- `idle`
- `text`
- `vision`
- `pinned`

Each sample should contain arrays for `frameDurationsMs`, `ramMb`, `queueMs`,
and `recoveryMs`. `gpuMb` may be `null` when the platform cannot provide a
supported GPU measurement. Unknown GPU values stay visible and leave the
capture incomplete. Each measured array needs at least five finite values.
Frame durations and RAM must be positive. Other measurements may be zero.
Five points are enough for a parser check. Use long, repeatable trials for
performance analysis.

Keep the foreground app, scene, settings and machine fixed. Collect ten rows,
one for each scenario with `avatars` false and true. For each baseline, leave
the foreground workload running without any agent task. For idle, open Desktop
without assigning work. Then capture the same workload with each agent task.
Measure frames in the foreground app. Record the same RAM and GPU counters and
units for both modes. Use one file per packaged build, platform and machine,
and keep trial identifiers distinct. A sample row looks like this.

```json
{"scenario":"text","avatars":true,"frameDurationsMs":[10,11,10,12,10],"ramMb":[820,830,825,810,804],"gpuMb":null,"queueMs":[12,9,10,11,13],"recoveryMs":[42,46,44,39,47]}
```

The input must declare capture provenance:

```json
{
  "evidence": {
    "kind": "hardware",
    "synthetic": false,
    "source": "installed-packaged-runtime",
    "captureId": "capture-2026-12-15-windows-01"
  },
  "cloudReroutes": 0,
  "samples": []
}
```

Run it locally with:

```powershell
node scripts/compare-foreground-impact.cjs samples.json
```

The output reports p95 values and avatar deltas for frame duration, RAM, GPU,
queue, and recovery. Frame time is also compared with the baseline in the
same avatar mode. The proposal compares unrounded values. Exit code 0 means
all supplied data checks pass and both modes are within the proposed limit
in every scenario. Code 2 means incomplete evidence or a missed target.
Code 1 indicates an input or program error.

Missing pairs, short or invalid arrays, unsupported metrics,
synthetic evidence, missing provenance, and cloud reroutes are flagged. A
synthetic fixture or incomplete measurement cannot pass as hardware evidence.

The 5% frame-duration threshold is emitted only as a `proposal_only` comparison.
It does not approve tuning, guarantee game performance, or qualify Windows or
Mac. This tool does not launch apps or games, inspect user profiles, route to a
cloud model, or infer that a local capture is authentic. Packaged Windows and
Apple Silicon runs remain required for real qualification.
