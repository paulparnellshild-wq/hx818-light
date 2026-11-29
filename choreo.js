"use strict";
/* Choreographer: turns a song map into a custom light show, one cue per bar.
   Wall light (HX-818 / Magic Lantern) gets MOVING built-in modes:
     travel  – a single light / dots travel along it         (laser & zap parts)
     cross   – lights rush in from both ends and cross, then burst back out, on every beat   (build-ups)
     race    – full-color races that flip direction            (drops, peaks)
     comet   – tails / comets                                   (rolling synth arpeggios)
     wave    – light waves                                      (grooves)
     water   – slow water / waves                               (breakdowns, intro, outro)
   Strips get a matching job: zap (flash on laser hits), punch (hit on beats), rise (build), calm. */

// thresholds tuned on the StreamBeats library (220 songs)
const CHOREO = { laserHi: .72, arpHi: .75 }; // per-song ranks: about the top quarter of bars

const FAM = { // color families: each song part keeps one family; repeated parts reuse it
  cool:    { travel: ["White dot in purple", "Purple dot in cyan", "Blue dot in green", "Cyan dot in yellow", "Blue running", "Purple running", "Cyan running"], cross: ["Blue curtain", "Cyan curtain", "Purple curtain"], tail: ["Blue tail", "Cyan tail", "Purple tail"], water: ["Cyan/purple water", "Green/blue water", "Yellow/blue water"] },
  warm:    { travel: ["Red dot in white", "White dot in red", "Yellow dot in purple", "Red dot in blue", "Red running", "Yellow running"], cross: ["Red curtain", "Yellow curtain"], tail: ["Red tail", "Yellow tail"], water: ["Red/green water", "Yellow/cyan water"] },
  rainbow: { travel: ["7 colors in white", "7 colors in purple", "7 colors in blue", "7 colors in red", "7-color running"], cross: ["7-color curtain", "RGB curtain", "YCP curtain"], tail: ["7-color tail"], water: ["7-color water", "RGB water", "YCP water"] },
  green:   { travel: ["Green dot in red", "Green dot in blue", "Green running", "Cyan dot in yellow"], cross: ["Green curtain", "Cyan curtain"], tail: ["Green tail", "Cyan tail"], water: ["Green/blue water", "Red/green water"] },
  white:   { travel: ["White running", "White dot in purple", "Yellow dot in white", "White dot in yellow"], cross: ["White curtain", "7-color curtain"], tail: ["White tail"], water: ["White water", "7-color water"] },
};
const FAM_ORDER = ["rainbow", "cool", "warm", "green", "white"];
const FAM_COLORS = {
  rainbow: [[255, 0, 0], [255, 120, 0], [255, 230, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [170, 0, 255]],
  cool: [[0, 60, 255], [0, 220, 255], [150, 0, 255], [0, 140, 255]],
  warm: [[255, 20, 0], [255, 120, 0], [255, 210, 0], [255, 0, 80]],
  green: [[0, 255, 60], [0, 230, 200], [160, 255, 0], [0, 180, 90]],
  white: [[255, 255, 255], [190, 220, 255], [220, 190, 255], [255, 230, 200]],
};
const RACES = ["7-color race", "RGB race", "YCP race"], WAVES = ["7-color wave", "RGB wave", "YCP wave"], FLUSH = ["7-color flush", "RGB flush", "YCP flush"];

function seeded(str) { let h = 2166136261; for (const ch of str) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1e6) / 1e6; }; }

function choreograph(m) {
  if (!m.barTex || !m.barTex.length) return null;
  const rnd = seeded(m.key || String(m.bpm)), pick = arr => arr[Math.floor(rnd() * arr.length)];
  const feelFam = { Hype: "rainbow", Chill: "cool", Dark: "cool", Bright: "warm", Groovy: "green" }[m.feel] || "rainbow";
  const famOf = s => s.theme != null ? FAM_ORDER[(FAM_ORDER.indexOf(feelFam) + s.theme) % FAM_ORDER.length] : feelFam;
  const fills = new Set((m.fills || []).map(b => Math.floor((b - m.down) / 4)));
  const base = Math.round(clamp(35 + (m.bpm - 80) * .6, 20, 90));
  const cues = [], plan = new Map(); // plan per section: chosen modes stay the same when a part repeats
  m.sections.forEach((s, si) => {
    const key = s.theme != null ? s.label + ":" + s.theme : s.label + ":" + si;
    if (!plan.has(key)) {
      const f = FAM[famOf(s)];
      plan.set(key, { travel: [pick(f.travel), pick(f.travel)], cross: pick(f.cross), tail: pick(f.tail), water: pick(f.water), race: pick(RACES), wave: pick(WAVES), flush: pick(FLUSH) });
    }
    const P = plan.get(key), n = s.bars || 1, fam = famOf(s);
    for (let k = 0; k < n; k++) {
      const b = s.bar0 + k, tex = m.barTex[b] || { laser: 0, arp: 0, en: s.e }, last = k >= n - 2, prog = n > 1 ? k / (n - 1) : 1;
      const laser = tex.laser >= CHOREO.laserHi, arp = tex.arp >= CHOREO.arpHi;
      let c;
      switch (s.label) {
        case "Build-up": // ends rush in and cross on every beat, faster and faster; last bars flip on every beat
          c = last ? { mode: P.flush + " close", pattern: "beatflip", strip: "rise" } : { mode: P.cross + " close", pattern: "cross", strip: "rise" };
          c.speed = Math.round(clamp(base - 10 + prog * 50, 20, 99)); break;
        case "Drop!": case "Peak":
          c = laser ? { mode: P.travel[k >> 2 & 1], pattern: "flip1", strip: "zap" } : arp ? { mode: P.tail, pattern: "flip2", strip: "punch" } : { mode: P.race, pattern: "flip2", strip: "punch" };
          c.speed = Math.round(clamp(base + 15, 30, 99)); break;
        case "Breakdown": case "Intro": case "Outro":
          c = laser ? { mode: P.travel[0], pattern: "flip4", strip: "calm" } : { mode: k % 8 < 4 ? P.water : P.wave, pattern: "hold", strip: "calm" };
          c.speed = Math.round(clamp(base - 25, 10, 70)); break;
        default: // Groove
          c = laser ? { mode: P.travel[k >> 2 & 1], pattern: "flip2", strip: "zap" } : arp ? { mode: P.tail, pattern: "flip2", strip: "punch" } : { mode: k % 8 < 4 ? P.wave : P.race, pattern: "flip4", strip: "punch" };
          c.speed = base;
      }
      if (fills.has(b)) { c = { ...c, pattern: "beatflip", strip: "punch" }; }
      c.part = s.label; c.laserBar = laser; c.arpBar = arp; c.fam = fam; c.colors = FAM_COLORS[fam]; c.prog = prog;
      c.kind = c.pattern === "cross" ? "cross" : c.pattern === "beatflip" ? "flip" : / dot in |colors in|running/.test(c.mode) ? "travel" : /tail/.test(c.mode) ? "tail" : /race/.test(c.mode) ? "race" : /water|wave/.test(c.mode) ? "water" : "race";
      cues[b] = c;
    }
  });
  return cues;
}
// ── Per-beat script: what happens on EVERY beat, read from this song's own drums ──
// pulse: how hard the lights hit on the beat (0..1)        half: a tick on the off-beat (hi-hats)
// surge: moving lights jump to top speed for a moment       flip: moving lights reverse (on backbeat snares)
// step: strips move to the next color                       zap: icy laser flash              big: lightning moment
function beatScript(m) {
  if (!m.cues) return null;
  const K = m.kick || [], Sn = m.snare || [], Hh = m.hat || [], Lz = m.laser || [], St = m.strength || [], hl = new Set(m.highlights || []);
  // does this song put a kick on (almost) every beat? (four-on-the-floor) — then pulse every beat, otherwise follow the real kicks
  const kicky = K.filter(v => v > .45).length / Math.max(1, K.length);
  const out = new Array(m.beats.length);
  for (let i = 0; i < m.beats.length; i++) {
    const bar = Math.floor((i - m.down) / 4), inBar = ((i - m.down) % 4 + 4) % 4, cue = m.cues[Math.max(0, bar)];
    if (!cue) continue;
    const kick = K[i] || 0, sn = Sn[i] || 0, hat = Hh[i] || 0, lz = Lz[i] || 0, hot = cue.part === "Drop!" || cue.part === "Peak", soft = /Breakdown|Intro|Outro/.test(cue.part);
    const e = { pulse: 0, half: 0, surge: false, flip: false, step: false, zap: false, big: hl.has(i) };
    if (soft) { e.pulse = inBar === 0 ? .35 : kick > .7 ? .2 : 0; e.step = inBar === 0; }
    else if (cue.kind === "cross") { e.pulse = .55 + .45 * (cue.prog || 0); e.step = true; e.half = cue.prog > .6 ? .4 : 0; }
    else {
      const onKick = kick > (kicky > .6 ? .3 : .45);
      e.pulse = onKick ? clamp(.6 + .4 * kick) : sn > .55 ? .5 : inBar === 0 ? .45 : .12;
      if (inBar === 0) e.pulse = Math.min(1, e.pulse + .15); // the "1" of every bar lands hardest
      e.half = hat > .6 ? (hot ? .45 : .3) : 0;
      e.surge = hot && kick > .75 && inBar % 2 === 0;
      e.flip = (hot || cue.kind === "travel") && sn > .6 && inBar % 2 === 1;
      e.step = sn > .5 || inBar === 0 || (hot && onKick);
      e.zap = lz > .75 && !soft;
    }
    out[i] = e;
  }
  return out;
}
// one readable line per part, for the "Show script" list
const KIND_TXT = { cross: "ends cross on every beat", flip: "flips on every beat", travel: "a light travels", tail: "comets", race: "races", water: "slow waves" };
const STRIP_TXT = { zap: "zap on lasers", punch: "punch on the beat", rise: "build up", calm: "soft glow" };
function choreoScript(m) {
  if (!m.cues) return [];
  return m.sections.map(s => {
    const cs = m.cues.slice(s.bar0, s.bar0 + (s.bars || 1)).filter(Boolean), kinds = [...new Set(cs.map(x => x.kind))], strips = [...new Set(cs.map(x => x.strip))];
    const modes = [...new Set(cs.map(x => x.mode.replace(/ (close|open)$/, "")))].slice(0, 2);
    return { start: s.start, end: s.end, label: s.label, fam: cs[0] && cs[0].fam,
      wall: kinds.map(k => KIND_TXT[k]).join(", ") + (modes.length ? " (" + modes.join(", ") + ")" : ""), strips: strips.map(k => STRIP_TXT[k]).join(", ") };
  });
}
// summary used by the UI
function choreoSummary(cues) {
  if (!cues) return ""; const n = cues.filter(Boolean), cnt = p => n.filter(c => c.pattern === p || c.strip === p).length;
  return `${n.filter(c => c.laserBar).length} laser bars · ${cnt("cross")} crossing bars · ${n.filter(c => /race/.test(c.mode)).length} race bars`;
}
