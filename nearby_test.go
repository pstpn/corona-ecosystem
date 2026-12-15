package main

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNearbyTrust(t *testing.T) {
	s, h := fixture(t)
	for _, bad := range []string{"0.0.0.0:0", "example.org:5555", "192.0.2.9:0", "192.168.9.9:0"} {
		if p, e := openNearby(s.dir, bad, true); e == nil {
			p.listener.Close()
			t.Fatal("demo must be loopback only")
		}
	}
	p, e := openNearby(s.dir, "127.0.0.1:0", false)
	if e != nil {
		t.Fatal(e)
	}
	listener := p.serve(h)
	defer listener.Close()
	b, e := base64.RawURLEncoding.DecodeString(strings.Split(p.code, "/")[3])
	if e != nil {
		t.Fatal(e)
	}
	ca, e := x509.ParseCertificate(b)
	if e != nil {
		t.Fatal(e)
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	client := http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS13}}}
	url := "https://" + p.listener.Addr().String() + prefix + "/status"
	r, _ := http.NewRequest("GET", url, nil)
	r.Header.Set("X-Corona-Client", "native")
	res, e := client.Do(r)
	if e != nil {
		t.Fatal(e)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatal(res.Status)
	}
	if cert, _, e := issuer(s.dir); e != nil || !ca.Equal(cert) {
		t.Fatal("anchor changed")
	}
	foreign := httptest.NewTLSServer(h)
	defer foreign.Close()
	if _, err := client.Get(foreign.URL + prefix + "/status"); err == nil {
		t.Fatal("unrelated issuer accepted")
	}
}
