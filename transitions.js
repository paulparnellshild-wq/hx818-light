"use strict";
/* "Transitions": 40 smooth, flowing scenes designed for single-color strips (like Keepsmile).
   A plain RGB strip can only show one color at a time, so each scene imitates what ONE LED of an
   addressable light (like the HX-818 wall light) sees as a flowing pattern passes it: colors gliding
   into each other, soft color streams with gentle dips between them, and waves of brightness. */

const ease = f => .5 - .5 * Math.cos(f * Math.PI);           // smooth in/out
const smooth3 = f => f * f * (3 - 2 * f);
const C = h => hex2rgb(h);
const RB = n => Array.from({ length: n }, (_, i) => hsv(i * 360 / n, 1, 1));

// glide through colors continuously (no holds) — silky
const silk = (cols, secs) => (t, dt, X) => { const x = t * X.sp() / secs, i = Math.floor(x); return mix(cols[i % cols.length], cols[(i + 1) % cols.length], ease(x - i)); };
// hold each color, then glide to the next — like color blocks drifting past
const glide = (cols, secs, hold = .45) => (t, dt, X) => { const x = t * X.sp() / secs, i = Math.floor(x), f = x - i;
  return f < hold ? cols[i % cols.length] : mix(cols[i % cols.length], cols[(i + 1) % cols.length], smooth3((f - hold) / (1 - hold))); };
// color stream: each color swells in and out with a soft dip between — one LED watching a moving pattern
const stream = (cols, secs, dip = .25) => (t, dt, X) => { const x = t * X.sp() / secs, i = Math.floor(x), f = x - i;
  const c = mix(cols[i % cols.length], cols[(i + 1) % cols.length], smooth3(clamp((f - .6) / .4)));
  return scale(c, 1 - dip + dip * (.5 + .5 * Math.cos(f * 2 * Math.PI))); };
// comet: bright head, glowing tail fading into the next color
const comet = (cols, secs) => (t, dt, X) => { const x = t * X.sp() / secs, i = Math.floor(x), f = x - i;
  const head = cols[i % cols.length], prev = cols[(i + cols.length - 1) % cols.length];
  // head swells in over the first 30% (no pop), then its tail fades while the previous color melts away
  const lvl = f < .3 ? .15 + .85 * smooth3(f / .3) : .15 + .85 * Math.pow(1 - (f - .3) / .7, 1.6);
  return scale(mix(prev, head, smooth3(clamp(f / .3))), lvl); };
// ping-pong sweep between two hues (goes the short way round the color wheel)
const sweep = (h0, h1, secs, s = 1) => (t, dt, X) => { const k = ease(.5 - .5 * Math.cos(t * X.sp() / secs * Math.PI)); return hsv(h0 + (h1 - h0) * k, s, 1); };
// smooth cycle plus soft breathing
const swell = (cols, secs, depth = .5, breathe = 3) => (t, dt, X) => scale(silk(cols, secs)(t, dt, X), 1 - depth + depth * (.5 + .5 * Math.sin(t * X.sp() * 2 * Math.PI / breathe)));
// smooth cycle with a fine shimmer, like light on water
const shimmer = (cols, secs, amt = .25) => (t, dt, X) => scale(silk(cols, secs)(t, dt, X), 1 - amt + amt * noise(t * 6 * X.sp(), secs));

const TRANSITION_SCENES = [
  ["silk", "Silk Rainbow", "Ultra-smooth slow rainbow", silk(RB(12), 2.5)],
  ["rainbowflow", "Rainbow Flow", "Fast, liquid rainbow", silk(RB(6), .7)],
  ["oceandrift", "Ocean Drift", "Blue ↔ teal ↔ cyan", silk([C("#0040ff"), C("#00b4c8"), C("#00e5ff"), C("#0070d0")], 3)],
  ["lavaflow", "Lava Flow", "Molten reds and orange", shimmer([C("#ff1a00"), C("#ff6a00"), C("#d4002a"), C("#ff3d00")], 3, .3)],
  ["neondrift", "Neon Drift", "Pink → purple → cyan", silk([C("#ff1fd2"), C("#7a1fff"), C("#00e5ff"), C("#7a1fff")], 2.2)],
  ["sunsetglide", "Sunset Glide", "Orange, pink, violet", glide([C("#ff7a00"), C("#ff2d75"), C("#8a2be2"), C("#ff4a3d")], 3)],
  ["auroraflow", "Aurora Flow", "Green, teal, violet waves", swell([C("#00ff8c"), C("#00b4ff"), C("#8a3dff"), C("#00ffb0")], 3.5, .35, 4)],
  ["candyglide", "Candy Glide", "Pink, lemon, sky, lilac", glide([C("#ff5fb0"), C("#ffd23f"), C("#5fd3ff"), C("#c47dff")], 2)],
  ["berry", "Berry Swirl", "Magenta, plum, cherry", silk([C("#ff00a0"), C("#7a00c8"), C("#ff0040"), C("#b000ff")], 2.2)],
  ["citrus", "Citrus Swirl", "Orange, lemon, lime", silk([C("#ff7a00"), C("#ffd000"), C("#9cff00"), C("#ffb000")], 2)],
  ["mermaid", "Mermaid", "Teal, purple, pink", silk([C("#00d0c0"), C("#7a3dff"), C("#ff5fc8"), C("#00a0ff")], 2.8)],
  ["cosmic", "Cosmic", "Deep blue, violet, magenta", shimmer([C("#1030ff"), C("#7a00ff"), C("#ff00c8"), C("#00c8ff")], 3, .2)],
  ["emberglide", "Ember Glide", "Red, orange, amber", glide([C("#ff1000"), C("#ff5a00"), C("#ffa000"), C("#ff3000")], 1.8)],
  ["icefire", "Ice & Fire", "Cyan ↔ orange", silk([C("#00d8ff"), C("#ff6a00")], 2.5)],
  ["unicorn", "Unicorn", "Pastel rainbow", silk(RB(7).map(c => mix(c, [255, 255, 255], .35)), 2.2)],
  ["tropicglide", "Tropic Glide", "Mango, flamingo, lagoon", glide([C("#ff8c00"), C("#ff2e88"), C("#00c2b8"), C("#7dff3a")], 2.2)],
  ["galaxyswirl", "Galaxy Swirl", "Purple space dust", shimmer([C("#3000c0"), C("#a000ff"), C("#ff3dd0"), C("#0050ff")], 2.6, .3)],
  ["peacock", "Peacock", "Teal, blue, green, gold", silk([C("#00a8a0"), C("#0040ff"), C("#00c040"), C("#ffb000")], 2.5)],
  ["flamingo", "Flamingo", "Pink and coral", silk([C("#ff3d8a"), C("#ff7a5a"), C("#ff1f6a")], 2)],
  ["northern", "Northern Glide", "Green to violet", glide([C("#00ff70"), C("#00c8c8"), C("#7a3dff")], 3)],
  ["twilight", "Twilight", "Indigo, purple, rose", silk([C("#2010a0"), C("#7a1fd0"), C("#ff4a8a"), C("#5a10c0")], 3)],
  ["dawn", "Dawn", "Rose, peach, gold", silk([C("#ff4a7a"), C("#ff8a5a"), C("#ffc040")], 3)],
  ["cyberflow", "Cyber Flow", "Magenta, cyan, yellow", silk([C("#ff00c8"), C("#00f0ff"), C("#fcee09")], 1.6)],
  ["rainbowcomet", "Rainbow Comets", "Bright heads, glowing tails", comet(RB(7), .8)],
  ["colorchase", "Color Chase", "Red, green, blue streaming by", stream([[255, 0, 0], [0, 255, 0], [0, 0, 255]], .6, .35)],
  ["neonchase", "Neon Chase", "Neon colors streaming by", stream([C("#ff00c8"), C("#00e5ff"), C("#8a00ff"), C("#ffe600")], .55, .3)],
  ["firechase", "Fire Chase", "Flames racing past", stream([C("#ff1000"), C("#ff7a00"), C("#ffc000")], .45, .4)],
  ["oceanwaves", "Ocean Waves", "Rolling blue swells", swell([C("#0050ff"), C("#00a0ff"), C("#00e0d0")], 4, .55, 2.5)],
  ["rainbowwaves", "Rainbow Waves", "Rainbow with shimmer", shimmer(RB(8), 1.6, .3)],
  ["prism", "Prism", "Crisp color blocks gliding", glide(RB(7), .9, .55)],
  ["kaleido", "Kaleidoscope", "Ever-changing jewel tones", glide([C("#ff0060"), C("#00e0a0"), C("#ffb000"), C("#5a20ff"), C("#00a0ff"), C("#ff40ff")], 1.2, .4)],
  ["heartflow", "Heart Flow", "Red to pink with a heartbeat", (t, dt, X) => { const x = (t * 1.1 * X.sp()) % 1, k = Math.exp(-Math.pow((x - .1) / .06, 2)) + .7 * Math.exp(-Math.pow((x - .3) / .07, 2));
    return scale(silk([C("#ff0030"), C("#ff3d9a")], 3)(t, dt, X), .3 + .7 * clamp(k)); }],
  ["pastel", "Pastel Dream", "Soft, sleepy pastels", silk([C("#ffb3d9"), C("#b3d9ff"), C("#c9ffb3"), C("#e0b3ff")], 4)],
  ["deepbreath", "Deep Ocean Breath", "Slow blue breathing flow", swell([C("#0020c0"), C("#0080ff"), C("#00c0c0")], 6, .7, 5)],
  ["lightspeed", "Lightspeed", "Very fast spinning colors", shimmer(RB(6), .35, .2)],
  ["rainbowbreatheflow", "Rainbow Breathe Flow", "Rainbow that breathes", swell(RB(6), 2, .6, 2.2)],
  ["spectrumsweep", "Spectrum Sweep", "Sweeps red → violet and back", sweep(0, 280, 3)],
  ["warmsweep", "Warm Sweep", "Amber ↔ red", sweep(40, -10, 2.5)],
  ["coolsweep", "Cool Sweep", "Blue ↔ violet", sweep(190, 290, 2.5)],
  ["partyflow", "Party Flow", "Fast bright color glides", glide([C("#ff0040"), C("#00ff80"), C("#0060ff"), C("#ffe000"), C("#c000ff"), C("#00e5ff")], .5, .3)],
].map(([id, n, d, fn]) => ({ id: "t_" + id, cat: "Transitions", n, d, fn, bg: tileBg(fn) }));

// tile background: sample the scene so each tile previews its own colors
function tileBg(fn) {
  const X = { sp: () => 1, manual: () => [255, 0, 200], rampMin: () => 20, off: () => { } };
  const stops = Array.from({ length: 6 }, (_, i) => { const c = fn(i * .9, .03, X); const m = Math.max(...c, 1); return rgb2hex(c.map(v => v / m * 255)); });
  return `linear-gradient(120deg,${stops.join(",")})`;
}

BUILTIN_SCENES.push(...TRANSITION_SCENES);
SCENE_CATS.splice(2, 0, "Transitions");
