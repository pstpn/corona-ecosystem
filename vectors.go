package main

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"net"
	"os"
	"sort"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"
)

// An optional local encoder receives only text. Membership, record IDs,
// filtering, ranking and the in-memory cache stay in the Corona process.
type vector [384]float32
type encoder func(context.Context, []string) ([]vector, error)

func localEncoder(path string) encoder {
	return func(ctx context.Context, texts []string) ([]vector, error) {
		info, err := os.Lstat(path)
		if err != nil || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0077 != 0 {
			return nil, errors.New("a private vector socket is required")
		}
		var dialer net.Dialer
		conn, err := dialer.DialContext(ctx, "unix", path)
		if err != nil {
			return nil, err
		}
		defer closeResource(conn)
		stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
		defer stop()
		if err = json.NewEncoder(conn).Encode(texts); err != nil {
			return nil, err
		}
		result := make([]vector, len(texts))
		if err = binary.Read(conn, binary.LittleEndian, &result); err != nil {
			return nil, err
		}
		for i := range result {
			norm := similarity(&result[i], &result[i])
			if math.IsNaN(norm) || norm < 0.98 || norm > 1.02 {
				return nil, errors.New("expected unit vectors")
			}
		}
		return result, nil
	}
}

func similarity(a, b *vector) float64 {
	var dot float64
	for i, v := range a {
		dot += float64(v) * float64(b[i])
	}
	return dot
}

const vectorLimit = 1024

type vectorRow struct {
	index int
	key   [32]byte
	data  atomic.Pointer[vector]
}

type vectorIndex struct {
	rows    []vectorRow
	cancel  context.CancelFunc
	running atomic.Bool
	retry   atomic.Int64
}

func (v *vectorIndex) stop() {
	if v != nil && v.cancel != nil {
		v.cancel()
	}
}

// Only rank content, never infer a person or channel. Keep the input small
// and skip names on message and file records so they do not dominate matches.
func vectorText(r *record) string {
	value := r.Detail
	switch r.Kind {
	case "file":
		value = r.Title + " " + r.text
	case "event":
		value = r.Title + " " + r.Detail
	case "message":
	default:
		return ""
	}
	if len(value) > 1024 {
		value = value[:1024]
		for !utf8.ValidString(value) {
			value = value[:len(value)-1]
		}
	}
	return strings.TrimSpace(value)
}

func newVectorIndex(records []record, previous *vectorIndex) *vectorIndex {
	old := make(map[[32]byte]*vector)
	if previous != nil {
		for i := range previous.rows {
			row := &previous.rows[i]
			if value := row.data.Load(); value != nil {
				old[row.key] = value
			}
		}
	}
	next := &vectorIndex{rows: make([]vectorRow, 0, min(len(records), vectorLimit))}
	for i := range records {
		if len(next.rows) >= vectorLimit {
			break
		}
		text := vectorText(&records[i])
		if text == "" {
			continue
		}
		key := sha256.Sum256([]byte(text))
		next.rows = append(next.rows, vectorRow{index: i, key: key})
		next.rows[len(next.rows)-1].data.Store(old[key])
	}
	return next
}

// Batches yield between requests. A newly posted message reuses unchanged
// vectors from this same space, including work finished during an earlier query.
func (v *vectorIndex) start(parent context.Context, encode encoder, docs []record) {
	if time.Now().Unix() < v.retry.Load() || !v.running.CompareAndSwap(false, true) {
		return
	}
	ctx, cancel := context.WithCancel(parent)
	v.cancel = cancel
	go func() {
		defer v.running.Store(false)
		defer cancel()
		for i := 0; i < len(v.rows); {
			var batch []*vectorRow
			var texts []string
			for i < len(v.rows) && len(batch) < 8 {
				row := &v.rows[i]
				i++
				if row.data.Load() == nil {
					batch = append(batch, row)
					texts = append(texts, vectorText(&docs[row.index]))
				}
			}
			if len(texts) == 0 || ctx.Err() != nil {
				return
			}
			step, done := context.WithTimeout(ctx, 4*time.Second)
			vectors, err := encode(step, texts)
			done()
			if err != nil || len(vectors) != len(batch) {
				v.retry.Store(time.Now().Unix() + 20)
				return
			}
			for n, row := range batch {
				row.data.Store(&vectors[n])
			}
		}
	}()
}

type rankedRow struct {
	index  int
	cosine float64
	direct int
	score  float64
}

// When all 48 positions are occupied, re-rank existing matches only.
// This keeps the total from counting a record outside the returned page twice.
func (c *catalog) related(ctx context.Context, p *searchPool, query string, kind uint64, seen map[int]bool) ([]rankedRow, string) {
	v := c.vectors
	if v == nil || len(v.rows) == 0 || kind > 3 || utf8.RuneCountInString(query) < 3 {
		return nil, "off"
	}
	if v.retry.Load() > time.Now().Unix() {
		return nil, "unavailable"
	}
	if !v.running.Load() {
		for i := range v.rows {
			if v.rows[i].data.Load() == nil {
				v.start(p.life, p.encode, c.records)
				break
			}
		}
	}
	state := "ready"
	if v.running.Load() {
		state = "indexing"
		if v.rows[0].data.Load() == nil {
			return nil, state
		}
	}
	wait, done := context.WithTimeout(ctx, 180*time.Millisecond)
	defer done()
	q, err := p.encode(wait, []string{query})
	if err != nil || len(q) != 1 {
		return nil, "unavailable"
	}
	var extra []rankedRow
	for i := range v.rows {
		row := &v.rows[i]
		value := row.data.Load()
		if value == nil || (len(seen) >= 48 && !seen[row.index]) || (kind != 0 && recordKind[c.records[row.index].Kind] != kind) {
			continue
		}
		if dot := similarity(&q[0], value); dot >= 0.42 {
			extra = append(extra, rankedRow{index: row.index, cosine: dot})
		}
	}
	sort.SliceStable(extra, func(i, j int) bool { return extra[i].cosine > extra[j].cosine })
	return extra, state
}

// Keep full word matches and single-word corrections ahead of suggestions.
// A match on just one common word in a longer question should not crowd out
// a more relevant sentence. Keep the sparse order within each group.
func combineRanks(query string, sparse, dense []rankedRow) []rankedRow {
	if len(dense) == 0 {
		return sparse
	}
	words := map[string]bool{}
	for _, word := range strings.FieldsFunc(query, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }) {
		if utf8.RuneCountInString(word) > 1 && len(word) <= 128 {
			words[strings.ToLower(word)] = true
		}
	}
	out := make([]rankedRow, 0, len(sparse)+5)
	picked := make(map[int]bool)
	byRow := make(map[int]rankedRow, len(sparse))
	for i, r := range sparse {
		byRow[r.index] = r
		if r.direct >= len(words) || (len(words) == 1 && i == 0) {
			out = append(out, r)
			picked[r.index] = true
		}
	}
	choices, added := 0, 0
	for _, r := range dense {
		if picked[r.index] {
			continue
		}
		if old, ok := byRow[r.index]; ok {
			r = old
		} else {
			if len(sparse)+added >= 48 {
				continue
			}
			r.score = r.cosine
			added++
		}
		out = append(out, r)
		picked[r.index] = true
		choices++
		if choices == 5 {
			break
		}
	}
	for _, r := range sparse {
		if !picked[r.index] {
			out = append(out, r)
		}
	}
	return out
}
