"use strict";
/* Song map: reads a whole song file BEFORE the lights need it and works out
   - the tempo and every beat (dynamic-programming beat tracker, after Ellis 2007), plus the "1" of each bar
   - how the energy rises and falls, where each part of the song starts, build-ups, drops, breakdowns
   - the overall feel of the song (Hype, Chill, Dark, Bright, Groovy)
   During playback the light show reads this map at audio.currentTime, so it knows what is coming. */

const SONGMAPS = new Map(); // track key -> map (or a pending Promise)
const HOP = 512;

async function analyzeSong(file) {
  const ab = await file.arrayBuffer();
  const dec = new OfflineAudioContext(1, 1, 44100);
  const buf = await dec.decodeAudioData(ab);
  const sr = buf.sampleRate, len = buf.length;
  // mono mix
  const mono = new Float32Array(len);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) mono[i] += d[i] / buf.numberOfChannels; }
  // band-split with the browser's own filters (fast, native)
  const band = async (type, freq) => {
    const oc = new OfflineAudioContext(1, len, sr), src = oc.createBufferSource(), b = oc.createBuffer(1, len, sr);
    b.copyToChannel(mono, 0); src.buffer = b; const f = oc.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = .7;
    src.connect(f).connect(oc.destination); src.start(); return (await oc.startRendering()).getChannelData(0);
  };
  const [low, high] = await Promise.all([band("lowpass", 150), band("highpass", 5000)]);
  const N = Math.floor(len / HOP), fps = sr / HOP;
  const rms = arr => { const out = new Float32Array(N); for (let f = 0; f < N; f++) { let s = 0; const o = f * HOP; for (let i = 0; i < HOP; i++) { const v = arr[o + i]; s += v * v; } out[f] = Math.sqrt(s / HOP); } return out; };
  const eF = rms(mono), eL = rms(low), eH = rms(high);
  await sleep(0);

  // onset strength: rises in (log) energy, bass weighted
  const lg = x => Math.log(1 + 200 * x);
  const on = new Float32Array(N);
  for (let f = 1; f < N; f++) on[f] = Math.max(0, lg(eL[f]) - lg(eL[f - 1])) * 1.0 + Math.max(0, lg(eF[f]) - lg(eF[f - 1])) * .6 + Math.max(0, lg(eH[f]) - lg(eH[f - 1])) * .3;
  // remove slow trend, normalise
  const oz = new Float32Array(N); { const w = Math.round(fps); let s = 0; for (let f = 0; f < N; f++) { s += on[f]; if (f >= w) s -= on[f - w]; oz[f] = Math.max(0, on[f] - s / Math.min(f + 1, w)); } }
  let mx = 0; for (const v of oz) if (v > mx) mx = v; if (mx > 0) for (let f = 0; f < N; f++) oz[f] /= mx;

  // tempo: autocorrelation of the onset curve, weighted toward ~120 BPM
  const lagMin = Math.floor(fps * 60 / 185), lagMax = Math.ceil(fps * 60 / 68);
  let best = 0, bestLag = lagMin; const ac = [];
  for (let L = lagMin; L <= lagMax; L++) {
    let s = 0; for (let f = L; f < N; f++) s += oz[f] * oz[f - L];
    const bpm = 60 * fps / L, w = Math.exp(-.5 * Math.pow(Math.log2(bpm / 120) / .9, 2));
    ac[L] = s; if (s * w > best) { best = s * w; bestLag = L; }
  }
  // refine to a fraction of a frame
  const a0 = ac[bestLag - 1] || 0, a1 = ac[bestLag], a2 = ac[bestLag + 1] || 0, den = a0 - 2 * a1 + a2;
  const lag = bestLag + (den ? .5 * (a0 - a2) / den : 0), bpm = 60 * fps / lag;
  await sleep(0);

  // beat tracking by dynamic programming: beats sit on strong onsets AND keep a steady spacing
  const P = lag, tight = 100, score = new Float32Array(N), back = new Int32Array(N).fill(-1);
  for (let t = 0; t < N; t++) {
    let bestS = 0, bestP = -1;
    for (let p = Math.max(0, Math.round(t - 2 * P)); p <= t - Math.round(P / 2); p++) {
      const r = Math.log((t - p) / P), s = score[p] - tight * r * r;
      if (s > bestS) { bestS = s; bestP = p; }
    }
    score[t] = oz[t] + bestS; back[t] = bestP;
  }
  let end = N - 1, bs = -1; for (let t = Math.max(0, N - Math.round(P)); t < N; t++) if (score[t] > bs) { bs = score[t]; end = t; }
  const beatF = []; for (let t = end; t >= 0; t = back[t]) beatF.unshift(t);
  const beats = beatF.map(f => f / fps);
  // strength of each beat (how hard it hits), 1 = average
  const bStr = beatF.map(f => { let m = 0; for (let k = Math.max(0, f - 2); k <= Math.min(N - 1, f + 2); k++) m = Math.max(m, on[k]); return m; });
  const avgStr = bStr.reduce((a, b) => a + b, 0) / Math.max(1, bStr.length);
  const strength = bStr.map(v => clamp(v / (avgStr || 1), .3, 3));

  // downbeat: which beat of four carries the most bass
  const phaseSum = [0, 0, 0, 0]; beatF.forEach((f, i) => phaseSum[i % 4] += eL[f]);
  const down = phaseSum.indexOf(Math.max(...phaseSum));

  // per-bar features
  const bars = [];
  for (let i = down; i + 4 <= beatF.length; i += 4) {
    const f0 = beatF[i], f1 = beatF[i + 4] ?? N; let e = 0, el = 0, eh = 0, o = 0, n = 0;
    for (let f = f0; f < f1; f++) { e += eF[f]; el += eL[f]; eh += eH[f]; o += on[f]; n++; }
    bars.push({ t: beats[i], beat: i, e: e / n, low: el / n, high: eh / n, on: o / n });
  }
  if (bars.length < 4) return { bpm, beats, strength, down, sections: [{ start: 0, end: len / sr, label: "Groove", e: .6 }], drops: [], feel: "Groovy", dur: len / sr };
  // energy relative to this song (10th..95th percentile -> 0..1)
  const es = bars.map(b => 20 * Math.log10(b.e + 1e-6)), sorted = [...es].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * .1)], hi = sorted[Math.floor(sorted.length * .95)];
  bars.forEach((b, i) => b.en = clamp((es[i] - lo) / Math.max(1, hi - lo)));

  // where does the song change? novelty between the 4 bars before and after each bar
  const feat = b => [b.en, b.low / (b.e + 1e-6), b.high / (b.e + 1e-6) * 4, b.on * 3];
  const nov = bars.map((_, i) => {
    if (i < 2 || i > bars.length - 2) return 0;
    const A = bars.slice(Math.max(0, i - 4), i).map(feat), Bv = bars.slice(i, i + 4).map(feat);
    const avg = arr => arr[0].map((_, k) => arr.reduce((s, x) => s + x[k], 0) / arr.length);
    const a = avg(A), b = avg(Bv); return Math.hypot(...a.map((v, k) => v - b[k]));
  });
  const nm = [...nov].sort((a, b) => a - b), thr = Math.max(.12, nm[Math.floor(nm.length * .8)]);
  let cuts = [0];
  for (let i = 2; i < bars.length - 1; i++) {
    if (nov[i] >= thr && nov[i] >= nov[i - 1] && nov[i] >= (nov[i + 1] || 0) && i - cuts[cuts.length - 1] >= 4) {
      // snap to a 4-bar phrase if one is within a bar
      const snap = Math.round(i / 4) * 4; cuts.push(Math.abs(snap - i) <= 1 && snap - cuts[cuts.length - 1] >= 4 ? snap : i);
    }
  }
  cuts.push(bars.length);
  const sections = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const seg = bars.slice(cuts[k], cuts[k + 1]), e = seg.reduce((s, b) => s + b.en, 0) / seg.length;
    const slope = seg.length > 1 ? (seg[seg.length - 1].en - seg[0].en) : 0;
    sections.push({ start: k === 0 ? 0 : seg[0].t, end: k === cuts.length - 2 ? len / sr : bars[cuts[k + 1]].t, e, slope, bar0: cuts[k] });
  }
  // labels
  sections.forEach((s, k) => {
    const prev = sections[k - 1], next = sections[k + 1];
    if (s.e < .35) s.label = k === 0 ? "Intro" : !next ? "Outro" : "Breakdown";
    else if (s.e > .68 && prev && prev.e < s.e - .2) s.label = "Drop!";
    else if (s.e > .68) s.label = "Peak";
    else if (next && next.e > s.e + .15 && (s.slope > .05 || next.e > .68)) s.label = "Build-up";
    else s.label = "Groove";
  });
  const drops = sections.filter(s => s.label === "Drop!").map(s => s.start);

  // feel of the whole song
  const sum = k => bars.reduce((s, b) => s + b[k], 0), E = sum("e");
  const bass = sum("low") / E, bright = sum("high") / E * 4, density = beatF.length ? sum("on") / bars.length * 10 : 0;
  const feel = bpm >= 118 && density > .9 ? "Hype" : bpm < 98 || density < .45 ? "Chill" : bass > .62 && bright < .22 ? "Dark" : bright > .32 ? "Bright" : "Groovy";
  return { bpm, beats, strength, down, sections, drops, feel, dur: len / sr, bars: bars.length, stats: { bass: +bass.toFixed(2), bright: +bright.toFixed(2), density: +density.toFixed(2) } };
}
function songKey(t) { return t.album.key + "/" + t.name; }
async function getSongMap(t) {
  const k = songKey(t); if (SONGMAPS.has(k)) return SONGMAPS.get(k);
  const p = (async () => { const m = await analyzeSong(await t.get()); m.key = k; SONGMAPS.set(k, m); return m; })();
  SONGMAPS.set(k, p); try { return await p; } catch (e) { SONGMAPS.delete(k); throw e; }
}
// lookups at playback time
function mapSectionAt(m, tt) { for (const s of m.sections) if (tt >= s.start && tt < s.end) return s; return m.sections[m.sections.length - 1]; }
function mapBeatIndex(m, tt) { let lo = 0, hi = m.beats.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (m.beats[mid] <= tt) lo = mid + 1; else hi = mid; } return lo; } // first beat after tt
