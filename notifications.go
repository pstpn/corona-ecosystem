package main

import (
	"context"
	"crypto/ecdh"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

// Tokens never leave this API in a response. Authentication is per session,
// including when two accounts sign in sequentially on the same installation.
type registration struct {
	Device       string               `json:"device"`
	Platform     string               `json:"platform"`
	Token        string               `json:"token"`
	FID          string               `json:"fid"`
	Subscription webpush.Subscription `json:"subscription"`
	Language     string               `json:"language"`
	Messages     bool                 `json:"messages"`
	Calls        bool                 `json:"calls"`
}

type alert struct {
	Kind    string `json:"kind"`
	Space   int64  `json:"space"`
	Room    int64  `json:"room"`
	Actor   int64  `json:"-"`
	Target  int64  `json:"-"`
	ID      string `json:"id,omitempty"`
	Video   bool   `json:"video,omitempty"`
	Expires int64  `json:"expires"`
	created int64
}

type destination struct {
	rowID, updated                                    int64
	platform, device, address, subscription, language string
}

type pushSender func(context.Context, destination, alert) (bool, error)

type pushService struct {
	senders                   map[string]pushSender
	publicKey                 string
	calls, activity           chan alert
	cancel                    context.CancelFunc
	wg                        sync.WaitGroup
	accepted, failed, dropped atomic.Uint64
}

func (s *server) notificationOptions(c request) error {
	options := obj{"web": "", "apns": false, "fcm": false}
	if p := s.push; p != nil {
		options["web"] = p.publicKey
		options["apns"] = p.senders["voip"] != nil
		options["fcm"] = p.senders["fcm"] != nil
	}
	return send(c.w, options)
}

var installationID = regexp.MustCompile(`^[a-zA-Z0-9_-]{12,100}$`)
var appleToken = regexp.MustCompile(`^[a-fA-F0-9]{32,256}$`)
var firebaseID = regexp.MustCompile(`^[a-zA-Z0-9_-]{22}$`)

// Do not turn a subscription endpoint into an arbitrary HTTP fetch. Provider
// redirects are also disabled. This allowlist is shared by validation and send.
func validWebSubscription(sub webpush.Subscription) bool {
	u, err := url.Parse(sub.Endpoint)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || len(sub.Endpoint) > 2048 || len(u.Path) < 2 {
		return false
	}
	switch u.Host {
	case "fcm.googleapis.com":
		if !strings.HasPrefix(u.Path, "/fcm/send/") && !strings.HasPrefix(u.Path, "/wp/") {
			return false
		}
	case "updates.push.services.mozilla.com", "updates-autopush.services.mozilla.com", "web.push.apple.com":
	default:
		return false
	}
	auth, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(sub.Keys.Auth, "="))
	if err != nil || len(auth) != 16 {
		return false
	}
	key, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(sub.Keys.P256dh, "="))
	if err != nil {
		return false
	}
	_, err = ecdh.P256().NewPublicKey(key)
	return err == nil
}

func (r registration) address() (string, string, error) {
	switch r.Platform {
	case "apns", "voip":
		if appleToken.MatchString(r.Token) && len(r.Token)%2 == 0 {
			return strings.ToLower(r.Token), "", nil
		}
	case "fcm":
		if firebaseID.MatchString(r.FID) {
			return r.FID, "", nil
		}
	case "web":
		if validWebSubscription(r.Subscription) {
			data, err := json.Marshal(r.Subscription)
			return r.Subscription.Endpoint, string(data), err
		}
	}
	return "", "", invalid("Invalid notification subscription.")
}

func (s *server) registerNotifications(c request) error {
	var r registration
	if err := read(c.w, c.r, &r); err != nil {
		return err
	}
	if s.push == nil || s.push.senders[r.Platform] == nil {
		return fail(409, "Push notifications are unavailable on this server.")
	}
	if !installationID.MatchString(r.Device) || (!r.Messages && !r.Calls) || (r.Language != "en" && r.Language != "ru") {
		return invalid("Invalid notification subscription.")
	}
	address, sub, err := r.address()
	if err != nil {
		return err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer rollback(tx)
	session := digest(s.token(c.r))
	// Disabling PushKit removes its separate token, even if the device no
	// longer has a copy of it. Ordinary APNs notifications can stay enabled.
	if r.Platform == "apns" && !r.Calls {
		if _, err = tx.Exec("DELETE FROM push_devices WHERE session=? AND device=? AND platform='voip'", session, r.Device); err != nil {
			return err
		}
	}
	_, err = tx.Exec("DELETE FROM push_devices WHERE platform=? AND (address=? OR (session=? AND device=?))", r.Platform, address, session, r.Device)
	if err != nil {
		return err
	}
	var count int
	if err = tx.QueryRow("SELECT count(*) FROM push_devices WHERE session=?", session).Scan(&count); err != nil {
		return err
	}
	if count >= 12 {
		return fail(429, "Too many notification devices.")
	}
	_, err = tx.Exec(`INSERT INTO push_devices(session,device,platform,address,subscription,language,messages,calls,updated)
 VALUES (?,?,?,?,?,?,?,?,?)`, session, r.Device, r.Platform, address, sub, r.Language, r.Messages, r.Calls, time.Now().UnixNano())
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return ok(c.w)
}

func (s *server) removeNotifications(c request) error {
	var r registration
	if err := read(c.w, c.r, &r); err != nil {
		return err
	}
	if !installationID.MatchString(r.Device) {
		return invalid("Invalid notification subscription.")
	}
	_, err := s.db.Exec("DELETE FROM push_devices WHERE session=? AND device=?", digest(s.token(c.r)), r.Device)
	if err != nil {
		return err
	}
	return ok(c.w)
}

func (s *server) queueAlert(a alert) {
	if s.push == nil {
		return
	}
	a.created = millis()
	q := s.push.activity
	if a.Target != 0 {
		q = s.push.calls
	}
	// Calls and chat always take precedence over best-effort push delivery.
	select {
	case q <- a:
	default:
		s.push.dropped.Add(1)
	}
}

func (p *pushService) stop() { p.cancel(); p.wg.Wait() }

func (p *pushService) start(s *server) {
	ctx, cancel := context.WithCancel(context.Background())
	p.cancel = cancel
	p.calls = make(chan alert, 128)
	p.activity = make(chan alert, 256)
	// Keep call and cancellation events ordered. Slow message providers cannot
	// hold the signaling lock or starve incoming calls.
	for _, queue := range []chan alert{p.calls, p.activity} {
		p.wg.Go(func() {
			for {
				select {
				case <-ctx.Done():
					return
				case a := <-queue:
					if ctx.Err() != nil {
						return
					}
					p.deliver(ctx, s, a)
				}
			}
		})
	}
}

func (p *pushService) recipients(ctx context.Context, db *sql.DB, a alert) ([]destination, error) {
	rows, err := db.QueryContext(ctx, `SELECT p.rowid,p.updated,p.platform,p.device,p.address,p.subscription,p.language
 FROM push_devices p JOIN sessions s ON p.session=s.token
 JOIN members m ON m.user=s.user AND m.space=?
 LEFT JOIN direct d ON m.space=d.space
 WHERE s.expires>? AND m.joined<=? AND coalesce(d.loPaused OR d.hiPaused,0)=0
 AND ((?<>0 AND s.user=? AND p.calls=1) OR (?=0 AND s.user<>? AND p.messages=1))
 AND ((?='ring' AND p.platform IN ('voip','web','fcm')) OR (?='end' AND p.platform IN ('apns','fcm','web')) OR (?=0 AND p.platform<>'voip'))`,
		a.Space, millis(), a.created, a.Target, a.Target, a.Target, a.Actor, a.Kind, a.Kind, a.Target)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var devices []destination
	for rows.Next() {
		var d destination
		if err = rows.Scan(&d.rowID, &d.updated, &d.platform, &d.device, &d.address, &d.subscription, &d.language); err != nil {
			return nil, err
		}
		devices = append(devices, d)
	}
	return devices, rows.Err()
}

func (p *pushService) deliver(ctx context.Context, s *server, a alert) {
	if a.Expires <= millis() {
		return
	}
	if a.Kind == "ring" {
		s.calls.mu.Lock()
		room := s.calls.rooms[a.Room]
		current := room != nil && room.rings[a.Target].ID == a.ID
		s.calls.mu.Unlock()
		if !current {
			return
		}
	}
	endpoints, err := p.recipients(ctx, s.db, a)
	if err != nil {
		p.failed.Add(1)
		return
	}
	if len(endpoints) == 0 {
		return
	}
	var group sync.WaitGroup
	slots := make(chan struct{}, 8)
	for _, d := range endpoints {
		fn := p.senders[d.platform]
		if fn == nil {
			continue
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			group.Wait()
			return
		}
		group.Go(func() {
			defer func() { <-slots }()
			deadline := min(a.Expires, millis()+5000)
			if deadline <= millis() {
				return
			}
			request, cancel := context.WithDeadline(ctx, time.UnixMilli(deadline))
			defer cancel()
			gone, sendErr := fn(request, d, a)
			// A provider can include private subscription details in an error.
			// Keep aggregate counts only. Acceptance does not imply delivery.
			if sendErr != nil {
				p.failed.Add(1)
			} else {
				p.accepted.Add(1)
			}
			if gone {
				_, _ = s.db.ExecContext(ctx, "DELETE FROM push_devices WHERE rowid=? AND updated=? AND address=?", d.rowID, d.updated, d.address)
			}
		})
	}
	group.Wait()
}
