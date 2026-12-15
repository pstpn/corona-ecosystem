package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
)

// Only launch local addresses constructed from the resolved listener.
func launchBrowser(address string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", address)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", address)
	default:
		cmd = exec.Command("xdg-open", address)
	}
	if err := cmd.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "Open", address, "in a browser.")
	}
}
