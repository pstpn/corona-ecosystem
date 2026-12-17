package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestServerUsage(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	other := addMember(t, h, owner)
	api(t, h, "POST", "/spaces", other, obj{"name": "Private group"}, 200)
	api(t, h, "POST", "/spaces/1/direct", owner, obj{"user": 2}, 200)
	data := []byte("Private attachment")
	api(t, h, "POST", "/spaces/1/files?name=plan.txt", other, data, 200)
	api(t, h, "POST", "/spaces/1/events", owner, obj{"title": "Project", "start": millis(), "end": millis() + 3600000}, 200)
	path := "/server/usage"
	api(t, h, "GET", path, "", nil, 401)
	api(t, h, "GET", path, other, nil, 403)
	if api(t, h, "GET", "/me", other, nil, 200)["serverUsage"] != false || api(t, h, "GET", "/me", owner, nil, 200)["serverUsage"] != true {
		t.Fatal("wrong capability")
	}
	s.listeners[make(chan update, 2)] = 1
	s.listeners[make(chan update, 2)] = 1
	s.listeners[make(chan update, 2)] = 2
	for _, token := range []string{owner, other} {
		api(t, h, "POST", "/spaces/1/rooms/1/call", token, obj{"action": "join", "device": "client"}, 200)
	}
	got := api(t, h, "GET", path, owner, nil, 200)
	for k, n := range map[string]int{"accounts": 2, "connected": 2, "calls": 1, "participants": 2, "events": 1, "spaces": 2, "files": 1, "uploadBytes": len(data)} {
		if got[k] != float64(n) {
			t.Errorf("%s: want %d, got %v", k, n, got[k])
		}
	}
	if got["databaseBytes"].(float64) <= 0 || got["memoryBytes"].(float64) <= 0 || got["uptimeMs"].(float64) < 0 {
		t.Fatal("resource counters missing")
	}
	res := call(h, "GET", path, owner, nil)
	if res.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("usage must not be cached by clients")
	}
	for _, sensitive := range []string{"Private group", "plan.txt", owner, other, s.dir, "visitor", "Project"} {
		if strings.Contains(res.Body.String(), sensitive) {
			t.Fatal("usage disclosed private content")
		}
	}
	s.usage.sampled = time.Time{}
	api(t, h, "POST", "/spaces", owner, obj{"name": "More"}, 200)
	if api(t, h, "GET", path, owner, nil, 200)["spaces"] != float64(3) {
		t.Fatal("stale totals")
	}
	s.demo = true
	api(t, h, "GET", path, owner, nil, 403)
}

func TestPublicInviteQR(t *testing.T) {
	s, h := fixture(t)
	s.secure = true
	token := setup(t, h)
	req := httptest.NewRequest(http.MethodPost, "https://192.0.2.10:8443/", nil)
	req.Header.Set("Origin", "https://192.0.2.10:8443")
	if s.inviteOrigin(req) != "https://192.0.2.10:8443" {
		t.Fatal("missing same-origin QR")
	}
	req.Header.Set("Origin", "https://wrong.example.org")
	if s.inviteOrigin(req) != "" {
		t.Fatal("a mismatched origin must not be used")
	}
	req.Header.Del("Origin")
	req.Header.Set("X-Forwarded-Host", "wrong.example.org")
	if s.inviteOrigin(req) != "" {
		t.Fatal("forwarded host must not be trusted")
	}
	s.publicURL = "https://chat.example.org"
	got := api(t, h, "POST", "/spaces/1/invites", token, obj{}, 200)
	expected, err := qrImage(s.publicURL + "/join#" + got["invite"].(string))
	if err != nil || got["image"] != expected || got["qrOrigin"] != s.publicURL {
		t.Fatal("QR must contain the same single-use invitation as copy")
	}
	for _, name := range []string{"localhost", "127.0.0.1:7474", "[::1]:7474", "0.0.0.0"} {
		s.publicURL = "https://" + name
		if s.inviteOrigin(req) != "" {
			t.Error("loopback or unspecified QR")
		}
	}
	s.publicURL = "https://chat.example.org"
	s.tunnel = true
	if s.inviteOrigin(req) != "" {
		t.Fatal("private SSH tunnel must not produce a public QR")
	}
	s.tunnel = false
	s.secure = false
	if s.inviteOrigin(req) != "" {
		t.Fatal("plaintext hosts must not produce a public QR")
	}
}
