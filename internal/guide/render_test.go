package guide

import "testing"

func TestCompactScript(t *testing.T) {
	for _, c := range []struct{ source, want string }{
		{"if (ok) {\n  // guard\n\trun()\n}\n", "if (ok) {\n// guard\nrun()\n}\n"},
		{"const t = `line\n  indent`", "const t = `line\n  indent`"},
		{"const a = 'a\\\n  b'", "const a = 'a\\\n  b'"},
		{"const a = 'a\\\r\n  b'", "const a = 'a\\\r\n  b'"},
	} {
		if got := compactScript(c.source); got != c.want {
			t.Errorf("script indentation: got %q, want %q", got, c.want)
		}
	}
}
