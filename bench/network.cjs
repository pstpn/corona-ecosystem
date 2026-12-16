// Constrain one sender's route to the test process's own closed TURN service.
// All sockets are bound to loopback. Nothing is written to a packet capture.
const udp = require('node:dgram');
const { performance } = require('node:perf_hooks');
const { once } = require('node:events');
const loopback = '127.0.0.1';
module.exports = async function simulatedUplink(serverPort, profile, trial) {
  const input = udp.createSocket('udp4');
  const pairs = new Map();
  let active = false,
    closed = false,
    free = 0,
    seed = 139 * trial + 11;
  const counters = { sent: 0, received: 0, packets: 0, loss: 0, queueDrops: 0 };
  input.bind(0, loopback);
  await once(input, 'listening');
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  input.on('message', (bytes, sender) => {
    if (sender.address !== loopback || closed) return;
    counters.sent++;
    let link = pairs.get(sender.port);
    if (!link) {
      if (pairs.size >= 8) return;
      link = udp.createSocket('udp4');
      pairs.set(sender.port, link);
      link.on('message', (packet, remote) => {
        counters.received++;
        if (!closed && remote.address === loopback && remote.port === serverPort)
          input.send(packet, sender.port, loopback);
      });
      link.bind(0, loopback);
    }
    const send = () => {
      if (!closed) link.send(bytes, serverPort, loopback);
    };
    if (!active) return send();
    counters.packets++;
    if (random() * 100 < profile.loss) {
      counters.loss++;
      return;
    }
    const now = performance.now();
    if (free - now > profile.queueMs) {
      counters.queueDrops++;
      return;
    }
    free = Math.max(free, now) + ((bytes.length + 28) * 8) / profile.uploadKbps;
    setTimeout(send, Math.max(1, free - now + profile.latencyMs));
  });
  return {
    port: input.address().port,
    counters,
    shape(on) {
      active = on;
      free = performance.now();
    },
    close() {
      closed = true;
      input.close();
      for (const link of pairs.values()) link.close();
    },
  };
};
