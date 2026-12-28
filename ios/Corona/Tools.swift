import SwiftUI

struct NoSpaces: View {
  @EnvironmentObject private var h: Hub

  var body: some View {
    ContentUnavailableView {
      Label(localCopy("Your spaces"), systemImage: "person.2")
    } description: {
      Text(localCopy("Create a group or join one with an invitation."))
    } actions: {
      VStack(spacing: CoronaStyle.compact) {
        Primary(localCopy("Create space"), system: "plus") { h.sheet = .space }
        Button(localCopy("Join a space")) { h.sheet = .join }
          .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
      }.frame(maxWidth: 420)
    }
  }
}

struct Spaces: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: CoronaStyle.inset) {
        if let group = h.group {
          overview(group)
          if !h.direct {
            VStack(spacing: 0) {
              BlockTitle(localCopy("Channels"), action: localCopy("New channel")) { h.sheet = .channel }
              ForEach(group.rooms) { room in
                ChannelButton(room: room)
                  .padding(.horizontal, CoronaStyle.gap)
                  .background(
                    room.id == h.room ? Color.raised : Color.clear,
                    in: RoundedRectangle(cornerRadius: CoronaStyle.radiusSmall, style: .continuous))
              }
            }
          }
          Divider()
          VStack(alignment: .leading, spacing: CoronaStyle.gap) {
            BlockTitle(localCopy("Coming up"), action: localCopy("Plan event")) { h.sheet = .plan }
            let events = group.events.filter { $0.finish > Date() }.prefix(3)
            if events.isEmpty { Text(localCopy("No upcoming events")).foregroundStyle(Color.quiet) }
            ForEach(events) { EventRow(item: $0) }
          }
          if !group.files.isEmpty {
            Divider()
            VStack(alignment: .leading, spacing: CoronaStyle.gap) {
              Button {
                h.tab = 2
              } label: {
                HStack {
                  Text(localCopy("Recent files")).font(.title3.bold())
                  Spacer()
                  Image(systemName: "arrow.right").foregroundStyle(Color.fern)
                }
                .frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
              }
              .buttonStyle(TouchFeedback()).accessibilityHint(localCopy("Drive"))
              ForEach(group.files.prefix(3)) { FileRow(file: $0) }
            }
          }
        } else if h.groups.isEmpty {
          NoSpaces()
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
      }
      .frame(maxWidth: 680, alignment: .leading).padding(CoronaStyle.inset)
      .frame(maxWidth: .infinity)
    }
    .foregroundStyle(Color.coronaPearl).background(Color.coal)
    .refreshable { do { try await h.reload() } catch { h.report(error) } }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) { SpaceButton(overview: true) }
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }
          .disabled(h.group == nil)
        Button {
          h.sheet = .account
        } label: {
          Avatar(name: h.person?.name ?? "", id: h.me, size: 32)
        }.accessibilityLabel(localCopy("Account"))
      }
    }
  }

  private func overview(_ group: SpaceContents) -> some View {
    let membership =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.compact))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
    return VStack(alignment: .leading, spacing: CoronaStyle.gap) {
      Text(group.space.name).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
      if h.direct {
        Text(localCopy("Direct conversation")).foregroundStyle(Color.quiet)
      } else if !group.space.about.isEmpty {
        Text(group.space.about).foregroundStyle(Color.quiet)
      }
      membership {
        Button {
          h.sheet = .members
        } label: {
          HStack(spacing: CoronaStyle.compact) {
            let count = Text(memberCount(group.members.count)).font(.subheadline.weight(.medium))
            ViewThatFits(in: .horizontal) {
              if !type.isAccessibilitySize {
                HStack(spacing: CoronaStyle.compact) {
                  HStack(spacing: -CoronaStyle.compact) {
                    ForEach(group.members.prefix(3)) { member in
                      Avatar(name: member.name, id: member.id, size: 32)
                        .background(Color.coal, in: Circle()).overlay(Circle().stroke(Color.coal, lineWidth: 2))
                    }
                  }
                  count
                }
              }
              count
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Color.quiet)
          }
          .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback()).accessibilityLabel(localCopy("Members and settings"))
        .accessibilityValue(memberCount(group.members.count))
        if h.owner {
          Button {
            h.sheet = .invite
          } label: {
            Label(localCopy("Invite"), systemImage: "person.badge.plus")
              .font(.subheadline.weight(.semibold))
              .padding(.horizontal, CoronaStyle.gap).padding(.vertical, 4)
              .frame(minHeight: CoronaStyle.minimumTarget)
              .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
          }
          .buttonStyle(TouchFeedback()).layoutPriority(1)
        }
      }
      if let room = h.current ?? group.rooms.first {
        Button {
          h.showRoom(room.id)
        } label: {
          HStack(spacing: CoronaStyle.compact) {
            Label(localCopy("Open chat"), systemImage: "bubble.left.fill")
              .font(.headline).layoutPriority(1)
            Spacer(minLength: 0)
            if !h.direct && !type.isAccessibilitySize {
              Text("# " + room.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
            }
            Image(systemName: "arrow.right").font(.subheadline.weight(.semibold))
          }
          .padding(.vertical, CoronaStyle.compact).contentShape(Rectangle())
        }
        .buttonStyle(PearlPress()).accessibilityLabel(localCopy("Open chat"))
        .accessibilityValue(h.direct ? group.space.name : "# " + room.name)
      }
    }
  }
}

private struct BlockTitle: View {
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
      Text(name).font(.title3.bold()).accessibilityAddTraits(.isHeader)
      Spacer(minLength: CoronaStyle.compact)
      Button(action: tap) {
        Image(systemName: "plus").fontWeight(.medium)
          .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
          .contentShape(Rectangle())
      }.accessibilityLabel(action)
    }
  }
}

// MARK: - Drive

struct FileImage: View {
  @EnvironmentObject private var h: Hub
  let file: SharedFile
  @State private var image: UIImage?

  var body: some View {
    Color.raised.overlay {
      if let image {
        Image(uiImage: image).resizable().scaledToFill()
      } else {
        Image(systemName: file.image ? "photo" : "doc.text").font(.title2).foregroundStyle(Color.fern)
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
    .accessibilityHidden(true)
    .task(id: h.base + "/\(file.id)") {
      image = nil
      guard file.image, file.size < 17_000_000 else { return }
      let thumbnail = await h.thumbnails.load(file.id, in: h.base, from: h.api)
      if !Task.isCancelled { image = thumbnail }
    }
  }
}

struct FileRow: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let file: SharedFile
  var gallery = false
  var showAuthor = true

  private var details: String {
    guard showAuthor, let author = h.group?.members.first(where: { $0.id == file.user }) else { return file.bytes }
    return file.bytes + " · " + author.name
  }

  var body: some View {
    Button {
      h.openFile(file)
    } label: {
      if gallery {
        VStack(alignment: .leading, spacing: CoronaStyle.compact) {
          FileImage(file: file).aspectRatio(1.25, contentMode: .fit)
          Text(file.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
        }
        .contentShape(Rectangle())
      } else {
        HStack(spacing: CoronaStyle.gap) {
          FileImage(file: file).frame(width: 56, height: 56)
          VStack(alignment: .leading, spacing: 4) {
            Text(file.name).font(.body.weight(.semibold))
              .lineLimit(type.isAccessibilitySize ? nil : 2).truncationMode(.middle)
            Text(details).font(.subheadline).foregroundStyle(Color.quiet)
              .lineLimit(type.isAccessibilitySize ? nil : 1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if !type.isAccessibilitySize {
            Image(systemName: file.image ? "arrow.up.left.and.arrow.down.right" : "square.and.arrow.up")
              .foregroundStyle(Color.fern)
          }
        }
        .contentShape(Rectangle())
      }
    }
    .buttonStyle(TouchFeedback()).foregroundStyle(Color.coronaPearl)
    .accessibilityLabel(localCopy(file.image ? "View photo" : "Share") + " " + file.name)
    .accessibilityValue(details)
  }
}

struct Drive: View {
  private enum Category { case all, photos, videos }
  @EnvironmentObject private var h: Hub
  @Environment(\.uploadAction) private var upload
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.verticalSizeClass) private var height
  @FocusState private var searching: Bool
  @State private var filter = ""
  @State private var category = Category.all
  @State private var target: SharedFile?

  private var query: String { filter.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var canUpload: Bool { h.group != nil && !h.busy && !h.paused }

  var body: some View {
    let source = h.group?.files ?? []
    let needle = query
    let matches = source.filter { file in
      guard needle.isEmpty || file.name.localizedStandardContains(needle) else { return false }
      switch category {
      case .all: return true
      case .photos: return file.image
      case .videos: return file.mime.hasPrefix("video/")
      }
    }
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
        Section {
          if matches.isEmpty {
            emptyState
          } else if category == .photos && !type.isAccessibilitySize {
            LazyVGrid(
              columns: [GridItem(.adaptive(minimum: 132, maximum: 224), spacing: CoronaStyle.gap)],
              spacing: CoronaStyle.inset
            ) {
              ForEach(matches) { file in
                FileRow(file: file, gallery: true).contextMenu { actions(file) }
              }
            }
          } else {
            ForEach(matches) { file in
              FileRow(file: file).padding(.vertical, CoronaStyle.gap)
                .contextMenu { actions(file) }
              if file.id != matches.last?.id { Divider() }
            }
          }
        } header: {
          if !source.isEmpty || category != .all || !filter.isEmpty { filters }
        }
      }
      .frame(maxWidth: 680, alignment: .leading)
      .padding(.horizontal, CoronaStyle.inset).padding(.bottom, CoronaStyle.inset)
      .frame(maxWidth: .infinity)
    }
    .background(Color.coal).navigationTitle(localCopy("Drive"))
    .scrollDismissesKeyboard(.interactively)
    .toolbar {
      ToolbarItem(placement: .topBarLeading) { SpaceButton() }
      ToolbarItem(placement: .topBarTrailing) {
        Button(localCopy("Upload"), systemImage: "arrow.up.doc", action: upload)
          .disabled(!canUpload)
      }
    }
    .refreshable { do { try await h.reload() } catch { h.report(error) } }
    .confirmationDialog(
      localCopy("Delete this file for everyone?"),
      isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
      titleVisibility: .visible, presenting: target
    ) { file in
      Button(localCopy("Delete"), role: .destructive) {
        let path = h.base + "/files/\(file.id)"
        h.run {
          try await h.api.send(path, method: "DELETE")
          try await h.reload()
        }
      }
    } message: { file in
      Text(file.name + "\n" + localCopy("It will disappear from Drive and Chat for all members."))
    }
  }

  private var filters: some View {
    let layout =
      height == .compact
      ? AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
      : AnyLayout(VStackLayout(spacing: CoronaStyle.compact))
    return layout {
      HStack(spacing: CoronaStyle.compact) {
        Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet).accessibilityHidden(true)
        TextField(
          localCopy("Find a file"), text: $filter,
          prompt: Text(localCopy("Find a file")).foregroundStyle(Color.quiet)
        )
        .focused($searching).submitLabel(.search).onSubmit { searching = false }
        .autocorrectionDisabled().textInputAutocapitalization(.never)
        .frame(minHeight: CoronaStyle.minimumTarget)
        if !filter.isEmpty {
          Button {
            filter = ""
          } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet)
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .contentShape(Rectangle())
          }
          .accessibilityLabel(localCopy("Clear"))
        }
      }
      .padding(.leading, CoronaStyle.gap).padding(.trailing, filter.isEmpty ? CoronaStyle.gap : 0)
      .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
      if type.isAccessibilitySize {
        categories.pickerStyle(.menu).frame(minHeight: CoronaStyle.minimumTarget)
      } else {
        categories.pickerStyle(.segmented).frame(minHeight: CoronaStyle.minimumTarget)
      }
    }
    .padding(.vertical, CoronaStyle.compact).background(Color.coal)
  }

  private var categories: some View {
    Picker(localCopy("Show"), selection: $category) {
      Text(localCopy("All files")).tag(Category.all)
      Text(localCopy("Photos")).tag(Category.photos)
      Text(localCopy("Videos")).tag(Category.videos)
    }
  }

  @ViewBuilder private var emptyState: some View {
    if h.group == nil {
      NoSpaces()
    } else if !query.isEmpty || category != .all {
      VStack(spacing: CoronaStyle.compact) {
        Label(
          localCopy(query.isEmpty ? (category == .videos ? "No videos yet" : "No photos yet") : "No matches"),
          systemImage: query.isEmpty ? (category == .videos ? "video" : "photo") : "magnifyingglass"
        )
        .font(.headline).foregroundStyle(Color.quiet)
        Button(localCopy("Reset filters")) {
          filter = ""
          category = .all
          searching = false
        }
        .frame(minHeight: CoronaStyle.minimumTarget)
      }
      .frame(maxWidth: .infinity).padding(.top, height == .compact ? CoronaStyle.compact : CoronaStyle.section)
    } else {
      ContentUnavailableView {
        Label(localCopy("No files yet"), systemImage: "folder")
      } description: {
        Text(localCopy(h.paused ? "Conversation paused" : "Share files up to 64 MB each."))
      } actions: {
        if !h.paused {
          Button(localCopy("Upload"), systemImage: "arrow.up.doc", action: upload)
            .disabled(!canUpload)
        }
      }
    }
  }

  @ViewBuilder private func actions(_ file: SharedFile) -> some View {
    if file.image {
      Button(localCopy("Share"), systemImage: "square.and.arrow.up") { h.openFile(file, sharing: true) }
    }
    if h.owner || file.user == h.me {
      Button(localCopy("Delete file"), systemImage: "trash", role: .destructive) { target = file }
    }
  }
}

// MARK: - Events

struct EventRow: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let item: Gathering

  var body: some View {
    Button {
      h.sheet = .event(item)
    } label: {
      HStack(spacing: CoronaStyle.gap) {
        if !type.isAccessibilitySize {
          VStack(spacing: 2) {
            Text(item.date, format: .dateTime.month(.abbreviated)).font(.footnote.weight(.bold))
              .textCase(.uppercase).foregroundStyle(Color.bloom)
            Text(item.date, format: .dateTime.day()).font(.title2.weight(.semibold))
          }
          .padding(.horizontal, CoronaStyle.compact).padding(.vertical, 4)
          .frame(minWidth: 56, minHeight: 56).fixedSize()
          .background(Color.bloom.opacity(0.12), in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
        }
        VStack(alignment: .leading, spacing: 4) {
          Text(item.title).font(.headline).lineLimit(type.isAccessibilitySize ? nil : 2)
          if type.isAccessibilitySize {
            Text(item.date, format: .dateTime.month().day().hour().minute())
              .font(.subheadline).foregroundStyle(Color.bloom)
          } else {
            Text(item.date, format: .dateTime.weekday().hour().minute())
              .font(.subheadline).foregroundStyle(Color.quiet)
          }
          if !item.location.isEmpty {
            Text(item.location).lineLimit(type.isAccessibilitySize ? nil : 1)
              .font(.subheadline).foregroundStyle(Color.quiet)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.quiet)
      }
      .foregroundStyle(Color.coronaPearl).contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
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
        ToolbarItem(placement: .topBarLeading) { SpaceButton() }
        ToolbarItem(placement: .topBarTrailing) {
          Button(localCopy("Plan event"), systemImage: "plus") { h.sheet = .plan }.disabled(h.group == nil)
        }
      }
      .refreshable { try? await h.reload() }
  }
}
