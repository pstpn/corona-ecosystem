package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestOptionalVectors(t *testing.T) {
	s, h := fixture(t)
	defer s.searches.close()
	a := setup(t, h)
	b := addMember(t, h, a)
	var sent atomic.Int32
	s.searches.encode = func(_ context.Context, batch []string) ([]vector, error) {
		out := make([]vector, len(batch))
		for i, text := range batch {
			switch {
			case strings.Contains(text, "Lantern for the trip"):
				sent.Add(1)
				out[i][0] = 1
			case text == "фонарь":
				out[i][0] = 1
			case text == "Private text":
				t.Error("wrong space reached local encoder")
			default:
				out[i][1] = 1
			}
		}
		return out, nil
	}
	api(t, h, "POST", "/spaces/1/direct", a, obj{"user": 2}, 200)
	api(t, h, "POST", "/spaces/2/rooms/2/messages", a, obj{"text": "Private text"}, 200)
	send := func(text string) string {
		return fmt.Sprint(api(t, h, "POST", "/spaces/1/rooms/1/messages", a, obj{"text": text}, 200)["id"])
	}
	lantern := send("Lantern for the trip")
	const path = "/spaces/1/search"
	find := func(query, kind string, related bool) obj {
		t.Helper()
		deadline := time.Now().Add(time.Second * 3)
		for {
			result := api(t, h, "POST", path, b, obj{"query": query, "kind": kind, "related": related}, 200)
			if result["coverage"].(obj)["vectors"] != "indexing" {
				return result
			}
			if time.Now().After(deadline) {
				t.Fatal("encoder busy")
			}
			time.Sleep(time.Millisecond)
		}
	}
	if find("фонарь", "all", false)["total"] != float64(0) || sent.Load() != 0 {
		t.Fatal("literal lookup used the model")
	}
	if results := find("фонарь", "message", true)["results"].([]any); len(results) != 1 || results[0].(obj)["related"] != true {
		t.Fatal("missing translated match")
	}
	if find("фонарь", "file", true)["total"] != float64(0) {
		t.Fatal("ignored kind")
	}
	if find("Lantern", "all", true)["total"] != float64(1) {
		t.Fatal("duplicate sparse and dense hit")
	}
	send("Meet at the bridge")
	if find("фонарь", "all", true)["total"] != float64(1) || sent.Load() != 1 {
		t.Fatal("unchanged vectors were recomputed")
	}
	api(t, h, "PATCH", "/spaces/1/messages/"+lantern, a, obj{"text": "Shoes"}, 200)
	if find("фонарь", "all", true)["total"] != float64(0) {
		t.Fatal("stale vector")
	}
	api(t, h, "DELETE", "/spaces/1/members/2", a, nil, 200)
	api(t, h, "POST", path, b, obj{"query": "фонарь", "related": true}, 403)
}

func TestEncoderSocket(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix sockets only")
	}
	// Keep the address below the OS limit, even with a long TMPDIR.
	dir, err := os.MkdirTemp("/tmp", "corona-vector-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.RemoveAll(dir) }()
	name := filepath.Join(dir, "socket")
	encode := localEncoder(name)
	if _, err = encode(t.Context(), []string{"test"}); err == nil {
		t.Fatal("missing socket accepted")
	}
	listener, err := net.Listen("unix", name)
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(listener)
	if err = os.Chmod(name, 0600); err != nil {
		t.Fatal(err)
	}
	go func() {
		for _, value := range []float32{1, 0, float32(math.NaN())} {
			c, err := listener.Accept()
			if err != nil {
				return
			}
			var request []string
			if json.NewDecoder(c).Decode(&request) == nil && len(request) == 1 {
				_ = binary.Write(c, binary.LittleEndian, vector{value})
			}
			closeResource(c)
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second*2)
	defer cancel()
	for _, good := range []bool{true, false, false} {
		if _, err = encode(ctx, []string{"текст"}); (err == nil) != good {
			t.Fatal("vector validation", err)
		}
	}
}

func TestMergeRanks(t *testing.T) {
	sparse := []rankedRow{{index: 1, direct: 2}, {index: 2, direct: 1}, {index: 3}}
	dense := []rankedRow{{index: 3, cosine: .88}, {index: 1, cosine: .59}, {index: 5, cosine: .46}}
	rows := combineRanks("evening trip", sparse, dense)
	if len(rows) != 4 || rows[0].index != 1 || rows[1].index != 3 || rows[2].index != 5 || rows[3].index != 2 {
		t.Fatal(rows)
	}
	if rows = combineRanks("trip", sparse, dense); rows[1].index != 2 {
		t.Fatal(rows)
	}
	if got := combineRanks("travle", sparse[2:], dense); got[0].index != 3 {
		t.Fatal(got)
	}
	all := make([]rankedRow, 48)
	for i := range all {
		all[i].index = i
	}
	if n := len(combineRanks("new meaning", all, []rankedRow{{index: 50, cosine: .62}})); n != 48 {
		t.Fatal(n)
	}
}
