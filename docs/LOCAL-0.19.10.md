# Desktop 0.19.10 local candidate

This build adds multitasking resource control, optional Liquid Fusion vision,
explicit tool-failure receipts, and a conversation-first visual pass. It is a
local Windows candidate; this document does not announce a public release.

## Behavior

- Each local turn plans its model, backend, selected device, estimated allocation
  and spare memory before loading. RAM and GPU observations have separate ages.
- Independent Work/Talk engines share admission reservations. Each engine runs
  one turn at a time; foreground requests precede queued background requests.
- Under pressure, foreground text can use CPU placement or the built-in Qwen
  fallback. The reply records the actual choice. Disable smaller-model fallback
  in Models to preserve a pinned choice. Background jobs wait and are cancellable.
- Idle models can unload under pressure. A running turn and unknown engine slot
  state prevent unloading. The user's existing Always-loaded preference is retained.
- A schedule waiting before inference retains its run identity across restart.
  Completed tool effects are not replayed. Rooms keep their contribution checkpoints
  and display waiting status in their work panel.
- Liquid Fusion VL 2B is an optional paired download on the chosen model drive.
  Both the Q4 weights and F16 projector are checksum-verified. Ordinary text does
  not load the projector. Room images use the vision path; Qwen refuses image
  requests instead of silently discarding them. Limits: PNG/JPEG/WebP, four images,
  4 MiB each and 8 MiB total. Image payloads remain transient.
- Tool failures produce a visible notice and durable receipts independently of
  model prose. Unknown write outcomes remain held for source reconciliation.
- Replies have compact bubbles, readable text, quiet controls and timestamps.
  Interactive generated tables, plans, approvals and receipts remain in chat.

## Model and operating limits

Liquid Fusion is a community model by adriandj3, pinned at
`7c95c7bbfb2cf7d97ca23f36ffb266e2ee491dbc`. Its weights use the publisher's
LFM Open License, not this application's Apache-2.0 license. The model card and
license accompany its optional download. Qwen 2.5 0.5B remains the bundled starter.

Admission estimates and OS/driver measurements cannot reserve memory against other
applications. Severe competing load can make an agent wait. Desktop does not kill
other apps, change fan controls, or choose a paid/cloud provider for resource relief.
Windows native evidence and simulated pressure checks must be distinguished from
Mac source coverage and a real game/editor stress test.

Validation evidence is written to `.build-cache` on D: by the test and packaging
scripts. Public distribution and native Mac qualification are separate steps.
