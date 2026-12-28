// Package release supplies the same version to the server and its embedded clients.
package release

import (
	_ "embed"
	"fmt"
)

//go:embed version.properties
var source string

// Version is fixed at build time. Starting Corona never reads the checkout.
var Version = readVersion()

func readVersion() string {
	var version string
	var build int
	if _, err := fmt.Sscanf(source, "CORONA_VERSION = %s\nCORONA_BUILD = %d", &version, &build); err != nil || build < 1 {
		panic("invalid release/version.properties")
	}
	return version
}
