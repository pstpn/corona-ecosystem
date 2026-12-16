package main

import (
	"net"
	"strings"
	"testing"
	"time"

	"github.com/pion/turn/v5"
)

func TestDynamicRelayListeners(t *testing.T) {
	relay, err := startRelay("127.0.0.1:0", "127.0.0.1", true, false)
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(relay.service)
	config := relay.permit("room", "guest")
	if len(config.URLs) != 2 {
		t.Fatal("expected one address per relay transport")
	}
	udp := strings.TrimSuffix(strings.TrimPrefix(config.URLs[0], "turn:"), "?transport=udp")
	tcp := strings.TrimSuffix(strings.TrimPrefix(config.URLs[1], "turn:"), "?transport=tcp")
	if !strings.HasPrefix(udp, "127.0.0.1:") || !strings.HasPrefix(tcp, "127.0.0.1:") {
		t.Fatal("unexpected relay address")
	}
	if p, err := net.ListenPacket("udp4", udp); err == nil {
		closeResource(p)
		t.Fatal("advertised UDP port was not bound")
	}
	conn, err := net.DialTimeout("tcp4", tcp, 2*time.Second)
	if err != nil {
		t.Fatalf("advertised TCP relay address could not be reached: %v", err)
	}
	closeResource(conn)
}

func TestRelayOnlySameCall(t *testing.T) {
	relay, err := startRelay("127.0.0.1:0", "127.0.0.1", true, false)
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(relay.service)
	newPeer := func(room, uid string) net.PacketConn {
		relay.permit(room, uid)
		conn, _, e := relay.AllocatePacketConn(turn.AllocateListenerConfig{Network: "udp4", UserID: uid})
		if e != nil {
			t.Fatal(e)
		}
		return conn
	}
	a, b, c := newPeer("first", "a"), newPeer("first", "b"), newPeer("second", "c")
	defer closeResource(a)
	defer closeResource(b)
	defer closeResource(c)
	if _, err = a.WriteTo([]byte("talk"), b.LocalAddr()); err != nil {
		t.Fatal(err)
	}

	if err := b.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 128)
	n, _, e := b.ReadFrom(buf)
	if e != nil || string(buf[:n]) != "talk" {
		t.Fatal(e)
	}
	if _, err := a.WriteTo([]byte("restricted"), c.LocalAddr()); err != nil {
		t.Fatal(err)
	}

	if err := c.SetReadDeadline(time.Now().Add(25 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if _, _, e = c.ReadFrom(buf); e == nil {
		t.Fatal("cross-room delivery")
	}
	relay.revoke("a")
	if _, e = a.WriteTo(buf, b.LocalAddr()); e == nil {
		t.Fatal("expired peer still active")
	}
}
