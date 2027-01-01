package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"net/http"
	"strings"
	"testing"
)

func withAudioHints(h http.Handler, duration, waveform string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("X-Corona-Audio-Duration-Ms", duration)
		r.Header.Set("X-Corona-Audio-Waveform", waveform)
		h.ServeHTTP(w, r)
	})
}

func TestAudioHints(t *testing.T) {
	const duration = "X-Corona-Audio-Duration-Ms"
	const waveform = "X-Corona-Audio-Waveform"
	peaks := bytes.Repeat([]byte{0xfb, 0xff}, 32)
	wave := base64.StdEncoding.EncodeToString(peaks)
	h := http.Header{waveform: {wave}}
	for _, value := range []string{"", "0", "-1", "+1", "3.5", "1e2", "2147483648", "23, 24"} {
		h.Set(duration, value)
		if ms, got := audioHints("audio/aac", h); ms != 0 || got != nil {
			t.Errorf("accepted duration %q", value)
		}
	}
	h[duration] = []string{"1", "1"}
	if ms, got := audioHints("audio/aac", h); ms != 0 || got != nil {
		t.Fatal("duplicate duration")
	}
	h.Set(duration, "2147483647")
	if ms, got := audioHints("audio/aac", h); ms != 2147483647 || !bytes.Equal(got, peaks) {
		t.Fatal(ms, got)
	}
	h.Set(duration, "1")
	for _, value := range []string{
		"", wave[:86], wave[:85] + "x==", strings.Repeat("!", 88), strings.Repeat("A", 4096),
		base64.URLEncoding.EncodeToString(peaks),
		base64.StdEncoding.EncodeToString(make([]byte, 63)),
		base64.StdEncoding.EncodeToString(make([]byte, 65)),
		base64.StdEncoding.EncodeToString(make([]byte, 66)),
	} {
		h.Set(waveform, value)
		if ms, got := audioHints("audio/aac", h); ms != 1 || got != nil {
			t.Errorf("invalid %d-byte header changed the preview: %d %v", len(value), ms, got)
		}
	}
	h[waveform] = []string{wave, wave}
	if ms, got := audioHints("audio/aac", h); ms != 1 || got != nil {
		t.Fatal("duplicate waveform")
	}
}

func TestAudioAttachmentHints(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	const upload = "/spaces/1/files?name=audio.mp3"
	song := []byte("\xff\xfb\x90\x64abcdefgh")
	wave := base64.StdEncoding.EncodeToString(make([]byte, 64))
	api(t, withAudioHints(h, "500", wave), "POST", upload, user, []byte("not audio"), 200)
	api(t, h, "POST", upload+"&durationMs=500&waveform="+wave+"&X-Corona-Audio-Duration-Ms=500", user, song, 200)
	api(t, withAudioHints(h, "0", wave), "POST", upload, user, song, 200)
	api(t, withAudioHints(h, "500", "bad"), "POST", upload, user, song, 200)
	api(t, withAudioHints(h, "700", wave), "POST", upload, user, song, 200)
	files := api(t, h, "GET", "/spaces/1", user, nil, 200)["files"].([]any)
	regular := files[0].(obj)
	if regular["voice"] != nil || regular["durationMs"] != 700.0 || regular["waveform"] != wave {
		t.Fatal(regular)
	}
	if _, ok := files[1].(obj)["waveform"]; ok || files[1].(obj)["durationMs"] != 500.0 {
		t.Fatal(files[1])
	}
	for _, f := range files[2:] {
		if f.(obj)["durationMs"] != nil || f.(obj)["waveform"] != nil {
			t.Fatal(f)
		}
	}
}

func TestVoiceReplyStaysInItsRoom(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	peer := addMember(t, h, user)
	const messages = "/spaces/1/rooms/1/messages"
	const reply = "/spaces/1/messages/1/files?name=voice.mp3&voice=1"
	audio := []byte("\xff\xfb\x90\x64abcdefgh")
	api(t, h, "POST", messages, user, obj{"text": "Which platform?"}, 200)
	api(t, h, "POST", "/spaces/1/rooms", user, obj{"name": "studio"}, 200)
	// Choosing a different channel or losing the target never falls back
	// to an unquoted message in the default channel.
	for _, path := range []string{
		reply,
		reply + "&room=2",
		strings.Replace(reply, "/1/files", "/0/files", 1) + "&room=1",
		strings.Replace(reply, "/1/files", "/999/files", 1) + "&room=1",
	} {
		api(t, h, "POST", path, peer, audio, 400)
	}
	files := func() []any {
		return api(t, h, "GET", "/spaces/1", user, nil, 200)["files"].([]any)
	}
	if len(files()) != 0 {
		t.Fatal("invalid reply left a file")
	}
	created := api(t, h, "POST", reply+"&room=1", peer, audio, 200)
	history := api(t, h, "GET", messages, user, nil, 200)["messages"].([]any)
	if len(history) != 2 || len(files()) != 1 || files()[0].(obj)["voice"] != true {
		t.Fatal(history, files())
	}
	note := history[1].(obj)
	if note["file"] != created["id"] || note["reply"] != history[0].(obj)["id"] || note["replyText"] != "Which platform?" {
		t.Fatal(note)
	}
	api(t, h, "DELETE", "/spaces/1/messages/1", user, nil, 200)
	api(t, h, "POST", reply+"&room=1", peer, audio, 400)
	history = api(t, h, "GET", messages, user, nil, 200)["messages"].([]any)
	if len(history) != 1 || history[0].(obj)["reply"] != nil || len(files()) != 1 {
		t.Fatal(history, files())
	}
}

func TestPCMWaveUpload(t *testing.T) {
	_, h := fixture(t)
	user := setup(t, h)
	const upload = "/spaces/1/files?name=recording.wav"
	// One second of stereo PCM, with the largest peak in the right channel.
	wav := make([]byte, 44+32000)
	le := binary.LittleEndian
	copy(wav, "RIFF")
	le.PutUint32(wav[4:], uint32(len(wav)-8))
	copy(wav[8:], "WAVEfmt ")
	le.PutUint32(wav[16:], 16)
	le.PutUint16(wav[20:], 1)
	le.PutUint16(wav[22:], 2)
	le.PutUint32(wav[24:], 8000)
	le.PutUint32(wav[28:], 32000)
	le.PutUint16(wav[32:], 4)
	le.PutUint16(wav[34:], 16)
	copy(wav[36:], "data")
	le.PutUint32(wav[40:], 32000)
	le.PutUint16(wav[46:], 0x8000)
	le.PutUint16(wav[44+16000:], 0x4000)
	le.PutUint16(wav[len(wav)-2:], 0x2000)
	expected := make([]byte, 64)
	expected[0], expected[32], expected[63] = 255, 128, 64
	wave := pcmHeader(wav)
	if wave == nil {
		t.Fatal("standard PCM16 WAV was not recognized")
	}
	for i := range wav {
		if _, err := wave.Write(wav[i : i+1]); err != nil {
			t.Fatal(err)
		}
	}
	if peaks := wave.waveform(); wave.durationMs != 1000 || !bytes.Equal(peaks, expected) {
		t.Fatal(wave.durationMs, peaks)
	}
	api(t, h, "POST", upload, user, wav, 200)
	api(t, h, "POST", upload, user, wav[:len(wav)-1], 200)
	api(t, h, "POST", upload, user, append(wav, 0), 200)
	files := api(t, h, "GET", "/spaces/1", user, nil, 200)["files"].([]any)
	if files[0].(obj)["durationMs"] != nil || files[1].(obj)["durationMs"] != nil ||
		files[2].(obj)["durationMs"] != 1000.0 || files[2].(obj)["waveform"] != base64.StdEncoding.EncodeToString(expected) {
		t.Fatal(files)
	}
	if got := call(h, "GET", "/spaces/1/files/1", user, nil); !bytes.Equal(got.Body.Bytes(), wav) {
		t.Fatal("WAV bytes changed")
	}
	for n := 0; n < 44; n++ {
		if pcmHeader(wav[:n]) != nil {
			t.Errorf("accepted a %d-byte header", n)
		}
	}
	for _, i := range []int{0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 36, 40} {
		wav[i] ^= 1
		if pcmHeader(wav) != nil {
			t.Errorf("accepted malformed header at offset %d", i)
		}
		wav[i] ^= 1
	}
	// A browser recording can contain silence and must retain that information.
	clear(wav[44:])
	le.PutUint16(wav[22:], 1)
	le.PutUint32(wav[24:], 16000)
	le.PutUint16(wav[32:], 2)
	api(t, h, "POST", upload+"&voice=1", user, wav, 200)
	voice := api(t, h, "GET", "/spaces/1", user, nil, 200)["files"].([]any)[0].(obj)
	if voice["durationMs"] != 1000.0 || voice["waveform"] != base64.StdEncoding.EncodeToString(make([]byte, 64)) {
		t.Fatal(voice)
	}
}
