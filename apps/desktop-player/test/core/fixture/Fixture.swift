/**
 * 실화면 시험의 창. 접근성 이름이 없는 그림판에 글자와 그림을 그리고, 받은 조작을 화면에 글로 남긴다.
 * 비밀번호 칸 하나는 진짜 컨트롤이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit

final class Board: NSView {
  private var status = "READY"
  private var scrolled: CGFloat = 0
  private var dragging = false

  override var isFlipped: Bool { true }
  override func isAccessibilityElement() -> Bool { false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  private let alpha = NSRect(x: 40, y: 50, width: 220, height: 44)
  private let icon = NSRect(x: 340, y: 46, width: 48, height: 48)
  private let twice = NSRect(x: 40, y: 130, width: 220, height: 44)
  private let other = NSRect(x: 340, y: 130, width: 220, height: 44)
  private let source = NSRect(x: 40, y: 210, width: 220, height: 44)
  private let drop = NSRect(x: 340, y: 200, width: 220, height: 64)
  private let area = NSRect(x: 40, y: 290, width: 520, height: 60)

  private func write(_ text: String, in rect: NSRect) {
    let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.boldSystemFont(ofSize: 24), .foregroundColor: NSColor.black]
    (text as NSString).draw(at: NSPoint(x: rect.minX + 8, y: rect.minY + 8), withAttributes: attributes)
  }

  override func draw(_ dirtyRect: NSRect) {
    NSColor.white.setFill()
    bounds.fill()
    write("ALPHA BUTTON", in: alpha)
    write("TWICE HERE", in: twice)
    write("OTHER SIDE", in: other)
    write("DRAG SOURCE", in: source)
    write("DROP ZONE", in: drop)
    write("SCROLL AREA", in: area)
    for row in 0..<6 {
      for column in 0..<6 {
        ((row + column) % 2 == 0 || row == column ? NSColor.black : NSColor.systemRed).setFill()
        if row > column + 2 { NSColor.systemBlue.setFill() }
        NSRect(x: icon.minX + CGFloat(column) * 8, y: icon.minY + CGFloat(row) * 8, width: 8, height: 8).fill()
      }
    }
    write(status, in: NSRect(x: 40, y: 420, width: 520, height: 40))
  }

  private func say(_ text: String) {
    status = text
    needsDisplay = true
  }

  private func location(_ event: NSEvent) -> NSPoint { convert(event.locationInWindow, from: nil) }

  override func mouseDown(with event: NSEvent) {
    let point = location(event)
    dragging = source.contains(point)
    if twice.contains(point) && event.clickCount == 2 { say("DOUBLE OK") }
  }

  override func mouseUp(with event: NSEvent) {
    let point = location(event)
    if dragging && drop.contains(point) { say("MOVED OK") }
    else if alpha.contains(point) { say("ALPHA OK") }
    else if icon.contains(point) { say("ICON OK") }
    dragging = false
  }

  override func rightMouseDown(with event: NSEvent) {
    if other.contains(location(event)) { say("RIGHT OK") }
  }

  override func scrollWheel(with event: NSEvent) {
    guard area.contains(location(event)) else { return }
    scrolled += abs(event.scrollingDeltaY)
    if scrolled > 0 { say("SCROLLED OK") }
  }
}

let application = NSApplication.shared
application.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 600, height: 480),
                      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
window.title = "desktop-player-fixture"
window.titleVisibility = .hidden
window.titlebarAppearsTransparent = true
window.appearance = NSAppearance(named: .aqua)
let board = Board(frame: NSRect(x: 0, y: 0, width: 600, height: 480))
let secure = NSSecureTextField(frame: NSRect(x: 40, y: 372, width: 240, height: 28))
board.addSubview(secure)
window.contentView = board
window.makeKeyAndOrderFront(nil)
application.activate(ignoringOtherApps: true)
application.run()
