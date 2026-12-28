package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func streamStart(size int64, mime string) obj {
	data := watchStart("stream", "")
	data["size"], data["mime"] = size, mime
	return data
}

type playbackRoom struct {
	s            *server
	h            http.Handler
	host, viewer watchDevice
	id, path     string
	movie        *playbackStream
}

func startPlayback(t *testing.T, size int64) playbackRoom {
	t.Helper()
	s, h := fixture(t)
	return joinPlayback(t, s, h, size)
}

func joinPlayback(t *testing.T, s *server, h http.Handler, size int64) playbackRoom {
	t.Helper()
	owner := setup(t, h)
	member := addMember(t, h, owner)
	host := joinWatch(t, h, owner, "host")
	viewer := joinWatch(t, h, member, "viewer")
	start := streamStart(size, "video/mp4")
	w := host.send(start, viewer.join["version"], 200)["watch"].(obj)
	id := w["id"].(string)
	poll := viewer.poll()
	if host.join["watchStream"] != true || poll["watchStream"] != true || len(id) != 16 ||
		w["source"] != "" || w["size"] != float64(size) || w["mime"] != "video/mp4" || w["displayName"] != nil ||
		poll["watch"].(obj)["id"] != id || poll["watch"].(obj)["own"] != false {
		t.Fatal("bad playback snapshot", w)
	}
	return playbackRoom{s, h, host, viewer, id, watchPath + "/playback/" + id, s.calls.rooms[1].watch.stream}
}

func (r playbackRoom) demand() obj { return obj{"op": "next", "id": r.id} }

func (r playbackRoom) next(offset, limit int) {
	r.host.t.Helper()
	result := r.host.send(r.demand(), 0, 200)
	if len(result) != 2 || result["offset"] != float64(offset) || result["limit"] != float64(limit) {
		r.host.t.Fatal("incorrect source request", result)
	}
}

func (r playbackRoom) post(offset int, data []byte, status int) {
	t := r.host.t
	t.Helper()
	result := api(t, r.h, "POST", r.path+"/"+strconv.Itoa(offset), r.host.token, data, status)
	if status == 200 && result["ok"] != true {
		t.Fatal(result)
	}
}

func playbackRequest(ctx context.Context, h http.Handler, method, path, token, span string, body io.Reader) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, method, prefix+path, body)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/octet-stream")
	if span != "" {
		req.Header.Set("Range", span)
	}
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	return res
}

func (r playbackRoom) read(ctx context.Context, span string) <-chan *httptest.ResponseRecorder {
	out := make(chan *httptest.ResponseRecorder, 1)
	go func() { out <- playbackRequest(ctx, r.h, "GET", r.path, r.viewer.token, span, nil) }()
	return out
}

func playbackResult(t *testing.T, ch <-chan *httptest.ResponseRecorder, status int) *httptest.ResponseRecorder {
	t.Helper()
	select {
	case response := <-ch:
		if status != 0 && response.Code != status {
			t.Fatalf("playback status %d, want %d", response.Code, status)
		}
		return response
	case <-time.After(4 * time.Second):
		t.Fatal("stalled playback request")
		return nil
	}
}

func (r playbackRoom) wait(check func(*playbackStream) bool) {
	r.host.t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for {
		r.s.calls.mu.Lock()
		ready := check(r.movie)
		r.s.calls.mu.Unlock()
		if ready {
			return
		}
		if time.Now().After(deadline) {
			r.host.t.Fatal("playback did not reach expected state")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestPlaybackRange(t *testing.T) {
	for _, test := range []struct {
		span       string
		start, end int64
	}{
		{"bytes=0-0", 0, 1}, {"bytes=12-20", 12, 21}, {"bytes=19-", 19, 100},
		{"bytes=-8", 92, 100}, {"bytes=-150", 0, 100}, {"bytes=90-200", 90, 100},
	} {
		from, end, ok := playbackRange([]string{test.span}, 100)
		if !ok || from != test.start || end != test.end {
			t.Error(test, from, end, ok)
		}
	}
	for _, value := range [][]string{
		{"bytes=0-2", "bytes=5-6"}, {"bytes=0-2,5-6"}, {"bytes=100-"}, {"bytes=5-2"},
		{"bytes=-0"}, {"bytes=-"}, {"bytes=--1"}, {"items=1-2"}, {"bytes=0-999999999999999999999999"}, {"bytes=+1-"}, {"bytes="},
	} {
		if _, _, ok := playbackRange(value, 100); ok {
			t.Error("accepted invalid range", value)
		}
	}
}

func TestPlaybackSourceAndHeaders(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	host := joinWatch(t, h, owner, "source")
	for _, data := range []obj{
		streamStart(0, "video/mp4"), streamStart(-1, "video/mp4"), streamStart(1<<53, "video/mp4"),
		streamStart(4, "text/html"), streamStart(4, "video/avi"), streamStart(4, "video/mp4; charset=utf-8"),
		{"op": "start", "kind": "stream", "position": 0, "size": 12, "mime": "video/mp4", "source": "file.mp4"},
		{"op": "start", "kind": "stream", "position": 1, "size": 12, "mime": "video/mp4", "source": ""},
		{"op": "start", "kind": "stream", "position": 0, "size": 1.5, "mime": "video/mp4", "source": ""},
		{"op": "start", "kind": "local", "position": 0, "size": 12, "mime": "video/mp4", "source": ""},
	} {
		host.send(data, 0, 400)
	}
	const size = 1<<53 - 1
	version := host.join["version"]
	for _, mime := range []string{"video/mp4", "video/webm", "video/quicktime"} {
		data := streamStart(size, mime)
		w := host.send(data, version, 200)["watch"].(obj)
		if host.send(data, version, 200)["watch"].(obj)["id"] != w["id"] {
			t.Fatal("retried start replaced movie")
		}
		host.send(streamStart(size-1, mime), version, 409)
		path := watchPath + "/playback/" + w["id"].(string)
		head := call(h, "HEAD", path, owner, nil)
		if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != "9007199254740991" ||
			head.Header().Get("Content-Type") != mime || head.Header().Get("Accept-Ranges") != "bytes" ||
			head.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" ||
			head.Header().Get("Content-Encoding") != "identity" || !strings.Contains(head.Header().Get("Cache-Control"), "no-store") {
			t.Fatal(head.Code, head.Header())
		}
		partial := playbackRequest(t.Context(), h, "HEAD", path, owner, "bytes=-2", nil)
		if partial.Code != 206 || partial.Body.Len() != 0 || partial.Header().Get("Content-Range") != "bytes 9007199254740989-9007199254740990/9007199254740991" {
			t.Fatal(partial.Code, partial.Header())
		}
		invalid := playbackRequest(t.Context(), h, "GET", path, owner, "bytes=9-1", nil)
		if invalid.Code != 416 || invalid.Header().Get("Content-Range") != "bytes */9007199254740991" {
			t.Fatal(invalid.Code, invalid.Header())
		}
		version = host.send(obj{"op": "stop", "id": w["id"]}, 0, 200)["version"]
		api(t, h, "GET", path, owner, nil, 409)
		host.send(data, 0, 409)
	}
}

func TestPlaybackSharedRanges(t *testing.T) {
	const n = playbackBlockSize
	first := bytes.Repeat([]byte{0x71}, n)
	last := []byte("abcdefg")
	r := startPlayback(t, n+7)
	r.post(0, first, 409)
	left := r.read(t.Context(), fmt.Sprintf("bytes=%d-%d", n-2, n+2))
	right := r.read(t.Context(), "bytes=2-9")
	r.wait(func(m *playbackStream) bool {
		return len(m.pending) == 1 && m.pending[0] != nil && m.pending[0].readers == 2
	})
	r.post(0, first, 409)
	r.next(0, n)
	r.post(1, first, 400)
	r.post(0, first[1:], 400)
	api(t, r.h, "POST", r.path+"/0", r.host.token, obj{}, 415)
	r.post(0, first, 200)
	r.post(0, first, 409)
	r.next(n, len(last))
	r.post(n, last, 200)
	partial := playbackResult(t, left, 206)
	if partial.Body.String() != "qqabc" || partial.Header().Get("Content-Length") != "5" ||
		partial.Header().Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", n-2, n+2, n+7) {
		t.Fatal("incorrect boundary response", partial.Header())
	}
	if got := playbackResult(t, right, 206).Body.String(); got != "qqqqqqqq" {
		t.Fatal(got)
	}
	if got := playbackResult(t, r.read(t.Context(), "bytes=-3"), 206).Body.String(); got != "efg" {
		t.Fatal(got)
	}
	all := playbackResult(t, r.read(t.Context(), ""), 200)
	if !bytes.Equal(all.Body.Bytes(), append(first, last...)) {
		t.Fatal("bad cached replay")
	}
	r.wait(func(m *playbackStream) bool { return len(m.pending) == 0 && m.pool.cached == 2 && m.active == 0 })
	r.host.send(obj{"op": "stop", "id": r.id}, 0, 200)
	r.wait(func(m *playbackStream) bool { return m.pool.cached == 0 && m.pending == nil })
	objects, err := os.ReadDir(r.s.object(""))
	if err != nil || len(objects) != 0 {
		t.Fatal("playback wrote a file", err)
	}
	for _, table := range []string{"files", "messages"} {
		var count int
		if err := r.s.db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatal(table, count, err)
		}
	}
}

func TestPlaybackAccessAndTransfer(t *testing.T) {
	r := startPlayback(t, 4)
	h, owner := r.h, r.host.token
	sameAccount := api(t, h, "POST", "/login", "", signup("owner", ""), 200)["token"].(string)
	api(t, h, "GET", r.path, "", nil, 401)
	api(t, h, "GET", r.path, sameAccount, nil, 403)
	other := joinWatch(t, h, sameAccount, "phone")
	other.send(r.demand(), 0, 403)
	r.viewer.send(r.demand(), 0, 403)
	r.host.send(obj{"op": "next", "id": "expired"}, 0, 409)
	api(t, h, "POST", "/spaces", owner, obj{"name": "Private"}, 200)
	api(t, h, "GET", strings.Replace(r.path, "/spaces/1/", "/spaces/2/", 1), owner, nil, 403)
	api(t, h, "GET", strings.Replace(r.path, "/rooms/1/", "/rooms/2/", 1), owner, nil, 403)
	link := r.host.request("link", nil, 0)
	link["minutes"] = 15
	ticket := api(t, h, "POST", watchPath, owner, link, 200)["ticket"]
	guest := obj{"action": "knock", "room": 1, "ticket": ticket, "claim": secret(32), "device": "guest", "name": "Rain"}
	api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["action"] = "join"
	joined := api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["peer"], guest["key"], guest["action"] = joined["peer"], joined["key"], "poll"
	for _, state := range []obj{joined, api(t, h, "POST", "/call-guest", "", guest, 200), api(t, h, "GET", "/calls", owner, nil, 200)} {
		b, _ := json.Marshal(state)
		if bytes.Contains(b, []byte(r.id)) || bytes.Contains(b, []byte(`"watch`)) {
			t.Fatal("playback disclosed outside the member call")
		}
	}
	guest["action"], guest["data"] = "watch", r.demand()
	api(t, h, "POST", "/call-guest", "", guest, 403)
	api(t, h, "GET", r.path, joined["key"].(string), nil, 401)

	waiting := r.read(t.Context(), "")
	r.next(0, 4)
	for _, token := range []string{sameAccount, r.viewer.token} {
		api(t, h, "POST", r.path+"/0", token, []byte("fake"), 403)
	}
	move := other.request("transfer", nil, other.poll()["version"])
	move["to"] = r.host.join["peer"]
	api(t, h, "POST", watchPath, sameAccount, move, 200)
	playbackResult(t, waiting, 409)
	if other.poll()["watch"] != nil {
		t.Fatal("a device transfer kept the old file grant")
	}
	api(t, h, "POST", r.path+"/0", owner, []byte("fake"), 403)
	api(t, h, "GET", r.path, r.viewer.token, nil, 409)
}

func TestPlaybackCancellation(t *testing.T) {
	r := startPlayback(t, 8)
	ctx, cancel := context.WithCancel(t.Context())
	first := r.read(ctx, "bytes=0-1")
	r.next(0, 8)
	cancel()
	playbackResult(t, first, 0)
	r.post(0, []byte("12345678"), 409)
	// An unanswered next can be reclaimed, then an interrupted POST
	// releases the lease without making a viewer request the range again.
	current := r.read(t.Context(), "bytes=2-4")
	r.next(0, 8)
	r.s.calls.mu.Lock()
	r.movie.pending[0].retry = time.Now().Add(-time.Second)
	r.s.calls.mu.Unlock()
	r.next(0, 8)
	for _, body := range []string{"1", "123456789"} {
		upload := playbackRequest(t.Context(), r.h, "POST", r.path+"/0", r.host.token, "", io.LimitReader(strings.NewReader(body), 20))
		if upload.Code != 400 {
			t.Fatal("accepted incorrect chunk length", upload.Code)
		}
		r.next(0, 8)
	}
	r.post(0, []byte("12345678"), 200)
	if playbackResult(t, current, 206).Body.String() != "345" {
		t.Fatal("incorrect retry")
	}
}

func TestPlaybackStalledUpload(t *testing.T) {
	r := startPlayback(t, 8)
	viewer := r.read(t.Context(), "")
	r.next(0, 8)
	pipe, write := io.Pipe()
	defer closeResource(write)
	upload := make(chan *httptest.ResponseRecorder, 1)
	go func() { upload <- playbackRequest(t.Context(), r.h, "POST", r.path+"/0", r.host.token, "", pipe) }()
	poll := make(chan *httptest.ResponseRecorder, 1)
	go func() { poll <- call(r.h, "POST", watchPath, r.host.token, r.host.request("watch", r.demand(), 0)) }()
	r.wait(func(m *playbackStream) bool { return m.polls == 1 && m.pending[0] != nil && m.pending[0].uploading })
	r.host.send(obj{"op": "stop", "id": r.id}, 0, 200)
	for _, pending := range []<-chan *httptest.ResponseRecorder{viewer, upload, poll} {
		playbackResult(t, pending, 409)
	}
	r.wait(func(m *playbackStream) bool { return m.pool.active == 0 && m.polls == 0 })
}

func TestPlaybackSeekInterruptsUpload(t *testing.T) {
	r := startPlayback(t, 4)
	ctx, cancel := context.WithCancel(t.Context())
	viewer := r.read(ctx, "")
	r.next(0, 4)
	pipe, write := io.Pipe()
	defer closeResource(write)
	upload := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		upload <- playbackRequest(t.Context(), r.h, "POST", r.path+"/0", r.host.token, "", pipe)
	}()
	r.wait(func(m *playbackStream) bool { return m.pending[0] != nil && m.pending[0].uploading })
	cancel()
	playbackResult(t, viewer, 0)
	playbackResult(t, upload, 409)
	viewer = r.read(t.Context(), "bytes=1-2")
	r.next(0, 4)
	r.post(0, []byte("abcd"), 200)
	if playbackResult(t, viewer, 206).Body.String() != "bc" {
		t.Fatal("canceled upload interfered with a new seek")
	}
}

func TestPlaybackMembershipAndRevocation(t *testing.T) {
	t.Run("source session revoked with cached bytes", func(t *testing.T) {
		r := startPlayback(t, 4)
		view := r.read(t.Context(), "")
		r.next(0, 4)
		r.post(0, []byte("abcd"), 200)
		playbackResult(t, view, 200)
		if _, err := r.s.db.Exec("DELETE FROM sessions WHERE token=?", digest(r.host.token)); err != nil {
			t.Fatal(err)
		}
		api(t, r.h, "GET", r.path, r.viewer.token, nil, 403)
	})
	t.Run("before first bytes", func(t *testing.T) {
		r := startPlayback(t, 123)
		view := r.read(t.Context(), "")
		r.next(0, 123)
		if _, err := r.s.db.Exec("DELETE FROM sessions WHERE token=?", digest(r.viewer.token)); err != nil {
			t.Fatal(err)
		}
		playbackResult(t, view, 403)
		r.post(0, make([]byte, 123), 409)
	})
	t.Run("during read", func(t *testing.T) {
		r := startPlayback(t, playbackBlockSize+1)
		view := r.read(t.Context(), "")
		r.next(0, playbackBlockSize)
		block := make([]byte, playbackBlockSize)
		r.post(0, block, 200)
		r.next(playbackBlockSize, 1)
		api(t, r.h, "DELETE", "/spaces/1/members/2", r.host.token, nil, 200)
		res := playbackResult(t, view, 200)
		if !bytes.Equal(res.Body.Bytes(), block) {
			t.Fatal("revocation leaked bytes or appended an error to the movie")
		}
		r.post(playbackBlockSize, []byte("x"), 409)
		api(t, r.h, "GET", r.path, r.viewer.token, nil, 403)
	})
	t.Run("host left", func(t *testing.T) {
		r := startPlayback(t, 128)
		view := r.read(t.Context(), "")
		r.next(0, 128)
		api(t, r.h, "POST", watchPath, r.host.token, r.host.request("leave", nil, 0), 200)
		playbackResult(t, view, 409)
		if r.viewer.poll()["watch"] != nil {
			t.Fatal("stream survived host departure")
		}
	})
}

func TestPlaybackReaderLimit(t *testing.T) {
	r := startPlayback(t, 4)
	const readers = 4 * callLimit
	pending := make([]<-chan *httptest.ResponseRecorder, readers)
	for i := range readers {
		pending[i] = r.read(t.Context(), "")
	}
	r.wait(func(m *playbackStream) bool { return m.pending[0] != nil && m.pending[0].readers == readers })
	playbackResult(t, r.read(t.Context(), ""), 429)
	r.next(0, 4)
	r.post(0, []byte("data"), 200)
	for _, viewer := range pending {
		if playbackResult(t, viewer, 200).Body.String() != "data" {
			t.Fatal("missed coalesced request")
		}
	}
}

func TestPlaybackCacheBounds(t *testing.T) {
	var pool playbackPool
	movies := make([]*playbackStream, 8)
	for i := range movies {
		m := newPlayback(1<<32, "video/mp4")
		movies[i] = m
		m.pool = &pool
		for offset := int64(0); offset < 32*playbackBlockSize; offset += playbackBlockSize {
			part := &playbackDemand{playbackBlock: playbackBlock{offset: offset}, ready: make(chan struct{})}
			m.pending[offset] = part
			m.complete(part, []byte("data"))
		}
		if i == 0 && (pool.cached != playbackCacheSlots || m.slot(0).offset == 0) {
			t.Fatal("range cache did not roll")
		}
	}
	if pool.cached != playbackCacheLimit {
		t.Fatal("global movie cache exceeded its limit", pool.cached)
	}
	for _, m := range movies {
		m.close()
	}
	if pool.cached != 0 {
		t.Fatal("movie buffers retained after end")
	}
}

func TestPlaybackLargeSeek(t *testing.T) {
	const offset = int64(5) << 30
	r := startPlayback(t, offset+5)
	view := r.read(t.Context(), "bytes=-3")
	demand := r.host.send(r.demand(), 0, 200)
	if demand["offset"] != float64(offset) || demand["limit"] != float64(5) {
		t.Fatal("seek did not go directly to the last block", demand)
	}
	api(t, r.h, "POST", r.path+"/"+strconv.FormatInt(offset, 10), r.host.token, []byte("12345"), 200)
	tail := playbackResult(t, view, 206)
	if tail.Body.String() != "345" || tail.Header().Get("Content-Range") != "bytes 5368709122-5368709124/5368709125" {
		t.Fatal("incorrect 64-bit seek", tail.Header())
	}
}

func TestPlaybackDeadlines(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := startPlayback(t, 12)
		start := time.Now()
		idle := r.host.send(r.demand(), 0, 200)
		if len(idle) != 1 || idle["idle"] != true || time.Since(start) != playbackPollTime {
			t.Fatal("incorrect idle poll", idle, time.Since(start))
		}
		view := r.read(t.Context(), "")
		synctest.Wait()
		start = time.Now()
		r.next(0, 12)
		r.next(0, 12)
		if time.Since(start) != playbackLease {
			t.Fatal("a lost response was not retried on time", time.Since(start))
		}
		if res := <-view; res.Code != 504 || time.Since(start) != playbackWait {
			t.Fatal("video did not time out", res.Code, time.Since(start))
		}
		r.post(0, make([]byte, 12), 409)
	})
}

func TestPlaybackShutdown(t *testing.T) {
	s, err := openServer(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(s.db)
	r := joinPlayback(t, s, s.routes(), playbackBlockSize+1)
	done := make(chan struct{})
	go func() {
		s.reapCalls()
		close(done)
	}()
	defer func() {
		select {
		case <-s.shutdown:
		default:
			close(s.shutdown)
		}
		<-done
	}()
	tail := r.read(t.Context(), "bytes=-1")
	r.next(playbackBlockSize, 1)
	r.post(playbackBlockSize, []byte{1}, 200)
	playbackResult(t, tail, 206)
	waiting := r.read(t.Context(), "bytes=0-1")
	r.next(0, playbackBlockSize)
	poll := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		poll <- call(r.h, "POST", watchPath, r.host.token, r.host.request("watch", r.demand(), 0))
	}()
	r.wait(func(m *playbackStream) bool { return m.polls == 1 && m.pool.cached == 1 })
	close(s.shutdown)
	playbackResult(t, waiting, 409)
	playbackResult(t, poll, 409)
	r.wait(func(m *playbackStream) bool {
		return m.pool.active == 0 && m.pool.cached == 0 && m.pending == nil && m.polls == 0
	})
}

type stalledPlayback struct {
	*httptest.ResponseRecorder
	started, interrupted chan struct{}
}

func (w *stalledPlayback) Write(_ []byte) (int, error) {
	close(w.started)
	<-w.interrupted
	return 0, context.Canceled
}

func (w *stalledPlayback) SetWriteDeadline(deadline time.Time) error {
	if !deadline.IsZero() && !deadline.After(time.Now()) {
		close(w.interrupted)
	}
	return nil
}

func TestPlaybackStalledReader(t *testing.T) {
	r := startPlayback(t, 4)
	w := &stalledPlayback{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	req := httptest.NewRequestWithContext(t.Context(), "GET", prefix+r.path, nil)
	req.Header.Set("Authorization", "Bearer "+r.viewer.token)
	done := make(chan struct{})
	go func() {
		r.h.ServeHTTP(w, req)
		close(done)
	}()
	r.next(0, 4)
	r.post(0, []byte("data"), 200)
	select {
	case <-w.started:
	case <-time.After(4 * time.Second):
		t.Fatal("viewer never started reading")
	}
	r.host.send(obj{"op": "stop", "id": r.id}, 0, 200)
	select {
	case <-done:
	case <-time.After(4 * time.Second):
		t.Fatal("stop left the response writer blocked")
	}
}
