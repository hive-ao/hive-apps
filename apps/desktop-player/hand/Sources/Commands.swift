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

  init(link: Link) { self.link = link }

  func handle(_ request: [String: Any]) {
    let id = request["id"] ?? NSNull()
    let reply: (Result<[String: Any], Failure>) -> Void = { [link] outcome in
      switch outcome {
      case .success(let result): link.send(["id": id, "ok": true, "result": result])
      case .failure(let failure): link.send(["id": id, "ok": false, "error": failure.message])
      }
    }
    do {
      switch request["cmd"] as? String ?? "" {
      case "status": reply(.success(status()))
      case "request": reply(.success(try requestPermission(request)))
      case "front": reply(.success(front()))
      case "names": reply(.success(try names(request)))
      case "press": reply(.success(try press(request)))
      case "type": reply(.success(try type(request)))
      case "secure_field": reply(.success(try secureField(request)))
      case "shot": shot(request, reply)
      case "esc": try listenEsc(request, reply)
      case "post_key": reply(.success(try postKey(request)))
      default: reply(.failure(Failure("모르는 명령")))
      }
    } catch let failure as Failure {
      reply(.failure(failure))
    } catch {
      reply(.failure(Failure(error.localizedDescription)))
    }
  }

  private func status() -> [String: Any] {
    let accessibility = AXIsProcessTrusted()
    let screen = CGPreflightScreenCaptureAccess()
    var reasons: [String] = []
    if !accessibility { reasons.append("접근성 권한이 없다 — 시스템 설정 › 개인정보 보호 및 보안 › 손쉬운 사용에서 DesktopHand 를 켠다") }
    if !screen { reasons.append("화면 기록 권한이 없다 — 시스템 설정 › 개인정보 보호 및 보안 › 화면 및 시스템 오디오 녹음에서 DesktopHand 를 켠다") }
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
    let source = CGEventSource(stateID: .combinedSessionState)
    for character in text {
      let units = Array(String(character).utf16)
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        event?.post(tap: .cghidEventTap)
      }
      usleep(15000)
    }
  }

  private func characterCount(_ element: AXUIElement) -> Int {
    if let count = Accessibility.attribute(element, kAXNumberOfCharactersAttribute) as? Int { return count }
    return Accessibility.string(element, kAXValueAttribute).count
  }

  private func type(_ request: [String: Any]) throws -> [String: Any] {
    let application = try target(request)
    try requireFront(application, request)
    let text = request["text"] as? String ?? ""
    let field = Accessibility.focusedElement(of: application)
    let before = field.map(characterCount)
    postText(text)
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
   * 텍스트 편집기의 시험 창이 앞일 때만 보낸다. 대상은 요청이 바꿀 수 없다.
   */
  private func postKey(_ request: [String: Any]) throws -> [String: Any] {
    let allowed: [String: CGKeyCode] = ["esc": 53, "f19": 80]
    let key = request["key"] as? String ?? ""
    guard let code = allowed[key] else { throw Failure("key 는 esc 나 f19 다") }
    let application = try target(["app": "com.apple.TextEdit"])
    let source = CGEventSource(stateID: .combinedSessionState)
    let events = [true, false].compactMap { CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: $0) }
    guard events.count == 2 else { throw Failure("키 이벤트를 만들지 못했다") }
    try requireFront(application, ["window": "desktop-probe"])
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
      reply(.success(["seen": seen, "accessibility": trusted, "front": NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""]))
    }
    escMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { event in
      if event.keyCode == 53 { finish(true) }
    }
    if escMonitor == nil { throw Failure("키 듣기를 걸지 못했다") }
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { finish(false) }
  }
}
