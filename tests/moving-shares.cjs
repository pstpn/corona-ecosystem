// Run in each of the two presenter pages. Send the actual canvas track
// through the call, including any WebRTC adaptation performed by the room.
module.exports = function movingShares(presenter) {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = (height) => Object.assign(document.createElement('canvas'), { width: 1280, height });
    const frame = canvas(720),
      surface = frame.getContext('2d', { alpha: false });
    const documentPage = canvas(2880),
      text = documentPage.getContext('2d', { alpha: false });
    text.fillStyle = '#192e42';
    text.fillRect(0, 0, 1280, 2880);
    text.font = '26px sans-serif';
    for (let i = 0; i < 76; i++) {
      const y = 40 + i * 38;
      text.fillStyle = i % 6 === 0 ? '#84e4cf' : '#f6f7fb';
      text.fillText('Section ' + (i + 1) + '    Plan the evening walk and pack the camera kit.', 44, y);
      text.fillRect(948, y - 12, 80 + Math.round(160 * Math.abs(Math.sin(i))), 6);
    }
    const stream = frame.captureStream(0);
    const [track] = stream.getVideoTracks();
    const start = performance.now();
    const rate = 24;
    let last = -1;
    let drawn = 0,
      lastDraw = start,
      gap = 0;
    // Keep source stalls distinct from encoder and receiver stalls.
    window.readShareSource = () => {
      if (!stream.active) return null;
      const state = { drawn, gapMs: Math.round(Math.max(gap, performance.now() - lastDraw)) };
      gap = 0;
      return state;
    };
    function draw() {
      if (!stream.active) return;
      const elapsed = (performance.now() - start) / 1000;
      const index = Math.floor(elapsed * rate);
      if (index !== last) {
        if (presenter === 0) {
          surface.drawImage(documentPage, 0, Math.floor(elapsed * 235) % 2160, 1280, 720, 0, 0, 1280, 720);
        } else {
          surface.fillStyle = '#121828';
          surface.fillRect(0, 0, 1280, 720);
          for (let i = 0; i < 22; i++) {
            const phase = elapsed * 1.94 + i * 0.284;
            surface.fillStyle = ['#86cce0', '#bcd5ff', '#7581bd', '#438699', '#9de4d1'][i % 5];
            const x = 610 + 540 * Math.cos(phase);
            const y = 305 + 248 * Math.sin(phase * 1.5);
            surface.fillRect(x, y, 116, 112);
          }
        }
        surface.fillStyle = '#fff';
        surface.font = 'bold 22px sans-serif';
        surface.fillText(String(index), 1160, 690);
        track.requestFrame();
        const now = performance.now();
        gap = Math.max(gap, now - lastDraw);
        lastDraw = now;
        drawn++;
        last = index;
      }
      const next = start + (1000 * (index + 1)) / rate;
      setTimeout(draw, Math.max(1, next - performance.now()));
    }
    draw();
    window.testCapture = stream;
    return stream;
  };
};
