package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

const choicePath = "/spaces/1/rooms/1/call"

type choiceDevice struct {
	t           *testing.T
	h           http.Handler
	path, token string
	join        obj
}

func joinChoice(t *testing.T, h http.Handler, path, token, name string) choiceDevice {
	t.Helper()
	join := api(t, h, "POST", path, token, obj{"action": "join", "device": name}, 200)
	if _, present := join["choice"]; !present || join["choiceEnabled"] != true {
		t.Fatal("missing choice support on join")
	}
	return choiceDevice{t, h, path, token, join}
}

func (d choiceDevice) body(action string, data obj) obj {
	return obj{"action": action, "key": d.join["key"], "peer": d.join["peer"], "data": data}
}

func (d choiceDevice) send(data obj, status int) obj {
	d.t.Helper()
	out := api(d.t, d.h, "POST", d.path, d.token, d.body("choice", data), status)
	if status == 200 && data["op"] != "files" && data["op"] != "preview" {
		if _, ok := out["choice"]; !ok || out["version"] == nil {
			d.t.Fatal("missing choice or version", out)
		}
	}
	return out
}

func (d choiceDevice) poll() obj {
	d.t.Helper()
	state := api(d.t, d.h, "POST", d.path, d.token, d.body("poll", nil), 200)
	if _, present := state["choice"]; !present || state["choiceEnabled"] != true {
		d.t.Fatal("missing choice support on poll")
	}
	return state
}

func textChoice() obj {
	return obj{"op": "start", "question": "  Когда встречаемся? ", "options": []obj{{"label": "Утром"}, {"label": " Вечером "}}}
}

func TestChoiceBallotsAndPublication(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	otherSession := api(t, h, "POST", "/login", "", signup("visitor", ""), 200)["token"].(string)
	host := joinChoice(t, h, choicePath, owner, "host")
	author := joinChoice(t, h, choicePath, member, "author")
	phone := joinChoice(t, h, choicePath, otherSession, "phone")
	if phone.join["choice"] != nil {
		t.Fatal("expected a fresh call")
	}
	before := phone.poll()["version"]
	q := author.send(textChoice(), 200)["choice"].(obj)
	id := q["id"]
	if q["question"] != "Когда встречаемся?" || q["own"] != true || q["votes"] != float64(0) ||
		q["eligible"] != float64(2) || q["voted"] != float64(0) || q["published"] != false || q["closed"] != false {
		t.Fatal(q)
	}
	host.send(textChoice(), 409)
	api(t, h, "POST", choicePath, otherSession, author.body("choice", obj{"op": "files"}), 410)
	for _, op := range []string{"close", "publish", "clear"} {
		host.send(obj{"op": op, "id": id, "language": "en"}, 403)
	}
	author.send(obj{"op": "publish", "id": id, "language": "en"}, 409)
	for _, n := range []int{-1, 0, 3} {
		host.send(obj{"op": "vote", "id": id, "option": n}, 400)
	}
	vote := obj{"op": "vote", "id": id, "option": 1}
	author.send(vote, 200)
	phone.send(vote, 200)
	vote["option"] = 2
	phone.send(vote, 200)
	retry := author.body("choice", obj{"op": "vote", "id": id, "option": 1})
	retry["version"] = before
	api(t, h, "POST", choicePath, member, retry, 200)
	private := author.poll()["choice"].(obj)
	view := host.poll()["choice"].(obj)
	if len(view) != 9 || view["own"] != false || view["voted"] != float64(0) || view["votes"] != float64(1) ||
		private["voted"] != float64(2) || private["own"] != true || private["votes"] != float64(1) {
		t.Fatal("a ballot leaked or another device counted twice", view, private)
	}
	if _, exists := private["counts"]; exists {
		t.Fatal("author saw counts before closing")
	}
	vote["option"] = 1
	host.send(vote, 200)
	api(t, h, "POST", choicePath, member, author.body("leave", nil), 200)
	closed := phone.send(obj{"op": "close", "id": id}, 200)["choice"].(obj)
	if closed["closed"] != true || closed["votes"] != float64(2) || fmt.Sprint(closed["counts"]) != "[1 1]" {
		t.Fatal("closing did not freeze the result", closed)
	}
	host.send(vote, 409)
	phone.send(obj{"op": "close", "id": id}, 200)
	phone.send(obj{"op": "publish", "id": id, "language": "xx"}, 400)
	const chat = "/spaces/1/rooms/1/messages"
	if len(api(t, h, "GET", chat, owner, nil, 200)["messages"].([]any)) != 0 {
		t.Fatal("closing the choice wrote to chat")
	}

	events := make(chan update, 16)
	s.listenersMu.Lock()
	s.listeners[events] = 1
	s.listenersMu.Unlock()
	publish := obj{"op": "publish", "id": id, "language": "ru"}
	responses := make(chan int, 8)
	for range cap(responses) {
		go func() { responses <- call(h, "POST", choicePath, otherSession, phone.body("choice", publish)).Code }()
	}
	for range cap(responses) {
		if status := <-responses; status != 200 {
			t.Errorf("parallel publication returned %d", status)
		}
	}
	publish["language"] = "en"
	if phone.send(publish, 200)["choice"].(obj)["published"] != true {
		t.Fatal("lost published status")
	}
	if len(events) != 1 || (<-events).Kind != "message" {
		t.Fatal("expected exactly one message notification")
	}
	messages := api(t, h, "GET", chat, owner, nil, 200)["messages"].([]any)
	if len(messages) != 1 || messages[0].(obj)["user"] != float64(2) ||
		messages[0].(obj)["text"] != "Выбор · Когда встречаемся?\n1. Утром — 1\n2. Вечером — 1\nНичья" {
		t.Fatal(messages)
	}
	// A normal chat deletion must not be undone by a late network retry.
	api(t, h, "DELETE", "/spaces/1/messages/1", member, nil, 200)
	phone.send(publish, 200)
	if len(api(t, h, "GET", chat, owner, nil, 200)["messages"].([]any)) != 0 {
		t.Fatal("retry restored a deleted summary")
	}
	if phone.send(obj{"op": "clear", "id": id}, 200)["choice"] != nil || host.poll()["choice"] != nil {
		t.Fatal("stale choice after clearing")
	}
	delayed := phone.body("choice", textChoice())
	delayed["version"] = before
	api(t, h, "POST", choicePath, otherSession, delayed, 409)
	next := phone.send(textChoice(), 200)["choice"].(obj)
	if next["id"] == id {
		t.Fatal("reused a choice ID")
	}
	for _, op := range []string{"vote", "close", "publish", "clear"} {
		phone.send(obj{"op": op, "id": id, "language": "en", "option": 1}, 409)
	}
	api(t, h, "POST", "/logout", otherSession, nil, 200)
	if host.poll()["choice"] != nil {
		t.Fatal("choice survived the author's last session")
	}
}

func TestChoiceValidationAndDepartures(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	host := joinChoice(t, h, choicePath, owner, "host")
	guest := joinChoice(t, h, choicePath, member, "member")
	for _, options := range [][]obj{
		{}, {{"label": "Alone"}}, {{"label": "A"}, {"label": "B"}, {"label": "C"}},
		{{"label": " ДА "}, {"label": "да"}}, {{"label": "A"}, {"label": " "}},
		{{"label": "A"}, {"label": "B\nC"}}, {{"label": strings.Repeat("ё", 81)}, {"label": "B"}},
		{{"file": 1}, {"file": 1}}, {{"file": -1}, {"file": 2}}, {{"file": 1}, {"label": "Text"}},
		{{"file": 1, "label": "fake"}, {"file": 2}},
	} {
		host.send(obj{"op": "start", "question": "Pick", "options": options}, 400)
	}
	for _, question := range []string{" ", "A\nB", strings.Repeat("ё", 161)} {
		data := textChoice()
		data["question"] = question
		host.send(data, 400)
	}
	host.send(obj{"op": "unknown"}, 400)
	host.send(obj{"op": "files", "before": -1}, 400)
	host.send(obj{"op": "files", "filter": strings.Repeat("ф", 201)}, 400)
	first := host.send(textChoice(), 200)["choice"].(obj)
	guest.send(obj{"op": "vote", "id": first["id"], "option": 2}, 200)
	api(t, h, "POST", choicePath, member, guest.body("leave", nil), 200)
	q := host.poll()["choice"].(obj)
	if q["eligible"] != float64(1) || q["votes"] != float64(0) {
		t.Fatal("open ballot survived departure", q)
	}
	guest = joinChoice(t, h, choicePath, member, "again")
	if guest.join["choice"].(obj)["id"] != first["id"] {
		t.Fatal("new member did not receive choice on join")
	}
	guest.send(obj{"op": "vote", "id": first["id"], "option": 2}, 200)
	host.send(obj{"op": "close", "id": first["id"]}, 200)
	api(t, h, "POST", choicePath, member, guest.body("leave", nil), 200)
	q = host.poll()["choice"].(obj)
	if q["eligible"] != float64(2) || q["votes"] != float64(1) || fmt.Sprint(q["counts"]) != "[0 1]" {
		t.Fatal("departure changed closed result", q)
	}
	guest = joinChoice(t, h, choicePath, member, "third")
	s.calls.mu.Lock()
	s.calls.rooms[1].peers[host.join["peer"].(string)].last = time.Now().Add(-callTTL - time.Second)
	s.calls.mu.Unlock()
	if guest.poll()["choice"] != nil {
		t.Fatal("expired owner retained choice")
	}
	host.send(obj{"op": "files"}, 410)
	guest.send(textChoice(), 200)
	host = joinChoice(t, h, choicePath, owner, "again")
	api(t, h, "DELETE", "/spaces/1/members/2", owner, nil, 200)
	guest.send(obj{"op": "files"}, 403)
	if host.poll()["choice"] != nil {
		t.Fatal("revoked owner retained choice")
	}
}

func choicePNG(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, 20, 10))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func choiceJPEG(t *testing.T) []byte {
	t.Helper()
	pic := image.NewGray(image.Rect(0, 0, 1600, 1200))
	for y := 0; y < 600; y++ {
		for x := 0; x < 1600; x++ {
			pic.SetGray(x, y, color.Gray{Y: 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, pic, nil); err != nil {
		t.Fatal(err)
	}
	// A phone held upright. Orientation 6 turns the white top half to the right.
	app := []byte("\xff\xe1\x00\x22Exif\x00\x00II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00")
	out := append([]byte{0xff, 0xd8}, app...)
	return append(out, b.Bytes()[2:]...)
}

func choicePhoto(a, b any) obj {
	return obj{"op": "start", "question": "Which photo?", "options": []obj{{"file": a}, {"file": b}}}
}

func TestChoiceDriveAndGuestPrivacy(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	host := joinChoice(t, h, choicePath, owner, "host")
	friend := joinChoice(t, h, choicePath, member, "visitor")
	api(t, h, "POST", "/spaces", owner, obj{"name": "Private"}, 200)
	upload := func(space int, name string, picture []byte) any {
		t.Helper()
		path := fmt.Sprintf("/spaces/%d/files?name=%s", space, url.QueryEscape(name))
		return api(t, h, "POST", path, owner, picture, 200)["id"]
	}
	pngData := choicePNG(t)
	other := upload(2, "Elsewhere.png", pngData)
	first := upload(1, "СЕВЕР.png", pngData)
	second := upload(1, "South.jpg", choiceJPEG(t))
	text := upload(1, "Not-an-image.png", []byte("plain text"))
	fake := upload(1, "Broken.png", pngData[:12])
	for _, pair := range [][2]uint32{{4032, 3024}, {5000, 3500}, {8193, 10}} {
		crafted := bytes.Clone(pngData)
		binary.BigEndian.PutUint32(crafted[16:], pair[0])
		binary.BigEndian.PutUint32(crafted[20:], pair[1])
		binary.BigEndian.PutUint32(crafted[29:], crc32.ChecksumIEEE(crafted[12:29]))
		if choiceImageHeader(bytes.NewReader(crafted), "image/png") != (pair[0] == 4032) {
			t.Fatal("wrong image limit", pair)
		}
		if pair[0] != 4032 {
			bad := upload(1, "Too-large.png", crafted)
			host.send(obj{"op": "preview", "file": bad}, 400)
		}
	}
	list := friend.send(obj{"op": "files"}, 200)
	files := list["files"].([]any)
	if list["more"] != false || len(files) != 2 || len(files[0].(obj)) != 4 || files[0].(obj)["id"] != second || files[1].(obj)["id"] != first {
		t.Fatal(list)
	}
	filtered := friend.send(obj{"op": "files", "filter": " север "}, 200)["files"].([]any)
	if len(filtered) != 1 || filtered[0].(obj)["id"] != first {
		t.Fatal(filtered)
	}
	for _, bad := range []any{text, fake} {
		friend.send(obj{"op": "preview", "file": bad}, 400)
		friend.send(choicePhoto(bad, first), 400)
	}
	host.send(obj{"op": "preview", "file": other}, 404)
	host.send(choicePhoto(first, other), 404)
	api(t, h, "POST", "/spaces/2/rooms/1/call", owner, host.body("choice", obj{"op": "files"}), 403)
	api(t, h, "POST", choicePath, owner, friend.body("choice", obj{"op": "files"}), 410)
	host.send(obj{"op": "files", "before": 1}, 200)
	preview := func(file any) image.Image {
		t.Helper()
		src := friend.send(obj{"op": "preview", "file": file}, 200)["image"].(string)
		encoded, ok := strings.CutPrefix(src, "data:image/jpeg;base64,")
		raw, err := base64.StdEncoding.DecodeString(encoded)
		if !ok || err != nil || bytes.Contains(raw, []byte("Exif")) {
			t.Fatal("preview exposed source data")
		}
		pic, err := jpeg.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		return pic
	}
	portrait := preview(second)
	left, _, _, _ := portrait.At(40, 40).RGBA()
	right, _, _, _ := portrait.At(920, 40).RGBA()
	if portrait.Bounds() != image.Rect(0, 0, 960, 1280) || left > 500 || right < 64000 {
		t.Fatal("incorrect EXIF orientation", portrait.Bounds(), left, right)
	}
	white := preview(first)
	r, g, b, _ := white.At(0, 0).RGBA()
	if white.Bounds() != image.Rect(0, 0, 20, 10) || min(r, g, b) < 64000 {
		t.Fatal("transparent image was not composited on white")
	}
	q := friend.send(choicePhoto(first, second), 200)["choice"].(obj)
	options := q["options"].([]any)
	if options[0].(obj)["label"] != "СЕВЕР.png" || options[1].(obj)["label"] != "South.jpg" || options[1].(obj)["file"] != second {
		t.Fatal(q)
	}
	link := api(t, h, "POST", choicePath, owner, obj{"action": "link", "peer": host.join["peer"], "key": host.join["key"], "minutes": 15}, 200)
	guest := obj{"action": "knock", "room": 1, "ticket": link["ticket"], "claim": secret(32), "device": "guest", "name": "Rain"}
	api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["action"] = "join"
	joined := api(t, h, "POST", "/call-guest", "", guest, 200)
	guest["peer"], guest["key"] = joined["peer"], joined["key"]
	assertPublic := func(data obj) {
		t.Helper()
		raw, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		for _, value := range []string{"\"choice", "\"file", "\"counts", q["id"].(string), "СЕВЕР.png", "South.jpg", "Which photo?"} {
			if bytes.Contains(raw, []byte(value)) {
				t.Fatalf("public state leaked %q", value)
			}
		}
	}
	assertPublic(joined)
	assertPublic(api(t, h, "GET", "/calls", member, nil, 200))
	guest["action"] = "choice"
	for _, op := range []string{"files", "preview", "start", "vote", "close", "publish", "clear"} {
		guest["data"] = obj{"op": op, "id": q["id"], "file": first, "option": 2, "language": "en"}
		api(t, h, "POST", "/call-guest", "", guest, 403)
		api(t, h, "POST", choicePath, owner, guest, 410)
	}
	host.send(obj{"op": "vote", "id": q["id"], "option": 2}, 200)
	closed := friend.send(obj{"op": "close", "id": q["id"]}, 200)["choice"].(obj)
	if closed["eligible"] != float64(2) {
		t.Fatal("guest counted as voter", closed)
	}
	guest["action"] = "poll"
	assertPublic(api(t, h, "POST", "/call-guest", "", guest, 200))
	friend.send(obj{"op": "publish", "id": q["id"], "language": "en"}, 200)
	chat := api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)
	summary := chat[len(chat)-1].(obj)["text"]
	if summary != "Choice · Which photo?\n1. СЕВЕР.png — 0\n2. South.jpg — 1\nOption 2 won" {
		t.Fatal(summary)
	}
	before := host.poll()["version"].(float64)
	api(t, h, "DELETE", fmt.Sprintf("/spaces/1/files/%.0f", first), owner, nil, 200)
	after := host.poll()
	if after["version"].(float64) <= before || after["choice"] != nil || after["choiceRemoved"] != q["id"] {
		t.Fatal("file deletion retained stale snapshot", after)
	}
	assertPublic(api(t, h, "POST", "/call-guest", "", guest, 200))
	friend.send(obj{"op": "preview", "file": first}, 404)
	friend.send(obj{"op": "publish", "id": q["id"], "language": "en"}, 409)
	host.send(textChoice(), 200)
	if host.poll()["choiceRemoved"] != nil {
		t.Fatal("stale deletion warning")
	}
	objects, err := os.ReadDir(s.object(""))
	if err != nil || len(objects) != 6 {
		t.Fatal("unexpected preview cache", objects, err)
	}
}

func TestChoicePagesAndDirectCalls(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	api(t, h, "POST", "/spaces/1/direct", owner, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	a := joinChoice(t, h, path, owner, "a")
	b := joinChoice(t, h, path, member, "b")
	picture := choicePNG(t)
	for i := range callFilePage + 1 {
		api(t, h, "POST", fmt.Sprintf("/spaces/2/files?name=View%d.png", i), owner, picture, 200)
	}
	page := b.send(obj{"op": "files", "filter": "view"}, 200)
	files := page["files"].([]any)
	if len(files) != callFilePage || page["more"] != true || files[0].(obj)["id"] != float64(callFilePage+1) {
		t.Fatal("first page", page)
	}
	page = b.send(obj{"op": "files", "filter": "view", "before": files[len(files)-1].(obj)["id"]}, 200)
	files = page["files"].([]any)
	if page["more"] != false || len(files) != 1 || files[0].(obj)["id"] != float64(1) {
		t.Fatal("last page", page)
	}
	q := a.send(choicePhoto(1, 2), 200)["choice"].(obj)
	b.send(obj{"op": "vote", "id": q["id"], "option": 1}, 200)
	api(t, h, "POST", "/spaces/2/pause", member, obj{"paused": true}, 200)
	a.send(obj{"op": "close", "id": q["id"]}, 409)
	api(t, h, "POST", "/spaces/2/pause", member, obj{"paused": false}, 200)
	a.send(obj{"op": "preview", "file": 1}, 410)
	a = joinChoice(t, h, path, owner, "a")
	if a.join["choice"] != nil {
		t.Fatal("resumed an old choice")
	}
	a.send(obj{"op": "close", "id": q["id"]}, 409)
}

func TestChoiceSlowPreview(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	a := joinChoice(t, h, choicePath, owner, "a")
	b := joinChoice(t, h, choicePath, member, "b")
	for _, name := range []string{"a", "b"} {
		api(t, h, "POST", "/spaces/1/files?name="+name+".png", owner, choicePNG(t), 200)
	}
	pool := &s.calls.images
	pool.decoder.Lock()
	locked := true
	defer func() {
		if locked {
			pool.decoder.Unlock()
		}
	}()
	// Hold one decoder open across an image start and two previews of the
	// same file. Each waiter must use its own session after the work finishes.
	request := func(d choiceDevice, data obj) <-chan int {
		result := make(chan int, 1)
		go func() { result <- call(h, "POST", d.path, d.token, d.body("choice", data)).Code }()
		return result
	}
	slow := request(a, choicePhoto(1, 2))
	reading := request(a, obj{"op": "preview", "file": 1})
	revoked := request(b, obj{"op": "preview", "file": 1})
	until := time.Now().Add(5 * time.Second)
	for {
		pool.mu.Lock()
		n, jobs := pool.pending, len(pool.jobs)
		pool.mu.Unlock()
		if n == 3 && jobs == 1 {
			break
		}
		if time.Now().After(until) {
			t.Fatalf("requests did not share one decode: %d waiters, %d jobs", n, jobs)
		}
		time.Sleep(time.Millisecond)
	}
	// Signaling, a different round, and membership changes must all proceed.
	api(t, h, "POST", choicePath, owner, a.body("hand", nil), 200)
	id := a.send(textChoice(), 200)["choice"].(obj)["id"]
	a.send(obj{"op": "clear", "id": id}, 200)
	api(t, h, "DELETE", "/spaces/1/members/2", owner, nil, 200)
	pool.decoder.Unlock()
	locked = false
	if got := <-revoked; got != 403 {
		t.Errorf("revoked preview returned %d", got)
	}
	if got := <-reading; got != 200 {
		t.Errorf("authorized preview returned %d", got)
	}
	if got := <-slow; got != 409 {
		t.Errorf("late photo start returned %d", got)
	}
	if a.poll()["choice"] != nil {
		t.Fatal("late start resurrected choice")
	}
	pool.mu.Lock()
	defer pool.mu.Unlock()
	if len(pool.jobs) != 0 || pool.pending != 0 {
		t.Fatal("preview retained after completion")
	}
}
