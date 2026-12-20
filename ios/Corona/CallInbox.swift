import SwiftUI

struct CallOffer: Decodable, Identifiable {
  let id: String
  let from: Int
  let name: String
  let video: Bool
  let expires: Double
}

struct MissedCall: Decodable, Identifiable {
  let id, name, label: String
  let room, space: Int
  let at: Double
}

extension LiveRoom {
  var path: String { "/spaces/\(space)/rooms/\(room)/call" }
}

extension Hub {
  func selectCall(_ room: LiveRoom, mode: String = "", answering: Bool = false) {
    guard call == nil, session != nil else { return }
    let invite = answering ? room.incoming?.id : nil
    if answering && invite == nil { return }
    sheet = nil
    switching = false
    find = false
    call = CallDestination(
      id: room.room, name: room.label, endpoint: room.path, transport: api, mode: mode, invite: invite)
    incoming = nil
    alerts?.silence()
  }
  func decline(_ live: LiveRoom) {
    guard let id = live.incoming?.id else { return }
    incoming = nil
    alerts?.silence()
    let client = api
    run {
      do { try await client.send(live.path, ["action": "decline", "invite": id]) } catch let error as AppIssue
        where error.status == 410
      {}
      await self.getCalls()
    }
  }
  func clearMissed(_ missed: MissedCall) {
    run {
      try await self.api.send(
        "/spaces/\(missed.space)/rooms/\(missed.room)/call", ["action": "dismiss", "invite": missed.id])
      await self.getCalls()
    }
  }
  func callBack(_ item: MissedCall) {
    run {
      try await self.reload(item.space)
      guard self.group?.space.id == item.space, let room = self.group?.rooms.first(where: { $0.id == item.room }) else {
        return
      }
      self.openCall(room)
    }
  }
}

struct CallBanner: View {
  @EnvironmentObject private var hub: Hub
  var body: some View {
    if let live = hub.incoming, let offer = live.incoming, hub.call == nil {
      IncomingCall(live: live, offer: offer)
        .padding(.top, 8)
        .transition(.move(edge: .top).combined(with: .opacity))
    }
  }
}

private struct IncomingCall: View {
  @EnvironmentObject private var hub: Hub
  let live: LiveRoom
  let offer: CallOffer
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 12) {
        Avatar(name: offer.name, id: offer.from, size: 44)
        VStack(alignment: .leading, spacing: 2) {
          Text(offer.name).font(.headline).lineLimit(1)
          Text(live.label).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }
        Spacer()
      }
      HStack(spacing: 10) {
        Button(role: .destructive) {
          hub.decline(live)
        } label: {
          Label(localCopy("Decline"), systemImage: "phone.down.fill").frame(maxWidth: .infinity, minHeight: 38)
        }.buttonStyle(.bordered)
        Button {
          hub.selectCall(live, mode: "audio", answering: true)
        } label: {
          Label(localCopy("Answer"), systemImage: "phone.fill").frame(maxWidth: .infinity, minHeight: 38)
        }.buttonStyle(.borderedProminent).tint(Color.fern).foregroundStyle(Color.coal)
        if offer.video {
          Button {
            hub.selectCall(live, mode: "video", answering: true)
          } label: {
            Image(systemName: "video.fill").frame(minWidth: 34, minHeight: 36)
          }.buttonStyle(.bordered).accessibilityLabel(localCopy("Answer with video"))
        }
      }.font(.callout.weight(.medium)).lineLimit(1).minimumScaleFactor(0.82)
    }
    .padding(16).frame(maxWidth: 440)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .padding(.horizontal, 12)
    .accessibilityElement(children: .contain)
  }
}

struct RecentCalls: View {
  @EnvironmentObject private var h: Hub
  var body: some View {
    if !h.missed.isEmpty {
      Divider()
      Text(localCopy("Missed calls")).font(.title2.weight(.semibold))
      ForEach(h.missed) { item in
        HStack {
          Button {
            h.callBack(item)
          } label: {
            HStack(spacing: 12) {
              Image(systemName: "phone.arrow.down.left").foregroundStyle(Color.bloom)
              VStack(alignment: .leading) {
                Text(item.name).font(.headline)
                Text(item.label).lineLimit(1).foregroundStyle(Color.quiet).font(.caption)
              }
              Spacer()
              Text(Date(timeIntervalSince1970: item.at / 1000), style: .time).font(.caption).foregroundStyle(.secondary)
            }.frame(minHeight: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityHint(localCopy("Call back"))
          Button {
            h.clearMissed(item)
          } label: {
            Image(systemName: "xmark").frame(width: 44, height: 44)
          }.accessibilityLabel(localCopy("Dismiss call"))
        }
      }
    }
  }
}
