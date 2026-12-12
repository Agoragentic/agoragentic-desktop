import AppKit

let args = CommandLine.arguments
guard args.count == 3, args[1] == "--game-load",
      let parent = pid_t(args[2]), parent > 1, parent == getppid() else { exit(2) }

func sample() {
    guard getppid() == parent else { exit(0) }
    autoreleasepool {
        print(sampleLine(fullscreen: externalFullscreen(parent: parent), gpu: gpuLoad()))
        if fflush(stdout) != 0 { exit(0) }
    }
}

// Keep the workspace notifications current without launching a GUI application.
sample()
Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in sample() }
RunLoop.main.run()
