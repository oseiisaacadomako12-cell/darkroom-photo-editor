// retouch.js
// Portrait retouching for Darkroom.
//
//   Part 1  Pixel engine   (pure functions on RGBA arrays, no DOM)
//   Part 2  Page wiring    (buttons, brush, hold-to-compare, AI retouch)
//
// Everything in Part 1 runs in the browser on the canvas pixels. Nothing
// leaves your computer unless you press "AI pro retouch".

(function (root) {
  "use strict";

  // ================================================================
  // PART 1 — PIXEL ENGINE
  // ================================================================

  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const smoothstep = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const lum = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

  // ---------- Gaussian blur (3 box passes) ----------
  // Pure JS on purpose: canvas ctx.filter is missing in some mobile browsers.

  function boxesForGauss(sigma, n) {
    const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
    let wl = Math.floor(wIdeal);
    if (wl % 2 === 0) wl--;
    const wu = wl + 2;
    const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
    const m = Math.round(mIdeal);
    const sizes = [];
    for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
    return sizes;
  }

  // Horizontal running-sum box blur. `stride` = values per pixel, `nch` = how
  // many of them to blur (3 for RGB, leaving alpha alone; 1 for a mask).
  function boxH(src, dst, w, h, r, stride, nch) {
    r = Math.min(r, (w - 1) >> 1);
    if (r < 1) { dst.set(src); return; }
    const iarr = 1 / (r + r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w * stride;
      for (let c = 0; c < nch; c++) {
        let ti = row + c, li = ti, ri = ti + r * stride;
        const fv = src[row + c], lv = src[row + (w - 1) * stride + c];
        let val = (r + 1) * fv;
        for (let j = 0; j < r; j++) val += src[row + j * stride + c];
        for (let j = 0; j <= r; j++) { val += src[ri] - fv; dst[ti] = val * iarr; ri += stride; ti += stride; }
        for (let j = r + 1; j < w - r; j++) { val += src[ri] - src[li]; dst[ti] = val * iarr; ri += stride; li += stride; ti += stride; }
        for (let j = w - r; j < w; j++) { val += lv - src[li]; dst[ti] = val * iarr; li += stride; ti += stride; }
      }
    }
  }

  function boxV(src, dst, w, h, r, stride, nch) {
    r = Math.min(r, (h - 1) >> 1);
    if (r < 1) { dst.set(src); return; }
    const iarr = 1 / (r + r + 1);
    const step = w * stride;
    for (let x = 0; x < w; x++) {
      const col = x * stride;
      for (let c = 0; c < nch; c++) {
        let ti = col + c, li = ti, ri = ti + r * step;
        const fv = src[col + c], lv = src[col + (h - 1) * step + c];
        let val = (r + 1) * fv;
        for (let j = 0; j < r; j++) val += src[col + j * step + c];
        for (let j = 0; j <= r; j++) { val += src[ri] - fv; dst[ti] = val * iarr; ri += step; ti += step; }
        for (let j = r + 1; j < h - r; j++) { val += src[ri] - src[li]; dst[ti] = val * iarr; ri += step; li += step; ti += step; }
        for (let j = h - r; j < h; j++) { val += lv - src[li]; dst[ti] = val * iarr; li += step; ti += step; }
      }
    }
  }

  function gaussBlur(data, w, h, sigma, stride = 4, nch = 3) {
    if (sigma < 0.5) return new Uint8ClampedArray(data);
    const sizes = boxesForGauss(sigma, 3);
    const a = new Uint8ClampedArray(data);
    const b = new Uint8ClampedArray(data.length);
    for (const size of sizes) {
      const r = (size - 1) >> 1;
      boxH(a, b, w, h, r, stride, nch);
      boxV(b, a, w, h, r, stride, nch);
    }
    return a;
  }

  // ---------- Skin detection ----------
  // Soft mask (0-255) from chroma in YCbCr. Chroma-based detection copes with
  // a wide range of skin tones, but lighting and make-up can fool it, which is
  // why the UI has a "Skin mask" preview and a sensitivity slider.

  function skinMask(data, w, h, sensitivity) {
    const m = (sensitivity - 50) * 0.3; // widen/narrow the accepted chroma window
    const cbLo = 77 - m, cbHi = 127 + m, crLo = 133 - m, crHi = 178 + m; // upper edge leaves room for ruddy skin and blotches
    const out = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < out.length; i++, p += 4) {
      if (data[p + 3] === 0) continue;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const d = Math.max(cbLo - cb, cb - cbHi, crLo - cr, cr - crHi, 0);
      let v = 1 - d / 5; // narrow soft edge so neutral greys (walls, grey hair, eye whites) stay out
      if (v <= 0) continue;
      v *= smoothstep(18, 40, y);          // ignore near-black (hair, deep shadow)
      v *= 1 - smoothstep(238, 252, y);    // ignore blown highlights
      out[i] = v * 255;
    }
    return out;
  }

  function featheredSkinMask(data, w, h, sensitivity) {
    const s = Math.max(w, h) / 1000;
    return gaussBlur(skinMask(data, w, h, sensitivity), w, h, Math.max(1.5, 1.2 * s), 1, 1);
  }

  // ---------- One-click skin smoothing ----------
  // Two layers, applied only where the mask says "skin":
  //   1. texture: softens pore-scale roughness, backs off at strong edges
  //      (eyes, brows, hairline) and adds a little fine detail back so skin
  //      doesn't turn plastic.
  //   2. colour: evens out redness and blotchy colour using a wide blur of the
  //      colour only, so brightness (and therefore detail and shape) is kept.
  // Bigger spots and blemishes are a job for the Heal brush.

  function autoSmooth(src, w, h, opts) {
    const strength = clamp01(opts.strength);
    const s = Math.max(w, h) / 1000;
    const mask = featheredSkinMask(src, w, h, opts.sensitivity);
    const smooth = gaussBlur(src, w, h, Math.max(1.5, 2.6 * s));
    const fine = gaussBlur(src, w, h, Math.max(0.8, 0.9 * s));
    const wide = gaussBlur(src, w, h, Math.max(4, 12 * s));
    const T = 22 + 30 * strength; // edge tolerance for the texture layer
    const Tc = 16 + 16 * strength; // edge tolerance for the colour layer
    const out = new Uint8ClampedArray(src);
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
      const m = mask[i];
      if (!m) continue;
      const a = (m / 255) * strength;

      // layer 1: texture
      const dl = Math.abs(lum(src, p) - lum(smooth, p));
      const k = 1 / (1 + (dl / T) * (dl / T)); // ~1 on flat skin, ~0 on hard edges
      for (let c = 0; c < 3; c++) {
        const o = src[p + c];
        const sm = o + (smooth[p + c] - o) * k;
        out[p + c] = o + (sm - o) * a + (o - fine[p + c]) * 0.35 * a * k;
      }

      // layer 2: colour (chroma = channel minus brightness; brightness untouched)
      const lo = lum(src, p), lw = lum(wide, p);
      const d0 = (wide[p] - lw) - (src[p] - lo);
      const d1 = (wide[p + 1] - lw) - (src[p + 1] - lo);
      const d2 = (wide[p + 2] - lw) - (src[p + 2] - lo);
      const dC = Math.hypot(d0, d1, d2);
      const ac = a * 0.85 / (1 + (dC / Tc) * (dC / Tc)); // leave real colour edges (lips, brows) alone
      out[p] += d0 * ac;
      out[p + 1] += d1 * ac;
      out[p + 2] += d2 * ac;
    }
    return out;
  }

  // ---------- Studio finish ----------
  // Gentle S-curve, warm highlights / cool shadows, local contrast ("clarity")
  // and a soft vignette: the grade a photographer would put on a studio shot.

  function studioFinish(src, w, h, strength) {
    strength = clamp01(strength);
    const s = Math.max(w, h) / 1000;
    const big = gaussBlur(src, w, h, Math.max(6, 14 * s));
    const out = new Uint8ClampedArray(src);
    const cx = w / 2, cy = h / 2, maxD = Math.hypot(cx, cy);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        if (src[p + 3] === 0) continue;
        const l = lum(src, p);
        const ln = l / 255;
        const clarity = (l - lum(big, p)) * 0.35 * strength;
        const warm = ln * ln, cool = (1 - ln) * (1 - ln);
        const vig = 1 - 0.22 * strength * Math.pow(Math.hypot(x - cx, y - cy) / maxD, 2.2);
        const tint = [6 * warm - 2 * cool, 1.5 * warm, 5 * cool - 5 * warm];
        for (let c = 0; c < 3; c++) {
          const v = src[p + c] / 255;
          const curved = v + (v * v * (3 - 2 * v) - v) * 0.55 * strength;
          out[p + c] = (curved * 255 + clarity + tint[c] * strength) * vig;
        }
      }
    }
    return out;
  }

  // ---------- Colour helpers for the teeth brush ----------

  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const l = (mx + mn) / 2, d = mx - mn;
    let h = 0, s = 0;
    if (d > 0) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function hsl2rgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r, g, b;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  }

  // ---------- Brush tools ----------
  // Each tool says which blurs it needs (as a function of brush radius) and
  // how to turn one source pixel into its "fully painted" version. The stroke
  // code below blends that result in by how much paint covers the pixel.

  const TOOLS = {
    smooth: {
      label: "Smooth",
      hint: "Paint over skin to soften it. Fine texture stays.",
      sig: (r) => [Math.max(1.5, r * 0.10), Math.max(0.8, r * 0.035)],
      fx(src, p, bl, pc, E) {
        const dl = Math.abs(lum(src, p) - lum(bl[0], pc));
        const k = 1 / (1 + (dl / 30) * (dl / 30));
        for (let c = 0; c < 3; c++) {
          const o = src[p + c];
          E[c] = o + (bl[0][pc + c] - o) * k + (o - bl[1][pc + c]) * 0.3 * k;
        }
      },
    },
    heal: {
      label: "Heal",
      hint: "Dab on spots, blemishes and stray hairs. Make the brush about twice as wide as the spot so it can borrow skin from around it.",
      sig: (r) => [r * 0.6, Math.max(1.5, r * 0.12)],
      // Fill from the skin AROUND the spot, not from the spot itself: blur only
      // the pixels outside a core disk under the brush, divided by how much of
      // the blur window was actually available. Pores are added back
      // (limited in size) so the fixed area isn't smoother than its surroundings.
      makeBlurs(patch, pw, ph, g) {
        const coreR = 0.55 * g.r;
        const pre = new Uint8ClampedArray(pw * ph * 4);
        const avail = new Uint8ClampedArray(pw * ph);
        for (let y = 0; y < ph; y++) {
          for (let x = 0; x < pw; x++) {
            if (Math.hypot(g.px0 + x - g.cx, g.py0 + y - g.cy) < coreR) continue;
            const i = y * pw + x;
            avail[i] = 255;
            pre[i * 4] = patch[i * 4]; pre[i * 4 + 1] = patch[i * 4 + 1];
            pre[i * 4 + 2] = patch[i * 4 + 2]; pre[i * 4 + 3] = 255;
          }
        }
        const [wide, fine] = this.sig(g.r);
        return [gaussBlur(pre, pw, ph, wide, 4, 3), gaussBlur(avail, pw, ph, wide, 1, 1), gaussBlur(patch, pw, ph, fine, 4, 3)];
      },
      fx(src, p, bl, pc, E) {
        const m = bl[1][pc >> 2] / 255;
        for (let c = 0; c < 3; c++) {
          const o = src[p + c];
          if (m < 0.02) { E[c] = o; continue; } // nothing around to borrow from
          const pores = Math.max(-12, Math.min(12, o - bl[2][pc + c])) * 0.5;
          E[c] = bl[0][pc + c] / m + pores;
        }
      },
    },
    dodge: {
      label: "Lighten",
      hint: "Build highlights: cheekbones, forehead, nose bridge, shoulders.",
      fx(src, p, bl, pc, E) {
        for (let c = 0; c < 3; c++) E[c] = 255 - (255 - src[p + c]) * 0.55;
      },
    },
    burn: {
      label: "Darken",
      hint: "Add shape and depth: jawline, under the cheekbones, edges of the frame.",
      fx(src, p, bl, pc, E) {
        for (let c = 0; c < 3; c++) E[c] = src[p + c] * 0.6;
      },
    },
    teeth: {
      label: "Teeth",
      hint: "Paint over teeth only. Removes yellow and lifts them to a natural white.",
      fx(src, p, bl, pc, E) {
        const r = src[p], g = src[p + 1], b = src[p + 2];
        const [h, s, l] = rgb2hsl(r, g, b);
        // yellow-ish hues only, so lips, gums and skin are left alone
        const f = smoothstep(26, 38, h) * (1 - smoothstep(62, 76, h)) *
                  smoothstep(0.25, 0.4, l) * (1 - smoothstep(0.55, 0.75, s));
        if (f <= 0) { E[0] = r; E[1] = g; E[2] = b; return; }
        const rgb = hsl2rgb(h, s * (1 - 0.8 * f), l + (1 - l) * 0.28 * f);
        E[0] = rgb[0]; E[1] = rgb[1]; E[2] = rgb[2];
      },
    },
    eyes: {
      label: "Eyes",
      hint: "Paint over the eyes to brighten them and add a little punch.",
      fx(src, p, bl, pc, E) {
        for (let c = 0; c < 3; c++) E[c] = (src[p + c] - 128) * 1.1 + 128 + 14;
      },
    },
    sharpen: {
      label: "Sharpen",
      hint: "Crisp up eyelashes, brows and lips. Use sparingly.",
      sig: (r) => [Math.max(1, r * 0.04)],
      fx(src, p, bl, pc, E) {
        for (let c = 0; c < 3; c++) E[c] = src[p + c] + 1.1 * (src[p + c] - bl[0][pc + c]);
      },
    },
  };

  // Paint strength across the brush: solid core, soft edge.
  function falloff(t) {
    if (t >= 1) return 0;
    if (t <= 0.45) return 1;
    const u = (t - 0.45) / 0.55;
    return 1 - u * u * (3 - 2 * u);
  }

  // A stroke remembers the untouched pixels (`base`) and how much paint each
  // pixel has received (`cov`). Result = base blended toward the tool's effect
  // by `cov`. Going over the same spot again never stacks the effect, so you
  // can scrub freely without it going crunchy or blown out.
  function createStroke(imageData, tool, radius, strength, put) {
    const { width: w, height: h } = imageData;
    return {
      w, h, tool, radius, strength, put,
      live: imageData,
      base: new Uint8ClampedArray(imageData.data),
      cov: new Uint8ClampedArray(w * h),
    };
  }

  function stamp(st, cx, cy) {
    const def = TOOLS[st.tool];
    const { w, h, base, live, cov, radius: r } = st;
    const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w, Math.ceil(cx + r) + 1), y1 = Math.min(h, Math.ceil(cy + r) + 1);
    if (x1 <= x0 || y1 <= y0) return;

    // Blur only the patch under the brush (plus a margin), not the whole photo.
    const sigmas = def.sig ? def.sig(r) : [];
    const pad = sigmas.length ? Math.ceil(3 * Math.max(...sigmas)) : 0;
    const px0 = Math.max(0, x0 - pad), py0 = Math.max(0, y0 - pad);
    const px1 = Math.min(w, x1 + pad), py1 = Math.min(h, y1 + pad);
    const pw = px1 - px0, ph = py1 - py0;
    let blurs = [];
    if (sigmas.length) {
      const patch = new Uint8ClampedArray(pw * ph * 4);
      for (let y = 0; y < ph; y++) {
        const so = ((py0 + y) * w + px0) * 4;
        patch.set(base.subarray(so, so + pw * 4), y * pw * 4);
      }
      blurs = def.makeBlurs
        ? def.makeBlurs(patch, pw, ph, { px0, py0, cx, cy, r })
        : sigmas.map((s) => gaussBlur(patch, pw, ph, s, 4, 3));
    }

    const out = live.data;
    const E = new Float32Array(3);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const wgt = falloff(Math.hypot(x - cx, y - cy) / r) * st.strength;
        if (wgt <= 0) continue;
        const ci = y * w + x;
        const c8 = Math.round(wgt * 255);
        if (c8 <= cov[ci]) continue;
        cov[ci] = c8;
        const p = ci * 4;
        if (base[p + 3] === 0) continue;
        def.fx(base, p, blurs, ((y - py0) * pw + (x - px0)) * 4, E);
        const a = c8 / 255;
        out[p] = base[p] + (E[0] - base[p]) * a;
        out[p + 1] = base[p + 1] + (E[1] - base[p + 1]) * a;
        out[p + 2] = base[p + 2] + (E[2] - base[p + 2]) * a;
      }
    }
    if (st.put) st.put(x0, y0, x1 - x0, y1 - y0);
  }

  const Engine = {
    gaussBlur, skinMask, featheredSkinMask, autoSmooth, studioFinish,
    TOOLS, createStroke, stamp, rgb2hsl, hsl2rgb,
  };
  root.RetouchEngine = Engine;
  if (typeof module !== "undefined" && module.exports) module.exports = Engine;

  // ================================================================
  // PART 2 — PAGE WIRING (browser only)
  // ================================================================
  if (typeof document === "undefined") return;

  const $ = (id) => document.getElementById(id);
  const autoSmoothAmount = $("autoSmoothAmount");
  const autoSmoothSens = $("autoSmoothSens");
  const autoSmoothBtn = $("autoSmoothBtn");
  const studioAmount = $("studioAmount");
  const studioBtn = $("studioBtn");
  const retouchStatus = $("retouchStatus");

  const brushTools = $("brushTools");
  const brushSize = $("brushSize");
  const brushStrength = $("brushStrength");
  const brushSizeVal = $("brushSizeVal");
  const brushStrengthVal = $("brushStrengthVal");
  const brushHint = $("brushHint");
  const brushCursor = $("brushCursor");

  const compareBtn = $("compareBtn");
  const maskBtn = $("maskBtn");

  const aiRetouchBtn = $("aiRetouchBtn");
  const aiNotes = $("aiNotes");
  const aiStatus = $("aiStatus");

  const actionButtons = [autoSmoothBtn, studioBtn, compareBtn, maskBtn, aiRetouchBtn,
    ...brushTools.querySelectorAll("button")];

  let imageLoaded = false;
  let busy = false;

  // app.js calls this whenever an image is loaded.
  root.retouchSetEnabled = (enabled) => {
    imageLoaded = enabled;
    actionButtons.forEach((b) => (b.disabled = !enabled));
    if (!enabled) selectTool(null);
  };

  const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  // Run a heavy whole-image edit without freezing the "working…" message.
  async function runWholeImage(label, compute) {
    if (!imageLoaded || busy) return;
    busy = true;
    actionButtons.forEach((b) => (b.disabled = true));
    setStatus(retouchStatus, label);
    await nextPaint();
    try {
      const t0 = performance.now();
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const out = compute(img.data, img.width, img.height);
      ctx.putImageData(new ImageData(out, img.width, img.height), 0, 0);
      pushHistory();
      setStatus(retouchStatus, `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Undo is available.`);
    } catch (err) {
      setStatus(retouchStatus, err.message, true);
    } finally {
      busy = false;
      actionButtons.forEach((b) => (b.disabled = !imageLoaded));
    }
  }

  autoSmoothBtn.addEventListener("click", () =>
    runWholeImage("Smoothing skin…", (d, w, h) =>
      autoSmooth(d, w, h, {
        strength: Number(autoSmoothAmount.value) / 100,
        sensitivity: Number(autoSmoothSens.value),
      })));

  studioBtn.addEventListener("click", () =>
    runWholeImage("Applying studio finish…", (d, w, h) =>
      studioFinish(d, w, h, Number(studioAmount.value) / 100)));

  // ---------- Brush ----------

  let activeTool = null;
  let stroke = null;
  let lastPt = null;

  function selectTool(name) {
    activeTool = name === activeTool ? null : name;
    brushTools.querySelectorAll("button").forEach((b) =>
      b.classList.toggle("active", b.dataset.brush === activeTool));
    canvas.classList.toggle("painting", !!activeTool);
    brushHint.textContent = activeTool
      ? TOOLS[activeTool].hint
      : "Pick a brush, then paint on the photo.";
    if (!activeTool) brushCursor.style.display = "none";
  }

  brushTools.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-brush]");
    if (btn && !btn.disabled) selectTool(btn.dataset.brush);
  });

  function syncSliderLabels() {
    brushSizeVal.textContent = `${Number(brushSize.value).toFixed(1)}%`;
    brushStrengthVal.textContent = `${brushStrength.value}%`;
  }
  brushSize.addEventListener("input", syncSliderLabels);
  brushStrength.addEventListener("input", syncSliderLabels);
  syncSliderLabels();

  const brushRadiusPx = () => ((Number(brushSize.value) / 100) * Math.max(canvas.width, canvas.height)) / 2;

  function toImagePoint(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    };
  }

  function moveCursor(e) {
    if (!activeTool) return;
    const rect = canvas.getBoundingClientRect();
    const d = brushRadiusPx() * 2 * (rect.width / canvas.width);
    brushCursor.style.width = brushCursor.style.height = `${Math.max(6, d)}px`;
    brushCursor.style.left = `${e.clientX}px`;
    brushCursor.style.top = `${e.clientY}px`;
    brushCursor.style.display = "block";
  }

  canvas.addEventListener("pointerenter", moveCursor);
  canvas.addEventListener("pointerleave", () => { if (!stroke) brushCursor.style.display = "none"; });

  canvas.addEventListener("pointerdown", (e) => {
    if (!activeTool || !imageLoaded || busy) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    stroke = createStroke(
      img, activeTool, brushRadiusPx(), Number(brushStrength.value) / 100,
      (x, y, w, h) => ctx.putImageData(img, 0, 0, x, y, w, h));
    lastPt = toImagePoint(e);
    stamp(stroke, lastPt.x, lastPt.y);
    moveCursor(e);
  });

  canvas.addEventListener("pointermove", (e) => {
    moveCursor(e);
    if (!stroke) return;
    const pt = toImagePoint(e);
    const spacing = Math.max(1, stroke.radius * 0.25);
    const dist = Math.hypot(pt.x - lastPt.x, pt.y - lastPt.y);
    const steps = Math.floor(dist / spacing);
    for (let i = 1; i <= steps; i++) {
      const t = (i * spacing) / dist;
      stamp(stroke, lastPt.x + (pt.x - lastPt.x) * t, lastPt.y + (pt.y - lastPt.y) * t);
    }
    if (steps > 0) {
      const t = (steps * spacing) / dist;
      lastPt = { x: lastPt.x + (pt.x - lastPt.x) * t, y: lastPt.y + (pt.y - lastPt.y) * t };
    }
  });

  function endStroke() {
    if (!stroke) return;
    stroke = null;
    lastPt = null;
    pushHistory();
  }
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);

  // ---------- Hold-to-check buttons ----------
  // Press and hold to peek at something, let go and the edit is untouched.

  function holdPreview(btn, render) {
    let saved = null;
    const start = (e) => {
      if (btn.disabled || saved || busy) return;
      e.preventDefault();
      const snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
      if (render(snapshot) === false) return;
      saved = snapshot;
    };
    const end = () => {
      if (!saved) return;
      ctx.putImageData(saved, 0, 0);
      saved = null;
    };
    btn.addEventListener("pointerdown", start);
    ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => btn.addEventListener(ev, end));
  }

  holdPreview(compareBtn, () => {
    const o = originalImage;
    if (Math.abs(o.width / o.height - canvas.width / canvas.height) > 0.01) {
      setStatus(retouchStatus, "Compare needs the original shape. Crop or rotate changes it.", true);
      return false;
    }
    const tmp = document.createElement("canvas");
    tmp.width = o.width; tmp.height = o.height;
    tmp.getContext("2d").putImageData(o, 0, 0);
    ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
    return true;
  });

  holdPreview(maskBtn, (img) => {
    const { data, width: w, height: h } = img;
    const mask = featheredSkinMask(data, w, h, Number(autoSmoothSens.value));
    const tinted = new Uint8ClampedArray(data);
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
      const a = (mask[i] / 255) * 0.6;
      tinted[p] = data[p] + (255 - data[p]) * a;
      tinted[p + 1] = data[p + 1] + (60 - data[p + 1]) * a;
      tinted[p + 2] = data[p + 2] + (110 - data[p + 2]) * a;
    }
    ctx.putImageData(new ImageData(tinted, w, h), 0, 0);
    return true;
  });

  // ---------- AI pro retouch ----------

  function canvasToBlobMax(maxDim) {
    const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
    const c = document.createElement("canvas");
    c.width = Math.round(canvas.width * scale);
    c.height = Math.round(canvas.height * scale);
    c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
    return new Promise((resolve) => c.toBlob(resolve, "image/png"));
  }

  aiRetouchBtn.addEventListener("click", async () => {
    if (!imageLoaded || busy) return;
    busy = true;
    actionButtons.forEach((b) => (b.disabled = true));
    setStatus(aiStatus, "Retouching… this can take up to a minute.");
    try {
      const blob = await canvasToBlobMax(2048);
      const form = new FormData();
      form.append("image", blob, "image.png");
      form.append("preset", document.querySelector('input[name="aiPreset"]:checked').value);
      form.append("notes", aiNotes.value.trim());
      form.append("w", canvas.width);
      form.append("h", canvas.height);

      const res = await fetch("/api/ai-retouch", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error?.message || data.error || `Request failed (${res.status})`);

      await drawBlobToCanvas(base64ToBlob(data.imageBase64, "image/png"));
      pushHistory();
      setStatus(aiStatus,
        `Done. Result is ${canvas.width}×${canvas.height}. Hold "Compare" to check it still looks like you; Undo goes back.`);
    } catch (err) {
      setStatus(aiStatus, err.message, true);
    } finally {
      busy = false;
      actionButtons.forEach((b) => (b.disabled = !imageLoaded));
    }
  });
})(typeof window !== "undefined" ? window : globalThis);
