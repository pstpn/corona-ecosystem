package main

import (
	"bytes"
	"context"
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
	pin       [32]byte
	bookmark  string
	linkSalt  string
	desk      *localDesk
	local     http.Handler
	target    *url.URL
	transport *http.Transport
	ticket    string
	cookie    string
	mu        sync.RWMutex
	sessions  map[string]string
}

var guestTicket = regexp.MustCompile("^[A-Za-z0-9_-]{32}$")
var guestUpload = regexp.MustCompile("^" + prefix + "/spaces/[1-9][0-9]*/files$")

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
			if pr.In.Method == http.MethodPost && guestUpload.MatchString(pr.In.URL.Path) {
				for _, k := range []string{audioDurationHeader, audioWaveformHeader} {
					// Never turn duplicate hints into a valid single value.
					if values := pr.In.Header.Values(k); len(values) == 1 {
						pr.Out.Header.Set(k, values[0])
					}
				}
			}
			pr.Out.Header.Set("X-Corona-Client", "native")
			if ck, err := pr.In.Cookie(g.cookie); err == nil {
				g.mu.RLock()
				credential := g.sessions[ck.Value]
				if g.desk != nil {
					credential = g.openSession(ck.Value)
				}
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
			if g.desk != nil {
				headers.Set("X-Corona-Guest", "1")
			}
			headers.Set("Content-Security-Policy", "default-src 'none'; sandbox")
			headers.Set("X-Content-Type-Options", "nosniff")
			if res.StatusCode != http.StatusOK {
				return nil
			}
			path := res.Request.URL.Path
			if path == prefix+"/login" || path == prefix+"/register" || path == prefix+"/demo" {
				var v map[string]any
				defer closeResource(res.Body)
				if err := json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&v); err != nil {
					return err
				}
				value, ok := v["token"].(string)
				if !ok || len(value) < 32 {
					return errors.New("no session token")
				}
				cookie := secret(32)
				g.mu.Lock()
				if g.desk == nil {
					g.sessions[cookie] = value
				} else {
					cookie = g.sealSession(value)
				}
				g.mu.Unlock()
				loginCookie := &http.Cookie{Name: g.cookie, Value: cookie, HttpOnly: true, Path: "/", SameSite: http.SameSiteStrictMode}
				if g.desk != nil {
					loginCookie.MaxAge = 30 * 24 * 3600
					g.desk.remember(g, v["user"])
				}
				headers.Set("Set-Cookie", loginCookie.String())
				delete(v, "token")
				b, _ := json.Marshal(v)
				res.Body = io.NopCloser(bytes.NewReader(b))
				res.ContentLength = int64(len(b))
				headers.Set("Content-Length", strconv.Itoa(len(b)))
			} else if path == prefix+"/me" && g.desk != nil && res.ContentLength > 0 && res.ContentLength < 256*1024 {
				payload, e := io.ReadAll(res.Body)
				closeResource(res.Body)
				if e != nil {
					return e
				}
				res.Body = io.NopCloser(bytes.NewReader(payload))
				var profile struct {
					Spaces []struct {
						Name string
						Peer int64
					}
				}
				if json.Unmarshal(payload, &profile) == nil {
					for _, sp := range profile.Spaces {
						if sp.Peer == 0 && valid(sp.Name, 64) {
							g.desk.remember(g, obj{"name": sp.Name})
							break
						}
					}
				}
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
			w.WriteHeader(http.StatusBadGateway)
			_ = send(w, obj{"error": "Cannot reach the paired server. Check Nearby and the host address."})
		}}
	static := website()
	return http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr {
			http.Error(w, "Invalid host.", http.StatusMisdirectedRequest)
			return
		}
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			switch r.URL.Path {
			case "/docs", "/docs/":
				guide(w, r)
				return
			case "/openapi.json":
				openAPI(w, r)
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, prefix+"/local/") {
			if g.local == nil {
				http.NotFound(w, r)
				return
			}
			g.local.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, prefix+"/") {
			if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
				http.Error(w, "Use the Corona window.", http.StatusForbidden)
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
	if err = g.check(); err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	address := listener.Addr().String()
	h := &http.Server{Handler: g.handler(address), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 60 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() { <-ctx.Done(); closeResource(h) }()
	fmt.Printf("Corona %s at http://%s\n", version, address)
	err = h.Serve(listener)
	if !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
