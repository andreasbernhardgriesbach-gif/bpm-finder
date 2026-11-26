import { OnsetDetector, estimateTempo, BpmTracker, TapTempo, beatPhase } from './bpm-core.js';

const VERSION = '0.1.0';
const $ = (id) => document.getElementById(id);
$('ver').textContent = 'v' + VERSION;

// ---------- Einstellungen ----------
const DEFAULTS = { minBpm: 40, maxBpm: 180, wake: false, broken: false, change: true, pitch: 0 };
const load = (k, d) => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) || '{}') }; } catch { return { ...d }; } };
const settings = load('bpm.settings', DEFAULTS);
const saveSettings = () => { try { localStorage.setItem('bpm.settings', JSON.stringify(settings)); } catch {} };

const PRESETS = [
  ['Alles', 40, 180], ['Hip-Hop', 70, 110], ['Broken/Jazz', 85, 135], ['House', 112, 132],
  ['Techno', 125, 150], ['DnB', 160, 180], ['Downtempo', 60, 100],
];

// ---------- Zustand ----------
let ctx, stream, node, det, analysisTimer;
let env = [];               // Onset-Hüllkurve
let envMax = 0;
let tracker = new BpmTracker();
const tapper = new TapTempo();
let factor = 1;             // ÷2 / ×2
let guide = null;           // Tap-Führung
let lastEst = null;
let level = 0, silentSince = null, wasSilent = false;
let nextBeat = null, beatPeriod = null;

// ---------- Audio ----------
async function startAudio() {
  if (!navigator.mediaDevices?.getUserMedia) { msg('Mikrofon nicht verfügbar (HTTPS nötig).'); return false; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (e) { msg('Kein Mikrofon-Zugriff: ' + e.message); return false; }
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.resume();
  const src = ctx.createMediaStreamSource(stream);
  det = new OnsetDetector(ctx.sampleRate);
  envMax = Math.ceil(det.frameRate * 20);
  env = [];
  const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
  if (ctx.audioWorklet) {
    await ctx.audioWorklet.addModule('js/mic-worklet.js');
    node = new AudioWorkletNode(ctx, 'mic-tap');
    node.port.onmessage = (e) => onSamples(e.data);
  } else {
    node = ctx.createScriptProcessor(2048, 1, 1);
    node.onaudioprocess = (e) => onSamples(e.inputBuffer.getChannelData(0));
  }
  src.connect(node); node.connect(sink);
  analysisTimer = setInterval(analyse, 500);
  return true;
}
function stopAudio() {
  clearInterval(analysisTimer);
  try { node?.disconnect(); } catch {}
  stream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  ctx = stream = node = null;
}

function onSamples(buf) {
  const frames = det.process(buf);
  for (const f of frames) {
    env.push(f.onset);
    level = level * 0.95 + f.rms * 0.05;
  }
  if (env.length > envMax) env.splice(0, env.length - envMax);
}

// ---------- Analyse ----------
function analyse() {
  const fr = det.frameRate;
  const db = 20 * Math.log10(level + 1e-9);
  $('levelBar').style.width = Math.max(0, Math.min(100, (db + 70) * 1.6)) + '%';

  // Stille -> Pause (Songwechsel bei Platten)
  const now = performance.now();
  if (db < -52) {
    silentSince ??= now;
    if (now - silentSince > 1500 && !wasSilent) {
      wasSilent = true;
      if (settings.change) { tracker.pause(); env = []; guide = null; }
    }
  } else { silentSince = null; wasSilent = false; }

  const win = Math.round((settings.broken ? 14 : 10) * fr);
  if (env.length < fr * 5 || wasSilent) { render(); return; }
  const slice = env.slice(-win);
  lastEst = estimateTempo(slice, fr, {
    minBpm: settings.minBpm, maxBpm: settings.maxBpm, broken: settings.broken, guide,
  });
  if (!settings.change && tracker.locked) {
    // Songwechsel aus: nur noch verfeinern, nie springen
    tracker.changeCount = Infinity;
  } else tracker.changeCount = 7;
  tracker.update(lastEst);

  // Beat-Phase für Blinker
  const shown = tracker.locked ? tracker.locked * factor : null;
  if (shown) {
    const phi = beatPhase(env, fr, shown);
    if (phi != null) {
      beatPeriod = 60000 / shown;
      const latency = (2048 / ctx.sampleRate) * 1000 + 30;
      nextBeat = now - (phi / fr) * 1000 - latency + beatPeriod;
      while (nextBeat < now) nextBeat += beatPeriod;
    }
  } else nextBeat = null;
  render();
}

// ---------- Anzeige ----------
function fmt(b) {
  const s = b.toFixed(1).split('.');
  return `${s[0]}<span class="dec">.${s[1]}</span>`;
}
function currentBpm() {
  if (ctx && tracker.locked) return { bpm: tracker.locked * factor, src: 'auto' };
  const t = tapper.value();
  if (t.bpm && t.count >= 4) return { bpm: t.bpm * factor, src: 'tap' };
  return null;
}
function render() {
  const st = tracker.state();
  const el = $('bpm'), s = $('status');
  const cur = currentBpm();
  s.className = '';
  if (ctx) {
    if (st.locked) {
      el.innerHTML = fmt(st.locked * factor); el.className = '';
      if (st.status === 'changed') { s.textContent = `Songwechsel erkannt (vorher ${(st.previous * factor).toFixed(1)})`; s.className = 'changed'; }
      else { s.textContent = guide ? 'Gelockt · Tap-geführt' : 'Gelockt'; s.className = 'locked'; }
      if (st.changing > 0.4) s.textContent += ' · neues Tempo?';
    } else if (st.status === 'pause') {
      el.innerHTML = st.previous ? fmt(st.previous * factor) : '–'; el.className = 'tentative';
      s.textContent = 'Pause – warte auf Musik';
    } else {
      el.innerHTML = st.tentative ? fmt(st.tentative * factor) : '–'; el.className = 'tentative';
      s.textContent = env.length < det.frameRate * 5 ? 'Höre zu …' : `Suche … ${Math.round(st.progress * 5)}/5`;
    }
  } else if (cur) {
    el.innerHTML = fmt(cur.bpm); el.className = ''; s.textContent = 'Tap';
  }
  $('confBar').style.width = Math.round((lastEst?.conf || 0) * 100) + '%';
  $('factor').textContent = factor === 1 ? '' : factor > 1 ? '×' + factor : '÷' + 1 / factor;
  const pitch = Number(settings.pitch) || 0;
  $('orig').textContent = cur && pitch ? `Original (Pitch 0): ${(cur.bpm / (1 + pitch / 100)).toFixed(1)}` : '';
  // Alternativen
  const alts = $('alts'); alts.innerHTML = '';
  if (ctx && lastEst?.candidates?.length > 1 && st.locked) {
    const others = lastEst.candidates.filter((c) => Math.abs(c.bpm - st.locked) / st.locked > 0.03).slice(0, 2);
    if (others.length) {
      alts.append('Alternativen: ');
      for (const c of others) {
        const b = document.createElement('button'); b.textContent = (c.bpm * factor).toFixed(1);
        b.onclick = () => { guide = c.bpm; tracker.reset(); msg('Suche um ' + c.bpm.toFixed(1)); };
        alts.append(b);
      }
    }
  }
}
function beatLoop() {
  const now = performance.now();
  if (nextBeat && beatPeriod && now >= nextBeat) {
    $('beat').classList.add('on'); setTimeout(() => $('beat').classList.remove('on'), 90);
    nextBeat += beatPeriod;
  }
  requestAnimationFrame(beatLoop);
}
requestAnimationFrame(beatLoop);

let msgT;
function msg(t) { $('msg').textContent = t; clearTimeout(msgT); msgT = setTimeout(() => ($('msg').textContent = ''), 4000); }

// ---------- Buttons ----------
$('autoBtn').onclick = async () => {
  if (ctx) { stopAudio(); $('autoBtn').classList.remove('on'); $('autoBtn').textContent = 'AUTO'; render(); return; }
  tracker.reset(); lastEst = null;
  if (await startAudio()) { $('autoBtn').classList.add('on'); $('autoBtn').textContent = 'AUTO ● hört zu'; }
  if (settings.wake) setWake(true);
};
const tapBtn = $('tapBtn');
tapBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const v = tapper.tap(performance.now());
  $('tapInfo').textContent = v.bpm ? `Tap: ${(v.bpm * factor).toFixed(1)} BPM (${v.count} Taps)` : 'weiter tappen …';
  if (navigator.vibrate) navigator.vibrate(8);
  render();
});
$('halfBtn').onclick = () => { factor = Math.max(0.25, factor / 2); render(); };
$('dblBtn').onclick = () => { factor = Math.min(4, factor * 2); render(); };
$('guideBtn').onclick = () => {
  const t = tapper.value();
  if (!t.bpm || t.count < 4) { msg('Erst mind. 4× tappen'); return; }
  guide = t.bpm; tracker.reset(); factor = 1;
  msg(`Auto sucht jetzt um ${guide.toFixed(1)} ±6 %`);
  render();
};
$('resetBtn').onclick = () => { tracker.reset(); tapper.reset(); guide = null; factor = 1; lastEst = null; env = []; $('tapInfo').textContent = ''; render(); };

// ---------- Bildschirm an (Wake Lock) ----------
let wakeLock = null;
async function setWake(on) {
  if (on) {
    if (!('wakeLock' in navigator)) { msg('«Bildschirm an» wird von diesem Browser nicht unterstützt'); return; }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { msg('Bildschirm an fehlgeschlagen: ' + e.message); }
  } else { await wakeLock?.release(); wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && settings.wake && !wakeLock) setWake(true);
});

// ---------- Einstellungen binden ----------
function bindSettings() {
  $('wakeChk').checked = settings.wake; $('brokenChk').checked = settings.broken; $('changeChk').checked = settings.change;
  $('minBpm').value = settings.minBpm; $('maxBpm').value = settings.maxBpm; $('pitch').value = settings.pitch || '';
  $('wakeChk').onchange = (e) => { settings.wake = e.target.checked; saveSettings(); setWake(settings.wake); };
  $('brokenChk').onchange = (e) => { settings.broken = e.target.checked; saveSettings(); tracker.reset(); };
  $('changeChk').onchange = (e) => { settings.change = e.target.checked; saveSettings(); };
  const rangeChange = () => {
    let a = Number($('minBpm').value), b = Number($('maxBpm').value);
    a = Math.max(30, Math.min(250, a || 40)); b = Math.max(a + 5, Math.min(300, b || 180));
    settings.minBpm = a; settings.maxBpm = b; $('minBpm').value = a; $('maxBpm').value = b;
    saveSettings(); tracker.reset(); guide = null;
  };
  $('minBpm').onchange = rangeChange; $('maxBpm').onchange = rangeChange;
  $('pitch').oninput = (e) => { settings.pitch = Number(e.target.value) || 0; saveSettings(); render(); };
  const chips = $('presets');
  for (const [name, a, b] of PRESETS) {
    const btn = document.createElement('button'); btn.textContent = `${name} ${a}–${b}`;
    btn.onclick = () => { $('minBpm').value = a; $('maxBpm').value = b; rangeChange(); msg(`Bereich ${a}–${b}`); };
    chips.append(btn);
  }
  if (settings.wake) setWake(true);
}
bindSettings();

// ---------- Plattenliste ----------
const LOGKEY = 'bpm.log';
const getLog = () => { try { return JSON.parse(localStorage.getItem(LOGKEY) || '[]'); } catch { return []; } };
const setLog = (l) => { try { localStorage.setItem(LOGKEY, JSON.stringify(l)); } catch { msg('Speichern fehlgeschlagen'); } };
function renderLog() {
  const ul = $('log'); ul.innerHTML = '';
  for (const e of getLog().slice().reverse()) {
    const li = document.createElement('li');
    li.innerHTML = `<span><b>${Number(e.bpm).toFixed(1)}</b> ${esc(e.artist)} – ${esc(e.title)} ${e.track ? '<small>' + esc(e.track) + '</small>' : ''}<br><small>${esc(e.note || '')} ${e.src ? '· ' + e.src : ''}</small></span>`;
    const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Löschen';
    del.onclick = () => { if (confirmDel(e)) { setLog(getLog().filter((x) => x.id !== e.id)); renderLog(); } };
    li.append(del); ul.append(li);
  }
}
let delArm = null;
function confirmDel(e) { if (delArm === e.id) { delArm = null; return true; } delArm = e.id; msg('Nochmals ✕ tippen zum Löschen'); return false; }
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('takeBtn').onclick = () => {
  const c = currentBpm(); if (!c) { msg('Noch kein Tempo'); return; }
  const pitch = Number(settings.pitch) || 0;
  $('fBpm').value = (c.bpm / (1 + pitch / 100)).toFixed(1);
  $('fBpm').dataset.src = c.src + (pitch ? ` (Pitch ${pitch}% korrigiert)` : '');
};
$('saveBtn').onclick = () => {
  const bpm = Number($('fBpm').value);
  if (!bpm) { msg('BPM fehlt'); return; }
  const l = getLog();
  l.push({ id: Date.now(), date: new Date().toISOString().slice(0, 10), artist: $('fArtist').value.trim(), title: $('fTitle').value.trim(),
    track: $('fTrack').value.trim(), bpm, note: $('fNote').value.trim(), src: $('fBpm').dataset.src || 'manuell' });
  setLog(l);
  for (const id of ['fTitle', 'fTrack', 'fBpm', 'fNote']) $(id).value = '';
  delete $('fBpm').dataset.src;
  renderLog(); msg('Gespeichert');
};
$('exportBtn').onclick = async () => {
  const rows = [['Datum', 'Artist', 'Titel', 'Track', 'BPM', 'Notiz', 'Quelle']];
  for (const e of getLog()) rows.push([e.date, e.artist, e.title, e.track, Number(e.bpm).toFixed(1), e.note, e.src]);
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const file = new File([csv], `bpm-liste-${new Date().toISOString().slice(0, 10)}.csv`, { type: 'text/csv' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'BPM-Liste' }); return; } catch {} }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
renderLog();
render();

// ---------- Offline ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
