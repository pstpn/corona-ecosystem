package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/sideshow/apns2"
)

// No network, provider account or reusable credential is used by these tests.
type providerFixture func(*http.Request) (*http.Response, error)

func (f providerFixture) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func responseForPush(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

func TestPrivatePushConfig(t *testing.T) {
	s, _ := fixture(t)
	path := filepath.Join(t.TempDir(), "test.push.json")
	if createPushConfig([]string{path, "invalid"}) == nil {
		t.Fatal("accepted invalid contact")
	}
	if err := createPushConfig([]string{path, "owner@example.org"}); err != nil {
		t.Fatal(err)
	}
	if createPushConfig([]string{path, "owner@example.org"}) == nil {
		t.Fatal("replaced existing VAPID keys")
	}
	p, err := newPushService(s, path)
	if err != nil {
		t.Fatal(err)
	}
	p.stop()
	if p.publicKey == "" || p.senders["web"] == nil || p.senders["voip"] != nil {
		t.Fatal("wrong providers")
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(path, 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := readPrivateFile(path); err == nil {
			t.Fatal("accepted a public config file")
		}
	}
	if _, err := readPrivateFile("relative.json"); err == nil {
		t.Fatal("accepted a relative config")
	}
	priv, _, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		t.Fatal(err)
	}
	if validVAPID(p.publicKey, priv, "owner@example.org") {
		t.Fatal("mismatched VAPID keys")
	}
	var sub webpush.Subscription
	sub.Keys.P256dh = p.publicKey
	sub.Keys.Auth = base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	sub.Endpoint = "https://web.push.apple.com/endpoint"
	if !validWebSubscription(sub) {
		t.Fatal("valid subscription rejected")
	}
	for _, endpoint := range []string{"http://web.push.apple.com/endpoint", "https://127.0.0.1/push", "https://web.push.apple.com@localhost/test", "https://fcm.googleapis.com/v1/projects/p"} {
		sub.Endpoint = endpoint
		if validWebSubscription(sub) {
			t.Fatal("accepted an invalid endpoint")
		}
	}
}

func TestPushRecipientsAndRevocation(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	other := addMember(t, h, owner)
	s.push = &pushService{senders: map[string]pushSender{}}
	events := make(chan string, 12)
	for _, platform := range []string{"fcm", "apns", "voip"} {
		s.push.senders[platform] = func(_ context.Context, d destination, a alert) (bool, error) {
			events <- a.Kind + "-" + d.platform + "-" + d.device
			return false, nil
		}
	}
	register := func(auth, platform, device string, calls bool) {
		credential := strings.Repeat("a", 22)
		if auth == owner {
			credential = strings.Repeat("b", 22)
		}
		api(t, h, "POST", "/notifications", auth, obj{"platform": platform, "device": device, "language": "en", "token": strings.Repeat("a", 64), "fid": credential, "messages": true, "calls": calls}, 200)
	}
	register(owner, "fcm", "caller-device", true)
	register(other, "fcm", "target-device", true)
	register(other, "apns", "phone-device", true)
	register(other, "voip", "phone-device", true)
	a := alert{Kind: "message", Space: 1, Room: 1, Actor: 1, Expires: millis() + 20000, created: millis()}
	s.push.deliver(t.Context(), s, a)
	want := map[string]bool{"message-fcm-target-device": true, "message-apns-phone-device": true}
	for len(events) > 0 {
		name := <-events
		if !want[name] {
			t.Fatalf("unexpected push: %s", name)
		}
		delete(want, name)
	}
	if len(want) != 0 {
		t.Fatal("missing recipient", want)
	}
	a.Target = 2
	a.Kind = "ring"
	a.ID = "expired"
	s.push.deliver(t.Context(), s, a)
	if len(events) > 0 {
		t.Fatal("stale ring sent")
	}
	register(other, "apns", "phone-device", false)
	var n int
	if err := s.db.QueryRow("SELECT count(*) FROM push_devices WHERE platform='voip'").Scan(&n); err != nil || n != 0 {
		t.Fatal("call opt-out left a PushKit token")
	}
	a.Kind = "end"
	s.push.senders["fcm"] = func(context.Context, destination, alert) (bool, error) { return true, errors.New("unregistered") }
	s.push.deliver(t.Context(), s, a)
	if len(events) != 0 {
		t.Fatal("muted device received a call")
	}
	if err := s.db.QueryRow("SELECT count(*) FROM push_devices WHERE device='target-device'").Scan(&n); err != nil || n != 0 {
		t.Fatal("unregistered device retained")
	}
	stats := api(t, h, "GET", "/server/usage", owner, nil, 200)
	if stats["pushAccepted"] != float64(2) || stats["pushFailed"] != float64(1) {
		t.Fatal("wrong aggregate push metrics")
	}
	api(t, h, "GET", "/server/usage", other, nil, 403)
}

func TestProviderPackets(t *testing.T) {
	a := alert{Kind: "ring", ID: "test-id", Room: 5, Space: 3, Video: true, Actor: 43, Target: 123, Expires: millis() + 30000}
	d := destination{address: strings.Repeat("b", 22), device: "this-test-device"}
	code := http.StatusOK
	client := &http.Client{Transport: providerFixture(func(r *http.Request) (*http.Response, error) {
		defer closeResource(r.Body)
		var payload struct {
			Message struct {
				FID     string
				Token   string
				Data    map[string]string
				Android struct{ Priority, TTL string }
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		m := payload.Message
		if m.FID != d.address || m.Token != "" || m.Android.Priority != "HIGH" || m.Android.TTL == "" || m.Data["kind"] != "ring" || m.Data["id"] != a.ID || m.Data["device"] != d.device || len(m.Data) != 7 {
			t.Fatal("bad FCM payload")
		}
		return responseForPush(code, `{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}`), nil
	})}
	send := firebaseSender(client, "fixture")
	if gone, err := send(t.Context(), d, a); gone || err != nil {
		t.Fatal("rejected valid FCM message", err)
	}
	code = http.StatusNotFound
	if gone, err := send(t.Context(), d, a); !gone || err == nil {
		t.Fatal("expired FCM registration kept")
	}
	code = http.StatusServiceUnavailable
	if gone, err := send(t.Context(), d, a); gone || err == nil {
		t.Fatal("transient errors must preserve the subscription")
	}

	client.Transport = providerFixture(func(r *http.Request) (*http.Response, error) {
		defer closeResource(r.Body)
		var msg struct {
			APS    obj
			Corona map[string]string
		}
		if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
			t.Fatal(err)
		}
		if msg.Corona["id"] != a.ID || msg.Corona["actor"] != "" || msg.Corona["target"] != "" {
			t.Fatal("bad APNs payload")
		}
		if a.Kind == "ring" && (r.Header.Get("apns-topic") != "org.example.app.voip" || r.Header.Get("apns-push-type") != "voip" || r.Header.Get("apns-expiration") != "0") {
			t.Fatal("bad VoIP headers")
		}
		if a.Kind == "end" && (r.Header.Get("apns-topic") != "org.example.app" || r.Header.Get("apns-push-type") != "background" || r.Header.Get("apns-priority") != "5") {
			t.Fatal("bad cancellation headers")
		}
		return responseForPush(http.StatusOK, ""), nil
	})
	apple := appleSender(&apns2.Client{Host: "https://apple.invalid", HTTPClient: client}, "org.example.app")
	for _, kind := range []string{"ring", "end"} {
		a.Kind = kind
		if gone, err := apple(t.Context(), d, a); gone || err != nil {
			t.Fatal("APNs request failed", err)
		}
	}
}

func TestRingDeliveryIsOrdered(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	other := addMember(t, h, owner)
	calls := make(chan alert, 4)
	s.push = &pushService{senders: map[string]pushSender{
		"fcm": func(_ context.Context, _ destination, a alert) (bool, error) { calls <- a; return false, nil },
	}}
	s.push.start(s)
	defer s.push.stop()
	api(t, h, "POST", "/notifications", other, obj{"platform": "fcm", "device": "target-device", "fid": strings.Repeat("a", 22), "language": "en", "calls": true}, 200)
	api(t, h, "POST", "/spaces/1/direct", owner, obj{"user": 2}, 200)
	const path = "/spaces/2/rooms/2/call"
	api(t, h, "POST", path, owner, obj{"action": "join", "device": "test"}, 200)
	next := func() alert {
		select {
		case msg := <-calls:
			return msg
		case <-time.After(3 * time.Second):
			t.Fatal("push timeout")
			return alert{}
		}
	}
	first := next()
	if first.Kind != "ring" || first.Target != 2 || first.ID == "" {
		t.Fatal("wrong call recipient")
	}
	api(t, h, "POST", path, other, obj{"action": "decline", "invite": first.ID}, 200)
	if last := next(); last.Kind != "end" || last.ID != first.ID {
		t.Fatal("call did not end on other devices")
	}
}
