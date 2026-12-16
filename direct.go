package main

import (
	"database/sql"
	"errors"
)

// One pair gets one immutable membership list and a separate file and event namespace.
// Only people who already share a group can start a direct conversation.
func (s *server) directChat(c request) error {
	var body struct{ User int64 }
	if err := read(c.w, c.r, &body); err != nil {
		return err
	}
	if body.User <= 0 || body.User == c.uid || c.pair {
		return invalid("Pick someone else from the group.")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	var count int
	if err = tx.QueryRow("SELECT count(*) FROM members WHERE space=? AND user IN (?,?)", c.sid, c.uid, body.User).Scan(&count); err != nil {
		return err
	}
	if count != 2 {
		return forbidden()
	}
	lo, hi := min(c.uid, body.User), max(c.uid, body.User)
	var sid int64
	err = tx.QueryRow("SELECT space FROM direct WHERE lo=? AND hi=?", lo, hi).Scan(&sid)
	if errors.Is(err, sql.ErrNoRows) {
		sid, err = newSpace(tx, c.uid, "Direct conversation", "Only you and this person are members. Files and events stay here.", 2)
		if err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO members(space,user,joined) VALUES(?,?,?)", sid, body.User, millis()); err != nil {
			return err
		}
		if _, err = tx.Exec("UPDATE rooms SET name='direct' WHERE space=?", sid); err != nil {
			return err
		}
		if _, err = tx.Exec("INSERT INTO direct(space,lo,hi) VALUES(?,?,?)", sid, lo, hi); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "space", Space: sid})
	return send(c.w, obj{"id": sid})
}

func (s *server) pauseChat(c request) error {
	if !c.pair {
		return forbidden()
	}
	var body struct{ Paused bool }
	if err := read(c.w, c.r, &body); err != nil {
		return err
	}
	_, err := s.db.Exec(`UPDATE direct SET loPaused=CASE WHEN lo=? THEN ? ELSE loPaused END,
 hiPaused=CASE WHEN hi=? THEN ? ELSE hiPaused END WHERE space=?`, c.uid, body.Paused, c.uid, body.Paused, c.sid)
	if err != nil {
		return err
	}
	if body.Paused {
		s.dropCalls(c.sid, 0, "")
	}
	s.broadcast(update{Kind: "space", Space: c.sid})
	return ok(c.w)
}
