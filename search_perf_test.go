package main

import (
	"fmt"
	"testing"
	"time"
)

// Exercise the actual embedded Wasm module. Use a fixed synthetic text corpus
// to make the cold build and repeated lookups independently reproducible.
func TestSearchScale(t *testing.T) {
	if testing.Short() {
		t.Skip("scale test")
	}
	s, err := openServer(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(s.db)
	defer s.searches.close()
	if err = s.seed(); err != nil {
		t.Fatal(err)
	}
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := range 5000 {
		text := fmt.Sprintf("Photograph ridge at point%d in area%d with group%d", i%320, i%25, i%81)
		if _, err = tx.Exec("INSERT INTO messages(room,user,text,created) VALUES(1,1,?,?)", text, millis()); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	results, err := s.queryCatalog(t.Context(), 1, "point31 group5", 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if hits := results["results"].([]record); len(hits) == 0 || hits[0].Related {
		t.Fatal("missing direct match")
	}
	if results["coverage"].(obj)["limited"].(bool) {
		t.Fatal("unexpected truncation")
	}
	t.Log("cold", time.Since(start), results["documents"], "indexed records", results["coverage"])
	start = time.Now()
	for i := range 500 {
		_, err = s.queryCatalog(t.Context(), 1, fmt.Sprintf("point%d group%d", i%320, i%81), 0, 1)
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Log("mean warm lookup", time.Since(start)/500)
}
