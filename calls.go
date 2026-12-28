package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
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
	ID           string `json:"id"`
	User         int64  `json:"user"`
	Platform     string `json:"platform,omitempty"`
	Name         string `json:"name"`
	SplitVideo   bool   `json:"splitVideo"`
	ScreenDetail bool   `json:"screenDetail"`
	CameraDetail bool   `json:"cameraDetail"`
	Raised       bool   `json:"raised"`
	SwitchRoute  bool   `json:"switchRoute"`
	PreferRelay  bool   `json:"preferRelay"`
	mediaState
}

type callSignal struct {
	Seq  int64           `json:"seq"`
	From string          `json:"from"`
	Data json.RawMessage `json:"data"`
}

type phone struct {
	participant
	inviteStatus         string
	session, key, device string
	videoTicket          string
	last                 time.Time
	refreshICE           time.Time
	iceRevision          int64
	mediaRevision        uint64
	seq                  int64
	inbox                []callSignal
}

type conversation struct {
	id                          string
	space, room, since, version int64
	peers                       map[string]*phone
	changed                     chan struct{}
	rings                       map[int64]callRing
	direct, answeredDirect      bool
	organizer                   string
	link                        *guestLink
	choice                      *callChoice
	choiceRemoved               string
	choiceCleared               int64
	watch                       *callWatch
	watchCleared                int64
}

type callDirectory struct {
	mu         sync.Mutex
	rooms      map[int64]*conversation
	recent     map[int64][]missedCall
	lastRing   map[ringPair]time.Time
	ringBursts map[int64][]time.Time
	images     choiceImages
	playback   playbackPool
}

type callInput struct {
	Action, Peer, Device, Key, To string
	Data                          json.RawMessage
	After, Version                int64
	ICERevision                   int64  `json:"iceRevision"`
	MediaRevision                 uint64 `json:"mediaRevision"`
	SplitVideo                    bool   `json:"splitVideo"`
	ScreenDetail                  bool   `json:"screenDetail"`
	CameraDetail                  bool   `json:"cameraDetail"`
	Invite                        string `json:"invite"`
	User                          int64  `json:"user"`
	Raised                        bool   `json:"raised"`
	SwitchRoute                   bool   `json:"switchRoute"`
	PreferRelay                   bool   `json:"preferRelay"`
	directTarget                  int64
	guest                         bool
	Room                          int64
	Name, Ticket, Claim, Platform string
	Approval                      bool
	Minutes                       int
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
	s.cleanGuest(v, time.Now())
	// A direct conversation ends when the last device belonging to either
	// person leaves. Channels and calls with an admitted guest stay independent.
	if v.answeredDirect && (v.link == nil || v.link.peer == "") {
		var remaining int64
		alone := true
		for _, peer := range v.peers {
			if remaining != 0 && remaining != peer.User {
				alone = false
				break
			}
			remaining = peer.User
		}
		if alone {
			for key := range v.peers {
				s.activeRelay().revoke(key)
				delete(v.peers, key)
			}
			v.link = nil
		}
	}
	v.pruneChoice()
	if w := v.watch; w != nil && v.peers[w.owner.ID] != w.owner {
		v.clearWatch()
	}
	s.expireRings(v, time.Now())
	v.notify()
	if len(v.peers) == 0 {
		delete(s.calls.rooms, v.room)
	}
	s.broadcast(update{Kind: "call", Space: v.space, Room: v.room, Actor: uid})
}

// The caller must own calls.mu.
func (s *server) collectCalls(now time.Time, space, user int64, session string) {
	s.calls.prune(now, space, user)
	for _, v := range s.calls.rooms {
		s.collectRoom(v, now, space, user, session)
	}
}

// A signal only touches one room. Full sweeps run on the server timer and
// membership changes, so an unrelated call never adds work to each ICE packet.
// The caller holds calls.mu.
func (s *server) collectRoom(v *conversation, now time.Time, space, user int64, session string) {
	if v.space == space {
		for uid, ring := range v.rings {
			if user == 0 || uid == user || ring.From == user {
				s.finishRing(v, uid, false)
			}
		}
	}
	changed := false
	for key, p := range v.peers {
		leaving := (space != 0 && space == v.space && (user == 0 || user == p.User)) || (session != "" && p.session == session)
		if leaving || now.Sub(p.last) > callTTL {
			s.activeRelay().revoke(key)
			delete(v.peers, key)
			changed = true
		}
	}
	if s.cleanGuest(v, now) || changed {
		s.callChange(v, 0)
	}
	s.expireRings(v, now)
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
			s.calls.mu.Lock()
			for _, room := range s.calls.rooms {
				if room.watch != nil && room.watch.stream != nil {
					room.clearWatch()
				}
			}
			s.calls.mu.Unlock()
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
 WHERE m.user=? AND (?=0 OR r.space=?) AND coalesce(d.loPaused OR d.hiPaused,0)=0`, c.uid, c.sid, c.sid)
	if err != nil {
		return err
	}
	allowed := map[int64]string{}
	for _, row := range rooms {
		allowed[row["id"].(int64)] = row["label"].(string)
	}
	results := []obj{}
	missed := []missedCall{}
	s.calls.mu.Lock()
	s.collectCalls(time.Now(), 0, 0, "")
	for _, v := range s.calls.rooms {
		if title, exists := allowed[v.room]; exists {
			item := obj{"id": v.id, "room": v.room, "space": v.space, "label": title, "since": v.since, "peers": v.roster()}
			if ring, ok := v.rings[c.uid]; ok {
				item["incoming"] = ring
			}
			results = append(results, item)
		}
	}
	for _, item := range s.calls.recent[c.uid] {
		if label, ok := allowed[item.Room]; ok {
			item.Label = label
			missed = append(missed, item)
		}
	}
	s.calls.mu.Unlock()
	sort.Slice(results, func(i, j int) bool { return results[i]["room"].(int64) < results[j]["room"].(int64) })
	return send(c.w, obj{"calls": results, "limit": callLimit, "ringEnabled": true, "missed": missed, "now": millis()})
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
		if c.pair {
			err := s.db.QueryRow("SELECT user FROM members WHERE space=? AND user<>?", c.sid, c.uid).Scan(&in.directTarget)
			if err != nil {
				return err
			}
		}
	}
	if in.Action == "ring" {
		if in.User <= 0 || in.User == c.uid {
			return invalid("Choose another member.")
		}
		var member int
		if err := s.db.QueryRow("SELECT 1 FROM members WHERE space=? AND user=?", c.sid, in.User).Scan(&member); err != nil {
			return err
		}
	}
	session := string(digest(s.token(c.r)))
	result, err := s.exchange(c, rid, session, name, in)
	if err != nil {
		return err
	}
	// A waiting poll can outlive a session or a membership change.
	if (in.Action == "poll" || in.Action == "join") && (result["choice"] != nil || result["choiceRemoved"] != nil || result["watch"] != nil) {
		if err := callAccess(s.db, c.sid, rid, c.uid, session); err != nil {
			return err
		}
	}
	if in.Action == "contacts" {
		people, err := rows(s.db, memberList, c.sid)
		if err != nil {
			return err
		}
		result = obj{"members": people}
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
	if current := d.rooms[rid]; current != nil {
		s.collectRoom(current, now, 0, 0, "")
	}
	v := d.rooms[rid]
	if in.guest {
		if v == nil {
			return nil, fail(410, "Call ended.")
		}
		reply, err := v.authorizeGuest(in)
		if err != nil || reply != nil {
			return reply, err
		}
		c.sid, c.uid = v.space, -1
		session, name = v.link.claim, v.link.name
	}
	if v != nil && v.space != c.sid {
		return nil, forbidden()
	}
	if in.Action == "dismiss" {
		return s.dismissMissed(c, rid, in.Invite)
	}
	if in.Action == "decline" {
		if v == nil || in.Invite == "" || v.rings[c.uid].ID != in.Invite {
			return nil, fail(410, "Call ended.")
		}
		s.finishRing(v, c.uid, false)
		return obj{"ok": true}, nil
	}
	if in.Action == "join" {
		fresh := v == nil
		if v == nil {
			if in.Invite != "" {
				return nil, fail(410, "Call ended.")
			}
			v = &conversation{id: secret(12), space: c.sid, room: rid, since: now.UnixMilli(), peers: map[string]*phone{}, changed: make(chan struct{})}
			d.rooms[rid] = v
		}
		// A retry belongs to one connection in this channel, not the whole account.
		// Check before capacity so a lost response can be recovered in a full room.
		for _, p := range v.peers {
			if p.User == c.uid && p.session == session && p.device == in.Device {
				p.last = now
				return s.joinData(v, p), nil
			}
		}
		if in.Invite != "" && v.rings[c.uid].ID != in.Invite {
			return nil, fail(410, "Call ended.")
		}
		if len(v.peers) >= callLimit {
			return nil, fail(409, "This call already has six connected devices.")
		}
		p := &phone{
			participant: participant{
				ID: secret(12), User: c.uid, Name: name, mediaState: in.mediaState,
				SplitVideo: in.SplitVideo, SwitchRoute: in.SwitchRoute,
				ScreenDetail: in.ScreenDetail, CameraDetail: in.CameraDetail,
			},
			key: secret(24), device: in.Device, session: session, last: now,
		}
		switch in.Platform {
		case "Mac", "Windows", "Linux", "Android", "iPhone", "iPad", "Browser":
			p.Platform = in.Platform
		}
		if in.guest && !s.guestRelayAvailable() {
			// Never route a guest to a server whose static credentials they cannot use.
			if s.relayOnly {
				return nil, forbidden()
			}
			p.SwitchRoute = false
		}
		v.peers[p.ID] = p
		if fresh {
			v.organizer = p.ID
		}
		if in.guest {
			v.link.peer = p.ID
		}
		s.finishRing(v, c.uid, false)
		if in.directTarget != 0 {
			v.direct = true
			present := false
			for _, other := range v.peers {
				if other.User == in.directTarget {
					v.answeredDirect = true
					present = true
				}
			}
			if !present {
				if _, ringing := v.rings[in.directTarget]; ringing {
					p.inviteStatus = "ringing"
				} else if !s.startRing(v, p, in.directTarget, now) {
					p.inviteStatus = "cooldown"
				}
			}
		}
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
	case "choice", "watch":
		if p.User <= 0 {
			return nil, forbidden()
		}
		// File and database work must never block signaling. Revalidate this
		// exact device and conversation before returning or applying changes.
		version := v.version
		// An unversioned watch start is only safe before the first stop.
		if in.Action == "watch" || in.Version > 0 {
			version = min(version, in.Version)
		}
		d.mu.Unlock()
		defer d.mu.Lock()
		if in.Action == "watch" {
			return s.watchVideo(c.r.Context(), v, p, version, in.Data)
		}
		return s.choose(c.r.Context(), v, p, version, in.Data)
	case "link", "admit", "revoke":
		return s.manageLink(v, p, in, now)
	case "transfer":
		old := v.peers[in.To]
		if old == nil || old.User != p.User || old == p || !p.Mic || in.Version != v.version {
			return nil, fail(409, "Cannot move this call.")
		}
		for target, ring := range v.rings {
			if ring.peer == old.ID {
				ring.peer = p.ID
				v.rings[target] = ring
				p.inviteStatus = "ringing"
			}
		}
		if v.organizer == old.ID {
			v.organizer = p.ID
		}
		if w := v.watch; w != nil && w.owner == old {
			if w.stream != nil {
				// The file grant belongs to the old device alone.
				v.clearWatch()
			} else {
				w.transfer(p, now)
			}
		}
		s.activeRelay().revoke(old.ID)
		delete(v.peers, old.ID)
		s.callChange(v, p.User)
	case "keepalive":
		// Native clients can renew the lease while a WebView timer is suspended.
		// Never acknowledge or consume WebRTC signals on this path.
		return obj{"ok": true}, nil
	case "route":
		if !p.SwitchRoute || s.relayOnly || !s.hasRelay() {
			return nil, invalid("Route switching is unavailable.")
		}
		if p.PreferRelay != in.PreferRelay {
			p.PreferRelay = in.PreferRelay
			v.notify()
		}
	case "contacts":
		// Fetch the invite list after releasing the signaling mutex.
		return obj{}, nil
	case "hand":
		if p.Raised != in.Raised {
			p.Raised = in.Raised
			v.notify()
		}
	case "ring":
		if !s.startRing(v, p, in.User, now) {
			return nil, fail(409, "Already in the call or recently invited.")
		}
	case "leave":
		s.activeRelay().revoke(p.ID)
		delete(v.peers, p.ID)
		s.callChange(v, p.User)
	case "media":
		// Revision zero is for clients that serialize writes. Once a client
		// sends revisions, neither retries nor a late start can undo a stop.
		if p.mediaRevision != 0 && in.MediaRevision <= p.mediaRevision {
			return obj{"ok": true}, nil
		}
		p.mediaRevision = in.MediaRevision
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
		var envelope struct {
			Description, Candidate, Restart json.RawMessage
			ScreenDetail, CameraDetail      string
		}
		if json.Unmarshal(in.Data, &envelope) != nil {
			return nil, invalid("Invalid negotiation data.")
		}
		// Detail changes are link-local. A thumbnail request may not change
		// the view of another participant or implicitly enable a camera.
		if envelope.ScreenDetail != "" || envelope.CameraDetail != "" {
			screen := envelope.ScreenDetail != ""
			capable, detail := p.CameraDetail && target.CameraDetail, envelope.CameraDetail
			if screen {
				capable, detail = p.ScreenDetail && target.ScreenDetail, envelope.ScreenDetail
			}
			covered := detail == "covered" && p.User > 0 && target.User > 0
			if !capable || (screen && envelope.CameraDetail != "") || (detail != "grid" && detail != "full" && !covered) {
				return nil, invalid("Invalid detail request.")
			}
			// A browser may finish folding its stage as the movie closes.
			// Do not forward the obsolete hint into a later call activity.
			if covered && v.watch == nil {
				return obj{"ok": true}, nil
			}
		} else if envelope.Description == nil && envelope.Candidate == nil && envelope.Restart == nil {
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
		s.collectRoom(v, time.Now(), 0, 0, "")
		if v.peers[p.ID] != p {
			return nil, fail(410, "Call ended.")
		}
		result := obj{"host": v.hostState(p), "version": v.version, "peers": v.roster(), "outgoing": p.inviteStatus, "signals": append([]callSignal{}, p.inbox...)}
		v.addChoice(result, p.User)
		v.addWatch(result, p)
		// Only authenticated peers with a previous version request rotation.
		// A dropped response is repeated until the peer echoes the new version.
		if in.ICERevision > 0 && p.iceRevision != 0 {
			if !time.Now().Before(p.refreshICE) {
				p.iceRevision++
				p.refreshICE = time.Now().Add(6 * time.Hour)
			}
			if in.ICERevision != p.iceRevision {
				result["iceServers"] = s.callICE(v, p)
				result["iceRevision"] = p.iceRevision
			}
		}
		return result, nil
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

func (s *server) guestRelayAvailable() bool {
	if s.activeRelay() != nil {
		return true
	}
	return os.Getenv("CORONA_TURN_SECRET") != "" && s.hasRelay()
}

func (s *server) callICE(v *conversation, p *phone) []iceOption {
	ice := s.iceFor(p.User)
	if p.User < 0 && os.Getenv("CORONA_TURN_SECRET") == "" {
		// Never expose the server's long-lived TURN login to a guest.
		safe := ice[:0]
		for _, opt := range ice {
			if !opt.hasTURN() && opt.Credential == "" {
				safe = append(safe, opt)
			}
		}
		ice = safe
	}
	if relay := s.activeRelay(); relay != nil {
		ice = append(ice, relay.permit(v.id, p.ID))
	}
	return ice
}

func (s *server) joinData(v *conversation, p *phone) obj {
	ice := s.callICE(v, p)
	if p.iceRevision == 0 && os.Getenv("CORONA_TURN_SECRET") != "" {
		for _, entry := range s.ice {
			if entry.hasTURN() {
				p.iceRevision = 1
				p.refreshICE = time.Now().Add(6 * time.Hour)
				break
			}
		}
	}
	result := obj{
		"host": v.hostState(p), "iceRevision": p.iceRevision, "mediaRevision": p.mediaRevision,
		"keepalive": true, "ringEnabled": p.User > 0, "outgoing": p.inviteStatus,
		"relayOnly": s.relayOnly, "peer": p.ID, "key": p.key, "id": v.id,
		"version": v.version, "since": v.since, "peers": v.roster(), "iceServers": ice,
	}
	v.addChoice(result, p.User)
	v.addWatch(result, p)
	if s.videoRelay != nil && p.User > 0 {
		if p.videoTicket == "" {
			p.videoTicket = secret(32)
		}
		result["videoRelay"] = obj{"port": s.videoRelay.port, "user": fmt.Sprintf("%d.%s", v.room, p.ID), "ticket": p.videoTicket}
	}
	return result
}

// deleteFile holds storageMu for writing until invalidation is complete.
func (s *server) removeCallFile(space, file int64) {
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	for _, v := range s.calls.rooms {
		if v.space != space {
			continue
		}
		if v.watch != nil && v.watch.file == file {
			v.clearWatch()
			v.notify()
		}
		if q := v.choice; q != nil && (q.options[0].File == file || q.options[1].File == file) {
			v.choiceRemoved = q.id
			v.clearChoice()
			v.notify()
		}
	}
}

func callAccess(db reader, space, room, uid int64, session string) error {
	var ok int
	err := db.QueryRow(`SELECT 1 FROM sessions s JOIN members m ON m.user=s.user
      JOIN rooms r ON r.space=m.space LEFT JOIN direct d ON d.space=m.space
      WHERE s.token=? AND s.expires>? AND s.user=? AND m.space=? AND r.id=?
      AND coalesce(d.loPaused OR d.hiPaused,0)=0`, []byte(session), millis(), uid, space, room).Scan(&ok)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden()
	}
	return err
}

// Called with calls.mu held. Never switch to a new call or another connection
// belonging to the same account while a request is in flight.
func (s *server) activeCallPeer(v *conversation, p *phone) error {
	if s.calls.rooms[v.room] != v {
		return fail(410, "Call ended.")
	}
	s.collectRoom(v, time.Now(), 0, 0, "")
	if v.peers[p.ID] != p {
		return fail(410, "This device is no longer in the call.")
	}
	return nil
}

const callFilePage = 24

type callFileType struct {
	first, second string
	limit         int64
	header        func(io.Reader, string) bool
}

func (s *server) callFiles(ctx context.Context, space int64, filter string, before int64, kind callFileType) (obj, error) {
	filter = strings.ToLower(strings.TrimSpace(filter))
	if before < 0 || utf8.RuneCountInString(filter) > 200 {
		return nil, invalid("Check the fields and try again.")
	}
	if before == 0 {
		before = 1<<63 - 1
	}
	// Stream candidate metadata for Unicode substring matching without
	// materializing the whole Drive or decoding every picture in the list.
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	rows, err := s.db.QueryContext(ctx, `SELECT id,name,mime,size,object FROM files WHERE space=? AND id<?
      AND mime IN (?,?) AND size BETWEEN 1 AND ? ORDER BY id DESC`, space, before, kind.first, kind.second, kind.limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	files := make([]obj, 0, callFilePage)
	for rows.Next() {
		var id, size int64
		var name, mime, object string
		if err = rows.Scan(&id, &name, &mime, &size, &object); err != nil {
			return nil, err
		}
		if filter != "" && !strings.Contains(strings.ToLower(name), filter) {
			continue
		}
		if kind.header != nil {
			f, err := os.Open(s.object(object))
			if err != nil {
				continue
			}
			ok := kind.header(f, mime)
			closeResource(f)
			if !ok {
				continue
			}
		}
		if len(files) == callFilePage {
			return obj{"files": files, "more": true}, nil
		}
		files = append(files, obj{"id": id, "name": name, "mime": mime, "size": size})
	}
	if err = rows.Err(); errors.Is(err, context.DeadlineExceeded) {
		return nil, fail(429, "Please try again in a moment.")
	}
	return obj{"files": files, "more": false}, err
}
