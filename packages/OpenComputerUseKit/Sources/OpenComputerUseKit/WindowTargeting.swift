import ApplicationServices
import CoreGraphics
import Foundation

/// Fork: which of an app's windows a call reads and acts on. An agent can drive
/// one window of an app (one Brave window) while the user works in another
/// window of the same app. A target that matches no window, or several, is an
/// error: the call never falls back to the user's key window.
public struct WindowTarget: Equatable, Hashable, Sendable {
    public var windowID: CGWindowID?
    public var title: String?

    public static let none = WindowTarget()

    public init(windowID: CGWindowID? = nil, title: String? = nil) {
        self.windowID = windowID
        self.title = title.flatMap { $0.isEmpty ? nil : $0 }
    }

    public var isEmpty: Bool { windowID == nil && title == nil }

    var summary: String {
        [windowID.map { "window_id=\($0)" }, title.map { "window_title=\"\($0)\"" }]
            .compactMap { $0 }.joined(separator: " ")
    }
}

enum WindowTargeting {
    struct Candidate {
        let element: AXUIElement
        let windowID: CGWindowID?
        let title: String
    }

    static func windows(appElement: AXUIElement) -> [Candidate] {
        var value: CFTypeRef?
        AXUIElementSetMessagingTimeout(appElement, 0.5)
        guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &value) == .success,
              let elements = value as? [AXUIElement] else { return [] }
        return elements.compactMap { element in
            var role: CFTypeRef?
            AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role)
            guard let role = role as? String, role == kAXWindowRole as String || role == kAXSheetRole as String else { return nil }
            var title: CFTypeRef?
            AXUIElementCopyAttributeValue(element, kAXTitleAttribute as CFString, &title)
            return Candidate(element: element, windowID: SkyLightSPI.shared.windowID(for: element), title: (title as? String) ?? "")
        }
    }

    /// The pure matching rule, for tests: an id match wins; otherwise a title
    /// equal to `title` (case-insensitive), else the only title containing it.
    struct MatchFailure: Error, Equatable { let reason: String }

    static func match(_ target: WindowTarget, among candidates: [(windowID: CGWindowID?, title: String)]) -> Result<Int, MatchFailure> {
        var indices = Array(candidates.indices)
        if let windowID = target.windowID {
            indices = indices.filter { candidates[$0].windowID == windowID }
            if indices.isEmpty { return .failure(MatchFailure(reason: "no window with window_id=\(windowID)")) }
        }
        if let title = target.title {
            let exact = indices.filter { candidates[$0].title.caseInsensitiveCompare(title) == .orderedSame }
            let partial = indices.filter { candidates[$0].title.range(of: title, options: .caseInsensitive) != nil }
            indices = exact.isEmpty ? partial : exact
            if indices.isEmpty { return .failure(MatchFailure(reason: "no window whose title contains \"\(title)\"")) }
        }
        guard indices.count == 1 else {
            return .failure(MatchFailure(reason: "\(target.summary) matches \(indices.count) windows; pass window_id"))
        }
        return .success(indices[0])
    }

    static func resolve(_ target: WindowTarget, appElement: AXUIElement, pid: pid_t) throws -> AXUIElement {
        let candidates = windows(appElement: appElement)
        switch match(target, among: candidates.map { ($0.windowID, $0.title) }) {
        case let .success(index):
            return candidates[index].element
        case let .failure(failure):
            throw ComputerUseError.stateUnavailable("Window target not found: \(failure.reason). \(listing(candidates))")
        }
    }

    static func listing(appElement: AXUIElement) -> String {
        listing(windows(appElement: appElement))
    }

    static func listing(_ candidates: [Candidate]) -> String {
        guard !candidates.isEmpty else {
            return "The app reports no windows (windows on another Space or minimized may be missing)."
        }
        return "Windows: " + candidates.map { describe($0) }.joined(separator: ", ")
    }

    static func otherWindows(appElement: AXUIElement, excluding windowID: CGWindowID?) -> [String] {
        windows(appElement: appElement).filter { $0.windowID != windowID }.map { describe($0) }
    }

    private static func describe(_ candidate: Candidate) -> String {
        let title = candidate.title.count > 60 ? String(candidate.title.prefix(57)) + "..." : candidate.title
        return "\(candidate.windowID.map(String.init) ?? "?") \"\(title)\""
    }

    /// The window id a target names right now (resolving a title), or nil
    /// when the target is empty.
    static func windowID(for target: WindowTarget, pid: pid_t) throws -> CGWindowID? {
        guard !target.isEmpty else { return nil }
        if let windowID = target.windowID, target.title == nil { return windowID }
        let element = try resolve(target, appElement: AXUIElementCreateApplication(pid), pid: pid)
        return SkyLightSPI.shared.windowID(for: element)
    }
}
