// Atlas.app: a native macOS shell around the Atlas console.
// It starts the console server (server.mjs) when it opens, shows the UI in a WKWebView, and stops
// the server when it quits. The page talks back through `window.webkit.messageHandlers.atlas`
// so new signals, approvals and replies become a Dock badge and notifications while Atlas is in
// the background. Built by build.sh (`make app`); paths come from Info.plist keys set at build time.
import Cocoa
import WebKit
import UserNotifications
import ServiceManagement

let PORT = 4748
let URL_ROOT = URL(string: "http://127.0.0.1:\(PORT)/")!
let HOME = FileManager.default.homeDirectoryForCurrentUser.path

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKUIDelegate,
                         WKNavigationDelegate, UNUserNotificationCenterDelegate {
  var window: NSWindow!
  var web: WKWebView!
  var server: Process?
  var unread = 0

  // MARK: Launch

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    buildWindow()
    UNUserNotificationCenter.current().delegate = self
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    handleKillSignals()
    startServer()
  }

  // A plain `kill` (SIGTERM/SIGINT) skips applicationWillTerminate and would orphan the server,
  // so treat those signals as a normal quit.
  var signalSources: [DispatchSourceSignal] = []
  func handleKillSignals() {
    for sig in [SIGTERM, SIGINT] {
      signal(sig, SIG_IGN)
      let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      src.setEventHandler { NSApp.terminate(nil) }
      src.resume()
      signalSources.append(src)
    }
  }

  func buildWindow() {
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "atlas")
    // Lets the page know it's inside the app (it hides browser-only hints and posts native events).
    config.userContentController.addUserScript(WKUserScript(
      source: "document.documentElement.classList.add('native')",
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
    web = WKWebView(frame: .zero, configuration: config)
    web.uiDelegate = self
    web.navigationDelegate = self
    web.setValue(false, forKey: "drawsBackground") // no white flash before the page paints

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable],
                      backing: .buffered, defer: false)
    window.title = "Atlas"
    window.titlebarAppearsTransparent = true
    window.appearance = NSAppearance(named: .darkAqua)
    window.backgroundColor = .black
    window.minSize = NSSize(width: 900, height: 600)
    window.contentView = web
    window.center()
    window.setFrameAutosaveName("AtlasMain")
    window.isReleasedWhenClosed = false
    window.makeKeyAndOrderFront(nil)
    web.loadHTMLString(Self.bootHTML("POWERING UP…"), baseURL: nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: Server lifecycle

  /// Reuses a console that's already running (e.g. `make console`); otherwise starts one.
  func startServer() {
    ping { up in
      if up { return self.loadConsole() }
      guard let node = self.nodePath() else {
        return self.fail("Can't find node. Install Node 22, then rebuild with `make app`.")
      }
      let dir = Bundle.main.object(forInfoDictionaryKey: "AtlasConsoleDir") as? String ?? "\(HOME)/lifeos/apps/atlas-console"
      let logDir = "\(HOME)/.local/state/lifeos/logs"
      try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
      let logPath = "\(logDir)/atlas-console.log"
      FileManager.default.createFile(atPath: logPath, contents: nil)
      let log = FileHandle(forWritingAtPath: logPath)

      let p = Process()
      p.executableURL = URL(fileURLWithPath: node)
      p.arguments = ["server.mjs"]
      p.currentDirectoryURL = URL(fileURLWithPath: dir)
      var env = ProcessInfo.processInfo.environment
      // Finder-launched apps get a bare PATH; give Atlas's tools the same one the jobs use.
      env["PATH"] = "\((node as NSString).deletingLastPathComponent):\(HOME)/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
      env["PORT"] = String(PORT)
      p.environment = env
      p.standardOutput = log
      p.standardError = log
      p.terminationHandler = { proc in
        DispatchQueue.main.async {
          if self.server === proc { self.fail("The console server stopped (exit \(proc.terminationStatus)). See \(logPath).") }
        }
      }
      do { try p.run() } catch { return self.fail("Couldn't start the console server: \(error.localizedDescription)") }
      self.server = p
      self.waitForServer(tries: 60)
    }
  }

  func waitForServer(tries: Int) {
    ping { up in
      if up { return self.loadConsole() }
      if tries <= 0 { return self.fail("The console server didn't come up. See ~/.local/state/lifeos/logs/atlas-console.log.") }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.waitForServer(tries: tries - 1) }
    }
  }

  func ping(_ done: @escaping (Bool) -> Void) {
    var req = URLRequest(url: URL_ROOT.appendingPathComponent("api/memory"))
    req.timeoutInterval = 1
    URLSession.shared.dataTask(with: req) { _, resp, _ in
      let ok = (resp as? HTTPURLResponse)?.statusCode == 200
      DispatchQueue.main.async { done(ok) }
    }.resume()
  }

  func loadConsole() { web.load(URLRequest(url: URL_ROOT)) }

  func fail(_ message: String) { web.loadHTMLString(Self.bootHTML(message, error: true), baseURL: nil) }

  /// Node path recorded at build time; if nvm moved it, ask a login shell.
  func nodePath() -> String? {
    if let p = Bundle.main.object(forInfoDictionaryKey: "AtlasNodePath") as? String,
       FileManager.default.isExecutableFile(atPath: p) { return p }
    let sh = Process(), out = Pipe()
    sh.executableURL = URL(fileURLWithPath: "/bin/zsh")
    sh.arguments = ["-lic", "command -v node"]
    sh.standardOutput = out
    sh.standardError = FileHandle.nullDevice
    try? sh.run(); sh.waitUntilExit()
    let path = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
      .split(separator: "\n").last.map(String.init)?.trimmingCharacters(in: .whitespaces)
    return path.flatMap { FileManager.default.isExecutableFile(atPath: $0) ? $0 : nil }
  }

  func applicationWillTerminate(_ note: Notification) {
    guard let p = server, p.isRunning else { return }
    server = nil
    p.terminate()
    p.waitUntilExit()
  }

  // Closing the window keeps Atlas running in the Dock, like Mail; clicking the icon brings it back.
  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil); return true
  }
  func applicationDidBecomeActive(_ note: Notification) { setUnread(0) }

  // MARK: Page -> native

  func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let msg = message.body as? [String: Any], let type = msg["type"] as? String else { return }
    let title = msg["title"] as? String ?? "Atlas"
    let body = msg["body"] as? String ?? ""
    // Only interrupt when the user is somewhere else; in the foreground the screen already shows it.
    guard !NSApp.isActive else { return }
    setUnread(unread + 1)
    notify(title: title, body: body, urgent: type == "permission")
    if type == "permission" { NSApp.requestUserAttention(.criticalRequest) }
  }

  func setUnread(_ n: Int) {
    unread = n
    NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil
  }

  func notify(title: String, body: String, urgent: Bool) {
    let c = UNMutableNotificationContent()
    c.title = title
    c.body = body
    c.sound = urgent ? .default : nil
    UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
  }

  func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                              withCompletionHandler done: @escaping () -> Void) {
    NSApp.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
    done()
  }

  // Links with target=_blank open in the default browser, not inside Atlas.
  func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for action: WKNavigationAction,
               windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // MARK: Menus

  func buildMenu() {
    let main = NSMenu()
    func item(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      return i
    }
    func submenu(_ title: String, _ items: [NSMenuItem]) {
      let m = NSMenu(title: title); items.forEach(m.addItem)
      let holder = NSMenuItem(); holder.submenu = m; main.addItem(holder)
    }
    let login = item("Open at Login", #selector(toggleLogin(_:)), "")
    login.state = SMAppService.mainApp.status == .enabled ? .on : .off
    submenu("Atlas", [
      item("About Atlas", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), .separator(), login, .separator(),
      item("Hide Atlas", #selector(NSApplication.hide(_:)), "h"),
      item("Quit Atlas", #selector(NSApplication.terminate(_:)), "q"),
    ])
    submenu("Edit", [ // WKWebView needs these for copy/paste to work
      item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    let tabs = ["Comms", "Focus", "Board", "Notes", "Feed", "Sys", "Mem", "Agents"].enumerated().map { i, name -> NSMenuItem in
      let t = item(name, #selector(showTab(_:)), String(i + 1)); t.tag = i; return t
    }
    let themes = ["Phosphor", "Synthwave", "Dracula"].map { name -> NSMenuItem in
      let t = item("\(name) Theme", #selector(setTheme(_:)), ""); t.representedObject = name.lowercased(); return t
    }
    submenu("View", tabs + [.separator()] + themes + [
      item("Next Theme", #selector(nextTheme), "t", [.command, .shift]), .separator(),
      item("New Thread", #selector(newThread), "n"),
      item("Reload", #selector(reload), "r")])
    submenu("Window", [
      item("Minimize", #selector(NSWindow.miniaturize(_:)), "m"),
      item("Close", #selector(NSWindow.performClose(_:)), "w")])
    NSApp.mainMenu = main
  }

  @objc func showTab(_ sender: NSMenuItem) {
    web.evaluateJavaScript("showTab(TABS[\(sender.tag)])")
  }
  @objc func setTheme(_ sender: NSMenuItem) { web.evaluateJavaScript("theme.set('\(sender.representedObject as? String ?? "phosphor")')") }
  @objc func nextTheme() { web.evaluateJavaScript("theme.next()") }
  @objc func newThread() { web.evaluateJavaScript("sendText('/new')") }
  @objc func reload() { server?.isRunning == true || server == nil ? loadConsole() : startServer() }
  @objc func toggleLogin(_ sender: NSMenuItem) {
    do {
      if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister(); sender.state = .off }
      else { try SMAppService.mainApp.register(); sender.state = .on }
    } catch {
      let a = NSAlert(); a.messageText = "Couldn't change Open at Login"; a.informativeText = error.localizedDescription; a.runModal()
    }
  }

  // MARK: Boot screen shown before the console is up (and for errors)

  static func bootHTML(_ text: String, error: Bool = false) -> String {
    let color = error ? "#ffc94d" : "#3dff8f"
    let safe = text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
    return """
    <html><body style="margin:0;height:100vh;background:#010805;color:\(color);display:flex;align-items:center;
    justify-content:center;font:16px ui-monospace,Menlo,monospace;text-shadow:0 0 8px \(color)">
    <div style="max-width:620px;text-align:center"><div style="font-size:44px;letter-spacing:8px;margin-bottom:14px">ATLAS</div>
    <div>\(safe)</div></div></body></html>
    """
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
