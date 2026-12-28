package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestVideoRelayCertificateRefresh(t *testing.T) {
	fixture := httptest.NewTLSServer(http.NotFoundHandler())
	defer fixture.Close()
	pair := fixture.TLS.Certificates[0]
	der, err := x509.MarshalPKCS8PrivateKey(pair.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	crt, key := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	write := func(file, kind string, data []byte) {
		t.Helper()
		if err := os.WriteFile(file, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: data}), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(crt, "CERTIFICATE", pair.Certificate[0])
	write(key, "PRIVATE KEY", der)
	now := time.Now()
	read, err := relayCertificate(crt, key, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	first, _ := read(nil)
	write(key, "PRIVATE KEY", nil)
	now = now.Add(time.Minute)
	if actual, _ := read(nil); actual != first {
		t.Fatal("discarded working certificate during renewal")
	}
	write(key, "PRIVATE KEY", der)
	now = now.Add(time.Minute)
	if actual, _ := read(nil); actual == first || actual == nil {
		t.Fatal("did not refresh certificate")
	}
}

func TestVideoRelayScope(t *testing.T) {
	for _, name := range []string{"youtube.com.fake.invalid", "notyoutube.com", "..youtube.com", "foo@youtube.com", "[::1]", "youtube.com:443", "example.com", "vk.com"} {
		if playerHost("youtube", name) {
			t.Fatal(name)
		}
	}
	for kind, name := range map[string]string{"youtube": "rr1.googlevideo.com", "vk": "vkvideo.ru", "rutube": "rutube.ru", "vimeo": "player.vimeo.com"} {
		if !playerHost(kind, name) {
			t.Fatal(name)
		}
	}
	for _, raw := range []string{"0.0.0.1", "127.0.0.1", "10.1.1.1", "192.168.0.1", "169.254.169.254", "::1", "100.64.1.2", "::ffff:127.0.0.1", "198.18.1.1", "192.0.2.3", "240.0.1.8"} {
		if publicVideoAddress(netip.MustParseAddr(raw)) {
			t.Fatal(raw)
		}
	}
}

func TestVideoRelaySession(t *testing.T) {
	app := &server{shutdown: make(chan struct{})}
	viewer := &phone{participant: participant{User: 1, ID: "peer"}, last: time.Now(), videoTicket: secret(32)}
	watch := &callWatch{kind: "youtube"}
	room := &conversation{room: 1, watch: watch, peers: map[string]*phone{"peer": viewer}}
	app.calls.rooms = map[int64]*conversation{1: room}
	relay := &videoRelay{app: app, slots: make(chan struct{}, 1), dial: func(ctx context.Context, host string) (net.Conn, error) {
		a, b := net.Pipe()
		go func() { defer closeResource(b); _, _ = io.Copy(b, b) }()
		return a, nil
	}}
	token := base64.StdEncoding.EncodeToString([]byte("1.peer:" + viewer.videoTicket))
	if relay.authorized("1.peer", "wrong", "youtube.com", nil) != nil {
		t.Fatal("wrong ticket")
	}
	viewer.User = -1
	if relay.authorized("1.peer", viewer.videoTicket, "youtube.com", nil) != nil {
		t.Fatal("guest")
	}
	viewer.User = 1
	srv := httptest.NewTLSServer(relay)
	defer srv.Close()
	call := func(target, ticket string, want int) net.Conn {
		t.Helper()
		cfg := srv.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
		conn, err := tls.Dial("tcp", srv.Listener.Addr().String(), cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { closeResource(conn) })
		if err := conn.SetDeadline(time.Now().Add(6 * time.Second)); err != nil {
			t.Fatal(err)
		}
		head := "CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n"
		if ticket != "" {
			head += "Proxy-Authorization: Basic " + ticket + "\r\n"
		}
		if _, err = io.WriteString(conn, head+"\r\n"); err != nil {
			t.Fatal(err)
		}
		res, err := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: http.MethodConnect})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { closeResource(conn); closeResource(res.Body) })
		if res.StatusCode != want {
			t.Fatalf("expected %d, got %d", want, res.StatusCode)
		}
		return conn
	}
	call("www.youtube.com:443", "", 407)
	call("www.youtube.com:80", token, 400)
	call("www.vimeo.com:443", token, 403)
	conn := call("www.youtube.com:443", token, 200)
	if _, err := io.WriteString(conn, "player"); err != nil {
		t.Fatal(err)
	}
	out := make([]byte, 6)
	if _, err := io.ReadFull(conn, out); err != nil || string(out) != "player" {
		t.Fatal("relay failed", err)
	}
	app.calls.mu.Lock()
	room.watch = nil
	app.calls.mu.Unlock()
	call("www.youtube.com:443", token, 403)
	if _, err := conn.Read(out); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("open after watch ended", err)
	}
}
