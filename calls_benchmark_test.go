package main

import (
	"fmt"
	"testing"
	"time"
)

// Measure an immediate roster poll. The signaling work of a two-person call
// should stay constant as unrelated rooms join the server.
func BenchmarkCallPoll(b *testing.B) {
	for _, count := range []int{1, 100, 1000} {
		b.Run(fmt.Sprintf("%d_rooms", count), func(b *testing.B) {
			s := new(server)
			s.calls.rooms = make(map[int64]*conversation, count)
			now := time.Now()
			for i := int64(1); i <= int64(count); i++ {
				s.calls.rooms[i] = &conversation{
					room: i, space: i, version: 1, changed: make(chan struct{}),
					peers: map[string]*phone{
						"a": {participant: participant{ID: "a", User: 1}, last: now, session: "test", key: "test"},
						"b": {participant: participant{ID: "b", User: 2}, last: now},
					},
				}
			}
			c := request{uid: 1, sid: 1}
			in := callInput{Action: "poll", Peer: "a", Key: "test"}
			b.ReportAllocs()
			for b.Loop() {
				if _, err := s.exchange(c, 1, "test", "", in); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
