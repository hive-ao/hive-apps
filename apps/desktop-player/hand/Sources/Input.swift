/**
 * 마우스·키보드 이벤트를 보내고, 사람의 입력과 Esc 를 듣는다.
 * 손이 보낸 이벤트도 시스템에는 하드웨어 입력으로 잡히므로 표(eventSourceUserData)를 달아 사람의 것과 가른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit

/** 멈춤 표시. 듣기는 메인에서, 동작은 다른 줄에서 돌아 잠금이 필요하다. */
final class Halt {
  private let lock = NSLock()
  private var value = false
  var isSet: Bool {
    get { lock.lock(); defer { lock.unlock() }; return value }
    set { lock.lock(); defer { lock.unlock() }; value = newValue }
  }

  func check() throws { if isSet { throw Failure("멈췄다") } }
}

enum Input {
  static let tag: Int64 = 0x4849_5645

  private static func post(_ event: CGEvent?) {
    event?.setIntegerValueField(.eventSourceUserData, value: tag)
    event?.post(tap: .cghidEventTap)
  }

  private static var source: CGEventSource? { CGEventSource(stateID: .combinedSessionState) }

  static func type(_ text: String, halt: Halt, guardEach: () throws -> Void) throws {
    for character in text {
      try halt.check()
      try guardEach()
      // 줄바꿈과 탭은 글자가 아니라 키로 보내야 앱이 알아듣는다.
      let code: CGKeyCode = character == "\n" ? 36 : character == "\t" ? 48 : 0
      let units = Array(String(character).utf16)
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        event?.flags = []
        if code == 0 { event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        post(event)
      }
      usleep(15000)
    }
  }

  private static let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38,
    "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "delete": 51, "backspace": 51, "esc": 53, "escape": 53, "home": 115, "pageup": 116, "forwarddelete": 117,
    "end": 119, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
  ]

  private static let modifiers: [String: CGEventFlags] = [
    "cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "alt": .maskAlternate,
    "option": .maskAlternate, "ctrl": .maskControl, "control": .maskControl, "fn": .maskSecondaryFn,
  ]

  /** "cmd+shift+s" 꼴의 단축키 하나. */
  static func shortcut(_ keys: String) throws {
    var parts = keys.lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
    guard let last = parts.popLast(), let code = keyCodes[last] else { throw Failure("모르는 단축키: \(keys)") }
    var flags: CGEventFlags = []
    for part in parts {
      guard let flag = modifiers[part] else { throw Failure("모르는 단축키: \(keys)") }
      flags.insert(flag)
    }
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
      event?.flags = flags
      post(event)
      usleep(30000)
    }
  }

  private static func mouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton, _ clicks: Int64 = 1) {
    let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    event?.flags = []
    event?.setIntegerValueField(.mouseEventClickState, value: clicks)
    post(event)
  }

  static func click(_ point: CGPoint, count: Int, right: Bool) {
    let button: CGMouseButton = right ? .right : .left
    mouse(.mouseMoved, point, button)
    usleep(50000)
    for click in 1...max(count, 1) {
      mouse(right ? .rightMouseDown : .leftMouseDown, point, button, Int64(click))
      usleep(20000)
      mouse(right ? .rightMouseUp : .leftMouseUp, point, button, Int64(click))
      usleep(60000)
    }
  }

  static func drag(from: CGPoint, to: CGPoint, halt: Halt) throws {
    mouse(.mouseMoved, from, .left)
    usleep(50000)
    mouse(.leftMouseDown, from, .left)
    var last = from
    // 멈춰도 단추를 누른 채로 두지 않는다.
    defer { mouse(.leftMouseUp, last, .left) }
    usleep(150000)
    for step in 1...20 {
      try halt.check()
      let ratio = CGFloat(step) / 20
      last = CGPoint(x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio)
      mouse(.leftMouseDragged, last, .left)
      usleep(20000)
    }
    usleep(150000)
  }

  /** dy 가 양수면 아래로, dx 가 양수면 오른쪽으로. 단위는 줄이다. */
  static func scroll(at point: CGPoint, dx: Int, dy: Int) {
    mouse(.mouseMoved, point, .left)
    usleep(80000)
    let event = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2,
                        wheel1: Int32(-dy), wheel2: Int32(-dx), wheel3: 0)
    event?.location = point
    post(event)
  }
}

/** 손이 도는 내내 듣는다. 손이 보낸 것은 세지 않는다. */
final class Watch {
  private let lock = NSLock()
  private var lastHuman = Date.distantPast
  private var monitor: Any?
  var onEscape: (() -> Void)?

  var idleSeconds: Double {
    lock.lock(); defer { lock.unlock() }
    return min(Date().timeIntervalSince(lastHuman), 3600)
  }

  /** 접근성 권한이 켜진 뒤에야 걸리므로 필요할 때마다 부른다. */
  func start() {
    guard monitor == nil, AXIsProcessTrusted() else { return }
    let mask: NSEvent.EventTypeMask = [
      .keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown,
      .leftMouseDragged, .rightMouseDragged, .mouseMoved, .scrollWheel,
    ]
    monitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] event in
      guard let self, event.cgEvent?.getIntegerValueField(.eventSourceUserData) != Input.tag else { return }
      self.lock.lock()
      self.lastHuman = Date()
      self.lock.unlock()
      if event.type == .keyDown && event.keyCode == 53 { self.onEscape?() }
    }
  }
}
