// Sketch→Wave — CodePen-friendly, no external libs.
// Uses an AudioWorklet wavetable oscillator whose shape is derived from your sketch.
//
// Implementation notes:
// - Draw on the #sketch canvas; per-x samples are captured into a 2048-length table.
// - The table is normalized (toggleable), DC-offset corrected, and optionally smoothed.
// - AudioWorklet uses linear interpolation through the table at a rate set by 'frequency'.
//
// Best practices: resize-aware canvas, high-DPI drawing, start/stop/panic controls,
// no null element refs (DOMContentLoaded guarded), no location.reload().

(() => {
  'use strict';

  // --- DOM ---
  const $ = sel => document.querySelector(sel);
  const sketch = $('#sketch');
  const wavePreview = $('#wavePreview');

  const startBtn = $('#startBtn');
  const stopBtn = $('#stopBtn');
  const panicBtn = $('#panicBtn');
  const clearBtn = $('#clearBtn');
  const smoothBtn = $('#smoothBtn');
  const invertBtn = $('#invertBtn');

  const liveUpdateChk = $('#liveUpdate');
  const normalizeChk = $('#normalize');
  const seedSelect = $('#seedSelect');

  const freqSlider = $('#freq');
  const gainSlider = $('#gain');
  const smoothSlider = $('#smooth');
  const freqVal = $('#freqVal');
  const gainVal = $('#gainVal');
  const smoothVal = $('#smoothVal');
  const ctxStateEl = $('#ctxState');

  if (!sketch || !wavePreview || !startBtn) {
    console.error('Init error: missing DOM nodes.');
    return;
  }

  // --- Canvas setup ---
  let dpr = Math.max(1, window.devicePixelRatio || 1);
  let sketchCtx = sketch.getContext('2d');
  let previewCtx = wavePreview.getContext('2d');
  const TABLE_SIZE = 2048;

  // Internal table the synth reads
  let table = new Float32Array(TABLE_SIZE);
  // Live editable sketch table (pre-smoothing/normalization)
  let sketchTable = new Float32Array(TABLE_SIZE);

  // Drawing state
  let drawing = false;
  let lastPt = null;
  let rafPending = false;

  function sizeCanvasToDisplay(canvas, cssHeight) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width));
    const h = cssHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.height = h + 'px';
  }

  function drawGrid(ctx, w, h) {
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0,0,w,h);
    // Background
    // (filled via CSS; here we only overlay axis lines)
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    // Midline
    ctx.beginPath();
    ctx.moveTo(0, h/2);
    ctx.lineTo(w, h/2);
    ctx.stroke();
    // Vertical markers every ~40px
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    for (let x=0; x<w; x+=40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.restore();
  }

  function redrawSketch() {
    const w = Math.floor(sketch.width / dpr);
    const h = Math.floor(sketch.height / dpr);
    drawGrid(sketchCtx, w, h);

    // draw current sketch path as line from table (for clarity even when not actively drawing)
    sketchCtx.save();
    sketchCtx.scale(dpr, dpr);
    sketchCtx.lineWidth = 2;
    sketchCtx.strokeStyle = '#6fd1ff';
    sketchCtx.beginPath();
    for (let i=0;i<TABLE_SIZE;i++) {
      const x = (i / (TABLE_SIZE-1)) * w;
      const amp = sketchTable[i]; // -1..1
      const y = (1 - (amp+1)/2) * h;
      if (i===0) sketchCtx.moveTo(x, y);
      else sketchCtx.lineTo(x, y);
    }
    sketchCtx.stroke();
    sketchCtx.restore();
  }

  function drawPreview() {
    const w = Math.floor(wavePreview.width / dpr);
    const h = Math.floor(wavePreview.height / dpr);
    previewCtx.save();
    previewCtx.scale(dpr, dpr);
    previewCtx.clearRect(0,0,w,h);
    previewCtx.fillStyle = '#0e141f';
    previewCtx.fillRect(0,0,w,h);
    // axis
    previewCtx.strokeStyle = 'rgba(255,255,255,0.08)';
    previewCtx.beginPath();
    previewCtx.moveTo(0, h/2); previewCtx.lineTo(w, h/2); previewCtx.stroke();

    // waveform
    previewCtx.strokeStyle = '#ffd166';
    previewCtx.lineWidth = 2;
    previewCtx.beginPath();
    for (let i=0;i<TABLE_SIZE;i++) {
      const x = (i / (TABLE_SIZE-1)) * w;
      const amp = table[i];
      const y = (1 - (amp+1)/2) * h;
      if (i===0) previewCtx.moveTo(x, y);
      else previewCtx.lineTo(x, y);
    }
    previewCtx.stroke();
    previewCtx.restore();
  }

  function scheduleRedraw() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      redrawSketch();
      drawPreview();
    });
  }

  function resampleFromPointerSegment(x0,y0,x1,y1) {
    // Convert segment in canvas pixels to TABLE_SIZE index writes
    const rect = sketch.getBoundingClientRect();
    const w = Math.floor(sketch.width / dpr);
    const h = Math.floor(sketch.height / dpr);
    // scale pointer coords (already in CSS pixels)
    const clamp = (v,min,max)=>Math.min(max,Math.max(min,v));
    const steps = Math.max(2, Math.ceil(Math.hypot(x1-x0,y1-y0)));
    for (let s=0; s<=steps; s++) {
      const t = s/steps;
      const x = x0 + (x1-x0)*t;
      const y = x0===x1 && y0===y1 ? y0 : (y0 + (y1-y0)*t);
      const xn = clamp(x, 0, w-1) / (w-1);
      const yn = clamp(y, 0, h-1) / (h-1);
      const idx = Math.round(xn * (TABLE_SIZE-1));
      const amp = 1 - 2*yn; // top=+1, bottom=-1
      // Blend towards amp for nicer strokes
      sketchTable[idx] = (sketchTable[idx]*0.4) + (amp*0.6);
    }
  }

  function smoothTable(arr, amt){
    if (amt <= 0) return arr;
    const out = new Float32Array(arr.length);
    const a = Math.min(0.499, amt*0.45 + 0.02); // EMA smoothing factor
    let prev = arr[0];
    for (let i=0;i<arr.length;i++){
      prev = prev + a*(arr[i]-prev);
      out[i] = prev;
    }
    // two-pass (forward/back) to reduce lag
    let next = out[out.length-1];
    for (let i=out.length-1;i>=0;i--){
      next = next + a*(out[i]-next);
      out[i] = next;
    }
    return out;
  }

  function normalizeTable(arr){
    let max = 0, sum = 0;
    for (let i=0;i<arr.length;i++){ const v = arr[i]; sum += v; max = Math.max(max, Math.abs(v)); }
    // DC offset removal
    const mean = sum / arr.length;
    const out = new Float32Array(arr.length);
    if (max < 1e-5){
      out.fill(0);
      return out;
    }
    const scale = 1 / max;
    for (let i=0;i<arr.length;i++){
      out[i] = (arr[i] - mean) * scale;
    }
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

  function clearSketch(){
    sketchTable.fill(0);
    applySketchToTable();
  }

  function invertSketch(){
    for (let i=0;i<sketchTable.length;i++){ sketchTable[i] = -sketchTable[i]; }
    applySketchToTable();
  }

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

  // --- Audio ---
  let ctx = null;
  let node = null;
  let started = false;

  const workletCode = `
    class WavetableOsc extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'frequency', defaultValue: 220, minValue: 0, maxValue: 20000, automationRate: 'a-rate' },
          { name: 'gain', defaultValue: 0.2, minValue: 0, maxValue: 1, automationRate: 'a-rate' }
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
          const s = this.table[i0] + (this.table[i1]-this.table[i0]) * frac;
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
    // initial push
    pushTableToAudio();
    updateParams();
  }

  function pushTableToAudio(){
    if (node && node.port) {
      // clone to transfer
      node.port.postMessage({ type:'table', table });
    }
  }

  function updateParams(){
    if (!node) return;
    const freq = parseFloat(freqSlider.value);
    const gain = parseFloat(gainSlider.value);
    node.parameters.get('frequency').setValueAtTime(freq, ctx.currentTime);
    node.parameters.get('gain').setValueAtTime(gain, ctx.currentTime);
    freqVal.textContent = `${freq} Hz`;
    gainVal.textContent = gain.toFixed(2);
    smoothVal.textContent = parseFloat(smoothSlider.value).toFixed(2);
  }

  async function startAudio(){
    await ensureAudio();
    await ctx.resume();
    started = true;
    ctxStateEl.textContent = 'running';
  }

  async function stopAudio(){
    if (!ctx) return;
    await ctx.suspend();
    started = false;
    ctxStateEl.textContent = 'stopped';
  }

  async function panicAudio(){
    if (ctx) {
      try { await ctx.close(); } catch(e){ console.warn(e); }
    }
    ctx = null; node = null; started = false;
    ctxStateEl.textContent = 'reset';
    await ensureAudio();
  }

  // --- Events ---
  function getCanvasXY(ev){
    const rect = sketch.getBoundingClientRect();
    const x = (ev.clientX - rect.left);
    const y = (ev.clientY - rect.top);
    return { x, y };
  }

  function onPointerDown(ev){
    ev.preventDefault();
    sketch.setPointerCapture(ev.pointerId);
    drawing = true;
    const {x, y} = getCanvasXY(ev);
    lastPt = {x,y};
    resampleFromPointerSegment(x,y,x,y);
    if (liveUpdateChk.checked) applySketchToTable();
    scheduleRedraw();
  }
  function onPointerMove(ev){
    if (!drawing) return;
    const {x, y} = getCanvasXY(ev);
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

  function onResize(){
    dpr = Math.max(1, window.devicePixelRatio || 1);
    sizeCanvasToDisplay(sketch, 260);
    sizeCanvasToDisplay(wavePreview, 100);
    scheduleRedraw();
  }

  // --- Init ---
  function init(){
    // Size canvases and seed a sine wave
    onResize();
    seed('sine');

    // Pointer events
    sketch.addEventListener('pointerdown', onPointerDown);
    sketch.addEventListener('pointermove', onPointerMove);
    sketch.addEventListener('pointerup', onPointerUp);
    sketch.addEventListener('pointercancel', onPointerUp);
    sketch.addEventListener('pointerleave', onPointerUp);

    // Controls
    startBtn.addEventListener('click', startAudio);
    stopBtn.addEventListener('click', stopAudio);
    panicBtn.addEventListener('click', panicAudio);

    clearBtn.addEventListener('click', () => { clearSketch(); });
    smoothBtn.addEventListener('click', () => { applySketchToTable(); });
    invertBtn.addEventListener('click', () => { invertSketch(); });

    freqSlider.addEventListener('input', updateParams);
    gainSlider.addEventListener('input', updateParams);
    smoothSlider.addEventListener('input', () => { updateParams(); if (liveUpdateChk.checked) applySketchToTable(); });

    seedSelect.addEventListener('change', () => { seed(seedSelect.value); });

    window.addEventListener('resize', onResize);

    // initial audio creation postponed until Start pressed
    ctxStateEl.textContent = 'stopped';
    scheduleRedraw();
  }

  window.addEventListener('load', init);
})();