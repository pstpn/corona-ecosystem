package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"strconv"
	"strings"
)

// Video providers are isolated frames. The workspace never imports their
// scripts and still limits API requests, file reads and media to this host.
const videoFrames = "https://www.youtube-nocookie.com/embed/ https://player.vimeo.com/video/ https://rutube.ru/play/embed/ https://vkvideo.ru/video_ext.php"
const browserPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; media-src 'self' blob:; frame-src " + videoFrames + "; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"

type request struct {
	w                   http.ResponseWriter
	r                   *http.Request
	uid, sid            int64
	owner, pair, paused bool
}

type endpoint func(request) error

type problem struct {
	code int
	msg  string
}

func (p problem) Error() string { return p.msg }

func fail(status int, msg string) error  { return problem{status, msg} }
func invalid(msg string) error           { return fail(400, msg) }
func forbidden() error                   { return fail(403, "You do not have access to this item.") }
func missing() error                     { return fail(404, "That item no longer exists.") }
func id(r *http.Request, k string) int64 { v, _ := strconv.ParseInt(r.PathValue(k), 10, 64); return v }

func send(w http.ResponseWriter, v any) error {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	return json.NewEncoder(w).Encode(v)
}

func ok(w http.ResponseWriter) error { return send(w, obj{"ok": true}) }

func isJSON(h http.Header) bool {
	typ, _, err := mime.ParseMediaType(h.Get("Content-Type"))
	return err == nil && typ == "application/json"
}

func read(w http.ResponseWriter, r *http.Request, v any) error {
	if !isJSON(r.Header) {
		return fail(415, "Use a JSON request.")
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536))
	if err := dec.Decode(v); err != nil || dec.Decode(new(any)) != io.EOF {
		return invalid("Check the fields and try again.")
	}
	return nil
}

// handleAPI is the common entry point for JSON, file and streaming routes.
// Access checks always run before a handler touches space-specific data.
func (s *server) handleAPI(method, path string, login bool, handle endpoint) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		c := request{w: w, r: r, sid: id(r, "s")}
		if err := s.authorize(&c, method, path, login); err != nil {
			writeProblem(c, path, err)
			return
		}
		if err := handle(c); err != nil {
			writeProblem(c, path, err)
		}
	}
}

func (s *server) authorize(c *request, method, path string, login bool) error {
	if login {
		uid, err := s.identity(c.r)
		if err != nil {
			return err
		}
		c.uid = uid
	}
	if !strings.Contains(path, "{s}") {
		return nil
	}
	if c.sid <= 0 {
		return missing()
	}
	const membership = `
 SELECT s.owner = ? AND d.space IS NULL,
        d.space IS NOT NULL,
        coalesce(d.loPaused OR d.hiPaused, 0)
 FROM spaces s
 JOIN members m ON m.space = s.id
 LEFT JOIN direct d ON d.space = s.id
 WHERE s.id = ? AND m.user = ?`
	err := s.db.QueryRow(membership, c.uid, c.sid, c.uid).Scan(&c.owner, &c.pair, &c.paused)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden()
	}
	if err != nil {
		return err
	}
	if c.paused && !allowedWhilePaused(method, path) {
		return fail(http.StatusConflict, "This conversation is paused.")
	}
	return nil
}

func allowedWhilePaused(method, path string) bool {
	if method == http.MethodGet || method == http.MethodDelete {
		return true
	}
	return strings.HasSuffix(path, "/pause") || strings.HasSuffix(path, "/search") || strings.HasSuffix(path, "/read")
}

func writeProblem(c request, path string, err error) {
	var p problem
	switch {
	case errors.Is(err, sql.ErrNoRows):
		p = problem{http.StatusNotFound, "That item no longer exists."}
	case !errors.As(err, &p):
		if c.r.Context().Err() != nil {
			return
		}
		log.Printf("Request failed on %s: %v", path, err)
		p = problem{http.StatusInternalServerError, "The server could not complete this request."}
	}
	c.w.Header().Set("Content-Type", "application/json")
	c.w.WriteHeader(p.code)
	_ = json.NewEncoder(c.w).Encode(obj{"error": p.msg})
}

func (s *server) protectHTTP(next http.Handler) http.Handler {
	protected := http.NewCrossOriginProtection().Handler(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.loopbackOnly && r.TLS == nil {
			host := r.Host
			if h, _, err := net.SplitHostPort(host); err == nil {
				host = h
			}
			if !net.ParseIP(strings.Trim(host, "[]")).IsLoopback() && !strings.EqualFold(host, "localhost") {
				http.Error(w, "Open this local server by its loopback address.", http.StatusMisdirectedRequest)
				return
			}
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
		h.Set("Content-Security-Policy", browserPolicy)
		protected.ServeHTTP(w, r)
	})
}
