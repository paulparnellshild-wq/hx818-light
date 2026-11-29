"use strict";
/* Bluetooth "languages" spoken by cheap LED controllers.
   Every function returns one frame (array of bytes), a list of frames, or null (not supported).
   L is the Light object, so frames can include that light's brightness. */

const SERVICES = [0xfff0, 0xffe0, 0xffd5, 0xffd0, 0xffb0, 0xff00, 0xafd0, 0xae00];
const PREFERRED_CHARS = ["0000fff3", "0000afd1", "0000ffe1", "0000ffd9", "0000ffb2", "0000ff01", "0000ae01"];
const NAME_PREFIXES = ["MELK", "ELK", "BLEDOM", "LEDBLE", "HX", "Triones", "QHM", "KS", "Keepsmile", "LED"];

const pct255 = v => Math.round(Math.max(0, Math.min(100, v)) * 2.54);
const to100 = v => Math.round(v * 100 / 255);
const ff5 = [0xff, 0xff, 0xff, 0xff, 0xff];

// Effect catalogs (id, name)
// All 213 Magic Lantern (MELK / HX-818) modes, grouped like the official app: [id, name, category]
const FX_MELK = (() => {
  const L = [], add = (id, name, cat) => L.push([id, name, cat]);
  const pair = (id, name, cat, back = " back") => { add(id, name, cat); add(id + 1, name + back, cat); };
  // Basic (47)
  add(0x00, "Auto play", "Basic"); add(0x01, "Magic forward", "Basic"); add(0x02, "Magic back", "Basic"); add(0xd4, "7-color energy", "Basic");
  [["7-color", 0xc1], ["RGB", 0xc2], ["YCP", 0xc3]].forEach(([n, id]) => add(id, n + " jump", "Basic"));
  [["7-color", 0xc4], ["RGB", 0xc5], ["YCP", 0xc6]].forEach(([n, id]) => add(id, n + " strobe", "Basic"));
  add(0xc7, "7-color gradual", "Basic");
  [["Red ↔ yellow", 0xc8], ["Red ↔ purple", 0xc9], ["Green ↔ cyan", 0xca], ["Green ↔ yellow", 0xcb], ["Blue ↔ purple", 0xcc]].forEach(([n, id]) => add(id, n + " fade", "Basic"));
  ["Red", "Green", "Blue", "Yellow", "Cyan", "Purple", "White"].forEach((n, i) => add(0xcd + i, n + " marquee", "Basic"));
  [["7-color", 0x4d], ["RGB", 0x4f], ["YCP", 0x51]].forEach(([n, id]) => pair(id, n + " race", "Basic"));
  [["7-color", 0x53], ["RGB", 0x55], ["YCP", 0x57]].forEach(([n, id]) => pair(id, n + " wave", "Basic"));
  [["7-color", 0xb5], ["RGB", 0xb7], ["YCP", 0xb9]].forEach(([n, id]) => pair(id, n + " flush", "Basic"));
  [["7-color", 0xbb], ["RGB", 0xbd], ["YCP", 0xbf]].forEach(([n, id]) => { add(id, n + " flush close", "Basic"); add(id + 1, n + " flush open", "Basic"); });
  // Curtain (20)
  [["7-color", 0x39], ["RGB", 0x3b], ["YCP", 0x3d], ["Red", 0x3f], ["Green", 0x41], ["Blue", 0x43], ["Yellow", 0x45], ["Cyan", 0x47], ["Purple", 0x49], ["White", 0x4b]]
    .forEach(([n, id]) => { add(id, n + " curtain close", "Curtain"); add(id + 1, n + " curtain open", "Curtain"); });
  // Transition (20)
  [["7-color trans", 0x03], ["RGB trans", 0x05], ["YCP trans", 0x07], ["6 colors → red", 0x09], ["6 colors → green", 0x0b], ["6 colors → blue", 0x0d],
   ["6 colors → cyan", 0x0f], ["6 colors → yellow", 0x11], ["6 colors → purple", 0x13], ["6 colors → white", 0x15]].forEach(([n, id]) => pair(id, n, "Transition"));
  // Water (18)
  [["7-color", 0x27], ["RGB", 0x29], ["YCP", 0x2b], ["Red/green", 0x2d], ["Green/blue", 0x2f], ["Yellow/blue", 0x31], ["Yellow/cyan", 0x33], ["Cyan/purple", 0x35], ["White", 0x37]]
    .forEach(([n, id]) => pair(id, n + " water", "Water"));
  // Flow (24)
  ["White-red-white", "White-green-white", "White-blue-white", "White-yellow-white", "White-cyan-white", "White-purple-white",
   "Red-white-red", "Green-white-green", "Blue-white-blue", "Yellow-white-yellow", "Cyan-white-cyan", "Purple-white-purple"].forEach((n, i) => pair(0x8f + i * 2, n + " flow", "Flow"));
  // Tail (16)
  ["7-color", "Red", "Green", "Blue", "Yellow", "Cyan", "Purple", "White"].forEach((n, i) => pair(0x17 + i * 2, n + " tail", "Tail"));
  // Running (34) + running back (34)
  [[0x59, "Red running"], [0x5b, "Green running"], [0x5d, "Blue running"], [0x5f, "Yellow running"], [0x61, "Cyan running"], [0x63, "Purple running"], [0x65, "White running"],
   [0x67, "7-color running"], [0x69, "RGB running"], [0x6b, "YCP running"], [0x6d, "Blue-purple-cyan-yellow running"], [0x6f, "Blue-green-cyan-yellow running"],
   [0x71, "Red dot in white"], [0x73, "Green dot in red"], [0x75, "Blue dot in green"], [0x77, "Yellow dot in blue"], [0x79, "Cyan dot in yellow"], [0x7b, "Purple dot in cyan"],
   [0x7d, "White dot in purple"], [0x7f, "White dot in red"], [0x81, "7 colors in red"], [0x83, "7 colors in green"], [0x85, "7 colors in blue"], [0x87, "7 colors in yellow"],
   [0x89, "7 colors in cyan"], [0x8b, "7 colors in purple"], [0x8d, "7 colors in white"], [0xa7, "Green dot in blue"], [0xa9, "Green dot in red (2)"], [0xab, "Red dot in blue"],
   [0xad, "Cyan dot in yellow (2)"], [0xaf, "Yellow dot in purple"], [0xb1, "White dot in yellow"], [0xb3, "Yellow dot in white"]]
    .forEach(([id, n]) => { add(id, n, "Running"); add(id + 1, n + " (reverse)", "Running back"); });
  return L;
})();
const FX_KS03 = [
  [0x80, "7-color jump"], [0x81, "RGB jump"], [0x82, "7-color pulse"], [0x83, "RGB pulse"], [0x84, "Red pulse"], [0x85, "Green pulse"],
  [0x86, "Blue pulse"], [0x87, "Yellow pulse"], [0x88, "Cyan pulse"], [0x89, "Purple pulse"], [0x8a, "White pulse"], [0x8b, "Red/green pulse"],
  [0x8c, "Red/blue pulse"], [0x8d, "Green/blue pulse"], [0x8e, "7-color strobe"], [0x8f, "RGB strobe"], [0x90, "Red strobe"], [0x91, "Green strobe"],
  [0x92, "Blue strobe"], [0x93, "Yellow strobe"], [0x94, "Cyan strobe"], [0x95, "Purple strobe"], [0x96, "White strobe"],
];
const FX_KS14 = [
  [0, "Static soft"], [1, "Breathe"], [2, "Pulse"], [3, "Flash"], [4, "Strobe"], [5, "Jump RGB"], [6, "Jump rainbow"], [10, "Fade RGB"],
  [15, "Fade rainbow"], [23, "Tail chase"], [28, "Comet"], [39, "Flow left"], [45, "Flow right"], [57, "Open / close"], [65, "Meet in middle"],
  [89, "Forward chase"], [90, "Backward chase"], [101, "Forward wave"], [143, "Sparkle"], [150, "Twinkle"], [181, "Rainbow cycle"],
  [190, "Rainbow chase"], [200, "Party mix"],
];
const FX_TRIONES = [
  [0x25, "7-color fade"], [0x26, "Red fade"], [0x27, "Green fade"], [0x28, "Blue fade"], [0x29, "Yellow fade"], [0x2a, "Cyan fade"], [0x2b, "Purple fade"],
  [0x2c, "White fade"], [0x2d, "Red/green fade"], [0x2e, "Red/blue fade"], [0x2f, "Green/blue fade"], [0x30, "7-color strobe"], [0x31, "Red strobe"],
  [0x32, "Green strobe"], [0x33, "Blue strobe"], [0x34, "Yellow strobe"], [0x35, "Cyan strobe"], [0x36, "Purple strobe"], [0x37, "White strobe"], [0x38, "7-color jump"],
];
// ELK-BLEDOM style IDs, also used by MELK-OA2x controllers
const FX_ELK = [
  [0x87, "RGB jump"], [0x88, "7-color jump"], [0x89, "Red fade"], [0x8a, "Green fade"], [0x8b, "Blue fade"], [0x8c, "Yellow fade"],
  [0x8d, "Cyan fade"], [0x8e, "Purple fade"], [0x8f, "White fade"], [0x90, "Red/green fade"], [0x91, "Red/blue fade"], [0x92, "Green/blue fade"],
  [0x93, "RGB fade"], [0x94, "7-color fade"], [0x95, "Red strobe"], [0x96, "Green strobe"], [0x97, "Blue strobe"], [0x98, "Yellow strobe"],
  [0x99, "Cyan strobe"], [0x9a, "Purple strobe"], [0x9b, "White strobe"], [0x9c, "7-color strobe"],
];

const PROTOCOLS = {
  melk: { name: "Magic Lantern (MELK / HX-818)", hwBright: true, fx: FX_MELK, mic: true,
    on: () => [0x7e, 0x04, 0x04, 0x01, 0x00, 0x01, 0xff, 0x00, 0xef],
    off: () => [0x7e, 0x04, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x07, 0x05, 0x03, r, g, b, 0x10, 0xef],
    bright: v => [0x7e, 0x04, 0x01, v, 0xff, 0xff, 0xff, 0x00, 0xef],
    cct: c => [0x7e, 0x06, 0x05, 0x02, 100 - c, c, 0xff, 0x08, 0xef],
    effect: (m, s) => [[0x7e, 0x05, 0x03, m, 0x06, 0xff, 0xff, 0x00, 0xef], [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef]],
    speed: s => [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef],
    micMode: on => [0x7e, 0x04, 0x07, on ? 1 : 0, 0xff, 0xff, 0xff, 0x00, 0xef],
    order: (a, b, c) => [0x7e, 0x06, 0x81, a, b, c, 0xff, 0x00, 0xef],
    clock: (h, m, s, wd) => [0x7e, 0x07, 0x83, h, m, s, wd, 0xff, 0xef],
    timer: (h, m, type, flags) => [0x7e, 0x08, 0x82, h, m, 0x00, type, flags, 0xef],
  },
  // MELK-OA20 / OA21 (… A1, C8, CD, 11): login 7e 07 83 then 7e 04 04 (which switches it off), then power on
  melk2: { name: "Magic Lantern MELK-OA2x", hwBright: true, fx: FX_ELK, mic: true,
    init: () => [[0x7e, 0x07, 0x83], 1000, [0x7e, 0x04, 0x04], 1000, [0x7e, 0x04, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef]],
    on: () => [0x7e, 0x04, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef],
    off: () => [0x7e, 0x04, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x00, 0x05, 0x03, r, g, b, 0x00, 0xef],
    bright: v => [0x7e, 0x04, 0x01, v, 0x01, 0xff, 0xff, 0x00, 0xef],
    effect: (m, s) => [[0x7e, 0x05, 0x03, m, 0x06, 0xff, 0xff, 0x00, 0xef], [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef]],
    speed: s => [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef],
    micMode: on => [0x7e, 0x04, 0x07, on ? 1 : 0, 0xff, 0xff, 0xff, 0x00, 0xef],
    clock: (h, m, s, wd) => [0x7e, 0x07, 0x83, h, m, s, wd || 7, 0xff, 0xef],
    timer: (h, m, type, flags) => [0x7e, 0x08, 0x82, h, m, 0x00, type, flags, 0xef],
  },
  // older / generic MELK firmware (some OA21 units only answer to these power frames)
  melkg: { name: "Magic Lantern MELK (generic)", hwBright: true, fx: FX_ELK,
    init: () => [[0x7e, 0x07, 0x83], 1000, [0x7e, 0x04, 0x04], 1000, [0x7e, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0xef]],
    on: () => [0x7e, 0x00, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0xef],
    off: () => [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x00, 0x05, 0x03, r, g, b, 0x00, 0xef],
    bright: v => [0x7e, 0x04, 0x01, v, 0xff, 0x00, 0xff, 0x00, 0xef],
    effect: (m, s) => [[0x7e, 0x05, 0x03, m, 0x06, 0xff, 0xff, 0x00, 0xef], [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef]],
    speed: s => [0x7e, 0x04, 0x02, s, 0xff, 0xff, 0xff, 0x00, 0xef],
  },
  elk: { name: "ELK-BLEDOM (classic)", hwBright: true, fx: FX_ELK,
    on: () => [0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef],
    off: () => [0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef],
    rgb: (r, g, b) => [0x7e, 0x00, 0x05, 0x03, r, g, b, 0x00, 0xef],
    bright: v => [0x7e, 0x00, 0x01, v, 0x00, 0x00, 0x00, 0x00, 0xef],
    cct: c => [0x7e, 0x00, 0x05, 0x02, 100 - c, c, 0x00, 0x00, 0xef],
    effect: (m, s) => [[0x7e, 0x00, 0x03, m, 0x03, 0x00, 0x00, 0x00, 0xef], [0x7e, 0x00, 0x02, s, 0x00, 0x00, 0x00, 0x00, 0xef]],
    speed: s => [0x7e, 0x00, 0x02, s, 0x00, 0x00, 0x00, 0x00, 0xef],
    order: (a, b, c) => [0x7e, 0x00, 0x08, a, b, c, 0x00, 0x00, 0xef],
    clock: (h, m, s, wd) => [0x7e, 0x00, 0x83, h, m, s, wd, 0x00, 0xef],
    timer: (h, m, type, flags) => [0x7e, 0x00, 0x82, h, m, 0x00, type, flags, 0xef],
  },
  ks03: { name: "Keepsmile KS03~ (new)", hwBright: true, fx: FX_KS03, mic: true, init: () => [0x5f, 0x01, 0x00, 0xf5],
    on: () => [0x5b, 0xf0, 0x00, 0xb5],
    off: () => [0x5b, 0x0f, 0x00, 0xb5],
    // RGB scaled to 0-100, brightness 0-254, as in the KS03~ Home Assistant integration
    rgb: (r, g, b, L) => [0x5a, 0x00, 0x01, to100(r), to100(g), to100(b), 0x00, pct255(L.cfg.bright), 0x00, 0xa5],
    bright: (v, L) => { const c = L.lastRaw || [255, 255, 255]; return [0x5a, 0x00, 0x01, to100(c[0]), to100(c[1]), to100(c[2]), 0x00, pct255(v), 0x00, 0xa5]; },
    effect: (m, s, L) => [0x5c, 0x00, m, s, pct255(L.cfg.bright), 0x00, 0xc5],
    micMode: on => on ? [0x5a, 0x0a, 0xf0, 0x00, 0x04, 0xa5] : null,
  },
  ks03b: { name: "Keepsmile KS03~ (alt. 0-255)", hwBright: true, fx: FX_KS03, mic: true, init: () => [0x5f, 0x01, 0x00, 0xf5],
    on: () => [0x5b, 0xf0, 0x00, 0xb5],
    off: () => [0x5b, 0x0f, 0x00, 0xb5],
    rgb: (r, g, b, L) => [0x5a, 0x00, 0x01, r, g, b, 0x00, Math.round(L.cfg.bright), 0x00, 0xa5],
    bright: (v, L) => { const c = L.lastRaw || [255, 255, 255]; return [0x5a, 0x00, 0x01, c[0], c[1], c[2], 0x00, Math.round(v), 0x00, 0xa5]; },
    effect: (m, s, L) => [0x5c, 0x00, m, s, Math.round(L.cfg.bright), 0x00, 0xc5],
    micMode: on => on ? [0x5a, 0x0a, 0xf0, 0x01, 0x04, 0x01, 0xa5] : null,
  },
  ks14: { name: "Keepsmile KS14~", hwBright: true, fx: FX_KS14,
    on: () => [0xe3, 0x00, 0xf0, ...ff5, 0x3e],
    off: () => [0xe3, 0x00, 0x0f, ...ff5, 0x3e],
    rgb: (r, g, b) => [0xe4, 0x01, r, g, b, 0xff, 0xff, 0xff, 0x4e],
    bright: v => [0xe1, 0x00, Math.max(1, Math.min(100, Math.round(v))), ...ff5, 0x1e],
    // firmware ignores effects at 100% brightness, so cap at 99 first
    effect: (m, s, L) => [[0xe1, 0x00, Math.max(1, Math.min(99, Math.round(L.cfg.bright))), ...ff5, 0x1e], [0xe2, 0x00, 0x02, m, s, 0xff, 0xff, 0xff, 0x2e]],
  },
  triones: { name: "Triones / HappyLighting", hwBright: false, fx: FX_TRIONES,
    on: () => [0xcc, 0x23, 0x33], off: () => [0xcc, 0x24, 0x33],
    rgb: (r, g, b) => [0x56, r, g, b, 0x00, 0xf0, 0xaa],
    cct: c => [0x56, 0x00, 0x00, 0x00, Math.round(255 - c * 2.55), 0x0f, 0xaa],
    effect: (m, s) => [0xbb, m, Math.max(1, Math.round(31 - s * .3)), 0x44],
  },
};
// Guess the language from the advertised name / channel.
function guessProto(name, charUuid) {
  name = name || "";
  if (/^KS14/i.test(name)) return "ks14";
  if (/^KS\d\d~/i.test(name) || (charUuid || "").startsWith("0000afd1")) return "ks03";
  if (/^MELK-?OA2/i.test(name)) return "melk2";
  if (/^MELK/i.test(name) || /^HX/i.test(name)) return "melk";
  if (/^ELK|^BLEDOM/i.test(name)) return "elk";
  if ((charUuid || "").startsWith("0000ffd9")) return "triones";
  return "melk";
}
