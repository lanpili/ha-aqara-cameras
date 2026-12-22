(() => {
  'use strict';

  function available(hass) {
    try {
      const ext = hass?.auth?.external;
      return (
        ext?.config?.webrtc?.hasCameraMicrophoneStream === true &&
        typeof ext.sendMessage === 'function' &&
        typeof ext.fireMessage === 'function' &&
        typeof hass.callWS === 'function'
      );
    } catch {
      return false;
    }
  }

  function start(hass, slug, { signal, onLive, onEnd }) {
    const request = (op, data) => hass.callWS({ type: 'aqara_cameras/native', op, ...data });
    let ext, lease, session, resolveEnd;
    const closed = new Promise((resolve) => {
      resolveEnd = resolve;
    });
    let initial, limit, heartbeat, expiry;
    let ended = false;
    let live = false;
    let probe = false;
    const earlyStops = new Set();

    function abort() {
      end('interrupted');
    }

    function stopped(event) {
      const id = event.detail?.session_id;
      if (!id || ended) return;
      // A stop may reach the parent before the start promise gives us its ID.
      if (!session) earlyStops.add(id);
      else if (id === session) abort();
    }

    // A non-cancellable request can still hand us a resource after end().
    function release() {
      if (session) {
        try {
          const stop = ext.fireMessage({
            type: 'webrtc/stream/stop',
            payload: { session_id: session },
          });
          Promise.resolve(stop).catch(() => {});
        } catch {}
        session = null;
      }
      if (lease) {
        try {
          Promise.resolve(request('stop', { lease })).catch(() => {});
        } catch {}
        lease = null;
      }
    }

    function end(reason) {
      if (ended) return;
      ended = true;
      clearTimeout(initial);
      clearTimeout(limit);
      clearTimeout(expiry);
      clearInterval(heartbeat);
      signal.removeEventListener('abort', abort);
      earlyStops.clear();
      try {
        window.parent.removeEventListener('webrtc-stream-stopped', stopped);
      } catch {}
      release();
      resolveEnd();
      try {
        onEnd(reason);
      } catch {}
    }

    function failed(error) {
      const denied = [error, error?.error].some((e) =>
        [e, e?.code, e?.name, e?.message].some(
          (value) => typeof value === 'string' && /permission|denied|not[ _-]?allowed/i.test(value),
        ),
      );
      if (denied) return end('permission');
      end(live || probe ? 'interrupted' : 'unavailable');
    }

    function update(state) {
      if (ended) return;
      if (typeof state?.encoded !== 'boolean' || typeof state.probe !== 'boolean') return failed();
      probe ||= state.probe;
      // Stop locally before a bound lease without acknowledgements expires at 5 s.
      clearTimeout(expiry);
      expiry = setTimeout(abort, 4000);
      if (!live && state.encoded) {
        live = true;
        clearTimeout(initial);
        onLive({ probe });
      }
    }

    async function ping() {
      if (ended) return;
      try {
        update(await request('ping', { lease }));
      } catch (error) {
        failed(error);
      }
    }

    async function connect() {
      if (signal.aborted) return abort();
      if (!available(hass)) return end('unavailable');
      ext = hass.auth.external;
      signal.addEventListener('abort', abort);
      initial = setTimeout(failed, 25000);
      limit = setTimeout(() => end('limit'), 120000);
      const arm = await request('arm', { slug });
      lease = arm.lease;
      if (ended) return release();
      probe = arm.probe === true;
      if (!lease || !arm.entity_id) return failed();
      window.parent.addEventListener('webrtc-stream-stopped', stopped);
      const stream = await ext.sendMessage({
        type: 'webrtc/stream/start',
        payload: { stream_type: 'microphone', entity_id: arm.entity_id },
      });
      session = stream.session_id;
      if (ended) return release();
      if (!session) return failed();
      if (earlyStops.has(session)) return abort();
      earlyStops.clear();
      const state = await request('bind', { lease, session_id: session });
      update(state);
      if (!ended) heartbeat = setInterval(ping, 1000);
    }

    return Promise.race([connect().catch(failed), closed]);
  }

  // Shared by the app UI and dashboards. Only the HA app's own Ingress is accepted.
  async function browser(hass, slug, { signal, onLive, onEnd, csrf }) {
    const v = { start: Date.now() };
    let done = false;
    const valid = () => !done && !signal.aborted && !document.hidden;
    const cancel = () => end('interrupted');
    function end(reason) {
      if (done) return;
      done = true;
      clearInterval(v.guard);
      signal.removeEventListener('abort', cancel);
      for (const track of v.stream?.getTracks() || []) {
        track.onended = track.onmute = null;
        track.stop();
      }
      if (v.proc) {
        v.proc.onaudioprocess = null;
        if (v.proc.port) {
          v.proc.port.onmessage = null;
          v.proc.port.close();
        }
        v.proc.disconnect();
      }
      v.source?.disconnect();
      v.gain?.disconnect();
      v.ctx?.close().catch(() => {});
      if (v.ws) {
        v.ws.onmessage = v.ws.onerror = v.ws.onopen = v.ws.onclose = null;
        try {
          if (v.ws.readyState === 1) v.ws.send('stop');
          v.ws.close();
        } catch {}
      }
      if (v.cookie)
        document.cookie =
          'ingress_session=; Path=' + v.cookie + '; Max-Age=0; SameSite=Strict; Secure';
      onEnd(reason);
    }
    if (!valid() || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      return cancel();
    signal.addEventListener('abort', cancel);
    v.guard = setInterval(() => {
      const elapsed = Date.now() - v.start;
      if (!valid() || (!v.encoded && elapsed > 22000) || (v.ack && Date.now() - v.ack > 4200))
        cancel();
      else if (elapsed >= 120000) end('limit');
    }, 350);
    try {
      v.ctx = new (window.AudioContext || window.webkitAudioContext)({
        latencyHint: 'interactive',
      });
      const running = v.ctx.resume().catch(() => {});
      const input = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      if (!valid()) {
        for (const track of input.getTracks()) track.stop();
        return cancel();
      }
      v.stream = input;
      for (const track of input.getTracks()) track.onended = track.onmute = cancel;
      await running;
      if (!valid()) return cancel();
      let root = '';
      if (hass) {
        const api = (endpoint, method = 'get') =>
          hass.callWS({ type: 'supervisor/api', method, endpoint });
        const [{ ingress_url: link, state }, { session }] = await Promise.all([
          api('/addons/c894fc29_aqara_cameras/info'),
          api('/ingress/session', 'post'),
        ]);
        if (!valid()) return cancel();
        root = link.replace(/\/$/, '') + '/';
        if (
          state !== 'started' ||
          !/^\/api\/hassio_ingress\/[A-Za-z0-9_-]+\/$/.test(root) ||
          !/^[A-Za-z0-9_.=-]+$/.test(session || '')
        )
          throw Error();
        v.cookie = root;
        document.cookie =
          'ingress_session=' + session + '; Path=' + root + '; Max-Age=30; SameSite=Strict; Secure';
        const r = await fetch(root + 'state', {
          signal,
          cache: 'no-store',
          redirect: 'error',
          credentials: 'same-origin',
        });
        if (!r.ok) throw Error();
        const policy = await r.json();
        if (!valid()) return cancel();
        const row = policy.rows.find((x) => x.slug === slug);
        if (!row?.enabled || !row.present || !row.talkback || row.status !== 'video')
          return end('disabled');
        csrf = policy.csrf;
      }
      if (!csrf || !/^cam-[a-f0-9]{14}$/.test(slug)) throw Error();
      const ans = await fetch(root + 'voice/ticket', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Camera-Csrf': csrf,
          'X-Camera-Route': slug,
        },
        body: '{}',
        signal,
      });
      if (!ans.ok) throw Error();
      const { ticket } = await ans.json();
      if (!valid()) return cancel();
      if (!/^[a-f0-9]{48}$/.test(ticket)) throw Error();
      const dest = new URL(root + 'voice/stream', location.href);
      dest.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = (v.ws = new WebSocket(dest.href));
      socket.onclose = socket.onerror = cancel;
      socket.onopen = () => {
        if (valid()) socket.send(JSON.stringify({ ticket, rate: v.ctx.sampleRate }));
      };
      socket.onmessage = async (e) => {
        if (!valid()) return cancel();
        try {
          const m = JSON.parse(e.data);
          v.ack = Date.now();
          if (m.state === 'busy') return end('busy');
          if (m.state === 'encoded') {
            v.encoded = true;
            onLive({ probe: false });
            return;
          }
          if (m.state !== 'ready' || v.source) return;
          v.source = v.ctx.createMediaStreamSource(input);
          v.gain = v.ctx.createGain();
          v.gain.gain.value = 0;
          const transmit = (data) => {
            if (!valid() || socket.readyState !== 1) return;
            if (socket.bufferedAmount > 60000) return cancel();
            socket.send(data);
          };
          if (v.ctx.audioWorklet) {
            const obj = URL.createObjectURL(
              new Blob(
                [
                  `class Capture extends AudioWorkletProcessor{constructor(){super();this.b=new Int16Array(2048);this.i=0}process(inputs){const x=inputs[0]?.[0];if(x)for(const f of x){this.b[this.i++]=Math.round(32767*Math.min(1,Math.max(-1,f)));if(this.i===2048){this.port.postMessage(this.b.buffer,[this.b.buffer]);this.b=new Int16Array(2048);this.i=0}}return true}}registerProcessor('aqara-capture',Capture)`,
                ],
                { type: 'text/javascript' },
              ),
            );
            try {
              await v.ctx.audioWorklet.addModule(obj);
              if (!valid()) return;
              v.proc = new AudioWorkletNode(v.ctx, 'aqara-capture', {
                numberOfInputs: 1,
                numberOfOutputs: 1,
                outputChannelCount: [1],
              });
              v.proc.port.onmessage = (p) => transmit(p.data);
            } catch {
            } finally {
              URL.revokeObjectURL(obj);
            }
          }
          if (!valid()) return;
          if (!v.proc) {
            v.proc = v.ctx.createScriptProcessor(2048, 1, 1);
            v.proc.onaudioprocess = (p) => {
              const x = p.inputBuffer.getChannelData(0);
              transmit(
                Int16Array.from(x, (f) => Math.round(32767 * Math.min(1, Math.max(-1, f)))).buffer,
              );
            };
          }
          v.source.connect(v.proc);
          v.proc.connect(v.gain);
          v.gain.connect(v.ctx.destination);
        } catch {
          cancel();
        }
      };
    } catch (e) {
      end(e.name === 'NotAllowedError' ? 'permission' : 'interrupted');
    }
  }
  window.AqaraNative = { available, start, browser };
})();
