import SwiftUI

struct SpaceButton: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.dynamicTypeSize) private var type
  var chat = false
  var overview = false

  private var title: String { hub.group?.space.name ?? localCopy("Spaces") }
  private var channel: String? {
    guard chat && !hub.direct, let room = hub.current else { return nil }
    return "# " + room.name
  }

  var body: some View {
    Button {
      hub.switching = true
    } label: {
      HStack(spacing: CoronaStyle.compact) {
        if overview && !type.isAccessibilitySize {
          CoronaMark().frame(width: 24, height: 24).accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 0) {
          Text(title).font(type.isAccessibilitySize ? .footnote.weight(.semibold) : .headline)
            .lineLimit(1).minimumScaleFactor(type.isAccessibilitySize ? 0.7 : 0.85)
            .truncationMode(.middle)
          if let channel, type <= .xLarge {
            Text(channel).font(.caption.weight(.medium)).foregroundStyle(Color.lagoon)
              .lineLimit(1).truncationMode(.middle)
          }
        }
        Image(systemName: "chevron.down").font(.caption.weight(.semibold))
          .imageScale(type.isAccessibilitySize ? .small : .medium)
          .foregroundStyle(chat ? Color.lagoon : Color.quiet)
      }
      .frame(
        minWidth: CoronaStyle.minimumTarget, maxWidth: type.isAccessibilitySize ? 420 : chat ? 190 : 260,
        minHeight: CoronaStyle.minimumTarget, alignment: .leading
      )
      .contentShape(Rectangle())
    }
    .foregroundStyle(Color.coronaPearl)
    .accessibilityLabel(localCopy("Switch space"))
    .accessibilityValue(channel.map { title + " · " + $0 } ?? title)
    .accessibilityInputLabels([Text(title), Text(localCopy("Switch space"))])
    // Let the navigation title use the available width after the trailing
    // controls. A system icon-only toolbar item can discard both text lines.
    .frame(minWidth: CoronaStyle.minimumTarget, idealWidth: 640, maxWidth: .infinity, alignment: .leading)
  }
}

struct UnreadCount: View {
  let count: Int

  var body: some View {
    if count > 0 {
      Text(count.formatted()).font(.caption.bold()).monospacedDigit()
        .padding(.horizontal, CoronaStyle.compact).padding(.vertical, 3)
        .foregroundStyle(Color.coal).background(Color.lagoon, in: Capsule())
        .accessibilityLabel(localCopy("Unread") + " " + count.formatted())
    }
  }
}

struct ChannelButton: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.dynamicTypeSize) private var type
  let room: Room
  var picker = false

  var body: some View {
    let selected = hub.room == room.id
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
    Button {
      if picker { hub.switching = false }
      if !picker || !selected || hub.tab != 1 { hub.showRoom(room.id) }
    } label: {
      layout {
        if !type.isAccessibilitySize {
          Image(systemName: "number").foregroundStyle(selected ? Color.lagoon : Color.quiet)
        }
        Text(type.isAccessibilitySize ? "# " + room.name : room.name)
          .fontWeight(selected || room.unread > 0 ? .semibold : .regular)
          .lineLimit(type.isAccessibilitySize ? nil : 2)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
        if room.unread > 0 || selected || (!picker && !type.isAccessibilitySize) {
          HStack(spacing: CoronaStyle.gap) {
            UnreadCount(count: room.unread)
            if selected {
              Image(systemName: "checkmark").font(.subheadline.bold()).foregroundStyle(Color.lagoon)
            } else if !picker && !type.isAccessibilitySize {
              Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.quiet)
            }
          }
        }
      }
      .foregroundStyle(selected ? Color.lagoon : Color.coronaPearl)
      .frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
    .accessibilityLabel("# " + room.name)
    .accessibilityValue(room.unread > 0 ? localCopy("Unread") + " " + room.unread.formatted() : "")
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityHint(localCopy("Open chat"))
  }
}

struct SpacePicker: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var entered = false
  @State private var query = ""
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.verticalSizeClass) private var height
  @State private var searching = false

  private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var showsChannels: Bool { hub.group != nil && !hub.direct }
  private var groups: [Space] {
    let direct = needle.hasPrefix("@")
    let name = direct ? String(needle.dropFirst()) : needle
    return hub.groups.filter {
      (!direct || ($0.peer ?? 0) > 0) && (name.isEmpty || $0.name.localizedStandardContains(name))
    }
  }
  private var rooms: [Room] {
    guard showsChannels else { return [] }
    let name = needle.hasPrefix("#") ? needle.dropFirst().trimmingCharacters(in: .whitespaces) : needle
    return (hub.group?.rooms ?? []).filter { name.isEmpty || $0.name.localizedStandardContains(name) }
  }

  @ViewBuilder private func section(_ title: String, choices: [Space]) -> some View {
    if !choices.isEmpty {
      Section(title) {
        ForEach(choices) { group in SpaceChoice(group: group) }
      }
      .listRowBackground(Color.raised)
    }
  }

  private func spaceLine(_ spaces: [Space]) -> some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal) {
        HStack(spacing: 3) {
          ForEach(spaces) { group in
            SpaceChoice(
              group: group, detail: group.id == hub.previousSpace ? localCopy("Previous space") : nil, inline: true
            )
            .id(group.id)
          }
        }
      }
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .onAppear {
        if let id = hub.group?.space.id { proxy.scrollTo(id, anchor: .center) }
        entered = true
      }
      .scaleEffect(x: entered || reduced ? 1 : 0.88, y: 1)
      .opacity(entered || reduced ? 1 : 0.2)
      .animation(reduced ? nil : .timingCurve(0.19, 0.85, 0.25, 1, duration: 0.174), value: entered)
    }
  }

  private var searchField: some View {
    let title = localCopy(showsChannels ? "Space, channel or person" : "Space or person")
    return HStack(spacing: CoronaStyle.compact) {
      Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet).accessibilityHidden(true)
      SearchEntry(label: title, text: $query, active: $searching)
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("spacePickerSearch")
      if !query.isEmpty {
        Button {
          query = ""
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet)
            .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback(rays: false)).accessibilityLabel(localCopy("Clear"))
      }
    }
    .padding(.leading, CoronaStyle.gap).padding(.trailing, query.isEmpty ? CoronaStyle.gap : 0)
    .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
    .padding(.horizontal, CoronaStyle.inset).padding(.top, CoronaStyle.compact)
    .background(Color.coal)
  }

  var body: some View {
    let matches = groups
    let channels = rooms
    let spaces = matches.filter { ($0.peer ?? 0) == 0 }
    let direct = matches.filter { ($0.peer ?? 0) != 0 }
    let lastChat = needle.isEmpty ? direct.first { $0.id == hub.previousDirect } : nil
    NavigationStack {
      List {
        if !spaces.isEmpty {
          Section(localCopy("Spaces")) {
            spaceLine(spaces)
              .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
              .listRowBackground(Color.clear)
          }
        }
        if let lastChat {
          Section {
            SpaceChoice(group: lastChat, detail: localCopy("Previous conversation"))
          }.listRowBackground(Color.raised)
        }
        if !channels.isEmpty {
          Section {
            ForEach(channels) { room in
              ChannelButton(room: room, picker: true)
                .listRowInsets(EdgeInsets(top: 4, leading: 14, bottom: 4, trailing: 14))
            }
          } header: {
            Text(localCopy("Channels") + " · " + (hub.group?.space.name ?? ""))
          }
          .listRowBackground(Color.raised)
        }
        section(localCopy("Direct messages"), choices: direct.filter { $0.id != lastChat?.id })
        if matches.isEmpty && channels.isEmpty && !needle.isEmpty {
          Text(localCopy("No matches")).foregroundStyle(Color.quiet)
            .listRowBackground(Color.raised)
        }
      }
      .listSectionSpacing(CoronaStyle.compact)
      .scrollContentBackground(.hidden).background(Color.coal)
      .scrollDismissesKeyboard(.interactively)
      .safeAreaInset(edge: .top, spacing: 0) { searchField }
      .onChange(of: query) { hub.cancelPickerSwitch() }
      .navigationTitle(localCopy("Switch space")).toolbarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .topBarTrailing) {
          Menu {
            if showsChannels {
              Button(localCopy("New channel"), systemImage: "number") { hub.leavePicker(for: .channel) }
            }
            if hub.group != nil {
              Button(localCopy("Members"), systemImage: "person.2") { hub.leavePicker(for: .members) }
              Button(localCopy("Plan event"), systemImage: "calendar.badge.plus") { hub.leavePicker(for: .plan) }
                .disabled(hub.paused)
            }
            Button(localCopy("Create space"), systemImage: "plus") { hub.leavePicker(for: .space) }
            Button(localCopy("Join a space"), systemImage: "link") { hub.leavePicker(for: .join) }
          } label: {
            Image(systemName: "ellipsis.circle")
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .contentShape(Rectangle())
          }
          .accessibilityLabel(localCopy("More actions"))
          Button {
            hub.switching = false
          } label: {
            Image(systemName: "xmark")
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .contentShape(Rectangle())
          }
          .accessibilityLabel(localCopy(hub.pickerTarget == nil ? "Done" : "Cancel"))
          .accessibilityIdentifier("spacePickerDone")
          .keyboardShortcut(.cancelAction)
        }
      }
    }
    .presentationDetents(type.isAccessibilitySize || height == .compact ? [.large] : [.height(440), .large])
    .presentationDragIndicator(.visible)
  }
}

private struct SpaceChoice: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduced
  let group: Space
  var detail: String?
  var inline = false

  var body: some View {
    let selected = group.id == hub.group?.space.id
    let waiting = group.id == hub.pickerTarget?.id
    let failure = group.id == hub.pickerFailure?.id ? hub.pickerFailure?.message : nil
    let label =
      waiting
      ? localCopy("Switching to {name}…").replacingOccurrences(of: "{name}", with: group.name) : group.name
    let layout =
      type.isAccessibilitySize && !inline
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(spacing: inline ? 5 : CoronaStyle.gap))
    VStack(alignment: .leading, spacing: CoronaStyle.compact) {
      Button {
        if waiting { hub.cancelPickerSwitch() } else { hub.chooseSpace(group) }
      } label: {
        layout {
          if !inline && !type.isAccessibilitySize {
            if waiting {
              ProgressView().frame(width: 34, height: 34)
            } else {
              Avatar(name: group.name, id: group.peer.flatMap { $0 > 0 ? $0 : nil } ?? group.color, size: 34)
            }
          }
          VStack(alignment: .leading, spacing: 2) {
            Text(label).font(inline ? .subheadline : .body).fontWeight(selected || waiting ? .semibold : .regular)
              .lineLimit(inline ? 1 : type.isAccessibilitySize || waiting ? nil : 2)
              .fixedSize(horizontal: inline, vertical: true)
            if let detail, !waiting && !inline { Text(detail).font(.footnote).foregroundStyle(Color.quiet) }
          }.frame(maxWidth: .infinity, alignment: .leading)
          if waiting {
            if type.isAccessibilitySize {
              Label(localCopy("Cancel"), systemImage: "xmark.circle").font(.subheadline)
            } else {
              Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
            }
          } else if group.unread > 0 || selected {
            HStack(spacing: CoronaStyle.gap) {
              UnreadCount(count: group.unread)
              if selected { Image(systemName: "checkmark").font(.subheadline.bold()) }
            }
          }
        }
        .foregroundStyle(selected && inline ? Color.fern : Color.coronaPearl)
        .padding(.horizontal, inline ? 9 : 0)
        .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
      }
      .buttonStyle(TouchFeedback(rays: !waiting && !selected))
      .accessibilityLabel(waiting ? localCopy("Cancel") : group.name)
      .accessibilityValue(
        waiting ? label : group.unread > 0 ? localCopy("Unread") + " " + group.unread.formatted() : ""
      )
      .accessibilityAddTraits(selected ? .isSelected : [])
      .accessibilityHint(waiting ? "" : detail ?? "")
      if let failure {
        layout {
          Text(failure).font(.subheadline).foregroundStyle(Color.quiet)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
          Button {
            hub.chooseSpace(group)
          } label: {
            Text(localCopy("Try again")).font(.subheadline.bold())
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .contentShape(Rectangle())
          }.buttonStyle(TouchFeedback()).layoutPriority(1)
        }
        .transition(.opacity)
      }
    }
    .animation(reduced ? nil : .easeOut(duration: CoronaStyle.response), value: failure)
    .onChange(of: waiting) { if waiting { AccessibilityNotification.Announcement(label).post() } }
    .onChange(of: failure) {
      if let failure { AccessibilityNotification.Announcement(failure).post() }
    }
  }
}
