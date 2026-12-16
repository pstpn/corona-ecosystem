package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const integrationPath = "/spaces/1/integrations"

func TestServerOperations(t *testing.T) {
	s, h := fixture(t)
	for _, p := range []string{"/readyz", "/healthz"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, p, nil))
		if w.Code != 200 || w.Body.String() != "ok\n" {
			t.Fatal(p)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/base.css", nil)
	req.Header.Set("Accept-Encoding", "gzip;q=0")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || w.Header().Get("ETag") == "" {
		t.Fatal(w.Header())
	}
	req.Header.Set("Accept-Encoding", "gzip")
	req.Header.Set("If-None-Match", w.Header().Get("ETag"))
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 304 || w.Body.Len() != 0 {
		t.Fatal(w.Code)
	}
	for _, bad := range []string{"http://insecure.example", "https://example.org/a", "https://example.org/#foo", "https://a@example.org"} {
		if _, err := canonicalURL(bad); err == nil {
			t.Fatal(bad)
		}
	}
	closeResource(s.db)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if w.Code != 503 {
		t.Fatal(w.Code)
	}
}

func TestFeedAndConnectorIsolation(t *testing.T) {
	s, h := fixture(t)
	defer s.searches.close()
	a := setup(t, h)
	b := addMember(t, h, a)
	for _, kind := range []string{"calendar", "github", "mcp"} {
		api(t, h, "POST", integrationPath, b, obj{"kind": kind}, 403)
	}
	api(t, h, "GET", integrationPath, b, nil, 403)
	api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 2}, 200)
	api(t, h, "POST", "/spaces/2/integrations", a, obj{"kind": "calendar"}, 403)
	api(t, h, "POST", "/spaces/2/rooms/2/messages", a, obj{"text": "private exchange"}, 200)
	api(t, h, "POST", "/spaces/1/rooms/1/messages", a, obj{"text": "Open the atlas"}, 200)
	api(t, h, "POST", "/spaces/1/events", a, obj{"title": "Early show", "start": millis() + 20000, "end": millis() + 40000}, 200)
	feed := api(t, h, "POST", integrationPath, a, obj{"kind": "calendar"}, 200)
	path := strings.TrimPrefix(feed["path"].(string), prefix)
	if res := call(h, "GET", path, "", nil); res.Code != 200 || !strings.Contains(res.Body.String(), "Early show") || !strings.Contains(res.Header().Get("Content-Type"), "text/calendar") {
		t.Fatal(res.Code)
	}
	key := api(t, h, "POST", integrationPath, a, obj{"kind": "mcp"}, 200)["token"].(string)
	if strings.Contains(call(h, "GET", integrationPath, a, nil).Body.String(), key) {
		t.Fatal("credential leak")
	}
	api(t, h, "GET", "/me", key, nil, 401)
	api(t, h, "POST", "/connector", a, obj{}, 401)
	api(t, h, "POST", "/connector", key, obj{"name": "corona_messages", "arguments": obj{"room": 2}}, 200)
	for _, bad := range []obj{
		{"name": "write"}, {"name": "corona_search", "arguments": obj{"query": "foo", "space": 2}},
		{"name": "corona_messages", "arguments": obj{"room": 2, "limit": 1000}},
		{"name": "corona_search", "arguments": obj{"query": nil}},
	} {
		api(t, h, "POST", "/connector", key, bad, 400)
	}
	local := httptest.NewServer(h)
	defer local.Close()
	t.Setenv("CORONA_URL", local.URL)
	t.Setenv("CORONA_MCP_TOKEN", key)
	if _, err := newBridge("http://not-local.example", key); err == nil {
		t.Fatal("insecure remote URL")
	}
	data := `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":1,"method":"tools/list"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"corona_search","arguments":{"query":"atlas"}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"corona_messages","arguments":{"room":2}}}
{"jsonrpc":"2.0","id":"a","method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"corona_events","_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"corona_channels"}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"corona_files"}}
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"mutate"}}
{"jsonrpc":"2.0","id":9,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2099-01-01"}}}
`
	var response bytes.Buffer
	if err := serveMCP(strings.NewReader(data), &response); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(response.String()), "\n")
	wants := []string{legacyProtocol, "corona_files", "Open the atlas", "items", "supportedVersions", "Early show", "general", "items", "-32602", "-32022"}
	if len(lines) != len(wants) {
		t.Fatal(response.String())
	}
	for i, s := range lines {
		if !json.Valid([]byte(s)) || !strings.Contains(s, wants[i]) || strings.Contains(s, "private exchange") || strings.Contains(s, key) {
			t.Fatalf("response %d: %s", i, s)
		}
	}
	api(t, h, "DELETE", integrationPath+"/1", b, nil, 403)
	api(t, h, "DELETE", integrationPath+"/1", a, nil, 200)
	api(t, h, "GET", path, "", nil, 404)
	if _, err := s.db.Exec("UPDATE integrations SET expires=0"); err != nil {
		t.Fatal(err)
	}
	api(t, h, "POST", "/connector", key, obj{"name": "corona_channels"}, 401)
}

func TestSignedGitHub(t *testing.T) {
	_, h := fixture(t)
	a := setup(t, h)
	api(t, h, "POST", integrationPath, a, obj{"kind": "github", "label": "group/project", "room": 100}, 404)
	hook := api(t, h, "POST", integrationPath, a, obj{"kind": "github", "label": "group/project", "room": 1}, 200)
	deliver := func(repo, key, delivery string) int {
		body := fmt.Sprintf(`{"repository":{"full_name":%q},"action":"opened","issue":{"title":"Discuss the trip","number":12}}`, repo)
		req := httptest.NewRequest(http.MethodPost, hook["path"].(string), strings.NewReader(body))
		mac := hmac.New(sha256.New, []byte(key))
		mac.Write([]byte(body))
		req.Header.Set("X-GitHub-Delivery", delivery)
		req.Header.Set("X-GitHub-Event", "issues")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w.Code
	}
	secret := hook["secret"].(string)
	if deliver("group/project", "bad", "d1") != 403 || deliver("group/other", secret, "d2") != 403 {
		t.Fatal("invalid deliveries")
	}
	for _, d := range []string{"d1", "d1", "d3"} {
		if deliver("group/project", secret, d) != 200 {
			t.Fatal(d)
		}
	}
	msgs := api(t, h, "GET", "/spaces/1/rooms/1/messages", a, nil, 200)["messages"].([]any)
	if len(msgs) != 1 || msgs[0].(obj)["source"] != "github" || !strings.Contains(msgs[0].(obj)["text"].(string), "/issues/12") {
		t.Fatal(msgs)
	}
	api(t, h, "PATCH", "/spaces/1/messages/1", a, obj{"text": "changed"}, 403)
	api(t, h, "DELETE", integrationPath+"/1", a, nil, 200)
	if deliver("group/project", secret, "d4") != http.StatusNotFound {
		t.Fatal("revoked webhook was accepted")
	}
}

func TestCheckConnectionLink(t *testing.T) {
	_, h := fixture(t)
	service := httptest.NewServer(h)
	defer service.Close()
	for _, path := range []string{"/readyz", "/healthz"} {
		if err := checkReady([]string{service.URL + path}); err != nil {
			t.Fatal(err)
		}
	}
	for _, endpoint := range []string{"/", "/readyz?private=1", "/readyz#code", "/docs"} {
		if err := checkReady([]string{service.URL + endpoint}); err == nil {
			t.Fatal("bad probe accepted")
		}
	}
}
