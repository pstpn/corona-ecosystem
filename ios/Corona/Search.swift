import SwiftUI
import UIKit

// The editable view itself fills the row. Padding a short text field leaves
// a much smaller VoiceOver target and makes the top and bottom miss taps.
struct SearchEntry: UIViewRepresentable {
  let label: String
  @Binding var text: String
  @Binding var active: Bool

  final class Field: UITextField {
    var wantsFocus = false
    override func didMoveToWindow() {
      super.didMoveToWindow()
      if window != nil && wantsFocus { becomeFirstResponder() }
    }
  }

  final class Coordinator: NSObject, UITextFieldDelegate {
    var input: SearchEntry
    init(_ input: SearchEntry) { self.input = input }

    @objc func changed(_ field: UITextField) {
      if field.markedTextRange == nil { input.text = field.text ?? "" }
    }
    func textFieldDidBeginEditing(_ field: UITextField) { input.active = true }
    func textFieldDidEndEditing(_ field: UITextField) { input.active = false }
    func textFieldShouldReturn(_ field: UITextField) -> Bool {
      field.resignFirstResponder()
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Field {
    let field = Field()
    field.delegate = context.coordinator
    field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
    field.returnKeyType = .search
    field.autocorrectionType = .no
    field.autocapitalizationType = .none
    field.adjustsFontForContentSizeCategory = true
    field.font = .preferredFont(forTextStyle: .body)
    field.textColor = UIColor(Color.coronaPearl)
    field.tintColor = UIColor(Color.lagoon)
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return field
  }

  func updateUIView(_ field: Field, context: Context) {
    context.coordinator.input = self
    if field.accessibilityLabel != label {
      field.accessibilityLabel = label
      field.attributedPlaceholder = NSAttributedString(
        string: label, attributes: [.foregroundColor: UIColor(Color.quiet)])
    }
    if field.markedTextRange == nil && field.text != text { field.text = text }
    field.wantsFocus = active
    if active && !field.isFirstResponder && field.window != nil { field.becomeFirstResponder() }
    if !active && field.isFirstResponder { field.resignFirstResponder() }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: Field, context: Context) -> CGSize? {
    CGSize(
      width: proposal.width ?? uiView.intrinsicContentSize.width,
      height: max(CoronaStyle.minimumTarget, (uiView.font?.lineHeight ?? 22) + 10))
  }
}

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

extension SpaceContext.Kind {
  var title: String {
    switch self {
    case .all: return localCopy("All")
    case .message: return localCopy("Messages")
    case .file: return localCopy("Files")
    case .event: return localCopy("Events")
    case .person: return localCopy("People")
    case .channel: return localCopy("Channels")
    }
  }
}

struct FindInSpace: View {
  private struct Request: Equatable {
    let path, needle: String
    let kind: SpaceContext.Kind
    let related: Bool
    let retry: Int
  }

  @EnvironmentObject private var h: Hub
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.verticalSizeClass) private var height
  @State private var searching = true
  @Bindable var context: SpaceContext
  let select: (SearchAnswer.Match) -> Void
  @State private var hits: [SearchAnswer.Match] = []
  @State private var displayed: Request?
  @State private var loading = false
  @State private var issue = ""
  @State private var retry = 0

  private var request: Request {
    Request(
      path: h.base + "/search", needle: context.query.trimmingCharacters(in: .whitespacesAndNewlines),
      kind: context.kind, related: context.related, retry: retry)
  }
  private var filtered: Bool { context.kind != .all || !context.related }

  var body: some View {
    let lookup = request
    NavigationStack {
      VStack(spacing: 0) {
        input
          .padding(.horizontal, CoronaStyle.inset).padding(.vertical, height == .compact ? 2 : CoronaStyle.compact)
        ScrollView {
          results(for: lookup)
            .padding(.horizontal, CoronaStyle.inset)
            .padding(.bottom, CoronaStyle.inset)
        }
        .scrollPosition(id: $context.firstResult, anchor: .top)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: lookup) { context.firstResult = nil }
        .task(id: lookup) { await search(lookup) }
      }
      .frame(maxWidth: 680).frame(maxWidth: .infinity)
      .background(Color.coal)
      .navigationTitle(h.group?.space.name ?? localCopy("Search")).toolbarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .topBarLeading) {
          filters
          if filtered {
            Button(localCopy("Reset filters"), systemImage: "arrow.counterclockwise") {
              context.kind = .all
              context.related = true
            }
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button(localCopy("Done")) { dismiss() }.keyboardShortcut(.cancelAction)
        }
      }
    }
    .presentationDetents([.large])
    .presentationDragIndicator(.visible)
  }

  private var input: some View {
    HStack(spacing: CoronaStyle.compact) {
      if !type.isAccessibilitySize {
        ZStack {
          if loading {
            ProgressView().accessibilityLabel(localCopy("Searching…"))
          } else {
            Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet).accessibilityHidden(true)
          }
        }.frame(width: 24)
      }
      SearchEntry(label: localCopy("Search this space"), text: $context.query, active: $searching)
        .frame(maxWidth: .infinity)
      if !context.query.isEmpty {
        Button {
          context.query = ""
          if !searching { searching = true }
        } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet)
            .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }.accessibilityLabel(localCopy("Clear")).buttonStyle(TouchFeedback(rays: false))
      }
    }
    .padding(.leading, CoronaStyle.gap).padding(.trailing, context.query.isEmpty ? CoronaStyle.gap : 0)
    .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
  }

  private var filters: some View {
    Menu {
      Picker(localCopy("Show"), selection: $context.kind) {
        ForEach(SpaceContext.Kind.allCases, id: \.self) { kind in Text(kind.title).tag(kind) }
      }.pickerStyle(.inline)
      Divider()
      Toggle(localCopy("Related matches"), isOn: $context.related)
    } label: {
      HStack(spacing: 6) {
        Image(systemName: filtered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        if !type.isAccessibilitySize {
          Text(context.kind.title).font(.subheadline.weight(.semibold)).lineLimit(1)
        }
      }
      .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
      .foregroundStyle(filtered ? Color.lagoon : Color.coronaPearl).contentShape(Rectangle())
    }
    .accessibilityLabel(localCopy("Search filters")).accessibilityValue(context.kind.title)
  }

  @ViewBuilder private func results(for lookup: Request) -> some View {
    if lookup.needle.isEmpty {
      Text(localCopy("Search the current space for messages, files, people, channels and events."))
        .font(.subheadline).foregroundStyle(Color.quiet)
        .padding(.top, CoronaStyle.gap).frame(maxWidth: .infinity, alignment: .leading)
    } else if lookup.needle.unicodeScalars.count > 180 {
      Text(localCopy("Enter up to 180 characters.")).foregroundStyle(Color.bloom)
    } else if displayed == lookup {
      if loading && type.isAccessibilitySize { ProgressView(localCopy("Searching…")) }
      if !issue.isEmpty {
        VStack(alignment: .leading, spacing: CoronaStyle.compact) {
          Text(issue).foregroundStyle(Color.quiet)
          Button {
            retry += 1
          } label: {
            Text(localCopy("Try again")).frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
          }
          .buttonStyle(TouchFeedback())
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      if !loading && hits.isEmpty && issue.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          Text(localCopy("No matches")).font(.headline)
          Text(localCopy("Try fewer words or choose another category.")).foregroundStyle(Color.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, CoronaStyle.gap)
      }
      if !hits.isEmpty {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(hits, id: \.unique) { item in
            SearchHit(
              item: item, needle: lookup.needle,
              room: h.group?.rooms.first(where: { $0.id == item.room })?.name
            ) {
              guard lookup == request, h.context === context else { return }
              select(item)
            }
            .id(item.unique)
          }
        }
        .scrollTargetLayout()
      }
    }
  }

  private func search(_ lookup: Request) async {
    guard !lookup.needle.isEmpty, lookup.needle.unicodeScalars.count <= 180 else {
      loading = false
      hits = []
      displayed = nil
      return
    }
    loading = true
    issue = ""
    hits = []
    displayed = lookup
    let client = h.api
    do {
      try await Task.sleep(for: .milliseconds(110))
      for attempt in 0...5 {
        let value: SearchAnswer = try await client.fetch(
          lookup.path, "POST",
          ["query": lookup.needle, "kind": lookup.kind.rawValue, "related": lookup.related])
        guard !Task.isCancelled, h.context === context, lookup == request else { return }
        hits = value.results
        if value.coverage?.vectors != "indexing" || attempt == 5 { break }
        if !hits.isEmpty { loading = false }
        try await Task.sleep(for: .milliseconds((attempt + 1) * 400))
      }
    } catch {
      guard !Task.isCancelled, h.context === context, lookup == request else { return }
      if (error as? URLError)?.code == .userAuthenticationRequired {
        h.report(error)
        return
      }
      issue = (error as? AppIssue)?.errorDescription ?? localCopy("Search unavailable")
    }
    if !Task.isCancelled && lookup == request { loading = false }
  }
}

private struct SearchHit: View {
  @Environment(\.dynamicTypeSize) private var type
  let item: SearchAnswer.Match
  let needle: String
  let room: String?
  let open: () -> Void

  private func highlight(_ value: String) -> Text {
    var text = AttributedString(value)
    if let match = text.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) {
      text[match].foregroundColor = item.tone
      text[match].inlinePresentationIntent = .stronglyEmphasized
    }
    return Text(text)
  }

  var body: some View {
    let label = item.kind == "message" && room != nil ? "# " + (room ?? "") : item.label
    let heading =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoronaStyle.compact))
    Button(action: open) {
      HStack(alignment: .top, spacing: CoronaStyle.gap) {
        if !type.isAccessibilitySize {
          Image(systemName: item.mark).frame(width: 24).foregroundStyle(item.tone).accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 4) {
          heading {
            highlight(item.title).foregroundStyle(Color.coronaPearl).font(.headline)
              .frame(maxWidth: .infinity, alignment: .leading)
            Text(label + (item.related ? " · " + localCopy("Related") : ""))
              .font(.footnote.weight(.medium)).foregroundStyle(item.tone)
              .lineLimit(type.isAccessibilitySize ? nil : 2)
          }
          if !item.detail.isEmpty {
            highlight(item.detail).foregroundStyle(Color.quiet).font(.subheadline)
              .lineLimit(type.isAccessibilitySize ? nil : 3)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      .frame(minHeight: CoronaStyle.minimumTarget)
      .padding(.vertical, CoronaStyle.compact)
      .overlay(alignment: .bottom) { Divider() }
      .contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
  }
}

// Open the next sheet only after the search sheet has actually dismissed.
extension Hub {
  func openSearchResult(_ item: SearchAnswer.Match) {
    switch item.kind {
    case "message", "channel":
      guard group?.rooms.contains(where: { $0.id == item.room }) == true else {
        error = localCopy("Message no longer available.")
        return
      }
      showRoom(item.room, locating: item.kind == "message" ? item.id : nil)
    case "person":
      if item.id == me {
        sheet = .account
      } else if direct, let room = current {
        showRoom(room.id)
      } else if let person = group?.members.first(where: { $0.id == item.id }) {
        sheet = .member(person)
      } else {
        sheet = .members
      }
    case "file":
      guard let file = group?.files.first(where: { $0.id == item.id }) else {
        error = localCopy("File no longer available")
        return
      }
      tab = 2
      openFile(file)
    case "event":
      guard let event = group?.events.first(where: { $0.id == item.id }) else {
        error = localCopy("Event no longer available")
        return
      }
      tab = 3
      sheet = .event(event)
    default: break
    }
  }
}
