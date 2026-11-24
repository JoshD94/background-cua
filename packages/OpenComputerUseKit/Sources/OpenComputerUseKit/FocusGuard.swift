import AppKit
import ApplicationServices
import Foundation

/// Keeps the user's front app and key window while the agent acts on a
/// background target.
///
/// No client can stop another app from activating itself (Chrome focuses its
/// omnibox on cmd+L; Electron apps call `activateIgnoringOtherApps:` when a
/// web page calls `focus()`), and AppKit can make the agent's window key inside
/// an app the user is typing in. So every action runs inside `FocusGuard.run`:
/// it reads WindowServer's front process and the user's key window first, and
/// afterwards (immediately, then on a short watch) it hands the front process
/// and key window back when the target took them, the way Cua Driver's
/// `key_focus_guard.rs` reverts a self-activation: `SLPSSetFrontProcessWithOptions`
/// on the user's own key window plus the make-key event records, with
/// `NSRunningApplication.activate` as the fallback. The approach and record
/// layout are derived from Cua Driver (MIT); see THIRD_PARTY_NOTICES.md.
///
/// It never acts when the user may have switched on purpose: a physical mouse
/// click after the action started leaves the new state alone. Key presses do
/// not count: the user typing in their own app is the case being protected.
enum FocusGuard {
    struct FrontState: Equatable {
        let pid: pid_t
        let keyWindowID: CGWindowID?
    }

    struct Report {
        var reverted: [String] = []
        var unexplained: [String] = []

        var note: String? {
            var parts: [String] = []
            if !reverted.isEmpty { parts.append("focus guard reverted: " + reverted.joined(separator: "; ")) }
            if !unexplained.isEmpty { parts.append("focus warning: " + unexplained.joined(separator: "; ")) }
            return parts.isEmpty ? nil : parts.joined(separator: ". ")
        }
    }

    // A short synchronous check; the tail watch keeps going in the background.
    static let immediateWatch: TimeInterval = 0.04
    static let tailWatch: TimeInterval = 1.5
    static let poll: TimeInterval = 0.015
    static let maxReverts = 3

    private static let lock = NSLock()
    nonisolated(unsafe) private static var tails: [pid_t: Date] = [:]

    // MARK: - WindowServer reads

    private typealias GetFrontProcess = @convention(c) (UnsafeMutableRawPointer?) -> Int32
    private typealias GetProcessPID = @convention(c) (UnsafeRawPointer?, UnsafeMutablePointer<pid_t>) -> Int32
    private typealias GetProcessForPID = @convention(c) (pid_t, UnsafeMutableRawPointer?) -> Int32
    private typealias SetFrontProcessWithOptions = @convention(c) (UnsafeRawPointer?, CGWindowID, UInt32) -> Int32
    private typealias PostEventRecordTo = @convention(c) (UnsafeRawPointer?, UnsafePointer<UInt8>?) -> Int32

    nonisolated(unsafe) private static let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
    nonisolated(unsafe) private static let appServices = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY)
    private static func symbol<T>(_ handle: UnsafeMutableRawPointer?, _ name: String) -> T? {
        guard let handle, let pointer = dlsym(handle, name) else { return nil }
        return unsafeBitCast(pointer, to: T.self)
    }
    private static let getFrontProcess: GetFrontProcess? = symbol(skyLight, "_SLPSGetFrontProcess")
    private static let getProcessPID: GetProcessPID? = symbol(appServices, "GetProcessPID")
    private static let getProcessForPID: GetProcessForPID? = symbol(appServices, "GetProcessForPID")
    private static let setFrontProcess: SetFrontProcessWithOptions? = symbol(skyLight, "SLPSSetFrontProcessWithOptions")
    private static let postEventRecord: PostEventRecordTo? = symbol(skyLight, "SLPSPostEventRecordTo")

    /// WindowServer's front process. `NSWorkspace.frontmostApplication` lags
    /// until this process's run loop sees the activation notice.
    static func frontProcessPID() -> pid_t? {
        guard let getFrontProcess, let getProcessPID else {
            return NSWorkspace.shared.frontmostApplication?.processIdentifier
        }
        var psn = [UInt8](repeating: 0, count: 8)
        guard psn.withUnsafeMutableBytes({ getFrontProcess($0.baseAddress) }) == 0, psn != [UInt8](repeating: 0, count: 8) else { return nil }
        var pid: pid_t = 0
        guard psn.withUnsafeBytes({ getProcessPID($0.baseAddress, &pid) }) == 0, pid > 0 else { return nil }
        return pid
    }

    /// The app's key window as WindowServer knows it (AX focused window).
    static func keyWindowID(of pid: pid_t) -> CGWindowID? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return SkyLightSPI.shared.windowID(for: value as! AXUIElement)
    }

    static func currentFront() -> FrontState? {
        guard let pid = frontProcessPID() else { return nil }
        return FrontState(pid: pid, keyWindowID: keyWindowID(of: pid))
    }

    // MARK: - Guarded action

    /// Run `body`, then hand back the front process / key window if the
    /// target took them. `targetPID` nil guards against any change.
    static func run<T>(targetPID: pid_t?, _ body: () throws -> T) throws -> (T, Report) {
        guard BackgroundPolicy.current.focusGuard, let before = currentFront() else {
            return (try body(), Report())
        }
        let started = Date()
        let outcome = Result { try body() }
        var report = Report()
        var reverts = 0
        let deadline = Date().addingTimeInterval(immediateWatch)
        repeat {
            if reverts < maxReverts, let what = revertIfNeeded(before: before, targetPID: targetPID, since: started, report: &report) {
                reverts += 1
                report.reverted.append(what)
            }
            Thread.sleep(forTimeInterval: poll)
        } while Date() < deadline
        startTail(before: before, targetPID: targetPID, since: started)
        if case .failure = outcome, let note = report.note {
            FileHandle.standardError.write(Data("[open-computer-use] \(note)\n".utf8))
        }
        return (try outcome.get(), report)
    }

    /// Whether the user clicked since `date` (physical input only: events the
    /// agent posts to a pid do not reach the HID state).
    static func userActed(since date: Date) -> Bool {
        let elapsed = Date().timeIntervalSince(date)
        let types: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        return types.contains { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < elapsed }
    }

    /// One check. Returns a description when it reverted something.
    @discardableResult
    static func revertIfNeeded(before: FrontState, targetPID: pid_t?, since started: Date, report: inout Report) -> String? {
        guard let nowFront = frontProcessPID() else { return nil }
        if nowFront != before.pid {
            let isTarget = targetPID == nil || nowFront == targetPID
            guard isTarget else {
                let name = appName(nowFront)
                let message = "front app changed to \(name) during the action"
                if !report.unexplained.contains(message) { report.unexplained.append(message) }
                return nil
            }
            guard !userActed(since: started) else { return nil }
            restore(before)
            return "\(appName(nowFront)) activated itself; returned focus to \(appName(before.pid))"
        }
        // Same front app: the target may be the user's app (another window of
        // it) and the action may have made the agent's window key.
        guard let targetPID, targetPID == before.pid, let userKey = before.keyWindowID,
              let nowKey = keyWindowID(of: before.pid), nowKey != userKey,
              !userActed(since: started) else { return nil }
        restore(before)
        return "key window moved to window \(nowKey); returned it to window \(userKey)"
    }

    /// Make `state.keyWindowID` frontmost and key again (Cua Driver's
    /// `return_key_to`), else re-activate the app.
    static func restore(_ state: FrontState) {
        if let windowID = state.keyWindowID, let getProcessForPID, let setFrontProcess, let postEventRecord {
            var psn = [UInt8](repeating: 0, count: 8)
            if psn.withUnsafeMutableBytes({ getProcessForPID(state.pid, $0.baseAddress) }) == 0 {
                // kCPSUserGenerated (0x200) lets AppKit re-establish the native key window.
                let fronted = psn.withUnsafeBytes { setFrontProcess($0.baseAddress, windowID, 0x200) } == 0
                if fronted {
                    for record in skyLightKeyWindowRecords(windowID: windowID) {
                        _ = psn.withUnsafeBytes { psnBytes in
                            record.withUnsafeBufferPointer { postEventRecord(psnBytes.baseAddress, $0.baseAddress) }
                        }
                    }
                    if frontProcessPID() == state.pid { return }
                }
            }
        }
        NSRunningApplication(processIdentifier: state.pid)?.activate(options: [])
    }

    /// Keep watching for a short while after the action: renderers and
    /// delayed performs can activate the app after the call returns.
    private static func startTail(before: FrontState, targetPID: pid_t?, since started: Date) {
        let key = targetPID ?? 0
        lock.lock()
        let running = tails[key] != nil
        tails[key] = Date().addingTimeInterval(tailWatch)
        lock.unlock()
        guard !running else { return }
        Thread.detachNewThread {
            var report = Report()
            var reverts = 0
            while true {
                Thread.sleep(forTimeInterval: poll)
                if reverts < maxReverts, let what = revertIfNeeded(before: before, targetPID: targetPID, since: started, report: &report) {
                    reverts += 1
                    FileHandle.standardError.write(Data("[open-computer-use] focus guard (tail): \(what)\n".utf8))
                }
                lock.lock()
                let until = tails[key] ?? .distantPast
                if Date() >= until {
                    tails.removeValue(forKey: key)
                    lock.unlock()
                    return
                }
                lock.unlock()
            }
        }
    }

    static func appName(_ pid: pid_t) -> String {
        let app = NSRunningApplication(processIdentifier: pid)
        return app?.localizedName ?? app?.bundleIdentifier ?? "pid \(pid)"
    }
}
