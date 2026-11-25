import AppKit
import CoreGraphics
import Foundation

func windowLooksUnoccluded(bounds: CGRect, coveringBounds: [CGRect], grid: Int = 16) -> Bool {
    guard bounds.width > 0, bounds.height > 0 else {
        return false
    }
    for row in 0..<grid {
        for column in 0..<grid {
            let point = CGPoint(
                x: bounds.minX + bounds.width * (CGFloat(column) + 0.5) / CGFloat(grid),
                y: bounds.minY + bounds.height * (CGFloat(row) + 0.5) / CGFloat(grid)
            )
            if !coveringBounds.contains(where: { $0.contains(point) }) {
                return true
            }
        }
    }
    return false
}

func appHasLazyWebAccessibility(bundleURL: URL?) -> Bool {
    guard let bundleURL else {
        return false
    }
    let frameworks = bundleURL.appendingPathComponent("Contents/Frameworks")
    let names = (try? FileManager.default.contentsOfDirectory(atPath: frameworks.path)) ?? []
    return names.contains { name in
        let lowered = name.lowercased()
        return lowered.contains("chrom") || lowered.contains("electron") || lowered.contains("cef")
    }
}

final class WindowOcclusionKeepAlive: @unchecked Sendable {
    static let shared = WindowOcclusionKeepAlive()

    private let lock = NSLock()
    private var frozenWindowPreviousStates: [CGWindowID: Bool] = [:]
    private var exitHookInstalled = false

    @discardableResult
    func keepVisible(
        windowID: CGWindowID,
        bounds: CGRect,
        spi: any WindowOcclusionControlling = SkyLightSPI.shared
    ) -> Bool {
        guard spi.occlusionCapability.isAvailable else {
            return false
        }

        lock.lock()
        defer {
            lock.unlock()
        }

        if frozenWindowPreviousStates[windowID] != nil {
            return true
        }
        guard windowLooksUnoccluded(bounds: bounds, coveringBounds: coveringWindowBounds(above: windowID)) else {
            return false
        }
        do {
            let previousState = try spi.setWindowOcclusionNotificationsEnabled(false, windowID: windowID)
            frozenWindowPreviousStates[windowID] = previousState
        } catch {
            return false
        }
        installExitHookIfNeeded()
        return true
    }

    func isPinned(windowID: CGWindowID) -> Bool {
        lock.lock()
        defer {
            lock.unlock()
        }
        return frozenWindowPreviousStates[windowID] != nil
    }

    func releaseAll(spi: any WindowOcclusionControlling = SkyLightSPI.shared) {
        lock.lock()
        defer { lock.unlock() }
        for (windowID, previousState) in Array(frozenWindowPreviousStates) {
            do {
                try spi.setWindowOcclusionNotificationsEnabled(previousState, windowID: windowID)
                frozenWindowPreviousStates.removeValue(forKey: windowID)
            } catch {}
        }
    }

    private func installExitHookIfNeeded() {
        guard !exitHookInstalled else {
            return
        }
        exitHookInstalled = true
        atexit {
            WindowOcclusionKeepAlive.shared.releaseAll()
        }
    }

}

public func resetOpenComputerUseBackgroundWindowState() {
    WindowOcclusionKeepAlive.shared.releaseAll()
    AgentDisplay.shared.restoreAll(reason: "session_end")
}
