package main

import (
	"slices"
	"time"

	"github.com/google/uuid"
)

// Rings are recipient-specific, short-lived offers to join an existing call.
// The directory mutex protects them along with the call, including concurrent
// answers from two devices. Nothing about a missed call goes into chat history.
const ringDuration = 35 * time.Second
const missedLimit = 12

type ringPair struct{ from, to, room int64 }

type callRing struct {
	ID      string `json:"id"`
	From    int64  `json:"from"`
	Name    string `json:"name"`
	Video   bool   `json:"video"`
	Expires int64  `json:"expires"`
	peer    string
}

type missedCall struct {
	ID    string `json:"id"`
	Space int64  `json:"space"`
	Room  int64  `json:"room"`
	Name  string `json:"name"`
	Label string `json:"label"`
	At    int64  `json:"at"`
	from  int64
}

func (d *callDirectory) prune(now time.Time, space, user int64) {
	for uid, times := range d.ringBursts {
		if len(times) == 0 || now.Sub(times[len(times)-1]) >= ringDuration {
			delete(d.ringBursts, uid)
		}
	}
	for pair, at := range d.lastRing {
		if now.Sub(at) >= ringDuration {
			delete(d.lastRing, pair)
		}
	}
	for uid, list := range d.recent {
		list = slices.DeleteFunc(list, func(m missedCall) bool {
			return m.At < now.Add(-24*time.Hour).UnixMilli() || (space == m.Space && (user == 0 || uid == user || m.from == user))
		})
		if len(list) == 0 {
			delete(d.recent, uid)
		} else {
			d.recent[uid] = list
		}
	}
}

func (s *server) startRing(v *conversation, p *phone, target int64, now time.Time) bool {
	if len(v.peers) >= callLimit || target == p.User {
		return false
	}
	for _, member := range v.peers {
		if member.User == target {
			return false
		}
	}
	if _, exists := v.rings[target]; exists {
		return false
	}
	d := &s.calls
	if d.lastRing == nil {
		d.lastRing = map[ringPair]time.Time{}
	}
	// A quick redial is distinct from a duplicate offer. Count attempts even
	// when the same pair calls again, so retries cannot evade the burst limit.
	pair := ringPair{p.User, target, v.room}
	if at, ok := d.lastRing[pair]; ok && now.Sub(at) < 4*time.Second {
		return false
	}
	if d.ringBursts == nil {
		d.ringBursts = map[int64][]time.Time{}
	}
	recent := d.ringBursts[p.User]
	for len(recent) > 0 && now.Sub(recent[0]) >= ringDuration {
		recent = recent[1:]
	}
	if len(recent) >= callLimit-1 {
		return false
	}
	d.ringBursts[p.User] = append(recent, now)
	d.lastRing[pair] = now
	if v.rings == nil {
		v.rings = map[int64]callRing{}
	}
	ring := callRing{ID: uuid.NewString(), From: p.User, Name: p.Name, Video: p.Camera, Expires: now.Add(ringDuration).UnixMilli(), peer: p.ID}
	v.rings[target] = ring
	p.inviteStatus = "ringing"
	v.notify()
	s.ringUpdate(v, target, ring, "ring")
	return true
}

func (s *server) ringUpdate(v *conversation, target int64, ring callRing, kind string) {
	event := update{Kind: "ring", Space: v.space, Room: v.room, Target: target, MetadataOnly: true}
	if kind == "end" {
		event.EndedInvite = ring.ID
		ring.Expires = millis() + ringDuration.Milliseconds()
	}
	s.broadcast(event)
	s.queueAlert(alert{Kind: kind, Space: v.space, Room: v.room, Target: target, Actor: ring.From, ID: ring.ID, Expires: ring.Expires, Video: ring.Video})
}

func (s *server) finishRing(v *conversation, target int64, missed bool) {
	ring, ok := v.rings[target]
	if !ok {
		return
	}
	delete(v.rings, target)
	// A second device joining the same outgoing direct call must also
	// see a decline or answer. Channel invitations are specific to one peer.
	for _, caller := range v.peers {
		if caller.ID != ring.peer && (caller.User != ring.From || caller.inviteStatus != "ringing" || !v.direct) {
			continue
		}
		caller.inviteStatus = "declined"
		if missed {
			caller.inviteStatus = "missed"
		}
		for _, peer := range v.peers {
			if peer.User == target {
				delete(s.calls.lastRing, ringPair{ring.From, target, v.room})
				caller.inviteStatus = ""
			}
		}
		for _, other := range v.rings {
			if other.peer == caller.ID {
				caller.inviteStatus = "ringing"
			}
		}
	}
	v.notify()
	if missed {
		d := &s.calls
		if d.recent == nil {
			d.recent = map[int64][]missedCall{}
		}
		item := missedCall{ID: ring.ID, Space: v.space, Room: v.room, Name: ring.Name, At: millis(), from: ring.From}
		history := append([]missedCall{item}, d.recent[target]...)
		d.recent[target] = history[:min(missedLimit, len(history))]
	}
	s.ringUpdate(v, target, ring, "end")
}

func (s *server) expireRings(v *conversation, now time.Time) {
	for uid, ring := range v.rings {
		if ring.Expires <= now.UnixMilli() || v.peers[ring.peer] == nil || len(v.peers) >= callLimit {
			s.finishRing(v, uid, true)
		}
	}
}

func (s *server) dismissMissed(c request, rid int64, id string) (obj, error) {
	d := &s.calls
	for i, m := range d.recent[c.uid] {
		if m.Space == c.sid && m.Room == rid && m.ID == id {
			d.recent[c.uid] = slices.Delete(d.recent[c.uid], i, i+1)
			s.broadcast(update{Kind: "ring", Space: c.sid, Room: rid, Target: c.uid, MetadataOnly: true})
			return obj{"ok": true}, nil
		}
	}
	return nil, missing()
}
