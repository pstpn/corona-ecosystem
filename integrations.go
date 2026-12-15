package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// Access is issued by the space owner. A connector credential never becomes a session.
var repoName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$")
var deliveryID = regexp.MustCompile("^[A-Za-z0-9_-]{1,100}$")

func (s *server) integrations(c request) error {
	if !c.owner {
		return forbidden()
	}
	list, err := rows(s.db, "SELECT id,kind,label,created,expires,room FROM integrations WHERE space=? AND user=? AND expires>? ORDER BY created DESC,id DESC", c.sid, c.uid, millis())
	if err != nil {
		return err
	}
	return send(c.w, obj{"integrations": list})
}
func (s *server) newIntegration(c request) error {
	if !c.owner {
		return forbidden()
	}
	var q struct {
		Kind, Label string
		Room        int64
	}
	if err := read(c.w, c.r, &q); err != nil {
		return err
	}
	q.Label = strings.TrimSpace(q.Label)
	var hook, room any
	token := secret(32)
	key := digest(token)
	out := obj{"kind": q.Kind}
	days := 90
	switch q.Kind {
	case "github":
		if !repoName.MatchString(q.Label) || strings.HasSuffix(q.Label, "/.") || strings.HasSuffix(q.Label, "/..") {
			return invalid("Enter owner/repository.")
		}
		if err := belonging(s.db, c.sid, q.Room); err != nil {
			return err
		}
		room = q.Room
		hook = secret(18)
		// Incoming webhook verification requires the HMAC key. Never return it in the list.
		key = []byte(token)
		out["path"] = prefix + "/github/" + hook.(string)
		out["secret"] = token
		days = 365
	case "calendar":
		days = 365
		if q.Label == "" {
			q.Label = "Calendar"
		}
		out["path"] = prefix + "/feed/" + token + ".ics"
	case "mcp":
		if q.Label == "" {
			q.Label = "MCP"
		}
		out["token"] = token
	default:
		return invalid("Choose a supported integration.")
	}
	if !valid(q.Label, 144) {
		return invalid("Enter a shorter label.")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now()
	if _, err = tx.Exec("DELETE FROM integrations WHERE expires<=?", now.UnixMilli()); err != nil {
		return err
	}
	var count int
	if err = tx.QueryRow("SELECT count(*) FROM integrations WHERE space=?", c.sid).Scan(&count); err != nil {
		return err
	}
	if count >= 24 {
		return fail(409, "Revoke an integration first.")
	}
	expires := now.Add(time.Duration(days) * 24 * time.Hour).UnixMilli()
	rid, err := insert(tx, `INSERT INTO integrations(space,user,kind,label,room,key,endpoint,created,expires)
 VALUES(?,?,?,?,?,?,?,?,?)`, c.sid, c.uid, q.Kind, q.Label, room, key, hook, now.UnixMilli(), expires)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	out["expires"] = expires
	out["id"] = rid
	return send(c.w, out)
}
func (s *server) removeIntegration(c request) error {
	if !c.owner {
		return forbidden()
	}
	result, err := s.db.Exec("DELETE FROM integrations WHERE space=? AND id=? AND user=?", c.sid, id(c.r, "link"), c.uid)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return missing()
	}
	return ok(c.w)
}
func (s *server) scope(kind, raw string, c *request) error {
	if len(raw) != 43 {
		return missing()
	}
	err := s.db.QueryRow(`SELECT i.space,i.user FROM integrations i JOIN spaces s ON s.id=i.space AND s.owner=i.user
 JOIN members m ON m.space=i.space AND m.user=i.user WHERE i.kind=? AND i.key=? AND i.expires>?`, kind, digest(raw), millis()).Scan(&c.sid, &c.uid)
	if errors.Is(err, sql.ErrNoRows) {
		return missing()
	}
	return err
}
func (s *server) feed(c request) error {
	token, found := strings.CutSuffix(c.r.PathValue("token"), ".ics")
	if !found {
		return missing()
	}
	if err := s.scope("calendar", token, &c); err != nil {
		return err
	}
	c.w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	return s.calendar(c)
}

type githubEvent struct {
	Action, Ref string
	Number      int64
	Repository  struct {
		FullName string `json:"full_name"`
	}
	HeadCommit struct{ Message string } `json:"head_commit"`
	After      string
	Release    struct {
		TagName string `json:"tag_name"`
	}
	Issue struct {
		Number int64
		Title  string
	}
	Pull struct {
		Title  string
		Merged bool
	} `json:"pull_request"`
}

func shortLine(text string) string {
	text, _, _ = strings.Cut(text, "\n")
	runes := []rune(strings.Join(strings.Fields(text), " "))
	if len(runes) > 160 {
		return string(runes[:159]) + "…"
	}
	return string(runes)
}
func (g githubEvent) summary(kind, repo string) string {
	base := "https://github.com/" + repo
	switch kind {
	case "push":
		if !strings.HasPrefix(g.Ref, "refs/heads/") || len(g.After) != 40 || strings.Trim(g.After, "0") == "" {
			return ""
		}
		if _, e := hex.DecodeString(g.After); e != nil {
			return ""
		}
		return fmt.Sprintf("%s · %s\n%s/commit/%s", shortLine(strings.TrimPrefix(g.Ref, "refs/heads/")), shortLine(g.HeadCommit.Message), base, g.After)
	case "issues":
		if g.Issue.Number <= 0 || (g.Action != "opened" && g.Action != "closed" && g.Action != "reopened") {
			return ""
		}
		return fmt.Sprintf("Issue %s · %s\n%s/issues/%d", g.Action, shortLine(g.Issue.Title), base, g.Issue.Number)
	case "pull_request":
		if g.Number <= 0 || (g.Action != "opened" && g.Action != "closed" && g.Action != "reopened") {
			return ""
		}
		if g.Pull.Merged && g.Action == "closed" {
			g.Action = "merged"
		}
		return fmt.Sprintf("Pull request %s · %s\n%s/pull/%d", g.Action, shortLine(g.Pull.Title), base, g.Number)
	case "release":
		if g.Action != "published" || g.Release.TagName == "" {
			return ""
		}
		return fmt.Sprintf("Release · %s\n%s/releases", shortLine(g.Release.TagName), base)
	}
	return ""
}
func (s *server) githubHook(c request) error {
	h := c.r.Header
	if !strings.HasPrefix(h.Get("Content-Type"), "application/json") {
		return fail(415, "Use application/json.")
	}
	var hook, space, uid, rid int64
	var repo string
	var key []byte
	err := s.db.QueryRow(`SELECT i.id,i.space,i.user,i.room,i.label,i.key FROM integrations i
 JOIN spaces s ON s.id=i.space AND s.owner=i.user
 JOIN rooms r ON r.id=i.room AND r.space=i.space
 WHERE kind='github' AND endpoint=? AND expires>?`, c.r.PathValue("hook"), millis()).Scan(&hook, &space, &uid, &rid, &repo, &key)
	if err != nil {
		return err
	}
	raw, err := io.ReadAll(http.MaxBytesReader(c.w, c.r.Body, 2<<20))
	if err != nil {
		return fail(413, "Delivery exceeds 2 MiB.")
	}
	mac := hmac.New(sha256.New, key)
	mac.Write(raw)
	sig, found := strings.CutPrefix(h.Get("X-Hub-Signature-256"), "sha256=")
	signature, e := hex.DecodeString(sig)
	if !found || e != nil || !hmac.Equal(signature, mac.Sum(nil)) {
		return forbidden()
	}
	var event githubEvent
	if json.Unmarshal(raw, &event) != nil {
		return invalid("Invalid GitHub payload.")
	}
	if !strings.EqualFold(event.Repository.FullName, repo) {
		return forbidden()
	}
	kind := h.Get("X-GitHub-Event")
	if kind == "ping" {
		return ok(c.w)
	}
	text := event.summary(kind, repo)
	if text == "" {
		c.w.WriteHeader(http.StatusNoContent)
		return nil
	}
	delivery := h.Get("X-GitHub-Delivery")
	if !deliveryID.MatchString(delivery) {
		return invalid("Missing delivery ID.")
	}
	tx, err := s.db.BeginTx(c.r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var enabled int
	if err = tx.QueryRow("SELECT 1 FROM integrations WHERE id=? AND expires>?", hook, millis()).Scan(&enabled); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM deliveries WHERE created<?", time.Now().Add(-30*24*time.Hour).UnixMilli()); err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO deliveries(hook,delivery,payload,created) VALUES(?,?,?,?)", hook, delivery, mac.Sum(nil), millis()); err != nil {
		if unique(err) {
			return ok(c.w)
		}
		return err
	}
	mid, err := insert(tx, "INSERT INTO messages(room,user,text,created) VALUES(?,?,?,?)", rid, uid, "GitHub · "+repo+"\n"+text, millis())
	if err != nil {
		return err
	}
	if _, err = tx.Exec("INSERT INTO sources(message,kind) VALUES(?,'github')", mid); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.broadcast(update{Kind: "message", Space: space, Room: rid, ID: mid})
	return ok(c.w)
}
