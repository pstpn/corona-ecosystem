// Opt-in stress case for tests/calls.cjs. Measure every remote camera,
// both independent presentations and playout of every active microphone.
// The browser fixture already replaces the camera, microphone and desktop.
const assert = require('node:assert/strict');

function observe() {
  const sources = [...document.querySelectorAll('.rtc-visible[data-local="false"] video')].map((video) => {
    const track = video.srcObject.getVideoTracks()[0];
    const role = video.closest('.rtc-screens') ? 'screen' : 'camera';
    const item = { role, video, track };
    if (video.requestVideoFrameCallback) {
      const onFrame = (now, frame) => {
        item.first ??= frame.presentedFrames;
        item.last = frame.presentedFrames;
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
    const inbound = new Map();
    const connections = window.rtcPeers.filter((pc) => pc.connectionState === 'connected');
    for (const pc of connections) {
      for (const row of (await pc.getStats()).values()) {
        if (row.type === 'inbound-rtp' && (row.kind || row.mediaType) === 'video')
          inbound.set(row.trackIdentifier, row);
      }
    }
    const videos = sources.map(({ role, video, track, first, last }) => {
      const r = inbound.get(track.id);
      if (!r || video.srcObject?.getVideoTracks()[0] !== track || track.readyState !== 'live' || video.paused)
        throw Error('Receiver lost a ' + role + ' track');
      return {
        role,
        decoded: r.framesDecoded,
        presented: first === undefined ? null : last - first + 1,
        freeze: r.totalFreezesDuration ?? null,
        t: r.timestamp,
        height: r.frameHeight,
      };
    });
    const clocks = players.map((p) => (p.paused || p.muted ? null : p.currentTime));
    return { videos, clocks, links: connections.length };
  };
  window.stopMeetingStats = () => {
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

function check(rows, previous) {
  const n = rows.length;
  for (const [index, row] of rows.entries()) {
    assert.equal(row.links, n - 1);
    assert.equal(row.clocks.length, n - 1);
    assert.equal(row.videos.filter((t) => t.role === 'camera').length, n - 1);
    assert.equal(row.videos.filter((t) => t.role === 'screen').length, index < 2 ? 1 : 2);
    const old = previous?.[index];
    for (const [j, clock] of row.clocks.entries()) {
      assert(Number.isFinite(clock) && (!old || clock > old.clocks[j]), 'audio clock stopped');
    }
    for (const [j, track] of row.videos.entries()) {
      if (!old) continue;
      const before = old.videos[j];
      assert(track.decoded > before.decoded, track.role + ' stopped decoding');
      if (track.presented !== null && before.presented !== null)
        assert(track.presented > before.presented, track.role + ' stopped reaching the compositor');
    }
  }
}

function results(begin, end) {
  const media = end.flatMap((viewer, i) =>
    viewer.videos.map((track, j) => {
      const original = begin[i].videos[j];
      const elapsed = (track.t - original.t) / 1000;
      const shown =
        track.presented === null || original.presented === null
          ? null
          : (track.presented - original.presented) / elapsed;
      const frozen =
        track.freeze === null || original.freeze === null ? null : (track.freeze - original.freeze) * 1000;
      return {
        role: track.role,
        shown,
        frozen,
        decoded: (track.decoded - original.decoded) / elapsed,
        height: track.height,
      };
    })
  );
  function summarize(role) {
    const streams = media.filter((v) => v.role === role);
    const values = (key) => streams.map((v) => v[key]).filter(Number.isFinite);
    function summary(key, policy) {
      const data = values(key);
      return data.length === streams.length ? Number(policy(...data).toFixed(2)) : null;
    }
    return {
      streams: streams.length,
      minimumDecodedFps: summary('decoded', Math.min),
      minimumPresentedFps: summary('shown', Math.min),
      maximumFrozenMs: summary('frozen', Math.max),
      heights: [...new Set(values('height'))].sort((a, b) => a - b),
    };
  }
  return { participants: end.length, camera: summarize('camera'), screen: summarize('screen') };
}

module.exports = async function allCameras(pages, seconds) {
  const changed = [];
  try {
    for (const page of pages)
      for (const id of ['mic', 'camera']) {
        const button = page.locator('[data-rtc="' + id + '"]');
        if ((await button.getAttribute('aria-pressed')) === 'true') continue;
        await button.click();
        await page.waitForSelector('[data-rtc="' + id + '"][aria-pressed="true"]');
        changed.push(button);
      }
    await Promise.all(pages.map((page) => start(page, pages.length)));
    const sample = () => Promise.all(pages.map((page) => page.evaluate(() => window.meetingStats())));
    await pages[0].waitForTimeout(3000);
    const begin = await sample();
    check(begin);
    let prior = begin;
    // Divide evenly. A one-second final remainder is too short to test
    // progress reliably on a heavily loaded host.
    const windows = Math.ceil(seconds / 10);
    for (let i = 0; i < windows; i++) {
      await pages[0].waitForTimeout((seconds * 1000) / windows);
      const current = await sample();
      check(current, prior);
      prior = current;
    }
    console.log('Full camera grid', JSON.stringify({ seconds, ...results(begin, prior) }));
    if (process.env.WATCH_MOVIE_FIXTURE)
      await require('./shared-movie.cjs')(pages, process.env.WATCH_MOVIE_FIXTURE);
  } finally {
    await Promise.all(pages.map((page) => page.evaluate(() => window.stopMeetingStats?.())));
    for (const button of changed.reverse())
      if ((await button.getAttribute('aria-pressed')) === 'true') await button.click();
  }
  // Following checks rely on the original two presenters.
  await Promise.all(
    pages.map((page) =>
      page.waitForFunction(() => document.querySelectorAll('.rtc-visible video').length === 4)
    )
  );
};
