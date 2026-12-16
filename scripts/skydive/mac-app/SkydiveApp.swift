import AppKit
import ApplicationServices
import AVFoundation
import CoreGraphics
import Foundation

final class NonActivatingPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

struct OverlayItem {
    let kind: String
    let shape: String
    let x: CGFloat
    let y: CGFloat
    let w: CGFloat
    let h: CGFloat
    let r: CGFloat
    let x2: CGFloat
    let y2: CGFloat
    let text: String
    let title: String
    let colorName: String
    let hasAnchor: Bool
    let createdAt: TimeInterval
}

final class SkydiveCanvasView: NSView {
    var items: [OverlayItem] = [] {
        didSet { needsDisplay = true }
    }

    override var isFlipped: Bool { true }

    private func paletteColor(_ name: String) -> NSColor {
        switch name.lowercased() {
        case "amber", "yellow", "orange":
            return NSColor(calibratedRed: 0.98, green: 0.65, blue: 0.16, alpha: 1.0)
        case "cyan", "blue":
            return NSColor(calibratedRed: 0.22, green: 0.74, blue: 0.97, alpha: 1.0)
        case "green", "emerald":
            return NSColor(calibratedRed: 0.20, green: 0.83, blue: 0.55, alpha: 1.0)
        default:
            return NSColor(calibratedRed: 0.99, green: 0.36, blue: 0.36, alpha: 1.0)
        }
    }

    private func drawPillLabel(_ text: String, at origin: CGPoint, bg: NSColor) {
        guard !text.isEmpty else { return }
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12, weight: .semibold),
            .foregroundColor: NSColor.white
        ]
        let str = NSAttributedString(string: text, attributes: attrs)
        let sz = str.size()
        let padX: CGFloat = 9
        let padY: CGFloat = 4
        let rect = CGRect(
            x: max(8, min(bounds.width - sz.width - padX * 2 - 8, origin.x)),
            y: max(28, min(bounds.height - sz.height - padY * 2 - 8, origin.y)),
            width: sz.width + padX * 2,
            height: sz.height + padY * 2
        )
        let path = NSBezierPath(roundedRect: rect, xRadius: 8, yRadius: 8)
        bg.withAlphaComponent(0.92).setFill()
        path.fill()
        str.draw(at: CGPoint(x: rect.minX + padX, y: rect.minY + padY))
    }

    private func drawBubble(_ item: OverlayItem, stackIndex: Int) {
        let maxW: CGFloat = 340
        let padX: CGFloat = 14
        let padY: CGFloat = 11
        let titleFont = NSFont.systemFont(ofSize: 12, weight: .bold)
        let bodyFont = NSFont.systemFont(ofSize: 13.5, weight: .medium)
        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: titleFont,
            .foregroundColor: NSColor(calibratedRed: 0.56, green: 0.86, blue: 1.0, alpha: 1.0)
        ]
        let bodyAttrs: [NSAttributedString.Key: Any] = [
            .font: bodyFont,
            .foregroundColor: NSColor.white
        ]
        let bodyRect = (item.text as NSString).boundingRect(
            with: NSSize(width: maxW - padX * 2, height: 240),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: bodyAttrs
        )
        let titleH: CGFloat = item.title.isEmpty ? 0 : 18
        let w = max(140, min(maxW, ceil(bodyRect.width) + padX * 2 + 4))
        let h = ceil(bodyRect.height) + titleH + padY * 2 + 2

        var ox: CGFloat
        var oy: CGFloat
        if item.hasAnchor {
            ox = (item.x / 1000.0) * bounds.width + 14
            oy = (item.y / 1000.0) * bounds.height - h / 2
            if ox + w > bounds.width - 16 {
                ox = (item.x / 1000.0) * bounds.width - w - 14
            }
        } else {
            ox = bounds.width - w - 24
            oy = 56 + CGFloat(stackIndex) * (h + 12)
        }
        ox = max(14, min(bounds.width - w - 14, ox))
        oy = max(36, min(bounds.height - h - 76, oy))

        let rect = CGRect(x: ox, y: oy, width: w, height: h)
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
        shadow.shadowBlurRadius = 16
        shadow.shadowOffset = NSSize(width: 0, height: -4)
        shadow.set()

        let bgPath = NSBezierPath(roundedRect: rect, xRadius: 14, yRadius: 14)
        NSColor(calibratedRed: 0.08, green: 0.10, blue: 0.14, alpha: 0.90).setFill()
        bgPath.fill()

        NSColor(calibratedRed: 0.36, green: 0.78, blue: 1.0, alpha: 0.55).setStroke()
        bgPath.lineWidth = 1.5
        bgPath.stroke()

        let resetShadow = NSShadow()
        resetShadow.set()

        var textY = rect.minY + padY
        if !item.title.isEmpty {
            (item.title as NSString).draw(
                in: CGRect(x: rect.minX + padX, y: textY, width: w - padX * 2, height: 18),
                withAttributes: titleAttrs
            )
            textY += titleH
        }
        (item.text as NSString).draw(
            in: CGRect(x: rect.minX + padX, y: textY, width: w - padX * 2, height: ceil(bodyRect.height) + 4),
            withAttributes: bodyAttrs
        )
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()

        var bubbleStack = 0
        for item in items {
            if item.kind == "bubble" {
                drawBubble(item, stackIndex: bubbleStack)
                if !item.hasAnchor { bubbleStack += 1 }
                continue
            }
            let color = paletteColor(item.colorName)
            let px = (item.x / 1000.0) * bounds.width
            let py = (item.y / 1000.0) * bounds.height

            if item.shape == "circle" {
                let rad = max(18, (item.r > 0 ? item.r : 36) * (bounds.width / 1000.0))
                let rect = CGRect(x: px - rad, y: py - rad, width: rad * 2, height: rad * 2)
                let path = NSBezierPath(ovalIn: rect)
                color.withAlphaComponent(0.14).setFill()
                path.fill()
                color.setStroke()
                path.lineWidth = 3.5
                path.stroke()
                drawPillLabel(item.text, at: CGPoint(x: rect.minX, y: rect.minY - 28), bg: color)
            } else if item.shape == "box" || item.shape == "highlight" {
                let bw = max(32, (item.w > 0 ? item.w : 110) * (bounds.width / 1000.0))
                let bh = max(24, (item.h > 0 ? item.h : 44) * (bounds.height / 1000.0))
                let rect = CGRect(x: px - bw / 2, y: py - bh / 2, width: bw, height: bh)
                let path = NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10)
                color.withAlphaComponent(0.14).setFill()
                path.fill()
                color.setStroke()
                path.lineWidth = 3.2
                path.stroke()
                drawPillLabel(item.text, at: CGPoint(x: rect.minX, y: rect.minY - 28), bg: color)
            } else if item.shape == "arrow" {
                let p2x = (item.x2 / 1000.0) * bounds.width
                let p2y = (item.y2 / 1000.0) * bounds.height
                let line = NSBezierPath()
                line.move(to: CGPoint(x: px, y: py))
                line.line(to: CGPoint(x: p2x, y: p2y))
                line.lineWidth = 3.6
                line.lineCapStyle = .round
                color.setStroke()
                line.stroke()

                let angle = atan2(p2y - py, p2x - px)
                let headLen: CGFloat = 15
                let spread: CGFloat = 0.45
                let head = NSBezierPath()
                head.move(to: CGPoint(x: p2x, y: p2y))
                head.line(to: CGPoint(x: p2x - headLen * cos(angle - spread), y: p2y - headLen * sin(angle - spread)))
                head.line(to: CGPoint(x: p2x - headLen * cos(angle + spread), y: p2y - headLen * sin(angle + spread)))
                head.close()
                color.setFill()
                head.fill()
                drawPillLabel(item.text, at: CGPoint(x: px - 20, y: py - 28), bg: color)
            } else {
                let outer = NSBezierPath(ovalIn: CGRect(x: px - 14, y: py - 14, width: 28, height: 28))
                color.withAlphaComponent(0.24).setFill()
                outer.fill()
                let inner = NSBezierPath(ovalIn: CGRect(x: px - 6, y: py - 6, width: 12, height: 12))
                color.setFill()
                inner.fill()
                drawPillLabel(item.text, at: CGPoint(x: px + 14, y: py - 14), bg: color)
            }
        }
    }
}

final class SkydiveOverlayController {
    private var panel: NonActivatingPanel?
    private var canvas: SkydiveCanvasView?
    private var items: [OverlayItem] = []
    private var pruneTimer: Timer?

    private func ensureWindow() {
        let screenFrame = (NSScreen.main ?? NSScreen.screens.first)?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        if let existing = panel {
            if existing.frame != screenFrame {
                existing.setFrame(screenFrame, display: false)
                canvas?.frame = NSRect(origin: .zero, size: screenFrame.size)
            }
            return
        }
        let win = NonActivatingPanel(
            contentRect: screenFrame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        win.level = .floating
        win.isOpaque = false
        win.backgroundColor = .clear
        win.hasShadow = false
        win.ignoresMouseEvents = true
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        let view = SkydiveCanvasView(frame: NSRect(origin: .zero, size: screenFrame.size))
        view.autoresizingMask = [.width, .height]
        win.contentView = view
        self.panel = win
        self.canvas = view
    }

    func applyAction(_ action: [String: Any]) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let op = (action["op"] as? String) ?? ""
            if op == "clear_overlay" {
                self.clear()
                return
            }
            self.ensureWindow()
            let now = ProcessInfo.processInfo.systemUptime
            let num: (String, CGFloat) -> CGFloat = { key, fallback in
                if let d = action[key] as? Double { return CGFloat(d) }
                if let i = action[key] as? Int { return CGFloat(i) }
                return fallback
            }
            if op == "bubble" {
                let text = (action["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { return }
                let hasAnchor = action["x"] != nil && action["y"] != nil
                let item = OverlayItem(
                    kind: "bubble",
                    shape: "bubble",
                    x: num("x", 0),
                    y: num("y", 0),
                    w: 0,
                    h: 0,
                    r: 0,
                    x2: 0,
                    y2: 0,
                    text: text,
                    title: (action["title"] as? String) ?? "Skydive",
                    colorName: "cyan",
                    hasAnchor: hasAnchor,
                    createdAt: now
                )
                self.items.append(item)
                if self.items.count > 12 { self.items.removeFirst(self.items.count - 12) }
            } else if op == "draw" {
                let shape = (action["shape"] as? String) ?? "circle"
                let item = OverlayItem(
                    kind: "draw",
                    shape: shape,
                    x: num("x", 500),
                    y: num("y", 500),
                    w: num("w", 110),
                    h: num("h", 44),
                    r: num("r", 38),
                    x2: num("x2", num("x", 500) + 80),
                    y2: num("y2", num("y", 500) + 40),
                    text: (action["label"] as? String) ?? "",
                    title: "",
                    colorName: (action["color"] as? String) ?? "coral",
                    hasAnchor: true,
                    createdAt: now
                )
                self.items.append(item)
                if self.items.count > 12 { self.items.removeFirst(self.items.count - 12) }
            }
            self.canvas?.items = self.items
            self.panel?.orderFrontRegardless()
            self.schedulePrune()
        }
    }

    func clear() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.items.removeAll()
            self.canvas?.items = []
            self.panel?.orderOut(nil)
            self.pruneTimer?.invalidate()
            self.pruneTimer = nil
        }
    }

    private func schedulePrune() {
        pruneTimer?.invalidate()
        pruneTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            guard let self else { return }
            let now = ProcessInfo.processInfo.systemUptime
            let kept = self.items.filter { now - $0.createdAt < 22.0 }
            if kept.count != self.items.count {
                self.items = kept
                self.canvas?.items = kept
                if kept.isEmpty {
                    self.panel?.orderOut(nil)
                    self.pruneTimer?.invalidate()
                    self.pruneTimer = nil
                }
            }
        }
    }
}

final class OrbView: NSView {
    var mode: String = "listening" {
        didSet { needsDisplay = true }
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()
        let inset: CGFloat = 5
        let circleRect = bounds.insetBy(dx: inset, dy: inset)
        let shadow = NSShadow()
        let glowColor: NSColor
        let topColor: NSColor
        let bottomColor: NSColor
        if mode == "acting" {
            glowColor = NSColor(calibratedRed: 0.25, green: 0.90, blue: 0.65, alpha: 0.70)
            topColor = NSColor(calibratedRed: 0.72, green: 1.0, blue: 0.90, alpha: 0.98)
            bottomColor = NSColor(calibratedRed: 0.14, green: 0.76, blue: 0.56, alpha: 0.98)
        } else {
            glowColor = NSColor(calibratedRed: 0.36, green: 0.80, blue: 1.0, alpha: 0.72)
            topColor = NSColor(calibratedRed: 0.86, green: 0.96, blue: 1.0, alpha: 0.98)
            bottomColor = NSColor(calibratedRed: 0.30, green: 0.72, blue: 0.92, alpha: 0.98)
        }
        shadow.shadowColor = glowColor
        shadow.shadowBlurRadius = 10
        shadow.shadowOffset = .zero
        shadow.set()
        let path = NSBezierPath(ovalIn: circleRect)
        if let grad = NSGradient(starting: topColor, ending: bottomColor) {
            grad.draw(in: path, angle: -90)
        } else {
            bottomColor.setFill()
            path.fill()
        }
        NSColor.white.withAlphaComponent(0.55).setStroke()
        path.lineWidth = 1.2
        path.stroke()
    }
}

final class SkydiveHud {
    private var panel: NonActivatingPanel?
    private var orbView: OrbView?
    private var pillContainer: NSVisualEffectView?
    private var label: NSTextField?
    private var hideWork: DispatchWorkItem?

    func show(_ text: String, mode: String = "listening", showOrb: Bool = true, autoHideAfter: TimeInterval? = nil) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.hideWork?.cancel()
            self.ensurePanel()
            guard let panel = self.panel, let label = self.label,
                  let pill = self.pillContainer, let orb = self.orbView else { return }
            orb.mode = mode
            orb.isHidden = !showOrb
            label.stringValue = text
            let maxWidth: CGFloat = 620
            let size = label.sizeThatFits(NSSize(width: maxWidth - 32, height: 80))
            let pillW = max(140, min(maxWidth, ceil(size.width) + 32))
            let pillH = max(32, ceil(size.height) + 14)
            let orbSize: CGFloat = showOrb ? 42 : 0
            let gap: CGFloat = showOrb ? 6 : 0
            let totalW = max(pillW, orbSize + 16)
            let totalH = orbSize + gap + pillH
            if let screen = NSScreen.main ?? NSScreen.screens.first {
                let frame = screen.visibleFrame
                let originX = frame.midX - totalW / 2
                let originY = frame.maxY - totalH - 10
                panel.setFrame(NSRect(x: originX, y: originY, width: totalW, height: totalH), display: true)
            }
            if showOrb {
                orb.frame = NSRect(x: (totalW - orbSize) / 2, y: pillH + gap, width: orbSize, height: orbSize)
            }
            pill.frame = NSRect(x: (totalW - pillW) / 2, y: 0, width: pillW, height: pillH)
            label.frame = NSRect(x: 16, y: 7, width: pillW - 32, height: pillH - 14)
            panel.orderFrontRegardless()
            if let delay = autoHideAfter {
                let work = DispatchWorkItem { [weak self] in self?.hide() }
                self.hideWork = work
                DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
            }
        }
    }

    func hide() {
        DispatchQueue.main.async { [weak self] in
            self?.hideWork?.cancel()
            self?.panel?.orderOut(nil)
        }
    }

    private func ensurePanel() {
        if panel != nil { return }
        let newPanel = NonActivatingPanel(
            contentRect: NSRect(x: 0, y: 0, width: 260, height: 84),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        newPanel.level = .floating
        newPanel.isOpaque = false
        newPanel.backgroundColor = .clear
        newPanel.hasShadow = false
        newPanel.ignoresMouseEvents = true
        newPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 260, height: 84))
        let orb = OrbView(frame: NSRect(x: 109, y: 40, width: 42, height: 42))
        let container = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 260, height: 34))
        container.material = .hudWindow
        container.blendingMode = .behindWindow
        container.state = .active
        container.wantsLayer = true
        container.layer?.cornerRadius = 15
        container.layer?.masksToBounds = true
        let field = NSTextField(labelWithString: "")
        field.font = NSFont.systemFont(ofSize: 13.5, weight: .medium)
        field.textColor = .labelColor
        field.lineBreakMode = .byTruncatingMiddle
        field.maximumNumberOfLines = 2
        field.alignment = .center
        container.addSubview(field)
        root.addSubview(orb)
        root.addSubview(container)
        newPanel.contentView = root
        self.panel = newPanel
        self.orbView = orb
        self.pillContainer = container
        self.label = field
    }
}

struct LiveClauseTracker {
    private(set) var dispatchedWords: [String] = []

    private func normalize(_ word: String) -> String {
        word.lowercased().trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    }

    private func stripDispatchedPrefix(from text: String) -> String {
        let tokens = text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !dispatchedWords.isEmpty else { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
        var matched = 0
        while matched < dispatchedWords.count && matched < tokens.count {
            if normalize(tokens[matched]) == dispatchedWords[matched] {
                matched += 1
            } else {
                break
            }
        }
        if matched == 0 {
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return tokens.dropFirst(matched).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    mutating func consumePartial(_ partial: String) -> String? {
        let remaining = stripDispatchedPrefix(from: partial)
        guard remaining.count >= 8 else { return nil }
        let scalars = Array(remaining)
        var splitIdx: Int?
        for idx in 0..<(scalars.count - 2) {
            let ch = scalars[idx]
            if (ch == "." || ch == "?" || ch == "!") && scalars[idx + 1] == " " {
                splitIdx = idx
                break
            }
        }
        guard let cut = splitIdx else { return nil }
        let sentence = String(scalars[0...cut]).trimmingCharacters(in: .whitespacesAndNewlines)
        let sentenceWords = sentence.split(whereSeparator: { $0.isWhitespace }).map { normalize(String($0)) }.filter { !$0.isEmpty }
        guard sentenceWords.count >= 3 else { return nil }
        dispatchedWords.append(contentsOf: sentenceWords)
        return sentence
    }

    mutating func consumeCommit(_ committed: String) -> String? {
        let tail = stripDispatchedPrefix(from: committed)
        dispatchedWords.removeAll()
        let words = tail.split(whereSeparator: { $0.isWhitespace })
        guard words.count >= 2 || tail.count >= 5 else { return nil }
        return tail
    }

    mutating func reset() {
        dispatchedWords.removeAll()
    }
}

enum ScreenTools {
    static func captureScreenJpegBase64(maxEdge: CGFloat = 768) -> [String: Any]? {
        let tmpPath = "/tmp/skydive-live-\(UUID().uuidString).jpg"
        defer { try? FileManager.default.removeItem(atPath: tmpPath) }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        proc.arguments = ["-x", "-C", "-t", "jpg", tmpPath]
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            return nil
        }
        guard proc.terminationStatus == 0,
              let image = NSImage(contentsOfFile: tmpPath),
              let cgImg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            return nil
        }
        let srcW = CGFloat(cgImg.width)
        let srcH = CGFloat(cgImg.height)
        let scale = min(1.0, maxEdge / max(srcW, srcH))
        let dstW = max(1, Int(round(srcW * scale)))
        let dstH = max(1, Int(round(srcH * scale)))
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: dstW,
            pixelsHigh: dstH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = ctx
            ctx.imageInterpolation = .medium
            image.draw(in: NSRect(x: 0, y: 0, width: dstW, height: dstH))
        }
        NSGraphicsContext.restoreGraphicsState()
        guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.62]) else {
            return nil
        }
        return [
            "base64": jpeg.base64EncodedString(),
            "mimeType": "image/jpeg",
            "width": dstW,
            "height": dstH
        ]
    }

    static func postKeyCombo(_ keyCode: CGKeyCode, flags: CGEventFlags) {
        let src = CGEventSource(stateID: .hidSystemState)
        if let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true) {
            down.flags = flags
            down.post(tap: .cghidEventTap)
        }
        usleep(12_000)
        if let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false) {
            up.flags = flags
            up.post(tap: .cghidEventTap)
        }
    }

    static func scrollScreen(lines: Int32) {
        if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0) {
            ev.post(tap: .cghidEventTap)
        }
    }

    static func tryFastLocalCommand(_ clause: String) -> String? {
        let low = clause.lowercased().trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
        if low == "scroll down" || low == "scroll down a bit" || low == "page down" {
            scrollScreen(lines: -10)
            return "Scrolled down"
        }
        if low == "scroll up" || low == "scroll up a bit" || low == "page up" {
            scrollScreen(lines: 10)
            return "Scrolled up"
        }
        if low == "make that full screen" || low == "full screen" || low == "enter full screen" || low == "exit full screen" {
            postKeyCombo(3, flags: [.maskControl, .maskCommand])
            return "Toggled full screen"
        }
        if low == "new tab" || low == "open a new tab" {
            postKeyCombo(17, flags: [.maskCommand])
            return "Opened new tab"
        }
        if low == "go back" {
            postKeyCombo(33, flags: [.maskCommand])
            return "Went back"
        }
        if low == "go forward" {
            postKeyCombo(30, flags: [.maskCommand])
            return "Went forward"
        }
        if low == "play music" || low == "play some music" || low == "resume music" {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            p.arguments = ["-e", "tell application \"Music\" to play"]
            try? p.run()
            return "Playing music"
        }
        if low == "pause music" || low == "pause it" || low == "pause the music" {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            p.arguments = ["-e", "tell application \"Music\" to pause"]
            try? p.run()
            return "Paused music"
        }
        return nil
    }

    static func typeOnScreen(_ text: String) {
        guard !text.isEmpty else { return }
        let utf16 = Array(text.utf16)
        let src = CGEventSource(stateID: .hidSystemState)
        var offset = 0
        while offset < utf16.count {
            let end = min(utf16.count, offset + 20)
            var slice = Array(utf16[offset..<end])
            if let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true) {
                down.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
                down.post(tap: .cghidEventTap)
            }
            if let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false) {
                up.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
                up.post(tap: .cghidEventTap)
            }
            offset = end
            usleep(4_000)
        }
    }
}

final class DaemonClient {
    let socketPath: String
    private let queue = DispatchQueue(label: "com.joshua.skydive.daemon", qos: .userInitiated)

    init(socketPath: String = "/tmp/skydive-daemon.sock") {
        self.socketPath = socketPath
    }

    func send(_ payload: [String: Any], onEvent: (([String: Any]) -> Void)? = nil, completion: @escaping ([String: Any]?) -> Void) {
        queue.async { [socketPath] in
            let fd = socket(AF_UNIX, SOCK_STREAM, 0)
            guard fd >= 0 else { completion(nil); return }
            defer { close(fd) }
            var addr = sockaddr_un()
            addr.sun_family = sa_family_t(AF_UNIX)
            let bytes = socketPath.utf8CString
            let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
            guard bytes.count <= maxLen else { completion(nil); return }
            withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
                ptr.withMemoryRebound(to: CChar.self, capacity: maxLen) { dest in
                    for idx in 0..<bytes.count { dest[idx] = bytes[idx] }
                }
            }
            let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
            let connected = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.connect(fd, sockPtr, addrLen) == 0
                }
            }
            guard connected else { completion(nil); return }
            guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
                  var line = String(data: jsonData, encoding: .utf8) else {
                completion(nil)
                return
            }
            line.append("\n")
            _ = line.withCString { Darwin.write(fd, $0, strlen($0)) }
            var buffer = Data()
            var chunk = [UInt8](repeating: 0, count: 4096)
            var finalObj: [String: Any]?
            while true {
                let nread = Darwin.read(fd, &chunk, chunk.count)
                if nread <= 0 { break }
                buffer.append(chunk, count: nread)
                while let nlIdx = buffer.firstIndex(of: 0x0A) {
                    let row = buffer.subdata(in: 0..<nlIdx)
                    buffer.removeSubrange(0...nlIdx)
                    guard let obj = (try? JSONSerialization.jsonObject(with: row)) as? [String: Any] else { continue }
                    let ev = obj["event"] as? String
                    if ev == "step" || ev == "overlay" {
                        onEvent?(obj)
                    } else {
                        finalObj = (obj["result"] as? [String: Any]) ?? obj
                        completion(finalObj)
                        return
                    }
                }
            }
            completion(finalObj)
        }
    }
}

final class ContinuousElevenLabsStreamer {
    private let apiKey: String
    private let engine = AVAudioEngine()
    private let sendQueue = DispatchQueue(label: "com.joshua.skydive.audio", qos: .userInteractive)
    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private var pcmBuffer = Data()
    private var active = false
    private var sessionReady = false
    private var onPartial: ((String) -> Void)?
    private var onCommit: ((String) -> Void)?
    private var onError: ((String) -> Void)?

    init(apiKey: String) {
        self.apiKey = apiKey
    }

    func start(
        onPartial: @escaping (String) -> Void,
        onCommit: @escaping (String) -> Void,
        onError: @escaping (String) -> Void
    ) {
        guard !active else { return }
        active = true
        self.onPartial = onPartial
        self.onCommit = onCommit
        self.onError = onError
        openSocket()
        startMic()
    }

    func stop() {
        active = false
        sessionReady = false
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
        sendQueue.async { [weak self] in self?.pcmBuffer.removeAll(keepingCapacity: false) }
    }

    private func openSocket() {
        sessionReady = false
        let urlStr = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
            + "?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=vad"
            + "&vad_silence_threshold_secs=0.45&min_speech_duration_ms=120&language_code=en"
        guard let url = URL(string: urlStr) else {
            onError?("Invalid ElevenLabs URL")
            return
        }
        var request = URLRequest(url: url)
        request.setValue(apiKey, forHTTPHeaderField: "xi-api-key")
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        let urlSession = URLSession(configuration: cfg)
        let wsTask = urlSession.webSocketTask(with: request)
        self.session = urlSession
        self.task = wsTask
        wsTask.resume()
        receiveLoop(wsTask)
    }

    private func startMic() {
        let input = engine.inputNode
        let inputFmt = input.outputFormat(forBus: 0)
        guard inputFmt.sampleRate > 0, inputFmt.channelCount > 0,
              let targetFmt = AVAudioFormat(
                commonFormat: .pcmFormatInt16,
                sampleRate: 16000,
                channels: 1,
                interleaved: true
              ), let converter = AVAudioConverter(from: inputFmt, to: targetFmt) else {
            onError?("Failed to configure 16kHz mic input")
            stop()
            return
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1600, format: inputFmt) { [weak self] buffer, _ in
            guard let self, self.active else { return }
            let ratio = targetFmt.sampleRate / inputFmt.sampleRate
            let outCapacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFmt, frameCapacity: outCapacity) else { return }
            var provided = false
            var convErr: NSError?
            let status = converter.convert(to: outBuf, error: &convErr) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }
            guard status != .error, outBuf.frameLength > 0, let int16Ptr = outBuf.int16ChannelData else { return }
            let data = Data(bytes: int16Ptr[0], count: Int(outBuf.frameLength) * 2)
            self.sendQueue.async { [weak self] in
                guard let self, self.active else { return }
                self.pcmBuffer.append(data)
                if self.sessionReady && self.pcmBuffer.count >= 3200 {
                    let chunk = self.pcmBuffer
                    self.pcmBuffer.removeAll(keepingCapacity: true)
                    self.sendChunk(chunk)
                }
            }
        }
        do {
            engine.prepare()
            try engine.start()
        } catch {
            onError?("Mic start failed: \(error.localizedDescription)")
            stop()
        }
    }

    private func sendChunk(_ data: Data) {
        guard let wsTask = task else { return }
        let payload: [String: Any] = [
            "message_type": "input_audio_chunk",
            "audio_base_64": data.base64EncodedString(),
            "commit": false,
            "sample_rate": 16000
        ]
        guard let bytes = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: bytes, encoding: .utf8) else { return }
        wsTask.send(.string(text)) { _ in }
    }

    private func receiveLoop(_ wsTask: URLSessionWebSocketTask) {
        wsTask.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let err):
                guard self.active, self.task === wsTask else { return }
                self.sessionReady = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                    guard let self, self.active else { return }
                    self.openSocket()
                }
                _ = err
            case .success(let message):
                if case .string(let text) = message,
                   let data = text.data(using: .utf8),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    self.handleServerMessage(obj)
                }
                if self.active && self.task === wsTask {
                    self.receiveLoop(wsTask)
                }
            }
        }
    }

    private func handleServerMessage(_ obj: [String: Any]) {
        let kind = obj["message_type"] as? String ?? ""
        if kind == "session_started" {
            sendQueue.async { [weak self] in
                guard let self else { return }
                self.sessionReady = true
                if !self.pcmBuffer.isEmpty {
                    let flush = self.pcmBuffer
                    self.pcmBuffer.removeAll(keepingCapacity: true)
                    self.sendChunk(flush)
                }
            }
        } else if kind == "partial_transcript" {
            let txt = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !txt.isEmpty { onPartial?(txt) }
        } else if kind == "committed_transcript" {
            let txt = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !txt.isEmpty { onCommit?(txt) }
        } else if kind.contains("error") {
            let msg = (obj["error"] as? String) ?? kind
            onError?(msg)
        }
    }
}

final class SkydiveAppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem?
    private var statusMenu: NSMenu?
    private let hud = SkydiveHud()
    private let overlay = SkydiveOverlayController()
    private let daemon = DaemonClient()
    private var streamer: ContinuousElevenLabsStreamer?
    private var clauseTracker = LiveClauseTracker()
    private var isLive = false
    private var isActing = false
    private var rightOptionDownAt: TimeInterval = 0
    private var otherKeyDuringOption = false
    private var lastEscAt: TimeInterval = 0
    private var lastPrewarmed = ""
    private var axPollTimer: Timer?
    private let turnQueue = DispatchQueue(label: "com.joshua.skydive.turns", qos: .userInitiated)

    private let logURL: URL = {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/cua")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("skydive-app.log")
    }()

    private func log(_ msg: String) {
        let ts = ISO8601DateFormatter().string(from: Date())
        let line = "[\(ts)] \(msg)\n"
        guard let data = line.data(using: .utf8) else { return }
        if FileManager.default.fileExists(atPath: logURL.path),
           let handle = try? FileHandle(forWritingTo: logURL) {
            handle.seekToEndOfFile()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: logURL)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMenuBar()
        log("Skydive.app started (pid=\(ProcessInfo.processInfo.processIdentifier))")
        if let key = loadElevenLabsKey() {
            streamer = ContinuousElevenLabsStreamer(apiKey: key)
        } else {
            log("missing ElevenLabs API key")
            hud.show("Skydive: missing ElevenLabs API key", autoHideAfter: 5)
        }
        setupHotkeys()
        checkAndRequestPermissions(prompt: true)
    }

    private func checkAndRequestPermissions(prompt: Bool) {
        let axOpts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
        let axOk = AXIsProcessTrustedWithOptions(axOpts)
        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        log("permissions: ax=\(axOk) micStatus=\(micStatus.rawValue)")
        if micStatus == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                self?.log("microphone access granted=\(granted)")
                self?.refreshBadge()
            }
        }
        refreshBadge()
        if !axOk {
            axPollTimer?.invalidate()
            axPollTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] timer in
                guard let self else { timer.invalidate(); return }
                if AXIsProcessTrusted() {
                    self.log("accessibility permission granted")
                    self.refreshBadge()
                    timer.invalidate()
                }
            }
        }
    }

    private func loadElevenLabsKey() -> String? {
        if let envKey = ProcessInfo.processInfo.environment["ELEVENLABS_API_KEY"], !envKey.isEmpty {
            return envKey.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let path = (NSHomeDirectory() as NSString)
            .appendingPathComponent(".config/agent-setup/secrets/personal/elevenlabs-api-key")
        return try? String(contentsOfFile: path, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func refreshBadge() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if self.isLive {
                self.statusItem?.button?.title = self.isActing ? "SD⚡" : "SD●"
            } else {
                let ax = AXIsProcessTrusted()
                let mic = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
                self.statusItem?.button?.title = (ax && mic) ? "SD" : "SD!"
            }
        }
    }

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "SD"
        item.button?.target = self
        item.button?.action = #selector(statusBarClicked(_:))
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])

        let menu = NSMenu()
        menu.addItem(withTitle: "Tap Right Option (⌥) or Click SD to Toggle Live", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Double-tap Esc to Stop & Clear", action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        let toggle = NSMenuItem(title: "Toggle Live Skydive", action: #selector(toggleLive), keyEquivalent: "")
        toggle.target = self
        menu.addItem(toggle)
        let clear = NSMenuItem(title: "Clear Screen Drawings", action: #selector(clearDrawings), keyEquivalent: "")
        clear.target = self
        menu.addItem(clear)
        let perms = NSMenuItem(title: "Request Permissions", action: #selector(requestPermsMenu), keyEquivalent: "")
        perms.target = self
        menu.addItem(perms)
        let status = NSMenuItem(title: "Check Daemon Status", action: #selector(checkStatus), keyEquivalent: "")
        status.target = self
        menu.addItem(status)
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit Skydive", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        self.statusMenu = menu
        self.statusItem = item
    }

    @objc private func statusBarClicked(_ sender: NSStatusBarButton) {
        guard let event = NSApp.currentEvent else {
            toggleLive()
            return
        }
        if event.type == .rightMouseUp || event.modifierFlags.contains(.control) {
            if let menu = statusMenu {
                statusItem?.popUpMenu(menu)
            }
        } else {
            toggleLive()
        }
    }

    private func setupHotkeys() {
        NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged, .keyDown]) { [weak self] event in
            self?.handleEvent(event)
        }
        NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown]) { [weak self] event in
            self?.handleEvent(event)
            return event
        }
    }

    private func handleEvent(_ event: NSEvent) {
        if event.type == .flagsChanged && event.keyCode == 61 {
            let optDown = event.modifierFlags.contains(.option)
            if optDown {
                rightOptionDownAt = ProcessInfo.processInfo.systemUptime
                otherKeyDuringOption = false
            } else if rightOptionDownAt > 0 {
                let held = ProcessInfo.processInfo.systemUptime - rightOptionDownAt
                let cleanTap = !otherKeyDuringOption && held <= 0.55
                rightOptionDownAt = 0
                if cleanTap {
                    DispatchQueue.main.async { [weak self] in self?.toggleLive() }
                }
            }
        } else if event.type == .keyDown {
            if rightOptionDownAt > 0 {
                otherKeyDuringOption = true
            }
            if event.keyCode == 53 {
                let now = ProcessInfo.processInfo.systemUptime
                if now - lastEscAt <= 0.45 {
                    lastEscAt = 0
                    DispatchQueue.main.async { [weak self] in self?.stopLive(reason: "double-Escape") }
                } else {
                    lastEscAt = now
                }
            }
        }
    }

    @objc private func toggleLive() {
        if isLive {
            stopLive(reason: "user toggled off")
        } else {
            startLive()
        }
    }

    @objc private func clearDrawings() {
        overlay.clear()
    }

    @objc private func requestPermsMenu() {
        checkAndRequestPermissions(prompt: true)
    }

    @objc private func checkStatus() {
        daemon.send(["op": "status"]) { [weak self] res in
            guard let res else {
                self?.hud.show("Skydive daemon offline", autoHideAfter: 3)
                return
            }
            let eng = res["engine"] as? String ?? "ready"
            let runs = res["runs"] as? Int ?? 0
            self?.hud.show("Skydive ready · \(eng) · \(runs) runs", mode: "listening", showOrb: false, autoHideAfter: 3)
        }
    }

    @objc private func quitApp() {
        streamer?.stop()
        overlay.clear()
        NSApp.terminate(nil)
    }

    private func startLive() {
        guard let streamer else {
            hud.show("Skydive: missing ElevenLabs key", autoHideAfter: 3)
            return
        }
        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        if micStatus == .denied || micStatus == .restricted {
            log("startLive blocked: mic denied")
            hud.show("Skydive needs Microphone permission in System Settings", autoHideAfter: 5)
            return
        }
        if micStatus == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted { self?.startLive() }
                    else { self?.hud.show("Skydive: Microphone permission denied", autoHideAfter: 4) }
                }
            }
            return
        }
        isLive = true
        isActing = false
        lastPrewarmed = ""
        clauseTracker.reset()
        refreshBadge()
        log("live session started")
        hud.show("● Live Skydive — speak anytime (tap ⌥ or click SD to stop)")
        streamer.start(
            onPartial: { [weak self] partial in
                guard let self, self.isLive else { return }
                self.hud.show("● \(partial)")
                if partial.count >= 8 && partial != self.lastPrewarmed {
                    self.lastPrewarmed = partial
                    self.daemon.send(["op": "prewarm_target", "text": partial]) { _ in }
                }
                if let clause = self.clauseTracker.consumePartial(partial) {
                    self.log("mid-speech clause: \(clause)")
                    self.dispatchLiveClause(clause)
                }
            },
            onCommit: { [weak self] committed in
                guard let self, self.isLive else { return }
                if let tail = self.clauseTracker.consumeCommit(committed) {
                    self.log("vad commit clause: \(tail)")
                    self.dispatchLiveClause(tail)
                }
            },
            onError: { [weak self] msg in
                self?.log("streamer error: \(msg)")
                self?.hud.show("Skydive audio: \(msg)", autoHideAfter: 3.5)
            }
        )
    }

    private func stopLive(reason: String) {
        guard isLive || isActing else { return }
        isLive = false
        isActing = false
        streamer?.stop()
        clauseTracker.reset()
        overlay.clear()
        refreshBadge()
        log("live session stopped (\(reason))")
        hud.show("Skydive off", mode: "listening", showOrb: false, autoHideAfter: 1.5)
        daemon.send(["op": "live_end", "reason": reason]) { _ in }
    }

    private func looksVisualOrScreenFocused(_ clause: String) -> Bool {
        let low = clause.lowercased()
        let hints = [
            "circle", "draw", "arrow", "box", "point", "highlight", "bubble",
            "screen", "this", "here", "what", "explain", "tell me", "read",
            "summarize", "where", "help", "look", "show me", "color", "chart"
        ]
        return hints.contains { low.contains($0) }
    }

    private func dispatchLiveClause(_ clause: String) {
        let low = clause.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if low == "clear" || low == "clear screen" || low == "clear drawings" || low == "clear overlay" {
            overlay.clear()
            hud.show("Cleared drawings", mode: "listening", showOrb: true)
            return
        }
        if low == "stop" || low == "stop skydive" || low == "stop listening" || low == "turn off" {
            stopLive(reason: "voice stop")
            return
        }
        if low == "lock my screen" || low == "lock my mac" {
            stopLive(reason: "lock screen")
            ScreenTools.postKeyCombo(12, flags: [.maskControl, .maskCommand])
            return
        }
        if let localSummary = ScreenTools.tryFastLocalCommand(clause) {
            log("local fast-path: \(localSummary)")
            hud.show("⚡ \(localSummary)", mode: "acting", showOrb: true)
            return
        }
        if isActing {
            hud.show("↪ \(clause)", mode: "acting", showOrb: true)
            daemon.send(["op": "steer", "text": clause]) { _ in }
            return
        }

        isActing = true
        refreshBadge()
        hud.show(clause, mode: "acting", showOrb: true)

        let frontApp = NSWorkspace.shared.frontmostApplication?.localizedName ?? "Desktop"
        let wantSnap = looksVisualOrScreenFocused(clause)

        turnQueue.async { [weak self] in
            guard let self, self.isLive else { return }
            var payload: [String: Any] = [
                "op": "live_turn",
                "goal": clause,
                "frontmostApp": frontApp
            ]
            if wantSnap, let snap = ScreenTools.captureScreenJpegBase64(maxEdge: 768) {
                payload["screenImage"] = snap
            }
            self.daemon.send(
                payload,
                onEvent: { [weak self] ev in
                    guard let self else { return }
                    let kind = ev["event"] as? String
                    if kind == "overlay", let action = ev["action"] as? [String: Any] {
                        let op = action["op"] as? String ?? ""
                        self.log("overlay action: \(op)")
                        if op == "write_screen", let txt = action["text"] as? String {
                            ScreenTools.typeOnScreen(txt)
                            self.hud.show("✍️ Wrote on screen")
                        } else {
                            self.overlay.applyAction(action)
                            if op == "draw" {
                                let lbl = (action["label"] as? String) ?? (action["shape"] as? String ?? "shape")
                                self.hud.show("◯ Drew \(lbl)")
                            } else if op == "bubble" {
                                self.hud.show("💬 Answered on screen")
                            }
                        }
                    } else if kind == "step",
                              let step = ev["step"] as? [String: Any],
                              let actions = step["actions"] as? [[String: Any]] {
                        let ops = actions.compactMap { $0["op"] as? String }.joined(separator: ", ")
                        if !ops.isEmpty { self.hud.show("⚡ \(ops)") }
                    }
                },
                completion: { [weak self] res in
                    guard let self else { return }
                    self.isActing = false
                    self.refreshBadge()
                    guard self.isLive else { return }
                    guard let res else {
                        self.hud.show("● Daemon did not answer (still listening)")
                        return
                    }
                    let status = res["status"] as? String ?? "done"
                    let summary = res["summary"] as? String ?? status
                    let firstMs = res["firstActionMs"] as? Int ?? res["totalMs"] as? Int ?? 0
                    let sec = String(format: "%.2fs", Double(firstMs) / 1000.0)
                    if status == "confirm_required" {
                        self.overlay.applyAction([
                            "op": "bubble",
                            "title": "Confirm first",
                            "text": summary
                        ])
                        self.hud.show("⚠️ \(summary)")
                    } else {
                        self.hud.show("● Live · ✓ \(summary) (\(sec))")
                    }
                }
            )
        }
    }
}

if CommandLine.arguments.contains("--self-test") {
    let keyPath = (NSHomeDirectory() as NSString)
        .appendingPathComponent(".config/agent-setup/secrets/personal/elevenlabs-api-key")
    let hasKey = FileManager.default.fileExists(atPath: keyPath)
    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)
    var tracker = LiveClauseTracker()
    let c1 = tracker.consumePartial("Circle the submit button. Now open")
    let c2 = tracker.consumeCommit("Circle the submit button. Now open Calculator.")
    let trackerOk = (c1 == "Circle the submit button.") && (c2 == "Now open Calculator.")
    guard hasKey, targetFmt != nil, trackerOk else {
        fputs("self-test failed (hasKey=\(hasKey), trackerOk=\(trackerOk), c1=\(String(describing: c1)), c2=\(String(describing: c2)))\n", stderr)
        exit(1)
    }
    print("Skydive.app self-test ok (elevenlabs_key=ok, pcm_16k=ok, live_clause_tracker=ok)")
    exit(0)
}

let app = NSApplication.shared
let delegate = SkydiveAppDelegate()
app.delegate = delegate
app.run()
