import SwiftUI

struct SpaceButton: View {
  @EnvironmentObject private var hub: Hub
  var chat = false
  private var title: String {
    if chat && !hub.direct { return "# " + (hub.current?.name ?? localCopy("Chat")) }
    return hub.group?.space.name ?? localCopy("Spaces")
  }
  var body: some View {
    Button {
      hub.switching = true
    } label: {
      HStack(spacing: 6) {
        VStack(alignment: .leading, spacing: 0) {
          Text(title).font(.headline).lineLimit(1)
          if chat && !hub.direct, let name = hub.group?.space.name {
            Text(name).font(.subheadline).foregroundStyle(Color.quiet).lineLimit(1)
          }
        }
        Image(systemName: "chevron.down").font(.caption.weight(.semibold))
      }
      .frame(maxWidth: chat ? 165 : 210, minHeight: 44, alignment: .leading)
      .contentShape(Rectangle())
    }
    .foregroundStyle(.primary)
    .accessibilityLabel(chat ? title : localCopy("Switch space"))
    .accessibilityValue(hub.group?.space.name ?? "")
    .accessibilityHint(localCopy("Switch space"))
  }
}

struct SpacePicker: View {
  @EnvironmentObject private var hub: Hub
  @State private var query = ""
  @State private var loading: Int?
  private var groups: [Space] {
    hub.groups.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
  }
  private var rooms: [Room] {
    guard hub.tab == 1, !hub.direct else { return [] }
    return (hub.group?.rooms ?? []).filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
  }
  private func select(_ group: Space) {
    guard loading == nil else { return }
    if group.id == hub.group?.space.id {
      hub.switching = false
      return
    }
    loading = group.id
    hub.run {
      defer { loading = nil }
      do {
        try await hub.reload(group.id, fromPicker: true)
        guard hub.group?.space.id == group.id else { return }
        hub.switching = false
        if (group.peer ?? 0) != 0 { hub.tab = 1 }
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
          Button {
            select(group)
          } label: {
            HStack(spacing: 12) {
              Avatar(name: group.name, id: group.peer ?? group.color, size: 34)
              Text(group.name).font(.body.weight(.medium)).lineLimit(2)
              Spacer()
              if group.unread > 0 {
                Text(group.unread.formatted()).font(.subheadline.bold()).foregroundStyle(Color.lagoon)
              }
              if loading == group.id {
                ProgressView()
              } else if group.id == hub.group?.space.id {
                Image(systemName: "checkmark").foregroundStyle(Color.fern)
              }
            }.contentShape(Rectangle()).frame(minHeight: 44)
          }.buttonStyle(TouchFeedback())
            .accessibilityAddTraits(group.id == hub.group?.space.id ? .isSelected : [])
        }
      }
    }
  }
  var body: some View {
    NavigationStack {
      List {
        section(localCopy("Spaces"), direct: false)
        if !rooms.isEmpty {
          Section(localCopy("Channels")) {
            ForEach(rooms) { room in
              Button {
                hub.switching = false
                hub.showRoom(room.id)
              } label: {
                HStack {
                  Text("# " + room.name).lineLimit(1)
                  Spacer()
                  if room.unread > 0 { Text(room.unread.formatted()).foregroundStyle(Color.lagoon) }
                  if hub.room == room.id { Image(systemName: "checkmark").foregroundStyle(Color.fern) }
                }.frame(minHeight: 44).contentShape(Rectangle())
              }.buttonStyle(.plain).accessibilityLabel("# " + room.name)
            }
          }
        }
        section(localCopy("Direct messages"), direct: true)
        if groups.isEmpty && rooms.isEmpty && !query.isEmpty {
          Text(localCopy("No matching spaces or people")).foregroundStyle(.secondary)
        }
        if query.isEmpty {
          Section {
            if hub.tab == 1 && hub.group != nil {
              if !hub.direct {
                Button(localCopy("New channel"), systemImage: "number") { hub.leavePicker(for: .channel) }
              }
              Button(localCopy("Members"), systemImage: "person.2") { hub.leavePicker(for: .members) }
            }
            Button(localCopy("Create space"), systemImage: "plus") { hub.leavePicker(for: .space) }
            Button(localCopy("Join a space"), systemImage: "link") { hub.leavePicker(for: .join) }
          }
        }
      }
      .disabled(loading != nil)
      .searchable(
        text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: localCopy("Find a space or person")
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
