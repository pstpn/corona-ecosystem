import SwiftUI

// Keep drafts in this session only. A late response can update its own draft
// even if the user has switched rooms or started writing another message.
@MainActor @Observable final class MessageDraft {
  var text = ""
  var reply: Post?
  private(set) var sending = false
  private var retry: (text: String, reply: Int, key: String)?

  func send(in hub: Hub, didSend: @escaping () -> Void) {
    let original = text
    let body = original.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !sending, !body.isEmpty, hub.current != nil, !hub.paused else { return }
    let channel = hub.channel
    let client = hub.api
    let target = reply?.id ?? 0
    let key: String
    if let retry, retry.text == body, retry.reply == target {
      key = retry.key
    } else {
      key = UUID().uuidString
    }
    retry = (body, target, key)
    sending = true
    hub.run { [self] in
      defer { sending = false }
      try await client.send(channel + "/messages", ["text": body, "reply": target, "client": key])
      retry = nil
      if text == original { text = "" }
      if (reply?.id ?? 0) == target { reply = nil }
      if hub.channel == channel && hub.draft === self {
        didSend()
        if hub.historyEnd == nil { try await hub.refreshChat(.newer) }
      }
    }
  }
}

struct MessageComposer: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.uploadAction) private var upload
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
  @Bindable var draft: MessageDraft
  var focus: FocusState<Bool>.Binding
  let didSend: () -> Void
  @State private var progress = false

  private var compact: Bool { height == .compact && focus.wrappedValue }
  private var lines: Int {
    if compact { return 1 }
    if type.isAccessibilitySize { return draft.reply == nil ? 2 : 1 }
    return draft.reply == nil ? 5 : 3
  }

  var body: some View {
    let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let tooLong = text.unicodeScalars.count > 8000
    // Keep the text field alive across rotations. A landscape reply shares
    // the input row so the last message remains above the keyboard.
    let layout = compact ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
    let surface = RoundedRectangle(cornerRadius: CoronaStyle.radiusLarge, style: .continuous)
    VStack(spacing: CoronaStyle.compact) {
      if h.paused {
        Button {
          h.sheet = .members
        } label: {
          Label(localCopy("Conversation paused"), systemImage: "pause.circle")
            .font(.subheadline).foregroundStyle(Color.quiet)
            .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
        }
        .accessibilityHint(localCopy("Members and settings"))
      } else {
        if tooLong {
          Text(localCopy("Write a message up to 8,000 characters."))
            .font(.footnote).foregroundStyle(Color.bloom)
        }
        HStack(alignment: .bottom, spacing: CoronaStyle.compact) {
          if compact { hideKeyboard }
          Button(action: upload) {
            Image(systemName: "paperclip").font(.title3.weight(.medium))
              .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
              .background(Color.raised, in: Circle()).contentShape(Rectangle())
          }
          .buttonStyle(TouchFeedback()).foregroundStyle(Color.lagoon)
          .disabled(h.busy).accessibilityLabel(localCopy("Attach file"))
          layout {
            if let reply = draft.reply {
              replyPreview(reply)
                .frame(maxWidth: compact ? 184 : .infinity)
                .transition(.opacity)
            }
            HStack(alignment: .bottom, spacing: 0) {
              TextField(
                localCopy("Message"), text: $draft.text,
                prompt: Text(localCopy("Message")).foregroundStyle(Color.quiet), axis: .vertical
              )
              .accessibilityLabel(localCopy("Message"))
              .font(.body).foregroundStyle(Color.coronaPearl)
              .lineLimit(1...lines).focused(focus)
              .padding(.vertical, CoronaStyle.compact)
              .frame(minHeight: CoronaStyle.minimumTarget)
              if !text.isEmpty || draft.sending {
                sendButton(tooLong: tooLong)
              } else if focus.wrappedValue && !compact {
                hideKeyboard
              }
            }
            .padding(.leading, CoronaStyle.gap)
            .padding(.trailing, focus.wrappedValue || !text.isEmpty ? 0 : CoronaStyle.gap)
          }
          .background(Color.raised, in: surface)
          .overlay {
            surface.strokeBorder(focus.wrappedValue ? Color.lagoon.opacity(0.5) : Color.clear)
              .allowsHitTesting(false)
          }
          .animation(reduceMotion ? nil : .easeOut(duration: CoronaStyle.response), value: draft.reply?.id)
        }
        .disabled(h.current == nil)
      }
    }
    .frame(maxWidth: 720).padding(.horizontal, CoronaStyle.gap).padding(.vertical, compact ? 4 : CoronaStyle.compact)
    .frame(maxWidth: .infinity).background(Color.coal)
    .task(id: draft.sending) {
      progress = false
      guard draft.sending else { return }
      try? await Task.sleep(for: .milliseconds(210))
      if !Task.isCancelled && draft.sending { progress = true }
    }
  }

  private func sendButton(tooLong: Bool) -> some View {
    Button {
      draft.send(in: h, didSend: didSend)
    } label: {
      Group {
        if progress {
          ProgressView().tint(Color.coal)
        } else {
          Image(systemName: "arrow.up").font(.body.bold())
        }
      }
      .frame(minWidth: 34, minHeight: 34)
      .foregroundStyle(Color.coal)
      .background(tooLong ? Color.quiet : Color.lagoon, in: Circle())
      .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
      .contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
    .accessibilityLabel(localCopy("Send message")).disabled(draft.sending || tooLong)
  }

  private var hideKeyboard: some View {
    Button {
      focus.wrappedValue = false
    } label: {
      Image(systemName: "keyboard.chevron.compact.down").foregroundStyle(Color.quiet)
        .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
        .contentShape(Rectangle())
    }.accessibilityLabel(localCopy("Hide keyboard"))
  }

  private func replyPreview(_ reply: Post) -> some View {
    HStack(spacing: CoronaStyle.compact) {
      VStack(alignment: .leading, spacing: 2) {
        Label(reply.name, systemImage: "arrowshape.turn.up.left.fill")
          .accessibilityLabel(localCopy("Reply to") + " " + reply.name)
          .lineLimit(1).font(.subheadline.weight(.semibold))
          .foregroundStyle(Color.lagoon)
        if !type.isAccessibilitySize && !compact {
          Text(reply.text.isEmpty ? localCopy("Attachment") : reply.text)
            .font(.subheadline).lineLimit(1).foregroundStyle(Color.quiet)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      Button {
        draft.reply = nil
        focus.wrappedValue = true
      } label: {
        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
          .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
          .contentShape(Rectangle())
      }
      .accessibilityLabel(localCopy("Cancel reply"))
    }
    .padding(.leading, CoronaStyle.gap).padding(.top, compact ? 0 : 4)
  }
}
