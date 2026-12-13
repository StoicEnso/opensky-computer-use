import AppKit
import SwiftUI

/// NSHostingController starts with a zero view/preferred size outside a window.
/// Fit the actual content before presentation and after its client rows change.
func sizeAgentActivityPopover(_ popover: NSPopover, content: NSViewController) {
    content.view.layoutSubtreeIfNeeded()
    let fitting = (content as? NSHostingController<AgentActivityView>)?.sizeThatFits(in: NSSize(width: 380, height: 1000)) ?? content.view.fittingSize
    let size = NSSize(width: 380, height: ceil(fitting.height))
    content.preferredContentSize = size
    content.view.setFrameSize(size)
    popover.contentSize = size
}

final class AgentActivityModel: ObservableObject {
    @Published var snapshot = AgentActivitySnapshot()
    @Published var paused = false
    @Published var permissionsReady = false
    @Published var mode = InteractionModeDisplay.unavailable
    @Published var expanded: String?
    @Published var details = false
    @Published var metric: String?
    private(set) var latest = AgentActivitySnapshot()
    @Published private(set) var handoffs = 0
    private var handoffDay = ""
    private var timer: Timer?
    private var feed: ActivityFeed?
    private let home: URL
    var onActivity: ((AgentActivitySnapshot)->Void)?
    init(home: URL = URL(fileURLWithPath: ProcessInfo.processInfo.environment["OPENSKY_HOME"] ?? NSHomeDirectory() + "/.local/share/opensky")) { self.home = home }

    // The cloud and the popover share a single event stream. It observes only
    // local counters. Do not poll AX or permissions on activity events.
    private func readHandoffs() {
        let day = AgentActivitySnapshot.day(at:Date().timeIntervalSince1970*1000)
        guard day != handoffDay else { return }
        handoffDay = day; handoffs = 0
        let file = home.appendingPathComponent("desktop-handoffs.json")
        if let size = try? file.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey]),
           size.isRegularFile == true, size.isSymbolicLink != true, (size.fileSize ?? 4097) <= 4096,
           let raw = try? Data(contentsOf:file), let value = try? JSONDecoder().decode([String:Int].self,from:raw),
           let count = value[day], (0...1000000).contains(count) { handoffs = count }
    }
    func recordHandoff() {
        guard ProcessInfo.processInfo.environment["OPENSKY_ACTIVITY"] != "0" else { return }
        readHandoffs(); handoffs += 1
        let file = home.appendingPathComponent("desktop-handoffs.json")
        if let data = try? JSONEncoder().encode([handoffDay:handoffs]) {
            try? data.write(to:file,options:.atomic)
            try? FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
        }
    }
    func monitor() {
        guard feed == nil else { return }
        readHandoffs()
        let source = ActivityFeed(home:home) { [weak self] data in
            guard let self else { return }
            self.latest = data
            if self.timer != nil { self.snapshot = data }
            self.readHandoffs()
            self.onActivity?(data)
        }
        feed = source
        source.start()
    }
    func start() {
        guard timer == nil else { return }
        monitor(); snapshot = latest; refresh()
        let clock = Timer(timeInterval:1,repeats:true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(clock,forMode:.common); timer = clock
    }
    func stop() { timer?.invalidate(); timer = nil; expanded = nil; details = false; metric = nil }
    func tick() { feed?.tick() }
    func refresh() {
        paused = SafetyController.shared.isStopped
        permissionsReady = AXEngine.shared.isAXTrusted() && CGPreflightScreenCaptureAccess() && CGPreflightPostEventAccess()
        tick()
    }
    deinit { timer?.invalidate() }
}

struct AgentActivityView: View {
    @ObservedObject var model: AgentActivityModel
    var inspector: () -> Void = {}; var setup: () -> Void = {}; var pause: () -> Void = {}; var about: () -> Void = {}; var quit: () -> Void = {}
    @Environment(\.colorScheme) private var scheme
    private var data: AgentActivitySnapshot { model.snapshot }
    private var tint: Color { model.paused ? .orange : (scheme == .dark ? Color(red:0.36,green:0.89,blue:0.74) : Color(red:0.0,green:0.42,blue:0.34)) }
    private var sky: Color { model.paused ? .orange : (scheme == .dark ? .cyan : .blue) }
    private var modeDetail: String { model.mode.detail(paused:model.paused,permissionsReady:model.permissionsReady) }
    private func age(_ c: AgentActivityClient) -> String {
        let secs = Int(max(0,data.sampled - c.lastSeen)/1000)
        return secs < 3 ? "Just now" : secs < 60 ? "\(secs)s ago" : "\(secs/60)m ago"
    }
    private var headline: String {
        if model.paused { return "Control paused" }
        if data.sampled == 0 { return "Reading activity…" }
        if data.working > 1 { return "\(data.working) sessions working" }
        guard let c = data.groups.first?.first else { return "Ready when you are" }
        if c.working { return "\(c.name) is working" }
        if c.waiting { return c.operation }
        return data.sampled-c.lastSeen < 3000 ? "\(c.name) just used OpenSky" : "\(c.name) active \(age(c))"
    }
    private var summary: String {
        if model.paused || model.mode.reason == .unavailable || model.mode.reason == .invalid || !model.permissionsReady { return modeDetail }
        let n = data.clients.reduce(0) { $0+$1.pending }
        let running = n == 0 ? "No calls in progress" : n == 1 ? "1 call in progress" : "\(n) calls in progress"
        let sessions = data.clients.count
        if data.waiting > 0 { return "\(running)  ·  \(data.waiting) waiting" }
        if sessions == 0 { return modeDetail }
        return "\(running)  ·  \(sessions) \(sessions == 1 ? "session" : "sessions") in the last minute"
    }
    var body: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack(spacing:9) {
                Image(nsImage:CloudMark.statusImage(mode:model.mode,stopped:model.paused)).resizable().scaledToFit().frame(width:29,height:26).foregroundStyle(sky)
                Text("OpenSky").font(.system(size:16,weight:.semibold))
                Spacer()
                HStack(spacing:6) {
                    Circle().fill(sky).frame(width:6,height:6)
                    Text(model.mode.title(paused:model.paused,permissionsReady:model.permissionsReady)).font(.system(size:12,weight:.medium))
                }.foregroundStyle(sky).help(modeDetail).accessibilityElement(children:.combine)
                    .accessibilityHint(modeDetail).accessibilityIdentifier("dev.opensky.activity.mode")
            }.padding(.bottom,21)
            Text(headline).font(.system(size:23,weight:.semibold)).tracking(-0.45).lineLimit(1).minimumScaleFactor(0.82)
                .accessibilityIdentifier("dev.opensky.activity.headline")
            Text(summary).font(.system(size:12)).foregroundStyle(.secondary).lineLimit(2).fixedSize(horizontal:false,vertical:true).padding(.top,5).padding(.bottom,20)
            chart
            if data.groups.isEmpty {
                Label("Recent calls will appear here",systemImage:"clock").foregroundStyle(.secondary)
                    .font(.system(size:12)).frame(height:55)
            } else {
                ScrollView {
                    LazyVStack(spacing:0) {
                        ForEach(data.groups) { group in
                            groupRow(group)
                            if group.id == model.expanded {
                                ForEach(group.members) { session in sessionRow(session) }
                            }
                        }
                    }
                }.frame(height: sessionHeight)
            }
            Divider().padding(.top,10).padding(.bottom,11)
            Button {
                model.details.toggle(); model.metric = nil
            } label: {
                HStack {
                    Text("Today").font(.system(size:12,weight:.semibold))
                    Spacer()
                    Text("\(count(data.calls)) calls  ·  \(count(data.failed)) unsuccessful").foregroundStyle(.secondary)
                    Image(systemName:model.details ? "chevron.down" : "chevron.right").font(.system(size:10,weight:.semibold)).foregroundStyle(.secondary)
                }.font(.system(size:11.5)).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityIdentifier("dev.opensky.activity.today")
            if model.details { metrics.padding(.top,10) }
            Divider().padding(.vertical,12)
            controls
        }.padding(20).frame(width:380).fixedSize(horizontal:false,vertical:true).background(.regularMaterial)
    }
    private var sessionHeight: CGFloat {
        let extra = CGFloat(data.groups.first { $0.id == model.expanded }?.members.count ?? 0)*36
        let limit: CGFloat = model.details ? 168 : 224
        let height = CGFloat(data.groups.count)*56 + extra
        if extra > 0 && height > limit && extra <= 108 { return min(limit + 24,extra + (model.details ? 112 : 168)) }
        return min(limit,height)
    }
    private var chart: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                Text("Last 15 minutes").font(.system(size:13,weight:.semibold))
                Spacer()
                Text("\(count(data.volume)) calls").font(.system(size:12,weight:.semibold)).monospacedDigit().foregroundStyle(tint)
            }
            HStack(alignment:.bottom,spacing:5) {
                ForEach(data.buckets.indices,id:\.self) { i in
                    let calls = data.buckets[i], ratio = calls / max(1,data.buckets.max() ?? 1)
                    RoundedRectangle(cornerRadius:3).fill(calls == 0 ? Color.primary.opacity(0.09) : tint.opacity(i == 14 ? 1 : 0.33+0.38*ratio))
                        .frame(height:max(3,46*ratio)).frame(maxWidth:.infinity)
                        .help("\(i == 14 ? "This minute" : "\(14-i)m ago") · \(count(calls)) calls")
                }
            }.frame(height:46,alignment:.bottom).padding(.top,13)
            HStack {Text("15m ago");Spacer();Text("Now")}.font(.system(size:10,weight:.medium)).foregroundStyle(.secondary).padding(.top,6)
        }.padding(.bottom,11).accessibilityElement(children:.ignore).accessibilityLabel("Calls over the last fifteen minutes: \(count(data.volume))")
    }
    private func groupRow(_ g:ActivityGroup) -> some View {
        let c = g.first
        let highlight = !model.paused && (c.working || (!c.waiting && data.sampled-c.lastSeen < 3000))
        let label = c.working ? (g.inFlight > 1 ? "\(g.inFlight) working" : "Working") : c.waiting ? "Waiting" : age(c)
        return Button {
            model.expanded = model.expanded == g.id ? nil : g.id
        } label: {
            HStack(spacing:11) {
                Image(systemName:c.symbol).font(.system(size:16,weight:.medium)).foregroundStyle(highlight ? tint : .primary)
                    .frame(width:33,height:33).background((highlight ? tint : Color.primary).opacity(0.09),in:RoundedRectangle(cornerRadius:9))
                VStack(alignment:.leading,spacing:3) {
                    HStack(spacing:6) {
                        Text(c.name).font(.system(size:13,weight:.semibold))
                        Text(c.transport).font(.system(size:10,weight:.medium)).foregroundStyle(.secondary)
                    }
                    Text("\(c.operation)  ·  \(count(g.volume)) \(g.volume == 1 ? "call" : "calls")").font(.system(size:11.5)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.87)
                }
                Spacer(minLength:3)
                Text(label).font(.system(size:11.5,weight:.medium)).foregroundStyle(c.waiting ? .orange : highlight ? tint : .secondary)
                Image(systemName:model.expanded == g.id ? "chevron.down" : "chevron.right").font(.system(size:9,weight:.semibold)).foregroundStyle(.tertiary)
            }.frame(height:56).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityHint("Show individual sessions")
    }
    private func sessionRow(_ c:AgentActivityClient) -> some View {
        HStack(spacing:6) {
            Text("#"+String(c.id.prefix(6))).monospaced().foregroundStyle(.secondary)
            Text(c.operation).lineLimit(1).minimumScaleFactor(0.85)
            Spacer(minLength:2)
            Text(c.working ? "\(c.pending) running" : c.waiting ? "Waiting" : age(c)).foregroundStyle(.secondary)
        }.font(.system(size:11)).frame(height:36).padding(.leading,8).accessibilityElement(children:.combine)
    }
    private var handoffsLabel: String { model.handoffs.formatted() }
    private var metrics: some View {
        let stats:[(String,String,String)] = [
            ("Successful",count(data.successful),"Completed calls excluding failures and deferrals. A delivered action can still need verification."),
            ("Background",count(data.background),"Successful browser, observation and explicit background calls. Page handlers can still affect the Mac."),
            ("Desktop",count(data.desktop),"Successful requests using the shared desktop route. Hybrid calls with an unknown route are excluded."),
            ("Handoffs",handoffsLabel,"Observed switches from Alongside to available Desktop control today, including idle and tray handoffs."),
            ("Failed",count(data.failed),"Unsuccessful tool calls, including transport errors. Check the result before retrying."),
            ("Deferred",count(data.deferred),"Calls held by pause, cooperation or a missing target. Some yielded calls may have started."),
            ("Yielded",count(data.yielded),"Desktop calls interrupted by a change in availability. Included in deferred calls."),
            ("Recovered",count(data.recovered),"Same session and action type succeeded within a minute after a failure or deferral."),
            ("Average",count(data.averageMS)+" ms","Mean recorded duration of completed calls today, including failures and deferrals.")]
        return VStack(alignment:.leading,spacing:5) {
            LazyVGrid(columns:[GridItem(.flexible()),GridItem(.flexible())],spacing:3) {
                ForEach(stats.indices,id:\.self) { i in
                    let item = stats[i]
                    Button { model.metric = model.metric == item.0 ? nil : item.0 } label: {
                        HStack { Text(item.0);Spacer();Text(item.1).monospacedDigit() }
                            .font(.system(size:11.5)).padding(.horizontal,7).frame(height:22)
                            .background(Color.primary.opacity(model.metric == item.0 ? 0.11 : 0.04),in:RoundedRectangle(cornerRadius:5))
                    }.buttonStyle(.plain).help(item.2)
                }
            }
            if let item = stats.first(where:{ $0.0 == model.metric }) {
                Text(item.2).font(.system(size:10.5)).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
        }
    }
    private var controls: some View {
        VStack(spacing:12) {
            HStack(spacing:8) {
                Button(action:inspector) { Label("Inspector",systemImage:"viewfinder").frame(maxWidth:.infinity) }
                Button(action:pause) { Label(model.paused ? "Resume" : "Pause",systemImage:model.paused ? "play.fill" : "pause.fill").frame(maxWidth:.infinity) }
                    .accessibilityIdentifier("dev.opensky.activity.pause")
                Menu { Button("Setup & Connections…",action:setup);Button("About OpenSky",action:about);Divider();Button("Quit OpenSky",action:quit) }
                    label:{ Image(systemName:"ellipsis").frame(width:18) }
                    .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("OpenSky options")
            }.controlSize(.regular)
            HStack(spacing:5) {
                Image(systemName:model.permissionsReady ? "checkmark.shield" : "exclamationmark.shield")
                Text(model.permissionsReady ? "Mac permissions ready" : "Mac permissions needed")
                Spacer()
                Text("Local counters only")
            }.font(.system(size:10.5)).foregroundStyle(.secondary)
        }
    }
    private func count(_ value:Double) -> String { Int(min(Double(Int.max/2),max(0,value))).formatted() }
}
