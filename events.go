package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

type eventForm struct {
	Title, Location, Details string
	Start, End, Room         int64
}

func newEvent(tx *sql.Tx, sid, uid, rid int64, v eventForm, now int64) (int64, error) {
	eid, err := insert(tx, `INSERT INTO events(space,user,title,location,details,start,end,created,updated)
 VALUES(?,?,?,?,?,?,?,?,?)`, sid, uid, v.Title, v.Location, v.Details, v.Start, v.End, now, now)
	if err != nil {
		return 0, err
	}
	if _, err = tx.Exec("INSERT INTO messages(room,user,event,created) VALUES(?,?,?,?)", rid, uid, eid, now); err != nil {
		return 0, err
	}
	_, err = tx.Exec("INSERT INTO attendance(event,user,status) VALUES(?,?,'going')", eid, uid)
	return eid, err
}

func (s *server) putEvent(c request) error {
	var v eventForm
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Title = strings.TrimSpace(v.Title)
	v.Location = strings.TrimSpace(v.Location)
	v.Details = strings.TrimSpace(v.Details)
	if !valid(v.Title, 120) || utf8.RuneCountInString(v.Location) > 280 || utf8.RuneCountInString(v.Details) > 3000 {
		return invalid("Check the event title, place and description.")
	}
	if v.Start <= 0 || v.End <= v.Start || v.End > 253402300799000 {
		return invalid("Choose an end after the start.")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	eid := id(c.r, "event")
	var rid int64
	if c.r.Method == http.MethodPost {
		rid, err = pickRoom(tx, c.sid, v.Room)
		if err != nil {
			return err
		}
		eid, err = newEvent(tx, c.sid, c.uid, rid, v, millis())
		if err != nil {
			return err
		}
	} else {
		res, err := tx.Exec(`UPDATE events SET title=?,location=?,details=?,start=?,end=?,updated=? WHERE space=? AND id=? AND (user=? OR ?)`, v.Title, v.Location, v.Details, v.Start, v.End, millis(), c.sid, eid, c.uid, c.owner)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return forbidden()
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "events", Space: c.sid, Room: rid, Actor: c.uid, ID: eid})
	return send(c.w, obj{"id": eid})
}

func (s *server) deleteEvent(c request) error {
	eid := id(c.r, "event")
	res, err := s.db.Exec("DELETE FROM events WHERE id=? AND space=? AND (user=? OR ?)", eid, c.sid, c.uid, c.owner)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return forbidden()
	}
	s.broadcast(update{Kind: "events", Space: c.sid, ID: eid})
	return ok(c.w)
}

func (s *server) rsvp(c request) error {
	var v struct{ Status string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	switch v.Status {
	case "going", "maybe", "declined":
	default:
		return invalid("Choose a response.")
	}
	eid := id(c.r, "event")
	res, err := s.db.Exec(`INSERT INTO attendance(event,user,status) SELECT id,?,? FROM events WHERE space=? AND id=?
 ON CONFLICT(event,user) DO UPDATE SET status=excluded.status`, c.uid, v.Status, c.sid, eid)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return missing()
	}
	s.broadcast(update{MetadataOnly: true, Kind: "events", Space: c.sid, ID: eid})
	return ok(c.w)
}

func (s *server) calendar(c request) error {
	query := eventList
	args := []any{c.sid}
	if c.r.PathValue("event") != "" {
		query = "SELECT * FROM events WHERE space=? AND id=?"
		args = append(args, id(c.r, "event"))
	}
	events, err := rows(s.db, query, args...)
	if err != nil {
		return err
	}
	if len(args) == 2 && len(events) == 0 {
		return missing()
	}
	c.w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	c.w.Header().Set("Content-Disposition", disposition("attachment", "corona.ics"))
	_, err = c.w.Write(ical(events, c.sid))
	return err
}

func ical(events []obj, sid int64) []byte {
	var out strings.Builder
	line := func(s string) {
		col := 0
		for _, r := range s {
			if col+utf8.RuneLen(r) > 75 {
				out.WriteString("\r\n ")
				col = 1
			}
			out.WriteRune(r)
			col += utf8.RuneLen(r)
		}
		out.WriteString("\r\n")
	}
	esc := strings.NewReplacer("\\", "\\\\", ";", "\\;", ",", "\\,", "\r", "", "\n", "\\n")
	stamp := func(v any) string { return time.UnixMilli(v.(int64)).UTC().Format("20060102T150405Z") }
	line("BEGIN:VCALENDAR")
	line("VERSION:2.0")
	line("PRODID:-//Corona//Events 1.0//EN")
	line("CALSCALE:GREGORIAN")
	for _, e := range events {
		line("BEGIN:VEVENT")
		line(fmt.Sprintf("UID:%d-%d-%d@corona.local", sid, e["id"], e["created"]))
		line("DTSTAMP:" + stamp(e["updated"]))
		line("DTSTART:" + stamp(e["start"]))
		line("DTEND:" + stamp(e["end"]))
		line("SUMMARY:" + esc.Replace(e["title"].(string)))
		line("LOCATION:" + esc.Replace(e["location"].(string)))
		line("DESCRIPTION:" + esc.Replace(e["details"].(string)))
		line("END:VEVENT")
	}
	line("END:VCALENDAR")
	return []byte(out.String())
}
