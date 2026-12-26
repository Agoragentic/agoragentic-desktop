# Optional JavaScript page reader

Open **Connections → Web search → JavaScript pages**. **Download and enable** installs [Obscura 0.2.9](https://github.com/h4ckf0r0day/obscura/releases/tag/v0.2.9) on demand. It uses the standard no-render build for Windows x64, macOS arm64 or macOS x64. Only the executable and its Windows runtime libraries are extracted. The download comes from GitHub. Desktop checks the archive against its pinned SHA-256 digest before extraction and verifies the installed files before use. A failed validation stops the read. Re-enable the reader to verify or repair it. Replacing a damaged installation preserves its files in a separate previous-version directory.

## Which reader runs

- Normal agent page reads and scheduled URL checks start with Direct, which extracts text from the HTTP response. Pages that return useful text stay on Direct. The same applies to profile setup and explicit Direct requests. An explicitly selected external provider retains its own behavior.
- When enabled, an HTML document containing a script and only an empty or recognized loading message can trigger a second request in Obscura. The whole direct redirect chain must use public HTTPS addresses on the default port without credentials or query strings. Page fragments are dropped. A blocked or failed direct request never triggers the fallback.
- Scripts can make network requests to other public sites. Use this option only for public sources you trust. The native reader is a separate process, not an OS security sandbox. No saved logins, cookies, Google grants or agent browser profiles are passed to it. No listener, external search service or MCP server is started. The child gets a temporary home and the engine's default private-network restrictions. Robots rules are requested. Returned content is untrusted.
- Signed-in sites and interactive actions continue through the existing Chromium browser with its normal permission checks. Automatic reads never click, submit forms or retry with an authenticated browser. Obscura can miss incomplete pages or sites that require a full browser. A failed dynamic read produces a failed source check rather than replacing its saved baseline with a loading message.
- Normal capacity is two Obscura reads. Game Mode, constrained RAM and unavailable memory telemetry reduce new reads to one, shorten the deadline from 15 to 8 seconds and request below-normal process priority. Critical RAM pressure prevents new reads. Capacity is checked on admission and before launch. Existing reads may finish within their original deadline. A busy reader returns a retryable error, without queuing a Chromium process. The bound applies to the Obscura stage, not network time spent on Direct. Each process returns at most 2 MiB of HTML and Desktop keeps its usual 20,000-character text cap.
- **Turn off** cancels current Obscura reads and leaves the download in place. The application stores this preference alongside web search settings. Commands to stop a scan and application shutdown also cancel running reads. The reader name is visible in returned page data and watch receipts.

## Reproduce the native comparison

Use Node from .nvmrc, Python 3.12, and a fresh private scratch directory on the target operating system. Install dependencies with `npm ci --ignore-scripts`, then `node node_modules/electron/install.js` and `python -m pip install --only-binary=:all: --no-deps psutil==7.2.2` in a disposable environment. Use these two commands.

```text
node scripts/smoke-obscura.cjs <fresh-absolute-directory>
node scripts/benchmark-obscura.cjs --install <same-absolute-directory> --out <result-file>
```

The smoke test seeds an incomplete installation in a new folder, verifies repair and invokes the actual reader with Game Mode on and off. A test-only transport substitutes the local synthetic site for the example URL. The comparison times nine cold runs per engine with alternating order, plus three warm Chromium navigations. It verifies the expected text on static HTML, a script-built page and a 120 ms delayed update. The fixture server listens only on a random loopback port. Only the benchmark and smoke harness allow the fixed loopback fixture.

Cold wall time includes process startup, settling and exit. Chromium uses a hidden software-rendered Electron window with a 500 ms stable-text check. Obscura uses network idle. The two criteria differ. The warm case reports only navigation and extraction in an existing Chromium window. The monitor samples the process tree roughly every 12 ms. Peak summed RSS can count shared pages multiple times. CPU milliseconds are last observed cumulative user plus system time per process and can miss short-lived work. The comparison excludes initial Direct requests, runtime integrity checks, downloads, game FPS, VRAM and real-site compatibility. It should not be read as a general browsing speed claim.
