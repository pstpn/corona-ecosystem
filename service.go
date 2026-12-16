package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// An SSH client may forward its own loopback port to this socket. Keep
// the socket private even during the interval between bind and chmod.
func privateDir(socket string) error {
	if !filepath.IsAbs(socket) || strings.ContainsAny(socket, "\r\n\x00") {
		return errors.New("use an absolute socket path in a private directory")
	}
	info, err := os.Lstat(filepath.Dir(socket))
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return errors.New("use a private directory with mode 0700 for the server socket")
	}
	return nil
}

func privateListener(socket string) (net.Listener, error) {
	if err := privateDir(socket); err != nil {
		return nil, err
	}
	// Never unlink an existing socket. Another server may own it.
	listener, err := net.Listen("unix", socket)
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(socket, 0600); err != nil {
		closeResource(listener)
		return nil, err
	}
	return listener, nil
}

func canonicalURL(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", errors.New("use a public HTTPS origin without a path, query, credentials or fragment")
	}
	return "https://" + u.Host, nil
}

func acceptsGzip(header string) bool {
	for _, part := range strings.Split(header, ",") {
		coding, param, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(coding), "gzip") {
			continue
		}
		if param == "" {
			return true
		}
		k, v, _ := strings.Cut(strings.TrimSpace(param), "=")
		q, e := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return strings.EqualFold(strings.TrimSpace(k), "q") && e == nil && q > 0 && q <= 1
	}
	return false
}

func (s *server) health(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.Path == "/readyz" {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var n int
		if s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM users)").Scan(&n) != nil {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		select {
		case <-s.shutdown:
			http.Error(w, "draining", http.StatusServiceUnavailable)
			return
		default:
		}
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = fmt.Fprintln(w, "ok")
}

func checkReady(args []string) error {
	address := "http://127.0.0.1:7474/readyz"
	if len(args) > 1 {
		return errors.New("usage: corona check [readiness-url]")
	}
	if len(args) == 1 {
		address = args[0]
	}
	client := &http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequest(http.MethodGet, address, nil)
	if err != nil || req.URL.User != nil || req.URL.RawQuery != "" || req.URL.Fragment != "" || req.URL.Hostname() == "" || (req.URL.Scheme != "https" && req.URL.Scheme != "http") {
		return errors.New("use a readiness URL without credentials, query or fragment")
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer closeResource(res.Body)
	data, err := io.ReadAll(io.LimitReader(res.Body, 16))
	if err != nil || res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/plain") || strings.TrimSpace(string(data)) != "ok" {
		return errors.New("server is not ready")
	}
	// Only use a configured origin for a local probe. Never turn request
	// paths, setup codes or a remote server's response into clickable links.
	connect := req.URL.Scheme + "://" + req.URL.Host
	if len(args) == 0 {
		public, err := canonicalURL(os.Getenv("CORONA_PUBLIC_URL"))
		if err != nil {
			return err
		}
		if public != "" {
			connect = public
		}
	}
	fmt.Println("Connect:", connect+"/")
	return nil
}

// Only for cleanup. Writes that commit data must check and return Close errors.
func closeResource(c io.Closer) {
	if err := c.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
		log.Printf("Close %T: %v", c, err)
	}
}

func rollback(tx *sql.Tx) {
	if err := tx.Rollback(); err != nil && !errors.Is(err, sql.ErrTxDone) {
		log.Printf("Roll back transaction: %v", err)
	}
}

func stopHTTP(h *http.Server, ctx context.Context) {
	if err := h.Shutdown(ctx); err != nil {
		log.Printf("Stop server: %v", err)
		closeResource(h)
	}
}
