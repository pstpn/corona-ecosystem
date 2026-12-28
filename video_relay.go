package main

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Optional HTTPS CONNECT listener for official video players. The inner
// TLS session belongs to the player. No cookie, URL or media is parsed.
type videoRelay struct {
	app   *server
	port  int
	slots chan struct{}
	dial  func(context.Context, string) (net.Conn, error)
}

var playerDomains = map[string][]string{
	"youtube": {"youtube-nocookie.com", "youtube.com", "googlevideo.com", "ytimg.com", "youtubei.googleapis.com"},
	"vimeo":   {"vimeo.com", "vimeocdn.com"},
	"rutube":  {"rutube.ru", "rutubelist.ru"},
	"vk":      {"vkvideo.ru", "vk.com", "vk.ru", "vkuser.net", "vk-cdn.net"},
}

// An IP certificate may rotate several times during a single server run.
// Keep the last complete pair while the certificate manager updates files.
func relayCertificate(cert, key string, now func() time.Time) (func(*tls.ClientHelloInfo) (*tls.Certificate, error), error) {
	first, err := tls.LoadX509KeyPair(cert, key)
	if err != nil {
		return nil, err
	}
	current := &first
	next := now().Add(time.Minute)
	var mu sync.Mutex
	return func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		mu.Lock()
		defer mu.Unlock()
		if t := now(); !t.Before(next) {
			next = t.Add(time.Minute)
			if pair, err := tls.LoadX509KeyPair(cert, key); err == nil {
				current = &pair
			} else {
				log.Print("Video relay could not reload its certificate. Keeping the last valid pair.")
			}
		}
		return current, nil
	}, nil
}

func (s *server) startVideoRelay(addr, cert, key string) (*http.Server, error) {
	getCertificate, err := relayCertificate(cert, key, time.Now)
	if err != nil {
		return nil, fmt.Errorf("video relay certificate: %w", err)
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	relay := &videoRelay{app: s, port: listener.Addr().(*net.TCPAddr).Port, slots: make(chan struct{}, 96), dial: dialPlayer}
	srv := &http.Server{Handler: relay, ReadHeaderTimeout: 6 * time.Second, IdleTimeout: 10 * time.Second, MaxHeaderBytes: 8192,
		TLSConfig:    &tls.Config{MinVersion: tls.VersionTLS12, GetCertificate: getCertificate, NextProtos: []string{"http/1.1"}},
		TLSNextProto: map[string]func(*http.Server, *tls.Conn, http.Handler){}}
	s.videoRelay = relay
	go func() {
		if err := srv.ServeTLS(listener, "", ""); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fmt.Println("Video relay stopped:", err)
		}
	}()
	return srv, nil
}

func playerHost(kind, name string) bool {
	if len(name) > 253 {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			letter := c >= 'a' && c <= 'z'
			digit := c >= '0' && c <= '9'
			if !letter && !digit && c != '-' {
				return false
			}
		}
	}
	for _, domain := range playerDomains[kind] {
		if name == domain || strings.HasSuffix(name, "."+domain) {
			return true
		}
	}
	return false
}

// Resolve once, reject non-public answers and dial the checked numeric
// address. A DNS change cannot redirect a pending connection into the LAN.
func publicVideoAddress(ip netip.Addr) bool {
	if !ip.Is4() || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, network := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4"} {
		if netip.MustParsePrefix(network).Contains(ip) {
			return false
		}
	}
	return true
}

func (v *videoRelay) authorized(user, password, host string, prior *callWatch) *callWatch {
	raw, id, ok := strings.Cut(user, ".")
	rid, err := strconv.ParseInt(raw, 10, 64)
	if !ok || err != nil || rid <= 0 || id == "" || password == "" {
		return nil
	}
	d := &v.app.calls
	d.mu.Lock()
	defer d.mu.Unlock()
	room := d.rooms[rid]
	if room == nil || room.watch == nil || prior != nil && room.watch != prior {
		return nil
	}
	peer := room.peers[id]
	if peer == nil || peer.User <= 0 || time.Since(peer.last) > callTTL || subtle.ConstantTimeCompare([]byte(password), []byte(peer.videoTicket)) != 1 || !playerHost(room.watch.kind, host) {
		return nil
	}
	return room.watch
}

func (v *videoRelay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, port, err := net.SplitHostPort(r.Host)
	host = strings.ToLower(host)
	if r.Method != http.MethodConnect || r.TLS == nil || err != nil || port != "443" || r.RequestURI != r.Host || r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		http.Error(w, "Unsupported video request", http.StatusBadRequest)
		return
	}
	auth := http.Request{Header: http.Header{"Authorization": {r.Header.Get("Proxy-Authorization")}}}
	user, password, ok := auth.BasicAuth()
	if !ok {
		w.Header().Set("Proxy-Authenticate", `Basic realm="Corona Video"`)
		http.Error(w, "Video ticket required", http.StatusProxyAuthRequired)
		return
	}
	watch := v.authorized(user, password, host, nil)
	if watch == nil {
		http.Error(w, "Inactive video session", http.StatusForbidden)
		return
	}
	select {
	case v.slots <- struct{}{}:
		defer func() { <-v.slots }()
	default:
		http.Error(w, "Busy", http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	upstream, err := v.dial(ctx, host)
	if err != nil {
		http.Error(w, "Video host unavailable", http.StatusBadGateway)
		return
	}
	defer closeResource(upstream)
	if v.authorized(user, password, host, watch) == nil {
		http.Error(w, "Inactive video session", http.StatusForbidden)
		return
	}
	downstream, buf, err := http.NewResponseController(w).Hijack()
	if err != nil {
		return
	}
	defer closeResource(downstream)
	_ = downstream.SetDeadline(time.Time{})
	if _, err = io.WriteString(downstream, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(upstream, buf.Reader); done <- struct{}{} }()
	go func() { _, _ = io.Copy(downstream, upstream); done <- struct{}{} }()
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-done:
			return
		case <-v.app.shutdown:
			return
		case <-tick.C:
			if v.authorized(user, password, host, watch) == nil {
				return
			}
		}
	}
}

func dialPlayer(ctx context.Context, host string) (net.Conn, error) {
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", host+".")
	if err != nil || len(ips) == 0 {
		return nil, errors.New("video host unavailable")
	}
	for _, ip := range ips {
		if !publicVideoAddress(ip) {
			return nil, errors.New("invalid destination")
		}
	}
	return (&net.Dialer{}).DialContext(ctx, "tcp4", net.JoinHostPort(ips[0].String(), "443"))
}
