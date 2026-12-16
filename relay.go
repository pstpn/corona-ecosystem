package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/pion/turn/v5"
)

// A server can relay media between its own active callers. This is a closed
// switch: allocations have no egress socket and can only reach another
// allocation in the same live call. UDP and TCP listeners share the switch.
type relaySwitch struct {
	mu      sync.Mutex
	users   map[string]*pass
	ports   map[int]*mailbox
	address net.IP
	next    int
	urls    []string
	service *turn.Server
}

type pass struct {
	call, user, password string
	count                int
}

type packet struct {
	from net.UDPAddr
	data []byte
}

type mailbox struct {
	hub             *relaySwitch
	grant           *pass
	addr            net.UDPAddr
	inbox           chan packet
	done            chan struct{}
	timed           sync.Mutex
	readBy, writeBy time.Time
	reset           chan struct{}
}

func (m *mailbox) LocalAddr() net.Addr { return &m.addr }

func (m *mailbox) readDeadline() (time.Time, chan struct{}) {
	m.timed.Lock()
	defer m.timed.Unlock()
	return m.readBy, m.reset
}

func (m *mailbox) ReadFrom(b []byte) (int, net.Addr, error) {
	for {
		deadline, reset := m.readDeadline()
		var timer *time.Timer
		var timeout <-chan time.Time
		if !deadline.IsZero() {
			timer = time.NewTimer(time.Until(deadline))
			timeout = timer.C
		}
		select {
		case p := <-m.inbox:
			if timer != nil {
				timer.Stop()
			}
			return copy(b, p.data), &p.from, nil
		case <-m.done:
			if timer != nil {
				timer.Stop()
			}
			return 0, nil, net.ErrClosed
		case <-timeout:
			return 0, nil, os.ErrDeadlineExceeded
		case <-reset:
			if timer != nil {
				timer.Stop()
			}
		}
	}
}

func (m *mailbox) WriteTo(b []byte, dest net.Addr) (int, error) {
	m.timed.Lock()
	expired := !m.writeBy.IsZero() && time.Now().After(m.writeBy)
	m.timed.Unlock()
	if expired {
		return 0, os.ErrDeadlineExceeded
	}
	a, ok := dest.(*net.UDPAddr)
	if !ok || !m.hub.address.Equal(a.IP) || len(b) > 65507 {
		return 0, errors.New("invalid call peer")
	}
	m.hub.mu.Lock()
	defer m.hub.mu.Unlock()
	recv := m.hub.ports[a.Port]
	if m.hub.ports[m.addr.Port] != m {
		return 0, net.ErrClosed
	}
	if recv == nil || recv.grant.call != m.grant.call || recv.grant.user == m.grant.user {
		return len(b), nil
	}
	// As for UDP, a slow receiver loses packets instead of stalling the sender.
	select {
	case recv.inbox <- packet{from: m.addr, data: append([]byte(nil), b...)}:
	default:
	}
	return len(b), nil
}

func (m *mailbox) SetReadDeadline(t time.Time) error {
	m.timed.Lock()
	defer m.timed.Unlock()
	m.readBy = t
	close(m.reset)
	m.reset = make(chan struct{})
	return nil
}

func (m *mailbox) SetWriteDeadline(t time.Time) error {
	m.timed.Lock()
	defer m.timed.Unlock()
	m.writeBy = t
	return nil
}

func (m *mailbox) SetDeadline(t time.Time) error {
	if err := m.SetReadDeadline(t); err != nil {
		return err
	}
	return m.SetWriteDeadline(t)
}

func (m *mailbox) Close() error { m.hub.mu.Lock(); defer m.hub.mu.Unlock(); m.release(); return nil }
func (m *mailbox) release() {
	if m.hub.ports[m.addr.Port] != m {
		return
	}
	delete(m.hub.ports, m.addr.Port)
	m.grant.count--
	close(m.done)
}

func (d *relaySwitch) Validate() error {
	if d.address.To4() == nil {
		return errors.New("expected an IPv4 relay address")
	}
	return nil
}

func (d *relaySwitch) AllocateListener(turn.AllocateListenerConfig) (net.Listener, net.Addr, error) {
	return nil, nil, errors.New("unsupported peer transport")
}

func (d *relaySwitch) AllocateConn(turn.AllocateConnConfig) (net.Conn, error) {
	return nil, errors.New("unsupported peer transport")
}

func (d *relaySwitch) AllocatePacketConn(cfg turn.AllocateListenerConfig) (net.PacketConn, net.Addr, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	p := d.users[cfg.UserID]
	if p == nil || p.count >= 24 || len(d.ports) >= 2048 || cfg.Network != "udp4" && cfg.Network != "udp" {
		return nil, nil, errors.New("allocation unavailable")
	}
	for tries := 0; tries < 31000; tries++ {
		d.next = (d.next + 1) % 31000
		port := 33000 + d.next
		if cfg.RequestedPort != 0 {
			port = cfg.RequestedPort
		}
		if port < 33000 || port >= 64000 {
			return nil, nil, errors.New("invalid port")
		}
		if d.ports[port] != nil {
			if cfg.RequestedPort > 0 {
				break
			}
			continue
		}
		m := &mailbox{hub: d, grant: p, addr: net.UDPAddr{IP: d.address, Port: port}, done: make(chan struct{}), inbox: make(chan packet, 96), reset: make(chan struct{})}
		d.ports[port] = m
		p.count++
		addr := m.addr
		return m, &addr, nil
	}
	return nil, nil, errors.New("no available allocation")
}

func (d *relaySwitch) permit(call, peer string) iceOption {
	d.mu.Lock()
	defer d.mu.Unlock()
	p := d.users[peer]
	if p == nil {
		p = &pass{call: call, user: peer, password: secret(32)}
		d.users[peer] = p
	}
	return iceOption{URLs: d.urls, Username: p.user, Credential: p.password}
}

func (d *relaySwitch) revoke(peer string) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.users, peer)
	for _, m := range d.ports {
		if m.grant.user == peer {
			m.release()
		}
	}
}

func startRelay(bind, publicIP string, demo, secure bool) (*relaySwitch, error) {
	host, _, err := net.SplitHostPort(bind)
	if err != nil {
		return nil, err
	}
	pub := net.ParseIP(publicIP)
	local := net.ParseIP(host)
	if pub.To4() == nil || local.To4() == nil || pub.IsUnspecified() || pub.IsMulticast() || pub.Equal(net.IPv4bcast) {
		return nil, errors.New("set one IPv4 relay address and a reachable IPv4 address")
	}
	if !local.IsLoopback() && (demo || !secure) {
		return nil, errors.New("a network relay needs an HTTPS server or trusted proxy")
	}
	if local.IsLoopback() != pub.IsLoopback() {
		return nil, errors.New("relay address mismatch")
	}
	udp, err := net.ListenPacket("udp4", bind)
	if err != nil {
		return nil, err
	}
	// With :0 each transport must choose its own available port. A free UDP
	// port number might still be occupied by an unrelated TCP connection.
	tcp, err := net.Listen("tcp4", bind)
	if err != nil {
		closeResource(udp)
		return nil, err
	}
	udpEndpoint := "turn:" + net.JoinHostPort(pub.String(), strconv.Itoa(udp.LocalAddr().(*net.UDPAddr).Port))
	tcpEndpoint := "turn:" + net.JoinHostPort(pub.String(), strconv.Itoa(tcp.Addr().(*net.TCPAddr).Port))
	d := &relaySwitch{address: pub, users: map[string]*pass{}, ports: map[int]*mailbox{}, urls: []string{udpEndpoint + "?transport=udp", tcpEndpoint + "?transport=tcp"}}
	allow := func(_ net.Addr, ip net.IP) bool { return d.address.Equal(ip) }
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: "Corona",
		AuthHandler: func(r *turn.RequestAttributes) (string, []byte, bool) {
			d.mu.Lock()
			defer d.mu.Unlock()
			p := d.users[r.Username]
			if p == nil || r.Realm != "Corona" {
				return "", nil, false
			}
			return p.user, turn.GenerateAuthKey(p.user, r.Realm, p.password), true
		},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: udp, RelayAddressGenerator: d, PermissionHandler: allow}},
		ListenerConfigs:   []turn.ListenerConfig{{Listener: tcp, RelayAddressGenerator: d, PermissionHandler: allow}},
	})
	if err != nil {
		closeResource(udp)
		closeResource(tcp)
		return nil, fmt.Errorf("relay start: %w", err)
	}
	d.service = server
	return d, nil
}
