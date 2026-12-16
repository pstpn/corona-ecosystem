package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesktopJoin(t *testing.T) {
	s, _ := fixture(t)

	p, err := openNearby(s.dir, "127.0.0.1:0", false)
	if err != nil {
		t.Fatal(err)
	}
	s.pairCode = p.code
	h := s.routes()
	owner := setup(t, h)
	inv := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	s.loopbackOnly = true
	peer := p.serve(h)
	defer closeResource(peer)
	g, err := parseGuest(p.code + "#" + inv)
	if err != nil {
		t.Fatal(err)
	}
	if g.ticket != inv {
		t.Fatal("invite was lost")
	}
	for _, bad := range []string{"https://example.com", "corona://0.0.0.0:123/fake", p.code + "#invalid", strings.Replace(p.code, "127.0.0.1", "example.org", 1)} {
		if _, err = parseGuest(bad); err == nil {
			t.Fatal("accepted invalid pairing address")
		}
	}
	proxy := httptest.NewUnstartedServer(nil)
	proxy.Config.Handler = g.handler(proxy.Listener.Addr().String())
	proxy.Start()
	defer proxy.Close()
	jar, _ := cookiejar.New(nil)
	c := &http.Client{Jar: jar}
	request := func(method, path string, body obj, want int) map[string]any {
		payload, _ := json.Marshal(body)
		r, _ := http.NewRequest(method, proxy.URL+prefix+path, bytes.NewReader(payload))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+owner)
		res, err := c.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer closeResource(res.Body)
		b, _ := io.ReadAll(res.Body)
		if res.StatusCode != want {
			t.Fatalf("%s %d: %s", path, res.StatusCode, b)
		}
		var data map[string]any
		if err := json.Unmarshal(b, &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	request("GET", "/me", nil, 401)
	reg := request("POST", "/register", signup("visitor", inv), 200)
	if _, ok := reg["token"]; ok {
		t.Fatal("bridge exposed bearer token")
	}
	data := request("GET", "/me", nil, 200)
	if data["user"].(obj)["handle"] != "visitor" {
		t.Fatal("wrong session")
	}
	request("POST", "/spaces/1/rooms/1/messages", obj{"text": "Talk across Macs"}, 200)
	request("POST", "/logout", obj{}, 200)
	request("GET", "/me", nil, 401)
}
