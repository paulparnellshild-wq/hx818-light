"use strict";
/* Scene library: animations drawn by the app, so they work on every light (and in sync across lights).
   Each scene: {id, n (name), d (description), cat, bg (CSS for its tile), fn(t, dt, X)}.
   X gives scenes access to: sp() speed, manual() current home color, rampMin(), off(). */

// ── building blocks ──
const H = h => hex2rgb(h);
const cyc = (cols, x) => { const n = cols.length, i = Math.floor(x) % n, f = x - Math.floor(x); return mix(cols[(i + n) % n], cols[(i + 1) % n], .5 - .5 * Math.cos(f * Math.PI)); };
const grad = (cols, secs) => (t, dt, X) => cyc(cols, t * X.sp() / secs);
const jump = (cols, hz) => (t, dt, X) => cols[Math.floor(t * hz * X.sp()) % cols.length];
const breath = (col, period, min = .05) => (t, dt, X) => scale(col, min + (1 - min) * Math.pow(Math.sin(t * Math.PI / period * X.sp()), 2));
const breathCyc = (cols, period, min = .04) => (t, dt, X) => { const x = t / period * X.sp(); return scale(cols[Math.floor(x) % cols.length], min + (1 - min) * Math.pow(Math.sin(x * Math.PI), 2)); };
const strobe = (cols, hz, duty = .3, dark = [0, 0, 0]) => (t, dt, X) => { const x = t * hz * X.sp(); return (x % 1) < duty ? cols[Math.floor(x) % cols.length] : dark; };
const flicker = (a, b, speed, seed = 1) => (t, dt, X) => { const k = noise(t * speed * X.sp(), seed); return scale(mix(a, b, k), .55 + .45 * noise(t * speed * 2.7 * X.sp(), seed + 3)); };
const sparkle = (base, spark, rate) => (t, dt, X) => { const slot = Math.floor(t * 12 * X.sp()), on = hash(slot) < rate / 12; return on ? spark : base; };
const gradG = (cols, secs, glow = .5) => (t, dt, X) => scale(cyc(cols, t * X.sp() / secs), 1 - glow + glow * noise(t * .8 * X.sp(), 5));
const MOOD_HOOK = {}; // scratch space for stateful scenes

function sunriseColor(k) {
  const stops = [[0, [0, 0, 0]], [.15, [60, 0, 0]], [.4, [255, 40, 0]], [.7, [255, 140, 30]], [1, [255, 235, 200]]];
  for (let i = 1; i < stops.length; i++) if (k <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i]; return mix(ca, cb, (k - a) / (b - a)); }
  return stops[stops.length - 1][1];
}

const SCENE_CATS = ["All", "Favorites", "Classic", "Gradients", "Pulse", "Party", "Holiday", "Nature", "Gaming", "My scenes"];

const BUILTIN_SCENES = [
  // ── Classic (16) ──
  { id: "rainbow", cat: "Classic", n: "Rainbow", d: "Smooth color cycle", bg: "linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f)", fn: (t, dt, X) => hsv(t * 25 * X.sp(), 1, 1) },
  { id: "neon", cat: "Classic", n: "Neon flow", d: "Pink · cyan · purple", bg: "linear-gradient(120deg,#ff2fd2,#5a20ff,#00e5ff)", fn: grad([[255, 30, 200], [90, 30, 255], [0, 220, 255], [255, 0, 120]], 4) },
  { id: "breathe", cat: "Classic", n: "Breathing", d: "Your color, slowly", bg: "radial-gradient(circle,#ff4fd8,#300)", fn: (t, dt, X) => scale(X.manual(), .06 + .94 * Math.pow(Math.sin(t * 1.2 * X.sp()), 2)) },
  { id: "candle", cat: "Classic", n: "Candle", d: "Warm flicker", bg: "radial-gradient(circle at 50% 80%,#ffb347,#802000)",
    fn: (t, dt, X) => { const f = .55 + .45 * noise(t * 6 * X.sp(), 1) * (.7 + .3 * noise(t * 17 * X.sp(), 3)); return [255 * f, 95 * f * f, 12 * f]; } },
  { id: "fire", cat: "Classic", n: "Fireplace", d: "Dancing flames", bg: "linear-gradient(0deg,#ff2a00,#ff9500)",
    fn: (t, dt, X) => scale(mix([255, 25, 0], [255, 150, 10], noise(t * 3 * X.sp(), 2) * .8), .45 + .55 * noise(t * 11 * X.sp(), 5)) },
  { id: "aurora", cat: "Classic", n: "Aurora", d: "Northern lights", bg: "linear-gradient(120deg,#00ff9c,#00a3ff,#8a2be2)",
    fn: (t, dt, X) => scale(mix(mix([0, 255, 140], [0, 140, 255], noise(t * .4 * X.sp(), 7)), [140, 40, 255], noise(t * .7 * X.sp(), 9) * .7), .5 + .5 * noise(t * .9, 4)) },
  { id: "ocean", cat: "Classic", n: "Ocean", d: "Rolling waves", bg: "linear-gradient(180deg,#00c6ff,#002a80)",
    fn: (t, dt, X) => mix([0, 40, 180], [0, 200, 230], .5 + .5 * Math.sin(t * .9 * X.sp()) * noise(t * .5, 3)) },
  { id: "sunset", cat: "Classic", n: "Sunset", d: "Orange → pink → purple", bg: "linear-gradient(180deg,#ff8a00,#ff2d75,#5b1a9e)", fn: grad([[255, 110, 0], [255, 40, 110], [120, 30, 200], [255, 60, 40]], 12) },
  { id: "forest", cat: "Classic", n: "Forest", d: "Greens & gold", bg: "linear-gradient(120deg,#0b6e2c,#9acd32)",
    fn: (t, dt, X) => scale(mix([10, 160, 30], [180, 200, 20], noise(t * .5 * X.sp(), 11)), .6 + .4 * noise(t * 1.3, 2)) },
  { id: "party", cat: "Party", n: "Party", d: "Random bright colors", bg: "conic-gradient(#f0f,#0ff,#ff0,#f00,#f0f)", fn: (t, dt, X) => hsv((Math.floor(t * 2.2 * X.sp()) * 137.5) % 360, 1, 1) },
  { id: "police", cat: "Party", n: "Police", d: "Red & blue flashes", bg: "linear-gradient(90deg,#f00 50%,#00f 50%)",
    fn: (t, dt, X) => { const x = (t * 2.2 * X.sp()) % 2, ph = x % 1, on = ph < .12 || (ph > .2 && ph < .32); return on ? (x < 1 ? [255, 0, 0] : [0, 0, 255]) : [0, 0, 0]; } },
  { id: "storm", cat: "Nature", n: "Thunderstorm", d: "Lightning strikes", bg: "linear-gradient(180deg,#1a2240,#000)",
    fn: (t, dt, X) => { const c = MOOD_HOOK; if (!c.st || c.st.at > t || Math.random() < dt * .35 * X.sp()) c.st = { at: t, n: 1 + Math.floor(Math.random() * 3) };
      const e = t - c.st.at; return e < .45 && Math.sin(e * c.st.n * 22) > .2 ? [230, 235, 255] : [6, 10, 40]; } },
  { id: "heart", cat: "Classic", n: "Heartbeat", d: "Red double pulse", bg: "radial-gradient(circle,#ff1744,#300)",
    fn: (t, dt, X) => { const x = (t * 1.1 * X.sp()) % 1, k = Math.exp(-Math.pow((x - .1) / .04, 2)) + .7 * Math.exp(-Math.pow((x - .28) / .05, 2)); return [255 * (.05 + .95 * clamp(k)), 0, 20 * k]; } },
  { id: "matrix", cat: "Gaming", n: "Hacker", d: "Green flicker", bg: "linear-gradient(180deg,#00ff41,#003b00)", fn: (t, dt, X) => { const k = .3 + .7 * noise(t * 8 * X.sp(), 6); return [0, 255 * k, 40 * k]; } },
  { id: "sunrise", cat: "Nature", n: "Sunrise", d: "Slow wake-up glow", bg: "linear-gradient(0deg,#300,#ff6a00,#fff3c4)", ramp: true, fn: (t, dt, X) => sunriseColor(clamp(t / (X.rampMin() * 60))) },
  { id: "sunsetfade", cat: "Nature", n: "Bedtime", d: "Warm, then off", bg: "linear-gradient(180deg,#ffb36b,#200)", ramp: true,
    fn: (t, dt, X) => { const k = clamp(t / (X.rampMin() * 60)); if (k >= 1) { X.off(); return null; } return scale([255, 120 * (1 - k), 30 * (1 - k)], 1 - k); } },

  // ── NEW: Gradients (15) ──
  { id: "cotton", cat: "Gradients", n: "Cotton Candy", d: "Pink · baby blue · lilac", bg: "linear-gradient(120deg,#ff9ad5,#9ad9ff,#c7a2ff)", fn: grad([H("#ff5fc8"), H("#6fcbff"), H("#b07dff")], 5) },
  { id: "tropical", cat: "Gradients", n: "Tropical", d: "Mango · flamingo · lagoon", bg: "linear-gradient(120deg,#ff8c00,#ff2e88,#00c2b8)", fn: grad([H("#ff8c00"), H("#ff2e88"), H("#00c2b8")], 4) },
  { id: "lava", cat: "Gradients", n: "Lava Lamp", d: "Slow molten blobs", bg: "linear-gradient(160deg,#ff1f00,#ff7a00,#c2007a)", fn: gradG([H("#ff1f00"), H("#ff7a00"), H("#c2007a")], 9, .35) },
  { id: "vapor", cat: "Gradients", n: "Vaporwave", d: "Retro pink & teal", bg: "linear-gradient(120deg,#ff6ad5,#8795ff,#26ffe6)", fn: grad([H("#ff40c8"), H("#7a5cff"), H("#00ffe0")], 5) },
  { id: "mint", cat: "Gradients", n: "Mint Chip", d: "Fresh minty greens", bg: "linear-gradient(120deg,#9effd1,#00d68f,#e6fff5)", fn: grad([H("#40ffb0"), H("#00c070"), H("#b0ffe0")], 6) },
  { id: "galaxy", cat: "Gradients", n: "Galaxy", d: "Deep space purples", bg: "linear-gradient(120deg,#1a0066,#7a00ff,#ff00c8)", fn: gradG([H("#2a00b0"), H("#7a00ff"), H("#ff00c8"), H("#0030ff")], 7, .3) },
  { id: "deepsea", cat: "Gradients", n: "Deep Sea", d: "Navy · teal · blue", bg: "linear-gradient(180deg,#00e0ff,#0050a0,#000e40)", fn: grad([H("#0010a0"), H("#00a0c0"), H("#0040ff")], 8) },
  { id: "sakura", cat: "Gradients", n: "Cherry Blossom", d: "Soft pinks", bg: "linear-gradient(120deg,#ffb7d5,#ff6fa8,#fff0f6)", fn: grad([H("#ff6fa8"), H("#ffb7d5"), H("#ff3d88")], 6) },
  { id: "autumn", cat: "Gradients", n: "Autumn", d: "Orange · red · gold", bg: "linear-gradient(120deg,#ff6a00,#c1121f,#ffb703)", fn: grad([H("#ff6a00"), H("#d00000"), H("#ffb703")], 6) },
  { id: "glacier", cat: "Gradients", n: "Glacier", d: "Icy blue & white", bg: "linear-gradient(120deg,#bde8ff,#2bb3ff,#ffffff)", fn: grad([H("#9ad8ff"), H("#2090ff"), H("#e0f6ff")], 7) },
  { id: "toxic", cat: "Gradients", n: "Toxic", d: "Radioactive lime", bg: "linear-gradient(120deg,#b6ff00,#00ff40,#ffee00)", fn: grad([H("#a0ff00"), H("#00ff40"), H("#ffe600")], 3) },
  { id: "royal", cat: "Gradients", n: "Royal", d: "Purple & gold", bg: "linear-gradient(120deg,#5b00b0,#ffc400)", fn: grad([H("#6000d0"), H("#ffb000"), H("#a000ff")], 6) },
  { id: "peach", cat: "Gradients", n: "Peach Sorbet", d: "Peach · coral · rose", bg: "linear-gradient(120deg,#ffb38a,#ff6f61,#ff8fab)", fn: grad([H("#ff9a60"), H("#ff5a4a"), H("#ff6f9a")], 6) },
  { id: "synth", cat: "Gradients", n: "Synthwave", d: "Magenta sunset grid", bg: "linear-gradient(180deg,#ff8800,#ff00aa,#5b00ff)", fn: grad([H("#ff00aa"), H("#ff7a00"), H("#6a00ff")], 4) },
  { id: "jungle", cat: "Gradients", n: "Jungle", d: "Lush deep greens", bg: "linear-gradient(120deg,#004d1a,#00b33c,#c6ff00)", fn: gradG([H("#00802b"), H("#00e050"), H("#a8e000")], 7, .4) },

  // ── NEW: Pulse (8) ──
  { id: "haze", cat: "Pulse", n: "Purple Haze", d: "Slow purple breath", bg: "radial-gradient(circle,#b000ff,#1a0030)", fn: breath(H("#a000ff"), 4) },
  { id: "oceanbreath", cat: "Pulse", n: "Ocean Breath", d: "Calming blue breath", bg: "radial-gradient(circle,#0090ff,#001030)", fn: breath(H("#0070ff"), 5) },
  { id: "ember", cat: "Pulse", n: "Ember", d: "Glowing coal", bg: "radial-gradient(circle,#ff5a00,#300)", fn: breath(H("#ff4000"), 3.5, .15) },
  { id: "rose", cat: "Pulse", n: "Rose", d: "Pink breath", bg: "radial-gradient(circle,#ff2d7a,#300015)", fn: breath(H("#ff2d7a"), 4) },
  { id: "emerald", cat: "Pulse", n: "Emerald", d: "Green breath", bg: "radial-gradient(circle,#00ff7a,#002010)", fn: breath(H("#00e060"), 4) },
  { id: "twotone", cat: "Pulse", n: "Two-Tone Pulse", d: "Pink then cyan", bg: "linear-gradient(90deg,#ff2fd2,#00e5ff)", fn: breathCyc([H("#ff2fd2"), H("#00e5ff")], 2.2) },
  { id: "rainbowbreath", cat: "Pulse", n: "Rainbow Breath", d: "New color each breath", bg: "radial-gradient(circle,#ff0,#f0f,#0ff)", fn: breathCyc([0, 1, 2, 3, 4, 5].map(i => hsv(i * 60, 1, 1)), 3) },
  { id: "lavender", cat: "Pulse", n: "Calm Lavender", d: "Very slow, for sleep", bg: "radial-gradient(circle,#c6a0ff,#140a28)", fn: breath(H("#9a70ff"), 9, .08) },

  // ── NEW: Party (7) ──
  { id: "rave", cat: "Party", n: "Rave Strobe", d: "Fast rainbow strobe", bg: "repeating-linear-gradient(90deg,#f00 0 12%,#0f0 12% 24%,#00f 24% 36%,#ff0 36% 48%)", fn: strobe([0, 1, 2, 3, 4, 5, 6].map(i => hsv(i * 51, 1, 1)), 8, .35) },
  { id: "redalert", cat: "Party", n: "Red Alert", d: "Slow red warning flash", bg: "radial-gradient(circle,#f00,#200)", fn: strobe([[255, 0, 0]], 1.2, .45, [25, 0, 0]) },
  { id: "disco", cat: "Party", n: "Disco", d: "Color jump 4× a second", bg: "conic-gradient(#ff0,#f0f,#0ff,#ff0)", fn: jump([H("#ff0080"), H("#00ffea"), H("#ffe600"), H("#8a00ff"), H("#00ff40"), H("#ff5000")], 4) },
  { id: "flash", cat: "Party", n: "Lightning White", d: "Random white bursts", bg: "linear-gradient(180deg,#fff,#334)", fn: sparkle([0, 0, 15], [255, 255, 255], 2.2) },
  { id: "uv", cat: "Party", n: "Blacklight", d: "UV purple strobe", bg: "radial-gradient(circle,#7a00ff,#0a001a)", fn: strobe([[110, 0, 255]], 6, .5, [20, 0, 50]) },
  { id: "paparazzi", cat: "Party", n: "Paparazzi", d: "Camera flashes", bg: "radial-gradient(circle,#fff 10%,#111 40%)", fn: sparkle([8, 8, 12], [255, 250, 240], 5) },
  { id: "club", cat: "Party", n: "Club Pulse", d: "128 bpm magenta/cyan", bg: "linear-gradient(90deg,#ff00c8,#00e5ff)",
    fn: (t, dt, X) => { const beat = t * 128 / 60 * X.sp(), i = Math.floor(beat), f = beat - i; return scale(i % 2 ? H("#00e5ff") : H("#ff00c8"), .15 + .85 * Math.exp(-f * 5)); } },

  // ── NEW: Holiday (8) ──
  { id: "xmas", cat: "Holiday", n: "Christmas", d: "Red & green twinkle", bg: "linear-gradient(90deg,#d00 50%,#0a0 50%)", fn: grad([[255, 0, 0], [0, 200, 0]], 1.5) },
  { id: "halloween", cat: "Holiday", n: "Halloween", d: "Spooky orange & purple", bg: "linear-gradient(120deg,#ff6a00,#6a00b0)", fn: flicker(H("#ff5a00"), H("#7a00d0"), .8, 13) },
  { id: "valentine", cat: "Holiday", n: "Valentine", d: "Pink & red love", bg: "linear-gradient(120deg,#ff4d8d,#d00030)", fn: breathCyc([H("#ff2a6d"), H("#d00020")], 2.5, .2) },
  { id: "stpat", cat: "Holiday", n: "St. Patrick's", d: "Lucky greens", bg: "linear-gradient(120deg,#00a040,#7dff00)", fn: grad([H("#00b050"), H("#60ff00"), H("#00ff90")], 3) },
  { id: "july4", cat: "Holiday", n: "4th of July", d: "Red · white · blue", bg: "linear-gradient(90deg,#d00,#fff,#0033cc)", fn: jump([[255, 0, 0], [255, 255, 255], [0, 30, 255]], 1.5) },
  { id: "easter", cat: "Holiday", n: "Easter", d: "Pastel egg colors", bg: "linear-gradient(120deg,#ffd1dc,#c1f0c1,#c6d8ff,#fff5b8)", fn: grad([H("#ff8fb0"), H("#80f080"), H("#80a8ff"), H("#ffe070")], 4) },
  { id: "hanukkah", cat: "Holiday", n: "Hanukkah", d: "Blue & white glow", bg: "linear-gradient(120deg,#0038b8,#fff)", fn: grad([H("#0040ff"), H("#c8d8ff")], 3) },
  { id: "newyear", cat: "Holiday", n: "New Year Sparkle", d: "Gold with fireworks", bg: "radial-gradient(circle,#fff 5%,#ffb000 30%,#301800)",
    fn: (t, dt, X) => { const slot = Math.floor(t * 10 * X.sp()); return hash(slot) < .12 ? hsv(hash(slot + 9) * 360, .4, 1) : scale(H("#ffa000"), .5 + .3 * noise(t * 2, 3)); } },

  // ── NEW: Nature (6) ──
  { id: "beach", cat: "Nature", n: "Beach Sunrise", d: "Peach sky over the sea", bg: "linear-gradient(180deg,#ffb36b,#ff7aa2,#00b4d8)", fn: grad([H("#ff9a50"), H("#ff6090"), H("#00a8d0")], 10) },
  { id: "rainforest", cat: "Nature", n: "Rainforest", d: "Misty greens", bg: "linear-gradient(180deg,#a8e063,#0b6623)", fn: flicker(H("#008a30"), H("#70d040"), .4, 21) },
  { id: "desert", cat: "Nature", n: "Desert Heat", d: "Shimmering sand", bg: "linear-gradient(180deg,#ffcc66,#ff7b00)", fn: flicker(H("#ff8a00"), H("#ffc840"), 2, 31) },
  { id: "moon", cat: "Nature", n: "Moonlight", d: "Cool dim silver-blue", bg: "radial-gradient(circle,#c8d8ff,#0a1030)", fn: (t, dt, X) => scale(H("#7890ff"), .25 + .1 * noise(t * .3 * X.sp(), 8)) },
  { id: "campfire", cat: "Nature", n: "Campfire", d: "Crackling fire", bg: "radial-gradient(circle at 50% 90%,#ffd000,#ff3000,#200)",
    fn: (t, dt, X) => { const pop = hash(Math.floor(t * 9 * X.sp())) > .93 ? 1.3 : 1; return scale(mix([255, 40, 0], [255, 170, 20], noise(t * 4 * X.sp(), 41)), clamp((.4 + .6 * noise(t * 13 * X.sp(), 43)) * pop)); } },
  { id: "waterfall", cat: "Nature", n: "Waterfall", d: "Rushing cyan & white", bg: "linear-gradient(180deg,#e0ffff,#00c8ff,#0060a0)", fn: flicker(H("#0090ff"), H("#a0f8ff"), 3, 51) },

  // ── NEW: Gaming (6) ──
  { id: "arcade", cat: "Gaming", n: "Arcade", d: "8-bit color blips", bg: "repeating-linear-gradient(45deg,#ff004d 0 10%,#00e436 10% 20%,#29adff 20% 30%,#ffec27 30% 40%)", fn: jump([H("#ff004d"), H("#00e436"), H("#29adff"), H("#ffec27"), H("#ff77a8")], 2.5) },
  { id: "cyber", cat: "Gaming", n: "Cyberpunk", d: "Neon yellow & magenta", bg: "linear-gradient(120deg,#fcee09,#ff003c,#00f0ff)",
    fn: (t, dt, X) => hash(Math.floor(t * 6 * X.sp())) > .9 ? H("#00f0ff") : cyc([H("#ff003c"), H("#fcee09")], t * X.sp() / 3) },
  { id: "boss", cat: "Gaming", n: "Boss Fight", d: "Intense red pulses", bg: "radial-gradient(circle,#ff0000,#000)", fn: (t, dt, X) => scale([255, 0, 10], Math.pow(Math.abs(Math.sin(t * 4 * X.sp())), 3)) },
  { id: "lowhp", cat: "Gaming", n: "Low Health", d: "Red heartbeat, fading", bg: "radial-gradient(circle,#ff2020,#200)",
    fn: (t, dt, X) => { const x = (t * .8 * X.sp()) % 1, k = Math.exp(-Math.pow((x - .1) / .05, 2)) + .6 * Math.exp(-Math.pow((x - .3) / .06, 2)); return [40 + 215 * clamp(k), 0, 0]; } },
  { id: "levelup", cat: "Gaming", n: "Level Up", d: "Gold bursts", bg: "radial-gradient(circle,#fff6a0,#ffb000,#402000)",
    fn: (t, dt, X) => { const x = (t * .5 * X.sp()) % 1; return x < .3 && Math.floor(x * 20) % 2 === 0 ? [255, 255, 200] : scale(H("#ffb000"), 1 - x * .7); } },
  { id: "portal", cat: "Gaming", n: "Portal", d: "Blue ↔ orange swap", bg: "linear-gradient(90deg,#0088ff,#ff8800)", fn: grad([H("#0080ff"), H("#ff7a00")], 2) },
];
