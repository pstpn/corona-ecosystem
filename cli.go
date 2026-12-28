package main

import (
	"flag"
	"fmt"
	"log"
	"os"
)

// Commands that read the guide or talk to an existing server never open a database.
func runCommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "version", "--version", "-version":
		fmt.Println(version)
	case "openapi":
		data, err := handbook.ReadFile("manual/openapi.json")
		if err != nil {
			log.Fatal(err)
		}
		if _, err = os.Stdout.Write(data); err != nil {
			log.Fatal(err)
		}
	case "manual":
		doc, err := buildGuide()
		if err != nil {
			log.Fatal(err)
		}
		if _, err = os.Stdout.Write(doc.data); err != nil {
			log.Fatal(err)
		}
	case "push-config":
		if err := createPushConfig(args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "setup-code":
		if err := printSetupCode(os.Stdout, args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "check":
		if err := checkReady(args[1:]); err != nil {
			log.Fatal(err)
		}
	case "mcp":
		if err := serveMCP(os.Stdin, os.Stdout); err != nil {
			log.Fatal(err)
		}
	default:
		return false
	}
	return true
}

type serverOptions struct {
	searchIndexes                 string
	listen, publicURL, dataDir    string
	proxy, allowHTTP, openBrowser bool
	certFile, keyFile             string
	demo                          bool
	demoLanguage, vectorSocket    string

	connect, skipLocalRelay                bool
	nearbyAddr, wifiInterface, connections string

	relayIP, relayBind string
	relayOnly          bool
}

func parseServerFlags() serverOptions {
	var options serverOptions
	flag.StringVar(&options.searchIndexes, "search-indexes", os.Getenv("CORONA_SEARCH_INDEXES"), "Search indexes to keep in memory (default 4)")
	flag.StringVar(&options.vectorSocket, "vector-socket", os.Getenv("CORONA_VECTOR_SOCKET"), "Optional private Unix socket for local multilingual search")
	flag.StringVar(&options.publicURL, "public-url", os.Getenv("CORONA_PUBLIC_URL"), "Canonical HTTPS origin for shared links")
	flag.StringVar(&options.listen, "listen", "127.0.0.1:7474", "HTTP listen address or unix:/absolute/path for a private SSH tunnel")
	flag.StringVar(&options.dataDir, "data", "runtime", "Persistent data folder")
	flag.BoolVar(&options.demo, "demo", false, "Disposable sample group for loopback only")
	flag.StringVar(&options.demoLanguage, "demo-lang", "en", "Sample messages and events in demo mode (en or ru)")
	flag.BoolVar(&options.proxy, "proxy", false, "Require secure cookies behind a trusted HTTPS proxy")
	flag.StringVar(&options.certFile, "cert", "", "TLS certificate file")
	flag.StringVar(&options.keyFile, "key", "", "TLS private key file")
	flag.BoolVar(&options.allowHTTP, "allow-http", false, "Permit HTTP on a trusted test network")
	flag.StringVar(&options.nearbyAddr, "nearby", "", "Optional native HTTPS address on one private IPv4 interface")
	flag.BoolVar(&options.openBrowser, "open", false, "Open a local browser after startup")
	flag.StringVar(&options.connections, "connections", "", "Optional local folder for remembered Mac connection identities")
	flag.StringVar(&options.wifiInterface, "wifi-interface", "", "Preferred physical Wi-Fi interface for local sharing")
	flag.BoolVar(&options.connect, "connect-stdin", false, "Open a loopback-only browser connection using a Nearby code on standard input")
	flag.BoolVar(&options.skipLocalRelay, "no-nearby-relay", false, "Do not start a relay automatically on the selected Nearby interface")
	flag.StringVar(&options.relayIP, "relay-ip", "", "Reachable IPv4 for an optional closed TURN relay")
	flag.StringVar(&options.relayBind, "relay-bind", "0.0.0.0:3478", "UDP and TCP address for the optional TURN relay")
	flag.BoolVar(&options.relayOnly, "relay-only", false, "Use only TURN candidates in calls")
	flag.Usage = func() {
		out := flag.CommandLine.Output()

		_, _ = fmt.Fprintf(out, `Corona %s

  corona [flags]      Start the server
  corona -demo -open  Try a temporary group on this computer
  corona check [URL]  Test readiness and print the connection link
  corona setup-code   Print the first-owner code for corona.service (Linux, sudo)
  corona push-config  Create a new private Web Push configuration (FILE CONTACT)
  corona manual       Write the offline guide to stdout
  corona openapi      Write the OpenAPI specification to stdout
  corona mcp          Run the read-only stdio connector
  corona version      Show the installed version

Server flags
`, version)
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}

	return options
}
