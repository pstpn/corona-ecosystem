package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/binary"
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

// Keep the preview allowlist independent of client Content-Type headers. The
// standard sniffer identifies some media containers as generic data.
func attachmentMIME(name string, head []byte) string {
	detected := http.DetectContentType(head)
	if len(head) < 12 {
		return detected
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mov", ".qt", ".mp4":
		// Phone cameras can write QuickTime or ISO base media without
		// the mp4-compatible brand checked by net/http.
		size := binary.BigEndian.Uint32(head[:4])
		if size >= 16 && size%4 == 0 && size <= uint32(len(head)) && string(head[4:8]) == "ftyp" {
			switch string(head[8:12]) {
			case "qt  ":
				return "video/quicktime"
			case "isom", "iso2", "avc1":
				return "video/mp4"
			}
		}
	case ".m4a":
		if string(head[4:8]) == "ftyp" && (detected == "video/mp4" || string(head[8:12]) == "M4A ") {
			return "audio/mp4"
		}
	case ".weba":
		if detected == "video/webm" {
			return "audio/webm"
		}
	case ".oga", ".ogg", ".opus":
		if detected == "application/ogg" && len(head) > 27 {
			start := 27 + int(head[26])
			if start < len(head) && (bytes.HasPrefix(head[start:], []byte("OpusHead")) ||
				bytes.HasPrefix(head[start:], []byte("\x01vorbis"))) {
				return "audio/ogg"
			}
		}
	case ".flac":
		if string(head[:4]) == "fLaC" {
			return "audio/flac"
		}
	case ".aac":
		if head[0] == 0xff && head[1]&0xf6 == 0xf0 {
			return "audio/aac"
		}
	case ".mp3":
		if head[0] == 0xff && head[1]&0xe6 == 0xe2 && head[2]&0xf0 != 0xf0 && head[2]&0x0c != 0x0c {
			return "audio/mpeg"
		}
	}
	return detected
}

func newFile(tx *sql.Tx, sid, uid, rid, reply int64, name, object, mime string, size, created int64) (int64, error) {
	if err := checkReply(tx, rid, reply); err != nil {
		return 0, err
	}
	fid, err := insert(tx, "INSERT INTO files(space,user,name,object,mime,size,created) VALUES(?,?,?,?,?,?,?)", sid, uid, name, object, mime, size, created)
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec("INSERT INTO messages(room,user,file,created,reply) VALUES(?,?,?,?,?)", rid, uid, fid, created, optional(reply))
	return fid, err
}

func (s *server) upload(c request) error {
	q := c.r.URL.Query()
	name := cleanFile(q.Get("name"))
	rid, _ := strconv.ParseInt(q.Get("room"), 10, 64)
	// A reply has its own endpoint so an older server cannot silently post
	// it as an ordinary file. Never infer a room for a quoted message.
	reply := id(c.r, "message")
	if c.r.PathValue("message") != "" && (reply <= 0 || rid <= 0) {
		return invalid("That reply is no longer available.")
	}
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
	mimeType := attachmentMIME(name, head[:n])
	voice := q.Get("voice") == "1"
	if voice && !strings.HasPrefix(mimeType, "audio/") {
		return invalid("Choose an audio file for a voice message.")
	}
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
	ms, peaks := audioHints(mimeType, c.r.Header)
	data := io.MultiReader(bytes.NewReader(head[:n]), r)
	var wave *pcmWave
	if mimeType == "audio/wave" && peaks == nil {
		if wave = pcmHeader(head[:n]); wave != nil {
			data = io.TeeReader(data, wave)
		}
	}
	size, err := io.Copy(f, data)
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
	if wave != nil && size == wave.size {
		if ms == 0 {
			ms = wave.durationMs
		}
		peaks = wave.waveform()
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
	fid, err := newFile(tx, c.sid, c.uid, rid, reply, name, object, mimeType, size, millis())
	if err != nil {
		return err
	}
	if voice {
		if _, err = tx.Exec("INSERT INTO voice_notes(file) VALUES(?)", fid); err != nil {
			return err
		}
	}
	if ms != 0 {
		if _, err = tx.Exec("INSERT INTO audio_metadata(file,durationMs,waveform) VALUES(?,?,?)", fid, ms, peaks); err != nil {
			return err
		}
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
		// Older uploads retain their stored MIME. Check the original bytes
		// only when a client asks to preview one of these files.
		if mimeType == "application/octet-stream" {
			switch strings.ToLower(filepath.Ext(name)) {
			case ".mov", ".qt", ".mp4":
				var header [512]byte
				n, readErr := f.ReadAt(header[:], 0)
				if readErr != nil && !errors.Is(readErr, io.EOF) {
					return readErr
				}
				mimeType = attachmentMIME(name, header[:n])
			}
		}
		switch mimeType {
		case "image/webp", "image/jpeg", "image/png", "image/gif", "video/mp4", "video/webm", "video/quicktime",
			"audio/mpeg", "audio/wave", "audio/mp4", "audio/webm", "audio/ogg", "audio/aac", "audio/flac", "audio/aiff":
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
	files, err := spaceFiles(tx, c.sid, true)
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
