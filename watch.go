package main

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The watch snapshot contains the playback clock, never player credentials
// or media bytes. Only an explicit stream can request parts from its host.
type callWatch struct {
	id, kind, source   string
	owner              *phone
	file               int64
	displayName        string
	position, duration float64
	playing            bool
	updated            time.Time
	revision           int64
	stream             *playbackStream
}

type watchInput struct {
	Op, Kind, ID, Filter string
	Source               *string
	Position, Duration   *float64
	Playing              *bool
	Revision, Before     int64
	Size                 int64
	MIME                 string
}

const watchLimit = 7 * 24 * 60 * 60
const watchMaxRevision = 1<<53 - 1

var watchSources = map[string]*regexp.Regexp{
	"local":   regexp.MustCompile("^$"),
	"timer":   regexp.MustCompile("^$"),
	"stream":  regexp.MustCompile("^$"),
	"youtube": regexp.MustCompile("^[A-Za-z0-9_-]{11}$"),
	"vimeo":   regexp.MustCompile("^[1-9][0-9]{0,18}$"),
	"rutube":  regexp.MustCompile("^[0-9a-fA-F]{32}$"),
	"vk":      regexp.MustCompile("^-?[1-9][0-9]{0,18}_[1-9][0-9]{0,18}$"),
	"drive":   regexp.MustCompile("^[1-9][0-9]{0,18}$"),
}

func invalidWatch() error {
	return invalid("Check the video source and playback time.")
}

func validWatchTime(seconds float64) bool {
	return seconds >= 0 && seconds <= watchLimit
}

func (in watchInput) times(duration float64) (float64, float64, error) {
	if in.Duration != nil {
		duration = *in.Duration
	}
	if in.Position == nil || !validWatchTime(duration) || !validWatchTime(*in.Position) || (duration > 0 && *in.Position > duration) {
		return 0, 0, invalidWatch()
	}
	return *in.Position, duration, nil
}

func (in watchInput) start(p *phone) (*callWatch, error) {
	pattern := watchSources[in.Kind]
	if in.Source == nil || pattern == nil || !pattern.MatchString(*in.Source) || in.ID != "" || in.Revision != 0 || in.Playing != nil {
		return nil, invalidWatch()
	}
	position, duration, err := in.times(0)
	if err != nil {
		return nil, err
	}
	w := &callWatch{id: secret(12), owner: p, kind: in.Kind, source: *in.Source, position: position, duration: duration}
	switch w.kind {
	case "timer":
		if duration != 0 {
			return nil, invalidWatch()
		}
	case "stream":
		if position != 0 || !validPlayback(in.Size, in.MIME) {
			return nil, invalidWatch()
		}
		w.stream = newPlayback(in.Size, in.MIME)
	case "rutube":
		w.source = strings.ToLower(w.source)
	case "drive":
		w.file, err = strconv.ParseInt(w.source, 10, 64)
		if err != nil {
			return nil, invalidWatch()
		}
	}
	return w, nil
}

// Go's monotonic clock advances between owner commands. No playback timer
// or periodic signaling is needed, including when a player reaches the end.
func (w *callWatch) at(now time.Time) (float64, bool) {
	if !w.playing {
		return w.position, false
	}
	position := w.position + max(0, now.Sub(w.updated).Seconds())
	if w.duration > 0 && position >= w.duration {
		return w.duration, false
	}
	if position >= watchLimit {
		return watchLimit, false
	}
	return position, true
}

// The new controller may still need to open the player or select a local
// copy. The roster change wakes the room with this same paused snapshot.
func (w *callWatch) transfer(owner *phone, now time.Time) {
	w.owner = owner
	if w.playing {
		w.position, _ = w.at(now)
		w.playing = false
		w.updated = now
		w.revision++
	}
}

func (v *conversation) watchView(p *phone, now time.Time) any {
	w := v.watch
	if w == nil || p.User <= 0 {
		return nil
	}
	position, playing := w.at(now)
	view := obj{
		"id": w.id, "kind": w.kind, "source": w.source, "owner": w.owner.Name, "own": w.owner == p,
		"position": position, "duration": w.duration, "playing": playing, "revision": w.revision,
	}
	if w.file > 0 {
		view["displayName"] = w.displayName
	}
	if w.stream != nil {
		view["size"], view["mime"] = w.stream.size, w.stream.mime
	}
	if w.kind == "timer" && playing && now.Before(w.updated) {
		view["countdown"] = w.updated.Sub(now).Seconds()
	}
	return view
}

func (v *conversation) addWatch(reply obj, p *phone) {
	if p.User > 0 {
		reply["watchEnabled"] = true
		reply["watchStream"] = true
		reply["watchTimer"] = true
		reply["watch"] = v.watchView(p, time.Now())
	}
}

// The caller wakes the room after changing the watch or the roster.
func (v *conversation) clearWatch() {
	if v.watch.stream != nil {
		v.watch.stream.close()
	}
	v.watch = nil
	v.watchCleared = v.version + 1
}

func (s *server) watchVideo(ctx context.Context, v *conversation, p *phone, version int64, raw json.RawMessage) (obj, error) {
	var in watchInput
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if len(raw) > 4096 || dec.Decode(&in) != nil {
		return nil, invalidWatch()
	}
	if in.Op != "files" && (in.Filter != "" || in.Before != 0) {
		return nil, invalidWatch()
	}
	if (in.Op != "start" || in.Kind != "stream") && (in.Size != 0 || in.MIME != "") {
		return nil, invalidWatch()
	}
	var files obj
	var next *callWatch
	var err error
	switch in.Op {
	case "files":
		if in.Source != nil || in.Kind != "" {
			return nil, invalidWatch()
		}
		files, err = s.callFiles(ctx, v.space, in.Filter, in.Before, callFileType{"video/mp4", "video/webm", maxUpload, nil})
	case "start":
		next, err = in.start(p)
		if err == nil && next.file > 0 {
			// Keep deletion and attaching the Drive ID ordered, without
			// holding the signaling lock while consulting SQLite.
			s.storageMu.RLock()
			defer s.storageMu.RUnlock()
			err = s.db.QueryRowContext(ctx, `SELECT name FROM files WHERE space=? AND id=?
              AND mime IN ('video/mp4','video/webm') AND size BETWEEN 1 AND ?`, v.space, next.file, maxUpload).Scan(&next.displayName)
		}
	case "next":
		if in.ID == "" || in.Kind != "" || in.Source != nil || in.Revision != 0 || in.Position != nil || in.Duration != nil || in.Playing != nil {
			return nil, invalidWatch()
		}
		return s.nextPlayback(ctx, v, p, in.ID)
	case "sync", "stop":
		if in.Source != nil || in.Kind != "" || in.ID == "" {
			return nil, invalidWatch()
		}
	default:
		return nil, invalid("Unknown call operation.")
	}
	if err != nil {
		return nil, err
	}
	if err = callAccess(s.db, v.space, v.room, p.User, p.session); err != nil {
		return nil, err
	}
	s.calls.mu.Lock()
	defer s.calls.mu.Unlock()
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = s.activeCallPeer(v, p); err != nil {
		return nil, err
	}
	if files != nil {
		return files, nil
	}
	now := time.Now()
	w := v.watch
	switch {
	case next != nil:
		if version < v.watchCleared {
			return nil, fail(409, "This viewing session has ended.")
		}
		if w == nil {
			next.updated = now
			if next.stream != nil {
				select {
				case <-s.shutdown:
					return nil, playbackEnded()
				default:
				}
				next.stream.pool = &s.calls.playback
			}
			v.watch = next
			v.notify()
		} else if w.owner != p || w.kind != next.kind || w.source != next.source ||
			(w.stream != nil && (w.stream.size != next.stream.size || w.stream.mime != next.stream.mime)) {
			return nil, fail(409, "A video is already being shared.")
		}
		// A retry by the same device preserves both the ID and current clock.
	case w == nil || w.id != in.ID:
		return nil, fail(409, "This viewing session has ended.")
	case w.owner != p:
		return nil, forbidden()
	case in.Op == "stop":
		v.clearWatch()
		v.notify()
	default:
		changed, err := w.sync(in, now)
		if err != nil {
			return nil, err
		}
		if changed {
			v.notify()
		}
	}
	return obj{"watch": v.watchView(p, now), "version": v.version}, nil
}

func (w *callWatch) sync(in watchInput, now time.Time) (bool, error) {
	if in.Playing == nil || in.Revision <= 0 || in.Revision > watchMaxRevision {
		return false, invalidWatch()
	}
	if in.Revision <= w.revision {
		return false, nil
	}
	position, duration, err := in.times(w.duration)
	if err != nil {
		return false, err
	}
	if w.kind == "timer" && duration != 0 {
		return false, invalidWatch()
	}
	playing := *in.Playing && position < watchLimit && (duration == 0 || position < duration)
	// Reserve a safe integer for the server's pause on device transfer.
	if playing && in.Revision == watchMaxRevision {
		return false, invalidWatch()
	}
	at, running := w.at(now)
	w.revision = in.Revision
	// A projected end has not woken viewers. Compare the last announced
	// state so the player's explicit end is broadcast exactly once.
	if w.playing == playing && w.duration == duration && (at == position || (running && math.Abs(at-position) < 0.04)) {
		return false, nil
	}
	w.position, w.duration, w.playing, w.updated = position, duration, playing, now
	// Everyone uses the same server deadline, including a late arrival.
	// An unrelated poll or a duplicate command cannot restart the count.
	if w.kind == "timer" && playing && !running {
		w.updated = now.Add(3 * time.Second)
	}
	return true, nil
}
