package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// Pending ranges and the small rolling cache live only in this call. All
// metadata is protected by calls.mu. A completed block is immutable so a
// slow network write never holds up signaling, a seek or another viewer.
const (
	playbackBlockSize  = 512 << 10
	playbackCacheSlots = 16 // 8 MiB per movie
	playbackCacheLimit = 96 // 48 MiB across all movies
	playbackIOLimit    = 96
	playbackPollTime   = 6 * time.Second
	playbackLease      = 4 * time.Second
	playbackWait       = 24 * time.Second
	playbackIOTime     = 15 * time.Second
)

type playbackPool struct {
	cached, active int
}

type playbackBlock struct {
	offset int64
	data   []byte
}

type playbackDemand struct {
	playbackBlock
	order     uint64
	readers   int
	uploading bool
	retry     time.Time
	ready     chan struct{}
}

type playbackStream struct {
	size          int64
	mime          string
	pool          *playbackPool
	cache         [playbackCacheSlots]playbackBlock
	pending       map[int64]*playbackDemand
	order         uint64
	active, polls int
	changed       chan struct{}
	lifetime      context.Context
	cancel        context.CancelFunc
}

func validPlayback(size int64, mime string) bool {
	return size > 0 && size <= 1<<53-1 && (mime == "video/mp4" || mime == "video/webm" || mime == "video/quicktime")
}

func newPlayback(size int64, mime string) *playbackStream {
	lifetime, cancel := context.WithCancel(context.Background())
	return &playbackStream{
		size: size, mime: mime, pending: make(map[int64]*playbackDemand),
		changed: make(chan struct{}), lifetime: lifetime, cancel: cancel,
	}
}

func (m *playbackStream) close() {
	m.cancel()
	m.pending = nil
	for i, block := range m.cache {
		if block.data != nil {
			m.pool.cached--
			m.cache[i] = playbackBlock{}
		}
	}
}

func (m *playbackStream) wake() {
	close(m.changed)
	m.changed = make(chan struct{})
}

func (m *playbackStream) limit(offset int64) int64 {
	return min(playbackBlockSize, m.size-offset)
}

func (m *playbackStream) slot(offset int64) *playbackBlock {
	return &m.cache[offset/playbackBlockSize%playbackCacheSlots]
}

func (m *playbackStream) complete(part *playbackDemand, data []byte) {
	part.data = data
	delete(m.pending, part.offset)
	slot := m.slot(part.offset)
	if slot.data != nil || m.pool.cached < playbackCacheLimit {
		if slot.data == nil {
			m.pool.cached++
		}
		*slot = part.playbackBlock
	}
	close(part.ready)
}

// Issue the oldest unclaimed block. If the reply was lost, another poll
// can reclaim it without either exposing an unsolicited upload or blocking
// requests for the end of the movie (e.g. an MP4 index).
func (m *playbackStream) claim(now time.Time) obj {
	var first *playbackDemand
	for _, q := range m.pending {
		if !q.uploading && !now.Before(q.retry) && (first == nil || q.order < first.order) {
			first = q
		}
	}
	if first == nil {
		return nil
	}
	first.retry = now.Add(playbackLease)
	return obj{"offset": first.offset, "limit": m.limit(first.offset)}
}

func playbackEnded() error  { return fail(409, "This viewing session has ended.") }
func playbackBusy() error   { return fail(429, "Please try again in a moment.") }
func unexpectedPart() error { return fail(409, "This video part was not requested.") }

// A range URL identifies a watch. It grants no access. Keep the specific
// peer and watch references so a late reply cannot follow a new session.
type playbackAccess struct {
	s     *server
	room  *conversation
	peer  *phone
	watch *callWatch
}

// Recheck both sessions even while a viewer waits for a source. Session
// revocation may precede the call lease expiring on either device.
func (a playbackAccess) authorize(ctx context.Context) error {
	v, p, owner := a.room, a.peer, a.watch.owner
	query, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	unregister := context.AfterFunc(a.watch.stream.lifetime, cancel)
	defer unregister()
	var ok int
	err := a.s.db.QueryRowContext(query, `SELECT 1 FROM rooms r
      JOIN members m ON m.space=r.space AND m.user=?
      JOIN members h ON h.space=r.space AND h.user=?
      JOIN sessions viewer ON viewer.user=m.user AND viewer.token=?
      JOIN sessions host ON host.user=h.user AND host.token=?
      LEFT JOIN direct d ON d.space=r.space
      WHERE r.id=? AND r.space=? AND min(viewer.expires,host.expires)>?
        AND coalesce(d.loPaused OR d.hiPaused,0)=0`, p.User, owner.User, []byte(p.session), []byte(owner.session), v.room, v.space, millis()).Scan(&ok)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden()
	}
	if err != nil && a.watch.stream.lifetime.Err() != nil {
		return playbackEnded()
	}
	if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
		return fail(503, "Please try again in a moment.")
	}
	return err
}

// The caller holds calls.mu.
func (a playbackAccess) live(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-a.s.shutdown:
		return playbackEnded()
	default:
	}
	if err := a.s.activeCallPeer(a.room, a.peer); err != nil {
		return err
	}
	if a.room.watch != a.watch {
		return playbackEnded()
	}
	return nil
}

func (s *server) nextPlayback(ctx context.Context, v *conversation, p *phone, id string) (obj, error) {
	poll, cancel := context.WithTimeout(ctx, playbackPollTime)
	defer cancel()
	s.calls.mu.Lock()
	w := v.watch
	if w == nil || w.id != id || w.stream == nil {
		s.calls.mu.Unlock()
		return nil, playbackEnded()
	}
	if w.owner != p {
		s.calls.mu.Unlock()
		return nil, forbidden()
	}
	m := w.stream
	if m.polls >= 4 {
		s.calls.mu.Unlock()
		return nil, playbackBusy()
	}
	m.polls++
	s.calls.mu.Unlock()
	defer func() { s.calls.mu.Lock(); m.polls--; s.calls.mu.Unlock() }()
	a := playbackAccess{s, v, p, w}
	for {
		err := a.authorize(poll)
		if poll.Err() != nil && ctx.Err() == nil {
			return obj{"idle": true}, nil
		}
		if err != nil {
			return nil, err
		}
		s.calls.mu.Lock()
		if err := a.live(ctx); err != nil {
			s.calls.mu.Unlock()
			return nil, err
		}
		part := m.claim(time.Now())
		wake := m.changed
		s.calls.mu.Unlock()
		if part != nil {
			return part, nil
		}
		select {
		case <-poll.Done():
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return obj{"idle": true}, nil
		case <-s.shutdown:
			return nil, playbackEnded()
		case <-m.lifetime.Done():
			return nil, playbackEnded()
		case <-wake:
		case <-time.After(time.Second):
		}
	}
}

func (s *server) openPlayback(c request, upload bool) (playbackAccess, error) {
	var a playbackAccess
	session := string(digest(s.token(c.r)))
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	v := s.calls.rooms[id(c.r, "room")]
	if v == nil || c.uid <= 0 || v.space != c.sid || c.paused {
		return a, forbidden()
	}
	s.collectRoom(v, time.Now(), 0, 0, "")
	var p *phone
	for _, peer := range v.peers {
		if peer.User == c.uid && peer.session == session && (p == nil || peer.ID < p.ID) {
			p = peer
		}
	}
	if p == nil {
		return a, forbidden()
	}
	w := v.watch
	if w == nil || w.stream == nil || w.id != c.r.PathValue("view") {
		return a, playbackEnded()
	}
	if upload {
		if w.owner.User != c.uid || w.owner.session != session {
			return a, forbidden()
		}
		p = w.owner
	}
	m := w.stream
	// Reserve slots for the uploader. A burst of viewer seeks must never
	// occupy all available connections while waiting for the same block.
	movieLimit, serverLimit := 4*callLimit, playbackIOLimit
	if upload {
		movieLimit += 4
		serverLimit += 16
	}
	if m.active >= movieLimit || m.pool.active >= serverLimit {
		return a, playbackBusy()
	}
	a = playbackAccess{s, v, p, w}
	if err := a.live(c.r.Context()); err != nil {
		return a, err
	}
	m.active++
	m.pool.active++
	return a, nil
}

func (a playbackAccess) release() {
	a.s.calls.mu.Lock()
	m := a.watch.stream
	m.active--
	m.pool.active--
	a.s.calls.mu.Unlock()
}

func (a playbackAccess) readBlock(ctx context.Context, offset int64) ([]byte, error) {
	if err := a.authorize(ctx); err != nil {
		return nil, err
	}
	d, m := &a.s.calls, a.watch.stream
	d.mu.Lock()
	if err := a.live(ctx); err != nil {
		d.mu.Unlock()
		return nil, err
	}
	if cached := *m.slot(offset); cached.offset == offset && cached.data != nil {
		d.mu.Unlock()
		return cached.data, nil
	}
	part := m.pending[offset]
	if part == nil {
		m.order++
		part = &playbackDemand{playbackBlock: playbackBlock{offset: offset}, order: m.order, ready: make(chan struct{})}
		m.pending[offset] = part
		m.wake()
	}
	part.readers++
	roster := a.room.changed
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		part.readers--
		if part.readers == 0 && m.pending[offset] == part {
			delete(m.pending, offset)
			close(part.ready)
		}
		d.mu.Unlock()
	}()
	timeout := time.NewTimer(playbackWait)
	defer timeout.Stop()
	check := time.NewTicker(time.Second)
	defer check.Stop()
	for {
		var ready bool
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-a.s.shutdown:
			return nil, playbackEnded()
		case <-m.lifetime.Done():
			return nil, playbackEnded()
		case <-timeout.C:
			return nil, fail(504, "The video source is not responding.")
		case <-roster:
			d.mu.Lock()
			err := a.live(ctx)
			roster = a.room.changed
			d.mu.Unlock()
			if err != nil {
				return nil, err
			}
			continue
		case <-part.ready:
			ready = true
		case <-check.C:
		}
		if err := a.authorize(ctx); err != nil {
			return nil, err
		}
		d.mu.Lock()
		err := a.live(ctx)
		d.mu.Unlock()
		if err != nil {
			return nil, err
		}
		if ready {
			return part.data, nil
		}
	}
}

// Resolve exactly one HTTP byte range. The end of the returned span is
// exclusive internally, including for suffix and open-ended requests.
func playbackRange(values []string, size int64) (int64, int64, bool) {
	if len(values) == 0 {
		return 0, size, true
	}
	unit, span, ok := strings.Cut(strings.TrimSpace(values[0]), "=")
	if len(values) != 1 || !ok || !strings.EqualFold(unit, "bytes") {
		return 0, 0, false
	}
	start, end, ok := strings.Cut(span, "-")
	if !ok {
		return 0, 0, false
	}
	parse := func(s string) (int64, bool) {
		n, err := strconv.ParseUint(s, 10, 63)
		return int64(n), err == nil
	}
	if start == "" {
		n, ok := parse(end)
		return max(0, size-n), size, ok && n > 0
	}
	from, ok := parse(start)
	if !ok || from >= size {
		return 0, 0, false
	}
	if end == "" {
		return from, size, true
	}
	last, ok := parse(end)
	return from, min(last, size-1) + 1, ok && last >= from
}

func (s *server) readPlayback(c request) error {
	a, err := s.openPlayback(c, false)
	if err != nil {
		return err
	}
	defer a.release()
	m := a.watch.stream
	ctx := c.r.Context()
	header := c.w.Header()
	header.Set("Cache-Control", "private, no-store, no-transform")
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	header.Set("Cross-Origin-Resource-Policy", "same-origin")
	header.Set("X-Accel-Buffering", "no")
	header.Set("Accept-Ranges", "bytes")
	ranges := c.r.Header.Values("Range")
	from, end, valid := playbackRange(ranges, m.size)
	if !valid || c.r.Method == http.MethodHead {
		if err := a.authorize(ctx); err != nil {
			return err
		}
		s.calls.mu.Lock()
		err = a.live(ctx)
		s.calls.mu.Unlock()
		if err != nil {
			return err
		}
	}
	if !valid {
		header.Set("Content-Range", fmt.Sprintf("bytes */%d", m.size))
		return fail(416, "Invalid video range.")
	}
	start := func() {
		header.Set("Content-Type", m.mime)
		header.Set("Content-Encoding", "identity")
		header.Set("Content-Length", strconv.FormatInt(end-from, 10))
		if len(ranges) > 0 {
			header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", from, end-1, m.size))
			c.w.WriteHeader(http.StatusPartialContent)
		} else {
			c.w.WriteHeader(http.StatusOK)
		}
	}
	if c.r.Method == http.MethodHead {
		start()
		return nil
	}
	controller := http.NewResponseController(c.w)
	// Terminate a blocked socket write even if the viewer stopped reading.
	interrupted := make(chan struct{})
	stop := context.AfterFunc(m.lifetime, func() {
		_ = controller.SetWriteDeadline(time.Now())
		close(interrupted)
	})
	defer func() {
		if !stop() {
			<-interrupted
		}
		_ = controller.SetWriteDeadline(time.Time{})
	}()
	for pos := from; pos < end; {
		base := pos - pos%playbackBlockSize
		block, err := a.readBlock(ctx, base)
		if err != nil {
			// Once the first bytes are out, truncate the response. Never
			// append a JSON error to a partial movie.
			if pos == from {
				return err
			}
			return nil
		}
		_ = controller.SetWriteDeadline(time.Now().Add(playbackIOTime))
		if m.lifetime.Err() != nil {
			if pos == from {
				return playbackEnded()
			}
			return nil
		}
		if pos == from {
			start()
		}
		next := min(end, base+int64(len(block)))
		n, err := c.w.Write(block[pos-base : next-base])
		if err != nil || int64(n) != next-pos {
			return nil
		}
		if next < end {
			if err := controller.Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
				return nil
			}
			_ = controller.SetWriteDeadline(time.Time{})
		}
		pos = next
	}
	return nil
}

func (s *server) writePlayback(c request) error {
	a, err := s.openPlayback(c, true)
	if err != nil {
		return err
	}
	defer a.release()
	typ, _, err := mime.ParseMediaType(c.r.Header.Get("Content-Type"))
	encoding := c.r.Header.Get("Content-Encoding")
	if err != nil || typ != "application/octet-stream" || (encoding != "" && encoding != "identity") {
		return fail(415, "Send the video as binary data.")
	}
	m := a.watch.stream
	raw := c.r.PathValue("offset")
	offset, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || offset < 0 || offset >= m.size || offset%playbackBlockSize != 0 || strconv.FormatInt(offset, 10) != raw {
		return invalid("Invalid video range.")
	}
	count := m.limit(offset)
	if c.r.ContentLength >= 0 && c.r.ContentLength != count {
		return invalid("Invalid video range.")
	}
	s.calls.mu.Lock()
	part := m.pending[offset]
	if part == nil || part.uploading || part.retry.IsZero() {
		s.calls.mu.Unlock()
		return unexpectedPart()
	}
	part.uploading = true
	s.calls.mu.Unlock()
	defer func() {
		s.calls.mu.Lock()
		// Lost or truncated uploads may be retried while there is demand.
		if m.pending[offset] == part {
			part.uploading = false
			part.retry = time.Time{}
			m.wake()
		}
		s.calls.mu.Unlock()
	}()

	data, err := a.receive(c, count, part.ready)
	if err != nil {
		return err
	}
	ctx := c.r.Context()
	if err = a.authorize(ctx); err != nil {
		return err
	}
	s.calls.mu.Lock()
	if err = a.live(ctx); err == nil {
		if m.pending[offset] != part {
			err = unexpectedPart()
		} else {
			m.complete(part, data)
		}
	}
	s.calls.mu.Unlock()
	if err != nil {
		return err
	}
	return ok(c.w)
}

// A stalled uploader must not keep a grant or a buffer alive after stop.
// Request.Body supports cancellation by a concurrent Close.
func (a playbackAccess) receive(c request, count int64, discarded <-chan struct{}) ([]byte, error) {
	ctx := c.r.Context()
	controller := http.NewResponseController(c.w)
	_ = controller.SetReadDeadline(time.Now().Add(playbackIOTime))
	finished, exited := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(exited)
		select {
		case <-finished:
			return
		case <-ctx.Done():
		case <-a.s.shutdown:
		case <-a.watch.stream.lifetime.Done():
		case <-discarded:
		case <-time.After(playbackIOTime):
		}
		_ = controller.SetReadDeadline(time.Now())
		_ = c.r.Body.Close()
	}()
	data := make([]byte, count)
	_, err := io.ReadFull(c.r.Body, data)
	if err == nil {
		var extra [1]byte
		if _, end := io.ReadFull(c.r.Body, extra[:]); !errors.Is(end, io.EOF) {
			err = invalid("Invalid video range.")
		}
	}
	close(finished)
	<-exited
	_ = controller.SetReadDeadline(time.Time{})
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	select {
	case <-a.s.shutdown:
		return nil, playbackEnded()
	case <-a.watch.stream.lifetime.Done():
		return nil, playbackEnded()
	case <-discarded:
		return nil, unexpectedPart()
	default:
	}
	if err != nil {
		return nil, invalid("Invalid video range.")
	}
	return data, nil
}
