package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"strings"
	"sync"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
)

//go:embed manual docs/*.md docs/ru/*.md docs/architecture*.svg
var handbook embed.FS

var chapters = []struct{ slug, file, en, ru string }{
	{"start", "start", "Get started", "Начало работы"},
	{"install", "install", "Install Corona", "Установка Corona"},
	{"spaces", "spaces", "Spaces", "Группы"},
	{"chat", "chat", "Chat", "Чат"},
	{"drive", "drive", "Drive", "Диск"},
	{"events", "events", "Events", "События"},
	{"calls", "calls", "Calls", "Звонки"},
	{"search", "search", "Search", "Поиск"},
	{"account", "account", "Account", "Аккаунт"},
	{"connect", "integrations", "Integrations", "Интеграции"},
	{"host", "server", "Run a server", "Запуск сервера"},
	{"data", "sharing", "Invitations and backups", "Приглашения и резервные копии"},
	{"relay", "relay", "Call setup", "Настройка звонков"},
	{"structure", "architecture", "Architecture", "Архитектура"},
	{"index", "index", "Search index", "Поисковый индекс"},
	{"protocol", "protocol", "HTTP API", "HTTP API"},
	{"checks", "checks", "Benchmarks", "Производительность"},
	{"release", "release", "Release notes", "Что нового"},
}

type guideAsset struct {
	staticAsset
	policy string
}

var buildGuide = sync.OnceValues(func() (*guideAsset, error) {
	var navEN, navRU, content strings.Builder
	renderer := goldmark.New(goldmark.WithExtensions(extension.GFM))
	for _, lang := range []string{"en", "ru"} {
		for _, c := range chapters {
			dir := "docs/"
			nav, label := &navEN, c.en
			if lang == "ru" {
				dir += "ru/"
				nav, label = &navRU, c.ru
			}
			fmt.Fprintf(nav, `<a href="#%s/%s" data-target="%s">%s</a>`, lang, c.slug, c.slug, html.EscapeString(label))
			raw, err := handbook.ReadFile(dir + c.file + ".md")
			if err != nil {
				return nil, err
			}
			var b bytes.Buffer
			if err = renderer.Convert(raw, &b); err != nil {
				return nil, err
			}
			fragment := b.String()
			for _, ch := range chapters {
				fragment = strings.ReplaceAll(fragment, `href="`+ch.file+`.md"`, `href="#`+lang+"/"+ch.slug+`"`)
			}
			if c.slug == "structure" {
				fn := "architecture"
				if lang == "ru" {
					fn += ".ru"
				}
				light, err := handbook.ReadFile("docs/" + fn + ".svg")
				if err != nil {
					return nil, err
				}
				dark, err := handbook.ReadFile("docs/" + fn + ".dark.svg")
				if err != nil {
					return nil, err
				}
				const svgPrefix = "data:image/svg+xml;base64,"
				paths := `src="` + svgPrefix + base64.StdEncoding.EncodeToString(light) + `" data-dark="` + svgPrefix + base64.StdEncoding.EncodeToString(dark) + `"`
				fragment = strings.NewReplacer(`src="`+fn+`.svg"`, paths, `src="../`+fn+`.svg"`, paths).Replace(fragment)
			}
			fmt.Fprintf(&content, `<article data-slug="%s" data-file="%s" lang="%s" hidden>%s</article>`, c.slug, c.file, lang, fragment)
		}
	}
	read := func(name string) string {
		b, err := handbook.ReadFile("manual/" + name)
		if err != nil {
			panic(err)
		}
		return string(b)
	}
	webFile := func(name string) []byte {
		b, err := bundle.ReadFile("web/" + name)
		if err != nil {
			panic(err)
		}
		return b
	}
	asset := func(name string) string {
		return base64.StdEncoding.EncodeToString(webFile("assets/" + name))
	}
	script := strings.Join([]string{
		read("indexer.js"), read("tools.js"), read("examples.js"), read("trace.js"), read("explorer.js"),
		read("performance.js"), read("reader.js"), read("maps.js"), "window.onhashchange=display;\ndisplay();",
	}, "\n")
	sum := sha256.Sum256([]byte(script))
	policy := "default-src 'none'; script-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	// Keep the guide offline, with Latin and Cyrillic font subsets.
	style := read("reader.css") + "\n" + read("interactive.css") + "\n" + read("maps.css")
	var licenses strings.Builder
	for _, f := range []struct{ family, name string }{{"Code", "jetbrains-mono"}, {"Onest", "onest"}} {
		licenses.WriteString(read("fonts/"+f.name+".txt") + "\n")
		for _, alphabet := range []string{"latin", "cyrillic"} {
			ranges := ""
			if alphabet == "cyrillic" {
				ranges = "unicode-range:U+0400-045F,U+0490-0491,U+2116;"
			}
			src := base64.StdEncoding.EncodeToString([]byte(read("fonts/" + f.name + "-" + alphabet + ".woff2")))
			style += fmt.Sprintf(`@font-face{font-family:"%s";font-weight:200 800;font-display:swap;%ssrc:url(data:font/woff2;base64,%s) format("woff2")}`, f.family, ranges, src)
		}
	}
	var spec bytes.Buffer
	if err := json.Compact(&spec, []byte(read("openapi.json"))); err != nil {
		return nil, err
	}
	var model bytes.Buffer
	if err := json.Compact(&model, []byte(read("schema.json"))); err != nil {
		return nil, err
	}
	halo := base64.StdEncoding.EncodeToString([]byte(read("corona.webp")))
	style = strings.ReplaceAll(style, "@HALO@", halo)
	data := []byte(strings.NewReplacer(
		"@CSS@", style, "@JS@", script, "@EN@", navEN.String(), "@RU@", navRU.String(),
		"@WASM@", base64.StdEncoding.EncodeToString(lens), "@CONTENT@", content.String(),
		"@MARK@", asset("mark.svg"), "@VERSION@", version,
		"@MEASUREMENTS@", strings.ReplaceAll(read("video.json"), "<", `\u003c`),
		"@MODEL@", strings.ReplaceAll(model.String(), "<", `\u003c`),
		"@SPEC@", strings.ReplaceAll(spec.String(), "<", `\u003c`),
		"@LICENSES@", html.EscapeString(licenses.String()),
	).Replace(read("index.html")))
	page, err := makeAsset(data, "text/html; charset=utf-8", gzip.NewWriter(nil))
	if err != nil {
		return nil, err
	}
	return &guideAsset{page, policy}, nil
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
