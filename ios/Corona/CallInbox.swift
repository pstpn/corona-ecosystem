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
  var path: String { "/spaces/\(space)/rooms/\(room)/call" }
}

extension LiveRoom {
  var path: String { "/spaces/\(space)/rooms/\(room)/call" }
}

extension Hub {
  func selectCall(
    _ room: LiveRoom, mode: String = "audio", answering: Bool = false, systemAudio: SystemCallAudio? = nil
  ) {
    guard session != nil, !handleExistingCall(at: room.path) else { return }
    let invite = room.incoming?.id
    if answering && invite == nil { return }
    sheet = nil
    switching = false
    find = false
    call = CallDestination(
      id: room.room, name: room.label, endpoint: room.path, transport: api, mode: mode, invite: invite,
      systemAudio: systemAudio)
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
      try await self.api.send(missed.path, ["action": "dismiss", "invite": missed.id])
      await self.getCalls()
    }
  }
  func callBack(_ item: MissedCall) {
    if handleExistingCall(at: item.path) { return }
    run {
      guard self.call == nil else { return }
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
  @Environment(\.accessibilityReduceMotion) private var reduced
  var body: some View {
    ZStack {
      if let live = hub.incoming, let offer = live.incoming, hub.call == nil {
        IncomingCall(live: live, offer: offer)
          .padding(.top, 8)
          .transition(reduced ? .opacity : .move(edge: .top).combined(with: .opacity))
      }
    }.animation(reduced ? nil : .snappy(duration: 0.24), value: hub.incoming?.incoming?.id)
  }
}

private struct IncomingCall: View {
  @EnvironmentObject private var hub: Hub
  let live: LiveRoom
  let offer: CallOffer
  var body: some View {
    HStack(spacing: 12) {
      Avatar(name: offer.name, id: offer.from, size: 44)
      VStack(alignment: .leading, spacing: 2) {
        Text(offer.name).font(.headline).lineLimit(1)
        Text(live.label).font(.subheadline).foregroundStyle(Color.quiet).lineLimit(1)
      }.frame(maxWidth: .infinity, alignment: .leading)
      Button {
        hub.decline(live)
      } label: {
        Image(systemName: "phone.down.fill").frame(width: 48, height: 48)
          .foregroundStyle(.white).background(Color(red: 0.80, green: 0.21, blue: 0.30), in: Circle())
      }.accessibilityLabel(localCopy("Decline"))
      Button {
        hub.selectCall(live, mode: "audio", answering: true)
      } label: {
        Image(systemName: "phone.fill").frame(width: 48, height: 48)
          .foregroundStyle(Color.coal).background(Color.fern, in: Circle())
      }.accessibilityLabel(localCopy("Answer"))
    }
    .buttonStyle(TouchFeedback())
    .padding(14).frame(maxWidth: 460)
    .background(Color(red: 0.10, green: 0.12, blue: 0.16), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
    .shadow(color: .black.opacity(0.32), radius: 16, y: 7)
    .padding(.horizontal, 10).accessibilityElement(children: .contain)
  }
}

struct RecentCalls: View {
  @EnvironmentObject private var h: Hub
  var body: some View {
    if !h.missed.isEmpty {
      Divider()
      Text(localCopy("Missed calls")).font(.title2.weight(.semibold))
      ForEach(h.missed) { item in
        let entry = h.callEntry(at: item.path)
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
          }.buttonStyle(.plain).disabled(entry == .unavailable)
            .accessibilityHint(localCopy(entry == .restore ? "Return to call" : "Call back"))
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
