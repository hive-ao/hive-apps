/**
 * 코어와 잇는 유닉스 소켓. 한 줄에 JSON 하나다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import Foundation

final class Link {
  private let descriptor: Int32
  private let writeLock = NSLock()

  init?(path: String) {
    signal(SIGPIPE, SIG_IGN)
    descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    if descriptor < 0 { return nil }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    if bytes.count >= MemoryLayout.size(ofValue: address.sun_path) { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    let connected = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, size) }
    }
    if connected != 0 { return nil }
  }

  /** 상대 프로세스의 인자에 이 앱 묶음 옆의 core.mjs 가 있는가. */
  func peerRunsSiblingCore() -> Bool {
    var peer: pid_t = 0
    var length = socklen_t(MemoryLayout<pid_t>.size)
    // SOL_LOCAL = 0, LOCAL_PEERPID = 2 (sys/un.h)
    if getsockopt(descriptor, 0, 2, &peer, &length) != 0 { return false }
    let expected = Bundle.main.bundleURL.resolvingSymlinksInPath()
      .deletingLastPathComponent().appendingPathComponent("core.mjs").path
    return Self.processArguments(peer).contains {
      URL(fileURLWithPath: $0).resolvingSymlinksInPath().path == expected
    }
  }

  private static func processArguments(_ pid: pid_t) -> [String] {
    var name: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    if sysctl(&name, 3, nil, &size, nil, 0) != 0 || size <= 4 { return [] }
    var buffer = [UInt8](repeating: 0, count: size)
    if sysctl(&name, 3, &buffer, &size, nil, 0) != 0 { return [] }
    let count = buffer.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
    // 앞 4바이트는 인자 수, 그다음은 실행 파일 경로와 채움용 0, 그 뒤가 인자다.
    var index = 4
    while index < size && buffer[index] != 0 { index += 1 }
    while index < size && buffer[index] == 0 { index += 1 }
    var result: [String] = []
    while index < size && result.count < Int(count) {
      let start = index
      while index < size && buffer[index] != 0 { index += 1 }
      result.append(String(decoding: buffer[start..<index], as: UTF8.self))
      index += 1
    }
    return result
  }

  func send(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(0x0A)
    writeLock.lock()
    defer { writeLock.unlock() }
    data.withUnsafeBytes { raw in
      var offset = 0
      while offset < raw.count {
        let written = write(descriptor, raw.baseAddress! + offset, raw.count - offset)
        if written <= 0 { return }
        offset += written
      }
    }
  }

  func start(onLine: @escaping ([String: Any]) -> Void, onClose: @escaping () -> Void) {
    let descriptor = self.descriptor
    Thread.detachNewThread {
      var pending = Data()
      var chunk = [UInt8](repeating: 0, count: 65536)
      while true {
        let count = read(descriptor, &chunk, chunk.count)
        if count <= 0 { break }
        pending.append(contentsOf: chunk[0..<count])
        while let end = pending.firstIndex(of: 0x0A) {
          let line = pending.subdata(in: pending.startIndex..<end)
          pending.removeSubrange(pending.startIndex...end)
          if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] {
            onLine(object)
          }
        }
      }
      onClose()
    }
  }
}
