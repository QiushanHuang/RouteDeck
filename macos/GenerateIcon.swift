import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

private func color(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(red: red, green: green, blue: blue, alpha: alpha)
}

private func icon(pixels: Int) -> CGImage? {
    guard let canvas = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                                 bytesPerRow: 0, space: colorSpace,
                                 bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    let scale = CGFloat(pixels) / 1024
    canvas.scaleBy(x: scale, y: scale)
    let tile = CGPath(roundedRect: CGRect(x: 108, y: 112, width: 808, height: 808),
                      cornerWidth: 174, cornerHeight: 174, transform: nil)

    canvas.saveGState()
    canvas.setShadow(offset: CGSize(width: 0, height: -17), blur: 34, color: color(0.04, 0.09, 0.12, 0.33))
    canvas.setFillColor(color(0.08, 0.18, 0.19))
    canvas.addPath(tile)
    canvas.fillPath()
    canvas.restoreGState()
    canvas.addPath(tile)
    canvas.clip()
    let gradient = CGGradient(colorsSpace: colorSpace,
                              colors: [color(0.18, 0.33, 0.33), color(0.06, 0.14, 0.17)] as CFArray,
                              locations: [0, 1])!
    canvas.drawLinearGradient(gradient, start: CGPoint(x: 156, y: 836),
                              end: CGPoint(x: 865, y: 146), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    canvas.setLineWidth(13)
    canvas.setLineCap(.round)
    let faint = color(0.7, 0.84, 0.85, 0.1)
    for y in [272, 515, 759] {
        canvas.setStrokeColor(faint)
        canvas.move(to: CGPoint(x: 256, y: y))
        canvas.addLine(to: CGPoint(x: 768, y: y))
        canvas.strokePath()
    }

    canvas.setLineWidth(65)
    canvas.setLineJoin(.round)
    canvas.setStrokeColor(color(0.47, 0.92, 0.84))
    canvas.move(to: CGPoint(x: 298, y: 512))
    canvas.addLine(to: CGPoint(x: 440, y: 512))
    canvas.addCurve(to: CGPoint(x: 678, y: 678),
                    control1: CGPoint(x: 570, y: 512), control2: CGPoint(x: 536, y: 678))
    canvas.addLine(to: CGPoint(x: 742, y: 678))
    canvas.strokePath()
    canvas.move(to: CGPoint(x: 666, y: 748))
    canvas.addLine(to: CGPoint(x: 742, y: 678))
    canvas.addLine(to: CGPoint(x: 666, y: 608))
    canvas.strokePath()

    canvas.setStrokeColor(color(0.98, 0.75, 0.42))
    canvas.move(to: CGPoint(x: 439, y: 512))
    canvas.addCurve(to: CGPoint(x: 660, y: 353),
                    control1: CGPoint(x: 555, y: 512), control2: CGPoint(x: 536, y: 353))
    canvas.addLine(to: CGPoint(x: 742, y: 353))
    canvas.strokePath()
    canvas.move(to: CGPoint(x: 666, y: 423))
    canvas.addLine(to: CGPoint(x: 742, y: 353))
    canvas.addLine(to: CGPoint(x: 666, y: 283))
    canvas.strokePath()
    canvas.setFillColor(color(0.90, 0.98, 0.96))
    canvas.fillEllipse(in: CGRect(x: 244, y: 457, width: 110, height: 110))
    return canvas.makeImage()
}

let destination = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
for size in [16, 32, 128, 256, 512] {
    for density in [1, 2] {
        let suffix = density == 2 ? "@2x" : ""
        let file = destination.appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        guard let image = icon(pixels: size * density),
              let output = CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            fatalError("无法创建图标")
        }
        CGImageDestinationAddImage(output, image, nil)
        precondition(CGImageDestinationFinalize(output))
    }
}
