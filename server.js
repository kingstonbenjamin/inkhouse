#!/usr/bin/env node
// Inkhouse proxy: serves the e-ink panel and talks to Home Assistant for it.
// The panel never sees the HA token; it can only read the entities in config.json
// and only perform the actions config.json allows. No dependencies (Node 22+).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ROOT = __dirname;
const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const HA_URL = env('HA_URL', 'http://homeassistant.local:8123').replace(/\/$/, '');
const HA_TOKEN = env('HA_TOKEN', '');
const PORT = +env('PORT', 8190);
const DRY_RUN = env('DRY_RUN', '0') === '1';
const CONFIG_PATH = env('CONFIG', path.join(ROOT, 'config.json'));
const PANEL_KEY = env('PANEL_KEY', '');
const ALLOWED_HOSTS = env('ALLOWED_HOSTS', '').split(',').map((s) => s.trim()).filter(Boolean);

if (!HA_TOKEN) { console.error('HA_TOKEN is missing. Set it in the environment (never in config.json).'); process.exit(1); }

// WHY: no config yet = first run, so open the setup page instead of failing; once a config exists the page stays closed unless SETUP=1
const hasConfig = fs.existsSync(CONFIG_PATH);
const setupOpen = !hasConfig || env('SETUP', '0') === '1';
const config = hasConfig ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
const control = config.control || {};
// WHY: the read set is everything the UI shows plus everything it may control, so state for a button is always present
const readSet = new Set([...(config.read || []), ...Object.keys(control)]);
// Optional: HA helpers the Kindle's launcher script obeys (settings and buttons set from HA), name -> entity
const kindleCmd = config.kindle || {};
for (const e of Object.values(kindleCmd)) readSet.add(e);

// Only these attributes are sent to the panel, per domain; the rest of HA's state stays on the server
const ATTRS = {
  climate: ['temperature', 'current_temperature', 'fan_mode', 'hvac_action', 'min_temp', 'max_temp', 'target_temp_step', 'hvac_modes', 'fan_modes'],
  select: ['options'],
  vacuum: ['battery_level'],
  sensor: ['unit_of_measurement'],
  weather: ['temperature', 'humidity'],
  number: ['min', 'max', 'step'],
};

// ---------- State cache ----------
const cache = {};          // entity_id -> { s, a, c }
let version = 0;
let haOnline = false;
let lastSync = 0;
let waiters = [];          // long-poll requests waiting for a change

function slim(st) {
  const domain = st.entity_id.split('.')[0];
  const a = {};
  for (const k of ATTRS[domain] || []) if (st.attributes && st.attributes[k] !== undefined) a[k] = st.attributes[k];
  return { s: st.state, a, c: Date.parse(st.last_changed) / 1000 | 0 };
}

function bump() {
  version++;
  lastSync = Date.now();
  const w = waiters; waiters = [];
  for (const fn of w) fn();
}

let haTimeZone = 'UTC';
// Minutes ahead of UTC for HA's time zone right now (handles DST where it exists)
function tzOffset() {
  const d = new Date();
  const local = new Date(d.toLocaleString('en-US', { timeZone: haTimeZone }));
  const utc = new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local - utc) / 60000);
}

let kindle = null;   // { b: battery %, c: charging 0/1, at: epoch s } reported by the Kindle's launcher script

function snapshot() {
  return { v: version, ok: haOnline, at: lastSync / 1000 | 0, tz: tzOffset(), dry: DRY_RUN, kindle, e: cache };
}

// ---------- Home Assistant websocket ----------
let ws = null, msgId = 0, pending = new Map(), retry = 1000;

function haSend(payload) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1 || !haOnline) return reject(new Error('Home Assistant is not connected'));
    const id = ++msgId;
    const t = setTimeout(() => { pending.delete(id); reject(new Error('Home Assistant did not answer')); }, 10000);
    pending.set(id, { resolve, reject, t });
    ws.send(JSON.stringify({ id, ...payload }));
  });
}

let watchdog = null;
// WHY: a handshake that hangs (HA restarting) or a half-open socket never fires 'close', so the old retry never ran; drop the socket ourselves and start again
function dropAndRetry(sock, why) {
  if (sock !== ws) return;
  console.warn('HA link stuck (' + why + '), reconnecting');
  ws = null;
  try { sock.close(); } catch (_) {}
  onClosed();
}

function onClosed() {
  clearInterval(watchdog); watchdog = null;
  if (haOnline) console.warn('HA connection lost, retrying');
  haOnline = false;
  for (const p of pending.values()) { clearTimeout(p.t); p.reject(new Error('Home Assistant disconnected')); }
  pending.clear();
  bump();
  setTimeout(connect, retry); retry = Math.min(retry * 2, 30000);
}

function connect() {
  const sock = ws = new WebSocket(HA_URL.replace(/^http/, 'ws') + '/api/websocket');
  const started = Date.now();
  clearInterval(watchdog);
  watchdog = setInterval(() => {
    if (sock !== ws) return clearInterval(watchdog);
    if (!haOnline) { if (Date.now() - started > 20000) dropAndRetry(sock, 'no login after 20 s'); return; }
    haSend({ type: 'ping' }).catch(() => dropAndRetry(sock, 'ping unanswered'));
  }, 30000);
  ws.addEventListener('message', async (ev) => {
    if (sock !== ws) return;
    const m = JSON.parse(ev.data);
    if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: HA_TOKEN }));
    else if (m.type === 'auth_invalid') { console.error('HA rejected the token:', m.message); process.exit(1); }
    else if (m.type === 'auth_ok') {
      haOnline = true; retry = 1000;
      try {
        const haConfig = await haSend({ type: 'get_config' });
        if (haConfig && haConfig.time_zone) haTimeZone = haConfig.time_zone;
        const states = await haSend({ type: 'get_states' });
        for (const st of states) if (readSet.has(st.entity_id)) cache[st.entity_id] = slim(st);
        const missing = [...readSet].filter((id) => !cache[id]);
        if (missing.length) console.warn('Not found in HA (check config.json):', missing.join(', '));
        await haSend({ type: 'subscribe_events', event_type: 'state_changed' });
        console.log(`HA connected, ${Object.keys(cache).length} entities cached`);
        bump();
      } catch (e) { console.error('HA setup failed:', e.message); ws.close(); }
    } else if (m.type === 'result' || m.type === 'pong') {
      // WHY: HA answers a ping with type 'pong', not 'result'; without this every ping looked unanswered and the link was dropped every ~40 s
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id); clearTimeout(p.t);
      m.type === 'pong' || m.success ? p.resolve(m.result) : p.reject(new Error(m.error && m.error.message || 'HA error'));
    } else if (m.type === 'event' && m.event && m.event.event_type === 'state_changed') {
      const d = m.event.data;
      if (!readSet.has(d.entity_id)) return;
      // WHY: HA sends no new state when an entity is removed (the vacuum app's shortcut does this while the robot's cloud link is down), so mark it unavailable
      const next = d.new_state ? slim(d.new_state) : { s: 'unavailable', a: {}, c: Date.now() / 1000 | 0 };
      const prev = cache[d.entity_id];
      // WHY: HA fires state_changed for attribute noise too; only wake the panel when what it shows changed
      if (prev && prev.s === next.s && JSON.stringify(prev.a) === JSON.stringify(next.a)) return;
      cache[d.entity_id] = next;
      bump();
    }
  });
  ws.addEventListener('close', () => { if (sock === ws) { ws = null; onClosed(); } });
  ws.addEventListener('error', () => {});
}

// ---------- Actions ----------
// Each verb maps to one HA service call. The panel sends { e, do, v }.
const VERBS = {
  power:       (e, v) => [e.split('.')[0], v ? 'turn_on' : 'turn_off', {}],
  temperature: (e, v) => ['climate', 'set_temperature', { temperature: clampTemp(e, v) }],
  hvac_mode:   (e, v) => ['climate', 'set_hvac_mode', { hvac_mode: String(v) }],
  fan_mode:    (e, v) => ['climate', 'set_fan_mode', { fan_mode: String(v) }],
  lock:        () => ['lock', 'lock', {}],
  unlock:      () => ['lock', 'unlock', {}],
  start:       () => ['vacuum', 'start', {}],
  dock:        () => ['vacuum', 'return_to_base', {}],
  select:      (e, v) => ['select', 'select_option', { option: checkOption(e, v) }],
  switch:      (e, v) => ['switch', v ? 'turn_on' : 'turn_off', {}],
  number:      (e, v) => ['number', 'set_value', { value: Number(v) }],
  press:       () => ['button', 'press', {}],
  run:         () => ['script', 'turn_on', {}],
};

// Verbs that make several calls in order. Every step is checked like a single action.
const SEQUENCES = {
  // Vacuum wizard: { select entity: option, ... } and then start, so the robot cleans with exactly those settings.
  // WHY: the robot reads its settings when it starts, so each select is set (1 s apart, like HA's own script) before vacuum.start
  start_with: (e, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad settings');
    const calls = [];
    for (const sel of Object.keys(v)) {
      if (!(control[sel] || []).includes('select')) throw new Error('not allowed');
      const option = checkOption(sel, v[sel]);
      if (cache[sel].s !== option) calls.push([sel, 'select', 'select_option', { option }]);
    }
    calls.push([e, 'vacuum', 'start', {}]);
    return calls;
  },
  // Washer wizard: v = "program|temperature|spin" (temperature and spin may be "keep"), all checked against the lists in config.ui.washer.
  // WHY: the washer starts when its active program is chosen, like the dishwasher, so the three settings go first, 1 s apart; the HA helper remembers the wash for "Same as last"
  wash_start: (e, v) => {
    const W = (config.ui || {}).washer, p = String(v).split('|');
    if (!W || e !== W.active || p.length !== 3 || !W.programs.includes(p[0])) throw new Error('bad wash');
    if (!(p[1] === 'keep' || W.temperatures.includes(p[1])) || !(p[2] === 'keep' || W.spins.includes(p[2]))) throw new Error('bad wash');
    if (!cache[W.state] || cache[W.state].s !== 'ready' || !cache[W.remoteStart] || cache[W.remoteStart].s !== 'on') throw new Error('washer is not ready for a remote start');
    const calls = [[W.selected, 'select', 'select_option', { option: W.programPrefix + p[0] }]];
    if (p[1] !== 'keep') calls.push([W.temperature, 'select', 'select_option', { option: W.temperaturePrefix + p[1] }]);
    if (p[2] !== 'keep') calls.push([W.spin, 'select', 'select_option', { option: W.spinPrefix + p[2] }]);
    calls.push([W.active, 'select', 'select_option', { option: W.programPrefix + p[0] }]);
    if (W.lastEntity) calls.push([W.lastEntity, 'input_text', 'set_value', { value: p.join('|') }]);
    return calls;
  },
};

function clampTemp(e, v) {
  const n = Number(v), a = (cache[e] && cache[e].a) || {};
  if (!Number.isFinite(n)) throw new Error('bad temperature');
  return Math.max(a.min_temp ?? 16, Math.min(a.max_temp ?? 30, n));
}

function checkOption(e, v) {
  const opts = (cache[e] && cache[e].a.options) || [];
  if (!opts.includes(v)) throw new Error('option not offered by HA');
  return v;
}

// The vacuum app's shortcut drops out of HA while the robot's cloud link is down. Its button then starts the
// usual clean (the vacuum settings' usual values, like Start usual), so a tap never silently does nothing.
function shortcutFallback(e, verb) {
  const vac = (config.ui || {}).vacuum || {};
  if (verb !== 'press' || !vac.shortcut || vac.shortcut.entity !== e || (cache[e] && cache[e].s !== 'unavailable')) return null;
  const usual = {};
  for (const st of vac.settings || []) if (st.usual !== undefined) usual[st.entity] = st.usual;
  console.log('Shortcut not in HA right now, starting the usual clean instead');
  return SEQUENCES.start_with(vac.entity, usual);
}

let recent = [];
async function runAction(body) {
  const { e, v } = body, verb = body.do;
  const allowed = control[e];
  if (!allowed || !allowed.includes(verb) || !(VERBS[verb] || SEQUENCES[verb])) return { code: 403, out: { ok: false, error: 'not allowed' } };
  const now = Date.now();
  recent = recent.filter((t) => now - t < 2000);
  if (recent.length >= 6) return { code: 429, out: { ok: false, error: 'too many taps' } };
  recent.push(now);
  let calls;   // [[entity, domain, service, data], ...]
  try { calls = shortcutFallback(e, verb) || (SEQUENCES[verb] ? SEQUENCES[verb](e, v) : [[e, ...VERBS[verb](e, v)]]); }
  catch (err) { return { code: err.message === 'not allowed' ? 403 : 400, out: { ok: false, error: err.message } }; }
  for (let i = 0; i < calls.length; i++) {
    const [target, domain, service, data] = calls[i];
    if (DRY_RUN) { console.log('[dry run]', domain + '.' + service, target, JSON.stringify(data)); continue; }
    if (i) await new Promise((r) => setTimeout(r, 1000));
    try { await haSend({ type: 'call_service', domain, service, service_data: data, target: { entity_id: target } }); }
    catch (err) { return { code: 502, out: { ok: false, error: err.message } }; }
  }
  return { code: 200, out: DRY_RUN ? { ok: true, dry: true } : { ok: true } };
}

// ---------- Camera stills ----------
// Some cameras (eufy over RTSP) often miss HA's 10 s snapshot window, so try twice and
// fall back to the last good still from the past hour rather than showing an error.
const stills = new Map();
async function fetchStill(e) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(`${HA_URL}/api/camera_proxy/${encodeURIComponent(e)}?width=480`, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: ctl.signal });
    if (!r.ok) return null;
    return { buf: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/jpeg', at: Date.now() };
  } catch (_) { return null; } finally { clearTimeout(t); }
}
async function getStill(e) {
  const still = (await fetchStill(e)) || (await fetchStill(e));
  if (still) { stills.set(e, still); return still; }
  const old = stills.get(e);
  return old && Date.now() - old.at < 3600000 ? old : null;
}

// ---------- First-run setup ----------
// Lists what Home Assistant has, then writes config.json from the ticked boxes. Only open when there is no config (or SETUP=1).
const SETUP_DOMAINS = ['climate', 'lock', 'vacuum', 'camera', 'person', 'script'];
const ID_RE = /^([a-z_]+)\.[a-z0-9_]+$/;
async function setupEntities() {
  const states = await haSend({ type: 'get_states' });
  const out = {};
  for (const d of SETUP_DOMAINS) out[d] = [];
  for (const st of states) {
    const d = st.entity_id.split('.')[0];
    if (out[d]) out[d].push({ id: st.entity_id, name: (st.attributes && st.attributes.friendly_name) || st.entity_id });
  }
  for (const d of SETUP_DOMAINS) out[d].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
function pick(known, id, domain) {
  const m = ID_RE.exec(String(id || ''));
  if (!m || m[1] !== domain || !known.has(id)) throw new Error('unknown ' + domain + ': ' + String(id).slice(0, 60));
  return id;
}
const label = (s, d) => String(s || d).replace(/[<>"'&]/g, '').trim().slice(0, 40) || d;
// body: { title, person, rooms: [{ climate, name }], lock, vacuum, cameras: [{ entity, name }], routines: [{ entity, name }] }
function buildConfig(body, known) {
  const cfg = { title: label(body.title, 'Inkhouse'), read: [], control: {}, ui: {} };
  const ui = cfg.ui;
  if (body.person) { const p = pick(known, body.person, 'person'); cfg.read.push(p); ui.person = p; ui.personName = label(body.personName, 'Home'); }
  const rooms = Array.isArray(body.rooms) ? body.rooms.slice(0, 12) : [];
  ui.rooms = rooms.map((r) => { const e = pick(known, r.climate, 'climate'); cfg.control[e] = ['power', 'temperature', 'hvac_mode', 'fan_mode']; return { name: label(r.name, e), climate: e }; });
  if (body.lock) { const e = pick(known, body.lock, 'lock'); cfg.control[e] = ['lock', 'unlock']; ui.lock = { entity: e }; }
  if (body.vacuum) { const e = pick(known, body.vacuum, 'vacuum'); cfg.control[e] = ['start', 'dock']; ui.vacuum = { entity: e, settings: [] }; }
  const cams = Array.isArray(body.cameras) ? body.cameras.slice(0, 8) : [];
  if (cams.length) ui.cameras = cams.map((c) => ({ name: label(c.name, c.entity), entity: pick(known, c.entity, 'camera') }));
  const rts = Array.isArray(body.routines) ? body.routines.slice(0, 6) : [];
  if (rts.length) ui.routines = rts.map((r) => { const e = pick(known, r.entity, 'script'); cfg.control[e] = ['run']; return { label: label(r.name, e), icon: 'moon', entity: e }; });
  return cfg;
}
function readBody(req, res, cb) {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 16384) req.destroy(); });
  req.on('end', () => { let b; try { b = JSON.parse(raw); } catch (_) { return json(req, res, 400, { ok: false, error: 'bad json' }); } cb(b); });
}
function handleSetup(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/setup') return send(req, res, 200, fs.readFileSync(path.join(ROOT, 'public', 'setup.html')), 'text/html; charset=utf-8',
    { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'" });
  if (req.method === 'GET' && url.pathname === '/api/setup/entities') {
    setupEntities().then((o) => json(req, res, 200, { ok: true, replaces: hasConfig, entities: o }), (e) => json(req, res, 502, { ok: false, error: e.message }));
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/setup/save') {
    // WHY: same custom-header rule as actions, so another web page on the network cannot rewrite the config
    if (req.headers['x-inkhouse'] !== '1') return json(req, res, 403, { ok: false, error: 'missing header' });
    readBody(req, res, async (body) => {
      try {
        const known = new Set(Object.values(await setupEntities()).flat().map((x) => x.id));
        const cfg = buildConfig(body, known);
        if (hasConfig) fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bak');
        fs.writeFileSync(CONFIG_PATH + '.tmp', JSON.stringify(cfg, null, 2) + '\n');
        fs.renameSync(CONFIG_PATH + '.tmp', CONFIG_PATH);
        json(req, res, 200, { ok: true, restart: true });
        // WHY: the config is read once at start; exiting lets Docker's restart policy (or you) start it again with the new file
        console.log('Setup saved ' + CONFIG_PATH + '. Restarting.');
        setTimeout(() => process.exit(0), 500);
      } catch (e) { json(req, res, 400, { ok: false, error: e.message }); }
    });
    return true;
  }
  return false;
}

// ---------- HTTP ----------
function loadPage() {
  const file = path.join(ROOT, 'public', 'index.html');
  const raw = fs.readFileSync(file);
  return { gz: zlib.gzipSync(raw, { level: 9 }), raw, etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"' };
}
let page = loadPage();
fs.watch(path.join(ROOT, 'public'), () => { try { page = loadPage(); } catch (_) {} });

function send(req, res, code, body, type, extra) {
  const headers = Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }, extra || {});
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (buf.length > 512 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { buf = zlib.gzipSync(buf); headers['Content-Encoding'] = 'gzip'; }
  headers['Content-Length'] = buf.length;
  res.writeHead(code, headers); res.end(buf);
}
const json = (req, res, code, obj) => send(req, res, code, JSON.stringify(obj), 'application/json; charset=utf-8');

function hostOk(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (ALLOWED_HOSTS.length) return ALLOWED_HOSTS.includes(host);
  // WHY: allowing only IP literals by default blocks DNS-rebinding pages from reaching the panel API
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host === 'localhost' || host.includes(':');
}

function keyOk(req, url) {
  if (!PANEL_KEY) return true;
  const cookie = /(?:^|;\s*)ik=([^;]+)/.exec(req.headers.cookie || '');
  return url.searchParams.get('k') === PANEL_KEY || (cookie && cookie[1] === PANEL_KEY);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!hostOk(req)) return send(req, res, 421, 'Unknown host', 'text/plain');
  if (url.pathname === '/health') return json(req, res, 200, { ok: true, ha: haOnline, v: version });
  if (!keyOk(req, url)) return send(req, res, 401, 'Missing or wrong panel key', 'text/plain');

  if (setupOpen && (url.pathname === '/setup' || url.pathname.startsWith('/api/setup/')) && handleSetup(req, res, url) !== false) return;
  if (!hasConfig && url.pathname === '/') { res.writeHead(302, { Location: '/setup' }); return res.end(); }

  // WHY: the Kindle browser sends HEAD before GET to decide whether it can show the page
  if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
    const extra = PANEL_KEY && url.searchParams.get('k') ? { 'Set-Cookie': `ik=${PANEL_KEY}; Path=/; Max-Age=31536000; SameSite=Strict; HttpOnly` } : {};
    if (req.headers['if-none-match'] === page.etag) { res.writeHead(304, Object.assign({ ETag: page.etag }, extra)); return res.end(); }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const body = gz ? page.gz : page.raw;
    res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: page.etag, 'Content-Length': body.length,
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" }, gz ? { 'Content-Encoding': 'gzip' } : {}, extra));
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  if (req.method === 'GET' && url.pathname === '/api/kindle') {
    // The Kindle reports its own battery here (plain GET from busybox wget); only two small numbers are accepted
    const b = parseInt(url.searchParams.get('b'), 10), c = url.searchParams.get('c') === '1' ? 1 : 0;
    if (!(b >= 0 && b <= 100)) return json(req, res, 400, { ok: false });
    kindle = { b, c, at: Date.now() / 1000 | 0 };
    bump();
    return json(req, res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/kindle/cmd') {
    // The Kindle script polls this for what HA wants: plain "name=value" lines that busybox can parse.
    // Settings are numbers; buttons are their last-pressed time, so a new value means "pressed".
    const lines = Object.entries(kindleCmd).map(([k, e]) => {
      let s = cache[e] ? cache[e].s : '';
      if (/^-?\d+\.0$/.test(s)) s = s.slice(0, -2);
      return k + '=' + s.replace(/[^\w:.+-]/g, '');
    });
    return send(req, res, 200, lines.join('\n') + '\n', 'text/plain; charset=utf-8');
  }

  if (req.method === 'GET' && url.pathname === '/api/cam') {
    // Camera still, resized by HA itself (?width), only for cameras listed in config.ui.cameras
    const e = url.searchParams.get('e') || '';
    const cams = ((config.ui || {}).cameras || []).map((c) => c.entity);
    if (!cams.includes(e)) return send(req, res, 403, 'not allowed', 'text/plain');
    getStill(e).then((still) => {
      if (!still) return send(req, res, 502, 'camera did not answer', 'text/plain');
      res.writeHead(200, { 'Content-Type': still.type, 'Content-Length': still.buf.length, 'Cache-Control': 'private, max-age=600', 'X-Still-At': String(still.at / 1000 | 0) });
      res.end(still.buf);
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/config') return json(req, res, 200, { title: config.title || 'Home', ui: config.ui || {} });

  if (req.method === 'GET' && url.pathname === '/api/state') {
    // Long poll: ?v=<last version seen> waits up to 25 s for a change, so taps elsewhere show up fast
    const seen = +url.searchParams.get('v');
    if (!url.searchParams.has('v') || seen !== version) return json(req, res, 200, snapshot());
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); json(req, res, 200, snapshot()); };
    const t = setTimeout(() => { waiters = waiters.filter((f) => f !== finish); finish(); }, 25000);
    waiters.push(finish);
    req.on('close', () => { done = true; clearTimeout(t); waiters = waiters.filter((f) => f !== finish); });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/action') {
    // WHY: a custom header can't be sent by a plain cross-site form, so this blocks CSRF from other pages on the LAN
    if (req.headers['x-inkhouse'] !== '1') return json(req, res, 403, { ok: false, error: 'missing header' });
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 2048) req.destroy(); });
    req.on('end', async () => {
      let body;
      try { body = JSON.parse(raw); } catch (_) { return json(req, res, 400, { ok: false, error: 'bad json' }); }
      const r = await runAction(body);
      json(req, res, r.code, r.out);
    });
    return;
  }

  send(req, res, 404, 'Not found', 'text/plain');
});

server.listen(PORT, () => console.log(`Inkhouse on :${PORT}${DRY_RUN ? ' (dry run: actions are logged, not sent)' : ''}`));
connect();
