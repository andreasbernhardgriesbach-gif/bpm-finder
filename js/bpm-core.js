// bpm-core.js – Kern-Algorithmen (läuft im Browser und in Node für Tests)
// Pipeline: Mikrofon -> Onset-Hüllkurve (Spectral Flux, 3 Bänder)
//           -> Autokorrelation + Harmonien-Summe + Tempo-Prior -> Kandidat
//           -> BpmTracker (Lock, Glättung, Oktav-Faltung, Songwechsel)

// ---------- FFT (radix-2) ----------
export class FFT {
  constructor(n) {
    this.n = n;
    const levels = Math.log2(n) | 0;
    if (1 << levels !== n) throw new Error('FFT size must be power of 2');
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
      this.rev[i] = r;
    }
  }
  transform(re, im) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const c = this.cos[k], s = this.sin[k];
          const tre = re[l] * c + im[l] * s;
          const tim = im[l] * c - re[l] * s;
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  }
}

// ---------- Onset-Detektor (Spectral Flux in 3 Bändern) ----------
export class OnsetDetector {
  constructor(sampleRate, { fftSize = 1024, hop = 256 } = {}) {
    if (sampleRate > 64000) { fftSize *= 2; hop *= 2; }
    this.sr = sampleRate; this.n = fftSize; this.hop = hop;
    this.frameRate = sampleRate / hop;
    this.fft = new FFT(fftSize);
    this.win = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);
    this.frame = new Float32Array(fftSize); this.pos = 0;
    this.re = new Float32Array(fftSize); this.im = new Float32Array(fftSize);
    this.prev = new Float32Array(fftSize / 2 + 1); this.cur = new Float32Array(fftSize / 2 + 1);
    const binHz = sampleRate / fftSize;
    const edges = [[30, 150], [150, 1500], [1500, Math.min(8000, sampleRate / 2 - binHz)]];
    // Bass (Kick), Mitten (Snare/Stimme), Höhen (Hats) – Handy-Mics sind im Bass schwach,
    // darum zählen Mitten/Höhen voll mit.
    this.bands = edges.map(([a, b]) => [Math.max(1, Math.round(a / binHz)), Math.max(1, Math.round(b / binHz))]);
    this.weights = [1.0, 1.0, 0.8];
    this.started = false;
  }
  process(samples, out = []) {
    for (let i = 0; i < samples.length; i++) {
      this.frame[this.pos++] = samples[i];
      if (this.pos === this.n) {
        out.push(this._analyze());
        this.frame.copyWithin(0, this.hop);
        this.pos = this.n - this.hop;
      }
    }
    return out;
  }
  _analyze() {
    const n = this.n, re = this.re, im = this.im, f = this.frame, w = this.win;
    let e = 0;
    for (let i = n - this.hop; i < n; i++) e += f[i] * f[i];
    const rms = Math.sqrt(e / this.hop);
    for (let i = 0; i < n; i++) { re[i] = f[i] * w[i]; im[i] = 0; }
    this.fft.transform(re, im);
    const half = n / 2, cur = this.cur, prev = this.prev;
    for (let k = 0; k <= half; k++) cur[k] = Math.log1p(10 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
    let onset = 0;
    for (let b = 0; b < this.bands.length; b++) {
      const [lo, hi] = this.bands[b];
      let s = 0;
      for (let k = lo; k <= hi; k++) { const d = cur[k] - prev[k]; if (d > 0) s += d; }
      onset += this.weights[b] * (s / (hi - lo + 1));
    }
    this.prev = cur; this.cur = prev;
    if (!this.started) { this.started = true; onset = 0; }
    return { onset, rms };
  }
}

// ---------- Tempo-Schätzung ----------
// env: Onset-Hüllkurve (Array), fr: Frames pro Sekunde
export function estimateTempo(env, fr, opt = {}) {
  const {
    minBpm = 40, maxBpm = 180,
    priorCenter = Math.min(Math.max(120, minBpm), maxBpm),
    priorOctaves = 1.0,
    broken = false,       // Broken-Beat-Modus: Takt-Ebene stärker gewichten
    guide = null,         // Tap-Führung: BPM-Wert
    guideTol = 0.06,      // ±6 %
    step = 0.05,
  } = opt;
  const N = env.length;
  if (N < fr * 3) return null;

  // 1) Lokalen Mittelwert abziehen, gleichrichten, Mittelwert entfernen
  const w = Math.max(1, Math.round(fr * 0.4));
  const cs = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) cs[i + 1] = cs[i] + env[i];
  const x = new Float32Array(N);
  let mean = 0;
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - w), b = Math.min(N, i + w + 1);
    const v = env[i] - (cs[b] - cs[a]) / (b - a);
    x[i] = v > 0 ? v : 0; mean += x[i];
  }
  mean /= N;
  let e0 = 0;
  for (let i = 0; i < N; i++) { x[i] -= mean; e0 += x[i] * x[i]; }
  if (e0 <= 1e-12) return null;
  e0 /= N;

  // 2) Normierte Autokorrelation
  const maxLag = Math.floor(N / 2);
  const acf = new Float32Array(maxLag + 2);
  for (let l = 0; l <= maxLag + 1; l++) {
    let s = 0;
    for (let i = 0, m = N - l; i < m; i++) s += x[i] * x[i + l];
    acf[l] = s / (N - l) / e0;
  }
  const interp = (L) => { const i = Math.floor(L), f = L - i; return acf[i] * (1 - f) + acf[i + 1] * f; };

  // 3) Harmonien-Summe: Beat (k=1), 2 Beats, 3 Beats, Takt (k=4)
  //    Broken Beat: Kick/Snare liegen nicht auf jedem Schlag -> Takt-Periodizität zählt mehr.
  const ws = broken ? [0.7, 0.9, 0.3, 1.0] : [1.0, 0.6, 0.3, 0.5];
  const nb = Math.floor((maxBpm - minBpm) / step) + 1;
  const score = new Float32Array(nb), raw = new Float32Array(nb);
  for (let j = 0; j < nb; j++) {
    const bpm = minBpm + j * step;
    const P = (fr * 60) / bpm;
    if (P > maxLag) { score[j] = 0; raw[j] = 0; continue; }
    let s = 0, wsum = 0;
    for (let k = 1; k <= 4; k++) {
      const L = k * P;
      if (L > maxLag) break;
      s += ws[k - 1] * interp(L); wsum += ws[k - 1];
    }
    s /= wsum;
    raw[j] = s;
    let p = Math.exp(-0.5 * (Math.log2(bpm / priorCenter) / priorOctaves) ** 2);
    if (guide) p *= Math.exp(-0.5 * ((bpm - guide) / (guide * guideTol)) ** 2);
    score[j] = Math.max(0, s) * p;
  }

  // 4) Bester Kandidat + parabolische Verfeinerung
  let best = 0;
  for (let j = 1; j < nb; j++) if (score[j] > score[best]) best = j;
  let delta = 0;
  if (best > 0 && best < nb - 1) {
    const y0 = score[best - 1], y1 = score[best], y2 = score[best + 1];
    const den = y0 - 2 * y1 + y2;
    if (den < 0) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
  }
  const bpm = minBpm + (best + delta) * step;

  // Alternativen (lokale Maxima), z. B. halbes/doppeltes Tempo
  const peaks = [];
  for (let j = 1; j < nb - 1; j++) {
    if (score[j] > score[j - 1] && score[j] >= score[j + 1] && score[j] > 0) peaks.push({ bpm: minBpm + j * step, score: score[j] });
  }
  peaks.sort((a, b) => b.score - a.score);
  const candidates = [];
  for (const p of peaks) {
    if (candidates.every((c) => Math.abs(c.bpm - p.bpm) / c.bpm > 0.03)) candidates.push(p);
    if (candidates.length >= 4) break;
  }
  const conf = Math.max(0, Math.min(1, (raw[best] - 0.05) / 0.3));
  return { bpm, conf, raw: raw[best], candidates };
}

// ---------- Tracker: stabil statt nervös ----------
function median(a) { const s = [...a].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function weightedMedian(items) {
  const s = [...items].sort((a, b) => a.b - b.b);
  const tot = s.reduce((t, i) => t + i.w, 0);
  let acc = 0;
  for (const i of s) { acc += i.w; if (acc >= tot / 2) return i.b; }
  return s[s.length - 1].b;
}
const rel = (a, b) => Math.abs(a - b) / b;

export class BpmTracker {
  constructor({ agreeTol = 0.02, lockCount = 5, changeCount = 7, histMax = 40, minConf = 0.15 } = {}) {
    Object.assign(this, { agreeTol, lockCount, changeCount, histMax, minConf });
    this.reset();
  }
  reset() {
    this.locked = null; this.cand = []; this.hist = []; this.pending = [];
    this.status = 'searching'; this.previous = null; this.lastConf = 0;
  }
  // Pause (Stille) -> neu einrasten, letzten Wert merken
  pause() { if (this.locked) this.previous = this.locked; this.locked = null; this.cand = []; this.hist = []; this.pending = []; this.status = 'pause'; }

  _consistent(list) {
    const ref = list[0];
    const folded = list.map((b) => { for (const f of [1, 2, 0.5]) if (rel(b * f, ref) < this.agreeTol * 2) return b * f; return b; });
    const m = median(folded);
    return folded.every((b) => rel(b, m) < this.agreeTol) ? m : null;
  }

  update(est) {
    if (!est) return this.state();
    this.lastConf = est.conf;
    if (est.conf < this.minConf) return this.state();
    let b = est.bpm;
    if (this.locked) {
      // Oktav-Faltung: halbes/doppeltes Tempo zählt als "gleich"
      let agree = false;
      for (const f of [1, 2, 0.5]) if (rel(b * f, this.locked) < this.agreeTol * 1.5) { b = b * f; agree = true; break; }
      if (agree) {
        this.hist.push({ b, w: est.conf }); if (this.hist.length > this.histMax) this.hist.shift();
        this.locked = weightedMedian(this.hist);
        this.pending = [];
        if (this.status !== 'changed' || this.hist.length > 6) this.status = 'locked';
      } else {
        this.pending.push(b);
        if (this.pending.length > this.changeCount) this.pending.shift();
        if (this.pending.length === this.changeCount) {
          const m = this._consistent(this.pending);
          if (m) {
            this.previous = this.locked; this.locked = m;
            this.hist = this.pending.map((v) => ({ b: v, w: 1 })); this.pending = [];
            this.status = 'changed';
          }
        }
      }
    } else {
      this.cand.push(b); if (this.cand.length > this.lockCount) this.cand.shift();
      if (this.cand.length === this.lockCount) {
        const m = this._consistent(this.cand);
        if (m) { this.locked = m; this.hist = this.cand.map((v) => ({ b: v, w: 1 })); this.status = 'locked'; }
      } else this.status = 'searching';
    }
    return this.state();
  }
  state() {
    return {
      locked: this.locked, status: this.status, previous: this.previous, conf: this.lastConf,
      progress: this.locked ? 1 : this.cand.length / this.lockCount,
      tentative: this.cand.length ? this.cand[this.cand.length - 1] : null,
      changing: this.pending.length / this.changeCount,
    };
  }
}

// ---------- Tap-Tempo (Regressionsgerade statt Mittelwert) ----------
export class TapTempo {
  constructor({ resetMs = 2000, maxTaps = 24 } = {}) { this.resetMs = resetMs; this.maxTaps = maxTaps; this.taps = []; }
  reset() { this.taps = []; }
  tap(t) {
    const T = this.taps;
    if (T.length && t - T[T.length - 1] > this.resetMs) T.length = 0;
    if (T.length >= 3) {
      const iv = []; for (let i = 1; i < T.length; i++) iv.push(T[i] - T[i - 1]);
      const m = median(iv), d = t - T[T.length - 1];
      if (Math.abs(d - m) / m > 0.4) T.length = 0; // Ausreisser -> neu beginnen
    }
    T.push(t); if (T.length > this.maxTaps) T.shift();
    return this.value();
  }
  value() {
    const T = this.taps, n = T.length;
    if (n < 2) return { bpm: null, count: n };
    // Least squares: t_i = a + i*period
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sx += i; sy += T[i]; sxx += i * i; sxy += i * T[i]; }
    const period = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    return { bpm: 60000 / period, count: n };
  }
}

// ---------- Beat-Phase (für den Takt-Blinker) ----------
// Gibt zurück, wie viele Frames seit dem letzten Schlag vergangen sind.
export function beatPhase(env, fr, bpm, seconds = 4) {
  const P = (fr * 60) / bpm, N = env.length, span = Math.min(N, Math.round(seconds * fr));
  if (span < P * 2) return null;
  let best = 0, bestS = -1;
  for (let phi = 0; phi < Math.floor(P); phi++) {
    let s = 0;
    for (let k = 0; ; k++) {
      const idx = Math.round(N - 1 - phi - k * P);
      if (idx < N - span) break;
      s += env[idx] + 0.5 * (env[idx - 1] || 0) + 0.5 * (env[idx + 1] || 0);
    }
    if (s > bestS) { bestS = s; best = phi; }
  }
  return best;
}
