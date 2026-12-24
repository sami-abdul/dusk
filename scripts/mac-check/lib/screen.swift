// The screen of this Mac, for the check: reads a picture of it, and clicks on a place in it.
//
//   screen <picture.jpg> <answer.json>   writes its words with their places to a file, and covers each code in
//                                        the picture before it is kept, since the pictures are public and a
//                                        code to scan signs somebody in
//   screen click <x> <y>                 clicks there, as a mouse does
//   screen size <width> <height>         gives it another size
import AppKit
import Vision

let arguments = CommandLine.arguments
if arguments[1] == "click" {
  let place = CGPoint(x: Double(arguments[2])!, y: Double(arguments[3])!)
  let times = arguments.count > 4 ? Int(arguments[4])! : 1
  let right = arguments.count > 5
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: place, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(200_000)
  for time in 1...times {
    for type in right ? [CGEventType.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
      let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: place, mouseButton: right ? .right : .left)
      event?.setIntegerValueField(.mouseEventClickState, value: Int64(time))
      event?.post(tap: .cghidEventTap)
      usleep(times > 1 ? 60_000 : 150_000)
    }
  }
  exit(0)
}
if arguments[1] == "scroll" {
  // Down is less in the words of macOS.
  for _ in 0..<abs(Int(arguments[2])!) {
    CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int(arguments[2])! > 0 ? -3 : 3, wheel2: 0, wheel3: 0)?.post(tap: .cghidEventTap)
    usleep(30_000)
  }
  exit(0)
}

if arguments[1] == "size" {
  let display = CGMainDisplayID()
  let modes = CGDisplayCopyAllDisplayModes(display, nil) as! [CGDisplayMode]
  guard let mode = modes.first(where: { $0.width == Int(arguments[2])! && $0.height == Int(arguments[3])! }) else {
    FileHandle.standardError.write("It can be \(modes.map { "\($0.width) x \($0.height)" }.joined(separator: ", ")).\n".data(using: .utf8)!)
    exit(1)
  }
  var change: CGDisplayConfigRef?
  CGBeginDisplayConfiguration(&change)
  CGConfigureDisplayWithDisplayMode(change, display, mode, nil)
  exit(CGCompleteDisplayConfiguration(change, .forSession) == .success ? 0 : 1)
}

let file = URL(fileURLWithPath: arguments[1]) as CFURL
guard let source = CGImageSourceCreateWithURL(file, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
  FileHandle.standardError.write("no picture\n".data(using: .utf8)!)
  exit(1)
}
let codes = VNDetectBarcodesRequest()
let text = VNRecognizeTextRequest()
text.recognitionLevel = .accurate
text.usesLanguageCorrection = false
try VNImageRequestHandler(cgImage: image).perform([codes, text])

let found = codes.results ?? []
if !found.isEmpty {
  let whole = CGRect(x: 0, y: 0, width: image.width, height: image.height)
  let context = CGContext(
    data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  context.draw(image, in: whole)
  context.setFillColor(CGColor(gray: 0.5, alpha: 1))
  for code in found {
    let box = VNImageRectForNormalizedRect(code.boundingBox, image.width, image.height)
    context.fill(box.insetBy(dx: -box.width * 0.15, dy: -box.height * 0.15))
  }
  let output = CGImageDestinationCreateWithURL(file, "public.jpeg" as CFString, 1, nil)!
  CGImageDestinationAddImage(output, context.makeImage()!, nil)
  CGImageDestinationFinalize(output)
}
// A place counts in the points of the screen from its top left, as a click does.
let screen = CGDisplayBounds(CGMainDisplayID()).size
let words = (text.results ?? []).compactMap { line -> [String: Any]? in
  guard let read = line.topCandidates(1).first else { return nil }
  let width = line.boundingBox.width * screen.width
  // Where each of its words begins and ends, since two buttons next to each other can be one line here.
  var parts: [[String: Any]] = []
  for word in read.string.split(separator: " ") {
    let box = (try? read.boundingBox(for: word.startIndex..<word.endIndex))?.boundingBox ?? line.boundingBox
    parts.append(["text": String(word), "from": box.minX * screen.width, "to": box.maxX * screen.width])
  }
  return ["text": read.string, "x": line.boundingBox.midX * screen.width, "y": (1 - line.boundingBox.midY) * screen.height, "width": width, "parts": parts]
}
let answer: [String: Any] = ["codes": found.count, "words": words]
try JSONSerialization.data(withJSONObject: answer).write(to: URL(fileURLWithPath: arguments[2]))
