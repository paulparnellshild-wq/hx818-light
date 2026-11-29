"use strict";
/* Song map: reads a whole song file BEFORE the lights need it and works out
   - the tempo and every beat (dynamic-programming beat tracker, after Ellis 2007), plus the "1" of each bar
   - how the energy rises and falls, where each part of the song starts, build-ups, drops, breakdowns
   - the overall feel of the song (Hype, Chill, Dark, Bright, Groovy)
   During playback the light show reads this map at audio.currentTime, so it knows what is coming. */

const SONGMAPS = new Map(); // track key -> map (or a pending Promise)
const HOP = 512;

async function analyzeSong(file, depth = 1) {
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
  const [low, high, mid, zap] = await Promise.all([band("lowpass", 150), band("highpass", 5000), band("bandpass", 2000), band("bandpass", 3500)]);
  const N = Math.floor(len / HOP), fps = sr / HOP;
  const rms = arr => { const out = new Float32Array(N); for (let f = 0; f < N; f++) { let s = 0; const o = f * HOP; for (let i = 0; i < HOP; i++) { const v = arr[o + i]; s += v * v; } out[f] = Math.sqrt(s / HOP); } return out; };
  const eF = rms(mono), eL = rms(low), eH = rms(high), eM = rms(mid), eZ = rms(zap);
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

  // ── electric texture per beat ──
  // laser/zap: sharp rises in the 3.5 kHz band that are NOT drum hits (the bass band stays calm)
  // arp: how many of the four 16th-notes in the beat have their own synth note (rolling patterns)
  const dOn1 = e => { const o = new Float32Array(N); for (let f = 1; f < N; f++) o[f] = Math.max(0, lg(e[f]) - lg(e[f - 1])); return o; };
  const oZ = dOn1(eZ), oL1 = dOn1(eL), oM1 = dOn1(eM);
  const zSorted = [...oZ].filter(v => v > 0).sort((x, y) => x - y), zMed = zSorted[Math.floor(zSorted.length * .5)] || .01, z90 = zSorted[Math.floor(zSorted.length * .9)] || .05;
  // dense electronic songs light up "everything" on absolute scales, so both measures are ranked WITHIN the song:
  // 1.0 = the most electric beat of this song, 0.5 = typical for this song
  const laserRaw = [], slotPeaks = [];
  for (let i = 0; i < beatF.length; i++) {
    const f0 = beatF[i], f1 = beatF[i + 1] ?? Math.min(N, f0 + Math.round(lag));
    let zPeak = 0, lPeak = 0, zSum = 0;
    for (let f = f0; f < f1; f++) { if (oZ[f] > zPeak) zPeak = oZ[f]; if (oL1[f] > lPeak) lPeak = oL1[f]; zSum += oZ[f]; }
    const q = (f1 - f0) / 4, sl = []; for (let k = 0; k < 4; k++) { let m = 0; for (let f = Math.round(f0 + k * q); f < Math.round(f0 + (k + 1) * q); f++) m = Math.max(m, oM1[f] + oZ[f]); sl.push(m); }
    slotPeaks.push(sl);
    const drumness = clamp(lPeak / (zPeak + 1e-6) * .5); // a big bass hit at the same moment = probably a drum, not a laser
    laserRaw.push((zPeak + zSum * .15) * (1 - .6 * drumness));
  }
  const rank = arr => { const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]), out = new Array(arr.length); idx.forEach(([, i], r) => out[i] = +(r / Math.max(1, arr.length - 1)).toFixed(2)); return out; };
  const allSlots = slotPeaks.flat().sort((x, y) => x - y), slotHi = allSlots[Math.floor(allSlots.length * .8)] || .05;
  const laser = rank(laserRaw), arp = rank(slotPeaks.map(sl => sl.filter(v => v > slotHi).length + sl.reduce((x, v) => x + v, 0) / (slotHi * 8)));
  // downbeat: which beat of four carries the most bass
  // "the 1": in this music the kick lands on beat 1 and the snare/clap on beats 2 and 4.
  // Score each of the 4 possible bar starts by kick-on-1 + snare-on-2&4 (minus snare on 1 & 3), plus a little bass.
  const pk = (o, f) => { let m = 0; for (let k = Math.max(0, f - 2); k <= Math.min(N - 1, f + 2); k++) m = Math.max(m, o[k]); return m; };
  const kAt = beatF.map(f => pk(oL1, f)), sAt = beatF.map(f => pk(oM1, f)), bAt = beatF.map(f => eL[f]);
  const kM = Math.max(1e-6, ...kAt), sM = Math.max(1e-6, ...sAt), bM = Math.max(1e-6, ...bAt);
  const phaseSum = [0, 0, 0, 0];
  for (let ph = 0; ph < 4; ph++) for (let i = ph; i + 3 < beatF.length; i += 4)
    phaseSum[ph] += kAt[i] / kM * 1.0 + (sAt[i + 1] + sAt[i + 3]) / sM * .6 - (sAt[i] + sAt[i + 2]) / sM * .3 + bAt[i] / bM * .3;
  const down = phaseSum.indexOf(Math.max(...phaseSum));

  // per-bar features
  const bars = [];
  for (let i = down; i + 4 <= beatF.length; i += 4) {
    const f0 = beatF[i], f1 = beatF[i + 4] ?? N; let e = 0, el = 0, eh = 0, o = 0, n = 0;
    for (let f = f0; f < f1; f++) { e += eF[f]; el += eL[f]; eh += eH[f]; o += on[f]; n++; }
    let lz = 0, ar = 0; for (let k = i; k < i + 4; k++) { lz += laser[k]; ar += arp[k]; }
    const hA = eH[f0] + eH[f0 + 1], hB = eH[Math.max(f0, f1 - 2)] + eH[Math.max(f0, f1 - 1)];
    bars.push({ t: beats[i], beat: i, e: e / n, low: el / n, high: eh / n, on: o / n, laser: lz / 4, arp: ar / 4, rise: (hB - hA) / (hA + hB + 1e-6) });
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
    const avg = key => seg.reduce((x, b) => x + b[key], 0) / seg.length;
    sections.push({ start: k === 0 ? 0 : seg[0].t, end: k === cuts.length - 2 ? len / sr : bars[cuts[k + 1]].t, e, slope, bar0: cuts[k], bars: seg.length, laser: +avg("laser").toFixed(2), arp: +avg("arp").toFixed(2), rise: +avg("rise").toFixed(2) });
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
  const deep = {};
  // ── level 2: drum pattern on every beat + fills before each new part ──
  if (depth >= 2) {
    const dOn = e => { const o = new Float32Array(N); for (let f = 1; f < N; f++) o[f] = Math.max(0, lg(e[f]) - lg(e[f - 1])); return o; };
    const oL = dOn(eL), oM = dOn(eM), oH = dOn(eH), half = Math.round(P / 2);
    const peak = (o, f) => { let m = 0; for (let k = Math.max(0, f - 2); k <= Math.min(N - 1, f + 2); k++) m = Math.max(m, o[k]); return m; };
    const norm = arr => { const s = [...arr].sort((x, y) => x - y), p = s[Math.floor(s.length * .95)] || 1; return arr.map(v => +clamp(v / p).toFixed(2)); };
    deep.kick = norm(beatF.map(f => peak(oL, f)));
    deep.snare = norm(beatF.map(f => peak(oM, f)));
    deep.hat = norm(beatF.map(f => peak(oH, f + half)));
    const meanOn = bars.reduce((s, b) => s + b.on, 0) / bars.length;
    deep.fills = [];
    sections.forEach((s, k) => { if (!k) return; const b = bars[s.bar0 - 1]; if (b && b.on > meanOn * 1.3) for (let i = 0; i < 4; i++) deep.fills.push(b.beat + i); });
  }
  // ── level 3: which parts repeat (same theme each time it comes back) + the song's biggest moments ──
  if (depth >= 3) {
    const sf = s => { const seg = bars.slice(s.bar0, s.bar0 + Math.max(1, Math.round((s.end - s.start) / (240 / bpm)))); const n = seg.length || 1;
      const av = k => seg.reduce((x, b) => x + b[k], 0) / n, E = av("e") || 1e-6; return [s.e, av("low") / E, av("high") / E * 4, av("on") * 3]; };
    const feats = sections.map(sf); let next = 0;
    sections.forEach((s, k) => { for (let j = 0; j < k; j++) if (Math.hypot(...feats[k].map((v, i) => v - feats[j][i])) < .12) { s.theme = sections[j].theme; return; } s.theme = next++; });
    deep.themes = next;
    const sorted2 = [...strength].sort((x, y) => y - x), cut = sorted2[Math.floor(sorted2.length * .04)] || 9;
    deep.highlights = strength.map((v, i) => v >= Math.max(cut, 1.8) ? i : -1).filter(i => i >= 0);
  }

  // feel of the whole song
  const sum = k => bars.reduce((s, b) => s + b[k], 0), E = sum("e");
  const bass = sum("low") / E, bright = sum("high") / E * 4, density = beatF.length ? sum("on") / bars.length * 10 : 0;
  const feel = bpm >= 118 && density > .9 ? "Hype" : bpm < 98 || density < .45 ? "Chill" : bass > .62 && bright < .22 ? "Dark" : bright > .32 ? "Bright" : "Groovy";
  if (depth >= 4) {
    const H2 = 128, win = Math.round(.025 * sr / H2); // search ±25 ms around each beat
    const shifts = beats.map(bt => {
      const c = Math.round(bt * sr / H2); let best = 0, bv = -Infinity;
      for (let k = -win; k <= win; k++) {
        const s0 = (c + k) * H2; if (s0 < H2 || s0 + H2 > len) continue;
        let e1 = 0, e0 = 0; for (let i = 0; i < H2; i++) { const v = low[s0 + i], u = low[s0 - H2 + i]; e1 += v * v; e0 += u * u; }
        const d = Math.log(1e-9 + e1) - Math.log(1e-9 + e0); if (d > bv) { bv = d; best = k; }
      }
      return best * H2 / sr;
    });
    // median of neighbouring beats, so one wobbly beat can't jump around
    const smoothed = shifts.map((_, i) => { const w = shifts.slice(Math.max(0, i - 3), i + 4).sort((x, y) => x - y); return w[w.length >> 1]; });
    for (let i = 0; i < beats.length; i++) beats[i] += smoothed[i];
    deep.refinedMs = Math.round(smoothed.reduce((x, v) => x + Math.abs(v), 0) / smoothed.length * 1000);
  }
  const barTex = bars.map(b => ({ laser: +b.laser.toFixed(2), arp: +b.arp.toFixed(2), en: +b.en.toFixed(2), rise: +b.rise.toFixed(2) }));
  return { laser, arp, barTex, bpm, beats, strength, down, sections, drops, feel, dur: len / sr, bars: bars.length, depth, ...deep, stats: { bass: +bass.toFixed(2), bright: +bright.toFixed(2), density: +density.toFixed(2) } };
}
function songKey(t) { return t.album.key + "/" + t.name; }
// ── Song memory: every play re-maps the song a level deeper and keeps what it learned while listening ──
const MEM_LEVELS = ["", "tempo, beats, parts & drops", "+ drum pattern & fills", "+ repeated parts & big moments", "+ fine-tuned beat timing & learned accents"];
async function loadMem(k) { try { return (await idbGet("mem:" + k)) || { plays: 0, offsetMs: 0, kickHits: [], lock: 0 }; } catch { return { plays: 0, offsetMs: 0, kickHits: [], lock: 0 }; } }
const MAP_VERSION = 4; // bump when the analysis changes, so old stored maps are redone
async function storeMap(m) { const { mem, learn, kickSeen, fillSet, hlSet, cues, bfx, saved, ...plain } = m; plain.v = MAP_VERSION; try { await idbSet("map:" + m.key, plain); } catch { } }
async function getSongMap(t) {
  const k = songKey(t); if (SONGMAPS.has(k)) return SONGMAPS.get(k);
  const p = (async () => {
    const mem = await loadMem(k), want = Math.min(4, Math.max(3, mem.plays + 1)); // drum pattern + repeats from the very first play
    let m = null; try { const st = await idbGet("map:" + k); if (st && st.v === MAP_VERSION && st.depth >= want) m = st; } catch { }
    if (!m) { m = await analyzeSong(await t.get(), want); m.key = k; storeMap(m); }
    m.key = k; m.mem = mem; m.learn = { offs: [], hits: 0, near: 0 };
    try { m.cues = choreograph(m); m.bfx = beatScript(m); } catch (e) { m.cues = null; m.bfx = null; }
    if (mem.syncMs) { const d = mem.syncMs / 1000; m.beats = m.beats.map(t => t + d); m.drops = m.drops.map(t => t + d); m.sections.forEach(x => { x.start += d; x.end += d; }); m.learn.appliedMs = mem.syncMs; } // timing learned on earlier plays
    if (mem.kickHits && mem.kickHits.length) m.learnedKick = mem.kickHits.map(c => c / Math.max(1, mem.plays)); // how often each beat really had a kick
    SONGMAPS.set(k, m); return m;
  })();
  SONGMAPS.set(k, p); try { return await p; } catch (e) { SONGMAPS.delete(k); throw e; }
}
// after a play: count it, fold in the timing it measured, and forget the cached map so the next play maps deeper
async function saveSongMemory(m, playedFrac) {
  if (!m || !m.mem || m.saved || playedFrac < .4) return; m.saved = true;
  const mem = m.mem, L = m.learn;
  mem.plays++;
  if (m.kickSeen) { mem.kickHits = mem.kickHits || []; m.kickSeen.forEach((v, i) => mem.kickHits[i] = (mem.kickHits[i] || 0) + v); }
  if (L.appliedMs != null) mem.syncMs = Math.round(L.appliedMs); // remember this song's timing fix
  mem.lastPlayed = Date.now();
  try { await idbSet("mem:" + m.key, mem); } catch { }
  SONGMAPS.delete(m.key);
}
// lookups at playback time
function mapSectionAt(m, tt) { for (const s of m.sections) if (tt >= s.start && tt < s.end) return s; return m.sections[m.sections.length - 1]; }
function mapBeatIndex(m, tt) { let lo = 0, hi = m.beats.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (m.beats[mid] <= tt) lo = mid + 1; else hi = mid; } return lo; } // first beat after tt
