package main

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

const setupPrefix = "One-time setup code: "

// Only an empty server needs a first-owner challenge. Never print a code
// supplied by the operator. The generated value belongs to this process.
func (s *server) prepareSetupCode() error {
	var initialized bool
	if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users)").Scan(&initialized); err != nil {
		return err
	}
	if initialized {
		return nil
	}
	path := os.Getenv("CORONA_SETUP_FILE")
	if path == "" {
		s.setup = secret(16)
		fmt.Println(setupPrefix + s.setup)
		return nil
	}
	code, err := os.ReadFile(path)
	if err != nil {
		return errors.New("cannot read the file specified by CORONA_SETUP_FILE")
	}
	s.setup = strings.TrimSpace(string(code))
	if len(s.setup) < 16 || len(s.setup) > 128 || strings.ContainsAny(s.setup, "\n\r") {
		return errors.New("use a single setup code of 16 to 128 bytes")
	}
	return nil
}

// The command reads the packaged unit locally. Neither a URL nor a unit name
// comes from the caller. The status endpoint never receives or returns the code.
func printSetupCode(out io.Writer, args []string) error {
	if len(args) != 0 {
		return errors.New("usage: sudo corona setup-code")
	}
	if runtime.GOOS != "linux" {
		return errors.New("run sudo corona setup-code on the Linux host running corona.service")
	}
	if os.Geteuid() != 0 {
		return errors.New("administrator access required: sudo corona setup-code")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	reader := setupReader{
		statusURL: "http://127.0.0.1:7474" + prefix + "/status",
		run: func(ctx context.Context, tool string, args ...string) ([]byte, error) {
			cmd := exec.CommandContext(ctx, "/usr/bin/"+tool, args...)
			cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C"}
			return cmd.Output()
		},
	}
	code, err := reader.current(ctx)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(out, code)
	return err
}

type setupReader struct {
	statusURL string
	run       func(context.Context, string, ...string) ([]byte, error)
}

func (r setupReader) invocation(ctx context.Context) (string, error) {
	out, err := r.run(ctx, "systemctl", "show", "corona.service", "--no-pager", "--property=ActiveState", "--property=InvocationID")
	if err != nil {
		return "", errors.New("cannot read corona.service; check systemctl status corona.service")
	}
	var id string
	var active bool
	for line := range strings.Lines(string(out)) {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		switch key {
		case "ActiveState":
			active = value == "active"
		case "InvocationID":
			id = value
		}
	}
	if !active {
		return "", errors.New("corona.service is not running")
	}
	if data, err := hex.DecodeString(id); err != nil || len(data) != 16 || id == strings.Repeat("0", 32) {
		return "", errors.New("cannot identify the current run of corona.service")
	}
	return id, nil
}

func (r setupReader) pending(ctx context.Context) error {
	unavailable := errors.New("cannot verify the local Corona server; run corona check")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.statusURL, nil)
	if err != nil {
		return unavailable
	}
	client := http.Client{
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Do(req)
	if err != nil {
		return unavailable
	}
	defer closeResource(res.Body)
	var state struct {
		Name              string
		NeedsSetup        *bool
		SetupCodeRequired bool
		Demo              bool
		PrivateTunnel     bool
		LocalDesktop      bool
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 4097))
	if err != nil || res.StatusCode != http.StatusOK || len(data) > 4096 || json.Unmarshal(data, &state) != nil {
		return unavailable
	}
	if state.Name != "Corona" || state.NeedsSetup == nil || state.Demo || state.PrivateTunnel || state.LocalDesktop {
		return unavailable
	}
	if !*state.NeedsSetup {
		return errors.New("setup is complete; sign in or ask a space owner for an invitation")
	}
	if !state.SetupCodeRequired {
		return errors.New("this server does not require a setup code")
	}
	return nil
}

func (r setupReader) current(ctx context.Context) (string, error) {
	id, err := r.invocation(ctx)
	if err != nil {
		return "", err
	}
	if err = r.pending(ctx); err != nil {
		return "", err
	}
	out, err := r.run(ctx, "journalctl", "--quiet", "--no-pager", "--output=cat", "--lines=1",
		"--grep=^"+setupPrefix, "_SYSTEMD_UNIT=corona.service", "_SYSTEMD_INVOCATION_ID="+id)
	line := strings.TrimSuffix(string(out), "\n")
	code, ok := strings.CutPrefix(line, setupPrefix)
	raw, decodeErr := base64.RawURLEncoding.Strict().DecodeString(code)
	if err != nil || !ok || decodeErr != nil || len(code) != 22 || len(raw) != 16 {
		return "", errors.New("no generated code found for this run; check the journal or your CORONA_SETUP_FILE setting")
	}
	// A restart or the first registration can race the journal lookup.
	current, err := r.invocation(ctx)
	if err != nil || current != id {
		return "", errors.New("corona.service changed during lookup; run the command again")
	}
	if err = r.pending(ctx); err != nil {
		return "", err
	}
	return code, nil
}
