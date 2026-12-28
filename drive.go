package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

func cleanFile(value string) string {
	value = filepath.Base(strings.ReplaceAll(value, "\\", "/"))
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(":*?\"<>|/\\", r) {
			return '_'
		}
		return r
	}, value)
	return strings.Trim(value, " .")
}

func (s *server) object(name string) string { return filepath.Join(s.dir, "objects", name) }
func newFile(tx *sql.Tx, sid, uid, rid int64, name, object, mime string, size, created int64) (int64, error) {
	fid, err := insert(tx, "INSERT INTO files(space,user,name,object,mime,size,created) VALUES(?,?,?,?,?,?,?)", sid, uid, name, object, mime, size, created)
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec("INSERT INTO messages(room,user,file,created) VALUES(?,?,?,?)", rid, uid, fid, created)
	return fid, err
}

func (s *server) upload(c request) error {
	q := c.r.URL.Query()
	name := cleanFile(q.Get("name"))
	rid, _ := strconv.ParseInt(q.Get("room"), 10, 64)
	if !valid(name, 200) {
		return invalid("Give the file a name up to 200 characters.")
	}
	if c.r.ContentLength > maxUpload {
		return fail(413, "The limit is 64 MB per file.")
	}
	if strings.HasPrefix(c.r.Header.Get("Content-Type"), "multipart/") {
		return invalid("Send the file as the request body.")
	}
	r := http.MaxBytesReader(c.w, c.r.Body, maxUpload)
	controller := http.NewResponseController(c.w)
	if err := controller.SetReadDeadline(time.Now().Add(10 * time.Minute)); err == nil {
		defer func() { _ = controller.SetReadDeadline(time.Time{}) }()
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(r, head)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return invalid("The upload was interrupted.")
	}
	mimeType := http.DetectContentType(head[:n])
	object := secret(24)
	f, err := os.OpenFile(s.object(object), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.Remove(s.object(object))
		}
	}()
	size, err := io.Copy(f, io.MultiReader(bytes.NewReader(head[:n]), r))
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		var capErr *http.MaxBytesError
		if errors.As(err, &capErr) {
			return fail(413, "The limit is 64 MB per file.")
		}
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if _, err = s.identity(c.r); err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	// Membership and direct-message consent can change during a long upload.
	var paused bool
	err = tx.QueryRow(`SELECT coalesce(d.loPaused OR d.hiPaused,0) FROM members m
    LEFT JOIN direct d ON d.space=m.space WHERE m.space=? AND m.user=?`, c.sid, c.uid).Scan(&paused)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden()
	}
	if err != nil {
		return err
	}
	if paused {
		return fail(http.StatusConflict, "This conversation is paused.")
	}
	rid, err = pickRoom(tx, c.sid, rid)
	if err != nil {
		return err
	}
	fid, err := newFile(tx, c.sid, c.uid, rid, name, object, mimeType, size, millis())
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	complete = true
	s.broadcast(update{Kind: "files", Space: c.sid, Room: rid, Actor: c.uid, ID: fid})
	return send(c.w, obj{"id": fid})
}

func disposition(kind, name string) string {
	return mime.FormatMediaType(kind, map[string]string{"filename": name})
}

func (s *server) download(c request) error {
	s.storageMu.RLock()
	var file, name, mimeType string
	var created int64
	err := s.db.QueryRow("SELECT object,name,mime,created FROM files WHERE id=? AND space=?", id(c.r, "file"), c.sid).Scan(&file, &name, &mimeType, &created)
	if err != nil {
		s.storageMu.RUnlock()
		return err
	}
	f, err := os.Open(s.object(file))
	s.storageMu.RUnlock()
	if err != nil {
		return err
	}
	defer closeResource(f)
	kind := "attachment"
	content := "application/octet-stream"
	if c.r.URL.Query().Get("preview") == "1" {
		switch mimeType {
		case "image/webp", "image/jpeg", "image/png", "image/gif", "audio/mpeg", "video/mp4", "audio/wave", "video/webm":
			kind = "inline"
			content = mimeType
		}
	}
	c.w.Header().Set("Content-Type", content)
	c.w.Header().Set("Content-Disposition", disposition(kind, name))
	c.w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	http.ServeContent(c.w, c.r, name, time.UnixMilli(created), f)
	return nil
}

func (s *server) deleteFile(c request) error {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	fid := id(c.r, "file")
	var object string
	err := s.db.QueryRow("DELETE FROM files WHERE id=? AND space=? AND (user=? OR ?) RETURNING object", fid, c.sid, c.uid, c.owner).Scan(&object)
	if err != nil {
		return err
	}
	// The database row has already gone. Invalidate search even if disk cleanup fails.
	s.removeCallFile(c.sid, fid)
	s.broadcast(update{Kind: "files", Space: c.sid, ID: fid})
	if err = os.Remove(s.object(object)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return ok(c.w)
}

func (s *server) export(c request) error {
	if !c.owner && !c.pair {
		return forbidden()
	}
	s.storageMu.RLock()
	defer s.storageMu.RUnlock()
	// Keep the database transaction short. Stream attachment bytes after commit.
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	group, err := one(tx, "SELECT id,name,about,color,created,owner FROM spaces WHERE id=?", c.sid)
	if err != nil {
		return err
	}
	data := obj{"version": 1, "space": group}
	for key, query := range map[string]string{
		"members": memberList, "rooms": "SELECT id,name,created FROM rooms WHERE space=?",
		"responses": "SELECT a.user,a.event,a.status FROM attendance a JOIN events e ON e.id=a.event WHERE e.space=?",
		"events":    eventList,
		"messages":  messageCols + " WHERE m.room IN (SELECT id FROM rooms WHERE space=?) ORDER BY m.id",
	} {
		list, e := rows(tx, query, c.sid)
		if e != nil {
			return e
		}
		if key == "messages" {
			hydrate(list)
		}
		data[key] = list
	}
	files, err := rows(tx, "SELECT id,user,object,name,mime,size,created FROM files WHERE space=? ORDER BY id", c.sid)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	paths := make([]string, len(files))
	for i, f := range files {
		paths[i] = s.object(f["object"].(string))
		delete(f, "object")
		f["path"] = fmt.Sprintf("files/%d-%s", f["id"], f["name"])
		if _, err = os.Stat(paths[i]); err != nil {
			return err
		}
	}
	data["files"] = files
	c.w.Header().Set("Content-Disposition", disposition("attachment", fmt.Sprintf("corona-space-%d.zip", c.sid)))
	c.w.Header().Set("Content-Type", "application/zip")
	z := zip.NewWriter(c.w)
	info, err := z.Create("space.json")
	if err != nil {
		return err
	}
	if err = json.NewEncoder(info).Encode(data); err != nil {
		return err
	}
	cal, err := z.Create("events.ics")
	if err != nil {
		return err
	}
	if _, err = cal.Write(ical(data["events"].([]obj), c.sid)); err != nil {
		return err
	}
	for i, item := range files {
		entry, err := z.CreateHeader(&zip.FileHeader{Name: item["path"].(string), Method: zip.Store})
		if err != nil {
			return err
		}
		f, err := os.Open(paths[i])
		if err != nil {
			return err
		}
		_, err = io.Copy(entry, f)
		closeResource(f)
		if err != nil {
			return err
		}
	}
	return z.Close()
}
