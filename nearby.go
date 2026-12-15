package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"fmt"
	qrcode "github.com/skip2/go-qrcode"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Nearby is opt-in. The browser stays on loopback. A second listener serves the
// native API on one named interface. Its public trust anchor travels out of band.
type nearby struct {
	listener net.Listener
	config   *tls.Config
	code     string
}

func qrImage(code string) (string, error) {
	png, err := qrcode.Encode(code, qrcode.Medium, -7)
	if err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png), nil
}
func (s *server) pairing(c request) error {
	code := s.nearbyCode()
	if code == "" {
		return missing()
	}
	qr, err := qrImage(code)
	if err != nil {
		return err
	}
	return send(c.w, obj{"code": code, "image": qr})
}
func serial() (*big.Int, error) { return rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 124)) }
func issuer(dir string) (*x509.Certificate, *ecdsa.PrivateKey, error) {
	path := filepath.Join(dir, "nearby.pem")
	content, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if e != nil {
			return nil, nil, e
		}
		n, e := serial()
		if e != nil {
			return nil, nil, e
		}
		root := &x509.Certificate{SerialNumber: n, Subject: pkix.Name{CommonName: "Corona personal server"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(8, 0, 0), BasicConstraintsValid: true, IsCA: true, MaxPathLenZero: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign}
		der, e := x509.CreateCertificate(rand.Reader, root, root, &key.PublicKey, key)
		if e != nil {
			return nil, nil, e
		}
		k, e := x509.MarshalECPrivateKey(key)
		if e != nil {
			return nil, nil, e
		}
		content = append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: k})...)
		file, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return nil, nil, e
		}
		_, e = file.Write(content)
		closeErr := file.Close()
		if e != nil {
			return nil, nil, e
		}
		if closeErr != nil {
			return nil, nil, closeErr
		}
	} else if err != nil {
		return nil, nil, err
	}
	pair, err := tls.X509KeyPair(content, content)
	if err != nil {
		return nil, nil, err
	}
	ca, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return nil, nil, err
	}
	key, valid := pair.PrivateKey.(*ecdsa.PrivateKey)
	if !valid || !ca.IsCA || time.Now().After(ca.NotAfter) {
		return nil, nil, errors.New("invalid or expired Nearby identity")
	}
	return ca, key, nil
}
func openNearby(dir, address string, demo bool) (*nearby, error) {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ip := net.ParseIP(host)
	if ip == nil || ip.To4() == nil || (!ip.IsPrivate() && !ip.IsLoopback()) || demo && !ip.IsLoopback() {
		return nil, errors.New("Nearby requires one specific private IPv4 address. A demo may only use loopback")
	}
	ca, issuerKey, err := issuer(dir)
	if err != nil {
		return nil, err
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	next, err := serial()
	if err != nil {
		return nil, err
	}
	leaf := &x509.Certificate{SerialNumber: next, Subject: pkix.Name{CommonName: "Corona Nearby"}, IPAddresses: []net.IP{ip}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(0, 0, 90), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, issuerKey)
	if err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp4", address)
	if err != nil {
		return nil, err
	}
	cert := tls.Certificate{Certificate: [][]byte{der, ca.Raw}, PrivateKey: key}
	return &nearby{listener: listener, config: &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}},
		code: "corona://" + listener.Addr().String() + "/" + base64.RawURLEncoding.EncodeToString(ca.Raw)}, nil
}
func (p *nearby) serve(handler http.Handler) *http.Server {
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != p.listener.Addr().String() || !strings.HasPrefix(r.URL.Path, prefix+"/") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("X-Corona-Client") != "native" {
			http.Error(w, "Open the connection code in Corona for Mac, iOS or Android.", http.StatusForbidden)
			return
		}
		handler.ServeHTTP(w, r)
	})
	h := &http.Server{Handler: api, TLSConfig: p.config, ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 70 * time.Second, MaxHeaderBytes: 32768}
	go func() {
		if err := h.ServeTLS(p.listener, "", ""); !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintln(os.Stderr, "Nearby:", err)
		}
	}()
	return h
}
