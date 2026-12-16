import AppKit
import AVFoundation
import Foundation

final class NonActivatingHudPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class SkydiveHud {
    private var panel: NonActivatingHudPanel?
    private var label: NSTextField?
    private var hideWork: DispatchWorkItem?

    func show(_ text: String, autoHideAfter: TimeInterval? = nil) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.hideWork?.cancel()
            self.ensurePanel()
            guard let panel = self.panel, let label = self.label else { return }
            label.stringValue = text
            let maxWidth: CGFloat = 560
            let size = label.sizeThatFits(NSSize(width: maxWidth - 32, height: 80))
            let width = max(180, min(maxWidth, ceil(size.width) + 32))
            let height = max(36, ceil(size.height) + 18)
            if let screen = NSScreen.main ?? NSScreen.screens.first {
                let frame = screen.visibleFrame
                let originX = frame.midX - width / 2
                let originY = frame.minY + 26
                panel.setFrame(NSRect(x: originX, y: originY, width: width, height: height), display: true)
            }
            label.frame = NSRect(x: 16, y: 9, width: width - 32, height: height - 18)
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
        let newPanel = NonActivatingHudPanel(
            contentRect: NSRect(x: 0, y: 0, width: 260, height: 38),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        newPanel.level = .floating
        newPanel.isOpaque = false
        newPanel.backgroundColor = .clear
        newPanel.hasShadow = true
        newPanel.ignoresMouseEvents = true
        newPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        let container = NSVisualEffectView(frame: newPanel.contentView?.bounds ?? .zero)
        container.autoresizingMask = [.width, .height]
        container.material = .hudWindow
        container.blendingMode = .behindWindow
        container.state = .active
        container.wantsLayer = true
        container.layer?.cornerRadius = 12
        container.layer?.masksToBounds = true
        let field = NSTextField(labelWithString: "")
        field.font = NSFont.systemFont(ofSize: 13, weight: .medium)
        field.textColor = .labelColor
        field.lineBreakMode = .byTruncatingMiddle
        field.maximumNumberOfLines = 2
        field.alignment = .center
        container.addSubview(field)
        newPanel.contentView = container
        self.panel = newPanel
        self.label = field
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
                    if (obj["event"] as? String) == "step" {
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

final class ElevenLabsStreamer {
    private let apiKey: String
    private let engine = AVAudioEngine()
    private let sendQueue = DispatchQueue(label: "com.joshua.skydive.audio", qos: .userInteractive)
    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private var pcmBuffer = Data()
    private var active = false
    private var sessionReady = false
    private var onPartial: ((String) -> Void)?
    private var onCommit: ((String, Int) -> Void)?
    private var onError: ((String) -> Void)?
    private var commitSentAt: TimeInterval = 0

    init(apiKey: String) {
        self.apiKey = apiKey
    }

    func start(
        onPartial: @escaping (String) -> Void,
        onCommit: @escaping (String, Int) -> Void,
        onError: @escaping (String) -> Void
    ) {
        guard !active else { return }
        active = true
        sessionReady = false
        pcmBuffer.removeAll(keepingCapacity: true)
        self.onPartial = onPartial
        self.onCommit = onCommit
        self.onError = onError

        let urlStr = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
            + "?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=manual&language_code=en"
        guard let url = URL(string: urlStr) else {
            onError("Invalid ElevenLabs URL")
            return
        }
        var request = URLRequest(url: url)
        request.setValue(apiKey, forHTTPHeaderField: "xi-api-key")
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 15
        let urlSession = URLSession(configuration: cfg)
        let wsTask = urlSession.webSocketTask(with: request)
        self.session = urlSession
        self.task = wsTask
        wsTask.resume()
        receiveLoop(wsTask)
        startMic()
    }

    func stopAndCommit() {
        guard active else { return }
        active = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        sendQueue.async { [weak self] in
            guard let self else { return }
            let remaining = self.pcmBuffer
            self.pcmBuffer.removeAll(keepingCapacity: false)
            self.commitSentAt = ProcessInfo.processInfo.systemUptime
            self.sendChunk(remaining, commit: true)
        }
    }

    func cancel() {
        active = false
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        session?.invalidateAndCancel()
        session = nil
    }

    private func startMic() {
        let input = engine.inputNode
        let inputFmt = input.outputFormat(forBus: 0)
        guard let targetFmt = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16000,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: inputFmt, to: targetFmt) else {
            onError?("Failed to configure 16kHz PCM audio converter")
            cancel()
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
            let byteCount = Int(outBuf.frameLength) * 2
            let data = Data(bytes: int16Ptr[0], count: byteCount)
            self.sendQueue.async { [weak self] in
                guard let self else { return }
                self.pcmBuffer.append(data)
                if self.sessionReady && self.pcmBuffer.count >= 3200 {
                    let chunk = self.pcmBuffer
                    self.pcmBuffer.removeAll(keepingCapacity: true)
                    self.sendChunk(chunk, commit: false)
                }
            }
        }
        do {
            engine.prepare()
            try engine.start()
        } catch {
            onError?("Mic start failed: \(error.localizedDescription)")
            cancel()
        }
    }

    private func sendChunk(_ data: Data, commit: Bool) {
        guard let wsTask = task else { return }
        let payload: [String: Any] = [
            "message_type": "input_audio_chunk",
            "audio_base_64": data.base64EncodedString(),
            "commit": commit,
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
                if self.active || self.commitSentAt > 0 {
                    self.onError?(err.localizedDescription)
                }
            case .success(let message):
                if case .string(let text) = message,
                   let data = text.data(using: .utf8),
                   let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    self.handleServerMessage(obj, wsTask: wsTask)
                }
                if self.task === wsTask {
                    self.receiveLoop(wsTask)
                }
            }
        }
    }

    private func handleServerMessage(_ obj: [String: Any], wsTask: URLSessionWebSocketTask) {
        let kind = obj["message_type"] as? String ?? ""
        if kind == "session_started" {
            sendQueue.async { [weak self] in
                guard let self else { return }
                self.sessionReady = true
                if !self.pcmBuffer.isEmpty {
                    let flush = self.pcmBuffer
                    self.pcmBuffer.removeAll(keepingCapacity: true)
                    self.sendChunk(flush, commit: false)
                }
            }
        } else if kind == "partial_transcript" {
            let txt = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !txt.isEmpty { onPartial?(txt) }
        } else if kind == "committed_transcript" {
            let txt = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let ms = commitSentAt > 0 ? Int((ProcessInfo.processInfo.systemUptime - commitSentAt) * 1000) : 0
            commitSentAt = 0
            wsTask.cancel(with: .normalClosure, reason: nil)
            task = nil
            session?.finishTasksAndInvalidate()
            session = nil
            onCommit?(txt, ms)
        } else if kind.contains("error") {
            let msg = (obj["error"] as? String) ?? kind
            onError?(msg)
            cancel()
        }
    }
}

final class SkydiveAppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem?
    private let hud = SkydiveHud()
    private let daemon = DaemonClient()
    private var streamer: ElevenLabsStreamer?
    private var isListening = false
    private var isRunning = false
    private var lastEscAt: TimeInterval = 0
    private var lastPrewarmed = ""

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMenuBar()
        if let key = loadElevenLabsKey() {
            streamer = ElevenLabsStreamer(apiKey: key)
        } else {
            hud.show("Skydive: missing ElevenLabs API key", autoHideAfter: 5)
        }
        setupHotkeys()
        AVCaptureDevice.requestAccess(for: .audio) { _ in }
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

    private func setBadge(_ title: String) {
        DispatchQueue.main.async { [weak self] in
            self?.statusItem?.button?.title = title
        }
    }

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "SD"
        let menu = NSMenu()
        menu.addItem(withTitle: "Hold Right Option (⌥) to Speak", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Double-tap Esc to Abort", action: nil, keyEquivalent: "")
        menu.addItem(.separator())
        let toggle = NSMenuItem(title: "Start / Stop Listening", action: #selector(toggleListening), keyEquivalent: "")
        toggle.target = self
        menu.addItem(toggle)
        let status = NSMenuItem(title: "Check Daemon Status", action: #selector(checkStatus), keyEquivalent: "")
        status.target = self
        menu.addItem(status)
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit Skydive", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        item.menu = menu
        statusItem = item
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
            if optDown && !isListening {
                beginListening()
            } else if !optDown && isListening {
                endListening()
            }
        } else if event.type == .keyDown && event.keyCode == 53 {
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastEscAt <= 0.45 {
                lastEscAt = 0
                emergencyAbort()
            } else {
                lastEscAt = now
            }
        }
    }

    @objc private func toggleListening() {
        if isListening { endListening() } else { beginListening() }
    }

    @objc private func checkStatus() {
        daemon.send(["op": "status"]) { [weak self] res in
            guard let res else {
                self?.hud.show("Skydive daemon offline", autoHideAfter: 3)
                return
            }
            let eng = res["engine"] as? String ?? "ready"
            let runs = res["runs"] as? Int ?? 0
            self?.hud.show("Skydive ready · \(eng) · \(runs) runs", autoHideAfter: 3)
        }
    }

    @objc private func quitApp() {
        streamer?.cancel()
        NSApp.terminate(nil)
    }

    private func beginListening() {
        guard let streamer else {
            hud.show("Skydive: missing ElevenLabs key", autoHideAfter: 3)
            return
        }
        isListening = true
        lastPrewarmed = ""
        setBadge("SD●")
        hud.show("Listening (ElevenLabs Scribe)…")
        streamer.start(
            onPartial: { [weak self] partial in
                guard let self else { return }
                self.hud.show("🎙 \(partial)")
                if partial.count >= 8 && partial != self.lastPrewarmed {
                    self.lastPrewarmed = partial
                    self.daemon.send(["op": "prewarm_target", "text": partial]) { _ in }
                }
            },
            onCommit: { [weak self] text, sttMs in
                guard let self else { return }
                guard !text.isEmpty else {
                    self.setBadge("SD")
                    self.hud.hide()
                    return
                }
                if self.isRunning {
                    self.hud.show("↪ Steer: \(text)", autoHideAfter: 2.5)
                    self.daemon.send(["op": "steer", "text": text]) { _ in }
                    return
                }
                self.dispatchGoal(text, sttMs: sttMs)
            },
            onError: { [weak self] msg in
                self?.isListening = false
                self?.setBadge("SD!")
                self?.hud.show("Skydive mic error: \(msg)", autoHideAfter: 4)
            }
        )
    }

    private func endListening() {
        isListening = false
        setBadge("SD⚡")
        streamer?.stopAndCommit()
    }

    private func dispatchGoal(_ goal: String, sttMs: Int) {
        isRunning = true
        setBadge("SD⚡")
        hud.show("⚡ \(goal)")
        daemon.send(
            ["op": "run", "goal": goal, "speak": false],
            onEvent: { [weak self] ev in
                if let step = ev["step"] as? [String: Any],
                   let actions = step["actions"] as? [[String: Any]] {
                    let ops = actions.compactMap { $0["op"] as? String }.joined(separator: ", ")
                    if !ops.isEmpty { self?.hud.show("⚡ \(ops)") }
                }
            },
            completion: { [weak self] res in
                guard let self else { return }
                self.isRunning = false
                guard let res else {
                    self.setBadge("SD!")
                    self.hud.show("Skydive daemon did not answer", autoHideAfter: 4)
                    return
                }
                let status = res["status"] as? String ?? "done"
                let summary = res["summary"] as? String ?? status
                let totalMs = (res["totalMs"] as? Int ?? 0) + sttMs
                let sec = String(format: "%.1fs", Double(totalMs) / 1000.0)
                if status == "confirm_required" {
                    self.setBadge("SD!")
                    self.hud.show("⚠️ Confirm: \(summary)", autoHideAfter: 6)
                } else if status == "done" {
                    self.setBadge("SD")
                    self.hud.show("✓ \(summary) (\(sec))", autoHideAfter: 4.5)
                } else {
                    self.setBadge("SD")
                    self.hud.show("[\(status)] \(summary) (\(sec))", autoHideAfter: 4.5)
                }
            }
        )
    }

    private func emergencyAbort() {
        isListening = false
        isRunning = false
        streamer?.cancel()
        setBadge("SD")
        hud.show("⛔ Skydive stopped", autoHideAfter: 2.5)
        daemon.send(["op": "abort", "reason": "double-Escape"]) { _ in }
    }
}

if CommandLine.arguments.contains("--self-test") {
    let keyPath = (NSHomeDirectory() as NSString)
        .appendingPathComponent(".config/agent-setup/secrets/personal/elevenlabs-api-key")
    let hasKey = FileManager.default.fileExists(atPath: keyPath)
    let targetFmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)
    guard hasKey, targetFmt != nil else {
        fputs("self-test failed (hasKey=\(hasKey))\n", stderr)
        exit(1)
    }
    print("Skydive.app self-test ok (elevenlabs_key=ok, pcm_16k=ok)")
    exit(0)
}

let app = NSApplication.shared
let delegate = SkydiveAppDelegate()
app.delegate = delegate
app.run()
