// Sketch→Wave (Educational Edition)
// Adds:
// 1) Harmonics Spectrum (DFT of your single-cycle) with adjustable number of bars
// 2) Ear Training: Solo a chosen harmonic (0=off).
// 3) Save/Load: Export CSV/JSON/WAV (1 s loop), Import CSV to restore cycle.
//
// CodePen-friendly, no external libs.

(() => {
  'use strict';

  const $ = sel => document.querySelector(sel);
  // DOM
  const sketch = $('#sketch');
  const wavePreview = $('#wavePreview');
  const spectrum = $('#spectrum');

  const startBtn = $('#startBtn');
  const stopBtn = $('#stopBtn');
  const panicBtn = $('#panicBtn');
  const clearBtn = $('#clearBtn');
  const smoothBtn = $('#smoothBtn');
  const invertBtn = $('#invertBtn');
  const exportCSVBtn = $('#exportCSV');
  const exportJSONBtn = $('#exportJSON');
  const exportWAVBtn = $('#exportWAV');
  const importCSVInput = $('#importCSV');

  const liveUpdateChk = $('#liveUpdate');
  const normalizeChk = $('#normalize');
  const seedSelect = $('#seedSelect');

  const showHarmonics = $('#showHarmonics');
  const showHarmonicsVal = $('#showHarmonicsVal');
  const soloHarm = $('#soloHarm');
  const soloHarmVal = $('#soloHarmVal');
  const soloLevel = $('#soloLevel');
  const soloLevelVal = $('#soloLevelVal');

  const freqSlider = $('#freq');
  const gainSlider = $('#gain');
  const smoothSlider = $('#smooth');
  const freqVal = $('#freqVal');
  const gainVal = $('#gainVal');
  const smoothVal = $('#smoothVal');
  const ctxStateEl = $('#ctxState');

  if (!sketch || !wavePreview || !spectrum) {
    console.error('Init error: missing DOM nodes.');
    return;
  }

  // Canvas
  let dpr = Math.max(1, window.devicePixelRatio || 1);
  let sketchCtx = sketch.getContext('2d');
  let previewCtx = wavePreview.getContext('2d');
  let spectrumCtx = spectrum.getContext('2d');
  const TABLE_SIZE = 2048;

  // Tables
  let table = new Float32Array(TABLE_SIZE);        // playable table (post-process)
  let sketchTable = new Float32Array(TABLE_SIZE);  // raw table from drawing

  // Drawing state
  let drawing = false;
  let lastPt = null;
  let rafPending = false;

  // Audio
  let ctx = null;
  let node = null;
  let started = false;
  let currentSolo = 0; // 0=off

  // Worklet: wavetable oscillator with optional harmonic-solo override
  const workletCode = `
    class WavetableOsc extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'frequency', defaultValue: 220, minValue: 0, maxValue: 20000, automationRate: 'a-rate' },
          { name: 'gain', defaultValue: 0.2, minValue: 0, maxValue: 1, automationRate: 'a-rate' },
          { name: 'soloHarm', defaultValue: 0, minValue: 0, maxValue: 64, automationRate: 'k-rate' },
          { name: 'soloLevel', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
        ];
      }
      constructor(){
        super();
        this.table = new Float32Array([0]);
        this.len = 1;
        this.phase = 0;
        this.port.onmessage = (e) => {
          if (e.data && e.data.type === 'table') {
            this.table = e.data.table;
            this.len = this.table.length|0;
            if (this.len <= 0) { this.len = 1; this.table = new Float32Array([0]); }
          }
        };
      }
      process(inputs, outputs, parameters){
        const out = outputs[0];
        const L = out[0];
        const R = out[1] || out[0];
        const freq = parameters.frequency;
        const gain = parameters.gain;
        const soloHarm = parameters.soloHarm[0]|0;
        const soloLevel = parameters.soloLevel[0];
        const n = L.length;
        const len = this.len|0;
        if (len <= 0) { for (let i=0;i<n;i++){ L[i]=R[i]=0; } return true; }

        for (let i=0;i<n;i++){
          const f = freq.length > 1 ? freq[i] : freq[0];
          const g = gain.length > 1 ? gain[i] : gain[0];
          const inc = (f * len) / sampleRate;
          const idx = this.phase % len;
          const i0 = idx|0;
          const i1 = (i0+1) % len;
          const frac = idx - i0;
          // Base table sample
          let s = this.table[i0] + (this.table[i1]-this.table[i0]) * frac;

          // Optional harmonic solo: add a pure sine at harmonic k (k=1..)
          if (soloHarm > 0) {
            // Generate phase for harmonic directly from phase proportion:
            const cyclePos = (idx / len) + frac / len; // 0..1
            const k = soloHarm;
            const sine = Math.sin(2 * Math.PI * k * cyclePos);
            s = (1.0 - soloLevel) * s + soloLevel * sine;
          }

          const sample = s * g;
          L[i] = sample;
          if (R !== L) R[i] = sample;
          this.phase += inc;
          if (this.phase >= len) this.phase -= len;
          if (this.phase < 0) this.phase += len;
        }
        return true;
      }
    }
    registerProcessor('wavetable-osc', WavetableOsc);
  `;

  async function ensureAudio(){
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const blob = new Blob([workletCode], {type: 'application/javascript'});
    const url = URL.createObjectURL(blob);
    await ctx.audioWorklet.addModule(url);
    node = new AudioWorkletNode(ctx, 'wavetable-osc', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(ctx.destination);
    pushTableToAudio();
    updateParams();
    updateSoloParams();
  }

  function pushTableToAudio(){
    if (node && node.port) node.port.postMessage({ type:'table', table });
  }
  function setParam(name, value){
    if (!node || !ctx) return;
    const p = node.parameters.get(name);
    if (!p) return;
    p.setValueAtTime(value, ctx.currentTime);
  }
  function updateParams(){
    if (!node || !ctx) return;
    const freq = parseFloat(freqSlider.value);
    const gain = parseFloat(gainSlider.value);
    setParam('frequency', freq);
    setParam('gain', gain);
    freqVal.textContent = `${freq} Hz`;
    gainVal.textContent = gain.toFixed(2);
    smoothVal.textContent = parseFloat(smoothSlider.value).toFixed(2);
  }
  function updateSoloParams(){
    setParam('soloHarm', parseInt(soloHarm.value,10));
    setParam('soloLevel', parseFloat(soloLevel.value));
    soloHarmVal.textContent = soloHarm.value;
    soloLevelVal.textContent = parseFloat(soloLevel.value).toFixed(2);
  }

  async function startAudio(){ await ensureAudio(); await ctx.resume(); started = true; ctxStateEl.textContent = 'running'; }
  async function stopAudio(){ if (!ctx) return; await ctx.suspend(); started = false; ctxStateEl.textContent = 'stopped'; }
  async function panicAudio(){
    if (ctx) { try { await ctx.close(); } catch(e){ console.warn(e); } }
    ctx = null; node = null; started = false;
    ctxStateEl.textContent = 'reset';
    await ensureAudio();
  }

  // Resizing
  function sizeCanvasToDisplay(canvas, cssHeight) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = cssHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.height = h + 'px';
  }
  function onResize(){
    dpr = Math.max(1, window.devicePixelRatio || 1);
    sizeCanvasToDisplay(sketch, 260);
    sizeCanvasToDisplay(wavePreview, 100);
    sizeCanvasToDisplay(spectrum, 140);
    scheduleRedraw();
  }

  // Drawing + resampling into single-cycle
  function drawGrid(ctx, w, h) {
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, h/2); ctx.lineTo(w, h/2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    for (let x=0;x<w;x+=40){ ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke(); }
    ctx.restore();
  }
  function redrawSketch() {
    const w = Math.floor(sketch.width / dpr);
    const h = Math.floor(sketch.height / dpr);
    drawGrid(sketchCtx, w, h);
    sketchCtx.save(); sketchCtx.scale(dpr, dpr);
    sketchCtx.lineWidth = 2; sketchCtx.strokeStyle = '#6fd1ff';
    sketchCtx.beginPath();
    for (let i=0;i<TABLE_SIZE;i++) {
      const x = (i / (TABLE_SIZE-1)) * w;
      const amp = sketchTable[i];
      const y = (1 - (amp+1)/2) * h;
      if (i===0) sketchCtx.moveTo(x, y);
      else sketchCtx.lineTo(x, y);
    }
    sketchCtx.stroke(); sketchCtx.restore();
  }
  function drawPreview() {
    const w = Math.floor(wavePreview.width / dpr);
    const h = Math.floor(wavePreview.height / dpr);
    previewCtx.save(); previewCtx.scale(dpr, dpr);
    previewCtx.clearRect(0,0,w,h);
    previewCtx.fillStyle = '#0e141f'; previewCtx.fillRect(0,0,w,h);
    previewCtx.strokeStyle = 'rgba(255,255,255,0.08)';
    previewCtx.beginPath(); previewCtx.moveTo(0,h/2); previewCtx.lineTo(w,h/2); previewCtx.stroke();
    previewCtx.strokeStyle = '#ffd166'; previewCtx.lineWidth = 2;
    previewCtx.beginPath();
    for (let i=0;i<TABLE_SIZE;i++) {
      const x = (i / (TABLE_SIZE-1)) * w;
      const amp = table[i];
      const y = (1 - (amp+1)/2) * h;
      if (i===0) previewCtx.moveTo(x, y);
      else previewCtx.lineTo(x, y);
    }
    previewCtx.stroke(); previewCtx.restore();
  }

  // Harmonics Spectrum (simple DFT magnitudes)
  function computeSpectrum(arr, bins){
    const N = arr.length;
    const M = Math.min(bins, Math.floor(N/2));
    const mags = new Float32Array(M);
    let mean = 0; for (let i=0;i<N;i++) mean += arr[i]; mean /= N;
    for (let k=1; k<=M; k++){
      let re = 0, im = 0;
      for (let n=0; n<N; n++){
        const phase = -2*Math.PI * k * n / N;
        const v = arr[n] - mean;
        re += v * Math.cos(phase);
        im += v * Math.sin(phase);
      }
      mags[k-1] = Math.sqrt(re*re + im*im) * (2/N);
    }
    return mags;
  }
  function drawSpectrum(){
    const w = Math.floor(spectrum.width / dpr);
    const h = Math.floor(spectrum.height / dpr);
    const bars = parseInt(showHarmonics.value,10);
    showHarmonicsVal.textContent = bars;
    const mags = computeSpectrum(table, bars);

    const max = Math.max(1e-6, ...mags);
    spectrumCtx.save(); spectrumCtx.scale(dpr, dpr);
    spectrumCtx.clearRect(0,0,w,h);
    spectrumCtx.fillStyle = '#0e141f'; spectrumCtx.fillRect(0,0,w,h);
    spectrumCtx.strokeStyle = 'rgba(255,255,255,0.08)';
    spectrumCtx.beginPath(); spectrumCtx.moveTo(0,h-0.5); spectrumCtx.lineTo(w,h-0.5); spectrumCtx.stroke();

    const pad = 6;
    const bw = (w - pad*2) / mags.length;
    for (let i=0;i<mags.length;i++){
      const v = mags[i] / max;
      const bh = Math.max(1, v * (h - 16));
      const x = pad + i*bw;
      const y = h - bh - 1;
      if ((i+1) === parseInt(soloHarm.value,10) && parseInt(soloHarm.value,10) > 0) {
        spectrumCtx.fillStyle = '#48e28f';
      } else {
        spectrumCtx.fillStyle = '#6fd1ff';
      }
      spectrumCtx.fillRect(x, y, Math.max(1, bw-2), bh);
    }
    spectrumCtx.fillStyle = '#9fb0cc';
    spectrumCtx.font = '11px ui-sans-serif, system-ui';
    for (let k=1;k<=mags.length;k+=Math.ceil(mags.length/8)){
      const x = pad + (k-1)*bw + bw/2;
      spectrumCtx.fillText(String(k), x-3, h-2);
    }
    spectrumCtx.restore();
  }

  function scheduleRedraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      redrawSketch();
      drawPreview();
      drawSpectrum();
    });
  }

  function resampleFromPointerSegment(x0,y0,x1,y1) {
    const w = Math.floor(sketch.width / dpr);
    const h = Math.floor(sketch.height / dpr);
    const clamp = (v,min,max)=>Math.min(max,Math.max(min,v));
    const steps = Math.max(2, Math.ceil(Math.hypot(x1-x0,y1-y0)));
    for (let s=0; s<=steps; s++) {
      const t = s/steps;
      const x = x0 + (x1-x0)*t;
      const y = x0===x1 && y0===y1 ? y0 : (y0 + (y1-y0)*t);
      const xn = clamp(x, 0, w-1) / (w-1);
      const yn = clamp(y, 0, h-1) / (h-1);
      const idx = Math.round(xn * (TABLE_SIZE-1));
      const amp = 1 - 2*yn;
      sketchTable[idx] = (sketchTable[idx]*0.4) + (amp*0.6);
    }
  }

  // Processing helpers
  function smoothTable(arr, amt){
    if (amt <= 0) return arr;
    const out = new Float32Array(arr.length);
    const a = Math.min(0.499, amt*0.45 + 0.02);
    let prev = arr[0];
    for (let i=0;i<arr.length;i++){ prev = prev + a*(arr[i]-prev); out[i] = prev; }
    let next = out[out.length-1];
    for (let i=out.length-1;i>=0;i--){ next = next + a*(out[i]-next); out[i] = next; }
    return out;
  }
  function normalizeTable(arr){
    let max = 0, sum = 0;
    for (let i=0;i<arr.length;i++){ const v = arr[i]; sum += v; max = Math.max(max, Math.abs(v)); }
    const mean = sum / arr.length;
    const out = new Float32Array(arr.length);
    if (max < 1e-5){ out.fill(0); return out; }
    const scale = 1 / max;
    for (let i=0;i<arr.length;i++){ out[i] = (arr[i] - mean) * scale; }
    return out;
  }
  function applySketchToTable(){
    const amt = parseFloat(smoothSlider.value);
    let working = sketchTable.slice(0);
    if (amt > 0) working = smoothTable(working, amt);
    if (normalizeChk.checked) working = normalizeTable(working);
    table = working;
    pushTableToAudio();
    scheduleRedraw();
  }
  function clearSketch(){ sketchTable.fill(0); applySketchToTable(); }
  function invertSketch(){ for (let i=0;i<sketchTable.length;i++) sketchTable[i] = -sketchTable[i]; applySketchToTable(); }
  function seed(type){
    const N = TABLE_SIZE;
    for (let i=0;i<N;i++){
      const t = i / N;
      let v = 0;
      switch(type){
        case 'sine': v = Math.sin(2*Math.PI*t); break;
        case 'triangle': v = 1 - 4*Math.abs(Math.round(t - 0.25) - (t - 0.25)); break;
        case 'saw': v = 2*(t - Math.floor(t+0.5)); break;
        case 'square': v = t < 0.5 ? 1 : -1; break;
        case 'flat': default: v = 0; break;
      }
      sketchTable[i] = v;
    }
    applySketchToTable();
  }

  // CSV/JSON/WAV I/O
  function downloadBlob(data, mime, filename){
    const blob = new Blob([data], {type: mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exportCSV(){
    const arr = Array.from(table).map(v => v.toFixed(6)).join('\n');
    downloadBlob(arr, 'text/csv', 'sketchwave_cycle.csv');
  }
  function exportJSON(){
    const obj = { table: Array.from(table) };
    downloadBlob(JSON.stringify(obj), 'application/json', 'sketchwave_cycle.json');
  }
  function exportWAV(){
    const sr = 44100, T = sr;
    const buf = new Float32Array(T);
    for (let i=0;i<T;i++){
      const p = (i / T) * table.length;
      const i0 = Math.floor(p) % table.length;
      const i1 = (i0+1) % table.length;
      const frac = p - Math.floor(p);
      const s = table[i0] + (table[i1]-table[i0]) * frac;
      buf[i] = Math.max(-1, Math.min(1, s * 0.8));
    }
    const wav = floatToWav16(buf, sr);
    downloadBlob(wav, 'audio/wav', 'sketchwave_1s.wav');
  }
  function floatToWav16(float32, sampleRate){
    const numFrames = float32.length;
    const blockAlign = 2;
    const byteRate = sampleRate * blockAlign;
    const dataSize = numFrames * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    writeAscii(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAscii(view, 8, 'WAVE');
    writeAscii(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeAscii(view, 36, 'data');
    view.setUint32(40, dataSize, true);
    let off = 44;
    for (let i=0;i<numFrames;i++){
      let s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
    return buffer;
  }
  function writeAscii(view, offset, str){ for (let i=0;i<str.length;i++) view.setUint8(offset+i, str.charCodeAt(i)); }

  function importCSVFile(file){
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const lines = String(reader.result).trim().split(/\r?\n/);
        if (lines.length < 16) throw new Error('Not enough samples');
        const arr = new Float32Array(TABLE_SIZE);
        for (let i=0;i<TABLE_SIZE;i++){
          const t = i / (TABLE_SIZE-1);
          const pos = t * (lines.length-1);
          const i0 = Math.floor(pos);
          const i1 = Math.min(lines.length-1, i0+1);
          const a = parseFloat(lines[i0]) || 0;
          const b = parseFloat(lines[i1]) || 0;
          const frac = pos - i0;
          arr[i] = a + (b-a)*frac;
        }
        sketchTable = arr;
        applySketchToTable();
      } catch (e){
        alert('Import failed: ' + e.message);
      }
    };
    reader.readAsText(file);
  }

  function getCanvasXY(ev){
    const rect = sketch.getBoundingClientRect();
    return { x: (ev.clientX - rect.left), y: (ev.clientY - rect.top) };
  }
  function onPointerDown(ev){
    ev.preventDefault();
    sketch.setPointerCapture(ev.pointerId);
    drawing = true;
    const {x,y} = getCanvasXY(ev);
    lastPt = {x,y};
    resampleFromPointerSegment(x,y,x,y);
    if (liveUpdateChk.checked) applySketchToTable();
    scheduleRedraw();
  }
  function onPointerMove(ev){
    if (!drawing) return;
    const {x,y} = getCanvasXY(ev);
    resampleFromPointerSegment(lastPt.x, lastPt.y, x, y);
    lastPt = {x,y};
    if (liveUpdateChk.checked) applySketchToTable();
    scheduleRedraw();
  }
  function onPointerUp(ev){
    if (!drawing) return;
    drawing = false;
    if (liveUpdateChk.checked) applySketchToTable();
    scheduleRedraw();
  }

  function init(){
    onResize();
    seed('sine');

    sketch.addEventListener('pointerdown', onPointerDown);
    sketch.addEventListener('pointermove', onPointerMove);
    sketch.addEventListener('pointerup', onPointerUp);
    sketch.addEventListener('pointercancel', onPointerUp);
    sketch.addEventListener('pointerleave', onPointerUp);

    startBtn.addEventListener('click', startAudio);
    stopBtn.addEventListener('click', stopAudio);
    panicBtn.addEventListener('click', panicAudio);

    clearBtn.addEventListener('click', clearSketch);
    smoothBtn.addEventListener('click', applySketchToTable);
    invertBtn.addEventListener('click', invertSketch);

    freqSlider.addEventListener('input', updateParams);
    gainSlider.addEventListener('input', updateParams);
    smoothSlider.addEventListener('input', () => { updateParams(); if (liveUpdateChk.checked) applySketchToTable(); });

    seedSelect.addEventListener('change', () => { seed(seedSelect.value); });

    showHarmonics.addEventListener('input', scheduleRedraw);
    soloHarm.addEventListener('input', () => { updateSoloParams(); scheduleRedraw(); });
    soloLevel.addEventListener('input', () => { updateSoloParams(); });

    exportCSVBtn.addEventListener('click', exportCSV);
    exportJSONBtn.addEventListener('click', exportJSON);
    exportWAVBtn.addEventListener('click', exportWAV);
    importCSVInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importCSVFile(file);
      e.target.value = '';
    });

    window.addEventListener('resize', onResize);

    ctxStateEl.textContent = 'stopped';
    scheduleRedraw();
  }

  window.addEventListener('load', init);
})();