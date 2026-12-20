package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime/metrics"
	"sync"
	"time"
)

// Cache the database aggregates only while an owner is checking the panel.
// No background worker, event log or per-account activity history is needed.
type usageCache struct {
	mu      sync.Mutex
	sampled time.Time
	totals  usageTotals
}

type usageTotals struct {
	Accounts    int64 `json:"accounts"`
	Spaces      int64 `json:"spaces"`
	Messages    int64 `json:"messages"`
	Files       int64 `json:"files"`
	UploadBytes int64 `json:"uploadBytes"`
	Events      int64 `json:"events"`
}

type usageSnapshot struct {
	usageTotals
	SearchIndexes   int    `json:"searchIndexes"`
	SearchLimit     int    `json:"searchLimit"`
	UptimeMs        int64  `json:"uptimeMs"`
	CPUMs           *int64 `json:"cpuMs"`
	MemoryBytes     int64  `json:"memoryBytes"`
	MemoryKind      string `json:"memoryKind"`
	AvailableBytes  *int64 `json:"availableBytes"`
	DatabaseBytes   int64  `json:"databaseBytes"`
	Connected       int    `json:"connected"`
	Calls           int    `json:"calls"`
	Participants    int    `json:"participants"`
	RelayConfigured bool   `json:"relayConfigured"`
	PushConfigured  bool   `json:"pushConfigured"`
	PushAccepted    uint64 `json:"pushAccepted"`
	PushFailed      uint64 `json:"pushFailed"`
	PushDropped     uint64 `json:"pushDropped"`
}

// Only the account that initialized the server has server-level access.
// Owning another space does not grant access. A demo has no private owner.
func (s *server) canViewUsage(id int64) bool {
	return id == 1 && !s.demo
}

func (s *server) usageTotals(ctx context.Context) (usageTotals, error) {
	cache := &s.usage
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if time.Since(cache.sampled) < 5*time.Second {
		return cache.totals, nil
	}
	var v usageTotals
	err := s.db.QueryRowContext(ctx, `SELECT
		(SELECT count(*) FROM users),
		(SELECT count(*) FROM spaces) - (SELECT count(*) FROM direct),
		(SELECT count(*) FROM messages),
		(SELECT count(*) FROM files),
		(SELECT coalesce(sum(size), 0) FROM files),
		(SELECT count(*) FROM events)`).Scan(&v.Accounts, &v.Spaces, &v.Messages, &v.Files, &v.UploadBytes, &v.Events)
	if err != nil {
		return v, err
	}
	cache.sampled, cache.totals = time.Now(), v
	return v, nil
}

func (s *server) serverUsage(c request) error {
	if !s.canViewUsage(c.uid) {
		return forbidden()
	}
	ctx, cancel := context.WithTimeout(c.r.Context(), 2*time.Second)
	defer cancel()
	totals, err := s.usageTotals(ctx)
	if err != nil {
		return err
	}
	databaseBytes, err := databaseSize(s.dir)
	if err != nil {
		return err
	}
	snapshot := usageSnapshot{
		usageTotals:     totals,
		UptimeMs:        time.Since(s.started).Milliseconds(),
		DatabaseBytes:   databaseBytes,
		RelayConfigured: s.hasRelay(),
		Connected:       s.connectedAccounts(),
	}
	snapshot.Calls, snapshot.Participants = s.calls.counts()
	snapshot.SearchIndexes, snapshot.SearchLimit = s.searches.usage()
	if p := s.push; p != nil {
		snapshot.PushConfigured = true
		snapshot.PushAccepted = p.accepted.Load()
		snapshot.PushFailed = p.failed.Load()
		snapshot.PushDropped = p.dropped.Load()
	}
	snapshot.resources(s.dir)
	if snapshot.MemoryBytes == 0 {
		sample := []metrics.Sample{{Name: "/memory/classes/heap/objects:bytes"}}
		metrics.Read(sample)
		snapshot.MemoryKind = "heap"
		snapshot.MemoryBytes = int64(sample[0].Value.Uint64())
	}
	return send(c.w, snapshot)
}

func databaseSize(dir string) (int64, error) {
	var total int64
	// Include SQLite side files without traversing user directories.
	for _, name := range []string{"corona.db", "corona.db-wal", "corona.db-shm"} {
		info, err := os.Stat(filepath.Join(dir, name))
		if errors.Is(err, os.ErrNotExist) && name != "corona.db" {
			continue
		}
		if err != nil {
			return 0, err
		}
		total += info.Size()
	}

	return total, nil
}

func (s *server) connectedAccounts() int {
	s.listenersMu.Lock()
	defer s.listenersMu.Unlock()
	online := make(map[int64]struct{})
	for _, uid := range s.listeners {
		online[uid] = struct{}{}
	}
	return len(online)
}

func (d *callDirectory) counts() (calls, participants int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, room := range d.rooms {
		if len(room.peers) == 0 {
			continue
		}
		calls++
		participants += len(room.peers)
	}
	return calls, participants
}
