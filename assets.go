package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

// All representations of an embedded file share a weak validator. The browser
// revalidates on upgrades and may switch encoding without fetching a new body.
type staticAsset struct {
	data, zip []byte
	typ, tag  string
}

func makeAsset(data []byte, typ string, writer *gzip.Writer) (staticAsset, error) {
	sum := sha256.Sum256(data)
	a := staticAsset{data: data, typ: typ, tag: fmt.Sprintf(`W/"%x"`, sum[:16])}
	compressible := strings.HasPrefix(typ, "text/") || strings.Contains(typ, "svg") || strings.Contains(typ, "json")
	if len(data) > 600 && compressible {
		var buf bytes.Buffer
		writer.Reset(&buf)
		if _, err := writer.Write(data); err != nil {
			return staticAsset{}, err
		}
		if err := writer.Close(); err != nil {
			return staticAsset{}, err
		}
		if buf.Len() < len(data)*9/10 {
			a.zip = buf.Bytes()
		}
	}
	return a, nil
}

func (a *staticAsset) serve(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Type", a.typ)
	h.Set("Cache-Control", "no-cache")
	h.Set("ETag", a.tag)
	if a.zip != nil {
		h.Set("Vary", "Accept-Encoding")
	}
	for _, line := range r.Header.Values("If-None-Match") {
		for value := range strings.SplitSeq(line, ",") {
			value = strings.TrimSpace(value)
			if value == "*" || strings.TrimPrefix(value, "W/") == strings.TrimPrefix(a.tag, "W/") {
				w.WriteHeader(http.StatusNotModified)
				return
			}
		}
	}
	data := a.data
	if a.zip != nil && acceptsGzip(r.Header.Get("Accept-Encoding")) {
		h.Set("Content-Encoding", "gzip")
		data = a.zip
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func mediaType(name string) string {
	// Avoid host MIME registry differences for executable scripts and fonts.
	switch ext := path.Ext(name); ext {
	case ".js":
		return "text/javascript; charset=utf-8"
	case ".wasm":
		return "application/wasm"
	case ".css":
		return "text/css; charset=utf-8"
	case ".wav":
		return "audio/wav"
	case ".mp3":
		return "audio/mpeg"
	case ".ttf":
		return "font/ttf"
	case ".woff2":
		return "font/woff2"
	case ".webmanifest":
		return "application/manifest+json"
	default:
		return mime.TypeByExtension(ext)
	}
}

var website = sync.OnceValue(buildWebsite)

func buildWebsite() http.Handler {
	content := make(map[string]*staticAsset)
	// The web client has many small files. A single fast encoder keeps
	// startup bounded and its buffers can be reused for each representation.
	writer, err := gzip.NewWriterLevel(nil, gzip.BestSpeed)
	if err != nil {
		panic(err)
	}
	err = fs.WalkDir(bundle, "web", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if name == "web/speech/native.html" || name == "web/speech/bridge.js" {
			// Only the signed mobile clients supply the packaged runtime.
			return nil
		}
		data, err := bundle.ReadFile(name)
		if err != nil {
			return err
		}
		asset, err := makeAsset(data, mediaType(name), writer)
		if err != nil {
			return err
		}
		content[strings.TrimPrefix(name, "web")] = &asset
		return nil
	})
	if err != nil {
		panic(fmt.Errorf("load embedded web client: %w", err))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Path
		switch name {
		case "/", "/chat", "/drive", "/events", "/calls", "/spaces", "/invite", "/wifi", "/join", "/start", "/login", "/settings", "/search", "/guide", "/integrations":
			name = "/index.html"
		}
		asset, found := content[name]
		if !found {
			http.NotFound(w, r)
			return
		}
		if name == "/speech/worker.js" {
			// Only the isolated recognizer may fetch the pinned public weights
			// and compile WebAssembly. Chat and file pages keep their strict CSP.
			w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'self' https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/")
		}
		asset.serve(w, r)
	})
}
