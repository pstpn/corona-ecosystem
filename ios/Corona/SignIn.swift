import SwiftUI
import VisionKit

struct SignIn: View {
  private struct Probe: Equatable {
    let id = UUID()
    let address: String
  }

  @EnvironmentObject var hub: Hub
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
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
  @State private var probe: Probe?
  @State private var connectionIssue: String?
  @FocusState private var addressFocused: Bool
  @FocusState private var passwordFocused: Bool
  private var creating: Bool { registering || health?.needsSetup == true }
  private var ready: Bool {
    !working && !handle.isEmpty && !password.isEmpty && (!creating || (password.count >= 10 && !name.isEmpty))
  }
  @ViewBuilder private var artwork: some View {
    if height != .compact && !type.isAccessibilitySize {
      let fraction: CGFloat = type > .xLarge ? 0.16 : 0.28
      Glow().accessibilityHidden(true)
        .containerRelativeFrame(.vertical) { available, _ in
          min(208, available * fraction)
        }
    }
  }
  private var serverField: some View {
    let title = localCopy("Server or invitation")
    let separateLabel = type >= .xLarge
    return VStack(alignment: .leading, spacing: CoronaStyle.compact) {
      if separateLabel {
        Text(title).font(.subheadline.weight(.medium))
          .fixedSize(horizontal: false, vertical: true).accessibilityHidden(true)
      }
      entry(separateLabel ? "" : title, value: $address, kind: .URL)
        .accessibilityLabel(title).keyboardType(.URL).focused($addressFocused).onSubmit { connect() }
    }
  }
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: type > .xLarge ? CoronaStyle.compact : 15) {
          if health == nil {
            artwork
            if height != .compact && type <= .xLarge {
              Text(localCopy("Your people,\nin one place")).font(
                .system(.largeTitle, design: .default, weight: .medium)
              ).tracking(-1.3)
            }
            serverField
            if let connectionIssue {
              Text(connectionIssue).font(.subheadline).foregroundStyle(Color.bloom)
                .fixedSize(horizontal: false, vertical: true)
            }
            if probe != nil {
              let layout =
                type > .xLarge
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.compact))
                : AnyLayout(HStackLayout(spacing: CoronaStyle.compact))
              layout {
                HStack(spacing: CoronaStyle.compact) {
                  ProgressView()
                  Text(localCopy("Connecting…")).foregroundStyle(Color.quiet)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                Button(localCopy("Cancel")) {
                  probe = nil
                  addressFocused = true
                }.keyboardShortcut(.cancelAction).buttonStyle(TouchFeedback(rays: false))
              }
              .padding(.horizontal, CoronaStyle.gap).frame(minHeight: 52)
              .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
            } else {
              Primary(localCopy(connectionIssue == nil ? "Continue" : "Try again"), system: "arrow.right") { connect() }
                .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if DataScannerViewController.isSupported {
              Button {
                probe = nil
                scanning = true
              } label: {
                Label(localCopy("Scan a code"), systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
              }.buttonStyle(TouchFeedback())
            }
            CinemaButton()
            #if targetEnvironment(simulator)
              Button {
                address = Credential.fixture ? "http://127.0.0.1:7480" : "http://127.0.0.1:7474"
                connect()
              } label: {
                Text(Credential.fixture ? localCopy("Local test server") : localCopy("Connect to Corona on this Mac"))
                  .frame(maxWidth: .infinity)
              }.buttonStyle(TouchFeedback())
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
                .truncationMode(.middle)
            }
            .buttonStyle(TouchFeedback()).disabled(working)
            if health.demo {
              if height != .compact && type <= .xLarge {
                Text(localCopy("Explore Corona")).font(.largeTitle.bold())
              }
              artwork
              Text(localCopy("Try a sample group. Changes disappear when the demo server stops."))
                .font(.subheadline).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
              Primary(localCopy("Open demo"), system: "arrow.right") { authenticate(demo: true) }
                .disabled(working)
            } else {
              Text(
                health.needsSetup
                  ? localCopy("Start a space") : registering ? localCopy("Join the group") : localCopy("Welcome back")
              ).font(.largeTitle.bold())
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
                Button {
                  registering.toggle()
                } label: {
                  Text(registering ? localCopy("I already have an account") : localCopy("Use an invitation"))
                    .frame(maxWidth: .infinity)
                }.buttonStyle(TouchFeedback()).disabled(working)
              }
            }
          }
          if working { ProgressView().frame(maxWidth: .infinity) }
        }.frame(maxWidth: 510, alignment: .leading).padding(24).frame(maxWidth: .infinity)
      }.background(Color.coal).scrollDismissesKeyboard(.interactively)
        .onChange(of: address) { _, value in
          if let probe, probe.address != value { self.probe = nil }
          connectionIssue = nil
        }
        .task(id: probe) {
          if let probe { await inspect(probe) }
        }
        .toolbar { ToolbarItem(placement: .principal) { Brand().fixedSize() } }
        .sheet(isPresented: $scanning) {
          NavigationStack {
            CodeReader(
              found: { value in
                guard scanning else { return }
                address = value
                scanning = false
                connect()
              },
              cancelled: {
                guard scanning else { return }
                scanning = false
                hub.error = localCopy("Camera unavailable. Paste the connection code instead.")
              }
            ).navigationTitle(localCopy("Scan a Corona code")).navigationBarTitleDisplayMode(.inline)
              .toolbar { Button(localCopy("Cancel")) { scanning = false }.keyboardShortcut(.cancelAction) }
          }
        }
    }
  }
  func entry(_ title: String, value: Binding<String>, kind: UITextContentType? = nil) -> some View {
    TextField(title, text: value, prompt: Text(title).foregroundStyle(Color.quiet))
      .textInputAutocapitalization(.never).autocorrectionDisabled()
      .textContentType(kind)
      .padding().background(Color.raised, in: RoundedRectangle(cornerRadius: 15))
  }
  func connect() {
    guard !working, !address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      probe?.address != address
    else { return }
    addressFocused = false
    connectionIssue = nil
    probe = Probe(address: address)
  }

  // Only the read-only server check is replaceable. Account creation and
  // sign-in still submit once and retain their fields on an error.
  private func inspect(_ request: Probe) async {
    defer { if probe == request { probe = nil } }
    do {
      let (origin, code) = try Service.address(request.address)
      let client = Service(origin: origin)
      let status: Health = try await client.fetch("/status")
      guard !Task.isCancelled, probe == request, address == request.address else { return }
      guard status.name == "Corona" else { throw AppIssue(localCopy("Check the server address.")) }
      let canJoin = !status.needsSetup && !status.demo
      let pending = canJoin ? try await client.previewInvitation(code) : nil
      guard !Task.isCancelled, probe == request, address == request.address else { return }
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
    } catch {
      guard !Task.isCancelled, probe == request, address == request.address else { return }
      let message =
        (error as? AppIssue)?.errorDescription
        ?? localCopy("Connection interrupted. Check your server and try again.")
      connectionIssue = message
      AccessibilityNotification.Announcement(message).post()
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
