# Local portrait loops

The portrait identity remains `(avatarSeed - 1) % 100`. Short silent MP4s
replace procedural motion only when a matching idle/working pair is bundled.
The original portrait remains the fallback. Playback does not contact fal.ai,
download media, or persist playback state on a customer's computer.

The release includes all 100 portrait identities with 200 idle/working clips,
including the six existing website characters. The exact roster, file sizes
and hashes are recorded in `ui/avatar-loops-manifest.json`.

## Live voice portraits

The 100 animal portraits have separate silent speech strips. A strip is one
768 × 192 WebP with four 192 px cells in order (rest, rounded, open, spread).
Only the current speaking portrait loads a strip. Desktop reads the outgoing
speaker playback graph locally at up to 20 Hz, selects a shape from the
frequency bands and blends it against rest using the reply level. This is an
approximation of mouth movement, without transcript or phoneme alignment.
The microphone does not drive the animation. Existing live voice calls still
use xAI. No call data goes to fal.ai and customers need no fal.ai key.

Interrupting a reply clears the expression. A missing strip falls back to
the existing portrait. Reduced motion and resource limits still apply. A
speaking strip takes over from the working video without starting another
video decoder. The workspace serves
MP4 seek and resume requests with the requested byte range, total size
and correct status. Media tests check nonzero seeks through the actual
Electron protocol, decoding and window restore. Neither hardware
acceleration nor the existing playback budgets are disabled.

### Preparing speech strips offline

The initial calibration used [fal Sync-3](https://fal.ai/models/fal-ai/sync-lipsync/v3/image-to-video),
the corresponding idle portrait and a synthetic “Mah. Me. Moo.” recording.
Use reviewed local clips named `1.mp4` through `100.mp4` (about three seconds
each). Never use recorded calls. The build script uses FFmpeg with libwebp,
no network and no provider credentials.

1. Review the mouth regions and three frame indices in
   `scripts/voice-strip-poses.json`. Coordinates are in the 192 px frame.
   A bill mask suppresses new bright teeth. For the two birds where the
   model animated the throat, use the calibrated still and traced bill
   contour with three opening distances.
2. Run `node scripts/build-voice-strips.cjs <clips-dir> ui` with optional
   numeric IDs at the end for a partial build. Inspect the changed strips
   for identity, jaw alignment, teeth and unwanted motion around the eyes.
3. After reviewing the images run `node scripts/build-voice-strips.cjs --index`
   and commit the updated hashes with the strips. Keep provider receipts,
   audio and source videos outside the repository.
4. Run `node --test tests/voice-portraits.test.cjs` to verify hashes and
   controls. The portrait Chrome and Electron smoke tests exercise all
   100 strips and synthetic audio through the playback graph.

## Adding reviewed media

Place both `avatar-loop-NNN-idle.mp4` and `avatar-loop-NNN-working.mp4` in `ui/`,
where NNN is the one-based, three-digit portrait ID. Preserve the animal,
costume and framing of that exact portrait. Review anatomy, eyes and the return
pose before adding a clip. Encode silent H.264/yuv420p, faststart, around
480 × 480 at 24 fps. The generator rejects files larger than 2 MB. Its normal
check is dependency-free; CI and release preparation also run `--probe`, which
uses bounded `ffprobe` metadata validation for H.264, yuv420p, 480 × 480,
24 fps, roughly five seconds, one video stream and no audio.

Run `node scripts/generate-avatar-loops-manifest.cjs` after adding pairs. It
produces the runtime roster and a SHA-256/size manifest from the same files.
Use `--check` to verify that both generated outputs still match, or
`--check --probe` after installing ffprobe to qualify media metadata locally.
Do not edit the generated roster or manifest by hand.

## Voice and room activity

A live call starts with the agent’s assigned animal, or the voice orb for an agent without a portrait seed. Use **Call portrait** or the previous and next buttons to change this call’s appearance. The agent and voice stay the same. All 100 animals reuse their idle and working videos. A local audio analyser measures reply volume up to 20 times per second. Softer sounds fade gently, and pauses settle the portrait. Speech moves the animal’s outline and pose, the paper owl’s bill and wings, or the voice orb. These cues follow loudness and do not identify phonemes.

The meter stops between playback buffers, on interruption and when motion is suppressed. A meter failure leaves playback available. Switching portraits reuses the current call without starting another capture or sending any additional data.

Muting quiets microphone input while the agent can still speak. An interruption clears queued playback. The call status stays visible with motion off. Live voice uses xAI and saves the conversation transcript as before.

Open room activity shows distinct cues for work, waiting, review, uncertain delivery, errors and stopped work. A nod requires a transition from Working or Sending to Completed for the same task, type and agent in consecutive updates. Reopening a finished room does not replay it.

## Playback and resource use

The controller shares one decoder per visible portrait/state and allows at
most six active streams. The call portrait takes priority, followed by working
portraits. Additional portraits remain still. Frames use
`requestVideoFrameCallback`, with a cancellable animation-frame fallback.

With constrained memory, Game Mode, Smart power saving on battery or
data saving, only one visible portrait loop plays. Extra gestures pause.
The call portrait takes priority, followed by the open chat's agent, the owner shown in the room activity summary,
other live room work, the conversation artwork and the last visible chat
turn in display order. Up to three copies of that loop share
one decoder at two-thirds speed, with canvas updates capped at 8 fps.
The normal stream limit returns after all these conditions clear.

Offscreen or removed portraits release their decoder when no other visible
canvas uses it. Critical memory pressure, a hidden or minimized window,
screen lock, reduced motion and the Off preference stop playback and restore
the painting. These conditions are independent. A decoder error during playback
can trigger the same single retry as a startup or restore failure. If the retry
fails, the painting stays visible. A later wake can restart a clip that has
already played successfully.

The workspace protocol serves only its existing flat asset allowlist, with
MP4 MIME support and the local streaming privilege. CSP permits same-origin
media; it does not permit remote avatar media.

## Qualification

Run the portrait/controller behavioral tests and the manifest check.
Run `node scripts/smoke-voice-portraits.cjs` with Chrome installed for an offline call with synthetic audio. The Electron artwork smoke also checks all 100 paintings and call teardown without a voice account. Before
release, run the artwork smoke against the assembled Windows and Mac app.
Confirm actual frames advance without hover, idle/working transitions, pause
and resume, media failure fallback, decoder limits, and original artwork when
motion is disabled. Unit tests alone do not establish packaged playback.
