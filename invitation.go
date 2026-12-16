package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
)

const shortPrefix = "corona://join/"

// These sentences are displayed verbatim by the native connection sheet.
type connectionNotice string

func (e connectionNotice) Error() string { return string(e) }

var errCheckInvite = connectionNotice("That invite looks incomplete. Copy the full invitation again.")
var errTrust = connectionNotice("This Mac’s identity changed. Ask the host for a new invite.")

// A compact invitation carries the IPv4 address, port and SHA-256 digest of
// the private server's public CA. Only the copy sent to the guest has a ticket.
// A small checksum catches a truncated or edited message before dialing.
func (g *guest) invitation(ticket string) string {
	port, _ := strconv.Atoi(g.target.Port())
	buf := append([]byte{}, net.ParseIP(g.target.Hostname()).To4()...)
	buf = binary.BigEndian.AppendUint16(buf, uint16(port))
	buf = append(buf, g.pin[:]...)
	if ticket != "" {
		data, err := base64.RawURLEncoding.DecodeString(ticket)
		if err != nil || len(data) != 24 {
			return ""
		}
		buf = append(buf, data...)
	}
	check := sha256.Sum256(buf)
	buf = append(buf, check[:4]...)
	return shortPrefix + base64.RawURLEncoding.EncodeToString(buf)
}

func fullCode(s string) string {
	// Support copied messages with Markdown escapes, line wrapping and
	// invisible formatting characters. Preserve case inside base64.
	s = strings.TrimSpace(s)
	s = strings.NewReplacer("\\:", ":", "\\_", "_", "\\-", "-", "\\.", ".", "\\#", "#", "\\/", "/", "\\\n", "").Replace(s)
	s = strings.Map(func(r rune) rune {
		if r == '\u200b' || r == '\u200c' || r == '\u200d' || r == '\ufeff' || r == '\u2060' {
			return -1
		}
		return r
	}, s)
	if i := strings.Index(strings.ToLower(s), "corona://"); i >= 0 {
		s = "corona://" + s[i+len("corona://"):]
		if i > 0 {
			if j := strings.IndexAny(s, "\n\r"); j >= 0 {
				s = s[:j]
			}
		}
		s = strings.TrimRight(s, "\\.,!?)>\"'\u00bb`")
		s = strings.Map(func(r rune) rune {
			if unicode.IsSpace(r) {
				return -1
			}
			return r
		}, s)
	}
	return strings.TrimSpace(s)
}

func parseGuest(code string) (*guest, error) {
	if len(code) > 8192 {
		return nil, errCheckInvite
	}
	code = fullCode(code)
	if len(code) == 88 && !strings.Contains(code, ":") {
		code = shortPrefix + code
	}
	if guestTicket.MatchString(code) {
		return nil, connectionNotice("A code alone has no address. Ask the host to copy the invite.")
	}
	if strings.HasPrefix(code, "http://127.") || strings.HasPrefix(code, "http://localhost") {
		return nil, connectionNotice("That link opens only on the host. Ask for a Wi-Fi invite.")
	}
	var address, ticket string
	var pin [32]byte
	var anchor *x509.Certificate
	if compact, ok := strings.CutPrefix(code, shortPrefix); ok {
		data, e := base64.RawURLEncoding.Strict().DecodeString(compact)
		if e != nil || (len(data) != 42 && len(data) != 66) {
			return nil, errCheckInvite
		}
		payload := data[:len(data)-4]
		check := sha256.Sum256(payload)
		if !bytes.Equal(check[:4], data[len(payload):]) {
			return nil, errCheckInvite
		}
		address = net.JoinHostPort(net.IP(data[:4]).String(), strconv.Itoa(int(binary.BigEndian.Uint16(data[4:6]))))
		copy(pin[:], data[6:38])
		if len(payload) == 62 {
			ticket = base64.RawURLEncoding.EncodeToString(payload[38:])
		}
	} else {
		u, e := url.Parse(code)
		if e != nil || u.Scheme != "corona" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Opaque != "" || u.RawPath != "" || len(u.Path) > 3400 {
			return nil, errCheckInvite
		}
		ticket = u.Fragment
		address = u.Host
		if ticket != "" && !guestTicket.MatchString(ticket) {
			return nil, errCheckInvite
		}
		der, e := base64.RawURLEncoding.Strict().DecodeString(strings.TrimPrefix(u.Path, "/"))
		if e != nil {
			return nil, errCheckInvite
		}
		anchor, e = x509.ParseCertificate(der)
		if e != nil || !anchor.IsCA || anchor.CheckSignatureFrom(anchor) != nil {
			return nil, errCheckInvite
		}
		pin = sha256.Sum256(der)
	}
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return nil, errCheckInvite
	}
	ip := net.ParseIP(host)
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 || strconv.Itoa(port) != portText || ip.To4() == nil || (!ip.IsPrivate() && !ip.IsLoopback()) || ip.String() != host {
		return nil, errCheckInvite
	}
	tc := &tls.Config{MinVersion: tls.VersionTLS13, ServerName: host}
	if anchor != nil {
		tc.RootCAs = x509.NewCertPool()
		tc.RootCAs.AddCert(anchor)
	} else {
		// The pinned root arrives in the TLS chain. Replace platform-root
		// verification with full chain, time, host and usage validation against
		// exactly that root. Never send an HTTP request on a verification error.
		tc.InsecureSkipVerify = true
		tc.VerifyConnection = func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) != 2 {
				return errTrust
			}
			leaf, root := cs.PeerCertificates[0], cs.PeerCertificates[1]
			if sha256.Sum256(root.Raw) != pin || !root.IsCA || root.CheckSignatureFrom(root) != nil {
				return errTrust
			}
			pool := x509.NewCertPool()
			pool.AddCert(root)
			_, err := leaf.Verify(x509.VerifyOptions{Roots: pool, DNSName: host, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}})
			if err != nil {
				return errTrust
			}
			return nil
		}
	}
	tr := &http.Transport{TLSClientConfig: tc, ForceAttemptHTTP2: true, TLSHandshakeTimeout: 6 * time.Second, ResponseHeaderTimeout: 35 * time.Second, IdleConnTimeout: 60 * time.Second, DialContext: (&net.Dialer{Timeout: 6 * time.Second}).DialContext}
	return &guest{target: &url.URL{Scheme: "https", Host: address}, pin: pin, transport: tr, ticket: ticket, cookie: "corona_join_" + secret(9), sessions: map[string]string{}}, nil
}

func (g *guest) check() error {
	client := &http.Client{Transport: g.transport, Timeout: 9 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequest(http.MethodGet, g.target.String()+prefix+"/status", nil)
	req.Header.Set("X-Corona-Client", "native")
	res, err := client.Do(req)
	if err != nil {
		var cert *tls.CertificateVerificationError
		if errors.Is(err, errTrust) || errors.As(err, &cert) {
			return errTrust
		}
		if errors.Is(err, syscall.ECONNREFUSED) {
			return connectionNotice("The host is offline. Ask them to open Corona and turn on Wi-Fi sharing.")
		}
		if errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES) {
			return connectionNotice("Allow Corona in System Settings → Privacy & Security → Local Network.")
		}
		return connectionNotice("Can’t reach the host. Check the same Wi-Fi and whether your VPN allows local connections.")
	}
	defer closeResource(res.Body)
	var status struct {
		Name       string
		NeedsSetup bool
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 16384)).Decode(&status) != nil || status.Name != "Corona" {
		return connectionNotice("Check the invitation. This address didn’t answer as Corona.")
	}
	if status.NeedsSetup {
		return connectionNotice("Ask the host to finish creating their space.")
	}
	return nil
}
