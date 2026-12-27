(function () {
  'use strict';
  const { CMD } = Moy, $ = id => document.getElementById(id);
  const BUILD = '2026-12-26d';
  const DEMO = new URLSearchParams(location.search).has('demo');

  // ---------- saved on this iPad only ----------
  const KEY = DEMO ? 'watch-buddy-demo' : 'watch-buddy';
  const store = Object.assign({ name: '', goal: 8000, units: 1, clock: 0, raise: null, lang: null, noFace: [], days: {}, sleep: null, heart: null, spo2: null, body: null }, load());
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
  function save() {
    const keep = Object.keys(store.days).sort().slice(-60);
    store.days = Object.fromEntries(keep.map(k => [k, store.days[k]]));
    try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* storage off: still works for this visit */ }
  }
  const dayKey = (ago = 0) => { const d = new Date(); d.setDate(d.getDate() - ago); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  // ---------- log for troubleshooting ----------
  const log = [], info = {};
  function note(s) { log.push(new Date().toTimeString().slice(0, 8) + ' ' + s); if (log.length > 400) log.shift(); if ($('details').open) renderDetails(); }

  // ---------- Bluetooth ----------
  let device = null, link = null, version = 2, alarms = [], userLeft = false, busy = false;
  let state = 'off'; // off | connecting | on | mute | foreign

  // Full-length ids everywhere: Bluefy is not Chrome, and short numbers are one more thing it could trip on.
  const U = n => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
  const CORE = [0xfeea, 0x180a, 0x180f, 0x180d].map(U);
  const EXTRA = [...CORE, ...[0xfee7, 0xfff0, 0xffd0, 0xae00, 0x55ff, 0x56ff].map(U), '6e400001-b5a3-f393-e0a9-e50e24dcca9e'];
  const SEARCHES = [
    ['all, many services', { acceptAllDevices: true, optionalServices: EXTRA }],
    ['all, core services', { acceptAllDevices: true, optionalServices: CORE }],
    ['by service', { filters: [{ services: [U(0xfeea)] }], optionalServices: CORE }],
    ['by name', { filters: [{ namePrefix: 'TG' }], optionalServices: CORE }],
    ['all, nothing else', { acceptAllDevices: true }]
  ];
  // Bluefy can reject with a plain string or an odd object instead of an Error.
  function explain(e) {
    if (e == null) return 'no reason given';
    if (typeof e !== 'object') return String(e);
    const t = [e.name, e.message].filter(Boolean).join(': ');
    if (t) return t;
    try { const j = JSON.stringify(e); if (j && j !== '{}') return j; } catch { /* fall through */ }
    return String(e);
  }
  // Runs one search. A refusal in under a second means no list was ever shown, so move on to the next kind.
  async function pick(from) {
    const tried = [];
    for (let i = from; i < SEARCHES.length; i++) {
      const [label, options] = SEARCHES[i], t0 = Date.now();
      note('search ' + (i + 1) + ' (' + label + ')');
      try { const d = await navigator.bluetooth.requestDevice(options); if (!d) throw 'returned nothing'; return { device: d }; }
      catch (e) {
        const ms = Date.now() - t0, line = `Search ${i + 1} (${label}): ${explain(e)}, after ${(ms / 1000).toFixed(1)} s`;
        note(line); tried.push(line);
        if (ms >= 1000) return { tried, next: (i + 1) % SEARCHES.length, shown: true };
      }
    }
    return { tried, next: 0, shown: false };
  }
  let nextSearch = 0;

  async function connect(pickAgain) {
    if (busy) return;
    if (!navigator.bluetooth) { $('nobt').hidden = false; $('nobt').scrollIntoView({ behavior: 'smooth' }); return; }
    if (pickAgain || !device) {
      say('Pick TG08 from the list. It can take a few seconds to appear.');
      busy = true;
      const r = await pick(nextSearch).finally(() => { busy = false; });
      if (!r.device) {
        nextSearch = r.next;
        $('tried').textContent = r.tried.join('\n');
        say(r.shown ? 'No watch picked. Search again looks a different way.' : 'This browser refused every search.');
        help(true);
        return;
      }
      nextSearch = 0; device = r.device;
      help(false);
      device.removeEventListener('gattserverdisconnected', dropped);
      device.addEventListener('gattserverdisconnected', dropped);
    }
    userLeft = false;
    await open();
  }

  function help(show) { $('nofind').hidden = !show; }

  async function open() {
    busy = true; setState('connecting'); say('Connecting. Keep the watch close.');
    try {
      const server = await device.gatt.connect();
      note('connected to ' + (device.name || 'unnamed'));
      await start(server);
      return true;
    } catch (e) {
      note('connect failed: ' + explain(e)); $('tried').textContent = 'Connecting: ' + explain(e);
      setState('off'); say('Could not connect. Wake the watch, hold it near the iPad and try again.');
      return false;
    } finally { busy = false; }
  }

  async function start(server) {
    closeLink();
    const s = link = { server, off: [], queue: Promise.resolve(), waiters: [], heard: false, out: null, steps: null, battery: null };
    const text = async (svc, c) => { try { const v = await (await svc.getCharacteristic(U(c))).readValue(); return new TextDecoder().decode(v).replace(/\0/g, '').trim(); } catch { return ''; } };
    try { info.services = (await server.getPrimaryServices()).map(x => x.uuid); } catch (e) { info.services = ['could not list: ' + explain(e)]; }
    info.name = device.name || '';
    try {
      const di = await server.getPrimaryService(U(0x180a));
      info.maker = await text(di, 0x2a29); info.model = await text(di, 0x2a24); info.firmware = await text(di, 0x2a28) || await text(di, 0x2a26);
    } catch { info.maker = info.model = info.firmware = ''; }
    note('maker=' + info.maker + ' model=' + info.model + ' fw=' + info.firmware);

    let svc;
    try { svc = await server.getPrimaryService(U(0xfeea)); } catch { setState('foreign'); say(''); renderDetails(); return; }
    const inn = await svc.getCharacteristic(U(0xfee3));
    s.out = await svc.getCharacteristic(U(0xfee2));
    const join = new Moy.Reassembler();
    await listen(s, inn, v => {
      note('< ' + Moy.hex(v));
      const p = join.push(v);
      if (p) { s.heard = true; s.waiters.splice(0).forEach(f => f()); handle(p.cmd, p.payload); }
    });
    try { s.steps = await svc.getCharacteristic(U(0xfee1)); await listen(s, s.steps, v => gotSteps(0, v)); } catch (e) { note('steps: ' + explain(e)); }
    try { s.battery = await (await server.getPrimaryService(U(0x180f))).getCharacteristic(U(0x2a19)); await listen(s, s.battery, gotBattery); } catch (e) { note('battery: ' + explain(e)); }
    try { const hr = await (await server.getPrimaryService(U(0x180d))).getCharacteristic(U(0x2a37)); await listen(s, hr, v => { const bpm = v[0] & 1 ? v[1] | (v[2] << 8) : v[1]; if (measuring === 'heart') gotReading('heart', bpm); }); } catch { /* most of these watches do not use it */ }

    // Two header styles exist. Start with the one the watch claims, and try the other if it stays quiet.
    version = /V2/i.test(info.maker) ? 2 : /^MOYOUNG/i.test(info.maker) ? 1 : 2;
    if (!await answers(s)) { version = 3 - version; note('no answer, trying framing v' + version); await answers(s); }
    if (link !== s) return;
    if (!s.heard) { setState('mute'); say(''); renderDetails(); return; }
    info.framing = 'v' + version;
    setState('on'); say('');
    await send(CMD.SYNC_TIME, Moy.encodeTime(new Date()));
    for (const c of [CMD.GET_CLOCK, CMD.GET_UNITS, CMD.GET_RAISE, CMD.GET_LANG, CMD.GET_FACE, CMD.GET_ALARMS]) await send(c);
    await refresh();
  }

  async function listen(s, ch, fn) {
    const h = e => fn(new Uint8Array(e.target.value.buffer, e.target.value.byteOffset, e.target.value.byteLength));
    ch.addEventListener('characteristicvaluechanged', h);
    s.off.push(() => ch.removeEventListener('characteristicvaluechanged', h));
    await ch.startNotifications();
  }
  async function answers(s) {
    const heard = new Promise(r => { s.waiters.push(() => r(true)); setTimeout(() => r(s.heard), 2500); });
    try { await send(CMD.GET_GOAL); } catch (e) { note('write: ' + explain(e)); }
    return heard;
  }

  function send(cmd, payload) {
    const s = link;
    if (!s || !s.out) return Promise.reject(new Error('not connected'));
    const packet = Moy.buildPacket(version, cmd, payload || []);
    note('> ' + (cmd === CMD.MESSAGE ? `41 (message, ${payload.length} bytes, text not logged)` : Moy.hex(packet)));
    const job = s.queue.then(async () => {
      for (const c of Moy.chunks(packet)) {
        if (s.out.writeValueWithoutResponse && s.out.properties.writeWithoutResponse) await s.out.writeValueWithoutResponse(c);
        else if (s.out.writeValueWithResponse) await s.out.writeValueWithResponse(c);
        else await s.out.writeValue(c);
      }
    });
    s.queue = job.catch(() => {}); // one failed write must not block the next
    return job;
  }

  async function refresh() {
    const s = link; if (!s || state !== 'on') return;
    try { if (s.steps) gotSteps(0, bytes(await s.steps.readValue())); } catch (e) { note('read steps: ' + explain(e)); }
    try { if (s.battery) gotBattery(bytes(await s.battery.readValue())); } catch (e) { note('read battery: ' + explain(e)); }
    try { await send(CMD.PAST, [1]); await send(CMD.PAST, [2]); await send(CMD.SLEEP); } catch (e) { note('sync: ' + explain(e)); }
  }
  const bytes = v => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

  function closeLink() { if (link) { link.off.forEach(f => f()); link = null; } stopMeasuring(); }
  async function dropped() {
    note('disconnected'); closeLink(); alarms = []; face = null; setState('off');
    if (userLeft || busy) return;
    for (const wait of [1500, 4000, 8000]) {
      say('Lost the watch. Looking for it again.');
      await new Promise(r => setTimeout(r, wait));
      if (userLeft || busy || link) return;
      if (await open()) return;
    }
    say('The watch is out of reach. Bring it close and tap Connect.');
  }

  // ---------- things the watch tells us ----------
  function handle(cmd, b) {
    if (cmd === CMD.GET_GOAL) { const g = Moy.decodeGoal(b); if (g) store.goal = g; }
    else if (cmd === CMD.GET_CLOCK && b.length) store.clock = b[0];
    else if (cmd === CMD.GET_UNITS && b.length) store.units = b[0];
    else if (cmd === CMD.GET_RAISE && b.length) store.raise = b[0];
    else if (cmd === CMD.GET_LANG && b.length) { store.lang = b[0]; if ($('settings').open) $('s-lang').value = b[0]; }
    else if (cmd === CMD.GET_FACE && b.length) { face = b[0]; faceHeard.splice(0).forEach(f => f(face)); return renderFaces(); } // also sent when the face is changed on the watch
    else if (cmd === CMD.HEART) return gotReading('heart', b[0]);
    else if (cmd === CMD.SPO2) return gotReading('spo2', b[0]);
    else if (cmd === CMD.PAST && (b[0] === 1 || b[0] === 2)) return gotSteps(b[0], b.slice(1));
    else if (cmd === CMD.SLEEP) { const s = Moy.decodeSleep(b); if (s) store.sleep = Object.assign(s, { day: dayKey() }); }
    else if (cmd === CMD.GET_ALARMS || (cmd === CMD.ADVANCED && b[0] === 0x15)) {
      const a = Moy.decodeAlarms(b);
      if (a) { alarms = a; if (cmd === CMD.ADVANCED && link) link.newAlarms = true; renderAlarms(); }
      return;
    } else return;
    save(); render();
  }
  function gotSteps(ago, b) { const d = Moy.decodeSteps(b); if (!d || d.steps > 200000) return; store.days[dayKey(ago)] = d; save(); render(); }
  function gotBattery(b) { const v = b[0]; info.battery = v > 100 ? v - 100 : v; info.charging = v > 100; render(); }

  // ---------- measuring ----------
  let measuring = null, timer = null;
  const RANGE = { heart: [30, 230], spo2: [70, 100] };
  async function measure(kind) {
    if (state !== 'on') return say('Connect the watch first.');
    if (measuring) return;
    measuring = kind; render(); say('Measuring. Keep the watch snug and your arm still for about 30 seconds.');
    timer = setTimeout(() => { const k = measuring; stopMeasuring(true); render(); if (k) say('No reading this time. Tighten the strap a little and try again.'); }, 75000);
    try { await send(kind === 'heart' ? CMD.HEART : CMD.SPO2, [0]); } catch (e) { note(explain(e)); stopMeasuring(); render(); say('The watch did not hear that. Try again.'); }
  }
  function stopMeasuring(tell) {
    const k = measuring; clearTimeout(timer); measuring = null;
    if (k && tell && link) send(k === 'heart' ? CMD.HEART : CMD.SPO2, [255]).catch(() => {});
  }
  function gotReading(kind, v) {
    if (!(v >= RANGE[kind][0] && v <= RANGE[kind][1])) { note('ignored ' + kind + ' value ' + v); return; }
    store[kind] = { v, at: Date.now() }; save();
    if (measuring === kind) { stopMeasuring(true); say(''); }
    render();
  }

  // ---------- drawing ----------
  let talkTimer;
  function say(t, ms) { clearTimeout(talkTimer); $('say').textContent = t; if (ms) talkTimer = setTimeout(() => { $('say').textContent = ''; }, ms); }
  function setState(s) { state = s; render(); renderAlarms(); renderFaces(); }
  const miles = () => store.units === 1;
  const dist = m => miles() ? (m / 1609.34).toFixed(1) : (m / 1000).toFixed(1);
  const clock = (h, m) => store.clock === 1 ? `${h}:${String(m).padStart(2, '0')}` : `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  const when = t => { const d = new Date(t), today = d.toDateString() === new Date().toDateString(); return (today ? 'Today ' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ') + clock(d.getHours(), d.getMinutes()); };
  const hm = m => `${Math.floor(m / 60)} h ${m % 60} min`;

  function render() {
    const on = state === 'on', t = store.days[dayKey()] || null;
    document.body.dataset.state = state;
    $('hello').textContent = store.name ? `Hi, ${store.name}` : 'Watch Buddy';
    $('connect').textContent = { off: 'Connect watch', connecting: 'Connecting', on: 'Disconnect', mute: 'Disconnect', foreign: 'Disconnect' }[state];
    $('connect').disabled = state === 'connecting';
    $('pickall').hidden = on || state === 'connecting';
    $('status').textContent = on ? 'Connected' + (info.battery != null ? `, battery ${info.battery}%${info.charging ? ' and charging' : ''}` : '') : state === 'connecting' ? 'Connecting' : 'Not connected';
    $('foreign').hidden = state !== 'foreign'; $('mute').hidden = state !== 'mute';
    $('steps').textContent = t ? t.steps.toLocaleString() : '0';
    $('goalline').textContent = t && t.steps >= store.goal ? 'Goal reached' : `of ${store.goal.toLocaleString()}`;
    $('track').style.strokeDashoffset = String(100 - Math.min(100, t ? t.steps / store.goal * 100 : 0));
    $('dist').textContent = t ? dist(t.meters) : '0.0'; $('distu').textContent = miles() ? 'miles' : 'km';
    $('kcal').textContent = t ? t.kcal.toLocaleString() : '0';
    for (const k of ['heart', 'spo2']) {
      const r = store[k];
      $(k).textContent = measuring === k ? '...' : r ? r.v : '--';
      $(k + 'when').textContent = measuring === k ? 'Measuring' : r ? when(r.at) : 'Not measured yet';
      $(k + 'btn').disabled = !on || !!measuring;
    }
    for (const id of ['find', 'sendmsg', 'saveset', 'sync']) $(id).disabled = !on;
    renderWeek(); renderSleep();
  }
  function renderWeek() {
    const list = [...Array(7)].map((_, i) => ({ ago: 6 - i, d: store.days[dayKey(6 - i)] }));
    const top = Math.max(store.goal, ...list.map(x => x.d ? x.d.steps : 0));
    $('week').replaceChildren(...list.map(({ ago, d }) => {
      const date = new Date(); date.setDate(date.getDate() - ago);
      const li = document.createElement('li'), bar = document.createElement('i'), n = document.createElement('b'), l = document.createElement('span');
      n.textContent = d ? d.steps.toLocaleString() : ''; l.textContent = ago ? date.toLocaleDateString(undefined, { weekday: 'short' }) : 'Today';
      bar.style.height = d ? Math.max(3, d.steps / top * 100) + '%' : '0'; if (d && d.steps >= store.goal) bar.className = 'met';
      const box = document.createElement('div'); box.append(bar); li.append(n, box, l);
      return li;
    }));
  }
  function renderSleep() {
    const s = store.sleep, fresh = s && s.day === dayKey();
    $('sleeptotal').textContent = fresh ? hm(s.total) : 'No sleep recorded';
    $('sleepnote').textContent = fresh ? `${clock(Math.floor(s.start / 60), s.start % 60)} to ${clock(Math.floor(s.end / 60), s.end % 60)}` : 'Wear the watch to bed, then connect in the morning.';
    $('sleepbar').hidden = $('sleepkey').hidden = !fresh;
    if (fresh) for (const k of ['deep', 'light', 'rem', 'awake']) { $('sl-' + k).style.flexGrow = s[k]; $('sl-' + k).hidden = !s[k]; $('k-' + k).textContent = hm(s[k]); }
  }
  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'], FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  // ---------- watch faces ----------
  let face = null, faceBusy = false; const faceHeard = [];
  function renderFaces() {
    const list = [...Array(11)].map((_, i) => i + 1);
    if (face != null && !list.includes(face)) list.push(face); // one added from elsewhere
    $('facenow').textContent = state !== 'on' ? 'Connect the watch to change its face.' : face == null ? 'Tap a number and watch it change.' : `Showing face ${face}. Tap a number to change it.`;
    $('faces').replaceChildren(...list.map(n => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: n, disabled: state !== 'on' || faceBusy || store.noFace.includes(n) });
      b.setAttribute('aria-label', 'Watch face ' + n); b.setAttribute('aria-pressed', String(n === face));
      b.onclick = () => setFace(n);
      return b;
    }));
  }
  async function setFace(n) {
    if (faceBusy) return;
    faceBusy = true; renderFaces();
    try {
      await send(CMD.SET_FACE, [n]);
      await new Promise(r => setTimeout(r, 600)); // let it redraw before asking what it shows
      const answer = new Promise(r => { faceHeard.push(r); setTimeout(() => r(null), 2500); });
      await send(CMD.GET_FACE);
      const got = await answer;
      if (got === n) say(`Face ${n} is on the watch.`, 3000);
      else if (got === null) say('Sent. Check the watch to see if it changed.', 4000);
      else { store.noFace = [...new Set([...store.noFace, n])]; save(); say(`This watch has no face ${n}.`, 4000); }
    } catch (e) { note(explain(e)); say('The watch did not hear that. Try again.'); }
    faceBusy = false; renderFaces();
  }
  function renderAlarms() {
    const box = $('alarms');
    if (state !== 'on') { box.replaceChildren(Object.assign(document.createElement('p'), { className: 'quiet', textContent: 'Connect the watch to see its alarms.' })); return; }
    const rows = [0, 1, 2].map(id => alarms.find(a => a.id === id) || { id, on: false, hour: 7, minute: 0, days: 0 });
    alarms.filter(a => a.id > 2).forEach(a => rows.push(a));
    box.replaceChildren(...rows.map(a => {
      const row = document.createElement('div'); row.className = 'alarm';
      const time = Object.assign(document.createElement('input'), { type: 'time', value: `${String(a.hour).padStart(2, '0')}:${String(a.minute).padStart(2, '0')}` });
      time.setAttribute('aria-label', `Alarm ${a.id + 1} time`);
      const days = document.createElement('div'); days.className = 'days';
      DAYS.forEach((d, i) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', textContent: d });
        b.setAttribute('aria-label', FULL[i]); b.setAttribute('aria-pressed', String(!!(a.days & (1 << i))));
        b.onclick = () => { a.days ^= 1 << i; put(); }; days.append(b);
      });
      const sw = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'switch', checked: a.on });
      sw.setAttribute('role', 'switch'); sw.setAttribute('aria-label', `Alarm ${a.id + 1} on`);
      const put = () => saveAlarm(a);
      time.onchange = () => { if (!time.value) return; [a.hour, a.minute] = time.value.split(':').map(Number); a.on = true; put(); };
      sw.onchange = () => { a.on = sw.checked; put(); };
      const label = Object.assign(document.createElement('small'), { textContent: a.days === 0 ? 'Rings once' : a.days === 127 ? 'Every day' : 'On these days' });
      row.append(time, days, label, sw);
      return row;
    }));
  }
  async function saveAlarm(a) {
    if (!alarms.includes(a)) alarms.push(a);
    renderAlarms();
    const p = Moy.encodeAlarm(a);
    try {
      if (!(link && link.newAlarms)) await send(CMD.SET_ALARM, p);
      await send(CMD.ADVANCED, [0x05, 0x00, ...p]);
      say('Alarm sent to the watch.', 3000);
    } catch (e) { note(explain(e)); say('The alarm did not reach the watch. Try again.'); }
  }
  function report() {
    return [`Watch Buddy report${DEMO ? ' (DEMO)' : ''}`, `page: ${BUILD}`, `state: ${state}`, `browser: ${navigator.userAgent}`, `bluetooth features: ${['getAvailability', 'getDevices', 'requestLEScan'].filter(k => navigator.bluetooth && typeof navigator.bluetooth[k] === 'function').join(', ') || 'basic'}`,
      ...['name', 'maker', 'model', 'firmware', 'framing', 'battery'].map(k => `${k}: ${info[k] ?? ''}`), `services: ${(info.services || []).join(', ')}`, '', ...log].join('\n');
  }
  function renderDetails() { $('report').textContent = report(); }

  // ---------- controls ----------
  $('connect').onclick = () => { if (link) { userLeft = true; device.gatt.disconnect(); say(''); } else connect(false); };
  $('pickall').onclick = () => { help(true); $('nofind').scrollIntoView({ behavior: 'smooth' }); };
  $('again').onclick = () => connect(true);
  $('heartbtn').onclick = () => measure('heart'); $('spo2btn').onclick = () => measure('spo2');
  $('find').onclick = async () => { try { await send(CMD.FIND); say('Listen for the buzz.', 4000); } catch { say('The watch did not hear that. Try again.'); } };
  $('sync').onclick = async () => { await refresh(); say('Up to date.', 2500); };
  $('msgform').onsubmit = async e => {
    e.preventDefault(); const t = $('msg').value.trim(); if (!t) return;
    try { await send(CMD.MESSAGE, Moy.encodeMessage(store.name || 'Watch Buddy', t)); $('msg').value = ''; say('Message sent to the watch.', 3000); } catch (x) { note(explain(x)); say('The message did not go through. Try again.'); }
  };
  $('settings').addEventListener('toggle', () => { if ($('settings').open) fillSettings(); });
  function fillSettings() {
    $('s-name').value = store.name; $('s-goal').value = store.goal; $('s-units').value = store.units; $('s-clock').value = store.clock; $('s-raise').checked = store.raise !== 0; $('s-lang').value = store.lang ?? '';
    const b = store.body || {}; for (const k of ['ft', 'in', 'lb', 'age', 'sex']) $('s-' + k).value = b[k] ?? '';
  }
  $('s-name').oninput = () => { store.name = $('s-name').value.trim(); save(); render(); }; // works without a watch
  $('setform').onsubmit = async e => {
    e.preventDefault();
    store.goal = Math.min(60000, Math.max(500, Math.round(+$('s-goal').value) || 8000));
    store.units = +$('s-units').value; store.clock = +$('s-clock').value; store.raise = $('s-raise').checked ? 1 : 0;
    const b = {}; for (const k of ['ft', 'in', 'lb', 'age', 'sex']) b[k] = $('s-' + k).value === '' ? null : +$('s-' + k).value;
    store.body = b; save(); render();
    try {
      await send(CMD.SET_GOAL, Moy.encodeGoal(store.goal)); await send(CMD.SET_UNITS, [store.units]);
      await send(CMD.SET_CLOCK, [store.clock]); await send(CMD.SET_RAISE, [store.raise]);
      const lang = $('s-lang').value; if (lang !== '' && +lang !== store.lang) { await send(CMD.SET_LANG, [+lang]); store.lang = +lang; save(); }
      if (b.ft && b.lb && b.age && b.sex !== null) await send(CMD.SET_USER, [Math.round((b.ft * 12 + (b.in || 0)) * 2.54), Math.round(b.lb * 0.45359), b.age, b.sex].map(x => Math.min(255, x)));
      renderAlarms(); say('Saved to the watch.', 3000);
    } catch (x) { note(explain(x)); say('Some settings did not reach the watch. Try again.'); }
  };
  $('details').addEventListener('toggle', renderDetails);
  $('copy').onclick = async () => {
    renderDetails();
    try { await navigator.clipboard.writeText(report()); say('Report copied.', 3000); }
    catch { const r = document.createRange(); r.selectNodeContents($('report')); getSelection().removeAllRanges(); getSelection().addRange(r); $('details').open = true; say('Report selected. Tap Copy in the menu.'); }
  };
  for (const b of document.querySelectorAll('[data-report]')) b.onclick = () => $('copy').click();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); refresh(); } });

  $('demo').hidden = !DEMO; $('nobt').hidden = !!navigator.bluetooth;
  render(); renderAlarms(); renderFaces();
})();
