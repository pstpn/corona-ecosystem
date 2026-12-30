'use strict';

// Prefer hardware-friendly presentation codecs. Keep the original capability
// objects, including all repair and fallback formats, in the negotiation.
function coronaPresentationCodecs(codecs) {
  const rank = (c) => {
    const name = c.mimeType.toLowerCase();
    if (name === 'video/h264') return /packetization-mode=1(?:;|$)/i.test(c.sdpFmtpLine || '') ? 0 : 1;
    if (name === 'video/vp9' && !/profile-id=[1-9]/i.test(c.sdpFmtpLine || '')) return 2;
    return 3;
  };
  return codecs.slice().sort((a, b) => rank(a) - rank(b));
}

function preferVideoCodecs(transceiver, role) {
  if (typeof transceiver.setCodecPreferences !== 'function') return;
  // A fresh Firefox profile can advertise H.264 and decode it but fail to
  // encode a single frame. Even encodingInfo() may report support. Apply
  // VP8 explicitly on both slots, including when answering an H.264 offer.
  const firefox = /\bFirefox\/\d/.test(window.navigator?.userAgent || '');
  if (role !== 'display' && !firefox) return;
  try {
    const codecs = window.RTCRtpReceiver?.getCapabilities?.('video')?.codecs;
    if (!codecs?.length) return;
    if (firefox) {
      const vp8 = (codec) => codec.mimeType.toLowerCase() === 'video/vp8';
      if (codecs.some(vp8)) {
        transceiver.setCodecPreferences([...codecs.filter(vp8), ...codecs.filter((c) => !vp8(c))]);
      }
      return;
    }
    const preferred = coronaPresentationCodecs(codecs);
    if (preferred.some((codec, i) => codec !== codecs[i])) transceiver.setCodecPreferences(preferred);
  } catch {
    // Some mobile WebViews advertise the API without accepting a change.
    // The browser's normal offer/answer still works.
  }
}

// getParameters returns a new transaction. Reusing the previous transaction
// on a retry is invalid, even when only a single field was rejected.
async function setVideoLimits(sender, plan) {
  const track = sender.track;
  if (!track || !sender.setParameters || !sender.getParameters) return null;
  const { height, fps, bitrate, preference } = plan;
  const scale = videoScale(track, height);
  for (const mode of ['full', 'encoding', 'bitrate']) {
    if (sender.track !== track || track.readyState === 'ended') return null;
    try {
      const current = sender.getParameters();
      if (!current.encodings?.length) return null;
      for (const row of current.encodings) {
        row.maxBitrate = bitrate;
        // A camera or display can return to normal on this same sender.
        // Browsers without the priority field still get the numeric caps.
        if (mode === 'full' && (plan.priority || row.priority)) row.priority = plan.priority || 'low';
        if (mode !== 'bitrate') {
          row.maxFramerate = fps;
          row.scaleResolutionDownBy = scale;
        }
      }
      if (mode === 'full') current.degradationPreference = preference;
      await sender.setParameters(current);
      if (sender.track !== track) return null;
      const actual = sender.getParameters();
      const complete =
        actual.encodings?.length &&
        actual.encodings.every(
          (e) =>
            e.maxBitrate === bitrate &&
            e.maxFramerate === fps &&
            Math.abs(e.scaleResolutionDownBy - scale) < 0.001
        );
      return { track, widthScale: scale, complete: !!complete, mode };
    } catch (error) {
      if (error.name === 'InvalidStateError') return null;
    }
  }
  return null;
}

function videoProfileKey(track, plan) {
  return [
    track.id,
    plan.bitrate,
    plan.fps,
    videoScale(track, plan.height),
    plan.preference,
    plan.priority || 'low',
  ].join('/');
}
function videoProfileDue(profile, track, plan, now) {
  if (track.readyState === 'ended') return false;
  return (
    !profile ||
    profile.signature !== videoProfileKey(track, plan) ||
    (!profile.complete && now >= profile.retryAfter)
  );
}
function videoScale(track, height) {
  const { width, height: rows } = track.getSettings?.() || {};
  const short = Math.min(width, rows);
  const long = Math.max(width, rows);
  const target = 2 * Math.floor(Math.min(short, height) / 2);
  if (!(target >= 2 && Number.isFinite(long))) return 1;
  const scale = short / target;
  const other = long / scale;
  if (Math.round(other) % 2 === 0) return scale;

  // An odd output dimension can force a software encoder. WebRTC rounds
  // both axes after applying one scale. Find the overlap of the two
  // rounding intervals, so 1280 × 720 can produce 854 × 480, for example.
  const even = 2 * Math.min(Math.floor(long / 2), Math.round(other / 2));
  const low = Math.max((target - 0.5) / short, (even - 0.5) / long);
  const high = Math.min(1, (target + 0.5) / short, (even + 0.5) / long);
  return high > low ? 2 / (low + high) : scale;
}

// Compare the same encoder over adjacent samples only. A silent or static
// track can have no new frames. That alone says nothing about encoder cost.
function encoderPressure(previous, sample) {
  const state = { sample, hot: 0, cool: 0, limited: false };
  if (!sample || !previous?.sample || sample.source !== previous.sample.source) return state;
  const before = previous.sample;
  const elapsed = sample.time - before.time;
  const frames = sample.frames - before.frames;
  const busy = (sample.work - before.work) * 1000;
  if (!(elapsed > 0 && elapsed <= 5000 && frames >= 0 && busy >= 0)) return state;
  state.limited = previous.limited;
  if (!frames) return state;
  if (sample.cpu || busy > elapsed * 0.85) {
    state.hot = previous.hot + 1;
    if (state.hot >= 2) state.limited = true;
  } else if (busy < elapsed * 0.58) {
    state.cool = previous.cool + 1;
    if (state.cool >= 5) state.limited = false;
  }
  return state;
}

function updateEncoderPressure(peer, metrics) {
  let changed = false;
  for (const role of ['video', 'display']) {
    const prior = peer.pressure[role];
    const current = encoderPressure(prior, metrics.outgoing[role]);
    peer.pressure[role] = current;
    if (!!prior?.limited !== current.limited) changed = true;
  }
  return changed;
}

function adaptToEncoders(plan, pressure, sharing) {
  if (plan.video !== plan.display && (pressure.video?.limited || (sharing && pressure.display?.limited))) {
    // A thumbnail can give up pixels before a slide gives up its text.
    plan.video.height = Math.min(plan.video.height, sharing ? 180 : 360);
    plan.video.fps = Math.min(plan.video.fps, sharing ? 10 : 16);
  }
  if (
    (pressure.display?.limited || (plan.display === plan.video && pressure.video?.limited)) &&
    plan.display
  ) {
    plan.display.fps = Math.min(plan.display.fps, 16);
  }
}

function coronaLoss(stats) {
  const measurements = [stats.loss, stats.audioLoss].filter(Number.isFinite);
  return measurements.length ? Math.max(...measurements) : undefined;
}

// Prefer dropping camera detail before reducing the screen. CPU pressure
// and congestion are tracked independently for each outgoing stream.
function coronaQualityStep(state, metrics, budget, currentBudget = budget) {
  const { rtt, available, limited, cpu } = metrics;
  const loss = Math.max(0, metrics.loss || 0, metrics.audioLoss || 0);
  const known = Number.isFinite(available) && available >= 0;
  const stalled = known && available < currentBudget * 0.56;
  const congested = known && available < currentBudget * 0.82 && limited;
  const critical = loss > 0.18 || rtt > 1.1 || (known && available < budget * 0.32);
  const network = loss > 0.075 || rtt > 0.5 || stalled || congested;
  const poor = critical || network || cpu;
  const observed =
    Number.isFinite(metrics.loss) ||
    Number.isFinite(metrics.audioLoss) ||
    Number.isFinite(rtt) ||
    known ||
    cpu;
  if (!observed) return false;
  // A capped sender may never probe up to the full budget. Use headroom
  // above the current layer and require three clean samples before stepping up.
  const goal = Math.min(budget * 0.9, currentBudget * (state.tier === 2 ? 1.6 : 1.16));
  const recovered = !poor && (loss ?? 0) < 0.025 && (rtt ?? 0) < 0.32 && (!known || available >= goal);
  state.bad = poor ? (state.bad || 0) + 1 : 0;
  state.good = recovered ? (state.good || 0) + 1 : 0;
  const current = state.tier || 0;
  let next = current;
  if (critical) next = 2;
  else if (state.bad >= 2) next = Math.min(2, current + 1);
  else if (state.good >= 3) next = Math.max(0, current - 1);
  const previous = state.networkTier || 0;
  state.networkTier = critical || (network && state.bad >= 2) ? next : Math.min(previous, next);
  if (next === current) return previous !== state.networkTier;
  state.tier = next;
  state.bad = state.good = 0;
  return true;
}
// Scale the grid per connection. Enlarging one screen leaves the source
// capture and the copies going to other viewers untouched.
function coronaGridScreenHeight(height, links, networkTier) {
  if (networkTier === 2) return Math.min(height, 360);
  if (networkTier === 1 || links >= 3) return Math.min(height, 540);
  return height;
}

function adaptPresentationLink(plan, links, networkTier, { grid, cameraExpanded, saver, encoderLimited }) {
  const { video, display } = plan;
  if (grid) {
    display.height = coronaGridScreenHeight(display.height, links, networkTier);
    // When a large room shows two or more presentations, a busy
    // encoder can spend more time on old frames than on the latest one.
    // Scale only this recipient's thumbnail. An expanded view and the
    // original capture keep their detail, even during recovery.
    if (encoderLimited && links >= 4) display.height = Math.min(display.height, 450);
  }
  if (!networkTier || cameraExpanded) return;
  if (networkTier === 1) {
    // Restore a congested path one step at a time.
    if (!grid) display.height = Math.min(display.height, links >= 4 ? 540 : 720);
    return;
  }
  if (links < 4) {
    if (!grid) display.height = Math.min(display.height, links === 3 ? 450 : 540);
    return;
  }

  // With four or five recipients, reserve room for speech and packet
  // repairs. A focused document can spend the thumbnail's spare budget,
  // but must not force full resolution while its path is still congested.
  if (video !== display) {
    video.bitrate = Math.min(video.bitrate, Math.floor(130000 / links));
    video.height = Math.min(video.height, 120);
    video.fps = Math.min(video.fps, 8);
    video.priority = 'very-low';
    const available = plan.total - video.bitrate;
    display.bitrate = grid ? Math.min(available, Math.floor(510000 / links)) : available;
    plan.total = video.bitrate + display.bitrate;
  }
  display.height = Math.min(display.height, grid ? 240 : links === 4 ? 360 : 270);
  if (!saver) display.fps = 12;
  display.preference = grid ? 'maintain-framerate' : 'maintain-resolution';
  display.priority = 'medium';
}

// The ordinary budget is enough for speech and small camera views.
// A moving page can need more room for its occasional full frames. Give
// that room only to a screen that is actually using its budget, after
// multiple clean samples on the same connection.
function presentationCeiling(plan, links) {
  if (!plan.display || links < 3) return 0;
  const camera = plan.video === plan.display ? 0 : plan.video.bitrate;
  const screen = plan.display.height > 540 ? 840000 : 600000;
  return Math.min(screen, Math.floor(4000000 / links) - camera);
}

function presentationHeadroom(previous, metrics, plan, links) {
  const sample = metrics.outgoing.display;
  const ceiling = presentationCeiling(plan, links);
  if (!sample || !ceiling || ceiling < plan.display.bitrate * 1.1) return null;
  if (sample.source == null || ![sample.time, sample.frames, sample.bytes].every(Number.isFinite))
    return null;
  const total = plan.total + ceiling - plan.display.bitrate;
  // Enlarging this view or enabling a camera can cost more on the same
  // link. A smaller previous grant is not evidence for the new target.
  const samePlan =
    previous?.links === links && previous.total === total && previous.base === plan.display.bitrate;
  const keep = samePlan && previous.active;
  const loss = coronaLoss(metrics);
  if (
    !Number.isFinite(metrics.available) ||
    metrics.available < total * (keep ? 1.04 : 1.15) ||
    !Number.isFinite(metrics.rtt) ||
    metrics.rtt < 0 ||
    metrics.rtt > (keep ? 0.28 : 0.16) ||
    !Number.isFinite(loss) ||
    loss > (keep ? 0.025 : 0.01) ||
    metrics.cpu ||
    sample.cpu ||
    metrics.outgoing.video?.cpu
  )
    return null;

  const state = { sample, links, total, base: plan.display.bitrate, active: false, busy: 0, idle: 0 };
  const prior = previous?.sample;
  if (!prior || !samePlan || sample.source !== prior.source) return state;
  const elapsed = sample.time - prior.time;
  const sent = sample.bytes - prior.bytes;
  const frames = sample.frames - prior.frames;
  if (elapsed < 0 || elapsed > 3500 || sent < 0 || frames < 0) return state;
  if (elapsed < 500) return previous;
  if (frames > 0 && (sent * 8000) / elapsed >= plan.display.bitrate * 0.8) {
    state.busy = Math.min(3, previous.busy + 1);
    state.active = keep || state.busy === 3;
  } else if (keep) {
    state.idle = previous.idle + elapsed;
    state.active = state.idle < 5000;
  }
  return state;
}

function updatePresentationHeadroom(peer, metrics, plan, links, enabled) {
  const active = !!peer.headroom?.active;
  const steady = enabled && !peer.tier && !peer.pressure.video?.limited && !peer.pressure.display?.limited;
  peer.headroom = steady ? presentationHeadroom(peer.headroom, metrics, plan, links) : null;
  return active !== !!peer.headroom?.active;
}

function applyPresentationHeadroom(plan, state, links) {
  if (!state?.active || state.links !== links) return;
  const ceiling = presentationCeiling(plan, links);
  if (
    !ceiling ||
    state.base !== plan.display.bitrate ||
    state.total !== plan.total + ceiling - plan.display.bitrate
  )
    return;
  plan.total = state.total;
  plan.display.bitrate = ceiling;
}

// Share the measurement between the details panel, audio meter and
// quality controller. Retain the derived values, never the raw report.
function readConnectionMetrics(peer, slot, onRoute, now = performance.now()) {
  if (peer.reading && now - peer.readAt < 450) return peer.reading;
  peer.readAt = now;
  const reading = peer.pc.getStats().then((report) => {
    if (peer.closed) return {};
    // A route change can finish a new read before the old one.
    if (reading !== peer.reading) return peer.reading || {};
    const roles = new Map();
    for (const t of peer.pc.getTransceivers()) {
      const kind = slot(peer, t);
      if (kind !== 'video' && kind !== 'display') continue;
      if (t.mid != null) roles.set(t.mid, kind);
      if (t.receiver?.track?.id) roles.set(t.receiver.track.id, kind);
    }
    const stats = coronaMetrics(report, roles);
    if (peer.route !== stats.route) {
      peer.route = stats.route;
      onRoute();
    }
    return stats;
  });
  peer.reading = reading;
  return reading;
}

function coronaMetrics(report, roles = new Map()) {
  const stats = {
    limited: false,
    cpu: false,
    frames: 0,
    incoming: {},
    outgoing: {},
    route: '',
    sent: coronaAudioSample(report, 'send'),
    received: coronaAudioSample(report, 'receive'),
  };
  for (const r of report.values()) {
    if (r.type === 'media-source' && r.kind === 'audio' && Number.isFinite(r.audioLevel))
      stats.inputLevel = r.audioLevel;
    if (
      r.type === 'inbound-rtp' &&
      !r.isRemote &&
      (r.kind || r.mediaType) === 'audio' &&
      Number.isFinite(r.audioLevel)
    )
      stats.outputLevel = Math.max(stats.outputLevel || 0, r.audioLevel);
    if (r.type === 'inbound-rtp' && Number.isFinite(r.jitter))
      stats.jitter = Math.max(stats.jitter || 0, r.jitter);
    if (
      r.type === 'inbound-rtp' &&
      (r.kind || r.mediaType) === 'video' &&
      Number.isFinite(r.framesPerSecond)
    ) {
      const role = roles.get(r.mid) || roles.get(r.trackIdentifier);
      if (role) stats.incoming[role] = { fps: r.framesPerSecond, height: r.frameHeight };
      else stats.fps = Math.max(stats.fps || 0, r.framesPerSecond);
    }
    if (r.type === 'transport' && r.selectedCandidatePairId) {
      const pair = report.get(r.selectedCandidatePairId);
      if (!pair) continue;
      const types = [pair.localCandidateId, pair.remoteCandidateId].map(
        (id) => report.get(id)?.candidateType
      );
      // Browsers may redact either candidate. Never promise a direct route
      // unless both ends of the selected pair are known.
      if (types.includes('relay')) stats.route = 'TURN';
      else if (types.every((type) => ['host', 'srflx', 'prflx'].includes(type)) && !stats.route)
        stats.route = 'direct';
      if (Number.isFinite(pair.currentRoundTripTime))
        stats.rtt = Math.max(stats.rtt || 0, pair.currentRoundTripTime);
      if (Number.isFinite(pair.availableOutgoingBitrate))
        stats.available = Math.min(stats.available ?? Infinity, pair.availableOutgoingBitrate);
    }
    if (r.type === 'remote-inbound-rtp' && (r.kind || r.mediaType) === 'audio') {
      if (Number.isFinite(r.fractionLost)) stats.audioLoss = Math.max(stats.audioLoss || 0, r.fractionLost);
      if (Number.isFinite(r.roundTripTime)) stats.rtt = Math.max(stats.rtt || 0, r.roundTripTime);
    }
    if (r.type === 'remote-inbound-rtp' && (r.kind || r.mediaType) === 'video') {
      if (Number.isFinite(r.fractionLost)) stats.loss = Math.max(stats.loss || 0, r.fractionLost);
      if (Number.isFinite(r.roundTripTime)) stats.rtt = Math.max(stats.rtt || 0, r.roundTripTime);
    }
    if (r.type === 'outbound-rtp' && (r.kind || r.mediaType) === 'video' && r.bytesSent > 0) {
      if (r.qualityLimitationReason === 'bandwidth') stats.limited = true;
      const role = roles.get(r.mid);
      const cpu = r.qualityLimitationReason === 'cpu';
      if (
        role &&
        Number.isFinite(r.totalEncodeTime) &&
        Number.isFinite(r.framesEncoded) &&
        Number.isFinite(r.timestamp)
      ) {
        stats.outgoing[role] = {
          source: r.ssrc ?? r.id,
          frames: r.framesEncoded,
          work: r.totalEncodeTime,
          bytes: r.bytesSent,
          time: r.timestamp,
          cpu,
        };
      } else if (cpu) stats.cpu = true;
      stats.frames += r.framesEncoded || 0;
      if (r.frameHeight) stats.height = Math.max(stats.height || 0, r.frameHeight);
    }
  }
  return stats;
}

function coronaVideoCap(links, saving, sharing, saver) {
  if (sharing) return saving ? 530000 : 1500000;
  if (saving) return saver ? 300000 : 235000;
  if (links > 2) return 540000;
  return links === 2 ? 900000 : 1350000;
}

// Keep the total outbound video budget bounded as participants join.
// A text-heavy display keeps its resolution while the camera becomes a thumbnail.
function coronaVideoPlan(links, tier, sharing, dual, saver) {
  const saving = tier === 2;
  const standard = links > 2 ? 360 : links === 2 ? 540 : 720;
  const cap = coronaVideoCap(links, saving, sharing, saver);
  const perPeerBudget = (saving ? 950000 : 2300000) / Math.max(1, links);
  const total = Math.floor(Math.min(perPeerBudget, cap) * (tier === 1 ? 0.66 : 1));
  const camera = {
    height: [standard, Math.min(standard, 450), 270][tier],
    fps: [links > 2 ? 18 : 24, links > 2 ? 15 : 19, 14][tier],
    bitrate: total,
    preference: tier > 0 ? 'maintain-framerate' : 'maintain-resolution',
  };
  if (!sharing) return { total, video: camera };
  const display = {
    height: links >= 3 ? 720 : [1080, 900, 720][tier],
    // Leave room for capture jitter. A per-sender ceiling equal to the
    // requested capture cadence can discard frames arriving just early.
    fps: [30, 18, 10][tier],
    bitrate: total,
    preference: 'maintain-resolution',
  };
  if (!dual) return { total, video: display, display };
  camera.bitrate = Math.floor(total * 0.25);
  camera.height = camera.bitrate >= 260000 ? 360 : camera.bitrate >= 140000 ? 270 : 180;
  camera.fps = saving ? 10 : links > 2 ? 12 : 16;
  camera.preference = 'maintain-framerate';
  display.bitrate -= camera.bitrate;
  return { total, video: camera, display };
}

// A hidden tile needs only a warm track. Preserve the same transceiver,
// microphone and camera capture for viewers still looking at the stage.
function coveredVideo(target) {
  if (!target) return target;
  return {
    ...target,
    height: Math.min(target.height, 144),
    fps: Math.min(target.fps, 4),
    bitrate: Math.min(target.bitrate, 64000),
    priority: 'low',
  };
}

// One in-flight request per source. A quick expand/restore sequence
// delivers its final choice even if the first response is late.
function coronaDetailWriter(send) {
  let requested = 'grid',
    sent = 'grid',
    busy = false,
    canRetry = false;
  async function flush() {
    if (busy) return;
    busy = true;
    try {
      while (requested !== sent) {
        const value = requested;
        const ok = await send(value);
        if (ok === false) {
          sent = null;
          if (value === requested) break;
        } else sent = value;
      }
    } finally {
      busy = false;
    }
  }
  function choose(next) {
    requested = next;
    canRetry = true;
    return flush();
  }
  // A successful poll can repair a lost final choice once. A newer
  // selection supersedes it, including while a retry is in flight.
  choose.recover = () => {
    if (busy || !canRetry || requested === sent) return;
    canRetry = false;
    return flush();
  };
  return choose;
}

// In a meeting with two presentations the camera seats occupy a narrow
// strip. Keep the normal frame rate and original plan in a focused view.
function coronaTileHeight(links, screens, enlarged) {
  if (links < 2 || screens < 2 || enlarged) return 0;
  return links >= 4 ? 180 : 270;
}
function coronaCameraTarget(video, height) {
  if (!height || height >= video.height) return video;
  return { ...video, height };
}

// Capture the largest picture any link needs. With five recipients and a
// presentation, scaling the same full camera image five times wastes CPU.
function coronaCapturePlan(links, saving, presenting) {
  const { video } = coronaVideoPlan(links, saving ? 2 : 0, presenting, true, saving);
  return {
    width: { ideal: Math.round((video.height * 16) / 9) },
    height: { ideal: video.height },
    frameRate: { ideal: video.fps, max: presenting || saving ? video.fps + 2 : 30 },
  };
}
