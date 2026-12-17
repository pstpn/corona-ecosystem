package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestServerListenModes(t *testing.T) {
	for _, tc := range []struct {
		name    string
		options serverOptions
		local   bool
		valid   bool
	}{
		{"local", serverOptions{listen: "127.0.0.1:7474"}, true, true},
		{"local IPv6", serverOptions{listen: "[::1]:7474"}, true, true},
		{"local demo", serverOptions{listen: "localhost:7474", demo: true, demoLanguage: "ru"}, true, true},
		{"invalid language", serverOptions{listen: "localhost:7474", demo: true, demoLanguage: "de"}, false, false},
		{"public HTTP", serverOptions{listen: ":7474"}, false, false},
		{"proxy", serverOptions{listen: ":7474", proxy: true}, false, true},
		{"TLS", serverOptions{listen: ":7474", certFile: "cert.pem", keyFile: "key.pem"}, false, true},
		{"test HTTP", serverOptions{listen: ":7474", allowHTTP: true}, false, true},
		{"public demo", serverOptions{listen: ":7474", demo: true, demoLanguage: "en", allowHTTP: true}, false, false},
		{"tunnel with proxy", serverOptions{listen: "unix:/test/socket", proxy: true}, false, false},
		{"empty socket", serverOptions{listen: "unix:"}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mode, err := tc.options.listenMode()
			if (err == nil) != tc.valid || mode.local != tc.local {
				t.Fatalf("mode = %+v, error = %v", mode, err)
			}
		})
	}
}

func TestSetupFileOnlyForFirstAccount(t *testing.T) {
	s, handler := fixture(t)
	path := filepath.Join(t.TempDir(), "setup")
	t.Setenv("CORONA_SETUP_FILE", path)
	if err := s.prepareSetupCode(); err == nil {
		t.Fatal("missing setup file was ignored")
	}
	code := secret(16)
	if err := os.WriteFile(path, []byte(code+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.prepareSetupCode(); err != nil || s.setup != code {
		t.Fatal("could not load setup code")
	}
	s.setup = ""
	setup(t, handler)
	if err := s.prepareSetupCode(); err != nil || s.setup != "" {
		t.Fatal("setup was enabled after registration")
	}
}

func TestRelaySelection(t *testing.T) {
	for _, tc := range []struct {
		address string
		relay   bool
	}{
		{"stun:relay.example.test", false},
		{"turn:relay.example.test:3478", true},
		{"turns:relay.example.test:5349", true},
	} {
		s := server{ice: []iceOption{{URLs: []string{tc.address}}}}
		if s.hasRelay() != tc.relay {
			t.Errorf("wrong relay flag for %q", tc.address)
		}
	}
}
