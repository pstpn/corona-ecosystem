package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// The stdio process has no SQL or filesystem access to the remote space.
// The HTTP side derives the space from the grant on every call.
type toolRequest struct {
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

type toolParams struct {
	Query   string `json:"query"`
	Kind    string `json:"kind"`
	Related bool   `json:"related"`
	Room    int64  `json:"room"`
	Limit   int    `json:"limit"`
}

type toolSpec struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Input       obj    `json:"inputSchema"`
	Annotations obj    `json:"annotations"`
}

const (
	defaultToolLimit = 15
	maxToolLimit     = 30
	maxToolQuery     = 180
)

func readOnlyTool(name, description string, properties obj, required ...string) toolSpec {
	schema := obj{"type": "object", "properties": properties, "additionalProperties": false}
	if len(required) > 0 {
		schema["required"] = required
	}
	return toolSpec{
		Name:        name,
		Description: description,
		Input:       schema,
		Annotations: obj{
			"readOnlyHint":    true,
			"destructiveHint": false,
			"idempotentHint":  true,
			"openWorldHint":   false,
		},
	}
}

func connectorTools() []toolSpec {
	limit := obj{"type": "integer", "minimum": 1, "maximum": maxToolLimit}
	messages := obj{
		"room":  obj{"type": "integer", "minimum": 1},
		"limit": limit,
	}
	search := obj{
		"query":   obj{"type": "string", "minLength": 1, "maxLength": maxToolQuery},
		"kind":    obj{"type": "string", "enum": []string{"all", "message", "file", "event", "person", "channel"}},
		"related": obj{"type": "boolean"},
	}
	return []toolSpec{
		readOnlyTool("corona_channels", "List the channels of the connected space.", obj{}),
		readOnlyTool("corona_messages", "Read recent messages in one channel, newest first.", messages, "room"),
		readOnlyTool("corona_events", "List current and upcoming events in chronological order. Times are Unix milliseconds.", obj{"limit": limit}),
		readOnlyTool("corona_files", "List recently shared file names, types and sizes.", obj{"limit": limit}),
		readOnlyTool("corona_search", "Find messages, files, people, channels and events. Related matches are optional.", search, "query"),
	}
}

func (q toolRequest) validate() (toolParams, error) {
	for _, spec := range connectorTools() {
		if q.Name == spec.Name {
			return spec.parseArguments(q.Arguments)
		}
	}
	return toolParams{}, invalid("Unknown tool.")
}

func (spec toolSpec) parseArguments(raw json.RawMessage) (toolParams, error) {
	if len(raw) == 0 {
		raw = []byte("{}")
	}
	// Check the property names as received. Decoding only into a Go struct
	// would accept unknown fields, case variations, and null instead of a value.
	bad := invalid("Invalid tool arguments.")
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return toolParams{}, bad
	}
	allowed := spec.Input["properties"].(obj)
	for name, value := range fields {
		if allowed[name] == nil || string(value) == "null" {
			return toolParams{}, bad
		}
	}

	args := toolParams{Limit: defaultToolLimit}
	if json.Unmarshal(raw, &args) != nil || args.Limit < 1 || args.Limit > maxToolLimit {
		return toolParams{}, bad
	}
	switch spec.Name {
	case "corona_messages":
		if args.Room < 1 {
			return toolParams{}, bad
		}
	case "corona_search":
		args.Query = strings.TrimSpace(args.Query)
		if _, provided := fields["kind"]; !provided {
			args.Kind = "all"
		}
		if _, ok := recordKind[args.Kind]; !ok || !valid(args.Query, maxToolQuery) {
			return toolParams{}, bad
		}
	}
	return args, nil
}

func (s *server) connector(c request) error {
	raw, ok := strings.CutPrefix(c.r.Header.Get("Authorization"), "Bearer ")
	if !ok || s.scope("mcp", raw, &c) != nil {
		return fail(401, "The connector token is invalid or expired.")
	}
	var q toolRequest
	if err := read(c.w, c.r, &q); err != nil {
		return err
	}
	a, err := q.validate()
	if err != nil {
		return err
	}
	var data []obj
	switch q.Name {
	case "corona_channels":
		data, err = rows(s.db, "SELECT id,name FROM rooms WHERE space=? ORDER BY id LIMIT 250", c.sid)
	case "corona_messages":
		data, err = rows(s.db, `SELECT m.id,m.text,m.created,m.file,m.event,coalesce(x.kind,u.name) AS author FROM messages m
   JOIN rooms r ON r.id=m.room JOIN users u ON u.id=m.user LEFT JOIN sources x ON x.message=m.id
   WHERE r.space=? AND r.id=? ORDER BY m.id DESC LIMIT ?`, c.sid, a.Room, a.Limit)
	case "corona_events":
		data, err = rows(s.db, "SELECT id,title,start,end,location,details FROM events WHERE space=? AND end>=? ORDER BY start LIMIT ?", c.sid, millis(), a.Limit)
	case "corona_files":
		data, err = rows(s.db, "SELECT id,name,mime,size,created FROM files WHERE space=? ORDER BY id DESC LIMIT ?", c.sid, a.Limit)
	case "corona_search":
		ctx, cancel := context.WithTimeout(c.r.Context(), 12*time.Second)
		defer cancel()
		var related uint64
		if a.Related {
			related = 1
		}
		result, e := s.queryCatalog(ctx, c.sid, a.Query, recordKind[a.Kind], related)
		if e != nil {
			return e
		}
		if s.scope("mcp", raw, &c) != nil {
			return forbidden()
		}
		return send(c.w, result)
	}
	if err != nil {
		return err
	}
	return send(c.w, obj{"items": data})
}

const modernProtocol = "2026-07-28"
const legacyProtocol = "2025-11-25"
const metaPrefix = "io.modelcontextprotocol/"

type bridge struct {
	endpoint, token string
	client          *http.Client
	legacy          bool
}

func newBridge(raw, key string) (*bridge, error) {
	base, err := url.Parse(raw)
	if err != nil || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || base.ForceQuery || (base.Path != "" && base.Path != "/") {
		return nil, errors.New("set CORONA_URL to the origin of your Corona server")
	}
	host := base.Hostname()
	localHTTP := base.Scheme == "http" && (host == "localhost" || net.ParseIP(host).IsLoopback())
	if base.Scheme != "https" && !localHTTP {
		return nil, errors.New("use HTTPS outside loopback")
	}
	if len(key) != 43 {
		return nil, errors.New("set CORONA_MCP_TOKEN to a space connector token")
	}
	base.Path = prefix + "/connector"
	return &bridge{endpoint: base.String(), token: key, client: &http.Client{Timeout: 16 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (b *bridge) call(tool toolRequest) obj {
	bad := func(reason string) obj {
		return obj{"content": []obj{{"type": "text", "text": reason}}, "isError": true}
	}
	body, _ := json.Marshal(tool)
	req, e := http.NewRequest(http.MethodPost, b.endpoint, bytes.NewReader(body))
	if e != nil {
		return bad("Invalid endpoint.")
	}
	req.Header.Set("Authorization", "Bearer "+b.token)
	req.Header.Set("Content-Type", "application/json")
	rsp, e := b.client.Do(req)
	if e != nil {
		return bad("Cannot reach the Corona server. Check its address and TLS certificate.")
	}
	defer closeResource(rsp.Body)
	if rsp.StatusCode == http.StatusUnauthorized || rsp.StatusCode == http.StatusForbidden {
		return bad("The owner must replace the connector token.")
	}
	if rsp.StatusCode != http.StatusOK {
		return bad(fmt.Sprintf("Corona returned HTTP %d.", rsp.StatusCode))
	}
	data, e := io.ReadAll(io.LimitReader(rsp.Body, (2<<20)+1))
	if e != nil || len(data) > 2<<20 || !json.Valid(data) {
		return bad("Invalid server response.")
	}
	return obj{"content": []obj{{"type": "text", "text": strings.TrimSpace(string(data))}}, "isError": false}
}

func (b *bridge) reply(line []byte) obj {
	var q struct {
		ID      json.RawMessage `json:"id"`
		JSONRPC string          `json:"jsonrpc"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
	}
	rpcError := func(code int, message string) obj {
		return obj{"id": q.ID, "jsonrpc": "2.0", "error": obj{"code": code, "message": message}}
	}
	if !json.Valid(line) {
		return rpcError(-32700, "Parse error")
	}
	if json.Unmarshal(line, &q) != nil || q.JSONRPC != "2.0" || q.Method == "" {
		return rpcError(-32600, "Invalid request")
	}
	if len(q.ID) == 0 {
		return nil
	}
	if q.ID[0] != '"' {
		var num int64
		if string(q.ID) == "null" || json.Unmarshal(q.ID, &num) != nil {
			q.ID = nil
			return rpcError(-32600, "Invalid request ID")
		}
	}
	var p struct {
		Meta     obj    `json:"_meta"`
		Protocol string `json:"protocolVersion"`
		toolRequest
	}
	if len(q.Params) > 0 && json.Unmarshal(q.Params, &p) != nil {
		return rpcError(-32602, "Invalid params")
	}
	serverInfo := obj{"name": "corona", "version": version}
	capabilities := obj{"tools": obj{}}
	protocol, isModern := p.Meta[metaPrefix+"protocolVersion"]
	if isModern {
		if _, ok := protocol.(string); !ok {
			return rpcError(-32602, "Invalid protocol version")
		}
		if protocol != modernProtocol {
			res := rpcError(-32022, "Unsupported protocol version")
			res["error"].(obj)["data"] = obj{"supported": []string{modernProtocol}}
			return res
		}
		if _, ok := p.Meta[metaPrefix+"clientCapabilities"].(map[string]any); !ok {
			return rpcError(-32602, "Missing client capabilities")
		}
	} else if q.Method == "server/discover" {
		return rpcError(-32602, "Missing protocol metadata")
	}
	var out obj
	switch q.Method {
	case "initialize":
		if isModern {
			return rpcError(-32601, "Method not found")
		}
		legacy := legacyProtocol
		switch p.Protocol {
		case "2024-11-05", "2025-03-26", "2025-06-18", legacyProtocol:
			legacy = p.Protocol
		case "":
			return rpcError(-32602, "Missing protocol version")
		}
		b.legacy = true
		out = obj{"protocolVersion": legacy, "capabilities": capabilities, "serverInfo": serverInfo}
	case "server/discover":
		out = obj{"supportedVersions": []string{modernProtocol}, "capabilities": capabilities}
	case "ping":
		out = obj{}
	case "tools/list", "tools/call":
		if !isModern && !b.legacy {
			return rpcError(-32602, "Initialize or supply protocol metadata")
		}
		if q.Method == "tools/list" {
			out = obj{"tools": connectorTools()}
		} else {
			if _, e := p.validate(); e != nil {
				return rpcError(-32602, e.Error())
			}
			out = b.call(p.toolRequest)
		}
	default:
		return rpcError(-32601, "Method not found")
	}
	if isModern {
		out["resultType"] = "complete"
		out["_meta"] = obj{metaPrefix + "serverInfo": serverInfo}
	}
	return obj{"id": q.ID, "jsonrpc": "2.0", "result": out}
}

func serveMCP(r io.Reader, w io.Writer) error {
	b, err := newBridge(os.Getenv("CORONA_URL"), os.Getenv("CORONA_MCP_TOKEN"))
	if err != nil {
		return err
	}
	lines := bufio.NewScanner(r)
	lines.Buffer(make([]byte, 8192), 1<<20)
	write := json.NewEncoder(w)
	for lines.Scan() {
		if len(bytes.TrimSpace(lines.Bytes())) == 0 {
			continue
		}
		if reply := b.reply(lines.Bytes()); reply != nil {
			if err = write.Encode(reply); err != nil {
				return err
			}
		}
	}
	return lines.Err()
}
