// Optional stress case inside the all-camera call. Use a silent test clip
// longer than 24 s. The fixture server and every browser run on loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs');

function snapshot() {
  const video = document.querySelector('.movie-screen video');
  const quality = video.getVideoPlaybackQuality();
  const encoders = window.rtcPeers
    .filter((pc) => pc.connectionState === 'connected')
    .flatMap((pc) =>
      pc
        .getSenders()
        .filter((s) => s.track?.kind === 'video')
        .map((s) => s.getParameters().encodings?.[0])
    );
  const sound = [...document.querySelectorAll('.rtc audio')].filter(
    (el) => el.srcObject?.getAudioTracks().length
  );
  return {
    audio: sound.map((el) => (el.paused ? 0 : el.currentTime)),
    position: video.currentTime,
    timestamp: performance.timeOrigin + performance.now(),
    decoded: quality.totalVideoFrames,
    dropped: quality.droppedVideoFrames,
    quiet: encoders.filter((row) => row?.maxFramerate <= 4 && row?.maxBitrate <= 64000).length,
    encoders: encoders.length,
    connected: window.rtcPeers.filter((pc) => pc.connectionState === 'connected').length,
  };
}
module.exports = async function groupMovie(pages, file) {
  const [host, ...audience] = pages;
  for (const p of pages) assert.equal(new URL(p.url()).hostname, '127.0.0.1');
  const size = fs.statSync(file).size;
  const seconds = Number(process.env.WATCH_MOVIE_SECONDS || 8);
  assert(
    Number.isInteger(seconds) && seconds >= 8 && seconds <= 600,
    'choose a playback window of 8 to 600 seconds'
  );
  const watch = (p, key) => p.click('[data-watch="' + key + '"]:visible');
  const all = (fn) => Promise.all(pages.map(fn));
  const sample = () => all((p) => p.evaluate(snapshot));
  const parts = [];
  const count = (request) => {
    if (request.method() === 'POST' && request.url().includes('/call/playback/'))
      parts.push(Number(request.url().split('/').pop()));
  };
  host.on('request', count);
  try {
    await host.click('[data-ballot=open]');
    await watch(host, 'movie');
    await watch(host, 'stream');
    await host.locator('.rtc-watch input[type=file]').setInputFiles(file);
    await watch(host, 'share-stream');
    const video = host.locator('.movie-screen video');
    await host.waitForFunction(() => document.querySelector('.movie-screen video')?.duration > 24);
    await Promise.all(audience.map((p) => watch(p, 'prompt')));
    assert.equal(parts.length, 0);
    await Promise.all(audience.map((p) => watch(p, 'enter')));
    await all((p) => p.waitForFunction(() => document.querySelector('.movie-screen video')?.readyState >= 2));
    const duration = await video.evaluate((el) => el.duration);
    assert(duration > seconds + 7, 'leave at least seven seconds for the final seek');
    const begin = await sample();
    const spread = [];
    await video.evaluate((el) => el.play());
    await all((p) =>
      p.waitForFunction(() => document.querySelector('.movie-screen video').currentTime > 0.3)
    );
    for (let i = 0; i < seconds; i++) {
      await host.waitForTimeout(1000);
      const state = await sample();
      const positions = state.map((row) => row.position - (row.timestamp - state[0].timestamp) / 1000);
      spread.push(Math.round(1000 * (Math.max(...positions) - Math.min(...positions))));
    }
    const end = await sample();
    for (const [i, row] of end.entries()) {
      assert.equal(row.connected, audience.length);
      assert(row.encoders > 0 && row.quiet === row.encoders, JSON.stringify(row));
      assert.equal(row.audio.length, audience.length);
      for (const [j, time] of row.audio.entries())
        assert(time > begin[i].audio[j] + seconds - 2, 'voice playout must continue while watching');
      assert(
        row.position - begin[i].position > seconds - 2 && row.decoded > begin[i].decoded,
        'movie must keep playing'
      );
    }
    const seek = Math.floor(duration - 6);
    await video.evaluate((el, to) => {
      el.pause();
      el.currentTime = to;
    }, seek);
    await all((p) =>
      p.waitForFunction((to) => {
        const el = document.querySelector('.movie-screen video');
        return el.paused && !el.seeking && el.readyState >= 2 && Math.abs(el.currentTime - to) < 0.25;
      }, seek)
    );
    const distinct = new Set(parts);
    assert(distinct.size > 0);
    console.log(
      'Movie in full call',
      JSON.stringify({
        participants: pages.length,
        seconds,
        bytes: size,
        seek,
        uniqueParts: distinct.size,
        repeatParts: parts.length - distinct.size,
        furthest: Math.max(...parts),
        spreadMs: spread,
        reducedEncoders: end.reduce((total, row) => total + row.quiet, 0),
        decoded: end.map((row, i) => row.decoded - begin[i].decoded),
        dropped: end.map((row, i) => row.dropped - begin[i].dropped),
      })
    );
    // One viewer peeks at the stage. Only that viewer needs the full
    // camera and presentation quality. Do not disturb the shared clock.
    await watch(audience[0], 'fold');
    await host.waitForFunction(() => {
      const links = window.rtcPeers.filter((pc) => pc.connectionState === 'connected');
      return (
        links.filter((pc) =>
          pc
            .getSenders()
            .some((s) => s.track?.kind === 'video' && s.getParameters().encodings[0].maxFramerate > 4)
        ).length === 1
      );
    });
    await watch(host, 'stop');
    await all((p) =>
      p.waitForFunction(
        () =>
          !document.querySelector('.movie-screen video') &&
          window.rtcPeers
            .filter((pc) => pc.connectionState === 'connected')
            .every((pc) =>
              pc
                .getSenders()
                .filter((s) => s.track?.kind === 'video')
                .every((s) => s.getParameters().encodings[0].maxFramerate > 4)
            ) &&
          [...document.querySelectorAll('.rtc-visible video')].filter((el) => el.videoWidth && !el.paused)
            .length ===
            window.rtcPeers.filter((pc) => pc.connectionState === 'connected').length + 3
      )
    );
  } finally {
    host.off('request', count);
  }
};
