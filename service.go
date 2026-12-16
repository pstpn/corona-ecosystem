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
	"strconv"
	"strings"
	"time"
)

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
	res, err := client.Get(address)
	if err != nil {
		return err
	}
	defer closeResource(res.Body)
	if res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/plain") {
		return errors.New("server is not ready")
	}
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
