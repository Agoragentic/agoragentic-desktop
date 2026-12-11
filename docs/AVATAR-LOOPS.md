# Local portrait loops

The portrait identity remains `(avatarSeed - 1) % 100`. Short silent MP4s
replace procedural motion only when a matching idle/working pair is bundled.
The original portrait remains the fallback. Playback does not contact fal.ai,
download media, or persist playback state on a customer's computer.

The source candidate includes the six existing website characters and the
six reviewed pilot characters: otter, falcon, axolotl, elephant, puffin and
snow leopard, plus the hummingbird, badger, tree frog, lemur, penguin, hippo,
peacock, anteater, turtle, koala, hoopoe, walrus, mantis, lynx, wombat,
fire salamander, giraffe, secretary bird, hedgehog, eagle ray and flamingo. The remaining 67
portraits are still in the generation batch;
this candidate does not claim that those clips exist yet.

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

## Playback and resource use

The controller shares one decoder per visible portrait/state and allows at
most six active streams. Working portraits take priority when the limit is
reached. Additional portraits remain still. Frames use
`requestVideoFrameCallback`, with a cancellable animation-frame fallback.

Offscreen or removed portraits release their decoder when no other visible
canvas uses it. Hidden windows, reduced motion, the Off preference, save-data,
Smart power saving on battery or while away, and the existing resource monitor's
constrained/critical memory state stop playback and restore the
painting. These conditions are independent. Failed media stays on its static
fallback for the renderer session instead of retrying continuously.

The workspace protocol serves only its existing flat asset allowlist, with
MP4 MIME support and the local streaming privilege. CSP permits same-origin
media; it does not permit remote avatar media.

## Qualification

Run the portrait/controller behavioral tests and the manifest check. Before
release, run the artwork smoke against the assembled Windows and Mac app.
Confirm actual frames advance without hover, idle/working transitions, pause
and resume, media failure fallback, decoder limits, and original artwork when
motion is disabled. Unit tests alone do not establish packaged playback.
