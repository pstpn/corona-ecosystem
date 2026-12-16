// Corona serves the five web clients and their shared API from a single executable.
package main

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"

	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schema string

//go:embed web
var bundle embed.FS

const version = "0.7.0"
const browserPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
const prefix = "/api/v1"
const maxUpload = 64 << 20

type obj = map[string]any
type server struct {
	desk         *localDesk
	relay        *relaySwitch
	relayOnly    bool
	searches     searchPool
	calls        callDirectory
	ice          []iceOption
	db           *sql.DB
	dir          string
	demo         bool
	secure       bool
	loopbackOnly bool
	tunnel       bool
	pairCode     string
	setup        string
	publicURL    string
	authMu       sync.Mutex
	storageMu    sync.RWMutex
	listenersMu  sync.Mutex
	listeners    map[chan update]int64
	limitMu      sync.Mutex
	attempts     map[string][]time.Time
	hashSlots    chan struct{}
	shutdown     chan struct{}
}

type problem struct {
	code int
	msg  string
}

func (p problem) Error() string { return p.msg }

func fail(status int, msg string) error  { return problem{status, msg} }
func invalid(msg string) error           { return fail(400, msg) }
func forbidden() error                   { return fail(403, "You do not have access to this item.") }
func missing() error                     { return fail(404, "That item no longer exists.") }
func millis() int64                      { return time.Now().UnixMilli() }
func id(r *http.Request, k string) int64 { v, _ := strconv.ParseInt(r.PathValue(k), 10, 64); return v }

func optional(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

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

type reader interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

func rows(q reader, query string, args ...any) ([]obj, error) {
	data, err := q.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = data.Close() }()
	cols, err := data.Columns()
	if err != nil {
		return nil, err
	}
	items := []obj{}
	vals := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range vals {
		dest[i] = &vals[i]
	}
	for data.Next() {
		if err = data.Scan(dest...); err != nil {
			return nil, err
		}
		item := make(obj, len(cols))
		for i, k := range cols {
			item[k] = vals[i]
		}
		items = append(items, item)
	}
	return items, data.Err()
}

func one(q reader, query string, args ...any) (obj, error) {
	data, err := rows(q, query, args...)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, missing()
	}
	return data[0], nil
}

func insert(tx *sql.Tx, query string, args ...any) (int64, error) {
	res, err := tx.Exec(query, args...)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func unique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func openServer(dir string) (*server, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(filepath.Join(abs, "objects"), 0700); err != nil {
		return nil, err
	}
	path := filepath.ToSlash(filepath.Join(abs, "corona.db"))
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	dsn := (&url.URL{Scheme: "file", Path: path}).String() + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(6)
	if _, err = db.Exec(schema); err != nil {
		closeResource(db)
		return nil, err
	}
	s := &server{
		db: db, dir: abs,
		listeners: make(map[chan update]int64),
		attempts:  make(map[string][]time.Time),
		hashSlots: make(chan struct{}, 3),
		shutdown:  make(chan struct{}),
	}
	return s, nil
}

type request struct {
	w                   http.ResponseWriter
	r                   *http.Request
	uid, sid            int64
	owner, pair, paused bool
}

type endpoint func(request) error

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	route := func(method, path string, login bool, fn endpoint) {
		mux.HandleFunc(method+" "+prefix+path, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			c := request{w: w, r: r, sid: id(r, "s")}
			var err error
			if login {
				c.uid, err = s.identity(r)
			}
			if err == nil && strings.Contains(path, "{s}") {
				if c.sid <= 0 {
					err = missing()
				} else {
					err = s.db.QueryRow(`SELECT owner=? AND d.space IS NULL,d.space IS NOT NULL, coalesce(d.loPaused OR d.hiPaused,0)
 FROM spaces s JOIN members m ON m.space=s.id LEFT JOIN direct d ON d.space=s.id WHERE s.id=? AND m.user=?`, c.uid, c.sid, c.uid).Scan(&c.owner, &c.pair, &c.paused)
					if err == nil && c.paused && method != "GET" && method != "DELETE" && !strings.HasSuffix(path, "/pause") && !strings.HasSuffix(path, "/search") && !strings.HasSuffix(path, "/read") {
						err = fail(409, "This conversation is paused.")
					}
					if errors.Is(err, sql.ErrNoRows) {
						err = forbidden()
					}
				}
			}
			if err == nil {
				err = fn(c)
			}
			if err != nil {
				var p problem
				if errors.Is(err, sql.ErrNoRows) {
					p = problem{404, "That item no longer exists."}
				} else if !errors.As(err, &p) {
					if r.Context().Err() != nil {
						return
					}
					log.Printf("Request failed on %s: %v", path, err)
					p = problem{500, "The server could not complete this request."}
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(p.code)
				_ = json.NewEncoder(w).Encode(obj{"error": p.msg})
			}
		})
	}
	mux.HandleFunc("GET /openapi.json", openAPI)
	mux.HandleFunc("GET /docs", guide)
	mux.HandleFunc("GET /docs/{$}", guide)
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /readyz", s.health)
	route("POST", "/connector", false, s.connector)
	route("GET", "/feed/{token}", false, s.feed)
	route("POST", "/github/{hook}", false, s.githubHook)
	route("GET", "/status", false, s.status)
	if s.desk != nil {
		mux.HandleFunc("POST "+prefix+"/local/connect", s.desk.guestActions)
		mux.HandleFunc("POST "+prefix+"/local/recents", s.desk.guestActions)
		mux.HandleFunc("POST "+prefix+"/local/forget", s.desk.guestActions)
		route("POST", "/local/sharing", false, s.sharing)
	}
	route("POST", "/register", false, s.register)
	route("POST", "/login", false, s.login)
	route("POST", "/logout", true, s.logout)
	route("GET", "/me", true, s.me)
	route("GET", "/pair", true, s.pairing)
	route("PATCH", "/me", true, s.profile)
	route("POST", "/password", true, s.changePassword)
	route("POST", "/join", true, s.join)
	route("POST", "/preview", false, s.preview)
	route("GET", "/watch", true, s.watch)
	route("GET", "/calls", true, s.liveCalls)
	route("POST", "/spaces", true, s.createSpace)
	const base = "/spaces/{s}"
	route("GET", base, true, s.snapshot)
	route("GET", base+"/integrations", true, s.integrations)
	route("POST", base+"/integrations", true, s.newIntegration)
	route("DELETE", base+"/integrations/{link}", true, s.removeIntegration)
	route("POST", base+"/direct", true, s.directChat)
	route("POST", base+"/pause", true, s.pauseChat)
	route("PATCH", base, true, s.updateSpace)
	route("POST", base+"/invites", true, s.invite)
	route("DELETE", base+"/invites", true, s.revoke)
	route("DELETE", base+"/members/{user}", true, s.remove)
	route("POST", base+"/rooms", true, s.createRoom)
	route("GET", base+"/calls", true, s.liveCalls)
	route("POST", base+"/search", true, s.search)
	route("POST", base+"/rooms/{room}/call", true, s.call)
	route("GET", base+"/rooms/{room}/messages", true, s.history)
	route("POST", base+"/rooms/{room}/messages", true, s.message)
	route("POST", base+"/rooms/{room}/read", true, s.markRead)
	route("PATCH", base+"/messages/{message}", true, s.editMessage)
	route("DELETE", base+"/messages/{message}", true, s.deleteMessage)
	route("POST", base+"/messages/{message}/react", true, s.react)
	route("POST", base+"/files", true, s.upload)
	route("GET", base+"/files/{file}", true, s.download)
	route("DELETE", base+"/files/{file}", true, s.deleteFile)
	route("POST", base+"/events", true, s.putEvent)
	route("PUT", base+"/events/{event}", true, s.putEvent)
	route("DELETE", base+"/events/{event}", true, s.deleteEvent)
	route("POST", base+"/events/{event}/rsvp", true, s.rsvp)
	route("GET", base+"/events/{event}/calendar.ics", true, s.calendar)
	route("GET", base+"/calendar.ics", true, s.calendar)
	route("GET", base+"/export", true, s.export)
	if s.demo {
		route("POST", "/demo", false, s.demoLogin)
	}
	mux.Handle("GET /", website())
	protected := http.NewCrossOriginProtection().Handler(mux)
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

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-version":
			fmt.Println(version)
			return
		case "openapi":
			data, err := handbook.ReadFile("manual/openapi.json")
			if err != nil {
				log.Fatal(err)
			}
			if _, err = os.Stdout.Write(data); err != nil {
				log.Fatal(err)
			}
			return
		case "manual":
			doc, err := buildGuide()
			if err != nil {
				log.Fatal(err)
			}
			if _, err = os.Stdout.Write(doc.data); err != nil {
				log.Fatal(err)
			}
			return
		case "check":
			if err := checkReady(os.Args[2:]); err != nil {
				log.Fatal(err)
			}
			return
		case "mcp":
			if err := serveMCP(os.Stdin, os.Stdout); err != nil {
				log.Fatal(err)
			}
			return
		}
	}
	vectorSocket := flag.String("vector-socket", os.Getenv("CORONA_VECTOR_SOCKET"), "Optional private Unix socket for local multilingual search")
	publicURL := flag.String("public-url", os.Getenv("CORONA_PUBLIC_URL"), "Canonical HTTPS origin for shared links")
	listen := flag.String("listen", "127.0.0.1:7474", "HTTP listen address or unix:/absolute/path for a private SSH tunnel")
	dir := flag.String("data", "runtime", "Persistent data folder")
	demo := flag.Bool("demo", false, "Disposable sample group for loopback only")
	demoLanguage := flag.String("demo-lang", "en", "Sample messages and events in demo mode (en or ru)")
	proxy := flag.Bool("proxy", false, "Require secure cookies behind a trusted HTTPS proxy")
	cert := flag.String("cert", "", "TLS certificate file")
	key := flag.String("key", "", "TLS private key file")
	dev := flag.Bool("allow-http", false, "Permit HTTP on a trusted test network")
	nearbyAddr := flag.String("nearby", "", "Optional native HTTPS address on one private IPv4 interface")
	launch := flag.Bool("open", false, "Open a local browser after startup")
	connections := flag.String("connections", "", "Optional local folder for remembered Mac connection identities")
	wifiInterface := flag.String("wifi-interface", "", "Preferred physical Wi-Fi interface for local sharing")
	connect := flag.Bool("connect-stdin", false, "Open a loopback-only browser connection using a Nearby code on standard input")
	skipLocalRelay := flag.Bool("no-nearby-relay", false, "Do not start a relay automatically on the selected Nearby interface")
	relayIP := flag.String("relay-ip", "", "Reachable IPv4 for an optional closed TURN relay")
	relayBind := flag.String("relay-bind", "0.0.0.0:3478", "UDP and TCP address for the optional TURN relay")
	relayOnly := flag.Bool("relay-only", false, "Use only TURN candidates in calls")
	flag.Usage = func() {
		out := flag.CommandLine.Output()

		_, _ = fmt.Fprintf(out, `Corona %s

  corona [flags]      Start the server
  corona -demo -open  Try a temporary group on this computer
  corona check [URL]  Test readiness and print the connection link
  corona manual       Write the offline guide to stdout
  corona openapi      Write the OpenAPI specification to stdout
  corona mcp          Run the read-only stdio connector
  corona version      Show the installed version

Server flags
`, version)
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	if *connect {
		if err := connectDesktop(); err != nil {
			log.Fatal(err)
		}
		return
	}
	socket, tunnel := strings.CutPrefix(*listen, "unix:")
	local := tunnel
	if tunnel {
		if *demo || *proxy || *cert != "" || *key != "" || *launch || *publicURL != "" || *nearbyAddr != "" || *relayIP != "" {
			log.Fatal("Private sockets cannot be combined with demo, proxy, TLS, a public URL, local sharing or automatic browser launch.")
		}
		if err := privateDir(socket); err != nil {
			log.Fatal(err)
		}
	} else {
		host, _, err := net.SplitHostPort(*listen)
		if err != nil {
			log.Fatal(err)
		}
		local = host == "localhost" || net.ParseIP(host).IsLoopback()
	}
	if *demo && *demoLanguage != "en" && *demoLanguage != "ru" {
		log.Fatal("Choose en or ru for -demo-lang.")
	}
	if *demo && !local {
		log.Fatal("Demo mode requires loopback.")
	}
	if !local && !*proxy && !*dev && *cert == "" {
		log.Fatal("Use TLS, a trusted TLS proxy or explicit -allow-http for a test network.")
	}
	if *demo {
		temp, err := os.MkdirTemp("", "corona-preview-*")
		if err != nil {
			log.Fatal(err)
		}
		defer func() {
			if err := os.RemoveAll(temp); err != nil {
				log.Printf("Remove temporary demo: %v", err)
			}
		}()
		*dir = temp
	}
	s, err := openServer(*dir)
	if err != nil {
		log.Fatal(err)
	}
	defer closeResource(s.db)
	defer s.searches.close()
	if *vectorSocket != "" {
		if !filepath.IsAbs(*vectorSocket) {
			log.Fatal("Use an absolute path for the vector socket.")
		}
		s.searches.encode = localEncoder(*vectorSocket)
	}
	s.ice, err = readICE(os.Getenv("CORONA_ICE_SERVERS"))
	if err != nil {
		log.Fatal(err)
	}
	s.publicURL, err = canonicalURL(*publicURL)
	if err != nil {
		log.Fatal(err)
	}
	s.demo = *demo
	s.tunnel = tunnel
	s.loopbackOnly = local && !*proxy && *cert == ""
	s.secure = *cert != "" || *proxy
	if *nearbyAddr != "" && !*skipLocalRelay && *relayIP == "" && len(s.ice) == 0 {
		if !s.loopbackOnly {
			log.Fatal("Nearby requires loopback for the browser UI.")
		}
		ip, _, e := net.SplitHostPort(*nearbyAddr)
		if e != nil || net.ParseIP(ip).To4() == nil || (!net.ParseIP(ip).IsPrivate() && !net.ParseIP(ip).IsLoopback()) {
			log.Fatal("Use one private IPv4 interface for Nearby.")
		}
		s.relay, err = startRelay(net.JoinHostPort(ip, "0"), ip, s.demo, true)
		if err != nil {
			log.Fatal(err)
		}
		defer closeResource(s.relay.service)
	}
	if *relayIP != "" {
		s.relay, err = startRelay(*relayBind, *relayIP, s.demo, s.secure)
		if err != nil {
			log.Fatal(err)
		}
		defer closeResource(s.relay.service)
	}
	if *relayOnly {
		available := s.relay != nil
		for _, ice := range s.ice {
			for _, url := range ice.URLs {
				if strings.HasPrefix(url, "turn:") || strings.HasPrefix(url, "turns:") {
					available = true
				}
			}
		}
		if !available {
			log.Fatal("Configure a TURN relay before choosing relay-only.")
		}
		s.relayOnly = true
	}
	if s.demo {
		if err = s.seedIn(*demoLanguage); err != nil {
			log.Fatal(err)
		}
	}
	if !local || s.secure || tunnel {
		var count int
		if err := s.db.QueryRow("SELECT count(*) FROM users").Scan(&count); err != nil {
			log.Fatal(err)
		}
		if count == 0 {
			if path := os.Getenv("CORONA_SETUP_FILE"); path != "" {
				code, readErr := os.ReadFile(path)
				if readErr != nil {
					log.Fatal("Cannot read setup file")
				}
				s.setup = strings.TrimSpace(string(code))
				if len(s.setup) < 16 || len(s.setup) > 128 || strings.ContainsAny(s.setup, "\n\r") {
					log.Fatal("Use a single setup code of 16 to 128 bytes")
				}
			} else {
				s.setup = secret(16)
				fmt.Println("One-time setup code:", s.setup)
			}
		}
	}
	var link *nearby
	if *nearbyAddr != "" {
		if !s.loopbackOnly {
			log.Fatal("Nearby requires a loopback-only browser listener.")
		}
		link, err = openNearby(*dir, *nearbyAddr, *demo)
		if err != nil {
			log.Fatal(err)
		}
		s.pairCode = link.code
	}
	if s.loopbackOnly && !s.demo && !tunnel {
		s.desk, err = newLocalDesk(*connections, *wifiInterface, os.Getenv("CORONA_CONTROL"), *skipLocalRelay)
		if err != nil {
			log.Fatal(err)
		}
		defer s.desk.close()
	}
	go s.reapCalls()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	h := &http.Server{Addr: *listen, Handler: s.routes(), ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 70 * time.Second, MaxHeaderBytes: 32768}
	var listener net.Listener
	if tunnel {
		listener, err = privateListener(socket)
	} else {
		listener, err = net.Listen("tcp", *listen)
	}
	if err != nil {
		log.Fatal(err)
	}
	var wifi *http.Server
	if link != nil {
		wifi = link.serve(h.Handler)
		fmt.Println("Nearby active on", link.listener.Addr(), ". Copy the pairing code in Account.")
	}
	scheme := "http"
	if *cert != "" {
		scheme = "https"
	}
	if tunnel {
		fmt.Printf("Corona %s on a private socket\n", version)
		fmt.Printf("SSH forwarding: -L 127.0.0.1:17474:%s\n", socket)
		fmt.Println("Connect after forwarding: http://127.0.0.1:17474/")
	} else {
		fmt.Printf("Corona %s at %s://%s\n", version, scheme, listener.Addr())
	}
	if s.publicURL != "" {
		fmt.Println("Connect:", s.publicURL+"/")
	} else if *proxy {
		fmt.Println("Set CORONA_PUBLIC_URL to show the HTTPS connection link.")
	}
	if *launch && local && !*proxy && *cert == "" {
		go launchBrowser(scheme + "://" + listener.Addr().String())
	}
	if s.demo {
		fmt.Println("Temporary demonstration. Data is discarded on exit.")
	} else {
		fmt.Printf("Storage: %s\n", s.dir)
	}
	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		close(s.shutdown)
		timeout, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if wifi != nil {
			stopHTTP(wifi, timeout)
		}
		stopHTTP(h, timeout)
		close(done)
	}()
	if *cert != "" {
		err = h.ServeTLS(listener, *cert, *key)
	} else {
		err = h.Serve(listener)
	}
	if !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	<-done
}
