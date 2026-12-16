package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func BenchmarkWebStartup(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		buildWebsite()
	}
}

func BenchmarkWebRevalidation(b *testing.B) {
	handler := website()
	req := httptest.NewRequest(http.MethodGet, "/src/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	req.Header.Set("If-None-Match", response.Header().Get("ETag"))
	b.ReportAllocs()
	for b.Loop() {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		if response.Code != http.StatusNotModified {
			b.Fatal(response.Code)
		}
	}
}

func BenchmarkAPISpec(b *testing.B) {
	req := httptest.NewRequest(http.MethodGet, "/openapi.json", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	openAPI(httptest.NewRecorder(), req)
	b.ReportAllocs()
	for b.Loop() {
		openAPI(httptest.NewRecorder(), req)
	}
}

func TestEmbeddedRepresentations(t *testing.T) {
	for path, h := range map[string]http.Handler{
		"/src/app.js": website(), "/docs": http.HandlerFunc(guide), "/openapi.json": http.HandlerFunc(openAPI),
	} {
		t.Run(path, func(t *testing.T) {
			request := func(method, coding, validator string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(method, path, nil)
				req.Header.Set("Accept-Encoding", coding)
				req.Header.Set("If-None-Match", validator)
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				return rec
			}
			plain := request("GET", "gzip;q=0", "")
			tag := plain.Header().Get("ETag")
			if plain.Code != 200 || tag == "" || plain.Header().Get("Content-Encoding") != "" || plain.Body.Len() == 0 {
				t.Fatal(plain.Code, plain.Header())
			}
			packed := request("GET", "br, gzip;q=0.8", "")
			size := packed.Body.Len()
			if packed.Header().Get("Vary") != "Accept-Encoding" || packed.Header().Get("Content-Encoding") != "gzip" || size >= plain.Body.Len() {
				t.Fatal(packed.Header())
			}
			z, err := gzip.NewReader(packed.Body)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := io.ReadAll(z)
			if err != nil || !bytes.Equal(raw, plain.Body.Bytes()) {
				t.Fatal("compressed content differs", err)
			}
			if err := z.Close(); err != nil {
				t.Fatal(err)
			}
			for _, v := range []string{"*", tag, `"old", ` + strings.TrimPrefix(tag, "W/")} {
				cached := request("GET", "gzip", v)
				if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("ETag") != tag {
					t.Fatal(cached.Code, cached.Header())
				}
			}
			head := request("HEAD", "gzip", `"old"`)
			if head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(size) {
				t.Fatal(head.Header())
			}
		})
	}
}
func TestJSONMediaType(t *testing.T) {
	for contentType, want := range map[string]bool{"Application/JSON; charset=utf-8": true, "application/jsonjunk": false, "text/plain": false, "application/json; =": false} {
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader("{}"))
		req.Header.Set("Content-Type", contentType)
		if err := read(httptest.NewRecorder(), req, &obj{}); (err == nil) != want {
			t.Errorf("%s: %v", contentType, err)
		}
	}
}
