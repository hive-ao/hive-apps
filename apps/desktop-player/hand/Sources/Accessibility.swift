/**
 * 접근성으로 앱의 화면을 읽고 누른다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit
import ApplicationServices

struct Node {
  let element: AXUIElement
  let role: String
  let name: String
}

enum Accessibility {
  private static let maxNodes = 1500
  private static let maxDepth = 14

  static func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
  }

  static func string(_ element: AXUIElement, _ name: String) -> String {
    attribute(element, name) as? String ?? ""
  }

  static func element(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
  }

  static func elements(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
    attribute(element, name) as? [AXUIElement] ?? []
  }

  static func actions(_ element: AXUIElement) -> [String] {
    var value: CFArray?
    AXUIElementCopyActionNames(element, &value)
    return value as? [String] ?? []
  }

  static func running(_ bundle: String) -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first
  }

  private static func root(of application: NSRunningApplication) -> AXUIElement {
    let root = AXUIElementCreateApplication(application.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 3)
    return root
  }

  /** 앱의 창과 메뉴 막대를 훑는다. 칸의 값(AXValue)은 이름으로 쓰지 않는다. */
  static func nodes(of application: NSRunningApplication) -> [Node] {
    let root = root(of: application)
    var windows = elements(root, kAXWindowsAttribute)
    if windows.isEmpty, let focused = element(root, kAXFocusedWindowAttribute) { windows = [focused] }
    if let bar = element(root, kAXMenuBarAttribute) { windows.append(bar) }
    return walk(windows)
  }

  static func menuNodes(of application: NSRunningApplication) -> [Node] {
    element(root(of: application), kAXMenuBarAttribute).map { walk([$0]) } ?? []
  }

  static func walk(_ roots: [AXUIElement]) -> [Node] {
    var found: [Node] = []
    var visited = 0

    func walk(_ current: AXUIElement, _ depth: Int) {
      if visited >= maxNodes || depth > maxDepth { return }
      visited += 1
      var name = string(current, kAXTitleAttribute)
      if name.isEmpty { name = string(current, kAXDescriptionAttribute) }
      found.append(Node(element: current, role: string(current, kAXRoleAttribute), name: name))
      var children = elements(current, kAXChildrenAttribute)
      // 메뉴 막대의 첫 칸(Apple 메뉴)에는 시스템 종료가 있어 내려가지 않는다.
      if string(current, kAXRoleAttribute) == kAXMenuBarRole { children = Array(children.dropFirst()) }
      for child in children { walk(child, depth + 1) }
    }

    for start in roots { walk(start, 0) }
    return found
  }

  /**
   * 다룰 창 하나를 고른다. title 을 주면 제목에 그것이 든 창이어야 하고, 둘 이상이면 초점을 쥔 것만 받는다.
   */
  static func window(of application: NSRunningApplication, title: String?) throws -> AXUIElement {
    if screenLocked { throw Failure("화면이 잠겨 있다") }
    let root = root(of: application)
    // 창이 없을 때 초점 창 자리에 앱 요소가 오기도 한다.
    let isWindow = { string($0, kAXRoleAttribute) == kAXWindowRole }
    let focused = element(root, kAXFocusedWindowAttribute).flatMap { isWindow($0) ? $0 : nil }
    let windows = elements(root, kAXWindowsAttribute).filter(isWindow)
    guard let title, !title.isEmpty else {
      if let window = focused ?? windows.first { return window }
      throw Failure("앱에 창이 없다")
    }
    let matches = windows.filter { string($0, kAXTitleAttribute).contains(title) }
    if matches.count == 1 { return matches[0] }
    if let focused, matches.contains(where: { CFEqual($0, focused) }) { return focused }
    throw Failure("제목에 「\(title)」이 든 창이 \(matches.count)개다")
  }

  static var screenLocked: Bool {
    (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
  }

  static func frame(_ element: AXUIElement) -> CGRect? {
    var origin = CGPoint.zero
    var size = CGSize.zero
    guard let position = attribute(element, kAXPositionAttribute), let extent = attribute(element, kAXSizeAttribute),
          AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(extent as! AXValue, .cgSize, &size),
          size.width > 0, size.height > 0 else { return nil }
    return CGRect(origin: origin, size: size)
  }

  /** 그 점의 맨 위에 있는 것이 어느 프로세스의 것인가. */
  static func pid(at point: CGPoint) -> pid_t? {
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &found) == .success,
          let found else { return nil }
    var pid: pid_t = 0
    return AXUIElementGetPid(found, &pid) == .success ? pid : nil
  }

  static func isSecure(_ element: AXUIElement) -> Bool {
    string(element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
  }

  static func focusedWindowTitle(of application: NSRunningApplication) -> String {
    let root = AXUIElementCreateApplication(application.processIdentifier)
    guard let window = element(root, kAXFocusedWindowAttribute) else { return "" }
    return string(window, kAXTitleAttribute)
  }

  static func focusedElement(of application: NSRunningApplication) -> AXUIElement? {
    element(AXUIElementCreateApplication(application.processIdentifier), kAXFocusedUIElementAttribute)
  }
}
