package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"strings"
	"sync"
	"unicode"
)

type choiceOption struct {
	Label string `json:"label"`
	File  int64  `json:"file,omitempty"`
}

type choiceInput struct {
	Op, ID, Question, Filter, Language string
	Options                            []choiceOption
	File, Before                       int64
	Option                             int
}

type choiceBallot struct {
	option  int
	version int64
}

// Only the conversation owns the ballots. Never send this structure or put it
// into the public roster, signaling mailbox or notification stream.
type callChoice struct {
	id, question      string
	publication       sync.Mutex
	owner             int64
	options           [2]choiceOption
	ballots           map[int64]choiceBallot
	closed, published bool
	eligible          int
}

func (q *callChoice) counts() [2]int {
	var counts [2]int
	for _, vote := range q.ballots {
		counts[vote.option-1]++
	}
	return counts
}

func (v *conversation) choiceView(uid int64) any {
	q := v.choice
	if q == nil || uid <= 0 {
		return nil
	}
	view := obj{
		"id": q.id, "question": q.question, "options": q.options, "own": q.owner == uid,
		"voted": q.ballots[uid].option, "votes": len(q.ballots), "eligible": q.eligible,
		"closed": q.closed, "published": q.published,
	}
	if q.closed {
		view["counts"] = q.counts()
	}
	return view
}

func (v *conversation) addChoice(reply obj, uid int64) {
	if uid > 0 {
		reply["choiceEnabled"] = true
		reply["choice"] = v.choiceView(uid)
		if v.choiceRemoved != "" {
			reply["choiceRemoved"] = v.choiceRemoved
		}
	}
}

func (v *conversation) choiceReply(uid int64) obj {
	return obj{"choice": v.choiceView(uid), "version": v.version}
}

// The caller notifies the room after changing its state. A start that was
// still loading pictures at this point must not resurrect the old round.
func (v *conversation) clearChoice() {
	v.choice = nil
	v.choiceCleared = v.version + 1
}

func (v *conversation) pruneChoice() {
	q := v.choice
	if q == nil {
		return
	}
	present := make(map[int64]bool, callLimit)
	for _, peer := range v.peers {
		if peer.User > 0 {
			present[peer.User] = true
		}
	}
	if !present[q.owner] {
		v.clearChoice()
	} else if !q.closed {
		q.eligible = len(present)
		for uid := range q.ballots {
			if !present[uid] {
				delete(q.ballots, uid)
			}
		}
	}
}

func (v *conversation) matchingChoice(uid int64, data choiceInput) (*callChoice, error) {
	q := v.choice
	if q == nil || q.id != data.ID {
		return nil, fail(409, "This choice is no longer available.")
	}
	if data.Op != "vote" && q.owner != uid {
		return nil, forbidden()
	}
	return q, nil
}

func (s *server) choose(ctx context.Context, v *conversation, p *phone, version int64, raw json.RawMessage) (obj, error) {
	var data choiceInput
	if len(raw) > 4096 || json.Unmarshal(raw, &data) != nil {
		return nil, invalid("Check the fields and try again.")
	}
	var prepared *callChoice
	var reply obj
	var err error
	switch data.Op {
	case "files":
		reply, err = s.callFiles(ctx, v.space, data.Filter, data.Before, callFileType{"image/jpeg", "image/png", choiceMaxBytes, choiceImageHeader})
	case "preview":
		var img choiceImage
		img, err = s.choicePreview(ctx, v.space, data.File)
		reply = obj{"image": img.url}
	case "start":
		s.calls.mu.Lock()
		busy := v.choice != nil
		s.calls.mu.Unlock()
		if busy {
			return nil, fail(409, "A choice is already active.")
		}
		prepared, err = s.prepareChoice(ctx, v.space, p.User, data)
	case "publish":
		return s.publishChoice(ctx, v, p, data)
	case "vote", "close", "clear":
	default:
		return nil, invalid("Unknown call operation.")
	}
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}

	// Only take a read lease for the final check. The original objects may
	// have been deleted while the decoder was working outside both locks.
	if data.Op == "preview" || (prepared != nil && prepared.options[0].File != 0) {
		s.storageMu.RLock()
		defer s.storageMu.RUnlock()
		first, second := data.File, data.File
		if prepared != nil {
			first, second = prepared.options[0].File, prepared.options[1].File
		}
		var found bool
		if err = s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM files WHERE space=? AND id=?)
          AND EXISTS(SELECT 1 FROM files WHERE space=? AND id=?)`, v.space, first, v.space, second).Scan(&found); err != nil {
			return nil, err
		}
		if !found {
			return nil, missing()
		}
	}
	if err = callAccess(s.db, v.space, v.room, p.User, p.session); err != nil {
		return nil, err
	}
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = s.activeCallPeer(v, p); err != nil {
		return nil, err
	}
	if reply != nil {
		return reply, nil
	}
	if prepared != nil {
		if v.choice != nil {
			return nil, fail(409, "A choice is already active.")
		}
		if version < v.choiceCleared {
			return nil, fail(409, "This choice is no longer available.")
		}
		v.choice, v.choiceRemoved = prepared, ""
		v.pruneChoice()
		v.notify()
	} else {
		q, err := v.matchingChoice(p.User, data)
		if err != nil {
			return nil, err
		}
		switch data.Op {
		case "vote":
			if q.closed {
				return nil, fail(409, "Voting has ended.")
			}
			if data.Option != 1 && data.Option != 2 {
				return nil, invalid("Check the fields and try again.")
			}
			// A delayed retry from one device cannot undo a more recent
			// vote by this account. Other members' votes are independent.
			if old := q.ballots[p.User]; old.option != data.Option && old.version <= version {
				q.ballots[p.User] = choiceBallot{option: data.Option, version: v.version + 1}
				v.notify()
			}
		case "close":
			if !q.closed {
				q.closed = true
				v.notify()
			}
		case "clear":
			v.clearChoice()
			v.notify()
		}
	}
	return v.choiceReply(p.User), nil
}

func (s *server) prepareChoice(ctx context.Context, space, uid int64, data choiceInput) (*callChoice, error) {
	question := strings.TrimSpace(data.Question)
	if !valid(question, 160) || strings.IndexFunc(question, unicode.IsControl) >= 0 {
		return nil, invalid("Ask a question in up to 160 characters.")
	}
	if len(data.Options) != 2 {
		return nil, invalid("Check the fields and try again.")
	}
	q := &callChoice{
		id: secret(12), owner: uid, question: question,
		options: [2]choiceOption(data.Options), ballots: make(map[int64]choiceBallot),
	}
	a, b := q.options[0], q.options[1]
	if a.File != 0 || b.File != 0 {
		if a.File <= 0 || b.File <= 0 || a.File == b.File || a.Label != "" || b.Label != "" {
			return nil, invalid("Choose two different images.")
		}
		for i, item := range q.options {
			img, err := s.choicePreview(ctx, space, item.File)
			if err != nil {
				return nil, err
			}
			q.options[i].Label = img.name
		}
		return q, nil
	}
	for i, item := range q.options {
		label := strings.TrimSpace(item.Label)
		if !valid(label, 80) || strings.IndexFunc(label, unicode.IsControl) >= 0 {
			return nil, invalid("Enter two different options of up to 80 characters each.")
		}
		q.options[i].Label = label
	}
	if strings.EqualFold(q.options[0].Label, q.options[1].Label) {
		return nil, invalid("Enter two different options of up to 80 characters each.")
	}
	return q, nil
}

func (q *callChoice) summary(language string) string {
	counts := q.counts()
	title, tie, winner := "Choice", "Tie", "Option %d won"
	if language == "ru" {
		title, tie, winner = "Выбор", "Ничья", "Победил вариант %d"
	}
	result := tie
	if counts[0] > counts[1] {
		result = fmt.Sprintf(winner, 1)
	} else if counts[1] > counts[0] {
		result = fmt.Sprintf(winner, 2)
	}
	return fmt.Sprintf("%s · %s\n1. %s — %d\n2. %s — %d\n%s", title, q.question,
		q.options[0].Label, counts[0], q.options[1].Label, counts[1], result)
}

// Recheck membership and direct-call consent in the same write transaction as
// the chat message. Serializing only this round keeps retries idempotent even
// if the author deletes the resulting message while a retry is in flight.
func (s *server) publishChoice(ctx context.Context, v *conversation, p *phone, data choiceInput) (obj, error) {
	if data.Language != "ru" && data.Language != "en" {
		return nil, invalid("Check the fields and try again.")
	}
	s.calls.mu.Lock()
	q, err := v.matchingChoice(p.User, data)
	if err == nil && !q.closed {
		err = fail(409, "End voting before sharing the result.")
	}
	s.calls.mu.Unlock()
	if err != nil {
		return nil, err
	}

	q.publication.Lock()
	defer q.publication.Unlock()
	if q.options[0].File != 0 {
		s.storageMu.RLock()
		defer s.storageMu.RUnlock()
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer rollback(tx)
	if err = callAccess(tx, v.space, v.room, p.User, p.session); err != nil {
		return nil, err
	}
	// Closed ballots are immutable. Recheck the device and the round before
	// committing, including after a wait for another writer or a Drive delete.
	check := func() (obj, error) {
		s.calls.mu.Lock()
		defer s.calls.mu.Unlock()
		if err := s.activeCallPeer(v, p); err != nil {
			return nil, err
		}
		if v.choice != q {
			return nil, fail(409, "This choice is no longer available.")
		}
		if q.published {
			return v.choiceReply(p.User), nil
		}
		return nil, nil
	}
	if reply, err := check(); err != nil || reply != nil {
		return reply, err
	}
	mid, err := insert(tx, "INSERT INTO messages(room,user,text,created) VALUES(?,?,?,?)", v.room, p.User, q.summary(data.Language), millis())
	if err != nil {
		return nil, err
	}
	if _, err = check(); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	s.calls.mu.Lock()
	q.published = true
	if v.choice == q {
		v.notify()
	}
	s.calls.mu.Unlock()
	s.broadcast(update{Kind: "message", Space: v.space, Room: v.room, ID: mid, Actor: p.User})
	return check()
}

// Keep Drive previews independent of the call mutex. Coalesce simultaneous
// reads of the same object and release the pixels as soon as the jobs finish.
const (
	choiceMaxBytes    = 8 << 20
	choiceMaxPixels   = 16_000_000
	choiceMaxSide     = 8192
	choicePreviewSide = 1280
)

type choiceImage struct {
	name, url string
}

type choiceJob struct {
	done   chan struct{}
	result choiceImage
	err    error
}

type choiceImages struct {
	mu, decoder sync.Mutex
	jobs        map[[2]int64]*choiceJob
	pending     int
}

func (s *server) choicePreview(ctx context.Context, space, file int64) (choiceImage, error) {
	if file <= 0 {
		return choiceImage{}, missing()
	}
	pool := &s.calls.images
	key := [2]int64{space, file}
	pool.mu.Lock()
	if pool.pending >= 2*callLimit {
		pool.mu.Unlock()
		return choiceImage{}, fail(429, "Please try again in a moment.")
	}
	pool.pending++
	defer func() {
		pool.mu.Lock()
		pool.pending--
		pool.mu.Unlock()
	}()
	if job := pool.jobs[key]; job != nil {
		pool.mu.Unlock()
		select {
		case <-ctx.Done():
			return choiceImage{}, ctx.Err()
		case <-job.done:
			return job.result, job.err
		}
	}
	if pool.jobs == nil {
		pool.jobs = make(map[[2]int64]*choiceJob)
	}
	job := &choiceJob{done: make(chan struct{})}
	pool.jobs[key] = job
	pool.mu.Unlock()

	pool.decoder.Lock()
	if err := ctx.Err(); err != nil {
		job.err = err
	} else {
		job.result, job.err = s.readChoiceImage(space, file)
	}
	pool.decoder.Unlock()
	pool.mu.Lock()
	delete(pool.jobs, key)
	close(job.done)
	pool.mu.Unlock()
	return job.result, job.err
}

func choiceImageHeader(r io.Reader, mime string) bool {
	cfg, format, err := image.DecodeConfig(io.LimitReader(r, 256<<10))
	return err == nil && (format == "jpeg" || format == "png") && "image/"+format == mime &&
		cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= choiceMaxSide && cfg.Height <= choiceMaxSide &&
		cfg.Width*cfg.Height <= choiceMaxPixels
}

func (s *server) readChoiceImage(space, file int64) (choiceImage, error) {
	var name, mime, object string
	var size int64
	err := s.db.QueryRow("SELECT name,mime,size,object FROM files WHERE space=? AND id=?", space, file).Scan(&name, &mime, &size, &object)
	if err != nil {
		return choiceImage{}, err
	}
	bad := invalid("Choose a valid JPEG or PNG up to 8 MB and 16 megapixels.")
	if size <= 0 || size > choiceMaxBytes || (mime != "image/jpeg" && mime != "image/png") {
		return choiceImage{}, bad
	}
	f, err := os.Open(s.object(object))
	if err != nil {
		return choiceImage{}, missing()
	}
	// The sentinel byte catches an object whose length no longer matches
	// the immutable Drive metadata, without reading past the size budget.
	raw := make([]byte, int(size)+1)
	n, err := io.ReadFull(f, raw)
	closeResource(f)
	if !errors.Is(err, io.ErrUnexpectedEOF) || int64(n) != size {
		return choiceImage{}, bad
	}
	raw = raw[:n]
	if !choiceImageHeader(bytes.NewReader(raw), mime) {
		return choiceImage{}, bad
	}
	var src image.Image
	if mime == "image/jpeg" {
		// Progressive scans can revisit every pixel. Bound their number as
		// well as the compressed length and the decoded dimensions.
		if bytes.Count(raw, []byte{0xff, 0xda}) > 32 {
			return choiceImage{}, bad
		}
		src, err = jpeg.Decode(bytes.NewReader(raw))
	} else {
		src, err = png.Decode(bytes.NewReader(raw))
	}
	pixels, ok := src.(image.RGBA64Image)
	if err != nil || !ok {
		return choiceImage{}, bad
	}
	preview := resizeChoiceImage(pixels, choiceOrientation(raw))
	var out bytes.Buffer
	if err = jpeg.Encode(&out, preview, &jpeg.Options{Quality: 86}); err != nil {
		return choiceImage{}, err
	}
	return choiceImage{name, "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(out.Bytes())}, nil
}

// Average the original pixels over each output pixel, compositing transparent
// areas on white. Rotate and mirror while writing to avoid another full copy.
func resizeChoiceImage(src image.RGBA64Image, orientation int) *image.RGBA {
	size := src.Bounds().Size()
	scale := max(size.X, size.Y, choicePreviewSide)
	w, h := max(1, size.X*choicePreviewSide/scale), max(1, size.Y*choicePreviewSide/scale)
	bounds := image.Rect(0, 0, w, h)
	if orientation >= 5 {
		bounds.Max.X, bounds.Max.Y = h, w
	}
	dst := image.NewRGBA(bounds)
	for y := range h {
		y0, y1 := y*size.Y/h, (y+1)*size.Y/h
		for x := range w {
			x0, x1 := x*size.X/w, (x+1)*size.X/w
			var r, g, b int
			for j := y0; j < y1; j++ {
				for i := x0; i < x1; i++ {
					c := src.RGBA64At(i, j)
					white := 65535 - int(c.A)
					r += int(c.R) + white
					g += int(c.G) + white
					b += int(c.B) + white
				}
			}
			n := (x1 - x0) * (y1 - y0) * 257
			dx, dy := x, y
			if orientation == 2 || orientation == 3 || orientation == 7 || orientation == 8 {
				dx = w - 1 - x
			}
			if orientation == 3 || orientation == 4 || orientation == 6 || orientation == 7 {
				dy = h - 1 - y
			}
			if orientation >= 5 {
				dx, dy = dy, dx
			}
			dst.SetRGBA(dx, dy, color.RGBA{R: uint8(r / n), G: uint8(g / n), B: uint8(b / n), A: 255})
		}
	}
	return dst
}

// Read only the first TIFF directory's orientation. Ignore malformed metadata
// and discard all EXIF (including location) when encoding the result.
func choiceOrientation(data []byte) int {
	if bytes.HasPrefix(data, []byte("\xff\xd8")) {
		for data = data[2:]; len(data) >= 4 && data[0] == 0xff; {
			if data[1] == 0xda || data[1] == 0xd9 {
				break
			}
			if data[1] == 0xff {
				data = data[1:]
				continue
			}
			n := int(binary.BigEndian.Uint16(data[2:])) + 2
			if n < 4 || n > len(data) {
				break
			}
			if data[1] == 0xe1 && bytes.HasPrefix(data[4:n], []byte("Exif\x00\x00")) {
				return choiceTIFFOrientation(data[10:n])
			}
			data = data[n:]
		}
	} else if len(data) >= 8 {
		for data = data[8:]; len(data) >= 12; {
			n := binary.BigEndian.Uint32(data)
			if uint64(n) > uint64(len(data)-12) {
				break
			}
			if string(data[4:8]) == "eXIf" {
				return choiceTIFFOrientation(data[8 : 8+n])
			}
			data = data[12+n:]
		}
	}
	return 1
}

func choiceTIFFOrientation(data []byte) int {
	if len(data) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(data[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return 1
	}
	offset := order.Uint32(data[4:])
	if offset < 8 || uint64(offset) > uint64(len(data)-2) {
		return 1
	}
	entries := int(order.Uint16(data[offset:]))
	data = data[offset+2:]
	for i := 0; i < entries && len(data) >= 12; i++ {
		if order.Uint16(data) == 0x112 && order.Uint16(data[2:]) == 3 && order.Uint32(data[4:]) == 1 {
			n := int(order.Uint16(data[8:]))
			if n >= 1 && n <= 8 {
				return n
			}
		}
		data = data[12:]
	}
	return 1
}
