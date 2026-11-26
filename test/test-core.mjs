// Node-Test: synthetische Drum-Patterns -> Pipeline -> erwartetes Tempo
// Start: node test/test-core.mjs
import { OnsetDetector, estimateTempo, BpmTracker, TapTempo } from '../js/bpm-core.js';

const SR = 44100;
let seed = 12345;
// mulberry32 – sauberer Pseudozufall
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1; };

function kick(buf, t, amp = 0.9) {
  const s = Math.floor(t * SR);
  for (let i = 0; i < SR * 0.25 && s + i < buf.length; i++) {
    const tt = i / SR, f = 50 + 90 * Math.exp(-tt * 30);
    buf[s + i] += amp * Math.sin(2 * Math.PI * f * tt) * Math.exp(-tt * 12);
  }
}
function noiseHit(buf, t, amp, decay, hp = false) {
  const s = Math.floor(t * SR); let prev = 0;
  for (let i = 0; i < SR * 0.2 && s + i < buf.length; i++) {
    let n = rnd(); if (hp) { const v = n - prev; prev = n; n = v; }
    buf[s + i] += amp * n * Math.exp(-(i / SR) * decay);
  }
}
const snare = (b, t, a = 0.5) => noiseHit(b, t, a, 25);
const hat = (b, t, a = 0.15) => noiseHit(b, t, a, 120, true);

// pattern: {kick:[16tel], snare:[...], hat:[...]}, swing 0..0.33
function render(bpm, seconds, pat, { swing = 0, noise = 0.02, out, offset = 0 } = {}) {
  const buf = out || new Float32Array(Math.floor(seconds * SR));
  const six = 60 / bpm / 4;
  const bars = Math.ceil(seconds / (six * 16)) + 1;
  for (let bar = 0; bar < bars; bar++) {
    for (let st = 0; st < 16; st++) {
      let t = offset + (bar * 16 + st) * six;
      if (st % 2 === 1) t += swing * six;
      if (t >= offset + seconds - 0.3) continue;
      if (pat.kick.includes(st)) kick(buf, t);
      if (pat.snare.includes(st)) snare(buf, t);
      if (pat.ghost?.includes(st)) snare(buf, t, 0.15);
      if (pat.hat.includes(st)) hat(buf, t);
    }
  }
  if (!out) for (let i = 0; i < buf.length; i++) buf[i] += noise * rnd();
  return buf;
}

const P = {
  house: { kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14] },
  broken: { kick: [0, 6, 10], snare: [4, 13], ghost: [7, 15], hat: [0, 2, 3, 6, 8, 11, 14] },
  dnb: { kick: [0, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  hiphop: { kick: [0, 3, 8, 11], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  // Broken Beat mit Takt-Lücke (Kick nur auf der 1)
  sparse: { kick: [0, 7], snare: [5, 12], hat: [3, 9, 14] },
};

function run(buf, opts, windowSec = 10) {
  const det = new OnsetDetector(SR);
  const env = [];
  const tr = new BpmTracker();
  const hopSec = 0.5, chunk = Math.floor(SR * hopSec);
  let st, lastEst;
  for (let i = 0; i < buf.length; i += chunk) {
    det.process(buf.subarray(i, i + chunk)).forEach((f) => env.push(f.onset));
    const n = Math.round(windowSec * det.frameRate);
    if (env.length < det.frameRate * 5) continue;
    lastEst = estimateTempo(env.slice(-n), det.frameRate, opts);
    st = tr.update(lastEst);
  }
  return { st, est: lastEst, tr };
}

const octEq = (a, b) => [1, 2, 0.5].some((f) => Math.abs(a * f - b) / b < 0.01);
let fail = 0;
function check(name, got, want, { octave = false, tol = 0.5 } = {}) {
  const ok = got != null && (octave ? octEq(got, want) : Math.abs(got - want) <= tol);
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(42)} soll ${want}  ist ${got?.toFixed(2)}`);
}

// 4/4
for (const bpm of [118, 124, 128.5]) {
  const r = run(render(bpm, 25, P.house), { minBpm: 40, maxBpm: 180 });
  check(`House ${bpm} (40–180)`, r.st.locked, bpm);
}
// Broken Beat
for (const bpm of [92, 104, 126]) {
  const r = run(render(bpm, 30, P.broken, { swing: 0.12 }), { minBpm: 40, maxBpm: 180, broken: true }, 14);
  check(`Broken Beat ${bpm} swing (40–180, BB-Modus)`, r.st.locked, bpm);
  const r2 = run(render(bpm, 30, P.broken, { swing: 0.12 }), { minBpm: 40, maxBpm: 180 });
  check(`Broken Beat ${bpm} swing (normal, Oktave ok)`, r2.st.locked, bpm, { octave: true });
}
{
  const r = run(render(97, 30, P.sparse, { swing: 0.2 }), { minBpm: 80, maxBpm: 150, broken: true }, 14);
  check('Sparse Broken 97 (80–150, BB-Modus)', r.st.locked, 97);
}
// DnB
{
  const r = run(render(174, 25, P.dnb), { minBpm: 160, maxBpm: 180 });
  check('DnB 174 (160–180)', r.st.locked, 174);
  const r2 = run(render(174, 25, P.dnb), { minBpm: 40, maxBpm: 180 });
  check('DnB 174 (40–180, Oktave ok -> ×2)', r2.st.locked, 174, { octave: true });
}
// Hip-Hop mit Swing
{
  const r = run(render(90, 25, P.hiphop, { swing: 0.25 }), { minBpm: 70, maxBpm: 110 });
  check('Hip-Hop 90 swing (70–110)', r.st.locked, 90);
}
// Tap-Führung
{
  const r = run(render(104, 30, P.broken, { swing: 0.12 }), { minBpm: 40, maxBpm: 180, guide: 103 });
  check('Broken 104 mit Tap-Führung 103', r.st.locked, 104);
}
// Songwechsel 124 -> 98
{
  const a = render(124, 25, P.house);
  const b = render(98, 25, P.broken, { swing: 0.1 });
  const buf = new Float32Array(a.length + b.length); buf.set(a); buf.set(b, a.length);
  const r = run(buf, { minBpm: 80, maxBpm: 150 });
  check('Songwechsel 124 -> 98', r.st.locked, 98);
  console.log('     Status:', r.st.status, ' vorher:', r.st.previous?.toFixed(2));
}
// Rauschen -> kein Lock
{
  const buf = new Float32Array(SR * 20); for (let i = 0; i < buf.length; i++) buf[i] = 0.3 * rnd();
  const r = run(buf, { minBpm: 40, maxBpm: 180 });
  const ok = r.st.locked == null; if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${'Rauschen -> kein Lock'.padEnd(42)} conf ${r.est?.conf.toFixed(2)} locked ${r.st.locked}`);
}
// Tap
{
  const t = new TapTempo(); let v;
  for (let i = 0; i < 12; i++) v = t.tap(i * 500 + (i % 2 ? 18 : -15));
  check('Tap 120 mit ±15 ms Wackeln', v.bpm, 120, { tol: 0.8 });
}
console.log(fail ? `\n${fail} Test(s) fehlgeschlagen` : '\nAlle Tests OK');
process.exit(fail ? 1 : 0);
