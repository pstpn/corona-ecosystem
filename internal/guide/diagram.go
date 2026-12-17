package guide

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"html"
	"io/fs"
	"regexp"
	"strings"
)

const svgURL = "data:image/svg+xml;base64,"

var svgColor = regexp.MustCompile(`#[a-fA-F0-9]{6}`)

// The two editions of a diagram normally share text and geometry. Embed just
// the alternate colors if they reproduce the dark SVG byte for byte.
func darkPalette(light, dark []byte) map[string]string {
	if len(light) != len(dark) {
		return nil
	}
	colors := make(map[string]string)
	for _, span := range svgColor.FindAllIndex(light, -1) {
		from := string(light[span[0]:span[1]])
		to := dark[span[0]:span[1]]
		if !svgColor.Match(to) {
			return nil
		}
		colors[from] = string(to)
	}
	if len(colors) == 0 {
		return nil
	}
	reconstructed := svgColor.ReplaceAllFunc(light, func(color []byte) []byte { return []byte(colors[string(color)]) })
	if !bytes.Equal(reconstructed, dark) {
		return nil
	}
	return colors
}

func embedDiagram(files fs.FS, fragment, lang string) (string, error) {
	name := "architecture"
	if lang == "ru" {
		name += ".ru"
	}
	light, err := fs.ReadFile(files, "docs/"+name+".svg")
	if err != nil {
		return "", err
	}
	dark, err := fs.ReadFile(files, "docs/"+name+".dark.svg")
	if err != nil {
		return "", err
	}
	source := `src="` + svgURL + base64.StdEncoding.EncodeToString(light) + `"`
	if colors := darkPalette(light, dark); colors != nil {
		palette, err := json.Marshal(colors)
		if err != nil {
			return "", err
		}
		source += ` data-dark="" data-palette="` + html.EscapeString(string(palette)) + `"`
	} else {
		source += ` data-dark="` + svgURL + base64.StdEncoding.EncodeToString(dark) + `"`
	}
	paths := strings.NewReplacer(`src="`+name+`.svg"`, source, `src="../`+name+`.svg"`, source)
	return paths.Replace(fragment), nil
}
