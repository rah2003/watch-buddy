// A pretend watch, loaded only with ?demo. Used for previewing the page and by the tests.
// ?demo=v2 (newer framing), v1 (older framing), mislabeled (claims older framing, speaks newer), silent (never answers), other (a different kind of watch), none (nothing picked, rejects with a string), picky (only filtered searches work), refuse (no search works)
(function () {
  'use strict';
  const mode = new URLSearchParams(location.search).get('demo') || 'v2';
  const speaks = mode === 'v1' ? 1 : 2;
  const uuid = n => typeof n === 'number' ? '0000' + n.toString(16).padStart(4, '0') + '-0000-1000-8000-00805f9b34fb' : n;
  const missing = m => Object.assign(new Error(m), { name: 'NotFoundError' });
  const S = window.demoWatch = { rx: [], commands: [], maxWrite: 0, steps: 6240, goal: 8000, clock: 0, units: 1, raise: 1, lang: 5, face: 2,
    alarms: [[0, 1, 2, 7, 0, 0, 0, 62], [1, 0, 1, 9, 30, 0, 0, 127], [2, 0, 1, 12, 0, 0, 0, 127]], mode };

  class Ch extends EventTarget {
    constructor(id, value, props) { super(); this.uuid = uuid(id); this._v = value; this.properties = Object.assign({ read: !!value }, props); this.on = false; }
    async readValue() { if (!this._v) throw new Error('not readable'); return new DataView(Uint8Array.from(this._v()).buffer); }
    async startNotifications() { this.on = true; return this; }
    async writeValueWithoutResponse(d) { await receive(new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d)); }
    emit(bytes) { if (!this.on || !gatt.connected) return; this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
  }
  const txt = s => () => [...new TextEncoder().encode(s)];
  const le3 = n => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
  const day = n => [...le3(n), ...le3(Math.round(n * 0.7)), ...le3(Math.round(n * 0.04))];
  const inCh = new Ch(0xfee3, null, { notify: true }), outCh = new Ch(0xfee2, null, { writeWithoutResponse: true });
  const stepCh = new Ch(0xfee1, () => day(S.steps), { notify: true });
  const services = {
    [uuid(0x180a)]: [new Ch(0x2a29, txt(mode === 'mislabeled' ? 'MOYOUNG' : speaks === 1 ? 'MOYOUNG' : 'MOYOUNG-V2')), new Ch(0x2a24, txt('TG08')), new Ch(0x2a28, txt('MOY-DEMO-1.0.0'))],
    [uuid(0x180f)]: [new Ch(0x2a19, () => [82], { notify: true })]
  };
  if (mode !== 'other') services[uuid(0xfeea)] = [stepCh, outCh, inCh];
  else services[uuid(0xfff0)] = [new Ch(0xfff1, null, { notify: true })];

  let buf = [];
  function reply(cmd, payload) {
    const len = payload.length + 5;
    const p = [0xfe, 0xea, speaks === 1 ? 16 : 32 + (len >> 8), len & 255, cmd, ...payload];
    setTimeout(() => { for (let i = 0; i < p.length; i += 20) inCh.emit(p.slice(i, i + 20)); }, 15);
  }
  async function receive(b) {
    if (!gatt.connected) throw new Error('disconnected');
    S.maxWrite = Math.max(S.maxWrite, b.length);
    buf.push(...b);
    if (buf[0] !== 0xfe || buf[1] !== 0xea) { buf = []; return; }
    const v = buf[2] === 16 ? 1 : 2, len = v === 1 ? buf[3] : ((buf[2] - 32) << 8) | buf[3];
    if (buf.length < len) return;
    const pkt = buf.slice(0, len); buf = [];
    S.rx.push(pkt);
    if (mode === 'silent' || v !== speaks) return;
    const cmd = pkt[4], a = pkt.slice(5);
    S.commands.push({ cmd, args: a });
    if (cmd === 0x26) reply(cmd, [S.goal & 255, (S.goal >> 8) & 255, 0, 0]);
    if (cmd === 0x16) S.goal = (a[2] << 8) | a[3];
    if (cmd === 0x27) reply(cmd, [S.clock]);
    if (cmd === 0x17) S.clock = a[0];
    if (cmd === 0x2a) reply(cmd, [S.units]);
    if (cmd === 0x1a) S.units = a[0];
    if (cmd === 0x28) reply(cmd, [S.raise]);
    if (cmd === 0x18) S.raise = a[0];
    if (cmd === 0x29) reply(cmd, [S.face]);
    if (cmd === 0x19 && a[0] >= 1 && a[0] <= 7) S.face = a[0]; // this pretend watch has 7 faces
    if (cmd === 0x81 || cmd === 0x82) reply(cmd, [5, 40, 1, 164]);
    if (cmd === 0x83) reply(cmd, [60, 100, 9, 18]);
    if (cmd === 0xa4 || cmd === 0x2d) reply(cmd, [0]);
    if (cmd === 0x37) reply(cmd, new Array(72).fill(0));
    if (cmd === 0xb9 && a[0] === 0x11) reply(cmd, [0x11, 3, 0, 40]);
    if (cmd === 0x2b) reply(cmd, [S.lang, 0xff, 0x0f, 0, 0]);
    if (cmd === 0x1b) S.lang = a[0];
    if (cmd === 0x21) reply(cmd, S.alarms.flat());
    if (cmd === 0x11) S.alarms[a[0]] = a;
    if (cmd === 0x33 && a[0] < 3) reply(cmd, [a[0], ...day(a[0] === 1 ? 9120 : 5410)]);
    if (cmd === 0x32) reply(cmd, [1, 21, 10, 2, 22, 0, 1, 23, 40, 3, 2, 15, 1, 3, 5, 2, 4, 20, 1, 5, 30, 0, 6, 45]);
    if (cmd === 0x6d && a[0] === 0) setTimeout(() => reply(cmd, [84]), 700);
    if (cmd === 0x6b && a[0] === 0) setTimeout(() => reply(cmd, [98]), 700);
  }
  const svc = (id, chars) => ({ uuid: id, async getCharacteristics() { return chars; },
    async getCharacteristic(c) { const f = chars.find(x => x.uuid === uuid(c)); if (!f) throw missing('no characteristic'); return f; } });
  const device = new EventTarget();
  const gatt = { connected: false, async connect() { gatt.connected = true; return gatt; },
    disconnect() { if (!gatt.connected) return; gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
    async getPrimaryServices() { return Object.keys(services).map(k => svc(k, services[k])); },
    async getPrimaryService(id) { const k = uuid(id); if (!services[k]) throw missing('no service'); return svc(k, services[k]); } };
  device.name = 'TG08'; device.gatt = gatt;
  S.walk = n => { S.steps += n; stepCh.emit(day(S.steps)); };
  S.turnFace = n => { S.face = n; reply(0x29, [n]); };
  S.drop = () => gatt.disconnect();
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { async requestDevice(o) { S.request = o; (S.requests = S.requests || []).push(o); if (mode === 'none') { await new Promise(r => setTimeout(r, 1100)); throw 'User cancelled'; } if (mode === 'refuse' || (mode === 'picky' && o.acceptAllDevices)) throw mode === 'refuse' ? {} : undefined; return device; } } });
})();
