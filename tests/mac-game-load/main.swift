import AppKit
import Metal

// Native-only fixtures. The shipping helper accepts no synthetic readings.
if CommandLine.arguments.last == "--fullscreen" {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    final class TestWindow: NSWindow {
        override var canBecomeKey: Bool { true }
    }
    let window = TestWindow(contentRect: NSScreen.main!.frame, styleMask: .borderless,
                            backing: .buffered, defer: false)
    window.level = .normal
    window.makeKeyAndOrderFront(nil)
    app.activate(ignoringOtherApps: true)
    DispatchQueue.main.asyncAfter(deadline: .now() + 120) { exit(1) }
    app.run()
}

let display = CGRect(x: -1440, y: 100, width: 1440, height: 900)
precondition(coversDisplay(display, display))
precondition(!coversDisplay(display.insetBy(dx: 0, dy: 23), display))
precondition(!coversDisplay(display.offsetBy(dx: 1440, dy: 0), display))
precondition(utilization([:]) == nil)
precondition(utilization(["Device Utilization %": true]) == nil)
precondition(utilization(["Device Utilization %": 101]) == nil)
precondition(utilization(["Renderer Utilization %": 42, "Tiler Utilization %": 86]) == 86)
precondition(utilization(["Device Utilization %": 0, "Renderer Utilization %": 90]) == 0)
for percent in [12, 92, 95, 30, 25, 10, 5] {
    print(sampleLine(fullscreen: false, gpu: utilization(["Device Utilization %": percent])))
}
