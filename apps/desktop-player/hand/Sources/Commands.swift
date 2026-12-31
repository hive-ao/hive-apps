/**
 * 코어가 보낸 명령 하나를 하고 답을 돌려준다.
 * 받는 꼴: {"id", "cmd", ...}. 답: {"id", "ok", "result"} 또는 {"id", "ok": false, "error"}.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit
import ApplicationServices
import ScreenCaptureKit

struct Failure: Error {
  let message: String
  init(_ message: String) { self.message = message }
}

final class Commands {
  private let link: Link
  private var escMonitor: Any?
  private var escTimer: DispatchWorkItem?
  private let halt = Halt()
  private let watch = Watch()
  private var watching = false
  /** 동작은 메인 밖에서 한다 — 그래야 긴 입력 중에도 Esc 가 들린다. */
  private let actions = DispatchQueue(label: "hand.actions")
  private var refs: [Int: AXUIElement] = [:]
  private var serial = 0

  init(link: Link) {
    self.link = link
    watch.onEscape = { [weak self] in
      guard let self, self.watching else { return }
      self.halt.isSet = true
      self.link.send(["event": "esc"])
    }
    watch.start()
  }

  func handle(_ request: [String: Any]) {
    let id = request["id"] ?? NSNull()
    let reply: (Result<[String: Any], Failure>) -> Void = { [link] outcome in
      switch outcome {
      case .success(let result): link.send(["id": id, "ok": true, "result": result])
      case .failure(let failure): link.send(["id": id, "ok": false, "error": failure.message])
      }
    }
    watch.start()
    let command = request["cmd"] as? String ?? ""
    switch command {
    // 멈춤과 듣기는 도는 동작 뒤에 줄 서지 않는다.
    case "watch":
      watching = request["on"] as? Bool ?? false
      halt.isSet = false
      reply(.success(["listening": AXIsProcessTrusted()]))
    case "halt":
      halt.isSet = true
      reply(.success([:]))
    case "idle": reply(.success(["seconds": watch.idleSeconds]))
    case "status": reply(.success(status()))
    case "esc": run(reply) { try self.listenEsc(request, reply) }
    case "shot": shot(request, reply)
    default:
      actions.async { [self] in
        run(reply) {
          switch command {
          case "request": reply(.success(try requestPermission(request)))
          case "front": reply(.success(front()))
          case "names": reply(.success(try names(request)))
          case "press": reply(.success(try press(request)))
          case "secure_field": reply(.success(try secureField(request)))
          case "post_key": reply(.success(try postKey(request)))
          case "open": reply(.success(try open(request)))
          case "window": reply(.success(try raise(request)))
          case "find": reply(.success(try find(request)))
          case "read": reply(.success(try read(request)))
          case "look": reply(.success(try look(request)))
          case "clip": reply(.success(try clip(request)))
          case "capture": reply(.success(try capture(request)))
          case "press_ref": reply(.success(try pressRef(request)))
          case "focus_ref": reply(.success(try focusRef(request)))
          case "click": reply(.success(try click(request)))
          case "drag": reply(.success(try drag(request)))
          case "scroll": reply(.success(try scroll(request)))
          case "type": reply(.success(try type(request)))
          case "shortcut": reply(.success(try shortcut(request)))
          case "focus": reply(.success(focus()))
          case "key": reply(.success(try key(request)))
          default: reply(.failure(Failure("모르는 명령")))
          }
        }
      }
    }
  }

  private func run(_ reply: (Result<[String: Any], Failure>) -> Void, _ body: () throws -> Void) {
    do {
      try body()
    } catch let failure as Failure {
      reply(.failure(failure))
    } catch {
      reply(.failure(Failure(error.localizedDescription)))
    }
  }

  /** apps 를 주면 app 은 그 안에 있어야 한다. */
  private func allowed(_ request: [String: Any]) throws -> NSRunningApplication {
    let bundle = request["app"] as? String ?? ""
    guard let apps = request["apps"] as? [String], apps.contains(bundle) else { throw Failure("\(bundle) 는 apps 밖의 앱이다") }
    return try target(request)
  }

  private func chosenWindow(_ request: [String: Any]) throws -> (NSRunningApplication, AXUIElement) {
    let application = try allowed(request)
    return (application, try Accessibility.window(of: application, title: request["window"] as? String))
  }

  private func captured(_ request: [String: Any], scale: CGFloat) throws -> (image: CGImage, frame: CGRect) {
    let (application, window) = try chosenWindow(request)
    guard let frame = Accessibility.frame(window) else { throw Failure("창의 자리를 읽지 못했다") }
    return try Screen.capture(pid: application.processIdentifier, frame: frame, scale: scale)
  }

  private func activate(_ application: NSRunningApplication) throws {
    let root = AXUIElementCreateApplication(application.processIdentifier)
    for _ in 0..<50 {
      if NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier { return }
      AXUIElementSetAttributeValue(root, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
      usleep(100000)
    }
    throw Failure("앱을 앞으로 가져오지 못했다")
  }

  private func open(_ request: [String: Any]) throws -> [String: Any] {
    let bundle = request["app"] as? String ?? ""
    guard let apps = request["apps"] as? [String], apps.contains(bundle) else { throw Failure("\(bundle) 는 apps 밖의 앱이다") }
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { throw Failure("\(bundle) 앱이 없다") }
    try halt.check()
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    let done = DispatchSemaphore(value: 0)
    NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in done.signal() }
    _ = done.wait(timeout: .now() + 10)
    for _ in 0..<50 where Accessibility.running(bundle) == nil { usleep(100000) }
    try activate(try target(request))
    return ["opened": bundle]
  }

  private func raise(_ request: [String: Any]) throws -> [String: Any] {
    let (application, window) = try chosenWindow(request)
    try halt.check()
    try activate(application)
    AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
    usleep(200000)
    return ["window": Accessibility.string(window, kAXTitleAttribute)]
  }

  private func remember(_ element: AXUIElement) -> Int {
    serial += 1
    refs[serial] = element
    if refs.count > 500 { refs = refs.filter { $0.key > serial - 100 } }
    return serial
  }

  private func match(_ rect: CGRect?, ref: Int? = nil, pressable: Bool = false) -> [String: Any] {
    var result: [String: Any] = ["pressable": pressable]
    if let ref { result["ref"] = ref }
    if let rect {
      result["x"] = Double(rect.midX)
      result["y"] = Double(rect.midY)
    }
    return result
  }

  private func find(_ request: [String: Any]) throws -> [String: Any] {
    let (application, window) = try chosenWindow(request)
    let value = request["value"] as? String
    switch request["by"] as? String ?? "" {
    case "name", "role":
      let role = request["role"] as? String
      if value == nil && role == nil { throw Failure("찾을 이름이나 역할이 없다") }
      let wanted = { (node: Node) in (value == nil || node.name == value) && (role == nil || node.role == role) }
      var nodes = Accessibility.walk([window]).filter(wanted)
      // 창에 없는 이름만 메뉴에서 찾는다.
      if nodes.isEmpty && value != nil { nodes = Accessibility.menuNodes(of: application).filter(wanted) }
      let matches = nodes.prefix(5).map { node in
        match(Accessibility.frame(node.element), ref: remember(node.element),
              pressable: Accessibility.actions(node.element).contains(kAXPressAction))
      }
      return ["matches": matches]
    case "text":
      let shot = try captured(request, scale: 2)
      let rects = try Screen.find(text: value ?? "", in: shot.image, size: shot.frame.size)
      return ["matches": rects.map { match($0.offsetBy(dx: shot.frame.minX, dy: shot.frame.minY)) }]
    case "image":
      guard let png = Data(base64Encoded: request["png"] as? String ?? "") else { throw Failure("그림이 없다") }
      let shot = try captured(request, scale: 1)
      let rects = try Screen.find(png: png, in: shot.image)
      return ["matches": rects.map { match($0.offsetBy(dx: shot.frame.minX, dy: shot.frame.minY)) }]
    default:
      throw Failure("by 는 name·role·text·image 다")
    }
  }

  private func element(_ request: [String: Any]) throws -> AXUIElement {
    guard let element = refs[request["ref"] as? Int ?? 0] else { throw Failure("찾아 둔 대상이 없다") }
    return element
  }

  /** 대상의 글. ref 가 없으면 창에 보이는 글자를 모두 읽는다. */
  private func read(_ request: [String: Any]) throws -> [String: Any] {
    if request["ref"] == nil { return ["texts": Array(try Screen.texts(captured(request, scale: 2).image).prefix(200))] }
    _ = try allowed(request)
    let found = try element(request)
    if Accessibility.isSecure(found) { throw Failure("비밀번호 칸은 읽지 않는다") }
    var text = Accessibility.string(found, kAXValueAttribute)
    if text.isEmpty { text = Accessibility.string(found, kAXTitleAttribute) }
    if text.isEmpty { text = Accessibility.string(found, kAXDescriptionAttribute) }
    return ["texts": [String(text.prefix(4000))]]
  }

  private func look(_ request: [String: Any]) throws -> [String: Any] {
    let (application, window) = try chosenWindow(request)
    let list = { (nodes: [Node]) in Array(nodes.filter { !$0.name.isEmpty }.map { ["role": $0.role, "name": $0.name] }.prefix(300)) }
    var result: [String: Any] = [
      "window": Accessibility.string(window, kAXTitleAttribute),
      "names": list(Accessibility.walk([window])),
    ]
    if request["menu"] as? Bool == true { result["menu"] = list(Accessibility.menuNodes(of: application)) }
    // 화면 기록 권한이 없어도 이름은 돌려준다.
    do {
      result["texts"] = Array(try Screen.texts(captured(request, scale: 2).image).prefix(200))
    } catch let failure as Failure {
      result["texts_error"] = failure.message
    }
    return result
  }

  private func clip(_ request: [String: Any]) throws -> [String: Any] {
    let rect = request["rect"] as? [String: Any] ?? [:]
    let number = { (key: String) in (rect[key] as? NSNumber)?.doubleValue ?? -1 }
    let area = CGRect(x: number("x"), y: number("y"), width: number("width"), height: number("height"))
    let shot = try captured(request, scale: 1)
    let bounds = CGRect(x: 0, y: 0, width: shot.image.width, height: shot.image.height)
    guard area.width >= 1, area.height >= 1, bounds.contains(area), let cut = shot.image.cropping(to: area) else {
      throw Failure("rect 가 창 밖이다")
    }
    return ["png": try Screen.png(cut).base64EncodedString()]
  }

  private func capture(_ request: [String: Any]) throws -> [String: Any] {
    ["png": try Screen.png(captured(request, scale: 1).image).base64EncodedString()]
  }

  /** 앞 앱이 apps 밖이면 조작하지 않는다. */
  private func requireListedFront(_ request: [String: Any]) throws {
    let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
    guard (request["apps"] as? [String] ?? []).contains(front) else { throw Failure("apps 밖의 앱이 앞에 있다") }
  }

  private func pressRef(_ request: [String: Any]) throws -> [String: Any] {
    _ = try allowed(request)
    try requireListedFront(request)
    try halt.check()
    let outcome = AXUIElementPerformAction(try element(request), kAXPressAction as CFString)
    // 누르면 창이 뜨며 답이 늦는 것은 눌린 것이다.
    guard outcome == .success || outcome == .cannotComplete else { throw Failure("누르기 실패(AXError \(outcome.rawValue))") }
    usleep(200000)
    return [:]
  }

  private func focusRef(_ request: [String: Any]) throws -> [String: Any] {
    let application = try allowed(request)
    try requireFront(application, request)
    try halt.check()
    let outcome = AXUIElementSetAttributeValue(try element(request), kAXFocusedAttribute as CFString, kCFBooleanTrue)
    usleep(100000)
    return ["focused": outcome == .success]
  }

  private func point(_ request: [String: Any], _ x: String, _ y: String) throws -> CGPoint {
    guard let px = (request[x] as? NSNumber)?.doubleValue, let py = (request[y] as? NSNumber)?.doubleValue else {
      throw Failure("자리가 없다")
    }
    return CGPoint(x: px, y: py)
  }

  /** 마우스를 보내기 직전 — 앱이 앞에 있고, 그 점의 맨 위가 그 앱이어야 한다. */
  private func requirePointer(_ request: [String: Any], _ points: [CGPoint]) throws {
    let application = try allowed(request)
    try requireFront(application, request)
    for point in points where Accessibility.pid(at: point) != application.processIdentifier {
      throw Failure("누를 자리를 다른 앱의 창이 가린다")
    }
    try halt.check()
  }

  private func click(_ request: [String: Any]) throws -> [String: Any] {
    let at = try point(request, "x", "y")
    try requirePointer(request, [at])
    Input.click(at, count: request["count"] as? Int ?? 1, right: request["button"] as? String == "right")
    usleep(200000)
    return [:]
  }

  private func drag(_ request: [String: Any]) throws -> [String: Any] {
    let from = try point(request, "x", "y")
    let to = try point(request, "to_x", "to_y")
    try requirePointer(request, [from, to])
    try Input.drag(from: from, to: to, halt: halt)
    usleep(200000)
    return [:]
  }

  private func scroll(_ request: [String: Any]) throws -> [String: Any] {
    let at: CGPoint
    if request["x"] == nil {
      let (_, window) = try chosenWindow(request)
      guard let frame = Accessibility.frame(window) else { throw Failure("창의 자리를 읽지 못했다") }
      at = CGPoint(x: frame.midX, y: frame.midY)
    } else {
      at = try point(request, "x", "y")
    }
    try requirePointer(request, [at])
    Input.scroll(at: at, dx: request["dx"] as? Int ?? 0, dy: request["dy"] as? Int ?? 0)
    usleep(300000)
    return [:]
  }

  private func shortcut(_ request: [String: Any]) throws -> [String: Any] {
    let application = try allowed(request)
    try requireFront(application, request)
    try halt.check()
    try Input.shortcut(request["keys"] as? String ?? "")
    usleep(300000)
    return [:]
  }

  private func focus() -> [String: Any] {
    guard let application = NSWorkspace.shared.frontmostApplication else { return ["front": "", "secure": false] }
    let secure = Accessibility.focusedElement(of: application).map(Accessibility.isSecure) ?? false
    return ["front": application.bundleIdentifier ?? "", "secure": secure]
  }

  /** 키 값은 그 앱의 비밀번호 칸에만 넣는다. 글자마다 다시 본다. 값은 답과 오류에 싣지 않는다. */
  private func key(_ request: [String: Any]) throws -> [String: Any] {
    let application = try allowed(request)
    let value = request["value"] as? String ?? ""
    if value.isEmpty { throw Failure("키 값이 없다") }
    try Input.type(value, halt: halt) {
      try requireFront(application, request)
      guard let field = Accessibility.focusedElement(of: application), Accessibility.isSecure(field) else {
        throw Failure("초점이 비밀번호 칸이 아니다")
      }
    }
    usleep(200000)
    return [:]
  }

  private func status() -> [String: Any] {
    let accessibility = AXIsProcessTrusted()
    let screen = CGPreflightScreenCaptureAccess()
    var reasons: [String] = []
    if !accessibility { reasons.append("접근성 권한이 없다 — 시스템 설정 › 개인정보 보호 및 보안 › 손쉬운 사용에서 DesktopHand 를 켠다") }
    if !screen { reasons.append("화면 기록 권한이 없다 — 시스템 설정 › 개인정보 보호 및 보안 › 화면 및 시스템 오디오 녹음에서 DesktopHand 를 켠다") }
    if Accessibility.screenLocked { reasons.append("화면이 잠겨 있다 — 잠긴 동안에는 앱을 읽거나 누르지 못한다") }
    var result: [String: Any] = [
      "accessibility": accessibility, "screen": screen, "reasons": reasons,
      "identifier": Bundle.main.bundleIdentifier ?? "", "build": buildStamp,
      "pid": Int(getpid()), "parent_pid": Int(getppid()),
    ]
    if let responsible = responsiblePid() {
      result["responsible_pid"] = Int(responsible)
      result["responsible_is_self"] = responsible == getpid()
    }
    return result
  }

  /** macOS 가 권한을 따지는 「책임 프로세스」. 공개 헤더에 없어 있을 때만 읽는다. */
  private func responsiblePid() -> pid_t? {
    typealias Function = @convention(c) (pid_t) -> pid_t
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
    return unsafeBitCast(symbol, to: Function.self)(getpid())
  }

  private func requestPermission(_ request: [String: Any]) throws -> [String: Any] {
    switch request["which"] as? String ?? "" {
    case "accessibility":
      let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
      return ["which": "accessibility", "granted": AXIsProcessTrustedWithOptions(options)]
    case "screen":
      return ["which": "screen", "granted": CGRequestScreenCaptureAccess()]
    default:
      throw Failure("which 는 accessibility 나 screen 이다")
    }
  }

  private func front() -> [String: Any] {
    guard let application = NSWorkspace.shared.frontmostApplication else { return [:] }
    var result: [String: Any] = [
      "app": application.bundleIdentifier ?? "", "name": application.localizedName ?? "",
      "pid": Int(application.processIdentifier),
    ]
    if AXIsProcessTrusted() { result["window"] = Accessibility.focusedWindowTitle(of: application) }
    return result
  }

  private func target(_ request: [String: Any]) throws -> NSRunningApplication {
    guard AXIsProcessTrusted() else { throw Failure("접근성 권한이 없다") }
    let bundle = request["app"] as? String ?? ""
    guard let application = Accessibility.running(bundle) else { throw Failure("\(bundle) 앱이 떠 있지 않다") }
    return application
  }

  /** 글자를 넣기 전에 — 그 앱이 앞에 있고, window 를 줬으면 앞 창 제목에 들어 있어야 한다. */
  private func requireFront(_ application: NSRunningApplication, _ request: [String: Any]) throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier else {
      throw Failure("대상 앱이 앞에 있지 않다")
    }
    if let window = request["window"] as? String,
       !Accessibility.focusedWindowTitle(of: application).contains(window) {
      throw Failure("앞 창이 \(window) 가 아니다")
    }
  }

  private func names(_ request: [String: Any]) throws -> [String: Any] {
    let nodes = Accessibility.nodes(of: try target(request))
    let named = nodes.filter { !$0.name.isEmpty }.map { ["role": $0.role, "name": $0.name] }
    return ["count": nodes.count, "names": Array(named.prefix(300))]
  }

  private func press(_ request: [String: Any]) throws -> [String: Any] {
    let name = request["name"] as? String ?? ""
    let role = request["role"] as? String
    if name.isEmpty { throw Failure("name 이 없다") }
    let matches = Accessibility.nodes(of: try target(request)).filter {
      $0.name == name && (role == nil || $0.role == role) && Accessibility.actions($0.element).contains(kAXPressAction)
    }
    guard matches.count == 1 else { throw Failure("누를 수 있는 「\(name)」이 \(matches.count)개다") }
    let outcome = AXUIElementPerformAction(matches[0].element, kAXPressAction as CFString)
    guard outcome == .success else { throw Failure("누르기 실패(AXError \(outcome.rawValue))") }
    return ["pressed": name, "role": matches[0].role]
  }

  private func postText(_ text: String) {
    try? Input.type(text, halt: Halt()) {}
  }

  private func characterCount(_ element: AXUIElement) -> Int {
    if let count = Accessibility.attribute(element, kAXNumberOfCharactersAttribute) as? Int { return count }
    return Accessibility.string(element, kAXValueAttribute).count
  }

  private func type(_ request: [String: Any]) throws -> [String: Any] {
    // 실측 앱은 apps 없이 부른다.
    let application = request["apps"] == nil ? try target(request) : try allowed(request)
    try requireFront(application, request)
    let text = request["text"] as? String ?? ""
    let field = Accessibility.focusedElement(of: application)
    let before = field.map(characterCount)
    try Input.type(text, halt: halt) { try requireFront(application, request) }
    usleep(300000)
    var result: [String: Any] = ["sent": text.count]
    if let field, let before {
      result["role"] = Accessibility.string(field, kAXRoleAttribute)
      result["grew"] = characterCount(field) - before
    }
    return result
  }

  /**
   * 비밀번호 창 시험. 가짜 글자를 두 가지 길(값 넣기, 키 보내기)로 넣어 보고 지운다.
   * 확인은 누를 수 있는지만 보고, 누르는 것은 취소다. 칸의 값은 돌려주지 않는다.
   */
  private func secureField(_ request: [String: Any]) throws -> [String: Any] {
    let application = try target(request)
    let fake = request["text"] as? String ?? ""
    if fake.isEmpty { throw Failure("text 가 없다") }
    let nodes = Accessibility.nodes(of: application)
    let secure = nodes.filter { Accessibility.string($0.element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole }
    var result: [String: Any] = [
      "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "",
      "secure_fields": secure.count,
      "buttons": nodes.filter { $0.role == kAXButtonRole }.map { node -> [String: Any] in
        let enabled = Accessibility.attribute(node.element, kAXEnabledAttribute) as? Bool ?? false
        return ["name": node.name, "enabled": enabled, "pressable": Accessibility.actions(node.element).contains(kAXPressAction)]
      },
    ]
    if let field = secure.first?.element {
      let set = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, fake as CFString)
      usleep(300000)
      result["set_value_error"] = Int(set.rawValue)
      result["set_value_length"] = characterCount(field)
      AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, "" as CFString)
      AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      usleep(300000)
      // 키는 앞 창으로 가므로, 인증 창의 비밀번호 칸이 초점을 쥐었을 때만 보낸다.
      let focused = Accessibility.focusedElement(of: application)
      if let focused, CFEqual(focused, field) {
        let before = characterCount(field)
        postText(fake)
        usleep(300000)
        result["key_events_grew"] = characterCount(field) - before
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, "" as CFString)
      } else {
        result["key_events_skipped"] = "비밀번호 칸이 초점을 쥐지 않았다"
      }
    }
    let cancel = nodes.first { $0.role == kAXButtonRole && ["Cancel", "취소"].contains($0.name) }
    if let cancel {
      result["cancel_error"] = Int(AXUIElementPerformAction(cancel.element, kAXPressAction as CFString).rawValue)
    } else {
      result["cancel_error"] = "취소 단추를 못 찾았다"
    }
    return result
  }

  /** app 의 가장 앞 창 하나를 찍어 path 에 PNG 로 쓴다. */
  private func shot(_ request: [String: Any], _ reply: @escaping (Result<[String: Any], Failure>) -> Void) {
    let bundle = request["app"] as? String ?? ""
    let path = request["path"] as? String ?? ""
    guard CGPreflightScreenCaptureAccess() else { return reply(.failure(Failure("화면 기록 권한이 없다"))) }
    Task { @MainActor in
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let windows = content.windows.filter { $0.owningApplication?.bundleIdentifier == bundle && $0.windowLayer == 0 }
        guard let window = windows.first else { throw Failure("\(bundle) 의 보이는 창이 없다") }
        let configuration = SCStreamConfiguration()
        configuration.width = Int(window.frame.width)
        configuration.height = Int(window.frame.height)
        let image = try await SCScreenshotManager.captureImage(
          contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration)
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
          throw Failure("PNG 로 바꾸지 못했다")
        }
        try png.write(to: URL(fileURLWithPath: path))
        reply(.success(["width": image.width, "height": image.height, "bytes": png.count]))
      } catch let failure as Failure {
        reply(.failure(failure))
      } catch {
        reply(.failure(Failure(error.localizedDescription)))
      }
    }
  }

  /**
   * Esc 듣기를 재는 키 하나를 보낸다. 보낼 수 있는 키는 esc 와 대조용 f19 뿐이고,
   * 텍스트 편집기의 시험 창이나 실화면 시험의 창이 앞일 때만 보낸다. 다른 대상은 고를 수 없다.
   */
  private func postKey(_ request: [String: Any]) throws -> [String: Any] {
    let allowed: [String: CGKeyCode] = ["esc": 53, "f19": 80]
    let key = request["key"] as? String ?? ""
    guard let code = allowed[key] else { throw Failure("key 는 esc 나 f19 다") }
    let fixture = request["fixture"] as? Bool == true
    let application = try target(["app": fixture ? "com.hive-ao.desktop-player-fixture" : "com.apple.TextEdit"])
    let source = CGEventSource(stateID: .combinedSessionState)
    let events = [true, false].compactMap { CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: $0) }
    guard events.count == 2 else { throw Failure("키 이벤트를 만들지 못했다") }
    try requireFront(application, ["window": fixture ? "desktop-player-fixture" : "desktop-probe"])
    let before = front()
    for event in events {
      event.flags = []
      event.post(tap: .cghidEventTap)
    }
    return ["sent_key": key, "front": before]
  }

  /** seconds 동안 다른 앱에서 누른 Esc 를 기다린다. */
  private func listenEsc(_ request: [String: Any], _ reply: @escaping (Result<[String: Any], Failure>) -> Void) throws {
    guard escMonitor == nil else { throw Failure("이미 듣는 중이다") }
    let seconds = min(max(request["seconds"] as? Double ?? 20, 1), 45)
    let trusted = AXIsProcessTrusted()
    let finish: (Bool) -> Void = { [weak self] seen in
      guard let self, let monitor = self.escMonitor else { return }
      NSEvent.removeMonitor(monitor)
      self.escMonitor = nil
      // 거두지 않으면 이 타이머가 다음 듣기를 끈다.
      self.escTimer?.cancel()
      self.escTimer = nil
      reply(.success(["seen": seen, "accessibility": trusted, "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""]))
    }
    escMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { event in
      if event.keyCode == 53 { finish(true) }
    }
    if escMonitor == nil { throw Failure("키 듣기를 걸지 못했다") }
    let timer = DispatchWorkItem { finish(false) }
    escTimer = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: timer)
  }
}
