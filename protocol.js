// Moyoung ("Da Fit") watch protocol: packet framing, encoders and decoders. No Bluetooth or page code here.
// Independent implementation. Protocol facts come from the Gadgetbridge project's documentation and research.
(function (root) {
  'use strict';

  const CMD = {
    SET_ALARM: 0x11, SET_USER: 0x12, SET_GOAL: 0x16, SET_CLOCK: 0x17, SET_UNITS: 0x1a, SET_RAISE: 0x18, SET_LANG: 0x1b, SET_FACE: 0x19,
    GET_ALARMS: 0x21, GET_GOAL: 0x26, GET_CLOCK: 0x27, GET_RAISE: 0x28, GET_UNITS: 0x2a, GET_LANG: 0x2b, GET_FACE: 0x29,
    SYNC_TIME: 0x31, SLEEP: 0x32, PAST: 0x33, MESSAGE: 0x41, FIND: 0x61, SPO2: 0x6b, HEART: 0x6d, ADVANCED: 0xb9
  };
  const CHUNK = 20; // always a legal BLE write size, whatever MTU the iPad negotiated

  function buildPacket(version, cmd, payload) {
    payload = payload || [];
    const len = payload.length + 5;
    if (version === 1 && len > 255) throw new Error('Too long for this watch');
    const p = new Uint8Array(len);
    p[0] = 0xfe; p[1] = 0xea;
    p[2] = version === 1 ? 0x10 : 0x20 + (len >> 8);
    p[3] = len & 0xff;
    p[4] = cmd;
    p.set(payload, 5);
    return p;
  }

  function chunks(packet) {
    const out = [];
    for (let i = 0; i < packet.length; i += CHUNK) out.push(packet.slice(i, i + CHUNK));
    return out;
  }

  // Joins notification fragments back into packets. Returns {cmd, payload} when one completes, else null.
  class Reassembler {
    constructor() { this.reset(); }
    reset() { this.buf = null; this.pos = 0; this.last = 0; }
    push(frag, now) {
      now = now === undefined ? Date.now() : now;
      if (this.buf && now - this.last > 2000) this.reset(); // rest of the old packet never came
      this.last = now;
      if (!this.buf) {
        if (frag.length < 5 || frag[0] !== 0xfe || frag[1] !== 0xea) return null;
        const hi = frag[2] === 0x10 ? 0 : frag[2] - 0x20;
        const len = (hi << 8) | frag[3];
        if (hi < 0 || len < 5) return null;
        this.buf = new Uint8Array(len); this.pos = 0;
      }
      const n = Math.min(frag.length, this.buf.length - this.pos);
      this.buf.set(frag.subarray(0, n), this.pos);
      this.pos += n;
      if (this.pos < this.buf.length) return null;
      const done = { cmd: this.buf[4], payload: this.buf.slice(5) };
      this.reset();
      return done;
    }
  }

  // The watch keeps wall-clock time but labels it GMT+8.
  function encodeTime(d) {
    const s = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) / 1000 - 8 * 3600;
    return [(s >>> 24) & 255, (s >>> 16) & 255, (s >>> 8) & 255, s & 255, 8];
  }

  const u24 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  function decodeSteps(b) {
    if (b.length < 9) return null;
    return { steps: u24(b, 0), meters: u24(b, 3), kcal: u24(b, 6) };
  }

  const encodeGoal = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const decodeGoal = b => b.length < 4 ? null : (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0; // replies are the other way round

  // days: bitmask, 1=Sun 2=Mon ... 64=Sat, 0 = ring once
  function encodeAlarm(a, now) {
    let ym = 0, day = 0;
    if (a.days === 0) {
      const t = new Date(now || Date.now());
      const ring = new Date(t); ring.setHours(a.hour, a.minute, 0, 0);
      if (ring <= t) ring.setDate(ring.getDate() + 1);
      ym = ((ring.getFullYear() - 2015) << 4) + ring.getMonth() + 1;
      day = ring.getDate();
    }
    const repeat = a.days === 0 ? 0 : a.days === 127 ? 1 : 2;
    return [a.id, a.on ? 1 : 0, repeat, a.hour, a.minute, ym & 255, day, a.days];
  }
  function decodeAlarms(b) {
    if (b.length % 8 === 3 && b[0] === 0x15) b = b.slice(3);
    if (b.length % 8 !== 0) return null;
    const out = [];
    for (let i = 0; i < b.length; i += 8) {
      if (b[i + 3] > 23 || b[i + 4] > 59) continue;
      out.push({ id: b[i], on: b[i + 1] !== 0, hour: b[i + 3], minute: b[i + 4], days: b[i + 7] });
    }
    return out;
  }

  // [{type, h, m}...] -> minutes per stage. Each entry runs until the next one starts.
  function decodeSleep(b) {
    if (b.length < 6 || b.length % 3 !== 0) return null;
    const r = { awake: 0, light: 0, deep: 0, rem: 0 }, names = ['awake', 'light', 'deep', 'rem'];
    for (let i = 0; i + 5 < b.length; i += 3) {
      const mins = ((b[i + 4] * 60 + b[i + 5]) - (b[i + 1] * 60 + b[i + 2]) + 1440) % 1440;
      if (names[b[i]]) r[names[b[i]]] += mins;
    }
    r.total = r.light + r.deep + r.rem;
    r.start = b[1] * 60 + b[2];
    r.end = b[b.length - 2] * 60 + b[b.length - 1];
    return r.total > 0 && r.total <= 1080 ? r : null;
  }

  function encodeMessage(from, text) {
    const enc = new TextEncoder();
    const cut = (s, max) => { // trim to a byte count without splitting a character
      let out = '', n = 0;
      for (const ch of s) { const l = enc.encode(ch).length; if (n + l > max) break; out += ch; n += l; }
      return out;
    };
    return [11, ...enc.encode(cut(from, 32).replace(/:/g, ';') + ':' + cut(text, 200))];
  }

  const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join(' ');

  root.Moy = { CMD, CHUNK, buildPacket, chunks, Reassembler, encodeTime, decodeSteps, encodeGoal, decodeGoal, encodeAlarm, decodeAlarms, decodeSleep, encodeMessage, hex };
})(window);
