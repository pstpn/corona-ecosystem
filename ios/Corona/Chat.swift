import SwiftUI

struct Chat: View {
  @EnvironmentObject private var h: Hub

  var body: some View {
    MessageHistory().id(h.channel)
      .background(Color.coal)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarBackground(.regularMaterial, for: .navigationBar)
      .toolbarBackground(.visible, for: .navigationBar)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Menu {
            if !h.direct {
              RoomChoices(rooms: h.group?.rooms ?? [], selected: h.room) { h.showRoom($0) }
              Divider()
              Button(localCopy("New channel"), systemImage: "plus") { h.sheet = .channel }
            }
            Button(localCopy("Members"), systemImage: "person.2") { h.sheet = .members }
            ForEach(h.groups.filter { ($0.peer ?? 0) != 0 && $0.id != h.group?.space.id }) { g in
              Button(g.name) { h.run { try await h.reload(g.id) } }
            }
          } label: {
            HStack(spacing: 5) {
              Text(
                h.direct ? (h.group?.space.name ?? localCopy("Chat")) : "# " + (h.current?.name ?? localCopy("Chat"))
              ).lineLimit(1).fontWeight(.medium)
              Image(systemName: "chevron.down").font(.caption)
            }.frame(maxWidth: 150, alignment: .leading)
          }
          .disabled(h.group == nil)
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
          Button(localCopy("Search this space"), systemImage: "magnifyingglass") { h.find = true }
            .disabled(h.group == nil)
          Button(localCopy("Plan event"), systemImage: "calendar.badge.plus") { h.sheet = .plan }
            .disabled(h.group == nil)
          Button(localCopy("Call channel"), systemImage: "phone") {
            if let room = h.current { h.openCall(room) }
          }.disabled(h.current == nil || h.paused)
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
    } else if scrollingHistory && !layout.near {
      followingLatest = false
    } else if followingLatest && (resized || incoming || old?.active != true) {
      scroll.scrollTo("end", anchor: .bottom)
    }
    if incoming && !followingLatest { newMessagesBelow = true }
  }

  var body: some View {
    ScrollViewReader { scroll in
      GeometryReader { viewport in
        let latest = h.messages.last?.id ?? 0
        let active =
          phase == .active && h.tab == 1 && h.call == nil && h.sheet == nil && !h.find
          && h.locate == nil && h.historyEnd == nil && h.online
        // The parent already excludes the keyboard, tab bar and composer. The scroll
        // view itself extends under them, so compare both edges in the parent's space.
        let bottom = viewport.size.height
        ScrollView {
          VStack(spacing: 0) {
            rows
            Color.clear.frame(height: 12).id("end")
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
        .chatScrolling($scrollingHistory)
        .overlay(alignment: .bottomTrailing) {
          if !followingLatest || h.historyEnd != nil {
            let hasNew = newMessagesBelow || h.newDuringHistory
            Button {
              jumpToLatest(scroll)
            } label: {
              HStack(spacing: 6) {
                Image(systemName: "arrow.down").fontWeight(.medium)
                if hasNew { Text(localCopy("New messages")).font(.subheadline.weight(.medium)) }
              }
              .padding(.horizontal, hasNew ? 14 : 0).frame(minWidth: 44, minHeight: 44)
              .foregroundStyle(hasNew ? Color.coal : Color.lagoon)
              .background(hasNew ? Color.lagoon : Color.raised, in: Capsule())
              .shadow(color: .black.opacity(0.25), radius: 5, y: 1)
            }
            .accessibilityLabel(hasNew ? localCopy("New messages") : localCopy("Jump to latest"))
            .padding(.trailing, 16).padding(.bottom, 8)
            .transition(.opacity)
          }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: followingLatest)
        .task(id: h.locate) {
          guard let target = h.locate else { return }
          await locate(target, scroll: scroll)
        }
        .onChange(of: jumpAfterSend) { _, _ in jumpToLatest(scroll) }
      }
      .coordinateSpace(name: "chatViewport")
      .clipped()
      .overlay(alignment: .bottom) {
        LinearGradient(colors: [.clear, Color.coal], startPoint: .top, endPoint: .bottom)
          .frame(height: 12).allowsHitTesting(false)
      }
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
      if !Task.isCancelled { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.3)) { highlighted = nil } }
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
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.25)) {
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
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.26)) {
        scroll.scrollTo(target.id, anchor: .center)
      }
      highlighted = target.id
    } catch { h.report(error) }
  }

  private var rows: some View {
    LazyVStack(alignment: .leading, spacing: 18) {
      if h.earlier {
        Button(localCopy("Earlier messages")) { h.run { try await h.refreshChat(.older) } }
          .frame(maxWidth: .infinity, minHeight: 44)
      }
      if h.messages.isEmpty {
        ContentUnavailableView(
          localCopy("Start the conversation"), systemImage: "bubble.left.and.bubble.right")
      }
      ForEach(h.messages) { msg in
        PostRow(post: msg)
          .background {
            if highlighted == msg.id {
              RoundedRectangle(cornerRadius: 16).fill(Color.lagoon.opacity(0.13)).padding(-8)
            }
          }
          .overlay(alignment: .topTrailing) {
            if copiedPost == msg.id {
              Label(localCopy("Copied"), systemImage: "checkmark")
                .font(.caption.weight(.medium)).padding(.horizontal, 10).padding(.vertical, 6)
                .background(Color.raised, in: Capsule())
                .allowsHitTesting(false)
            }
          }
          .contentShape(Rectangle())
          .contextMenu { actions(msg) }
          .modifier(ReplySwipe(enabled: !h.paused) { reply(to: msg) })
          .id(msg.id)
      }
    }
    .frame(maxWidth: 720, alignment: .leading)
    .padding(.horizontal, 18).padding(.top, 14)
    .frame(maxWidth: .infinity)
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
        .animation(reduceMotion || distance != 0 ? nil : .snappy(duration: 0.22), value: distance)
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
  @ViewBuilder fileprivate func chatScrolling(_ scrollingHistory: Binding<Bool>) -> some View {
    if #available(iOS 18, *) {
      defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .alignment)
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
    if #available(iOS 26, *) {
      self.safeAreaBar(edge: .bottom, spacing: 0, content: bar)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
    } else {
      self.safeAreaInset(edge: .bottom, spacing: 0) {
        bar().background(.ultraThinMaterial)
      }
    }
  }
}

// MARK: - Message content

private struct PostRow: View {
  @EnvironmentObject private var h: Hub
  let post: Post

  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      Avatar(name: post.name, id: post.user)
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
          Text(post.name).font(.subheadline.weight(.semibold))
          Text(Date(timeIntervalSince1970: post.created / 1000), style: .time)
            .font(.caption).foregroundStyle(Color.quiet)
          if (post.edited ?? 0) > 0 {
            Text(localCopy("Edited")).font(.caption).foregroundStyle(Color.quiet)
          }
        }
        if let reply = post.reply, let author = post.replyName {
          Button {
            h.locate = .quote(reply)
          } label: {
            HStack(spacing: 8) {
              Image(systemName: "arrowshape.turn.up.left").imageScale(.small)
              Text(author).fontWeight(.semibold).lineLimit(1)
              Text(post.replyText?.isEmpty == false ? post.replyText ?? "" : localCopy("Attachment"))
                .foregroundStyle(Color.quiet).lineLimit(1)
            }
            .font(.subheadline)
            .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
            .contentShape(Rectangle())
          }
          .accessibilityLabel(localCopy("Show original message"))
          .accessibilityValue(author + " " + (post.replyText ?? ""))
        }
        if !post.text.isEmpty { Text(post.text).frame(maxWidth: .infinity, alignment: .leading) }
        if let file = h.group?.files.first(where: { $0.id == post.file }) {
          if file.image {
            Button {
              h.run { try await h.download(h.base + "/files/\(file.id)", name: file.name) }
            } label: {
              FileImage(file: file).frame(maxWidth: 420).frame(height: 164)
            }.accessibilityLabel(file.name)
          } else {
            FileRow(file: file)
          }
        }
        if let event = h.group?.events.first(where: { $0.id == post.event }) {
          EventRow(item: event).padding(12).background(
            Color.raised, in: RoundedRectangle(cornerRadius: 16))
        }
        if !post.reactions.isEmpty { reactions }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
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
            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
          }
          .disabled(h.paused)
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
    }.scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }
}
