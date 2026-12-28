import SwiftUI

// Generated from kit/tokens.json by scripts/design.mjs.
extension Color {
  static let coronaPearl = Color(red: 229 / 255, green: 233 / 255, blue: 244 / 255)
  static let coronaBeam = Color(red: 146 / 255, green: 157 / 255, blue: 181 / 255)
  static let coal = Color(red: 9 / 255, green: 9 / 255, blue: 14 / 255)
  static let raised = Color(red: 25 / 255, green: 27 / 255, blue: 34 / 255)
  static let quiet = Color(red: 187 / 255, green: 193 / 255, blue: 206 / 255)
  static let lagoon = Color(red: 131 / 255, green: 207 / 255, blue: 255 / 255)
  static let fern = Color(red: 105 / 255, green: 228 / 255, blue: 183 / 255)
  static let bloom = Color(red: 255 / 255, green: 157 / 255, blue: 175 / 255)
  static let iris = Color(red: 164 / 255, green: 175 / 255, blue: 255 / 255)
  static let products: [Color] = [.coronaPearl, .lagoon, .fern, .bloom, .iris]
}

enum CoronaStyle {
  static let compact: CGFloat = 8
  static let gap: CGFloat = 12
  static let inset: CGFloat = 20
  static let section: CGFloat = 32
  static let radius: CGFloat = 14
  static let radiusSmall: CGFloat = 10
  static let radiusLarge: CGFloat = 20
  static let minimumTarget: CGFloat = 44
  static let response: Double = 0.16
  static let transition: Double = 0.24
  static let settle: Double = 0.39
}
// End of shared styles.

// Factor the angle and strand terms before tracing the ring. A frame needs
// one set of trigonometric samples per column and strand, not per vertex.
private struct FilamentColumn {
  let x, y, radius, depth: Double
  let radial: SIMD8<Double>
  let detail: SIMD2<Double>
  let height: SIMD4<Double>

  init(_ a: Double, time t: Double, energy: Double) {
    x = cos(a)
    y = sin(a)
    let b = a - 0.24 * t
    let twist = 2 * a + 0.65 * sin(3 * b) + 0.7 * cos(b + 0.9 * t)
    let swell = 0.77 + 0.28 * sin(3 * a - 0.61 * t + 1) + 0.19 * sin(5 * a + 0.45 * t) + 0.06 * sin(9 * a - t)
    let width = (0.28 - 0.13 * energy) * swell
    radius = 0.81 + 0.055 * sin(3 * b + 0.5) + 0.047 * cos(2 * a + t * 0.4) + 0.036 * sin(5 * a + t * 0.5)
    depth = 0.18 * cos(2 * a - 0.5 * t)
    let third = 3 * twist + 4 * a + t
    let fifth = 5 * twist - 3 * a - t
    radial = SIMD8(
      0.8 * width * cos(twist), -0.8 * width * sin(twist),
      0.23 * width * sin(third), 0.23 * width * cos(third),
      0.17 * width * sin(fifth), 0.17 * width * cos(fifth),
      0.025 * sin(9 * a + t), 0.025 * cos(9 * a + t))
    detail = SIMD2(0.018 * cos(13 * a - t), -0.018 * sin(13 * a - t))
    height = SIMD4(width * sin(twist), width * cos(twist), 0.06 * sin(5 * a + t), 0.06 * cos(5 * a + t))
  }
}

private struct RingMotion {
  var changed = Date()
  var phase = 0.48
  var power = 0.0
  var down = false
  var releaseHue = 0.61

  func hue(_ now: Date) -> Double {
    guard down else { return releaseHue }
    let cycle = max(0, now.timeIntervalSince(changed)) / 2.35
    let stops = [0.575, 0.45, 0.726, 0.932, 0.575]
    let n = Int(cycle) % 4
    let f = cycle - floor(cycle)
    return stops[n] + (stops[n + 1] - stops[n]) * f * f * (3 - 2 * f)
  }

  func sample(_ now: Date) -> (Double, Double, Double) {
    let dt = max(0, now.timeIntervalSince(changed))
    let goal = down ? 1.0 : 0.0
    let strength = goal + (power - goal) * exp(-3.2 * dt)
    let integral = goal * dt + (power - strength) / 3.2
    return (phase + dt * 0.27 + integral * 0.46, strength, down ? 0 : power * exp(-3.05 * dt))
  }

  mutating func press(_ active: Bool) {
    guard active != down else { return }
    let now = Date()
    (phase, power, _) = sample(now)
    if !active { releaseHue = hue(now) }
    changed = now
    down = active
  }
}

struct Glow: View {
  @Environment(\.accessibilityReduceMotion) var reduced
  @Environment(\.scenePhase) var phase
  @State private var motion = RingMotion()
  @State private var visible = false
  var active = true

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 26, paused: reduced || phase != .active || !visible || !active)) {
      timeline in
      let (time, power, pulse) = reduced ? (0.48, 0.0, 0.0) : motion.sample(timeline.date)
      let held = max(0, timeline.date.timeIntervalSince(motion.changed))
      let hue = reduced ? 0.575 : motion.hue(timeline.date)
      let tint = motion.down ? (reduced ? 1.0 : 1 - 0.54 * exp(-12 * held)) : min(1, power)
      Canvas(rendersAsynchronously: true) { context, size in
        Self.draw(&context, size: size, t: time, power: power, pulse: pulse, hue: hue, tint: tint)
      }
    }
    .frame(maxWidth: .infinity)
    .mask {
      let stops: [Gradient.Stop] = [
        .init(color: .clear, location: 0), .init(color: .white, location: 0.11), .init(color: .white, location: 0.89),
        .init(color: .clear, location: 1),
      ]
      LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom)
        .mask(LinearGradient(stops: stops, startPoint: .leading, endPoint: .trailing))
    }
    .contentShape(Rectangle())
    .onLongPressGesture(
      minimumDuration: .infinity, maximumDistance: 26, perform: {}, onPressingChanged: { motion.press($0) }
    )
    .onAppear { visible = true }
    .onDisappear {
      visible = false
      motion.press(false)
    }
    .onChange(of: phase) { _, next in if next != .active { motion.press(false) } }
  }

  private static func draw(
    _ ctx: inout GraphicsContext, size: CGSize, t: Double, power: Double, pulse: Double, hue: Double, tint: Double
  ) {
    let scale = min(size.width * 0.36, size.height * 0.423) * (1 - 0.17 * power + 0.17 * pulse)
    guard scale > 0 else { return }
    let center = CGPoint(x: size.width / 2, y: size.height / 2)
    let tau = Double.pi * 2
    let angle = 0.70 + 0.085 * sin(t * 0.4)
    let tiltC = cos(angle)
    let tiltS = sin(angle)
    let spin = 0.165 + 0.075 * cos(0.23 * t)
    let spinC = cos(spin)
    let spinS = sin(spin)
    let ink = Color(hue: 0.61 + (hue - 0.61) * tint, saturation: 0.25 + 0.56 * tint, brightness: 1)
    let steps = 184
    let strands = min(295, max(192, Int(size.height * 1.28)))
    let columns = (0...steps).map { FilamentColumn(Double($0) * tau / Double(steps), time: t, energy: power) }
    ctx.blendMode = .plusLighter
    ctx.fill(
      Path(
        ellipseIn: CGRect(
          x: center.x - 1.42 * scale, y: center.y - 1.18 * scale, width: 2.84 * scale, height: 2.36 * scale)),
      with: .radialGradient(
        Gradient(colors: [.clear, ink.opacity(0.14), .clear]), center: center, startRadius: scale * 0.23,
        endRadius: scale * 1.16))
    var bloom = Path()
    var dust = Path()
    var points = [CGPoint](repeating: .zero, count: steps + 1)
    for i in 0..<strands {
      let v = Double(i) * tau / Double(strands) + t * 0.42
      let fuzz = sin(Double(i) * 239.03)
      let offset = (0.013 + 0.035 * pow(fuzz, 8)) * fuzz
      let radial = SIMD8(cos(v), sin(v), cos(3 * v), sin(3 * v), cos(5 * v), sin(5 * v), cos(6 * v), sin(6 * v))
      let detail = SIMD2(cos(9 * v), sin(9 * v))
      let depth = SIMD4(cos(v), sin(v), cos(4 * v), sin(4 * v))
      for j in columns.indices {
        let c = columns[j]
        let r = c.radius + (c.radial * radial).sum() + (c.detail * detail).sum() + offset
        let z = c.depth + (c.height * depth).sum()
        let x = r * c.x
        let y = r * c.y * tiltC - z * tiltS
        let k = scale / (1 - 0.21 * (r * c.y * tiltS + z * tiltC))
        let p = CGPoint(x: center.x + (spinC * x - spinS * y) * k, y: center.y - (spinS * x + spinC * y) * k)
        points[j] = p
        if i % 3 == 0 && j % 13 == 0 {
          let phase = (Double(i * 101 + j * 67) * 0.0093 + t * 0.078).truncatingRemainder(dividingBy: 1)
          let d = scale * (0.085 + phase * phase * 0.44)
          let side = 0.42 + phase * phase * 0.83
          dust.addEllipse(
            in: CGRect(x: p.x + fuzz * d, y: p.y + sin(v + Double(j) * 7 + t) * d, width: side, height: side))
        }
      }
      var strand = Path()
      strand.addLines(points)
      ctx.stroke(
        strand, with: .color(ink.opacity((0.097 + 0.043 * fuzz) * (1 + 0.65 * power + 0.42 * pulse))), lineWidth: 0.36)
      if i % 4 == 0 { bloom.addPath(strand) }
    }
    ctx.drawLayer { glow in
      glow.addFilter(.blur(radius: 4.5))
      glow.stroke(bloom, with: .color(ink.opacity(0.22)), lineWidth: 2.3)
    }
    ctx.fill(dust, with: .color(ink.opacity(0.53)))
  }
}

// The same 16 curved segments as the app and document marks.
struct CoronaMark: View {
  var body: some View {
    Canvas { context, size in
      let radius = min(size.width, size.height) * 0.49
      context.translateBy(x: size.width / 2, y: size.height / 2)
      func point(_ ratio: CGFloat, _ angle: CGFloat) -> CGPoint {
        let a = (angle - 86) * .pi / 180
        return CGPoint(x: radius * ratio * cos(a), y: radius * ratio * sin(a))
      }
      for i in 0..<16 {
        var path = Path()
        path.move(to: point(0.54, 0))
        path.addQuadCurve(to: point(1, 28), control: point(0.77, 5))
        path.addQuadCurve(to: point(0.974, 43), control: point(1, 35))
        path.addQuadCurve(to: point(0.54, 19), control: point(0.77, 21))
        path.addQuadCurve(to: point(0.54, 0), control: point(0.528, 11))
        context.fill(path, with: .color(i < 8 ? Color.coronaPearl : Color.coronaBeam))
        context.rotate(by: .degrees(22.5))
      }
    }.accessibilityHidden(true)
  }
}
func localCopy(_ text: String) -> String {
  NSLocalizedString(text, tableName: "Localizable", bundle: .main, value: text, comment: "")
}
func memberCount(_ n: Int) -> String {
  if Locale.preferredLanguages.first?.hasPrefix("ru") == true {
    let suffix =
      n % 10 == 1 && n % 100 != 11
      ? "участник" : (2...4).contains(n % 10) && !(12...14).contains(n % 100) ? "участника" : "участников"
    return String(n) + " " + suffix
  }
  return String(n) + (n == 1 ? " member" : " members")
}
