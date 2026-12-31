/**
 * 창을 찍고, 찍은 그림에서 글자(macOS Vision)와 저장해 둔 작은 그림을 찾는다. 바깥 라이브러리는 없다.
 * 돌려주는 자리는 창 왼쪽 위가 원점이고 단위는 점이다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
import AppKit
import ScreenCaptureKit
import Vision

private final class Box<T>: @unchecked Sendable {
  var value: Result<T, Error>?
}

enum Screen {
  /** 메인이 아닌 줄에서만 부른다 — 끝날 때까지 기다린다. */
  private static func wait<T>(_ work: @escaping @Sendable () async throws -> T) throws -> T {
    let box = Box<T>()
    let done = DispatchSemaphore(value: 0)
    Task.detached {
      do { box.value = .success(try await work()) } catch { box.value = .failure(error) }
      done.signal()
    }
    if done.wait(timeout: .now() + 10) == .timedOut { throw Failure("화면 찍기가 끝나지 않는다") }
    return try box.value!.get()
  }

  /** pid 의 창 가운데 frame 에 가장 가까운 것을 찍는다. scale 1 이면 1픽셀이 1점이다. */
  static func capture(pid: pid_t, frame: CGRect, scale: CGFloat) throws -> (image: CGImage, frame: CGRect) {
    guard CGPreflightScreenCaptureAccess() else { throw Failure("화면 기록 권한이 없다") }
    return try wait {
      let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
      let distance = { (other: CGRect) -> CGFloat in
        abs(other.minX - frame.minX) + abs(other.minY - frame.minY) + abs(other.width - frame.width) + abs(other.height - frame.height)
      }
      let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
      guard let window = windows.min(by: { distance($0.frame) < distance($1.frame) }), distance(window.frame) < 40 else {
        throw Failure("고른 창이 화면에 보이지 않는다")
      }
      let configuration = SCStreamConfiguration()
      configuration.width = Int(window.frame.width * scale)
      configuration.height = Int(window.frame.height * scale)
      configuration.showsCursor = false
      configuration.ignoreShadowsSingleWindow = true
      let image = try await SCScreenshotManager.captureImage(
        contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: configuration)
      return (image, window.frame)
    }
  }

  static func png(_ image: CGImage) throws -> Data {
    guard let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
      throw Failure("PNG 로 바꾸지 못했다")
    }
    return data
  }

  /** 보이는 글자와 그 자리. 자리는 그림에 대한 0~1 (왼쪽 위 원점)이다. */
  private static func observations(_ image: CGImage) throws -> [VNRecognizedText] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["ko-KR", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first }
  }

  static func texts(_ image: CGImage) throws -> [String] {
    try observations(image).map(\.string)
  }

  /** 똑같은 줄이 있으면 그것만, 없으면 그 글이 든 자리를 모두 낸다. */
  static func find(text: String, in image: CGImage, size: CGSize) throws -> [CGRect] {
    let all = try observations(image)
    let convert = { (box: CGRect) in
      CGRect(x: box.minX * size.width, y: (1 - box.maxY) * size.height, width: box.width * size.width, height: box.height * size.height)
    }
    let exact = all.filter { $0.string.trimmingCharacters(in: .whitespaces) == text }
    let chosen = exact.isEmpty ? all : exact
    var found: [CGRect] = []
    for candidate in chosen {
      var start = candidate.string.startIndex
      while let range = candidate.string.range(of: text, range: start..<candidate.string.endIndex) {
        if let box = try candidate.boundingBox(for: range) { found.append(convert(box.boundingBox)) }
        start = range.upperBound
      }
    }
    return found
  }

  private static func gray(_ image: CGImage) throws -> (pixels: [UInt8], width: Int, height: Int) {
    let width = image.width
    let height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height)
    let drawn = pixels.withUnsafeMutableBytes { raw -> Bool in
      guard let context = CGContext(data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                    bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
                                    bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
      context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
      return true
    }
    if !drawn { throw Failure("그림을 읽지 못했다") }
    return (pixels, width, height)
  }

  /** 밝기 차이의 평균이 작은 자리를 모두 낸다. 겹치는 자리는 하나로 본다. 창은 1배로 찍은 것이어야 한다. */
  static func find(png: Data, in image: CGImage) throws -> [CGRect] {
    guard let template = NSBitmapImageRep(data: png)?.cgImage else { throw Failure("그림을 열지 못했다") }
    let needle = try gray(template)
    let hay = try gray(image)
    if needle.width > hay.width || needle.height > hay.height { return [] }
    // 밝기가 고른 그림은 아무 데나 맞는다.
    if let low = needle.pixels.min(), let high = needle.pixels.max(), high - low < 16 {
      throw Failure("그림에 무늬가 없어 자리를 가릴 수 없다")
    }
    let count = needle.width * needle.height
    let stride = max(1, count / 600) | 1
    let samples = Swift.stride(from: 0, to: count, by: stride).map { $0 }
    let offsets = samples.map { ($0 / needle.width) * hay.width + $0 % needle.width }
    let limit = 10
    var candidates: [(score: Int, x: Int, y: Int)] = []
    hay.pixels.withUnsafeBufferPointer { pixels in
      for y in 0...(hay.height - needle.height) {
        for x in 0...(hay.width - needle.width) {
          let base = y * hay.width + x
          var total = 0
          var index = 0
          while index < samples.count {
            total += abs(Int(pixels[base + offsets[index]]) - Int(needle.pixels[samples[index]]))
            if total > limit * samples.count { break }
            index += 1
          }
          if index < samples.count { continue }
          var full = 0
          for row in 0..<needle.height {
            for column in 0..<needle.width {
              full += abs(Int(pixels[base + row * hay.width + column]) - Int(needle.pixels[row * needle.width + column]))
            }
            if full > limit * count { break }
          }
          if full <= limit * count { candidates.append((full, x, y)) }
        }
      }
    }
    var found: [CGRect] = []
    for candidate in candidates.sorted(by: { $0.score < $1.score }) {
      let rect = CGRect(x: candidate.x, y: candidate.y, width: needle.width, height: needle.height)
      if !found.contains(where: { $0.intersects(rect) }) { found.append(rect) }
      if found.count > 4 { break }
    }
    return found
  }
}
