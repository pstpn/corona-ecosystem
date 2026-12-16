package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Local controls are installed only on a loopback browser server. A guest
// window is another loopback origin, with its own remote authorization.
type localDesk struct {
	mu                 sync.Mutex
	box                cipher.AEAD
	directory          string
	preferred, control string
	noRelay, closed    bool
	active             map[string]*guestWindow
	history            []recentSpace
	wifi               *nearby
	server             *http.Server
	relay              *relaySwitch
	discover           func() []lanChoice
}

type recentSpace struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Address string `json:"address"`
	Code    string `json:"code,omitempty"`
	Salt    string `json:"salt,omitempty"`
}

type guestWindow struct {
	service *http.Server
	client  *guest
	address string
}

type lanChoice struct {
	Name     string `json:"name"`
	IP       string `json:"ip"`
	Label    string `json:"label"`
	priority int
}

func newLocalDesk(directory, preferred, control string, noRelay bool) (*localDesk, error) {
	d := &localDesk{directory: directory, preferred: preferred, control: control, noRelay: noRelay, active: make(map[string]*guestWindow)}
	d.discover = d.choices
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	if directory != "" {
		if err := os.MkdirAll(directory, 0700); err != nil {
			return nil, err
		}
		path := filepath.Join(directory, "device.key")
		if bytes, err := os.ReadFile(path); err == nil {
			if len(bytes) != len(key) {
				return nil, errors.New("invalid device key")
			}
			key = bytes
		} else if os.IsNotExist(err) {
			f, e := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
			if e != nil {
				return nil, e
			}
			_, err = f.Write(key)
			finish := f.Close()
			if err != nil {
				return nil, err
			}
			if finish != nil {
				return nil, finish
			}
		} else {
			return nil, err
		}
		if b, err := os.ReadFile(filepath.Join(directory, "recent.json")); err == nil && len(b) < 65536 {
			var entries []recentSpace
			if json.Unmarshal(b, &entries) == nil {
				for _, v := range entries {
					g, err := parseGuest(v.Code)
					if err == nil && g.ticket == "" && g.identifier() == v.ID && g.target.Host == v.Address && valid(v.Name, 64) {
						d.history = append(d.history, v)
					}
					if len(d.history) >= 6 {
						break
					}
				}
			}
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	d.box, err = cipher.NewGCMWithRandomNonce(block)
	return d, err
}

func (g *guest) identifier() string { return base64.RawURLEncoding.EncodeToString(g.pin[:]) }
func (g *guest) associated() []byte { return []byte(g.identifier() + "." + g.linkSalt) }
func (g *guest) sealSession(value string) string {
	return base64.RawURLEncoding.EncodeToString(g.desk.box.Seal(nil, nil, []byte(value), g.associated()))
}

func (g *guest) openSession(cookie string) string {
	sealed, e := base64.RawURLEncoding.DecodeString(cookie)
	if e != nil {
		return ""
	}
	raw, e := g.desk.box.Open(nil, nil, sealed, g.associated())
	if e != nil {
		return ""
	}
	return string(raw)
}

func (d *localDesk) saveLocked() {
	if d.directory == "" {
		return
	}
	target := filepath.Join(d.directory, "recent.json")
	b, err := json.Marshal(d.history)
	if err == nil && os.WriteFile(target+".new", b, 0600) == nil {
		_ = os.Rename(target+".new", target)
	}
}

func (d *localDesk) remember(g *guest, user any) {
	info, _ := user.(map[string]any)
	name, _ := info["name"].(string)
	if !valid(name, 64) {
		return
	}
	id := g.identifier()
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed || d.active[id] == nil || d.active[id].client != g {
		return
	}
	if len(d.history) > 0 && d.history[0].ID == id && d.history[0].Name == name && d.history[0].Code == g.bookmark {
		return
	}
	next := []recentSpace{{ID: id, Name: name, Address: g.target.Host, Code: g.bookmark, Salt: g.linkSalt}}
	for _, v := range d.history {
		if v.ID != id && len(next) < 6 {
			next = append(next, v)
		}
	}
	d.history = next
	d.saveLocked()
}

func (d *localDesk) recents() []recentSpace {
	d.mu.Lock()
	defer d.mu.Unlock()
	entries := make([]recentSpace, len(d.history))
	for i, r := range d.history {
		r.Code = ""
		r.Salt = ""
		entries[i] = r
	}
	return entries
}

func (d *localDesk) lookup(id string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, v := range d.history {
		if v.ID == id {
			return v.Code
		}
	}
	return ""
}

func (d *localDesk) forget(id string) {
	d.mu.Lock()
	old := d.active[id]
	delete(d.active, id)
	for i, v := range d.history {
		if v.ID == id {
			d.history = append(d.history[:i], d.history[i+1:]...)
			d.saveLocked()
			break
		}
	}
	d.mu.Unlock()
	if old != nil {
		old.client.transport.CloseIdleConnections()
		_ = old.service.Close()
	}
}

func validLocalRequest(r *http.Request) bool {
	if r.TLS != nil || r.Method != http.MethodPost || r.Header.Get("X-Corona-Local") != "1" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return false
	}
	ip, _, e := net.SplitHostPort(r.RemoteAddr)
	if e != nil || !net.ParseIP(ip).IsLoopback() {
		return false
	}
	host, _, e := net.SplitHostPort(r.Host)
	if e != nil || (!net.ParseIP(host).IsLoopback() && host != "localhost") {
		return false
	}
	site := r.Header.Get("Sec-Fetch-Site")
	if site != "" && site != "same-origin" {
		return false
	}
	origin := r.Header.Get("Origin")
	return origin == "" || origin == "http://"+r.Host
}

func (d *localDesk) guestActions(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !validLocalRequest(r) {
		http.Error(w, "Open Corona on this computer.", http.StatusForbidden)
		return
	}
	var input struct{ Code, ID string }
	if e := read(w, r, &input); e != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = send(w, obj{"error": "Paste a complete invitation."})
		return
	}
	switch r.URL.Path {
	case prefix + "/local/recents":
		_ = send(w, obj{"recent": d.recents()})
	case prefix + "/local/forget":
		if d.lookup(input.ID) == "" {
			w.WriteHeader(http.StatusNotFound)
			_ = send(w, obj{"error": "That Mac is no longer saved."})
			return
		}
		d.forget(input.ID)
		http.SetCookie(w, &http.Cookie{Name: "corona_join_" + input.ID, MaxAge: -1, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
		_ = ok(w)
	case prefix + "/local/connect":
		if input.ID != "" {
			input.Code = d.lookup(input.ID)
		}
		address, e := d.open(r.Context(), input.Code)
		if e != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnprocessableEntity)
			_ = send(w, obj{"error": e.Error()})
			return
		}
		_ = send(w, obj{"url": address})
	default:
		http.NotFound(w, r)
	}
}

func (d *localDesk) open(ctx context.Context, code string) (string, error) {
	g, e := parseGuest(code)
	if e != nil {
		return "", e
	}
	g.bookmark = g.invitation("")
	if original := fullCode(code); strings.HasPrefix(original, "corona://") && !strings.HasPrefix(original, shortPrefix) {
		g.bookmark, _, _ = strings.Cut(original, "#")
	}
	id := g.identifier()
	g.cookie = "corona_join_" + id
	g.desk = d
	g.local = http.HandlerFunc(d.guestActions)
	ticket := g.ticket
	g.ticket = ""
	if e = g.check(); e != nil {
		g.transport.CloseIdleConnections()
		return "", e
	}
	if ctx.Err() != nil {
		g.transport.CloseIdleConnections()
		return "", connectionNotice("Connection cancelled.")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		g.transport.CloseIdleConnections()
		return "", connectionNotice("Open Corona again.")
	}
	path := "/"
	if ticket != "" {
		path = "/join#" + ticket
	}
	if o := d.active[id]; o != nil {
		if o.client.target.Host == g.target.Host {
			g.transport.CloseIdleConnections()
			return o.address + path, nil
		}
		o.client.transport.CloseIdleConnections()
		_ = o.service.Close()
		delete(d.active, id)
	}
	if len(d.active) >= 8 {
		g.transport.CloseIdleConnections()
		return "", connectionNotice("Close an old connection or restart Corona, then try again.")
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		g.transport.CloseIdleConnections()
		return "", connectionNotice("Could not open a local window. Try again.")
	}
	addr := listener.Addr().String()
	g.linkSalt = secret(24)
	for _, item := range d.history {
		if item.ID == id && guestTicket.MatchString(item.Salt) {
			g.linkSalt = item.Salt
			break
		}
	}
	entry := &guestWindow{client: g, address: "http://" + addr, service: &http.Server{Handler: g.handler(addr), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32768}}
	d.active[id] = entry
	go func() {
		_ = entry.service.Serve(listener)
		d.mu.Lock()
		if d.active[id] == entry {
			delete(d.active, id)
		}
		d.mu.Unlock()
	}()
	return entry.address + path, nil
}

// Never auto-select a point-to-point, virtual or VPN adapter. On a Mac the
// native launcher can tell us which physical interface is Wi-Fi.
func physical(name, preferred string, flags net.Flags, ip net.IP) (lanChoice, bool) {
	lower := strings.ToLower(name)
	if flags&net.FlagUp == 0 || flags&(net.FlagLoopback|net.FlagPointToPoint) != 0 || ip.To4() == nil || !ip.IsPrivate() {
		return lanChoice{}, false
	}
	var rank int
	label := "Ethernet"
	switch {
	case strings.HasPrefix(lower, "wlan"), strings.HasPrefix(lower, "wl"), strings.HasPrefix(lower, "wi-fi"), strings.HasPrefix(lower, "wifi"):
		rank = 0
		label = "Wi-Fi"
	case strings.HasPrefix(lower, "en"), strings.HasPrefix(lower, "ethernet"), strings.HasPrefix(lower, "eth"):
		if lower == "en0" {
			rank = 1
		} else {
			rank = 2
		}
	default:
		return lanChoice{}, false
	}
	if name == preferred && preferred != "" {
		rank = -1
		label = "Wi-Fi"
	}
	return lanChoice{Name: name, IP: ip.String(), Label: label, priority: rank}, true
}

func (d *localDesk) choices() []lanChoice {
	result := []lanChoice{}
	interfaces, _ := net.Interfaces()
	for _, nic := range interfaces {
		list, _ := nic.Addrs()
		for _, a := range list {
			ip, _, err := net.ParseCIDR(a.String())
			if err != nil {
				continue
			}
			if choice, ok := physical(nic.Name, d.preferred, nic.Flags, ip); ok {
				result = append(result, choice)
			}
		}
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].priority < result[j].priority })
	return result
}

func (s *server) nearbyCode() string {
	if s.desk != nil {
		s.desk.mu.Lock()
		defer s.desk.mu.Unlock()
		if s.desk.wifi != nil {
			return s.desk.wifi.code
		}
	}
	return s.pairCode
}

func (s *server) activeRelay() *relaySwitch {
	if s.desk != nil {
		s.desk.mu.Lock()
		defer s.desk.mu.Unlock()
		if s.desk.relay != nil {
			return s.desk.relay
		}
	}
	return s.relay
}

func (s *server) allowSharing(ip string) error {
	d := s.desk
	if s.pairCode != "" {
		return nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return fail(409, "Restart Corona.")
	}
	if d.wifi != nil {
		return nil
	}
	link, err := openNearby(s.dir, net.JoinHostPort(ip, "7443"), false)
	if err != nil {
		link, err = openNearby(s.dir, net.JoinHostPort(ip, "0"), false)
	}
	if err != nil {
		return fail(409, "Couldn’t start sharing. Allow Corona in Local Network settings and retry.")
	}
	if !d.noRelay && s.relay == nil && len(s.ice) == 0 {
		d.relay, err = startRelay(net.JoinHostPort(ip, "0"), ip, false, true)
		if err != nil {
			closeResource(link.listener)
			return fail(409, "Couldn’t start local calls. Check Wi-Fi and retry.")
		}
	}
	d.wifi = link
	d.server = link.serve(s.routes())
	return nil
}

func (d *localDesk) stopSharing() {
	d.mu.Lock()
	h, relay := d.server, d.relay
	d.wifi = nil
	d.server = nil
	d.relay = nil
	d.mu.Unlock()
	if h != nil {
		_ = h.Close()
	}
	if relay != nil {
		_ = relay.service.Close()
	}
}

func (d *localDesk) close() {
	d.mu.Lock()
	d.closed = true
	old := d.active
	d.active = make(map[string]*guestWindow)
	d.mu.Unlock()
	d.stopSharing()
	for _, e := range old {
		_ = e.service.Close()
		e.client.transport.CloseIdleConnections()
	}
}

func (s *server) sharing(c request) error {
	d := s.desk
	if d == nil || !validLocalRequest(c.r) {
		return forbidden()
	}
	var in struct{ Action, IP string }
	if e := read(c.w, c.r, &in); e != nil {
		return e
	}
	// Only the first owner at the local browser or this instance's Mac controls
	// may change listeners. A remotely paired user cannot toggle the host.
	control := c.r.Header.Get("X-Corona-Control")
	native := d.control != "" && subtle.ConstantTimeCompare([]byte(d.control), []byte(control)) == 1
	uid, _ := s.identity(c.r)
	if uid != 1 && !native {
		return forbidden()
	}
	choices := d.discover()
	// A Wi-Fi address can disappear after sleep or a network switch.
	// Never share an invitation pointing at an old adapter automatically.
	if s.pairCode == "" && in.Action != "stop" {
		if u, err := url.Parse(s.nearbyCode()); err == nil && u.Hostname() != "" {
			exists := false
			for _, item := range choices {
				if item.IP == u.Hostname() {
					exists = true
					break
				}
			}
			if !exists {
				d.stopSharing()
				s.broadcast(update{Kind: "sharing-off", Target: 1})
			}
		}
	}
	switch in.Action {
	case "status":
	case "start":
		if len(choices) == 0 {
			return fail(409, "Join a Wi-Fi network and try again.")
		}
		if in.IP == "" {
			in.IP = choices[0].IP
		}
		allowed := false
		for _, ch := range choices {
			if ch.IP == in.IP {
				allowed = true
			}
		}
		if !allowed {
			return invalid("That network changed. Reopen Invite.")
		}
		if e := s.allowSharing(in.IP); e != nil {
			return e
		}
		s.broadcast(update{Kind: "sharing-on", Target: 1})
	case "stop":
		if s.pairCode != "" {
			return fail(409, "Restart the command-line host without Nearby.")
		}
		d.stopSharing()
		s.broadcast(update{Kind: "sharing-off", Target: 1})
	default:
		return invalid("Choose a sharing action.")
	}
	active := ""
	if pairing, e := url.Parse(s.nearbyCode()); e == nil {
		active = pairing.Hostname()
	}
	return send(c.w, obj{"choices": choices, "active": active, "fixed": s.pairCode != ""})
}
