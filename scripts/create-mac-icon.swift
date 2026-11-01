import AppKit
import Foundation

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let assets = root.appendingPathComponent("assets", isDirectory: true)
let iconset = assets.appendingPathComponent("app.iconset", isDirectory: true)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
let canvasHeight = 1024
func box(_ x: CGFloat, _ top: CGFloat, _ width: CGFloat, _ height: CGFloat) -> CGRect {
    CGRect(x: x, y: CGFloat(canvasHeight) - top - height, width: width, height: height)
}

func bitmap(size: Int) -> NSBitmapImageRep {
    NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                     samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                     colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
}

let large = bitmap(size: 1024)
let context = NSGraphicsContext(bitmapImageRep: large)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
context.imageInterpolation = .high
NSColor(calibratedRed: 0.11, green: 0.20, blue: 0.15, alpha: 1).setFill()
NSBezierPath(roundedRect: box(32, 32, 960, 960), xRadius: 230, yRadius: 230).fill()

NSColor(calibratedRed: 0.55, green: 0.76, blue: 0.61, alpha: 1).setFill()
NSBezierPath(roundedRect: box(286, 166, 520, 660), xRadius: 48, yRadius: 48).fill()
NSColor(calibratedRed: 0.97, green: 0.99, blue: 0.97, alpha: 1).setFill()
NSBezierPath(roundedRect: box(218, 214, 520, 660), xRadius: 48, yRadius: 48).fill()

NSColor(calibratedRed: 0.20, green: 0.48, blue: 0.32, alpha: 1).setFill()
NSBezierPath(roundedRect: box(278, 276, 116, 116), xRadius: 28, yRadius: 28).fill()
NSColor(calibratedRed: 0.97, green: 0.99, blue: 0.97, alpha: 1).setFill()
let glyph = NSAttributedString(string: "稿", attributes: [
    .font: NSFont.systemFont(ofSize: 76, weight: .bold),
    .foregroundColor: NSColor(calibratedRed: 0.97, green: 0.99, blue: 0.97, alpha: 1),
])
glyph.draw(at: CGPoint(x: 298, y: CGFloat(canvasHeight) - 288 - 76))

NSColor(calibratedRed: 0.78, green: 0.87, blue: 0.80, alpha: 1).setFill()
NSBezierPath(roundedRect: box(278, 444, 392, 24), xRadius: 12, yRadius: 12).fill()
NSColor(calibratedRed: 0.78, green: 0.87, blue: 0.80, alpha: 1).setFill()
NSBezierPath(roundedRect: box(278, 510, 326, 24), xRadius: 12, yRadius: 12).fill()
NSColor(calibratedRed: 0.78, green: 0.87, blue: 0.80, alpha: 1).setFill()
NSBezierPath(roundedRect: box(278, 576, 360, 24), xRadius: 12, yRadius: 12).fill()
NSColor(calibratedRed: 0.34, green: 0.62, blue: 0.43, alpha: 1).setFill()
NSBezierPath(roundedRect: box(278, 700, 214, 74), xRadius: 24, yRadius: 24).fill()

context.flushGraphics()
NSGraphicsContext.restoreGraphicsState()
let iconImage = NSImage(size: NSSize(width: 1024, height: 1024))
iconImage.addRepresentation(large)

let outputs: [(String, Int)] = [
    ("icon_16x16.png", 16), ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32), ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128), ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256), ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512), ("icon_512x512@2x.png", 1024),
]

for (name, size) in outputs {
    let target = bitmap(size: size)
    let targetContext = NSGraphicsContext(bitmapImageRep: target)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = targetContext
    targetContext.imageInterpolation = .high
    iconImage.draw(in: CGRect(x: 0, y: 0, width: size, height: size), from: .zero, operation: .copy, fraction: 1)
    targetContext.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    let data = target.representation(using: .png, properties: [:])!
    try data.write(to: iconset.appendingPathComponent(name), options: .atomic)
}

let output = assets.appendingPathComponent("app.icns")
let process = Process()
process.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
process.arguments = ["-c", "icns", iconset.path, "-o", output.path]
try process.run()
process.waitUntilExit()
guard process.terminationStatus == 0 else { throw NSError(domain: "iconutil", code: Int(process.terminationStatus)) }
