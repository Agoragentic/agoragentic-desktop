# Foreground impact comparison

Use `scripts/compare-foreground-impact.cjs` to compare locally recorded runs.
The analyzer reads JSON. It does not start a game, inspect user profiles,
contact providers or authenticate captures. A passing report is a proposed
threshold comparison only. Even a passing pair keeps `hardwareQualified` false.

## Collect comparable runs

Use the installed Windows and Apple Silicon packages built from the same
version and commit. Capture each machine separately. Give machines short
anonymous names. Keep account names, computer names and serial numbers out
of the evidence. Record the SHA-256 of the exact package used for each run.

Keep the same foreground app, scene, graphics settings, resolution, power
mode and measurement tools within a capture. Stabilize the workload before
measuring. Keep the foreground app running in all five scenarios. Repeat
each scenario with avatars off and on, using a distinct trial ID each time.
Changing the build, machine or scene starts a new capture.

| Scenario | Desktop workload | Execution |
| --- | --- | --- |
| baseline | Foreground workload alone, no agent task | none |
| idle | Desktop open with no assigned task | none |
| text | Background text task | local |
| vision | Background task requiring image input | local |
| pinned | Background task pinned to the chosen model | local |

Confirm each task actually ran. Use the selected model and execution records
to check for fallback or a change of destination. Record observed reroutes
per trial and for the capture. Leave unknown evidence missing. A waiting,
cancelled or unobserved task cannot stand in for completed local work.
A cloud reroute or missing routing evidence prevents a pass.

For scheduled local chats, compare the requested model with the model and
backend recorded in the assistant message and the run history. Game Mode
can change CPU or GPU placement. A smaller model requires the fallback
setting. A local job waiting for memory pauses for review when its original
selection cannot be confirmed. This includes legacy waits without saved
routing information. A schedule uses the current selection for each new
slot. The check does not lock future slots to the same model.

A work-model backup must be the built-in starter or a model in the local
library when the primary job is local. An explicitly hosted work model
can still use the configured hosted backup. Memory waits, cancellation
and Desktop restarts do not trigger failover.

Measure frame times in the foreground application. Use the same process tree
for Desktop and its local inference workers in each comparison. Record the
system consistently and count each process once. Use the same intervals and
counters across trials. Record raw arrays of at least five finite readings.
Five readings exercise the parser. Use long, repeated measurements before
drawing conclusions about performance.

| Field | Measurement |
| --- | --- |
| frameDurationsMs | Positive elapsed milliseconds per foreground frame |
| ramMb | Positive system RAM in use in MiB, using the same system counter throughout |
| gpuMb | GPU memory in use in MiB from the same supported counter, or null when unavailable |
| cpuPercent | Desktop process tree CPU time divided by elapsed time and logical CPU count, times 100, from 0 to 100 |
| queueMs | Milliseconds from queued work to the start of inference |
| recoveryMs | Milliseconds until deferred work resumes after resource pressure clears |

Do not add shared GPU memory to system RAM. Keep GPU information unknown if
no comparable counter exists. This leaves the capture incomplete while the
other measurements remain visible. Only baseline and idle can use explicit
`null` for queue and recovery times. Missing fields are still flagged.
For workloads, collect multiple queue and recovery intervals. Use zero only
for a measured zero delay.

## Verify each background task

Record `synthetic: false` on the capture, each trial and each measured task
only for genuine observations. A missing trial declaration fails the check.
Old captures remain useful for diagnostics. Never fill missing evidence
from a requested configuration.

For each text, vision or pinned trial, keep one entry in `runs` per timing
pair in observation order. Use at least five distinct completed jobs.
Leave `runs` empty or absent for baseline and idle. The optional helper below
projects one observed job into the required format. Use it in a local
measurement harness. It never opens a profile or starts inference.

```js
const { captureTask } = require("./scripts/compare-foreground-impact.cjs");
function taskFields(observations) {
  const runs = observations.map(({ timing, record }) => captureTask(timing, record));
  return {
    runs,
    queueMs: runs.map(job => job.queueMs),
    recoveryMs: runs.map(job => job.recoveryMs)
  };
}
```

- Collect `timing` separately with `trialId`, `runId`, `synthetic`, numeric
  `queueMs`, `recoveryMs` and `cloudReroutes`, a boolean `pinned`, and
  `inputKind` of `image` for vision or `text` for text and pinned. Measure
  the request type where the task is dispatched. A model that can handle
  images does not establish that an image was sent.
- Supply the saved job as `record`. The helper keeps only the matching
  `runId`, `result`, `model` and the five fields of `localExecution` under
  `receipt`. These fields are `requested`, `model`, `backend`, `gameMode`
  and `fallback`. Never include chat text, credentials or an entire database.
  IDs and models use short labels. Keep these records local.
- Scheduled text work can use the matching saved history entry. A saved
  `unverified` answer with local execution evidence counts as completed
  inference. Its accuracy remains unverified. A wait, cancellation,
  unknown outcome or absent model record fails. A background vision harness
  must record actual image input and the corresponding completion in this
  format. Ordinary text schedule history cannot establish the vision case.
- Reuse no run IDs across trials or platforms. Request the same model
  throughout each scenario, including across modes and machines. A CPU
  fallback can keep the requested model. The local starter may replace
  a text model with an explicit starter fallback. It cannot replace
  a pinned model or perform vision work. A trial with unknown reroutes
  remains incomplete even if its capture declares zero.

The report gives checked task counts, actual backend counts, Game Mode
counts and fallback counts by scenario and avatar setting. Read them
alongside the timing results. These counts describe the supplied records.
The analyzer cannot verify that the benchmark was performed, the timing
origin, the input content or the truth of a zero reroute declaration.

## File format

The following example builds an intentionally incomplete synthetic file.
It illustrates how to keep the capture fields with each trial. Actual
measurements must carry the context captured at collection time. Never
replace a conflicting trial label with the expected value during analysis.

```js
const context = {
  captureId: "test-01", platform: "win32", arch: "x64",
  appVersion: "0.19.32", sourceCommit: "a".repeat(40),
  packageSha256: "b".repeat(64), machineId: "host1", workloadId: "scene1",
  units: {
    frameDurationsMs: "ms", ramMb: "MiB", gpuMb: "MiB",
    cpuPercent: "percent-of-machine", queueMs: "ms", recoveryMs: "ms"
  }
};
const input = {
  evidence: { ...context, kind: "synthetic", synthetic: true, source: "fixture" },
  cloudReroutes: 0,
  samples: [{
    ...context, synthetic: true, trialId: "test-01-text-on", scenario: "text", avatars: true,
    execution: "local", cloudReroutes: 0,
    frameDurationsMs: [10,11,10,12,10], ramMb: [820,830,825,810,804],
    gpuMb: null, cpuPercent: [2,3,1,2,4],
    queueMs: [12,9,10,11,13], recoveryMs: [42,46,44,39,47]
  }]
};
```

Only use `kind: "hardware"`, `synthetic: false` and
`source: "installed-packaged-runtime"` for actual package measurements.
Each file needs ten rows in total. IDs are short ASCII labels beginning
with a letter or digit and using letters, digits, dots, underscores and
hyphens, up to 100 characters. Use lowercase hex for the 40-character Git
commit and 64-character package digest. The Windows platform is `win32`
with `x64` or `arm64`. Apple Silicon is `darwin` with `arm64`.

## Analyze

```powershell
node scripts/compare-foreground-impact.cjs windows.json
node scripts/compare-foreground-impact.cjs --pair windows.json apple-silicon.json
```

The single-file report uses `agoragentic.desktop.foreground-impact.v2`.
Older files still yield diagnostic comparisons. Missing context, units,
CPU or execution evidence prevents a pass. The paired report contains both
individual reports. The two packages need the same app version, source
commit and workload ID. Use the same scene and workload settings for both
platforms, distinct package hashes, machines and capture IDs, and no reused
trial IDs. Read each platform's flags as well as the pair flags.

The output shows p95 measurements and avatar deltas. Frame p95 is compared
with the matching avatar mode of that machine's baseline using unrounded
values. A zero denominator yields a null percentage. The proposed limit
is 5% regression in each mode for every workload. No platform or avatar
mode can average away a missed limit.

Exit code 0 means the supplied data passes these checks and meets the
proposal. Code 2 indicates incomplete evidence or a missed target. Code 1
indicates an input or program error. Keep the raw captures and review
the collection method before interpreting a result as real performance.
