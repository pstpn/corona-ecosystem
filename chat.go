package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Updates contain opaque IDs only. Every fetch of the content checks membership.
type update struct {
	MetadataOnly bool   `json:"-"`
	EndedInvite  string `json:"endedInvite,omitempty"`
	Kind         string `json:"kind"`
	Space        int64  `json:"space"`
	Room         int64  `json:"room,omitempty"`
	ID           int64  `json:"id,omitempty"`
	Target       int64  `json:"-"`
	Actor        int64  `json:"actor,omitempty"`
}

func (s *server) broadcast(event update) {
	if !event.MetadataOnly && event.Room != 0 && event.Actor != 0 && (event.Kind == "message" || event.Kind == "events" || event.Kind == "files") {
		s.queueAlert(alert{Kind: event.Kind, Space: event.Space, Room: event.Room, Actor: event.Actor, Expires: millis() + 300000})
	}
	if !event.MetadataOnly && event.Space != 0 && event.Kind != "call" {
		s.searches.generation(event.Space).Add(1)
	}
	s.listenersMu.Lock()
	defer s.listenersMu.Unlock()
	for ch, uid := range s.listeners {
		if event.Target != 0 && event.Target != uid {
			continue
		}
		select {
		case ch <- event:
		default:
			// A slow connection will be re-established by the client with a full refresh.
			delete(s.listeners, ch)
			close(ch)
		}
	}
}

func (s *server) watch(c request) error {
	if _, ok := c.w.(http.Flusher); !ok {
		return fail(500, "Streaming unavailable.")
	}
	ch := make(chan update, 64)
	s.listenersMu.Lock()
	s.listeners[ch] = c.uid
	s.listenersMu.Unlock()
	defer func() { s.listenersMu.Lock(); delete(s.listeners, ch); s.listenersMu.Unlock() }()
	c.w.Header().Set("Content-Type", "text/event-stream")
	c.w.Header().Set("X-Accel-Buffering", "no")
	rc := http.NewResponseController(c.w)
	write := func(message string) bool {
		// Writers such as the local desktop bridge may not expose deadlines.
		_ = rc.SetWriteDeadline(time.Now().Add(8 * time.Second))
		_, err := io.WriteString(c.w, message)
		if err != nil || rc.Flush() != nil {
			return false
		}
		_ = rc.SetWriteDeadline(time.Time{})
		return true
	}
	if !write("retry: 1800\ndata: {\"kind\":\"ready\"}\n\n") {
		return nil
	}
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.shutdown:
			return nil
		case <-c.r.Context().Done():
			return nil
		case <-ticker.C:
			if _, err := s.identity(c.r); err != nil {
				return nil
			}
			if !write(": alive\n\n") {
				return nil
			}
		case event, ok := <-ch:
			if !ok {
				return nil
			}

			if event.Target == 0 {
				var member int
				if s.db.QueryRow("SELECT 1 FROM members WHERE space=? AND user=?", event.Space, c.uid).Scan(&member) != nil {
					continue
				}
			}
			b, err := json.Marshal(event)
			if err != nil || !write("data: "+string(b)+"\n\n") {
				return nil
			}
		}
	}
}

func belonging(q reader, sid, rid int64) error {
	var n int
	return q.QueryRow("SELECT 1 FROM rooms WHERE id=? AND space=?", rid, sid).Scan(&n)
}

func pickRoom(tx *sql.Tx, sid, rid int64) (int64, error) {
	if rid > 0 {
		return rid, belonging(tx, sid, rid)
	}
	err := tx.QueryRow("SELECT id FROM rooms WHERE space=? ORDER BY id LIMIT 1", sid).Scan(&rid)
	return rid, err
}

const messageCols = `SELECT m.id,m.user,m.room,u.name,u.handle,m.text,m.created,m.edited,m.file,m.event,m.reply,
 (SELECT kind FROM sources WHERE message=m.id) AS source,
 p.text AS replyText,a.name AS replyName,
 coalesce((SELECT json_group_array(json_object('emoji',emoji,'user',user)) FROM reactions WHERE message=m.id),'[]') AS reactions
 FROM messages m JOIN users u ON m.user=u.id LEFT JOIN messages p ON m.reply=p.id LEFT JOIN users a ON p.user=a.id `

func hydrate(list []obj) {
	for _, m := range list {
		data, _ := m["reactions"].(string)
		if data == "" {
			data = "[]"
		}
		m["reactions"] = json.RawMessage(data)
	}
}

func (s *server) history(c request) error {
	rid := id(c.r, "room")
	if err := belonging(s.db, c.sid, rid); err != nil {
		return err
	}
	query := c.r.URL.Query()
	before, _ := strconv.ParseInt(query.Get("before"), 10, 64)
	after, _ := strconv.ParseInt(query.Get("after"), 10, 64)
	q := strings.TrimSpace(query.Get("q"))
	if len(q) > 512 {
		return invalid("Search for a shorter phrase.")
	}
	args := []any{rid}
	filter := " WHERE m.room=?"
	if before > 0 {
		filter += " AND m.id<?"
		args = append(args, before)
	}
	if after > 0 {
		filter += " AND m.id>?"
		args = append(args, after)
	}
	if q != "" {
		filter += " AND instr(lower(m.text),lower(?))>0"
		args = append(args, q)
	}
	order := " DESC"
	if after > 0 {
		order = " ASC"
	}
	data, err := rows(s.db, messageCols+filter+" ORDER BY m.id"+order+" LIMIT 61", args...)
	if err != nil {
		return err
	}
	more := len(data) > 60
	if more {
		data = data[:60]
	}
	if after == 0 {
		for i, j := 0, len(data)-1; i < j; i, j = i+1, j-1 {
			data[i], data[j] = data[j], data[i]
		}
	}
	hydrate(data)
	return send(c.w, obj{"messages": data, "more": more})
}

func (s *server) markRead(c request) error {
	rid := id(c.r, "room")
	if err := belonging(s.db, c.sid, rid); err != nil {
		return err
	}
	var v struct{ Last int64 }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	_, err := s.db.Exec(`INSERT INTO reads(room,user,last) SELECT ?,?,coalesce(max(id),0) FROM messages WHERE room=? AND id<=?
 ON CONFLICT(room,user) DO UPDATE SET last=max(last,excluded.last)`, rid, c.uid, rid, v.Last)
	if err != nil {
		return err
	}
	return ok(c.w)
}

func (s *server) message(c request) error {
	rid := id(c.r, "room")
	var v struct {
		Text, Client string
		Reply        int64
	}
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Text = strings.TrimSpace(v.Text)
	if !valid(v.Text, 8000) || len(v.Client) > 80 {
		return invalid("Write a message up to 8,000 characters.")
	}
	tx, err := s.db.BeginTx(context.Background(), nil)
	if err != nil {
		return err
	}
	defer rollback(tx)
	if err := belonging(tx, c.sid, rid); err != nil {
		return err
	}
	if v.Reply > 0 {
		var ok int
		if err := tx.QueryRow("SELECT 1 FROM messages WHERE id=? AND room=?", v.Reply, rid).Scan(&ok); err != nil {
			return invalid("That reply is no longer available.")
		}
	}
	var client any
	if v.Client != "" {
		client = v.Client
	}
	mid, err := insert(tx, "INSERT INTO messages(room,user,text,created,reply,client) VALUES(?,?,?,?,?,?)", rid, c.uid, v.Text, millis(), optional(v.Reply), client)
	duplicate := unique(err)
	if duplicate {
		err = tx.QueryRow("SELECT id FROM messages WHERE room=? AND user=? AND client=?", rid, c.uid, v.Client).Scan(&mid)
	}
	if err != nil {
		return err
	}
	message, err := one(tx, messageCols+" WHERE m.id=?", mid)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	hydrate([]obj{message})
	if !duplicate {
		s.broadcast(update{Kind: "message", Space: c.sid, Room: rid, ID: mid, Actor: c.uid})
	}
	return send(c.w, message)
}

func (s *server) lookupMessage(c request) (int64, int64, error) {
	var uid, rid int64
	err := s.db.QueryRow(`SELECT m.user,m.room FROM messages m JOIN rooms r ON r.id=m.room WHERE m.id=? AND r.space=?`, id(c.r, "message"), c.sid).Scan(&uid, &rid)
	return uid, rid, err
}

func (s *server) editMessage(c request) error {
	uid, rid, err := s.lookupMessage(c)
	if err != nil {
		return err
	}
	if uid != c.uid {
		return forbidden()
	}
	var external bool
	if err = s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM sources WHERE message=?)", id(c.r, "message")).Scan(&external); err != nil {
		return err
	}
	if external {
		return forbidden()
	}
	var v struct{ Text string }
	if err = read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Text = strings.TrimSpace(v.Text)
	if !valid(v.Text, 8000) {
		return invalid("Write a message up to 8,000 characters.")
	}
	mid := id(c.r, "message")
	if _, err = s.db.Exec("UPDATE messages SET text=?,edited=? WHERE id=?", v.Text, millis(), mid); err != nil {
		return err
	}
	s.broadcast(update{Kind: "change", Space: c.sid, Room: rid, ID: mid})
	return ok(c.w)
}

func (s *server) deleteMessage(c request) error {
	uid, rid, err := s.lookupMessage(c)
	if err != nil {
		return err
	}
	if uid != c.uid && !c.owner {
		return forbidden()
	}
	mid := id(c.r, "message")
	if _, err = s.db.Exec("DELETE FROM messages WHERE id=?", mid); err != nil {
		return err
	}
	s.broadcast(update{Kind: "change", Space: c.sid, Room: rid, ID: mid})
	return ok(c.w)
}

func (s *server) react(c request) error {
	_, rid, err := s.lookupMessage(c)
	if err != nil {
		return err
	}
	var v struct{ Emoji string }
	if err = read(c.w, c.r, &v); err != nil {
		return err
	}
	switch v.Emoji {
	case "👍", "❤️", "🔥", "🙌", "😂", "✅":
	default:
		return invalid("Pick a reaction.")
	}
	mid := id(c.r, "message")
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	result, err := tx.Exec("DELETE FROM reactions WHERE message=? AND user=? AND emoji=?", mid, c.uid, v.Emoji)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		if _, err = tx.Exec("INSERT INTO reactions(message,user,emoji) VALUES (?,?,?)", mid, c.uid, v.Emoji); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{MetadataOnly: true, Kind: "change", Space: c.sid, Room: rid, ID: mid})
	return ok(c.w)
}
