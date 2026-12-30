import SwiftUI

struct Panel: View {
  @EnvironmentObject var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let route: Sheet
  @State private var name = ""
  @State private var details = ""
  @State private var place = ""
  @State private var code = ""
  @State private var auth = ""
  @State private var start = Date().addingTimeInterval(3600)
  @State private var end = Date().addingTimeInterval(7200)
  @State private var waiting = false
  @State private var copiedInvite = false
  @State private var copyCount = 0
  @State private var confirm = false
  @State private var transcription = false
  @State private var initialized = false
  @State private var removal: Member?
  @Environment(\.dismiss) var dismiss
  private var heights: Set<PresentationDetent> {
    if type.isAccessibilitySize { return [.large] }
    switch route {
    case .member, .invite, .link, .channel, .join: return [.medium, .large]
    default: return [.large]
    }
  }
  private var dismissLabel: String {
    switch route {
    case .editGroup, .plan, .space, .channel, .join: return localCopy("Cancel")
    default: return localCopy("Done")
    }
  }
  var title: String {
    switch route {
    case .account: return localCopy("Account")
    case .invite, .link: return localCopy("Invite someone")
    case .join: return localCopy("Join a space")
    case .members: return localCopy("Members")
    case .member: return localCopy("Member")
    case .space: return localCopy("New space")
    case .channel: return localCopy("New channel")
    case .event: return localCopy("Event")
    case .plan: return localCopy("New event")
    case .editGroup: return localCopy("Space settings")
    case .share: return localCopy("Share")
    }
  }
  func save(_ body: @escaping @MainActor (Int) async throws -> Void) {
    guard !waiting else { return }
    let screen = h.screenRevision
    waiting = true
    h.run {
      defer { waiting = false }
      guard h.screenRevision == screen else { return }
      try await body(screen)
      // Dismissing and reopening the same form starts a different edit.
      if h.screenRevision == screen { h.sheet = nil }
    }
  }
  var body: some View {
    NavigationStack {
      Form {
        content
        if waiting { ProgressView() }
      }.scrollContentBackground(.hidden).background(Color.coal)
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .toolbar { Button(dismissLabel) { dismiss() }.keyboardShortcut(.cancelAction) }
        .alert(
          "Corona",
          isPresented: Binding(
            get: { h.error != nil }, set: { if !$0 { Task { @MainActor in h.error = nil } } })
        ) {
          Button("OK") {}
        } message: {
          Text(h.error ?? "")
        }
    }
    .presentationDetents(heights)
    .presentationDragIndicator(.visible)
    .fullScreenCover(isPresented: $transcription) { SpeechPreferences() }
    .onAppear {
      guard !initialized else { return }
      initialized = true
      switch route {
      case .plan:
        if h.tab == 3, let day = h.context.day,
          let evening = Calendar.current.date(bySettingHour: 18, minute: 0, second: 0, of: day)
        {
          start = evening
          end = evening.addingTimeInterval(3600)
        }
      case .editGroup:
        name = h.group?.space.name ?? ""
        details = h.group?.space.about ?? ""
      case .account: name = h.person?.name ?? ""
      default: break
      }
    }
  }
  @ViewBuilder var content: some View {
    switch route {
    case .account:
      AlertSettings()
      Button {
        transcription = true
      } label: {
        HStack {
          Label(localCopy("Transcription"), systemImage: "text.alignleft")
          Spacer()
          Image(systemName: "chevron.forward").font(.footnote.weight(.semibold))
            .foregroundStyle(.tertiary).accessibilityHidden(true)
        }
      }
      Section(localCopy("Server")) {
        Text(h.api.endpoint).textSelection(.enabled)
        Text("@" + (h.person?.handle ?? ""))
      }
      Section(localCopy("Display name")) {
        TextField(localCopy("Full name"), text: $name)
        Button(localCopy("Save name")) {
          save { _ in try await h.updateName(name) }
        }
      }
      Button(localCopy("Sign out"), role: .destructive) { confirm = true }
        .confirmationDialog(localCopy("Sign out?"), isPresented: $confirm, titleVisibility: .visible) {
          Button(localCopy("Sign out"), role: .destructive) { h.logout() }
        }
    case .join:
      TextField(localCopy("Invitation link or code"), text: $code).textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      Button(localCopy("Join space")) {
        save { screen in
          var raw = code.trimmingCharacters(in: .whitespacesAndNewlines)
          if raw.contains("://") {
            let (origin, value) = try Service.address(raw)
            guard origin == h.api.origin else {
              throw AppIssue(localCopy("Sign in on the server that sent this invitation."))
            }
            raw = value
          }
          let space: NewID = try await h.api.fetch("/join", "POST", ["invite": raw])
          guard h.screenRevision == screen else { return }
          h.sheet = nil
          try await h.reload(space.id)
        }
      }
    case .space, .editGroup:
      TextField(localCopy("Space name"), text: $name)
      TextField(localCopy("Description"), text: $details, axis: .vertical).lineLimit(2...5)
      Button(localCopy("Save space")) {
        save { screen in
          if case .editGroup = route {
            try await h.api.send(
              h.base, ["name": name, "about": details, "color": h.group?.space.color ?? 0],
              method: "PATCH")
            if h.screenRevision == screen { try await h.reload() }
          } else {
            let space: NewID = try await h.api.fetch(
              "/spaces", "POST", ["name": name, "about": details, "color": h.groups.count % 6])
            if h.screenRevision == screen { try await h.reload(space.id) }
          }
        }
      }
    case .channel:
      TextField(localCopy("Channel name"), text: $name)
      Text(localCopy("All members of this space can read the channel.")).font(.footnote).foregroundStyle(
        Color.quiet)
      Button(localCopy("Create channel")) {
        save { screen in
          let room: NewID = try await h.api.fetch(h.base + "/rooms", "POST", ["name": name])
          guard h.screenRevision == screen else { return }
          try await h.reload()
          guard h.screenRevision == screen else { return }
          h.sheet = nil
          h.showRoom(room.id)
        }
      }
    case .members:
      members
    case .member(let person):
      HStack(spacing: CoronaStyle.gap) {
        Avatar(name: person.name, id: person.id, size: 48)
        VStack(alignment: .leading, spacing: 2) {
          Text(person.name).font(.headline)
          Text("@" + person.handle).font(.subheadline).foregroundStyle(Color.quiet)
        }
      }
      Button(localCopy("Open chat"), systemImage: "bubble.left") {
        save { _ in try await h.openDirect(person.id) }
      }.disabled(waiting)
    case .invite:
      Text(
        localCopy("New members can read this space’s history. Each link works once and expires in seven days.")
      )
      Button(localCopy("Create invitation link")) {
        save { screen in
          let ticket: Ticket = try await h.api.fetch(h.base + "/invites", "POST", [:])
          guard h.screenRevision == screen else { return }
          h.sheet = .link(h.api.invitationBase + "#" + ticket.invite)
        }
      }
    case .link(let link):
      Label(
        link.hasPrefix("corona://") ? localCopy("Wi-Fi invitation") : localCopy("Invitation ready"), systemImage: "link"
      )
      ShareLink(item: link)
      Button {
        UIPasteboard.general.string = link
        copiedInvite = true
        copyCount += 1
      } label: {
        Label(
          localCopy(copiedInvite ? "Copied" : "Copy invite"),
          systemImage: copiedInvite ? "checkmark" : "doc.on.doc")
      }
      .sensoryFeedback(.success, trigger: copyCount)
      .task(id: copyCount) {
        guard copiedInvite else { return }
        try? await Task.sleep(nanoseconds: 1_600_000_000)
        if !Task.isCancelled { copiedInvite = false }
      }
    case .plan:
      TextField(localCopy("Title"), text: $name)
      DatePicker(localCopy("Starts"), selection: $start).onChange(of: start) { _, now in
        if end <= now { end = now.addingTimeInterval(3600) }
      }
      DatePicker(localCopy("Ends"), selection: $end, in: start...)
      TextField(localCopy("Location"), text: $place)
      TextField(localCopy("Details"), text: $details, axis: .vertical).lineLimit(2...5)
      let channel = h.tab == 1 ? h.current : h.group?.rooms.first
      Button(localCopy("Create and announce in #") + (channel?.name ?? "general")) {
        save { screen in
          try await h.api.send(
            h.base + "/events",
            [
              "title": name, "location": place, "details": details,
              "start": Int(start.timeIntervalSince1970 * 1000),
              "end": Int(end.timeIntervalSince1970 * 1000), "room": channel?.id ?? 0,
            ])
          if h.screenRevision == screen { try await h.reload() }
        }
      }.disabled(name.isEmpty || end <= start)
    case .event(let event):
      eventInfo(event)
    case .share: EmptyView()
    }
  }
  @ViewBuilder var members: some View {
    if h.owner {
      Button(localCopy("Invite someone"), systemImage: "person.badge.plus") { h.sheet = .invite }
      Button(localCopy("Edit space"), systemImage: "pencil") { h.sheet = .editGroup }
    }
    ForEach(h.group?.members ?? []) { person in
      member(person)
    }.confirmationDialog(
      localCopy("Remove access to this space?"), isPresented: $confirm, titleVisibility: .visible
    ) {
      if let p = removal {
        Button(localCopy("Remove access"), role: .destructive) {
          save { screen in
            try await h.api.send(h.base + "/members/\(p.id)", method: "DELETE")
            if h.screenRevision == screen { try await h.reload() }
          }
        }
      }
    } message: {
      Text(localCopy("Messages and files will stay in this space."))
    }
    if h.direct {
      let mine = h.group?.space.pausedByMe == 1
      Button(mine ? localCopy("Resume conversation") : localCopy("Pause conversation")) {
        save { screen in
          try await h.api.send(h.base + "/pause", ["paused": !mine])
          if h.screenRevision == screen { try await h.reload() }
        }
      }
    }
    if h.owner || h.direct {
      Button(localCopy("Export as ZIP")) {
        save { _ in try await h.download(h.base + "/export", name: "Corona.zip") }
      }
    }
    if h.owner {
      Button(localCopy("Revoke unused invites")) {
        save { _ in
          try await h.api.send(h.base + "/invites", method: "DELETE")
        }
      }
    }
  }
  private func member(_ person: Member) -> some View {
    let layout =
      type > .xLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.compact))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.compact))
    return layout {
      HStack(spacing: CoronaStyle.compact) {
        if !type.isAccessibilitySize { Avatar(name: person.name, id: person.id) }
        VStack(alignment: .leading, spacing: 2) {
          Text(person.name)
          Text("@" + person.handle).font(.footnote).foregroundStyle(Color.quiet)
        }.fixedSize(horizontal: false, vertical: true)
      }.frame(maxWidth: .infinity, alignment: .leading)
      if !h.direct {
        HStack(spacing: CoronaStyle.gap) {
          if person.id != h.me {
            Button {
              save { _ in try await h.openDirect(person.id) }
            } label: {
              Image(systemName: "bubble.left").foregroundStyle(Color.lagoon)
                .frame(minWidth: CoronaStyle.minimumTarget)
            }
            .accessibilityLabel(localCopy("Message")).accessibilityValue(person.name)
            .disabled(waiting)
          }
          if h.group?.space.owner == person.id {
            Text(localCopy("Owner")).font(.footnote)
          } else if h.owner || h.me == person.id {
            Button(role: .destructive) {
              removal = person
              confirm = true
            } label: {
              Text(h.me == person.id ? localCopy("Leave") : localCopy("Remove"))
                .foregroundStyle(Color.bloom).fixedSize(horizontal: false, vertical: true)
                .frame(minWidth: CoronaStyle.minimumTarget)
            }.accessibilityValue(person.name)
          }
        }.buttonStyle(TouchFeedback())
      }
    }
  }

  @ViewBuilder func eventInfo(_ original: Gathering) -> some View {
    let item = h.group?.events.first { $0.id == original.id } ?? original
    Section {
      Text(item.title).font(.title2.bold())
      Text(item.date.formatted() + " – " + item.finish.formatted())
      if !item.location.isEmpty { Label(item.location, systemImage: "mappin") }
      if !item.details.isEmpty { Text(item.details).textSelection(.enabled) }
    }
    if item.finish > Date() { Votes(item: item) }
    Section(localCopy("Going")) {
      let replies = h.group?.responses.filter { $0.event == item.id && $0.status == "going" } ?? []
      ForEach(replies, id: \.user) { r in
        if let p = h.group?.members.first(where: { $0.id == r.user }) {
          HStack {
            Avatar(name: p.name, id: p.id)
            Text(p.name)
          }
        }
      }
    }
    if let target = h.group?.rooms.first(where: { $0.id == item.room }) {
      let entry = h.callEntry(for: target)
      Button(localCopy(entry == .restore ? "Return to call" : "Open channel call"), systemImage: "video") {
        h.sheet = nil
        if entry == .restore {
          h.openCall(target)
          return
        }
        let screen = h.screenRevision
        Task { @MainActor in
          do { try await Task.sleep(for: .milliseconds(360)) } catch { return }
          guard h.screenRevision == screen && h.call == nil else { return }
          h.openCall(target)
        }
      }.disabled(entry == .unavailable)
    }
    Button(localCopy("Share calendar file"), systemImage: "square.and.arrow.up") {
      save { _ in try await h.download(h.base + "/events/\(item.id)/calendar.ics", name: "Event.ics") }
    }
    if h.owner || item.user == h.me {
      Button(localCopy("Cancel event"), role: .destructive) { confirm = true }
        .confirmationDialog(
          localCopy("Cancel this event for everyone?"), isPresented: $confirm, titleVisibility: .visible
        ) {
          Button(localCopy("Cancel event"), role: .destructive) {
            save { screen in
              try await h.api.send(h.base + "/events/\(item.id)", method: "DELETE")
              if h.screenRevision == screen { try await h.reload() }
            }
          }
        }
    }
  }
}
