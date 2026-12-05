/* =========================================================================
   LIVING ASCII / PIXEL PORTRAIT
   Pure vanilla JS + Canvas 2D. No dependencies, no build step.

   Pipeline
   1. Downsample the photo to a character grid (cols x rows)
   2. Tone-map it: local contrast + Sobel edges + S-curve + vignette
   3. Render every cell as an ASCII glyph / pixel / halftone dot
   4. Animate: decode-in intro, idle shimmer, pointer disturbance, shockwaves
   ========================================================================= */
(() => {
  'use strict';

  /* ---------- configuration ---------- */
  // Glyphs ordered from "empty" to "dense" so brightness maps to ink coverage.
  const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
  const L1 = RAMP.length - 1;

  // [ink on dark background, ink on light background]
  const TINTS = {
    white: ['#f2f2f2', '#0d0d0d'],
    green: ['#6dff9c', '#0a5a2a'],
    amber: ['#ffb347', '#7a3f00'],
    ice:   ['#8fd3ff', '#0a3d66'],
    rose:  ['#ff8fb1', '#7a1236'],
  };
  const BG = ['#050505', '#f3f0e8'];
  const CELL_ASPECT = { ascii: 0.55, pixel: 1, dots: 1 }; // width / height of a cell
  const CH = 10;                // cell height in world units (cell width = CH * aspect)
  const INTRO_SECONDS = 5.6;
  const MAX_ZOOM = 12;
  const MAX_RIPPLES = 5;
  const RIPPLE_LIFE = 2.0;

  const isSmall = Math.min(innerWidth, innerHeight) < 640;
  const S = {
    mode: 'ascii',
    cols: isSmall ? 110 : 150,
    contrast: 1.35,
    edges: 0.9,
    life: 0.6,
    tint: 'white',
    invert: false,
  };

  /* ---------- dom ---------- */
  const $ = (id) => document.getElementById(id);
  const canvas = $('stage');
  const ctx = canvas.getContext('2d', { alpha: false });
  const statusEl = $('status');
  const hintEl = $('hint');
  const panel = $('panel');

  /* ---------- state ---------- */
  let W = 0, H = 0, dpr = 1, fit = 1;
  let img = null;
  let cols = 0, rows = 0, cw = 0, ch = CH, gridW = 0, gridH = 0;
  let LUM, BLUR, EDGE, LO = 0, HI = 1;                // sampled data (grid resolution)
  let VE, THR;                        // per-cell display value + reveal threshold
  let atlas = null, aw = 0, ah = 0;   // glyph atlas (row 0 = ink, row 1 = hot)
  let introStart = 0, introT = 0, prog = 0, introDone = false;

  const cam = { x: 0, y: 0, z: 1 };
  const tgt = { x: 0, y: 0, z: 1 };
  const ptr = { x: -9999, y: -9999, on: false, energy: 0, lx: 0, ly: 0 };
  const ripples = [];

  /* ---------- helpers ---------- */
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  // Fast integer hash -> [0,1)
  function hash(n) {
    n = (n ^ 61) ^ (n >>> 16);
    n = (n + (n << 3)) | 0;
    n ^= n >>> 4;
    n = Math.imul(n, 0x27d4eb2d);
    n ^= n >>> 15;
    return (n >>> 0) / 4294967296;
  }

  const hotColor = () => (S.invert ? '#e4572e' : S.tint === 'white' ? '#d7ff3a' : '#ffffff');
  const inkColor = () => TINTS[S.tint][S.invert ? 1 : 0];
  const bgColor = () => BG[S.invert ? 1 : 0];

  /* =====================================================================
     1. SAMPLING
     ===================================================================== */
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    // horizontal
    for (let y = 0; y < h; y++) {
      let sum = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) sum += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / (2 * r + 1);
        sum += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
      }
    }
    // vertical
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / (2 * r + 1);
        sum += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    return out;
  }

  function sampleImage() {
    const aspect = CELL_ASPECT[S.mode];
    cols = S.cols;
    rows = Math.round(cols * (img.height / img.width) * aspect);
    cw = CH * aspect;
    gridW = cols * cw;
    gridH = rows * ch;

    // Two-step downscale keeps fine detail (hair strands, glasses) instead of aliasing.
    const big = document.createElement('canvas');
    big.width = cols * 4; big.height = rows * 4;
    const bctx = big.getContext('2d');
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(img, 0, 0, big.width, big.height);

    const small = document.createElement('canvas');
    small.width = cols; small.height = rows;
    const sctx = small.getContext('2d', { willReadFrequently: true });
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(big, 0, 0, cols, rows);
    const data = sctx.getImageData(0, 0, cols, rows).data;

    const n = cols * rows;
    LUM = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      LUM[i] = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
    }
    BLUR = boxBlur(LUM, cols, rows, Math.max(2, Math.round(cols / 28)));

    // Auto-levels: ignore the dimmest 26% (background / hair) and the top 0.5% so the face spans the full ramp.
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) hist[(LUM[i] * 255) | 0]++;
    let acc = 0; LO = 0; HI = 1;
    for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc >= n * 0.26) { LO = b / 255; break; } }
    acc = 0;
    for (let b = 255; b >= 0; b--) { acc += hist[b]; if (acc >= n * 0.005) { HI = b / 255; break; } }

    // Sobel edge magnitude
    EDGE = new Float32Array(n);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const xm = Math.max(0, x - 1), xp = Math.min(cols - 1, x + 1);
        const ym = Math.max(0, y - 1), yp = Math.min(rows - 1, y + 1);
        const a = LUM[ym * cols + xm], b = LUM[ym * cols + x], c = LUM[ym * cols + xp];
        const d = LUM[y * cols + xm],                           f = LUM[y * cols + xp];
        const g = LUM[yp * cols + xm], h = LUM[yp * cols + x], k = LUM[yp * cols + xp];
        const gx = (c + 2 * f + k) - (a + 2 * d + g);
        const gy = (g + 2 * h + k) - (a + 2 * b + c);
        EDGE[y * cols + x] = clamp(Math.hypot(gx, gy) * 0.6, 0, 1);
      }
    }

    // Reveal order for the intro: top -> bottom with noise, like the video.
    THR = new Float32Array(n);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        THR[y * cols + x] = (y / rows) * 0.72 + hash(y * 7919 + x * 104729 + 3) * 0.28;
      }
    }
    VE = new Float32Array(n);
    toneMap();
  }

  /* =====================================================================
     2. TONE MAPPING  (cheap: re-run when contrast / edges / invert change)
     ===================================================================== */
  function toneMap() {
    if (!LUM) return;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const l = LUM[i];
        const local = l + (l - BLUR[i]) * 1.5;          // local contrast = detail pops
        let v = 0.6 * local + 0.4 * l;
        v = (v - LO) / Math.max(0.2, HI - LO);           // auto-levels
        v += EDGE[i] * S.edges * 0.3 * (0.35 + v);       // edges add line work, mostly on lit areas
        v = (clamp(v, 0, 1.2) - 0.5) * S.contrast + 0.5;
        v = Math.pow(clamp(v, 0, 1), 1.2);               // gamma: keep gradation inside the face
        v = smooth(0.04, 0.96, v);
        if (S.invert) v = 1 - v;                         // dark-on-light: ink follows darkness
        const dx = (x / cols - 0.5) * 1.05, dy = y / rows - 0.42;
        v *= 1 - smooth(0.36, 0.78, Math.hypot(dx, dy * 0.78)) * 0.95;   // spotlight vignette
        VE[i] = clamp(v, 0, 1);
      }
    }
  }

  /* =====================================================================
     3. GLYPH ATLAS
     ===================================================================== */
  function buildAtlas() {
    if (S.mode !== 'ascii') { atlas = null; return; }
    const px = clamp(fit * dpr * 3, 1.5, 8);            // oversample so zoom stays crisp
    ah = Math.ceil(ch * px);
    aw = Math.ceil(cw * px);
    atlas = document.createElement('canvas');
    atlas.width = aw * RAMP.length;
    atlas.height = ah * 2;
    const a = atlas.getContext('2d');
    a.textAlign = 'center';
    a.textBaseline = 'middle';
    a.font = `600 ${ah * 0.9}px ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`;
    const colors = [inkColor(), hotColor()];
    for (let row = 0; row < 2; row++) {
      a.fillStyle = colors[row];
      for (let i = 1; i < RAMP.length; i++) {
        a.fillText(RAMP[i], i * aw + aw / 2, row * ah + ah / 2 + ah * 0.04);
      }
    }
  }

  /* =====================================================================
     LAYOUT
     ===================================================================== */
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    if (gridW) {
      fit = Math.min((W * 0.94) / gridW, (H * 0.9) / gridH);
      buildAtlas();
    }
  }

  function rebuild(resample = true) {
    if (!img) return;
    if (resample) sampleImage(); else toneMap();
    fit = Math.min((W * 0.94) / gridW, (H * 0.9) / gridH);
    buildAtlas();
    updateStatus();
  }

  /* =====================================================================
     INTRO
     ===================================================================== */
  function replay() {
    introStart = performance.now() / 1000 + 0.25;
    introDone = false;
    prog = 0;
    ripples.length = 0;
    tgt.x = tgt.y = 0; tgt.z = 1;
    statusEl.classList.remove('done');
    hintEl.classList.remove('faded');
    clearTimeout(replay._t);
    replay._t = setTimeout(() => hintEl.classList.add('faded'), 13000);
  }

  function updateStatus() {
    if (!introDone) {
      statusEl.textContent = `decoding ${Math.round(clamp(prog / 1.2, 0, 1) * 100)}%`;
    } else {
      statusEl.textContent = `live · ${cols}×${rows} · ${S.mode}`;
      statusEl.classList.add('done');
    }
  }

  /* =====================================================================
     CAMERA
     ===================================================================== */
  function clampPan(t) {
    const k = fit * t.z;
    const mx = (gridW * k) / 2, my = (gridH * k) / 2;
    t.x = clamp(t.x, -mx, mx);
    t.y = clamp(t.y, -my, my);
    if (t.z < 1.001) { t.x = 0; t.y = 0; }
  }

  function zoomAt(sx, sy, z) {
    z = clamp(z, 1, MAX_ZOOM);
    const kOld = fit * tgt.z, kNew = fit * z;
    const wx = (sx - W / 2 - tgt.x) / kOld + gridW / 2;
    const wy = (sy - H / 2 - tgt.y) / kOld + gridH / 2;
    tgt.x = sx - W / 2 - (wx - gridW / 2) * kNew;
    tgt.y = sy - H / 2 - (wy - gridH / 2) * kNew;
    tgt.z = z;
    clampPan(tgt);
  }

  const toWorld = (sx, sy) => {
    const k = fit * cam.z;
    return [(sx - W / 2 - cam.x) / k + gridW / 2, (sy - H / 2 - cam.y) / k + gridH / 2];
  };

  /* =====================================================================
     RENDER LOOP
     ===================================================================== */
  let last = performance.now() / 1000;

  function frame(ts) {
    requestAnimationFrame(frame);
    if (!VE) return;

    const now = ts / 1000;
    const dt = Math.min(0.05, now - last);
    last = now;

    // camera easing
    const ez = 1 - Math.exp(-dt * 11);
    cam.x += (tgt.x - cam.x) * ez;
    cam.y += (tgt.y - cam.y) * ez;
    cam.z += (tgt.z - cam.z) * ez;
    canvas.classList.toggle('grab', tgt.z > 1.02 && !panning);

    // intro progress
    if (!introDone) {
      introT = clamp((now - introStart) / INTRO_SECONDS, 0, 1);
      prog = ease(introT) * 1.2;
      if (introT >= 1) { introDone = true; }
      updateStatus();
    }

    // pointer energy decays; ripples expire
    ptr.energy *= Math.exp(-dt * 5);
    for (let r = ripples.length - 1; r >= 0; r--) if (now - ripples[r].t > RIPPLE_LIFE) ripples.splice(r, 1);

    draw(now);
  }

  function draw(now) {
    const k = fit * cam.z;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = bgColor();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (W / 2 + cam.x) - gridW / 2 * dpr * k, dpr * (H / 2 + cam.y) - gridH / 2 * dpr * k);

    // visible cell window
    const x0w = (0 - W / 2 - cam.x) / k + gridW / 2, x1w = (W - W / 2 - cam.x) / k + gridW / 2;
    const y0w = (0 - H / 2 - cam.y) / k + gridH / 2, y1w = (H - H / 2 - cam.y) / k + gridH / 2;
    const cx0 = Math.max(0, Math.floor(x0w / cw) - 2), cx1 = Math.min(cols - 1, Math.ceil(x1w / cw) + 2);
    const ry0 = Math.max(0, Math.floor(y0w / ch) - 2), ry1 = Math.min(rows - 1, Math.ceil(y1w / ch) + 2);

    const mode = S.mode;
    const life = S.life;
    const step24 = Math.floor(now * 24), step10 = Math.floor(now * 10);

    // pointer in world space, constant on-screen radius
    const ptrOn = ptr.on;
    const [pwx, pwy] = ptrOn ? toWorld(ptr.x, ptr.y) : [0, 0];
    const R = (isSmall ? 90 : 120) / k;
    const R2 = R * R;
    const pStrength = 0.75 + clamp(ptr.energy, 0, 1.2);

    const nR = ripples.length;
    const rpx = [], rpy = [], rpr = [], rpa = [];
    for (let r = 0; r < nR; r++) {
      const age = now - ripples[r].t;
      rpx.push(ripples[r].x); rpy.push(ripples[r].y);
      rpr.push(age * gridW * 0.62);
      rpa.push(1 - age / RIPPLE_LIFE);
    }
    const rW = ch * 7;

    const ink = inkColor(), hotC = hotColor();
    let curA = 1;
    const dotsInk = [], dotsHot = [];

    if (mode === 'pixel') ctx.fillStyle = ink;
    let curFill = 0;

    for (let y = ry0; y <= ry1; y++) {
      for (let x = cx0; x <= cx1; x++) {
        const i = y * cols + x;
        let v = VE[i];
        let a = 1, hot = 0, ox = 0, oy = 0;
        const px = x * cw, py = y * ch;
        const cxw = px + cw * 0.5, cyw = py + ch * 0.5;

        // --- intro: scrambled glyphs resolve into the picture
        if (!introDone) {
          const r = clamp((prog - THR[i]) * 7, 0, 1);
          if (r <= 0) continue;
          if (r < 1) {
            const hr = hash(i * 31 + step24 * 7);
            v = v * r + hr * (1 - r) * 0.85;
            a = 0.3 + 0.7 * r;
            if (r < 0.55) hot = 1;
          }
        }

        // --- idle life: shimmer + gentle breathing
        if (life > 0) {
          if (hash(i * 7 + step10 * 977) < 0.06 * life) v += (hash(i + step10 * 13) - 0.5) * 0.55 * life;
          ox += Math.sin(now * 0.8 + y * 0.09 + x * 0.025) * cw * 0.12 * life;
          oy += Math.cos(now * 0.7 + x * 0.07) * ch * 0.06 * life;
        }

        // --- pointer: repel, scramble, glow
        if (ptrOn) {
          const dx = cxw - pwx, dy = cyw - pwy;
          const d2 = dx * dx + dy * dy;
          if (d2 < R2) {
            const d = Math.sqrt(d2) || 0.001;
            const f = 1 - d / R;
            const f2 = f * f;
            ox += (dx / d) * f2 * R * 0.2 * pStrength;
            oy += (dy / d) * f2 * R * 0.2 * pStrength;
            v += f * 0.45 * pStrength;
            if (hash(i + step24 * 131) < f * 0.55) v = 0.25 + hash(i * 3 + step24) * 0.75;
            if (f > 0.42) hot = 1;
          }
        }

        // --- shockwaves
        for (let r = 0; r < nR; r++) {
          const dx = cxw - rpx[r], dy = cyw - rpy[r];
          const d = Math.sqrt(dx * dx + dy * dy) || 0.001;
          const diff = Math.abs(d - rpr[r]);
          if (diff < rW) {
            const w = (1 - diff / rW) * rpa[r];
            ox += (dx / d) * w * ch * 1.6;
            oy += (dy / d) * w * ch * 1.6;
            v += w * 0.85;
            if (w > 0.35) hot = 1;
          }
        }

        if (v < 0.04) continue;
        if (v > 1) v = 1;

        if (mode === 'ascii') {
          const gi = (v * L1 + 0.5) | 0;
          if (gi <= 0) continue;
          if (a !== curA) { ctx.globalAlpha = a; curA = a; }
          ctx.drawImage(atlas, gi * aw, hot ? ah : 0, aw, ah, px + ox, py + oy, cw, ch);
        } else if (mode === 'pixel') {
          const q = Math.min(4, (v * 5) | 0);
          if (q === 0) continue;
          const al = (0.22 + 0.78 * (q / 4)) * a;
          if (al !== curA) { ctx.globalAlpha = al; curA = al; }
          if (hot !== curFill) { ctx.fillStyle = hot ? hotC : ink; curFill = hot; }
          ctx.fillRect(px + ox + 0.25, py + oy + 0.25, cw - 0.5, ch - 0.5);
        } else {
          const rad = cw * 0.5 * Math.sqrt(v) * 1.12 * (0.4 + 0.6 * a);
          (hot ? dotsHot : dotsInk).push(cxw + ox, cyw + oy, rad);
        }
      }
    }

    if (mode === 'dots') {
      ctx.globalAlpha = 1;
      for (let pass = 0; pass < 2; pass++) {
        const arr = pass ? dotsHot : dotsInk;
        if (!arr.length) continue;
        ctx.fillStyle = pass ? hotC : ink;
        ctx.beginPath();
        for (let j = 0; j < arr.length; j += 3) {
          ctx.moveTo(arr[j] + arr[j + 2], arr[j + 1]);
          ctx.arc(arr[j], arr[j + 1], arr[j + 2], 0, 6.2832);
        }
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /* =====================================================================
     INPUT
     ===================================================================== */
  const pointers = new Map();
  let panning = false, downX = 0, downY = 0, moved = 0, pinchD = 0;
  let lastTap = { t: 0, x: 0, y: 0 };

  function addRipple(sx, sy) {
    const [x, y] = toWorld(sx, sy);
    ripples.push({ x, y, t: performance.now() / 1000 });
    if (ripples.length > MAX_RIPPLES) ripples.shift();
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    downX = e.clientX; downY = e.clientY; moved = 0;
    ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchD = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    ptr.energy = Math.min(1.5, ptr.energy + Math.hypot(e.clientX - ptr.x, e.clientY - ptr.y) / 120);
    ptr.x = e.clientX; ptr.y = e.clientY;
    if (e.pointerType === 'mouse') ptr.on = true;
    if (!p) return;

    if (pointers.size === 2) {                       // pinch zoom
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchD > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, tgt.z * (d / pinchD));
      pinchD = d;
      moved = 99;
      return;
    }

    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    moved = Math.max(moved, Math.hypot(e.clientX - downX, e.clientY - downY));
    if (moved > 6 && tgt.z > 1.02) {                 // drag to pan when zoomed
      if (!panning) { panning = true; canvas.classList.add('grabbing'); }
      tgt.x += dx; tgt.y += dy;
      cam.x += dx; cam.y += dy;
      clampPan(tgt);
    }
  });

  function endPointer(e) {
    const wasTap = moved < 6 && pointers.size === 1;
    pointers.delete(e.pointerId);
    if (e.pointerType !== 'mouse') ptr.on = false;
    panning = false;
    canvas.classList.remove('grabbing');
    if (pointers.size < 2) pinchD = 0;

    if (wasTap && e.type === 'pointerup') {
      addRipple(e.clientX, e.clientY);
      const t = performance.now();
      if (t - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        zoomAt(e.clientX, e.clientY, tgt.z > 1.5 ? 1 : 3);   // double click / tap toggles zoom
        lastTap.t = 0;
      } else {
        lastTap = { t, x: e.clientX, y: e.clientY };
      }
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') ptr.on = false; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016));
    zoomAt(e.clientX, e.clientY, tgt.z * f);
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input') return;
    const key = e.key.toLowerCase();
    if (key === ' ' && tag !== 'button') { e.preventDefault(); replay(); }
    else if (key === '+' || key === '=') zoomAt(W / 2, H / 2, tgt.z * 1.3);
    else if (key === '-' || key === '_') zoomAt(W / 2, H / 2, tgt.z / 1.3);
    else if (key === '0') { tgt.x = tgt.y = 0; tgt.z = 1; }
    else if (key === 'm') setMode(['ascii', 'pixel', 'dots'][(['ascii', 'pixel', 'dots'].indexOf(S.mode) + 1) % 3]);
    else if (key === 'i') setInvert(!S.invert);
    else if (key === 's') savePNG();
    else if (key === 'c') togglePanel();
  });

  /* =====================================================================
     CONTROLS
     ===================================================================== */
  function setMode(m) {
    S.mode = m;
    document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    rebuild(true);
  }

  function setTint(t) {
    S.tint = t;
    document.querySelectorAll('#swatches [data-tint]').forEach((b) => b.classList.toggle('on', b.dataset.tint === t));
    buildAtlas();
  }

  function setInvert(on) {
    S.invert = on;
    document.body.classList.toggle('light', on);
    $('invert').classList.toggle('on', on);
    toneMap();
    buildAtlas();
  }

  function savePNG() {
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'living-portrait.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, 'image/png');
  }

  function togglePanel() {
    const closed = panel.classList.toggle('closed');
    $('panelToggle').setAttribute('aria-expanded', String(!closed));
  }

  function bindRange(id, key, digits, handler) {
    const el = $(id), out = $(id + 'Out');
    el.value = S[key];
    out.textContent = Number(S[key]).toFixed(digits);
    let raf = 0;
    el.addEventListener('input', () => {
      S[key] = parseFloat(el.value);
      out.textContent = S[key].toFixed(digits);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(handler);
    });
  }

  bindRange('density', 'cols', 0, () => rebuild(true));
  bindRange('contrast', 'contrast', 2, () => toneMap());
  bindRange('edges', 'edges', 2, () => toneMap());
  bindRange('life', 'life', 2, () => {});

  document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  document.querySelectorAll('#swatches [data-tint]').forEach((b) => b.addEventListener('click', () => setTint(b.dataset.tint)));
  $('invert').addEventListener('click', () => setInvert(!S.invert));
  $('replay').addEventListener('click', replay);
  $('reset').addEventListener('click', () => { tgt.x = tgt.y = 0; tgt.z = 1; });
  $('save').addEventListener('click', savePNG);
  $('panelToggle').addEventListener('click', togglePanel);
  if (isSmall) togglePanel();

  /* =====================================================================
     BOOT
     ===================================================================== */
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(resize);
  });

  resize();
  requestAnimationFrame(frame);

  img = new Image();
  img.onload = () => {
    rebuild(true);
    replay();
  };
  img.onerror = () => { statusEl.textContent = 'could not load portrait'; };
  img.src = window.PORTRAIT_DATA || 'assets/portrait.jpg';
})();
