package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAttachmentMIME(t *testing.T) {
	ogg := "OggS\x00\x02" + strings.Repeat("\x00", 20) + "\x01\x13"
	for _, tc := range []struct{ file, head, want string }{
		{"Clip.MOV", "\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ", "video/quicktime"},
		{"Clip.mp4", "\x00\x00\x00\x10ftypisom\x00\x00\x00\x00", "video/mp4"},
		{"Clip.mov", "\x00\x00\x00\x14ftypqt  ", "application/octet-stream"},
		{"Clip.mov", "<html>unrelated document</html>", "text/html; charset=utf-8"},
		{"Clip.m4a", "\x00\x00\x00\x14ftypM4A \x00\x00\x00\x00isom", "audio/mp4"},
		{"Clip.aac", "\xff\xf1\x50\x80\x00\x1f\xfc.....", "audio/aac"},
		{"Clip.webA", "\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\xf7\x81", "audio/webm"},
		{"Clip.FLAC", "fLaC" + strings.Repeat("\x00", 16), "audio/flac"},
		{"Clip.mp3", "\xff\xfb\x90\x64abcdefgh", "audio/mpeg"},
		{"Clip.OPUS", ogg + "OpusHead", "audio/ogg"},
		{"Clip.ogg", ogg + "\x01vorbis", "audio/ogg"},
		{"Clip.ogg", ogg + "Theora", "application/ogg"},
		{"Clip.oga", ogg[:26] + "\xff", "application/ogg"},
		{"Clip.wav", "RIFF....WAVEfmt ", "audio/wave"},
		{"Clip.aac", "<script>alert(1)</script>", "text/html; charset=utf-8"},
		{"Clip.M4A", "not a recording", "text/plain; charset=utf-8"},
	} {
		if got := attachmentMIME(tc.file, []byte(tc.head)); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.file, got, tc.want)
		}
		for n := range tc.head {
			_ = attachmentMIME(tc.file, []byte(tc.head[:n]))
		}
	}
}

func TestVoiceAttachmentAndOriginalName(t *testing.T) {
	s, h := fixture(t)
	user := setup(t, h)
	peer := addMember(t, h, user)
	const upload = "/spaces/1/files?room=1&name=voice.m4a"
	data := []byte("\x00\x00\x00\x14ftypM4A \x00\x00\x00\x00isom")
	api(t, h, "POST", upload+"&voice=1", user, []byte("not audio"), 400)
	api(t, h, "POST", upload, user, data, 200)
	wave := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0, 64, 128, 255}, 16))
	api(t, withAudioHints(h, "2345", wave), "POST", upload+"&voice=1", user, data, 200)
	files := api(t, h, "GET", "/spaces/1", peer, nil, 200)["files"].([]any)
	if len(files) != 2 {
		t.Fatal(files)
	}
	voice, file := files[0].(obj), files[1].(obj)
	if voice["voice"] != true || file["voice"] != nil || voice["durationMs"] != 2345.0 || voice["waveform"] != wave ||
		voice["name"] != file["name"] || voice["mime"] != "audio/mp4" {
		t.Fatal(files)
	}
	for _, key := range []string{"durationMs", "waveform"} {
		if _, ok := file[key]; ok {
			t.Fatalf("unexpected %s on a legacy attachment", key)
		}
	}
	api(t, h, "GET", "/spaces/1/export", peer, nil, 403)
	const path = "/spaces/1/files/2"
	response := call(h, "GET", path+"?preview=1", peer, nil)
	if response.Code != 200 || !bytes.Equal(response.Body.Bytes(), data) {
		t.Fatal("voice recording changed")
	}
	export := call(h, "GET", "/spaces/1/export", user, nil)
	archive, err := zip.NewReader(bytes.NewReader(export.Body.Bytes()), int64(export.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	entry, err := archive.Open("space.json")
	if err != nil {
		t.Fatal(err)
	}
	defer closeResource(entry)
	var saved struct{ Files []obj }
	if err = json.NewDecoder(entry).Decode(&saved); err != nil || len(saved.Files) != 2 ||
		saved.Files[1]["voice"] != true || saved.Files[0]["voice"] != nil ||
		saved.Files[1]["durationMs"] != 2345.0 || saved.Files[1]["waveform"] != wave {
		t.Fatal(err, saved.Files)
	}
	api(t, h, "DELETE", "/spaces/1/members/2", user, nil, 200)
	api(t, h, "GET", "/spaces/1", peer, nil, 403)
	api(t, h, "DELETE", path, user, nil, 200)
	var markers int
	if err = s.db.QueryRow("SELECT (SELECT count(*) FROM voice_notes)+(SELECT count(*) FROM audio_metadata)").Scan(&markers); err != nil || markers != 0 {
		t.Fatal(err, markers)
	}
}

func TestMoviePreviewRange(t *testing.T) {
	s, h := fixture(t)
	user := setup(t, h)
	data := []byte("\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00qt  ")
	api(t, h, "POST", "/spaces/1/files?name=film.MOV", user, data, 200)
	const path = "/spaces/1/files/1"
	for _, legacy := range []bool{false, true} {
		if legacy {
			if _, err := s.db.Exec("UPDATE files SET mime='application/octet-stream' WHERE id=1"); err != nil {
				t.Fatal(err)
			}
		}
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, prefix+path+"?preview=1", nil)
		req.Header.Set("X-Corona-Client", "native")
		req.Header.Set("Authorization", "Bearer "+user)
		req.Header.Set("Range", "bytes=8-11")
		h.ServeHTTP(w, req)
		if w.Code != http.StatusPartialContent || w.Header().Get("Content-Type") != "video/quicktime" ||
			w.Header().Get("Content-Range") != "bytes 8-11/20" || w.Body.String() != "qt  " {
			t.Fatalf("legacy=%v, got %d %v %q", legacy, w.Code, w.Header(), w.Body)
		}
	}
	api(t, h, "GET", path+"?preview=1", "", nil, 401)
	if !strings.HasPrefix(call(h, "GET", path, user, nil).Header().Get("Content-Disposition"), "attachment") {
		t.Fatal("download must remain an attachment")
	}
}

func TestSpeechIsolation(t *testing.T) {
	get := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		w.Header().Set("Content-Security-Policy", browserPolicy)
		website().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d", path, w.Code)
		}
		return w
	}
	worker := get("/speech/worker.js")
	policy := worker.Header().Get("Content-Security-Policy")
	if !strings.HasPrefix(policy, "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'self' https://raw.githubusercontent.com/dkaraush/tinyasr/") ||
		!strings.HasSuffix(policy, "/models/") {
		t.Fatal(policy)
	}
	for _, path := range []string{"/chat", "/drive", "/speech/client.js", "/speech/tinyasr.wasm"} {
		if got := get(path).Header().Get("Content-Security-Policy"); got != browserPolicy {
			t.Fatalf("%s changed the application policy: %s", path, got)
		}
	}
	wasm := get("/speech/tinyasr.wasm")
	if wasm.Header().Get("Content-Type") != "application/wasm" ||
		!strings.Contains(worker.Body.String(), fmt.Sprintf("%x", sha256.Sum256(wasm.Body.Bytes()))) {
		t.Fatal("embedded speech runtime does not match the worker")
	}
}
