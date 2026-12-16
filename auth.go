package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

func secret(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func digest(raw string) []byte { hash := sha256.Sum256([]byte(raw)); return hash[:] }
func hashPassword(raw string, salt []byte) []byte {
	return argon2.IDKey([]byte(raw), salt, 3, 32*1024, 1, 32)
}

func valid(value string, n int) bool {
	return strings.TrimSpace(value) != "" && utf8.RuneCountInString(value) <= n && utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

var handles = regexp.MustCompile("^[a-z0-9][a-z0-9._-]{2,31}$")

func validPassword(value string) bool {
	return utf8.RuneCountInString(value) >= 10 && len(value) <= 512 && strings.TrimSpace(value) != ""
}

func (s *server) authSlot(r *http.Request) (func(), error) {
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	s.limitMu.Lock()
	now := time.Now()
	limit := now.Add(-time.Minute)
	if len(s.attempts) > 500 {
		for k, v := range s.attempts {
			if len(v) == 0 || v[len(v)-1].Before(limit) {
				delete(s.attempts, k)
			}
		}
	}
	list := s.attempts[host]
	for len(list) > 0 && list[0].Before(limit) {
		list = list[1:]
	}
	if len(list) >= 24 || len(s.attempts) >= 5000 {
		s.limitMu.Unlock()
		return nil, fail(429, "Wait a minute before trying again.")
	}
	s.attempts[host] = append(list, now)
	s.limitMu.Unlock()
	select {
	case s.hashSlots <- struct{}{}:
		return func() { <-s.hashSlots }, nil
	default:
		return nil, fail(429, "Please try again in a moment.")
	}
}

func (s *server) cookieName() string {
	if s.demo {
		return "corona_demo"
	}
	if s.tunnel {
		return "corona_tunnel"
	}
	if s.secure {
		return "__Host-corona"
	}
	return "corona_session"
}

func (s *server) token(r *http.Request) string {
	if v, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		return v
	}
	if cookie, err := r.Cookie(s.cookieName()); err == nil {
		return cookie.Value
	}
	return ""
}

func (s *server) identity(r *http.Request) (int64, error) {
	key := s.token(r)
	if key == "" {
		return 0, fail(401, "Sign in to continue.")
	}
	var uid int64
	err := s.db.QueryRow("SELECT user FROM sessions WHERE token=? AND expires>?", digest(key), millis()).Scan(&uid)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, fail(401, "Sign in to continue.")
	}
	return uid, err
}

func (s *server) session(c request, uid int64) error {
	account, err := one(s.db, "SELECT id,handle,name FROM users WHERE id=?", uid)
	if err != nil {
		return err
	}
	raw := secret(32)
	expires := time.Now().Add(30 * 24 * time.Hour)
	_, err = s.db.Exec("INSERT INTO sessions(token,user,expires) VALUES (?,?,?)", digest(raw), uid, expires.UnixMilli())
	if err != nil {
		return err
	}
	_, _ = s.db.Exec("DELETE FROM sessions WHERE expires<=?", millis())
	result := obj{"user": account, "expires": expires.UnixMilli()}
	if c.r.Header.Get("X-Corona-Client") == "native" {
		result["token"] = raw
	} else {
		http.SetCookie(c.w, &http.Cookie{Name: s.cookieName(), Value: raw, HttpOnly: true, Secure: s.secure, SameSite: http.SameSiteLaxMode, Path: "/", Expires: expires, MaxAge: 30 * 86400})
	}
	return send(c.w, result)
}

func (s *server) status(c request) error {
	var ready bool
	if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users)").Scan(&ready); err != nil {
		return err
	}
	_, loginErr := s.identity(c.r)
	localTest := ""
	if s.demo && c.r.TLS == nil && c.r.Header.Get("X-Corona-Client") == "native" {
		localTest = s.nearbyCode()
	}
	return send(c.w, obj{"name": "Corona", "publicURL": s.publicURL, "privateTunnel": s.tunnel, "localDesktop": s.desk != nil && c.r.TLS == nil, "wifi": s.nearbyCode() != "" && c.r.TLS == nil, "signedIn": loginErr == nil, "localTest": localTest, "version": version, "demo": s.demo, "needsSetup": !ready, "setupCodeRequired": !ready && s.setup != "", "maxUpload": maxUpload})
}

type credentials struct{ Name, Handle, Password, Invite, Space, Setup string }

func (s *server) register(c request) error {
	var v credentials
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Handle = strings.ToLower(strings.TrimSpace(v.Handle))
	v.Name = strings.TrimSpace(v.Name)
	v.Space = strings.TrimSpace(v.Space)
	if !handles.MatchString(v.Handle) {
		return invalid("Use 3–32 letters a–z, numbers, dots, underscores or hyphens for your handle.")
	}
	if !valid(v.Name, 48) {
		return invalid("Enter a display name up to 48 characters.")
	}
	if !validPassword(v.Password) {
		return invalid("Choose a passphrase with at least 10 characters and at most 512 bytes.")
	}
	release, err := s.authSlot(c.r)
	if err != nil {
		return err
	}
	defer release()
	salt := []byte(secret(16))
	hash := hashPassword(v.Password, salt)
	s.authMu.Lock()
	defer s.authMu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	var ready bool
	if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM users)").Scan(&ready); err != nil {
		return err
	}
	if !ready {
		if s.nearbyCode() != "" && c.r.TLS != nil {
			return fail(403, "Create the first account on the host computer.")
		}
		if s.setup != "" && subtle.ConstantTimeCompare([]byte(v.Setup), []byte(s.setup)) != 1 {
			return fail(403, "Check the setup code printed on the server.")
		}
		if !valid(v.Space, 64) {
			return invalid("Name your first space.")
		}
	} else if v.Invite == "" {
		return fail(403, "Ask a space owner for an invitation.")
	}
	uid, err := insert(tx, "INSERT INTO users(handle,name,salt,hash,created) VALUES(?,?,?,?,?)", v.Handle, v.Name, salt, hash, millis())
	if unique(err) {
		return fail(409, "Choose another handle.")
	}
	if err != nil {
		return err
	}
	var sid int64
	if !ready {
		sid, err = newSpace(tx, uid, v.Space, "", 0)
	} else {
		sid, err = accept(tx, uid, v.Invite)
	}
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "members", Space: sid})
	return s.session(c, uid)
}

func (s *server) login(c request) error {
	var v credentials
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	release, err := s.authSlot(c.r)
	if err != nil {
		return err
	}
	defer release()
	var uid int64
	var salt, hash []byte
	err = s.db.QueryRow("SELECT id,salt,hash FROM users WHERE handle=?", strings.TrimSpace(v.Handle)).Scan(&uid, &salt, &hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	test := hashPassword(v.Password, salt)
	if uid == 0 || subtle.ConstantTimeCompare(test, hash) != 1 {
		return fail(401, "Check your handle and passphrase.")
	}
	return s.session(c, uid)
}

func (s *server) logout(c request) error {
	_, err := s.db.Exec("DELETE FROM sessions WHERE token=?", digest(s.token(c.r)))
	if err != nil {
		return err
	}
	s.dropCalls(0, 0, string(digest(s.token(c.r))))
	http.SetCookie(c.w, &http.Cookie{Name: s.cookieName(), Value: "", HttpOnly: true, Secure: s.secure, Path: "/", MaxAge: -1})
	return ok(c.w)
}

func (s *server) profile(c request) error {
	var v struct{ Name string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	v.Name = strings.TrimSpace(v.Name)
	if !valid(v.Name, 48) {
		return invalid("Enter a display name up to 48 characters.")
	}
	if _, err := s.db.Exec("UPDATE users SET name=? WHERE id=?", v.Name, c.uid); err != nil {
		return err
	}
	spaces, err := rows(s.db, "SELECT space FROM members WHERE user=?", c.uid)
	if err != nil {
		return err
	}
	for _, sp := range spaces {
		s.broadcast(update{Kind: "members", Space: sp["space"].(int64)})
	}
	return ok(c.w)
}

func (s *server) changePassword(c request) error {
	var v struct{ Current, Password string }
	if err := read(c.w, c.r, &v); err != nil {
		return err
	}
	if !validPassword(v.Password) {
		return invalid("Choose a passphrase with at least 10 characters and at most 512 bytes.")
	}
	release, err := s.authSlot(c.r)
	if err != nil {
		return err
	}
	defer release()
	var salt, hash []byte
	if err = s.db.QueryRow("SELECT salt,hash FROM users WHERE id=?", c.uid).Scan(&salt, &hash); err != nil {
		return err
	}
	if subtle.ConstantTimeCompare(hashPassword(v.Current, salt), hash) != 1 {
		return fail(403, "Check your current passphrase.")
	}
	ns := []byte(secret(16))
	nh := hashPassword(v.Password, ns)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	res, err := tx.Exec("UPDATE users SET salt=?,hash=? WHERE id=? AND hash=?", ns, nh, c.uid, hash)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return fail(409, "Your passphrase already changed. Sign in again.")
	}
	if _, err = tx.Exec("DELETE FROM sessions WHERE user=? AND token<>?", c.uid, digest(s.token(c.r))); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM integrations WHERE user=?", c.uid); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return ok(c.w)
}
