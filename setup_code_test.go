package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSetupCode(t *testing.T) {
	const invocation = "1234567890abcdef0123456789abcdef"
	for _, tc := range []struct {
		name             string
		succeed, journal bool
	}{
		{"pending", true, true}, {"archived", false, false}, {"register-during-read", false, true},
		{"restarted", false, true}, {"inactive", false, false}, {"bad-id", false, false},
		{"malformed", false, true}, {"missing", false, true}, {"redirect", false, false},
		{"demo", false, false}, {"no-challenge", false, false}, {"wrong-service", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code := secret(16)
			checks, units, queries := 0, 0, 0
			ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if req.URL.Path != prefix+"/status" {
					t.Error("unexpected request")
					http.NotFound(w, req)
					return
				}
				if tc.name == "redirect" {
					http.Redirect(w, req, "/redirected", http.StatusTemporaryRedirect)
					return
				}
				checks++
				pending := tc.name != "archived" && (tc.name != "register-during-read" || checks == 1)
				name := "Corona"
				if tc.name == "wrong-service" {
					name = "different"
				}
				_ = send(w, obj{"name": name, "needsSetup": pending, "setupCodeRequired": tc.name != "no-challenge", "demo": tc.name == "demo"})
			}))
			defer ts.Close()
			reader := setupReader{statusURL: ts.URL + prefix + "/status", run: func(ctx context.Context, tool string, args ...string) ([]byte, error) {
				if tool == "systemctl" {
					units++
					id, state := invocation, "active"
					if tc.name == "bad-id" {
						id = ""
					}
					if tc.name == "restarted" && units > 1 {
						id = strings.Repeat("b", 32)
					}
					if tc.name == "inactive" {
						state = "inactive"
					}
					return fmt.Appendf(nil, "InvocationID=%s\nActiveState=%s\n", id, state), nil
				}
				queries++
				flags := strings.Join(args, " ")
				if tool != "journalctl" || !strings.Contains(flags, "_SYSTEMD_UNIT=corona.service") || !strings.Contains(flags, "_SYSTEMD_INVOCATION_ID="+invocation) {
					t.Fatal("unscoped journal")
				}
				if tc.name == "missing" {
					return nil, errors.New("private output " + code)
				}
				line := setupPrefix + code + "\n"
				if tc.name == "malformed" {
					line += "extra\n"
				}
				return []byte(line), nil
			}}
			result, err := reader.current(t.Context())
			if tc.succeed && (err != nil || result != code) {
				t.Fatal("current service code unavailable")
			}
			if !tc.succeed && (result != "" || err == nil || strings.Contains(err.Error(), code)) {
				t.Fatal("expected failure with no secret")
			}
			if (queries == 1) != tc.journal {
				t.Fatal("unexpected access to the journal")
			}
		})
	}
	var out bytes.Buffer
	if err := printSetupCode(&out, []string{"invalid"}); err == nil || out.Len() != 0 {
		t.Fatal("unexpected arguments were accepted")
	}
}
