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

func windowIsOnscreen(_ windowID: CGWindowID) -> Bool {
    let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowID) as? [[String: Any]] ?? []
    return info.first?[kCGWindowIsOnscreen as String] as? Bool == true
}

final class WindowOcclusionKeepAlive: @unchecked Sendable {
    static let shared = WindowOcclusionKeepAlive()
    static let idleRelease = InputTiming.milliseconds("OPEN_COMPUTER_USE_OCCLUSION_IDLE_RELEASE_MS", default: 30_000)

    private let lock = NSLock()
    private var frozenWindowPreviousStates: [CGWindowID: Bool] = [:]
    private var lastUse: TimeInterval = 0
    private var idleTimer: DispatchSourceTimer?
    private var exitHookInstalled = false

    @discardableResult
    func keepVisible(
        windowID: CGWindowID,
        bounds: CGRect,
        spi: any WindowOcclusionControlling = SkyLightSPI.shared,
        isOnscreen: (CGWindowID) -> Bool = windowIsOnscreen,
        covering: (CGWindowID) -> [CGRect] = coveringWindowBounds(above:),
        now: TimeInterval = TimingLog.now()
    ) -> Bool {
        guard spi.occlusionCapability.isAvailable else {
            return false
        }

        lock.lock()
        defer {
            lock.unlock()
        }

        if frozenWindowPreviousStates[windowID] != nil {
            lastUse = now
            return true
        }
        guard isOnscreen(windowID), windowLooksUnoccluded(bounds: bounds, coveringBounds: covering(windowID)) else {
            return false
        }
        do {
            let previousState = try spi.setWindowOcclusionNotificationsEnabled(false, windowID: windowID)
            frozenWindowPreviousStates[windowID] = previousState
        } catch {
            return false
        }
        lastUse = now
        installExitHookIfNeeded()
        if spi === SkyLightSPI.shared {
            startIdleTimerIfNeeded()
        }
        return true
    }

    func isPinned(windowID: CGWindowID) -> Bool {
        lock.lock()
        defer {
            lock.unlock()
        }
        return frozenWindowPreviousStates[windowID] != nil
    }

    func releaseIfIdle(
        now: TimeInterval = TimingLog.now(),
        limit: TimeInterval = WindowOcclusionKeepAlive.idleRelease,
        spi: any WindowOcclusionControlling = SkyLightSPI.shared
    ) {
        lock.lock()
        let idle = limit > 0 && !frozenWindowPreviousStates.isEmpty && now - lastUse > limit
        lock.unlock()
        if idle {
            releaseAll(spi: spi)
        }
    }

    func releaseAll(spi: any WindowOcclusionControlling = SkyLightSPI.shared) {
        lock.lock()
        defer { lock.unlock() }
        for (windowID, previousState) in Array(frozenWindowPreviousStates) {
            do {
                try spi.setWindowOcclusionNotificationsEnabled(previousState, windowID: windowID)
            } catch {}
            frozenWindowPreviousStates.removeValue(forKey: windowID)
        }
        idleTimer?.cancel()
        idleTimer = nil
    }

    private func startIdleTimerIfNeeded() {
        guard idleTimer == nil, Self.idleRelease > 0 else {
            return
        }
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { [weak self] in
            self?.releaseIfIdle()
        }
        idleTimer = timer
        timer.resume()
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
