package main

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func fixture(t *testing.T) (*server, http.Handler) {
	t.Helper()
	s, err := openServer(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { close(s.shutdown); closeResource(s.db) })
	return s, s.routes()
}

func call(h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	binary, raw := body.([]byte)
	if raw {
		buf.Write(binary)
	} else if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, prefix+path, &buf)
	req.Header.Set("X-Corona-Client", "native")
	if raw {
		req.Header.Set("Content-Type", "application/octet-stream")
	} else {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func api(t *testing.T, h http.Handler, method, path, token string, body any, code int) obj {
	t.Helper()
	res := call(h, method, path, token, body)
	if res.Code != code {
		t.Fatalf("%s %s: got %d instead of %d. %s", method, path, res.Code, code, res.Body.String())
	}
	out := obj{}
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func signup(name, invite string) obj {
	return obj{"name": name, "handle": name, "password": "temporary test phrase", "invite": invite, "space": "Friend group"}
}

func setup(t *testing.T, h http.Handler) string {
	return api(t, h, "POST", "/register", "", signup("owner", ""), 200)["token"].(string)
}

func addMember(t *testing.T, h http.Handler, owner string) string {
	inv := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	return api(t, h, "POST", "/register", "", signup("visitor", inv), 200)["token"].(string)
}

func TestMembership(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	api(t, h, "POST", "/register", "", signup("stranger", ""), 403)
	inv := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	api(t, h, "POST", "/preview", "", obj{"invite": inv}, 200)
	guest := api(t, h, "POST", "/register", "", signup("visitor", inv), 200)["token"].(string)
	api(t, h, "POST", "/register", "", signup("retry", inv), 404)
	api(t, h, "POST", "/spaces/1/invites", guest, obj{}, 403)
	api(t, h, "GET", "/spaces/1/export", guest, nil, 403)
	api(t, h, "POST", "/spaces", guest, obj{"name": "Private"}, 200)
	api(t, h, "GET", "/spaces/2", owner, nil, 403)
	api(t, h, "POST", "/spaces/1/rooms/2/messages", owner, obj{"text": "cross"}, 404)
	api(t, h, "DELETE", "/spaces/1/members/1", guest, nil, 403)
	api(t, h, "DELETE", "/spaces/1/members/1", owner, nil, 409)
	api(t, h, "DELETE", "/spaces/1/members/2", owner, nil, 200)
	api(t, h, "GET", "/spaces/1", guest, nil, 403)
	api(t, h, "POST", "/spaces/1/rooms/1/messages", guest, obj{"text": "no"}, 403)
	api(t, h, "GET", "/spaces/2", guest, nil, 200)
	api(t, h, "POST", "/password", guest, obj{"current": "temporary test phrase", "password": "a second test passphrase"}, 200)
	api(t, h, "POST", "/logout", guest, nil, 200)
	api(t, h, "GET", "/me", guest, nil, 401)
	api(t, h, "POST", "/login", "", signup("visitor", ""), 401)
	api(t, h, "POST", "/login", "", obj{"handle": "VISITOR", "password": "a second test passphrase"}, 200)
}

func TestChat(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	visitor := addMember(t, h, owner)
	path := "/spaces/1/rooms/1/messages"
	msg := obj{"text": "Hello 🎶", "client": "a123"}
	first := api(t, h, "POST", path, visitor, msg, 200)
	repeat := api(t, h, "POST", path, visitor, msg, 200)
	if first["id"] != repeat["id"] || first["client"] != "a123" || repeat["client"] != "a123" {
		t.Fatal("retry must acknowledge the original message with the same sender key")
	}
	for _, query := range []string{"", "?after=0", "?before=3", "?q=hello"} {
		own := api(t, h, "GET", path+query, visitor, nil, 200)["messages"].([]any)
		peer := api(t, h, "GET", path+query, owner, nil, 200)["messages"].([]any)
		if len(own) != 1 || own[0].(obj)["client"] != "a123" || len(peer) != 1 {
			t.Fatal("sender key missing from history", query)
		}
		if _, ok := peer[0].(obj)["client"]; ok {
			t.Fatal("another member received the retry key", query)
		}
	}
	api(t, h, "POST", path, owner, obj{"text": "Good morning", "reply": 1}, 200)
	api(t, h, "POST", "/spaces/1/messages/1/react", owner, obj{"emoji": "👍"}, 200)
	history := api(t, h, "GET", path, owner, nil, 200)["messages"].([]any)
	if len(history) != 2 || len(history[0].(obj)["reactions"].([]any)) != 1 || history[1].(obj)["replyName"] != "visitor" {
		t.Fatal(history)
	}
	api(t, h, "PATCH", "/spaces/1/messages/1", owner, obj{"text": "no"}, 403)
	edit := api(t, h, "PATCH", "/spaces/1/messages/1", visitor, obj{"text": "New version", "previousEdit": 0}, 200)
	api(t, h, "PATCH", "/spaces/1/messages/1", visitor, obj{"text": "Old version", "previousEdit": 0}, 409)
	latest := api(t, h, "GET", path, visitor, nil, 200)["messages"].([]any)[0].(obj)
	if latest["text"] != "New version" || latest["edited"] == nil || edit["edited"] != latest["edited"] {
		t.Fatal("stale edit overwrote the latest version")
	}
	api(t, h, "PATCH", "/spaces/1/messages/1", visitor, obj{"text": "Newer", "previousEdit": latest["edited"]}, 200)
	api(t, h, "PATCH", "/spaces/1/messages/1", visitor, obj{"text": "Welcome"}, 200)
	api(t, h, "POST", "/spaces/1/rooms/1/read", owner, obj{"last": 2}, 200)
	state := api(t, h, "GET", "/spaces/1", owner, nil, 200)
	if state["space"].(obj)["unread"] != float64(0) {
		t.Fatal(state)
	}
	api(t, h, "DELETE", "/spaces/1/messages/1", visitor, nil, 200)
	for i := 0; i < 80; i++ {
		api(t, h, "POST", path, visitor, obj{"text": fmt.Sprintf("Line %d", i)}, 200)
	}
	page := api(t, h, "GET", path, owner, nil, 200)
	if len(page["messages"].([]any)) != 60 || !page["more"].(bool) {
		t.Fatal("missing cursor")
	}
	if len(api(t, h, "GET", path+"?q=line%2079", owner, nil, 200)["messages"].([]any)) != 1 {
		t.Fatal("search")
	}
	if len(api(t, h, "GET", path+"?before=23", owner, nil, 200)["messages"].([]any)) != 21 {
		t.Fatal("earlier messages")
	}
}

func TestReactionSelectionAndRetry(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	peer := addMember(t, h, user)
	const list = "/spaces/1/rooms/1/messages"
	const react = "/spaces/1/messages/1/react"
	api(t, h, "POST", list, user, obj{"text": "Moonrise"}, 200)
	state := func(token, emoji string, active bool) {
		t.Helper()
		result := api(t, h, "POST", react, token, obj{"emoji": emoji, "selected": active}, 200)
		if result["selected"] != active {
			t.Fatal("reaction not confirmed")
		}
	}
	count := func(n int) {
		t.Helper()
		page := api(t, h, "GET", list+"?after=0&before=2", peer, nil, 200)
		items := page["messages"].([]any)[0].(obj)["reactions"].([]any)
		if len(items) != n {
			t.Fatalf("expected %d reactions, got %d", n, len(items))
		}
	}
	state(peer, "❤️", false)
	state(peer, "❤️", true)
	state(peer, "❤️", true)
	count(1)
	state(user, "❤️", true)
	state(peer, "🔥", true)
	state(peer, "❤️", false)
	state(peer, "❤️", false)
	count(2)
	api(t, h, "POST", react, user, obj{"emoji": "❤️"}, 200)
	count(1)
	api(t, h, "POST", react, user, obj{"emoji": "unknown", "selected": true}, 400)
	api(t, h, "POST", react, user, obj{"emoji": "🔥", "selected": "yes"}, 400)
	api(t, h, "DELETE", "/spaces/1/members/2", user, nil, 200)
	api(t, h, "POST", react, peer, obj{"emoji": "🔥", "selected": true}, 403)
}

func TestDriveCalendarAndArchive(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	visitor := addMember(t, h, owner)
	data := []byte("Shared file.\n")
	api(t, h, "POST", "/spaces/1/files?name=plan.txt", visitor, data, 200)
	if body := call(h, "GET", "/spaces/1/files/1", owner, nil).Body.Bytes(); !bytes.Equal(body, data) {
		t.Fatal(string(body))
	}
	api(t, h, "GET", "/spaces/1/files/1", "", nil, 401)
	body := obj{"title": "Walk, coffee; sunrise", "start": millis(), "end": millis() + 3600000, "details": strings.Repeat("свет", 33) + "\nA second line"}
	api(t, h, "POST", "/spaces/1/events", owner, body, 200)
	api(t, h, "POST", "/spaces/1/events/1/rsvp", visitor, obj{"status": "going"}, 200)
	api(t, h, "PUT", "/spaces/1/events/1", visitor, body, 403)
	cal := call(h, "GET", "/spaces/1/events/1/calendar.ics", visitor, nil).Body.String()
	if !strings.Contains(cal, "SUMMARY:Walk\\, coffee\\; sunrise") || !strings.Contains(cal, "END:VCALENDAR") {
		t.Fatal(cal)
	}
	for _, line := range strings.Split(cal, "\r\n") {
		if len(line) > 75 {
			t.Fatal("long calendar line")
		}
	}
	state := api(t, h, "GET", "/spaces/1", owner, nil, 200)
	if len(state["responses"].([]any)) != 2 {
		t.Fatal(state)
	}
	sample := api(t, h, "POST", "/spaces/1/rooms/1/messages", visitor, obj{"text": "Hello", "client": "visitor-retry-key"}, 200)
	arc := call(h, "GET", "/spaces/1/export", owner, nil)
	z, err := zip.NewReader(bytes.NewReader(arc.Body.Bytes()), int64(arc.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(z.File) != 3 || z.File[2].Name != "files/1-plan.txt" {
		t.Fatal(z.File)
	}
	for _, f := range z.File {
		r, _ := f.Open()
		b, _ := io.ReadAll(r)
		closeResource(r)
		if f.Name == "space.json" && (bytes.Contains(b, []byte("salt")) || bytes.Contains(b, []byte("object")) || bytes.Contains(b, []byte("visitor-retry-key"))) {
			t.Fatal("internal fields exported")
		}
	}
	api(t, h, "DELETE", fmt.Sprintf("/spaces/1/messages/%v", sample["id"]), visitor, nil, 200)
	if len(api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)) != 2 {
		t.Fatal("announcements")
	}
	api(t, h, "DELETE", "/spaces/1/files/1", visitor, nil, 200)
	api(t, h, "DELETE", "/spaces/1/events/1", owner, nil, 200)
	if len(api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)) != 0 {
		t.Fatal("stale cards")
	}
}

func TestSingleUse(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	inv := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	var wg sync.WaitGroup
	results := make(chan int, 2)
	for _, n := range []string{"mara", "iris"} {
		wg.Add(1)
		go func() { defer wg.Done(); results <- call(h, "POST", "/register", "", signup(n, inv)).Code }()
	}
	wg.Wait()
	a, b := <-results, <-results
	if a+b != 604 {
		t.Fatal(a, b)
	}
}

func TestRestartAndCookies(t *testing.T) {
	dir := t.TempDir()
	s, err := openServer(dir)
	if err != nil {
		t.Fatal(err)
	}
	s.secure = true
	h := s.routes()
	buf, _ := json.Marshal(signup("test", ""))
	req := httptest.NewRequest(http.MethodPost, prefix+"/register", bytes.NewReader(buf))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || strings.Contains(w.Body.String(), "token") {
		t.Fatal("browser session")
	}
	closeResource(s.db)
	s, err = openServer(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(s.db)
	s.secure = true
	rq := httptest.NewRequest(http.MethodGet, prefix+"/me", nil)
	rq.AddCookie(cookies[0])
	w = httptest.NewRecorder()
	s.routes().ServeHTTP(w, rq)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if _, err := os.Stat(dir + "/corona.db"); err != nil {
		t.Fatal(err)
	}
	_, err = s.db.Exec("UPDATE sessions SET expires=?", time.Now().Add(-1*time.Hour).UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.identity(rq); err == nil {
		t.Fatal("expired session accepted")
	}
}

func TestSeed(t *testing.T) {
	s, h := fixture(t)
	s.demo = true
	if err := s.seed(); err != nil {
		t.Fatal(err)
	}
	var result int
	if err := s.db.QueryRow("PRAGMA foreign_keys").Scan(&result); err != nil || result != 1 {
		t.Fatal("missing relational checks")
	}
	if err := s.db.QueryRow("PRAGMA foreign_key_check").Scan(&result); err != sql.ErrNoRows {
		t.Fatal(err)
	}
	tok := api(t, s.routes(), "POST", "/demo", "", obj{}, 200)["token"].(string)
	st := api(t, h, "GET", "/spaces/1", tok, nil, 200)
	if len(st["members"].([]any)) != 4 {
		t.Fatal(st)
	}
}

func TestLocalizedDemo(t *testing.T) {
	s, _ := fixture(t)
	if err := s.seedIn("ru"); err != nil {
		t.Fatal(err)
	}
	var count int
	for _, query := range []string{
		"SELECT count(*) FROM messages WHERE text LIKE '%хребет%'",
		"SELECT count(*) FROM events WHERE title='Вечерняя фотопрогулка'",
		"SELECT count(*) FROM spaces WHERE name='Afterglow' AND about LIKE '%выдержки%'",
	} {
		if err := s.db.QueryRow(query).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s: count %d (%v)", query, count, err)
		}
	}
}
