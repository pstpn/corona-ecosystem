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

func TestMediaRevisionIsScopedToOneSeat(t *testing.T) {
	_, h := fixture(t)
	owner := setup(t, h)
	const path = "/spaces/1/rooms/1/call"
	run := func(data obj) obj { return api(t, h, "POST", path, owner, data, 200) }
	join := func(name string) obj { return run(obj{"action": "join", "device": name}) }
	a, b := join("cam"), join("other")
	if a["mediaRevision"] != float64(0) {
		t.Fatal("missing initial revision")
	}
	update := func(p obj, rev int, active bool) {
		body := obj{"action": "media", "peer": p["peer"], "key": p["key"], "screen": active, "camera": active, "mic": active}
		if rev > 0 {
			body["mediaRevision"] = rev
		}
		run(body)
	}
	// The stop reaches the server first. Its payload is identical to the
	// original state, but it must still advance this participant's revision.
	update(a, 2, false)
	now := join("cam")
	for _, rev := range []int{1, 2, 0} {
		update(a, rev, true)
	}
	current := join("cam")
	if current["version"] != now["version"] || current["mediaRevision"] != float64(2) {
		t.Fatal("stale capture resurrected")
	}
	update(b, 0, true)
	update(b, 0, false)
	update(b, 1, true)
	latest := join("other")
	if latest["mediaRevision"] != float64(1) {
		t.Fatal("independent peer lost its update")
	}
	for _, item := range latest["peers"].([]any) {
		v := item.(map[string]any)
		if _, ok := v["mediaRevision"]; ok {
			t.Fatal("private revision in roster")
		}
		for _, k := range []string{"mic", "screen", "camera"} {
			if v[k] != (v["id"] == b["peer"]) {
				t.Fatalf("unexpected %s after reordering", k)
			}
		}
	}
	update(a, 3, true)
	if join("cam")["mediaRevision"] != float64(3) {
		t.Fatal("new capture rejected")
	}
	run(obj{"action": "leave", "peer": a["peer"], "key": a["key"]})
	if join("cam")["mediaRevision"] != float64(0) {
		t.Fatal("new seat inherited a revision")
	}
}

func TestCameraDetailDependsOnBothParticipants(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	const path = "/spaces/1/rooms/1/call"
	join := func(device string, capable bool) obj {
		return api(t, h, "POST", path, user, obj{"action": "join", "device": device, "cameraDetail": capable, "screenDetail": true}, 200)
	}
	a, b, c := join("a", true), join("b", true), join("c", false)
	revision := c["version"]
	signal := func(from, to obj, data obj, status int) {
		api(t, h, "POST", path, user, obj{"action": "signal", "peer": from["peer"], "key": from["key"], "to": to["peer"], "data": data}, status)
	}
	full := obj{"cameraDetail": "full"}
	signal(a, b, full, 200)
	signal(a, b, obj{"cameraDetail": "grid"}, 200)
	signal(c, b, full, 400)
	signal(a, c, full, 400)
	signal(a, b, obj{"cameraDetail": "auto"}, 400)
	signal(a, b, obj{"cameraDetail": "grid", "screenDetail": "full"}, 400)
	// A stale covered hint after a movie closes must not reduce quality.
	signal(a, b, obj{"cameraDetail": "covered"}, 200)
	reply := api(t, h, "POST", path, user, obj{"action": "poll", "peer": b["peer"], "key": b["key"]}, 200)
	if reply["version"] != revision || len(reply["signals"].([]any)) != 2 {
		t.Fatal("only two camera requests should reach the sender, without a roster change")
	}
	for _, row := range reply["peers"].([]any) {
		p := row.(obj)
		if p["camera"] != false || p["cameraDetail"] != (p["id"] != c["peer"]) {
			t.Fatal("a view request changed capture or lost the capability")
		}
	}
}
