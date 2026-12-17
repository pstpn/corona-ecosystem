package guide

import "testing"

func TestDarkPalette(t *testing.T) {
	light := []byte(`<svg fill="#123def"><text fill="#123def">Чат</text></svg>`)
	dark := []byte(`<svg fill="#654abc"><text fill="#654abc">Чат</text></svg>`)
	if colors := darkPalette(light, dark); colors["#123def"] != "#654abc" {
		t.Fatal("missing dark color")
	}
	for _, variant := range []string{
		`<svg fill="#654abc"><text fill="#999999">Чат</text></svg>`,
		`<svg fill="#654abc"><text fill="#654abc">Код</text></svg>`,
		`<svg fill="#654abc"/>`,
	} {
		if darkPalette(light, []byte(variant)) != nil {
			t.Error("expected full SVG for different drawing")
		}
	}
}
