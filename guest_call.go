package main

import (
	"strings"
	"time"
	"unicode"
)

// One invitation belongs to one live conversation. A claimant gets no account,
// space membership or session cookie. Keep both bearer values out of the roster.
type guestLink struct {
	id, ticket, claim, name, peer string
	expires                       time.Time
	approval, admitted            bool
}

func (s *server) guestCall(c request) error {
	var in callInput
	if err := read(c.w, c.r, &in); err != nil {
		return err
	}
	if in.Room <= 0 || len(in.Ticket) != 43 || !valid(in.Claim, 80) || len(in.Claim) < 24 {
		return forbidden()
	}
	in.guest = true
	reply, err := s.exchange(c, in.Room, "", "", in)
	if err != nil {
		return err
	}
	return send(c.w, reply)
}

// Called inside the same critical section as join/poll. A revoked link cannot
// race a join or create a new conversation in a reused channel.
func (v *conversation) authorizeGuest(in callInput) (obj, error) {
	l := v.link
	if l == nil || l.ticket != string(digest(in.Ticket)) {
		return nil, fail(410, "Call ended.")
	}
	claim := string(digest(in.Claim))
	if l.claim != "" && l.claim != claim {
		return nil, forbidden()
	}
	if in.Action == "knock" {
		if l.claim == "" {
			if !valid(in.Name, 40) || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 {
				return nil, invalid("Choose a name.")
			}
			l.claim, l.name = claim, strings.TrimSpace(in.Name)
			l.admitted = !l.approval
			v.notify()
		}
		return obj{"admitted": l.admitted, "expires": l.expires.UnixMilli()}, nil
	}
	if !l.admitted || l.claim != claim {
		return nil, forbidden()
	}
	switch in.Action {
	case "join":
		if !valid(in.Device, 80) || in.Invite != "" || (l.peer != "" && v.peers[l.peer].device != in.Device) {
			return nil, forbidden()
		}
	case "signal", "media", "poll", "leave", "hand", "keepalive":
		if in.Peer == "" || in.Peer != l.peer {
			return nil, forbidden()
		}
	default:
		return nil, forbidden()
	}
	return nil, nil
}

func (v *conversation) hostState(p *phone) obj {
	if p.ID != v.organizer || p.User <= 0 {
		return nil
	}
	l := v.link
	if l == nil {
		return obj{}
	}
	return obj{"id": l.id, "expires": l.expires.UnixMilli(), "name": l.name, "waiting": l.name != "" && !l.admitted, "approval": l.approval}
}

func (s *server) manageLink(v *conversation, p *phone, in callInput, now time.Time) (obj, error) {
	if p.ID != v.organizer || p.User <= 0 {
		return nil, forbidden()
	}
	if in.Action == "link" {
		if s.relayOnly && !s.guestRelayAvailable() {
			return nil, invalid("Guest calls need temporary TURN credentials on this server.")
		}
		if in.Minutes != 15 && in.Minutes != 30 && in.Minutes != 60 {
			return nil, invalid("Choose a duration.")
		}
		if v.link != nil {
			return nil, fail(409, "Revoke the current link first.")
		}
		ticket := secret(32)
		v.link = &guestLink{id: secret(12), ticket: string(digest(ticket)), approval: in.Approval, expires: now.Add(time.Duration(in.Minutes) * time.Minute)}
		v.notify()
		return obj{"ticket": ticket, "room": v.room, "host": v.hostState(p)}, nil
	}
	if v.link == nil || v.link.id != in.To {
		return nil, fail(410, "Call ended.")
	}
	if in.Action == "admit" {
		if v.link.claim == "" {
			return nil, invalid("No guest waiting.")
		}
		v.link.admitted = true
		v.notify()
	} else {
		v.link.expires = now
		s.callChange(v, 0)
	}
	return obj{"ok": true}, nil
}

// End access on departure, loss of the host's lease or expiry. The remaining
// members keep their call, including when a guest was sharing their screen.
func (s *server) cleanGuest(v *conversation, now time.Time) bool {
	l := v.link
	if l == nil || (v.peers[v.organizer] != nil && now.Before(l.expires) && (l.peer == "" || v.peers[l.peer] != nil)) {
		return false
	}
	if l.peer != "" {
		s.activeRelay().revoke(l.peer)
		delete(v.peers, l.peer)
	}
	v.link = nil
	return true
}
