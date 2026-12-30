/**
 * 데스크톱 재생기의 손. 코어가 연 유닉스 소켓에 붙어 JSON 을 한 줄씩 받고,
 * 소켓이 닫히면 끝난다. 도는 동안 메뉴 막대에 표시를 보인다.
 *
 * 사용: open -n DesktopHand.app --args --socket <경로>
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit

let arguments = CommandLine.arguments
guard let flag = arguments.firstIndex(of: "--socket"), flag + 1 < arguments.count else {
  FileHandle.standardError.write(Data("사용: --socket <경로>\n".utf8))
  exit(2)
}

guard let link = Link(path: arguments[flag + 1]) else { exit(1) }
// 같은 사용자의 다른 프로그램이 손을 띄워 부리지 못하게, 상대가 이 손 옆의 core.mjs 인지 본다.
guard link.peerRunsSiblingCore() else { exit(3) }

let application = NSApplication.shared
application.setActivationPolicy(.accessory)

let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
statusItem.button?.title = "● 손"
let menu = NSMenu()
menu.addItem(withTitle: "데스크톱 재생기의 손이 도는 중", action: nil, keyEquivalent: "")
menu.addItem(withTitle: "끝내기", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
statusItem.menu = menu

let commands = Commands(link: link)
link.start(onLine: { line in
  DispatchQueue.main.async { commands.handle(line) }
}, onClose: {
  exit(0)
})
application.run()
