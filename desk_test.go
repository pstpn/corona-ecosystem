package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Browser-only fixture. Keep the actual opt-in handler and TLS listener,
// substituting a loopback interface so a test never advertises to the LAN.
func TestBrowserSharingFixture(t *testing.T) {
	if os.Getenv("CORONA_BROWSER_FIXTURE") != "1" {
		t.Skip("run via the browser integration check")
	}
	s, _ := fixture(t)
	var err error
	s.loopbackOnly = true
	s.desk, err = newLocalDesk("", "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	defer s.desk.close()
	s.desk.discover = func() []lanChoice { return []lanChoice{{Name: "fixture", IP: "127.0.0.1", Label: "Wi-Fi"}} }
	local := httptest.NewServer(s.routes())
	defer local.Close()
	fmt.Println("Corona fixture at", local.URL)
	_, _ = io.Copy(io.Discard, io.LimitReader(os.Stdin, 1))
}

func TestPhysicalWiFiPreferred(t *testing.T) {
	for _, name := range []string{"utun8", "tun0", "ipsec0", "vpn2", "tap3", "veth0", "br0", "bridge100", "ppp0", "lo0", "awdl0"} {
		if _, ok := physical(name, "", net.FlagUp, net.ParseIP("10.50.0.2")); ok {
			t.Fatalf("offered %s", name)
		}
	}
	for _, flags := range []net.Flags{0, net.FlagUp | net.FlagPointToPoint, net.FlagUp | net.FlagLoopback} {
		if _, ok := physical("en0", "en0", flags, net.ParseIP("192.168.3.15")); ok {
			t.Fatal("point-to-point or down interface")
		}
	}
	a, _ := physical("en0", "en2", net.FlagUp, net.ParseIP("10.50.0.2"))
	b, ok := physical("en2", "en2", net.FlagUp, net.ParseIP("192.168.3.15"))
	if !ok || b.Label != "Wi-Fi" || b.priority >= a.priority {
		t.Fatal("did not prefer system Wi-Fi")
	}
}

func TestLocalGuestAcrossRestart(t *testing.T) {
	host, h := fixture(t)
	owner := setup(t, h)
	p, err := openNearby(host.dir, "127.0.0.1:0", false)
	if err != nil {
		t.Fatal(err)
	}
	host.pairCode = p.code
	peer := p.serve(h)
	defer closeResource(peer)
	invite := api(t, h, "POST", "/spaces/1/invites", owner, obj{}, 200)
	short := invite["mac"].(string)
	raw := invite["invite"].(string)
	long := invite["nearby"].(string)
	if len(short) > 105 || !strings.HasPrefix(short, shortPrefix) || !strings.HasPrefix(long, "corona://") || !strings.HasSuffix(long, "#"+raw) {
		t.Fatal("invalid invite structure")
	}
	for _, str := range []string{long, strings.ReplaceAll(long, "_", "\\_"), short, "Invite\n" + short + "\n", short[:26] + "\n" + short[26:]} {
		g, err := parseGuest(str)
		if err != nil || g.invitation(g.ticket) != short || g.ticket != raw {
			t.Fatalf("unsupported invite, %v", err)
		}
		if err = g.check(); err != nil {
			t.Fatal(err)
		}
		g.transport.CloseIdleConnections()
	}
	for _, str := range []string{short[:len(short)-3], short + "x", "http://127.0.0.1:7474/join#" + raw, raw, "corona://join/xx"} {
		if _, err := parseGuest(str); err == nil {
			t.Fatal("incomplete invitation accepted")
		}
	}
	bad, _ := parseGuest(short)
	bad.pin[0] ^= 1
	wrong, _ := parseGuest(bad.invitation(raw))
	if err = wrong.check(); !errors.Is(err, errTrust) {
		t.Fatal("server without the expected identity was accepted", err)
	}
	jar, _ := cookiejar.New(nil)
	browser := http.Client{Jar: jar}
	post := func(origin, path string, body obj, want int) obj {
		t.Helper()
		payload, _ := json.Marshal(body)
		r, _ := http.NewRequest(http.MethodPost, origin+prefix+path, bytes.NewReader(payload))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Corona-Local", "1")
		r.Header.Set("Origin", origin)
		res, e := browser.Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer closeResource(res.Body)
		data, _ := io.ReadAll(res.Body)
		if res.StatusCode != want {
			t.Fatalf("%s status %d, want %d", path, res.StatusCode, want)
		}
		var answer obj
		if e = json.Unmarshal(data, &answer); e != nil {
			t.Fatal(e)
		}
		return answer
	}
	dir := t.TempDir()
	guest, _ := fixture(t)
	create := func() *httptest.Server {
		guest.loopbackOnly = true
		guest.desk, err = newLocalDesk(dir, "", "", false)
		if err != nil {
			t.Fatal(err)
		}
		return httptest.NewServer(guest.routes())
	}
	local := create()
	opened := post(local.URL, "/local/connect", obj{"code": short}, 200)["url"].(string)
	if !strings.HasSuffix(opened, "/join#"+raw) {
		t.Fatal("lost ticket")
	}
	guestAddress, _, _ := strings.Cut(opened, "/join")
	post(guestAddress, "/preview", obj{"invite": raw}, 200)
	signed := post(guestAddress, "/register", signup("mango", raw), 200)
	if _, ok := signed["token"]; ok {
		t.Fatal("token reached the browser")
	}
	post(guestAddress, "/spaces/1/rooms/1/messages", obj{"text": "First hello"}, 200)
	list := post(local.URL, "/local/recents", obj{}, 200)["recent"].([]any)
	if len(list) != 1 || list[0].(obj)["code"] != nil {
		t.Fatal("expected one safe recent connection")
	}
	recent := list[0].(obj)["id"].(string)
	contents, _ := os.ReadFile(filepath.Join(dir, "recent.json"))
	if bytes.Contains(contents, []byte(raw)) || bytes.Contains(contents, []byte(short)) {
		t.Fatal("ticket persisted")
	}
	local.Close()
	guest.desk.close()
	local = create()
	defer local.Close()
	defer guest.desk.close()
	reopened := post(local.URL, "/local/connect", obj{"id": recent}, 200)["url"].(string)
	post(strings.TrimSuffix(reopened, "/"), "/spaces/1/rooms/1/messages", obj{"text": "Still here"}, 200)
	if len(api(t, h, "GET", "/spaces/1/rooms/1/messages", owner, nil, 200)["messages"].([]any)) != 2 {
		t.Fatal("host did not receive messages")
	}
	post(strings.TrimSuffix(reopened, "/"), "/logout", obj{}, 200)
	post(strings.TrimSuffix(reopened, "/"), "/spaces/1/rooms/1/messages", obj{"text": "signed out"}, 401)
	post(local.URL, "/local/forget", obj{"id": recent}, 200)
	if len(guest.desk.recents()) != 0 {
		t.Fatal("connection not removed")
	}
}

func TestDeskRejectsExternalRequests(t *testing.T) {
	for _, example := range []struct {
		host, remote, origin, site string
		header                     bool
		want                       bool
	}{
		{"127.0.0.1:7474", "127.0.0.1:3570", "http://127.0.0.1:7474", "same-origin", true, true},
		{"127.0.0.1:7474", "127.0.0.1:3570", "http://127.0.0.1:7480", "same-site", true, false},
		{"127.0.0.1:7474", "127.0.0.1:3570", "https://elsewhere.test", "cross-site", true, false},
		{"127.0.0.1:7474", "127.0.0.1:3570", "", "", false, false},
		{"127.0.0.1:7474", "192.168.0.7:3570", "", "", true, false},
		{"test.invalid:7474", "127.0.0.1:3570", "", "", true, false},
	} {
		r := httptest.NewRequest(http.MethodPost, "http://"+example.host+prefix+"/local/connect", nil)
		r.RemoteAddr = example.remote
		r.Header.Set("Origin", example.origin)
		r.Header.Set("Sec-Fetch-Site", example.site)
		r.Header.Set("Content-Type", "application/json")
		if example.header {
			r.Header.Set("X-Corona-Local", "1")
		}
		if validLocalRequest(r) != example.want {
			t.Fatal(example)
		}
	}
}

func TestSharingWhileRunning(t *testing.T) {
	s, h := fixture(t)
	owner := setup(t, h)
	var err error
	s.desk, err = newLocalDesk("", "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	defer s.desk.close()
	s.loopbackOnly = true
	// Only a test fixture binds loopback here. Real requests select a physical interface.
	if e := s.allowSharing("127.0.0.1"); e != nil {
		t.Fatal(e)
	}
	if s.nearbyCode() == "" || s.activeRelay() == nil {
		t.Fatal("missing Wi-Fi connection")
	}
	g, err := parseGuest(s.nearbyCode())
	if err != nil {
		t.Fatal(err)
	}
	if e := g.check(); e != nil {
		t.Fatal(e)
	}
	g.transport.CloseIdleConnections()
	s.desk.stopSharing()
	if s.nearbyCode() != "" || s.activeRelay() != nil {
		t.Fatal("Wi-Fi sharing remained active")
	}
	req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:7474"+prefix+"/spaces/1", nil)
	req.Header.Set("Authorization", "Bearer "+owner)
	browser := httptest.NewRecorder()
	s.routes().ServeHTTP(browser, req)
	if browser.Code != 200 {
		t.Fatal("the local workspace stopped along with Wi-Fi sharing")
	}
}

func TestLocalSharingControl(t *testing.T) {
	s, h := fixture(t)
	user := setup(t, h)
	member := addMember(t, h, user)
	var e error
	s.loopbackOnly = true
	s.desk, e = newLocalDesk("", "", "local-session-key", false)
	if e != nil {
		t.Fatal(e)
	}
	defer s.desk.close()
	found := true
	s.desk.discover = func() []lanChoice {
		if !found {
			return []lanChoice{}
		}
		return []lanChoice{{Name: "fixture", IP: "127.0.0.1", Label: "Wi-Fi"}}
	}
	handler := s.routes()
	request := func(key, action, addr string, want int) obj {
		t.Helper()
		b, _ := json.Marshal(obj{"action": action, "ip": addr})
		r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:7474"+prefix+"/local/sharing", bytes.NewReader(b))
		r.RemoteAddr = "127.0.0.1:54321"
		r.Header.Set("X-Corona-Local", "1")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "http://127.0.0.1:7474")
		r.Header.Set("Authorization", "Bearer "+key)
		if key == "native" {
			r.Header.Set("X-Corona-Control", "local-session-key")
		}
		if key == "wrong-control" {
			r.Header.Set("X-Corona-Control", "unrelated-session")
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, r)
		if res.Code != want {
			t.Fatalf("%s returned %d, want %d", action, res.Code, want)
		}
		var data obj
		if e := json.Unmarshal(res.Body.Bytes(), &data); e != nil {
			t.Fatal(e)
		}
		return data
	}
	request(member, "start", "", 403)
	request("wrong-control", "start", "", 403)
	request(user, "start", "10.33.0.7", 400)
	if request(user, "status", "", 200)["active"] != "" {
		t.Fatal("sharing started unexpectedly")
	}
	if request(user, "start", "", 200)["active"] != "127.0.0.1" {
		t.Fatal("sharing didn't activate")
	}
	browser := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Host = "127.0.0.1:7474"
		handler.ServeHTTP(w, r)
	})
	invite := api(t, browser, "POST", "/spaces/1/invites", user, obj{}, 200)
	g, e := parseGuest(invite["mac"].(string))
	if e != nil {
		t.Fatal(e)
	}
	if e = g.check(); e != nil {
		t.Fatal(e)
	}
	g.transport.CloseIdleConnections()
	request("native", "stop", "", 200)
	if s.nearbyCode() != "" {
		t.Fatal("menu control didn't close sharing")
	}
	if request("native", "start", "", 200)["active"] != "127.0.0.1" {
		t.Fatal("the native network button failed")
	}
	found = false
	if request(user, "status", "", 200)["active"] != "" {
		t.Fatal("served a stale interface")
	}
	request(user, "start", "", 409)
}

func TestSameMachineNetwork(t *testing.T) {
	if os.Getenv("CORONA_SELF_CHECK") != "1" {
		t.Skip("requires a local network")
	}
	d := &localDesk{}
	eligible := d.choices()
	if len(eligible) == 0 {
		t.Skip("no physical LAN interface with a private IPv4 address")
	}
	ip := eligible[0].IP
	p, e := openNearby(t.TempDir(), net.JoinHostPort(ip, "0"), false)
	if e != nil {
		t.Fatal("cannot start temporary self-check")
	}
	// The listener returns only a synthetic status on a request from itself.
	h := p.serve(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		from, _, _ := net.SplitHostPort(r.RemoteAddr)
		if from != ip || r.URL.Path != prefix+"/status" {
			http.NotFound(w, r)
			return
		}
		_ = send(w, obj{"name": "Corona", "needsSetup": false})
	}))
	defer closeResource(h)
	long, e := parseGuest(p.code)
	if e != nil {
		t.Fatal(e)
	}
	compact, e := parseGuest(long.invitation(secret(24)))
	if e != nil {
		t.Fatal(e)
	}
	if e = compact.check(); e != nil {
		t.Fatal(e)
	}
	compact.transport.CloseIdleConnections()
	t.Log("Pinned TLS self-connection succeeded on a physical LAN interface.")
}
