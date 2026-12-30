// Opt-in stress case for tests/calls.cjs. Measure every remote camera,
// both independent presentations and playout of every active microphone.
// The browser fixture already replaces the camera, microphone and desktop.
const assert = require('node:assert/strict');

function observe() {
  const started = performance.now();
  let tick,
    lastTick = started,
    longestTick = 0;
  function paint(now) {
    longestTick = Math.max(longestTick, now - lastTick);
    lastTick = now;
    tick = requestAnimationFrame(paint);
  }
  tick = requestAnimationFrame(paint);
  const peer = document.querySelector('.rtc-faces [data-local="true"]')?.dataset.peer;
  const sources = [...document.querySelectorAll('.rtc-visible[data-local="false"] video')].map((video) => {
    const track = video.srcObject.getVideoTracks()[0];
    const role = video.closest('.rtc-screens') ? 'screen' : 'camera';
    const source = video.closest('[data-peer]')?.dataset.peer;
    const item = { role, source, video, track, callbacks: 0, gap: 0, step: 0 };
    if (video.requestVideoFrameCallback) {
      const onFrame = (now, frame) => {
        item.firstMs ??= Math.round(now - started);
        item.callbacks++;
        // A late callback can cover several frames already sent to the compositor.
        const gap = frame.presentationTime - (item.lastTime ?? frame.presentationTime);
        if (gap > item.gap) {
          item.gap = gap;
          item.step = frame.presentedFrames - item.presented;
        }
        item.lastTime = frame.presentationTime;
        item.presented = frame.presentedFrames;
        item.handle = video.requestVideoFrameCallback(onFrame);
      };
      item.handle = video.requestVideoFrameCallback(onFrame);
    }
    return item;
  });
  const players = [...document.querySelectorAll('.rtc audio')].filter(
    (el) => el.srcObject?.getAudioTracks().length
  );
  window.meetingStats = async () => {
    const inbound = new Map(),
      outbound = {},
      audioBytes = [];
    const connections = window.rtcPeers.filter((pc) => pc.connectionState === 'connected');
    for (const pc of connections) {
      let audio = 0;
      for (const row of (await pc.getStats()).values()) {
        const video = (row.kind || row.mediaType) === 'video';
        if (row.type === 'inbound-rtp' && video) inbound.set(row.trackIdentifier, row);
        if (row.type === 'inbound-rtp' && row.kind === 'audio') audio = row.bytesReceived;
        if (row.type === 'outbound-rtp' && video)
          outbound[row.ssrc] = { encoded: row.framesEncoded, sent: row.framesSent };
      }
      audioBytes.push(audio);
    }
    const now = performance.now();
    const videos = sources.map((item) => {
      const { role, source, video, track } = item;
      const r = inbound.get(track.id) ?? {};
      if (
        !video.isConnected ||
        video.srcObject?.getVideoTracks()[0] !== track ||
        track.readyState !== 'live' ||
        video.paused
      )
        throw Error('Receiver ' + peer + ' lost ' + role + ' from ' + source);
      const rect = video.getBoundingClientRect();
      const sample = {
        role,
        source,
        ssrc: r.ssrc,
        decoded: r.framesDecoded,
        received: r.framesReceived,
        dropped: r.framesDropped,
        presented: item.presented ?? null,
        callbacks: item.callbacks,
        supported: !!video.requestVideoFrameCallback,
        firstMs: item.firstMs ?? null,
        ageMs: item.lastTime == null ? null : Math.round(now - item.lastTime),
        gapMs: Math.round(item.gap),
        step: item.step,
        tile: [Math.round(rect.width), Math.round(rect.height)],
        freeze: r.totalFreezesDuration ?? null,
        freezes: r.freezeCount,
        t: r.timestamp,
        bytes: r.bytesReceived,
        width: r.frameWidth,
        height: r.frameHeight,
      };
      item.gap = item.step = 0;
      return sample;
    });
    const clocks = players.map((p) => (p.paused || p.muted ? null : p.currentTime));
    const uiGapMs = Math.round(Math.max(longestTick, now - lastTick));
    longestTick = 0;
    const share = window.readShareSource?.();
    return {
      peer,
      videos,
      clocks,
      audioBytes,
      outbound,
      uiGapMs,
      share,
      at: now,
      hidden: document.hidden,
      links: connections.length,
    };
  };
  window.stopMeetingStats = () => {
    cancelAnimationFrame(tick);
    for (const { video, handle } of sources) if (handle !== undefined) video.cancelVideoFrameCallback(handle);
    delete window.meetingStats;
    delete window.stopMeetingStats;
  };
}

async function start(page, n) {
  await page.waitForFunction(
    (count) => {
      const media = document.querySelectorAll('.rtc-visible video');
      const sound = [...document.querySelectorAll('.rtc audio')].filter(
        (el) => el.srcObject?.getAudioTracks().length
      );
      return (
        media.length === count + 2 &&
        [...media].every((el) => el.videoWidth > 0 && !el.paused) &&
        sound.length === count - 1 &&
        sound.every((el) => !el.paused && el.currentTime > 0)
      );
    },
    n,
    { timeout: 30000 }
  );
  await page.evaluate(observe);
}

const delta = (a, b) => (Number.isFinite(a) && Number.isFinite(b) ? b - a : null);
const streamKey = (i, j) => i + '/' + j;

function check(rows, previous, participants, interval, diagnostics) {
  const single = rows.length === 1;
  for (const [index, row] of rows.entries()) {
    assert.equal(row.links, participants - 1);
    const audio = single ? row.audioBytes : row.clocks;
    assert.equal(audio.length, participants - 1);
    assert.equal(row.videos.filter((t) => t.role === 'camera').length, single ? 2 : participants - 1);
    assert.equal(row.videos.filter((t) => t.role === 'screen').length, !single && index < 2 ? 1 : 2);
    const old = previous?.[index];
    for (const [j, value] of audio.entries()) {
      const prior = single ? old?.audioBytes[j] : old?.clocks[j];
      assert(
        Number.isFinite(value) && (!old || value > prior),
        single ? 'inbound audio stopped' : 'audio clock stopped'
      );
    }
    if (!old) continue;
    for (const [j, track] of row.videos.entries()) {
      const before = old.videos[j];
      const decoded = delta(before.decoded, track.decoded);
      const presented = delta(before.presented, track.presented);
      const freeze = delta(before.freeze, track.freeze);
      const source = rows.findIndex((entry) => entry.peer && entry.peer === track.source);
      const sender = rows[source]?.outbound[track.ssrc];
      const priorSender = previous[source]?.outbound[track.ssrc];
      const share = track.role === 'screen' && rows[source]?.share;
      const detail = {
        participants,
        interval,
        durationMs: Math.round(row.at - old.at),
        viewer: row.peer,
        source: track.source,
        role: track.role,
        sourceUiGapMs: rows[source]?.uiGapMs,
        ...(share && { drawn: delta(previous[source]?.share?.drawn, share.drawn), sourceGapMs: share.gapMs }),
        encoded: delta(priorSender?.encoded, sender?.encoded),
        sent: delta(priorSender?.sent, sender?.sent),
        received: delta(before.received, track.received),
        decoded,
        dropped: delta(before.dropped, track.dropped),
        presented,
        callbacks: track.callbacks - before.callbacks,
        firstMs: track.firstMs,
        ageMs: track.ageMs,
        freezeMs: freeze === null ? null : Math.round(freeze * 1000),
        freezes: delta(before.freezes, track.freezes),
        gapMs: track.gapMs,
        frameStep: track.step,
        uiGapMs: row.uiGapMs,
        tile: track.tile,
        hidden: row.hidden,
      };
      const peak = diagnostics.peaks[track.role];
      if (
        !peak ||
        (detail.freezeMs ?? -1) > (peak.freezeMs ?? -1) ||
        (detail.freezeMs === peak.freezeMs && detail.gapMs > peak.gapMs)
      )
        diagnostics.peaks[track.role] = detail;
      if (decoded > 0 && presented > 0) continue;
      // Preserve the rest of both stages when the receiver is still attached.
      diagnostics.failures++;
      if (!(presented > 0)) diagnostics.incomplete.add(streamKey(index, j));
      console.error(
        'Video window failed',
        JSON.stringify({
          ...detail,
          supported: track.supported,
          counters: [before.presented, track.presented],
        })
      );
    }
  }
}

function results(begin, end, incomplete) {
  const media = end.flatMap((viewer, i) =>
    viewer.videos.map((track, j) => {
      const original = begin[i].videos[j];
      const elapsed = (track.t - original.t) / 1000;
      const shown =
        incomplete.has(streamKey(i, j)) || track.presented === null || original.presented === null
          ? null
          : ((track.presented - original.presented) * 1000) / (viewer.at - begin[i].at);
      const frozen =
        track.freeze === null || original.freeze === null ? null : (track.freeze - original.freeze) * 1000;
      return {
        role: track.role,
        shown,
        frozen,
        decoded: (track.decoded - original.decoded) / elapsed,
        width: track.width,
        height: track.height,
        rateKbps: Math.round(((track.bytes - original.bytes) * 0.008) / elapsed),
      };
    })
  );
  if (end.length === 1) {
    const rows = media.map(({ role, width, height, decoded, shown, rateKbps, frozen }) => ({
      role,
      width,
      height,
      fps: Number(decoded.toFixed(2)),
      presentedFps: shown === null ? null : Number(shown.toFixed(2)),
      rateKbps,
      freezeMs: frozen === null ? null : Math.round(frozen),
    }));
    return { rows };
  }
  function summarize(role) {
    const streams = media.filter((v) => v.role === role);
    const values = (key) => streams.map((v) => v[key]).filter(Number.isFinite);
    function summary(key, policy) {
      const data = values(key);
      return data.length === streams.length ? Number(policy(...data).toFixed(2)) : null;
    }
    return {
      streams: streams.length,
      measuredStreams: values('shown').length,
      minimumDecodedFps: summary('decoded', Math.min),
      minimumPresentedFps: summary('shown', Math.min),
      maximumFrozenMs: summary('frozen', Math.max),
      heights: [...new Set(values('height'))].sort((a, b) => a - b),
    };
  }
  return { camera: summarize('camera'), screen: summarize('screen') };
}

module.exports = async function measureVideo(pages, seconds, viewer) {
  const changed = [];
  const receivers = viewer ? [viewer] : pages;
  const diagnostics = { failures: 0, incomplete: new Set(), peaks: {} };
  try {
    if (viewer) await viewer.evaluate(observe);
    else {
      for (const page of pages)
        for (const id of ['mic', 'camera']) {
          const button = page.locator('[data-rtc="' + id + '"]');
          if ((await button.getAttribute('aria-pressed')) === 'true') continue;
          await button.click();
          await page.waitForSelector('[data-rtc="' + id + '"][aria-pressed="true"]');
          changed.push(button);
        }
      await Promise.all(pages.map((page) => start(page, pages.length)));
    }
    const sample = () => Promise.all(receivers.map((page) => page.evaluate(() => window.meetingStats())));
    await receivers[0].waitForTimeout(viewer ? 1400 : 3000);
    const begin = await sample();
    check(begin, null, pages.length, 0, diagnostics);
    let prior = begin;
    // Divide evenly. A one-second final remainder is too short to test
    // progress reliably on a heavily loaded host.
    const windows = Math.ceil(seconds / 10);
    for (let i = 0; i < windows; i++) {
      await receivers[0].waitForTimeout((seconds * 1000) / windows);
      const current = await sample();
      check(current, prior, pages.length, i + 1, diagnostics);
      prior = current;
    }
    console.log(
      viewer ? 'Presentations' : 'Full camera grid',
      JSON.stringify({
        seconds,
        participants: pages.length,
        ...results(begin, prior, diagnostics.incomplete),
      })
    );
    console.log(
      'Video diagnostics',
      JSON.stringify({ windows, failures: diagnostics.failures, peaks: diagnostics.peaks })
    );
    if (!viewer && process.env.WATCH_MOVIE_FIXTURE)
      await require('./shared-movie.cjs')(pages, process.env.WATCH_MOVIE_FIXTURE);
  } finally {
    await Promise.all(receivers.map((page) => page.evaluate(() => window.stopMeetingStats?.())));
    for (const button of changed.reverse())
      if ((await button.getAttribute('aria-pressed')) === 'true') await button.click();
  }
  // Following checks rely on the original two presenters.
  await Promise.all(
    pages.map((page) =>
      page.waitForFunction(() => document.querySelectorAll('.rtc-visible video').length === 4)
    )
  );
  return diagnostics.failures;
};
