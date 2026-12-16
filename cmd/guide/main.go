// Command guide renders the current checkout without building the Corona server.
package main

import (
	"fmt"
	"os"

	"github.com/pstpn/corona-ecosystem/internal/guide"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: guide VERSION")
		os.Exit(2)
	}
	page, err := guide.Render(os.DirFS("."), os.Args[1])
	if err == nil {
		_, err = os.Stdout.Write(page.HTML)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
