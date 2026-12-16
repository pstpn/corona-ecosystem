// Browser-side instrumentation. Only the test runner loads this script.
function observeRTC() {
  const Base = window.RTCPeerConnection;
  const peers = [];
  const responses = {};
  let departure;
  class LocalConnection extends Base {
    constructor(config = {}, ...rest) {
      // No public STUN service. Preserve only a test's explicit loopback TURN server.
      const iceServers = (config.iceServers || []).filter((s) =>
        [].concat(s.urls).every((url) => /^turn:127\.0\.0\.1:/.test(url))
      );
      super({ ...config, iceServers }, ...rest);
      peers.push(this);
    }
  }
  window.RTCPeerConnection = LocalConnection;
  const attach = (stream) => {
    const v = document.createElement('video');
    v.srcObject = stream;
    v.width = 320;
    v.height = 180;
    v.autoplay = true;
    v.playsInline = true;
    v.muted = true;
    document.body.append(v);
    v.play().catch(() => {});
  };
  window.localTest = {
    async prepare({ variant, peerPort, endpoint, liveURL, user, token, testRelay }) {
      this.variant = variant;
      if (variant === 'PeerJS') {
        this.client = await new Promise((resolve, reject) => {
          const c = new window.Peer(user, {
            host: '127.0.0.1',
            port: peerPort,
            secure: false,
            path: '/rtc',
            config: { iceServers: [], bundlePolicy: 'max-bundle' },
          });
          c.on('open', () => resolve(c));
          c.on('error', (err) => reject(new Error(err.type)));
          c.on('call', (conn) => {
            conn.on('stream', attach);
            conn.answer();
          });
        });
      } else if (variant === 'LiveKit') {
        const room = new window.LivekitClient.Room({
          adaptiveStream: false,
          dynacast: false,
          disconnectOnPageLeave: true,
        });
        room.on(window.LivekitClient.RoomEvent.TrackSubscribed, (track) => {
          const el = track.attach();
          el.autoplay = true;
          el.muted = true;
          el.width = 320;
          el.height = 180;
          document.body.append(el);
        });
        await room.connect(liveURL, token, { autoSubscribe: true, rtcConfig: { iceServers: [] } });
        this.client = room;
      } else {
        this.client = window.coronaRoom(document.querySelector('.rtc'), {
          name: 'Camera study',
          request: async (body) => {
            const request = fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            });
            if (body.action === 'leave') departure = request;
            const response = await request;
            const key = body.action + '-' + response.status;
            responses[key] = (responses[key] || 0) + 1;
            if (!response.ok)
              throw Object.assign(new Error('Call request failed'), { code: response.status });
            const data = await response.json();
            if (body.action === 'join' && testRelay) {
              for (const server of data.iceServers)
                server.urls = ['turn:127.0.0.1:' + testRelay + '?transport=udp'];
            }
            return data;
          },
          onClose: () => {},
        });
        if (variant === 'Saver') document.querySelector('[data-rtc=saver]').click();
      }
    },
    async listen() {
      if (!['PeerJS', 'LiveKit'].includes(this.variant)) await this.client.join('listen');
    },
    connected() {
      return peers.filter((p) => p.connectionState === 'connected').length;
    },
    async publish(listeners, voiceOnly) {
      if (!['PeerJS', 'LiveKit'].includes(this.variant))
        return this.client.join(voiceOnly ? 'audio' : 'video');
      const tracks = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: voiceOnly
          ? false
          : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
      });
      this.tracks = tracks;
      tracks.getTracks().forEach((x) => {
        x.contentHint = x.kind === 'video' ? 'motion' : 'speech';
      });
      if (this.variant === 'PeerJS') {
        this.calls = listeners.map((id) => this.client.call(id, tracks));
      } else {
        await Promise.all(
          tracks.getTracks().map((t) =>
            this.client.localParticipant.publishTrack(t, {
              videoCodec: 'vp8',
              simulcast: false,
              source:
                t.kind === 'video'
                  ? window.LivekitClient.Track.Source.Camera
                  : window.LivekitClient.Track.Source.Microphone,
              videoEncoding: { maxBitrate: 1350000, maxFramerate: 24 },
            })
          )
        );
      }
    },
    async telemetry() {
      const values = [];
      for (const pc of peers) {
        const stats = await pc.getStats();
        for (const v of stats.values()) {
          if (v.type !== 'outbound-rtp' || v.kind !== 'video' || !v.bytesSent) continue;
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
          const src = sender?.track.getSettings();
          const p = sender?.getParameters();
          const pair = stats.get(stats.get(v.transportId)?.selectedCandidatePairId);
          const recv = stats.get(v.remoteId);
          values.push({
            capture: [src?.width, src?.height, src?.frameRate],
            encoded: [v.frameWidth, v.frameHeight, v.framesPerSecond],
            max: p?.encodings?.[0]?.maxBitrate,
            scale: p?.encodings?.[0]?.scaleResolutionDownBy,
            reason: v.qualityLimitationReason,
            available: pair?.availableOutgoingBitrate,
            target: v.targetBitrate,
            loss: recv?.fractionLost,
            rtt: recv?.roundTripTime,
            nack: v.nackCount,
            preference: p?.degradationPreference,
            qp: v.qpSum,
            frames: v.framesEncoded,
          });
        }
      }
      return values;
    },
    async snapshot() {
      const sum = {
        time: performance.now(),
        upVideo: 0,
        upAudio: 0,
        downVideo: 0,
        downAudio: 0,
        frames: 0,
        encoded: 0,
        received: 0,
        lost: 0,
        concealed: 0,
        audioSamples: 0,
        encodeSeconds: 0,
        freezeSeconds: 0,
        freezeCount: 0,
        videoJitter: 0,
        audioJitter: 0,
        width: 0,
        height: 0,
        videoCodec: '',
        audioCodec: '',
        links: this.connected(),
      };
      for (const pc of peers) {
        if (pc.connectionState === 'closed') continue;
        const stats = await pc.getStats();
        for (const v of stats.values()) {
          if (!['inbound-rtp', 'outbound-rtp'].includes(v.type)) continue;
          const video = v.kind === 'video',
            out = v.type === 'outbound-rtp';
          const bytes = (out ? v.bytesSent : v.bytesReceived) || 0;
          if (!bytes) continue;
          sum[(out ? 'up' : 'down') + (video ? 'Video' : 'Audio')] += bytes;
          if (out) {
            if (video) {
              sum.encoded += v.framesEncoded || 0;
              sum.encodeSeconds += v.totalEncodeTime || 0;
            }
            continue;
          }
          sum.received += v.packetsReceived || 0;
          sum.lost += Math.max(0, v.packetsLost || 0);
          const codec = stats.get(v.codecId)?.mimeType || '';
          if (video) {
            sum.frames += v.framesDecoded || 0;
            sum.width = v.frameWidth || 0;
            sum.height = v.frameHeight || 0;
            sum.videoCodec = codec;
            sum.freezeSeconds += v.totalFreezesDuration || 0;
            sum.freezeCount += v.freezeCount || 0;
            sum.videoJitter = Math.max(sum.videoJitter, v.jitter || 0);
          } else {
            sum.audioCodec = codec;
            sum.concealed += v.concealedSamples || 0;
            sum.audioSamples += v.totalSamplesReceived || 0;
            sum.audioJitter = Math.max(sum.audioJitter, v.jitter || 0);
          }
        }
      }
      return sum;
    },
    async diagnostics() {
      const counts = await this.snapshot();
      return {
        responses,
        active: this.client?.active,
        links: peers.map((pc) => [pc.connectionState, pc.iceConnectionState, pc.signalingState]),
        audioIn: counts.downAudio,
        videoFrames: counts.frames,
        audioOut: counts.upAudio,
        videoOut: counts.upVideo,
        encoded: counts.encoded,
      };
    },
    async close() {
      if (this.variant === 'PeerJS') this.client.destroy();
      else if (this.variant === 'LiveKit') await this.client.disconnect();
      else {
        await this.client.leave();
        // Older clients close the room synchronously and post leave in the background.
        // Keep the tab alive until the host has acknowledged the previous departure.
        if (departure) await departure;
      }
      this.tracks?.getTracks().forEach((t) => t.stop());
      peers.forEach((p) => p.close());
    },
  };
}
module.exports = observeRTC;
