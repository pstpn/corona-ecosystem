package main

import (
	"database/sql"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

const listSpaces = `SELECT s.id,coalesce(peer.name,s.name) AS name,s.about,s.color,CASE WHEN d.space IS NULL THEN s.owner ELSE 0 END AS owner,s.created,
 coalesce(peer.id,0) AS peer,coalesce(d.loPaused OR d.hiPaused,0) AS paused,
 coalesce(CASE WHEN me.user=d.lo THEN d.loPaused ELSE d.hiPaused END,0) AS pausedByMe,
 (SELECT count(*) FROM members m WHERE m.space=s.id) AS count,
 (SELECT count(*) FROM messages msg JOIN rooms ro ON ro.id=msg.room LEFT JOIN reads rd ON rd.room=ro.id AND rd.user=me.user
 WHERE ro.space=s.id AND msg.user<>me.user AND msg.id>coalesce(rd.last,0)) AS unread
 FROM spaces s JOIN members me ON s.id=me.space LEFT JOIN direct d ON d.space=s.id LEFT JOIN users peer ON peer.id=CASE WHEN d.lo=me.user THEN d.hi ELSE d.lo END WHERE me.user=?`

func (s *server) me(c request) error {
	user, err := one(s.db, "SELECT id,name,handle FROM users WHERE id=?", c.uid)
	if err != nil {
		return err
	}
	spaces, err := rows(s.db, listSpaces+" ORDER BY me.joined,s.id", c.uid)
	if err != nil {
		return err
	}
	return send(c.w, obj{"user": user, "spaces": spaces, "nearby": s.nearbyCode(), "serverUsage": s.canViewUsage(c.uid)})
}

type spaceForm struct {
	Name, About string
	Color       int
}

func (v *spaceForm) parse(c request) error {
	if err := read(c.w, c.r, v); err != nil {
		return err
	}
	v.Name = strings.TrimSpace(v.Name)
	v.About = strings.TrimSpace(v.About)
	if !valid(v.Name, 64) || utf8.RuneCountInString(v.About) > 300 || v.Color < 0 || v.Color > 5 {
		return invalid("Use a name up to 64 characters and a description up to 300.")
	}
	return nil
}

func newSpace(tx *sql.Tx, uid int64, name, about string, color int) (int64, error) {
	sid, err := insert(tx, "INSERT INTO spaces(owner,name,about,color,created) VALUES (?,?,?,?,?)", uid, name, about, color, millis())
	if err != nil {
		return 0, err
	}
	if _, err = tx.Exec("INSERT INTO members(space,user,joined) VALUES(?,?,?)", sid, uid, millis()); err != nil {
		return 0, err
	}
	_, err = tx.Exec("INSERT INTO rooms(space,name,created) VALUES(?,?,?)", sid, "general", millis())
	return sid, err
}

func (s *server) createSpace(c request) error {
	var v spaceForm
	if err := v.parse(c); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	sid, err := newSpace(tx, c.uid, v.Name, v.About, v.Color)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "space", Space: sid})
	return send(c.w, obj{"id": sid})
}

func (s *server) updateSpace(c request) error {
	if !c.owner {
		return forbidden()
	}
	var v spaceForm
	if err := v.parse(c); err != nil {
		return err
	}
	if _, err := s.db.Exec("UPDATE spaces SET name=?,about=?,color=? WHERE id=?", v.Name, v.About, v.Color, c.sid); err != nil {
		return err
	}
	s.broadcast(update{Kind: "space", Space: c.sid})
	return ok(c.w)
}

// A public phone QR must encode the exact HTTPS origin the browser uses.
// Never infer a target from a forwarded host, a loopback URL or an SSH tunnel.
func (s *server) inviteOrigin(r *http.Request) string {
	if !s.secure || s.tunnel || s.demo {
		return ""
	}
	base := s.publicURL
	if base == "" {
		origin := r.Header.Get("Origin")
		if !strings.EqualFold(origin, "https://"+r.Host) {
			return ""
		}
		var err error
		base, err = canonicalURL(origin)
		if err != nil {
			return ""
		}
	}
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	name := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	ip := net.ParseIP(name)
	if name == "localhost" || strings.HasSuffix(name, ".localhost") || ip.IsLoopback() || ip.IsUnspecified() {
		return ""
	}
	return base
}

func (s *server) invite(c request) error {
	if !c.owner {
		return forbidden()
	}
	raw := secret(24)
	expires := time.Now().Add(7 * 24 * time.Hour).UnixMilli()
	_, err := s.db.Exec("INSERT INTO invites(secret,space,expires) VALUES (?,?,?)", digest(raw), c.sid, expires)
	if err != nil {
		return err
	}
	_, _ = s.db.Exec("DELETE FROM invites WHERE expires<?", millis())
	result := obj{"invite": raw, "expires": expires}
	if code := s.nearbyCode(); code != "" {
		result["image"], _ = qrImage(code + "#" + raw)
		result["nearby"] = code + "#" + raw
		if client, e := parseGuest(code); e == nil {
			result["mac"] = client.invitation(raw)
		}
	} else if origin := s.inviteOrigin(c.r); origin != "" {
		if image, e := qrImage(origin + "/join#" + raw); e == nil {
			result["image"] = image
			result["qrOrigin"] = origin
		}
	}
	return send(c.w, result)
}

func (s *server) revoke(c request) error {
	if !c.owner {
		return forbidden()
	}
	_, err := s.db.Exec("DELETE FROM invites WHERE space=?", c.sid)
	if err != nil {
		return err
	}
	return ok(c.w)
}

func (s *server) preview(c request) error {
	var v struct{ Invite string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	data, err := one(s.db, "SELECT s.id,s.name,s.about,s.color FROM spaces s JOIN invites i ON i.space=s.id WHERE i.secret=? AND i.expires>?", digest(v.Invite), millis())
	if err != nil {
		return fail(404, "This invitation is invalid, used or expired.")
	}
	return send(c.w, data)
}

func accept(tx *sql.Tx, uid int64, raw string) (int64, error) {
	var sid int64
	err := tx.QueryRow("DELETE FROM invites WHERE secret=? AND expires>? RETURNING space", digest(raw), millis()).Scan(&sid)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, fail(404, "This invitation is invalid, used or expired.")
	}
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec("INSERT INTO members(space,user,joined) VALUES (?,?,?)", sid, uid, millis())
	if unique(err) {
		return 0, fail(409, "You already belong to this space.")
	}
	return sid, err
}

func (s *server) join(c request) error {
	var v struct{ Invite string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	sid, err := accept(tx, c.uid, v.Invite)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "members", Space: sid})
	return send(c.w, obj{"id": sid})
}

func (s *server) remove(c request) error {
	if c.pair {
		return forbidden()
	}
	uid := id(c.r, "user")
	if !c.owner && c.uid != uid {
		return forbidden()
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	res, err := tx.Exec("DELETE FROM members WHERE space=? AND user=? AND user<>(SELECT owner FROM spaces WHERE id=?)", c.sid, uid, c.sid)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fail(409, "The owner must remain in this space.")
	}
	if _, err = tx.Exec("DELETE FROM attendance WHERE user=? AND event IN (SELECT id FROM events WHERE space=?)", uid, c.sid); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.dropCalls(c.sid, uid, "")
	s.broadcast(update{Kind: "removed", Space: c.sid, Target: uid})
	s.broadcast(update{Kind: "members", Space: c.sid})
	return ok(c.w)
}

const roomList = `SELECT r.id,r.name,r.created,
 (SELECT count(*) FROM messages m WHERE room=r.id AND m.user<>? AND m.id>coalesce(rd.last,0)) AS unread,
 coalesce(rd.last,0) AS lastRead,
 coalesce((SELECT max(id) FROM messages m WHERE room=r.id),0) AS latest
 FROM rooms r LEFT JOIN reads rd ON rd.room=r.id AND rd.user=? WHERE r.space=? ORDER BY r.id`

// Voice markers and audio previews are independent. Older files may have neither.
const fileFields = `id,user,name,size,mime,created,voice_notes.file AS voice,durationMs,waveform
 FROM files LEFT JOIN voice_notes ON voice_notes.file=files.id
 LEFT JOIN audio_metadata ON audio_metadata.file=files.id AND files.mime GLOB 'audio/*' WHERE space=?`

func spaceFiles(q reader, sid int64, archive bool) ([]obj, error) {
	query := "SELECT " + fileFields + " ORDER BY id DESC"
	if archive {
		query = "SELECT object," + fileFields + " ORDER BY id"
	}
	files, err := rows(q, query, sid)
	for _, file := range files {
		if file["voice"] == nil {
			delete(file, "voice")
		} else {
			file["voice"] = true
		}
		if file["durationMs"] == nil {
			delete(file, "durationMs")
		}
		if file["waveform"] == nil {
			delete(file, "waveform")
		}
	}
	return files, err
}

const eventList = `SELECT id,user,title,location,details,start,end,created,updated,
 coalesce((SELECT m.room FROM messages m WHERE m.event=events.id LIMIT 1),(SELECT min(id) FROM rooms WHERE rooms.space=events.space)) AS room FROM events WHERE space=? ORDER BY start`
const memberList = `SELECT u.id,u.handle,u.name,m.joined FROM members m JOIN users u ON m.user=u.id WHERE m.space=? ORDER BY m.joined,u.id`

func (s *server) snapshot(c request) error {
	space, err := one(s.db, listSpaces+" AND s.id=?", c.uid, c.sid)
	if err != nil {
		return err
	}
	people, err := rows(s.db, memberList, c.sid)
	if err != nil {
		return err
	}
	rooms, err := rows(s.db, roomList, c.uid, c.uid, c.sid)
	if err != nil {
		return err
	}
	files, err := spaceFiles(s.db, c.sid, false)
	if err != nil {
		return err
	}
	events, err := rows(s.db, eventList, c.sid)
	if err != nil {
		return err
	}
	responses, err := rows(s.db, "SELECT a.user,a.event,a.status FROM attendance a JOIN events e ON e.id=a.event WHERE e.space=?", c.sid)
	if err != nil {
		return err
	}
	return send(c.w, obj{"space": space, "members": people, "rooms": rooms, "files": files, "events": events, "responses": responses})
}

func (s *server) createRoom(c request) error {
	if c.pair {
		return forbidden()
	}
	var v struct{ Name string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Name = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(v.Name), "#"))
	if !valid(v.Name, 48) {
		return invalid("Enter a channel name up to 48 characters.")
	}
	res, err := s.db.Exec("INSERT INTO rooms(space,name,created) VALUES(?,?,?)", c.sid, v.Name, millis())
	if unique(err) {
		return fail(409, "This channel already exists.")
	}
	if err != nil {
		return err
	}
	rid, err := res.LastInsertId()
	if err != nil {
		return err
	}
	s.broadcast(update{Kind: "rooms", Space: c.sid, Room: rid})
	return send(c.w, obj{"id": rid})
}
