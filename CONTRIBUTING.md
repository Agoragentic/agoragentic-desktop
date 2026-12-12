# Contribute to Agoragentic Desktop

Start with a small change you can reproduce in a local room. Use a disposable project and synthetic messages so your report can be shared publicly.

## Reproduce a problem

1. Check [existing issues](https://github.com/Agoragentic/agoragentic-desktop/issues). Include the app version, operating system, processor architecture and whether you used the installer or a source build.
2. Describe the shortest steps and the expected result. For a layout problem, include the window size and a cropped screenshot with private details removed.
3. Keep room histories, file paths, provider credentials and private project data out of public issues. For sensitive reports, ask [support](mailto:support@agoragentic.com) for a private reporting channel.

## Test a change

Follow [Build from source](README.md#build-from-source) for Node.js, Rust and the two native Prime components. Run `npm test` from the repository root. For interface changes, try the affected workflow on a narrow and wide window, including keyboard navigation. State which operating systems you exercised and which checks you could not run.

Open one pull request for the change and its regression coverage. Include the original behavior, the new result and the exact checks you ran. Keep build outputs, local models, generated user data and signing material out of the diff.

## Releases

Maintainers handle packaging, signing, preview distribution and stable promotion through the [Desktop release process](docs/RELEASING.md). A source build or merged change alone does not establish installer or updater availability.
