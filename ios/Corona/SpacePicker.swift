import SwiftUI

struct SpaceButton: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.dynamicTypeSize) private var type
  var chat = false
  var overview = false

  private var title: String {
    if chat && !hub.direct, let room = hub.current { return "# " + room.name }
    if overview { return localCopy("Spaces") }
    return hub.group?.space.name ?? localCopy("Spaces")
  }

  var body: some View {
    Button {
      hub.switching = true
    } label: {
      HStack(spacing: CoronaStyle.compact) {
        if overview { CoronaMark().frame(width: 24, height: 24) }
        VStack(alignment: .leading, spacing: 0) {
          Text(title).font(.headline).lineLimit(1).truncationMode(.middle)
          if chat && !hub.direct && !type.isAccessibilitySize, let name = hub.group?.space.name {
            Text(name).font(.caption).foregroundStyle(Color.quiet).lineLimit(1)
          }
        }
        Image(systemName: "chevron.down").font(.caption.weight(.semibold))
          .foregroundStyle(chat ? Color.lagoon : Color.quiet)
      }
      .frame(maxWidth: chat ? 165 : 210, minHeight: CoronaStyle.minimumTarget, alignment: .leading)
      .contentShape(Rectangle())
    }
    .foregroundStyle(Color.coronaPearl)
    .accessibilityLabel(chat ? title : localCopy("Switch space"))
    .accessibilityValue(hub.group?.space.name ?? "")
    .accessibilityHint(chat ? localCopy("Switch space") : "")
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
    Button {
      if picker { hub.switching = false }
      if !picker || !selected { hub.showRoom(room.id) }
    } label: {
      HStack(spacing: CoronaStyle.gap) {
        Image(systemName: "number").foregroundStyle(selected ? Color.lagoon : Color.quiet)
        Text(room.name).fontWeight(selected || room.unread > 0 ? .semibold : .regular)
          .lineLimit(type.isAccessibilitySize ? nil : 2)
          .frame(maxWidth: .infinity, alignment: .leading)
        UnreadCount(count: room.unread)
        if selected {
          Image(systemName: "checkmark").font(.subheadline.bold()).foregroundStyle(Color.lagoon)
        } else if !picker {
          Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.quiet)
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
  @Environment(\.dynamicTypeSize) private var type
  @State private var query = ""
  @State private var loading: Int?

  private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var showsChannels: Bool { hub.tab == 1 && hub.group != nil && !hub.direct }
  private var groups: [Space] {
    hub.groups.filter { needle.isEmpty || $0.name.localizedStandardContains(needle) }
  }
  private var rooms: [Room] {
    guard showsChannels else { return [] }
    let name = needle.hasPrefix("#") ? needle.dropFirst().trimmingCharacters(in: .whitespaces) : needle
    return (hub.group?.rooms ?? []).filter { name.isEmpty || $0.name.localizedStandardContains(name) }
  }

  private func select(_ group: Space) {
    guard loading == nil else { return }
    if group.id == hub.group?.space.id {
      hub.switching = false
      if hub.direct { hub.tab = 1 }
      return
    }
    loading = group.id
    hub.run {
      defer { loading = nil }
      do {
        try await hub.reload(group.id, fromPicker: true)
      } catch {
        hub.switching = false
        throw error
      }
    }
  }

  @ViewBuilder private func section(_ title: String, direct: Bool) -> some View {
    let choices = groups.filter { (($0.peer ?? 0) != 0) == direct }
    if !choices.isEmpty {
      Section(title) {
        ForEach(choices) { group in
          let selected = group.id == hub.group?.space.id
          Button {
            select(group)
          } label: {
            HStack(spacing: CoronaStyle.gap) {
              Avatar(name: group.name, id: direct ? group.peer ?? 0 : group.color, size: 34)
              Text(group.name).fontWeight(selected ? .semibold : .regular)
                .lineLimit(type.isAccessibilitySize ? nil : 2)
                .frame(maxWidth: .infinity, alignment: .leading)
              UnreadCount(count: group.unread)
              if loading == group.id {
                ProgressView()
              } else if selected {
                Image(systemName: "checkmark").font(.subheadline.bold())
              }
            }
            .foregroundStyle(Color.coronaPearl)
            .frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
          }
          .buttonStyle(TouchFeedback())
          .accessibilityLabel(group.name)
          .accessibilityValue(group.unread > 0 ? localCopy("Unread") + " " + group.unread.formatted() : "")
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
      .listRowBackground(Color.raised)
    }
  }

  var body: some View {
    NavigationStack {
      List {
        if !rooms.isEmpty {
          Section {
            ForEach(rooms) { ChannelButton(room: $0, picker: true) }
          } header: {
            Text(localCopy("Channels") + " · " + (hub.group?.space.name ?? ""))
          }
          .listRowBackground(Color.raised)
        }
        section(localCopy("Spaces"), direct: false)
        section(localCopy("Direct messages"), direct: true)
        if groups.isEmpty && rooms.isEmpty && !needle.isEmpty {
          Text(localCopy("No matches")).foregroundStyle(Color.quiet)
            .listRowBackground(Color.raised)
        }
        if needle.isEmpty {
          Section {
            if showsChannels {
              Button(localCopy("New channel"), systemImage: "number") { hub.leavePicker(for: .channel) }
            }
            if hub.tab == 1 && hub.group != nil {
              Button(localCopy("Members"), systemImage: "person.2") { hub.leavePicker(for: .members) }
            }
            Button(localCopy("Create space"), systemImage: "plus") { hub.leavePicker(for: .space) }
            Button(localCopy("Join a space"), systemImage: "link") { hub.leavePicker(for: .join) }
          }
          .listRowBackground(Color.raised)
        }
      }
      .disabled(loading != nil)
      .scrollContentBackground(.hidden).background(Color.coal)
      .scrollDismissesKeyboard(.interactively)
      .searchable(
        text: $query, placement: .navigationBarDrawer(displayMode: .always),
        prompt: localCopy(showsChannels ? "Find a channel, space or person" : "Find a space or person")
      )
      .navigationTitle(localCopy("Switch space")).navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(localCopy("Done")) { hub.switching = false }
            .accessibilityIdentifier("spacePickerDone")
        }
      }
    }.presentationDetents([.large]).presentationDragIndicator(.visible)
  }
}
