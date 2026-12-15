package main

import (
	"embed"
	"net/http"
	"os"
	"time"
)

//go:embed samples
var samples embed.FS

func (s *server) demoLogin(c request) error {
	if !s.demo {
		return forbidden()
	}
	return s.session(c, 1)
}
func (s *server) seed() error {
	now := time.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for i, person := range [][2]string{{"alex", "Alex Park"}, {"mara", "Mara Chen"}, {"noah", "Noah Rivera"}, {"iris", "Iris Song"}} {
		salt := []byte(secret(16))
		_, err = tx.Exec("INSERT INTO users(id,handle,name,salt,hash,created) VALUES(?,?,?,?,?,?)", i+1, person[0], person[1], salt, hashPassword(secret(32), salt), millis())
		if err != nil {
			return err
		}
	}
	sid, err := newSpace(tx, 1, "Afterglow", "A group for late walks, long exposures and print nights.", 0)
	if err != nil {
		return err
	}
	for _, u := range []int{2, 3, 4} {
		if _, err = tx.Exec("INSERT INTO members(space,user,joined) VALUES(?,?,?)", sid, u, millis()); err != nil {
			return err
		}
	}
	for _, name := range []string{"field-trips", "darkroom"} {
		if _, err = tx.Exec("INSERT INTO rooms(space,name,created) VALUES(?,?,?)", sid, name, millis()); err != nil {
			return err
		}
	}
	_, err = newSpace(tx, 1, "Weekend club", "Routes, rides and coffee stops.", 3)
	if err != nil {
		return err
	}
	ago := func(m int) int64 { return now.Add(-time.Duration(m) * time.Minute).UnixMilli() }
	for _, m := range []struct {
		room, user, mins int
		text             string
	}{
		{2, 4, 150, "There’s room for two more in my car. I’ll leave from the station."},
		{3, 3, 130, "I booked the enlarger for Thursday. Bring your negatives."},
		{1, 2, 65, "The ridge trail is clear again. Shall we try for moonrise this weekend?"},
		{1, 3, 56, "Count me in. I still have the long lens from last time."},
		{1, 1, 44, "Found a few frames from last month. This was just after sunset."},
	} {
		if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(?,?,?,?)", m.room, m.user, m.text, ago(m.mins)); err != nil {
			return err
		}
	}
	_, err = tx.Exec("INSERT INTO reactions(message,user,emoji) VALUES (4,2,'👍'),(4,4,'👍')")
	if err != nil {
		return err
	}
	for i, sample := range []struct {
		name            string
		who, room, mins int
	}{
		{"North-light.jpg", 4, 2, 67}, {"Field-kit.md", 3, 2, 52}, {"Moonrise.jpg", 1, 1, 43}} {
		data, e := samples.ReadFile("samples/" + sample.name)
		if e != nil {
			if i != 1 {
				continue
			}
			return e
		}
		object := secret(24)
		if err = os.WriteFile(s.object(object), data, 0600); err != nil {
			return err
		}
		if _, err = newFile(tx, sid, int64(sample.who), int64(sample.room), sample.name, object, http.DetectContentType(data), int64(len(data)), ago(sample.mins)); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(1,4,?,?)", "That light! Let’s meet at the north overlook before it gets dark.", ago(35)); err != nil {
		return err
	}
	next := func(d int) int64 {
		date := now.AddDate(0, 0, d)
		return time.Date(date.Year(), date.Month(), date.Day(), 18, 30, 0, 0, date.Location()).UnixMilli()
	}
	v := eventForm{Title: "Moonrise walk", Location: "North overlook", Details: "Meet by the trail sign. Bring a tripod and a warm layer. The field kit is in Drive.", Start: next(2), End: next(2) + 7200000}
	eid, err := newEvent(tx, sid, 2, 1, v, ago(28))
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO attendance(event,user,status) VALUES(?,3,'going'),(?,4,'going')", eid, eid); err != nil {
		return err
	}
	v = eventForm{Title: "Print night", Location: "Studio 04", Details: "Bring two prints to trade.", Start: next(7), End: next(7) + 5400000}
	if _, err = newEvent(tx, sid, 3, 3, v, ago(26)); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO reads(room,user,last) VALUES(1,1,4),(2,1,1),(3,1,2)"); err != nil {
		return err
	}
	return tx.Commit()
}
