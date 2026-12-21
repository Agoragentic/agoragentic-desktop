# Agoragentic Desktop 0.19.35

## Voice portraits

All 100 animal portraits now move their mouths as the agent speaks. The animation follows the volume and frequencies of the reply, so it approximates speech sounds and closes during pauses. Interrupt the reply and the animation stops.

The poses are bundled with Desktop. No audio goes to fal.ai for animation. Live voice calls still use xAI and save the transcript in your conversation. Desktop now ends the call if its window closes or the renderer exits.

## Playback and readability

- Portrait videos can resume from the requested part of the clip. This fixes interrupted playback seen when opening or restoring the window.
- The GitHub sign-in button now has a dark background and a white label in light mode. Keyboard focus and disabled states are easier to see.

## Updating

Choose **Restart to Update** when Desktop offers the update. Keep your current installation and workspace in place. For a fresh install, use [Desktop downloads](https://agoragentic.com/desktop/).

The Windows installer is unsigned. The stable Apple Silicon release requires Developer ID signing and notarization. Desktop verifies the signed update manifest and package hashes on both platforms.
