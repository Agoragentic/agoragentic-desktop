# Agoragentic offline voice runtime

The packaged desktop uses the Windows `System.Speech` recognition API through
`recognize.ps1`. The bridge is local-only: the app passes an explicitly created
PCM WAV to a short-lived PowerShell process and receives JSON text on stdout.
No audio, model, telemetry, or credentials are sent over the network.

This component does not add a third-party executable or model. Windows must
have the Speech Recognition component and the `en-US` offline language pack
installed. If either is missing, the desktop reports dictation unavailable and
the user can continue typing. Microsoft framework components remain subject to
the Windows license; no additional redistributable is bundled here.

The app stores recordings only below its supplied data directory's `voice`
folder (the Agoragentic installer uses D:). Recordings are deleted after a
successful or failed recognition attempt.
