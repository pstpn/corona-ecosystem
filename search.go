package main

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/tetratelabs/wazero"
	wasm "github.com/tetratelabs/wazero/api"
)

//go:embed search/index.wasm
var lens []byte

// Each space has an isolated module. Only one copy of the instructions is
// compiled. A content change invalidates that space before the next search.
type searchPool struct {
	capacity  int
	available chan struct{}
	encode    encoder
	life      context.Context
	stop      context.CancelFunc
	mu        sync.Mutex
	epochs    sync.Map
	runtime   wazero.Runtime
	compiled  wazero.CompiledModule
	spaces    map[int64]*searchSlot
	building  chan struct{}
	closed    bool
}

type record struct {
	Kind    string  `json:"kind"`
	ID      int64   `json:"id"`
	Room    int64   `json:"room"`
	Title   string  `json:"title"`
	Detail  string  `json:"detail"`
	Date    int64   `json:"date"`
	Related bool    `json:"related"`
	Score   float64 `json:"score"`
	Cosine  float64 `json:"cosine"`
	text    string
}

type searchSlot struct {
	gate     chan struct{}
	refs     int
	accessed time.Time
	item     *catalog
}

type catalog struct {
	module   wasm.Module
	records  []record
	revision uint64
	source   string
	cropped  bool
	vectors  *vectorIndex
}

func (p *searchPool) generation(sid int64) *atomic.Uint64 {
	if ptr, ok := p.epochs.Load(sid); ok {
		return ptr.(*atomic.Uint64)
	}
	ptr, _ := p.epochs.LoadOrStore(sid, new(atomic.Uint64))
	return ptr.(*atomic.Uint64)
}

func (p *searchPool) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closed = true
	if p.available != nil {
		close(p.available)
		p.available = nil
	}
	if p.stop != nil {
		p.stop()
	}
	if p.runtime != nil {
		_ = p.runtime.Close(context.Background())
		p.runtime = nil
		p.spaces = nil
	}
}

// Pin before waiting for a module. Eviction never closes a module that a
// reader is using. Only work on the same space shares a gate.
const defaultSearchIndexes = 4

func (p *searchPool) limit() int {
	if p.capacity > 0 {
		return p.capacity
	}
	return defaultSearchIndexes
}

func (p *searchPool) usage() (int, int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.spaces), p.limit()
}

func (p *searchPool) acquire(ctx context.Context, sid int64) (*searchSlot, func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, nil, err
		}
		p.mu.Lock()
		if p.closed {
			p.mu.Unlock()
			return nil, nil, context.Canceled
		}
		if p.spaces == nil {
			p.life, p.stop = context.WithCancel(context.Background())
			p.spaces = map[int64]*searchSlot{}
			p.building = make(chan struct{}, 2)
		}
		slot := p.spaces[sid]
		if slot == nil {
			if len(p.spaces) >= p.limit() {
				var victim int64
				var oldest *searchSlot
				for id, other := range p.spaces {
					if other.refs == 0 && (oldest == nil || other.accessed.Before(oldest.accessed)) {
						victim, oldest = id, other
					}
				}
				if oldest == nil {
					// Wait for an unpinned slot. The request deadline bounds the wait.
					if p.available == nil {
						p.available = make(chan struct{})
					}
					wait := p.available
					p.mu.Unlock()
					select {
					case <-ctx.Done():
						return nil, nil, ctx.Err()
					case <-wait:
						continue
					}
				}
				if oldest.item != nil {
					oldest.item.vectors.stop()
					_ = oldest.item.module.Close(context.Background())
				}
				delete(p.spaces, victim)
			}
			slot = &searchSlot{gate: make(chan struct{}, 1)}
			p.spaces[sid] = slot
		}
		slot.refs++
		p.mu.Unlock()
		unpin := func() {
			p.mu.Lock()
			slot.refs--
			slot.accessed = time.Now()
			if slot.refs == 0 && p.available != nil {
				close(p.available)
				p.available = nil
			}
			p.mu.Unlock()
		}
		select {
		case <-ctx.Done():
			unpin()
			return nil, nil, ctx.Err()
		case slot.gate <- struct{}{}:
			return slot, func() { <-slot.gate; unpin() }, nil
		}
	}
}

func (p *searchPool) newModule(ctx context.Context) (wasm.Module, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil, context.Canceled
	}
	if p.runtime == nil {
		runtime := wazero.NewRuntimeWithConfig(context.Background(), wazero.NewRuntimeConfig().WithMemoryLimitPages(3072).WithCloseOnContextDone(true))
		compiled, err := runtime.CompileModule(ctx, lens)
		if err != nil {
			_ = runtime.Close(context.Background())
			return nil, err
		}
		p.runtime = runtime
		p.compiled = compiled
	}
	return p.runtime.InstantiateModule(ctx, p.compiled, wazero.NewModuleConfig().WithName("").WithStartFunctions())
}

func callWasm(ctx context.Context, mod wasm.Module, method string, inputs ...uint64) (uint64, error) {
	fn := mod.ExportedFunction(method)
	if fn == nil {
		return 0, fmt.Errorf("missing search operation %s", method)
	}
	output, err := fn.Call(ctx, inputs...)
	if err != nil {
		return 0, err
	}
	return output[0], nil
}

func putBytes(ctx context.Context, m wasm.Module, data []byte) error {
	ptr, err := callWasm(ctx, m, "reserve", uint64(len(data)))
	if err != nil {
		return err
	}
	if !m.Memory().Write(uint32(ptr), data) {
		return fmt.Errorf("invalid index memory range")
	}
	return nil
}

var recordKind = map[string]uint64{"all": 0, "message": 1, "file": 2, "event": 3, "person": 4, "channel": 5}

const searchRows = `SELECT kind,id,room,title,detail,stamp,object FROM (
 SELECT 'message' kind,m.id,m.room,u.name title,m.text detail,m.created stamp,'' object
 FROM messages m JOIN rooms r ON r.id=m.room JOIN users u ON u.id=m.user WHERE r.space=?1 AND m.text<>''
 UNION ALL SELECT 'file',f.id,0,f.name,u.name,f.created,f.object FROM files f JOIN users u ON u.id=f.user WHERE f.space=?1
 UNION ALL SELECT 'event',id,0,title,trim(location||' '||details),start,'' FROM events WHERE space=?1
 UNION ALL SELECT 'person',u.id,0,u.name,'@'||u.handle,m.joined,'' FROM members m JOIN users u ON u.id=m.user WHERE m.space=?1
 UNION ALL SELECT 'channel',id,id,name,'',created,'' FROM rooms WHERE space=?1
) ORDER BY stamp DESC,id DESC,kind LIMIT 30001`

func (s *server) fileExcerpt(name, object string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".txt", ".md", ".csv", ".json", ".rst", ".tsv", ".log", ".ics", ".vtt":
	default:
		return ""
	}
	f, err := os.Open(s.object(object))
	if err != nil {
		return ""
	}
	defer closeResource(f)
	b, err := io.ReadAll(io.LimitReader(f, 32768))
	if err != nil || bytes.IndexByte(b, 0) >= 0 {
		return ""
	}
	return strings.ToValidUTF8(string(b), " ")
}

func flatten(text string) string { return strings.Join(strings.Fields(text), " ") }
func excerpt(text, query string) string {
	if utf8.RuneCountInString(text) <= 174 {
		return text
	}
	start := 0
	words := strings.Fields(strings.ToLower(query))
	if len(words) > 0 {
		lower := strings.ToLower(text)
		if at := strings.Index(lower, words[0]); at >= 0 {
			start = max(0, utf8.RuneCountInString(lower[:at])-53)
		}
	}
	chars := []rune(text)
	stop := min(len(chars), start+166)
	var left, right string
	if start > 0 {
		left = "…"
	}
	if stop < len(chars) {
		right = "…"
	}
	return left + string(chars[start:stop]) + right
}

func (s *server) buildCatalog(ctx context.Context, sid int64, revision uint64) (*catalog, error) {
	result := &catalog{revision: revision, source: "content"}
	var input bytes.Buffer
	// The operator may supply an independent set of representative phrases.
	// Never record users' search terms or copy one space's training data into another.
	training := 0
	filename := filepath.Join(s.dir, "search", fmt.Sprintf("%d.txt", sid))
	if f, err := os.Open(filename); err == nil {
		data, err := io.ReadAll(io.LimitReader(f, 512*1024))
		closeResource(f)
		if err != nil {
			return nil, err
		}
		for _, line := range strings.Split(strings.ToValidUTF8(string(data), " "), "\n") {
			if line = flatten(line); line != "" && len(line) <= 2048 {
				input.WriteString(line)
				input.WriteByte('\n')
				training++
			}
		}
		if training > 0 {
			result.source = "phrases"
		}
	}
	records, err := s.db.QueryContext(ctx, searchRows, sid)
	if err != nil {
		return nil, err
	}
	defer func() { _ = records.Close() }()
	for records.Next() {
		var rec record
		var object string
		if err = records.Scan(&rec.Kind, &rec.ID, &rec.Room, &rec.Title, &rec.Detail, &rec.Date, &object); err != nil {
			return nil, err
		}
		if len(result.records) >= 30000 || input.Len() > 8<<20 {
			result.cropped = true
			break
		}
		if rec.Kind == "file" {
			rec.text = flatten(s.fileExcerpt(rec.Title, object))
		}
		fmt.Fprintf(&input, "%d\t%s\n", recordKind[rec.Kind], flatten(rec.Title+" "+rec.Detail+" "+rec.text))
		result.records = append(result.records, rec)
	}
	if err = records.Err(); err != nil {
		return nil, err
	}
	// A capped scan may stop early. Release the database connection before
	// compiling or running the search engine.
	if err = records.Close(); err != nil {
		return nil, err
	}
	module, err := s.searches.newModule(ctx)
	if err != nil {
		return nil, err
	}
	result.module = module
	if err = putBytes(ctx, module, input.Bytes()); err != nil {
		_ = module.Close(ctx)
		return nil, err
	}
	count, err := callWasm(ctx, module, "build", uint64(training))
	if err != nil || int(count) != len(result.records) {
		_ = module.Close(ctx)
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("index count mismatch")
	}
	return result, nil
}

func (s *server) queryCatalog(ctx context.Context, sid int64, query string, kind, related uint64) (obj, error) {
	p := &s.searches
	slot, release, err := p.acquire(ctx, sid)
	if err != nil {
		return nil, err
	}
	defer release()
	stamp := p.generation(sid)
	rev := stamp.Load()
	item := slot.item
	hot := item != nil && !item.module.IsClosed() && item.revision == rev
	if !hot {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case p.building <- struct{}{}:
		}
		var previous *vectorIndex
		if item != nil {
			previous = item.vectors
			previous.stop()
			_ = item.module.Close(context.Background())
			slot.item = nil
		}
		item, err = s.buildCatalog(ctx, sid, rev)
		<-p.building
		if err != nil {
			return nil, err
		}
		if p.encode != nil {
			item.vectors = newVectorIndex(item.records, previous)
		}
		slot.item = item
	}
	if e := putBytes(ctx, item.module, []byte(query)); e != nil {
		return nil, e
	}
	ptr, e := callWasm(ctx, item.module, "find", kind, related)
	if e != nil {
		return nil, e
	}
	memory := item.module.Memory()
	read := func() uint32 { value, _ := memory.ReadUint32Le(uint32(ptr)); ptr += 4; return value }
	total, probes, matched, count, sets := read(), read(), read(), read(), read()
	if count > 48 {
		return nil, fmt.Errorf("invalid response from search module")
	}
	ranking := make([]rankedRow, 0, count)
	seen := map[int]bool{}
	for n := uint32(0); n < count; n++ {
		row, exact, score, cos := read(), read(), read(), read()
		if int(row) >= len(item.records) {
			return nil, fmt.Errorf("invalid result index")
		}
		if item.vectors != nil {
			seen[int(row)] = true
		}
		ranking = append(ranking, rankedRow{index: int(row), direct: int(exact), score: float64(score) / 10000, cosine: float64(cos) / 10000})
	}
	vectorState := "off"
	if related != 0 && item.vectors != nil {
		var extra []rankedRow
		extra, vectorState = item.related(ctx, p, query, kind, seen)
		ranking = combineRanks(query, ranking, extra)
		matched += uint32(len(ranking)) - count
	}
	hits := make([]record, 0, len(ranking))
	for _, row := range ranking {
		r := item.records[row.index]
		r.Related = row.direct == 0
		r.Score = row.score
		r.Cosine = row.cosine
		if r.text != "" {
			r.Detail = excerpt(r.text, query)
		} else {
			r.Detail = excerpt(flatten(r.Detail), query)
		}
		hits = append(hits, r)
	}
	if rev != stamp.Load() {
		return nil, fail(409, "Content changed. Search again.")
	}
	return obj{"results": hits, "total": matched, "documents": len(item.records), "coverage": obj{"shards": total, "probed": probes, "sets": sets, "source": item.source, "cached": hot, "limited": item.cropped, "vectors": vectorState}}, nil
}

func (s *server) search(c request) error {
	var q struct {
		Query, Kind string
		Related     bool
	}
	if e := read(c.w, c.r, &q); e != nil {
		return e
	}
	q.Query = strings.TrimSpace(q.Query)
	if !valid(q.Query, 180) {
		return invalid("Enter up to 180 characters.")
	}
	if q.Kind == "" {
		q.Kind = "all"
	}
	kind, ok := recordKind[q.Kind]
	if !ok {
		return invalid("Unknown result type.")
	}
	var related uint64
	if q.Related {
		related = 1
	}
	ctx, cancel := context.WithTimeout(c.r.Context(), 12*time.Second)
	defer cancel()
	start := time.Now()
	result, e := s.queryCatalog(ctx, c.sid, q.Query, kind, related)
	if e != nil {
		return e
	}
	var allow int
	if s.db.QueryRowContext(ctx, "SELECT 1 FROM members WHERE space=? AND user=?", c.sid, c.uid).Scan(&allow) != nil {
		return forbidden()
	}
	result["elapsedMicros"] = time.Since(start).Microseconds()
	return send(c.w, result)
}
