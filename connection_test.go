package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestRotateICEWithoutRestartingCalls(t *testing.T) {
	t.Setenv("CORONA_TURN_SECRET", "local-credential-fixture")
	s, h := fixture(t)
	owner := setup(t, h)
	s.ice = []iceOption{{URLs: []string{"turn:relay.example.test"}}}
	const path = "/spaces/1/rooms/1/call"
	run := func(data obj) obj { return api(t, h, "POST", path, owner, data, 200) }
	first := run(obj{"action": "join", "device": "caller", "switchRoute": true})
	poll := obj{"action": "poll", "peer": first["peer"], "key": first["key"], "iceRevision": first["iceRevision"], "version": -1}
	if first["iceRevision"] != float64(1) || run(poll)["iceServers"] != nil {
		t.Fatal("unnecessary credential churn")
	}
	s.calls.mu.Lock()
	p := s.calls.rooms[1].peers[first["peer"].(string)]
	p.refreshICE = time.Now().Add(-time.Second)
	s.calls.mu.Unlock()
	second := run(poll)
	if second["iceRevision"] != float64(2) || len(second["iceServers"].([]any)) != 1 || second["version"] != first["version"] {
		t.Fatal("rotation changed roster or omitted servers")
	}
	if run(poll)["iceRevision"] != second["iceRevision"] {
		t.Fatal("lost refresh response was not retried")
	}
	poll["iceRevision"] = second["iceRevision"]
	if run(poll)["iceServers"] != nil {
		t.Fatal("acknowledged rotation was sent again")
	}
	data, _ := json.Marshal(api(t, h, "GET", "/calls", owner, nil, 200))
	if strings.Contains(string(data), "credential") || strings.Contains(string(data), "iceServers") {
		t.Fatal("private relay data in roster")
	}
}

func TestStaticTURNUnavailableToGuests(t *testing.T) {
	t.Setenv("CORONA_TURN_SECRET", "")
	s, h := fixture(t)
	owner := setup(t, h)
	s.ice = []iceOption{{URLs: []string{"turn:relay.example.test"}, Username: "member-only", Credential: "example"}}
	const path = "/spaces/1/rooms/1/call"
	host := api(t, h, "POST", path, owner, obj{"action": "join", "device": "first", "switchRoute": true}, 200)
	data := obj{"action": "link", "minutes": 30, "peer": host["peer"], "key": host["key"]}
	s.relayOnly = true
	api(t, h, "POST", path, owner, data, 400)
	s.relayOnly = false
	link := api(t, h, "POST", path, owner, data, 200)
	request := obj{"action": "knock", "room": 1, "ticket": link["ticket"], "claim": secret(32), "name": "Dawn", "device": "guest", "switchRoute": true}
	api(t, h, "POST", "/call-guest", "", request, 200)
	request["action"] = "join"
	reply := api(t, h, "POST", "/call-guest", "", request, 200)
	if len(reply["iceServers"].([]any)) != 0 {
		t.Fatal("static credentials sent to guest")
	}
	for _, row := range reply["peers"].([]any) {
		peer := row.(obj)
		if peer["id"] == reply["peer"] && peer["switchRoute"] != false {
			t.Fatal("a guest without relay access must not negotiate a forced relay")
		}
	}
}

func TestDeclineUpdatesBothCallerDevices(t *testing.T) {
	_, h := fixture(t)
	caller := setup(t, h)
	target := addMember(t, h, caller)
	api(t, h, "POST", "/spaces/1/direct", caller, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	for _, id := range []string{"a", "b"} {
		if api(t, h, "POST", path, caller, obj{"action": "join", "device": id}, 200)["outgoing"] != "ringing" {
			t.Fatal("outgoing status missing")
		}
	}
	live := api(t, h, "GET", "/calls", target, nil, 200)["calls"].([]any)[0].(obj)
	invite := live["incoming"].(obj)["id"]
	api(t, h, "POST", path, target, obj{"action": "decline", "invite": invite}, 200)
	for _, id := range []string{"a", "b"} {
		if api(t, h, "POST", path, caller, obj{"action": "join", "device": id}, 200)["outgoing"] != "declined" {
			t.Fatal("stale ringing state on second device")
		}
	}
}
