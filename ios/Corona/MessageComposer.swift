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

extension View {
  @ViewBuilder fileprivate func composerSurface<S: Shape>(_ shape: S, opaque: Bool) -> some View {
    if opaque {
      background(Color.raised, in: shape)
    } else if #available(iOS 26, *) {
      glassEffect(.regular, in: shape)
    } else {
      background(.regularMaterial, in: shape)
    }
  }
}

struct MessageComposer: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.uploadAction) private var upload
  @Environment(\.accessibilityReduceTransparency) private var opaque
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
  @Bindable var draft: MessageDraft
  var focus: FocusState<Bool>.Binding
  let didSend: () -> Void
  @State private var progress = false

  var body: some View {
    let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
    let tooLong = text.unicodeScalars.count > 8000
    let compact = height == .compact && focus.wrappedValue
    let layout = compact ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
    VStack(spacing: 6) {
      if h.paused {
        Text(localCopy("Conversation paused")).font(.subheadline).foregroundStyle(Color.quiet)
          .frame(maxWidth: .infinity, minHeight: 44)
      } else {
        if tooLong {
          Text(localCopy("Write a message up to 8,000 characters."))
            .font(.footnote).foregroundStyle(Color.bloom)
        }
        HStack(alignment: .bottom, spacing: 9) {
          if compact {
            hideKeyboard.composerSurface(Circle(), opaque: opaque)
          }
          Button(action: upload) {
            Image(systemName: "plus").font(.title3.weight(.medium))
              .frame(width: 46, height: 46).contentShape(Circle())
          }
          .composerSurface(Circle(), opaque: opaque)
          .disabled(h.busy)
          .accessibilityLabel(localCopy("Attach file"))
          layout {
            if let reply = draft.reply {
              replyPreview(reply)
                .frame(maxWidth: compact ? 210 : .infinity)
                .transition(.opacity)
            }
            HStack(alignment: .bottom, spacing: 2) {
              TextField(localCopy("Message"), text: $draft.text, axis: .vertical)
                .accessibilityLabel(localCopy("Message"))
                .lineLimit(1...(compact ? 1 : type.isAccessibilitySize ? 2 : 5))
                .focused(focus)
                .padding(.vertical, 11)
                .frame(minHeight: 46)
              if !text.isEmpty || draft.sending {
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
                  .frame(width: 34, height: 34)
                  .foregroundStyle(Color.coal)
                  .background(tooLong ? Color.quiet : Color.lagoon, in: Circle())
                  .frame(width: 46, height: 46).contentShape(Circle())
                }
                .accessibilityLabel(localCopy("Send message")).disabled(draft.sending || tooLong)
              } else if focus.wrappedValue && !compact {
                hideKeyboard
              }
            }
            .padding(.leading, 16)
            .padding(.trailing, focus.wrappedValue || !text.isEmpty ? 0 : 16)
          }
          .composerSurface(RoundedRectangle(cornerRadius: 23, style: .continuous), opaque: opaque)
          .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: draft.reply?.id)
        }
        .disabled(h.current == nil)
      }
    }
    .frame(maxWidth: 720).padding(.horizontal, 14).padding(.vertical, compact ? 4 : 8)
    .frame(maxWidth: .infinity)
    .task(id: draft.sending) {
      progress = false
      guard draft.sending else { return }
      try? await Task.sleep(for: .milliseconds(210))
      if !Task.isCancelled && draft.sending { progress = true }
    }
  }

  private var hideKeyboard: some View {
    Button {
      focus.wrappedValue = false
    } label: {
      Image(systemName: "keyboard.chevron.compact.down")
        .foregroundStyle(Color.quiet).frame(width: 46, height: 46).contentShape(Circle())
    }.accessibilityLabel(localCopy("Hide keyboard"))
  }

  private func replyPreview(_ reply: Post) -> some View {
    HStack(spacing: 8) {
      RoundedRectangle(cornerRadius: 2).fill(Color.lagoon).frame(width: 3, height: 33)
      VStack(alignment: .leading, spacing: 2) {
        Label(reply.name, systemImage: "arrowshape.turn.up.left.fill")
          .accessibilityLabel(localCopy("Reply to") + " " + reply.name)
          .lineLimit(1).font(.subheadline.weight(.medium))
          .foregroundStyle(Color.lagoon)
        Text(reply.text.isEmpty ? localCopy("Attachment") : reply.text)
          .font(.subheadline).lineLimit(1).foregroundStyle(Color.quiet)
      }
      .accessibilityElement(children: .combine)
      Spacer(minLength: 0)
      Button {
        draft.reply = nil
        focus.wrappedValue = true
      } label: {
        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
          .frame(width: 46, height: 44)
      }
      .accessibilityLabel(localCopy("Cancel reply"))
    }
    .padding(.leading, 15).padding(.top, height == .compact ? 0 : 6)
  }
}
