package main

import (
	"compress/gzip"
	"embed"
	"net/http"
	"sync"

	handbookpage "github.com/pstpn/corona-ecosystem/internal/guide"
)

//go:embed manual docs/*.md docs/ru/*.md docs/architecture*.svg web/assets/mark.svg search/index.wasm
var handbook embed.FS

type guideAsset struct {
	staticAsset
	policy string
}

var buildGuide = sync.OnceValues(func() (*guideAsset, error) {
	rendered, err := handbookpage.Render(handbook, version)
	if err != nil {
		return nil, err
	}
	page, err := makeAsset(rendered.HTML, "text/html; charset=utf-8", gzip.NewWriter(nil))
	if err != nil {
		return nil, err
	}
	return &guideAsset{page, rendered.Policy}, nil
})

var apiAsset = sync.OnceValues(func() (staticAsset, error) {
	data, err := handbook.ReadFile("manual/openapi.json")
	if err != nil {
		return staticAsset{}, err
	}
	return makeAsset(data, "application/json; charset=utf-8", gzip.NewWriter(nil))
})

func openAPI(w http.ResponseWriter, r *http.Request) {
	a, err := apiAsset()
	if err != nil {
		http.Error(w, "Specification unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("X-Corona-Document", "openapi")
	a.serve(w, r)
}

func guide(w http.ResponseWriter, r *http.Request) {
	a, err := buildGuide()
	if err != nil {
		http.Error(w, "Guide unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Security-Policy", a.policy)
	w.Header().Set("X-Corona-Document", "guide")
	a.serve(w, r)
}
