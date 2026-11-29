"use strict";
/* Lumen — controller for HX-818 / Magic Lantern style Bluetooth lights.
   Sections: utils · protocols · bluetooth writer · output · home · scenes · effects ·
             audio engine (music / mic / PC audio) · library & player · timers · settings · init */

// ───────────────────────── utils ─────────────────────────
const $ = id => document.getElementById(id);
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, k) => a + (b - a) * k;
const mix = (c1, c2, k) => [lerp(c1[0], c2[0], k), lerp(c1[1], c2[1], k), lerp(c1[2], c2[2], k)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const save = (k, v) => localStorage.setItem("hx818." + k, JSON.stringify(v));
const load = (k, d) => { try { const v = localStorage.getItem("hx818." + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
function hsv(h, s, v) { h = ((h % 360) + 360) % 360 / 60; const i = Math.floor(h), f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  const m = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i]; return m.map(x => x * 255); }
function rgb2hsv(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx]; }
const hex2rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = c => "#" + c.map(x => Math.round(clamp(x, 0, 255)).toString(16).padStart(2, "0")).join("");
const fmtT = s => !isFinite(s) ? "0:00" : Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
// smooth pseudo-noise for organic scenes
const noise = (t, seed = 0) => (Math.sin(t * 1.7 + seed) + Math.sin(t * 3.1 + seed * 2.3) * .5 + Math.sin(t * 5.9 + seed * 4.1) * .25) / 1.75 * .5 + .5;
function log(m) { const el = $("log"); el.textContent = new Date().toLocaleTimeString() + "  " + m + "\n" + el.textContent.slice(0, 6000); }
let toastT; function toast(m) { const t = $("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2200); }

// ───────────────────────── protocols ─────────────────────────
const SERVICES = [0xfff0, 0xffe0, 0xffd5, 0xffd0, 0xffb0, 0xff00];
const PREFERRED_CHARS = ["0000fff3", "0000ffe1", "0000ffd9", "0000ffb2", "0000ff01"];
const PROTOCOLS = {
  melk: { name: "Magic Lantern (new)", hwBright: true,
    on: () => [0x7e, 0x04, 0x04, 0x01, 0x00, 0x01, 0xff, 0x00, 0xef],
    off: () => [0x7e, 0x04, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x07, 0x05, 0x03, r, g, b, 0x10, 0xef],
    bright: v => [0x7e, 0x04, 0x01, v, 0xff, 0xff, 0xff, 0x00, 0xef],
    cct: c => [0x7e, 0x06, 0x05, 0x02, 100 - c, c, 0xff, 0x08, 0xef],
    effect: m => [0x7e, 0x05, 0x03, m, 0x06, 0xff, 0xff, 0x00, 0xef],
    speed: s => [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef],
    order: (a, b, c) => [0x7e, 0x06, 0x81, a, b, c, 0xff, 0x00, 0xef],
    clock: (h, m, s, wd) => [0x7e, 0x07, 0x83, h, m, s, wd, 0xff, 0xef],
    timer: (h, m, type, flags) => [0x7e, 0x08, 0x82, h, m, 0x00, type, flags, 0xef],
  },
  elk: { name: "ELK-BLEDOM (classic)", hwBright: true,
    on: () => [0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef],
    off: () => [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x00, 0x05, 0x03, r, g, b, 0x00, 0xef],
    bright: v => [0x7e, 0x00, 0x01, v, 0x00, 0x00, 0x00, 0x00, 0xef],
    cct: c => [0x7e, 0x00, 0x05, 0x02, 100 - c, c, 0x00, 0x00, 0xef],
    effect: m => [0x7e, 0x00, 0x03, 0x80 + (m % 29), 0x03, 0x00, 0x00, 0x00, 0xef],
    speed: s => [0x7e, 0x00, 0x02, s, 0x00, 0x00, 0x00, 0x00, 0xef],
    order: (a, b, c) => [0x7e, 0x00, 0x08, a, b, c, 0x00, 0x00, 0xef],
    clock: (h, m, s, wd) => [0x7e, 0x00, 0x83, h, m, s, wd, 0x00, 0xef],
    timer: (h, m, type, flags) => [0x7e, 0x00, 0x82, h, m, 0x00, type, flags, 0xef],
  },
  triones: { name: "Triones / HappyLighting", hwBright: false,
    on: () => [0xcc, 0x23, 0x33], off: () => [0xcc, 0x24, 0x33],
    rgb: (r, g, b) => [0x56, r, g, b, 0x00, 0xf0, 0xaa],
    bright: () => null,
    cct: c => [0x56, 0x00, 0x00, 0x00, Math.round(255 - c * 2.55), 0x0f, 0xaa],
    effect: m => [0xbb, 0x25 + (m % 20), 0x10, 0x44],
    speed: () => null, order: () => null, clock: () => null, timer: () => null,
  },
};
let proto = load("proto", "melk"); if (!PROTOCOLS[proto]) proto = "melk";
const F = new Proxy({}, { get: (_, k) => (...a) => PROTOCOLS[proto][k](...a) });

// ───────────────────────── bluetooth + writer ─────────────────────────
let device = null, ch = null, writables = [];
const W = { cmds: [], color: null, running: false, lastColor: "", lastT: 0, sent: 0 };
let minGap = 1000 / load("rate", 25);

function useNoResp() {
  const m = $("writeMode").value;
  if (m === "noresp") return true; if (m === "resp") return false;
  return !!(ch && ch.properties && ch.properties.writeWithoutResponse);
}
async function rawWrite(bytes) {
  const data = new Uint8Array(bytes);
  if (useNoResp() && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(data);
  else if (ch.writeValueWithResponse) await ch.writeValueWithResponse(data);
  else await ch.writeValue(data);
  W.sent++;
}
// Commands (power, effect…) go in order; colors coalesce so only the newest one is sent.
function send(bytes) { if (!bytes) return Promise.resolve(); W.cmds.push(bytes); W.lastColor = ""; return pump(); }
function sendColor(c) { W.color = c; pump(); }
async function pump() {
  if (W.running || !ch) { if (!ch) { W.cmds.length = 0; W.color = null; } return; }
  W.running = true;
  try {
    while (ch && (W.cmds.length || W.color)) {
      if (W.cmds.length) {
        const b = W.cmds.shift();
        try { await rawWrite(b); log("→ " + b.map(x => x.toString(16).padStart(2, "0")).join(" ")); }
        catch (e) { log("write failed: " + e.message); await sleep(30); }
        continue;
      }
      const gap = minGap - (performance.now() - W.lastT);
      if (gap > 0) await sleep(gap);
      const c = W.color; W.color = null; if (!c) continue;
      const k = c.join(","); if (k === W.lastColor) continue;
      W.lastT = performance.now();
      try { await rawWrite(F.rgb(c[0], c[1], c[2])); W.lastColor = k; }
      catch (e) { if (!/in progress/i.test(e.message)) log("color write failed: " + e.message); await sleep(40); }
    }
  } finally { W.running = false; }
}

function setStatus(t, cls) { const s = $("status"); s.textContent = t; s.className = cls || ""; }

async function connect() {
  if (device && device.gatt.connected) { manualDisconnect = true; device.gatt.disconnect(); return; }
  try {
    setStatus("Looking for lights…");
    device = await navigator.bluetooth.requestDevice($("showAll").checked
      ? { acceptAllDevices: true, optionalServices: SERVICES }
      : { filters: [{ namePrefix: "MELK" }, { namePrefix: "ELK" }, { namePrefix: "BLEDOM" }, { namePrefix: "LEDBLE" },
                    { namePrefix: "HX" }, { namePrefix: "Triones" }, { namePrefix: "QHM" }, ...SERVICES.map(s => ({ services: [s] }))],
          optionalServices: SERVICES });
    save("deviceId", device.id);
    device.addEventListener("gattserverdisconnected", onDisconnect);
    await openGatt();
  } catch (e) {
    if (e.name === "NotFoundError") setStatus("No light chosen");
    else setStatus("Couldn't connect: " + e.message, "bad");
  }
}
async function openGatt() {
  setStatus("Connecting to " + (device.name || "light") + "…");
  const server = await device.gatt.connect();
  const found = [];
  const svcs = await server.getPrimaryServices().catch(() => []);
  for (const s of svcs) for (const c of await s.getCharacteristics().catch(() => []))
    if (c.properties.write || c.properties.writeWithoutResponse) found.push(c);
  const info = found.map(c => `${c.service.uuid.slice(4, 8)}/${c.uuid.slice(4, 8)} [${c.properties.write ? "write " : ""}${c.properties.writeWithoutResponse ? "noresp" : ""}]`).join(", ");
  $("btInfo").textContent = `Name: ${device.name || "(none)"} · Writable: ${info || "none"}`;
  log("Device " + (device.name || "?") + " — writable: " + (info || "none"));
  if (!found.length) throw new Error("no writable channel found");
  writables = found;
  const saved = load("char", null);
  ch = found.find(c => c.uuid === saved) || PREFERRED_CHARS.map(p => found.find(c => c.uuid.startsWith(p))).find(Boolean) || found[0];
  if (load("proto", null) == null && ch.uuid.startsWith("0000ffd9")) setProto("triones");
  fillCharSelect();
  setStatus("Connected · " + (device.name || "light"), "ok");
  $("connectBtn").textContent = "Disconnect";
  document.body.classList.add("connected");
}
let manualDisconnect = false;
async function onDisconnect() {
  ch = null; $("connectBtn").textContent = "Connect";
  if (manualDisconnect || !$("autoRe").checked) { manualDisconnect = false; setStatus("Disconnected"); return; }
  setStatus("Connection lost — reconnecting…", "bad");
  for (let i = 0; i < 6; i++) {
    try { await sleep(800 * (i + 1)); await openGatt(); toast("Reconnected"); return; } catch { }
  }
  setStatus("Disconnected — tap Connect", "bad");
}
// Try to reconnect to the last light without the picker (works where the browser supports getDevices).
async function autoReconnect() {
  if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return;
  try {
    const id = load("deviceId", null); const list = await navigator.bluetooth.getDevices();
    const d = list.find(x => x.id === id) || (list.length === 1 ? list[0] : null);
    if (!d) return;
    device = d; device.addEventListener("gattserverdisconnected", onDisconnect);
    setStatus("Reconnecting to " + (d.name || "light") + "…");
    await openGatt();
  } catch (e) { setStatus("Tap Connect to pair your light"); }
}

// ───────────────────────── output / power ─────────────────────────
const state = { on: load("on", true), bright: load("bright", 100), h: 300, s: 1, manual: hex2rgb(load("color", "#ff4fd8")) };
let lastOut = state.manual.slice(), driver = null; // driver = {id, fn(t, dt) -> rgb}
let liveColor = [0, 0, 0], liveDirty = true;

function output(c) {
  let k = 1; if (!PROTOCOLS[proto].hwBright) k = state.bright / 100;
  const o = c.map(x => Math.round(clamp(x * k, 0, 255)));
  lastOut = c; liveColor = o; liveDirty = true;
  sendColor(o);
}
function ensureOn() { if (!state.on) setPower(true); }
function setPower(on) {
  state.on = on; save("on", on);
  send(on ? F.on() : F.off());
  $("pwrBtn").classList.toggle("on", on);
  if (!on) { stopDriver(); liveColor = [0, 0, 0]; liveDirty = true; }
  else { liveDirty = true; }
}
function setBright(v) {
  state.bright = v; save("bright", v); $("brightVal").textContent = v + "%";
  if (PROTOCOLS[proto].hwBright) sendBrightT(v); else if (!driver) output(lastOut);
}
const throttle = (fn, ms = 70) => { let t = 0, p = null, tm = null; return (...a) => { p = a; const n = Date.now();
  if (n - t >= ms) { t = n; fn(...p); p = null; } else if (!tm) tm = setTimeout(() => { tm = null; t = Date.now(); if (p) { fn(...p); p = null; } }, ms - (n - t)); }; };
const sendBrightT = throttle(v => send(F.bright(v)), 90);

function setDriver(id, fn) {
  driver = { id, fn, start: performance.now() / 1000 };
  ensureOn();
  document.querySelectorAll(".scene").forEach(b => b.classList.toggle("on", b.dataset.id === id));
}
function stopDriver() {
  if (driver && driver.id === "sync") stopSyncUI();
  driver = null; document.querySelectorAll(".scene").forEach(b => b.classList.remove("on"));
}
function setManual(c, { keepDriver = false } = {}) {
  if (!keepDriver) stopDriver();
  ensureOn(); state.manual = c; save("color", rgb2hex(c)); output(c);
}

// live UI color (orb + ambient), at most once per frame
function paintLive() {
  if (liveDirty) {
    liveDirty = false;
    const on = state.on && (liveColor[0] + liveColor[1] + liveColor[2] > 6);
    const [r, g, b] = liveColor.map(x => Math.round(x));
    const mx = Math.max(r, g, b, 1), vis = [r, g, b].map(x => Math.round(x / mx * 255)); // keep UI vivid even when dim
    document.documentElement.style.setProperty("--live", `rgb(${vis})`);
    document.documentElement.style.setProperty("--liveSoft", `rgba(${vis},${on ? .12 + .3 * mx / 255 : .05})`);
    $("orb").classList.toggle("off", !on);
  }
  requestAnimationFrame(paintLive);
}

// master loop: audio analysis + driver
let lastTick = performance.now();
function tick() {
  const now = performance.now(), dt = Math.min(.2, (now - lastTick) / 1000); lastTick = now;
  if (A.active) analyze(now);
  if (driver && state.on) { const c = driver.fn(now / 1000 - driver.start, dt); if (c) output(c); }
}
setInterval(tick, 30);

// ───────────────────────── home ─────────────────────────
const wheel = $("wheel"), wctx = wheel.getContext("2d");
function drawWheel() {
  const W2 = wheel.width, R = W2 / 2, img = wctx.createImageData(W2, W2);
  for (let y = 0; y < W2; y++) for (let x = 0; x < W2; x++) {
    const dx = x - R, dy = y - R, d = Math.hypot(dx, dy), i = (y * W2 + x) * 4;
    if (d > R) { img.data[i + 3] = 0; continue; }
    const [r, g, b] = hsv(Math.atan2(dy, dx) * 180 / Math.PI + 90, d / R, 1);
    img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = d > R - 1.5 ? (R - d) / 1.5 * 255 : 255;
  }
  wheel._img = img; paintWheelMarker();
}
function paintWheelMarker() {
  wctx.putImageData(wheel._img, 0, 0);
  const R = wheel.width / 2, a = (state.h - 90) * Math.PI / 180, d = state.s * (R - 14);
  const x = R + Math.cos(a) * d, y = R + Math.sin(a) * d;
  wctx.lineWidth = 5; wctx.strokeStyle = "#fff"; wctx.beginPath(); wctx.arc(x, y, 15, 0, 7); wctx.stroke();
  wctx.fillStyle = rgb2hex(hsv(state.h, state.s, 1)); wctx.beginPath(); wctx.arc(x, y, 11, 0, 7); wctx.fill();
}
function wheelPick(e) {
  const r = wheel.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1;
  state.h = (Math.atan2(y, x) * 180 / Math.PI + 90 + 360) % 360; state.s = clamp(Math.hypot(x, y));
  $("sat").value = Math.round(state.s * 100); $("satVal").textContent = $("sat").value + "%";
  paintWheelMarker(); applyHS();
}
const applyHS = throttle(() => { const c = hsv(state.h, state.s, 1); $("picker").value = rgb2hex(c); setManual(c); }, 50);
wheel.addEventListener("pointerdown", e => { wheel.setPointerCapture(e.pointerId); wheelPick(e); });
wheel.addEventListener("pointermove", e => { if (e.buttons) wheelPick(e); });

$("sat").oninput = e => { state.s = e.target.value / 100; $("satVal").textContent = e.target.value + "%"; paintWheelMarker(); applyHS(); };
$("bright").oninput = e => setBright(+e.target.value);
$("picker").oninput = e => { const c = hex2rgb(e.target.value); [state.h, state.s] = rgb2hsv(...c); paintWheelMarker(); setManualT(c); };
const setManualT = throttle(c => setManual(c), 50);
const sendCctT = throttle(c => { stopDriver(); ensureOn(); const b = F.cct(c); if (b) send(b);
  const rgb = mix([255, 150, 60], [205, 225, 255], c / 100); liveColor = rgb; liveDirty = true; if (proto === "triones" || !b) output(rgb); }, 80);
$("cct").oninput = e => { $("cctVal").textContent = e.target.value < 35 ? "Warm" : e.target.value > 65 ? "Cool" : "Neutral"; sendCctT(+e.target.value); };

const SWATCHES = ["#ff0000", "#ff5a00", "#ffb000", "#ffff00", "#7dff00", "#00ff6a", "#00ffd5", "#00a2ff",
  "#0022ff", "#6a00ff", "#c000ff", "#ff00c8", "#ff2a6d", "#ffffff", "#ffc98a", "#bfe0ff"];
SWATCHES.forEach(c => { const b = document.createElement("button"); b.className = "sw"; b.style.background = c; b.title = c; b.setAttribute("aria-label", "Color " + c);
  b.onclick = () => { document.querySelectorAll(".sw").forEach(x => x.classList.remove("sel")); b.classList.add("sel");
    const rgb = hex2rgb(c); [state.h, state.s] = rgb2hsv(...rgb); $("picker").value = c; paintWheelMarker(); setManual(rgb); };
  $("swatches").appendChild(b); });

const QUICK = [
  { n: "Relax", d: "Warm & cozy", go: () => { setBright(55); setManual([255, 120, 40]); } },
  { n: "Focus", d: "Bright cool white", go: () => { setBright(100); setManual([210, 230, 255]); } },
  { n: "Party", d: "Random colors", go: () => startScene("party") },
  { n: "Gaming", d: "Neon flow", go: () => startScene("neon") },
  { n: "Movie", d: "Dim deep blue", go: () => { setBright(18); setManual([10, 20, 160]); } },
  { n: "Romance", d: "Soft red glow", go: () => startScene("candle") },
  { n: "Reading", d: "Neutral white", go: () => { setBright(90); setManual([255, 215, 170]); } },
  { n: "Night light", d: "Very dim amber", go: () => { setBright(6); setManual([255, 70, 0]); } },
  { n: "Music sync", d: "React to music", go: () => { showTab("sync"); } },
];
QUICK.forEach(q => { const b = document.createElement("button"); b.innerHTML = `<b>${q.n}</b><small>${q.d}</small>`; b.onclick = q.go; $("quickMoods").appendChild(b); });

// favorites
let favs = load("favs", []);
function renderFavs() {
  const w = $("favs"); w.innerHTML = ""; $("favHint").hidden = favs.length > 0;
  favs.forEach((f, i) => {
    const b = document.createElement("button"); b.className = "chip";
    const dot = document.createElement("i"); dot.style.background = f.dot || "#888"; b.appendChild(dot);
    b.appendChild(document.createTextNode(f.name));
    const x = document.createElement("span"); x.className = "x"; x.textContent = "✕"; x.title = "Remove";
    x.onclick = e => { e.stopPropagation(); favs.splice(i, 1); save("favs", favs); renderFavs(); };
    b.appendChild(x); b.onclick = () => applyFav(f); w.appendChild(b);
  });
}
function applyFav(f) {
  if (f.kind === "color") { setBright(f.bright); $("bright").value = f.bright; setManual(f.rgb); }
  if (f.kind === "scene") startScene(f.id);
  if (f.kind === "effect") playEffect(f.id, f.speed);
  toast("★ " + f.name);
}
function addFav(f) { favs.push(f); save("favs", favs); renderFavs(); toast("Saved to favorites"); }
$("saveFav").onclick = () => addFav({ kind: "color", rgb: state.manual, bright: state.bright, name: rgb2hex(state.manual).toUpperCase(), dot: rgb2hex(state.manual) });

// sleep timer
let sleepT = null;
$("sleepBtn").onclick = () => {
  if (sleepT) { cancelSleep(); return; }
  const mins = +$("sleepMin").value, from = (driver ? lastOut : state.manual).slice(), vol0 = A.gain ? A.gain.gain.value : 1, t0 = Date.now();
  stopDriver(); ensureOn();
  setDriver("sleep", () => {
    const k = clamp((Date.now() - t0) / (mins * 60000));
    if (A.gain) A.gain.gain.value = vol0 * (1 - k);
    if (k >= 1) { cancelSleep(); setPower(false); audio.pause(); if (A.gain) A.gain.gain.value = vol0; return null; }
    return from.map(x => x * (1 - k) * (1 - k));
  });
  sleepT = true; $("sleepBtn").textContent = "Cancel sleep timer";
  $("sleepInfo").textContent = "Turning off at " + new Date(t0 + mins * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
function cancelSleep() { sleepT = null; if (driver && driver.id === "sleep") driver = null; $("sleepBtn").textContent = "Fade out & turn off"; $("sleepInfo").textContent = "Slowly dims the light (and the music) to off. Keep the app open."; }

// ───────────────────────── scenes ─────────────────────────
const sp = () => $("sceneSpeed").value / 100;
const SCENES = [
  { id: "rainbow", n: "Rainbow", d: "Smooth color cycle", bg: "linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f)", fn: t => hsv(t * 25 * sp(), 1, 1) },
  { id: "neon", n: "Neon flow", d: "Pink · cyan · purple", bg: "linear-gradient(120deg,#ff2fd2,#5a20ff,#00e5ff)",
    fn: t => { const p = [[255, 30, 200], [90, 30, 255], [0, 220, 255], [255, 0, 120]]; const x = t * .25 * sp(), i = Math.floor(x) % 4; return mix(p[i], p[(i + 1) % 4], .5 - .5 * Math.cos((x % 1) * Math.PI)); } },
  { id: "breathe", n: "Breathing", d: "Your color, slowly", bg: "radial-gradient(circle,#ff4fd8,#300)",
    fn: t => { const k = Math.pow(Math.sin(t * 1.2 * sp()), 2); return state.manual.map(x => x * (.06 + .94 * k)); } },
  { id: "candle", n: "Candle", d: "Warm flicker", bg: "radial-gradient(circle at 50% 80%,#ffb347,#802000)",
    fn: t => { const f = .55 + .45 * noise(t * 6 * sp(), 1) * (.7 + .3 * noise(t * 17 * sp(), 3)); return [255 * f, 95 * f * f, 12 * f]; } },
  { id: "fire", n: "Fireplace", d: "Dancing flames", bg: "linear-gradient(0deg,#ff2a00,#ff9500)",
    fn: t => { const a = noise(t * 3 * sp(), 2), b = noise(t * 11 * sp(), 5); return mix([255, 25, 0], [255, 150, 10], a * .8).map(x => x * (.45 + .55 * b)); } },
  { id: "aurora", n: "Aurora", d: "Northern lights", bg: "linear-gradient(120deg,#00ff9c,#00a3ff,#8a2be2)",
    fn: t => { const a = noise(t * .4 * sp(), 7), b = noise(t * .7 * sp(), 9); return mix(mix([0, 255, 140], [0, 140, 255], a), [140, 40, 255], b * .7).map(x => x * (.5 + .5 * noise(t * .9, 4))); } },
  { id: "ocean", n: "Ocean", d: "Rolling waves", bg: "linear-gradient(180deg,#00c6ff,#002a80)",
    fn: t => { const w = .5 + .5 * Math.sin(t * .9 * sp()) * noise(t * .5, 3); return mix([0, 40, 180], [0, 200, 230], w); } },
  { id: "sunset", n: "Sunset", d: "Orange → pink → purple", bg: "linear-gradient(180deg,#ff8a00,#ff2d75,#5b1a9e)",
    fn: t => { const p = [[255, 110, 0], [255, 40, 110], [120, 30, 200], [255, 60, 40]]; const x = t * .08 * sp(), i = Math.floor(x) % 4; return mix(p[i], p[(i + 1) % 4], x % 1); } },
  { id: "forest", n: "Forest", d: "Greens & gold", bg: "linear-gradient(120deg,#0b6e2c,#9acd32)",
    fn: t => mix([10, 160, 30], [180, 200, 20], noise(t * .5 * sp(), 11)).map(x => x * (.6 + .4 * noise(t * 1.3, 2))) },
  { id: "party", n: "Party", d: "Random bright colors", bg: "conic-gradient(#f0f,#0ff,#ff0,#f00,#f0f)",
    fn: t => { const i = Math.floor(t * 2.2 * sp()); return hsv((i * 137.5) % 360, 1, 1); } },
  { id: "police", n: "Police", d: "Red & blue flashes", bg: "linear-gradient(90deg,#f00 50%,#00f 50%)",
    fn: t => { const x = (t * 2.2 * sp()) % 2, side = x < 1, ph = (x % 1); const on = ph < .12 || (ph > .2 && ph < .32); return on ? (side ? [255, 0, 0] : [0, 0, 255]) : [0, 0, 0]; } },
  { id: "storm", n: "Thunderstorm", d: "Lightning strikes", bg: "linear-gradient(180deg,#1a2240,#000)",
    fn: (t, dt) => { const c = sceneCtx; if (!c.st || c.st.at > t || Math.random() < dt * .35 * sp()) c.st = { at: t, n: 1 + Math.floor(Math.random() * 3) };
      const e = t - c.st.at, fl = e < .45 && Math.sin(e * c.st.n * 22) > .2; return fl ? [230, 235, 255] : [6, 10, 40]; } },
  { id: "heart", n: "Heartbeat", d: "Red double pulse", bg: "radial-gradient(circle,#ff1744,#300)",
    fn: t => { const x = (t * 1.1 * sp()) % 1, k = Math.exp(-Math.pow((x - .1) / .04, 2)) + .7 * Math.exp(-Math.pow((x - .28) / .05, 2)); return [255 * (.05 + .95 * clamp(k)), 0, 20 * k]; } },
  { id: "matrix", n: "Hacker", d: "Green flicker", bg: "linear-gradient(180deg,#00ff41,#003b00)",
    fn: t => { const k = .3 + .7 * noise(t * 8 * sp(), 6); return [0, 255 * k, 40 * k]; } },
  { id: "sunrise", n: "Sunrise", d: "Slow wake-up glow", bg: "linear-gradient(0deg,#300,#ff6a00,#fff3c4)", ramp: true,
    fn: t => sunriseColor(clamp(t / (+$("rampMin").value * 60))) },
  { id: "sunsetfade", n: "Bedtime", d: "Warm, then off", bg: "linear-gradient(180deg,#ffb36b,#200)", ramp: true,
    fn: t => { const k = clamp(t / (+$("rampMin").value * 60)); if (k >= 1) { setPower(false); return null; } return [255, 120 * (1 - k), 30 * (1 - k)].map(x => x * (1 - k)); } },
];
function sunriseColor(k) {
  const stops = [[0, [0, 0, 0]], [.15, [60, 0, 0]], [.4, [255, 40, 0]], [.7, [255, 140, 30]], [1, [255, 235, 200]]];
  for (let i = 1; i < stops.length; i++) if (k <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i]; return mix(ca, cb, (k - a) / (b - a)); }
  return stops[stops.length - 1][1];
}
const sceneCtx = {};
SCENES.forEach(s => {
  const b = document.createElement("button"); b.className = "scene"; b.dataset.id = s.id; b.style.background = s.bg;
  b.innerHTML = `<span style="text-shadow:0 1px 6px #000">${s.n}</span><small style="text-shadow:0 1px 6px #000">${s.d}</small>`;
  b.onclick = () => { if (driver && driver.id === s.id) { stopDriver(); return; } startScene(s.id); };
  $("sceneGrid").appendChild(b);
});
function startScene(id) {
  const s = SCENES.find(x => x.id === id); if (!s) return;
  if (A.active && driver && driver.id === "sync") stopSync();
  $("wakeRow").hidden = !s.ramp;
  setDriver(id, (t, dt) => s.fn.call(sceneCtx, t, dt));
}
$("sceneSpeed").oninput = e => { $("sceneSpeedVal").textContent = (e.target.value / 100).toFixed(1) + "×"; };
$("sceneSpeedVal").textContent = "1.0×";
$("sceneFav").onclick = () => { if (!driver || !SCENES.find(s => s.id === driver.id)) return toast("Start a scene first");
  const s = SCENES.find(x => x.id === driver.id); addFav({ kind: "scene", id: s.id, name: s.n, dot: "#a35bff" }); };

// ───────────────────────── device effects ─────────────────────────
const EFFECTS = [
  ["Auto play", 0x00], ["7-color jump", 0xc1], ["RGB jump", 0xc2], ["YCP jump", 0xc3], ["7-color gradual", 0xc7], ["7-color strobe", 0xc4],
  ["RGB strobe", 0xc5], ["YCP strobe", 0xc6], ["7-color energy", 0xd4], ["Magic forward", 0x01], ["Magic back", 0x02],
  ["Red ↔ yellow fade", 0xc8], ["Red ↔ purple fade", 0xc9], ["Green ↔ cyan fade", 0xca], ["Green ↔ yellow fade", 0xcb], ["Blue ↔ purple fade", 0xcc],
  ["7-color trans", 0x03], ["RGB trans", 0x05], ["YCP trans", 0x07], ["6 colors → red", 0x09], ["6 colors → green", 0x0b], ["6 colors → blue", 0x0d], ["6 colors → white", 0x15],
  ["Red marquee", 0xcd], ["Green marquee", 0xce], ["Blue marquee", 0xcf], ["Yellow marquee", 0xd0], ["Cyan marquee", 0xd1], ["Purple marquee", 0xd2], ["White marquee", 0xd3],
  ["7-color race", 0x4d], ["RGB race", 0x4f], ["YCP race", 0x51], ["7-color wave", 0x53], ["RGB wave", 0x55], ["YCP wave", 0x57],
  ["7-color flush", 0xb5], ["RGB flush", 0xb7], ["YCP flush", 0xb9], ["7-color flush close", 0xbb], ["7-color flush open", 0xbc],
  ["7-color curtain close", 0x39], ["7-color curtain open", 0x3a], ["RGB curtain close", 0x3b], ["RGB curtain open", 0x3c], ["White curtain", 0x4b],
  ["7-color water", 0x27], ["RGB water", 0x29], ["YCP water", 0x2b], ["White water", 0x37],
  ["7-color tail", 0x17], ["Red tail", 0x19], ["Green tail", 0x1b], ["Blue tail", 0x1d], ["White tail", 0x25],
  ["7-color running", 0x67], ["RGB running", 0x69], ["YCP running", 0x6b], ["Red running", 0x59], ["Blue running", 0x5d], ["White running", 0x65],
  ["7 colors in white", 0x8d], ["7 colors in red", 0x81], ["7 colors in blue", 0x85],
  ["White-red-white flow", 0x8f], ["White-blue-white flow", 0x93], ["Red-white-red flow", 0x9b], ["Blue-white-blue flow", 0x9f],
];
let curFx = null;
function renderFx() {
  const q = $("fxSearch").value.toLowerCase(), w = $("fxList"); w.innerHTML = "";
  EFFECTS.filter(([n]) => n.toLowerCase().includes(q)).forEach(([n, id]) => {
    const b = document.createElement("button"); b.textContent = n; b.classList.toggle("on", curFx === id);
    b.onclick = () => playEffect(id); w.appendChild(b); });
}
function playEffect(id, speed) {
  stopDriver(); ensureOn(); curFx = id;
  if (speed != null) { $("speed").value = speed; $("speedVal").textContent = speed; }
  send(F.effect(id)); send(F.speed(+$("speed").value)); renderFx();
  liveColor = hsv(id * 47, .8, 1); liveDirty = true;
}
$("fxSearch").oninput = renderFx;
const sendSpeedT = throttle(s => send(F.speed(s)), 90);
$("speed").oninput = e => { $("speedVal").textContent = e.target.value; sendSpeedT(+e.target.value); };
$("speedVal").textContent = $("speed").value;
$("fxFav").onclick = () => { if (curFx == null) return toast("Pick an effect first");
  const n = EFFECTS.find(e => e[1] === curFx)[0]; addFav({ kind: "effect", id: curFx, speed: +$("speed").value, name: n, dot: "#5ee7ff" }); };

// ───────────────────────── audio engine ─────────────────────────
const audio = new Audio(); audio.preload = "auto";
const A = { ctx: null, an: null, buf: null, td: null, el: null, gain: null, delay: null, src: "music", live: null, liveNode: null, active: false };
function ensureCtx() {
  if (A.ctx) { if (A.ctx.state === "suspended") A.ctx.resume(); return; }
  A.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
  A.an = A.ctx.createAnalyser(); A.an.fftSize = 2048; A.an.smoothingTimeConstant = .3;
  A.an.minDecibels = -90; A.an.maxDecibels = -12; // headroom so loud, mastered tracks don't max out
  A.buf = new Uint8Array(A.an.frequencyBinCount); A.prev = new Uint8Array(A.an.frequencyBinCount); A.td = new Uint8Array(A.an.fftSize);
  A.delay = A.ctx.createDelay(1); A.gain = A.ctx.createGain();
  A.delay.connect(A.gain).connect(A.ctx.destination);
  A.el = A.ctx.createMediaElementSource(audio);
  A.el.connect(A.delay); // speakers (delayed so the light can catch up)
  A.delay.delayTime.value = +$("delay").value / 1000;
  A.gain.gain.value = $("vol").value / 100;
}
function connectAnalyser() {
  try { A.el && A.el.disconnect(A.an); } catch { } try { A.liveNode && A.liveNode.disconnect(); } catch { }
  if (A.src === "music") A.el.connect(A.an); else if (A.liveNode) A.liveNode.connect(A.an);
}
async function setSource(src) {
  document.querySelectorAll("[data-src]").forEach(b => b.classList.toggle("on", b.dataset.src === src));
  $("libraryCard").style.display = src === "music" ? "" : "none";
  ensureCtx();
  if (src !== "music" && A.live) { A.live.getTracks().forEach(t => t.stop()); A.live = null; A.liveNode = null; }
  if (src === "mic") {
    try {
      A.live = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) { toast("Microphone blocked: " + e.message); return setSource("music"); }
  }
  if (src === "pc") {
    try {
      toast("Pick a screen or tab and turn on “Share audio”");
      A.live = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: "include" });
      if (!A.live.getAudioTracks().length) { A.live.getTracks().forEach(t => t.stop()); A.live = null; toast("No audio shared — tick “Share system audio” next time"); return setSource("music"); }
      A.live.getVideoTracks().forEach(t => t.stop()); // only the sound is needed
      A.live.getAudioTracks()[0].onended = () => { if (A.src === "pc") { stopSync(); toast("PC audio sharing ended"); } };
    } catch (e) { toast("Sharing cancelled"); return setSource("music"); }
  }
  if (A.live) { audio.pause(); A.liveNode = A.ctx.createMediaStreamSource(A.live); }
  A.src = src; save("src", src === "music" ? "music" : A.src);
  connectAnalyser();
  if (src !== "music") startSync();
}
document.querySelectorAll("[data-src]").forEach(b => b.onclick = () => setSource(b.dataset.src));

// analysis state
const S = { pk: { bass: .2, mid: .2, high: .2, loud: .2 }, n: { bass: 0, mid: 0, high: 0, loud: 0 }, raw: { bass: 0, mid: 0, high: 0, loud: 0 },
  fluxAvg: 0, fluxVar: .0001, prevOnset: 0, beat: false, strength: 0, lastBeat: 0, beats: [], ivals: [], bpm: 0,
  eLong: 0, eMid: 0, eShort: 0, cent: 0, centLong: 500, arousal: 0, valence: .5, mood: "Groovy", cand: null, candSince: 0, drop: false, lastDrop: 0, smoothLoud: 0 };
function analyze(now) {
  const sens = $("sens").value / 100;
  A.an.getByteFrequencyData(A.buf);
  const hz = A.ctx.sampleRate / A.an.fftSize, B = A.buf, N = B.length;
  const band = (lo, hi) => { let s = 0, n = 0; for (let i = Math.max(1, Math.floor(lo / hz)), e = Math.min(N - 1, Math.ceil(hi / hz)); i <= e; i++) { s += B[i]; n++; } return n ? s / n / 255 : 0; };
  const r = S.raw; r.bass = band(30, 160); r.mid = band(300, 2000); r.high = band(3000, 11000); r.loud = (r.bass * 1.3 + r.mid + r.high * .7) / 3;
  // spectral centroid ("brightness" of the sound), ignoring the noise floor
  let num = 0, den = 0; for (let i = 2, e = Math.min(N, Math.ceil(8000 / hz)); i < e; i++) { const w = B[i] > 90 ? (B[i] - 90) ** 2 : 0; num += i * w; den += w; }
  const cent = den > 0 ? num / den * hz : S.cent; S.cent = cent;
  for (const k in r) { S.pk[k] = Math.max(r[k], S.pk[k] * .9965, .05); S.n[k] = clamp(r[k] / S.pk[k]); }

  // beat detection: spectral flux (how much the spectrum *rises* since last frame), bass weighted,
  // compared against its own running mean + standard deviation so it adapts to any song or room.
  const fluxBand = (lo, hi) => { let s = 0, n = 0; for (let i = Math.max(1, Math.floor(lo / hz)), e = Math.ceil(hi / hz); i <= e; i++) { const d = B[i] - A.prev[i]; if (d > 0) s += d; n++; } return s / n / 255; };
  const flux = fluxBand(30, 160) * .7 + fluxBand(160, 2500) * .3;
  A.prev.set(B);
  const sd = Math.sqrt(S.fluxVar), k = 2.2 - sens * 1.6;
  S.beat = false;
  if (flux > S.fluxAvg + k * sd && flux > .012 && flux >= S.prevOnset && now - S.lastBeat > 230) {
    S.beat = true; S.strength = 1 + (flux - S.fluxAvg) / Math.max(sd * 2, .005);
    const iv = now - S.lastBeat; if (iv > 280 && iv < 1300) { S.ivals.push(iv); if (S.ivals.length > 16) S.ivals.shift(); }
    S.lastBeat = now; S.beats.push(now);
  }
  S.fluxAvg = lerp(S.fluxAvg, flux, .08); S.fluxVar = lerp(S.fluxVar, (flux - S.fluxAvg) ** 2, .08); S.prevOnset = flux;
  while (S.beats.length && now - S.beats[0] > 6000) S.beats.shift();
  if (S.ivals.length > 4) { const m = [...S.ivals].sort((a, b) => a - b)[S.ivals.length >> 1]; let bpm = 60000 / m; while (bpm < 80) bpm *= 2; while (bpm > 180) bpm /= 2; S.bpm = lerp(S.bpm || bpm, bpm, .1); }
  if (now - S.lastBeat > 4000) S.bpm = 0;

  // energy & mood
  S.eShort = lerp(S.eShort, r.loud, .25); S.eMid = lerp(S.eMid, r.loud, .03); S.eLong = lerp(S.eLong, r.loud, .008);
  S.centLong = lerp(S.centLong, cent, .01); S.smoothLoud = lerp(S.smoothLoud, S.n.loud, .15);
  // calibrated on StreamBeats tracks: loud EDM ≈ 0.5, mellow ≈ 0.4; bright mixes ≈ 1500 Hz centroid, dark ≈ 600 Hz (measured with the noise floor removed)
  const energyN = A.src === "music" ? clamp((S.eLong - .25) / .3) : clamp(S.eLong / Math.max(S.pk.loud * .8, .05));
  const tempoN = S.bpm ? clamp((S.bpm - 85) / 50) : .3;
  const sparse = S.beats.length < 3 ? .5 : 1; // few beats = calmer
  S.arousal = lerp(S.arousal, clamp((.7 * energyN + .3 * tempoN) * sparse), .03);
  S.valence = lerp(S.valence, clamp((S.centLong - 400) / 900), .03);
  const a = S.arousal, v = S.valence;
  const want = a < .33 ? (v > .5 ? "Dreamy" : "Chill") : a < .62 ? (v > .5 ? "Happy" : "Groovy") : (v > .5 ? "Euphoric" : "Intense");
  if (want !== S.mood) { if (S.cand !== want) { S.cand = want; S.candSince = now; } else if (now - S.candSince > 2500) { S.mood = want; S.cand = null; } } else S.cand = null;
  // drops: sudden surge after a calmer stretch
  S.drop = false;
  if (S.eShort > S.eMid * 1.55 && S.eShort > .28 && now - S.lastDrop > 9000 && S.beat) { S.drop = true; S.lastDrop = now; }
}

// palettes & moods
const PALETTES = {
  auto: { n: "Auto (follow the mood)" },
  neon: { n: "Neon", c: [[255, 0, 200], [0, 230, 255], [140, 0, 255], [255, 0, 90]] },
  fire: { n: "Fire", c: [[255, 0, 0], [255, 70, 0], [255, 150, 0], [255, 20, 40]] },
  ocean: { n: "Ocean", c: [[0, 60, 255], [0, 200, 255], [0, 255, 180], [60, 0, 255]] },
  candy: { n: "Candy", c: [[255, 80, 180], [255, 200, 60], [120, 220, 255], [200, 120, 255]] },
  forest: { n: "Forest", c: [[0, 255, 80], [180, 255, 0], [0, 180, 120], [255, 200, 0]] },
  rainbow: { n: "Rainbow", c: [0, 1, 2, 3, 4, 5, 6].map(i => hsv(i * 51, 1, 1)) },
  mine: { n: "My color (Home tab)" },
};
const MOODS = {
  Chill:    { c: [[0, 70, 255], [0, 170, 210], [100, 0, 255], [0, 110, 170]], jump: false, every: 8, decay: .92, react: .75, strobe: false },
  Dreamy:   { c: [[170, 80, 255], [255, 90, 200], [80, 190, 255], [130, 120, 255]], jump: false, every: 6, decay: .93, react: .7, strobe: false },
  Groovy:   { c: [[255, 90, 0], [255, 0, 140], [150, 0, 255], [255, 40, 60]], jump: false, every: 2, decay: .86, react: .95, strobe: false },
  Happy:    { c: [[255, 200, 0], [255, 60, 150], [0, 220, 255], [120, 255, 40]], jump: true, every: 1, decay: .85, react: 1, strobe: false },
  Intense:  { c: [[255, 0, 0], [255, 0, 90], [130, 0, 255], [255, 30, 0]], jump: true, every: 1, decay: .78, react: 1, strobe: true },
  Euphoric: { c: [0, 1, 2, 3, 4, 5, 6].map(i => hsv(i * 51, 1, 1)), jump: true, every: 1, decay: .8, react: 1, strobe: true },
};
const STYLES = [
  { id: "mood", n: "Auto mood", d: "Reads the song's vibe" },
  { id: "jump", n: "Beat jump", d: "New color every beat" },
  { id: "pulse", n: "Bass pulse", d: "Glows with the bass" },
  { id: "spectrum", n: "Spectrum", d: "Pitch becomes color" },
  { id: "rainbow", n: "Rainbow ride", d: "Spins with the tempo" },
  { id: "strobe", n: "Strobe party", d: "Hard flashes" },
  { id: "fire", n: "Fire", d: "Flames that hit on beats" },
  { id: "flow", n: "Chill flow", d: "Soft, slow, relaxing" },
];
const R = { col: [255, 0, 200], target: [255, 0, 200], idx: 0, env: 0, hue: 0, beatN: 0, flash: 0 };
let style = load("style", "mood");
function curPal() {
  const p = $("palette").value;
  if (p === "auto") return MOODS[S.mood].c;
  if (p === "mine") { const [h] = rgb2hsv(...state.manual); return [hsv(h, 1, 1), hsv(h + 25, 1, 1), hsv(h - 25, 1, 1), hsv(h, .6, 1)]; }
  return PALETTES[p].c;
}
function syncFrame(t, dt) {
  const m = MOODS[S.mood], pal = curPal(), smooth = $("smooth").value / 100, maxB = $("maxB").value / 100, floor = $("floor").value / 100;
  const nb = S.n.bass, beat = S.beat;
  let col, level;
  const nextColor = (force) => { R.beatN++; if (force || R.beatN % m.every === 0) { R.idx = (R.idx + 1 + (Math.random() < .3 ? 1 : 0)) % pal.length; R.target = pal[R.idx]; } };
  const decay = d => Math.min(.97, d + smooth * .08);
  switch (style) {
    case "mood": {
      if (beat) { nextColor(false); R.env = Math.max(R.env, clamp(.6 + .25 * (S.strength - 1))); }
      R.col = mix(R.col, R.target, m.jump ? .55 * (1 - smooth * .7) : (.05 + .05 * (1 - smooth)));
      R.env = Math.max(R.env * decay(m.decay), nb * m.react * .85);
      col = R.col; level = floor + (1 - floor) * R.env; break;
    }
    case "jump": {
      if (beat) { nextColor(true); R.env = 1; R.col = R.target; }
      R.env = Math.max(R.env * decay(.84), nb * .5); col = R.col; level = floor + (1 - floor) * R.env; break;
    }
    case "pulse": {
      if (beat && ++R.beatN % 8 === 0) { R.idx = (R.idx + 1) % pal.length; R.target = pal[R.idx]; }
      R.col = mix(R.col, R.target, .04); R.env = lerp(R.env, Math.pow(nb, 1.4), .5 - smooth * .4);
      col = R.col; level = floor + (1 - floor) * R.env; break;
    }
    case "spectrum": {
      const hue = clamp((Math.log2(Math.max(S.cent, 200)) - 8) / 3) * 300;
      R.col = mix(R.col, hsv(hue, 1, 1), .25 - smooth * .2); R.env = lerp(R.env, S.n.loud, .4 - smooth * .3);
      col = R.col; level = floor + (1 - floor) * R.env; break;
    }
    case "rainbow": {
      R.hue += dt * (20 + 160 * S.arousal); if (beat) { R.hue += 40; R.env = 1; }
      R.env = Math.max(R.env * decay(.86), nb * .6); col = hsv(R.hue, 1, 1); level = floor + (1 - floor) * R.env; break;
    }
    case "strobe": {
      if (beat) { nextColor(true); R.env = 1; }
      R.env *= .55; col = S.strength > 1.5 && Math.random() < .5 ? [255, 255, 255] : R.target; level = R.env > .15 ? R.env : floor * .5; break;
    }
    case "fire": {
      if (beat) R.env = 1;
      R.env = Math.max(R.env * decay(.85), nb * .7);
      col = mix([255, 20, 0], [255, 140, 0], clamp(S.n.mid * .8 + noise(t * 9, 1) * .3)); level = clamp(.25 + .75 * R.env * (.8 + .2 * noise(t * 20, 2))); break;
    }
    case "flow": default: {
      R.hue += dt * (6 + 30 * S.arousal); const base = pal[Math.floor(R.hue / 40) % pal.length], nxt = pal[(Math.floor(R.hue / 40) + 1) % pal.length];
      col = mix(base, nxt, (R.hue / 40) % 1); level = .35 + .65 * S.smoothLoud; break;
    }
  }
  // drops and strobes on big hits
  if (S.drop && $("drops").checked) { R.flash = 1; $("viz").classList.remove("dropFlash"); void $("viz").offsetWidth; $("viz").classList.add("dropFlash"); }
  if (beat && $("strobe").checked && (style === "mood" ? m.strobe : true) && S.strength > 1.7) R.flash = Math.max(R.flash, .75);
  if (R.flash > .02) { col = mix(col, [255, 255, 255], R.flash); level = Math.max(level, R.flash); R.flash *= .72; }
  if (!A.active || (A.src === "music" && audio.paused)) level = floor * .6;
  return col.map(x => x * clamp(level) * maxB);
}
function renderStyles() {
  const w = $("styles"); w.innerHTML = "";
  STYLES.forEach(s => { const b = document.createElement("button"); b.innerHTML = `${s.n}<small>${s.d}</small>`; b.classList.toggle("on", s.id === style);
    b.onclick = () => { style = s.id; save("style", style); renderStyles(); }; w.appendChild(b); });
}
Object.entries(PALETTES).forEach(([k, p]) => { const o = document.createElement("option"); o.value = k; o.textContent = p.n; $("palette").appendChild(o); });

// tuning sliders (persisted)
const TUNE = { sens: [60, v => v + "%"], maxB: [100, v => v + "%"], floor: [12, v => v + "%"], smooth: [35, v => v + "%"], delay: [120, v => v + " ms"] };
for (const [k, [d, f]] of Object.entries(TUNE)) {
  const el = $(k); el.value = load("t_" + k, d); $(k + "Val").textContent = f(+el.value);
  el.oninput = () => { $(k + "Val").textContent = f(+el.value); save("t_" + k, +el.value); if (k === "delay" && A.delay) A.delay.delayTime.value = el.value / 1000; };
}
$("palette").value = load("palette", "auto"); $("palette").onchange = e => save("palette", e.target.value);
$("drops").checked = load("drops", true); $("drops").onchange = e => save("drops", e.target.checked);
$("strobe").checked = load("strobeOn", false); $("strobe").onchange = e => save("strobeOn", e.target.checked);

function startSync() {
  ensureCtx(); A.active = true; connectAnalyser();
  if (!(driver && driver.id === "sync")) { stopDriver(); setDriver("sync", syncFrame); }
  $("syncToggle").textContent = "Stop sync"; $("syncToggle").classList.remove("primary");
}
function stopSyncUI() { $("syncToggle").textContent = "Start sync"; $("syncToggle").classList.add("primary"); }
function stopSync() {
  A.active = false; if (driver && driver.id === "sync") driver = null; stopSyncUI();
  if (A.src !== "music" && A.live) { A.live.getTracks().forEach(t => t.stop()); A.live = null; A.liveNode = null; setSource("music"); }
  output(state.manual);
}
$("syncToggle").onclick = () => {
  if (driver && driver.id === "sync") return stopSync();
  if (A.src === "music" && !tracks.length) { toast("Choose your music folder first"); return; }
  startSync(); if (A.src === "music" && audio.paused) { if (cur < 0) playIndex(0); else audio.play(); }
};

// visualizer
const viz = $("viz"), vctx = viz.getContext("2d");
let ring = 0;
function drawViz() {
  requestAnimationFrame(drawViz);
  if (!$("page-sync").classList.contains("on")) return;
  const w = viz.width, h = viz.height; vctx.clearRect(0, 0, w, h);
  const [r, g, b] = liveColor, mx = Math.max(r, g, b, 1), vis = `rgb(${[r, g, b].map(x => Math.round(x / mx * 255))})`;
  if (!A.ctx || !A.active) {
    vctx.fillStyle = "rgba(255,255,255,.35)"; vctx.font = "600 34px system-ui"; vctx.textAlign = "center";
    vctx.fillText(A.src === "music" ? "Play a song to start the show" : "Press Start sync", w / 2, h / 2 + 10); return;
  }
  A.an.getByteFrequencyData(A.buf);
  const bars = 72, gap = 6, bw = (w - gap * (bars - 1)) / bars, hz = A.ctx.sampleRate / A.an.fftSize;
  vctx.shadowBlur = 24; vctx.shadowColor = vis;
  for (let i = 0; i < bars; i++) {
    const f0 = 30 * Math.pow(16000 / 30, i / bars), f1 = 30 * Math.pow(16000 / 30, (i + 1) / bars);
    let s = 0, n = 0; for (let k = Math.floor(f0 / hz); k <= Math.ceil(f1 / hz); k++) { s += A.buf[k] || 0; n++; }
    const v = s / n / 255, bh = Math.max(4, Math.pow(v, 1.5) * h * .92);
    const grad = vctx.createLinearGradient(0, h, 0, h - bh); grad.addColorStop(0, "rgba(94,231,255,.8)"); grad.addColorStop(1, vis);
    vctx.fillStyle = grad; vctx.fillRect(i * (bw + gap), h - bh, bw, bh);
  }
  vctx.shadowBlur = 0;
  if (S.beat) ring = 1;
  if (ring > .02) { vctx.strokeStyle = vis; vctx.globalAlpha = ring; vctx.lineWidth = 6;
    vctx.beginPath(); vctx.arc(w / 2, h / 2, 40 + (1 - ring) * 260, 0, 7); vctx.stroke(); vctx.globalAlpha = 1; ring *= .9; }
  // meters + labels (cheap DOM updates)
  $("mBass").style.width = S.n.bass * 100 + "%"; $("mMid").style.width = S.n.mid * 100 + "%";
  $("mHigh").style.width = S.n.high * 100 + "%"; $("mEnergy").style.width = S.arousal * 100 + "%";
  $("moodName").textContent = S.mood; $("bpm").textContent = S.bpm ? Math.round(S.bpm) + " bpm" : "—";
}

// ───────────────────────── library & player ─────────────────────────
let tracks = [], albums = [], queue = [], cur = -1, curAlbum = null, shuffle = load("shuffle", false), repeat = load("repeat", "all"), curUrl = null;
const AUDIO_RE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i, IMG_RE = /\.(jpe?g|png|webp)$/i;
function parseTitle(name) {
  let t = name.replace(/\.[^.]+$/, ""); const parts = t.split(" - "); t = parts[parts.length - 1];
  return t.replace(/^\d{1,3}\s*[-._)]?\s+/, "").trim() || name;
}
function parseAlbum(folder) { const p = folder.split(" - "); return p.length > 1 ? { name: p[p.length - 1], artist: p.slice(0, -1).join(" - ") } : { name: folder, artist: "" }; }
async function addEntries(entries) { // entries: [{path:[...dirs], name, get:()=>Promise<File>, file?}]
  const covers = {};
  for (const e of entries) if (IMG_RE.test(e.name)) { const k = e.path.join("/"); if (!covers[k] || /cover|folder|front/i.test(e.name)) covers[k] = e; }
  const coverUrls = {};
  for (const [k, e] of Object.entries(covers)) { try { coverUrls[k] = URL.createObjectURL(await e.get()); } catch { } }
  const byAlbum = {};
  for (const e of entries) {
    if (!AUDIO_RE.test(e.name)) continue;
    const key = e.path.join("/") || "Songs", folder = e.path[e.path.length - 1] || "Songs";
    if (!byAlbum[key]) { const a = parseAlbum(folder); byAlbum[key] = { key, ...a, cover: coverUrls[e.path.join("/")] || null, tracks: [] }; albums.push(byAlbum[key]); }
    const t = { name: e.name, title: parseTitle(e.name), album: byAlbum[key], get: e.get };
    byAlbum[key].tracks.push(t);
  }
  albums.forEach(a => a.tracks.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })));
  albums.sort((x, y) => x.name.localeCompare(y.name));
  tracks = albums.flatMap(a => a.tracks);
  renderLibrary();
  toast(`Loaded ${tracks.length} songs in ${albums.length} albums`);
}
async function walkDir(dir, path = [], out = []) {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "directory") await walkDir(h, [...path, name], out);
    else if (AUDIO_RE.test(name) || IMG_RE.test(name)) out.push({ path, name, get: () => h.getFile() });
  }
  return out;
}
async function loadDirHandle(h) {
  albums = []; tracks = [];
  $("libHint").textContent = "Reading " + h.name + "…";
  const entries = await walkDir(h, [h.name]);
  // songs directly in the chosen folder count as an album named after it
  await addEntries(entries.map(e => ({ ...e, path: e.path.length > 1 ? e.path.slice(1) : e.path })));
  $("libHint").textContent = "Library: " + h.name + " · songs stay on this device.";
}
$("pickFolder").onclick = async () => {
  if (window.showDirectoryPicker) {
    try { const h = await showDirectoryPicker({ id: "music", mode: "read", startIn: "music" }); await idbSet("dir", h); await loadDirHandle(h); $("reconnectLib").hidden = true; }
    catch (e) { if (e.name !== "AbortError") toast("Couldn't open folder: " + e.message); }
  } else $("dirInput").click();
};
$("pickFiles").onclick = () => $("fileInput").click();
function fromFileList(list) {
  albums = []; tracks = [];
  addEntries([...list].map(f => { const parts = (f.webkitRelativePath || f.name).split("/"); parts.pop();
    return { path: parts.length > 1 ? parts.slice(1) : parts.length ? parts : ["Songs"], name: f.name, get: async () => f }; }));
}
$("dirInput").onchange = e => fromFileList(e.target.files);
$("fileInput").onchange = e => fromFileList(e.target.files);
$("reconnectLib").onclick = async () => {
  const h = await idbGet("dir"); if (!h) return;
  try { if ((await h.requestPermission({ mode: "read" })) === "granted") { await loadDirHandle(h); $("reconnectLib").hidden = true; } } catch (e) { toast(e.message); }
};
function renderLibrary() {
  $("libCount").textContent = tracks.length ? `${tracks.length} songs` : "";
  const aw = $("albums"); aw.innerHTML = "";
  const all = document.createElement("button"); all.className = "album" + (curAlbum == null ? " on" : "");
  all.innerHTML = `<div class="art" style="background:linear-gradient(135deg,#ff4fd8,#5a20ff,#00e5ff)">♫</div><div class="meta"><b>All songs</b><small>${tracks.length} songs</small></div>`;
  all.onclick = () => { curAlbum = null; renderLibrary(); }; aw.appendChild(all);
  albums.forEach(a => {
    const b = document.createElement("button"); b.className = "album" + (curAlbum === a ? " on" : "");
    const art = document.createElement("div"); art.className = "art"; if (a.cover) art.style.backgroundImage = `url(${a.cover})`; else art.textContent = "♪";
    const meta = document.createElement("div"); meta.className = "meta";
    const bt = document.createElement("b"); bt.textContent = a.name; const sm = document.createElement("small"); sm.textContent = `${a.tracks.length} songs`;
    meta.append(bt, sm); b.append(art, meta); b.onclick = () => { curAlbum = a; renderLibrary(); }; aw.appendChild(b);
  });
  renderTracks();
}
function visibleTracks() {
  const q = $("search").value.trim().toLowerCase();
  let list = curAlbum ? curAlbum.tracks : tracks;
  if (q) list = tracks.filter(t => (t.title + " " + t.album.name).toLowerCase().includes(q));
  return list;
}
function renderTracks() {
  const w = $("tracks"), list = visibleTracks(); w.innerHTML = "";
  const nowT = queue[cur];
  list.forEach((t, i) => {
    const d = document.createElement("div"); d.className = "track" + (t === nowT ? " now" : "");
    const n = document.createElement("span"); n.className = "n"; n.textContent = t === nowT && !audio.paused ? "♪" : i + 1;
    const ti = document.createElement("span"); ti.className = "t"; ti.textContent = t.title;
    const al = document.createElement("span"); al.className = "a"; al.textContent = t.album.name;
    d.append(n, ti, al); d.onclick = () => { setQueue(list, i); }; w.appendChild(d);
  });
}
$("search").oninput = renderTracks;
function setQueue(list, i) {
  queue = list.slice(); let start = queue[i];
  if (shuffle) { queue = shuffled(queue); queue.splice(queue.indexOf(start), 1); queue.unshift(start); i = 0; }
  playIndex(i);
}
const shuffled = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
$("shuffleAll").onclick = () => { if (!tracks.length) return toast("Choose your music folder first"); queue = shuffled(tracks); shuffle = true; save("shuffle", true); updateModes(); playIndex(0); };
async function playIndex(i) {
  if (!queue.length) queue = visibleTracks().slice();
  if (!queue.length) return;
  cur = (i + queue.length) % queue.length; const t = queue[cur];
  try {
    const f = await t.get(); if (curUrl) URL.revokeObjectURL(curUrl); curUrl = URL.createObjectURL(f);
    ensureCtx(); if (A.src !== "music") await setSource("music");
    audio.src = curUrl; await audio.play();
    startSync();
  } catch (e) { toast("Can't play " + t.title + ": " + e.message); log("play error: " + e.message); return; }
  $("mini").classList.add("show");
  $("miniTitle").textContent = t.title; $("miniAlbum").textContent = t.album.name + (t.album.artist ? " · " + t.album.artist : "");
  $("miniCover").style.backgroundImage = t.album.cover ? `url(${t.album.cover})` : "linear-gradient(135deg,#ff4fd8,#5a20ff)";
  renderTracks();
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.album.artist || "Lumen", album: t.album.name, artwork: t.album.cover ? [{ src: t.album.cover, sizes: "512x512" }] : [] });
  }
}
function next(auto) {
  if (repeat === "one" && auto) { audio.currentTime = 0; audio.play(); return; }
  if (cur + 1 >= queue.length && repeat === "off" && auto) { audio.pause(); return; }
  playIndex(cur + 1);
}
function prev() { if (audio.currentTime > 3) audio.currentTime = 0; else playIndex(cur - 1); }
function togglePlay() { if (!audio.src) { if (tracks.length) setQueue(visibleTracks(), 0); else toast("Choose your music folder first"); return; } ensureCtx(); audio.paused ? audio.play() : audio.pause(); }
audio.onended = () => next(true);
audio.onplay = () => { $("playBtn").textContent = "⏸"; renderTracks(); if (A.src === "music") startSync(); };
audio.onpause = () => { $("playBtn").textContent = "▶"; renderTracks(); };
audio.ontimeupdate = () => { if (!seeking) $("seek").value = audio.duration ? audio.currentTime / audio.duration * 1000 : 0; $("tCur").textContent = fmtT(audio.currentTime); $("tDur").textContent = fmtT(audio.duration); };
let seeking = false;
$("seek").oninput = () => { seeking = true; $("tCur").textContent = fmtT($("seek").value / 1000 * audio.duration); };
$("seek").onchange = () => { audio.currentTime = $("seek").value / 1000 * audio.duration; seeking = false; };
$("playBtn").onclick = togglePlay; $("nextBtn").onclick = () => next(false); $("prevBtn").onclick = prev;
$("vol").value = load("vol", 80); $("vol").oninput = e => { save("vol", +e.target.value); if (A.gain) A.gain.gain.value = e.target.value / 100; };
function updateModes() { $("shufBtn").classList.toggle("on", shuffle); $("repBtn").classList.toggle("on", repeat !== "off"); $("repBtn").textContent = repeat === "one" ? "🔂" : "🔁"; }
$("shufBtn").onclick = () => { shuffle = !shuffle; save("shuffle", shuffle); updateModes(); if (shuffle && queue.length) { const t = queue[cur]; queue = shuffled(queue); queue.splice(queue.indexOf(t), 1); queue.unshift(t); cur = 0; } };
$("repBtn").onclick = () => { repeat = repeat === "all" ? "one" : repeat === "one" ? "off" : "all"; save("repeat", repeat); updateModes(); toast("Repeat: " + repeat); };
if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", () => audio.play()); navigator.mediaSession.setActionHandler("pause", () => audio.pause());
  navigator.mediaSession.setActionHandler("nexttrack", () => next(false)); navigator.mediaSession.setActionHandler("previoustrack", prev);
}
// tiny IndexedDB store for the folder handle
function idb() { return new Promise((res, rej) => { const r = indexedDB.open("lumen", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbSet(k, v) { const db = await idb(); return new Promise(r => { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").put(v, k); tx.oncomplete = r; }); }
async function idbGet(k) { const db = await idb(); return new Promise(r => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); }
async function restoreLibrary() {
  if (!window.showDirectoryPicker) return;
  try {
    const h = await idbGet("dir"); if (!h) return;
    if ((await h.queryPermission({ mode: "read" })) === "granted") await loadDirHandle(h);
    else { $("reconnectLib").hidden = false; $("reconnectLib").textContent = "Reload “" + h.name + "”"; }
  } catch { }
}

// ───────────────────────── timers ─────────────────────────
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const timers = load("timers", [{ type: 0, label: "Turn on", enabled: false, time: "07:00", days: 0x7f }, { type: 1, label: "Turn off", enabled: false, time: "23:00", days: 0x7f }]);
function renderTimers() {
  const w = $("timers"); w.innerHTML = "";
  timers.forEach(t => {
    const d = document.createElement("div"); d.className = "timer";
    d.innerHTML = `<div class="row" style="justify-content:space-between"><label class="switch" style="flex:1">${t.label} <input type="checkbox" ${t.enabled ? "checked" : ""} data-k="enabled"></label>
      <input type="time" value="${t.time}" data-k="time" style="width:auto"></div>
      <div class="days" style="margin-top:8px">${DAYS.map((n, b) => `<label><input type="checkbox" data-day="${b}" ${t.days >> b & 1 ? "checked" : ""}><span>${n}</span></label>`).join("")}</div>`;
    d.querySelector("[data-k=enabled]").onchange = e => { t.enabled = e.target.checked; save("timers", timers); };
    d.querySelector("[data-k=time]").onchange = e => { t.time = e.target.value; save("timers", timers); };
    d.querySelectorAll("[data-day]").forEach(c => c.onchange = () => { const b = +c.dataset.day; t.days = c.checked ? t.days | (1 << b) : t.days & ~(1 << b); save("timers", timers); });
    w.appendChild(d);
  });
}
$("saveTimers").onclick = async () => {
  if (!ch) return toast("Connect the light first");
  if (proto === "triones") return toast("This light version doesn't support saved schedules");
  const n = new Date(); await send(F.clock(n.getHours(), n.getMinutes(), n.getSeconds(), n.getDay()));
  for (const t of timers) { const [h, m] = t.time.split(":").map(Number); await send(F.timer(h, m, t.type, (t.days & 0x7f) | (t.enabled && t.days ? 0x80 : 0))); }
  toast("Schedule saved to the light");
};
// sunrise alarm (app-driven)
$("wakeTime").value = load("wakeTime", "07:00"); $("wakeLen").value = load("wakeLen", "20"); $("wakeOn").checked = load("wakeOn", false);
const wakeInfo = () => $("wakeInfo").textContent = $("wakeOn").checked ? `Sunrise starts ${$("wakeLen").value} min before ${$("wakeTime").value}.` : "";
["wakeTime", "wakeLen", "wakeOn"].forEach(k => $(k).onchange = e => { save(k, e.target.type === "checkbox" ? e.target.checked : e.target.value); wakeInfo(); });
let wakeFired = "";
setInterval(() => {
  if (!$("wakeOn").checked) return;
  const [h, m] = $("wakeTime").value.split(":").map(Number), len = +$("wakeLen").value, n = new Date();
  const start = new Date(n); start.setHours(h, m, 0, 0); start.setMinutes(start.getMinutes() - len);
  const key = n.toDateString();
  if (wakeFired !== key && n >= start && n - start < 60000) { wakeFired = key; $("rampMin").value = len; startScene("sunrise"); toast("☀ Good morning — sunrise started"); }
}, 15000);

// ───────────────────────── settings & detect wizard ─────────────────────────
Object.entries(PROTOCOLS).forEach(([k, p]) => { const o = document.createElement("option"); o.value = k; o.textContent = p.name; $("proto").appendChild(o); });
function setProto(k) { proto = k; save("proto", k); $("proto").value = k;
  $("protoNow").textContent = "Using: " + PROTOCOLS[k].name + (ch ? " on channel " + ch.uuid.slice(4, 8).toUpperCase() : "") + ", write mode " + $("writeMode").value; }
$("proto").onchange = e => setProto(e.target.value);
function fillCharSelect() { const s = $("charSel"); s.innerHTML = "";
  writables.forEach(c => { const o = document.createElement("option"); o.value = c.uuid; o.textContent = c.uuid.slice(4, 8).toUpperCase() + " (service " + c.service.uuid.slice(4, 8).toUpperCase() + ")"; s.appendChild(o); });
  if (ch) s.value = ch.uuid; setProto(proto); }
$("charSel").onchange = e => { ch = writables.find(c => c.uuid === e.target.value) || ch; save("char", ch.uuid); setProto(proto); };
$("writeMode").value = load("writeMode", "auto"); $("writeMode").onchange = e => save("writeMode", e.target.value);
$("rate").value = load("rate", 25); $("rateVal").textContent = $("rate").value;
$("rate").oninput = e => { $("rateVal").textContent = e.target.value; save("rate", +e.target.value); minGap = 1000 / e.target.value; };
$("order").value = load("order", "1,2,3");
$("sendOrder").onclick = () => { const [a, b, c] = $("order").value.split(",").map(Number); send(F.order(a, b, c)); save("order", $("order").value); };
$("showAll").checked = load("showAll", false); $("showAll").onchange = e => save("showAll", e.target.checked);
$("autoRe").checked = load("autoRe", true); $("autoRe").onchange = e => save("autoRe", e.target.checked);

let wiz = null;
function buildCombos() {
  const rank = c => { const i = PREFERRED_CHARS.findIndex(p => c.uuid.startsWith(p)); return i < 0 ? 99 : i; };
  const out = [];
  for (const c of [...writables].sort((a, b) => rank(a) - rank(b))) for (const p of ["melk", "elk", "triones"]) for (const w of ["noresp", "resp"]) {
    if (w === "noresp" && !c.properties.writeWithoutResponse) continue; if (w === "resp" && !c.properties.write) continue; out.push({ c, p, w }); }
  return out;
}
async function wizTry() { const { c, p, w } = wiz.list[wiz.i]; ch = c; proto = p; $("writeMode").value = w;
  $("wizText").innerHTML = `Test ${wiz.i + 1} of ${wiz.list.length}: sending “on + red”…<br><b>Did the light turn red?</b>`;
  await send(PROTOCOLS[p].on()); await sleep(250); await send(PROTOCOLS[p].rgb(255, 0, 0)); }
$("detectBtn").onclick = () => { if (!ch) return toast("Connect first"); stopDriver();
  wiz = { list: buildCombos(), i: 0, saved: { ch, proto, w: $("writeMode").value } }; $("wizard").hidden = false; wizTry(); };
$("wizYes").onclick = () => { const { c, p, w } = wiz.list[wiz.i]; ch = c; save("char", c.uuid); save("writeMode", w); setProto(p); fillCharSelect(); $("wizard").hidden = true; toast("Found it! Settings saved"); wiz = null; };
$("wizNo").onclick = () => { wiz.i++; if (wiz.i >= wiz.list.length) { $("wizText").innerHTML = "None worked. Send Claude the line below and the log."; ch = wiz.saved.ch; proto = wiz.saved.proto; $("writeMode").value = wiz.saved.w; return; } wizTry(); };
$("wizStop").onclick = () => { if (wiz) { ch = wiz.saved.ch; proto = wiz.saved.proto; $("writeMode").value = wiz.saved.w; } wiz = null; $("wizard").hidden = true; };

// ───────────────────────── tabs, keys, init ─────────────────────────
const TABS = ["home", "sync", "scenes", "effects", "timers", "settings"];
function showTab(t) {
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("on", p.id === "page-" + t)); save("tab", t);
}
document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => showTab(b.dataset.tab));
document.addEventListener("keydown", e => {
  if (e.target.matches("input[type=text],input[type=search],input[type=number],input[type=time],select")) return;
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.key === "ArrowRight") next(false); else if (e.key === "ArrowLeft") prev();
  else if (e.key.toLowerCase() === "l") setPower(!state.on);
  else if (e.key.toLowerCase() === "s") $("syncToggle").click();
  else if (/^[1-6]$/.test(e.key)) showTab(TABS[+e.key - 1]);
});
$("connectBtn").onclick = connect;
$("pwrBtn").onclick = () => setPower(!state.on);

$("bright").value = state.bright; $("brightVal").textContent = state.bright + "%";
[state.h, state.s] = rgb2hsv(...state.manual); $("picker").value = rgb2hex(state.manual); $("sat").value = Math.round(state.s * 100); $("satVal").textContent = $("sat").value + "%";
$("pwrBtn").classList.toggle("on", state.on); liveColor = state.manual.slice();
drawWheel(); renderFavs(); renderFx(); renderStyles(); renderTimers(); updateModes(); wakeInfo(); renderLibrary(); setProto(proto);
showTab(load("tab", "home"));
requestAnimationFrame(paintLive); requestAnimationFrame(drawViz);
restoreLibrary();

if (!navigator.bluetooth) {
  const b = $("noBt"); b.style.display = "block";
  b.innerHTML = /iPhone|iPad|iPod/.test(navigator.userAgent)
    ? "iPhone and iPad browsers can't use Bluetooth. Open this page in the free <b>Bluefy</b> browser."
    : "This browser can't use Bluetooth. Open this page in <b>Chrome</b> or <b>Edge</b>.";
  $("connectBtn").disabled = true;
} else autoReconnect();
if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) document.querySelector("[data-src=pc]").style.display = "none";
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => { });
