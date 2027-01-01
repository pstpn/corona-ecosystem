// Corona serves the five web clients and their shared API from a single executable.
package main

import (
	"database/sql"
	"embed"
	"log"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/pstpn/corona-ecosystem/release"
)

//go:embed schema.sql
var schema string

//go:embed web
var bundle embed.FS

var version = release.Version

const prefix = "/api/v1"
const maxUpload = 64 << 20

type obj = map[string]any

func millis() int64 { return time.Now().UnixMilli() }

type server struct {
	// Lifetime and storage.
	started   time.Time
	shutdown  chan struct{}
	db        *sql.DB
	dir       string
	storageMu sync.RWMutex
	usage     usageCache
	searches  searchPool

	// Listener mode and first-account setup.
	demo         bool
	secure       bool
	loopbackOnly bool
	tunnel       bool
	pairCode     string
	setup        string
	publicURL    string
	desk         *localDesk

	// Sign-in throttling and updates.
	authMu      sync.Mutex
	limitMu     sync.Mutex
	attempts    map[string][]time.Time
	hashSlots   chan struct{}
	listenersMu sync.Mutex
	listeners   map[chan update]int64

	// Live calls.
	calls      callDirectory
	videoRelay *videoRelay
	ice        []iceOption
	relay      *relaySwitch
	relayOnly  bool
	push       *pushService
}

func main() {
	if runCommand(os.Args[1:]) {
		return
	}
	options := parseServerFlags()
	if options.connect {
		if err := connectDesktop(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := runServer(options); err != nil {
		log.Fatal(err)
	}
}

// The API generator checks these registrations against the public specification.
func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	route := func(method, path string, login bool, fn endpoint) {
		mux.HandleFunc(method+" "+prefix+path, s.handleAPI(method, path, login, fn))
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
	route("GET", "/server/usage", true, s.serverUsage)
	route("GET", "/pair", true, s.pairing)
	route("PATCH", "/me", true, s.profile)
	route("POST", "/password", true, s.changePassword)
	route("POST", "/join", true, s.join)
	route("POST", "/preview", false, s.preview)
	route("GET", "/watch", true, s.watch)
	route("GET", "/calls", true, s.liveCalls)
	route("POST", "/call-guest", false, s.guestCall)
	route("GET", "/notifications", true, s.notificationOptions)
	route("POST", "/notifications", true, s.registerNotifications)
	route("DELETE", "/notifications", true, s.removeNotifications)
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
	route("GET", base+"/rooms/{room}/call/playback/{view}", true, s.readPlayback)
	route("POST", base+"/rooms/{room}/call/playback/{view}/{offset}", true, s.writePlayback)
	route("GET", base+"/rooms/{room}/messages", true, s.history)
	route("POST", base+"/rooms/{room}/messages", true, s.message)
	route("POST", base+"/rooms/{room}/read", true, s.markRead)
	route("PATCH", base+"/messages/{message}", true, s.editMessage)
	route("DELETE", base+"/messages/{message}", true, s.deleteMessage)
	route("POST", base+"/messages/{message}/react", true, s.react)
	route("POST", base+"/messages/{message}/files", true, s.upload)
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
	return s.protectHTTP(mux)
}
