package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestDirect(t *testing.T) {
	_, h := fixture(t)
	a := setup(t, h)
	b := addMember(t, h, a)
	inv := api(t, h, "POST", "/spaces/1/invites", a, obj{}, 200)["invite"].(string)
	other := api(t, h, "POST", "/register", "", signup("colleague", inv), 200)["token"].(string)
	api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 999}, 403)
	pair := api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 2}, 200)
	again := api(t, h, "POST", "/spaces/1/direct", b, obj{"user": 1}, 200)
	if pair["id"] != float64(2) || pair["id"] != again["id"] {
		t.Fatal("expected one fixed pair")
	}
	sp := api(t, h, "GET", "/spaces/2", a, nil, 200)["space"].(obj)
	if sp["name"] != "visitor" || sp["peer"] != float64(2) || sp["owner"] != float64(0) {
		t.Fatal(sp)
	}
	path := "/spaces/2/rooms/2/messages"
	api(t, h, "POST", path, b, obj{"text": "Just for you"}, 200)
	api(t, h, "POST", "/spaces/2/files?name=plan.txt", a, []byte("Pair only"), 200)
	api(t, h, "GET", "/spaces/2/files/1", other, nil, 403)
	api(t, h, "GET", "/spaces/1/files/1", other, nil, 404)
	api(t, h, "GET", path, other, nil, 403)
	api(t, h, "POST", "/spaces/2/invites", a, nil, 403)
	api(t, h, "DELETE", "/spaces/2/members/1", a, nil, 403)
	api(t, h, "POST", "/spaces/2/pause", a, obj{"paused": true}, 200)
	api(t, h, "POST", "/spaces/2/pause", b, obj{"paused": false}, 200)
	api(t, h, "POST", path, b, obj{"text": "not yet"}, 409)
	api(t, h, "POST", "/spaces/2/pause", a, obj{"paused": false}, 200)
	api(t, h, "POST", path, b, obj{"text": "Works again"}, 200)
}

func TestLocalHost(t *testing.T) {
	s, _ := fixture(t)
	s.loopbackOnly = true
	h := s.routes()
	for _, host := range []string{"localhost:7474", "127.0.0.1:7474", "[::1]:7474", "external.example"} {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/status", nil)
		r.Host = host
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, r)
		want := 200
		if host == "external.example" {
			want = 421
		}
		if rr.Code != want {
			t.Fatal(host, rr.Code)
		}
	}
}

type beforeRead struct {
	io.Reader
	before func()
}

func (r *beforeRead) Read(b []byte) (int, error) {
	if r.before != nil {
		r.before()
		r.before = nil
	}
	return r.Reader.Read(b)
}

func TestPauseDuringUpload(t *testing.T) {
	s, h := fixture(t)
	a := setup(t, h)
	b := addMember(t, h, a)
	api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 2}, 200)
	payload := &beforeRead{Reader: strings.NewReader("a partial transfer"), before: func() {
		api(t, h, "POST", "/spaces/2/pause", a, obj{"paused": true}, 200)
	}}
	req := httptest.NewRequest(http.MethodPost, prefix+"/spaces/2/files?name=plan.txt", payload)
	req.Header.Set("Authorization", "Bearer "+b)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("got %d", rec.Code)
	}
	files, err := os.ReadDir(s.object(""))
	if err != nil || len(files) != 0 {
		t.Fatal("discard incomplete upload", files, err)
	}
	if got := api(t, h, "GET", "/spaces/2", b, nil, 200)["files"].([]any); len(got) != 0 {
		t.Fatal(got)
	}
}

func TestTargetedUpdate(t *testing.T) {
	s, _ := fixture(t)
	owner, other := make(chan update, 1), make(chan update, 1)
	s.listeners[owner] = 1
	s.listeners[other] = 2
	s.broadcast(update{Target: 1, Kind: "sharing-on"})
	if len(owner) != 1 || len(other) != 0 {
		t.Fatal("private notification queued for the wrong session")
	}
}
