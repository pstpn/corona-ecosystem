package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// A room exchanges signaling messages in memory. An optional, separate TURN
// service forwards encrypted packets. Neither component retains recordings.
const callLimit = 6
const callTTL = 42 * time.Second

type mediaState struct {
	Mic    bool `json:"mic"`
	Camera bool `json:"camera"`
	Screen bool `json:"screen"`
}

type participant struct {
	ID         string `json:"id"`
	User       int64  `json:"user"`
	Name       string `json:"name"`
	SplitVideo bool   `json:"splitVideo"`
	mediaState
}

type callSignal struct {
	Seq  int64           `json:"seq"`
	From string          `json:"from"`
	Data json.RawMessage `json:"data"`
}

type phone struct {
	participant
	session, key, device string
	last                 time.Time
	seq                  int64
	inbox                []callSignal
}

type conversation struct {
	id                          string
	space, room, since, version int64
	peers                       map[string]*phone
	changed                     chan struct{}
}

type callDirectory struct {
	mu    sync.Mutex
	rooms map[int64]*conversation
}

type callInput struct {
	Action, Peer, Device, Key, To string
	Data                          json.RawMessage
	After, Version                int64
	SplitVideo                    bool `json:"splitVideo"`
	mediaState
}

type iceOption struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

func readICE(raw string) ([]iceOption, error) {
	servers := []iceOption{}
	if strings.TrimSpace(raw) == "" {
		return servers, nil
	}
	if err := json.Unmarshal([]byte(raw), &servers); err != nil || len(servers) > 10 {
		return nil, errors.New("CORONA_ICE_SERVERS must be a JSON list of up to ten ICE server entries")
	}
	for _, server := range servers {
		if len(server.URLs) == 0 {
			return nil, errors.New("each ICE server needs a urls array")
		}
		for _, url := range server.URLs {
			scheme, addr, found := strings.Cut(url, ":")
			if !found || addr == "" || strings.ContainsAny(addr, "\n\r\t @/") || (scheme != "stun" && scheme != "turn" && scheme != "turns") {
				return nil, errors.New("invalid STUN or TURN address")
			}
			if scheme != "stun" && (server.Username == "" || server.Credential == "") && os.Getenv("CORONA_TURN_SECRET") == "" {
				return nil, errors.New("a TURN entry requires credentials or CORONA_TURN_SECRET")
			}
		}
	}
	return servers, nil
}

func (option iceOption) hasTURN() bool {
	for _, address := range option.URLs {
		if strings.HasPrefix(address, "turn:") || strings.HasPrefix(address, "turns:") {
			return true
		}
	}
	return false
}

func (s *server) iceFor(uid int64) []iceOption {
	list := append([]iceOption{}, s.ice...)
	shared := os.Getenv("CORONA_TURN_SECRET")
	if shared == "" {
		return list
	}

	// Coturn's TURN REST authentication uses HMAC-SHA1 for expiring credentials.
	for index, option := range list {
		if !option.hasTURN() {
			continue
		}
		name := fmt.Sprintf("%d:%d", time.Now().Add(8*time.Hour).Unix(), uid)
		tag := hmac.New(sha1.New, []byte(shared))
		tag.Write([]byte(name))
		list[index].Username = name
		list[index].Credential = base64.StdEncoding.EncodeToString(tag.Sum(nil))
	}
	return list
}

func (v *conversation) notify() {
	close(v.changed)
	v.changed = make(chan struct{})
	v.version++
}

func (v *conversation) roster() []participant {
	result := make([]participant, 0, len(v.peers))
	for _, p := range v.peers {
		result = append(result, p.participant)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result
}

func (s *server) callChange(v *conversation, uid int64) {
	v.notify()
	if len(v.peers) == 0 {
		delete(s.calls.rooms, v.room)
	}
	s.broadcast(update{Kind: "call", Space: v.space, Room: v.room, Actor: uid})
}

// The caller must own calls.mu.
func (s *server) collectCalls(now time.Time, space, user int64, session string) {
	for _, v := range s.calls.rooms {
		changed := false
		for key, p := range v.peers {
			leaving := (space != 0 && space == v.space && (user == 0 || user == p.User)) || (session != "" && p.session == session)
			if leaving || now.Sub(p.last) > callTTL {
				s.activeRelay().revoke(key)
				delete(v.peers, key)
				changed = true
			}
		}
		if changed {
			s.callChange(v, 0)
		}
	}
}

func (s *server) dropCalls(space, user int64, session string) {
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	s.collectCalls(time.Now(), space, user, session)
}

func (s *server) reapCalls() {
	clock := time.NewTicker(5 * time.Second)
	defer clock.Stop()
	for {
		select {
		case <-s.shutdown:
			return
		case now := <-clock.C:
			s.calls.mu.Lock()
			s.collectCalls(now, 0, 0, "")
			s.calls.mu.Unlock()
		}
	}
}

func (s *server) liveCalls(c request) error {
	rooms, err := rows(s.db, `SELECT r.id,CASE WHEN d.space IS NULL THEN s.name || ' · #' || r.name ELSE 'Direct · ' || peer.name END label
 FROM rooms r JOIN spaces s ON s.id=r.space JOIN members m ON m.space=s.id
 LEFT JOIN direct d ON d.space=s.id LEFT JOIN users peer ON peer.id=CASE WHEN d.lo=m.user THEN d.hi ELSE d.lo END
 WHERE m.user=? AND (?=0 OR r.space=?)`, c.uid, c.sid, c.sid)
	if err != nil {
		return err
	}
	allowed := map[int64]string{}
	for _, row := range rooms {
		allowed[row["id"].(int64)] = row["label"].(string)
	}
	results := []obj{}
	s.calls.mu.Lock()
	s.collectCalls(time.Now(), 0, 0, "")
	for _, v := range s.calls.rooms {
		if title, exists := allowed[v.room]; exists {
			results = append(results, obj{"id": v.id, "room": v.room, "space": v.space, "label": title, "since": v.since, "peers": v.roster()})
		}
	}
	s.calls.mu.Unlock()
	sort.Slice(results, func(i, j int) bool { return results[i]["room"].(int64) < results[j]["room"].(int64) })
	return send(c.w, obj{"calls": results, "limit": callLimit})
}

func (s *server) call(c request) error {
	rid := id(c.r, "room")
	var in callInput
	if err := read(c.w, c.r, &in); err != nil {
		return err
	}
	var name string
	if in.Action == "join" {
		if !valid(in.Device, 80) {
			return invalid("Missing device ID.")
		}
		if err := belonging(s.db, c.sid, rid); err != nil {
			return err
		}
		if err := s.db.QueryRow("SELECT name FROM users WHERE id=?", c.uid).Scan(&name); err != nil {
			return err
		}
	}
	session := string(digest(s.token(c.r)))
	result, err := s.exchange(c, rid, session, name, in)
	if err != nil {
		return err
	}
	return send(c.w, result)
}

func (s *server) exchange(c request, rid int64, session, name string, in callInput) (obj, error) {
	d := &s.calls
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	if d.rooms == nil {
		d.rooms = make(map[int64]*conversation)
	}
	s.collectCalls(now, 0, 0, "")
	v := d.rooms[rid]
	if v != nil && v.space != c.sid {
		return nil, forbidden()
	}
	if in.Action == "join" {
		for _, room := range d.rooms {
			for _, p := range room.peers {
				if p.User == c.uid {
					if room == v && session == p.session && in.Device == p.device {
						p.last = now
						return s.joinData(v, p), nil
					}
					return nil, fail(409, "Leave the other call first. A disconnected device clears in under a minute.")
				}
			}
		}
		if v == nil {
			v = &conversation{id: secret(12), space: c.sid, room: rid, since: now.UnixMilli(), peers: map[string]*phone{}, changed: make(chan struct{})}
			d.rooms[rid] = v
		}
		if len(v.peers) >= callLimit {
			return nil, fail(409, "This call has six people already.")
		}
		p := &phone{
			participant: participant{ID: secret(12), User: c.uid, Name: name, SplitVideo: in.SplitVideo, mediaState: in.mediaState},
			key:         secret(24), device: in.Device, session: session, last: now,
		}
		v.peers[p.ID] = p
		s.callChange(v, c.uid)
		return s.joinData(v, p), nil
	}
	if v == nil {
		return nil, fail(410, "Call ended.")
	}
	p := v.peers[in.Peer]
	if p == nil || p.User != c.uid || p.key != in.Key || p.session != session {
		return nil, fail(410, "This device is no longer in the call.")
	}
	p.last = now
	switch in.Action {
	case "leave":
		s.activeRelay().revoke(p.ID)
		delete(v.peers, p.ID)
		s.callChange(v, p.User)
	case "media":
		if p.mediaState != in.mediaState {
			p.mediaState = in.mediaState
			s.callChange(v, p.User)
		}
	case "signal":
		target := v.peers[in.To]
		if target == nil || target == p {
			return nil, fail(404, "Peer left.")
		}
		if len(target.inbox) >= 160 {
			return nil, fail(429, "Other device is reconnecting.")
		}
		if len(in.Data) < 2 || len(in.Data) > 48*1024 || in.Data[0] != '{' {
			return nil, invalid("Invalid negotiation data.")
		}
		var envelope struct{ Description, Candidate, Restart json.RawMessage }
		if json.Unmarshal(in.Data, &envelope) != nil || (envelope.Description == nil && envelope.Candidate == nil && envelope.Restart == nil) {
			return nil, invalid("Missing negotiation data.")
		}
		target.seq++
		target.inbox = append(target.inbox, callSignal{Seq: target.seq, From: p.ID, Data: in.Data})
		close(v.changed)
		v.changed = make(chan struct{})
	case "poll":
		if in.After < 0 || in.After > p.seq {
			return nil, invalid("Invalid signaling cursor.")
		}
		for len(p.inbox) > 0 && p.inbox[0].Seq <= in.After {
			p.inbox[0] = callSignal{}
			p.inbox = p.inbox[1:]
		}
		if in.Version == v.version && len(p.inbox) == 0 {
			wake := v.changed
			d.mu.Unlock()
			select {
			case <-c.r.Context().Done():
			case <-s.shutdown:
			case <-time.After(12 * time.Second):
			case <-wake:
			}
			d.mu.Lock()
			if v.peers[p.ID] != p || d.rooms[rid] != v {
				return nil, fail(410, "Call ended.")
			}
			if c.r.Context().Err() != nil {
				return nil, c.r.Context().Err()
			}
		}
		return obj{"version": v.version, "peers": v.roster(), "signals": append([]callSignal{}, p.inbox...)}, nil
	default:
		return nil, invalid("Unknown call operation.")
	}
	return obj{"ok": true}, nil
}

// Availability reflects configuration. Actual call routes come from WebRTC.
func (s *server) hasRelay() bool {
	if s.activeRelay() != nil {
		return true
	}
	for _, entry := range s.ice {
		if entry.hasTURN() {
			return true
		}
	}
	return false
}

func (s *server) joinData(v *conversation, p *phone) obj {
	ice := s.iceFor(p.User)
	if relay := s.activeRelay(); relay != nil {
		ice = append(ice, relay.permit(v.id, p.ID))
	}
	return obj{"relayOnly": s.relayOnly, "peer": p.ID, "key": p.key, "id": v.id, "version": v.version, "since": v.since, "peers": v.roster(), "iceServers": ice}
}
