import SwiftUI
import VisionKit

struct SignIn: View {
  @EnvironmentObject var hub: Hub
  @Environment(\.verticalSizeClass) private var height
  @State private var address = ""
  @State private var scanning = false
  @State private var health: Health?
  @State private var name = ""
  @State private var handle = ""
  @State private var password = ""
  @State private var invite = ""
  @State private var preview: InvitationPreview?
  @State private var signInHint = false
  @State private var group = ""
  @State private var setup = ""
  @State private var registering = false
  @State private var working = false
  @FocusState private var addressFocused: Bool
  @FocusState private var passwordFocused: Bool
  private var creating: Bool { registering || health?.needsSetup == true }
  private var ready: Bool {
    !working && !handle.isEmpty && !password.isEmpty && (!creating || (password.count >= 10 && !name.isEmpty))
  }
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 15) {
          if health == nil {
            if height != .compact {
              Glow().accessibilityHidden(true).frame(height: 208)
              Text(localCopy("Your people,\nin one place")).font(
                .system(.largeTitle, design: .default, weight: .medium)
              ).tracking(-1.3)
            }
            Text(
              localCopy("Paste a link or enter a server address.")
            ).foregroundStyle(Color.quiet)
            entry(localCopy("Server or invitation"), value: $address, kind: .URL).keyboardType(.URL).focused(
              $addressFocused
            ).onSubmit { connect() }
            Primary(localCopy("Continue"), system: "arrow.right") { connect() }.disabled(
              working || address.isEmpty)
            if DataScannerViewController.isSupported {
              Button(localCopy("Scan a code"), systemImage: "qrcode.viewfinder") { scanning = true }
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            CinemaButton()
            #if targetEnvironment(simulator)
              Button(Credential.fixture ? localCopy("Local test server") : localCopy("Connect to Corona on this Mac")) {
                address = Credential.fixture ? "http://127.0.0.1:7480" : "http://127.0.0.1:7474"
                connect()
              }.frame(maxWidth: .infinity, minHeight: 44)
            #endif
          } else if let health {
            Button {
              self.health = nil
              password = ""
              invite = ""
              preview = nil
              signInHint = false
            } label: {
              Label(Service(origin: address).endpoint, systemImage: "chevron.left").lineLimit(1)
            }
            Text(
              health.demo
                ? localCopy("Explore Corona")
                : health.needsSetup
                  ? localCopy("Start a space") : registering ? localCopy("Join the group") : localCopy("Welcome back")
            ).font(.largeTitle.bold())
            if health.demo {
              Glow().frame(height: 220).accessibilityHidden(true)
              Text(localCopy("Try a sample group. Changes disappear when the demo server stops."))
                .foregroundStyle(Color.quiet)
              Primary(localCopy("Open demo"), system: "arrow.right") { authenticate(demo: true) }
            } else {
              if signInHint && !creating {
                Text(
                  localCopy("Already joined? Sign in with your existing account. Otherwise, ask for a new invitation.")
                )
                .font(.footnote).foregroundStyle(Color.quiet)
              }
              if creating {
                if health.setupCodeRequired { entry(localCopy("Server setup code"), value: $setup) }
                if health.needsSetup {
                  entry(localCopy("Space name"), value: $group)
                } else {
                  entry(localCopy("Invitation code"), value: $invite)
                }
                entry(localCopy("Your name"), value: $name, kind: .name)
              }
              entry(localCopy("Handle"), value: $handle, kind: Credential.fixture ? nil : .username)
              SecureField(creating ? localCopy("Passphrase, 10+ characters") : localCopy("Passphrase"), text: $password)
                .focused($passwordFocused)
                // Disposable simulator credentials must stay out of Passwords.
                .textContentType(Credential.fixture ? .oneTimeCode : (creating ? .newPassword : .password))
                .submitLabel(.go)
                .onSubmit { if ready { authenticate(demo: false) } }
                .padding()
                .background(Color.raised, in: RoundedRectangle(cornerRadius: 15))
              if creating && !password.isEmpty && password.count < 10 {
                Text(localCopy("Use at least 10 characters.")).font(.footnote).foregroundStyle(Color.coronaPearl)
              }
              Primary(creating ? localCopy("Create account") : localCopy("Sign in"), system: "arrow.right") {
                authenticate(demo: false)
              }
              .disabled(!ready)
              if !health.needsSetup {
                Button(registering ? localCopy("I already have an account") : localCopy("Use an invitation")) {
                  registering.toggle()
                }.frame(maxWidth: .infinity, minHeight: 44)
              }
            }
          }
          if working { ProgressView().frame(maxWidth: .infinity) }
        }.frame(maxWidth: 510, alignment: .leading).padding(24).frame(maxWidth: .infinity)
      }.background(Color.coal).scrollDismissesKeyboard(.interactively)
        .toolbar { ToolbarItem(placement: .principal) { Brand().fixedSize() } }
        .sheet(isPresented: $scanning) {
          NavigationStack {
            CodeReader(
              found: { value in
                address = value
                scanning = false
                connect()
              },
              cancelled: {
                scanning = false
                hub.error = localCopy("Camera unavailable. Paste the connection code instead.")
              }
            ).navigationTitle(localCopy("Scan a Corona code")).navigationBarTitleDisplayMode(.inline)
              .toolbar { Button(localCopy("Cancel")) { scanning = false } }
          }
        }
    }
  }
  func entry(_ title: String, value: Binding<String>, kind: UITextContentType? = nil) -> some View {
    TextField(title, text: value).textInputAutocapitalization(.never).autocorrectionDisabled()
      .textContentType(kind)
      .padding().background(Color.raised, in: RoundedRectangle(cornerRadius: 15))
  }
  func connect() {
    guard !working else { return }
    working = true
    addressFocused = false
    hub.run {
      defer { working = false }
      let (origin, code) = try Service.address(address)
      let client = Service(origin: origin)
      let status: Health = try await client.fetch("/status")
      guard status.name == "Corona" else { throw AppIssue(localCopy("Check the server address.")) }
      let canJoin = !status.needsSetup && !status.demo
      let pending = canJoin ? try await client.previewInvitation(code) : nil
      address = origin
      invite = pending?.code ?? ""
      preview = pending
      signInHint = canJoin && !code.isEmpty && pending == nil
      health = status
      registering = pending != nil
      #if targetEnvironment(simulator)
        if Credential.fixture, origin == "http://127.0.0.1:7480", status.demo,
          let local = status.localTest,
          !local.isEmpty
        {
          address = try Service.address(local).0
        }
      #endif
    }
  }
  func authenticate(demo: Bool) {
    guard !working else { return }
    passwordFocused = false
    let ticket = invite.trimmingCharacters(in: .whitespacesAndNewlines)
    let register = creating && !demo
    let path = demo ? "/demo" : register ? "/register" : "/login"
    let fields = [
      "name": name, "handle": handle, "password": password, "space": group,
      "invite": register ? ticket : "", "setup": register ? setup : "",
    ]
    working = true
    hub.run { [address, preview] in
      defer { working = false }
      try await hub.signIn(address, path: path, fields: fields)
      if !register && !demo && !ticket.isEmpty {
        try await hub.joinAfterSignIn(ticket, preview: preview)
      }
    }
  }
}
