import SwiftUI

struct Chat: View {
  @EnvironmentObject private var h: Hub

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
      ToolbarItem(placement: .topBarLeading) { SpaceButton(chat: true) }
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }
          .disabled(h.group == nil)
        Button(localCopy("Plan event"), systemImage: "calendar.badge.plus") { h.sheet = .plan }
          .disabled(h.group == nil)
        let entry = h.current.map { h.callEntry(for: $0) } ?? .unavailable
        // The return strip already owns this action for the live room.
        if entry != .restore {
          Button(localCopy("Call channel"), systemImage: "phone") {
            if let room = h.current { h.openCall(room) }
          }.disabled(entry == .unavailable)
        }
      }
    }
  }
}

// MARK: - History and read receipts

private struct MessageHistory: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.scenePhase) private var phase
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @FocusState private var focus: Bool
  @State private var copiedPost: Int?
  @State private var copyCount = 0
  @State private var deletePost: Post?
  @State private var highlighted: Int?
  @State private var followingLatest = true
  @State private var scrollingHistory = false
  @State private var newMessagesBelow = false
  @State private var lastReadID = 0
  @State private var lastLayout: HistoryLayout?
  @State private var jumpAfterSend = false

  // Only react to the visible edge or a resize, not every pixel of a scroll.
  private struct HistoryLayout: Equatable {
    let lastID: Int
    let contentHeight, visibleHeight: CGFloat
    let visible, near, active: Bool
  }

  private func updateReadingPosition(_ layout: HistoryLayout, scroll: ScrollViewProxy) {
    let old = lastLayout
    lastLayout = layout
    guard layout.active, layout.lastID != 0, h.locate == nil, h.historyEnd == nil else { return }
    let resized = old?.contentHeight != layout.contentHeight || old?.visibleHeight != layout.visibleHeight
    let incoming = layout.lastID > (old?.lastID ?? 0)
    let displaced = focus && !scrollingHistory && old?.visible == true
    if layout.visible {
      followingLatest = true
      newMessagesBelow = false
      if lastReadID != layout.lastID {
        let roomID = h.room
        lastReadID = layout.lastID
        Task {
          let confirmed = await h.readThrough(layout.lastID, in: roomID)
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
    ScrollViewReader { scroll in
      GeometryReader { viewport in
        let latest = h.messages.last?.id ?? 0
        let active =
          phase == .active && h.tab == 1 && (h.call == nil || h.minimized) && h.sheet == nil && !h.find && !h.switching
          && h.photo == nil && h.locate == nil && h.historyEnd == nil && h.online
        // The composer owns a separate row. Compare both edges in the clipped
        // viewport, including while search and the keyboard are dismissing.
        let bottom = viewport.size.height
        ScrollView {
          VStack(spacing: 0) {
            rows
            Color.clear.frame(height: CoronaStyle.gap).id("end")
          }
          .onGeometryChange(for: HistoryLayout.self) { proxy in
            let frame = proxy.frame(in: .named("chatViewport"))
            let distance = frame.maxY - bottom
            return HistoryLayout(
              lastID: latest, contentHeight: frame.height.rounded(), visibleHeight: bottom.rounded(),
              visible: distance <= 4, near: distance <= 54, active: active)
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
        .task(id: h.locate) {
          guard let target = h.locate else { return }
          await locate(target, scroll: scroll)
        }
        .onChange(of: jumpAfterSend) { _, _ in jumpToLatest(scroll) }
      }
      .coordinateSpace(name: "chatViewport")
      .clipped()
      .messageBar {
        MessageComposer(draft: h.draft, focus: $focus) { jumpAfterSend.toggle() }
      }
    }
    .toolbar(height == .compact && focus ? .hidden : .automatic, for: .navigationBar)
    .sensoryFeedback(.success, trigger: copyCount)
    .task(id: copyCount) {
      guard copiedPost != nil else { return }
      try? await Task.sleep(for: .milliseconds(1300))
      if !Task.isCancelled { copiedPost = nil }
    }
    .task(id: highlighted) {
      guard highlighted != nil else { return }
      try? await Task.sleep(for: .milliseconds(1150))
      if !Task.isCancelled {
        withAnimation(reduceMotion ? nil : .easeOut(duration: CoronaStyle.transition)) { highlighted = nil }
      }
    }
    .confirmationDialog(
      localCopy("Delete message?"),
      isPresented: Binding(get: { deletePost != nil }, set: { if !$0 { deletePost = nil } }),
      titleVisibility: .visible
    ) {
      if let item = deletePost {
        Button(localCopy("Delete"), role: .destructive) {
          h.run {
            try await h.api.send(h.base + "/messages/\(item.id)", method: "DELETE")
            if h.draft.reply?.id == item.id { h.draft.reply = nil }
            try await h.refreshChat()
          }
        }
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

  private var rows: some View {
    let messages = h.messages
    return LazyVStack(alignment: .leading, spacing: 0) {
      if h.earlier {
        Button(localCopy("Earlier messages")) { h.run { try await h.refreshChat(.older) } }
          .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
      }
      if messages.isEmpty {
        ContentUnavailableView(
          localCopy("Start the conversation"), systemImage: "bubble.left.and.bubble.right")
      }
      ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
        let previous = index > 0 ? messages[index - 1] : nil
        let newDay = previous.map { !Calendar.current.isDate($0.date, inSameDayAs: message.date) } ?? true
        // Uploads arrive as their own posts. Keep a photo with its caption
        // while preserving independent reply, copy and delete actions.
        let attachment =
          !newDay && message.file != nil && previous?.user == message.user
          && previous?.text.isEmpty == false && message.created - (previous?.created ?? 0) <= 120_000
        VStack(alignment: .leading, spacing: CoronaStyle.inset) {
          if newDay {
            HStack(spacing: CoronaStyle.gap) {
              Color.quiet.opacity(0.25).frame(height: 1)
              Text(message.date, style: .date).font(.footnote.weight(.medium))
                .foregroundStyle(Color.quiet).layoutPriority(1).accessibilityAddTraits(.isHeader)
              Color.quiet.opacity(0.25).frame(height: 1)
            }
          }
          post(message, attachment: attachment)
        }
        .padding(.top, attachment ? CoronaStyle.compact : CoronaStyle.inset)
        .id(message.id)
      }
    }
    .frame(maxWidth: 720, alignment: .leading)
    .padding(.horizontal, CoronaStyle.inset)
    .frame(maxWidth: .infinity)
  }

  private func post(_ message: Post, attachment: Bool) -> some View {
    PostRow(post: message, attachment: attachment)
      .background {
        if highlighted == message.id {
          RoundedRectangle(cornerRadius: CoronaStyle.radius).fill(Color.lagoon.opacity(0.13))
            .padding(-CoronaStyle.compact)
        }
      }
      .overlay(alignment: .topTrailing) {
        if copiedPost == message.id {
          Label(localCopy("Copied"), systemImage: "checkmark")
            .font(.caption.weight(.medium)).padding(.horizontal, CoronaStyle.gap).padding(.vertical, 6)
            .background(Color.raised, in: Capsule())
            .allowsHitTesting(false)
        }
      }
      .contentShape(Rectangle())
      .contextMenu { actions(message) }
      .modifier(ReplySwipe(enabled: !h.paused) { reply(to: message) })
  }

  private func reply(to message: Post) {
    h.draft.reply = message
    focus = true
  }

  @ViewBuilder private func actions(_ msg: Post) -> some View {
    if !h.paused {
      Button(localCopy("Reply"), systemImage: "arrowshape.turn.up.left") { reply(to: msg) }
    }
    if !msg.text.isEmpty {
      Button(localCopy("Copy"), systemImage: "doc.on.doc") {
        UIPasteboard.general.string = msg.text
        copiedPost = msg.id
        copyCount += 1
      }
    }
    if !h.paused {
      Menu(localCopy("React"), systemImage: "face.smiling") {
        ForEach(["👍", "❤️", "🔥", "🙌", "😂", "✅"], id: \.self) { emoji in
          Button(emoji) { h.react(to: msg, with: emoji) }
        }
      }
    }
    if msg.user == h.me && !msg.text.isEmpty {
      Button(localCopy("Edit"), systemImage: "pencil") { h.sheet = .edit(msg) }
    }
    if msg.user == h.me || h.owner {
      Button(localCopy("Delete"), systemImage: "trash", role: .destructive) { deletePost = msg }
    }
  }
}

// MARK: - Gestures and scroll behavior

private struct ReplySwipe: ViewModifier {
  let enabled: Bool
  let reply: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.layoutDirection) private var direction
  @GestureState private var distance: CGFloat = 0

  private func offset(_ drag: DragGesture.Value) -> CGFloat {
    let dx = direction == .leftToRight ? drag.translation.width : -drag.translation.width
    guard dx > abs(drag.translation.height) * 1.6 else { return 0 }
    return min(dx, 72)
  }

  @ViewBuilder func body(content: Content) -> some View {
    if enabled {
      content
        .offset(x: reduceMotion ? 0 : distance * 0.78)
        .overlay(alignment: .leading) {
          Image(systemName: "arrowshape.turn.up.left.fill")
            .foregroundStyle(Color.lagoon)
            .frame(width: 36, height: 36)
            .background(Color.coal, in: Circle())
            .scaleEffect(reduceMotion ? 1 : min(1, distance / 56))
            .opacity(min(1, distance / 56))
            .accessibilityHidden(true).allowsHitTesting(false)
        }
        .animation(reduceMotion || distance != 0 ? nil : .snappy(duration: CoronaStyle.transition), value: distance)
        .sensoryFeedback(.selection, trigger: distance >= 56) { _, crossed in crossed }
        .simultaneousGesture(
          DragGesture(minimumDistance: 18, coordinateSpace: .global)
            .updating($distance) { value, state, _ in state = offset(value) }
            .onEnded { value in if offset(value) >= 56 { reply() } }
        )
        .accessibilityAction(named: Text(localCopy("Reply")), reply)
    } else {
      content
    }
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

private struct PostRow: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  let post: Post
  let attachment: Bool
  private let avatarSize: CGFloat = 36

  var body: some View {
    HStack(alignment: .top, spacing: CoronaStyle.gap) {
      if !type.isAccessibilitySize && !attachment {
        Avatar(name: post.name, id: post.user, size: avatarSize)
      }
      VStack(alignment: .leading, spacing: 5) {
        if !attachment { author }
        if let reply = post.reply, let name = post.replyName { quote(reply, by: name) }
        if !post.text.isEmpty {
          Text(post.text).font(.body).frame(maxWidth: .infinity, alignment: .leading)
        }
        if let id = post.file, let file = h.group?.files.first(where: { $0.id == id }) {
          if file.image {
            Button {
              h.openFile(file)
            } label: {
              FileImage(file: file).aspectRatio(1.75, contentMode: .fit).frame(maxWidth: 420)
            }
            .buttonStyle(TouchFeedback()).accessibilityLabel(file.name)
            .accessibilityValue(post.name).accessibilityHint(localCopy("View photo"))
          } else {
            FileRow(file: file, showAuthor: attachment)
          }
        }
        if let id = post.event, let event = h.group?.events.first(where: { $0.id == id }) {
          EventRow(item: event).padding(CoronaStyle.gap).background(
            Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
        }
        if !post.reactions.isEmpty { reactions }
      }
      .padding(.leading, attachment && !type.isAccessibilitySize ? avatarSize + CoronaStyle.gap : 0)
    }
    .foregroundStyle(Color.coronaPearl).frame(maxWidth: .infinity, alignment: .leading)
  }

  private var author: some View {
    let layout =
      type.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: CoronaStyle.compact))
    return layout {
      Text(post.name).font(.body.weight(.semibold)).lineLimit(type.isAccessibilitySize ? nil : 1)
      Text(post.date, style: .time).font(.footnote).foregroundStyle(Color.quiet).layoutPriority(1)
      if (post.edited ?? 0) > 0 {
        Text(localCopy("Edited")).font(.footnote).foregroundStyle(Color.quiet)
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func quote(_ reply: Int, by name: String) -> some View {
    let preview = post.replyText.flatMap { $0.isEmpty ? nil : $0 } ?? localCopy("Attachment")
    return Button {
      h.locate = .quote(reply)
    } label: {
      HStack(alignment: .firstTextBaseline, spacing: CoronaStyle.compact) {
        Image(systemName: "arrowshape.turn.up.left.fill").imageScale(.small)
        VStack(alignment: .leading, spacing: 2) {
          Text(name).fontWeight(.semibold).lineLimit(1)
          Text(preview).foregroundStyle(Color.quiet).lineLimit(type.isAccessibilitySize ? 2 : 1)
        }
      }
      .font(.subheadline).foregroundStyle(Color.lagoon)
      .padding(.horizontal, CoronaStyle.gap).padding(.vertical, CoronaStyle.compact)
      .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget, alignment: .leading)
      .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radiusSmall, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback()).accessibilityLabel(localCopy("Show original message"))
    .accessibilityValue(name + " " + preview)
  }

  private var reactions: some View {
    let groups = Dictionary(grouping: post.reactions, by: \.emoji)
    return ScrollView(.horizontal) {
      HStack(spacing: 4) {
        ForEach(groups.keys.sorted(), id: \.self) { emoji in
          let group = groups[emoji] ?? []
          let selected = group.contains { $0.user == h.me }
          Button {
            h.react(to: post, with: emoji)
          } label: {
            HStack(spacing: 5) {
              Text(emoji)
              if group.count > 1 { Text("\(group.count)").monospacedDigit() }
            }
            .font(.subheadline)
            .foregroundStyle(selected ? Color.lagoon : Color.quiet)
            .padding(.horizontal, 10).frame(minWidth: 42, minHeight: 30)
            .background(selected ? Color.lagoon.opacity(0.17) : Color.raised, in: Capsule())
            .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
            .contentShape(Rectangle())
          }
          .disabled(h.paused)
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
    }.scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }
}
