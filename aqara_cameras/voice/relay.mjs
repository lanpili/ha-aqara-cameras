import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';

// The manager resolves a selected, opted-in device on the current worker. Never
// accept a destination URL, port, command line or output path from a client.
export function attachVoice(server, resolve, peer = '172.30.32.2') {
  const grants = new Map();
  let owner = null;
  function issue(slug, probe = false) {
    if (typeof slug !== 'string' || !/^cam-[a-f0-9]{14}$/.test(slug)) return null;
    const target = resolve(slug);
    if (!target) return null;
    const now = Date.now();
    for (const [id, g] of grants) if (g.until <= now) grants.delete(id);
    if (grants.size >= 32) return null;
    const ticket = randomBytes(24).toString('hex');
    grants.set(ticket, { ...target, slug, probe, until: now + 12000 });
    return ticket;
  }
  const hub = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16384 });
  server.on('upgrade', (req, socket, head) => {
    if (req.socket.remoteAddress !== peer || req.url !== '/voice/stream' || hub.clients.size >= 8)
      return socket.destroy();
    hub.handleUpgrade(req, socket, head, (s) => hub.emit('connection', s));
  });
  hub.on('connection', (s) => {
    let child,
      grant,
      closed = false,
      last = Date.now(),
      born = last,
      started = 0,
      encoded = false,
      lastAck = 0,
      total = 0,
      bytesMs = 0;
    function current() {
      const route = resolve(grant.slug);
      return route && route.port === grant.port && route.worker === grant.worker;
    }
    function send(state) {
      if (s.readyState === 1) s.send(JSON.stringify({ state, probe: grant.probe }));
    }
    function finish(code = 1000) {
      if (closed) return;
      closed = true;
      clearInterval(tick);
      if (child) {
        child.stdin?.destroy();
        child.kill('SIGKILL');
      }
      if (owner === s && !child) owner = null;
      if (s.readyState < 2) s.close(code);
      setTimeout(() => {
        if (s.readyState !== 3) s.terminate();
      }, 450).unref();
    }
    s.stopVoice = finish;
    const tick = setInterval(() => {
      const now = Date.now();
      if (
        now - born > 120000 ||
        now - last > (child ? 2500 : 4500) ||
        (child && (!current() || (!encoded && now - started > 8000)))
      )
        finish(1008);
    }, 250);
    s.on('error', () => finish(1011));
    s.on('close', () => finish());
    s.on('message', (buf, binary) => {
      if (closed) return;
      if (!binary && buf.toString() === 'stop') return finish();
      if (!child) {
        if (binary || buf.length > 512) return finish(1008);
        let message;
        try {
          message = JSON.parse(buf.toString());
        } catch {
          return finish(1008);
        }
        const { ticket, rate } = message || {};
        grant = grants.get(ticket);
        grants.delete(ticket);
        if (
          !grant ||
          Date.now() >= grant.until ||
          !current() ||
          ![16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000].includes(rate)
        )
          return finish(1008);
        if (owner) {
          send('busy');
          return finish(1008);
        }
        owner = s;
        bytesMs = rate / 500;
        started = last = Date.now();
        // A diagnostic request is permanently bound to a discard sink, not RTMP.
        const output = grant.probe ? 'pipe:1' : `rtmp://127.0.0.1:${grant.port}/talk/${grant.slug}`;
        const args = [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-stats_period',
          '0.25',
          '-progress',
          'pipe:3',
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-f',
          's16le',
          '-ar',
          String(rate),
          '-ac',
          '1',
          '-i',
          'pipe:0',
          '-vn',
          '-c:a',
          'aac',
          '-profile:a',
          'aac_low',
          '-b:a',
          '48k',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-flush_packets',
          '1',
          '-flvflags',
          'no_duration_filesize',
          '-f',
          'flv',
          output,
        ];
        try {
          child = spawn('ffmpeg', args, {
            stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
            env: { PATH: process.env.PATH },
          });
        } catch {
          return finish(1011);
        }
        child.on('error', () => finish(1011));
        child.on('close', () => {
          if (owner === s) owner = null;
          finish(1011);
        });
        if (!child.stdin || !child.stdio[3]) return finish(1011);
        child.stdin.on('error', () => finish(1011));
        child.stdio[3].on('error', () => finish(1011));
        child.stdio[3].on('data', (chunk) => {
          if (!closed && !encoded && /out_time_us=[1-9]/.test(chunk.toString())) {
            encoded = true;
            send('encoded');
          }
        });
        send('ready');
        return;
      }
      if (
        !binary ||
        buf.length < 128 ||
        buf.length % 2 ||
        child.stdin.writableLength > 65536 ||
        !current()
      )
        return finish(1008);
      last = Date.now();
      total += buf.length;
      if (total > (last - started + 1200) * bytesMs) return finish(1008);
      child.stdin.write(buf);
      if (last - lastAck > 800) {
        lastAck = last;
        send('ack');
      }
    });
  });
  return {
    issue,
    stop() {
      grants.clear();
      for (const client of hub.clients) client.stopVoice();
    },
  };
}
