// Reads a picture of the screen: writes its words to a file, and covers each code in it before the picture
// is kept, since the pictures are public and a code to scan signs somebody in.
//
//   swift screen.swift <picture.jpg> <answer.json>
import AppKit
import Vision

let file = URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL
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
let words = (text.results ?? []).compactMap { $0.topCandidates(1).first?.string }
let answer: [String: Any] = ["codes": found.count, "words": words]
try JSONSerialization.data(withJSONObject: answer).write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
