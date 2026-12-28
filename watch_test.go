package main

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

const watchPath = "/spaces/1/rooms/1/call"

type watchDevice struct {
	t     *testing.T
	h     http.Handler
	token string
	join  obj
}

func joinWatch(t *testing.T, h http.Handler, token, name string) watchDevice {
	t.Helper()
	join := api(t, h, "POST", watchPath, token, obj{"action": "join", "device": name, "mic": true}, 200)
	if _, ok := join["watch"]; !ok || join["watchEnabled"] != true {
		t.Fatal("missing watch support on join")
	}
	return watchDevice{t, h, token, join}
}

func (d watchDevice) request(action string, data obj, version any) obj {
	return obj{"action": action, "peer": d.join["peer"], "key": d.join["key"], "data": data, "version": version}
}

func (d watchDevice) send(data obj, version any, status int) obj {
	d.t.Helper()
	out := api(d.t, d.h, "POST", watchPath, d.token, d.request("watch", data, version), status)
	if status == 200 && data["op"] != "files" && data["op"] != "next" {
		if _, ok := out["watch"]; !ok || out["version"] == nil {
			d.t.Fatal("missing watch or version", out)
		}
	}
	return out
}

func (d watchDevice) poll() obj {
	d.t.Helper()
	out := api(d.t, d.h, "POST", watchPath, d.token, d.request("poll", nil, 0), 200)
	if _, ok := out["watch"]; !ok || out["watchEnabled"] != true {
		d.t.Fatal("missing watch support on poll")
	}
	return out
}

func watchStart(kind, source string) obj {
	return obj{"op": "start", "kind": kind, "source": source, "position": 0}
}

func watchSync(id any, revision int, position float64, playing bool) obj {
	return obj{"op": "sync", "id": id, "revision": revision, "position": position, "playing": playing}
}

func TestWatchClockAndControl(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	second := api(t, h, "POST", "/login", "", signup("owner", ""), 200)["token"].(string)
	host := joinWatch(t, h, owner, "host")
	if host.join["watch"] != nil {
		t.Fatal("new call retained a viewing session")
	}
	initial := host.join["version"]
	start := watchStart("local", "")
	start["position"] = 7.25
	start["duration"] = 80
	first := host.send(start, initial, 200)
	w := first["watch"].(obj)
	id := w["id"]
	if len(w) != 9 || w["source"] != "" || w["kind"] != "local" || w["position"] != 7.25 || w["duration"] != float64(80) ||
		w["revision"] != float64(0) || w["playing"] != false || w["owner"] != "owner" || w["own"] != true {
		t.Fatal(w)
	}
	friend := joinWatch(t, h, member, "viewer")
	other := joinWatch(t, h, second, "second")
	if friend.join["watch"].(obj)["id"] != id || other.join["watch"].(obj)["own"] != false {
		t.Fatal("another device became a controller on join")
	}
	stop := obj{"op": "stop", "id": id}
	for _, d := range []watchDevice{friend, other} {
		d.send(start, 0, 409)
		d.send(stop, 0, 403)
		d.send(watchSync(id, 1, 8, true), 0, 403)
	}
	api(t, h, "POST", watchPath, owner, other.request("watch", stop, 0), 410)
	host.send(watchStart("youtube", "A_B-1234567"), 0, 409)
	play := host.send(watchSync(id, 3, 10, true), 0, 200)
	if play["watch"].(obj)["playing"] != true {
		t.Fatal(play)
	}
	s.calls.mu.Lock()
	session := s.calls.rooms[1].watch
	session.updated = time.Now().Add(-4 * time.Second)
	s.calls.mu.Unlock()
	state := friend.poll()["watch"].(obj)
	if pos := state["position"].(float64); pos < 14 || pos > 80 || state["own"] != false {
		t.Fatal("server clock did not advance", state)
	}
	for _, data := range []obj{start, watchSync(id, 2, 35, false), watchSync(id, 3, 20, false)} {
		result := host.send(data, initial, 200)
		current := result["watch"].(obj)
		if current["id"] != id || current["playing"] != true || current["revision"] != float64(3) || result["version"] != play["version"] {
			t.Fatal("a retry changed playback", result)
		}
	}
	paused := host.send(watchSync(id, 4, 42.5, false), 0, 200)
	repeat := host.send(watchSync(id, 5, 42.5, false), 0, 200)
	if repeat["version"] != paused["version"] || repeat["watch"].(obj)["revision"] != float64(5) {
		t.Fatal("duplicate pause woke the room or lost the revision", repeat)
	}
	move := other.request("transfer", nil, repeat["version"])
	move["to"] = host.join["peer"]
	api(t, h, "POST", watchPath, second, move, 200)
	host.send(stop, 0, 410)
	acquired := other.poll()["watch"].(obj)
	if acquired["own"] != true || acquired["id"] != id || acquired["position"] != 42.5 || acquired["revision"] != float64(5) {
		t.Fatal("transfer lost the clock", acquired)
	}
	other.send(watchSync(id, 6, 79, true), 0, 200)
	s.calls.mu.Lock()
	session.updated = time.Now().Add(-2 * time.Second)
	s.calls.mu.Unlock()
	endPoll := friend.poll()
	ended := endPoll["watch"].(obj)
	if ended["position"] != float64(80) || ended["playing"] != false {
		t.Fatal(ended)
	}
	// A clock can project the end before the player's ended event arrives.
	// Commit that explicit pause and wake viewers once, even at the same time.
	final := other.send(watchSync(id, 7, 80, false), 0, 200)
	if final["version"].(float64) <= endPoll["version"].(float64) ||
		other.send(watchSync(id, 8, 80, false), 0, 200)["version"] != final["version"] {
		t.Fatal("explicit end did not wake the call exactly once", final)
	}
	stopped := other.send(stop, 0, 200)
	if stopped["watch"] != nil || friend.poll()["watch"] != nil {
		t.Fatal("watch was not stopped")
	}
	for _, stale := range []any{initial, 0, -1} {
		other.send(start, stale, 409)
	}
	unversioned := other.request("watch", start, 0)
	delete(unversioned, "version")
	api(t, h, "POST", watchPath, second, unversioned, 409)
	fresh := other.send(start, stopped["version"], 200)
	retry := other.send(start, stopped["version"], 200)
	nextID := fresh["watch"].(obj)["id"]
	if nextID == id || retry["watch"].(obj)["id"] != nextID || retry["version"] != fresh["version"] {
		t.Fatal("a fresh start must get a new ID and a retry must preserve it")
	}
	other.send(stop, 0, 409)
	other.send(watchSync(id, 999, 1, true), 0, 409)
	host = joinWatch(t, h, owner, "back")
	api(t, h, "POST", watchPath, second, other.request("leave", nil, 0), 200)
	if host.poll()["watch"] != nil {
		t.Fatal("viewing session outlived its controller")
	}
	if len(api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)) != 0 {
		t.Fatal("watching a movie wrote chat messages")
	}
}

func TestWatchPlayingTransfer(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	second := api(t, h, "POST", "/login", "", signup("owner", ""), 200)["token"].(string)
	host := joinWatch(t, h, owner, "host")
	viewer := joinWatch(t, h, member, "viewer")
	phone := joinWatch(t, h, second, "phone")
	id := host.send(watchStart("local", ""), 0, 200)["watch"].(obj)["id"]
	playing := host.send(watchSync(id, 3, 10, true), 0, 200)
	s.calls.mu.Lock()
	s.calls.rooms[1].watch.updated = time.Now().Add(-4 * time.Second)
	s.calls.mu.Unlock()
	move := phone.request("transfer", nil, playing["version"])
	move["to"] = host.join["peer"]
	api(t, h, "POST", watchPath, second, move, 200)
	paused := viewer.poll()["watch"].(obj)
	if paused["id"] != id || paused["position"].(float64) < 14 || paused["own"] != false ||
		paused["playing"] != false || paused["revision"] != float64(4) {
		t.Fatal("transfer did not pause playback at the current position", paused)
	}
	host.send(watchSync(id, 6, 20, true), 0, 410)
	current := phone.send(watchSync(id, 4, 20, true), 0, 200)["watch"].(obj)
	if current["own"] != true || current["playing"] != false || current["position"] != paused["position"] {
		t.Fatal("playback advanced without a new command", current)
	}
	phone.send(watchSync(id, 5, 20, true), 0, 200)
	if viewer.poll()["watch"].(obj)["playing"] != true {
		t.Fatal("new controller could not resume playback")
	}
}

func TestWatchTimerUsesOneDeadline(t *testing.T) {
	host := &phone{participant: participant{User: 1}}
	viewer := &phone{participant: participant{User: 2}}
	w := &callWatch{kind: "timer", owner: host}
	v := conversation{watch: w}
	base := time.Now()
	start := true
	at := 90.0
	in := watchInput{Position: &at, Playing: &start, Revision: 1}
	if changed, err := w.sync(in, base); err != nil || !changed {
		t.Fatal(err)
	}
	view := v.watchView(viewer, base.Add(1200*time.Millisecond)).(obj)
	if view["position"] != at || view["countdown"] != 1.8 || view["own"] != false {
		t.Fatal("late arrival should share the remaining countdown", view)
	}
	if changed, err := w.sync(in, base.Add(2*time.Second)); err != nil || changed {
		t.Fatal("retried start reset countdown")
	}
	view = v.watchView(host, base.Add(3500*time.Millisecond)).(obj)
	if view["position"] != 90.5 || view["countdown"] != nil {
		t.Fatal(view)
	}
	start = false
	in.Revision = 2
	if changed, err := w.sync(in, base.Add(4*time.Second)); err != nil || !changed {
		t.Fatal(err)
	}
	start = true
	in.Revision = 3
	if changed, err := w.sync(in, base.Add(5*time.Second)); err != nil || !changed {
		t.Fatal(err)
	}
	w.transfer(viewer, base.Add(6*time.Second))
	view = v.watchView(viewer, base.Add(time.Minute)).(obj)
	if view["playing"] != false || view["countdown"] != nil || view["position"] != at {
		t.Fatal("transfer leaked a scheduled start", view)
	}
}

func TestWatchCoveredDetailIsLinkLocal(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	join := func(device string) watchDevice {
		joined := api(t, h, "POST", watchPath, user, obj{"action": "join", "device": device, "cameraDetail": true, "screenDetail": true}, 200)
		return watchDevice{t, h, user, joined}
	}
	host, viewer, bystander := join("host"), join("viewer"), join("bystander")
	started := host.send(watchStart("timer", ""), 0, 200)
	for _, field := range []string{"screenDetail", "cameraDetail"} {
		msg := viewer.request("signal", obj{field: "covered"}, 0)
		msg["to"] = host.join["peer"]
		api(t, h, "POST", watchPath, user, msg, 200)
	}
	if got := host.poll(); got["version"] != started["version"] || len(got["signals"].([]any)) != 2 {
		t.Fatal("sender lost a hint or the roster changed", got)
	}
	if len(bystander.poll()["signals"].([]any)) != 0 {
		t.Fatal("unrelated connection received hints")
	}
}

func TestWatchSourcesAndRevisions(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	a := joinWatch(t, h, owner, "host")
	for _, pair := range [][2]string{
		{"local", "private.mov"}, {"local", "https://example.test/film"}, {"youtube", "https://example.test/"}, {"youtube", "A_B!1234567"},
		{"youtube", "too-short"}, {"vimeo", "1/2"}, {"vimeo", "0123"}, {"vimeo", "0"}, {"rutube", strings.Repeat("x", 32)},
		{"vk", "-123_0"}, {"vk", "123/456"}, {"vk", "-_1"}, {"drive", "+1"}, {"drive", "01"}, {"drive", "9223372036854775808"}, {"url", ""},
	} {
		a.send(watchStart(pair[0], pair[1]), 0, 400)
	}
	for _, data := range []obj{
		{"op": "start", "kind": "local", "position": 1},
		{"op": "start", "kind": "local", "source": "", "position": 1, "name": "private.mov"},
		{"op": "start", "kind": "local", "source": "", "position": 1, "duration": -1},
		{"op": "start", "kind": "local", "source": "", "position": 1, "duration": 0.5},
		{"op": "start", "kind": "local", "source": "", "position": watchLimit + 1},
		{"op": "start", "kind": "local", "source": "", "position": -1},
		{"op": "start", "kind": "local", "source": "", "position": nil},
		{"op": "start", "kind": "local", "source": "", "position": 0, "playing": true},
	} {
		a.send(data, 0, 400)
	}
	for _, n := range []float64{math.NaN(), math.Inf(1), math.Inf(-1)} {
		in := watchInput{Position: &n}
		if _, _, err := in.times(0); err == nil {
			t.Fatal("non-finite time accepted")
		}
	}
	version := a.join["version"]
	for _, pair := range [][2]string{
		{"youtube", "A_B-1234567"}, {"vimeo", "123456789"}, {"rutube", strings.Repeat("AF", 16)}, {"vk", "-127_108"}, {"vk", "567_123"},
	} {
		reply := a.send(watchStart(pair[0], pair[1]), version, 200)["watch"].(obj)
		source := pair[1]
		if pair[0] == "rutube" {
			source = strings.ToLower(source)
		}
		if reply["source"] != source || reply["duration"] != float64(0) {
			t.Fatal(reply)
		}
		version = a.send(obj{"op": "stop", "id": reply["id"]}, 0, 200)["version"]
	}
	id := a.send(watchStart("local", ""), version, 200)["watch"].(obj)["id"]
	for _, data := range []obj{
		watchSync(id, 0, 0, false), watchSync(id, 1, -1, false), watchSync(id, 1, watchLimit+1, true),
		{"op": "sync", "id": id, "position": 0, "revision": int64(watchMaxRevision), "playing": true},
		{"op": "sync", "id": id, "position": 0, "revision": 1},
		{"op": "sync", "id": id, "position": 1, "revision": 1, "playing": true, "source": "new"},
		{"op": "sync", "id": id, "position": 1, "revision": 1, "playing": true, "duration": 0.2},
	} {
		a.send(data, 0, 400)
	}
	replies := make(chan int, 12)
	for i := range cap(replies) {
		go func() {
			data := watchSync(id, i+1, float64(i+1), false)
			replies <- call(h, "POST", watchPath, owner, a.request("watch", data, 0)).Code
		}()
	}
	for range cap(replies) {
		if status := <-replies; status != 200 {
			t.Errorf("concurrent update returned %d", status)
		}
	}
	last := a.poll()["watch"].(obj)
	if last["revision"] != float64(cap(replies)) || last["position"] != last["revision"] {
		t.Fatal("out-of-order commands rewound the movie", last)
	}
}

func TestWatchDriveAndGuestPrivacy(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	a := joinWatch(t, h, owner, "a")
	b := joinWatch(t, h, member, "b")
	api(t, h, "POST", "/spaces", owner, obj{"name": "Private"}, 200)
	mp4 := []byte("\x00\x00\x00\x10ftypmp42\x00\x00\x00\x00")
	webm := []byte("\x1a\x45\xdf\xa3")
	api(t, h, "POST", "/spaces/2/files?name=elsewhere.mp4", owner, mp4, 200)
	api(t, h, "POST", "/spaces/1/files?name=fake.mp4", owner, []byte("plain text"), 200)
	api(t, h, "POST", "/spaces/1/files?name="+url.QueryEscape("СЕВЕР.mp4"), owner, mp4, 200)
	api(t, h, "POST", "/spaces/1/files?name=south.webm", owner, webm, 200)
	a.send(watchStart("drive", "1"), 0, 404)
	a.send(watchStart("drive", "2"), 0, 404)
	api(t, h, "POST", "/spaces/2/rooms/1/call", owner, a.request("watch", obj{"op": "files"}, 0), 403)
	list := b.send(obj{"op": "files"}, 0, 200)
	files := list["files"].([]any)
	if list["more"] != false || len(files) != 2 || len(files[0].(obj)) != 4 ||
		files[0].(obj)["mime"] != "video/webm" || files[1].(obj)["mime"] != "video/mp4" {
		t.Fatal(list)
	}
	filtered := b.send(obj{"op": "files", "before": 4, "filter": "север"}, 0, 200)["files"].([]any)
	if len(filtered) != 1 || filtered[0].(obj)["id"] != float64(3) {
		t.Fatal(filtered)
	}
	w := b.send(watchStart("drive", "3"), 0, 200)["watch"].(obj)
	if w["displayName"] != "СЕВЕР.mp4" || w["source"] != "3" || w["owner"] != "visitor" {
		t.Fatal(w)
	}
	link := api(t, h, "POST", watchPath, owner, obj{"action": "link", "peer": a.join["peer"], "key": a.join["key"], "minutes": 15}, 200)
	guest := obj{"action": "knock", "room": 1, "ticket": link["ticket"], "claim": secret(32), "device": "guest", "name": "Rain"}
	api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["action"] = "join"
	joined := api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["peer"], guest["key"], guest["action"] = joined["peer"], joined["key"], "poll"
	for _, state := range []obj{joined, api(t, h, "POST", "/call-guest", "", guest, 200), api(t, h, "GET", "/calls", member, nil, 200)} {
		raw, _ := json.Marshal(state)
		for _, marker := range []string{"\"watch", "\"displayName", "\"source", "СЕВЕР.mp4", w["id"].(string)} {
			if bytes.Contains(raw, []byte(marker)) {
				t.Fatalf("guest or roster leaked %q", marker)
			}
		}
	}
	guest["action"] = "watch"
	for _, data := range []obj{{"op": "files"}, watchStart("drive", "4"), watchSync(w["id"], 1, 3, true), {"op": "stop", "id": w["id"]}} {
		guest["data"] = data
		api(t, h, "POST", "/call-guest", "", guest, 403)
		api(t, h, "POST", watchPath, owner, guest, 410)
	}
	api(t, h, "DELETE", "/spaces/1/files/4", owner, nil, 200)
	if a.poll()["watch"].(obj)["id"] != w["id"] {
		t.Fatal("unrelated file interrupted playback")
	}
	api(t, h, "DELETE", "/spaces/1/files/3", owner, nil, 200)
	if a.poll()["watch"] != nil {
		t.Fatal("deleted movie still shared")
	}
	b.send(watchSync(w["id"], 1, 3, true), 0, 409)
	b.send(watchStart("drive", "3"), 0, 404)
	b.send(watchStart("local", ""), 0, 409)
	b.send(watchStart("local", ""), b.poll()["version"], 200)
	api(t, h, "DELETE", "/spaces/1/members/2", owner, nil, 200)
	if a.poll()["watch"] != nil {
		t.Fatal("revoked controller retained the viewing session")
	}
	b.send(obj{"op": "files"}, 0, 403)
}

func TestWatchPendingPollRechecksSession(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	a := joinWatch(t, h, owner, "host")
	b := joinWatch(t, h, member, "viewer")
	start := time.Now()
	result := make(chan int, 1)
	go func() { result <- call(h, "POST", watchPath, member, b.request("poll", nil, b.join["version"])).Code }()
	for {
		s.calls.mu.Lock()
		waiting := !s.calls.rooms[1].peers[b.join["peer"].(string)].last.Before(start)
		s.calls.mu.Unlock()
		if waiting {
			break
		}
		if time.Since(start) > 5*time.Second {
			t.Fatal("poll never reached its wait point")
		}
		time.Sleep(time.Millisecond)
	}
	// A password change invalidates other sessions while a poll may be waiting.
	if _, err := s.db.Exec("DELETE FROM sessions WHERE token=?", digest(member)); err != nil {
		t.Fatal(err)
	}
	a.send(watchStart("youtube", "A_B-1234567"), 0, 200)
	select {
	case status := <-result:
		if status != 403 {
			t.Fatalf("pending poll returned %d after revocation", status)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("watch start did not wake the pending poll")
	}
}

func TestWatchDuringChoicePublication(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	api(t, h, "POST", "/spaces/1/rooms", owner, obj{"name": "studio"}, 200)
	const room = "/spaces/1/rooms/2"
	presenter := joinChoice(t, h, room+"/call", owner, "studio")
	q := presenter.send(textChoice(), 200)["choice"].(obj)
	start := presenter.body("watch", watchStart("local", ""))
	w := api(t, h, "POST", presenter.path, owner, start, 200)["watch"].(obj)
	presenter.send(obj{"op": "vote", "id": q["id"], "option": 1}, 200)
	presenter.send(obj{"op": "close", "id": q["id"]}, 200)

	// A failed chat write must leave the result unpublished and retryable.
	if _, err := s.db.Exec(`CREATE TRIGGER reject_summary BEFORE INSERT ON messages
      BEGIN SELECT RAISE(FAIL,'test write failure'); END`); err != nil {
		t.Fatal(err)
	}
	publish := obj{"op": "publish", "id": q["id"], "language": "en"}
	presenter.send(publish, 500)
	state := presenter.poll()
	if state["choice"].(obj)["published"] != false || state["watch"].(obj)["id"] != w["id"] {
		t.Fatal("failed publication changed call state", state)
	}
	if _, err := s.db.Exec("DROP TRIGGER reject_summary"); err != nil {
		t.Fatal(err)
	}
	presenter.send(publish, 200)
	messages := api(t, h, "GET", room+"/messages", owner, nil, 200)["messages"].([]any)
	if len(messages) != 1 || !strings.HasSuffix(messages[0].(obj)["text"].(string), "Option 1 won") {
		t.Fatal("summary retry failed", messages)
	}
	if len(api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)) != 0 {
		t.Fatal("summary leaked into a different room")
	}
	stop := presenter.body("watch", obj{"op": "stop", "id": w["id"]})
	api(t, h, "POST", presenter.path, owner, stop, 200)
	if presenter.poll()["choice"].(obj)["published"] != true {
		t.Fatal("stopping the movie cleared the choice")
	}
}
