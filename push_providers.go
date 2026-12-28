package main

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/sideshow/apns2"
	"github.com/sideshow/apns2/token"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/jwt"
)

// Provider configuration stays on the host. The client receives capability
// flags and the public VAPID key, never a provider credential.
type pushConfig struct {
	Apple    *struct{ KeyFile, KeyID, TeamID, BundleID, Environment string }
	Firebase *struct{ ServiceAccount string }
	Web      *struct{ PublicKey, PrivateKey, Contact string }
}

// Generate keys on the host. Never print the private key or replace an
// existing one, since a new key would invalidate browser subscriptions.
func createPushConfig(args []string) error {
	if len(args) != 2 {
		return errors.New("usage: corona push-config FILE CONTACT")
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return err
	}
	if !validVAPID(public, private, args[1]) {
		return errors.New("use a contact email address or HTTPS URL")
	}
	f, err := os.OpenFile(args[0], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	encoder := json.NewEncoder(f)
	encoder.SetIndent("", "  ")
	writeErr := encoder.Encode(obj{"web": obj{"publicKey": public, "privateKey": private, "contact": args[1]}})
	return errors.Join(writeErr, f.Close())
}

func readPrivateFile(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("push configuration requires an absolute path")
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 128<<10 || (runtime.GOOS != "windows" && info.Mode().Perm()&0037 != 0) {
		return nil, errors.New("check push file permissions and size (use mode 0600 or 0640)")
	}
	return os.ReadFile(path)
}

func validVAPID(public, private, contact string) bool {
	raw, err := base64.RawURLEncoding.DecodeString(private)
	if err != nil {
		return false
	}
	key, err := ecdh.P256().NewPrivateKey(raw)
	if err != nil || base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()) != public {
		return false
	}
	if strings.HasPrefix(contact, "https://") {
		u, err := url.Parse(contact)
		return err == nil && u.User == nil && u.Hostname() != ""
	}
	email, err := mail.ParseAddress(contact)
	return err == nil && email.Address == contact
}

func validFirebaseKey(raw string) bool {
	key, _ := pem.Decode([]byte(raw))
	if key == nil {
		return false
	}
	private, err := x509.ParsePKCS8PrivateKey(key.Bytes)
	_, ok := private.(*rsa.PrivateKey)
	return err == nil && ok
}

func newPushService(s *server, file string) (*pushService, error) {
	var cfg pushConfig
	raw, err := readPrivateFile(file)
	if err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if !json.Valid(raw) || decoder.Decode(&cfg) != nil {
		return nil, errors.New("invalid notification configuration")
	}
	p := &pushService{senders: make(map[string]pushSender)}
	if a := cfg.Apple; a != nil {
		data, e := readPrivateFile(a.KeyFile)
		if e != nil {
			return nil, e
		}
		key, e := token.AuthKeyFromBytes(data)
		if e != nil || a.KeyID == "" || a.TeamID == "" || a.BundleID == "" || (a.Environment != "sandbox" && a.Environment != "production") {
			return nil, errors.New("check APNs key, team, bundle and environment")
		}
		apple := apns2.NewTokenClient(&token.Token{AuthKey: key, KeyID: a.KeyID, TeamID: a.TeamID})
		if a.Environment == "sandbox" {
			apple.Development()
		} else {
			apple.Production()
		}
		p.senders["apns"] = appleSender(apple, a.BundleID)
		p.senders["voip"] = p.senders["apns"]
	}
	if f := cfg.Firebase; f != nil {
		data, e := readPrivateFile(f.ServiceAccount)
		if e != nil {
			return nil, e
		}
		var account struct {
			Email   string `json:"client_email"`
			Key     string `json:"private_key"`
			Project string `json:"project_id"`
		}
		if json.Unmarshal(data, &account) != nil || account.Email == "" || !validFirebaseKey(account.Key) || !regexp.MustCompile(`^[a-z0-9-]{4,63}$`).MatchString(account.Project) {
			return nil, errors.New("invalid Firebase service account")
		}
		auth := jwt.Config{Email: account.Email, PrivateKey: []byte(account.Key), TokenURL: "https://oauth2.googleapis.com/token", Scopes: []string{"https://www.googleapis.com/auth/firebase.messaging"}}
		ctx := context.WithValue(context.Background(), oauth2.HTTPClient, providerHTTP)
		p.senders["fcm"] = firebaseSender(auth.Client(ctx), account.Project)
	}
	if w := cfg.Web; w != nil {
		if !validVAPID(w.PublicKey, w.PrivateKey, w.Contact) {
			return nil, errors.New("check web push keys and contact")
		}
		p.publicKey = w.PublicKey
		p.senders["web"] = webSender(w.PublicKey, w.PrivateKey, w.Contact)
	}
	if len(p.senders) == 0 {
		return nil, errors.New("no push providers configured")
	}
	p.start(s)
	return p, nil
}

var providerHTTP = &http.Client{
	Timeout:       5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func noticeText(kind, lang string) string {
	if kind == "ring" {
		if lang == "ru" {
			return "Входящий звонок"
		}
		return "Incoming call"
	}
	if lang == "ru" {
		return "Новая активность в Corona"
	}
	return "New activity in Corona"
}

// Only routing IDs are sent. A receiving device fetches names and membership
// with its own session and must validate a ring before accepting it.
func dataForDevice(d destination, a alert) map[string]string {
	return map[string]string{
		"device": d.device, "kind": a.Kind, "id": a.ID,
		"space": strconv.FormatInt(a.Space, 10), "room": strconv.FormatInt(a.Room, 10),
		"expires": strconv.FormatInt(a.Expires, 10), "video": strconv.FormatBool(a.Video),
	}
}

func appleSender(client *apns2.Client, bundle string) pushSender {
	return func(ctx context.Context, d destination, a alert) (bool, error) {
		n := &apns2.Notification{DeviceToken: d.address, Topic: bundle, Priority: 10, Expiration: time.UnixMilli(a.Expires), PushType: apns2.PushTypeAlert}
		aps := obj{"alert": noticeText(a.Kind, d.language), "sound": "default"}
		switch a.Kind {
		case "ring":
			n.PushType = apns2.PushTypeVOIP
			n.Topic += ".voip"
			// APNs requires an immediate VoIP delivery with no offline retention.
			n.Expiration = time.Unix(0, 1)
			aps = obj{"content-available": 1}
		case "end":
			n.Priority = 5
			n.PushType = apns2.PushTypeBackground
			aps = obj{"content-available": 1}
		}
		n.Payload = obj{"aps": aps, "corona": dataForDevice(d, a)}
		r, err := client.PushWithContext(ctx, n)
		if err != nil {
			return false, err
		}
		if r.StatusCode != http.StatusOK {
			return r.StatusCode == http.StatusGone || r.Reason == "BadDeviceToken", fmt.Errorf("APNs returned %d", r.StatusCode)
		}
		return false, nil
	}
}

func firebaseSender(client *http.Client, project string) pushSender {
	return func(ctx context.Context, d destination, a alert) (bool, error) {
		seconds := max(0, (a.Expires-millis())/1000)
		data, err := json.Marshal(obj{"message": obj{"fid": d.address, "data": dataForDevice(d, a),
			"android": obj{"priority": "HIGH", "ttl": fmt.Sprintf("%ds", seconds), "restricted_package_name": "org.pstpn.corona"}}})
		if err != nil {
			return false, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://fcm.googleapis.com/v1/projects/"+project+"/messages:send", bytes.NewReader(data))
		if err != nil {
			return false, err
		}
		req.Header.Set("Content-Type", "application/json")
		r, err := client.Do(req)
		if err != nil {
			return false, err
		}
		defer closeResource(r.Body)
		if r.StatusCode != http.StatusOK {
			var failure struct {
				Error struct{ Details []struct{ ErrorCode string } }
			}
			gone := false
			if r.StatusCode == http.StatusNotFound && json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&failure) == nil {
				for _, detail := range failure.Error.Details {
					if detail.ErrorCode == "UNREGISTERED" {
						gone = true
					}
				}
			}
			return gone, fmt.Errorf("FCM returned %d", r.StatusCode)
		}
		return false, nil
	}
}

func webSender(pub, priv, contact string) pushSender {
	return func(ctx context.Context, d destination, a alert) (bool, error) {
		var sub webpush.Subscription
		if json.Unmarshal([]byte(d.subscription), &sub) != nil || !validWebSubscription(sub) {
			return true, errors.New("invalid web subscription")
		}
		data := dataForDevice(d, a)
		data["body"] = noticeText(a.Kind, d.language)
		msg, err := json.Marshal(data)
		if err != nil {
			return false, err
		}
		options := &webpush.Options{HTTPClient: providerHTTP, Subscriber: contact, VAPIDPublicKey: pub, VAPIDPrivateKey: priv, TTL: int(max(0, (a.Expires-millis())/1000))}
		if a.Kind == "ring" {
			options.Urgency = webpush.UrgencyHigh
		}
		r, err := webpush.SendNotificationWithContext(ctx, msg, &sub, options)
		if err != nil {
			return false, err
		}
		defer closeResource(r.Body)
		if r.StatusCode/100 != 2 {
			return r.StatusCode == http.StatusGone || r.StatusCode == http.StatusNotFound, fmt.Errorf("web push returned %d", r.StatusCode)
		}
		return false, nil
	}
}
