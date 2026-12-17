import SwiftUI

struct SearchAnswer: Decodable {
  struct Match: Decodable, Identifiable {
    let id: Int
    let kind, title, detail: String
    let room: Int
    let related: Bool
    var unique: String { kind + String(id) }
    var label: String {
      switch kind {
      case "file": return localCopy("File")
      case "message": return localCopy("Message")
      case "person": return localCopy("Member")
      case "channel": return localCopy("Channel")
      default: return localCopy("Event")
      }
    }
    var mark: String {
      [
        "file": "doc", "message": "bubble.left", "person": "person", "channel": "number",
        "event": "calendar",
      ][kind] ?? "magnifyingglass"
    }
    var tone: Color {
      ["file": Color.fern, "message": Color.lagoon, "channel": Color.lagoon, "event": Color.bloom][
        kind] ?? Color.coronaPearl
    }
  }
  struct Coverage: Decodable { let vectors: String? }
  let coverage: Coverage?
  let results: [Match]
}
struct FindInSpace: View {
  @EnvironmentObject var h: Hub
  @Environment(\.dismiss) var dismiss
  @FocusState private var searching: Bool
  @State private var text = ""
  @State private var hits: [SearchAnswer.Match] = []
  @State private var related = true
  @State private var loading = false
  @State private var issue = ""
  var body: some View {
    NavigationStack {
      List {
        HStack {
          Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet).accessibilityHidden(true)
          TextField(localCopy("Search this space"), text: $text).submitLabel(.search).autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .accessibilityLabel(localCopy("Search this space"))
            .focused($searching).onSubmit { searching = false }
          if !text.isEmpty {
            Button {
              text = ""
              searching = true
            } label: {
              Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel(localCopy("Clear")).buttonStyle(.borderless)
          }
        }.frame(minHeight: 44).listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 2, trailing: 4))
        Toggle(localCopy("Related matches"), isOn: $related)
        if loading { ProgressView() }
        if !issue.isEmpty { Text(issue).foregroundStyle(Color.quiet) }
        if text.isEmpty {
          Text(localCopy("Search the current space for messages, files, people, channels and events."))
            .foregroundStyle(.secondary)
        }
        if !loading && !text.isEmpty && hits.isEmpty && issue.isEmpty { Text(localCopy("No matches")) }
        ForEach(hits, id: \.unique) { item in
          Button {
            open(item)
          } label: {
            HStack(alignment: .top, spacing: 13) {
              Image(systemName: item.mark).frame(width: 26).foregroundStyle(item.tone)
              VStack(alignment: .leading, spacing: 4) {
                Text(item.title).foregroundStyle(.white).font(.headline)
                if !item.detail.isEmpty {
                  Text(item.detail).foregroundStyle(Color.quiet).font(.subheadline).lineLimit(3)
                }
                Text(item.label + (item.related ? " · " + localCopy("Related") : "")).font(.caption)
                  .foregroundStyle(item.tone)
              }
            }.padding(.vertical, 4)
          }
        }
      }.navigationTitle(localCopy("Search")).navigationBarTitleDisplayMode(.inline).toolbar {
        Button(localCopy("Done")) { dismiss() }
      }
      .scrollDismissesKeyboard(.interactively)
      .onAppear { searching = true }
      .task(id: h.base + ":" + text + (related ? "1" : "0")) {
        let needle = text.trimmingCharacters(in: .whitespacesAndNewlines)
        hits = []
        issue = ""
        if needle.isEmpty {
          loading = false
          return
        }
        loading = true
        do {
          let endpoint = h.base + "/search"
          try await Task.sleep(for: .milliseconds(110))
          for attempt in 0...5 {
            let value: SearchAnswer = try await h.api.fetch(
              endpoint, "POST", ["query": needle, "related": related])
            guard !Task.isCancelled, h.base + "/search" == endpoint else { return }
            hits = value.results
            if value.coverage?.vectors != "indexing" || attempt == 5 { break }
            if !hits.isEmpty { loading = false }
            try await Task.sleep(for: .milliseconds((attempt + 1) * 400))
          }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
        if !Task.isCancelled { loading = false }
      }
    }
  }
  func open(_ item: SearchAnswer.Match) {
    dismiss()
    switch item.kind {
    case "message", "channel":
      h.showRoom(item.room, locating: item.kind == "message" ? item.id : nil)
    case "person": h.sheet = .members
    case "file":
      h.tab = 2
      if let file = h.group?.files.first(where: { $0.id == item.id }) {
        h.run { try await h.download(h.base + "/files/\(file.id)", name: file.name) }
      }
    case "event":
      h.tab = 3
      if let e = h.group?.events.first(where: { $0.id == item.id }) { h.sheet = .event(e) }
    default: break
    }
  }
}
