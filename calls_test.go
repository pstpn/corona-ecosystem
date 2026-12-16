package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCalls(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	visitor := addMember(t, h, owner)
	const path = "/spaces/1/rooms/1/call"
	run := func(key string, v obj, code int) obj { return api(t, h, "POST", path, key, v, code) }
	a := run(owner, obj{"action": "join", "device": "first", "mic": true, "camera": true}, 200)
	if a["peers"].([]any)[0].(obj)["mic"] != true {
		t.Fatal("missing initial media state")
	}
	run(owner, obj{"action": "join", "device": "different-tab"}, 409)
	b := run(visitor, obj{"action": "join", "device": "second"}, 200)
	roster := api(t, h, "GET", "/spaces/1/calls", owner, nil, 200)
	raw, _ := json.Marshal(roster)
	if strings.Contains(string(raw), a["key"].(string)) || len(roster["calls"].([]any)) != 1 {
		t.Fatal("call roster contained private session data")
	}
	run(owner, obj{"action": "signal", "peer": a["peer"], "key": a["key"], "to": b["peer"], "data": obj{"description": obj{"type": "offer", "sdp": "test"}}}, 200)
	poll := obj{"action": "poll", "peer": b["peer"], "key": b["key"]}
	run(owner, poll, 410)
	first := run(visitor, poll, 200)
	if len(first["signals"].([]any)) != 1 {
		t.Fatal("missing signal")
	}
	poll["after"] = 1
	if len(run(visitor, poll, 200)["signals"].([]any)) != 0 {
		t.Fatal("duplicate signal")
	}
	api(t, h, "DELETE", "/spaces/1/members/2", owner, nil, 200)
	run(visitor, poll, 403)
	if len(run(owner, obj{"action": "poll", "peer": a["peer"], "key": a["key"]}, 200)["peers"].([]any)) != 1 {
		t.Fatal("participant was not removed")
	}
	s.calls.mu.Lock()
	s.collectCalls(time.Now().Add(60*time.Second), 0, 0, "")
	s.calls.mu.Unlock()
	if len(api(t, h, "GET", "/spaces/1/calls", owner, nil, 200)["calls"].([]any)) != 0 {
		t.Fatal("disconnected device remained active")
	}
}

func TestCallTransport(t *testing.T) {
	t.Setenv("CORONA_TURN_SECRET", "local-test")
	ice, e := readICE(`[{"urls":["turn:relay.example.test:3478"]}]`)
	if e != nil {
		t.Fatal(e)
	}
	s := server{ice: ice}
	a, b := s.iceFor(1), s.iceFor(2)
	if a[0].Credential == "" || a[0].Credential == b[0].Credential || a[0].Credential == "local-test" || ice[0].Credential != "" {
		t.Fatal("expected scoped ephemeral credentials")
	}
	if _, err := readICE(`[{"urls":["https://invalid"]}]`); err == nil {
		t.Fatal("invalid ICE address")
	}
}

func TestCallCapacityAndLogout(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	tokens := []string{owner}
	for _, name := range []string{"river", "cliff", "willow", "hill", "brook", "sky"} {
		ticket := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
		tokens = append(tokens, api(t, h, "POST", "/register", "", signup(name, ticket), 200)["token"].(string))
	}
	const path = "/spaces/1/rooms/1/call"
	join := obj{"action": "join", "device": "current"}
	for _, key := range tokens[:6] {
		first := api(t, h, "POST", path, key, join, 200)
		again := api(t, h, "POST", path, key, join, 200)
		if first["peer"] != again["peer"] || first["key"] != again["key"] {
			t.Fatal("a retried join must return the same participant")
		}
	}
	api(t, h, "POST", path, tokens[6], join, 409)
	api(t, h, "POST", "/logout", tokens[4], nil, 200)
	joined := api(t, h, "POST", path, tokens[6], join, 200)
	if len(joined["peers"].([]any)) != 6 {
		t.Fatal("a signed-out device should free one place immediately")
	}
}

func TestPrivateCallRosterAndPause(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	visitor := addMember(t, h, owner)
	ticket := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	third := api(t, h, "POST", "/register", "", signup("third", ticket), 200)["token"].(string)
	api(t, h, "POST", "/spaces/1/direct", owner, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	join := obj{"action": "join", "device": "current"}
	api(t, h, "POST", path, owner, join, 200)
	if len(api(t, h, "GET", "/calls", third, nil, 200)["calls"].([]any)) != 0 {
		t.Fatal("a direct call was listed outside the conversation")
	}
	api(t, h, "POST", path, third, join, 403)
	api(t, h, "POST", path, visitor, join, 200)
	api(t, h, "POST", "/spaces/2/pause", visitor, obj{"paused": true}, 200)
	if len(api(t, h, "GET", "/calls", owner, nil, 200)["calls"].([]any)) != 0 {
		t.Fatal("a paused conversation retained a live call")
	}
	api(t, h, "POST", path, owner, join, 409)
	api(t, h, "POST", "/spaces/2/pause", visitor, obj{"paused": false}, 200)
	api(t, h, "POST", path, owner, join, 200)
}

func TestSeparateScreens(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	guest := addMember(t, h, owner)
	const path = "/spaces/1/rooms/1/call"
	for i, token := range []string{owner, guest} {
		a := api(t, h, "POST", path, token, obj{"action": "join", "device": "web", "camera": true, "splitVideo": true}, 200)
		api(t, h, "POST", path, token, obj{"action": "media", "peer": a["peer"], "key": a["key"], "screen": true, "camera": true, "splitVideo": false}, 200)
		result := api(t, h, "POST", path, token, obj{"action": "poll", "peer": a["peer"], "key": a["key"]}, 200)
		list := result["peers"].([]any)
		if len(list) != i+1 {
			t.Fatal("missing participant")
		}
		for _, raw := range list {
			p := raw.(obj)
			if p["splitVideo"] != true || p["camera"] != true || p["screen"] != true {
				t.Fatal("camera and screen must coexist, with capabilities fixed at join")
			}
		}
	}
}
