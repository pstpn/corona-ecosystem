package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestSearchIsolationAndFreshness(t *testing.T) {
	s, h := fixture(t)
	defer s.searches.close()
	a := setup(t, h)
	b := addMember(t, h, a)
	const endpoint = "/spaces/1/search"
	find := func(term string) obj { return api(t, h, "POST", endpoint, b, obj{"query": term}, 200) }
	api(t, h, "POST", "/spaces/1/rooms/1/messages", a, obj{"text": "Место встречи — набережная реки"}, 200)
	if n := find("ВСТРЕЧИ")["total"].(float64); n != 1 {
		t.Fatal(n)
	}
	if !find("встречи")["coverage"].(obj)["cached"].(bool) {
		t.Fatal("warm index not reused")
	}
	api(t, h, "PATCH", "/spaces/1/messages/1", a, obj{"text": "Relocated to the square"}, 200)
	if n := find("встречи")["total"]; n != float64(0) {
		t.Fatal("edit not indexed")
	}
	api(t, h, "POST", "/spaces/1/files?name=plan.md", b, []byte("Lanterns on the lakeshore"), 200)
	if r := find("lakeshore")["results"].([]any); len(r) != 1 || r[0].(obj)["kind"] != "file" {
		t.Fatal(r)
	}
	api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 2}, 200)
	api(t, h, "POST", "/spaces/2/rooms/2/messages", a, obj{"text": "confidential sample"}, 200)
	if find("confidential")["total"] != float64(0) {
		t.Fatal("private message in group results")
	}
	api(t, h, "DELETE", "/spaces/1/members/2", a, nil, 200)
	api(t, h, "POST", endpoint, b, obj{"query": "lakeshore"}, 403)
}

func TestSearchRelationships(t *testing.T) {
	s, h := fixture(t)
	defer s.searches.close()
	a := setup(t, h)
	if err := os.MkdirAll(filepath.Join(s.dir, "search"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(s.dir, "search", "1.txt"), []byte("meteor telescope\ncamp fire\nred moon\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"meteor", "telescope", "camp fire", "red moon"} {
		api(t, h, "POST", "/spaces/1/rooms/1/messages", a, obj{"text": text}, 200)
	}
	answer := api(t, h, "POST", "/spaces/1/search", a, obj{"query": "meteor", "related": true, "kind": "message"}, 200)
	hits := answer["results"].([]any)
	if len(hits) != 2 || hits[1].(obj)["related"] != true || hits[1].(obj)["detail"] != "telescope" {
		t.Fatal(answer)
	}
}

func BenchmarkSearch(b *testing.B) {
	s, err := openServer(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer closeResource(s.db)
	defer s.searches.close()
	if err = s.seed(); err != nil {
		b.Fatal(err)
	}
	tx, _ := s.db.Begin()
	for i := range 5000 {
		text := fmt.Sprintf("Photograph ridge at point%d in area%d with group%d", i%320, i%25, i%81)
		if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(1,1,?,?)", text, millis()); err != nil {
			b.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		b.Fatal(err)
	}
	ctx := b.Context()
	if _, err = s.queryCatalog(ctx, 1, "point31 group5", 0, 1); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err = s.queryCatalog(ctx, 1, fmt.Sprintf("point%d group%d", i%320, i%81), 0, 1); err != nil {
			b.Fatal(err)
		}
	}
}

func TestIndependentCatalogs(t *testing.T) {
	s, h := fixture(t)
	defer s.searches.close()
	key := setup(t, h)
	api(t, h, "POST", "/spaces/1/rooms/1/messages", key, obj{"text": "Тёплый вечер на набережной"}, 200)
	answer := api(t, h, "POST", "/spaces/1/search", key, obj{"query": "набережнои", "related": true}, 200)
	if hits := answer["results"].([]any); len(hits) != 1 || hits[0].(obj)["related"] != true {
		t.Fatal(answer)
	}
	api(t, h, "POST", "/spaces/1/messages/1/react", key, obj{"emoji": "👍"}, 200)
	if !api(t, h, "POST", "/spaces/1/search", key, obj{"query": "теплый"}, 200)["coverage"].(obj)["cached"].(bool) {
		t.Fatal("reaction invalidated text")
	}
	_, release, err := s.searches.acquire(t.Context(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second*5)
	defer cancel()
	var wg sync.WaitGroup
	for i := 2; i <= 4; i++ {
		wg.Add(1)
		go func(n int64) {
			defer wg.Done()
			_, err := s.queryCatalog(ctx, n, "теплый", 0, 0)
			if err != nil {
				t.Error(err)
			}
		}(int64(i))
	}
	wg.Wait()
	for i := 5; i < 10; i++ {
		if _, err := s.queryCatalog(ctx, int64(i), "unrelated", 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	canceled, stop := context.WithCancel(t.Context())
	stop()
	if _, err := s.queryCatalog(canceled, 1, "вечер", 0, 0); err == nil {
		t.Fatal("waiter did not cancel")
	}
}

func TestSearchCacheLimitAndBackpressure(t *testing.T) {
	var p searchPool
	p.capacity = 7
	defer p.close()
	var handles []func()
	for sid := int64(1); sid <= 7; sid++ {
		_, release, err := p.acquire(t.Context(), sid)
		if err != nil {
			t.Fatal(err)
		}
		handles = append(handles, release)
	}
	if n, limit := p.usage(); n != 7 || limit != 7 {
		t.Fatalf("cached %d, limit %d", n, limit)
	}
	deadline, cancel := context.WithTimeout(t.Context(), 20*time.Millisecond)
	defer cancel()
	if _, _, err := p.acquire(deadline, 8); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline, got %v", err)
	}
	done := make(chan error, 1)
	go func() {
		_, release, err := p.acquire(t.Context(), 8)
		if err == nil {
			release()
		}
		done <- err
	}()
	handles[0]()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("waiting search did not resume")
	}
	for _, release := range handles[1:] {
		release()
	}
	if _, exists := p.spaces[1]; exists || len(p.spaces) != 7 {
		t.Fatal("did not evict only the idle index")
	}
}
