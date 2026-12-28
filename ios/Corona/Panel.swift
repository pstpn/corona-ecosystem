import SwiftUI

struct Panel: View {
  @EnvironmentObject var h: Hub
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
  @State private var removal: Member?
  @Environment(\.dismiss) var dismiss
  var title: String {
    switch route {
    case .account: return localCopy("Account")
    case .invite, .link: return localCopy("Invite someone")
    case .join: return localCopy("Join a space")
    case .members: return localCopy("Members")
    case .space: return localCopy("New space")
    case .channel: return localCopy("New channel")
    case .event: return localCopy("Event")
    case .plan: return localCopy("New event")
    case .edit: return localCopy("Edit message")
    case .editGroup: return localCopy("Space settings")
    case .share: return localCopy("Share")
    }
  }
  func save(_ body: @escaping @MainActor () async throws -> Void) {
    guard !waiting else { return }
    waiting = true
    h.run {
      defer { waiting = false }
      try await body()
    }
  }
  var body: some View {
    NavigationStack {
      Form {
        content
        if waiting { ProgressView() }
      }.scrollContentBackground(.hidden).background(Color.coal)
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .toolbar { Button(localCopy("Done")) { dismiss() } }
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
    .onAppear {
      switch route {
      case .edit(let post): details = post.text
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
      Section(localCopy("Server")) {
        Text(h.api.endpoint).textSelection(.enabled)
        Text("@" + (h.person?.handle ?? ""))
      }
      Section(localCopy("Display name")) {
        TextField(localCopy("Full name"), text: $name)
        Button(localCopy("Save name")) {
          save {
            try await h.api.send("/me", ["name": name], method: "PATCH")
            let profile: Me = try await h.api.fetch("/me")
            let updated = Session(origin: h.api.origin, token: h.api.token, user: profile.user)
            try Credential.put(updated)
            h.session = updated
            try await h.reload()
            h.sheet = nil
          }
        }
      }
      Button(localCopy("Sign out"), role: .destructive) { h.logout() }
    case .join:
      TextField(localCopy("Invitation link or code"), text: $code).textInputAutocapitalization(.never)
        .autocorrectionDisabled()
      Button(localCopy("Join space")) {
        save {
          var raw = code.trimmingCharacters(in: .whitespacesAndNewlines)
          if raw.contains("://") {
            let (origin, value) = try Service.address(raw)
            guard origin == h.api.origin else {
              throw AppIssue(localCopy("Sign in on the server that sent this invitation."))
            }
            raw = value
          }
          let space: NewID = try await h.api.fetch("/join", "POST", ["invite": raw])
          h.sheet = nil
          try await h.reload(space.id)
        }
      }
    case .space, .editGroup:
      TextField(localCopy("Space name"), text: $name)
      TextField(localCopy("Description"), text: $details, axis: .vertical).lineLimit(2...5)
      Button(localCopy("Save space")) {
        save {
          if case .editGroup = route {
            try await h.api.send(
              h.base, ["name": name, "about": details, "color": h.group?.space.color ?? 0],
              method: "PATCH")
            try await h.reload()
          } else {
            let space: NewID = try await h.api.fetch(
              "/spaces", "POST", ["name": name, "about": details, "color": h.groups.count % 6])
            try await h.reload(space.id)
          }
          h.sheet = nil
        }
      }
    case .channel:
      TextField(localCopy("Channel name"), text: $name)
      Text(localCopy("All members of this space can read the channel.")).font(.footnote).foregroundStyle(
        Color.quiet)
      Button(localCopy("Create channel")) {
        save {
          let room: NewID = try await h.api.fetch(h.base + "/rooms", "POST", ["name": name])
          try await h.reload()
          h.sheet = nil
          h.showRoom(room.id)
        }
      }
    case .members:
      members
    case .invite:
      Text(
        localCopy("New members can read this space’s history. Each link works once and expires in seven days.")
      )
      Button(localCopy("Create invitation link")) {
        save {
          let ticket: Ticket = try await h.api.fetch(h.base + "/invites", "POST", [:])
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
    case .edit(let post):
      TextField(localCopy("Message"), text: $details, axis: .vertical)
      Button(localCopy("Save")) {
        save {
          try await h.api.send(h.base + "/messages/\(post.id)", ["text": details], method: "PATCH")
          try await h.refreshChat()
          h.sheet = nil
        }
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
        save {
          try await h.api.send(
            h.base + "/events",
            [
              "title": name, "location": place, "details": details,
              "start": Int(start.timeIntervalSince1970 * 1000),
              "end": Int(end.timeIntervalSince1970 * 1000), "room": channel?.id ?? 0,
            ])
          try await h.reload()
          h.sheet = nil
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
    ForEach(h.group?.members ?? []) { p in
      HStack {
        Avatar(name: p.name, id: p.id)
        VStack(alignment: .leading) {
          Text(p.name)
          Text("@" + p.handle).font(.caption).foregroundStyle(.secondary)
        }
        Spacer()
        if !h.direct && p.id != h.me {
          Button(localCopy("Message"), systemImage: "bubble.left") { save { try await h.openDirect(p.id) } }
            .labelStyle(.iconOnly).buttonStyle(.borderless)
        }
        if h.direct {
          EmptyView()
        } else if h.group?.space.owner == p.id {
          Text(localCopy("Owner")).font(.footnote)
        } else if h.owner || h.me == p.id {
          Button(h.me == p.id ? localCopy("Leave") : localCopy("Remove"), role: .destructive) {
            removal = p
            confirm = true
          }.buttonStyle(.borderless)
        }
      }
    }.confirmationDialog(
      localCopy("Remove access to this space?"), isPresented: $confirm, titleVisibility: .visible
    ) {
      if let p = removal {
        Button(localCopy("Remove access"), role: .destructive) {
          save {
            try await h.api.send(h.base + "/members/\(p.id)", method: "DELETE")
            try await h.reload()
            h.sheet = nil
          }
        }
      }
    } message: {
      Text(localCopy("Messages and files will stay in this space."))
    }
    if h.direct {
      let mine = h.group?.space.pausedByMe == 1
      Button(mine ? localCopy("Resume conversation") : localCopy("Pause conversation")) {
        save {
          try await h.api.send(h.base + "/pause", ["paused": !mine])
          try await h.reload()
          h.sheet = nil
        }
      }
    }
    if h.owner || h.direct {
      Button(localCopy("Export as ZIP")) {
        save { try await h.download(h.base + "/export", name: "Corona.zip") }
      }
    }
    if h.owner {
      Button(localCopy("Revoke unused invites")) {
        save {
          try await h.api.send(h.base + "/invites", method: "DELETE")
          h.sheet = nil
        }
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
        let space = h.group?.space.id
        Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(360))
          guard h.group?.space.id == space && h.call == nil else { return }
          h.openCall(target)
        }
      }.disabled(entry == .unavailable)
    }
    Button(localCopy("Share calendar file"), systemImage: "square.and.arrow.up") {
      save { try await h.download(h.base + "/events/\(item.id)/calendar.ics", name: "Event.ics") }
    }
    if h.owner || item.user == h.me {
      Button(localCopy("Cancel event"), role: .destructive) { confirm = true }
        .confirmationDialog(
          localCopy("Cancel this event for everyone?"), isPresented: $confirm, titleVisibility: .visible
        ) {
          Button(localCopy("Cancel event"), role: .destructive) {
            save {
              try await h.api.send(h.base + "/events/\(item.id)", method: "DELETE")
              try await h.reload()
              h.sheet = nil
            }
          }
        }
    }
  }
}
