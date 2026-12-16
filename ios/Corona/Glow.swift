import SwiftUI

extension Color {
  static let coronaPearl = Color(red: 229 / 255, green: 233 / 255, blue: 244 / 255)
  static let coronaBeam = Color(red: 146 / 255, green: 157 / 255, blue: 181 / 255)
  static let coal = Color(red: 9 / 255, green: 9 / 255, blue: 14 / 255)
  static let raised = Color(red: 25 / 255, green: 27 / 255, blue: 34 / 255)
  static let quiet = Color(red: 187 / 255, green: 193 / 255, blue: 206 / 255)
}

/// The same closed paths as the desktop sculpture, sampled at phone resolution.
struct Glow: View {
  @Environment(\.accessibilityReduceMotion) var reduced
  @Environment(\.scenePhase) var phase
  @State private var started = Date()
  @State private var energy = 0.0
  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 25, paused: reduced || phase != .active)) {
      timeline in
      let time = reduced ? 0.6 : timeline.date.timeIntervalSince(started) * 0.43
      Canvas(rendersAsynchronously: true) { context, size in
        let t = time
        let scale = min(size.width * 0.39, size.height * 0.465)
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let tilt = 0.6 + 0.1 * sin(t * 0.4)
        context.blendMode = .plusLighter
        context.fill(
          Path(
            ellipseIn: CGRect(
              x: center.x - scale * 1.35, y: center.y - scale, width: scale * 2.7, height: scale * 2
            )),
          with: .radialGradient(
            Gradient(colors: [.clear, Color.coronaPearl.opacity(0.13), .clear]), center: center,
            startRadius: scale * 0.36, endRadius: scale * 1.12))
        var filaments = Path()
        for i in 0..<234 {
          let v = Double(i) * 2 * Double.pi / 234 + t * 0.42
          let fuzz = sin(Double(i) * 239.03)
          var strand = Path()
          for j in 0...176 {
            let a = Double(j) * 2 * Double.pi / 176
            let b = a - 0.24 * t
            let wave = v + 2 * a + 0.65 * sin(3 * b) + 0.7 * cos(b + 0.9 * t)
            let swell = 0.77 + 0.28 * sin(3 * a - 0.61 * t + 1) + 0.19 * sin(5 * a + 0.45 * t)
            let w = (0.28 - energy * 0.12) * swell
            var r = 0.81 + 0.055 * sin(3 * b + 0.5) + 0.047 * cos(2 * a + t * 0.4)
            r += 0.036 * sin(5 * a + t * 0.5)
            r += w * (0.8 * cos(wave) + 0.23 * sin(3 * wave + 4 * a + t))
            r += w * 0.17 * sin(5 * wave - 3 * a - t)
            r += 0.025 * sin(9 * a + 6 * v + t) + 0.018 * cos(13 * a + 9 * v - t) + 0.013 * fuzz
            let z = w * sin(wave) + 0.18 * cos(2 * a - 0.5 * t) + 0.06 * sin(5 * a + v * 4 + t)
            let xx = r * cos(a)
            let yy = r * sin(a) * cos(tilt) - z * sin(tilt)
            let k =
              scale * (1 - 0.16 * energy) / (1 - 0.21 * (r * sin(a) * sin(tilt) + z * cos(tilt)))
            let point = CGPoint(
              x: center.x + (0.899 * xx - 0.438 * yy) * k,
              y: center.y - (0.438 * xx + 0.899 * yy) * k)
            if j == 0 { strand.move(to: point) } else { strand.addLine(to: point) }
            if j % 19 == 0 && i % 4 == 0 {
              let particle = CGRect(
                x: point.x + fuzz * 21, y: point.y + sin(a * 14 + v + t) * 18, width: 0.9,
                height: 0.9)
              context.fill(Path(ellipseIn: particle), with: .color(Color.coronaPearl.opacity(0.65)))
            }
          }
          let color = Color(red: 0.67 + 0.07 * sin(v * 4), green: 0.76, blue: 0.96)
          context.stroke(strand, with: .color(color.opacity(0.125 + 0.049 * fuzz)), lineWidth: 0.53)
          if i % 3 == 0 { filaments.addPath(strand) }
        }
        context.drawLayer { layer in
          layer.addFilter(.blur(radius: 4))
          layer.stroke(
            filaments, with: .color(Color(red: 0.48, green: 0.59, blue: 0.81).opacity(0.23)),
            lineWidth: 2.6)
        }
      }
    }.frame(maxWidth: .infinity).contentShape(Rectangle())
      .onLongPressGesture(
        minimumDuration: 0.1, perform: {},
        onPressingChanged: { active in
          if !reduced { energy = active ? 1 : 0 }
        })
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
