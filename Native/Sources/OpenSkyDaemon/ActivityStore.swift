import Foundation
import CoreServices

struct AgentActivityRecord: Decodable {
    struct Pending: Decodable { let id: String; let method: String; let started_at: Double }
    struct Bucket: Decodable { let minute: Double; let calls: Double }
    struct Completion: Decodable { let method: String; let outcome: String; let at: Double }
    let schema: Int; let id: String; let pid: Int32; let name: String; let `interface`: String
    let updated_at: Double; let day: String; let calls: Double; let failed: Double; let deferred: Double; let duration_ms: Double
    let pending: [Pending]; let buckets: [Bucket]
    let last: Completion?
    let background, desktop, yielded, recovered: Double?
    func valid(at now: Double) -> Bool {
        schema == 1 && pid > 0 && updated_at.isFinite && updated_at <= now + 1000 && updated_at >= now - 172800000
            && [calls,failed,deferred,duration_ms,background ?? 0,desktop ?? 0,yielded ?? 0,recovered ?? 0]
                .allSatisfy { $0.isFinite && $0 >= 0 && $0 <= 9e15 }
            && buckets.allSatisfy { $0.minute.isFinite && $0.calls >= 0 && $0.calls <= 9e15 }
    }
}

struct AgentActivityClient: Identifiable {
    let id: String; let name: String; let transport: String; let working: Bool; let pending: Int; let method: String; let lastSeen: Double
    let waiting: Bool; let outcome: String; let volume: Double; let recent: Bool
    var symbol: String { transport == "CLI" || name == "Claude Code" ? "terminal" :
        transport == "SDK" ? "chevron.left.forwardslash.chevron.right" : "point.3.connected.trianglepath.dotted" }
    var operation: String {
        if waiting { return method == "wait.desktop" ? "Waiting for Desktop" : "Waiting for Alongside" }
        let action = method.split(separator: ".").last.map(String.init) ?? ""
        let labels: (String,String)
        switch action {
        case "snapshot", "frames": labels = ("Inspecting Chrome","Inspected Chrome")
        case "tabs_list": labels = ("Checking tabs","Checked tabs")
        case "get_app_state", "observe": labels = ("Inspecting a window","Inspected a window")
        case "list_apps": labels = ("Checking apps","Checked apps")
        case "fill", "set_value", "type_text", "paste": labels = ("Entering text","Entered text")
        case "upload": labels = ("Uploading a file","Uploaded a file")
        case "screenshot", "screenshot_screen": labels = ("Capturing a view","Captured a view")
        case "tab_handoff": labels = ("Handing off a tab","Handed off a tab")
        case "tab_open", "tab_claim", "tab_close", "tab_release", "tab_navigate": labels = ("Managing a tab","Managed a tab")
        case "batch": labels = ("Running browser steps","Ran browser steps")
        case "": return "Recent activity"
        default: labels = method.hasPrefix("browser.") ? ("Using Chrome","Used Chrome") : ("Using an app","Used an app")
        }
        if working { return labels.0 }
        switch outcome {
        case "failed": return labels.0 + " · failed"
        case "deferred": return labels.0 + " · deferred"
        case "yielded": return "Returned desktop control"
        default: return labels.1
        }
    }
}

struct ActivityGroup: Identifiable {
    let id: String; let members: [AgentActivityClient]
    var first: AgentActivityClient { members[0] }
    var volume: Double { members.reduce(0) { $0 + $1.volume } }
    var inFlight: Int { members.filter(\.working).count }
}

struct AgentActivitySnapshot {
    var working = 0, recent = 0, waiting = 0
    var calls = 0.0, failed = 0.0, deferred = 0.0, duration = 0.0
    var background = 0.0, desktop = 0.0, recovered = 0.0, yielded = 0.0
    var clients: [AgentActivityClient] = []
    var groups: [ActivityGroup] = []
    var buckets = Array(repeating: 0.0, count: 15)
    var sampled = 0.0
    var averageMS: Double { calls > 0 ? duration / calls : 0 }
    var successful: Double { max(0,calls - failed - deferred) }
    var volume: Double { buckets.reduce(0,+) }
    static let names = Set(["Claude Code", "Claude", "Codex", "Antigravity", "Cursor", "Terminal", "JavaScript", "MCP client"])
    static let actions = Set(["native.list_apps", "native.get_app_state", "native.click", "native.drag", "native.scroll", "native.set_value", "native.type_text", "native.press_key", "native.paste", "native.perform_secondary_action", "native.select_text", "native.manage_window", "native.run_applescript", "native.screenshot_screen", "native.cursor_move", "native.cursor_wiggle", "native.cursor_highlight", "native.cursor_dismiss", "native.cursor_demo", "browser.tabs_list", "browser.tab_open", "browser.tab_claim", "browser.tab_navigate", "browser.tab_close", "browser.tab_release", "browser.snapshot", "browser.frames", "browser.click", "browser.fill", "browser.upload", "browser.press_key", "browser.select_option", "browser.screenshot", "browser.batch", "browser.tab_handoff", "cua.observe", "cua.click"])
    static func day(at ms: Double) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: ms / 1000))
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
    static func read(home: URL, now: Double = Date().timeIntervalSince1970 * 1000,
                     isAlive: (Int32) -> Bool = ActivityIndex.alive) -> Self {
        let index = ActivityIndex(home: home)
        index.reload(at: now)
        return index.snapshot(at: now, isAlive: isAlive)
    }
    static func aggregate(_ records: [AgentActivityRecord], now: Double, isAlive: (Int32) -> Bool) -> Self {
        let index = ActivityIndex(home: URL(fileURLWithPath: "/"))
        index.reset(at: now)
        for record in records { index.replace(record, id: record.id, at: now) }
        return index.snapshot(at: now, isAlive: isAlive)
    }
    mutating func add(_ r: AgentActivityRecord, sign: Double) {
        calls += sign*r.calls; failed += sign*r.failed; deferred += sign*r.deferred; duration += sign*r.duration_ms
        background += sign*(r.background ?? 0); desktop += sign*(r.desktop ?? 0)
        recovered += sign*(r.recovered ?? 0); yielded += sign*(r.yielded ?? 0)
    }
}

/// Single serial queue. Keep daily totals incremental and only revisit the rolling
/// fifteen-minute window for liveness and graph expiry. Old v1 writers still work.
final class ActivityIndex {
    let directory: URL
    private var totals = AgentActivitySnapshot()
    private var records = [String: AgentActivityRecord]()
    private var hot = Set<String>()
    private var day = ""
    init(home: URL) { directory = home.appendingPathComponent("agent-activity").standardizedFileURL }
    static func alive(_ pid: Int32) -> Bool { kill(pid,0) == 0 || errno == EPERM }
    func reset(at now: Double) {
        day = AgentActivitySnapshot.day(at: now)
        records.removeAll(keepingCapacity:true); hot.removeAll(keepingCapacity:true); totals = AgentActivitySnapshot()
    }
    func reload(at now: Double) {
        reset(at: now)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        for name in names { update(name, at: now) }
    }
    func update(_ name: String, at now: Double) {
        guard name.utf8.count == 41, name.hasSuffix(".json") else { return }
        let id = String(name.dropLast(5))
        guard UUID(uuidString:id) != nil else { return }
        let file = directory.appendingPathComponent(name)
        let descriptor = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        var record: AgentActivityRecord?
        if descriptor >= 0 {
            let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc:true)
            defer { try? handle.close() }
            var info = stat()
            if fstat(descriptor, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
               info.st_size <= 65536, let data = try? handle.read(upToCount:65537), data.count <= 65536,
               let r = try? JSONDecoder().decode(AgentActivityRecord.self, from:data), r.id == id { record = r }
        }
        replace(record, id:id, at:now)
    }
    func replace(_ record: AgentActivityRecord?, id: String, at now: Double) {
        if let old = records.removeValue(forKey:id), old.day == day { totals.add(old,sign:-1) }
        hot.remove(id)
        guard let r = record, r.valid(at:now) else { return }
        if r.day == day { totals.add(r,sign:1) }
        if r.updated_at >= now - 900000 { hot.insert(id) }
        if r.day == day || hot.contains(id) { records[id] = r }
    }
    func snapshot(at now: Double, isAlive: (Int32)->Bool = ActivityIndex.alive) -> AgentActivitySnapshot {
        if day != AgentActivitySnapshot.day(at:now) { reload(at:now) }
        var result = totals
        result.sampled = now
        let minute = floor(now / 60000) * 60000
        var sessions = [AgentActivityClient]()
        for id in hot {
            guard let r = records[id] else { continue }
            if r.updated_at < minute - 840000 { hot.remove(id); continue }
            var volume = 0.0
            for bin in r.buckets {
                let offset = (minute-bin.minute)/60000
                if offset >= 0 && offset < 15 && offset.rounded() == offset {
                    result.buckets[14-Int(offset)] += bin.calls; volume += bin.calls
                }
            }
            let live = now - r.updated_at <= 90000 && isAlive(r.pid)
            let pending = live ? r.pending.filter { $0.started_at <= now && $0.started_at >= now-90000 } : []
            let actions = pending.filter { AgentActivitySnapshot.actions.contains($0.method) }
            let wait = pending.first { ["wait.desktop","wait.alongside"].contains($0.method) }
            let working = !actions.isEmpty, waiting = !working && wait != nil
            let recent = live && !working && !waiting && now-r.updated_at <= 60000
            guard working || waiting || recent || volume > 0 else { continue }
            let last = r.last.flatMap { item in
                AgentActivitySnapshot.actions.contains(item.method) && ["success","deferred","yielded","failed"].contains(item.outcome)
                    && item.at <= now+1000 && item.at >= minute-840000 ? item : nil
            }
            let client = AgentActivityClient(id:id,name:AgentActivitySnapshot.names.contains(r.name) ? r.name : "MCP client",
                transport:["MCP","CLI","SDK"].contains(r.interface) ? r.interface : "SDK",working:working,pending:actions.count,
                method:actions.first?.method ?? wait?.method ?? last?.method ?? "",
                lastSeen:working || waiting ? r.updated_at : last?.at ?? r.updated_at,
                waiting:waiting,outcome:last?.outcome ?? "",volume:volume,recent:recent)
            if working { result.working += 1 } else if waiting { result.waiting += 1 } else if recent { result.recent += 1 }
            sessions.append(client)
        }
        sessions.sort { a,b in
            if a.working != b.working { return a.working }
            if a.waiting != b.waiting { return a.waiting }
            return a.lastSeen == b.lastSeen ? a.id < b.id : a.lastSeen > b.lastSeen
        }
        result.clients = sessions.filter { $0.working || $0.waiting || $0.recent }
        var grouped = [String:[AgentActivityClient]](), order = [String]()
        for c in sessions {
            let key = c.name + "/" + c.transport
            if grouped[key] == nil { order.append(key) }
            grouped[key,default:[]].append(c)
        }
        result.groups = order.map { ActivityGroup(id:$0,members:grouped[$0]!) }
        return result
    }
}

/// FSEvents delivers changed filenames, including replacements from atomic rename.
/// Start observing before the initial scan. Rebuild after dropped events or wake.
final class ActivityFeed {
    private let index: ActivityIndex
    private let queue = DispatchQueue(label:"dev.opensky.activity",qos:.utility)
    private var stream: FSEventStreamRef?
    private var ready = false
    private var lastScan = 0.0
    private var changed = Set<String>()
    private var scheduled = false
    private var lastDay = ""
    private let publish: (AgentActivitySnapshot)->Void
    init(home: URL, publish: @escaping (AgentActivitySnapshot)->Void) {
        index = ActivityIndex(home:home); self.publish = publish
    }
    deinit { if let stream { FSEventStreamStop(stream); FSEventStreamInvalidate(stream); FSEventStreamRelease(stream) } }
    func start() { queue.async { [weak self] in self?.startStream() } }
    func tick() { queue.async { [weak self] in self?.flush() } }
    private final class Reference {
        weak var feed: ActivityFeed?
        init(_ feed: ActivityFeed) { self.feed = feed }
    }
    private func startStream() {
        guard stream == nil else { return }
        let directory = index.directory
        try? FileManager.default.createDirectory(at:directory, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        let ref = Reference(self)
        var context = FSEventStreamContext(version:0,info:Unmanaged.passUnretained(ref).toOpaque(),
            retain:{ p in _ = Unmanaged<Reference>.fromOpaque(p!).retain(); return p },
            release:{ p in Unmanaged<Reference>.fromOpaque(p!).release() },copyDescription:nil)
        let flags = kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagUseCFTypes |
            kFSEventStreamCreateFlagNoDefer | kFSEventStreamCreateFlagWatchRoot
        let source = withExtendedLifetime(ref) {
            FSEventStreamCreate(nil,{ _,info,count,raw,flags,_ in
                guard let info,let feed = Unmanaged<Reference>.fromOpaque(info).takeUnretainedValue().feed,
                      let paths = unsafeBitCast(raw,to:NSArray.self) as? [String] else { return }
                feed.accept(paths,flags:UnsafeBufferPointer(start:flags,count:count))
            }, &context, [directory.path] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow),0.025,UInt32(flags))
        }
        if let source {
            FSEventStreamSetDispatchQueue(source,queue)
            if FSEventStreamStart(source) { stream = source }
            else { FSEventStreamInvalidate(source); FSEventStreamRelease(source) }
        }
        flush()
    }
    private func accept(_ paths: [String],flags: UnsafeBufferPointer<FSEventStreamEventFlags>) {
        let lost = UInt32(kFSEventStreamEventFlagMustScanSubDirs | kFSEventStreamEventFlagRootChanged |
            kFSEventStreamEventFlagUserDropped | kFSEventStreamEventFlagKernelDropped)
        for (path,flag) in zip(paths,flags) {
            if flag & lost != 0 { ready = false }
            if flag & UInt32(kFSEventStreamEventFlagRootChanged) != 0 {
                if let stream { FSEventStreamStop(stream); FSEventStreamInvalidate(stream); FSEventStreamRelease(stream) }
                stream = nil; start(); return
            }
            if path.hasSuffix(".json") { changed.insert((path as NSString).lastPathComponent) }
        }
        guard (!ready || !changed.isEmpty) && !scheduled else { return }
        scheduled = true
        queue.asyncAfter(deadline:.now()+0.016) { [weak self] in self?.scheduled = false; self?.flush() }
    }
    private func flush() {
        let now = Date().timeIntervalSince1970*1000
        let day = AgentActivitySnapshot.day(at:now)
        if !ready || lastDay != day || now < lastScan || now - lastScan >= (stream == nil ? 2000 : 300000) {
            index.reload(at:now); lastScan = now; ready = true; lastDay = day
        } else {
            for name in changed { index.update(name,at:now) }
        }
        changed.removeAll(keepingCapacity:true)
        let snapshot = index.snapshot(at:Date().timeIntervalSince1970*1000)
        DispatchQueue.main.async { [weak self] in self?.publish(snapshot) }
    }
}
