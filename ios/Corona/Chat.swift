import SwiftUI

enum ChatPalette {
  static let sent = Color(red: 173 / 255, green: 220 / 255, blue: 243 / 255)
  static let ink = Color(red: 11 / 255, green: 34 / 255, blue: 51 / 255)
  static let received = Color(red: 23 / 255, green: 30 / 255, blue: 41 / 255)
  static let input = Color(red: 27 / 255, green: 34 / 255, blue: 46 / 255)
}

struct MessageRun: Equatable {
  let newDay: Bool
  let starts: Bool
  let showsName: Bool

  init(_ post: Post, after previous: Post?, member: Int, direct: Bool, calendar: Calendar = .current) {
    let day = Date(timeIntervalSince1970: post.created / 1000)
    newDay = previous.map { !calendar.isDate(Date(timeIntervalSince1970: $0.created / 1000), inSameDayAs: day) } ?? true
    starts = newDay || previous?.user != post.user || previous?.source != post.source
    showsName = starts && !direct && post.user != member
  }
}

struct Chat: View {
  @EnvironmentObject private var h: Hub
  let panels: Namespace.ID

  @ViewBuilder private var call: some View {
    let entry = h.current.map { h.callEntry(for: $0) } ?? .unavailable
    // The return strip already owns this action for the live room.
    if entry != .restore {
      Button(localCopy("Call channel"), systemImage: "phone") {
        if let room = h.current { h.openCall(room) }
      }.tint(Color.lagoon).disabled(entry == .unavailable)
    }
  }

  var body: some View {
    Group {
      if h.group == nil {
        NoSpaces()
      } else {
        MessageHistory().id(h.channel)
      }
    }
    .background(Color.coal)
    .navigationBarTitleDisplayMode(.inline)
    .toolbarBackground(.regularMaterial, for: .navigationBar)
    .toolbarBackground(.visible, for: .navigationBar)
    .toolbar {
      ToolbarItem(placement: .principal) { SpaceButton(chat: true) }
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }
          .tint(Color.lagoon).disabled(h.group == nil)
          .panelSource(.chatSearch, in: panels)
        call
      }
    }
  }
}

// MARK: - History and read receipts

private struct MessageHistory: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.scenePhase) private var phase
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @FocusState private var focus: Bool
  @State private var copiedPost: Int?
  @State private var copyCount = 0
  @State private var deletePost: Post?
  @State private var reactionPost: Int?
  @State private var selection: MessageSelection?
  @State private var highlighted: Int?
  @State private var followingLatest = true
  @State private var scrollingHistory = false
  @State private var newMessagesBelow = false
  @State private var lastReadID = 0
  @State private var lastLayout: HistoryLayout?
  @State private var resumeTyping = false
  @State private var displayedArrival: Int?
  @State private var imageArea = CGSize.zero
  @State private var recordings = VoiceNotes()
  @State private var resumeTranscript: VoiceNotes.Request?

  // Only react to the visible edge or a resize, not every pixel of a scroll.
  private struct HistoryLayout: Equatable {
    let lastID: Int
    let contentHeight, visibleHeight: CGFloat
    let visible, near, complete: Bool
    var active: Bool
  }

  private func updateReadingPosition(_ layout: HistoryLayout, scroll: ScrollViewProxy) {
    let old = lastLayout
    // Keep the last message actually seen when a sheet or call covers chat.
    guard layout.active else {
      if old?.active == true { lastLayout?.active = false }
      return
    }
    lastLayout = layout
    guard layout.lastID != 0, h.locate == nil, h.historyEnd == nil else { return }
    let resized = old?.contentHeight != layout.contentHeight || old?.visibleHeight != layout.visibleHeight
    let incoming = layout.lastID > (old?.lastID ?? 0)
    let displaced = focus && !scrollingHistory && old?.visible == true
    if layout.visible {
      followingLatest = true
      newMessagesBelow = false
      if layout.complete && lastReadID != layout.lastID {
        let screen = h.screenRevision
        lastReadID = layout.lastID
        Task {
          let confirmed = phase == .active ? await h.readThrough(layout.lastID, on: screen) : false
          if !confirmed && lastReadID == layout.lastID { lastReadID = 0 }
        }
      }
    } else if (scrollingHistory && !layout.near) || (highlighted != nil && !incoming && !resized) {
      followingLatest = false
    } else if followingLatest && (resized || incoming || old?.active != true || displaced) {
      scroll.scrollTo("end", anchor: .bottom)
    }
    if incoming && !followingLatest { newMessagesBelow = true }
  }

  var body: some View {
    @Bindable var notes = recordings
    ScrollViewReader { scroll in
      GeometryReader { viewport in
        let latest = h.messages.last?.id ?? 0
        let complete = h.historyCaughtUp
        let active =
          phase == .active && h.chatVisible && recordings.setup == nil && !recordings.audio.film.expanded
          && reactionPost == nil && selection == nil
          && h.locate == nil && h.historyEnd == nil && h.online
        // The composer owns a separate row. Compare both edges in the clipped
        // viewport, including while search and the keyboard are dismissing.
        let bottom = viewport.size.height
        ScrollView {
          VStack(spacing: 0) {
            rows(in: imageArea.width == viewport.size.width ? imageArea : viewport.size)
            Color.clear.frame(height: CoronaStyle.gap).id("end")
          }
          .onGeometryChange(for: HistoryLayout.self) { proxy in
            let frame = proxy.frame(in: .named("chatViewport"))
            let distance = frame.maxY - bottom
            return HistoryLayout(
              lastID: latest, contentHeight: frame.height.rounded(), visibleHeight: bottom.rounded(),
              visible: distance <= 4, near: distance <= 54, complete: complete, active: active)
          } action: { position in
            updateReadingPosition(position, scroll: scroll)
          }
        }
        .scrollDismissesKeyboard(.interactively)
        .chatScrolling($scrollingHistory, pinBottom: active && followingLatest && !scrollingHistory)
        .overlay(alignment: .bottomTrailing) {
          if !followingLatest || h.historyEnd != nil {
            let hasNew = newMessagesBelow || h.newDuringHistory
            Button {
              jumpToLatest(scroll)
            } label: {
              HStack(spacing: CoronaStyle.compact) {
                Image(systemName: "arrow.down").fontWeight(.medium)
                if hasNew { Text(localCopy("New messages")).font(.subheadline.weight(.medium)) }
              }
              .padding(.horizontal, hasNew ? CoronaStyle.gap : 0)
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .foregroundStyle(hasNew ? Color.coal : Color.lagoon)
              .background(hasNew ? Color.lagoon : Color.raised, in: Capsule())
              .shadow(color: .black.opacity(0.25), radius: 5, y: 1)
            }
            .accessibilityLabel(hasNew ? localCopy("New messages") : localCopy("Jump to latest"))
            .padding(.trailing, CoronaStyle.inset).padding(.bottom, CoronaStyle.compact)
            .transition(.opacity)
          }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: CoronaStyle.response), value: followingLatest)
        .overlayPreferenceValue(SelectedBubble.self) { target in
          GeometryReader { proxy in
            if let target, let id = selection?.id, let message = h.messages.first(where: { $0.id == id }) {
              MessageOptions(selection: $selection, item: message, frame: proxy[target]) {
                actions(message, inline: true)
              }
              .transition(.opacity)
            }
          }
          .allowsHitTesting(selection != nil && target != nil)
          .animation(reduceMotion ? nil : .easeOut(duration: 0.13), value: selection?.id)
        }
        .task(id: h.locate) {
          guard let target = h.locate else { return }
          await locate(target, scroll: scroll)
        }
        .onChange(of: h.draft.submissions) {
          // A slow acknowledgement must not jump away from a message the
          // reader scrolled to after sending.
          guard h.chatVisible, phase == .active else { return }
          if !followingLatest || h.historyEnd != nil { jumpToLatest(scroll) }
        }
      }
      .coordinateSpace(name: "chatViewport")
      .clipped()
      .messageBar {
        MessageComposer(draft: h.draft, focus: $focus)
      }
    }
    .coordinateSpace(name: "conversation")
    .toolbar(height == .compact && focus ? .hidden : .automatic, for: .navigationBar)
    .onGeometryChange(for: CGSize.self) { proxy in
      let edges = proxy.safeAreaInsets
      return CGSize(width: proxy.size.width, height: proxy.size.height + edges.top + edges.bottom)
    } action: { size in
      // Reflow on a turn, but do not resize every photo as the keyboard moves.
      if !focus || imageArea.width != size.width { imageArea = size }
    }
    .onChange(of: height == .compact && focus, initial: true) { _, hidden in
      h.context.chatTitleHidden = hidden
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      if type > .xLarge, !h.direct, let room = h.current, !(height == .compact && focus) {
        Text("# " + room.name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.lagoon)
          .frame(maxWidth: 720, alignment: .leading).padding(.horizontal, CoronaStyle.inset)
          .padding(.vertical, 4)
          .frame(maxWidth: .infinity).background(Color.coal)
          .accessibilityAddTraits(.isHeader)
      }
    }
    .sensoryFeedback(.success, trigger: copyCount)
    .recordingSession(recordings.audio)
    .environment(recordings)
    .fullScreenCover(item: $notes.setup, onDismiss: finishSpeechSetup) { request in
      SpeechPreferences(conversation: recordings) {
        guard recordings.setup?.id == request.id else { return }
        resumeTranscript = request
        recordings.setup = nil
      }
    }
    .onAppear { displayedArrival = h.latestArrival ?? 0 }
    .onDisappear {
      // A full-screen presentation temporarily hides the history.
      if recordings.setup == nil && !recordings.audio.film.expanded { recordings.close() }
      displayedArrival = nil
    }
    .onChange(of: recordings.setup?.id) { _, setup in
      if setup != nil { resumeTyping = focus }
    }
    .onChange(of: h.session?.token) { recordings.close() }
    .onChange(of: recordings.audio.film.source?.id) { previous, current in
      if let previous, previous != current { recordings.cancelVideo(previous) }
    }
    .onChange(of: phase == .background || h.tab != 1) { _, inactive in
      if inactive { recordings.close() }
    }
    .onChange(of: phase == .active && h.chatVisible) { _, visible in
      if !visible {
        highlighted = nil
        copiedPost = nil
        reactionPost = nil
        selection = nil
        displayedArrival = h.latestArrival ?? 0
      }
    }
    .onChange(of: h.latestRemoval) {
      recordings.removeMissing(in: h)
      if h.latestRemoval == reactionPost { reactionPost = nil }
      if h.latestRemoval == selection?.id { selection = nil }
      if let id = recordings.audio.current ?? recordings.audio.loading, !h.messages.contains(where: { $0.file == id }) {
        recordings.remove(id)
      }
    }
    .task(id: h.latestArrival) {
      guard let id = h.latestArrival, displayedArrival != nil, displayedArrival != id else { return }
      // Only this insertion changes the new row's transform. Recycling a
      // lazy row or reopening the tab must never play the entrance again.
      await Task.yield()
      if !Task.isCancelled && h.latestArrival == id { displayedArrival = id }
    }
    .onChange(of: h.find || h.switching || h.attachment != nil) { _, visible in
      if visible {
        resumeTyping = focus
        if h.find { focus = false }
      }
    }
    .onChange(of: h.context.dismissedPanel) {
      defer { resumeTyping = false }
      guard resumeTyping, !focus, phase == .active, h.chatVisible else { return }
      focus = true
    }
    .task(id: copyCount) {
      guard copiedPost != nil else { return }
      try? await Task.sleep(for: .milliseconds(720))
      if !Task.isCancelled { copiedPost = nil }
    }
    .task(id: highlighted) {
      guard highlighted != nil else { return }
      try? await Task.sleep(for: .milliseconds(310))
      if !Task.isCancelled {
        withAnimation(reduceMotion ? nil : .easeOut(duration: CoronaStyle.response)) { highlighted = nil }
      }
    }
    .confirmationDialog(
      localCopy("Delete message?"),
      isPresented: Binding(get: { deletePost != nil }, set: { if !$0 { deletePost = nil } }),
      titleVisibility: .visible, presenting: deletePost
    ) { item in
      Button(localCopy("Delete"), role: .destructive) {
        guard h.chatVisible, item.removable(by: h.me, owner: h.owner) else { return }
        let draft = h.draft
        let client = h.api
        let path = h.base + "/messages/\(item.id)"
        h.run {
          try await client.send(path, method: "DELETE")
          if h.draft === draft {
            h.reconcilePost(item.id, with: nil)
          } else {
            draft.markRemoved(item.id)
          }
        }
      }
      Button(localCopy("Cancel"), role: .cancel) {}
    } message: { item in
      if item.file != nil || item.event != nil {
        Text(
          localCopy("It will disappear for everyone in this channel. Shared files and events stay in their own apps.")
        )
      } else {
        Text(String(item.text.prefix(120)) + (item.text.count > 120 ? "…" : ""))
      }
    }
  }

  private func jumpToLatest(_ scroll: ScrollViewProxy) {
    followingLatest = true
    if h.historyEnd != nil {
      let channel = h.channel
      h.run {
        try await h.refreshChat(.latest)
        guard h.channel == channel && h.historyEnd == nil else { return }
        scroll.scrollTo("end", anchor: .bottom)
      }
    } else {
      withAnimation(reduceMotion ? nil : .snappy(duration: CoronaStyle.transition)) {
        scroll.scrollTo("end", anchor: .bottom)
      }
    }
  }

  private func finishSpeechSetup() {
    defer {
      recordings.audio.film.awaitingPack = false
      resumeTranscript = nil
      resumeTyping = false
    }
    guard phase == .active, h.chatVisible else { return }
    if resumeTyping && !focus { focus = true }
    if let resumeTranscript { recordings.transcribe(resumeTranscript, in: h) }
  }

  private func locate(_ target: MessageTarget, scroll: ScrollViewProxy) async {
    let path = h.channel
    defer { if h.channel == path && h.locate == target { h.locate = nil } }
    do {
      try await h.revealMessage(target)
      await Task.yield()
      guard !Task.isCancelled, h.channel == path, h.locate == target else { return }
      followingLatest = target.id == h.messages.last?.id && h.historyEnd == nil
      // A centered jump can briefly expose the end before settling higher.
      // Don't let that intermediate frame hide the jump-to-latest button.
      scroll.scrollTo(target.id, anchor: .center)
      highlighted = target.id
    } catch { h.report(error) }
  }

  private func rows(in area: CGSize) -> some View {
    let messages = h.messages
    let active = phase == .active && h.chatVisible && !scrollingHistory && h.locate == nil
    let entering = active && followingLatest && displayedArrival != nil && h.latestArrival != displayedArrival
    let leave: AnyTransition = reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -3))
    return LazyVStack(alignment: .leading, spacing: 0) {
      if h.earlier {
        Button {
          h.run { try await h.refreshChat(.older) }
        } label: {
          Text(localCopy("Earlier messages")).frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }
      }
      if messages.isEmpty && h.draft.outbox.isEmpty {
        switch h.chatLoad {
        case .loading:
          ChatLoading()
        case .ready:
          Text(localCopy("Start the conversation"))
            .font(.subheadline).foregroundStyle(Color.quiet)
            .frame(maxWidth: .infinity).padding(.vertical, CoronaStyle.inset)
        case .failed(let reason):
          VStack(spacing: 4) {
            Text(reason).font(.subheadline).foregroundStyle(Color.quiet)
              .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            Button(action: h.retryChat) {
              Label(localCopy("Retry"), systemImage: "arrow.clockwise")
                .frame(minHeight: CoronaStyle.minimumTarget)
            }.buttonStyle(TouchFeedback(rays: false))
          }.frame(maxWidth: .infinity)
        }
      }
      ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
        let previous = index > 0 ? messages[index - 1] : nil
        let run = MessageRun(message, after: previous, member: h.me, direct: h.direct)
        VStack(alignment: .leading, spacing: CoronaStyle.gap) {
          if run.newDay {
            Text(message.date, style: .date).font(.caption.weight(.medium))
              .foregroundStyle(Color.quiet).frame(maxWidth: .infinity).accessibilityAddTraits(.isHeader)
          }
          let arriving = entering && h.latestArrival == message.id
          let start = message.user == h.me && active && !reduceMotion ? h.draft.departure(for: message.client) : nil
          post(message, run: run, area: area)
            .modifier(PostEntrance(arriving: arriving && start == nil, outgoing: message.user == h.me))
            .modifier(MessageFlight(start: start))
        }
        .padding(.top, run.newDay ? 16 : run.starts ? CoronaStyle.gap : 4)
        .id(message.id)
        .transition(.asymmetric(insertion: .identity, removal: leave))
      }
      .animation(active && !reduceMotion ? .smooth(duration: CoronaStyle.response) : nil, value: h.latestRemoval)
      ForEach(h.draft.outbox) { item in
        PendingMessage(item: item)
          .padding(.top, item.id == h.draft.outbox.first?.id && messages.last?.user != h.me ? CoronaStyle.gap : 4)
          .modifier(MessageFlight(start: active && !reduceMotion ? h.draft.departure(for: item.id) : nil))
          .transition(.identity)
      }
    }
    .frame(maxWidth: 720, alignment: .leading)
    .padding(.horizontal, 16)
    .frame(maxWidth: .infinity)
  }

  private func post(_ message: Post, run: MessageRun, area: CGSize) -> some View {
    PostRow(post: message, run: run, imageArea: area, selected: selection?.id == message.id) { quickReaction in
      guard h.chatVisible, h.draft.editing == nil, phase == .active else { return }
      if quickReaction && !h.paused {
        let symbol = ReactionSymbol.heart
        let mine = h.reactions(for: message).contains { $0.user == h.me && $0.emoji == symbol.id }
        h.react(to: message.id, with: symbol.id, selected: !mine)
        // The simultaneous button activation and the recognition of its
        // second tap can arrive in either order in the same event.
        Task { @MainActor in if selection?.id == message.id { selection = nil } }
        return
      }
      guard selection == nil else { return }
      if height == .compact || type.isAccessibilitySize { focus = false }
      selection = MessageSelection(id: message.id)
    } actions: {
      actions(message)
    }
    .popover(
      isPresented: Binding(
        get: { reactionPost == message.id },
        set: { if !$0 && reactionPost == message.id { reactionPost = nil } })
    ) {
      ReactionPicker(postID: message.id) { symbol, selected in
        guard reactionPost == message.id else { return }
        reactionPost = nil
        h.react(to: message.id, with: symbol.rawValue, selected: selected)
      }
      .presentationCompactAdaptation(.popover)
    }
    .background {
      if highlighted == message.id {
        RoundedRectangle(cornerRadius: CoronaStyle.radius).fill(Color.lagoon.opacity(0.09))
          .padding(-CoronaStyle.compact)
      }
    }
    .overlay(alignment: message.user == h.me ? .topLeading : .topTrailing) {
      if copiedPost == message.id {
        Label(localCopy("Copied"), systemImage: "checkmark")
          .font(.caption.weight(.medium)).padding(.horizontal, CoronaStyle.gap).padding(.vertical, 6)
          .background(Color.raised, in: Capsule())
          .allowsHitTesting(false)
      }
    }
    // Keep each action's accessibility frame on the bubble. The wider
    // swipe surface and its moving arrow are not a second reply button.
    .accessibilityElement(children: .contain)
    .contentShape(Rectangle())
    .modifier(
      ReplySwipe(
        enabled: canReply && selection == nil, outgoing: message.user == h.me,
        fullWidth: message.file != nil || message.event != nil || type.isAccessibilitySize
      ) {
        reply(to: message)
      }
    )
    .frame(maxWidth: .infinity, alignment: message.user == h.me ? .trailing : .leading)
  }

  private var canReply: Bool {
    h.chatVisible && !h.paused && h.draft.editing == nil && !h.draft.checking
  }

  private func reply(to message: Post) {
    guard phase == .active, canReply, let current = h.messages.first(where: { $0.id == message.id })
    else { return }
    h.draft.selectReply(current, in: h)
    focus = true
  }

  private func copy(_ text: String, from post: Int) {
    UIPasteboard.general.string = text
    copiedPost = post
    copyCount += 1
    AccessibilityNotification.Announcement(localCopy("Copied")).post()
  }

  @ViewBuilder private func actions(_ msg: Post, inline: Bool = false) -> some View {
    if canReply {
      Button(localCopy("Reply"), systemImage: "arrowshape.turn.up.left") {
        selection = nil
        reply(to: msg)
      }
    }
    if !msg.text.isEmpty {
      Button(localCopy("Copy"), systemImage: "doc.on.doc") {
        selection = nil
        copy(msg.text, from: msg.id)
      }
    }
    if let id = msg.file, let file = h.group?.files.first(where: { $0.id == id }), file.audio || file.video {
      TranscriptActions(file: file, post: msg.id) { copy($0, from: msg.id) }
      if file.video {
        Button(localCopy("Share"), systemImage: "square.and.arrow.up") { h.openFile(file, sharing: true) }
      } else {
        RecordingActions(audio: recordings.audio, file: file)
      }
    }
    if !h.paused && !inline {
      Button(localCopy("React"), systemImage: "face.smiling") {
        if h.chatVisible && !h.paused { reactionPost = msg.id }
      }
    }
    if msg.editable(by: h.me, paused: h.paused) && h.draft.editing == nil && !h.draft.checking {
      Button(localCopy("Edit"), systemImage: "pencil") {
        selection = nil
        h.draft.beginEdit(msg, in: h)
        if h.draft.editing?.post.id == msg.id { focus = true }
      }
    }
    if msg.removable(by: h.me, owner: h.owner) {
      Button(localCopy("Delete"), systemImage: "trash", role: .destructive) {
        selection = nil
        deletePost = msg
      }
    }
  }
}

// An open action list belongs to a message, never to its position in the array.
// Only that row publishes its anchor. Scrolling the rest of the history stays cheap.
private struct MessageSelection {
  let id: Int
}

private struct SelectedBubble: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil
  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = nextValue() ?? value
  }
}

private struct MessageCommandStyle: ButtonStyle {
  let compact: Bool
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.medium))
      .foregroundStyle(configuration.role == .destructive ? Color.bloom : Color.coronaPearl)
      .padding(.horizontal, compact ? 0 : 14)
      .frame(maxWidth: .infinity, minHeight: 46, alignment: compact ? .center : .leading)
      .contentShape(Rectangle())
      .background(configuration.isPressed ? Color.white.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 12))
  }
}

// The open menu never intercepts the second tap on the same bubble. Both
// taps stay on the original control with its normal focus and hit bounds.
private struct MessageBackdrop: Shape {
  let target: CGRect
  let sent: Bool
  func path(in rect: CGRect) -> Path {
    var mask = Path(rect)
    mask.addPath(BubbleShape(outgoing: sent).path(in: target))
    return mask
  }
}

private struct MessageOptions<Commands: View>: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.dynamicTypeSize) private var type
  @Binding var selection: MessageSelection?
  let item: Post
  let frame: CGRect
  @ViewBuilder let commands: Commands

  private var sent: Bool { item.user == hub.me }

  private func select(_ symbol: ReactionSymbol, _ selected: Bool) {
    guard selection?.id == item.id else { return }
    selection = nil
    hub.react(to: item.id, with: symbol.id, selected: selected)
  }

  var body: some View {
    GeometryReader { proxy in
      let above = frame.midY >= proxy.size.height / 2
      let gap = max(0, (above ? frame.minY : proxy.size.height - frame.maxY) - 4)
      let available = max(116, min(proxy.size.height, gap - 4))
      let edge = above ? VerticalAlignment.bottom : VerticalAlignment.top
      let anchor = Alignment(horizontal: sent ? .trailing : .leading, vertical: edge)
      ZStack(alignment: anchor) {
        let backdrop = MessageBackdrop(target: frame, sent: sent)
        backdrop.fill(.black.opacity(0.58), style: .init(eoFill: true))
          .contentShape(backdrop, eoFill: true)
          .onTapGesture { selection = nil }
          .gesture(DragGesture(minimumDistance: 12).onChanged { _ in selection = nil })
          .accessibilityHidden(true)

        VStack(spacing: 0) {
          if !hub.paused {
            ReactionPicker(postID: item.id, choose: select)
            Divider().padding(.horizontal, 12)
          }
          if available < 264 && !type.isAccessibilitySize {
            HStack(spacing: 0) { commands }
              .labelStyle(.iconOnly)
              .buttonStyle(MessageCommandStyle(compact: true)).padding(.horizontal, 4)
          } else {
            ViewThatFits(in: .vertical) {
              menu.fixedSize(horizontal: false, vertical: true)
              ScrollView { menu }.scrollBounceBehavior(.basedOnSize)
            }
          }
        }
        .frame(width: min(304, max(1, proxy.size.width - 2 * CoronaStyle.inset)))
        .background(Color.raised, in: RoundedRectangle(cornerRadius: 21, style: .continuous))
        .shadow(color: .black.opacity(0.22), radius: 12, y: 4)
        .frame(maxHeight: available, alignment: anchor)
        .padding(.horizontal, CoronaStyle.inset)
        .padding(above ? .bottom : .top, max(0, proxy.size.height - available - 4))
        .transition(reduced ? .identity : .offset(y: above ? 6 : -6).combined(with: .opacity))
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { selection = nil }
      }
    }
    .onChange(of: hub.draft.input) { selection = nil }
  }

  private var menu: some View {
    VStack(spacing: 0) { commands }
      .buttonStyle(MessageCommandStyle(compact: false))
      .padding(4)
  }
}

// A regular button can fire when the bubble follows a horizontal swipe
// under the finger. Recognize taps in the stationary viewport instead.
private struct BubblePress: PrimitiveButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @GestureState private var pressed = false
  let quickReaction: () -> Void

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(pressed ? 0.9 : 1)
      .scaleEffect(pressed && !reduced ? 0.985 : 1)
      .animation(reduced ? nil : .easeOut(duration: pressed ? 0.07 : 0.15), value: pressed)
      .contentShape(Rectangle())
      .simultaneousGesture(
        LongPressGesture(minimumDuration: 0.32)
          .updating($pressed) { value, state, _ in state = value }
          .onEnded { _ in configuration.trigger() }
      )
      .simultaneousGesture(
        SpatialTapGesture(coordinateSpace: .named("chatViewport"))
          .onEnded { _ in configuration.trigger() }
      )
      .simultaneousGesture(
        SpatialTapGesture(count: 2, coordinateSpace: .named("chatViewport"))
          .onEnded { _ in quickReaction() }
      )
      .accessibilityAction { configuration.trigger() }
  }
}

private struct ChatLoading: View {
  @State private var visible = false

  var body: some View {
    Group {
      if visible {
        ProgressView().accessibilityLabel(localCopy("Loading…"))
          .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
      } else {
        Color.clear.frame(height: 1).accessibilityHidden(true)
      }
    }.task {
      do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
      visible = true
    }
  }
}

// MARK: - Gestures and scroll behavior

private struct MessageFlight: ViewModifier {
  // The pending and acknowledged rows use one clock. Only the bubble needs
  // these frames. Animating its enclosing layout also delays the keyboard.
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var start: MessageDraft.Flight?
  @State private var settled = false

  init(start: MessageDraft.Flight?) {
    _start = State(initialValue: start)
  }

  @ViewBuilder func body(content: Content) -> some View {
    if let start {
      let duration = MessageDraft.flightDuration
      let curve = UnitCurve.bezier(startControlPoint: .init(x: 0.22, y: 0.64), endControlPoint: .init(x: 0.28, y: 1))
      let end = start.start.addingTimeInterval(duration)
      let done = reduced || settled
      TimelineView(.animation(paused: done)) { tick in
        let progress = min(1, max(0, tick.date.timeIntervalSince(start.start) / duration))
        let remaining = done ? 0 : 1 - curve.value(at: progress)
        content.visualEffect { row, proxy in
          // Both ends use the same coordinate system as the moving keyboard.
          // Never apply this displacement to the scroll container itself.
          let rect = proxy.frame(in: .named("conversation"))
          let x = min(32, max(-32, (start.origin?.x ?? rect.maxX) - rect.maxX + 16))
          let y = min(48, max(0, (start.origin?.y ?? rect.maxY) - rect.maxY))
          return
            row
            .scaleEffect(1 - 0.3 * remaining, anchor: .bottomTrailing)
            .offset(x: x * remaining, y: y * remaining)
            .opacity(1 - 0.58 * remaining)
        }
      }
      .task {
        // A busy display may skip the last tick. Finish with an explicit
        // identity transform so hit targets never inherit a fractional scale.
        let delay = end.timeIntervalSinceNow
        if !done && delay > 0 { try? await Task.sleep(for: .seconds(min(delay, duration))) }
        settled = true
      }
    } else {
      content
    }
  }
}

private struct PostEntrance: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  let arriving: Bool
  let outgoing: Bool

  func body(content: Content) -> some View {
    let motion = arriving && !reduced
    let settle = Animation.timingCurve(0.16, 0.88, 0.25, 1, duration: CoronaStyle.transition)
    content
      .opacity(arriving ? 0.38 : 1)
      .offset(y: motion ? (outgoing ? 14 : 6) : 0)
      .scaleEffect(motion && outgoing ? 0.97 : 1, anchor: .bottomTrailing)
      .animation(phase != .active ? nil : reduced ? .easeOut(duration: 0.10) : settle, value: arriving)
  }
}

// Lock intent once, then follow the finger exactly up to the reply threshold.
// Resistance after the threshold leaves the content in reach for a reversal.
struct ReplyPull: Equatable {
  static let activation: CGFloat = 7
  static let threshold: CGFloat = 46
  var horizontal: Bool?
  var distance: CGFloat = 0
  var returnVelocity: Double?
  private(set) var crossed = false
  private(set) var side: CGFloat = 1
  // The recognizer includes its initial travel in translation. Start the
  // visible movement at zero without changing the commit distance.
  var offset: CGFloat { max(0, distance - Self.activation) }
  var progress: CGFloat { min(1, offset / (Self.threshold - Self.activation)) }

  // Lock the direction for the lifetime of the drag. Pulling back through
  // the origin cancels the gesture instead of answering on the other side.
  mutating func follow(_ travel: CGSize, velocity: CGFloat? = nil) {
    if horizontal == nil { side = travel.width < 0 ? -1 : 1 }
    track(travel, sign: side, velocity: velocity)
  }

  mutating func track(_ travel: CGSize, sign: CGFloat, velocity: CGFloat? = nil) {
    guard horizontal != nil || hypot(travel.width, travel.height) >= Self.activation else { return }
    let dx = max(0, travel.width * sign)
    if horizontal == nil { horizontal = dx > abs(travel.height) * 1.6 }
    guard horizontal == true else { return }
    let extra = max(0, dx - Self.threshold)
    distance = min(Self.threshold, dx) + 13 * tanh(extra / 20)
    if distance >= Self.threshold { crossed = true }
    // SwiftUI springs take velocity relative to the remaining distance.
    returnVelocity = velocity.map { Double(min(8, max(-2, -sign * $0 / max(1, offset)))) }
  }

  func commits(velocity: CGFloat) -> Bool {
    horizontal == true && velocity > -180 && (distance >= Self.threshold || (distance > 28 && velocity > 700))
  }
}

private struct ReactionHitArea: PreferenceKey {
  static let defaultValue = CGRect.zero
  static func reduce(value: inout CGRect, nextValue: () -> CGRect) { value = nextValue() }
}

private struct ReplySwipe: ViewModifier {
  let enabled: Bool
  let outgoing: Bool
  let fullWidth: Bool
  let reply: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.layoutDirection) private var direction
  @Environment(\.scenePhase) private var phase
  @State private var seekBounds = CGRect.zero
  @State private var reactions = CGRect.zero
  @GestureState(reset: { value, transaction in
    if let speed = value.returnVelocity {
      transaction.animation = .interpolatingSpring(duration: 0.212, bounce: 0, initialVelocity: speed)
    }
  }) private var pull = ReplyPull()

  private func allowsDrag(at point: CGPoint) -> Bool {
    enabled && phase == .active && !seekBounds.contains(point) && !reactions.contains(point)
  }

  private var drag: some Gesture {
    // Let the history pan recognize vertical movement before this child
    // starts following a reply. The value still includes the whole drag.
    DragGesture(minimumDistance: 14, coordinateSpace: .named("recordingRow"))
      .updating($pull) { value, state, transaction in
        guard allowsDrag(at: value.startLocation) else { return }
        transaction.animation = nil
        state.follow(value.translation, velocity: reduceMotion ? nil : value.velocity.width)
      }
      .onEnded { value in
        guard allowsDrag(at: value.startLocation) else { return }
        var final = pull
        final.follow(value.translation)
        if final.commits(velocity: value.velocity.width * final.side) { reply() }
      }
  }

  func body(content: Content) -> some View {
    let sign = pull.side
    let progress = enabled && phase == .active ? pull.progress : 0
    let distance = enabled && phase == .active ? pull.offset : 0
    let inward = (sign > 0) == ((direction == .leftToRight) != outgoing)
    let leading = inward != outgoing
    // The 16pt gutter is the only space available when pulling toward
    // the outer edge. Rotate the affordance, keeping the words readable.
    let travel = reduceMotion ? 0 : min(distance, inward && !fullWidth ? 36 : 10)
    content
      .offset(x: sign * travel)
      .overlay(alignment: leading ? .leading : .trailing) {
        if progress > 0 {
          Image(systemName: "arrowshape.turn.up.left.fill")
            .font(.subheadline).foregroundStyle(Color.lagoon)
            .rotationEffect(.degrees(reduceMotion ? 0 : (1 - progress) * -60 * sign))
            .frame(width: 34, height: 34)
            .background(Color.raised, in: Circle())
            .scaleEffect(reduceMotion ? 1 : 0.75 + 0.25 * progress)
            .opacity(progress)
            .accessibilityHidden(true).allowsHitTesting(false)
        }
      }
      .sensoryFeedback(.selection, trigger: pull.crossed) { _, crossed in crossed && enabled && phase == .active }
      .simultaneousGesture(drag)
      .coordinateSpace(name: "recordingRow")
      .onPreferenceChange(RecordingSeekBounds.self) { seekBounds = $0 }
      .onPreferenceChange(ReactionHitArea.self) { reactions = $0 }
  }
}

extension View {
  @ViewBuilder fileprivate func chatScrolling(_ scrollingHistory: Binding<Bool>, pinBottom: Bool) -> some View {
    if #available(iOS 18, *) {
      // Rotation reflows the lazy rows and keyboard in separate layout
      // passes. Keep the end pinned through both while following the chat.
      defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
        .defaultScrollAnchor(pinBottom ? .bottom : nil, for: .sizeChanges)
        .onScrollPhaseChange { _, phase in
          scrollingHistory.wrappedValue = phase == .interacting || phase == .decelerating
        }
    } else {
      defaultScrollAnchor(.bottom)
        .simultaneousGesture(
          DragGesture(minimumDistance: 8)
            .onChanged { _ in scrollingHistory.wrappedValue = true }
            .onEnded { _ in scrollingHistory.wrappedValue = false }
        )
    }
  }

  @ViewBuilder fileprivate func messageBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
    VStack(spacing: 0) {
      self
      bar().fixedSize(horizontal: false, vertical: true)
    }
  }
}

// MARK: - Message content

extension Post {
  fileprivate var date: Date { Date(timeIntervalSince1970: created / 1000) }
}

private struct BubbleShape: Shape {
  let outgoing: Bool

  func path(in rect: CGRect) -> Path {
    UnevenRoundedRectangle(
      topLeadingRadius: 22, bottomLeadingRadius: outgoing ? 22 : 8,
      bottomTrailingRadius: outgoing ? 8 : 22, topTrailingRadius: 22, style: .continuous
    ).path(in: rect)
  }
}

private struct MessageText: View {
  let text: String
  let ink: Color

  var body: some View {
    Text(text).font(.body).foregroundStyle(ink)
      .multilineTextAlignment(.leading).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 15).padding(.vertical, 11)
      .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget, alignment: .leading)
      .contentShape(Rectangle())
  }
}

private struct QuotedText: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let name: String
  let preview: String
  let outgoing: Bool

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: CoronaStyle.compact) {
      Image(systemName: "arrowshape.turn.up.left.fill").imageScale(.small)
      VStack(alignment: .leading, spacing: 2) {
        if !h.direct { Text(name).fontWeight(.semibold).lineLimit(1) }
        Text(preview).lineLimit(type.isAccessibilitySize ? 3 : 1)
      }
    }
    .font(.subheadline).foregroundStyle(outgoing ? ChatPalette.ink : Color.lagoon)
    .padding(.horizontal, CoronaStyle.gap).padding(.vertical, 6)
    .frame(minHeight: CoronaStyle.minimumTarget, alignment: .leading)
    .background(Color.coal.opacity(outgoing ? 0.08 : 0.24), in: RoundedRectangle(cornerRadius: 14))
    .contentShape(Rectangle())
  }
}

private struct PendingMessage: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let item: MessageDraft.Delivery
  @State private var waiting = false
  @State private var confirmDiscard = false

  var body: some View {
    VStack(alignment: .trailing, spacing: 4) {
      // Keep exactly the same line breaks and reply height after the echo.
      // A slow delivery has a status in the margin, outside the text flow.
      VStack(alignment: .leading, spacing: 0) {
        if let quote = item.quote, !item.missingQuote {
          QuotedText(
            name: quote.name, preview: quote.text.isEmpty ? localCopy("Attachment") : quote.text, outgoing: true
          )
          .padding(.horizontal, 6).padding(.top, 6)
        }
        MessageText(text: item.body, ink: ChatPalette.ink)
      }
      .background(ChatPalette.sent, in: BubbleShape(outgoing: true))
      .overlay(alignment: .leading) {
        if waiting && item.failure == nil && !type.isAccessibilitySize {
          Image(systemName: "clock").font(.caption).foregroundStyle(Color.quiet)
            .offset(x: -22).accessibilityHidden(true)
        }
      }
      .accessibilityElement(children: .combine)
      .accessibilityValue(item.failure == nil ? localCopy("Sending…") : "")
      .contextMenu {
        Button(localCopy("Copy"), systemImage: "doc.on.doc") { UIPasteboard.general.string = item.body }
      }
      .task(id: item.failure) {
        waiting = false
        guard item.failure == nil else { return }
        do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
        waiting = true
      }
      if let failure = item.failure {
        let layout =
          type.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 2))
          : AnyLayout(HStackLayout(spacing: CoronaStyle.compact))
        layout {
          Text(failure).foregroundStyle(Color.bloom)
          if item.missingQuote {
            Button(localCopy("Copy")) { UIPasteboard.general.string = item.body }
          } else {
            Button(localCopy("Retry")) {
              h.draft.retry(item, in: h)
            }.disabled(!h.canSend)
          }
          Button {
            confirmDiscard = true
          } label: {
            Image(systemName: "xmark.circle").frame(minWidth: CoronaStyle.minimumTarget)
          }.accessibilityLabel(localCopy("Remove message"))
        }
        .font(.subheadline).buttonStyle(TouchFeedback())
      }
    }
    .padding(.leading, type.isAccessibilitySize ? 0 : 32)
    .frame(maxWidth: .infinity, alignment: .trailing)
    .onChange(of: item.failure) {
      if let failure = item.failure, h.chatVisible { AccessibilityNotification.Announcement(failure).post() }
    }
    .confirmationDialog(localCopy("Remove this message?"), isPresented: $confirmDiscard, titleVisibility: .visible) {
      Button(localCopy("Remove"), role: .destructive) { h.draft.dismissFailure(item) }
      Button(localCopy("Cancel"), role: .cancel) {}
    }
  }
}

private struct PostRow<Actions: View>: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Namespace private var origin
  @State private var source = PhotoSource()
  let post: Post
  let run: MessageRun
  let imageArea: CGSize
  let selected: Bool
  let presentActions: (Bool) -> Void
  @ViewBuilder let actions: Actions

  private var outgoing: Bool { post.user == h.me }
  private var ink: Color { outgoing ? ChatPalette.ink : .coronaPearl }
  private var stamp: String {
    let time = post.date.formatted(date: .abbreviated, time: .shortened)
    return (post.edited ?? 0) > 0 ? time + " · " + localCopy("Edited") : time
  }

  @ViewBuilder private var commands: some View {
    Section(stamp) { actions }
  }

  var body: some View {
    let file = post.file.flatMap { id in h.group?.files.first(where: { $0.id == id }) }
    let event = post.event.flatMap { id in h.group?.events.first(where: { $0.id == id }) }
    let reactions = ReactionSummary.group(h.reactions(for: post), for: h.me)
    let inset: CGFloat = type.isAccessibilitySize || file != nil || event != nil ? 0 : 32
    VStack(alignment: outgoing ? .trailing : .leading, spacing: 4) {
      if run.showsName {
        Text(post.name).font(.footnote.weight(.semibold)).foregroundStyle(Color.lagoon)
          .lineLimit(type.isAccessibilitySize ? nil : 1).padding(.leading, CoronaStyle.gap)
      }
      if !post.text.isEmpty {
        textBubble
      } else if post.file != nil, let reply = post.reply, let name = post.replyName {
        quote(reply, by: name)
          .padding(.bottom, 6)
          .background(outgoing ? ChatPalette.sent : ChatPalette.received, in: BubbleShape(outgoing: outgoing))
      }
      if let file {
        if file.image {
          Button {
            h.openFile(file, source: origin, frame: source.frame)
          } label: {
            ChatPhoto(file: file, area: imageArea)
              .clipShape(BubbleShape(outgoing: outgoing)).photoSource(origin, location: source)
          }
          .buttonStyle(TouchFeedback()).accessibilityLabel(file.name)
          .accessibilityValue(stamp).accessibilityHint(localCopy("View photo"))
          .accessibilityActions { actions }
        } else {
          if file.audio || file.video {
            VoiceNote(file: file, post: post.id) { commands }
              .accessibilityActions { actions }
          } else {
            FileRow(file: file, showAuthor: false).accessibilityActions { actions }
          }
        }
      } else if let event {
        ChatEvent(event: event).accessibilityActions { actions }
      } else if post.text.isEmpty {
        let title = localCopy(post.event == nil ? "File no longer available" : "Event no longer available")
        Menu {
          commands
        } label: {
          Label(title, systemImage: "exclamationmark.circle")
            .font(.subheadline).foregroundStyle(Color.quiet).frame(minHeight: CoronaStyle.minimumTarget)
        }
        .menuIndicator(.hidden)
        .accessibilityActions { actions }
      }
      if !reactions.isEmpty {
        ReactionStrip(post: post, items: reactions)
          .transition(.opacity)
      }
    }
    .animation(reduced ? nil : .easeOut(duration: CoronaStyle.response), value: reactions.isEmpty)
    .padding(outgoing ? .leading : .trailing, inset)
    .contentShape(.contextMenuPreview, BubbleShape(outgoing: outgoing))
    .contextMenu {
      if post.text.isEmpty || post.file != nil || post.event != nil { commands }
    }
  }

  private var textBubble: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let reply = post.reply, let name = post.replyName { quote(reply, by: name) }
      Button {
        presentActions(false)
      } label: {
        MessageText(text: post.text, ink: ink)
      }
      .buttonStyle(BubblePress { presentActions(true) })
      .accessibilityLabel(post.text)
      .accessibilityIdentifier("message-\(post.id)")
      .accessibilityValue(stamp)
      .accessibilityHint(localCopy("Message actions"))
      .accessibilityActions { actions }
    }
    .background(outgoing ? ChatPalette.sent : ChatPalette.received, in: BubbleShape(outgoing: outgoing))
    .anchorPreference(key: SelectedBubble.self, value: .bounds) { selected ? $0 : nil }
    .modifier(EditBounce(trigger: post.edited, enabled: outgoing && !reduced && h.chatVisible))
  }

  private func quote(_ reply: Int, by name: String) -> some View {
    let preview = post.replyText.flatMap { $0.isEmpty ? nil : $0 } ?? localCopy("Attachment")
    return Button {
      h.locate = .quote(reply)
    } label: {
      QuotedText(name: name, preview: preview, outgoing: outgoing)
    }
    .buttonStyle(TouchFeedback()).accessibilityLabel(localCopy("Show original message"))
    .accessibilityValue(name + " " + preview)
    .padding(.horizontal, 6).padding(.top, 6)
  }
}

struct ChatPhotoFrame {
  let size: CGSize
  let fit: Bool

  init(area: CGSize, image: CGSize?, direct: Bool) {
    let width = min(520, max(0, area.width - 32))
    let landscape = area.width > area.height
    let aspect = image.map { $0.width / max(1, $0.height) } ?? (landscape ? 1.7 : 1.16)
    fit = landscape || aspect >= 2
    if fit {
      let w = min(width, area.height * 0.42 * aspect)
      size = CGSize(width: w, height: w / max(0.01, aspect))
    } else {
      let height = direct ? min(width / 0.86, area.height * 0.42) : width / 1.16
      size = CGSize(width: width, height: height)
    }
  }
}

private struct ChatPhoto: View {
  @EnvironmentObject private var h: Hub
  @State private var thumbnail: UIImage?
  let file: SharedFile
  let area: CGSize

  var body: some View {
    let frame = ChatPhotoFrame(area: area, image: thumbnail?.size, direct: h.direct)
    Group {
      if file.size >= 17_000_000 {
        Label(file.name, systemImage: "photo").font(.subheadline).lineLimit(2)
          .padding(.horizontal, CoronaStyle.gap).frame(minHeight: 52).background(ChatPalette.received)
      } else {
        Color.raised
          .frame(width: frame.size.width, height: frame.size.height)
          .overlay {
            if let thumbnail {
              Image(uiImage: thumbnail).resizable().aspectRatio(contentMode: frame.fit ? .fit : .fill)
            } else {
              Image(systemName: "photo").font(.title2).foregroundStyle(Color.quiet)
            }
          }
          .clipped()
          .task(id: file.id) {
            let image = await h.thumbnails.load(file.id, in: h.base, from: h.api)
            if !Task.isCancelled { thumbnail = image }
          }
      }
    }
  }
}

private struct ChatEvent: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let event: Gathering

  private func details(compact: Bool) -> some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: compact ? CoronaStyle.compact : CoronaStyle.gap))
    return layout {
      Group {
        if compact {
          Text(event.date, format: .dateTime.day(.twoDigits).month(.twoDigits))
        } else {
          Text(event.date, format: .dateTime.day().month(.abbreviated))
        }
      }
      .foregroundStyle(Color.bloom).layoutPriority(1)
      Text(event.title).foregroundStyle(Color.coronaPearl)
        .lineLimit(type.isAccessibilitySize ? nil : 1)
        .fixedSize(horizontal: !compact && !type.isAccessibilitySize, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(event.date, style: .time).monospacedDigit().foregroundStyle(Color.quiet).layoutPriority(1)
    }
    .font(compact ? .footnote.weight(.medium) : .subheadline.weight(.medium))
  }

  var body: some View {
    Button {
      h.sheet = .event(event)
    } label: {
      ViewThatFits(in: .horizontal) {
        details(compact: false)
        details(compact: true)
      }
      .padding(.horizontal, CoronaStyle.gap).padding(.vertical, 6)
      .frame(minHeight: 48).background(ChatPalette.received, in: RoundedRectangle(cornerRadius: 18))
      .contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback()).accessibilityLabel(event.title)
    .accessibilityValue(event.date.formatted(date: .abbreviated, time: .shortened))
    .accessibilityHint(localCopy("Event"))
  }
}

// Keep the wire values independent from the localized and visual labels.
enum ReactionSymbol: String, CaseIterable, Identifiable {
  case heart = "❤️"
  case like = "👍"
  case laugh = "😂"
  case fire = "🔥"
  case cheer = "🙌"
  case done = "✅"

  var id: String { rawValue }
  var asset: String {
    switch self {
    case .heart: return "reaction_heart"
    case .like: return "reaction_like"
    case .laugh: return "reaction_laugh"
    case .fire: return "reaction_fire"
    case .cheer: return "reaction_cheer"
    case .done: return "reaction_done"
    }
  }
  var title: String {
    switch self {
    case .heart: return localCopy("Heart")
    case .like: return localCopy("Like")
    case .laugh: return localCopy("Laughter")
    case .fire: return localCopy("Fire")
    case .cheer: return localCopy("Applause")
    case .done: return localCopy("Done")
    }
  }
}

extension ReactionSymbol {
  fileprivate var tone: Color {
    switch self {
    case .heart: return .bloom
    case .like: return .lagoon
    case .laugh: return Color(red: 1, green: 0.84, blue: 0.57)
    case .fire: return Color(red: 1, green: 0.65, blue: 0.42)
    case .cheer: return .iris
    case .done: return .fern
    }
  }
}

private struct ReactionIcon: View {
  @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
  let symbol: ReactionSymbol
  let selected: Bool
  let size: CGFloat

  var body: some View {
    Image(symbol.asset).renderingMode(.template).resizable().scaledToFit()
      .frame(width: size, height: size)
      .foregroundStyle(selected ? symbol.tone : Color.quiet)
      .overlay(alignment: .bottomTrailing) {
        if differentiate && selected {
          Image(systemName: "checkmark").font(.caption2.weight(.bold)).offset(x: 7, y: 5)
        }
      }
      .accessibilityHidden(true)
  }
}

private struct ReactionPicker: View {
  @EnvironmentObject private var h: Hub
  let postID: Int
  let choose: (ReactionSymbol, Bool) -> Void

  var body: some View {
    if let post = h.messages.first(where: { $0.id == postID }) {
      let mine = Set(h.reactions(for: post).filter { $0.user == h.me }.map(\.emoji))
      let symbols = ReactionSymbol.allCases
      ViewThatFits(in: .horizontal) {
        row(symbols, mine: mine)
        VStack(spacing: CoronaStyle.compact) {
          row(Array(symbols.prefix(3)), mine: mine)
          row(Array(symbols.suffix(3)), mine: mine)
        }
      }
      .padding(6).disabled(h.paused || !h.chatVisible)
    }
  }

  private func row(_ symbols: [ReactionSymbol], mine: Set<String>) -> some View {
    HStack(spacing: 4) {
      ForEach(symbols) { symbol in
        let selected = mine.contains(symbol.rawValue)
        Button {
          choose(symbol, !selected)
        } label: {
          ReactionIcon(symbol: symbol, selected: selected, size: 23)
            .frame(width: CoronaStyle.minimumTarget, height: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(TouchFeedback(rays: !selected)).accessibilityLabel(symbol.title)
        .accessibilityIdentifier("pick-\(symbol.asset)")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }.fixedSize()
  }
}

// A refreshed page may return reactions in a different order. Only changes
// to what's visible on an individual button should trigger its feedback.
struct ReactionSummary: Equatable, Identifiable {
  let symbol: ReactionSymbol
  var id: String { symbol.rawValue }
  let count: Int
  let selected: Bool

  static func group(_ reactions: [Reaction], for member: Int) -> [Self] {
    guard !reactions.isEmpty else { return [] }
    let groups = Dictionary(grouping: reactions, by: \.emoji)
    return ReactionSymbol.allCases.compactMap { symbol in
      guard let group = groups[symbol.rawValue] else { return nil }
      return Self(symbol: symbol, count: group.count, selected: group.contains { $0.user == member })
    }
  }
}

private struct ReactionStrip: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.scenePhase) private var phase
  @Environment(\.accessibilityReduceMotion) private var reduced
  let post: Post
  let items: [ReactionSummary]

  var body: some View {
    let motion = !reduced && phase == .active && h.chatVisible
    let reveal = AnyTransition.offset(y: -5).combined(with: .opacity)
    VStack(spacing: 0) {
      if !items.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 2) {
            ForEach(items) { item in
              Button {
                h.react(to: post.id, with: item.id, selected: !item.selected)
              } label: {
                ReactionLabel(
                  item: item, motion: motion, local: h.pendingReaction(post.id, symbol: item.id) == item.selected)
              }
              .buttonStyle(.plain)
              .disabled(h.paused)
              .accessibilityLabel(item.symbol.title).accessibilityValue(item.count.formatted())
              .accessibilityIdentifier("active-\(item.symbol.asset)-message-\(post.id)")
              .accessibilityAddTraits(item.selected ? .isSelected : [])
              .transition(items.count == 1 ? .identity : .asymmetric(insertion: reveal, removal: .opacity))
            }
          }
        }
        .defaultScrollAnchor(post.user == h.me ? .trailing : .leading)
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .background {
          GeometryReader { area in
            Color.clear.preference(key: ReactionHitArea.self, value: area.frame(in: .named("recordingRow")))
          }
        }
        .transition(.asymmetric(insertion: reveal, removal: .opacity))
      }
    }
    .animation(motion ? .spring(duration: 0.22, bounce: 0.12) : nil, value: items.map(\.id))
  }
}

private struct ReactionLabel: View {
  let item: ReactionSummary
  let motion: Bool
  let local: Bool
  @State private var taps = 0

  var body: some View {
    HStack(spacing: 4) {
      ReactionIcon(symbol: item.symbol, selected: item.selected, size: 19)
        .overlay {
          if motion && item.selected { ActionRays(trigger: taps, reach: 19, tint: item.symbol.tone) }
        }
        .keyframeAnimator(initialValue: CGFloat(1), trigger: taps) { symbol, scale in
          symbol.scaleEffect(motion ? scale : 1)
        } keyframes: { _ in
          KeyframeTrack(\.self) {
            if item.selected {
              MoveKeyframe(1)
            } else {
              MoveKeyframe(0.86)
              LinearKeyframe(1, duration: 0.162, timingCurve: .easeOut)
            }
          }
        }
      if item.count > 1 {
        Text(item.count.formatted()).monospacedDigit()
          .keyframeAnimator(initialValue: CGFloat(1), trigger: taps) { count, progress in
            count.offset(y: motion ? (item.selected ? 5 : -5) * (1 - progress) : 0)
              .opacity(motion ? 0.35 + 0.65 * progress : 1)
          } keyframes: { _ in
            KeyframeTrack(\.self) {
              MoveKeyframe(0)
              LinearKeyframe(1, duration: 0.156, timingCurve: .easeOut)
            }
          }
      }
    }
    .font(.footnote.weight(.semibold)).foregroundStyle(item.selected ? item.symbol.tone : Color.quiet)
    .padding(.horizontal, 10)
    .frame(minWidth: 38, minHeight: 30)
    .background((item.selected ? item.symbol.tone : Color.quiet).opacity(item.selected ? 0.18 : 0.09), in: Capsule())
    .frame(minWidth: 44, minHeight: 44)
    .contentShape(Rectangle())
    .onChange(of: item.selected, initial: true) {
      if motion && local { taps &+= 1 }
    }
  }
}
