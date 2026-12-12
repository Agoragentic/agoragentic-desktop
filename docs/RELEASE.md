# Agoragentic Desktop 0.19.21

## Mac Game Mode recognizes fullscreen apps and GPU load

Open **Settings → Desktop → Game Mode** and leave **Automatic** selected. Desktop now detects another app filling the screen and sustained GPU use on Apple Silicon Macs. It also responds to sustained CPU load. If the Mac doesn’t report GPU use, fullscreen and CPU detection still work.

While Game Mode is active, portraits pause and new built-in local replies use two lower-priority CPU threads. A reply already in progress can finish. Once the load drops, new replies can use Metal again. If you allow smaller models, large text jobs may temporarily use the offline starter. External model servers and hosted providers keep their own resource settings.

The Mac monitor checks window bounds and available device counters locally. It doesn’t read window titles or capture the screen. While Desktop is in front and generating a Metal reply, it ignores aggregate GPU readings to avoid mistaking its own work for a game.

## Portraits resume more reliably on Windows and Mac

An interrupted video can now retry at startup or when you restore the window. Reduced motion, Game Mode, power saving and memory limits still take precedence.

## Updating

Choose **Restart to Update** when Desktop offers the update. Your workspace and model choices stay in place. There’s no need to uninstall. For a fresh install, use [the Desktop downloads](https://agoragentic.com/desktop/).

The Apple Silicon installer is signed with Developer ID and notarized. The Windows installer is unsigned. Desktop verifies the signed update manifest and package hashes on both platforms.
