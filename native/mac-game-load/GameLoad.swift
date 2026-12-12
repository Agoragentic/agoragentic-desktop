import AppKit
import CoreGraphics
import IOKit

// Driver counters are optional and describe the whole device. Never interpret a
// missing, malformed or out-of-range reading as a measured idle GPU.
func utilization(_ statistics: [String: Any]) -> Double? {
    func percent(_ key: String) -> Double? {
        guard let value = statistics[key] as? NSNumber,
              CFGetTypeID(value) != CFBooleanGetTypeID(),
              (0...100).contains(value.doubleValue) else { return nil }
        return value.doubleValue
    }
    return percent("Device Utilization %") ??
        ["Renderer Utilization %", "Tiler Utilization %"].compactMap(percent).max()
}

func gpuLoad() -> Double? {
    // Apple Silicon and other macOS drivers may expose different service classes.
    for driver in ["IOAccelerator", "AGXAccelerator"] {
        var iterator: io_iterator_t = 0
        guard let match = IOServiceMatching(driver),
              IOServiceGetMatchingServices(kIOMainPortDefault, match, &iterator) == KERN_SUCCESS else { continue }
        defer { IOObjectRelease(iterator) }
        var peak: Double?
        while true {
            let service = IOIteratorNext(iterator)
            if service == 0 { break }
            defer { IOObjectRelease(service) }
            guard let stats = IORegistryEntryCreateCFProperty(service, "PerformanceStatistics" as CFString,
                       kCFAllocatorDefault, 0)?.takeRetainedValue() as? [String: Any],
                  let load = utilization(stats) else { continue }
            peak = max(peak ?? 0, load)
        }
        if let peak = peak { return peak }
    }
    return nil
}

func coversDisplay(_ window: CGRect, _ display: CGRect) -> Bool {
    // WindowServer and Quartz display coordinates are both in logical points.
    return !display.isEmpty && abs(window.minX - display.minX) <= 1 &&
        abs(window.minY - display.minY) <= 1 && abs(window.maxX - display.maxX) <= 1 &&
        abs(window.maxY - display.maxY) <= 1
}

func externalFullscreen(parent: pid_t) -> Bool {
    guard let front = NSWorkspace.shared.frontmostApplication,
          front.processIdentifier != parent, front.processIdentifier != getpid(),
          front.activationPolicy == .regular,
          let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                     kCGNullWindowID) as? [[String: Any]] else { return false }
    // Only consider the front application's foremost visible normal window.
    // Don't read titles, capture pixels or inspect other apps' content.
    for w in windows {
        guard w[kCGWindowOwnerPID as String] as? pid_t == front.processIdentifier,
              w[kCGWindowLayer as String] as? Int == 0,
              (w[kCGWindowAlpha as String] as? Double ?? 1) > 0,
              let bounds = w[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds), !rect.isEmpty else { continue }
        var display = CGDirectDisplayID()
        var count: UInt32 = 0
        guard CGGetDisplaysWithPoint(CGPoint(x: rect.midX, y: rect.midY), 1, &display, &count) == .success,
              count > 0 else { return false }
        return coversDisplay(rect, CGDisplayBounds(display))
    }
    return false
}

func sampleLine(fullscreen: Bool, gpu: Double?) -> String {
    let value = gpu.map { String($0) } ?? "null"
    return "{\"fullscreen\":\(fullscreen),\"gpu\":\(value)}"
}
