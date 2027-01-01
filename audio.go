package main

import (
	"encoding/base64"
	"encoding/binary"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

const (
	audioDurationHeader = "X-Corona-Audio-Duration-Ms"
	audioWaveformHeader = "X-Corona-Audio-Waveform"
	waveformBins        = 64
)

// Sender measurements are optional display hints. Ignore malformed values
// without changing the upload, MIME detection or access checks.
func audioHints(mimeType string, headers http.Header) (int64, []byte) {
	durations := headers.Values(audioDurationHeader)
	if !strings.HasPrefix(mimeType, "audio/") || len(durations) != 1 || len(durations[0]) > 10 {
		return 0, nil
	}
	ms, err := strconv.ParseUint(durations[0], 10, 31)
	if err != nil || ms == 0 {
		return 0, nil
	}
	waves := headers.Values(audioWaveformHeader)
	if len(waves) != 1 || len(waves[0]) != base64.StdEncoding.EncodedLen(waveformBins) {
		return int64(ms), nil
	}
	peaks, err := base64.StdEncoding.Strict().DecodeString(waves[0])
	if err != nil || len(peaks) != waveformBins {
		return int64(ms), nil
	}
	return int64(ms), peaks
}

// Older recorders send a plain 44-byte WAV header followed by PCM16.
// Measure only that layout during the existing copy, without buffering audio.
type pcmWave struct {
	size, durationMs int64
	offset           int64
	low              byte
	bin              int
	ends             [waveformBins]int64
	peaks            [waveformBins]int
}

func pcmHeader(h []byte) *pcmWave {
	le := binary.LittleEndian
	if len(h) < 44 || string(h[:4]) != "RIFF" || string(h[8:16]) != "WAVEfmt " ||
		le.Uint32(h[16:]) != 16 || le.Uint16(h[20:]) != 1 || le.Uint16(h[34:]) != 16 || string(h[36:40]) != "data" {
		return nil
	}
	channels := int64(le.Uint16(h[22:]))
	rate := int64(le.Uint32(h[24:]))
	frameBytes := channels * 2
	data := int64(le.Uint32(h[40:]))
	if channels < 1 || channels > 2 || rate < 8000 || rate > 384000 ||
		int64(le.Uint16(h[32:])) != frameBytes || int64(le.Uint32(h[28:])) != rate*frameBytes ||
		data == 0 || data%frameBytes != 0 || data+44 > maxUpload || int64(le.Uint32(h[4:])) != data+36 {
		return nil
	}
	frames := data / frameBytes
	w := &pcmWave{size: data + 44, durationMs: max(1, (frames*1000+rate/2)/rate)}
	// Compute boundaries once. All channels of a frame share a bin.
	for i := range w.ends {
		end := (int64(i+1)*frames + waveformBins - 1) / waveformBins
		w.ends[i] = 44 + end*frameBytes
	}
	return w
}

func (w *pcmWave) Write(p []byte) (int, error) {
	for _, b := range p {
		pos := w.offset
		w.offset++
		if pos >= w.size {
			break
		}
		if pos < 44 {
			continue
		}
		// Network chunks can split a sample between its two bytes.
		if pos%2 == 0 {
			w.low = b
			continue
		}
		sample := int(int16(uint16(w.low) | uint16(b)<<8))
		for pos >= w.ends[w.bin] {
			w.bin++
		}
		w.peaks[w.bin] = max(w.peaks[w.bin], sample, -sample)
	}
	return len(p), nil
}

func (w *pcmWave) waveform() []byte {
	peak := max(1, slices.Max(w.peaks[:]))
	encoded := make([]byte, waveformBins)
	for i, value := range w.peaks {
		encoded[i] = byte((255*value + peak/2) / peak)
	}
	return encoded
}
