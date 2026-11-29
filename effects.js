"use strict";
/* Shared effects: one list made from every light model's built-in effects.
   A light that has the effect built in runs it natively; any other light gets an app-drawn copy,
   so e.g. the HX-818's "7-color race" also plays on a Keepsmile strip. */

const NAMED = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 200, 0], cyan: [0, 255, 255], purple: [170, 0, 255], magenta: [255, 0, 200], white: [255, 255, 255], orange: [255, 90, 0], pink: [255, 60, 150] };
const RAINBOW7 = [[255, 0, 0], [255, 120, 0], [255, 230, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [170, 0, 255]];

function fxColors(n) {
  if (/7-color|7 colors|seven|rainbow|party|auto|magic|energy/.test(n)) return RAINBOW7;
  if (/\brgb\b/.test(n)) return [NAMED.red, NAMED.green, NAMED.blue];
  if (/\bycp\b/.test(n)) return [NAMED.yellow, NAMED.cyan, NAMED.purple];
  const found = [], re = /red|green|blue|yellow|cyan|purple|magenta|white|orange|pink/g; let m;
  while ((m = re.exec(n))) found.push(NAMED[m[0]]);
  return found.length ? found : RAINBOW7;
}
// Build an app-drawn version of an effect from its name. Returns fn(t, speed0to100) -> rgb.
function fxEmu(name) {
  const n = name.toLowerCase(), cols = fxColors(n), N = cols.length, rate = s => .25 + s / 100 * 2.75;
  const at = i => cols[((i % N) + N) % N];
  if (/→/.test(n)) { const tgt = cols[cols.length - 1], others = RAINBOW7.filter(c => c.join() !== tgt.join());
    return (t, s) => { const x = t * rate(s) * .5, i = Math.floor(x); return mix(others[i % others.length], tgt, x - i); }; }
  if (/static|soft/.test(n)) return () => at(0);
  if (/strobe|flash|blink/.test(n)) return (t, s) => { const x = t * rate(s) * 3, i = Math.floor(x); return x - i < .3 ? at(i) : [0, 0, 0]; };
  if (/jump/.test(n)) return (t, s) => at(Math.floor(t * rate(s) * 1.2));
  if (/pulse|breath/.test(n)) return (t, s) => { const x = t * rate(s) * .5, i = Math.floor(x); return scale(at(i), .04 + .96 * Math.pow(Math.sin((x - i) * Math.PI), 2)); };
  if (/sparkle|twinkle/.test(n)) return (t, s) => { const slot = Math.floor(t * 14 * rate(s)); return hash(slot) < .18 ? [255, 255, 255] : scale(at(Math.floor(t * rate(s) * .3)), .35); };
  if (/curtain|close|open|meet/.test(n)) { const opening = /open/.test(n) && !/close/.test(n);
    return (t, s) => { const x = t * rate(s) * .7, i = Math.floor(x), f = x - i; return scale(at(i), opening ? f : 1 - f); }; }
  if (/marquee|running|chase|race|tail|comet|forward|backward/.test(n)) {
    const back = /back/.test(n);
    return (t, s) => { const x = t * rate(s) * 4, i = Math.floor(x), f = x - i; const k = back ? f : 1 - f; return scale(at(Math.floor(i / 4)), .08 + .92 * k * k); }; }
  if (/wave|water|flow|left|right/.test(n)) return (t, s) => { const x = t * rate(s) * .6, i = Math.floor(x), f = x - i; return scale(mix(at(i), at(i + 1), f), .3 + .7 * (.5 + .5 * Math.sin(t * rate(s) * 4))); };
  if (/flush/.test(n)) return (t, s) => { const x = t * rate(s) * 1.5, i = Math.floor(x), f = x - i; return scale(at(i), Math.sin(f * Math.PI)); };
  // gradual / fade / trans / magic / auto / energy / cycle: smooth color cycle
  return (t, s) => { const x = t * rate(s) * .5, i = Math.floor(x), f = x - i; return mix(at(i), at(i + 1), .5 - .5 * Math.cos(f * Math.PI)); };
}

// one entry per distinct effect name, with the native id for each model that has it
function buildSharedFx() {
  const map = new Map();
  for (const [proto, P] of Object.entries(PROTOCOLS)) for (const [id, name] of P.fx) {
    const key = name.toLowerCase().replace(/\s+/g, " ").trim();
    if (!map.has(key)) map.set(key, { key, name, native: {}, emu: fxEmu(name) });
    const e = map.get(key); if (e.native[proto] == null) e.native[proto] = id;
  }
  return [...map.values()];
}
