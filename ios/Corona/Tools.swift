import SwiftUI

struct Spaces: View {
  @EnvironmentObject var h: Hub
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        if let g = h.group {
          Glow(active: h.tab == 0 && h.call == nil && h.sheet == nil && !h.find).frame(height: 172).accessibilityHidden(
            true)
          VStack(alignment: .leading, spacing: 10) {
            Text(g.space.name).font(.largeTitle.weight(.medium)).tracking(-1.1)
            if !g.space.about.isEmpty { Text(g.space.about).foregroundStyle(Color.quiet) }
            HStack {
              Button {
                h.sheet = .members
              } label: {
                Label(memberCount(g.members.count), systemImage: "person.2")
              }
              .foregroundStyle(.white).frame(minHeight: 44)
              Spacer()
              if h.owner {
                Button(localCopy("Invite"), systemImage: "person.badge.plus") { h.sheet = .invite }
                  .buttonStyle(.bordered)
              }
            }
          }
          if !g.rooms.isEmpty { Primary(localCopy("Open chat"), system: "bubble.left") { h.tab = 1 } }
          Divider()
          if h.direct {
            Text(localCopy("Direct conversation")).font(.headline)
          } else {
            BlockTitle(localCopy("Channels"), action: localCopy("New channel")) { h.sheet = .channel }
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
                  ).background(Color.coronaPearl, in: Capsule()).foregroundStyle(Color.coal)
                }
                Image(systemName: "chevron.right").foregroundStyle(.secondary)
              }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
          }.padding(.vertical, -6)
          Divider()
          BlockTitle(localCopy("Coming up"), action: localCopy("Plan event")) { h.sheet = .plan }
          let events = g.events.filter { $0.finish > Date() }.prefix(3)
          if events.isEmpty { Text(localCopy("No upcoming events")).foregroundStyle(Color.quiet) }
          ForEach(events) { EventRow(item: $0) }
          if !g.files.isEmpty {
            Divider()
            Button(localCopy("Recent files"), systemImage: "folder") { h.tab = 2 }.font(.title3.bold())
            ForEach(g.files.prefix(3)) { FileRow(file: $0) }
          }
          Button(localCopy("Members and settings"), systemImage: "gearshape") { h.sheet = .members }.frame(
            minHeight: 50)
        } else if h.groups.isEmpty {
          ContentUnavailableView(
            localCopy("Your spaces"), systemImage: "person.2",
            description: Text(localCopy("Create a group or join one with an invitation.")))
          Primary(localCopy("Create space"), system: "plus") { h.sheet = .space }
          Button(localCopy("Join a space")) { h.sheet = .join }.frame(maxWidth: .infinity, minHeight: 44)
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
      }.frame(maxWidth: 680, alignment: .leading).padding(.horizontal, 23).padding(.bottom, 30)
        .frame(maxWidth: .infinity)
    }.background(Color.coal)
      .refreshable { do { try await h.reload() } catch { h.report(error) } }
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }.disabled(
            h.group == nil)
        }
        ToolbarItem(placement: .principal) { Brand().fixedSize() }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Menu {
            ForEach(h.groups) { g in
              Button {
                guard g.id != h.group?.space.id else { return }
                h.run { try await h.reload(g.id) }
              } label: {
                if g.id == h.group?.space.id {
                  Label(g.name, systemImage: "checkmark")
                } else {
                  Text(g.name + (g.unread > 0 ? " (\(g.unread))" : ""))
                }
              }
            }
            Divider()
            Button(localCopy("Create space"), systemImage: "plus") { h.sheet = .space }
            Button(localCopy("Join space"), systemImage: "link") { h.sheet = .join }
          } label: {
            Label(localCopy("Switch space"), systemImage: "arrow.triangle.swap")
          }
          Button {
            h.sheet = .account
          } label: {
            Avatar(name: h.person?.name ?? "", id: h.me, size: 32)
          }.accessibilityLabel(localCopy("Account"))
        }
      }
  }
}
struct BlockTitle: View {
  let name: String
  let action: String
  let tap: () -> Void
  init(_ name: String, action: String, _ tap: @escaping () -> Void) {
    self.name = name
    self.action = action
    self.tap = tap
  }
  var body: some View {
    HStack {
      Text(name).font(.title2.weight(.semibold))
      Spacer()
      Button(action: tap) {
        Image(systemName: "plus").frame(width: 44, height: 44).contentShape(Rectangle())
      }.accessibilityLabel(action)
    }
  }
}

// MARK: - Drive

struct FileImage: View {
  @EnvironmentObject var h: Hub
  let file: SharedFile
  @State private var image: UIImage?
  var body: some View {
    Color.raised.overlay {
      if let image {
        Image(uiImage: image).resizable().scaledToFill()
      } else {
        Image(systemName: file.image ? "photo" : "doc.text").foregroundStyle(Color.fern)
      }
    }.clipShape(RoundedRectangle(cornerRadius: 13))
      .task(id: file.id) {
        image = nil
        guard file.image, file.size < 17_000_000 else { return }
        if let data = try? await h.api.raw(h.base + "/files/\(file.id)?preview=1"),
          let original = UIImage(data: data)
        {
          let preview = await original.byPreparingThumbnail(ofSize: CGSize(width: 1024, height: 1024))
          if !Task.isCancelled { image = preview }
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
    }.buttonStyle(.plain).accessibilityLabel(localCopy("Share") + " " + file.name)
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
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet)
            .accessibilityHidden(true)
          TextField(localCopy("Find a file"), text: $filter)
            .submitLabel(.search).autocorrectionDisabled().textInputAutocapitalization(.never)
          if !filter.isEmpty {
            Button {
              filter = ""
            } label: {
              Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet)
                .frame(width: 44, height: 44)
            }.accessibilityLabel(localCopy("Clear"))
          }
        }.frame(minHeight: 46).padding(.leading, 14)
          .background(Color.raised, in: RoundedRectangle(cornerRadius: 13))
        if files.isEmpty {
          ContentUnavailableView(
            filter.isEmpty ? localCopy("No files yet") : localCopy("No matches"), systemImage: "folder",
            description: Text(localCopy("Share files up to 64 MB each.")))
        }
        ForEach(files) { f in
          FileRow(file: f).contextMenu {
            if h.owner || f.user == h.me {
              Button(localCopy("Delete file"), role: .destructive) { target = f }
            }
          }
          Divider()
        }
      }.frame(maxWidth: 680).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Drive"))
      .scrollDismissesKeyboard(.interactively)
      .toolbar {
        Button(localCopy("Upload"), systemImage: "arrow.up.doc", action: upload).disabled(
          h.group == nil || h.busy)
      }
      .refreshable { try? await h.reload() }
      .confirmationDialog(
        localCopy("Delete this file for everyone?"),
        isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
        titleVisibility: .visible
      ) {
        if let file = target {
          Button(localCopy("Delete"), role: .destructive) {
            h.run {
              try await h.api.send(h.base + "/files/\(file.id)", method: "DELETE")
              try await h.reload()
            }
          }
        }
      }
  }
}

// MARK: - Events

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
      let tint = value == "going" ? Color.fern : value == "maybe" ? Color(red: 1, green: 0.82, blue: 0.55) : Color.bloom
      Button {
        h.run {
          try await h.api.send(h.base + "/events/\(item.id)/rsvp", ["status": value])
          try await h.reload()
        }
      } label: {
        Text(value == "going" ? localCopy("Going") : value == "maybe" ? localCopy("Maybe") : localCopy("Can’t go"))
          .font(.subheadline.bold()).fixedSize().padding(.horizontal, 15).frame(minHeight: 44)
          .foregroundStyle(answer == value ? Color.coal : tint)
          .background(answer == value ? tint : Color.raised, in: Capsule())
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
        Picker(localCopy("Show"), selection: $past) {
          Text(localCopy("Upcoming")).tag(false)
          Text(localCopy("Past")).tag(true)
        }.pickerStyle(.segmented)
        if events.isEmpty { ContentUnavailableView(localCopy("No events"), systemImage: "calendar") }
        ForEach(past ? Array(events.reversed()) : events) { event in
          EventRow(item: event)
          if !past { Votes(item: event) }
          Divider()
        }
        if h.group != nil {
          Button(localCopy("Export calendar"), systemImage: "calendar.badge.plus") {
            h.run { try await h.download(h.base + "/calendar.ics", name: "Events.ics") }
          }
          .frame(minHeight: 48)
        }
      }.frame(maxWidth: 680).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Events"))
      .toolbar {
        Button(localCopy("Plan event"), systemImage: "plus") { h.sheet = .plan }.disabled(h.group == nil)
      }
      .refreshable { try? await h.reload() }
  }
}
