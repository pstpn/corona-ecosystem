package release

import (
	"encoding/json"
	"os"
	"testing"
)

func TestEmbeddedVersionMatchesContract(t *testing.T) {
	raw, err := os.ReadFile("../manual/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct{ Info struct{ Version string } }
	if err := json.Unmarshal(raw, &spec); err != nil {
		t.Fatal(err)
	}
	if current := readVersion(); current != Version || current != spec.Info.Version {
		t.Fatalf("server version %q, OpenAPI version %q", current, spec.Info.Version)
	}
}
