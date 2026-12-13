import AppKit
import SwiftUI
import Combine

final class OpenSkyMenu: NSObject, NSMenuDelegate, NSPopoverDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let status = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let permissions = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private var stopItem: NSMenuItem!
    private var resumeItem: NSMenuItem!
    private var inspector: InspectorWindowController?
    private let activity = AgentActivityModel()
    private let activityPanel = NSPopover()
    private var quickMenu: NSMenu!
    private var activitySizeObserver: AnyCancellable?
    private var activityDots = 0
    private var previousCalls: Double?
    private var lastPulse = -Double.infinity
    private var lastTick = -Double.infinity
    private var lastDesktop: Bool?
    private var modeTimer: Timer?
    private var readingMode = false
    private var modeRevision = 0
    private var permissionsReady = false
    private let runtimeHome = URL(fileURLWithPath: ProcessInfo.processInfo.environment["OPENSKY_HOME"] ?? NSHomeDirectory() + "/.local/share/opensky")

    override init() {
        super.init()
        configureApplicationMenu()
        item.button?.title = ""
        item.button?.imagePosition = .imageOnly
        item.button?.setAccessibilityIdentifier("dev.opensky.statusItem")
        let menu = NSMenu(); menu.delegate = self; menu.autoenablesItems = false
        menu.addItem(status); menu.addItem(permissions)
        status.isEnabled = false; permissions.isEnabled = false
        menu.addItem(.separator())
        let inspect = menu.addItem(withTitle: "Open Inspector…", action: #selector(openInspector), keyEquivalent: "i")
        inspect.keyEquivalentModifierMask = [.command, .shift]
        menu.addItem(withTitle: "Setup & Connections…", action: #selector(openSetup), keyEquivalent: "")
        menu.addItem(.separator())
        stopItem = menu.addItem(withTitle: "Pause Control    ⌃⌥⌘ Esc", action: #selector(stopControl), keyEquivalent: "")
        resumeItem = menu.addItem(withTitle: "Resume Control", action: #selector(resumeControl), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "About OpenSky", action: #selector(about), keyEquivalent: "")
        menu.addItem(withTitle: "Quit OpenSky", action: #selector(quit), keyEquivalent: "q")
        for entry in menu.items { entry.target = self }
        quickMenu = menu
        item.button?.target = self
        item.button?.action = #selector(statusItemClicked)
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        activityPanel.behavior = .transient
        activityPanel.animates = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        activityPanel.delegate = self
        let content = NSHostingController(rootView: AgentActivityView(model: activity,
            inspector: { [weak self] in self?.activityPanel.performClose(nil); self?.openInspector() },
            setup: { [weak self] in self?.activityPanel.performClose(nil); self?.openSetup() },
            pause: { [weak self] in
                guard let self else { return }
                if SafetyController.shared.isStopped { self.resumeControl() } else { self.stopControl() }
                self.activity.refresh()
            },
            about: { [weak self] in self?.activityPanel.performClose(nil); self?.about() },
            quit: { [weak self] in self?.quit() }))
        activityPanel.contentViewController = content
        sizeAgentActivityPopover(activityPanel, content: content)
        activitySizeObserver = activity.objectWillChange.debounce(for: .milliseconds(25), scheduler: RunLoop.main).sink { [weak self] _ in
            guard let self, self.activityPanel.isShown, let content = self.activityPanel.contentViewController else { return }
            sizeAgentActivityPopover(self.activityPanel, content: content)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(controlStateChanged), name: .openskyControlStateChanged, object: nil)
        refresh()
        activity.onActivity = { [weak self] data in self?.updateBadge(data) }
        activity.monitor()
        // Policy sampling stays independent of event delivery and tray animation.
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.sampleMode() }
        RunLoop.main.add(timer, forMode: .common); modeTimer = timer
    }
    deinit { modeTimer?.invalidate() }
    private func sampleMode() {
        let t = ProcessInfo.processInfo.systemUptime
        if !activityPanel.isShown && t-lastTick >= (activityDots > 0 || activity.latest.waiting > 0 ? 0.5 : 10) {
            lastTick = t; activity.tick()
        }
        guard !readingMode else { return }; readingMode = true
        let home = runtimeHome, revision = modeRevision
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let mode = InteractionModeDisplay.read(home: home)
            DispatchQueue.main.async {
                guard let self else { return }; self.readingMode = false
                guard revision == self.modeRevision else { return }
                if self.activity.mode != mode { self.activity.mode = mode; self.updateModeAppearance() }
            }
        }
    }
    private func updateBadge(_ data: AgentActivitySnapshot) {
        let active = data.groups.flatMap(\.members).filter { $0.working || (data.sampled-$0.lastSeen < 2500 && !$0.waiting && $0.volume > 0) }.count
        let count = min(2,active)
        let completed = previousCalls.map { data.calls > $0 } ?? false
        previousCalls = data.calls
        let changed = count != activityDots
        activityDots = count
        if changed { updateModeAppearance() }
        let uptime = ProcessInfo.processInfo.systemUptime
        guard (completed || (changed && count > 0)), !SafetyController.shared.isStopped,
              uptime-lastPulse > 1.5, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion,
              let button = item.button else { return }
        lastPulse = uptime
        button.wantsLayer = true
        let pulse = CAKeyframeAnimation(keyPath:"transform.scale")
        pulse.values = [1.0,0.92,1.035,1.0]
        pulse.duration = 0.34
        button.layer?.add(pulse,forKey:"openskyActivity")
    }

    private func updateModeAppearance() {
        let stopped = SafetyController.shared.isStopped, mode = activity.mode
        let summary = mode.summary(paused: stopped)
        if let effective = mode.effective, mode.reason != .unavailable && !stopped && permissionsReady {
            if lastDesktop == false && effective == .desktop { activity.recordHandoff() }
            lastDesktop = effective == .desktop
        } else { lastDesktop = nil }
        item.button?.image = CloudMark.statusImage(mode: mode, stopped: stopped, dots: activityDots)
        let label = "OpenSky · \(summary)" + (!permissionsReady && !stopped ? " · Desktop permissions needed" : "")
        let canSkipWait = !stopped && permissionsReady && mode.reason == .ownerActive
        item.button?.toolTip = canSkipWait ? "\(label)\nClick to give OpenSky the desktop\nRight-click for controls" : label
        item.button?.setAccessibilityLabel(label)
        item.button?.setAccessibilityHelp(canSkipWait
            ? "Click to give OpenSky the desktop. Control-click for controls." : "Open OpenSky controls.")
        status.title = label
    }

    private func configureApplicationMenu() {
        let root = NSMenu()
        let application = NSMenu(title: "OpenSky")
        let aboutItem = application.addItem(withTitle: "About OpenSky", action: #selector(about), keyEquivalent: "")
        aboutItem.target = self
        application.addItem(.separator())
        let quitItem = application.addItem(withTitle: "Quit OpenSky", action: #selector(quit), keyEquivalent: "q")
        quitItem.target = self
        let appItem = root.addItem(withTitle: "OpenSky", action: nil, keyEquivalent: "")
        root.setSubmenu(application, for: appItem)
        let editItem = root.addItem(withTitle: "Edit", action: nil, keyEquivalent: "")
        root.setSubmenu(OpenSkyEditingMenu.make(), for: editItem)
        NSApp.mainMenu = root
    }

    func menuWillOpen(_ menu: NSMenu) { refresh() }
    @objc private func statusItemClicked() {
        let event = NSApp.currentEvent
        if event?.modifierFlags.contains(.option) == true, let button = item.button {
            activityPanel.performClose(nil)
            quickMenu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.minY), in: button)
            return
        }
        // An AX press or an OpenSky-generated event must not claim desktop authority.
        let eventSource = event?.cgEvent
        let localClick = event?.type == .leftMouseUp && event?.modifierFlags.contains(.control) != true
            && eventSource?.getIntegerValueField(.eventSourceUnixProcessID) == 0
            && eventSource?.getIntegerValueField(.eventSourceUserData) != ExternalActivityClock.ownEventMarker
            && event?.window === item.button?.window
        if localClick && !SafetyController.shared.isStopped {
            refresh()
            if permissionsReady && activity.mode.reason == .ownerActive && UserActivityTracker.shared.skipIdleWait() {
                activityPanel.performClose(nil)
                refresh()
                return
            }
        }
        _ = activityControl(action: activityPanel.isShown ? "close" : "show")
    }
    func popoverDidClose(_ notification: Notification) { activity.stop() }
    func activityControl(action: String) -> [String: Any] {
        if action == "show", let button = item.button {
            refresh(); activity.start()
            if let content = activityPanel.contentViewController { sizeAgentActivityPopover(activityPanel, content: content) }
            NSApp.activate(ignoringOtherApps: true)
            activityPanel.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            activityPanel.contentViewController?.view.window?.makeKey()
        } else if action == "close" { activityPanel.performClose(nil); activity.stop() }
        var result: [String: Any] = ["ok": true, "visible": activityPanel.isShown,
            "saved_mode": activity.mode.policy?.rawValue.lowercased() ?? "unavailable",
            "effective_mode": activity.mode.effective?.rawValue.lowercased() ?? "unavailable",
            "mode_summary": activity.mode.summary(paused: SafetyController.shared.isStopped)]
        let counters = activity.latest
        result["activity"] = ["working": counters.working, "waiting": counters.waiting,
            "recent": counters.recent, "calls": counters.calls, "calls_15m": counters.volume,
            "groups": counters.groups.count, "sampled_at": counters.sampled, "badge": activity.paused ? 0 : activityDots,
            "handoffs": activity.handoffs] as [String:Any]
        // Own UI geometry lets clients target this menu without guessing a
        // position on multi-display desktops. No other app content is read.
        func desktopFrame(_ rect: NSRect) -> [CGFloat] {
            [rect.minX, CGDisplayBounds(CGMainDisplayID()).height - rect.maxY, rect.width, rect.height]
        }
        if let button = item.button, let window = button.window {
            result["tray_frame"] = desktopFrame(window.convertToScreen(button.convert(button.bounds, to: nil)))
        }
        if activityPanel.isShown, let window = activityPanel.contentViewController?.view.window {
            result["window_id"] = window.windowNumber
            result["panel_frame"] = desktopFrame(window.frame)
        }
        return result
    }
    private func refresh() {
        modeRevision &+= 1
        let stopped = SafetyController.shared.isStopped
        let ax = AXEngine.shared.isAXTrusted(), screen = CGPreflightScreenCaptureAccess(), post = CGPreflightPostEventAccess()
        permissionsReady = ax && screen && post
        activity.paused = stopped; activity.permissionsReady = permissionsReady
        activity.mode = InteractionModeDisplay.read(home: runtimeHome)
        updateModeAppearance()
        permissions.title = "Accessibility \(ax ? "✓" : "—")   Screen Capture \(screen ? "✓" : "—")   Event Posting \(post ? "✓" : "—")"
        stopItem.isEnabled = !stopped; resumeItem.isEnabled = stopped
    }
    @objc private func controlStateChanged() { DispatchQueue.main.async { self.refresh(); if self.activityPanel.isShown { self.activity.refresh() } } }
    @objc func stopControl() { SafetyController.shared.setStopped(true); CursorOverlayManager.shared.dismissCursor(); refresh() }
    @objc private func resumeControl() { SafetyController.shared.setStopped(false); refresh() }
    @objc private func openInspector() {
        _ = inspectorControl(action: "show", activate: true)
    }
    func inspectorControl(action: String, activate: Bool = false) -> [String: Any] {
        refresh() // Permission consent can change after launch; metadata must be current.
        if action == "show" {
            if inspector?.window?.isVisible != true { inspector = InspectorWindowController() }
            inspector?.present(activate: activate)
        } else if action == "close" { inspector?.close(); inspector = nil }
        var result: [String: Any] = ["ok": true, "visible": inspector?.window?.isVisible ?? false,
            "control_paused": SafetyController.shared.isStopped,
            "tray_image_template": item.button?.image?.isTemplate ?? false,
            "tray_title": item.button?.title ?? "", "tray_accessibility_label": item.button?.accessibilityLabel() ?? "",
            "inspector_busy": inspector?.model.busy ?? false,
            "inspector_element_count": inspector?.model.elements.count ?? 0]
        if let window = inspector?.window, window.isVisible {
            result["window_id"] = window.windowNumber
            let f = window.frame
            let layout = CGRect(x: f.minX, y: CGDisplayBounds(CGMainDisplayID()).height - f.maxY, width: f.width, height: f.height)
            let values = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(window.windowNumber)) as? [[String: Any]]
            let bounds = values?.first?[kCGWindowBounds as String] as? [String: Any]
            let rendered = bounds.flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
            result["window_ready"] = rendered.map { abs($0.minX-layout.minX)<=1 && abs($0.minY-layout.minY)<=1 && abs($0.width-layout.width)<=1 && abs($0.height-layout.height)<=1 } ?? false
        }
        return result
    }
    @objc private func openSetup() {
        let home = ProcessInfo.processInfo.environment["OPENSKY_HOME"] ?? NSHomeDirectory() + "/.local/share/opensky"
        let launcher = URL(fileURLWithPath: home).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("bin/opensky")
        let process = Process(); process.executableURL = launcher; process.arguments = ["onboard"]
        process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        do { try process.run() }
        catch {
            let alert = NSAlert(); alert.messageText = "Setup could not open"
            alert.informativeText = "Run opensky onboard from your installed CLI, or reinstall the OpenSky launcher."
            alert.runModal()
        }
    }
    @objc private func about() {
        NSApplication.shared.orderFrontStandardAboutPanel(options: [
            .applicationName: "OpenSky", .applicationVersion: "Native UI \(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "development") · API 1.3.0",
            .credits: NSAttributedString(string: "Your Mac. Your agents. Your rules.\nOpen source · MIT\nLocal MCP, CLI and JavaScript computer use.")
        ])
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc private func quit() { SafetyController.shared.setStopped(true, persist: false); NSApplication.shared.terminate(nil) }
}
