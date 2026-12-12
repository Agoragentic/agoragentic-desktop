# Desktop product media

These assets pair real Desktop interface captures with native HTML/CSS framing.
The room, plan and estimate use a disposable workspace with fictional data.
No screenshot has generated or painted-over controls, messages or status text.

The current capture used the verified unpacked Windows 0.19.10 package preview
in light appearance. Its ASAR SHA-256 is
`d21a7109d4d99ef7c7dbc2a1c2437f521c72165603a3f58ccafaff57c9362665`.
At capture time the public download remained 0.19.9; these images do not claim
that 0.19.10 has shipped.
It edited a plan and saved revision 2 without approving or executing it. It also
changed the estimate from four reviews (70 minutes) to five (85 minutes).
The calculator is a seeded sample of the real interactive component, not evidence
of a fresh model inference. See `capture-report.json` for the observed checks.

The provider form performs read-only detection of the machine's existing CLIs.
Its status line accurately shows Codex already signed in and Claude installed.
The capture neither signs in nor saves an inference provider, and contains no
account name, credentials or real conversation. Availability varies by machine.

The profile, improvement-lab and code-receipt inputs are the previously reviewed
2x light-mode captures from the product tour. Their fictional project data is
preserved. The hero and dark six-agent artwork are retained unchanged. The local
runtime, model-selection, source, code and check figures are explanatory diagrams,
not screenshots; the receipt figure beneath the code diagram is actual UI.

## Rebuild

From the repository root, with Node, the project's Playwright dependencies,
Microsoft Edge and `ffmpeg` installed:

```powershell
# Existing reviewed source captures -> website and GitHub media
node scripts/media/render.cjs
node scripts/media/motion.cjs
node scripts/media/verify.cjs
```

To refresh the room/provider/plan/estimate captures against a particular build:

```powershell
node scripts/media/capture.cjs .media-work 'D:/Agoragentic/Agoragentic Desktop/Agoragentic Desktop.exe'
```

The optional executable argument chooses an installed build; omit it to run the
source Electron app. The command writes only to `.media-work`, uses isolated
profiles and does not overwrite the checked-in media inputs. Review the captures
before copying the selected PNGs and report into this directory. Never use a
personal workspace as the capture profile.

`render.cjs` produces 2x desktop and narrow-layout WebP figures. `avatar-gallery.cjs`
builds the README's six-agent `agent-room.gif` and reduced-motion `agent-room.png`
from Desktop's existing bundled idle loops (IDs 3, 8, 9, 24, 31 and 55). It uses
fixed ffmpeg filters, 15 FPS motion, deterministic Bayer dithering, strips
metadata and keeps a full-color tiled MP4 in the scratch directory for review.
The default scratch directory is `.media-work/avatar-gallery`; for the approved
D: review run, set
`AG_AVATAR_GALLERY_SCRATCH=D:/Agoragentic/artwork/desktop-agent-loops-remaining-20261211/readme-gallery`.
No provider generation is involved.
`motion.cjs` produces fixed-size GIF sequences, high-density still alternatives
and MP4/WebM website clips. Clean states hold for several seconds. Transitions
fade through the matte so two different forms are never superimposed. One GIF
palette prevents palette changes from making text shimmer. Stills and GIFs use
the same displayed width in the README; the higher-density stills improve
readability on Retina displays.

GitHub receives reduced-motion still alternatives via `<picture>`. The existing
website tour videos are user-initiated demonstrations and keep posters before
playback. The README gallery is different: its six local idle loops animate
autonomously, have no pointer-interaction requirement, and use the still PNG
when reduced motion is requested. Keep the existing dark portrait artwork
unchanged.

## Release checklist

- Inspect every figure and every held motion state at desktop and phone widths.
- Check that all referenced files decode and local paths exist.
- Check the README's reduced-motion and narrow-screen image selection.
- Play both website formats and test the keyboard control.
- Keep media source, README captions and website asset copies in the same change.
- Publish website changes through the normal revision-specific deployment gate.
