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
        Button {
          h.sheet = .join
        } label: {
          Text(localCopy("Join a space")).frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }
      }.frame(maxWidth: 420)
    }
  }
}

struct Spaces: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  @State private var recordings = RecordingPlayer()
  let panels: Namespace.ID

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
    .recordingSession(recordings)
    .refreshable { do { try await h.reload() } catch { h.report(error) } }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) { SpaceButton(overview: true) }
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }
          .disabled(h.group == nil)
          .panelSource(.spaceSearch, in: panels)
        Button {
          h.sheet = .account
        } label: {
          Avatar(name: h.person?.name ?? "", id: h.me, size: 32)
            .frame(width: CoronaStyle.minimumTarget, height: CoronaStyle.minimumTarget).contentShape(Rectangle())
        }.accessibilityLabel(localCopy("Account")).panelSource(.account, in: panels)
      }
    }
  }

  private func overview(_ group: SpaceContents) -> some View {
    let membership =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.compact))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
    return VStack(alignment: .leading, spacing: CoronaStyle.gap) {
      if h.direct {
        Text(localCopy("Direct conversation")).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
      } else if !group.space.about.isEmpty {
        Text(group.space.about).font(.title3.weight(.medium))
          .fixedSize(horizontal: false, vertical: true)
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
        Image(systemName: file.image ? "photo" : file.video ? "video" : "doc.text")
          .font(.title2).foregroundStyle(Color.fern)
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
  @Environment(RecordingPlayer.self) private var media
  @Environment(\.dynamicTypeSize) private var type
  @Namespace private var origin
  @State private var source = PhotoSource()
  let file: SharedFile
  var gallery = false
  var showAuthor = true
  var remove: (() -> Void)? = nil

  private var details: String {
    guard showAuthor, let author = h.group?.members.first(where: { $0.id == file.user }) else { return file.bytes }
    return file.bytes + " · " + author.name
  }

  var body: some View {
    if file.audio {
      DriveRecording(file: file, details: details, remove: remove)
    } else if file.video && media.film.source?.id == file.id {
      VStack(spacing: 4) {
        HStack {
          Text(file.name).font(.headline).lineLimit(2).truncationMode(.middle)
            .frame(maxWidth: .infinity, alignment: .leading)
          Button(localCopy("Share"), systemImage: "square.and.arrow.up") { h.openFile(file, sharing: true) }
            .labelStyle(.iconOnly).frame(width: 44, height: 44)
          Button(localCopy("Close"), systemImage: "xmark") { media.stop() }
            .labelStyle(.iconOnly).frame(width: 44, height: 44)
        }
        .buttonStyle(TouchFeedback(rays: false))
        FilmAttachment(source: .shared(file), audio: media)
      }
    } else {
      document
    }
  }

  private var document: some View {
    Button {
      if file.video {
        media.openVideo(.shared(file), in: h)
      } else {
        h.openFile(file, source: origin, frame: source.frame)
      }
    } label: {
      if gallery {
        VStack(alignment: .leading, spacing: CoronaStyle.compact) {
          FileImage(file: file).aspectRatio(1.25, contentMode: .fit).photoSource(origin, location: source)
          Text(file.name).font(.subheadline.weight(.medium)).lineLimit(1).truncationMode(.middle)
        }
        .contentShape(Rectangle())
      } else {
        HStack(spacing: CoronaStyle.gap) {
          FileImage(file: file).frame(width: 56, height: 56).photoSource(origin, location: source)
          VStack(alignment: .leading, spacing: 4) {
            Text(file.name).font(.body.weight(.semibold))
              .lineLimit(type.isAccessibilitySize ? nil : 2).truncationMode(.middle)
            Text(details).font(.subheadline).foregroundStyle(Color.quiet)
              .lineLimit(type.isAccessibilitySize ? nil : 1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if !type.isAccessibilitySize {
            Image(systemName: file.image || file.video ? "arrow.up.left.and.arrow.down.right" : "square.and.arrow.up")
              .foregroundStyle(Color.fern)
          }
        }
        .contentShape(Rectangle())
      }
    }
    .buttonStyle(TouchFeedback()).foregroundStyle(Color.coronaPearl)
    .accessibilityLabel(localCopy(file.image ? "View photo" : file.video ? "Open file" : "Share") + " " + file.name)
    .accessibilityValue(details)
  }
}

private struct DriveRecording: View {
  @EnvironmentObject private var hub: Hub
  @Environment(RecordingPlayer.self) private var audio
  let file: SharedFile
  let details: String
  let remove: (() -> Void)?

  var body: some View {
    RecordingCard(name: file.name) {
      RecordingControl(
        audio: audio, id: file.id, name: file.name, details: details, sizeLabel: file.bytes,
        preview: file.audioPreview, action: { audio.play(file, in: hub) }
      ) {
        RecordingActions(audio: audio, file: file)
        if let remove, hub.owner || file.user == hub.me {
          Button(localCopy("Delete file"), systemImage: "trash", role: .destructive, action: remove)
        }
      } accessory: {
        EmptyView()
      }
      .id(file.id)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

// The menu keeps the selected label visible at large text sizes. In the
// horizontal layout the entire segment, including its padding, is tappable.
struct FilterChoices<Value: Hashable>: View {
  let title: String
  let values: [Value]
  @Binding var selection: Value
  let tint: Color
  let label: (Value) -> String
  @Namespace private var highlight
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    ViewThatFits(in: .horizontal) {
      if !type.isAccessibilitySize {
        HStack(spacing: CoronaStyle.compact) {
          ForEach(values, id: \.self) { value in
            Button {
              if value != selection { selection = value }
            } label: {
              Text(label(value)).font(.subheadline.weight(.semibold))
                .padding(.horizontal, CoronaStyle.compact)
                .frame(minWidth: CoronaStyle.minimumTarget)
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
                .foregroundStyle(value == selection ? tint : Color.quiet)
                .background {
                  if value == selection {
                    RoundedRectangle(cornerRadius: CoronaStyle.radiusSmall, style: .continuous)
                      .fill(tint.opacity(0.15)).padding(3)
                      .matchedGeometryEffect(id: "selection", in: highlight)
                  }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(TouchFeedback())
            .accessibilityAddTraits(value == selection ? .isSelected : [])
          }
        }
        .animation(reduced ? nil : .smooth(duration: CoronaStyle.transition), value: selection)
      }
      Menu {
        Picker(title, selection: $selection) {
          ForEach(values, id: \.self) { value in Text(label(value)).tag(value) }
        }
      } label: {
        HStack {
          ViewThatFits(in: .horizontal) {
            Text(label(selection)).font(.subheadline.weight(.semibold))
              .fixedSize(horizontal: true, vertical: false)
            Text(label(selection)).font(.caption.weight(.semibold))
              .lineLimit(2).minimumScaleFactor(0.8).fixedSize(horizontal: false, vertical: true)
          }
          Image(systemName: "chevron.down").font(.caption.weight(.semibold))
        }
        .padding(.horizontal, CoronaStyle.gap)
        .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
        .foregroundStyle(tint).contentShape(Rectangle())
      }
      .buttonStyle(TouchFeedback()).menuIndicator(.hidden)
      .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
      .accessibilityLabel(title).accessibilityValue(label(selection))
    }
    .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
  }
}

struct Drive: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.verticalSizeClass) private var height
  @FocusState private var searching: Bool
  @Bindable var context: SpaceContext
  @State private var target: SharedFile?
  @State private var recordings = RecordingPlayer()

  private var query: String { context.fileFilter.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var canUpload: Bool { h.canSend && !h.busy }

  var body: some View {
    let matches = context.matchingFiles(in: h.group)
    ScrollView {
      Group {
        if matches.isEmpty {
          emptyState
        } else if context.files == .photos && !type.isAccessibilitySize {
          LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 132, maximum: 224), spacing: CoronaStyle.gap)],
            spacing: CoronaStyle.inset
          ) {
            ForEach(matches) { file in
              FileRow(file: file, gallery: true).contextMenu { actions(file) }.id(file.id)
            }
          }.scrollTargetLayout()
        } else {
          LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(matches) { file in
              FileRow(file: file, remove: { target = file }).padding(.vertical, CoronaStyle.gap)
                .contextMenu { actions(file) }
                .overlay(alignment: .bottom) {
                  if file.id != matches.last?.id { Divider().padding(.leading, 56 + CoronaStyle.gap) }
                }
                .id(file.id)
            }
          }.scrollTargetLayout()
        }
      }
      .frame(maxWidth: 680, alignment: .leading)
      .padding(.horizontal, CoronaStyle.inset).padding(.bottom, CoronaStyle.inset)
      .frame(maxWidth: .infinity)
    }
    .scrollPosition(id: $context.firstFile, anchor: .top)
    .recordingSession(recordings)
    .onChange(of: context.fileFilter) { if context.openRecording == nil { context.firstFile = matches.first?.id } }
    .onChange(of: context.files) { if context.openRecording == nil { context.firstFile = matches.first?.id } }
    .task(id: context.openRecording) {
      guard let request = context.openRecording else { return }
      // Let the filter and scroll target update in the same layout pass.
      await Task.yield()
      guard !Task.isCancelled, context.openRecording == request else { return }
      context.openRecording = nil
      guard h.screenRevision == request.screen, h.tab == 2,
        let file = matches.first(where: { $0.id == request.id && ($0.audio || $0.video) })
      else { return }
      context.firstFile = file.id
      if file.video { recordings.openVideo(.shared(file), in: h) } else { recordings.play(file, in: h) }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      if !(h.group?.files.isEmpty ?? true) || context.files != .all || !context.fileFilter.isEmpty {
        VStack(alignment: .leading, spacing: CoronaStyle.compact) {
          if height != .compact && !type.isAccessibilitySize {
            Text(localCopy("Drive")).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
          }
          filters
        }
        .frame(maxWidth: 680).padding(.horizontal, CoronaStyle.inset)
        .frame(maxWidth: .infinity).background(Color.coal)
      }
    }
    .background(Color.coal).navigationTitle(localCopy("Drive")).navigationBarTitleDisplayMode(.inline)
    .scrollDismissesKeyboard(.interactively)
    .toolbar {
      ToolbarItem(placement: .principal) { SpaceButton() }
      ToolbarItem(placement: .topBarTrailing) {
        Button(localCopy("Upload"), systemImage: "arrow.up.doc", action: h.chooseAttachment)
          .tint(Color.fern).disabled(!canUpload)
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
          localCopy("Find a file"), text: $context.fileFilter,
          prompt: Text(localCopy("Find a file")).foregroundStyle(Color.quiet)
        )
        .focused($searching).submitLabel(.search).onSubmit { searching = false }
        .autocorrectionDisabled().textInputAutocapitalization(.never)
        .frame(minHeight: CoronaStyle.minimumTarget)
        if !context.fileFilter.isEmpty {
          Button {
            context.fileFilter = ""
          } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet)
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .contentShape(Rectangle())
          }
          .accessibilityLabel(localCopy("Clear"))
        }
      }
      .padding(.leading, CoronaStyle.gap).padding(.trailing, context.fileFilter.isEmpty ? CoronaStyle.gap : 0)
      .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
      FilterChoices(
        title: localCopy("Show"), values: [.all, .photos, .videos], selection: $context.files, tint: .fern
      ) { value in
        switch value {
        case .all: return localCopy("All files")
        case .photos: return localCopy("Photos")
        case .videos: return localCopy("Videos")
        }
      }
    }
    .padding(.vertical, CoronaStyle.compact).background(Color.coal)
  }

  @ViewBuilder private var emptyState: some View {
    if h.group == nil {
      NoSpaces()
    } else if !query.isEmpty || context.files != .all {
      VStack(spacing: CoronaStyle.compact) {
        Label(
          localCopy(query.isEmpty ? (context.files == .videos ? "No videos yet" : "No photos yet") : "No matches"),
          systemImage: query.isEmpty ? (context.files == .videos ? "video" : "photo") : "magnifyingglass"
        )
        .font(.headline).foregroundStyle(Color.quiet)
        Button {
          context.fileFilter = ""
          context.files = .all
          searching = false
        } label: {
          Text(localCopy("Reset filters")).frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback(rays: false))
      }
      .frame(maxWidth: .infinity).padding(.top, height == .compact ? CoronaStyle.compact : CoronaStyle.section)
    } else {
      ContentUnavailableView {
        Label(localCopy("No files yet"), systemImage: "folder")
      } description: {
        Text(localCopy(h.paused ? "Conversation paused" : "Share files up to 64 MB each."))
      } actions: {
        if !h.paused {
          Button(localCopy("Upload"), systemImage: "arrow.up.doc", action: h.chooseAttachment)
            .disabled(!canUpload)
        }
      }
    }
  }

  @ViewBuilder private func actions(_ file: SharedFile) -> some View {
    if file.audio {
      RecordingActions(audio: recordings, file: file)
    } else if file.image || file.video {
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
  var embedded = false

  private var inlineDate: Bool { type.isAccessibilitySize || (embedded && type > .large) }

  var body: some View {
    Button {
      h.sheet = .event(item)
    } label: {
      HStack(spacing: CoronaStyle.gap) {
        if !inlineDate {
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
          Text(item.title).font(.headline).lineLimit(type.isAccessibilitySize ? nil : 3)
            .fixedSize(horizontal: false, vertical: true)
          if inlineDate {
            Text(item.date, format: .dateTime.month().day().hour().minute())
              .font(.subheadline).foregroundStyle(Color.bloom)
          } else {
            Text(item.date, format: .dateTime.weekday().hour().minute())
              .font(.subheadline).foregroundStyle(Color.quiet)
          }
          if !item.location.isEmpty {
            Text(item.location).lineLimit(type > .xLarge ? nil : 2)
              .font(.subheadline).foregroundStyle(Color.quiet)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.quiet)
          .accessibilityHidden(true)
      }
      .foregroundStyle(Color.coronaPearl).contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
  }
}
private struct AttendanceMark: Shape {
  func path(in rect: CGRect) -> Path {
    var path = Path()
    path.move(to: CGPoint(x: rect.width * 4.5 / 24, y: rect.midY))
    path.addLine(to: CGPoint(x: rect.width * 10 / 24, y: rect.height * 17 / 24))
    path.addLine(to: CGPoint(x: rect.width * 20 / 24, y: rect.height * 6.5 / 24))
    return path
  }
}

struct Votes: View {
  @EnvironmentObject var h: Hub
  @Environment(\.accessibilityReduceMotion) private var reduced
  let item: Gathering
  @State private var saving = false
  private var answer: String? {
    h.group?.responses.first(where: { $0.event == item.id && $0.user == h.me })?.status
  }
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: CoronaStyle.compact) { choices }
      VStack(alignment: .leading, spacing: CoronaStyle.compact) { choices }
    }
    .disabled(saving || h.changingSpace)
  }
  var choices: some View {
    ForEach(["going", "maybe", "declined"], id: \.self) { value in
      let selected = answer == value
      let label = localCopy(value == "going" ? "Going" : value == "maybe" ? "Maybe" : "Can’t go")
      Button {
        guard !saving, value != answer else { return }
        saving = true
        let client = h.api
        let space = h.base
        h.run {
          defer { saving = false }
          try await client.send(space + "/events/\(item.id)/rsvp", ["status": value])
          if h.base == space && h.session?.token == client.token { try await h.reload() }
        }
      } label: {
        HStack(spacing: 5) {
          AttendanceMark()
            .trim(from: 0, to: selected ? 1 : 0)
            .stroke(style: StrokeStyle(lineWidth: 1.6, lineCap: .round, lineJoin: .round))
            .frame(width: 16, height: 16)
            .opacity(selected ? 1 : 0)
            .animation(
              selected && !reduced ? .timingCurve(CoronaStyle.recordingCurve, duration: 0.234) : nil, value: selected
            )
            .accessibilityHidden(true)
          Text(label).font(.subheadline.weight(selected ? .bold : .medium))
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 3).padding(.vertical, 4)
        .frame(minWidth: CoronaStyle.minimumTarget, minHeight: 46)
        .foregroundStyle(selected ? Color.fern : Color.quiet)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain).accessibilityLabel(label)
      .accessibilityAddTraits(selected ? .isSelected : [])
    }
  }
}
struct Events: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  @Bindable var context: SpaceContext
  @State private var choosingDay = false
  @State private var candidate = Date()

  var body: some View {
    let events = context.matchingEvents(in: h.group)
    ScrollView {
      VStack(alignment: .leading, spacing: CoronaStyle.inset) {
        if h.group == nil {
          NoSpaces()
        } else {
          if events.isEmpty {
            empty
          } else {
            LazyVStack(alignment: .leading, spacing: CoronaStyle.inset) {
              ForEach(events) { event in
                VStack(alignment: .leading, spacing: CoronaStyle.gap) {
                  EventRow(item: event)
                  if event.finish > Date() { Votes(item: event) }
                  Divider()
                }.id(event.id)
              }
            }.scrollTargetLayout()
          }
          Button {
            h.run { try await h.download(h.base + "/calendar.ics", name: "Events.ics") }
          } label: {
            Label(localCopy("Export calendar"), systemImage: "square.and.arrow.up")
              .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget, alignment: .leading)
              .contentShape(Rectangle())
          }
          .buttonStyle(TouchFeedback())
        }
      }
      .frame(maxWidth: 680, alignment: .leading)
      .padding(.horizontal, CoronaStyle.inset).padding(.bottom, CoronaStyle.inset)
      .frame(maxWidth: .infinity)
    }
    .scrollPosition(id: $context.firstEvent, anchor: .top)
    .onChange(of: context.day) { context.firstEvent = events.first?.id }
    .onChange(of: context.past) { context.firstEvent = events.first?.id }
    .safeAreaInset(edge: .top, spacing: 0) {
      if h.group != nil { filters }
    }
    .background(Color.coal).navigationTitle(localCopy("Events")).navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .principal) { SpaceButton() }
      ToolbarItemGroup(placement: .topBarTrailing) {
        if type.isAccessibilitySize && h.group != nil {
          Button(localCopy("Choose a date"), systemImage: "calendar", action: selectDay)
            .popover(isPresented: $choosingDay) { calendar }
        }
        Button(localCopy("Plan event"), systemImage: "plus") { h.sheet = .plan }
          .tint(Color.bloom).disabled(h.group == nil)
      }
    }
    .refreshable { do { try await h.reload() } catch { h.report(error) } }
  }

  private var empty: some View {
    let title =
      context.day != nil
      ? localCopy("No events on this day.")
      : context.past ? localCopy("No past events") : localCopy("No upcoming events")
    return ContentUnavailableView {
      Label(title, systemImage: "calendar")
    } actions: {
      if context.day != nil || !context.past {
        Button {
          h.sheet = .plan
        } label: {
          Text(localCopy("Plan event")).frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback())
      }
    }
  }

  private func selectDay() {
    candidate = context.day ?? Date()
    choosingDay = true
  }

  private var filters: some View {
    HStack(spacing: CoronaStyle.compact) {
      if context.day == nil {
        FilterChoices(
          title: localCopy("Show"), values: [false, true], selection: $context.past, tint: .bloom
        ) { past in
          past ? localCopy("Past") : localCopy("Upcoming")
        }
      }
      if type.isAccessibilitySize {
        if let day = context.day {
          Text(day.formatted(date: .numeric, time: .omitted)).font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityLabel(day.formatted(date: .long, time: .omitted))
        }
      } else {
        Button(action: selectDay) {
          HStack(spacing: CoronaStyle.compact) {
            Image(systemName: "calendar")
            if let day = context.day {
              Text(day, format: .dateTime.day().month(.wide).year())
                .font(.headline).frame(maxWidth: .infinity, alignment: .leading)
            }
          }
          .padding(.horizontal, context.day == nil ? 0 : CoronaStyle.gap)
          .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
          .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
          .contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback())
        .accessibilityLabel(localCopy("Choose a date"))
        .accessibilityValue(context.day?.formatted(date: .long, time: .omitted) ?? "")
        .popover(isPresented: $choosingDay) { calendar }
      }
      if context.day != nil {
        Button {
          context.day = nil
        } label: {
          Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
            .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback(rays: false)).accessibilityLabel(localCopy("Clear date"))
      }
    }
    .frame(maxWidth: 680).padding(.horizontal, CoronaStyle.inset)
    .padding(.top, CoronaStyle.compact).padding(.bottom, CoronaStyle.inset)
    .frame(maxWidth: .infinity).background(Color.coal)
  }

  private var calendar: some View {
    NavigationStack {
      ScrollView {
        DatePicker(localCopy("Choose a date"), selection: $candidate, displayedComponents: .date)
          .datePickerStyle(.graphical)
          .padding(.horizontal, CoronaStyle.compact)
      }
      .background(Color.coal)
      .navigationTitle(localCopy("Choose a date")).toolbarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(localCopy("Cancel")) { choosingDay = false }.keyboardShortcut(.cancelAction)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(localCopy("Done")) {
            context.day = Calendar.current.startOfDay(for: candidate)
            choosingDay = false
          }.keyboardShortcut(.defaultAction)
        }
      }
    }
    .frame(idealWidth: 360, idealHeight: 450)
    .presentationDetents([.height(450), .large])
    .presentationDragIndicator(.visible)
  }
}
