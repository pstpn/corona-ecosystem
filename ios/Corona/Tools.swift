import SwiftUI

struct Spaces: View {
  @EnvironmentObject var h: Hub
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        if let g = h.group {
          Glow().frame(height: 230).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 10) {
            Text(g.space.name).font(.largeTitle.weight(.medium)).tracking(-1.1)
            if !g.space.about.isEmpty { Text(g.space.about).foregroundStyle(Color.quiet) }
            HStack {
              Button {
                h.sheet = .members
              } label: {
                Label("\(g.members.count) members", systemImage: "person.2")
              }
              .foregroundStyle(.white).frame(minHeight: 44)
              Spacer()
              if h.owner {
                Button("Invite", systemImage: "person.badge.plus") { h.sheet = .invite }
                  .buttonStyle(.bordered)
              }
            }
          }
          Divider()
          if h.direct {
            Text("Direct conversation").font(.headline)
          } else {
            BlockTitle("Channels") { h.sheet = .channel }
          }
          ForEach(g.rooms) { room in
            Button {
              h.showRoom(room.id)
            } label: {
              HStack {
                Image(systemName: "number").foregroundStyle(Color.quiet)
                Text(room.name)
                Spacer()
                if room.unread > 0 {
                  Text("\(room.unread)").font(.caption.bold()).padding(.horizontal, 9).padding(
                    .vertical, 4
                  ).background(Color.ember, in: Capsule()).foregroundStyle(Color.coal)
                }
                Image(systemName: "chevron.right").foregroundStyle(.secondary)
              }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
          }.padding(.vertical, -6)
          Divider()
          BlockTitle("Coming up") { h.sheet = .plan }
          let events = g.events.filter { $0.finish > Date() }.prefix(3)
          if events.isEmpty { Text("No upcoming events").foregroundStyle(Color.quiet) }
          ForEach(events) { EventRow(item: $0) }
          if !g.files.isEmpty {
            Divider()
            Button("Recent files", systemImage: "folder") { h.tab = 2 }.font(.title3.bold())
            ForEach(g.files.prefix(3)) { FileRow(file: $0) }
          }
          Button("Members and settings", systemImage: "gearshape") { h.sheet = .members }.frame(
            minHeight: 50)
        } else if h.groups.isEmpty {
          ContentUnavailableView(
            "Your spaces", systemImage: "person.2",
            description: Text("Create a group or join one with an invitation."))
          Primary("Create space", system: "plus") { h.sheet = .space }
          Button("Join a space") { h.sheet = .join }.frame(maxWidth: .infinity, minHeight: 44)
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 23).padding(.bottom, 30)
        .frame(maxWidth: .infinity)
    }.background(Color.coal)
      .refreshable { do { try await h.reload() } catch { h.report(error) } }
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Search this space", systemImage: "magnifyingglass") { h.find = true }.disabled(
            h.group == nil)
        }
        ToolbarItem(placement: .principal) { Brand().fixedSize() }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Menu {
            ForEach(h.groups) { g in
              Button(g.name + (g.unread > 0 ? " (\(g.unread))" : "")) {
                h.run { try await h.reload(g.id) }
              }
            }
            Divider()
            Button("Create space", systemImage: "plus") { h.sheet = .space }
            Button("Join space", systemImage: "link") { h.sheet = .join }
          } label: {
            Label("Switch space", systemImage: "arrow.triangle.swap")
          }
          Button {
            h.sheet = .account
          } label: {
            Avatar(name: h.person?.name ?? "", id: h.me, size: 32)
          }.accessibilityLabel("Account")
        }
      }
  }
}
struct BlockTitle: View {
  let name: String
  let tap: () -> Void
  init(_ name: String, _ tap: @escaping () -> Void) {
    self.name = name
    self.tap = tap
  }
  var body: some View {
    HStack {
      Text(name).font(.title2.weight(.semibold))
      Spacer()
      Button(action: tap) { Image(systemName: "plus").frame(width: 44, height: 44) }
        .accessibilityLabel("Add to " + name)
    }
  }
}
struct FileImage: View {
  @EnvironmentObject var h: Hub
  let file: SharedFile
  @State private var image: UIImage?
  var body: some View {
    GeometryReader { proxy in
      ZStack {
        Color.raised
        if let image {
          Image(uiImage: image).resizable().scaledToFill()
        } else {
          Image(systemName: file.image ? "photo" : "doc.text").foregroundStyle(Color.fern)
        }
      }.frame(width: proxy.size.width, height: proxy.size.height).clipped()
    }.clipShape(RoundedRectangle(cornerRadius: 13))
      .task(id: file.id) {
        guard file.image, file.size < 17_000_000 else { return }
        if let data = try? await h.api.raw(h.base + "/files/\(file.id)?preview=1"),
          let original = UIImage(data: data)
        {
          image = await original.byPreparingThumbnail(ofSize: CGSize(width: 1024, height: 1024))
        }
      }
  }
}
struct FileRow: View {
  @EnvironmentObject var h: Hub
  let file: SharedFile
  var body: some View {
    Button {
      h.run {
        h.busy = true
        defer { h.busy = false }
        try await h.download(h.base + "/files/\(file.id)", name: file.name)
      }
    } label: {
      HStack(spacing: 13) {
        FileImage(file: file).frame(width: 56, height: 56)
        VStack(alignment: .leading, spacing: 5) {
          Text(file.name).font(.headline).lineLimit(2)
          Text(file.bytes).font(.subheadline).foregroundStyle(Color.quiet)
        }
        Spacer()
        Image(systemName: "square.and.arrow.up").foregroundStyle(Color.fern)
      }.frame(minHeight: 58).contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityLabel("Share " + file.name)
  }
}
struct Drive: View {
  @EnvironmentObject var h: Hub
  @Environment(\.uploadAction) var upload
  @State private var filter = ""
  @State private var target: SharedFile?
  var body: some View {
    let files = (h.group?.files ?? []).filter {
      filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter)
    }
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 15) {
        if files.isEmpty {
          ContentUnavailableView(
            filter.isEmpty ? "No files yet" : "No matches", systemImage: "folder",
            description: Text("Share files up to 64 MB each."))
        }
        ForEach(files) { f in
          FileRow(file: f).contextMenu {
            if h.owner || f.user == h.me {
              Button("Delete file", role: .destructive) { target = f }
            }
          }
          Divider()
        }
      }.frame(maxWidth: 680).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle("Drive").searchable(
      text: $filter, prompt: "Find a file"
    )
    .toolbar {
      Button("Upload", systemImage: "arrow.up.doc", action: upload).disabled(
        h.group == nil || h.busy)
    }
    .refreshable { try? await h.reload() }
    .confirmationDialog(
      "Delete this file for everyone?",
      isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
      titleVisibility: .visible
    ) {
      if let file = target {
        Button("Delete", role: .destructive) {
          h.run {
            try await h.api.send(h.base + "/files/\(file.id)", method: "DELETE")
            try await h.reload()
          }
        }
      }
    }
  }
}
struct EventRow: View {
  @EnvironmentObject var h: Hub
  let item: Gathering
  var body: some View {
    Button {
      h.sheet = .event(item)
    } label: {
      HStack(spacing: 13) {
        VStack {
          Text(item.date, format: .dateTime.month(.abbreviated)).font(.caption2.weight(.bold))
            .textCase(.uppercase).foregroundStyle(Color.bloom)
          Text(item.date, format: .dateTime.day()).font(.title2.weight(.semibold))
        }.frame(width: 54, height: 60).background(
          Color.bloom.opacity(0.12), in: RoundedRectangle(cornerRadius: 14))
        VStack(alignment: .leading, spacing: 4) {
          Text(item.title).font(.headline).lineLimit(2)
          Text(item.date, format: .dateTime.weekday().hour().minute()).font(.subheadline)
            .foregroundStyle(Color.quiet)
          if !item.location.isEmpty {
            Text(item.location).lineLimit(1).font(.subheadline).foregroundStyle(Color.quiet)
          }
        }
        Spacer()
        Image(systemName: "chevron.right").foregroundStyle(.secondary)
      }.contentShape(Rectangle())
    }.buttonStyle(.plain)
  }
}
struct Votes: View {
  @EnvironmentObject var h: Hub
  let item: Gathering
  private var answer: String? {
    h.group?.responses.first(where: { $0.event == item.id && $0.user == h.me })?.status
  }
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 7) { choices }
      VStack(alignment: .leading) { choices }
    }
  }
  var choices: some View {
    ForEach(["going", "maybe", "declined"], id: \.self) { value in
      Button {
        h.run {
          try await h.api.send(h.base + "/events/\(item.id)/rsvp", ["status": value])
          try await h.reload()
        }
      } label: {
        Text(value == "going" ? "Going" : value == "maybe" ? "Maybe" : "Can’t go")
          .font(.subheadline.bold()).fixedSize().padding(.horizontal, 15).frame(minHeight: 44)
          .foregroundStyle(answer == value ? Color.coal : Color.white)
          .background(answer == value ? Color.bloom : Color.raised, in: Capsule())
      }.buttonStyle(.plain).accessibilityAddTraits(answer == value ? .isSelected : [])
    }
  }
}
struct Events: View {
  @EnvironmentObject var h: Hub
  @State private var past = false
  var body: some View {
    let events = (h.group?.events ?? []).filter { ($0.finish < Date()) == past }
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 17) {
        Picker("Show", selection: $past) {
          Text("Upcoming").tag(false)
          Text("Past").tag(true)
        }.pickerStyle(.segmented)
        if events.isEmpty { ContentUnavailableView("No events", systemImage: "calendar") }
        ForEach(past ? Array(events.reversed()) : events) { event in
          EventRow(item: event)
          if !past { Votes(item: event) }
          Divider()
        }
        if h.group != nil {
          Button("Export calendar", systemImage: "calendar.badge.plus") {
            h.run { try await h.download(h.base + "/calendar.ics", name: "Events.ics") }
          }
          .frame(minHeight: 48)
        }
      }.frame(maxWidth: 680).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle("Events")
      .toolbar {
        Button("Plan event", systemImage: "plus") { h.sheet = .plan }.disabled(h.group == nil)
      }
      .refreshable { try? await h.reload() }
  }
}
struct Chat: View {
  @EnvironmentObject var h: Hub
  @Environment(\.uploadAction) var upload
  @State private var text = ""
  @State private var sending = false
  @State private var deletePost: Post?
  @State private var follow = true
  @State private var jump = false
  @State private var readID = 0
  @State private var priorTop: CGFloat?
  @Environment(\.scenePhase) private var phase
  private struct EndPosition: Equatable {
    let lastID: Int
    let top: CGFloat
    let visible: Bool
    let near: Bool
    let active: Bool
  }
  @FocusState private var focus: Bool
  private var history: some View {
    let latest = h.messages.last?.id ?? 0
    let active = phase == .active && h.tab == 1
    return GeometryReader { viewport in
      ScrollViewReader { scroll in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 20) {
            if h.earlier {
              Button("Earlier messages") { h.run { try await h.refreshChat(older: true) } }
            }
            if h.messages.isEmpty {
              ContentUnavailableView(
                "Start the conversation", systemImage: "bubble.left.and.bubble.right")
            }
            ForEach(h.messages) { msg in
              PostRow(post: msg).id(msg.id)
                .contextMenu {
                  Button("Reply", systemImage: "arrowshape.turn.up.left") {
                    h.reply = msg
                    focus = true
                  }
                  if !msg.text.isEmpty {
                    Button("Copy", systemImage: "doc.on.doc") {
                      UIPasteboard.general.string = msg.text
                    }
                  }
                  Menu("React") {
                    ForEach(["👍", "❤️", "🔥", "🙌", "😂", "✅"], id: \.self) { emoji in
                      Button(emoji) {
                        h.run {
                          try await h.api.send(
                            h.base + "/messages/\(msg.id)/react", ["emoji": emoji])
                          try await h.refreshChat()
                        }
                      }
                    }
                  }
                  if msg.user == h.me && !msg.text.isEmpty {
                    Button("Edit", systemImage: "pencil") { h.sheet = .edit(msg) }
                  }
                  if msg.user == h.me || h.owner {
                    Button("Delete", role: .destructive) { deletePost = msg }
                  }
                }
            }
            Color.clear.frame(height: 1).id("end")
          }.frame(maxWidth: 720, alignment: .leading).padding(18).frame(maxWidth: .infinity)
            .onGeometryChange(for: EndPosition.self) { proxy in
              let frame = proxy.frame(in: .named("messages"))
              let distance = frame.maxY - viewport.size.height
              return EndPosition(
                lastID: latest, top: frame.minY, visible: distance <= 20, near: distance <= 75,
                active: active)
            } action: { state in
              if state.lastID != 0 && state.active {
                // A new tail increases content height. Only moving toward earlier rows
                // leaves follow mode, so incoming batches cannot masquerade as a scroll.
                if state.near {
                  follow = true
                } else if let top = priorTop, state.top > top + 1 {
                  follow = false
                }
                priorTop = state.top
                if state.visible {
                  jump = false
                  if readID != state.lastID {
                    let roomID = h.room
                    readID = state.lastID
                    Task { await h.readThrough(state.lastID, in: roomID) }
                  }
                }
              }
            }
        }.scrollDismissesKeyboard(.interactively)
          .coordinateSpace(name: "messages")
          .defaultScrollAnchor(.bottom)
          .onChange(of: h.messages.last?.id) { old, next in
            guard let next else { return }
            if old == nil || follow || sending {
              scroll.scrollTo("end", anchor: .bottom)
            } else if next > (old ?? 0) {
              jump = true
            }
          }
          .overlay(alignment: .bottom) {
            if jump {
              Button("New messages", systemImage: "arrow.down") {
                h.run { try await h.refreshChat() }
                scroll.scrollTo("end", anchor: .bottom)
              }
              .buttonStyle(.borderedProminent).tint(.lagoon).foregroundStyle(Color.coal)
              .buttonBorderShape(.capsule).padding(.bottom, 8)
            }
          }
          .onChange(of: h.room) { _, _ in
            readID = 0
            priorTop = nil
            follow = true
            jump = false
          }
          .task(id: h.locate) {
            guard let target = h.locate else { return }
            defer { if h.locate == target { h.locate = nil } }
            do {
              if !h.messages.contains(where: { $0.id == target }) {
                let path = h.channel
                let result: Page = try await h.api.fetch(
                  path + "/messages?before=" + String(target + 1))
                if h.channel != path || Task.isCancelled { return }
                if let found = result.messages.last, found.id == target {
                  h.messages = result.messages
                  h.earlier = result.more
                  jump = true
                  follow = false
                } else {
                  throw AppIssue("Message no longer available.")
                }
              }
              try await Task.sleep(for: .milliseconds(160))
              scroll.scrollTo(target, anchor: .center)
            } catch { h.report(error) }
          }
          .onAppear {
            if follow {
              Task { @MainActor in
                await Task.yield()
                scroll.scrollTo("end", anchor: .bottom)
              }
            }
          }
      }
    }
  }
  var body: some View {
    VStack(spacing: 0) {
      history
      if h.paused { Text("Conversation paused").font(.caption).foregroundStyle(Color.quiet) }
      if let reply = h.reply {
        HStack {
          Text("Reply to " + reply.name).lineLimit(1)
          Spacer()
          Button("Cancel") { h.reply = nil }
        }.font(.subheadline).padding(.horizontal)
      }
      HStack(alignment: .bottom, spacing: 8) {
        Button(action: upload) { Image(systemName: "plus").frame(width: 44, height: 44) }
          .accessibilityLabel("Attach file")
        TextField("Message", text: $text, axis: .vertical).lineLimit(1...5).focused($focus)
          .padding(.horizontal, 14).padding(.vertical, 11).background(
            Color.raised, in: RoundedRectangle(cornerRadius: 20))
        Button(action: send) {
          Image(systemName: "arrow.up").bold().frame(width: 44, height: 44).foregroundStyle(
            Color.coal
          ).background(Color.lagoon, in: Circle())
        }
        .accessibilityLabel("Send message").disabled(
          text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || sending)
      }.padding(.horizontal, 12).padding(.vertical, 9).disabled(h.current == nil || h.paused)
    }.background(Color.coal).navigationBarTitleDisplayMode(.inline)
      .toolbarBackground(Color.coal, for: .navigationBar)
      .toolbarBackground(.visible, for: .navigationBar)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu {
            ForEach(h.group?.rooms ?? []) { r in Button("# " + r.name) { h.showRoom(r.id) } }
            if !h.direct { Button("New channel", systemImage: "plus") { h.sheet = .channel } }
            Button("Members", systemImage: "person.2") { h.sheet = .members }
            ForEach(h.groups.filter { ($0.peer ?? 0) != 0 && $0.id != h.group?.space.id }) { g in
              Button(g.name) { h.run { try await h.reload(g.id) } }
            }
          } label: {
            HStack {
              Text(h.direct ? (h.group?.space.name ?? "Chat") : "# " + (h.current?.name ?? "Chat"))
                .lineLimit(1).frame(maxWidth: 130, alignment: .leading)
              Image(systemName: "chevron.down").font(.caption)
            }
          }
          .disabled(h.group == nil)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button("Call channel", systemImage: "phone") {
            if let room = h.current { h.openCall(room) }
          }.disabled(h.current == nil || h.paused)
          Button("Plan event", systemImage: "calendar.badge.plus") { h.sheet = .plan }.disabled(
            h.group == nil)
        }
      }
      .onChange(of: h.room) { _, _ in
        text = ""
        h.reply = nil
      }
      .confirmationDialog(
        "Delete message?",
        isPresented: Binding(get: { deletePost != nil }, set: { if !$0 { deletePost = nil } }),
        titleVisibility: .visible
      ) {
        if let item = deletePost {
          Button("Delete", role: .destructive) {
            h.run {
              try await h.api.send(h.base + "/messages/\(item.id)", method: "DELETE")
              try await h.refreshChat()
            }
          }
        }
      }
  }
  func send() {
    let original = text
    let channel = h.channel
    let reply = h.reply?.id ?? 0
    sending = true
    h.run {
      defer { sending = false }
      try await h.api.send(
        channel + "/messages", ["text": original, "reply": reply, "client": UUID().uuidString])
      guard channel == h.channel else { return }
      if text == original { text = "" }
      h.reply = nil
      focus = false
      try await h.refreshChat(incremental: true)
    }
  }
}
struct PostRow: View {
  @EnvironmentObject var h: Hub
  let post: Post
  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      Avatar(name: post.name, id: post.user)
      VStack(alignment: .leading, spacing: 5) {
        HStack {
          Text(post.name).font(.subheadline.bold())
          Text(Date(timeIntervalSince1970: post.created / 1000), style: .time).font(.caption)
            .foregroundStyle(.secondary)
        }
        if let reply = post.replyName {
          Text("↩ " + reply + "  " + (post.replyText ?? "")).font(.caption).lineLimit(2)
            .foregroundStyle(Color.quiet)
        }
        if !post.text.isEmpty { Text(post.text).frame(maxWidth: .infinity, alignment: .leading) }
        if let file = h.group?.files.first(where: { $0.id == post.file }) {
          if file.image {
            Button {
              h.run { try await h.download(h.base + "/files/\(file.id)", name: file.name) }
            } label: {
              FileImage(file: file).frame(maxWidth: 420).frame(height: 164)
            }.accessibilityLabel(file.name)
          } else {
            FileRow(file: file)
          }
        }
        if let event = h.group?.events.first(where: { $0.id == post.event }) {
          EventRow(item: event).padding(12).background(
            Color.raised, in: RoundedRectangle(cornerRadius: 16))
        }
        if !post.reactions.isEmpty {
          Text(post.reactions.map(\.emoji).joined(separator: " ")).font(.caption).lineLimit(2)
        }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}
