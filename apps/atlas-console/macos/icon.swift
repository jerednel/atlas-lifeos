// Renders Atlas's app icon (a green phosphor wireframe globe with an orbit on a dark CRT tile)
// to a 1024px PNG. build.sh turns it into AppIcon.icns. Usage: swift icon.swift out.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.dropFirst().first ?? "icon.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext
let green = NSColor(red: 0.24, green: 1, blue: 0.56, alpha: 1)

// Tile: macOS icon grid leaves ~100px margin; rounded square with a dark radial screen.
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let path = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)
ctx.addPath(path); ctx.setFillColor(NSColor(red: 0.04, green: 0.08, blue: 0.06, alpha: 1).cgColor); ctx.fillPath()
ctx.saveGState(); ctx.addPath(path); ctx.clip()
let screen = CGGradient(colorsSpace: nil, colors: [NSColor(red: 0.03, green: 0.2, blue: 0.1, alpha: 1).cgColor,
                                                   NSColor(red: 0.0, green: 0.03, blue: 0.015, alpha: 1).cgColor] as CFArray,
                        locations: [0, 1])!
ctx.drawRadialGradient(screen, startCenter: CGPoint(x: 512, y: 540), startRadius: 0,
                       endCenter: CGPoint(x: 512, y: 512), endRadius: 520, options: [])
// scanlines
ctx.setFillColor(NSColor(white: 0, alpha: 0.22).cgColor)
stride(from: tile.minY, to: tile.maxY, by: 8).forEach { ctx.fill(CGRect(x: tile.minX, y: $0, width: tile.width, height: 3)) }

// Globe
let c = CGPoint(x: 512, y: 520), R: CGFloat = 250, tilt: CGFloat = 0.38, rot: CGFloat = 0.5
func project(_ lat: CGFloat, _ lon: CGFloat) -> (CGPoint, CGFloat) {
  let x = cos(lat) * sin(lon + rot), y = sin(lat), z = cos(lat) * cos(lon + rot)
  let y2 = y * cos(tilt) - z * sin(tilt), z2 = y * sin(tilt) + z * cos(tilt)
  return (CGPoint(x: c.x + x * R, y: c.y + y2 * R), z2)
}
func stroke(_ pts: [(CGPoint, CGFloat)]) {
  for i in 1..<pts.count {
    let front = (pts[i - 1].1 + pts[i].1) / 2 > 0
    ctx.setStrokeColor(green.withAlphaComponent(front ? 1 : 0.22).cgColor)
    ctx.setLineWidth(front ? 9 : 5)
    ctx.move(to: pts[i - 1].0); ctx.addLine(to: pts[i].0); ctx.strokePath()
  }
}
ctx.setShadow(offset: .zero, blur: 28, color: green.withAlphaComponent(0.9).cgColor)
ctx.setLineCap(.round)
for k in -2...2 { stroke((0...64).map { project(CGFloat(k) * .pi / 6.5, CGFloat($0) / 64 * 2 * .pi) }) }
for k in 0..<12 { stroke((0...64).map { project(-.pi / 2 + CGFloat($0) / 64 * .pi, CGFloat(k) * .pi / 6) }) }
// orbit and satellite
ctx.saveGState(); ctx.translateBy(x: c.x, y: c.y); ctx.rotate(by: 0.35)
ctx.setStrokeColor(green.withAlphaComponent(0.6).cgColor); ctx.setLineWidth(6)
ctx.strokeEllipse(in: CGRect(x: -R * 1.4, y: -R * 0.42, width: R * 2.8, height: R * 0.84))
ctx.setFillColor(green.cgColor)
ctx.fillEllipse(in: CGRect(x: R * 1.4 * cos(0.6) - 18, y: R * 0.42 * sin(0.6) - 18, width: 36, height: 36))
ctx.restoreGState()
ctx.restoreGState()

NSGraphicsContext.current = nil
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
