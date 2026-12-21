package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestCallGuestScope(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	member := addMember(t, h, owner)
	mac := api(t, h, "POST", "/login", "", signup("owner", ""), 200)["token"].(string)
	const path = "/spaces/1/rooms/1/call"
	run := func(token string, who obj, action string, extra obj, status int) obj {
		data := obj{"action": action, "peer": who["peer"], "key": who["key"]}
		for k, v := range extra {
			data[k] = v
		}
		return api(t, h, "POST", path, token, data, status)
	}
	phone := run(owner, nil, "join", obj{"device": "iPhone", "mic": true}, 200)
	other := run(member, nil, "join", obj{"device": "friend"}, 200)
	run(member, other, "link", obj{"minutes": 15}, 403)
	run(owner, phone, "link", obj{"minutes": 0}, 400)
	link := run(owner, phone, "link", obj{"minutes": 15, "approval": true}, 200)
	run(owner, phone, "link", obj{"minutes": 30}, 409)
	linkID := link["host"].(obj)["id"]
	claim := secret(32)
	guest := func(action string, extra obj, status int) obj {
		data := obj{"action": action, "room": 1, "ticket": link["ticket"], "claim": claim, "device": "browser", "name": "Rain"}
		for k, v := range extra {
			data[k] = v
		}
		return api(t, h, "POST", "/call-guest", "", data, status)
	}
	guest("join", nil, 403)
	guest("knock", obj{"room": 2}, 410)
	guest("knock", obj{"ticket": secret(32)}, 410)
	if guest("knock", nil, 200)["admitted"] != false {
		t.Fatal("skipped admission")
	}
	guest("join", nil, 403)
	guest("knock", obj{"claim": secret(32)}, 403)
	run(owner, phone, "admit", obj{"to": "old"}, 410)
	run(member, other, "admit", obj{"to": linkID}, 403)
	if run(member, other, "poll", nil, 200)["host"] != nil {
		t.Fatal("host data leaked")
	}
	run(owner, phone, "admit", obj{"to": linkID}, 200)
	g := guest("join", nil, 200)
	if g["host"] != nil || g["ringEnabled"] != false || g["peer"] != guest("join", nil, 200)["peer"] {
		t.Fatal("unexpected guest identity")
	}
	guest("join", obj{"device": "extra"}, 403)
	keys := obj{"peer": g["peer"], "key": g["key"]}
	for _, action := range []string{"transfer", "link", "ring", "contacts", "admit", "revoke", "route", "dismiss"} {
		guest(action, keys, 403)
	}
	guest("poll", keys, 200)
	guest("signal", obj{"peer": g["peer"], "key": g["key"], "to": other["peer"], "data": obj{"restart": true}}, 200)
	for _, token := range []string{g["key"].(string), claim, link["ticket"].(string)} {
		for _, route := range []string{"/me", "/spaces/1/rooms/1/messages", "/spaces/1/files/1", "/calls"} {
			if res := call(h, "GET", route, token, nil); res.Code != 401 {
				t.Fatalf("guest has access to %s: %d", route, res.Code)
			}
		}
	}
	roster, _ := json.Marshal(api(t, h, "GET", "/calls", owner, nil, 200))
	if strings.Contains(string(roster), link["ticket"].(string)) || strings.Contains(string(roster), claim) {
		t.Fatal("public roster contains guest secrets")
	}
	target := run(mac, nil, "join", obj{"device": "mac"}, 200)
	move := obj{"version": target["version"], "to": phone["peer"]}
	run(member, other, "transfer", move, 409)
	run(mac, target, "transfer", move, 409)
	run(mac, target, "media", obj{"mic": true}, 200)
	run(mac, target, "transfer", move, 409)
	move["version"] = run(owner, phone, "poll", nil, 200)["version"]
	run(mac, target, "transfer", move, 200)
	run(owner, phone, "poll", nil, 410)
	guest("poll", keys, 200)
	run(mac, target, "revoke", obj{"to": linkID}, 200)
	guest("poll", keys, 410)
	guest("join", nil, 410)
	for _, cause := range []string{"expiry", "departure"} {
		link = run(mac, target, "link", obj{"minutes": 60}, 200)
		if guest("knock", nil, 200)["admitted"] != true {
			t.Fatal("automatic admission failed")
		}
		guest("join", nil, 200)
		if cause == "expiry" {
			s.calls.mu.Lock()
			s.calls.rooms[1].link.expires = time.Now().Add(-time.Second)
			s.calls.mu.Unlock()
		} else {
			run(mac, target, "leave", nil, 200)
		}
		guest("join", nil, 410)
	}
	if len(run(member, other, "poll", nil, 200)["peers"].([]any)) != 1 {
		t.Fatal("guest remained after departure")
	}
}
