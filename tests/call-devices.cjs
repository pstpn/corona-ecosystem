// Installed before page load. The fixture never opens a physical input.
module.exports = function demoDevices({ name, index, russian, audio = false }) {
  // Synthetic moving sources make a frozen WebView distinguishable from
  // a still diagram. Avoid noisy audio in unattended simulator runs.
  const source = (display) => {
    const canvas = document.createElement('canvas');
    const w = display ? 1280 : 640,
      h = display ? 720 : 360;
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d', { alpha: false });
    // Throttle drawing once. Asking the canvas to rate-limit a second
    // time can suppress alternate frames in Firefox.
    const stream = canvas.captureStream();
    const color = ['#173c37', '#273451', '#482e50', '#143447', '#5a4331', '#1d3050'][index];
    const start = performance.now();
    const draw = () => {
      if (!stream.active) {
        clearInterval(timer);
        return;
      }
      const t = (performance.now() - start) / 1000;
      g.fillStyle = color;
      g.fillRect(0, 0, w, h);
      if (display) {
        g.fillStyle = '#f0f3ff';
        g.font = '600 64px system-ui';
        const titles = russian ? ['Вечерний маршрут', 'Профиль тропы'] : ['Night walk', 'Trail profile'];
        g.fillText(titles[index], 72, 112);
        g.font = '34px system-ui';
        g.fillText(name + '    ' + Math.floor(t) + (russian ? ' с' : ' s'), 76, 171);
        g.fillStyle = '#94e5cd';
        for (let i = 0; i < 34; i++) {
          const v = 100 * (1 + Math.sin(i * 0.27 + t * 0.86)) + 70 * (1 + Math.sin(i * 0.65 - t));
          g.fillRect(75 + 33 * i, 602 - v, 22, v);
        }
        g.fillStyle = '#cfdaed';
        g.fillRect(72, 616, 1118, 3);
        g.fillText('16:00', 72, 664);
        g.fillText('18:30', 1094, 664);
      } else {
        const x = w / 2 + 45 * Math.sin(t * 0.8 + index);
        const y = h / 2 + 24 * Math.cos(t + index);
        g.fillStyle = '#a7c3fd';
        g.beginPath();
        g.arc(x, y, 82, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#162638';
        g.font = '600 86px system-ui';
        g.textAlign = 'center';
        g.fillText(name[0], x, y + 29);
      }
    };
    const timer = setInterval(draw, display ? 83 : 56);
    draw();
    return stream;
  };
  let clock;
  const devices = {
    async getUserMedia(c) {
      if (c.video && !c.audio) return source(false);
      if (!audio || !c.audio || c.video) throw Error('Unsupported test source');
      clock ??= new AudioContext();
      await clock.resume();
      const tone = clock.createOscillator(),
        gain = clock.createGain(),
        sink = clock.createMediaStreamDestination();
      tone.frequency.value = 337 + index * 55;
      gain.gain.value = 0.00001;
      tone.connect(gain);
      gain.connect(sink);
      tone.start();
      return sink.stream;
    },
    async getDisplayMedia() {
      return source(true);
    },
    getSupportedConstraints() {
      return {};
    },
    async enumerateDevices() {
      return [];
    },
    addEventListener() {},
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });
  window.testDevices = devices;
};
