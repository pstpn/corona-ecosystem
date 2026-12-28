// Package guide builds the same standalone handbook for the server and Pages.
package guide

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io/fs"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
)

var chapters = []struct{ slug, file, en, ru string }{
	{"start", "start", "Get started", "Начало работы"},
	{"install", "install", "Install Corona", "Установка Corona"},
	{"uninstall", "uninstall", "Uninstall Corona", "Удаление Corona"},
	{"spaces", "spaces", "Spaces", "Группы"},
	{"chat", "chat", "Chat", "Чат"},
	{"drive", "drive", "Drive", "Диск"},
	{"events", "events", "Events", "События"},
	{"calls", "calls", "Calls", "Звонки"},
	{"search", "search", "Search", "Поиск"},
	{"account", "account", "Account", "Аккаунт"},
	{"connect", "integrations", "Integrations", "Интеграции"},
	{"host", "server", "Run a server", "Запуск сервера"},
	{"linux", "linux", "Linux service", "Служба в Linux"},
	{"data", "sharing", "Invitations and backups", "Приглашения и резервные копии"},
	{"relay", "relay", "Call setup", "Настройка звонков"},
	{"notifications", "notifications", "Push notifications", "Push-уведомления"},
	{"structure", "architecture", "Architecture", "Архитектура"},
	{"index", "index", "Search index", "Поисковый индекс"},
	{"protocol", "protocol", "HTTP API", "HTTP API"},
	{"checks", "checks", "Benchmarks", "Производительность"},
	{"release", "release", "Release notes", "Что нового"},
}

type Page struct {
	HTML   []byte
	Policy string
}

// Drop formatting from the bundled stylesheets. Keep whitespace between
// selector fragments and within values, including calc() expressions.
func compactStyle(css string) string {
	var out strings.Builder
	out.Grow(len(css))
	for row := range strings.Lines(css) {
		line := strings.TrimSpace(row)
		if line == "" {
			continue
		}
		switch line[len(line)-1] {
		case '{':
			out.WriteString(strings.TrimSpace(line[:len(line)-1]))
			out.WriteByte('{')
		case ';':
			out.WriteString(strings.Replace(line, ": ", ":", 1))
		case '}', ',':
			out.WriteString(line)
		default:
			out.WriteString(line)
			out.WriteByte('\n')
		}
	}
	return strings.ReplaceAll(out.String(), ";}", "}")
}

// Strip indentation in the embedded copy only. Preserve newlines for
// comments and statement boundaries, and leave multiline literals intact.
func compactScript(source string) string {
	if strings.Contains(source, "`") || strings.Contains(source, "\\\n") || strings.Contains(source, "\\\r") {
		return source
	}
	var out strings.Builder
	out.Grow(len(source))
	for line := range strings.Lines(source) {
		out.WriteString(strings.TrimLeft(line, " \t"))
	}
	return out.String()
}

// Render reads all inputs from a single snapshot. The application supplies
// its embedded files and the website builder supplies the checkout.
func Render(files fs.FS, version string) (*Page, error) {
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
			raw, err := fs.ReadFile(files, dir+c.file+".md")
			if err != nil {
				return nil, err
			}
			var b bytes.Buffer
			if err = renderer.Convert(raw, &b); err != nil {
				return nil, err
			}
			fragment := b.String()
			if c.slug == "release" {
				fragment = strings.Replace(fragment, "<h1>Corona</h1>", "<h1>Corona "+html.EscapeString(version)+"</h1>", 1)
			}
			for _, ch := range chapters {
				fragment = strings.ReplaceAll(fragment, `href="`+ch.file+`.md"`, `href="#`+lang+"/"+ch.slug+`"`)
			}
			if c.slug == "structure" {
				fragment, err = embedDiagram(files, fragment, lang)
				if err != nil {
					return nil, err
				}
			}
			fmt.Fprintf(&content, `<article data-slug="%s" data-file="%s" lang="%s" hidden>%s</article>`, c.slug, c.file, lang, fragment)
		}
	}
	// Remember the first missing input instead of publishing a partial guide.
	var inputErr error
	load := func(name string) []byte {
		if inputErr != nil {
			return nil
		}
		var data []byte
		data, inputErr = fs.ReadFile(files, name)
		return data
	}
	read := func(name string) string { return string(load("manual/" + name)) }
	js := func(name string) string { return compactScript(read(name)) }
	script := strings.Join([]string{
		js("indexer.js"), js("tools.js"), js("examples.js"), js("trace.js"), js("explorer.js"),
		js("performance.js"), js("reader.js"), js("maps.js"), "openGuide();",
	}, "\n")
	sum := sha256.Sum256([]byte(script))
	policy := "default-src 'none'; script-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	// Keep the guide offline, with Latin and Cyrillic font subsets.
	style := compactStyle(read("reader.css") + "\n" + read("interactive.css") + "\n" + read("maps.css"))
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
	api := load("manual/openapi.json")
	schema := load("manual/schema.json")
	halo := base64.StdEncoding.EncodeToString(load("manual/corona.webp"))
	mark := base64.StdEncoding.EncodeToString(load("web/assets/mark.svg"))
	index := load("search/index.wasm")
	measurements := read("video.json")
	template := read("index.html")
	if inputErr != nil {
		return nil, inputErr
	}
	// Embed one compressed copy. The offline guide must work from file:
	// without requesting a module or starting an application server.
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	if _, err := writer.Write(index); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	wasm := base64.StdEncoding.EncodeToString(compressed.Bytes())
	var spec bytes.Buffer
	if err := json.Compact(&spec, api); err != nil {
		return nil, err
	}
	var model bytes.Buffer
	if err := json.Compact(&model, schema); err != nil {
		return nil, err
	}
	style = strings.ReplaceAll(style, "@HALO@", halo)
	data := []byte(strings.NewReplacer(
		"@CSS@", style, "@JS@", script, "@EN@", navEN.String(), "@RU@", navRU.String(),
		"@WASM@", wasm, "@CONTENT@", content.String(),
		"@MARK@", mark, "@VERSION@", version,
		"@MEASUREMENTS@", strings.ReplaceAll(measurements, "<", `\u003c`),
		"@MODEL@", strings.ReplaceAll(model.String(), "<", `\u003c`),
		"@SPEC@", strings.ReplaceAll(spec.String(), "<", `\u003c`),
		"@LICENSES@", html.EscapeString(licenses.String()),
	).Replace(template))

	return &Page{HTML: data, Policy: policy}, nil
}
