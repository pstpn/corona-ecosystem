package main

import (
	"strings"
	"testing"
	"time"
)

func TestDirectRingLifecycle(t *testing.T) {
	s, h := fixture(t)
	caller := setup(t, h)
	receiver := addMember(t, h, caller)
	api(t, h, "POST", "/spaces/1/direct", caller, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	join := obj{"action": "join", "device": "first", "camera": true}
	first := api(t, h, "POST", path, caller, join, 200)
	if first["outgoing"] != "ringing" {
		t.Fatal("expected direct ring")
	}
	live := func(key string) obj { return api(t, h, "GET", "/calls", key, nil, 200)["calls"].([]any)[0].(obj) }
	ring := live(receiver)["incoming"].(obj)
	if ring["video"] != true || ring["name"] != "owner" || live(caller)["incoming"] != nil {
		t.Fatal("ring exposed to wrong user")
	}
	api(t, h, "POST", path, caller, join, 200)
	if live(receiver)["incoming"].(obj)["id"] != ring["id"] {
		t.Fatal("retry rang twice")
	}
	api(t, h, "POST", path, caller, obj{"action": "decline", "invite": ring["id"]}, 410)
	api(t, h, "POST", path, receiver, obj{"action": "decline", "invite": ring["id"]}, 200)
	if live(receiver)["incoming"] != nil {
		t.Fatal("still ringing")
	}
	api(t, h, "POST", path, receiver, obj{"action": "join", "device": "other", "invite": ring["id"]}, 410)
	poll := obj{"action": "poll", "peer": first["peer"], "key": first["key"]}
	if api(t, h, "POST", path, caller, poll, 200)["outgoing"] != "declined" {
		t.Fatal("caller did not see decline")
	}
	api(t, h, "POST", path, caller, obj{"action": "leave", "peer": first["peer"], "key": first["key"]}, 200)
	api(t, h, "POST", path, caller, join, 200)
	if live(receiver)["incoming"] != nil {
		t.Fatal("redial evaded cooldown")
	}
	s.calls.mu.Lock()
	s.collectCalls(time.Now().Add(time.Minute), 0, 0, "")
	s.calls.mu.Unlock()
	api(t, h, "POST", path, caller, join, 200)
	ring = live(receiver)["incoming"].(obj)
	answer := obj{"action": "join", "device": "answer", "invite": ring["id"]}
	accepted := api(t, h, "POST", path, receiver, answer, 200)
	if live(receiver)["incoming"] != nil {
		t.Fatal("answer did not silence other devices")
	}
	if api(t, h, "POST", path, receiver, answer, 200)["peer"] != accepted["peer"] {
		t.Fatal("retried answer changed peer")
	}
	api(t, h, "POST", path, receiver, obj{"action": "join", "device": "late", "invite": ring["id"]}, 410)
	api(t, h, "POST", path, receiver, obj{"action": "join", "device": "second"}, 200)
}

func TestDirectRedialAfterAnswer(t *testing.T) {
	_, h := fixture(t)
	caller := setup(t, h)
	receiver := addMember(t, h, caller)
	api(t, h, "POST", "/spaces/1/direct", caller, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	for attempt := 0; attempt < callLimit; attempt++ {
		phone := api(t, h, "POST", path, caller, obj{"action": "join", "device": "first"}, 200)
		if attempt == callLimit-1 {
			if phone["outgoing"] != "cooldown" {
				t.Fatal("redial quota did not survive successful calls")
			}
			return
		}
		if phone["outgoing"] != "ringing" {
			t.Fatal("a completed call suppressed the next incoming offer")
		}
		other := api(t, h, "POST", path, receiver, obj{"action": "join", "device": "other"}, 200)
		api(t, h, "POST", path, receiver, obj{"action": "leave", "peer": other["peer"], "key": other["key"]}, 200)
		api(t, h, "POST", path, caller, obj{"action": "poll", "peer": phone["peer"], "key": phone["key"]}, 410)
	}
}

func TestCallerHangup(t *testing.T) {
	s, h := fixture(t)
	caller := setup(t, h)
	target := addMember(t, h, caller)
	api(t, h, "POST", "/spaces/1/direct", caller, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	listener := make(chan update, 32)
	s.listenersMu.Lock()
	s.listeners[listener] = 2
	s.listenersMu.Unlock()
	join := func(user, device string) obj {
		return api(t, h, "POST", path, user, obj{"action": "join", "device": device}, 200)
	}
	request := func(user string, who obj, action string, code int) obj {
		return api(t, h, "POST", path, user, obj{"action": action, "peer": who["peer"], "key": who["key"]}, code)
	}
	first := join(caller, "first")
	incoming := api(t, h, "GET", "/calls", target, nil, 200)["calls"].([]any)[0].(obj)["incoming"].(obj)["id"].(string)
	request(caller, first, "leave", 200)
	if len(api(t, h, "GET", "/calls", target, nil, 200)["calls"].([]any)) != 0 {
		t.Fatal("cancelled call still active")
	}
	seen := 0
	for len(listener) > 0 {
		if e := <-listener; e.EndedInvite == incoming && e.Target == 2 {
			seen++
		}
	}
	if seen != 1 {
		t.Fatal("expected one targeted cancellation", seen)
	}
	api(t, h, "POST", path, target, obj{"action": "join", "device": "late", "invite": incoming}, 410)
	s.calls.mu.Lock()
	s.collectCalls(time.Now().Add(time.Minute), 0, 0, "")
	s.calls.mu.Unlock()
	first = join(caller, "first")
	second := join(caller, "second")
	answered := join(target, "target")
	request(caller, first, "leave", 200)
	if len(request(target, answered, "poll", 200)["peers"].([]any)) != 2 {
		t.Fatal("leaving one device ended the other device")
	}
	request(caller, second, "leave", 200)
	request(target, answered, "poll", 410)
	request(target, answered, "keepalive", 410)
	// Ordinary channel calls stay available while somebody remains.
	const channel = "/spaces/1/rooms/1/call"
	group := api(t, h, "POST", channel, caller, obj{"action": "join", "device": "a"}, 200)
	api(t, h, "POST", channel, target, obj{"action": "join", "device": "b"}, 200)
	api(t, h, "POST", channel, caller, obj{"action": "leave", "peer": group["peer"], "key": group["key"]}, 200)
	if len(api(t, h, "GET", "/calls", target, nil, 200)["calls"].([]any)) != 1 {
		t.Fatal("channel closed on first leave")
	}
}

func TestGroupRingsAndMissedCalls(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	target := addMember(t, h, owner)
	ticket := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)["invite"].(string)
	other := api(t, h, "POST", "/register", "", signup("third", ticket), 200)["token"].(string)
	const path = "/spaces/1/rooms/1/call"
	current := func(token string) obj { return api(t, h, "GET", "/calls", token, nil, 200) }
	incoming := func(token string) any { return current(token)["calls"].([]any)[0].(obj)["incoming"] }
	peer := api(t, h, "POST", path, owner, obj{"action": "join", "device": "first"}, 200)
	if incoming(target) != nil || incoming(other) != nil {
		t.Fatal("ordinary channel calls must stay quiet")
	}
	invite := obj{"action": "ring", "peer": peer["peer"], "key": peer["key"], "user": 2}
	api(t, h, "POST", path, other, invite, 410)
	api(t, h, "POST", path, owner, invite, 200)
	api(t, h, "POST", path, owner, invite, 409)
	if incoming(other) != nil {
		t.Fatal("explicit ring leaked")
	}
	ring := incoming(target).(obj)
	api(t, h, "POST", path, owner, obj{"action": "hand", "peer": peer["peer"], "key": peer["key"], "raised": true}, 200)
	if !current(other)["calls"].([]any)[0].(obj)["peers"].([]any)[0].(obj)["raised"].(bool) {
		t.Fatal("missing raised hand")
	}
	s.calls.mu.Lock()
	s.collectCalls(time.Now().Add(ringDuration+time.Second), 0, 0, "")
	s.calls.mu.Unlock()
	if incoming(target) != nil || len(current(target)["missed"].([]any)) != 1 {
		t.Fatal("expired ring not marked missed")
	}
	if len(current(other)["missed"].([]any)) != 0 {
		t.Fatal("missed ring leaked")
	}
	dismiss := obj{"action": "dismiss", "invite": ring["id"]}
	api(t, h, "POST", path, other, dismiss, 404)
	api(t, h, "POST", path, target, dismiss, 200)
	if len(current(target)["missed"].([]any)) != 0 {
		t.Fatal("did not clear missed call")
	}
	invite["user"] = 3
	api(t, h, "POST", path, owner, invite, 200)
	api(t, h, "DELETE", "/spaces/1/members/3", owner, nil, 200)
	api(t, h, "POST", path, owner, invite, 404)
	if len(current(other)["calls"].([]any)) != 0 {
		t.Fatal("removed member can still see calls")
	}
}

func TestNotificationsAreScopedToSessions(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	other := addMember(t, h, owner)
	const path = "/notifications"
	device := obj{"platform": "fcm", "device": "android-test-123", "fid": strings.Repeat("a", 22), "language": "en", "messages": true, "calls": true}
	api(t, h, "POST", path, owner, device, 409)
	s.push = &pushService{senders: map[string]pushSender{"fcm": firebaseSender(providerHTTP, "fixture")}}
	api(t, h, "POST", path, "", device, 401)
	api(t, h, "POST", path, owner, device, 200)
	api(t, h, "POST", path, owner, device, 200)
	check := func(n int) {
		t.Helper()
		var total int
		if err := s.db.QueryRow("SELECT count(*) FROM push_devices").Scan(&total); err != nil || total != n {
			t.Fatalf("subscriptions = %d, %v", total, err)
		}
	}
	check(1)
	api(t, h, "DELETE", path, other, device, 200)
	check(1)
	api(t, h, "DELETE", path, owner, device, 200)
	check(0)
	api(t, h, "POST", path, owner, device, 200)
	api(t, h, "POST", "/logout", owner, obj{}, 200)
	check(0)
}

func TestScreenDetailIsNegotiatedBetweenTwoDevices(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	const path = "/spaces/1/rooms/1/call"
	join := func(device string, capable bool) obj {
		return api(t, h, "POST", path, user, obj{"action": "join", "device": device, "screenDetail": capable}, 200)
	}
	viewer := join("one", true)
	presenter := join("two", true)
	legacy := join("three", false)
	hint := obj{"action": "signal", "peer": viewer["peer"], "key": viewer["key"], "to": presenter["peer"], "data": obj{"screenDetail": "full"}}
	api(t, h, "POST", path, user, hint, 200)
	poll := obj{"action": "poll", "peer": presenter["peer"], "key": presenter["key"]}
	signals := api(t, h, "POST", path, user, poll, 200)["signals"].([]any)
	if len(signals) != 1 || signals[0].(obj)["from"] != viewer["peer"] {
		t.Fatal("missing screen detail request")
	}
	hint["to"] = legacy["peer"]
	api(t, h, "POST", path, user, hint, 400)
	hint["to"] = presenter["peer"]
	hint["data"] = obj{"screenDetail": "unknown"}
	api(t, h, "POST", path, user, hint, 400)
}
