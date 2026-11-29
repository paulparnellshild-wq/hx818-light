"use strict";
/* Lumen — multi-light controller (HX-818 / Magic Lantern, Keepsmile, ELK-BLEDOM, Triones).
   Needs utils.js, protocols.js and scenes.js loaded first.
   Sections: lights · targets & output · home · scenes · effects · lights tab · audio engine ·
             screen sync · library & player · timers · settings · init */

const APP_VERSION = "21";
function log(m) { const el = $("log"); el.textContent = new Date().toLocaleTimeString() + "  " + m + "\n" + el.textContent.slice(0, 8000); }
let toastT; function toast(m) { const t = $("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400); }

// ───────────────────────── lights ─────────────────────────
let minGap = 1000 / load("rate", 25);
const lightCfgs = load("lights", {});
const lights = [];

class Light {
  constructor(device) {
    this.device = device; this.id = device.id;
    // carry over settings from the single-light version of the app (that was the HX-818)
    const legacy = Object.keys(lightCfgs).length === 0 && load("proto", null) && !/^KS/i.test(device.name || "")
      ? { proto: load("proto", null), char: load("char", null), writeMode: load("writeMode", "auto"), bright: load("bright", 100) } : {};
    this.cfg = Object.assign({ name: device.name || "Light", proto: null, char: null, writeMode: "auto", bright: 100, cal: [100, 100, 100], gamma: 2.2, inGroup: true, order: "1,2,3" }, legacy, lightCfgs[this.id] || {});
    if (this.cfg.gamma == null) this.cfg.gamma = 2.2;
    this.ch = null; this.writables = []; this.cmds = []; this.color = null; this.running = false; this.lastColor = ""; this.lastT = 0;
    this.on = true; this.shown = [0, 0, 0]; this.lastRaw = null; this.manualOff = false; this.status = "Not connected"; this.busy = false;
    device.addEventListener("gattserverdisconnected", () => this.onDisconnect());
  }
  persist() { lightCfgs[this.id] = this.cfg; save("lights", lightCfgs); }
  get P() { return PROTOCOLS[this.cfg.proto] || PROTOCOLS.melk; }
  get connected() { return !!(this.ch && this.device.gatt && this.device.gatt.connected); }
  useNoResp() { const m = this.cfg.writeMode; if (m === "noresp") return true; if (m === "resp") return false; return !!(this.ch && this.ch.properties.writeWithoutResponse); }
  async raw(bytes) {
    const data = new Uint8Array(bytes);
    if (this.useNoResp() && this.ch.writeValueWithoutResponse) await this.ch.writeValueWithoutResponse(data);
    else if (this.ch.writeValueWithResponse) await this.ch.writeValueWithResponse(data);
    else await this.ch.writeValue(data);
  }
  // f is one frame, or a list of frames and pauses (numbers = milliseconds to wait)
  send(f) { if (!f) return Promise.resolve(); this.color = null; /* a stale color must not override this command */ if (f.some(x => Array.isArray(x))) f.forEach(x => this.cmds.push(x)); else this.cmds.push(f); this.lastColor = ""; return this.pump(); }
  async seq(f) { for (const x of (f.some(y => Array.isArray(y)) ? f : [f])) { if (typeof x === "number") await sleep(x); else await this.raw(x).catch(() => { }); } }
  sendColor(c) { this.color = c; this.pump(); }
  sendBright(v) { if (!this.P.bright) return; this.briQ = Math.round(clamp(v, 1, 100)); this.pump(); }
  streamConfirmed() { return !!(this.ch && this.ch.properties.write && this.ch.writeValueWithResponse && !this.noConfirm && this.cfg.stream !== "fast"); }
  async pump() {
    if (this.running || !this.ch) { if (!this.ch) { this.cmds.length = 0; this.color = null; } return; }
    this.running = true;
    try {
      while (this.ch && (this.cmds.length || this.color || this.briQ != null)) {
        if (this.cmds.length) {
          const b = this.cmds.shift();
          if (typeof b === "number") { await sleep(b); continue; }
          try { await this.raw(b); log(this.cfg.name + " → " + b.map(x => x.toString(16).padStart(2, "0")).join(" ")); }
          catch (e) { log(this.cfg.name + " write failed: " + e.message); await sleep(30); }
          await sleep(this.cfg.proto === "ks14" ? 50 : 5); // KS14 needs a short gap between frames
          continue;
        }
        if (this.briQ != null && !this.cmds.length) { // brightness pulses (wall light moving to the beat)
          const v = this.briQ; this.briQ = null; if (v === this.lastBri) continue;
          const gapB = (this.streamConfirmed() ? 0 : 1000 / 12) - (performance.now() - this.lastT); if (gapB > 0) await sleep(gapB);
          this.lastT = performance.now();
          try { const d = new Uint8Array(this.P.bright(v, this)); if (this.streamConfirmed()) await this.ch.writeValueWithResponse(d); else await this.raw(d); this.lastBri = v; } catch { await sleep(30); }
          continue;
        }
        // Color stream. "Write without response" returns before the color is really sent, so the computer's
        // Bluetooth queue silently fills up and the light falls further and further behind the music.
        // Writing *with* response waits until the light has the color, so there's never a backlog: the light
        // always gets the newest color. Lights that can't do that get a safe, slower rate instead.
        const confirmed = this.streamConfirmed();
        const gap = Math.max(minGap, confirmed ? 0 : 1000 / 12) - (performance.now() - this.lastT); if (gap > 0) await sleep(gap);
        const c = this.color; this.color = null; if (!c) continue;
        const k = c.join(","); if (k === this.lastColor) continue;
        const t0 = performance.now(); this.lastT = t0; this.lastRaw = c;
        try {
          const data = new Uint8Array(this.P.rgb(c[0], c[1], c[2], this));
          if (confirmed) await this.ch.writeValueWithResponse(data); else await this.raw(data);
          const lat = performance.now() - t0; this.lat = this.lat ? lerp(this.lat, confirmed ? lat : Math.max(lat, 70), .15) : (confirmed ? lat : 70);
          this.lastColor = k; this.respFails = 0;
        } catch (e) {
          if (confirmed && ++this.respFails >= 3) { this.noConfirm = true; log(this.cfg.name + ": confirmed writes not supported, using paced mode"); }
          if (!/in progress/i.test(e.message)) log(this.cfg.name + " color failed: " + e.message); await sleep(40);
        }
      }
    } finally { this.running = false; }
  }
  async open() {
    this.status = "Connecting…"; renderLights();
    let server; // some controllers (e.g. MELK-OA21) only accept the connection after a few tries
    for (let a = 0; a < 4; a++) { try { server = await this.device.gatt.connect(); break; } catch (e) { if (a === 3) { this.status = "Couldn't connect"; renderLights(); throw e; } this.status = `Connecting… (try ${a + 2})`; renderLights(); await sleep(900); } }
    const found = [];
    for (const s of await server.getPrimaryServices().catch(() => []))
      for (const c of await s.getCharacteristics().catch(() => [])) if (c.properties.write || c.properties.writeWithoutResponse) found.push(c);
    this.info = found.map(c => `${c.service.uuid.slice(4, 8)}/${c.uuid.slice(4, 8)}`).join(", ");
    log(`${this.cfg.name} (${this.device.name || "?"}) writable: ${this.info || "none"}`);
    if (!found.length) { this.status = "No writable channel"; renderLights(); throw new Error("no writable channel"); }
    this.writables = found;
    this.ch = found.find(c => c.uuid === this.cfg.char) || PREFERRED_CHARS.map(p => found.find(c => c.uuid.startsWith(p))).find(Boolean) || found[0];
    if (!this.cfg.proto) this.cfg.proto = guessProto(this.device.name, this.ch.uuid);
    this.persist();
    if (this.P.init) await this.send(this.P.init());
    this.status = "Connected"; renderAll();
  }
  async onDisconnect() {
    this.ch = null; this.status = "Disconnected"; renderAll();
    if (this.manualOff || !$("autoRe").checked) { this.manualOff = false; return; }
    this.status = "Reconnecting…"; renderLights();
    for (let i = 0; i < 6; i++) { try { await sleep(800 * (i + 1)); await this.open(); toast(this.cfg.name + " reconnected"); return; } catch { } }
    this.status = "Disconnected — tap Connect"; renderLights();
  }
  async identify() {
    this.busy = true; for (let i = 0; i < 6; i++) { this.sendColor(i % 2 ? [0, 0, 0] : [255, 255, 255]); await sleep(260); }
    this.busy = false; this.lastColor = ""; outLight(this, lastBase || state.manual);
  }
}

async function addLight() {
  if (!navigator.bluetooth) return toast("This browser can't use Bluetooth");
  try {
    const dev = await navigator.bluetooth.requestDevice($("showAll").checked
      ? { acceptAllDevices: true, optionalServices: SERVICES }
      : { filters: [...NAME_PREFIXES.map(p => ({ namePrefix: p })), ...SERVICES.map(s => ({ services: [s] }))], optionalServices: SERVICES });
    let l = lights.find(x => x.id === dev.id);
    if (!l) { l = new Light(dev); lights.push(l); }
    await l.open();
    toast("Connected " + l.cfg.name);
  } catch (e) { if (e.name !== "NotFoundError") toast("Couldn't connect: " + e.message); renderAll(); }
}
async function autoReconnect() {
  if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return;
  try {
    for (const d of await navigator.bluetooth.getDevices()) {
      if (!lightCfgs[d.id] && Object.keys(lightCfgs).length) continue;
      let l = lights.find(x => x.id === d.id); if (!l) { l = new Light(d); lights.push(l); }
      if (!l.connected) l.open().catch(() => { l.status = "Out of range — tap Connect"; renderLights(); });
    }
    renderAll();
  } catch { }
}

// ───────────────────────── targets & output ─────────────────────────
let target = load("target", "all"), groupMode = load("groupMode", "spread");
const T = () => lights.filter(l => l.connected && !l.busy && (target === "all" ? l.cfg.inGroup : l.id === target));
const state = { bright: 100, h: 300, s: 1, manual: hex2rgb(load("color", "#ff4fd8")) };
let driver = null, lastBase = null, liveColor = state.manual.slice(), liveDirty = true;

// Smooth transitions: when the color, scene or effect changes, each light glides from what it shows now
// to the new look instead of snapping.
const fadeMs = () => $("fadeOn").checked ? +$("fadeTime").value * 1000 : 0;
function startFade() { const d = fadeMs(); if (!d) return; const now = performance.now(); T().forEach(l => { if (l.on) l.fade = { from: l.shown.slice(), t0: now, d }; }); }
function outLight(l, c) {
  if (!l.on || !c) return;
  if (l.fade) { const k = (performance.now() - l.fade.t0) / l.fade.d; l.fadeTarget = c; if (k < 1) c = mix(l.fade.from, c, ease(k)); else l.fade = null; }
  rawOut(l, c);
}
function rawOut(l, c) {
  const k = l.P.hwBright ? 1 : l.cfg.bright / 100;
  let o = [c[0] * l.cfg.cal[0] / 100 * k, c[1] * l.cfg.cal[1] / 100 * k, c[2] * l.cfg.cal[2] / 100 * k];
  // Color accuracy: screens use gamma-encoded colors, LEDs are linear. Correct the color *mix* with gamma
  // but keep the overall brightness, so e.g. orange stops looking yellow and pink stops looking white.
  const m = Math.max(o[0], o[1], o[2]);
  if (m > 0 && l.cfg.gamma > 1.01) o = o.map(x => m * Math.pow(x / m, l.cfg.gamma));
  // color order is fixed in the app (some controllers ignore the hardware "pin order" command)
  if (l.cfg.order && l.cfg.order !== "1,2,3") { const p = l.cfg.order.split(",").map(n => n - 1); o = p.map(i => o[i]); }
  o = o.map(x => Math.round(clamp(x, 0, 255)));
  l.shown = c.map(x => clamp(x, 0, 255)); l.sendColor(o);
}
function outAll(c) { lastBase = c; T().forEach(l => outLight(l, c)); liveColor = c; liveDirty = true; }
// color for light i of n when several lights play together
function groupColor(base, i, n, t) {
  if (n < 2 || target !== "all") return base;
  if (driver.flow) return driver.fn(t - i * driver.flow, 0);
  if (driver.same) return base;
  if (driver.id === "sync" && style === "split") return syncPerLight(i, n) || base;
  if (driver.id === "sync" && style === "smart" && groupMode !== "mirror") return smartPerLight(i, n) || base;
  if (groupMode === "mirror") return base;
  if (groupMode === "spread") {
    if (driver.perLight) return driver.perLight(i, n);
    if (driver.pure) return driver.fn(t + i * 2.5, 0);
    return hueShift(base, i * 360 / (n + 1));
  }
  if (groupMode === "alternate") { const ph = driver.id === "sync" ? R.beatN : Math.floor(t * 1.5); return ph % n === i ? base : scale(base, .1); }
  if (groupMode === "chase") return scale(base, .12 + .88 * (.5 + .5 * Math.cos(t * 3 - i * 2 * Math.PI / n)));
  return base;
}
function setPower(on) {
  const tl = target === "all" ? lights.filter(l => l.connected) : T();
  tl.forEach(l => { l.on = on; l.send(on ? l.P.on() : l.P.off()); });
  if (!on) { stopDriver(); clearFx(); liveColor = [0, 0, 0]; } liveDirty = true; renderTargets(); renderLights();
  $("pwrBtn").classList.toggle("on", on);
}
const anyOn = () => T().some(l => l.on);
function ensureOn() { T().forEach(l => { if (!l.on) { l.on = true; l.send(l.P.on()); } }); $("pwrBtn").classList.add("on"); }
const brightT = {};
const sendBright = (l, v) => (brightT[l.id] ||= throttle((lt, val) => lt.send(lt.P.bright(val, lt)), 90))(l, v);
function setBright(v) {
  state.bright = v; save("bright", v); $("brightVal").textContent = v + "%"; $("bright").value = v;
  T().forEach(l => { l.cfg.bright = v; l.persist(); if (l.P.bright) sendBright(l, v); else if (!driver) outLight(l, lastBase || state.manual); });
}

function setDriver(id, fn, extra = {}) {
  if (driver && driver.id !== id) stopDriver(true);
  if (!id.startsWith("fx:")) clearFx();
  if (!driver || driver.id !== id) startFade();
  driver = Object.assign({ id, fn, start: performance.now() / 1000 }, extra);
  ensureOn(); renderSceneGrid();
}
function stopDriver(replacing) {
  if (!driver) return;
  const d = driver; driver = null;
  if (d.id === "sync") { A.active = false; stopSyncUI(); }
  if (d.id === "screen") stopScreen();
  if (d.id === "focus") { $("focusBtn").textContent = "▶ Start focus"; $("focusClock").textContent = ""; }
  if (d.id === "daylight") { $("daylight").checked = false; save("daylight", false); }
  if (d.id === "sleep") { $("sleepBtn").textContent = "🌙 Sleep timer"; $("sleepInfo").textContent = "Slowly dims the lights (and the music) to off."; }
  if (!replacing && autopilot) stopAutopilot();
  renderSceneGrid();
}
function setManual(c) { startFade(); stopDriver(); clearFx(); ensureOn(); state.manual = c; save("color", rgb2hex(c)); outAll(c); }
function clearFx() { if (!curFxKey && !fxNative) return; curFxKey = null; fxNative = false; fxNativeLights = []; liveDirty = true; renderFx(); }

// master loop: audio analysis, then the active driver paints every target light
let lastTick = performance.now();
function tick() {
  const now = performance.now(), dt = Math.min(.2, (now - lastTick) / 1000); lastTick = now;
  if (A.active) analyze(now);
  if (!driver) { for (const l of lights) if (l.fade && l.fadeTarget) outLight(l, l.fadeTarget); return; }
  const t = now / 1000 - driver.start, tl = T().filter(l => !(driver.skip && driver.skip.has(l.id))), base = driver.fn(t, dt);
  if (base == null || !driver) return;
  lastBase = base;
  tl.forEach((l, i) => outLight(l, groupColor(base, i, tl.length, t)));
  liveColor = tl.length ? tl[0].shown : base; liveDirty = true;
}
setInterval(tick, 30);

function paintLive() {
  if (liveDirty) {
    liveDirty = false;
    const [r, g, b] = liveColor.map(x => Math.round(x)), mx = Math.max(r, g, b, 1), on = mx > 6 && (anyOn() || !lights.length);
    const vis = [r, g, b].map(x => Math.round(x / mx * 255));
    document.documentElement.style.setProperty("--live", `rgb(${vis})`);
    document.documentElement.style.setProperty("--liveSoft", `rgba(${vis},${on ? .12 + .3 * mx / 255 : .05})`);
    $("orb").classList.toggle("off", !on && !fxNative);
    $("orb").classList.toggle("fx", fxNative && (!driver || driver.id.startsWith("fx:"))); // a built-in effect is running on the light itself
    document.querySelectorAll("[data-tdot]").forEach(el => { const l = lights.find(x => x.id === el.dataset.tdot);
      if (l) { const c = l.connected && l.on ? l.shown : [40, 40, 50], m2 = Math.max(...c, 1); el.style.background = el.style.color = rgb2hex(c.map(x => x / m2 * 255 * (l.connected && l.on ? 1 : .2))); } });
  }
  requestAnimationFrame(paintLive);
}
setInterval(() => { liveDirty = true; }, 250);

function renderTargets() {
  const w = $("targets"); w.innerHTML = ""; w.hidden = !lights.length;
  if (target !== "all" && !lights.find(l => l.id === target)) target = "all";
  const conn = lights.filter(l => l.connected);
  const all = document.createElement("button"); all.className = target === "all" ? "on" : "";
  all.innerHTML = `✦ All lights <span class="muted">(${conn.filter(l => l.cfg.inGroup).length})</span>`;
  all.onclick = () => { target = "all"; save("target", target); renderAll(); }; w.appendChild(all);
  lights.forEach(l => {
    const b = document.createElement("button"); b.className = target === l.id ? "on" : "";
    b.innerHTML = `<i data-tdot="${esc(l.id)}"></i>${esc(l.cfg.name)}<span class="dot ${l.connected ? "ok" : ""}"></span>`;
    b.onclick = () => { target = l.id; save("target", target); renderAll(); }; w.appendChild(b);
  });
  $("status").textContent = conn.length ? `${conn.length} light${conn.length > 1 ? "s" : ""} connected` : lights.length ? "Lights disconnected — see Lights tab" : "No lights connected";
  $("status").className = conn.length ? "ok" : "";
  liveDirty = true;
}
function renderAll() { renderTargets(); renderLights(); renderFx(); renderFixCard(); }

// ── "Colors look wrong?" guide ──
// Lights the light's 1st and 2nd color channel with raw bytes and asks what the user sees; that reveals how it is wired.
function askColor(text) {
  $("fixText").innerHTML = text; $("fixModal").hidden = false;
  return new Promise(res => { document.querySelectorAll("#fixModal [data-fa]").forEach(b => b.onclick = () => res(+b.dataset.fa)); $("fixCancel").onclick = () => res(-1); });
}
async function runColorFix(l) {
  if (!l.connected) return toast("Connect " + l.cfg.name + " first");
  stopDriver(); clearFx(); l.busy = true; l.color = null;
  try {
    await l.seq(l.P.on()); await sleep(150);
    await l.seq(l.P.rgb(255, 0, 0, l));
    const a = await askColor(`Look at <b>${esc(l.cfg.name)}</b>.<br>What color is it showing <b>now</b>? <span class="muted">(1 of 2)</span>`); if (a < 0) return;
    await l.seq(l.P.rgb(0, 255, 0, l));
    const b = await askColor(`And <b>now</b>? <span class="muted">(2 of 2)</span>`); if (b < 0) return;
    if (a === b) { toast("Both looked the same — try again and tap the exact color."); return; }
    const seen = [a, b, 3 - a - b]; // the third channel is whatever is left
    l.cfg.order = seen.map(x => x + 1).join(","); l.persist(); l.lastColor = "";
    l.busy = false; outLight(l, [0, 255, 0]);
    toast(`Fixed! ${l.cfg.name} should be GREEN now.`); save("colorFixed_" + l.id, true);
    setTimeout(() => { if (!driver) outLight(l, state.manual); }, 3000);
  } finally { $("fixModal").hidden = true; l.busy = false; renderLights(); renderFixCard(); }
}
function renderFixCard() {
  const w = $("fixLights"); if (!w) return; w.innerHTML = "";
  const conn = lights.filter(l => l.connected);
  $("fixCard").hidden = !conn.length;
  conn.forEach(l => { const b = document.createElement("button"); b.className = "grow";
    b.textContent = (load("colorFixed_" + l.id, false) ? "✓ " : "🎯 ") + "Fix colors on " + l.cfg.name; b.onclick = () => runColorFix(l); w.appendChild(b); });
}

// ───────────────────────── home ─────────────────────────
const wheel = $("wheel"), wctx = wheel.getContext("2d");
function drawWheel() {
  const W2 = wheel.width, Rr = W2 / 2, img = wctx.createImageData(W2, W2);
  for (let y = 0; y < W2; y++) for (let x = 0; x < W2; x++) {
    const dx = x - Rr, dy = y - Rr, d = Math.hypot(dx, dy), i = (y * W2 + x) * 4;
    if (d > Rr) continue;
    const [r, g, b] = hsv(Math.atan2(dy, dx) * 180 / Math.PI + 90, d / Rr, 1);
    img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = d > Rr - 1.5 ? (Rr - d) / 1.5 * 255 : 255;
  }
  wheel._img = img; paintWheelMarker();
}
function paintWheelMarker() {
  wctx.putImageData(wheel._img, 0, 0);
  const Rr = wheel.width / 2, a = (state.h - 90) * Math.PI / 180, d = state.s * (Rr - 14), x = Rr + Math.cos(a) * d, y = Rr + Math.sin(a) * d;
  wctx.lineWidth = 5; wctx.strokeStyle = "#fff"; wctx.beginPath(); wctx.arc(x, y, 15, 0, 7); wctx.stroke();
  wctx.fillStyle = rgb2hex(hsv(state.h, state.s, 1)); wctx.beginPath(); wctx.arc(x, y, 11, 0, 7); wctx.fill();
}
function wheelPick(e) {
  const r = wheel.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1;
  state.h = (Math.atan2(y, x) * 180 / Math.PI + 90 + 360) % 360; state.s = clamp(Math.hypot(x, y));
  $("sat").value = Math.round(state.s * 100); $("satVal").textContent = $("sat").value + "%"; paintWheelMarker(); applyHS();
}
const applyHS = throttle(() => { const c = hsv(state.h, state.s, 1); $("picker").value = rgb2hex(c); setManual(c); }, 50);
wheel.addEventListener("pointerdown", e => { wheel.setPointerCapture(e.pointerId); wheelPick(e); });
wheel.addEventListener("pointermove", e => { if (e.buttons) wheelPick(e); });
$("sat").oninput = e => { state.s = e.target.value / 100; $("satVal").textContent = e.target.value + "%"; paintWheelMarker(); applyHS(); };
$("bright").oninput = e => setBright(+e.target.value);
const setManualT = throttle(c => setManual(c), 50);
$("picker").oninput = e => { const c = hex2rgb(e.target.value); [state.h, state.s] = rgb2hsv(...c); paintWheelMarker(); setManualT(c); };
const sendCctT = throttle(c => { stopDriver(); ensureOn(); const rgb = mix([255, 150, 60], [205, 225, 255], c / 100);
  T().forEach(l => { const f = l.P.cct ? l.P.cct(c, l) : null; if (f) { l.send(f); l.shown = rgb; } else outLight(l, rgb); }); liveColor = rgb; liveDirty = true; }, 80);
$("cct").oninput = e => { $("cctVal").textContent = e.target.value < 35 ? "Warm" : e.target.value > 65 ? "Cool" : "Neutral"; sendCctT(+e.target.value); };

["#ff0000", "#ff5a00", "#ffb000", "#ffff00", "#7dff00", "#00ff6a", "#00ffd5", "#00a2ff", "#0022ff", "#6a00ff", "#c000ff", "#ff00c8", "#ff2a6d", "#ffffff", "#ffc98a", "#bfe0ff"].forEach(c => {
  const b = document.createElement("button"); b.className = "sw"; b.style.background = c; b.setAttribute("aria-label", "Color " + c);
  b.onclick = () => { document.querySelectorAll(".sw").forEach(x => x.classList.remove("sel")); b.classList.add("sel");
    const rgb = hex2rgb(c); [state.h, state.s] = rgb2hsv(...rgb); $("picker").value = c; paintWheelMarker(); setManual(rgb); };
  $("swatches").appendChild(b);
});
const QUICK = [
  { n: "Relax", d: "Warm & cozy", go: () => { setBright(55); setManual([255, 120, 40]); } },
  { n: "Focus", d: "Bright cool white", go: () => { setBright(100); setManual([210, 230, 255]); } },
  { n: "Party", d: "Disco colors", go: () => startScene("disco") },
  { n: "Gaming", d: "Cyberpunk neon", go: () => startScene("cyber") },
  { n: "Movie", d: "Dim deep blue", go: () => { setBright(18); setManual([10, 20, 160]); } },
  { n: "Romance", d: "Pink & red glow", go: () => startScene("valentine") },
  { n: "Reading", d: "Neutral white", go: () => { setBright(90); setManual([255, 215, 170]); } },
  { n: "Night light", d: "Very dim amber", go: () => { setBright(6); setManual([255, 70, 0]); } },
  { n: "Music sync", d: "React to music", go: () => showTab("sync") },
];
QUICK.forEach(q => { const b = document.createElement("button"); b.innerHTML = `<b>${q.n}</b><small>${q.d}</small>`; b.onclick = q.go; $("quickMoods").appendChild(b); });
function surprise() {
  if (driver && driver.id === "sync") { style = STYLES[Math.floor(Math.random() * STYLES.length)].id; save("style2", style); renderStyles(); toast("Style: " + STYLES.find(s => s.id === style).n); return; }
  const pool = allScenes().filter(s => !s.ramp); const s = pool[Math.floor(Math.random() * pool.length)]; startScene(s.id); toast("🎲 " + s.n);
}
$("surprise").onclick = surprise;
document.querySelectorAll("[data-gm]").forEach(b => b.onclick = () => { groupMode = b.dataset.gm; save("groupMode", groupMode); renderGroupMode(); });
function renderGroupMode() { document.querySelectorAll("[data-gm]").forEach(b => b.classList.toggle("on", b.dataset.gm === groupMode)); }

// favorites
let favs = load("favs", []);
function renderFavs() {
  const w = $("favs"); w.innerHTML = ""; $("favHint").hidden = favs.length > 0;
  favs.forEach((f, i) => {
    const b = document.createElement("button"); b.className = "chip";
    b.innerHTML = `<i style="background:${esc(f.dot || "#888")}"></i>${esc(f.name)}<span class="x" title="Remove">✕</span>`;
    b.querySelector(".x").onclick = e => { e.stopPropagation(); favs.splice(i, 1); save("favs", favs); renderFavs(); renderSceneGrid(); };
    b.onclick = () => applyFav(f); w.appendChild(b);
  });
}
function applyFav(f) {
  if (f.kind === "color") { setBright(f.bright); setManual(f.rgb); }
  if (f.kind === "scene") startScene(f.id);
  if (f.kind === "effect") { if (f.key) playShared(f.key, f.speed); else playEffect(f.proto || "melk", f.id, f.speed); }
  toast("★ " + f.name);
}
function addFav(f) { favs.push(f); save("favs", favs); renderFavs(); renderSceneGrid(); toast("Saved to favorites"); }
$("saveFav").onclick = () => addFav({ kind: "color", rgb: state.manual, bright: state.bright, name: rgb2hex(state.manual).toUpperCase(), dot: rgb2hex(state.manual) });

// sleep timer
$("sleepBtn").onclick = () => {
  if (driver && driver.id === "sleep") { stopDriver(); return; }
  const mins = +$("sleepMin").value, from = (lastBase || state.manual).slice(), vol0 = A.gain ? A.gain.gain.value : 1, t0 = Date.now();
  setDriver("sleep", () => {
    const k = clamp((Date.now() - t0) / (mins * 60000));
    if (A.gain) A.gain.gain.value = vol0 * (1 - k);
    if (k >= 1) { stopDriver(); setPower(false); audio.pause(); if (A.gain) A.gain.gain.value = vol0; return null; }
    return scale(from, (1 - k) * (1 - k));
  });
  $("sleepBtn").textContent = "Cancel sleep timer";
  $("sleepInfo").textContent = "Turning off at " + new Date(t0 + mins * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
// daylight mode: color follows the time of day
const DAY = [[0, [255, 60, 5], .12], [6, [255, 110, 40], .35], [8, [255, 200, 150], .85], [12, [215, 232, 255], 1], [17, [255, 215, 175], .9], [20, [255, 140, 55], .7], [22, [255, 90, 25], .35], [24, [255, 60, 5], .12]];
function daylightColor() {
  const d = new Date(), h = d.getHours() + d.getMinutes() / 60;
  for (let i = 1; i < DAY.length; i++) if (h <= DAY[i][0]) { const [a, ca, ba] = DAY[i - 1], [b, cb, bb] = DAY[i], k = (h - a) / (b - a); return scale(mix(ca, cb, k), lerp(ba, bb, k)); }
  return DAY[0][1];
}
function startDaylight() { setDriver("daylight", () => daylightColor()); $("daylight").checked = true; save("daylight", true); }
$("daylight").onchange = e => { if (e.target.checked) { startDaylight(); toast("Daylight mode on"); } else if (driver && driver.id === "daylight") stopDriver(); else save("daylight", false); };

// ───────────────────────── scenes ─────────────────────────
const X = { sp: () => $("sceneSpeed").value / 100, manual: () => state.manual, rampMin: () => +$("rampMin").value, off: () => setPower(false) };
let customScenes = load("customScenes", []), sceneCat = "All";
function buildCustom(c) {
  const cols = c.cols.map(hex2rgb), secs = 101 - c.speed, hz = c.speed / 12;
  const fn = c.type === "jump" ? jump(cols, hz) : c.type === "breathe" ? breathCyc(cols, secs / 12 + .6) : c.type === "strobe" ? strobe(cols, hz * 2, .35) :
    c.type === "flicker" ? flicker(cols[0], cols[1] || cols[0], c.speed / 20 + .3, 7) : grad(cols, secs / 15 + .5);
  return { id: c.id, cat: "My scenes", n: c.n, d: c.type + " · " + c.cols.length + " colors", bg: `linear-gradient(120deg,${c.cols.join(",")})`, fn, custom: true };
}
const allScenes = () => [...BUILTIN_SCENES, ...customScenes.map(buildCustom)];
function renderSceneCats() {
  const w = $("sceneCats"); w.innerHTML = "";
  SCENE_CATS.forEach(c => { const b = document.createElement("button"); b.className = "chip" + (c === sceneCat ? " on" : ""); b.textContent = c;
    b.onclick = () => { sceneCat = c; renderSceneCats(); renderSceneGrid(); }; w.appendChild(b); });
}
function renderSceneGrid() {
  const q = $("sceneSearch").value.trim().toLowerCase(), favIds = new Set(favs.filter(f => f.kind === "scene").map(f => f.id)), every = allScenes();
  const list = every.filter(s => (sceneCat === "All" || (sceneCat === "Favorites" ? favIds.has(s.id) : s.cat === sceneCat)) && (!q || (s.n + " " + s.d + " " + s.cat).toLowerCase().includes(q)));
  const w = $("sceneGrid"); w.innerHTML = ""; $("sceneCount").textContent = every.length + " scenes";
  list.forEach(s => {
    const b = document.createElement("button"); b.className = "scene" + (driver && driver.id === s.id ? " on" : ""); b.style.background = s.bg;
    b.innerHTML = `<span style="text-shadow:0 1px 6px #000">${esc(s.n)}${favIds.has(s.id) ? " ★" : ""}</span><small style="text-shadow:0 1px 6px #000">${esc(s.d)}</small>`;
    b.onclick = () => { if (driver && driver.id === s.id) { stopDriver(); return; } startScene(s.id); };
    if (s.custom) { b.title = "Right-click to delete"; b.oncontextmenu = e => { e.preventDefault(); if (confirm("Delete “" + s.n + "”?")) { customScenes = customScenes.filter(c => c.id !== s.id); save("customScenes", customScenes); renderSceneGrid(); } }; }
    w.appendChild(b);
  });
  if (!list.length) w.innerHTML = `<p class="hint">Nothing here yet.</p>`;
}
function startScene(id, fromAutopilot) {
  const s = allScenes().find(x => x.id === id); if (!s) return;
  if (!fromAutopilot && autopilot) stopAutopilot();
  if (driver && driver.id === "sync") stopSync(true);
  $("wakeRow").hidden = !s.ramp;
  setDriver(id, (t, dt) => s.fn(t, dt, X), { pure: !s.ramp && s.id !== "storm" });
}
$("sceneSearch").oninput = renderSceneGrid;
$("sceneSpeed").oninput = e => { $("sceneSpeedVal").textContent = (e.target.value / 100).toFixed(1) + "×"; };
$("sceneSpeedVal").textContent = "1.0×";
$("sceneFav").onclick = () => { const s = driver && allScenes().find(x => x.id === driver.id); if (!s) return toast("Start a scene first"); addFav({ kind: "scene", id: s.id, name: s.n, dot: "#a35bff" }); };

// scene builder
let bCols = ["#ff00c8", "#00e5ff", "#ffe600"];
function renderBuilder() {
  const w = $("builderColors"); w.innerHTML = "";
  bCols.forEach((c, i) => { const inp = document.createElement("input"); inp.type = "color"; inp.className = "cpick"; inp.value = c; inp.oninput = e => { bCols[i] = e.target.value; }; w.appendChild(inp); });
}
const builderSpec = () => ({ id: "c_" + Date.now(), n: $("bName").value.trim() || "My scene " + (customScenes.length + 1), cols: bCols.slice(), type: $("bType").value, speed: +$("bSpeed").value });
$("bAdd").onclick = () => { if (bCols.length < 8) { bCols.push(rgb2hex(hsv(Math.random() * 360, 1, 1))); renderBuilder(); } };
$("bRemove").onclick = () => { if (bCols.length > 1) { bCols.pop(); renderBuilder(); } };
$("bSpeed").oninput = e => $("bSpeedVal").textContent = e.target.value; $("bSpeedVal").textContent = $("bSpeed").value;
$("bPreview").onclick = () => { const s = buildCustom(builderSpec()); if (driver && driver.id === "sync") stopSync(true); setDriver("preview", (t, dt) => s.fn(t, dt, X), { pure: true }); };
$("bSave").onclick = () => { const c = builderSpec(); customScenes.push(c); save("customScenes", customScenes); sceneCat = "My scenes"; renderSceneCats(); renderSceneGrid(); startScene(c.id); toast("Saved “" + c.n + "”"); };

// colors from a picture
$("imgPick").onclick = () => $("imgInput").click();
$("imgInput").onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  const img = new Image(); img.src = URL.createObjectURL(f);
  try { await img.decode(); } catch { return toast("Couldn't read that picture"); }
  const cv = document.createElement("canvas"); cv.width = cv.height = 64; const cx = cv.getContext("2d"); cx.drawImage(img, 0, 0, 64, 64);
  const d = cx.getImageData(0, 0, 64, 64).data, bins = Array.from({ length: 12 }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < d.length; i += 4) { const [h, s, v] = rgb2hsv(d[i], d[i + 1], d[i + 2]); if (s < .25 || v < .2) continue;
    const bn = bins[Math.floor(h / 30) % 12], w = s * v; bn.n += w; bn.r += d[i] * w; bn.g += d[i + 1] * w; bn.b += d[i + 2] * w; }
  let cols = bins.filter(b => b.n > 3).sort((a, b) => b.n - a.n).slice(0, 5).map(b => { const c = [b.r / b.n, b.g / b.n, b.b / b.n], mx = Math.max(...c, 1); return rgb2hex(c.map(x => x / mx * 255)); });
  if (cols.length < 2) cols = [...cols, "#ffffff"];
  const c = { id: "c_" + Date.now(), n: f.name.replace(/\.[^.]+$/, "").slice(0, 24), cols, type: "fade", speed: 40 };
  customScenes.push(c); save("customScenes", customScenes);
  $("imgColors").innerHTML = cols.map(x => `<span class="chip"><i style="background:${x}"></i>${x}</span>`).join("");
  sceneCat = "My scenes"; renderSceneCats(); renderSceneGrid(); startScene(c.id); toast("Scene made from your picture");
  URL.revokeObjectURL(img.src); e.target.value = "";
};

// party autopilot
let autopilot = null;
SCENE_CATS.filter(c => c !== "Favorites").forEach(c => { const o = document.createElement("option"); o.value = c; o.textContent = c === "All" ? "Any scene" : c; $("apCat").appendChild(o); });
$("apCat").value = "Party";
function apNext() {
  const cat = $("apCat").value, pool = allScenes().filter(s => !s.ramp && (cat === "All" || s.cat === cat) && (!driver || s.id !== driver.id));
  if (!pool.length) return; const s = pool[Math.floor(Math.random() * pool.length)]; startScene(s.id, true); $("apInfo").textContent = "Now: " + s.n;
}
function stopAutopilot() { clearInterval(autopilot); autopilot = null; $("apBtn").textContent = "▶ Start autopilot"; $("apInfo").textContent = ""; }
$("apBtn").onclick = () => { if (autopilot) { stopAutopilot(); return; } autopilot = setInterval(apNext, +$("apMin").value * 60000); apNext(); $("apBtn").textContent = "■ Stop autopilot"; };

// ───────────────────────── device effects ─────────────────────────
// One shared list. By default every light runs a BUILT-IN effect (smooth, done by the light itself):
// the exact one if it has it, otherwise its closest match. The app only draws an effect when nothing similar exists,
// or when the user asks for app-drawn mode (identical / flowing across lights).
const SHARED_FX = buildSharedFx();
let curFxKey = null, fxNative = false, fxNativeLights = [], fxPick = new Map();
const appDrawn = tl => ($("fxSync").checked || $("fxFlow").checked) && tl.length > 1;
function planFx(e, tl) { // which built-in each light will run (or null = app draws it)
  const plan = new Map(), drawn = appDrawn(tl);
  for (const l of tl) plan.set(l.id, drawn ? null : closestNative(e, l.cfg.proto));
  return plan;
}
// categories as in the Magic Lantern app; "Other lights" = modes only Keepsmile / other models have
const FX_CATS = ["All", "Basic", "Curtain", "Transition", "Water", "Flow", "Tail", "Running", "Running back", "Other lights"];
let fxCat = load("fxCat", "All");
function renderFxCats() {
  const w = $("fxCats"); if (w.childElementCount) { w.querySelectorAll(".chip").forEach(b => b.classList.toggle("on", b.textContent.startsWith(fxCat + " ") || b.textContent === fxCat)); return; }
  FX_CATS.forEach(c => { const n = c === "All" ? SHARED_FX.length : SHARED_FX.filter(e => e.cat === c).length; if (!n) return;
    const b = document.createElement("button"); b.className = "chip" + (c === fxCat ? " on" : ""); b.textContent = c + " " + n;
    b.onclick = () => { fxCat = c; save("fxCat", c); w.querySelectorAll(".chip").forEach(x => x.classList.toggle("on", x === b)); renderFx(); }; w.appendChild(b); });
}
function renderFx() {
  const q = $("fxSearch").value.toLowerCase(), w = $("fxList"); w.innerHTML = "";
  const tl = T().length ? T() : lights.filter(l => l.connected);
  const exact = e => tl.filter(l => e.native[l.cfg.proto] != null).length;
  renderFxCats();
  const list = SHARED_FX.filter(e => e.name.toLowerCase().includes(q) && (fxCat === "All" || e.cat === fxCat)).sort((a, b) => exact(b) - exact(a));
  $("fxCount").textContent = list.length + " of " + SHARED_FX.length + " modes";
  list.forEach(e => {
    let tag = "";
    if (tl.length) {
      const plan = planFx(e, tl), parts = [];
      for (const l of tl) { const p = plan.get(l.id); parts.push(!p ? l.cfg.name + ": app-drawn" : p.exact ? l.cfg.name + ": built in" : l.cfg.name + ": “" + p.name + "”"); }
      tag = [...plan.values()].every(p => p && p.exact) ? "Built in on every light" : parts.join(" · ");
    }
    const b = document.createElement("button"); b.classList.toggle("on", curFxKey === e.key);
    b.innerHTML = `${esc(e.name)}<small>${esc(tag)}</small>`; b.onclick = () => playShared(e.key); w.appendChild(b);
  });
}
function playShared(key, speed) {
  const e = SHARED_FX.find(x => x.key === key); if (!e) return;
  stopDriver(); ensureOn(); curFxKey = key;
  if (speed != null) { $("speed").value = speed; $("speedVal").textContent = speed; }
  const s = +$("speed").value, tl = T(), plan = planFx(e, tl);
  fxPick = new Map(); fxNativeLights = [];
  for (const l of tl) { const p = plan.get(l.id); if (p) { fxPick.set(l.id, p.id); fxNativeLights.push(l); l.send(l.P.effect(p.id, s, l)); } }
  if (fxNativeLights.length < tl.length || !tl.length) setDriver("fx:" + key, t => e.emu(t, +$("speed").value), { pure: true, same: !$("fxFlow").checked, flow: $("fxFlow").checked ? fxFlowStep(e) : 0, skip: new Set(fxNativeLights.map(l => l.id)) });
  fxNative = fxNativeLights.length > 0; liveDirty = true; renderFx();
}
// legacy favorites saved as {proto, id}
function playEffect(p, id, speed) { const e = SHARED_FX.find(x => x.native[p] === id); if (e) playShared(e.key, speed); }
$("fxSearch").oninput = renderFx;
// how far behind each light runs in "flow across lights": about a third of one color step at the current speed
function fxFlowStep() { return .35 + (100 - +$("speed").value) / 100 * .9; }
$("fxFlow").checked = load("fxFlow3", false); $("fxFlow").onchange = e => { save("fxFlow3", e.target.checked); renderFx(); if (curFxKey) playShared(curFxKey); };
$("fxSync").checked = load("fxSync3", false); $("fxSync").onchange = e => { save("fxSync3", e.target.checked); renderFx(); if (curFxKey) playShared(curFxKey); };
const sendSpeedT = throttle(s => { const e = SHARED_FX.find(x => x.key === curFxKey); if (!e) return;
  fxNativeLights.forEach(l => l.send(l.P.speed ? l.P.speed(s) : l.P.effect(fxPick.get(l.id), s, l))); }, 120);
$("speed").oninput = e => { $("speedVal").textContent = e.target.value; sendSpeedT(+e.target.value); };
$("speedVal").textContent = $("speed").value;
$("fxFav").onclick = () => { const e = SHARED_FX.find(x => x.key === curFxKey); if (!e) return toast("Pick an effect first");
  addFav({ kind: "effect", key: e.key, speed: +$("speed").value, name: e.name, dot: "#5ee7ff" }); };

// ───────────────────────── lights tab ─────────────────────────
function renderLights() {
  const w = $("lightCards"); if (!w) return;
  if (document.activeElement && w.contains(document.activeElement) && document.activeElement.matches("input[type=text],input[type=range]")) return; // don't rebuild under the user's finger
  w.innerHTML = ""; $("noLights").hidden = lights.length > 0;
  lights.forEach(l => {
    const c = document.createElement("div"); c.className = "card lightCard";
    c.innerHTML = `
      <div class="head"><div class="sw" data-tdot="${esc(l.id)}"></div>
        <div class="grow"><input type="text" class="name" value="${esc(l.cfg.name)}" style="width:100%" aria-label="Light name"><div class="st muted">${esc(l.device.name || "")} · ${esc(l.P.name)} · <span style="color:${l.connected ? "var(--ok)" : "var(--bad)"}">${esc(l.status)}</span>${l.connected && l.lat ? ` · delay ${Math.round(l.lat)} ms (${l.streamConfirmed() ? "confirmed" : "paced"})` : ""}</div></div></div>
      <div class="row">
        <button data-a="conn" class="grow">${l.connected ? "Disconnect" : "Connect"}</button>
        <button data-a="id" class="grow" ${l.connected ? "" : "disabled"}>💡 Identify</button>
        <button data-a="onoff" class="grow" ${l.connected ? "" : "disabled"}>${l.on ? "Turn off" : "Turn on"}</button>
      </div>
      <label class="switch" style="margin-top:6px">Part of the “All lights” group <input type="checkbox" data-a="group" ${l.cfg.inGroup ? "checked" : ""}></label>
      <div class="slider"><div class="top"><span>Brightness</span><span>${l.cfg.bright}%</span></div><input type="range" min="1" max="100" value="${l.cfg.bright}" data-a="bright"></div>
      <div class="slider"><div class="top"><span>Color accuracy (match the app's colors)</span><span>${l.cfg.gamma <= 1.01 ? "Off" : l.cfg.gamma.toFixed(1)}</span></div><input type="range" min="1" max="3" step="0.1" value="${l.cfg.gamma}" data-a="gamma"></div>
      <div class="row"><button data-a="ctest" class="grow" ${l.connected ? "" : "disabled"}>🎨 Color test</button><button data-a="white" class="grow" ${l.connected ? "" : "disabled"}>⚪ Show white</button></div>
      <button data-a="fixc" style="margin-top:8px;width:100%" ${l.connected ? "" : "disabled"}>🎯 Wrong colors? Fix them (2 quick questions)</button>
      ${l.P.micMode ? `<label class="switch">Use the light's own microphone (works without the app) <input type="checkbox" data-a="mic" ${l.micOn ? "checked" : ""}></label>` : ""}
      <details style="margin-top:6px"><summary class="muted">Setup &amp; fine-tuning</summary>
        <div class="col" style="margin-top:10px">
          <label>Light model / protocol</label><select data-a="proto">${Object.entries(PROTOCOLS).map(([k, p]) => `<option value="${k}" ${k === l.cfg.proto ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
          <label>Bluetooth channel</label><select data-a="char">${l.writables.map(ch => `<option value="${ch.uuid}" ${l.ch && ch.uuid === l.ch.uuid ? "selected" : ""}>${ch.uuid.slice(4, 8).toUpperCase()} (service ${ch.service.uuid.slice(4, 8).toUpperCase()})</option>`).join("") || "<option>Connect first</option>"}</select>
          <label>Write mode</label><select data-a="wm">${["auto", "noresp", "resp"].map(m => `<option value="${m}" ${m === l.cfg.writeMode ? "selected" : ""}>${{ auto: "Automatic", noresp: "Without response", resp: "With response" }[m]}</option>`).join("")}</select>
          <label>Color order (if red shows as green, etc.)</label>
          <select data-a="order">${["1,2,3", "1,3,2", "2,1,3", "2,3,1", "3,1,2", "3,2,1"].map(o => `<option value="${o}" ${o === l.cfg.order ? "selected" : ""}>${o.split(",").map(n => "RGB"[n - 1]).join("")}</option>`).join("")}</select>
          <label>White balance (make whites match between lights)</label>
          ${["Red", "Green", "Blue"].map((n, i) => `<div class="slider"><div class="top"><span>${n}</span><span>${l.cfg.cal[i]}%</span></div><input type="range" min="20" max="100" value="${l.cfg.cal[i]}" data-a="cal" data-i="${i}"></div>`).join("")}
          <button data-a="wiz" ${l.connected ? "" : "disabled"}>Light not responding? Find the right settings</button>
          <div data-wiz hidden><div data-wt style="margin:8px 0"></div><div class="row"><button data-a="wy" class="grow">Yes, it's red</button><button data-a="wn" class="grow">No change</button></div></div>
          <p class="hint">Channels found: ${esc(l.info || "—")}</p>
          <button data-a="forget" style="color:var(--bad)">Forget this light</button>
        </div></details>`;
    const on = (a, ev, fn) => c.querySelectorAll(`[data-a="${a}"]`).forEach(el => el[ev] = fn);
    c.querySelector(".name").onchange = e => { l.cfg.name = e.target.value.trim() || l.device.name || "Light"; l.persist(); renderTargets(); renderFx(); };
    on("conn", "onclick", async () => { if (l.connected) { l.manualOff = true; l.device.gatt.disconnect(); } else { try { await l.open(); } catch (e) { toast("Couldn't connect: " + e.message); } } });
    on("id", "onclick", () => l.identify());
    on("onoff", "onclick", () => { l.on = !l.on; l.send(l.on ? l.P.on() : l.P.off()); renderLights(); liveDirty = true; });
    on("group", "onchange", e => { l.cfg.inGroup = e.target.checked; l.persist(); renderTargets(); });
    on("bright", "oninput", e => { l.cfg.bright = +e.target.value; e.target.previousElementSibling.lastElementChild.textContent = l.cfg.bright + "%"; if (l.P.bright) sendBright(l, l.cfg.bright); else outLight(l, lastBase || state.manual); });
    on("bright", "onchange", () => l.persist());
    on("mic", "onchange", e => { l.micOn = e.target.checked; if (l.micOn) { stopDriver(); l.send(l.P.micMode(true)); toast(l.cfg.name + " is listening with its own mic"); } else { const f = l.P.micMode(false); if (f) l.send(f); outLight(l, state.manual); } });
    on("proto", "onchange", e => { l.cfg.proto = e.target.value; l.persist(); if (l.P.init) l.send(l.P.init()); renderAll(); });
    on("char", "onchange", e => { const ch = l.writables.find(x => x.uuid === e.target.value); if (ch) { l.ch = ch; l.cfg.char = ch.uuid; l.persist(); } });
    on("wm", "onchange", e => { l.cfg.writeMode = e.target.value; l.persist(); });
    on("order", "onchange", e => { l.cfg.order = e.target.value; l.persist(); l.lastColor = ""; outLight(l, lastBase || state.manual); });
    on("cal", "oninput", e => { l.cfg.cal[+e.target.dataset.i] = +e.target.value; e.target.previousElementSibling.lastElementChild.textContent = e.target.value + "%"; outLight(l, [255, 255, 255]); });
    on("cal", "onchange", () => l.persist());
    // Fix colors: light the 1st, then the 2nd color channel and ask what the user sees; that reveals the wiring order
    on("fixc", "onclick", () => runColorFix(l));
    on("gamma", "oninput", e => { l.cfg.gamma = +e.target.value; e.target.previousElementSibling.lastElementChild.textContent = l.cfg.gamma <= 1.01 ? "Off" : l.cfg.gamma.toFixed(1); l.lastColor = ""; outLight(l, lastBase || state.manual); });
    on("gamma", "onchange", () => l.persist());
    on("white", "onclick", () => { stopDriver(); outLight(l, [255, 255, 255]); toast("If the white looks blue or pink, lower that color under Setup → White balance"); });
    // color test: steps through named colors so you can compare the light with the name on screen
    on("ctest", "onclick", async () => {
      stopDriver(); l.busy = true;
      for (const [n, c] of [["Red", [255, 0, 0]], ["Orange", [255, 110, 0]], ["Yellow", [255, 220, 0]], ["Green", [0, 255, 0]], ["Cyan", [0, 255, 255]], ["Blue", [0, 0, 255]], ["Purple", [160, 0, 255]], ["Pink", [255, 60, 160]], ["Warm white", [255, 190, 120]], ["White", [255, 255, 255]]]) {
        outLight(l, c); liveColor = c; liveDirty = true; toast(`${l.cfg.name}: ${n}`); await sleep(1600);
      }
      l.busy = false; outLight(l, state.manual);
      toast("Wrong colors? Change Color order. Washed out? Raise Color accuracy. Tinted white? Adjust White balance.");
    });
    on("forget", "onclick", () => { if (!confirm("Forget " + l.cfg.name + "?")) return; l.manualOff = true; try { l.device.gatt.disconnect(); } catch { } if (l.device.forget) l.device.forget().catch(() => { });
      delete lightCfgs[l.id]; save("lights", lightCfgs); lights.splice(lights.indexOf(l), 1); renderAll(); });
    // per-light "find the right settings" test
    let wz = null; const wbox = c.querySelector("[data-wiz]"), wt = c.querySelector("[data-wt]");
    const wTry = async () => { const { ch, p, m } = wz.list[wz.i]; l.ch = ch; l.cfg.proto = p; l.cfg.writeMode = m;
      wt.innerHTML = `Test ${wz.i + 1} of ${wz.list.length}: <b>did ${esc(l.cfg.name)} turn red?</b>`;
      l.busy = true; if (PROTOCOLS[p].init) await l.seq(PROTOCOLS[p].init()); await l.seq(PROTOCOLS[p].on()); await sleep(200); await l.seq(PROTOCOLS[p].rgb(255, 0, 0, l)); };
    on("wiz", "onclick", () => { stopDriver(); const list = [], guess = guessProto(l.device.name, l.ch && l.ch.uuid);
      for (const ch of l.writables) for (const p of Object.keys(PROTOCOLS)) for (const m of ["noresp", "resp"]) { if (m === "noresp" && !ch.properties.writeWithoutResponse) continue; if (m === "resp" && !ch.properties.write) continue; list.push({ ch, p, m }); }
      list.sort((a, b) => (b.p === guess) - (a.p === guess));
      wz = { list, i: 0 }; wbox.hidden = false; wTry(); });
    on("wy", "onclick", () => { const { ch } = wz.list[wz.i]; l.cfg.char = ch.uuid; l.busy = false; l.persist(); wbox.hidden = true; toast("Found it! Saved for " + l.cfg.name); renderAll(); });
    on("wn", "onclick", () => { wz.i++; if (wz.i >= wz.list.length) { wt.textContent = "None worked — send Claude the channel line below and the log (Settings tab)."; l.busy = false; return; } wTry(); });
    w.appendChild(c);
  });
}
$("addLight").onclick = addLight; $("addLight2").onclick = addLight;
$("reconnectAll").onclick = () => { lights.filter(l => !l.connected).forEach(l => l.open().catch(() => { l.status = "Out of range"; renderLights(); })); autoReconnect(); };

// ───────────────────────── audio engine ─────────────────────────
const audio = new Audio(); audio.preload = "auto";
const A = { ctx: null, an: null, buf: null, prev: null, el: null, gain: null, delay: null, src: "music", live: null, liveNode: null, active: false };
function ensureCtx() {
  if (A.ctx) { if (A.ctx.state === "suspended") A.ctx.resume(); return; }
  A.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
  A.an = A.ctx.createAnalyser(); A.an.fftSize = 2048; A.an.smoothingTimeConstant = .3; A.an.minDecibels = -90; A.an.maxDecibels = -12;
  A.buf = new Uint8Array(A.an.frequencyBinCount); A.prev = new Uint8Array(A.an.frequencyBinCount);
  A.delay = A.ctx.createDelay(1); A.gain = A.ctx.createGain(); A.delay.connect(A.gain).connect(A.ctx.destination);
  A.el = A.ctx.createMediaElementSource(audio); A.el.connect(A.delay);
  A.delay.delayTime.value = +$("delay").value / 1000; A.gain.gain.value = $("vol").value / 100;
}
function connectAnalyser() {
  try { A.el && A.el.disconnect(A.an); } catch { } try { A.liveNode && A.liveNode.disconnect(); } catch { }
  if (A.src === "music") A.el.connect(A.an); else if (A.liveNode) A.liveNode.connect(A.an);
}
async function setSource(src) {
  document.querySelectorAll("[data-src]").forEach(b => b.classList.toggle("on", b.dataset.src === src));
  $("libraryCard").hidden = src !== "music"; $("queueCard").hidden = src !== "music"; $("screenCard").hidden = src !== "screen";
  if (A.live) { A.live.getTracks().forEach(t => t.stop()); A.live = null; A.liveNode = null; }
  if (src === "screen") { if (driver && driver.id === "sync") stopSync(true); A.src = "screen"; return startScreen(); }
  if (driver && driver.id === "screen") stopDriver();
  ensureCtx();
  try {
    if (src === "mic") A.live = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (src === "pc") {
      toast("Pick a screen or tab and turn on “Share audio”");
      A.live = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: "include" });
      if (!A.live.getAudioTracks().length) { A.live.getTracks().forEach(t => t.stop()); A.live = null; toast("No audio shared — tick “Share audio” next time"); return setSource("music"); }
      A.live.getVideoTracks().forEach(t => t.stop());
      A.live.getAudioTracks()[0].onended = () => { if (A.src === "pc") { stopSync(); toast("PC audio sharing ended"); } };
    }
  } catch (e) { toast(src === "mic" ? "Microphone blocked: " + e.message : "Sharing cancelled"); return setSource("music"); }
  if (A.live) { audio.pause(); A.liveNode = A.ctx.createMediaStreamSource(A.live); }
  A.src = src; connectAnalyser();
  if (src !== "music") startSync();
}
document.querySelectorAll("[data-src]").forEach(b => b.onclick = () => setSource(b.dataset.src));

// ── analysis state ──
// Busy songs used to blur together because everything was compared to a long-term peak. Now each band is
// compared to its own last ~1.5 s (min..max), so even in a dense section the lights still swing from dark to bright.
const mkDet = floor => ({ avg: 0, var: .0001, prev: 0, last: 0, hit: false, str: 1, floor, rate: 0 });
const S = { pk: { bass: .2, mid: .2, high: .2, loud: .2 }, n: { bass: 0, mid: 0, high: 0, loud: 0 }, raw: { bass: 0, mid: 0, high: 0, loud: 0 },
  win: { bass: [], mid: [], high: [], loud: [] },
  kick: mkDet(.012), snare: mkDet(.01), hat: mkDet(.008),
  beat: false, forceBeat: false, strength: 0, lastBeat: 0, beats: [], ivals: [], period: 0, conf: 0, nextGrid: 0, bpm: 0, tapBpm: 0, gridBeat: false,
  eLong: 0, eMid: 0, eShort: 0, cent: 500, centLong: 500, arousal: 0, valence: .5, mood: "Groovy", cand: null, candSince: 0,
  drop: false, lastDrop: 0, smoothLoud: 0, section: "Groove", build: 0, sectionSince: 0 };
function detect(d, flux, k, gap, now) {
  const sd = Math.sqrt(d.var); d.hit = false;
  if (flux > d.avg + k * sd && flux > d.floor && flux >= d.prev && now - d.last > gap) { d.hit = true; d.str = 1 + (flux - d.avg) / Math.max(sd * 2, .004); d.last = now; }
  d.avg = lerp(d.avg, flux, .08); d.var = lerp(d.var, (flux - d.avg) ** 2, .08); d.prev = flux;
  d.rate = lerp(d.rate, d.hit ? 33 : 0, .03); // hits per second (ticks are ~30 ms)
}
// The song map knows the whole song: exact beats, the "1" of each bar, where it rises, drops and falls.
const SONG = { map: null, bi: 0, lastT: 0, sec: null, dropDone: new Set() };
const FEEL_MOOD = { Hype: ["Euphoric", "Happy", "Dreamy"], Chill: ["Dreamy", "Chill", "Chill"], Dark: ["Intense", "Groovy", "Chill"], Bright: ["Euphoric", "Happy", "Dreamy"], Groovy: ["Intense", "Groovy", "Chill"] };
function applySongMap(now) {
  const m = SONG.map; S.map = null; S.toDrop = 0;
  if (!m || A.src !== "music" || audio.paused || !queue[cur] || songKey(queue[cur]) !== m.key) return;
  S.map = m; const tt = audio.currentTime;
  if (tt < SONG.lastT - .3 || tt > SONG.lastT + 1.5) { SONG.bi = mapBeatIndex(m, tt); SONG.dropDone = new Set(m.drops.filter(d => d < tt)); } // seeked
  SONG.lastT = tt;
  // beats come from the map: exact, steady, never drifting
  let beatNow = false; while (SONG.bi < m.beats.length && m.beats[SONG.bi] <= tt) { beatNow = true; SONG.bi++; }
  const bi = SONG.bi - 1;
  S.beat = beatNow || S.forceBeat; S.forceBeat = false;
  // learning: compare the kicks we actually hear with where the map put the beats
  if (S.kick.hit && m.learn) {
    const heard = tt; // raw; the listener's own delay is learned separately (see saveSongMemory)
    let j = mapBeatIndex(m, heard); if (j > 0 && (j >= m.beats.length || Math.abs(m.beats[j - 1] - heard) < Math.abs(m.beats[j] - heard))) j--;
    const off = heard - m.beats[j];
    if (Math.abs(off) < 60 / m.bpm / 3) { m.learn.offs.push(off * 1000); m.learn.hits++; (m.kickSeen ||= [])[j] = (m.kickSeen[j] || 0) + 1; }
  }
  if (!m.fillSet) { m.fillSet = new Set(m.fills || []); m.hlSet = new Set(m.highlights || []); }
  S.fill = m.fillSet.has(bi); S.highlight = beatNow && m.hlSet.has(bi);
  S.patSnare = beatNow && m.snare ? m.snare[bi] : 0;
  S.learnedKick = m.learnedKick ? m.learnedKick[bi] || 0 : 0;
  if (beatNow) { S.strength = m.strength[bi] || 1; S.lastBeat = now; S.beats.push(now); S.nextGrid = now + 60000 / m.bpm; }
  S.bpm = m.bpm; S.period = 60000 / m.bpm; S.conf = 1;
  S.barBeat = ((bi - m.down) % 4 + 4) % 4; // 0 = the "1" of the bar
  S.barN = Math.floor((bi - m.down) / 4);
  if (m.cues) S.cue = m.cues[Math.max(0, S.barN)] || m.cues[m.cues.length - 1]; // the scripted cue for this bar
  // section, build-up progress, drops (exact), time until the next drop
  const s = mapSectionAt(m, tt); S.sectionLabel = s.label; S.theme = s.theme;
  const kind = s.label === "Intro" || s.label === "Outro" || s.label === "Breakdown" ? "Breakdown" : s.label === "Peak" ? "Groove" : s.label;
  if (S.section !== kind) { S.section = kind; S.sectionSince = now; }
  S.peak = s.label === "Peak" || s.label === "Drop!";
  if (kind === "Build-up") S.build = clamp((tt - s.start) / Math.max(1, s.end - s.start));
  else S.build = 0;
  S.drop = false;
  for (const d of m.drops) if (tt >= d && !SONG.dropDone.has(d) && tt - d < .5) { SONG.dropDone.add(d); S.drop = true; S.lastDrop = now; }
  const nd = m.drops.find(d => d > tt); S.toDrop = nd ? nd - tt : 0;
  // feel of the song + where we are in it -> mood (drives the "auto" colors)
  const fm = FEEL_MOOD[m.feel] || FEEL_MOOD.Groovy; S.mood = S.peak ? fm[0] : kind === "Breakdown" ? fm[2] : fm[1];
  S.arousal = lerp(S.arousal, s.e, .05);
}
// ── Rhythm sync check ──
// Every ~8 s, compare the rhythm the listener actually heard (kick + snare energy over time) with the rhythm the
// song map predicts, and find the time shift where they line up best. One wrong kick can't fool it, and off-beat
// bass is out of the search range. The listener itself always hears things a bit late (same for every song), so that
// shared delay is learned across songs; only the difference for THIS song gets corrected, live and for next time.
const SYNC = { buf: [], lastCheck: 0, status: "" };
function syncListen(tt, v) {
  const m = SONG.map; if (!m || !m.kick) return;
  const b = SYNC.buf; if (b.length && tt < b[b.length - 1][0] - .3) b.length = 0; // seeked back
  b.push([tt, v]); while (b.length && tt - b[0][0] > 8) b.shift();
  if (tt - SYNC.lastCheck < 8 || b.length < 150) return;
  SYNC.lastCheck = tt; syncCheck(m); showSync();
}
function showSync() { const L = SONG.map && SONG.map.learn; if ($("syncStatus")) $("syncStatus").textContent = SYNC.status + (L && L.appliedMs ? ` (timing shifted ${L.appliedMs > 0 ? "+" : ""}${Math.round(L.appliedMs)} ms)` : ""); }
// The listener's own delay: about 90 ms (measured on the StreamBeats library), then the median of the last 15 songs,
// so one song whose timing is off can't become the reference.
function listenBase() { const l = load("listenLags", []); if (l.length < 3) return 90; const s = [...l].sort((x, y) => x - y); return s[s.length >> 1]; }
function syncCheck(m) {
  const b = SYNC.buf, t0 = b[0][0], t1 = b[b.length - 1][0];
  const lo = mapBeatIndex(m, t0 - .4), hi = mapBeatIndex(m, t1 + .4);
  if (hi - lo < 8) return;
  const mean = b.reduce((s, x) => s + x[1], 0) / b.length;
  const score = lag => { let sc = 0;
    for (const [t, v] of b) { let p = 0; for (let i = Math.max(0, mapBeatIndex(m, t - lag - .08) - 1); i < hi && m.beats[i] + lag <= t + .08; i++) { const d = (t - m.beats[i] - lag) / .03; if (d > -3 && d < 3) p += ((m.kick[i] || 0) + .5 * (m.snare[i] || 0)) * Math.exp(-d * d); } sc += (v - mean) * p; }
    return sc; };
  // search only near where the beats should be (never far enough to slip half a beat)
  const base = listenBase(), centre = base / 1000, span = .11;
  let best = -Infinity, bestLag = 0;
  for (let lag = centre - span; lag <= centre + span + 1e-4; lag += .01) { const sc = score(lag); if (sc > best) { best = sc; bestLag = lag; } }
  const L = m.learn;
  if (best <= 0 || Math.abs(bestLag - centre) > span - .011) { SYNC.status = "checking sync…"; return; } // no clear match, or it ran into the edge
  // is half a beat away almost as good? then the song's off-beat bass makes this reading unreliable: skip it
  const half = 30 / m.bpm, alt = Math.max(score(bestLag - half), score(bestLag + half));
  if (alt > best * .85) { SYNC.status = "checking sync (off-beat bass, being careful)…"; return; }
  (L.lags ||= []).push(Math.round(bestLag * 1000) + (L.appliedMs || 0)); // what we'd have measured with no correction
  if (L.lags.length < 3) { SYNC.status = "checking sync…"; return; }
  const srt = [...L.lags].sort((x, y) => x - y), med = srt[srt.length >> 1], spread = srt[Math.floor(srt.length * .75)] - srt[Math.floor(srt.length * .25)];
  if (spread > 45) { SYNC.status = "checking sync (busy song)…"; return; }
  if (!L.counted) { L.counted = true; const list = load("listenLags", []); list.push(med); save("listenLags", list.slice(-15)); } // this song's reading joins the reference
  const want = clamp(med - base, -100, 100), have = L.appliedMs || 0, step = clamp((want - have) * .6, -40, 40); // negative = script late -> move beats earlier
  if (Math.abs(want - have) >= 15) { // this song's script is early/late: shift it now, a bit at a time
    m.beats = m.beats.map(t => t + step / 1000); m.drops = m.drops.map(t => t + step / 1000);
    m.sections.forEach(s => { s.start += step / 1000; s.end += step / 1000; });
    L.appliedMs = have + step; SONG.bi = mapBeatIndex(m, audio.currentTime);
    SYNC.status = `script was ${want < 0 ? "late" : "early"} by ${Math.abs(Math.round(want))} ms → fixing`;
  } else SYNC.status = "in sync ✓";
}
function setSection(s, now) { if (S.section !== s) { S.section = s; S.sectionSince = now; } }
function analyze(now) {
  const sens = $("sens").value / 100, punch = $("punch").value / 100;
  A.an.getByteFrequencyData(A.buf);
  const hz = A.ctx.sampleRate / A.an.fftSize, B = A.buf, N = B.length;
  const band = (lo, hi) => { let s = 0, n = 0; for (let i = Math.max(1, Math.floor(lo / hz)), e = Math.min(N - 1, Math.ceil(hi / hz)); i <= e; i++) { s += B[i]; n++; } return n ? s / n / 255 : 0; };
  const r = S.raw; r.bass = band(30, 160); r.mid = band(300, 2000); r.high = band(3000, 11000); r.loud = (r.bass * 1.3 + r.mid + r.high * .7) / 3;
  let num = 0, den = 0; for (let i = 2, e = Math.min(N, Math.ceil(8000 / hz)); i < e; i++) { const w = B[i] > 90 ? (B[i] - 90) ** 2 : 0; num += i * w; den += w; }
  S.cent = den > 0 ? num / den * hz : S.cent;
  for (const k in r) {
    S.pk[k] = Math.max(r[k], S.pk[k] * .9965, .05);
    const w = S.win[k]; w.push(r[k]); if (w.length > 50) w.shift();
    let mn = 1, mx = 0; for (const v of w) { if (v < mn) mn = v; if (v > mx) mx = v; }
    const contrast = clamp((r[k] - mn) / Math.max(mx - mn, .04)), steady = clamp(r[k] / S.pk[k]);
    S.n[k] = lerp(steady, contrast, punch);
  }
  // three separate drum detectors (spectral flux = how much each band suddenly rose)
  const fluxBand = (lo, hi) => { let s = 0, n = 0; for (let i = Math.max(1, Math.floor(lo / hz)), e = Math.min(N - 1, Math.ceil(hi / hz)); i <= e; i++) { const d = B[i] - A.prev[i]; if (d > 0) s += d; n++; } return s / n / 255; };
  const k0 = 2.2 - sens * 1.6;
  const fK = fluxBand(35, 130), fS = fluxBand(150, 400) * .5 + fluxBand(1500, 4500) * .5;
  detect(S.kick, fK, k0, 220, now);
  detect(S.snare, fS, k0 + .2, 140, now);
  if (SONG.map && A.src === "music" && !audio.paused) syncListen(audio.currentTime, fK + .5 * fS);
  detect(S.hat, fluxBand(6000, 14000), k0 + .4, 70, now);
  A.prev.set(B);

  // beat grid: learn the kick period, then keep the beat going even when the mix is too busy to hear every kick
  S.beat = false; S.gridBeat = false;
  if (S.kick.hit || S.forceBeat) {
    const iv = now - S.lastBeat;
    if (iv > 280 && iv < 1300) { S.ivals.push(iv); if (S.ivals.length > 16) S.ivals.shift(); }
    if (S.ivals.length > 4) {
      const m = [...S.ivals].sort((a, b) => a - b)[S.ivals.length >> 1];
      S.period = m;
      S.conf = S.ivals.filter(x => { const q = x / m; return Math.abs(q - Math.round(q)) < .12 && Math.round(q) >= 1; }).length / S.ivals.length;
    }
    S.beat = true; S.strength = S.forceBeat ? 1.5 : S.kick.str; S.forceBeat = false;
    S.lastBeat = now; S.nextGrid = now + (S.period || 500);
  } else if (S.period && S.conf > .55 && now >= S.nextGrid && now - S.lastBeat > S.period * .6 && now - S.lastBeat < 8000) {
    S.beat = true; S.gridBeat = true; S.strength = 1.15; S.lastBeat = now; S.nextGrid += S.period;
  }
  if (S.beat) S.beats.push(now);
  while (S.beats.length && now - S.beats[0] > 6000) S.beats.shift();
  if (S.period) { let bpm = 60000 / S.period; while (bpm < 80) bpm *= 2; while (bpm > 180) bpm /= 2; S.bpm = lerp(S.bpm || bpm, bpm, .1); }
  if (now - S.kick.last > 6000) { S.bpm = 0; S.conf *= .98; }

  // energy, mood (calibrated on StreamBeats: loud EDM ≈ .5 energy, mellow ≈ .4; bright ≈ 1500 Hz centroid, dark ≈ 600 Hz)
  S.eShort = lerp(S.eShort, r.loud, .25); S.eMid = lerp(S.eMid, r.loud, .03); S.eLong = lerp(S.eLong, r.loud, .008);
  S.centLong = lerp(S.centLong, S.cent, .01); S.smoothLoud = lerp(S.smoothLoud, S.n.loud, .15);
  const energyN = A.src === "music" ? clamp((S.eLong - .25) / .3) : clamp(S.eLong / Math.max(S.pk.loud * .8, .05));
  const tempoN = S.bpm ? clamp((S.bpm - 85) / 50) : .3, sparse = S.beats.length < 3 ? .5 : 1;
  S.arousal = lerp(S.arousal, clamp((.7 * energyN + .3 * tempoN) * sparse), .03);
  S.valence = lerp(S.valence, clamp((S.centLong - 400) / 900), .03);
  const a = S.arousal, v = S.valence;
  const want = a < .33 ? (v > .5 ? "Dreamy" : "Chill") : a < .62 ? (v > .5 ? "Happy" : "Groovy") : (v > .5 ? "Euphoric" : "Intense");
  if (want !== S.mood) { if (S.cand !== want) { S.cand = want; S.candSince = now; } else if (now - S.candSince > 2500) { S.mood = want; S.cand = null; } } else S.cand = null;

  // song sections: build-up (rising energy + busy hats), drop (sudden surge), breakdown (kick gone, energy down)
  S.drop = false;
  const rising = S.eMid > S.eLong * 1.08 && S.hat.rate > 3;
  S.build = lerp(S.build, rising ? 1 : 0, .015);
  if (S.eShort > S.eMid * 1.45 && S.eShort > .28 && now - S.lastDrop > 9000 && S.kick.hit && (S.section === "Build-up" || S.section === "Breakdown" || S.eMid < S.eLong)) {
    S.drop = true; S.lastDrop = now; setSection("Drop!", now);
  } else if (S.section === "Drop!" && now - S.sectionSince < 8000) { /* hold */ }
  else if (now - S.kick.last > 2200 && S.eMid < S.eLong * .85) setSection("Breakdown", now);
  else if (S.build > .6) setSection("Build-up", now);
  else if (now - S.kick.last < 1500) setSection("Groove", now);
  applySongMap(now);
}

const PALETTES = {
  auto: { n: "Auto (follow the mood)" },
  neon: { n: "Neon", c: [[255, 0, 200], [0, 230, 255], [140, 0, 255], [255, 0, 90]] },
  fire: { n: "Fire", c: [[255, 0, 0], [255, 70, 0], [255, 150, 0], [255, 20, 40]] },
  ocean: { n: "Ocean", c: [[0, 60, 255], [0, 200, 255], [0, 255, 180], [60, 0, 255]] },
  candy: { n: "Candy", c: [[255, 80, 180], [255, 200, 60], [120, 220, 255], [200, 120, 255]] },
  forest: { n: "Forest", c: [[0, 255, 80], [180, 255, 0], [0, 180, 120], [255, 200, 0]] },
  vapor: { n: "Vaporwave", c: [[255, 64, 200], [122, 92, 255], [0, 255, 224]] },
  ice: { n: "Ice", c: [[150, 215, 255], [32, 144, 255], [224, 246, 255]] },
  rainbow: { n: "Rainbow", c: [0, 1, 2, 3, 4, 5, 6].map(i => hsv(i * 51, 1, 1)) },
  mine: { n: "My color (Home tab)" },
};
const THEME_PALS = [[[255, 0, 200], [0, 230, 255], [140, 0, 255]], [[255, 60, 0], [255, 160, 0], [255, 0, 80]], [[0, 90, 255], [0, 220, 200], [120, 0, 255]],
  [[255, 80, 180], [255, 210, 60], [120, 220, 255]], [[0, 255, 90], [180, 255, 0], [0, 180, 255]], [[255, 64, 200], [122, 92, 255], [0, 255, 224]]];
const MOODS = {
  Chill: { c: [[0, 70, 255], [0, 170, 210], [100, 0, 255], [0, 110, 170]], jump: false, every: 8, decay: .92, react: .75, strobe: false },
  Dreamy: { c: [[170, 80, 255], [255, 90, 200], [80, 190, 255], [130, 120, 255]], jump: false, every: 6, decay: .93, react: .7, strobe: false },
  Groovy: { c: [[255, 90, 0], [255, 0, 140], [150, 0, 255], [255, 40, 60]], jump: false, every: 2, decay: .86, react: .95, strobe: false },
  Happy: { c: [[255, 200, 0], [255, 60, 150], [0, 220, 255], [120, 255, 40]], jump: true, every: 1, decay: .85, react: 1, strobe: false },
  Intense: { c: [[255, 0, 0], [255, 0, 90], [130, 0, 255], [255, 30, 0]], jump: true, every: 1, decay: .78, react: 1, strobe: true },
  Euphoric: { c: [0, 1, 2, 3, 4, 5, 6].map(i => hsv(i * 51, 1, 1)), jump: true, every: 1, decay: .8, react: 1, strobe: true },
};
const STYLES = [
  { id: "scripted", n: "Scripted show 🎬", d: "Plays the song's pre-made light show" },
  { id: "smart", n: "Smart ✦", d: "Volume brightness, punchy kicks, lightning, flowing color" },
  { id: "blackout", n: "Blackout hits", d: "Dark, then a hard hit of color" },
  { id: "stutter", n: "Stutter", d: "Every hit stutters on and off" },
  { id: "burst", n: "Build & burst", d: "Holds back, explodes on the drop" },
  { id: "mood", n: "Auto mood", d: "Reads the song's vibe" }, { id: "jump", n: "Beat jump", d: "New color every beat" },
  { id: "pulse", n: "Bass pulse", d: "Glows with the bass" }, { id: "spectrum", n: "Spectrum", d: "Pitch becomes color" },
  { id: "rainbow", n: "Rainbow ride", d: "Spins with the tempo" }, { id: "strobe", n: "Strobe party", d: "Hard flashes" },
  { id: "fire", n: "Fire", d: "Flames that hit on beats" }, { id: "flow", n: "Chill flow", d: "Soft, slow, relaxing" },
  { id: "split", n: "Bass / treble split", d: "Light 1 bass, light 2 highs" }, { id: "vu", n: "Volume meter", d: "Green → yellow → red" },
];
const R = { col: [255, 0, 200], target: [255, 0, 200], idx: 0, env: 0, hue: 0, beatN: 0, flash: 0, splitHigh: 0, spark: 0, accent: 0 };
let style = load("style2", "smart");
function curPal() {
  const p = $("palette").value;
  if (p === "auto") return MOODS[S.mood].c;
  if (p === "mine") { const [h] = rgb2hsv(...state.manual); return [hsv(h, 1, 1), hsv(h + 25, 1, 1), hsv(h - 25, 1, 1), hsv(h, .6, 1)]; }
  return PALETTES[p].c;
}
// ── Beat rules: which beats the lights react to, what happens between hits, surprise blackouts, variety ──
const RULES = { all: "Every beat", every2: "Every 2nd beat", bar: "Once a bar (every 4th)", big: "Only big hits", kick: "Kick drum only", snare: "Snare / claps only", hat: "Hi-hats only", off: "Between the beats (off-beat)" };
const BETWEEN = { glow: "Keep glowing", fade: "Fade out", black: "Go dark (off)" };
function beatGate(now) {
  if (S.beat) R.rawN = (R.rawN || 0) + 1;
  let hit = false; const rule = $("reactTo").value;
  // how busy is it right now? (drum hits per second across kick, snare, hats)
  S.busy = clamp((S.kick.rate + S.snare.rate + S.hat.rate - 5) / 7);
  if (S.beat) S.strAvg = lerp(S.strAvg || 1.5, S.strength, .1);
  switch (rule) {
    case "all": hit = S.beat;
      // smart focus: in busy passages only the main beats (strong hits, or every other beat) get through
      if (hit && $("focus").checked && S.busy > .35 && !(S.strength >= (S.strAvg || 1.5) * 1.05 || R.rawN % 2 === 0)) hit = false;
      break;
    case "every2": hit = S.beat && R.rawN % 2 === 0; break;
    case "bar": hit = S.beat && R.rawN % 4 === 0; break;
    case "big": hit = S.beat && S.strength > 1.8; break;
    case "kick": hit = S.kick.hit; break;
    case "snare": hit = S.snare.hit; break;
    case "hat": hit = S.hat.hit; break;
    case "off": if (S.beat) R.offDone = false;
      if (S.period && !R.offDone && (now - S.lastBeat) / S.period >= .5) { hit = true; R.offDone = true; } break;
  }
  // surprise blackouts: now and then the lights cut out for a bar or two, then slam back on the beat
  if ($("blackouts").checked && S.beat && !R.black && R.rawN % 8 === 0 && S.section !== "Breakdown" && Math.random() < .2) {
    R.black = { left: Math.random() < .5 ? 4 : 8 }; $("ruleNow").textContent = "Blackout!";
  } else if (R.black && S.beat && --R.black.left <= 0) { R.black = null; R.flash = 1; hit = true; showRule(); }
  // variety: change only what the user ticked, every N beats or at random moments (surprise)
  if ($("variety").checked && S.beat) {
    if (R.nextVar == null || R.nextVar < R.rawN - 64) R.nextVar = R.rawN + varGap();
    if (R.rawN >= R.nextVar) { R.nextVar = R.rawN + varGap(); varietyChange(); }
  }
  return hit;
}
const pickOne = arr => arr[Math.floor(Math.random() * arr.length)];
function varGap() { const v = $("varEvery").value; return v === "rand" ? pickOne([4, 8, 8, 12, 16, 24, 32]) : +v; }
function varietyChange() {
  const what = load("varWhat", ["rule", "between"]), changed = [];
  if (what.includes("rule")) { $("reactTo").value = pickOne(Object.keys(RULES).filter(k => k !== $("reactTo").value)); changed.push("rule"); }
  if (what.includes("between")) { $("between").value = pickOne(Object.keys(BETWEEN).filter(k => k !== $("between").value)); changed.push("between"); }
  if (what.includes("style")) { style = pickOne(STYLES.map(s => s.id).filter(id => !["split", "vu", style].includes(id))); renderStyles(); changed.push("style"); }
  if (what.includes("colors")) { const p = pickOne(Object.keys(PALETTES).filter(k => k !== "mine" && k !== $("palette").value)); $("palette").value = p; changed.push("colors"); }
  showRule(); if (changed.includes("style")) $("ruleNow").textContent += " · " + STYLES.find(s => s.id === style).n;
}
function showRule() { $("ruleNow").textContent = RULES[$("reactTo").value] + " · " + BETWEEN[$("between").value].toLowerCase(); }
function syncFrame(t, dt) {
  const scriptedOn = style === "scripted" && S.map && S.map.cues; // the script plays as written: beat rules don't apply
  const now = performance.now(), beat = scriptedOn ? S.beat : beatGate(now);
  const m = MOODS[S.mood], pal = curPal(), smooth = $("smooth").value / 100, maxB = $("maxB").value / 100, floor = $("floor").value / 100, nb = S.n.bass;
  let col, level;
  const nextColor = force => { R.beatN++; if (force || R.beatN % m.every === 0) { R.idx = (R.idx + 1 + (Math.random() < .3 ? 1 : 0)) % pal.length; R.target = pal[R.idx]; } };
  const decay = d => Math.min(.97, d + smooth * .08);
  switch (style) {
    case "scripted": { // the song's pre-made show: same every time, from the map (falls back to Smart without one)
      const r = scriptedFrame(t, now, beat, pal, floor); if (!r) { style = "smart"; const back = syncFrame(t, dt); style = "scripted"; return back; }
      [col, level] = r; break;
    }
    case "blackout": // dark, then a hard hit of new color on each beat the rule allows
      if (beat) { nextColor(true); R.env = 1; } R.env *= .7; col = R.target; level = R.env; break;
    case "stutter": // each hit stutters: quick on/off bursts
      if (beat) { nextColor(true); R.stut = 7; }
      col = R.target; level = R.stut > 0 ? (R.stut-- % 2 ? 1 : .05) : floor * .5; break;
    case "burst": { // holds back during build-ups, explodes on drops
      const sec = S.section;
      if (beat) { nextColor(sec === "Drop!"); R.env = 1; }
      R.env *= sec === "Drop!" ? .75 : .88;
      if (sec === "Build-up") { col = mix(R.target, [255, 255, 255], S.build * .6); level = .1 + .5 * S.build * (.5 + .5 * Math.sin(t * (8 + 20 * S.build))); }
      else if (sec === "Drop!") { col = hsv(R.hue += 25, 1, 1); level = Math.max(R.env, .2); }
      else { R.col = mix(R.col, R.target, .1); col = R.col; level = floor + (1 - floor) * R.env * .8; }
      break;
    }
    case "smart": {
      // Smart 2.0 — volume sets the brightness, kicks punch above it, the biggest hits throw lightning,
      // and the color never stops flowing (gently in quiet parts, fast rainbow on drops).
      const sm = R.sm || (R.sm = { flow: 0, flowTo: 0, punch: 0, sh: 0, vol: 0, ltn: null, lastL: 0, dropUntil: 0, evt: null, f: [], c: [], n: 1 });
      const sec = S.section;
      sm.vol = lerp(sm.vol, S.n.loud, .3);
      const vol = Math.pow(sm.vol, 1.15);
      if (S.drop) sm.dropUntil = now + 8000;
      const dropping = now < sm.dropUntil;
      // flowing color: a continuous glide through the palette; snares push it along, drops race it
      const speed = (.06 + .3 * S.arousal) * (dropping ? 5 : sec === "Breakdown" ? .35 : sec === "Build-up" ? 1.4 + 2 * S.build : 1);
      sm.flowTo += dt * speed;
      if (S.snare.hit && sec !== "Breakdown") sm.flowTo += dropping ? .2 : .45;
      sm.flow = lerp(sm.flow, sm.flowTo, .18 + .25 * (1 - smooth)); // glide toward it, never snap
      // repeated parts get the same color theme every time they come back (song memory level 3)
      const themePal = S.map && S.theme != null && $("palette").value === "auto" ? THEME_PALS[(S.theme + (S.map.key.length % THEME_PALS.length)) % THEME_PALS.length] : null;
      sm.pal = dropping ? RAINBOW7 : themePal || pal;
      if (S.patSnare > .6 && sec !== "Breakdown") sm.flowTo += .35; // snare known from the drum pattern
      col = cyc(sm.pal, sm.flow);
      // kick punch
      if (beat) { R.beatN++; const main = S.map ? S.barBeat === 0 || S.learnedKick > .7 : R.beatN % 4 === 1; sm.punch = Math.max(sm.punch, clamp(.6 + .3 * (S.strength - 1) + (main ? .15 : 0))); } // the "1" of each bar hits hardest
      sm.punch *= dropping ? .76 : sec === "Breakdown" ? .9 : .82;
      level = .06 + .94 * Math.max(vol * .8, sm.punch);
      if (sec === "Breakdown") level = .08 + .55 * vol;
      if (sec === "Build-up") level = Math.max(level, .2 + .6 * S.build * (.75 + .25 * Math.sin(t * (6 + 24 * S.build)))); // pulsing faster and faster
      level = Math.max(level, floor * .6);
      const cue = S.map ? S.cue : null;
      if (cue && cue.strip === "zap") { // laser part: every laser hit zaps the strips icy white
        const li = SONG.bi - 1; if ((beat && S.map.laser && S.map.laser[li] > .5) || (S.hat.hit && S.hat.str > 1.35) || (S.snare.hit && S.snare.str > 1.6)) sm.zap = beat ? 1 : .75; // laser beats + live zaps between beats
      }
      if (sm.zap > .05) { col = mix(col, [190, 240, 255], sm.zap * .8); level = Math.max(level, sm.zap); sm.zap *= .55; }
      if (cue && cue.strip === "calm") level = Math.min(level, .15 + .5 * vol);
      if (S.fill && sec !== "Breakdown") { if (beat) sm.punch = 1; level *= Math.floor(now / 70) % 2 ? 1 : .25; col = mix(col, [255, 255, 255], .25); } // drum fill before a new part: a rolling stutter
      if (S.map && S.toDrop > 0 && S.toDrop < 60 / S.bpm * .9) { level = 0; sm.punch = 0; sm.sh = 0; } // the breath right before the drop: total darkness
      // hi-hat shimmer
      if (S.hat.hit && sec !== "Breakdown") sm.sh = Math.max(sm.sh, (.3 + (sec === "Build-up" ? .3 * S.build : 0)) * ($("focus").checked ? 1 - .8 * (S.busy || 0) : 1)); // fewer sparkles when busy
      col = mix(col, [255, 255, 255], sm.sh * .35); sm.sh *= .6;
      // lightning: 2–4 quick white strikes with dark gaps on drops and the very biggest hits
      const bigMoment = S.map && S.map.depth >= 3 ? S.highlight && now - sm.lastL > 4000 : now - sm.lastL > 7000 && beat && S.strength > 2.6 && S.arousal > .5 && Math.random() < .35;
      if (!sm.ltn && (S.drop || bigMoment)) { // drops always; otherwise the song's biggest moments (learned) or rare huge hits
        let t0 = now; const st = []; for (let j = 0, k = 2 + Math.floor(Math.random() * 3); j < k; j++) { st.push([t0, 35 + Math.random() * 45]); t0 += 80 + Math.random() * 110; }
        sm.ltn = { st, end: t0 }; sm.lastL = now;
      }
      sm.strike = false;
      if (sm.ltn) { if (now > sm.ltn.end) sm.ltn = null; else { sm.strike = sm.ltn.st.some(([s0, d]) => now >= s0 && now < s0 + d); col = sm.strike ? [255, 255, 255] : col; level = sm.strike ? 1 : .03; } }
      // light events (several lights): now and then one light fades out and comes back on a kick, or flips to a contrasting color
      if (beat && R.beatN % 8 === 0 && sm.n > 1 && !sm.evt && sec !== "Breakdown") {
        const r = Math.random(); if (r < .45) sm.evt = { type: r < .28 ? "out" : "contrast", who: Math.floor(Math.random() * sm.n), left: 2 + Math.floor(Math.random() * 3) };
      } else if (beat && sm.evt && --sm.evt.left <= 0) sm.evt = null;
      break;
    }
    case "mood": if (beat) { nextColor(false); R.env = Math.max(R.env, clamp(.6 + .25 * (S.strength - 1))); }
      R.col = mix(R.col, R.target, m.jump ? .55 * (1 - smooth * .7) : (.05 + .05 * (1 - smooth))); R.env = Math.max(R.env * decay(m.decay), nb * m.react * .85);
      col = R.col; level = floor + (1 - floor) * R.env; break;
    case "jump": if (beat) { nextColor(true); R.env = 1; R.col = R.target; } R.env = Math.max(R.env * decay(.84), nb * .5); col = R.col; level = floor + (1 - floor) * R.env; break;
    case "pulse": if (beat && ++R.beatN % 8 === 0) { R.idx = (R.idx + 1) % pal.length; R.target = pal[R.idx]; }
      R.col = mix(R.col, R.target, .04); R.env = lerp(R.env, Math.pow(nb, 1.4), .5 - smooth * .4); col = R.col; level = floor + (1 - floor) * R.env; break;
    case "spectrum": R.col = mix(R.col, hsv(clamp((Math.log2(Math.max(S.cent, 200)) - 8) / 3) * 300, 1, 1), .25 - smooth * .2); R.env = lerp(R.env, S.n.loud, .4 - smooth * .3);
      if (beat) R.beatN++; col = R.col; level = floor + (1 - floor) * R.env; break;
    case "rainbow": R.hue += dt * (20 + 160 * S.arousal); if (beat) { R.hue += 40; R.env = 1; R.beatN++; } R.env = Math.max(R.env * decay(.86), nb * .6); col = hsv(R.hue, 1, 1); level = floor + (1 - floor) * R.env; break;
    case "strobe": if (beat) { nextColor(true); R.env = 1; } R.env *= .55; col = S.strength > 1.5 && Math.random() < .5 ? [255, 255, 255] : R.target; level = R.env > .15 ? R.env : floor * .5; break;
    case "fire": if (beat) { R.env = 1; R.beatN++; } R.env = Math.max(R.env * decay(.85), nb * .7);
      col = mix([255, 20, 0], [255, 140, 0], clamp(S.n.mid * .8 + noise(t * 9, 1) * .3)); level = clamp(.25 + .75 * R.env * (.8 + .2 * noise(t * 20, 2))); break;
    case "split": if (beat) nextColor(true); R.col = mix(R.col, R.target, .2); col = R.col; level = floor + (1 - floor) * nb; R.splitHigh = floor + (1 - floor) * S.n.high; break;
    case "vu": { const v = S.smoothLoud; col = v < .5 ? mix([0, 255, 40], [255, 220, 0], v * 2) : mix([255, 220, 0], [255, 0, 0], (v - .5) * 2); level = .15 + .85 * v; if (beat) R.beatN++; break; }
    case "flow": default: { R.hue += dt * (6 + 30 * S.arousal); const i = Math.floor(R.hue / 40);
      col = mix(pal[i % pal.length], pal[(i + 1) % pal.length], (R.hue / 40) % 1); level = .35 + .65 * S.smoothLoud; if (beat) R.beatN++; break; }
  }
  if (S.drop && $("drops").checked) { R.flash = 1; $("viz").classList.remove("dropFlash"); void $("viz").offsetWidth; $("viz").classList.add("dropFlash"); }
  if (beat && $("strobe").checked && (style === "mood" ? m.strobe : true) && S.strength > 1.7) R.flash = Math.max(R.flash, .75);
  if (R.flash > .02) { col = mix(col, [255, 255, 255], R.flash); level = Math.max(level, R.flash); R.flash *= .72; }
  const bt = scriptedOn ? "glow" : $("between").value;
  if (beat) R.gEnv = 1; else R.gEnv = (R.gEnv || 0) * (bt === "black" ? .7 : .9);
  if (bt === "black") level = Math.min(level, Math.max(R.gEnv, R.flash > .3 ? R.flash : 0)); // fully dark until the next allowed hit
  else if (bt === "fade") level = Math.min(level, .12 + .88 * Math.max(R.gEnv, R.flash));    // dims down between hits
  if (R.black && !scriptedOn) level = 0;
  if (A.src === "music") level *= clamp((S.eShort - .01) * 40); // silence = lights off (song endings, pauses)
  if (!A.active || (A.src === "music" && audio.paused)) level = floor * .6;
  R.outK = clamp(level) * maxB; R.flashMix = R.flash > .02 ? R.flash : 0;
  motionTick(now);
  return scale(col, R.outK);
}
// ── Scripted show for the strips: colors and brightness come from the song's script, not from live listening ──
const SC = { idx: 0, env: 0, col: [0, 0, 0], zap: 0, lastBi: -1 };
function scriptedFrame(t, now, beat, pal, floor) {
  const m = S.map, cue = m && S.cue; if (!m || !m.cues || !cue) return null;
  const bi = SONG.bi - 1, cols = cue.colors || pal, str = m.strength[bi] || 1, inBar = S.barBeat || 0;
  const newBeat = bi !== SC.lastBi && beat; if (newBeat) SC.lastBi = bi;
  let col, level;
  switch (cue.kind) {
    case "cross": // two colors swap on every beat, brighter and brighter toward the drop
      if (newBeat) { SC.idx++; SC.env = 1; } SC.env *= .9;
      col = cols[SC.idx % 2 ? Math.floor(cols.length / 2) : 0]; level = (.45 + .55 * (S.build || .5)) * (.5 + .5 * SC.env); break; // two contrasting colors
    case "flip": if (newBeat) { SC.idx++; SC.env = 1; } SC.env *= .8; col = SC.idx % 2 ? [255, 255, 255] : cols[SC.idx % cols.length]; level = SC.env; break;
    case "travel": // dim base color, icy zap on every laser beat (and the off-beat of strong ones)
      if (newBeat && m.laser && m.laser[bi] > .5) SC.zap = 1;
      if (m.laser && m.laser[bi] > .8 && S.period && Math.abs((now - S.lastBeat) / S.period - .5) < .06) SC.zap = Math.max(SC.zap, .8);
      col = mix(scale(cols[Math.floor(bi / 4) % cols.length], 1), [190, 240, 255], SC.zap * .85); level = .18 + .82 * SC.zap; SC.zap *= .6; break;
    case "tail": // flash a new color on the beat, long glowing tail
      if (newBeat) { SC.idx++; SC.env = 1; } SC.env *= .93; SC.col = mix(SC.col, cols[SC.idx % cols.length], .3); col = SC.col; level = .12 + .88 * SC.env; break;
    case "water": // slow glide through the part's colors, a gentle swell on each bar
      { const x = bi / 8; SC.col = mix(cols[Math.floor(x) % cols.length], cols[(Math.floor(x) + 1) % cols.length], ease(x % 1)); col = SC.col;
        if (newBeat && inBar === 0) SC.env = 1; SC.env *= .985; level = .2 + .3 * SC.env; } break;
    default: { // race/groove: driven beat by beat by the song's own drums
      const e = m.bfx && m.bfx[bi];
      if (newBeat) { if (!e || e.step) SC.idx++; SC.env = e ? e.pulse : clamp(.55 + .25 * (str - 1)); if (e && e.zap) SC.zap = 1; if (e && e.half) { SC.halfAt = now + S.period / 2; SC.halfV = e.half; } }
      if (SC.halfAt && now >= SC.halfAt) { SC.env = Math.max(SC.env, SC.halfV); SC.halfAt = 0; }
      SC.env *= .84; SC.col = mix(SC.col, cols[SC.idx % cols.length], .55);
      col = mix(SC.col, [190, 240, 255], SC.zap * .85); level = .08 + .92 * Math.max(SC.env, SC.zap); SC.zap *= .6;
    }
  }
  if (S.drop) R.flash = 1;
  if (S.toDrop > 0 && S.toDrop < 60 / S.bpm * .9) level = 0; // the breath before the drop
  return [col, Math.max(level, cue.kind === "water" ? 0 : floor * .3)];
}
// Wall light motion: lights with the full Magic Lantern mode set run their own MOVING modes (running dots, races,
// waves, water…) during music, picked by song section, speed matched to the tempo. Lightning still hits them.
// Multi-color moving modes (many colors on the wall light at once), chosen by song part and the song's feel
const MOTION = {
  Groove: ["7-color running", "7 colors in white", "7 colors in blue", "7 colors in purple", "Blue-purple-cyan-yellow running", "Blue-green-cyan-yellow running", "RGB race", "YCP race", "7-color wave", "7-color tail", "RGB running", "7 colors in red"],
  "Build-up": ["7-color flush", "RGB flush", "YCP flush", "7-color flush close", "7-color race"],
  "Drop!": ["7-color race", "7-color running", "RGB race", "7-color jump", "7 colors in white", "7-color tail"],
  Breakdown: ["7-color water", "RGB water", "YCP water", "Cyan/purple water", "Yellow/blue water", "7-color wave", "7-color curtain open"],
};
const FEEL_MOTION = { // feel-specific favourites mixed in
  Chill: ["7-color water", "7-color wave", "Cyan/purple water", "7 colors in blue"],
  Dark: ["7 colors in purple", "7 colors in blue", "Blue-purple-cyan-yellow running", "Cyan/purple water"],
  Hype: ["7-color race", "7-color running", "RGB race", "7 colors in white"],
  Bright: ["7 colors in white", "YCP race", "7-color running", "Yellow/cyan water"],
  Groovy: ["Blue-green-cyan-yellow running", "7-color tail", "RGB running", "7-color wave"],
};
const melkId = name => (FX_MELK.find(x => x[1] === name) || FX_MELK[0])[0];
// the same mode moving the other way (race ↔ race back, running ↔ running (reverse) …)
function reverseOf(name) {
  if (/ \(reverse\)$/.test(name)) return name.replace(/ \(reverse\)$/, "");
  if (/ back$/.test(name)) return name.replace(/ back$/, "");
  for (const cand of [name + " back", name + " (reverse)"]) if (FX_MELK.some(x => x[1] === cand)) return cand;
  return null;
}
const M = { mode: null, sec: null, sinceBeat: 0, speed: 0, struck: false, lastBar: -1 };
function motionLights() { return $("wallMotion").checked ? T().filter(l => l.P.fx === FX_MELK) : []; }
function motionTick(now) {
  const ls = motionLights();
  if (!driver) return;
  if (!ls.length) { if (driver.skip) driver.skip = null; M.mode = null; return; }
  const striking = R.sm && R.sm.strike, flashing = R.flash > .4, preDrop = S.map && S.toDrop > 0 && S.toDrop < 60 / S.bpm * .9;
  // lightning / drop flashes / the dark moment before a drop: the app paints the wall light, then hands it back
  driver.skip = striking || flashing || preDrop ? null : new Set(ls.map(l => l.id));
  if (striking || flashing || preDrop) { M.struck = true; return; }
  if (S.map && S.map.cues) { cueTick(ls); wallBeats(ls, now); return; } // this song has its own choreography
  const sec = S.section in MOTION ? S.section : "Groove", feel = S.map ? S.map.feel : null;
  const speed = Math.round(clamp(35 + ((S.bpm || 110) - 80) * .6 + (sec === "Drop!" ? 15 : sec === "Breakdown" ? -20 : 0) + (feel === "Chill" ? -10 : feel === "Hype" ? 8 : 0), 12, 98));
  if (S.beat) M.sinceBeat++;
  const send = name => { M.mode = name; const id = melkId(name); ls.forEach(l => l.send(l.P.effect(id, speed, l))); M.speed = speed; };
  const pool = () => { const base = MOTION[sec], extra = feel && sec !== "Build-up" ? FEEL_MOTION[feel] || [] : []; return [...base, ...extra, ...extra].filter(n => n !== M.mode && n !== reverseOf(M.mode)); };
  // with a song map, changes happen on the "1" of a bar: new mode every new part or every 8 bars, flip direction every 4 bars
  const onBar = S.map ? S.beat && S.barBeat === 0 && S.barN !== M.lastBar : false;
  if (onBar) M.lastBar = S.barN;
  const newPart = M.mode == null || sec !== M.sec;
  if (newPart || (S.map ? onBar && S.barN % 8 === 0 : sec === "Groove" && M.sinceBeat >= 16 && S.beat)) { send(pickOne(pool())); M.sec = sec; M.sinceBeat = 0; M.struck = false; }
  else if (M.struck) { send(M.mode); M.struck = false; }
  else if (onBar && S.barN % 4 === 0 && reverseOf(M.mode)) send(reverseOf(M.mode)); // same colors, moving the other way
  else if (Math.abs(speed - M.speed) >= 8) { M.speed = speed; ls.forEach(l => l.send(l.P.speed(speed))); }
}
// ── Choreographed shows: play the song's per-bar cues on the wall light ──
// cross = ends rush in and cross / burst out on every beat · flipN = reverse direction every N bars · beatflip = every beat
const crossPartner = n => / close$/.test(n) ? n.replace(/ close$/, " open") : / open$/.test(n) ? n.replace(/ open$/, " close") : reverseOf(n) || n;
const flipOf = n => / close$| open$/.test(n) ? crossPartner(n) : reverseOf(n) || n;
function cueTick(ls) {
  const m = S.map, bar = Math.floor((SONG.bi - 1 - m.down) / 4), cue = m.cues[Math.max(0, bar)] || m.cues[m.cues.length - 1];
  S.cue = cue; if (!cue || !S.beat && M.mode != null && !M.struck) return;
  let sent = false;
  const send = name => { M.mode = name; const id = melkId(name); ls.forEach(l => l.send(l.P.effect(id, cue.speed, l))); M.speed = cue.speed; sent = true; };
  const newBar = bar !== M.lastBar; if (S.beat) M.lastBar = bar;
  if (M.mode == null || M.struck || (newBar && (!M.cue || M.cue.mode !== cue.mode || M.cue.pattern !== cue.pattern))) { send(cue.mode); M.cue = cue; M.struck = false; return; }
  if (!S.beat) return;
  switch (cue.pattern) {
    case "cross": send(crossPartner(M.mode)); break;            // close ↔ open on every beat: lights cross back and forth
    case "beatflip": send(flipOf(M.mode)); break;
    case "flip1": if (newBar) send(flipOf(M.mode)); break;
    case "flip2": if (newBar && bar % 2 === 0) send(flipOf(M.mode)); break;
    case "flip4": if (newBar && bar % 4 === 0) send(flipOf(M.mode)); break;
  }
  if (!sent && cue.speed !== M.speed) { M.speed = cue.speed; ls.forEach(l => l.send(l.P.speed(cue.speed))); } // build-ups speed up bar by bar
  if (newBar) M.cue = cue;
}
// Wall light per-beat reactions on top of its moving mode (from the song's beat script)
const WB = { env: 0, halfAt: 0, halfV: 0, surgeEnd: 0, last: -1 };
function wallBeats(ls, now) {
  const m = S.map; if (!m || !m.bfx) return;
  const bi = SONG.bi - 1, e = m.bfx[bi], cue = S.cue;
  const part0 = cue ? cue.part : "Groove"; WB.env *= /Breakdown|Intro|Outro/.test(part0) ? .93 : part0 === "Drop!" ? .82 : .86; // fade first, so a new hit lands at full strength
  if (S.beat && e && bi !== WB.last) {
    WB.last = bi; WB.env = Math.max(WB.env, e.pulse);
    if (e.half) { WB.halfAt = now + S.period / 2; WB.halfV = e.half; }
    if (e.surge && cue) { ls.forEach(l => l.send(l.P.speed(99))); WB.surgeEnd = now + 140; }
    if (e.flip && M.mode && cue && cue.pattern !== "cross") { const n = flipOf(M.mode); M.mode = n; const id = melkId(n); ls.forEach(l => l.send(l.P.effect(id, M.speed || cue.speed, l))); }
  }
  if (WB.halfAt && now >= WB.halfAt) { WB.env = Math.max(WB.env, WB.halfV); WB.halfAt = 0; }
  if (WB.surgeEnd && now >= WB.surgeEnd) { WB.surgeEnd = 0; if (cue) ls.forEach(l => l.send(l.P.speed(cue.speed))); }
  const part = cue ? cue.part : "Groove", soft = /Breakdown|Intro|Outro/.test(part);
  const base = soft ? 45 : part === "Build-up" ? 25 + 35 * (cue.prog || 0) : part === "Drop!" ? 22 : 30; // lower base = punchier pulses
  const maxB = $("maxB").value / 100, pre = S.toDrop > 0 && S.toDrop < 60 / S.bpm * .9;
  const v = pre ? 1 : Math.round((base + (100 - base) * Math.pow(WB.env, .8)) * maxB);
  if (Math.abs(v - (WB.lastV ?? -9)) >= 3 || v === 1 || v >= 95) { WB.lastV = v; ls.forEach(l => l.sendBright(v)); } // skip changes too small to see
}
// Smart, several lights: each light flows a few steps apart (different colors at once); events fade one out
// and back in, or flip it to the opposite color for a few beats. Changes glide, so it all stays flowy.
function smartPerLight(i, n) {
  const sm = R.sm; if (!sm || !sm.pal) return null;
  sm.n = n;
  let c = sm.strike ? [255, 255, 255] : mix(cyc(sm.pal, sm.flow + i * .55), [255, 255, 255], sm.sh * .35);
  if (R.flashMix) c = mix(c, [255, 255, 255], R.flashMix);
  const ev = sm.evt, out = ev && ev.type === "out" && ev.who === i, con = ev && ev.type === "contrast" && ev.who === i;
  sm.f[i] = lerp(sm.f[i] ?? 1, out ? 0 : 1, out ? .07 : .25);   // slow fade out, snappier fade back in
  sm.c[i] = lerp(sm.c[i] ?? 0, con ? 1 : 0, .12);
  c = mix(c, hueShift(c, 180), sm.c[i]);
  return scale(c, R.outK * sm.f[i]);
}
// "Bass / treble split": odd lights follow the highs in a contrasting color
const syncPerLight = (i, n) => i % 2 ? scale(hueShift(R.col, 150), clamp(R.splitHigh) * $("maxB").value / 100) : null;
function renderStyles() {
  const w = $("styles"); w.innerHTML = "";
  STYLES.forEach(s => { const b = document.createElement("button"); b.innerHTML = `${s.n}<small>${s.d}</small>`; b.classList.toggle("on", s.id === style);
    b.onclick = () => { style = s.id; save("style2", style); renderStyles(); }; w.appendChild(b); });
}
Object.entries(PALETTES).forEach(([k, p]) => { const o = document.createElement("option"); o.value = k; o.textContent = p.n; $("palette").appendChild(o); });
const TUNE = { punch: [70, v => v + "%"], sens: [60, v => v + "%"], maxB: [100, v => v + "%"], floor: [12, v => v + "%"], smooth: [35, v => v + "%"], delay: [120, v => v + " ms"], scrBoost: [60, v => v + "%"], scrSmooth: [60, v => v + "%"] };
for (const [k, [d, f]] of Object.entries(TUNE)) {
  const el = $(k); el.value = load("t_" + k, d); $(k + "Val").textContent = f(+el.value);
  el.oninput = () => { if (k === "delay" && $("autoDelay").checked) { $("autoDelay").checked = false; save("autoDelay", false); } $(k + "Val").textContent = f(+el.value); save("t_" + k, +el.value); if (k === "delay" && A.delay) A.delay.delayTime.value = el.value / 1000; };
}
for (const [k, v] of Object.entries(RULES)) { const o = document.createElement("option"); o.value = k; o.textContent = v; $("reactTo").appendChild(o); }
for (const [k, v] of Object.entries(BETWEEN)) { const o = document.createElement("option"); o.value = k; o.textContent = v; $("between").appendChild(o); }
$("reactTo").value = load("reactTo", "all"); $("between").value = load("between", "glow");
$("blackouts").checked = load("blackouts", false); $("variety").checked = load("variety", false);
$("focus").checked = load("focus", true); $("focus").onchange = e => save("focus", e.target.checked);
$("wallMotion").checked = load("wallMotion", true); $("wallMotion").onchange = e => { save("wallMotion", e.target.checked); M.mode = null; if (!e.target.checked && driver) driver.skip = null; };
$("varEvery").value = load("varEvery", "rand"); $("varEvery").onchange = e => { save("varEvery", e.target.value); R.nextVar = null; };
{ const what = load("varWhat", ["rule", "between"]); document.querySelectorAll("[data-var]").forEach(c => { c.checked = what.includes(c.dataset.var);
  c.onchange = () => save("varWhat", [...document.querySelectorAll("[data-var]")].filter(x => x.checked).map(x => x.dataset.var)); }); }
["reactTo", "between"].forEach(k => $(k).onchange = e => { save(k, e.target.value); showRule(); });
["blackouts", "variety"].forEach(k => $(k).onchange = e => save(k, e.target.checked));
showRule();
const PRESETS = {
  Club: { style: "smart", palette: "auto", punch: 85, sens: 65, smooth: 15, floor: 6, maxB: 100, drops: true, strobe: true, reactTo: "all", between: "fade", blackouts: true, variety: false },
  "Dark club": { style: "blackout", palette: "neon", punch: 90, sens: 65, smooth: 10, floor: 0, maxB: 100, drops: true, strobe: false, reactTo: "kick", between: "black", blackouts: true, variety: false },
  "Never the same": { style: "smart", palette: "auto", punch: 80, sens: 62, smooth: 20, floor: 5, maxB: 100, drops: true, strobe: true, reactTo: "all", between: "fade", blackouts: true, variety: true },
  Concert: { style: "mood", palette: "auto", punch: 70, sens: 60, smooth: 30, floor: 12, maxB: 100, drops: true, strobe: false },
  Chill: { style: "flow", palette: "ocean", punch: 35, sens: 45, smooth: 75, floor: 30, maxB: 70, drops: false, strobe: false },
  Gaming: { style: "jump", palette: "neon", punch: 80, sens: 65, smooth: 20, floor: 10, maxB: 100, drops: true, strobe: false },
  Workout: { style: "smart", palette: "fire", punch: 95, sens: 75, smooth: 5, floor: 4, maxB: 100, drops: true, strobe: true },
  Cinema: { style: "spectrum", palette: "auto", punch: 40, sens: 50, smooth: 80, floor: 20, maxB: 55, drops: false, strobe: false },
};
function applyPreset(n) { const p = PRESETS[n]; style = p.style; save("style2", style); renderStyles();
  $("palette").value = p.palette; save("palette", p.palette);
  for (const k of ["punch", "sens", "smooth", "floor", "maxB"]) { $(k).value = p[k]; $(k).oninput(); }
  $("drops").checked = p.drops; save("drops", p.drops); $("strobe").checked = p.strobe; save("strobeOn", p.strobe);
  $("reactTo").value = p.reactTo || "all"; save("reactTo", $("reactTo").value); $("between").value = p.between || "glow"; save("between", $("between").value);
  $("blackouts").checked = !!p.blackouts; save("blackouts", !!p.blackouts); $("variety").checked = !!p.variety; save("variety", !!p.variety); showRule();
  document.querySelectorAll("#presets .chip").forEach(b => b.classList.toggle("on", b.textContent === n)); toast("Preset: " + n); }
Object.keys(PRESETS).forEach(n => { const b = document.createElement("button"); b.className = "chip"; b.textContent = n; b.onclick = () => applyPreset(n); $("presets").appendChild(b); });
// Auto sync delay: hold the song back by exactly as long as the slowest light takes to show a color,
// so light and sound land together. Re-measured every second, eased so it never jumps.
$("autoDelay").checked = load("autoDelay", true); $("autoDelay").onchange = e => save("autoDelay", e.target.checked);
setInterval(() => {
  if (!$("autoDelay").checked || !A.delay) return;
  const lats = T().map(l => l.lat || 0).filter(Boolean); if (!lats.length) return;
  const want = Math.round(clamp(Math.max(...lats) + 30, 30, 400) / 10) * 10;
  if (Math.abs(want - +$("delay").value) >= 10) { $("delay").value = want; $("delayVal").textContent = want + " ms (auto)"; A.delay.delayTime.setTargetAtTime(want / 1000, A.ctx.currentTime, .5); }
}, 1000);
$("palette").value = load("palette", "auto"); $("palette").onchange = e => save("palette", e.target.value);
$("drops").checked = load("drops", true); $("drops").onchange = e => save("drops", e.target.checked);
$("strobe").checked = load("strobeOn", false); $("strobe").onchange = e => save("strobeOn", e.target.checked);

function startSync() {
  ensureCtx(); A.active = true; connectAnalyser();
  if (!(driver && driver.id === "sync")) setDriver("sync", syncFrame);
  $("syncToggle").textContent = "Stop sync"; $("syncToggle").classList.remove("primary");
}
function stopSyncUI() { M.mode = null; M.cue = null; M.lastBar = -1; S.cue = null; WB.env = 0; WB.last = -1; WB.lastV = null;
  lights.filter(l => l.connected && l.P.fx === FX_MELK && l.lastBri != null).forEach(l => { l.briQ = null; l.lastBri = null; l.send(l.P.bright(l.cfg.bright, l)); }); $("syncToggle").textContent = "Start sync"; $("syncToggle").classList.add("primary"); }
function stopSync(quiet) {
  A.active = false; if (driver && driver.id === "sync") { driver = null; stopSyncUI(); }
  if (A.src !== "music" && A.src !== "screen" && A.live) { A.live.getTracks().forEach(t => t.stop()); A.live = null; A.liveNode = null; setSource("music"); }
  if (!quiet) outAll(state.manual);
}
$("syncToggle").onclick = () => {
  if (driver && (driver.id === "sync" || driver.id === "screen")) { if (driver.id === "screen") stopDriver(); else stopSync(); return; }
  if (A.src === "screen") return startScreen();
  if (A.src === "music" && !tracks.length) { toast("Choose your music folder first"); return; }
  startSync(); if (A.src === "music" && audio.paused) { if (cur < 0) setQueue(visibleTracks(), 0); else audio.play(); }
};
// tap tempo: during sync a tap forces a beat; with no sound it runs a metronome show at your tempo
let taps = [];
function tap() {
  const now = performance.now(); taps = taps.filter(x => now - x < 3000); taps.push(now);
  if (taps.length >= 2) { const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1); S.tapBpm = 60000 / iv; $("bpm").textContent = Math.round(S.tapBpm) + " bpm"; }
  if (driver && driver.id === "sync" && A.active) { S.forceBeat = true; return; }
  if (S.tapBpm && !(driver && driver.id === "metro")) {
    setDriver("metro", t => { const pal = curPal(), b = t * S.tapBpm / 60, i = Math.floor(b), f = b - i; R.beatN = i; return scale(pal[i % pal.length], (.1 + .9 * Math.exp(-f * 4)) * $("maxB").value / 100); });
    toast("Metronome show — keep tapping to adjust the tempo");
  }
}
$("tapBtn").onclick = tap;

// visualizer
const viz = $("viz"), vctx = viz.getContext("2d"); let ring = 0;
function drawViz() {
  requestAnimationFrame(drawViz);
  if (!$("page-sync").classList.contains("on")) return;
  const w = viz.width, h = viz.height; vctx.clearRect(0, 0, w, h);
  if (driver && driver.id === "screen") { drawScreenZones(w, h); return; }
  const [r, g, b] = liveColor, mx = Math.max(r, g, b, 1), vis = `rgb(${[r, g, b].map(x => Math.round(x / mx * 255))})`;
  if (!A.ctx || !A.active) { vctx.fillStyle = "rgba(255,255,255,.35)"; vctx.font = "600 34px system-ui"; vctx.textAlign = "center";
    vctx.fillText(A.src === "music" ? "Play a song to start the show" : "Press Start sync", w / 2, h / 2 + 10); return; }
  A.an.getByteFrequencyData(A.buf);
  const bars = 72, gap = 6, bw = (w - gap * (bars - 1)) / bars, hz = A.ctx.sampleRate / A.an.fftSize;
  vctx.shadowBlur = 24; vctx.shadowColor = vis;
  for (let i = 0; i < bars; i++) {
    const f0 = 30 * Math.pow(16000 / 30, i / bars), f1 = 30 * Math.pow(16000 / 30, (i + 1) / bars);
    let s = 0, n = 0; for (let k = Math.floor(f0 / hz); k <= Math.ceil(f1 / hz); k++) { s += A.buf[k] || 0; n++; }
    const bh = Math.max(4, Math.pow(s / n / 255, 1.5) * h * .92), grad = vctx.createLinearGradient(0, h, 0, h - bh);
    grad.addColorStop(0, "rgba(94,231,255,.8)"); grad.addColorStop(1, vis); vctx.fillStyle = grad; vctx.fillRect(i * (bw + gap), h - bh, bw, bh);
  }
  vctx.shadowBlur = 0;
  if (S.beat) ring = 1;
  if (ring > .02) { vctx.strokeStyle = vis; vctx.globalAlpha = ring; vctx.lineWidth = 6; vctx.beginPath(); vctx.arc(w / 2, h / 2, 40 + (1 - ring) * 260, 0, 7); vctx.stroke(); vctx.globalAlpha = 1; ring *= .9; }
  $("mBass").style.width = S.n.bass * 100 + "%"; $("mMid").style.width = S.n.mid * 100 + "%"; $("mHigh").style.width = S.n.high * 100 + "%"; $("mEnergy").style.width = S.arousal * 100 + "%";
  $("moodName").textContent = S.mood; $("section").textContent = S.map ? S.sectionLabel : S.section; drawSongMap(); $("lock").textContent = S.conf > .2 ? Math.round(S.conf * 100) + "%" : "—";
  const nowP = performance.now(); $("dKick").classList.toggle("hit", nowP - S.kick.last < 110); $("dSnare").classList.toggle("hit", nowP - S.snare.last < 110); $("dHat").classList.toggle("hit", nowP - S.hat.last < 80); $("dGrid").classList.toggle("hit", S.gridBeat || nowP - S.lastBeat < 90); $("bpm").textContent = S.bpm ? Math.round(S.bpm) + " bpm" : S.tapBpm ? Math.round(S.tapBpm) + " bpm" : "—";
}

// ───────────────────────── screen sync ─────────────────────────
const SCR = { stream: null, cv: document.createElement("canvas"), zones: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], avg: [0, 0, 0] };
SCR.cv.width = 48; SCR.cv.height = 27; const sctx = SCR.cv.getContext("2d", { willReadFrequently: true });
async function startScreen() {
  try {
    if (!SCR.stream) {
      SCR.stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
      $("scrVideo").srcObject = SCR.stream; await $("scrVideo").play();
      SCR.stream.getVideoTracks()[0].onended = () => { if (driver && driver.id === "screen") stopDriver(); else stopScreen(); };
    }
  } catch (e) { toast("Screen sharing cancelled"); return; }
  setDriver("screen", () => screenFrame(), { perLight: (i, n) => SCR.zones[n === 2 ? (i ? 2 : 0) : Math.min(2, Math.round(i * 2 / Math.max(1, n - 1)))] });
  $("syncToggle").textContent = "Stop sync"; $("syncToggle").classList.remove("primary");
}
function stopScreen() { if (SCR.stream) { SCR.stream.getTracks().forEach(t => t.stop()); SCR.stream = null; } stopSyncUI(); }
function screenFrame() {
  const v = $("scrVideo"); if (!v.videoWidth) return SCR.avg;
  sctx.drawImage(v, 0, 0, 48, 27); const d = sctx.getImageData(0, 0, 48, 27).data;
  const boost = $("scrBoost").value / 100, sm = $("scrSmooth").value / 100, acc = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let y = 0; y < 27; y++) for (let x = 0; x < 48; x++) {
    const i = (y * 48 + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const w = .05 + (mx ? (mx - mn) / mx : 0) * mx / 255 * 3, a = acc[x < 16 ? 0 : x < 32 ? 1 : 2]; // vivid pixels count more than grey ones
    a[0] += r * w; a[1] += g * w; a[2] += b * w; a[3] += w;
  }
  const fix = c => { let [h, s, vv] = rgb2hsv(...c); s = Math.pow(s, 1 - boost * .7); vv = clamp(vv * (1 + boost * .6)); return hsv(h, s, vv); };
  SCR.zones = SCR.zones.map((old, z) => { const a = acc[z]; return mix(a[3] ? fix([a[0] / a[3], a[1] / a[3], a[2] / a[3]]) : [0, 0, 0], old, sm); });
  SCR.avg = mix(mix(SCR.zones[0], SCR.zones[2], .5), SCR.zones[1], .5);
  return SCR.avg;
}
const SEC_COL = { Intro: "#3a4a8c", "Build-up": "#ffb000", "Drop!": "#ff2d75", Peak: "#c040ff", Groove: "#00a8c8", Breakdown: "#2a6ad0", Outro: "#3a4a8c" };
$("useScripted").onclick = () => { style = "scripted"; save("style2", style); renderStyles(); toast("Scripted show 🎬 on"); if (A.src === "music" && audio.paused && queue.length) audio.play(); };
function renderScript(m) {
  const w = $("scriptList"); if (!w) return; const rows = choreoScript(m); w.innerHTML = "";
  $("scriptCard").hidden = !rows.length;
  rows.forEach((r, i) => {
    const d = document.createElement("div"); d.className = "srow"; d.dataset.i = i;
    d.innerHTML = `<span class="st">${fmtT(r.start)}</span><span class="sl" style="background:${SEC_COL[r.label] || "#555"}">${esc(r.label)}</span>
      <span class="sd"><b>Wall:</b> ${esc(r.wall)}<br><b>Strips:</b> ${esc(r.strips)}</span>`;
    d.onclick = () => { audio.currentTime = r.start + .01; if (audio.paused) audio.play(); }; w.appendChild(d);
  });
  SONG.script = rows;
}
function drawSongMap() {
  if (SONG.script) { const tt = audio.currentTime, i = SONG.script.findIndex(r => tt >= r.start && tt < r.end);
    if (i !== SONG.scriptI) { SONG.scriptI = i; document.querySelectorAll("#scriptList .srow").forEach(el => el.classList.toggle("now", +el.dataset.i === i)); } }
  const cv = $("songMap"), m = SONG.map; if (!cv) return; const g = cv.getContext("2d"), W = cv.width, Hh = cv.height; g.clearRect(0, 0, W, Hh);
  if (!m || !queue[cur] || songKey(queue[cur]) !== m.key) return;
  for (const s of m.sections) { const x0 = s.start / m.dur * W, x1 = s.end / m.dur * W; g.fillStyle = SEC_COL[s.label] || "#555"; g.globalAlpha = .35 + .65 * s.e; g.fillRect(x0 + 1, 8, x1 - x0 - 2, Hh - 16);
    g.globalAlpha = 1; g.fillStyle = "#fff"; g.font = "600 20px system-ui"; if (x1 - x0 > 90) g.fillText(s.label, x0 + 8, Hh / 2 + 7); }
  for (const d of m.drops) { g.fillStyle = "#fff"; g.fillRect(d / m.dur * W - 1, 0, 3, Hh); }
  const px = audio.currentTime / m.dur * W; g.fillStyle = "#fff"; g.shadowColor = "#fff"; g.shadowBlur = 12; g.fillRect(px - 2, 0, 4, Hh); g.shadowBlur = 0;
}
function drawScreenZones(w, h) {
  SCR.zones.forEach((c, i) => { vctx.fillStyle = rgb2hex(c); vctx.shadowBlur = 40; vctx.shadowColor = rgb2hex(c); vctx.fillRect(40 + i * (w - 80) / 3 + 10, 40, (w - 80) / 3 - 20, h - 80); });
  vctx.shadowBlur = 0;
}

// ───────────────────────── library & player ─────────────────────────
let tracks = [], albums = [], queue = [], cur = -1, curAlbum = null, shuffle = load("shuffle", false), repeat = load("repeat", "all"), curUrl = null, seeking = false;
const AUDIO_RE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i, IMG_RE = /\.(jpe?g|png|webp)$/i;
const parseTitle = name => { const p = name.replace(/\.[^.]+$/, "").split(" - "); return p[p.length - 1].replace(/^\d{1,3}\s*[-._)]?\s+/, "").trim() || name; };
const parseAlbum = folder => { const p = folder.split(" - "); return p.length > 1 ? { name: p[p.length - 1], artist: p.slice(0, -1).join(" - ") } : { name: folder, artist: "" }; };
async function addEntries(entries) {
  const covers = {}, coverUrls = {}, byAlbum = {};
  for (const e of entries) if (IMG_RE.test(e.name)) { const k = e.path.join("/"); if (!covers[k] || /cover|folder|front/i.test(e.name)) covers[k] = e; }
  for (const [k, e] of Object.entries(covers)) { try { coverUrls[k] = URL.createObjectURL(await e.get()); } catch { } }
  for (const a of albums) byAlbum[a.key] = a;
  for (const e of entries) {
    if (!AUDIO_RE.test(e.name)) continue;
    const key = e.path.join("/") || "Songs", folder = e.path[e.path.length - 1] || "Songs";
    if (!byAlbum[key]) { byAlbum[key] = { key, ...parseAlbum(folder), cover: coverUrls[key] || null, tracks: [] }; albums.push(byAlbum[key]); }
    byAlbum[key].tracks.push({ name: e.name, title: parseTitle(e.name), album: byAlbum[key], get: e.get });
  }
  albums.forEach(a => a.tracks.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })));
  albums.sort((x, y) => x.name.localeCompare(y.name)); tracks = albums.flatMap(a => a.tracks);
  renderLibrary(); toast(`Loaded ${tracks.length} songs in ${albums.length} albums`);
}
async function walkDir(dir, path = [], out = []) {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "directory") await walkDir(h, [...path, name], out);
    else if (AUDIO_RE.test(name) || IMG_RE.test(name)) out.push({ path, name, get: () => h.getFile() });
  }
  return out;
}
async function loadDirHandle(h) {
  albums = []; tracks = []; $("libHint").textContent = "Reading " + h.name + "…";
  const entries = await walkDir(h, [h.name]);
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
  addEntries([...list].map(f => { const parts = (f.webkitRelativePath || f.name).split("/"); parts.pop();
    return { path: parts.length > 1 ? parts.slice(1) : parts.length ? parts : ["Songs"], name: f.name, get: async () => f }; }));
}
$("dirInput").onchange = e => { albums = []; tracks = []; fromFileList(e.target.files); };
$("fileInput").onchange = e => fromFileList(e.target.files);
$("reconnectLib").onclick = async () => { const h = await idbGet("dir"); if (!h) return;
  try { if ((await h.requestPermission({ mode: "read" })) === "granted") { await loadDirHandle(h); $("reconnectLib").hidden = true; } } catch (e) { toast(e.message); } };
let queueAlbum = null; // the album the queue came from, so playback can roll on into the next album
function renderLibrary() {
  $("libCount").textContent = tracks.length ? `${tracks.length} songs · ${albums.length} albums` : "";
  const aw = $("albums"); aw.innerHTML = "";
  if (!tracks.length) { renderTracks(); return; }
  const playingAlbum = queue[cur] && queue[cur].album;
  const mk = (title, sub, cover, on, playing, click) => { const b = document.createElement("button"); b.className = "album" + (on ? " on" : "") + (playing ? " playing" : "");
    const art = document.createElement("div"); art.className = "art"; if (cover) art.style.backgroundImage = cover; else art.textContent = "♪";
    const pl = document.createElement("span"); pl.className = "playIcon"; pl.textContent = playing && !audio.paused ? "♫" : "▶"; art.appendChild(pl);
    const meta = document.createElement("div"); meta.className = "meta"; const bt = document.createElement("b"); bt.textContent = title; const sm = document.createElement("small"); sm.textContent = sub;
    meta.append(bt, sm); b.append(art, meta); b.onclick = click; b.title = "Play " + title; aw.appendChild(b); };
  // tapping an album plays the whole album (no need to pick a song)
  mk("All songs", tracks.length + " songs", "linear-gradient(135deg,#ff4fd8,#5a20ff,#00e5ff)", curAlbum == null, false, () => { curAlbum = null; renderLibrary(); playList(tracks, null); });
  albums.forEach(a => mk(a.name, a.tracks.length + " songs", a.cover ? `url(${a.cover})` : null, curAlbum === a, playingAlbum === a,
    () => { curAlbum = a; renderLibrary(); playList(a.tracks, a); }));
  renderTracks();
}
function renderAlbumHead() {
  const h = $("albumHead"); if (!tracks.length) { h.innerHTML = ""; return; }
  const a = curAlbum, list = visibleTracks();
  h.innerHTML = `<div class="ahCover" style="background-image:${a && a.cover ? `url(${a.cover})` : "linear-gradient(135deg,#ff4fd8,#5a20ff,#00e5ff)"}"></div>
    <div class="grow"><b>${esc(a ? a.name : $("search").value ? "Search results" : "All songs")}</b><small class="muted">${a && a.artist ? esc(a.artist) + " · " : ""}${list.length} songs</small></div>
    <button data-h="play" class="primary">▶ Play</button><button data-h="shuf">🔀 Shuffle</button><button data-h="queue" title="Add to Up next">＋ Queue</button>`;
  h.querySelector("[data-h=play]").onclick = () => playList(list, a, 0, false);
  h.querySelector("[data-h=shuf]").onclick = () => playList(list, a, 0, true);
  h.querySelector("[data-h=queue]").onclick = () => { if (!queue.length) return playList(list, a); queue.push(...list); renderQueue(); toast(`Added ${list.length} songs to Up next`); };
}
function visibleTracks() { const q = $("search").value.trim().toLowerCase(); let list = curAlbum ? curAlbum.tracks : tracks;
  if (q) list = tracks.filter(t => (t.title + " " + t.album.name).toLowerCase().includes(q)); return list; }
function renderTracks() {
  renderAlbumHead();
  const w = $("tracks"), list = visibleTracks(), nowT = queue[cur]; w.innerHTML = "";
  list.forEach((t, i) => {
    const d = document.createElement("div"); d.className = "track" + (t === nowT ? " now" : "");
    const n = document.createElement("span"); n.className = "n"; n.textContent = t === nowT && !audio.paused ? "♪" : i + 1;
    const ti = document.createElement("span"); ti.className = "t"; ti.textContent = t.title;
    const al = document.createElement("span"); al.className = "a"; al.textContent = t.album.name;
    const add = document.createElement("button"); add.className = "mini"; add.textContent = "＋"; add.title = "Play next";
    add.onclick = e => { e.stopPropagation(); if (!queue.length) return playList([t], t.album); queue.splice(cur + 1, 0, t); renderQueue(); toast("“" + t.title + "” plays next"); };
    d.append(n, ti, al, add); d.onclick = () => setQueue(list, i); w.appendChild(d);
  });
  renderQueue();
}
function renderQueue() {
  const w = $("upNext"); if (!w) return; w.innerHTML = "";
  const rest = queue.slice(cur + 1);
  $("upCount").textContent = rest.length ? rest.length + " songs" : "";
  if (!rest.length) { w.innerHTML = `<p class="hint">${$("contAlb").checked && queueAlbum ? "Next album starts after this song." : "Nothing queued."}</p>`; return; }
  rest.slice(0, 15).forEach((t, k) => {
    const d = document.createElement("div"); d.className = "track";
    const n = document.createElement("span"); n.className = "n"; n.textContent = k + 1;
    const ti = document.createElement("span"); ti.className = "t"; ti.textContent = t.title;
    const al = document.createElement("span"); al.className = "a"; al.textContent = t.album.name;
    const x = document.createElement("button"); x.className = "mini"; x.textContent = "✕"; x.title = "Remove";
    x.onclick = e => { e.stopPropagation(); queue.splice(cur + 1 + k, 1); renderQueue(); };
    d.append(n, ti, al, x); d.onclick = () => playIndex(cur + 1 + k); w.appendChild(d);
  });
  if (rest.length > 15) { const p = document.createElement("p"); p.className = "hint"; p.textContent = `+ ${rest.length - 15} more`; w.appendChild(p); }
}
$("search").oninput = renderTracks;
const shuffled = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
function playList(list, album, start = 0, shuf = shuffle) {
  if (!list.length) return; queueAlbum = album || null;
  queue = shuf ? shuffled(list) : list.slice(); if (shuf !== shuffle) { shuffle = shuf; save("shuffle", shuffle); updateModes(); }
  playIndex(shuf ? 0 : start);
}
function setQueue(list, i) { queueAlbum = curAlbum; queue = list.slice(); const start = queue[i]; if (shuffle) { queue = shuffled(queue); queue.splice(queue.indexOf(start), 1); queue.unshift(start); i = 0; } playIndex(i); }
// Map every song ahead of time (full knowledge level), so each one starts instantly with its custom show
let mappingLib = false;
$("mapLib").onclick = async () => {
  if (mappingLib) { mappingLib = false; return; }
  if (!tracks.length) return toast("Choose your music folder first");
  mappingLib = true; $("mapLib").textContent = "■ Stop mapping"; let done = 0, skipped = 0;
  for (const t of tracks) {
    if (!mappingLib) break;
    const k = songKey(t); let stored = null; try { stored = await idbGet("map:" + k); } catch { }
    if (stored && stored.depth >= 4 && stored.v === MAP_VERSION) { skipped++; done++; continue; }
    $("libHint").textContent = `Mapping ${done + 1} of ${tracks.length}: ${t.title}…`;
    try { const m = await analyzeSong(await t.get(), 4); m.key = k; await storeMap(m); } catch (e) { log("map " + t.title + ": " + e.message); }
    done++; await sleep(30); // keep the lights and music smooth while mapping
  }
  $("libHint").textContent = `Library mapped: ${done} songs (${skipped} were already done). Every song now has its own custom show.`;
  mappingLib = false; $("mapLib").textContent = "🧠 Map whole library";
};
$("shuffleAll").onclick = () => { if (!tracks.length) return toast("Choose your music folder first"); curAlbum = null; playList(tracks, null, 0, true); };
let playToken = 0;
const playedFrac = () => audio.duration ? audio.currentTime / audio.duration : 0;
addEventListener("pagehide", () => saveSongMemory(SONG.map, playedFrac()));
async function playIndex(i, skipped = 0) {
  if (SONG.map) saveSongMemory(SONG.map, playedFrac());
  if (!queue.length) queue = visibleTracks().slice(); if (!queue.length) return;
  cur = (i + queue.length) % queue.length; const t = queue[cur], token = ++playToken;
  try {
    const f = await t.get(); if (token !== playToken) return;
    if (curUrl) URL.revokeObjectURL(curUrl); curUrl = URL.createObjectURL(f);
    ensureCtx(); if (A.src !== "music") await setSource("music");
    audio.src = curUrl; await audio.play(); startSync();
    readSongMap(t);
  } catch (e) {
    if (token !== playToken) return;
    toast("Skipped " + t.title + " (" + e.message + ")");
    if (skipped < 5 && queue.length > 1) return playIndex(cur + 1, skipped + 1); return; // don't let one bad file stop the album
  }
  $("mini").classList.add("show"); $("miniTitle").textContent = t.title; $("miniAlbum").textContent = t.album.name + (t.album.artist ? " · " + t.album.artist : "");
  $("miniCover").style.backgroundImage = t.album.cover ? `url(${t.album.cover})` : "linear-gradient(135deg,#ff4fd8,#5a20ff)";
  $("npCover").style.backgroundImage = $("miniCover").style.backgroundImage; $("npTitle").textContent = t.title; $("npAlbum").textContent = $("miniAlbum").textContent;
  renderLibrary();
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.album.artist || "Lumen", album: t.album.name, artwork: t.album.cover ? [{ src: t.album.cover, sizes: "512x512" }] : [] });
}
function readSongMap(t) {
  SONG.map = null; SONG.script = null; SYNC.buf = []; SYNC.lastCheck = 0; $("mapInfo").textContent = "Reading the song…"; if ($("syncStatus")) $("syncStatus").textContent = "listening…";
  getSongMap(t).then(m => {
    if (queue[cur] !== t) return;
    SONG.map = m; SONG.lastT = -9; SONG.bi = mapBeatIndex(m, audio.currentTime); SONG.dropDone = new Set();
    const mem = m.mem || { plays: 0 }, th = m.themes ? ` · ${m.themes} themes` : "", fl = m.fills ? ` · ${m.fills.length / 4} fills` : "";
    $("mapInfo").textContent = `${Math.round(m.bpm)} BPM · ${m.feel} · ${m.sections.length} parts · ${m.drops.length} drop${m.drops.length === 1 ? "" : "s"}${th}${fl}${m.cues ? " · custom show: " + choreoSummary(m.cues) : ""}`;
    renderScript(m);
    $("memInfo").textContent = `Played ${mem.plays}× before · knowledge level ${m.depth}/4: ${MEM_LEVELS.slice(1, m.depth + 1).join(" ")}${m.refinedMs != null ? ` · beats fine-tuned (avg ${m.refinedMs} ms)` : ""}${m.depth < 4 ? " · learns more next time" : ""}`;
    const nx = queue[cur + 1]; if (nx) setTimeout(() => getSongMap(nx).catch(() => { }), 3000); // read the next song early
  }).catch(e => { $("mapInfo").textContent = "Couldn't read this song — reacting live instead"; log("song map: " + e.message); });
}
function next(auto) {
  if (repeat === "one" && auto) { audio.currentTime = 0; audio.play(); return; }
  if (cur + 1 >= queue.length) {
    if ($("contAlb").checked && queueAlbum && albums.length > 1) { // album finished: roll into the next one
      const na = albums[(albums.indexOf(queueAlbum) + 1) % albums.length]; curAlbum = na; toast("Next album: " + na.name); return playList(na.tracks, na, 0, shuffle);
    }
    if (repeat === "off" && auto) { audio.pause(); return; }
  }
  playIndex(cur + 1);
}
function prev() { if (audio.currentTime > 3) audio.currentTime = 0; else playIndex(cur - 1); }
$("contAlb").checked = load("contAlb", true); $("contAlb").onchange = e => { save("contAlb", e.target.checked); renderQueue(); };
$("clearQueue").onclick = () => { queue.splice(cur + 1); queueAlbum = null; renderQueue(); };
function togglePlay() { if (!audio.src) { if (tracks.length) setQueue(visibleTracks(), 0); else toast("Choose your music folder first"); return; } ensureCtx(); audio.paused ? audio.play() : audio.pause(); }
audio.onended = () => { saveSongMemory(SONG.map, 1); next(true); };
audio.onplay = () => { $("playBtn").textContent = $("npPlay").textContent = "⏸"; renderLibrary(); if (A.src === "music") startSync(); };
audio.onpause = () => { $("playBtn").textContent = $("npPlay").textContent = "▶"; renderLibrary(); };
audio.ontimeupdate = () => { if (!seeking) $("seek").value = audio.duration ? audio.currentTime / audio.duration * 1000 : 0; $("tCur").textContent = fmtT(audio.currentTime); $("tDur").textContent = fmtT(audio.duration); };
$("seek").oninput = () => { seeking = true; $("tCur").textContent = fmtT($("seek").value / 1000 * audio.duration); };
$("seek").onchange = () => { audio.currentTime = $("seek").value / 1000 * audio.duration; seeking = false; };
$("playBtn").onclick = togglePlay; $("npPlay").onclick = togglePlay; $("npNext").onclick = () => next(false); $("npPrev").onclick = prev; $("nextBtn").onclick = () => next(false); $("prevBtn").onclick = prev;
$("vol").value = load("vol", 80); $("vol").oninput = e => { save("vol", +e.target.value); if (A.gain) A.gain.gain.value = e.target.value / 100; };
function updateModes() { $("shufBtn").classList.toggle("on", shuffle); $("repBtn").classList.toggle("on", repeat !== "off"); $("repBtn").textContent = repeat === "one" ? "🔂" : "🔁"; }
$("shufBtn").onclick = () => { shuffle = !shuffle; save("shuffle", shuffle); updateModes(); if (shuffle && queue.length) { const t = queue[cur]; queue = shuffled(queue); queue.splice(queue.indexOf(t), 1); queue.unshift(t); cur = 0; } };
$("repBtn").onclick = () => { repeat = repeat === "all" ? "one" : repeat === "one" ? "off" : "all"; save("repeat", repeat); updateModes(); toast("Repeat: " + repeat); };
if ("mediaSession" in navigator) { navigator.mediaSession.setActionHandler("play", () => audio.play()); navigator.mediaSession.setActionHandler("pause", () => audio.pause());
  navigator.mediaSession.setActionHandler("nexttrack", () => next(false)); navigator.mediaSession.setActionHandler("previoustrack", prev); }
function idb() { return new Promise((res, rej) => { const r = indexedDB.open("lumen", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbSet(k, v) { const db = await idb(); return new Promise(r => { const tx = db.transaction("kv", "readwrite"); tx.objectStore("kv").put(v, k); tx.oncomplete = r; }); }
async function idbGet(k) { const db = await idb(); return new Promise(r => { const q = db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(null); }); }
async function restoreLibrary() {
  if (!window.showDirectoryPicker) return;
  try { const h = await idbGet("dir"); if (!h) return;
    if ((await h.queryPermission({ mode: "read" })) === "granted") await loadDirHandle(h); else { $("reconnectLib").hidden = false; $("reconnectLib").textContent = "Reload “" + h.name + "”"; } } catch { }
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
  const tl = lights.filter(l => l.connected && l.P.timer); if (!tl.length) return toast("No connected light supports saved schedules");
  const n = new Date();
  for (const l of tl) { await l.send(l.P.clock(n.getHours(), n.getMinutes(), n.getSeconds(), n.getDay()));
    for (const t of timers) { const [h, m] = t.time.split(":").map(Number); await l.send(l.P.timer(h, m, t.type, (t.days & 0x7f) | (t.enabled && t.days ? 0x80 : 0))); } }
  toast("Schedule saved to " + tl.map(l => l.cfg.name).join(", "));
};
$("wakeTime").value = load("wakeTime", "07:00"); $("wakeLen").value = load("wakeLen", "20"); $("wakeOn").checked = load("wakeOn", false);
const wakeInfo = () => $("wakeInfo").textContent = $("wakeOn").checked ? `Sunrise starts ${$("wakeLen").value} min before ${$("wakeTime").value}.` : "";
["wakeTime", "wakeLen", "wakeOn"].forEach(k => $(k).onchange = e => { save(k, e.target.type === "checkbox" ? e.target.checked : e.target.value); wakeInfo(); });
let wakeFired = "";
setInterval(() => {
  if (!$("wakeOn").checked) return;
  const [h, m] = $("wakeTime").value.split(":").map(Number), len = +$("wakeLen").value, n = new Date(), start = new Date(n);
  start.setHours(h, m, 0, 0); start.setMinutes(start.getMinutes() - len);
  if (wakeFired !== n.toDateString() && n >= start && n - start < 60000) { wakeFired = n.toDateString(); $("rampMin").value = len; startScene("sunrise"); toast("☀ Good morning — sunrise started"); }
}, 15000);
// focus timer
$("focusBtn").onclick = () => {
  if (driver && driver.id === "focus") { stopDriver(); return; }
  const fo = { phase: "work", end: Date.now() + $("focusWork").value * 60000, flashUntil: 0 };
  setDriver("focus", () => {
    const now = Date.now();
    if (now >= fo.end) { fo.phase = fo.phase === "work" ? "break" : "work"; fo.end = now + (fo.phase === "work" ? $("focusWork").value : $("focusBreak").value) * 60000; fo.flashUntil = now + 2500; toast(fo.phase === "work" ? "Back to work 💪" : "Break time ☕"); }
    $("focusClock").textContent = (fo.phase === "work" ? "Focus " : "Break ") + fmtT((fo.end - now) / 1000);
    if (now < fo.flashUntil) return Math.floor(now / 250) % 2 ? [255, 255, 255] : [0, 0, 0];
    return fo.phase === "work" ? [215, 232, 255] : scale([0, 220, 90], .35 + .65 * Math.pow(Math.sin(now / 1000 * .8), 2));
  });
  $("focusBtn").textContent = "■ Stop focus";
};

// ───────────────────────── settings ─────────────────────────
$("fadeOn").checked = load("fadeOn", true); $("fadeOn").onchange = e => save("fadeOn", e.target.checked);
$("fadeTime").value = load("fadeTime", .8); $("fadeTimeVal").textContent = (+$("fadeTime").value).toFixed(1) + " s";
$("fadeTime").oninput = e => { $("fadeTimeVal").textContent = (+e.target.value).toFixed(1) + " s"; save("fadeTime", +e.target.value); };
$("rate").value = load("rate", 25); $("rateVal").textContent = $("rate").value;
$("rate").oninput = e => { $("rateVal").textContent = e.target.value; save("rate", +e.target.value); minGap = 1000 / e.target.value; };
$("showAll").checked = load("showAll", false); $("showAll").onchange = e => save("showAll", e.target.checked);
$("autoRe").checked = load("autoRe", true); $("autoRe").onchange = e => save("autoRe", e.target.checked);
$("exportBtn").onclick = () => {
  const data = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("hx818.")) data[k] = localStorage.getItem(k); }
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }));
  a.download = "lumen-backup.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
$("importBtn").onclick = () => $("importInput").click();
$("forgetSongs").onclick = async () => { if (!confirm("Forget everything Lumen learned about your songs? It will start learning again from scratch.")) return;
  const db = await idb(); await new Promise(r => { const tx = db.transaction("kv", "readwrite"), st = tx.objectStore("kv"); st.openCursor().onsuccess = e => { const c = e.target.result; if (!c) return; if (String(c.key).startsWith("mem:")) c.delete(); c.continue(); }; tx.oncomplete = r; });
  SONGMAPS.clear(); toast("Song memory cleared"); };
$("importInput").onchange = async e => { try { const data = JSON.parse(await e.target.files[0].text());
  Object.entries(data).forEach(([k, v]) => { if (k.startsWith("hx818.") && typeof v === "string") localStorage.setItem(k, v); }); toast("Imported — reloading"); setTimeout(() => location.reload(), 800); }
  catch { toast("That file isn't a Lumen backup"); } };

// ───────────────────────── tabs, keys, init ─────────────────────────
const TABS = ["home", "sync", "scenes", "effects", "lights", "timers", "settings"];
function showTab(t) { document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("on", p.id === "page-" + t)); save("tab", t); }
document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => showTab(b.dataset.tab));
document.addEventListener("keydown", e => {
  if (e.target.matches("input[type=text],input[type=search],input[type=number],input[type=time],select") || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.code === "Space") { e.preventDefault(); togglePlay(); } else if (e.key === "ArrowRight") next(false); else if (e.key === "ArrowLeft") prev();
  else if (k === "l") setPower(!anyOn()); else if (k === "s") $("syncToggle").click(); else if (k === "r") surprise(); else if (k === "t") tap();
  else if (/^[1-7]$/.test(e.key)) showTab(TABS[+e.key - 1]);
});
$("pwrBtn").onclick = () => setPower(!anyOn());

[state.h, state.s] = rgb2hsv(...state.manual); $("picker").value = rgb2hex(state.manual); $("sat").value = Math.round(state.s * 100); $("satVal").textContent = $("sat").value + "%";
state.bright = load("bright", 100); $("bright").value = state.bright; $("brightVal").textContent = state.bright + "%";
drawWheel(); renderFavs(); renderStyles(); renderTimers(); updateModes(); wakeInfo(); renderLibrary(); renderGroupMode(); renderSceneCats(); renderSceneGrid(); renderBuilder(); renderAll();
showTab(load("tab", "home"));
requestAnimationFrame(paintLive); requestAnimationFrame(drawViz);
restoreLibrary();
if (load("daylight", false)) setTimeout(startDaylight, 1500);
if (!navigator.bluetooth) {
  const b = $("noBt"); b.style.display = "block";
  b.innerHTML = /iPhone|iPad|iPod/.test(navigator.userAgent) ? "iPhone and iPad browsers can't use Bluetooth. Open this page in the free <b>Bluefy</b> browser." : "This browser can't use Bluetooth. Open this page in <b>Chrome</b> or <b>Edge</b>.";
  $("addLight").disabled = true;
} else autoReconnect();
if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) document.querySelectorAll("[data-src=pc],[data-src=screen]").forEach(b => b.style.display = "none");
if ("serviceWorker" in navigator && window.isSecureContext) {
  // when a new version is published, switch to it right away (once) instead of showing the old one
  const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register("sw.js").then(r => r.update()).catch(() => { });
}
$("appVersion").textContent = "Version " + APP_VERSION;
