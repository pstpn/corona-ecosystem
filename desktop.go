package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The guest runs the local UI and forwards only the authenticated API to
// the single host and public trust anchor from the out-of-band pairing code.
type guest struct {
	target    *url.URL
	transport *http.Transport
	ticket    string
	cookie    string
	mu        sync.RWMutex
	sessions  map[string]string
}

var guestTicket = regexp.MustCompile("^[A-Za-z0-9_-]{32}$")

func parseGuest(code string) (*guest, error) {
	bad := errors.New("use a complete Nearby code from the server owner")
	if len(code) > 4096 {
		return nil, bad
	}
	u, err := url.Parse(strings.TrimSpace(code))
	if err != nil || u.Scheme != "corona" || u.User != nil || u.RawQuery != "" || u.Opaque != "" {
		return nil, bad
	}
	ip := net.ParseIP(u.Hostname())
	port, err := strconv.Atoi(u.Port())
	if err != nil || port < 1 || port > 65535 || ip.To4() == nil || (!ip.IsPrivate() && !ip.IsLoopback()) || ip.String() != u.Hostname() {
		return nil, bad
	}
	if u.Fragment != "" && !guestTicket.MatchString(u.Fragment) {
		return nil, bad
	}
	der, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(u.Path, "/"))
	if err != nil {
		return nil, bad
	}
	anchor, err := x509.ParseCertificate(der)
	if err != nil || !anchor.IsCA || anchor.CheckSignatureFrom(anchor) != nil {
		return nil, bad
	}
	roots := x509.NewCertPool()
	roots.AddCert(anchor)
	tr := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS13}, ForceAttemptHTTP2: true, TLSHandshakeTimeout: 6 * time.Second, ResponseHeaderTimeout: 35 * time.Second, IdleConnTimeout: 60 * time.Second, DialContext: (&net.Dialer{Timeout: 6 * time.Second}).DialContext}
	return &guest{target: &url.URL{Scheme: "https", Host: u.Host}, transport: tr, ticket: u.Fragment, cookie: "corona_join_" + secret(9), sessions: map[string]string{}}, nil
}

func (g *guest) handler(addr string) http.Handler {
	p := &httputil.ReverseProxy{Transport: g.transport, FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(g.target)
			// Never send cookies or authorizations for another service on localhost.
			pr.Out.Header = make(http.Header)
			for _, k := range []string{"Content-Type", "Range", "If-Range", "Accept"} {
				if value := pr.In.Header.Get(k); value != "" {
					pr.Out.Header.Set(k, value)
				}
			}
			pr.Out.Header.Set("X-Corona-Client", "native")
			if ck, err := pr.In.Cookie(g.cookie); err == nil {
				g.mu.RLock()
				credential := g.sessions[ck.Value]
				g.mu.RUnlock()
				if credential != "" {
					pr.Out.Header.Set("Authorization", "Bearer "+credential)
				}
			}
		},
		ModifyResponse: func(res *http.Response) error {
			if res.StatusCode >= 300 && res.StatusCode < 400 {
				return errors.New("redirect refused")
			}
			headers := make(http.Header)
			for _, key := range []string{"Content-Type", "Content-Length", "Content-Disposition", "Content-Range", "Accept-Ranges"} {
				if v := res.Header.Get(key); v != "" {
					headers.Set(key, v)
				}
			}
			res.Header = headers
			headers.Set("Cache-Control", "no-store")
			headers.Set("Content-Security-Policy", "default-src 'none'; sandbox")
			headers.Set("X-Content-Type-Options", "nosniff")
			if res.StatusCode != 200 {
				return nil
			}
			path := res.Request.URL.Path
			if path == prefix+"/login" || path == prefix+"/register" || path == prefix+"/demo" {
				var v map[string]any
				defer res.Body.Close()
				if err := json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&v); err != nil {
					return err
				}
				value, ok := v["token"].(string)
				if !ok || len(value) < 32 {
					return errors.New("no session token")
				}
				cookie := secret(32)
				g.mu.Lock()
				g.sessions[cookie] = value
				g.mu.Unlock()
				headers.Set("Set-Cookie", (&http.Cookie{Name: g.cookie, Value: cookie, HttpOnly: true, Path: "/", SameSite: http.SameSiteStrictMode}).String())
				delete(v, "token")
				b, _ := json.Marshal(v)
				res.Body = io.NopCloser(bytes.NewReader(b))
				res.ContentLength = int64(len(b))
				headers.Set("Content-Length", strconv.Itoa(len(b)))
			} else if path == prefix+"/logout" {
				bearer := strings.TrimPrefix(res.Request.Header.Get("Authorization"), "Bearer ")
				g.mu.Lock()
				for key, v := range g.sessions {
					if v == bearer {
						delete(g.sessions, key)
					}
				}
				g.mu.Unlock()
				headers.Set("Set-Cookie", (&http.Cookie{Name: g.cookie, Path: "/", MaxAge: -1, HttpOnly: true}).String())
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(502)
			_ = send(w, obj{"error": "Cannot reach the paired server. Check Nearby and the host address."})
		}}
	static := website()
	return http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr {
			http.Error(w, "Invalid host.", 421)
			return
		}
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
		if strings.HasPrefix(r.URL.Path, prefix+"/") {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
				http.Error(w, "Use the Corona window.", 403)
				return
			}
			p.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Security-Policy", browserPolicy)
		static.ServeHTTP(w, r)
	}))
}
func connectDesktop() error {
	code, err := io.ReadAll(io.LimitReader(os.Stdin, 4097))
	if err != nil {
		return err
	}
	g, err := parseGuest(string(code))
	if err != nil {
		return err
	}
	defer g.transport.CloseIdleConnections()
	client := &http.Client{Transport: g.transport, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequest("GET", g.target.String()+prefix+"/status", nil)
	req.Header.Set("X-Corona-Client", "native")
	res, err := client.Do(req)
	if err != nil {
		return errors.New("cannot establish a trusted connection to this server")
	}
	var status struct {
		Name       string
		NeedsSetup bool
	}
	err = json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&status)
	res.Body.Close()
	if err != nil || res.StatusCode != 200 || status.Name != "Corona" || status.NeedsSetup {
		return errors.New("ask the host to finish creating the first space")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	address := listener.Addr().String()
	h := &http.Server{Handler: g.handler(address), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 60 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() { <-ctx.Done(); h.Close() }()
	fmt.Printf("Corona %s at http://%s\n", version, address)
	err = h.Serve(listener)
	if !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
