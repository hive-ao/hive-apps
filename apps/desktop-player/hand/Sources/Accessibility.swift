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

  /** 앱의 창과 메뉴 막대를 훑는다. 칸의 값(AXValue)은 이름으로 쓰지 않는다. */
  static func nodes(of application: NSRunningApplication) -> [Node] {
    let root = AXUIElementCreateApplication(application.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 3)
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

    var windows = elements(root, kAXWindowsAttribute)
    if windows.isEmpty, let focused = element(root, kAXFocusedWindowAttribute) { windows = [focused] }
    for window in windows { walk(window, 0) }
    if let bar = element(root, kAXMenuBarAttribute) { walk(bar, 0) }
    return found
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
