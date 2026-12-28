package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Validate how the server will be reached before creating any files.
type listenMode struct {
	local  bool
	socket string
}

func (opt serverOptions) listenMode() (listenMode, error) {
	if socket, tunnel := strings.CutPrefix(opt.listen, "unix:"); tunnel {
		if opt.demo || opt.proxy || opt.certFile != "" || opt.keyFile != "" || opt.openBrowser ||
			opt.publicURL != "" || opt.nearbyAddr != "" || opt.relayIP != "" {
			return listenMode{}, errors.New("private sockets cannot use demo, proxy, TLS, a public URL, local sharing or browser launch")
		}
		if err := privateDir(socket); err != nil {
			return listenMode{}, err
		}
		return listenMode{socket: socket, local: true}, nil
	}
	host, _, err := net.SplitHostPort(opt.listen)
	if err != nil {
		return listenMode{}, err
	}
	local := host == "localhost" || net.ParseIP(host).IsLoopback()
	if opt.demo && opt.demoLanguage != "en" && opt.demoLanguage != "ru" {
		return listenMode{}, errors.New("choose en or ru for -demo-lang")
	}
	if opt.demo && !local {
		return listenMode{}, errors.New("demo mode requires loopback")
	}
	if !local && !opt.proxy && !opt.allowHTTP && opt.certFile == "" {
		return listenMode{}, errors.New("use TLS, a trusted TLS proxy or explicit -allow-http for a test network")
	}
	return listenMode{local: local}, nil
}

func runServer(opt serverOptions) error {
	mode, err := opt.listenMode()
	if err != nil {
		return err
	}
	if opt.demo {
		dir, err := os.MkdirTemp("", "corona-preview-*")
		if err != nil {
			return err
		}
		defer func() {
			if err := os.RemoveAll(dir); err != nil {
				log.Printf("Remove temporary demo: %v", err)
			}
		}()
		opt.dataDir = dir
	}

	s, err := openServer(opt.dataDir)
	if err != nil {
		return err
	}
	defer closeResource(s.db)
	defer s.searches.close()

	if err = s.configure(opt, mode); err != nil {
		return err
	}
	if s.push != nil {
		defer s.push.stop()
	}
	if s.relay != nil {
		defer closeResource(s.relay.service)
	}
	if s.demo {
		if err := s.seedIn(opt.demoLanguage); err != nil {
			return err
		}
	}
	if !mode.local || s.secure || s.tunnel {
		if err := s.prepareSetupCode(); err != nil {
			return err
		}
	}
	var link *nearby
	if opt.nearbyAddr != "" {
		if !s.loopbackOnly {
			return errors.New("use a loopback-only browser listener for Nearby")
		}
		link, err = openNearby(opt.dataDir, opt.nearbyAddr, opt.demo)
		if err != nil {
			return err
		}
		s.pairCode = link.code
	}
	if s.loopbackOnly && !s.demo && !s.tunnel {
		s.desk, err = newLocalDesk(opt.connections, opt.wifiInterface, os.Getenv("CORONA_CONTROL"), opt.skipLocalRelay)
		if err != nil {
			return err
		}
		defer s.desk.close()
	}
	if address := os.Getenv("CORONA_VIDEO_RELAY_ADDR"); address != "" {
		if !s.secure || s.demo || s.tunnel {
			return errors.New("video relay requires a public HTTPS server")
		}
		video, err := s.startVideoRelay(address, os.Getenv("CORONA_VIDEO_RELAY_CERT"), os.Getenv("CORONA_VIDEO_RELAY_KEY"))
		if err != nil {
			return err
		}
		defer closeResource(video)
	}
	return s.listenAndServe(opt, mode, link)
}

func (s *server) configure(opt serverOptions, mode listenMode) error {
	if opt.searchIndexes != "" {
		count, err := strconv.Atoi(opt.searchIndexes)
		if err != nil || count < 1 {
			return errors.New("search-indexes must be a positive integer")
		}
		s.searches.capacity = count
	}
	s.demo = opt.demo
	s.tunnel = mode.socket != ""
	s.loopbackOnly = mode.local && !opt.proxy && opt.certFile == ""
	s.secure = opt.certFile != "" || opt.proxy
	if opt.vectorSocket != "" {
		if !filepath.IsAbs(opt.vectorSocket) {
			return errors.New("use an absolute path for the vector socket")
		}
		s.searches.encode = localEncoder(opt.vectorSocket)
	}
	var err error
	s.ice, err = readICE(os.Getenv("CORONA_ICE_SERVERS"))
	if err != nil {
		return err
	}
	s.publicURL, err = canonicalURL(opt.publicURL)
	if err != nil {
		return err
	}

	s.relay, err = s.configuredRelay(opt)
	if err != nil {
		return err
	}
	if opt.relayOnly && !s.hasRelay() {
		return errors.New("configure a TURN relay before choosing relay-only")
	}
	s.relayOnly = opt.relayOnly
	if !s.demo {
		if file := os.Getenv("CORONA_PUSH_CONFIG"); file != "" {
			if !s.secure {
				if s.relay != nil {
					closeResource(s.relay.service)
				}
				return errors.New("push delivery requires HTTPS or a trusted proxy")
			}
			s.push, err = newPushService(s, file)
			if err != nil {
				if s.relay != nil {
					closeResource(s.relay.service)
				}
				return err
			}
		}
	}
	return nil
}

// An explicit relay or ICE configuration takes precedence over automatic LAN sharing.
func (s *server) configuredRelay(opt serverOptions) (*relaySwitch, error) {
	if opt.relayIP != "" {
		return startRelay(opt.relayBind, opt.relayIP, s.demo, s.secure)
	}
	if opt.nearbyAddr == "" || opt.skipLocalRelay || len(s.ice) > 0 {
		return nil, nil
	}
	if !s.loopbackOnly {
		return nil, errors.New("bind the browser interface to loopback for Nearby")
	}
	host, _, err := net.SplitHostPort(opt.nearbyAddr)
	ip := net.ParseIP(host)
	if err != nil || ip.To4() == nil || (!ip.IsPrivate() && !ip.IsLoopback()) {
		return nil, errors.New("use one private IPv4 interface for Nearby")
	}
	return startRelay(net.JoinHostPort(host, "0"), host, s.demo, true)
}

func (s *server) listenAndServe(opt serverOptions, mode listenMode, link *nearby) error {
	var listener net.Listener
	var err error
	if s.tunnel {
		listener, err = privateListener(mode.socket)
	} else {
		listener, err = net.Listen("tcp", opt.listen)
	}
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go s.reapCalls()
	host := &http.Server{
		Addr:              opt.listen,
		Handler:           s.routes(),
		ReadHeaderTimeout: 8 * time.Second,
		IdleTimeout:       70 * time.Second,
		MaxHeaderBytes:    32768,
	}
	var wifi *http.Server
	if link != nil {
		wifi = link.serve(host.Handler)
		fmt.Println("Nearby active on", link.listener.Addr(), ". Copy the pairing code in Account.")
	}
	s.announce(opt, mode, listener.Addr())
	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		close(s.shutdown)
		timeout, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if wifi != nil {
			stopHTTP(wifi, timeout)
		}
		stopHTTP(host, timeout)
		close(done)
	}()
	if opt.certFile != "" {
		err = host.ServeTLS(listener, opt.certFile, opt.keyFile)
	} else {
		err = host.Serve(listener)
	}
	stop()
	<-done
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (s *server) announce(opt serverOptions, mode listenMode, addr net.Addr) {
	scheme := "http"
	if opt.certFile != "" {
		scheme = "https"
	}
	if s.tunnel {
		fmt.Printf("Corona %s on a private socket\n", version)
		fmt.Printf("SSH forwarding: -L 127.0.0.1:17474:%s\n", mode.socket)
		fmt.Println("Connect after forwarding: http://127.0.0.1:17474/")
	} else {
		fmt.Printf("Corona %s at %s://%s\n", version, scheme, addr)
	}
	if s.publicURL != "" {
		fmt.Println("Connect:", s.publicURL+"/")
	} else if opt.proxy {
		fmt.Println("Set CORONA_PUBLIC_URL to show the HTTPS connection link.")
	}
	if opt.openBrowser && mode.local && !opt.proxy && opt.certFile == "" {
		go launchBrowser(scheme + "://" + addr.String())
	}
	if s.demo {
		fmt.Println("Temporary demonstration. Data is discarded on exit.")
	} else {
		fmt.Printf("Storage: %s\n", s.dir)
	}
}
