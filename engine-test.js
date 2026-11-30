const E = require("../public/retouch.js");
let fails = 0;
const ok = (name, cond, extra = "") => { console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); if (!cond) fails++; };

// deterministic noise
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
const px = (img, x, y, w) => { const p = (y * w + x) * 4; return [img[p], img[p + 1], img[p + 2], img[p + 3]]; };
const variance = (img, w, x0, y0, x1, y1, ch = 1) => { let s = 0, s2 = 0, n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = img[(y * w + x) * 4 + ch]; s += v; s2 += v * v; n++; } const m = s / n; return s2 / n - m * m; };

// ---- 1. blur ----
{
  const w = 64, h = 48, d = new Uint8ClampedArray(w * h * 4).fill(130);
  for (let i = 3; i < d.length; i += 4) d[i] = 255;
  const b = E.gaussBlur(d, w, h, 6);
  let maxDiff = 0; for (let i = 0; i < d.length; i++) maxDiff = Math.max(maxDiff, Math.abs(b[i] - d[i]));
  ok("blur keeps a flat image flat (incl. alpha)", maxDiff <= 1, `maxDiff=${maxDiff}`);

  // impulse vs true gaussian
  const w2 = 81, h2 = 81, imp = new Uint8ClampedArray(w2 * h2 * 4);
  for (let i = 3; i < imp.length; i += 4) imp[i] = 255;
  const c = (40 * w2 + 40) * 4; imp[c] = imp[c + 1] = imp[c + 2] = 255;
  const sigma = 4, bl = E.gaussBlur(imp, w2, h2, sigma);
  let sum = 0, maxErr = 0;
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const ideal = 255 * Math.exp(-((x - 40) ** 2 + (y - 40) ** 2) / (2 * sigma * sigma)) / (2 * Math.PI * sigma * sigma);
    const got = bl[(y * w2 + x) * 4]; sum += got; maxErr = Math.max(maxErr, Math.abs(got - ideal));
  }
  ok("blur matches a true gaussian (peak error < 0.35 of 8-bit step scale)", maxErr < 1.0, `maxErr=${maxErr.toFixed(3)} (peak≈${(255 / (2 * Math.PI * 16)).toFixed(2)})`);
  { const w3 = 120, h3 = 90, nz = new Uint8ClampedArray(w3 * h3 * 4);
    for (let i = 0; i < nz.length; i += 4) { nz[i] = nz[i + 1] = nz[i + 2] = 60 + rnd() * 140; nz[i + 3] = 255; }
    const mean = (a) => { let s = 0, n = 0; for (let i = 0; i < a.length; i += 4) { s += a[i]; n++; } return s / n; };
    const bn = E.gaussBlur(nz, w3, h3, 5);
    ok("blur preserves average brightness", Math.abs(mean(bn) - mean(nz)) < 1, `${mean(nz).toFixed(2)} -> ${mean(bn).toFixed(2)}`);
    ok("blur reduces noise", variance(bn, w3, 10, 10, 110, 80) < variance(nz, w3, 10, 10, 110, 80) * 0.1); }
  const tiny = new Uint8ClampedArray(3 * 3 * 4).fill(100);
  let threw = false; try { E.gaussBlur(tiny, 3, 3, 30); } catch (e) { threw = true; }
  ok("blur with huge sigma on a 3x3 image doesn't crash", !threw);
}

// ---- 2. skin detection across tones ----
{
  const cases = {
    "light skin": [[238, 200, 178], 1], "light-medium": [[224, 172, 145], 1], "medium": [[198, 134, 100], 1],
    "brown": [[141, 85, 60], 1], "deep brown": [[100, 62, 45], 1], "deep, in shade": [[70, 44, 32], 1],
    "blue sky": [[80, 120, 200], 0], "green": [[60, 160, 70], 0], "white shirt": [[250, 250, 250], 0],
    "black hair": [[18, 14, 10], 0], "red lipstick": [[190, 60, 70], 0], "grey": [[128, 128, 128], 0], "orange shirt": [[230, 120, 60], 0], "red shirt": [[200, 40, 40], 0], "flushed skin": [[212, 122, 102], 1],
  };
  for (const [name, [rgb, expectSkin]] of Object.entries(cases)) {
    const d = new Uint8ClampedArray([...rgb, 255]);
    const m = E.skinMask(d, 1, 1, 50)[0];
    ok(`skin mask: ${name} -> ${expectSkin ? "skin" : "not skin"}`, expectSkin ? m > 128 : m < 40, `mask=${m}`);
  }
}

// ---- 3. auto smooth ----
{
  const w = 200, h = 160, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4;
    if (x < 100) { const n = gauss() * 6; d[p] = 198 + n; d[p + 1] = 134 + n * 0.8; d[p + 2] = 100 + n * 0.7; }
    else { d[p] = 20; d[p + 1] = 40; d[p + 2] = 120; }
    d[p + 3] = 255;
  }
  // blemish: 6px dark-red spot on skin
  for (let y = 70; y < 76; y++) for (let x = 40; x < 46; x++) { const p = (y * w + x) * 4; d[p] = 150; d[p + 1] = 80; d[p + 2] = 70; }
  const before = variance(d, w, 5, 5, 90, 60);
  const out = E.autoSmooth(d, w, h, { strength: 0.8, sensitivity: 50 });
  const after = variance(out, w, 5, 5, 90, 60);
  ok("auto smooth cuts skin noise by >40%", after < before * 0.6, `variance ${before.toFixed(1)} -> ${after.toFixed(1)}`);
  ok("auto smooth keeps some texture (not flat)", after > before * 0.03, `after=${after.toFixed(2)}`);
  let blueSame = true; for (let y = 0; y < h; y++) for (let x = 115; x < w; x++) { const a = px(d, x, y, w), b = px(out, x, y, w); if (a.some((v, i) => Math.abs(v - b[i]) > 0)) blueSame = false; }
  ok("non-skin area is untouched", blueSame);
  // colour evening: a red blotch of nearly the same brightness as the skin around it
  { const W = 1000, H = 700, big = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < big.length; i += 4) { const n = gauss() * 3; big[i] = 198 + n; big[i + 1] = 134 + n; big[i + 2] = 100 + n; big[i + 3] = 255; }
    for (let y = 340; y < 364; y++) for (let x = 488; x < 512; x++) { const p = (y * W + x) * 4; big[p] = 212; big[p + 1] = 122; big[p + 2] = 102; }
    const o2 = E.autoSmooth(big, W, H, { strength: 0.8, sensitivity: 50 });
    const chroma = (a, x, y) => { const p = (y * W + x) * 4, l = 0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2]; return [a[p] - l, a[p + 1] - l, a[p + 2] - l]; };
    const cd = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const surround = chroma(o2, 400, 352);
    const before = cd(chroma(big, 500, 352), surround), after = cd(chroma(o2, 500, 352), surround);
    ok("auto smooth evens out a colour blotch", after < before * 0.8, `colour gap ${before.toFixed(1)} -> ${after.toFixed(1)}`);
    const l0 = 0.299 * big[(352 * W + 500) * 4] + 0.587 * big[(352 * W + 500) * 4 + 1] + 0.114 * big[(352 * W + 500) * 4 + 2];
    const l1 = 0.299 * o2[(352 * W + 500) * 4] + 0.587 * o2[(352 * W + 500) * 4 + 1] + 0.114 * o2[(352 * W + 500) * 4 + 2];
    ok("colour evening keeps brightness", Math.abs(l1 - l0) < 6, `brightness ${l0.toFixed(1)} -> ${l1.toFixed(1)}`); }
  // natural large-scale shading (a light-to-shadow ramp across the face) must survive
  { const W = 1000, H = 300, ramp = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = (y * W + x) * 4, f = 1 - 0.45 * (x / W); ramp[p] = 205 * f; ramp[p + 1] = 140 * f; ramp[p + 2] = 105 * f; ramp[p + 3] = 255; }
    const r2 = E.autoSmooth(ramp, W, H, { strength: 1, sensitivity: 50 });
    let maxd = 0; for (let y = 20; y < H - 20; y++) for (let x = 60; x < W - 60; x += 7) { const p = (y * W + x) * 4; for (let c = 0; c < 3; c++) maxd = Math.max(maxd, Math.abs(r2[p + c] - ramp[p + c])); }
    ok("smooth lighting gradient is preserved at full strength", maxd <= 3, `max change=${maxd}`); }
  let alphaSame = true; for (let i = 3; i < d.length; i += 4) if (d[i] !== out[i]) alphaSame = false;
  ok("alpha channel untouched", alphaSame);
  const zero = E.autoSmooth(d, w, h, { strength: 0, sensitivity: 50 });
  let same0 = true; for (let i = 0; i < d.length; i++) if (d[i] !== zero[i]) { same0 = false; break; }
  ok("strength 0 changes nothing", same0);
}

// ---- 4. studio finish ----
{
  const w = 120, h = 80, d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) { d[i] = 150; d[i + 1] = 140; d[i + 2] = 130; d[i + 3] = 255; }
  const zero = E.studioFinish(d, w, h, 0);
  let same = true; for (let i = 0; i < d.length; i++) if (Math.abs(zero[i] - d[i]) > 1) same = false;
  ok("studio finish at 0 is a no-op", same);
  const out = E.studioFinish(d, w, h, 1);
  const centre = px(out, 60, 40, w), corner = px(out, 0, 0, w);
  ok("vignette darkens corners vs centre", corner[0] + corner[1] + corner[2] < centre[0] + centre[1] + centre[2] - 15, `corner=${corner} centre=${centre}`);
  ok("alpha preserved", out.every((v, i) => i % 4 !== 3 || v === 255));
}

// ---- 5. brush strokes ----
{
  const w = 300, h = 300, base = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < base.length; i += 4) { const n = gauss() * 8; base[i] = 198 + n; base[i + 1] = 134 + n; base[i + 2] = 100 + n; base[i + 3] = 255; }
  const mk = (tool, strength = 1, radius = 40) => {
    const img = { width: w, height: h, data: new Uint8ClampedArray(base) };
    const dirty = [];
    const st = E.createStroke(img, tool, radius, strength, (x, y, ww, hh) => dirty.push([x, y, ww, hh]));
    return { img, st, dirty };
  };
  for (const tool of Object.keys(E.TOOLS)) {
    const { img, st, dirty } = mk(tool);
    E.stamp(st, 150, 150);
    let outside = true;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 150, y - 150) > 42) { const p = (y * w + x) * 4; for (let c = 0; c < 4; c++) if (img.data[p + c] !== base[p + c]) outside = false; }
    const changed = (() => { let n = 0; for (let i = 0; i < base.length; i++) if (img.data[i] !== base[i]) n++; return n; })();
    const [dx, dy, dw, dh] = dirty[0];
    ok(`${tool}: only paints inside the brush`, outside);
    ok(`${tool}: dirty rect is inside image and covers brush`, dx >= 0 && dy >= 0 && dx + dw <= w && dy + dh <= h && dw >= 80, `rect=${dirty[0]}`);
    if (tool !== "teeth") ok(`${tool}: actually changes pixels`, changed > 1000, `changed=${changed}`);
    else ok("teeth: leaves skin alone", changed === 0, `changed=${changed}`);
  }
  // idempotent: scrubbing the same spot repeatedly doesn't stack
  { const a = mk("dodge", 0.6), b = mk("dodge", 0.6);
    E.stamp(a.st, 150, 150);
    for (let i = 0; i < 6; i++) E.stamp(b.st, 150, 150);
    ok("scrubbing the same spot does not stack the effect", Buffer.compare(Buffer.from(a.img.data), Buffer.from(b.img.data)) === 0); }
  // strength scales effect
  { const a = mk("burn", 0.3), b = mk("burn", 1.0); E.stamp(a.st, 150, 150); E.stamp(b.st, 150, 150);
    const c = (150 * w + 150) * 4; ok("higher strength = stronger darkening", b.img.data[c] < a.img.data[c] && a.img.data[c] < base[c], `${base[c]} -> ${a.img.data[c]} (30%) -> ${b.img.data[c]} (100%)`); }
  // smooth reduces noise in the brushed area
  { const { img, st } = mk("smooth", 1, 60); E.stamp(st, 150, 150);
    const b0 = variance(base, w, 130, 130, 170, 170), b1 = variance(img.data, w, 130, 130, 170, 170);
    ok("smooth brush reduces noise under the brush", b1 < b0 * 0.7, `${b0.toFixed(1)} -> ${b1.toFixed(1)}`); }
  // heal removes a spot
  { const spotBase = new Uint8ClampedArray(base); for (let y = 148; y < 153; y++) for (let x = 148; x < 153; x++) { const p = (y * w + x) * 4; spotBase[p] = 120; spotBase[p + 1] = 60; spotBase[p + 2] = 55; }
    const img = { width: w, height: h, data: new Uint8ClampedArray(spotBase) };
    const st = E.createStroke(img, "heal", 25, 1, null); E.stamp(st, 150, 150);
    const p = (150 * w + 150) * 4; const ref = (150 * w + 190) * 4;
    ok("heal brush lifts a dark spot toward the skin around it", Math.abs(img.data[p] - base[ref]) < Math.abs(spotBase[p] - base[ref]) * 0.5, `spot ${spotBase[p]} -> ${img.data[p]} (skin≈${base[ref]})`); }
  // heal: a 30px-wide blemish under a brush twice that width (the use the hint describes)
  { const spot = new Uint8ClampedArray(base);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.hypot(x - 150, y - 150) < 15) { const p = (y * w + x) * 4; spot[p] = 150; spot[p + 1] = 80; spot[p + 2] = 70; }
    const img = { width: w, height: h, data: new Uint8ClampedArray(spot) };
    const st = E.createStroke(img, "heal", 30, 1, null); E.stamp(st, 150, 150);
    const c = (150 * w + 150) * 4, ring = (150 * w + 195) * 4;
    const gap = (a) => Math.abs(a[c] - base[ring]) + Math.abs(a[c + 1] - base[ring + 1]) + Math.abs(a[c + 2] - base[ring + 2]);
    ok("heal: 30px blemish is filled from the skin around it", gap(img.data) < gap(spot) * 0.2, `colour gap ${gap(spot)} -> ${gap(img.data)}`);
    // a heal at the very edge of the photo (little skin to borrow) must not blow up
    const img2 = { width: w, height: h, data: new Uint8ClampedArray(spot) }; const st2 = E.createStroke(img2, "heal", 30, 1, null);
    let threw = false; try { E.stamp(st2, 0, 0); E.stamp(st2, 299, 150); } catch (e) { threw = true; }
    let bad = false; for (let i = 0; i < img2.data.length; i += 4) if (img2.data[i + 3] !== 255) bad = true;
    ok("heal at the photo edge is safe", !threw && !bad); }
  // brush at the image corner/edge doesn't crash and stays in bounds
  { const { st, dirty } = mk("smooth", 1, 60); let threw = false; try { E.stamp(st, 2, 2); E.stamp(st, 299, 299); E.stamp(st, -50, 400); } catch (e) { threw = true; console.log(e); }
    ok("brush near/over image edges is safe", !threw && dirty.every(([x, y, ww, hh]) => x >= 0 && y >= 0 && x + ww <= w && y + hh <= h)); }
  // teeth whitening on a yellow tooth
  { const tooth = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < tooth.length; i += 4) { tooth[i] = 225; tooth[i + 1] = 205; tooth[i + 2] = 150; tooth[i + 3] = 255; }
    const img = { width: w, height: h, data: new Uint8ClampedArray(tooth) }; const st = E.createStroke(img, "teeth", 40, 1, null); E.stamp(st, 150, 150);
    const p = (150 * w + 150) * 4; const [, s0, l0] = E.rgb2hsl(tooth[p], tooth[p + 1], tooth[p + 2]); const [, s1, l1] = E.rgb2hsl(img.data[p], img.data[p + 1], img.data[p + 2]);
    ok("teeth brush: less yellow, brighter", s1 < s0 * 0.5 && l1 > l0, `sat ${s0.toFixed(2)} -> ${s1.toFixed(2)}, light ${l0.toFixed(2)} -> ${l1.toFixed(2)}`); }
  // hsl round trip
  { const back = E.hsl2rgb(...E.rgb2hsl(198, 134, 100)); ok("hsl round trip", Math.abs(back[0] - 198) < 1 && Math.abs(back[1] - 134) < 1 && Math.abs(back[2] - 100) < 1); }
}

// ---- 6. speed on a 12 MP photo ----
{
  const w = 4000, h = 3000, d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i += 4) { const n = gauss() * 5; d[i] = 198 + n; d[i + 1] = 134 + n; d[i + 2] = 100 + n; d[i + 3] = 255; }
  let t = Date.now(); E.autoSmooth(d, w, h, { strength: 0.6, sensitivity: 50 }); const t1 = (Date.now() - t) / 1000;
  t = Date.now(); E.studioFinish(d, w, h, 0.6); const t2 = (Date.now() - t) / 1000;
  t = Date.now(); E.featheredSkinMask(d, w, h, 50); const t3 = (Date.now() - t) / 1000;
  console.log(`12 MP timings (node): smooth skin ${t1.toFixed(1)}s, studio finish ${t2.toFixed(1)}s, skin preview ${t3.toFixed(1)}s`);
  ok("12 MP smooth skin finishes in under 15 s", t1 < 15);
}
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
